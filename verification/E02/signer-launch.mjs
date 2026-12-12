// E02-P A6/A7 (DEC-A6-SIGNER-LAUNCHER): live delegate signer launcher and the first authorized Pay.
//
// The signer is the accepted engine backend (off-chain/engine/src/signer.ts) behind E04's worker and startup preflight,
// with the engine's authenticated status channel served by the same process. Nothing here prints or copies the delegate key
// or the IPC secret. Importing this module does nothing; every live use is an operator command, separately authorized.
//
// Commands:
//   config       operator: public signer settings from a fresh confirmed read after the Set (provider read-only)
//   start        signer OS user: run the signer (no provider, no allocation)
//   health       gateway user: authenticated READY/BUSY query (--wait polls until READY)
//   preview-pay  operator: unsigned DR-5 Pay with every check (read-only, no signer)
//   pay          gateway user, WP_SMOKE_MODE=authorized: fresh build, checks, SIGN, SUBMIT, marker, one submit
//   confirm-pay  read-only: resume confirmation of a submitted Pay
import {createHash} from 'node:crypto';
import {chmodSync,existsSync,lstatSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import blake from 'blakejs';
import {deserializeTx,readTransactionItems} from '@meshsdk/core-cst';
import * as v from '@warppact/v1';
// Narrow imports: the signer process loads the signer, the preflight and the worker, not the provider or the builders.
import {createDelegateSigner,querySignerStatus,serveSignerStatus} from '../../off-chain/engine/dist/signer.js';
import {accountTransition} from '../../off-chain/engine/dist/transaction.js';
import {prepareSignerEnvironment} from '../../off-chain/gateway/dist/signer-ipc.js';
import {startSignerWorker} from '../../off-chain/gateway/dist/signer-worker.js';
import {loadSecret} from '../../off-chain/gateway/dist/auth.js';
import {OperatorError,pollUntil,signAndSubmit} from './owner-keyfile.mjs';

export const QUARANTINE_MS=241000;
export const SIGNER_TTL_SLOTS='120';
export const PAY_AMOUNT='2000000';
export const PAY_MARKER='e02p-a7-attempt.json';
const stop=(code,message)=>{throw new OperatorError(code,message);};
const hex=bytes=>Buffer.from(bytes).toString('hex');
const utc=ms=>new Date(Number(ms)).toISOString();
const delegateKeyHashOf=allocation=>hex(blake.blake2b(Buffer.from(allocation.delegateVkeyCborHex.slice(4),'hex'),undefined,28));
const refOf=u=>u.txHash+'#'+u.outputIndex;

/** signer-status.sock and ipc.key sit beside signer.sock. */
export const statusSocketPath=socketPath=>join(dirname(socketPath),'signer-status.sock');
export function ipcSecretFor(socketPath) {
  const directory=dirname(socketPath),owner=statSync(directory);
  return loadSecret(join(directory,'ipc.key'),{allowGroupRead:true,ownerUid:owner.uid,gid:owner.gid});
}
const plainAt=(u,address)=>u&&!u.datum&&!u.script&&Object.keys(u.value).length===1&&u.address===address;
const preservedRefs=(allocation,manifest)=>[allocation.ownerFeeHeadroomRef,allocation.ownerCollateralRef,allocation.seedRef,manifest.e07dAccountRef,manifest.e07dSeedRef];

// ---------------------------------------------------------------------------------------------------------------------
// config: public values only, from a fresh confirmed read of the post-Set account.
// ---------------------------------------------------------------------------------------------------------------------
async function readAuthorizedAccount(o,runtime,descriptor) {
  const a=o.allocation,delegateKeyHash=delegateKeyHashOf(a);
  const account=await runtime.wallet.read(descriptor.accountId),policy=account.policy,now=o.clock();
  if(account.confidence!=='confirmed')stop('NOT_READY','The account state is not confirmed yet; wait and run again');
  if(!policy.enabled||policy.delegateKeyHash!==delegateKeyHash)stop('NOT_READY','The confirmed account does not authorize the allocated delegate (is the Set confirmed?)');
  if(account.stateRef.split('#')[0]===descriptor.creationTxId)stop('NOT_READY','The account state is still the Create output, not the Set successor');
  if(policy.payTo!==a.merchantAddress)stop('INVALID_INPUT','The confirmed merchant differs from the allocation');
  if(BigInt(policy.expiryMs)<=now)stop('NOT_READY','The delegate authority has expired');
  return {account,delegateKeyHash};
}
async function delegatePool(o,delegateKeyHash,refs) {
  const a=o.allocation,pool={feeRefs:[a.feeRef],collateralRef:a.collateralRef};
  if([...pool.feeRefs,pool.collateralRef].some(r=>preservedRefs(a,o.manifest).includes(r)))stop('INVALID_INPUT','A delegate Pay reference is a preserved, owner or E07-D reference');
  const utxos=await o.provider.resolve(refs??[...pool.feeRefs,pool.collateralRef]);
  const address=v.enterpriseAddress(delegateKeyHash);
  for(const r of [...pool.feeRefs,pool.collateralRef])
    if(!plainAt(utxos.find(u=>refOf(u)===r),address))stop('INVALID_INPUT','A delegate Pay input is not a plain ADA output at the delegate address: '+r);
  return {pool,utxos};
}
async function engineRuntime(o,descriptor,signer,pool) {
  const {createEngineRuntime}=await import('@warppact/engine');
  return createEngineRuntime({ownerKeyHash:descriptor.ownerKeyHash,provider:o.provider,scripts:o.scripts,descriptors:[descriptor],clock:o.clock,signer,delegateFunds:pool});
}

export async function buildSignerConfig(o) {
  const descriptor=v.schemas.descriptor.parse(o.descriptor);
  const runtime=await engineRuntime(o,descriptor,null,null);
  const {account,delegateKeyHash}=await readAuthorizedAccount(o,runtime,descriptor);
  const {pool}=await delegatePool(o,delegateKeyHash);
  const instance=await o.scripts.verify(descriptor),ctx=await o.provider.context();
  return {v:1,layout:o.layout,pool,era:{zeroTimeMs:ctx.era.zeroTimeMs,zeroSlot:ctx.era.zeroSlot,slotLengthMs:ctx.era.slotLengthMs,ttlSlots:SIGNER_TTL_SLOTS},
    accounts:{[descriptor.accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,delegateKeyHash,payTo:account.policy.payTo,expiryMs:account.policy.expiryMs}},
    source:{stateRef:account.stateRef,generatedAtUtc:utc(o.clock())}};
}

// ---------------------------------------------------------------------------------------------------------------------
// start: the signer process. One backend per process, so every restart begins a fresh, full 241 s quarantine.
// ---------------------------------------------------------------------------------------------------------------------
export async function startDelegateSignerService(o) {
  const out=o.out??(()=>{}),clock=o.clock??(()=>BigInt(Date.now()));
  const {layout,accounts,pool,era}=o.config;
  if(o.socketPath!==join(layout.directory,'signer.sock'))stop('INVALID_INPUT','WP_SIGNER_SOCKET must be signer.sock inside the configured signer directory');
  let prepared;
  try {prepared=(o.prepare??prepareSignerEnvironment)('signer',layout,...(o.self?[o.self]:[]));}
  catch(error) {stop('INVALID_INPUT',error instanceof Error?error.message:'Signer environment refused');} // names only, never values
  let backend;
  try {backend=createDelegateSigner({delegateKey:prepared.delegateKey,accounts,pool,era,clock,...(o.monotonicClock?{monotonicClock:o.monotonicClock}:{})});}
  finally {prepared.delegateKey.fill(0);}
  // The signing worker listens first: it refuses a second signer, so the status socket below is never taken over.
  const worker=await startSignerWorker({socketPath:o.socketPath,secret:prepared.ipcSecret,accounts:new Set(Object.keys(accounts)),backend,clock,socketMode:0o660});
  let status;
  try {status=await serveSignerStatus({socketPath:statusSocketPath(o.socketPath),secret:prepared.ipcSecret,backend,clock,socketMode:0o660});}
  catch(error) {await worker.close();throw error;}
  const current=backend.status();
  out(current.state==='BUSY'?'signer listening; BUSY until '+utc(current.quarantineEndsAtMs)+' (241 s quarantine). Request no quote and build no Pay before READY.':'signer READY');
  return {backend,ready:backend.quarantineEnded,async close(){await status.close();await worker.close();}};
}

export async function signerHealth(o) {
  const status=await querySignerStatus({socketPath:statusSocketPath(o.socketPath),secret:o.secret??ipcSecretFor(o.socketPath),clock:o.clock});
  return status.state==='READY'?{state:'READY'}:{...status,quarantineEndsAtUtc:utc(status.quarantineEndsAtMs)};
}
async function requireReady(o) {
  const status=await o.signerStatus();
  if(status.state!=='READY')stop('NOT_READY','The signer is BUSY until '+utc(status.quarantineEndsAtMs)+'; nothing was read, built or signed');
}

// ---------------------------------------------------------------------------------------------------------------------
// The first Pay: DR-5 checks on the exact body, shared by preview-pay and pay.
// ---------------------------------------------------------------------------------------------------------------------
export function verifyPay({draft,account,utxos,expect,nowSlot}) {
  const bad=m=>{throw new OperatorError('VERIFY_FAILED','A7 VERIFY FAILED: '+m);};
  const tx=deserializeTx(draft.unsignedTxCborHex),body=tx.body();
  const bodyHex=hex(readTransactionItems(draft.unsignedTxCborHex).top.items[0]);
  const txId=hex(blake.blake2b(Buffer.from(bodyHex,'hex'),undefined,32));
  if(bodyHex!==draft.bodyCborHex||txId!==String(tx.getId()))bad('body hash does not equal the transaction id');
  if(tx.isValid()!==true||(tx.witnessSet().vkeys()?.size()??0)!==0||(tx.witnessSet().bootstraps()?.size()??0)!==0)bad('transaction is signed or marked invalid');
  if(body.networkId()!==undefined&&body.networkId()!==0)bad('network id is not testnet');
  const ref=i=>i.transactionId()+'#'+Number(i.index());
  const inputs=body.inputs().values().map(ref),collateral=body.collateral()?.values().map(ref)??[];
  const known=new Map(utxos.map(u=>[refOf(u),u]));
  if(account.accountId!==expect.accountId||account.stateRef!==draft.inputRef)bad('the draft does not spend the confirmed account state');
  const expected=[account.stateRef,...expect.feeRefs].sort(),actual=[...inputs].sort();
  if(expected.join()!==actual.join())bad('inputs are not exactly the account state and the delegate fee inputs');
  if(collateral.length!==1||collateral[0]!==expect.collateralRef)bad('collateral is not exactly the delegate collateral');
  if([...inputs,...collateral].some(r=>expect.preserved.includes(r)))bad('a preserved, owner or E07-D reference is used');
  const delegateAddress=v.enterpriseAddress(expect.delegateKeyHash);
  if([...expect.feeRefs,expect.collateralRef].some(r=>!plainAt(known.get(r),delegateAddress)))bad('a fee or collateral input is not plain ADA at the delegate address');
  const signers=body.requiredSigners()?.values().map(s=>s.value().toString())??[];
  if(signers.length!==1||signers[0]!==expect.delegateKeyHash)bad('required signer is not exactly the delegate');
  const outs=body.outputs();
  if(outs.length<2||outs.length>3)bad('unexpected output count');
  const [state,merchant,change]=outs;
  const action={kind:'Pay',amount:expect.amount};
  const successor=accountTransition(account,action,{ownerKeyHash:account.ownerKeyHash,signerKeyHash:expect.delegateKeyHash,upperTimeMs:BigInt(expect.upperTimeMs)});
  const marker=expect.scriptHash+'5750',assets=state.amount().multiasset();
  if(state.address().toBech32()!==expect.scriptAddress||state.amount().coin()!==BigInt(successor.lovelace)||!assets||assets.size!==1||assets.get(marker)!==1n||state.scriptRef())bad('successor output address/value/marker mismatch');
  const datum=state.datum()?.asInlineData()?.toCbor();
  if(datum!==v.dataToCbor(v.datumData(successor.datum)))bad('successor datum is not the expected Pay transition');
  const plain=(o,address)=>o.address().toBech32()===address&&(o.amount().multiasset()?.size??0)===0&&!o.datum()&&!o.scriptRef();
  if(!plain(merchant,expect.merchant)||merchant.amount().coin()!==BigInt(expect.amount))bad('the merchant is not paid exactly the amount in plain ADA');
  if(change&&!plain(change,delegateAddress))bad('change is not a plain ADA output to the delegate');
  if(body.mint()?.size?.())bad('Pay must not mint');
  if(body.withdrawals()?.size?.()||body.certs?.()?.length||body.donation?.())bad('withdrawal, certificate or donation present');
  const fee=body.fee(),inSum=inputs.reduce((s,r)=>s+known.get(r).value.lovelace,0n),outSum=outs.reduce((s,o)=>s+o.amount().coin(),0n);
  if(inSum!==outSum+fee)bad('value is not conserved: inputs '+inSum+' outputs '+outSum+' fee '+fee);
  if(fee<=0n||fee>2000000n||fee.toString()!==draft.fee)bad('fee out of bound');
  const risk=body.totalCollateral(),returned=body.collateralReturn();
  if(risk===undefined||risk<=0n||risk>5000000n||risk.toString()!==draft.collateralAtRisk)bad('collateral at risk out of bound');
  if(!returned||!plain(returned,delegateAddress))bad('collateral return is not a delegate ADA output');
  const from=body.validityStartInterval(),ttl=body.ttl();
  if(ttl===undefined||from===undefined||String(ttl)!==draft.validToSlot||ttl<=from)bad('validity interval missing or inconsistent');
  if(nowSlot!==undefined&&(BigInt(ttl)<=BigInt(nowSlot)||BigInt(ttl)-BigInt(from)>121n))bad('validity window is already expired or longer than allowed');
  const scripts=tx.witnessSet().plutusV3Scripts()?.values()??[];
  if(scripts.length!==1||String(scripts[0].hash())!==expect.scriptHash)bad('script witness is not the account script');
  const redeemers=tx.witnessSet().redeemers()?.values()??[];
  if(redeemers.length!==1||Number(redeemers[0].tag())!==0||redeemers[0].data().toCbor()!==v.dataToCbor(v.actionData(action)))bad('spend redeemer does not encode exactly this Pay');
  if(draft.unsignedTxCborHex.includes(expect.e07dScriptHash))bad('transaction references the E07-D account script');
  const before=account.policy,spent=BigInt(before.spent)+BigInt(expect.amount);
  const principal=BigInt(account.principal)-BigInt(expect.amount),left=BigInt(before.ceiling)-spent;
  return {checks:'all passed',txId,inputs,collateral,merchant:{address:expect.merchant,lovelace:expect.amount},
    delegateChange:change?change.amount().coin().toString():null,fee:fee.toString(),collateralAtRisk:risk.toString(),
    validity:{from:String(from),ttl:String(ttl)},successorDatumCbor:datum,successorLovelace:successor.lovelace,
    spentBefore:before.spent,spentAfter:spent.toString(),remainingAfter:(principal<left?principal:left).toString()};
}

export async function preparePay(o,signer) {
  const a=o.allocation,descriptor=v.schemas.descriptor.parse(o.descriptor);
  // The approved amount is fixed here; an allocation that names another one is refused.
  if(a.payAmount!==undefined&&a.payAmount!==PAY_AMOUNT)stop('INVALID_INPUT','The allocation payAmount is not the approved '+PAY_AMOUNT);
  const pool={feeRefs:[a.feeRef],collateralRef:a.collateralRef};
  const runtime=await engineRuntime(o,descriptor,signer,pool);
  const {account,delegateKeyHash}=await readAuthorizedAccount(o,runtime,descriptor);
  const {utxos}=await delegatePool(o,delegateKeyHash,[account.stateRef,...pool.feeRefs,pool.collateralRef]);
  const preview=await runtime.wallet.preview(descriptor.accountId,{kind:'direct',amount:PAY_AMOUNT,payTo:a.merchantAddress,asset:'lovelace'},null);
  const draft=await runtime.wallet.buildPay(preview,account.stateRef);
  const instance=await o.scripts.verify(descriptor),ctx=await o.provider.context();
  const upperTimeMs=String(BigInt(ctx.era.zeroTimeMs)+(BigInt(draft.validToSlot)-BigInt(ctx.era.zeroSlot))*BigInt(ctx.era.slotLengthMs));
  const report=verifyPay({draft,account,utxos,nowSlot:ctx.point.slot,expect:{accountId:descriptor.accountId,delegateKeyHash,merchant:a.merchantAddress,amount:PAY_AMOUNT,
    feeRefs:pool.feeRefs,collateralRef:pool.collateralRef,preserved:preservedRefs(a,o.manifest),scriptHash:instance.scriptHash,scriptAddress:instance.address,
    e07dScriptHash:o.manifest.e07dScriptHash,upperTimeMs}});
  return {runtime,draft,preview,report,account,delegateKeyHash,descriptor};
}
export async function previewPay(o) {
  const out=o.out??(()=>{});
  const {report,account}=await preparePay(o,null);
  out('unsigned Pay built from '+account.stateRef+' and verified (no signer, nothing sent)');
  out(JSON.stringify(report,null,1));
  return report;
}

const payReconcile=(markerPath,marker)=>['RECONCILE_REQUIRED: a Pay attempt marker exists at '+markerPath+' (txId '+marker.txId+', validity ends at slot '+marker.validToSlot+').',
  'Do not build, sign or submit again, and do not give these bytes to anyone else. Reconcile is read-only:',
  '  1. Look the txId up. If it is seen, run `node verification/E02/signer-launch.mjs confirm-pay`.',
  '  2. If it is not seen after the ttl slot and the account state is unspent, archive the marker (mv; never delete) and ask for a new authorization.'].join('\n');

export async function confirmPay(o) {
  const out=o.out??(()=>{}),markerPath=join(o.runtimeDir,PAY_MARKER);
  if(!existsSync(markerPath))stop('INVALID_INPUT','There is no Pay attempt marker to confirm');
  const marker=JSON.parse(readFileSync(markerPath,'utf8'));
  const runtime=await engineRuntime(o,v.schemas.descriptor.parse(o.descriptor),null,null);
  let result;
  const confirmed=await pollUntil(async()=>{
    const seen=await o.provider.observe(marker.txId,marker.stateRef,marker.validToSlot);
    if(seen.kind!=='included'||seen.success!==true||BigInt(seen.depth)<2n)return false;
    const account=await runtime.wallet.read(marker.accountId);
    if(account.stateRef!==marker.txId+'#0'||account.confidence!=='confirmed'||account.policy.spent!==marker.expected.spentAfter)return false;
    const [merchant]=await o.provider.resolve([marker.txId+'#1']);
    if(!plainAt(merchant,o.allocation.merchantAddress)||merchant.value.lovelace!==BigInt(PAY_AMOUNT))stop('VERIFY_FAILED','The confirmed merchant output differs from the attempt');
    result={txId:marker.txId,depth:seen.depth,stateRef:account.stateRef,spent:account.policy.spent,remaining:account.spendable,
      nextFeeRefs:marker.expected.delegateChange?[marker.txId+'#2']:[],collateralRef:o.allocation.collateralRef};
    return true;
  },o.poll??{intervalMs:15000,timeoutMs:1200000});
  if(!confirmed)stop('PENDING_CONFIRMATION','Pay not yet confirmed at depth 2. It was submitted once; do not resubmit. '+payReconcile(markerPath,marker));
  out('Pay confirmed: '+JSON.stringify(result));
  return result;
}

export async function runPay(o) {
  const out=o.out??(()=>{}),markerPath=join(o.runtimeDir,PAY_MARKER);
  if(o.smokeMode!=='authorized')stop('INVALID_INPUT','pay needs WP_SMOKE_MODE=authorized (the separate A7 authorization)');
  if(existsSync(markerPath))stop('RECONCILE_REQUIRED',payReconcile(markerPath,JSON.parse(readFileSync(markerPath,'utf8'))));
  await requireReady(o); // before any read, quote or build
  const {runtime,draft,preview,report,account,delegateKeyHash,descriptor}=await preparePay(o,o.signer);
  out('A7 Pay, fresh build verified:');
  out(JSON.stringify(report,null,1));
  await signAndSubmit({kind:'Pay',draft,runtime,ownerKeyHash:delegateKeyHash,signerLabel:'delegate',prompt:o.prompt,out,runtimeDir:o.runtimeDir,provider:o.provider,
    markerName:PAY_MARKER,reconcile:payReconcile,
    produceSigned:async()=>(await runtime.wallet.authorizePay(draft,preview)).signedCborHex,
    markerExtra:{accountId:descriptor.accountId,stateRef:account.stateRef,expected:{spentAfter:report.spentAfter,delegateChange:report.delegateChange}}});
  return confirmPay(o);
}

// ---------------------------------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------------------------------
export async function main(argv=process.argv.slice(2),env=process.env) {
  const action=argv[0];
  if(!['config','start','health','preview-pay','pay','confirm-pay'].includes(action))stop('INVALID_INPUT','Usage: signer-launch.mjs config | start | health [--wait] | preview-pay | pay | confirm-pay');
  const need=n=>env[n]?.trim()||stop('INVALID_INPUT',n+' is not set');
  const clock=()=>BigInt(Date.now()),out=l=>console.error(l);
  if(action==='start') { // exact signer environment only; no provider, allocation or other key
    const path=join(resolve(need('WP_RUNTIME_DIR')),'signer-config.json'),stat=lstatSync(path);
    if(!stat.isFile()||(stat.mode&0o022)!==0||(stat.uid!==process.getuid()&&stat.uid!==0))stop('INVALID_INPUT','signer-config.json must be a regular file owned by the signer or root and writable by nobody else');
    if(env.WP_NETWORK!=='preprod')stop('INVALID_INPUT','WP_NETWORK must be preprod');
    const service=await startDelegateSignerService({config:JSON.parse(readFileSync(path,'utf8')),socketPath:need('WP_SIGNER_SOCKET'),out});
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{service.close().then(()=>process.exit(0));});
    service.ready.then(()=>out('signer READY at '+utc(clock())));
    return;
  }
  if(action==='health') {
    const socketPath=need('WP_SIGNER_SOCKET'),until=Date.now()+(argv.includes('--wait')?420000:0);
    for(;;) {
      let health;
      try {health=await signerHealth({socketPath});}
      catch(error) {if(Date.now()>=until)throw error;health={state:'UNAVAILABLE'};}
      console.log(JSON.stringify(health));
      if(health.state==='READY')return;
      if(Date.now()>=until)stop('NOT_READY','The signer is not READY');
      await delay(10000);
    }
  }
  const repoRoot=resolve(import.meta.dirname,'../..');
  const allocation=JSON.parse(readFileSync(need('WP_E02P_ALLOCATION'),'utf8'));
  const descriptor=JSON.parse(readFileSync(need('WP_OWNER_DESCRIPTOR'),'utf8'));
  const runtimeDir=resolve(need('WP_RUNTIME_DIR'));
  if(runtimeDir===repoRoot||runtimeDir.startsWith(repoRoot+'/'))stop('INVALID_INPUT','WP_RUNTIME_DIR must be outside the repository');
  const {createBlockfrostProvider,createScriptSource}=await import('@warppact/engine');
  const {REVIEWED_BLUEPRINT_SHA256}=await import('./owner-keyfile.mjs');
  const blueprint=readFileSync(join(repoRoot,'blueprint/warppact-v1.json'),'utf8'),blueprintHash=createHash('sha256').update(blueprint).digest('hex');
  if(blueprintHash!==REVIEWED_BLUEPRINT_SHA256)stop('INVALID_INPUT','The blueprint is not the G1 publication');
  const m=JSON.parse(readFileSync(join(repoRoot,'release/preprod/manifest-v1.json'),'utf8'));
  const manifest={e07dSeedRef:m.parameters.seedRef,e07dScriptHash:m.appliedScriptHash,e07dAccountRef:m.creationTxId+'#0'};
  const provider=createBlockfrostProvider({network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:allocation.genesisHash,checkpoint:allocation.checkpoint,
    projectId:need('BLOCKFROST_PROJECT_ID'),genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},
    era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:SIGNER_TTL_SLOTS}});
  const scripts=await createScriptSource({blueprint,blueprintHash,network:'preprod',genesisHash:provider.genesisHash});
  const common={allocation,descriptor,manifest,provider,scripts,clock,runtimeDir,out};
  if(action==='preview-pay') {await previewPay(common);return;}
  if(action==='confirm-pay') {await confirmPay(common);return;}
  if(action==='config') {
    const id=name=>{const value=Number(need(name));return Number.isInteger(value)&&value>0?value:stop('INVALID_INPUT',name+' must be a numeric id');};
    const layout={signerUid:id('WP_SIGNER_UID'),gatewayUid:id('WP_GATEWAY_UID'),agentUid:id('WP_AGENT_UID'),ipcGid:id('WP_IPC_GID'),directory:dirname(need('WP_SIGNER_SOCKET'))};
    const config=await buildSignerConfig({...common,layout});
    const path=join(runtimeDir,'signer-config.json');
    writeFileSync(path,JSON.stringify(config,null,1));chmodSync(path,0o644);
    out('wrote '+path+' (public values only) from state '+config.source.stateRef+'; delegate authority ends '+utc(Object.values(config.accounts)[0].expiryMs));
    return;
  }
  const socketPath=need('WP_SIGNER_SOCKET');
  const {createSignerClient}=await import('../../off-chain/gateway/dist/signer-ipc.js');
  const secret=ipcSecretFor(socketPath);
  const {createInterface}=await import('node:readline/promises');
  const rl=createInterface({input:process.stdin,output:process.stderr});
  try {
    await runPay({...common,smokeMode:env.WP_SMOKE_MODE,signer:createSignerClient({socketPath,secret}),
      signerStatus:()=>querySignerStatus({socketPath:statusSocketPath(socketPath),secret}),prompt:q=>rl.question(q)});
  } finally {rl.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    console.error(error instanceof OperatorError||error instanceof v.ContractError?`[${error.code}] ${error.message}`:'[ERROR] operation failed (details withheld to avoid printing secrets)');
    process.exit(error instanceof OperatorError&&['DECLINED','INVALID_INPUT'].includes(error.code)?2:1);
  });
}
