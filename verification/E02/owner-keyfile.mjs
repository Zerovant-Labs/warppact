// E02-P operator-only owner key-file signing (DEC-E02-P-OWNER-SIGNING).
//
// Create (A4) is implemented; Set (A5) is prepared and tested but is run only after a separate TL approval of the grant file.
// This module never runs by itself in CI: tests use synthetic keys and a fake chain. Real use is the CLI at the bottom, run
// by the operator in their own shell. The agent that wrote it never reads the key and never signs or submits.
//
// Safety shape: fresh build -> offline verification of the exact body -> "SIGN <txId16>" -> signed-body/witness check ->
// "SUBMIT <txId16>" -> durable 0600 attempt marker -> exactly one submit (no retry) -> depth >= 2 -> public descriptor.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,ftruncateSync,lstatSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import blake from 'blakejs';
import {deserializeTx,readTransactionItems} from '@meshsdk/core-cst';
import {keySigner,signWitnesses,toUtxo} from '@meshsdk/transaction';
import {Cbor,CborArray,CborBytes,CborUInt} from '@harmoniclabs/cbor';
import * as v from '@warppact/v1';
import {accountTransition,createBlockfrostProvider,createEngineRuntime,createScriptSource} from '@warppact/engine';
import {deriveSigningKeyHash,loadExternalSigningKey} from '../../release/frontend.mjs';

export const EXPECTED_OWNER_PKH='d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a';
export const REVIEWED_BLUEPRINT_SHA256='ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae';
export const OWNER_TTL_SLOTS='120';
const MAX_OWNER_WINDOW_SLOTS=121n;
const EXPIRY_MARGIN_SLOTS=10n;

export class OperatorError extends Error {
  constructor(code,message) {super(message);this.name='OperatorError';this.code=code;}
}
const stop=(code,message)=>{throw new OperatorError(code,message);};
const hex=bytes=>Buffer.from(bytes).toString('hex');
const sha256=text=>createHash('sha256').update(text).digest('hex');

// ---------------------------------------------------------------------------------------------------------------
// Offline verification of an unsigned Create body. Shared by README Block 2 (DR-4V) and the signing CLI.
// ---------------------------------------------------------------------------------------------------------------
export function verifyCreate({draft,inputCbor,collateralCbor,expect,nowSlot}) {
  const bad=m=>{throw new OperatorError('VERIFY_FAILED','A4 VERIFY FAILED: '+m);},report={},ok=(k,x)=>{report[k]=x;};
  const tx=deserializeTx(draft.unsignedTxCborHex),body=tx.body();
  const bodyHex=hex(readTransactionItems(draft.unsignedTxCborHex).top.items[0]);
  const digest=hex(blake.blake2b(Buffer.from(bodyHex,'hex'),undefined,32));
  if(bodyHex!==draft.bodyCborHex||digest!==String(tx.getId()))bad('body hash does not equal the transaction id');
  if(tx.isValid()!==true||(tx.witnessSet().vkeys()?.size()??0)!==0||(tx.witnessSet().bootstraps()?.size()??0)!==0)bad('transaction is signed or marked invalid');
  ok('txId',digest);
  if(body.networkId()!==undefined&&body.networkId()!==0)bad('network id is not testnet');
  const ref=i=>i.transactionId()+'#'+Number(i.index());
  const inputs=body.inputs().values().map(ref),collateral=body.collateral()?.values().map(ref)??[];
  const known=new Map([...inputCbor,...collateralCbor].map(h=>{const u=toUtxo(h);return [u.txHash+'#'+u.outputIndex,u];}));
  const plainOwner=u=>u&&!u.datum&&!u.script&&Object.keys(u.value).length===1&&u.address===expect.ownerAddress;
  if(!inputs.includes(expect.seedRef))bad('seed is not spent');
  if(inputs.some(r=>!plainOwner(known.get(r))))bad('an input is not a plain ADA output at the owner address');
  if(inputs.includes(expect.ownerCollateralRef)||inputs.includes(expect.ownerFeeHeadroomRef))bad('preserved collateral or fee-headroom UTxO is spent');
  if(inputs.includes(expect.e07dSeedRef))bad('E07-D seed is spent');
  if(collateral.length!==1||collateral[0]!==expect.ownerCollateralRef||!plainOwner(known.get(collateral[0])))bad('collateral is not exactly the owner-only preserved UTxO');
  ok('inputs',inputs);ok('collateral',collateral);
  const signers=body.requiredSigners()?.values().map(s=>s.value().toString())??[];
  if(signers.length!==1||signers[0]!==expect.ownerKeyHash)bad('required signer is not exactly the owner');
  const outs=body.outputs();
  if(outs.length<1||outs.length>2)bad('unexpected output count');
  const [state,change]=outs;
  const marker=expect.scriptHash+'5750',assets=state.amount().multiasset();
  if(state.address().toBech32()!==expect.scriptAddress||state.amount().coin()!==BigInt(expect.principal)+BigInt(expect.reserve)||
    !assets||assets.size!==1||assets.get(marker)!==1n||state.scriptRef())bad('state output address/value/marker mismatch');
  const datum=state.datum()?.asInlineData()?.toCbor();
  const want={version:'1',seq:'0',reserve:expect.reserve,ceiling:null,spent:'0',enabled:false,delegate:null,cap:'0',merchant:null,expiryMs:'0'};
  if(datum!==v.dataToCbor(v.datumData(want)))bad('inline datum is not version 1, seq 0, reserve, empty mandate');
  if(change){const a=change.amount().multiasset();if(change.address().toBech32()!==expect.ownerAddress||(a?.size??0)!==0||change.datum()||change.scriptRef())bad('change is not a plain ADA output to the owner');}
  const mints=[...(body.mint()?.entries?.()??[])];
  if(mints.length!==1||String(mints[0][0])!==marker||mints[0][1]!==1n)bad('mint is not exactly one marker under the account script');
  commonChecks({tx,body,draft,inputs,known,outs,bad,ok,report,expect,redeemerTag:1,nowSlot});
  ok('stateOutput',{address:expect.scriptAddress,lovelace:state.amount().coin().toString(),marker});
  ok('datumCbor',datum);
  return report;
}

