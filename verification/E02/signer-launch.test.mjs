import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,createHmac} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildOnce} from './fixtures.mjs';
await buildOnce(); // includes the gateway package
// Generated keys, temporary directories and a fake chain only. No network, no real key, nothing can reach Preprod.
const v=await import('../../shared/v1/dist/index.js');
const e=await import('../../off-chain/engine/dist/index.js');
const fixtures=await import('./fixtures.mjs');
const {deserializeTx}=await import('@meshsdk/core-cst');
const {blake2b}=await import('blakejs');
const k=await import('./owner-keyfile.mjs');
const s=await import('./signer-launch.mjs');
const {createSignerClient}=await import('../../off-chain/gateway/dist/signer-ipc.js');
const dir=mkdtempSync(join(tmpdir(),'e02p-a6-'));

function syntheticKey() {
  const pair=generateKeyPairSync('ed25519');
  const publicKey=Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url');
  const seedHex=Buffer.from(pair.privateKey.export({format:'jwk'}).d,'base64url').toString('hex');
  return {seedHex,publicKey,keyHash:Buffer.from(blake2b(publicKey,undefined,28)).toString('hex'),material:'5820'+seedHex,
    envelope:()=>Buffer.from(JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',description:'synthetic',cborHex:'5820'+seedHex}))};
}
const ref=(h,i)=>h.repeat(32)+'#'+i;

// A created account (A4) on the fake chain, plus the delegate pool. `set()` runs the A5 Set through the real owner path.
async function harness({submitStatus=200}={}) {
  const owner=syntheticKey(),delegate=syntheticKey(),merchant=syntheticKey();
  const chain=fixtures.fakeChain();
  chain.profile.era.ttlSlots=k.OWNER_TTL_SLOTS;
  await fixtures.fixtureChainParams(chain);
  chain.setEvaluate(async body=>({result:{EvaluationResult:Object.fromEntries((await fixtures.aikenSimulate(chain,String(body),{dir}))
    .map(u=>[u.tag+':'+u.index,{memory:u.mem,steps:u.steps}]))}}));
  const ownerAddress=v.enterpriseAddress(owner.keyHash),delegateAddress=v.enterpriseAddress(delegate.keyHash),ada=q=>[{unit:'lovelace',quantity:String(q)}];
  chain.block(5);
  chain.addTx({hash:'a1'.repeat(32),outputs:[{address:ownerAddress,amount:ada(110000000)},{address:ownerAddress,amount:ada(5000000)},
    {address:ownerAddress,amount:ada(20000000)},{address:ownerAddress,amount:ada(20000000)},{address:ownerAddress,amount:ada(5000000)}]});
  chain.addTx({hash:'d0'.repeat(32),outputs:[{address:delegateAddress,amount:ada(5000000)},{address:delegateAddress,amount:ada(5000000)}]});
  for(let slot=6;slot<=12;slot++)chain.block(slot);
  const state={submits:0,payStatus:submitStatus};
  const baseFetch=chain.fetch;
  chain.profile.fetch=async(url,init={})=>{
    if(new URL(url).pathname.endsWith('/tx/submit')&&init.method==='POST') {
      state.submits++;
      if(state.payStatus!==200)return new Response('{}',{status:state.payStatus});
      const tx=deserializeTx(String(init.body)),body=tx.body(),id=String(tx.getId());
      chain.addTx({hash:id,mint:body.mint()?.size?1:0,
        inputs:body.inputs().values().map(i=>({ref:i.transactionId()+'#'+Number(i.index())})),
        outputs:body.outputs().map(o=>({address:o.address().toBech32(),
          amount:[{unit:'lovelace',quantity:o.amount().coin().toString()},...[...(o.amount().multiasset()?.entries()??[])].map(([u,q])=>({unit:String(u),quantity:q.toString()}))],
          inline_datum:o.datum()?.asInlineData()?.toCbor()??null}))});
      return new Response(JSON.stringify(id),{status:200,headers:{'content-type':'application/json'}});
    }
    return baseFetch(url,init);
  };
  const provider=e.createBlockfrostProvider({...chain.profile,fetch:chain.profile.fetch});
  const blueprint=fixtures.fixtureBlueprint();
  const scripts=await e.createScriptSource({blueprint,blueprintHash:fixtures.G1.sha256,network:'devnet',genesisHash:chain.profile.genesisHash});
  const clock=()=>BigInt(chain.profile.genesis.systemStartMs)+BigInt(chain.tip().slot)*1000n;
  const allocation={ownerAddress,delegateVkeyCborHex:'5820'+delegate.publicKey.toString('hex'),merchantAddress:v.enterpriseAddress(merchant.keyHash),
    seedRef:ref('a1',0),ownerCollateralRef:ref('a1',1),ownerFeeHeadroomRef:ref('a1',2),feeRef:ref('d0',0),collateralRef:ref('d0',1),principal:'25000000',reserve:'5000000'}; // like the live allocation, no payAmount
  const manifest={e07dSeedRef:ref('e7',0),e07dScriptHash:'0a'.repeat(28),e07dAccountRef:ref('e7',9)};
  const runtimeDir=mkdtempSync(join(dir,'rt-'));
  const lines=[],questions=[];
  const approve=async q=>{questions.push(q);const m=/Type "((?:SIGN|SUBMIT) [0-9a-f]{16})"/.exec(q);return m?m[1]:'';};
  const sleep=async()=>{chain.block(chain.tip().slot+1);};
  const poll={intervalMs:1,timeoutMs:60000,sleep};
  const ownerBase={allocation,manifest,provider,scripts,clock,keyMaterial:owner.material,runtimeDir,out:()=>{},prompt:approve,expectedOwnerKeyHash:owner.keyHash,poll};
  const created=await k.runCreate(ownerBase);
  const set=async()=>{
    const grant={limit:'10000000',cap:'3000000',delegate:delegate.keyHash,merchant:allocation.merchantAddress,expiryMs:String(clock()+172800000n),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
    await k.runSet({...ownerBase,descriptor:created.descriptor,grant,expectedDelegatePrefix:delegate.keyHash.slice(0,8)});
    chain.block(chain.tip().slot+1);chain.block(chain.tip().slot+1);
    state.submits=0;questions.length=0;
    return grant;
  };
  const common={allocation,manifest,provider,scripts,clock,descriptor:created.descriptor,runtimeDir,out:l=>lines.push(l),poll};
  return {owner,delegate,merchant,chain,allocation,manifest,provider,scripts,clock,runtimeDir,lines,questions,approve,state,set,common,created};
}
const socketDir=()=>{const path=join(mkdtempSync(join(tmpdir(),'wps-')),'s');mkdirSync(path,{mode:0o750});return path;};
const layoutFor=directory=>({signerUid:501,gatewayUid:502,agentUid:503,ipcGid:504,directory});
// Starts the real backend, worker and status server with the OS preflight replaced; the monotonic clock is under test control.
async function launch(h,config,{lines=[]}={}) {
  const secret=randomBytes(32),delegateKey=h.delegate.envelope(),mono={now:0n};
  const socketPath=join(config.layout.directory,'signer.sock');
  const service=await s.startDelegateSignerService({config,socketPath,clock:h.clock,monotonicClock:()=>mono.now,out:l=>lines.push(l),
    prepare:()=>({ipcSecret:Buffer.from(secret),delegateKey})});
  return {service,secret,delegateKey,mono,socketPath};
}

test('A6 config: built only from the confirmed post-Set account and the delegate Pay UTxOs',async()=>{
  const h=await harness(),layout=layoutFor(socketDir());
  await assert.rejects(s.buildSignerConfig({...h.common,layout}),{code:'NOT_READY'});
  const grant=await h.set();
  const config=await s.buildSignerConfig({...h.common,layout});
  const account=config.accounts[h.created.descriptor.accountId];
  assert.equal(account.delegateKeyHash,h.delegate.keyHash);assert.equal(account.payTo,h.allocation.merchantAddress);assert.equal(account.expiryMs,grant.expiryMs);
  assert.deepEqual(config.pool,{feeRefs:[h.allocation.feeRef],collateralRef:h.allocation.collateralRef});
  assert.equal(config.era.ttlSlots,'120');assert.ok(!config.source.stateRef.startsWith(h.created.txId));
  for(const [name,change] of [['owner headroom as fee',{feeRef:h.allocation.ownerFeeHeadroomRef}],['E07-D as collateral',{collateralRef:h.manifest.e07dAccountRef}],['owner ref as fee',{feeRef:ref('a1',4)}]])
    await assert.rejects(s.buildSignerConfig({...h.common,allocation:{...h.allocation,...change},layout}),{code:'INVALID_INPUT'},name);
});

test('A6 launcher: the real preflight refuses a wrong user, an inherited variable and a wrongly placed socket',async()=>{
  const directory=socketDir(),layout=layoutFor(directory);
  const config={layout,accounts:{},pool:{feeRefs:[],collateralRef:''},era:{}};
  const socketPath=join(directory,'signer.sock');
  await assert.rejects(s.startDelegateSignerService({config,socketPath:join(directory,'..','signer.sock')}),{code:'INVALID_INPUT'});
  await assert.rejects(s.startDelegateSignerService({config,socketPath,self:{uid:999,gid:20,groups:[],env:{}}}),error=>error.code==='INVALID_INPUT'&&/not running as the signer user/.test(error.message));
  await assert.rejects(s.startDelegateSignerService({config,socketPath,self:{uid:501,gid:20,groups:[],env:{BLOCKFROST_PROJECT_ID:'preprodSECRET'}}}),
    error=>/inherited BLOCKFROST_PROJECT_ID/.test(error.message)&&!error.message.includes('preprodSECRET'));
  await assert.rejects(s.startDelegateSignerService({config,socketPath,self:{uid:501,gid:20,groups:[],env:{}}}),/signer directory/);
  assert.ok(!existsSync(socketPath)&&!existsSync(s.statusSocketPath(socketPath)));
});

test('A6 status: BUSY for the full 241 s then READY, authenticated both ways, replay and stale requests dropped',async()=>{
  const h=await harness();await h.set();
  const config=await s.buildSignerConfig({...h.common,layout:layoutFor(socketDir())}),lines=[];
  const live=await launch(h,config,{lines});
  const statusPath=s.statusSocketPath(live.socketPath);
  try {
    assert.ok(live.delegateKey.every(byte=>byte===0),'key bytes wiped');
    assert.equal(statSync(statusPath).mode&0o777,0o660);assert.equal(statSync(live.socketPath).mode&0o777,0o660);
    const before=await s.signerHealth({socketPath:live.socketPath,secret:live.secret,clock:h.clock});
    assert.equal(before.state,'BUSY');assert.equal(BigInt(before.quarantineEndsAtMs),h.clock()+241000n);
    assert.ok(lines.some(l=>l.includes(before.quarantineEndsAtUtc)));
    live.mono.now=240999n;
    assert.equal((await e.querySignerStatus({socketPath:statusPath,secret:live.secret,clock:h.clock})).state,'BUSY');
    live.mono.now=241000n;
    assert.deepEqual(await e.querySignerStatus({socketPath:statusPath,secret:live.secret,clock:h.clock}),{state:'READY'});
    // wrong secret: no answer
    await assert.rejects(e.querySignerStatus({socketPath:statusPath,secret:randomBytes(32),clock:h.clock}),{code:'PROVIDER_UNAVAILABLE'});
    // stale timestamp: no answer
    await assert.rejects(e.querySignerStatus({socketPath:statusPath,secret:live.secret,clock:()=>h.clock()-60000n}),{code:'PROVIDER_UNAVAILABLE'});
    // a recorded request replayed on a new connection (new server nonce): no answer
    const exchange=makeLine=>new Promise(done=>{
      const socket=createConnection(statusPath);let text='',sent=false;socket.setEncoding('utf8');
      socket.on('data',chunk=>{text+=chunk;const end=text.indexOf('\n');if(!sent&&end>=0){sent=true;socket.write(makeLine(JSON.parse(text.slice(0,end)).nonce)+'\n');}});
      socket.on('error',()=>{});socket.on('close',()=>done(text.split('\n').slice(1).join('').trim()));
    });
    let recorded;
    const answer=await exchange(serverNonce=>{
      const nonce='ab'.repeat(32),atMs=String(h.clock());
      const mac=createHmac('sha256',live.secret).update(['warppact-signer-status','request',serverNonce,nonce,atMs].join('\n')).digest('hex');
      return recorded=JSON.stringify({v:1,method:'status',nonce,atMs,mac});
    });
    assert.equal(JSON.parse(answer).state,'READY');
    assert.deepEqual(Object.keys(JSON.parse(answer)).sort(),['mac','state','v'],'no account or key data');
    assert.equal(await exchange(()=>recorded),'','replay dropped');
    await assert.rejects(s.startDelegateSignerService({config,socketPath:live.socketPath,clock:h.clock,prepare:()=>({ipcSecret:Buffer.from(live.secret),delegateKey:h.delegate.envelope()})}),/already listening/);
    assert.ok(existsSync(statusPath),'the running signer keeps its status socket');
    assert.ok(!lines.join('\n').includes(h.delegate.seedHex)&&!lines.join('\n').includes(live.secret.toString('hex')));
  } finally {await live.service.close();}
  // a restart is a fresh quarantine
  const again=await launch(h,config);
  try {assert.equal((await s.signerHealth({socketPath:again.socketPath,secret:again.secret,clock:h.clock})).state,'BUSY');}
  finally {await again.service.close();}
});

test('A7 pay: refused while BUSY; then one signed, confirmed Pay through the live signer socket with exact outputs',async()=>{
  const h=await harness();await h.set();
  const config=await s.buildSignerConfig({...h.common,layout:layoutFor(socketDir())});
  const live=await launch(h,config);
  const options={...h.common,smokeMode:'authorized',prompt:h.approve,signer:createSignerClient({socketPath:live.socketPath,secret:live.secret}),
    signerStatus:()=>e.querySignerStatus({socketPath:s.statusSocketPath(live.socketPath),secret:live.secret,clock:h.clock})};
  const marker=join(h.runtimeDir,s.PAY_MARKER);
  try {
    await assert.rejects(s.runPay({...options,smokeMode:undefined}),{code:'INVALID_INPUT'});
    await assert.rejects(s.runPay(options),{code:'NOT_READY'});
    assert.equal(h.questions.length,0);assert.equal(h.state.submits,0);
    live.mono.now=241000n;
    await assert.rejects(s.previewPay({...h.common,allocation:{...h.allocation,payAmount:'2000001'}}),{code:'INVALID_INPUT'});
    const preview=await s.previewPay(h.common);
    assert.equal(preview.spentAfter,'2000000');assert.equal(preview.remainingAfter,'8000000');assert.equal(h.state.submits,0);
    await assert.rejects(s.runPay({...options,prompt:async()=>''}),{code:'DECLINED'});
    assert.ok(!existsSync(marker));assert.equal(h.state.submits,0);
    const result=await s.runPay(options);
    assert.equal(h.state.submits,1);
    assert.equal(statSync(marker).mode&0o777,0o600);
    assert.equal(result.spent,'2000000');assert.equal(result.remaining,'8000000');
    assert.deepEqual(result.nextFeeRefs,[result.txId+'#2']);assert.equal(result.collateralRef,h.allocation.collateralRef);
    assert.ok(h.questions.at(-1).includes('SUBMIT '+result.txId.slice(0,16)));
    await assert.rejects(s.runPay(options),{code:'RECONCILE_REQUIRED'});assert.equal(h.state.submits,1);
    assert.ok(!h.lines.join('\n').includes(h.delegate.seedHex)&&!h.lines.join('\n').includes(live.secret.toString('hex')));
  } finally {await live.service.close();}
});

test('A7 pay: a failed submit is sent once, keeps the marker and points to confirm-pay; verifyPay refuses changed terms',async()=>{
  const h=await harness();await h.set();
  const config=await s.buildSignerConfig({...h.common,layout:layoutFor(socketDir())});
  const live=await launch(h,config);live.mono.now=241000n;
  try {
    h.state.payStatus=500;
    await assert.rejects(s.runPay({...h.common,smokeMode:'authorized',prompt:h.approve,signer:createSignerClient({socketPath:live.socketPath,secret:live.secret}),
      signerStatus:async()=>({state:'READY'})}),error=>error.code==='RECONCILE_REQUIRED'&&/AMBIGUOUS/.test(error.message)&&/confirm-pay/.test(error.message));
    assert.equal(h.state.submits,1);assert.equal(JSON.parse(readFileSync(join(h.runtimeDir,s.PAY_MARKER),'utf8')).submitOutcome.category,'AMBIGUOUS');
  } finally {await live.service.close();}
  const {draft,account,delegateKeyHash}=await s.preparePay(h.common,null);
  const instance=await h.scripts.verify(h.created.descriptor),ctx=await h.provider.context();
  const utxos=await h.provider.resolve([account.stateRef,h.allocation.feeRef,h.allocation.collateralRef]);
  const expect={accountId:account.accountId,delegateKeyHash,merchant:h.allocation.merchantAddress,amount:'2000000',feeRefs:[h.allocation.feeRef],collateralRef:h.allocation.collateralRef,
    preserved:[h.allocation.ownerFeeHeadroomRef],scriptHash:instance.scriptHash,scriptAddress:instance.address,e07dScriptHash:h.manifest.e07dScriptHash,
    upperTimeMs:String(BigInt(ctx.era.zeroTimeMs)+(BigInt(draft.validToSlot)-BigInt(ctx.era.zeroSlot))*BigInt(ctx.era.slotLengthMs))};
  const args={draft,account,utxos,expect};
  assert.equal(s.verifyPay(args).checks,'all passed');
  for(const [name,change] of [['amount',{amount:'2000001'}],['merchant',{merchant:v.enterpriseAddress(h.owner.keyHash)}],['preserved',{preserved:[h.allocation.feeRef]}],
    ['fee refs',{feeRefs:[ref('d0',1)]}],['collateral',{collateralRef:ref('d0',0)}],['delegate',{delegateKeyHash:h.owner.keyHash}],['script',{scriptHash:'0b'.repeat(28)}]])
    assert.throws(()=>s.verifyPay({...args,expect:{...expect,...change}}),undefined,name);
});

test('client side loads ipc.key from beside the socket and refuses a world-readable one',()=>{
  const directory=socketDir(),path=join(directory,'ipc.key');
  writeFileSync(path,'ab'.repeat(32),{mode:0o640});chmodSync(path,0o640);
  assert.equal(s.ipcSecretFor(join(directory,'signer.sock')).length,32);
  chmodSync(path,0o644);assert.throws(()=>s.ipcSecretFor(join(directory,'signer.sock')));
});