// Checks shared by Create and Set: value conservation, cost bounds, collateral return, window, script witness, E07-D absence.
function commonChecks({tx,body,draft,inputs,known,outs,bad,ok,expect,redeemerTag,nowSlot,extraInput=0n}) {
  const fee=body.fee(),inSum=inputs.reduce((s,r)=>s+known.get(r).value.lovelace,0n)+extraInput,outSum=outs.reduce((s,o)=>s+o.amount().coin(),0n);
  if(body.withdrawals()?.size?.()||body.certs?.()?.length||body.donation?.())bad('withdrawal, certificate or donation present');
  if(inSum!==outSum+fee)bad('value is not conserved: inputs '+inSum+' outputs '+outSum+' fee '+fee);
  if(fee<=0n||fee>2000000n||fee.toString()!==draft.fee)bad('fee out of bound');
  const risk=body.totalCollateral();if(risk===undefined||risk>5000000n||risk.toString()!==draft.collateralAtRisk)bad('collateral at risk out of bound');
  const ret=body.collateralReturn();if(ret&&(ret.address().toBech32()!==expect.ownerAddress||(ret.amount().multiasset()?.size??0)!==0))bad('collateral return is not an owner ADA output');
  const from=body.validityStartInterval(),ttl=body.ttl();
  if(ttl===undefined||from===undefined||String(ttl)!==draft.validToSlot||ttl<=from)bad('validity interval missing or inconsistent');
  if(nowSlot!==undefined&&(BigInt(ttl)<=BigInt(nowSlot)||BigInt(ttl)-BigInt(from)>MAX_OWNER_WINDOW_SLOTS))bad('validity window is already expired or longer than allowed');
  const scripts=tx.witnessSet().plutusV3Scripts()?.values()??[];
  if(scripts.length!==1||String(scripts[0].hash())!==expect.scriptHash)bad('script witness is not the account script');
  const redeemers=tx.witnessSet().redeemers()?.values()??[];
  if(redeemers.length!==1||Number(redeemers[0].tag())!==redeemerTag)bad('unexpected redeemer set');
  if(draft.unsignedTxCborHex.includes(expect.e07dScriptHash))bad('transaction references the E07-D account script');
  ok('fee',fee.toString());ok('collateralAtRisk',risk.toString());ok('validity',{from:String(from),ttl:String(ttl)});
  ok('valueConserved',inSum+' = '+outSum+' + '+fee);ok('checks','all passed');
}

// Offline verification of an unsigned Set body against the account state the engine read.
export function verifySet({draft,inputCbor,collateralCbor,stateCbor,action,account,expect,nowSlot}) {
  const bad=m=>{throw new OperatorError('VERIFY_FAILED','A5 VERIFY FAILED: '+m);},report={},ok=(k,x)=>{report[k]=x;};
  const tx=deserializeTx(draft.unsignedTxCborHex),body=tx.body();
  const bodyHex=hex(readTransactionItems(draft.unsignedTxCborHex).top.items[0]);
  const digest=hex(blake.blake2b(Buffer.from(bodyHex,'hex'),undefined,32));
  if(bodyHex!==draft.bodyCborHex||digest!==String(tx.getId()))bad('body hash does not equal the transaction id');
  if(tx.isValid()!==true||(tx.witnessSet().vkeys()?.size()??0)!==0||(tx.witnessSet().bootstraps()?.size()??0)!==0)bad('transaction is signed or marked invalid');
  ok('txId',digest);
  if(body.networkId()!==undefined&&body.networkId()!==0)bad('network id is not testnet');
  const ref=i=>i.transactionId()+'#'+Number(i.index());
  const inputs=body.inputs().values().map(ref),collateral=body.collateral()?.values().map(ref)??[];
  const known=new Map([...inputCbor,...collateralCbor,stateCbor].map(h=>{const u=toUtxo(h);return [u.txHash+'#'+u.outputIndex,u];}));
  const plainOwner=u=>u&&!u.datum&&!u.script&&Object.keys(u.value).length===1&&u.address===expect.ownerAddress;
  if(account.accountId!==expect.accountId||account.stateRef!==draft.inputRef||!inputs.includes(account.stateRef))bad('the account state is not the spent script input');
  const feeInputs=inputs.filter(r=>r!==account.stateRef);
  if(feeInputs.length<1||feeInputs.some(r=>!plainOwner(known.get(r))))bad('a fee input is not a plain ADA output at the owner address');
  if(feeInputs.some(r=>!expect.feeRefs.includes(r)))bad('a fee input is not one of the approved refs');
  if(inputs.includes(expect.ownerFeeHeadroomRef)||inputs.includes(expect.e07dSeedRef)||inputs.includes(expect.ownerCollateralRef))bad('a preserved or E07-D reference is spent');
  if(collateral.length!==1||collateral[0]!==expect.collateralRef||!plainOwner(known.get(collateral[0])))bad('collateral is not exactly the approved owner-only UTxO');
  const signers=body.requiredSigners()?.values().map(s=>s.value().toString())??[];
  if(signers.length!==1||signers[0]!==expect.ownerKeyHash)bad('required signer is not exactly the owner');
  const outs=body.outputs();
  if(outs.length<1||outs.length>2)bad('unexpected output count');
  const [state,change]=outs;
  const successor=accountTransition(account,action,{ownerKeyHash:expect.ownerKeyHash,signerKeyHash:expect.ownerKeyHash,upperTimeMs:BigInt(expect.upperTimeMs)});
  const marker=expect.scriptHash+'5750',assets=state.amount().multiasset();
  if(state.address().toBech32()!==expect.scriptAddress||state.amount().coin()!==BigInt(successor.lovelace)||!assets||assets.size!==1||assets.get(marker)!==1n||state.scriptRef())bad('successor output address/value/marker mismatch');
  const datum=state.datum()?.asInlineData()?.toCbor();
  if(datum!==v.dataToCbor(v.datumData(successor.datum)))bad('successor datum is not the expected Set transition');
  if(change){const a=change.amount().multiasset();if(change.address().toBech32()!==expect.ownerAddress||(a?.size??0)!==0||change.datum()||change.scriptRef())bad('change is not a plain ADA output to the owner');}
  if(body.mint()?.size?.())bad('Set must not mint');
  // The spend redeemer must encode exactly this Set (limit, delegate, cap, merchant, expiry), so it cannot disagree with the datum.
  const spend=tx.witnessSet().redeemers()?.values()??[];
  if(spend.length!==1||spend[0].data().toCbor()!==v.dataToCbor(v.actionData(action)))bad('spend redeemer does not encode the exact Set action');
  const stateIn=known.get(account.stateRef);
  commonChecks({tx,body,draft,inputs:feeInputs,known,outs,bad,ok,report,expect,redeemerTag:0,nowSlot,extraInput:stateIn.value.lovelace});
  ok('inputs',inputs);ok('collateral',collateral);ok('stateOutput',{address:expect.scriptAddress,lovelace:state.amount().coin().toString(),marker});
  ok('successorDatumCbor',datum);ok('stateRef',account.stateRef);
  return report;
}

// A5 grant file validation. There is no default: every field must be present in the TL-approved file.
export function validateGrant(grant,{ownerKeyHash,delegateKeyHash,expectedDelegatePrefix='40bb7bf2',nowMs,minLeadMs=3600000n}) {
  const bad=m=>stop('INVALID_GRANT','Grant refused: '+m);
  const keys=['limit','cap','delegate','merchant','expiryMs','feeRef','collateralRef'];
  if(typeof grant!=='object'||grant===null||Object.keys(grant).sort().join()!==[...keys].sort().join())bad('the file must contain exactly '+keys.join(', '));
  const q=/^(0|[1-9][0-9]{0,18})$/;
  if(![grant.limit,grant.cap,grant.expiryMs].every(x=>typeof x==='string'&&q.test(x)))bad('limit, cap and expiryMs must be integer strings');
  const limit=BigInt(grant.limit),cap=BigInt(grant.cap);
  if(!(0n<cap&&cap<=limit))bad('need 0 < cap <= limit');
  if(grant.delegate!==delegateKeyHash||!grant.delegate.startsWith(expectedDelegatePrefix))bad('delegate must be the allocated delegate key hash');
  let merchantHash;try{merchantHash=v.addressKeyHash(grant.merchant);}catch{bad('merchant must be a payment-key address');}
  if(merchantHash===ownerKeyHash||merchantHash===delegateKeyHash)bad('merchant must differ from owner and delegate');
  if(BigInt(grant.expiryMs)<=BigInt(nowMs)+BigInt(minLeadMs))bad('expiry must be in the future by at least the lead time');
  const ref=/^[0-9a-f]{64}#(0|[1-9][0-9]{0,3})$/;
  if(!ref.test(grant.feeRef)||!ref.test(grant.collateralRef)||grant.feeRef===grant.collateralRef)bad('feeRef and collateralRef must be distinct txid#index');
  return {...grant};
}

// ---------------------------------------------------------------------------------------------------------------
// Signed transaction checks and operator plumbing
// ---------------------------------------------------------------------------------------------------------------
export function checkSigned({signedCborHex,draft,ownerKeyHash}) {
  const bad=m=>stop('SIGN_DENIED','Signed transaction refused: '+m);
  const before=readTransactionItems(draft.unsignedTxCborHex),after=readTransactionItems(signedCborHex);
  if(hex(after.top.items[0])!==draft.bodyCborHex||hex(before.top.items[0])!==draft.bodyCborHex)bad('body bytes differ from the reviewed body');
  const signed=deserializeTx(signedCborHex),vkeys=signed.witnessSet().vkeys()?.values()??[];
  if(vkeys.length!==1||(signed.witnessSet().bootstraps()?.size()??0)!==0)bad('exactly one key witness is required');
  const publicKey=Buffer.from(String(vkeys[0].vkey()),'hex'),signature=Buffer.from(String(vkeys[0].signature()),'hex');
  if(hex(blake.blake2b(publicKey,undefined,28))!==ownerKeyHash)bad('the witness is not the owner key');
  const spki=Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),publicKey]);
  if(!verify(null,Buffer.from(String(signed.getId()),'hex'),createPublicKey({key:spki,format:'der',type:'spki'}),signature))bad('signature does not verify');
  if(String(signed.getId())!==String(deserializeTx(draft.unsignedTxCborHex).getId()))bad('transaction id changed');
  return String(signed.getId());
}

export function utxoCbor(u,ownerAddress) {
  if(u.datum||u.script||Object.keys(u.value).length!==1||u.address!==ownerAddress)stop('INVALID_INPUT','Owner input must be plain ADA at the owner address');
  return Buffer.from(Cbor.encode(new CborArray([new CborArray([new CborBytes(Buffer.from(u.txHash,'hex')),new CborUInt(u.outputIndex)]),
    new CborArray([new CborBytes(Buffer.from(v.addressBytes(u.address))),new CborUInt(u.value.lovelace)])])).toBuffer()).toString('hex');
}

// The provider already sanitizes; this keeps only known fields and re-scrubs text so nothing credential-like or transaction-sized is printed or stored.
export function sanitizeDiagnostic(d) {
  if(!d||typeof d!=='object')return null;
  const clean=x=>typeof x==='string'?x.replace(/(?:preprod|mainnet|preview|testnet)[A-Za-z0-9]{20,}/g,'[redacted]').replace(/[0-9a-fA-F]{65,}/g,'[hex]').slice(0,500):undefined;
  const out={};
  for(const key of ['stage','method','kind'])if(typeof d[key]==='string')out[key]=clean(d[key]).slice(0,40);
  if(typeof d.path==='string')out.path=clean(d.path.split('?')[0]).slice(0,120);
  if(Number.isSafeInteger(d.status))out.status=d.status;
  if(Number.isSafeInteger(d.attempts))out.attempts=d.attempts;
  if(typeof d.reason==='string')out.reason=clean(d.reason);
  return out;
}
const GUIDANCE={
  NOT_SUBMITTED:'The submit request was never sent (an identity read failed first), so the transaction cannot have been included. Reconcile read-only, and once the ttl slot has passed and the seed is still unspent, archive the marker and ask for a new approval.',
  REJECTED:'The provider refused the transaction with a 4xx answer, so it was not accepted. Read the reason, fix the cause, reconcile read-only, then archive the marker and ask for a new approval.',
  AMBIGUOUS:'The provider may or may not have accepted the transaction. Do not resubmit. Look the txId up read-only: if it is seen run confirm; if it is not seen after the ttl slot and the seed is unspent, archive the marker and ask for a new approval.'};
export function categoryReport(category,diagnostic) {
  return 'SUBMIT RESULT: '+category+(diagnostic?' '+JSON.stringify(diagnostic):'')+'\n'+(GUIDANCE[category]??'');
}
function updateMarker(path,patch) {
  // Rewrites the existing 0600 marker in place (same inode and mode) and flushes it; the marker is never replaced or deleted.
  const next=JSON.stringify({...JSON.parse(readFileSync(path,'utf8')),...patch},null,1);
  const fd=openSync(path,'r+');
  try {ftruncateSync(fd,0);writeFileSync(fd,next,{flag:'r+'});fsyncSync(fd);} finally {closeSync(fd);}
}

function writeNew(path,text) {
  // O_EXCL + 0600, flushed before returning, so an existing file is never overwritten and a marker survives a crash.
  const fd=openSync(path,'wx',0o600);
  try {writeFileSync(fd,text);fsyncSync(fd);} finally {closeSync(fd);}
}

export function reconcileInstructions(markerPath,marker) {
  return ['RECONCILE_REQUIRED: an attempt marker exists at '+markerPath+' (txId '+marker.txId+', validity ends at slot '+marker.validToSlot+').',
    'Do not build or submit again. Reconcile is read-only:',
    '  1. Look the txId up on a Preprod explorer or via the engine provider. If it is seen, run `node verification/E02/owner-keyfile.mjs confirm` (read-only: no key, never submits) to wait for depth >= 2 and write the public descriptor; do not resubmit.',
    '  2. If it is not seen, the ttl slot has passed and the seed/input is still unspent, the operator may archive the marker manually',
    '     (mv the file; never delete evidence) and start a new, separately approved attempt.'].join('\n');
}

async function ask(prompt,expected,question) {
  const answer=String(await prompt(question)).trim();
  return answer===expected;
}

// One signing round: confirmation -> sign -> independent check -> confirmation -> marker -> one submit.
export async function signAndSubmit({kind,draft,runtime,keyMaterial,ownerKeyHash,prompt,out,runtimeDir,provider,markerName,signWitness,markerExtra={},
  produceSigned,signerLabel='owner',reconcile=reconcileInstructions}) {
  const txId=String(deserializeTx(draft.unsignedTxCborHex).getId()),tag=txId.slice(0,16);
  const markerPath=join(runtimeDir,markerName);
  if(!await ask(prompt,'SIGN '+tag,`Type "SIGN ${tag}" to sign this exact ${kind} transaction (anything else exits): `))stop('DECLINED','Declined at SIGN: nothing was signed or submitted');
  // A Pay is signed by the delegate signer process (produceSigned); owner actions add one witness here.
  const signed=produceSigned?await produceSigned():
    await runtime.owner.assemble(draft,await (signWitness??(unsigned=>signWitnesses(keySigner(keyMaterial),unsigned)))(draft.unsignedTxCborHex));
  checkSigned({signedCborHex:signed,draft,ownerKeyHash});
  out(`signed body is byte-identical to the reviewed body; one ${signerLabel} key witness present (txId ${txId})`);
  if(!await ask(prompt,'SUBMIT '+tag,`Type "SUBMIT ${tag}" to broadcast (anything else exits without submitting): `))stop('DECLINED','Declined at SUBMIT: nothing was submitted');
  // A submission after the window closes cannot succeed, so refuse before any marker or broadcast.
  const tipSlot=BigInt((await provider.context()).point.slot);
  if(tipSlot>=BigInt(draft.validToSlot)-EXPIRY_MARGIN_SLOTS)stop('EXPIRED','The validity window is closing or closed (tip slot '+tipSlot+', ttl slot '+draft.validToSlot+'). Nothing was submitted and no marker was written. Start again from the beginning.');
  const marker={...markerExtra,kind,txId,signedCborSha256:sha256(signed),validFromSlot:String(deserializeTx(signed).body().validityStartInterval()),validToSlot:draft.validToSlot,writtenAtUtc:new Date().toISOString()};
  writeNew(markerPath,JSON.stringify(marker,null,1));
  // Exactly one submission attempt, never retried. The provider reports what it knows: NOT_SUBMITTED (the POST was never sent),
  // REJECTED (a 4xx with the reason), ACKNOWLEDGED (200 with the expected txId) or AMBIGUOUS (anything else once the POST began).
  let result;
  try {result=provider.submitWithOutcome?await provider.submitWithOutcome(signed,txId):{outcome:'ACKNOWLEDGED',txId:await provider.submit(signed)};}
  catch(error) {result={outcome:'AMBIGUOUS',diagnostic:error?.diagnostic};}
  if(result.outcome==='ACKNOWLEDGED'&&result.txId!==txId)result={outcome:'AMBIGUOUS',diagnostic:{stage:'submit',kind:'malformed',reason:'acknowledgement differs from the expected transaction id'}};
  const category=['NOT_SUBMITTED','REJECTED','ACKNOWLEDGED','AMBIGUOUS'].includes(result.outcome)?result.outcome:'AMBIGUOUS';
  const diagnostic=sanitizeDiagnostic(result.diagnostic);
  updateMarker(markerPath,{submitOutcome:{category,diagnostic,atUtc:new Date().toISOString()}});
  if(category!=='ACKNOWLEDGED')stop('RECONCILE_REQUIRED',categoryReport(category,diagnostic)+'\n'+reconcile(markerPath,marker));
  out('submitted '+txId);
  return {txId,markerPath,marker};
}

export async function pollUntil(check,{intervalMs,timeoutMs,sleep=delay}) {
  const deadline=Date.now()+timeoutMs;
  for(;;) {
    let done=false;
    try {done=await check();} catch {/* transient provider failure: keep waiting, never resubmit */}
    if(done)return true;
    if(Date.now()>=deadline)return false;
    await sleep(intervalMs);
  }
}

const summaryLines=(report,extra)=>Object.entries({...extra,...report}).map(([k,x])=>'  '+k+': '+(typeof x==='string'?x:JSON.stringify(x)));

// ---------------------------------------------------------------------------------------------------------------
// A4 Create
// ---------------------------------------------------------------------------------------------------------------
// Fresh unsigned Create, built and verified exactly as `create` does. Needs no key; used by `create` and the read-only `diagnose`.
async function prepareCreate(o,expectedOwner) {
  const a=o.allocation,ownerKeyHash=hex(v.addressBytes(a.ownerAddress).slice(1,29));
  if(ownerKeyHash!==expectedOwner)stop('INVALID_INPUT','The allocation owner is not the expected owner');
  if(a.principal!=='25000000'&&!o.allowOtherAmounts||a.reserve!=='5000000'&&!o.allowOtherAmounts)stop('INVALID_INPUT','A4 is 25 tADA principal plus 5 tADA reserve');
  if(a.seedRef===o.manifest.e07dAccountRef||a.seedRef===a.ownerFeeHeadroomRef||a.seedRef===a.ownerCollateralRef||a.seedRef===o.manifest.e07dSeedRef)stop('INVALID_INPUT','The seed is a preserved or E07-D reference');
  const ownerAddress=v.enterpriseAddress(ownerKeyHash);
  const runtime=createEngineRuntime({ownerKeyHash,provider:o.provider,scripts:o.scripts,descriptors:[],clock:o.clock,signer:null,delegateFunds:null});
  const [seed,collateral]=await o.provider.resolve([a.seedRef,a.ownerCollateralRef]);
  const seedCbor=utxoCbor(seed,ownerAddress),collateralCbor=utxoCbor(collateral,ownerAddress);
  // Only the seed is offered as a fee input, so preserved collateral and fee headroom can never be spent.
  const built=await runtime.owner.build({descriptor:null,ownerAction:{kind:'Create',ownerKeyHash,seedRef:a.seedRef,principal:a.principal,reserve:a.reserve},
    walletUtxos:[seedCbor],changeAddress:ownerAddress,collateralUtxos:[collateralCbor]});
  const instance=await o.scripts.derive(ownerKeyHash,a.seedRef),ctx=await o.provider.context();
  const report=verifyCreate({draft:built.draft,inputCbor:[seedCbor],collateralCbor:[collateralCbor],nowSlot:ctx.point.slot,expect:{ownerAddress,ownerKeyHash,seedRef:a.seedRef,
    ownerCollateralRef:a.ownerCollateralRef,ownerFeeHeadroomRef:a.ownerFeeHeadroomRef,e07dSeedRef:o.manifest.e07dSeedRef,e07dScriptHash:o.manifest.e07dScriptHash,
    scriptHash:instance.scriptHash,scriptAddress:instance.address,principal:a.principal,reserve:a.reserve}});
  return {runtime,built,report,instance,ownerKeyHash,ctx};
}

export async function runCreate(o) {
  const out=o.out??(()=>{}),expectedOwner=o.expectedOwnerKeyHash??EXPECTED_OWNER_PKH;
  const markerPath=join(o.runtimeDir,'e02p-a4-attempt.json'),descriptorPath=join(o.runtimeDir,'e02p-descriptor.json');
  if(existsSync(markerPath))stop('RECONCILE_REQUIRED',reconcileInstructions(markerPath,JSON.parse(readFileSync(markerPath,'utf8'))));
  if(existsSync(descriptorPath))stop('INVALID_INPUT','A descriptor already exists at '+descriptorPath+'; refusing to create a second account');
  const a=o.allocation;
  if(deriveSigningKeyHash(o.keyMaterial)!==expectedOwner)stop('INVALID_INPUT','The signing key does not derive the expected owner key hash');
  const {runtime,built,report,instance,ownerKeyHash}=await prepareCreate(o,expectedOwner);
  out('A4 Create, fresh build verified. Review before typing anything:');
  summaryLines(report,{accountId:'preprod:'+instance.scriptHash+'.5750',signer:ownerKeyHash,collateralRef:a.ownerCollateralRef}).forEach(out);
  const descriptor=v.schemas.descriptor.parse(await runtime.descriptorForDraft(built.draft));
  const sent=await signAndSubmit({kind:'Create',draft:built.draft,runtime,keyMaterial:o.keyMaterial,ownerKeyHash,prompt:o.prompt,out,runtimeDir:o.runtimeDir,provider:o.provider,markerName:'e02p-a4-attempt.json',signWitness:o.signWitness,markerExtra:{descriptor}});
  const confirmed=await pollUntil(()=>o.provider.verifyCreation(descriptor),o.poll??{intervalMs:15000,timeoutMs:1200000});
  if(!confirmed)stop('PENDING_CONFIRMATION','Not yet confirmed at depth >= 2. The transaction was submitted once; do not resubmit. '+reconcileInstructions(markerPath,sent.marker));
  writeNew(descriptorPath,JSON.stringify(descriptor,null,1));
  out('confirmed at depth >= 2; public descriptor written to '+descriptorPath);
  return {txId:sent.txId,descriptor,descriptorPath};
}

// Read-only operator diagnostic: no key, no prompt, no submit. Identity reads, a fresh verified Create, and an evaluation-only POST.
export async function diagnoseCreate(o) {
  const out=o.out??(()=>{}),expectedOwner=o.expectedOwnerKeyHash??EXPECTED_OWNER_PKH;
  const markerPath=join(o.runtimeDir,'e02p-a4-attempt.json');
  if(existsSync(markerPath))stop('RECONCILE_REQUIRED','A live attempt marker exists, so diagnose refuses. '+reconcileInstructions(markerPath,JSON.parse(readFileSync(markerPath,'utf8'))));
  const steps=o.provider.identityProbe?await o.provider.identityProbe():[];
  for(const step of steps)out('identity '+step.path+': '+(step.ok?'ok':'FAILED '+JSON.stringify(sanitizeDiagnostic(step.diagnostic))));
  if(steps.some(step=>!step.ok))out('identity reads failed: a later submit would end as NOT_SUBMITTED');
  const {built,report}=await prepareCreate(o,expectedOwner);
  out('fresh Create built and verified (nothing was signed or sent):');
  summaryLines(report,{}).forEach(out);
  let evaluation;
  try {
    const ctx=await o.provider.context(),actions=await ctx.environment.evaluator.evaluateTx(built.draft.unsignedTxCborHex); // evaluation only, one POST, no retry
    evaluation=actions.map(x=>({tag:x.tag,index:x.index,mem:x.budget.mem,steps:x.budget.steps}));
    out('evaluation ex-units: '+JSON.stringify(evaluation));
  } catch(error) {
    evaluation={failed:sanitizeDiagnostic(error?.diagnostic)??{reason:'evaluation failed without a diagnostic'}};
    out('evaluation FAILED: '+JSON.stringify(evaluation.failed));
  }
  return {identity:steps.map(step=>({path:step.path,ok:step.ok,diagnostic:sanitizeDiagnostic(step.diagnostic)})),report,evaluation};
}

// Read-only recovery after a submitted Create: no key, no prompt, never submits.
export async function confirmCreate(o) {
  const out=o.out??(()=>{}),expectedOwner=o.expectedOwnerKeyHash??EXPECTED_OWNER_PKH;
  const markerPath=join(o.runtimeDir,'e02p-a4-attempt.json'),descriptorPath=join(o.runtimeDir,'e02p-descriptor.json');
  if(!existsSync(markerPath))stop('INVALID_INPUT','There is no attempt marker at '+markerPath+'; nothing to confirm');
  if(existsSync(descriptorPath))stop('INVALID_INPUT','A descriptor already exists at '+descriptorPath);
  let marker;try {marker=JSON.parse(readFileSync(markerPath,'utf8'));} catch {stop('INVALID_INPUT','The attempt marker is not valid JSON');}
  if(marker.kind!=='Create'||!marker.descriptor)stop('INVALID_INPUT','The attempt marker has no Create descriptor to confirm');
  const descriptor=v.schemas.descriptor.parse(marker.descriptor);
  if(descriptor.ownerKeyHash!==expectedOwner||descriptor.seedRef!==o.seedRef||descriptor.creationTxId!==marker.txId)stop('INVALID_INPUT','The marker descriptor is not this owner, seed and transaction');
  const confirmed=await pollUntil(()=>o.provider.verifyCreation(descriptor),o.poll??{intervalMs:15000,timeoutMs:1200000});
  if(!confirmed)stop('PENDING_CONFIRMATION','Still not confirmed at depth >= 2. Nothing was submitted by this command. Run confirm again later; do not resubmit.');
  writeNew(descriptorPath,JSON.stringify(descriptor,null,1));
  out('confirmed at depth >= 2; public descriptor written to '+descriptorPath);
  return {txId:marker.txId,descriptor,descriptorPath};
}

// Operator helper: stamp expiryMs = now + 48 h into the grant file (outside the repo, kept 0600) and print it in UTC.
// Run right before diagnose-set and again right before set, because the approved expiry is 48 h from the set run.
export const GRANT_EXPIRY_MS=172800000;
export function setGrantExpiry(path,nowMs=Date.now()) {
  const full=resolve(path),repoRoot=resolve(import.meta.dirname,'../..');
  if(full===repoRoot||full.startsWith(repoRoot+'/'))stop('INVALID_INPUT','The grant file must be outside the repository');
  const st=lstatSync(full);
  if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077)!==0)stop('INVALID_INPUT','The grant file must be a regular file with mode 0600');
  const grant=JSON.parse(readFileSync(full,'utf8'));
  if(typeof grant!=='object'||grant===null||!('expiryMs' in grant))stop('INVALID_GRANT','The grant file has no expiryMs field');
  grant.expiryMs=String(BigInt(nowMs)+BigInt(GRANT_EXPIRY_MS));
  writeFileSync(full,JSON.stringify(grant,null,1));
  const line='expiryMs '+grant.expiryMs+' = '+new Date(Number(grant.expiryMs)).toISOString()+' (now + 48 h)';
  console.log(line);
  return line;
}

// ---------------------------------------------------------------------------------------------------------------
// A5 Set (prepared; not run until the TL approves a grant file)
// ---------------------------------------------------------------------------------------------------------------
// Fresh unsigned Set, built and verified exactly as `set` does. Needs no key; used by `set` and the read-only `diagnose-set`.
export async function prepareSet(o,expectedOwner) {
  const a=o.allocation;
  const ownerKeyHash=hex(v.addressBytes(a.ownerAddress).slice(1,29));
  if(ownerKeyHash!==expectedOwner)stop('INVALID_INPUT','The allocation owner is not the expected owner');
  const delegateKeyHash=hex(blake.blake2b(Buffer.from(a.delegateVkeyCborHex.slice(4),'hex'),undefined,28));
  const grant=validateGrant(o.grant,{ownerKeyHash,delegateKeyHash,expectedDelegatePrefix:o.expectedDelegatePrefix,nowMs:o.clock().toString()});
  const refs=[grant.feeRef,grant.collateralRef];
  // Preserved: the owner fee headroom, the E07-D account and seed, and the delegate's own Pay UTxOs (the allocation's feeRef and collateralRef).
  if(refs.some(r=>r===a.ownerFeeHeadroomRef||r===a.feeRef||r===a.collateralRef||r===o.manifest.e07dAccountRef||r===o.manifest.e07dSeedRef))stop('INVALID_INPUT','The grant names a preserved, delegate Pay or E07-D reference');
  const descriptor=v.schemas.descriptor.parse(o.descriptor);
  if(descriptor.ownerKeyHash!==ownerKeyHash||descriptor.seedRef!==a.seedRef)stop('INVALID_INPUT','The descriptor is not this owner and seed');
  const ownerAddress=v.enterpriseAddress(ownerKeyHash);
  const runtime=createEngineRuntime({ownerKeyHash,provider:o.provider,scripts:o.scripts,descriptors:[descriptor],clock:o.clock,signer:null,delegateFunds:null});
  const account=await runtime.owner.read(descriptor.accountId);
  const [fee,collateral]=await o.provider.resolve(refs);
  const feeCbor=utxoCbor(fee,ownerAddress),collateralCbor=utxoCbor(collateral,ownerAddress);
  const action={kind:'Set',limit:grant.limit,delegate:grant.delegate,cap:grant.cap,merchant:grant.merchant,expiryMs:grant.expiryMs};
  const built=await runtime.owner.build({descriptor,ownerAction:action,walletUtxos:[feeCbor],changeAddress:ownerAddress,collateralUtxos:[collateralCbor]});
  const [stateUtxo]=await o.provider.resolve([account.stateRef]),instance=await o.scripts.verify(descriptor),ctx=await o.provider.context();
  const stateCbor=Buffer.from(Cbor.encode(new CborArray([new CborArray([new CborBytes(Buffer.from(stateUtxo.txHash,'hex')),new CborUInt(stateUtxo.outputIndex)]),
    new CborArray([new CborBytes(Buffer.from(v.addressBytes(stateUtxo.address))),new CborUInt(stateUtxo.value.lovelace)])])).toBuffer()).toString('hex');
  const upperTimeMs=String(BigInt(ctx.era.zeroTimeMs)+(BigInt(built.draft.validToSlot)-BigInt(ctx.era.zeroSlot))*BigInt(ctx.era.slotLengthMs));
  const verifyArgs={draft:built.draft,inputCbor:[feeCbor],collateralCbor:[collateralCbor],stateCbor,action,account,nowSlot:ctx.point.slot,
    expect:{ownerAddress,ownerKeyHash,accountId:descriptor.accountId,feeRefs:[grant.feeRef],collateralRef:grant.collateralRef,ownerFeeHeadroomRef:a.ownerFeeHeadroomRef,
      ownerCollateralRef:a.ownerCollateralRef,e07dSeedRef:o.manifest.e07dSeedRef,e07dScriptHash:o.manifest.e07dScriptHash,scriptHash:instance.scriptHash,
      scriptAddress:instance.address,upperTimeMs}};
  const report=verifySet(verifyArgs);
  return {runtime,built,report,descriptor,account,grant,ownerKeyHash,instance,action,verifyArgs};
}

export async function runSet(o) {
  const out=o.out??(()=>{}),expectedOwner=o.expectedOwnerKeyHash??EXPECTED_OWNER_PKH;
  const markerPath=join(o.runtimeDir,'e02p-a5-attempt.json');
  if(existsSync(markerPath))stop('RECONCILE_REQUIRED',reconcileInstructions(markerPath,JSON.parse(readFileSync(markerPath,'utf8'))));
  if(deriveSigningKeyHash(o.keyMaterial)!==expectedOwner)stop('INVALID_INPUT','The signing key does not derive the expected owner key hash');
  const {runtime,built,report,descriptor,account,grant,ownerKeyHash}=await prepareSet(o,expectedOwner);
  out('A5 Set, fresh build verified. Grant: '+JSON.stringify({limit:grant.limit,cap:grant.cap,delegate:grant.delegate,merchant:grant.merchant,expiryMs:grant.expiryMs}));
  summaryLines(report,{accountId:descriptor.accountId,signer:ownerKeyHash,expiryUtc:new Date(Number(grant.expiryMs)).toISOString()}).forEach(out);
  const sent=await signAndSubmit({kind:'Set',draft:built.draft,runtime,keyMaterial:o.keyMaterial,ownerKeyHash,prompt:o.prompt,out,runtimeDir:o.runtimeDir,provider:o.provider,markerName:'e02p-a5-attempt.json',signWitness:o.signWitness});
  const confirmed=await pollUntil(async()=>{const next=await runtime.owner.read(descriptor.accountId);
    return next.confidence==='confirmed'&&next.policy.enabled===true&&next.policy.delegateKeyHash===grant.delegate&&next.policy.cap===grant.cap&&next.policy.ceiling===grant.limit&&
      next.policy.payTo===grant.merchant&&next.policy.expiryMs===grant.expiryMs&&next.stateRef!==account.stateRef;},
    o.poll??{intervalMs:15000,timeoutMs:1200000});
  if(!confirmed)stop('PENDING_CONFIRMATION','Set not yet confirmed. It was submitted once; do not resubmit. '+reconcileInstructions(markerPath,sent.marker));
  out('Set confirmed on the canonical chain');
  return {txId:sent.txId};
}

// Read-only A5 preview: no key, no prompt, no submit. Same build and verification as `set`, plus one evaluation-only POST.
export async function diagnoseSet(o) {
  const out=o.out??(()=>{}),expectedOwner=o.expectedOwnerKeyHash??EXPECTED_OWNER_PKH;
  const markerPath=join(o.runtimeDir,'e02p-a5-attempt.json');
  if(existsSync(markerPath))stop('RECONCILE_REQUIRED','A live A5 attempt marker exists, so diagnose-set refuses. '+reconcileInstructions(markerPath,JSON.parse(readFileSync(markerPath,'utf8'))));
  const steps=o.provider.identityProbe?await o.provider.identityProbe():[];
  for(const step of steps)out('identity '+step.path+': '+(step.ok?'ok':'FAILED '+JSON.stringify(sanitizeDiagnostic(step.diagnostic))));
  const {built,report,descriptor,account,grant,ownerKeyHash}=await prepareSet(o,expectedOwner);
  out('fresh Set built and verified (nothing was signed or sent). Grant: '+JSON.stringify({limit:grant.limit,cap:grant.cap,delegate:grant.delegate,merchant:grant.merchant,expiryMs:grant.expiryMs,
    feeRef:grant.feeRef,collateralRef:grant.collateralRef}));
  summaryLines(report,{accountId:descriptor.accountId,signer:ownerKeyHash,spentStateRef:account.stateRef,expiryUtc:new Date(Number(grant.expiryMs)).toISOString()}).forEach(out);
  let evaluation;
  try {
    const ctx=await o.provider.context(),actions=await ctx.environment.evaluator.evaluateTx(built.draft.unsignedTxCborHex); // evaluation only, one POST, no retry
    evaluation=actions.map(x=>({tag:x.tag,index:x.index,mem:x.budget.mem,steps:x.budget.steps}));
    out('evaluation ex-units: '+JSON.stringify(evaluation));
  } catch(error) {
    evaluation={failed:sanitizeDiagnostic(error?.diagnostic)??{reason:'evaluation failed without a diagnostic'}};
    out('evaluation FAILED: '+JSON.stringify(evaluation.failed));
  }
  // Exit non-zero on any failed identity read or evaluation, after everything has been printed.
  const failed=[...(steps.some(step=>!step.ok)?['identity reads']:[]),...(evaluation.failed?['evaluation']:[])];
  if(failed.length)stop('DIAGNOSE_FAILED','diagnose-set failed: '+failed.join(' and ')+'. Do not run set until this is resolved.');
  return {identity:steps.map(step=>({path:step.path,ok:step.ok,diagnostic:sanitizeDiagnostic(step.diagnostic)})),report,evaluation,grant};
}

// ---------------------------------------------------------------------------------------------------------------
// CLI: operator shell only. Usage: node verification/E02/owner-keyfile.mjs create | confirm | diagnose | set-expiry --grant FILE | diagnose-set --grant FILE | set --grant FILE
// Env: WP_E02P_ALLOCATION, WP_OWNER_KEY_FILE (0600, outside repo), WP_RUNTIME_DIR (outside repo), BLOCKFROST_PROJECT_ID (never printed),
//      WP_OWNER_DESCRIPTOR (set only). The module itself is never imported with side effects.
// ---------------------------------------------------------------------------------------------------------------
export async function main(argv=process.argv.slice(2),env=process.env) {
  const action=argv[0];
  if(action==='set-expiry') { // local file edit only: no key, no provider, no credential
    const grantPath=argv[argv.indexOf('--grant')+1];
    if(argv.indexOf('--grant')<0||!grantPath)stop('INVALID_INPUT','set-expiry requires --grant FILE');
    setGrantExpiry(grantPath);
    return;
  }
  if(!['create','set','confirm','diagnose','diagnose-set'].includes(action))stop('INVALID_INPUT','Usage: owner-keyfile.mjs create | confirm | diagnose | set-expiry --grant FILE | diagnose-set --grant FILE | set --grant FILE');
  const need=n=>env[n]?.trim()||stop('INVALID_INPUT',n+' is not set');
  const repoRoot=resolve(import.meta.dirname,'../..');
  const allocation=JSON.parse(readFileSync(need('WP_E02P_ALLOCATION'),'utf8')),projectId=need('BLOCKFROST_PROJECT_ID');
  const runtimeDir=resolve(need('WP_RUNTIME_DIR'));
  if(runtimeDir===repoRoot||runtimeDir.startsWith(repoRoot+'/'))stop('INVALID_INPUT','WP_RUNTIME_DIR must be outside the repository');
  const keyMaterial=action==='confirm'||action==='diagnose'||action==='diagnose-set'?null:loadExternalSigningKey(need('WP_OWNER_KEY_FILE'),repoRoot,EXPECTED_OWNER_PKH); // confirm, diagnose and diagnose-set load no key
  const blueprint=readFileSync(join(repoRoot,'blueprint/warppact-v1.json'),'utf8'),blueprintHash=sha256(blueprint);
  if(blueprintHash!==REVIEWED_BLUEPRINT_SHA256)stop('INVALID_INPUT','The blueprint is not the G1 publication');
  const m=JSON.parse(readFileSync(join(repoRoot,'release/preprod/manifest-v1.json'),'utf8'));
  const manifest={e07dSeedRef:m.parameters.seedRef,e07dScriptHash:m.appliedScriptHash,e07dAccountRef:m.creationTxId+'#0'};
  const profile={network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:allocation.genesisHash,checkpoint:allocation.checkpoint,projectId,
    genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:OWNER_TTL_SLOTS}};
  const provider=createBlockfrostProvider(profile);
  if(action==='confirm') {
    await confirmCreate({provider,runtimeDir,seedRef:allocation.seedRef,out:l=>console.error(l)});
    return;
  }
  const scripts=await createScriptSource({blueprint,blueprintHash,network:'preprod',genesisHash:provider.genesisHash});
  if(action==='diagnose') {
    await diagnoseCreate({allocation,manifest,provider,scripts,clock:()=>BigInt(Date.now()),runtimeDir,out:l=>console.error(l)});
    return;
  }
  if(action==='diagnose-set') {
    const grantPath=argv[argv.indexOf('--grant')+1];
    if(argv.indexOf('--grant')<0||!grantPath)stop('INVALID_INPUT','diagnose-set requires --grant FILE');
    await diagnoseSet({allocation,manifest,provider,scripts,clock:()=>BigInt(Date.now()),runtimeDir,out:l=>console.error(l),
      grant:JSON.parse(readFileSync(resolve(grantPath),'utf8')),descriptor:JSON.parse(readFileSync(need('WP_OWNER_DESCRIPTOR'),'utf8'))});
    return;
  }
  const {createInterface}=await import('node:readline/promises');
  const rl=createInterface({input:process.stdin,output:process.stderr});
  const common={allocation,manifest,provider,scripts,clock:()=>BigInt(Date.now()),keyMaterial,runtimeDir,out:l=>console.error(l),prompt:q=>rl.question(q)};
  try {
    if(action==='create')await runCreate(common);
    else {
      const grantPath=argv[argv.indexOf('--grant')+1];
      if(argv.indexOf('--grant')<0||!grantPath)stop('INVALID_INPUT','set requires --grant FILE (the grant file the TL approved at A5)');
      await runSet({...common,grant:JSON.parse(readFileSync(resolve(grantPath),'utf8')),descriptor:JSON.parse(readFileSync(need('WP_OWNER_DESCRIPTOR'),'utf8'))});
    }
  } finally {rl.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    console.error(error instanceof OperatorError||error instanceof v.ContractError?`[${error.code}] ${error.message}`:`[ERROR] operation failed (details withheld to avoid printing secrets)`);
    process.exit(error instanceof OperatorError&&['DECLINED','INVALID_INPUT','INVALID_GRANT'].includes(error.code)?2:1);
  });
}
