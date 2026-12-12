// E03-P wiring, offline: real engine, real E02 signer and IPC over a synthetic Preprod-shaped chain.
// Synthetic key, in-process fake provider, no network. This is not E03-P evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,statSync,writeFileSync,chmodSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createServer} from 'node:net';
import {blake2b} from 'blakejs';
import {buildOnce,fakeChain,fixtureBlueprint,fixtureChainParams,aikenSimulate,G1} from '../../../verification/E02/fixtures.mjs';

// The E02 fixtures resolve paths from the repository root; `npm test` starts in the package.
process.chdir(new URL('../../..',import.meta.url).pathname);
await buildOnce();
const v=await import('@warppact/v1'),f=await import('@warppact/v1/testing'),e=await import('@warppact/engine');
const c=await import('../dist/index.js');
const {startSignerWorker,createSignerClient}=await import('@warppact/gateway');
const T=c.PROBE_TERMS,enc=value=>new TextEncoder().encode(JSON.stringify(value));
// Preprod slot config: zero time 1655769600000 at slot 86400.
const SYSTEM_START=1654041600000n,SLOT_ZERO=1655769600000n-86400000n,NOW=1797163000000n;
const slotOf=ms=>Number((ms-SLOT_ZERO)/1000n);

async function stack() {
  const pair=generateKeyPairSync('ed25519');
  const publicKey=Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url');
  const seed=Buffer.from(pair.privateKey.export({format:'jwk'}).d,'base64url');
  const keyHash=Buffer.from(blake2b(publicKey,undefined,28)).toString('hex');
  const delegateKey=Buffer.from(JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',cborHex:'5820'+seed.toString('hex')}));
  const chain=fakeChain({systemStartMs:SLOT_ZERO,epochLength:432000});
  await fixtureChainParams(chain);
  const work=mkdtempSync(join(tmpdir(),'e03p-'));
  chain.setEvaluate(async body=>({result:{EvaluationResult:Object.fromEntries((await aikenSimulate(chain,String(body),{dir:work}))
    .map(u=>[u.tag+':'+u.index,{memory:u.mem,steps:u.steps}]))}}));
  const genesisHash=chain.profile.genesisHash;
  const scripts=await e.createScriptSource({blueprint:fixtureBlueprint(),blueprintHash:G1.sha256,network:'preprod',genesisHash});
  const instance=await scripts.derive(f.ownerKeyHash,f.seedRef),marker=instance.scriptHash+'5750';
  const ada=q=>[{unit:'lovelace',quantity:q}],delegateAddress=v.enterpriseAddress(keyHash);
  const state=[...ada('105000000'),{unit:marker,quantity:'1'}],cbor=d=>v.dataToCbor(v.datumData(d));
  const granted={...f.datum,delegate:keyHash,merchant:T.payTo,expiryMs:String(NOW+86400000n)};
  const tip=slotOf(NOW);
  chain.block(tip-20);
  chain.addTx({hash:'66'.repeat(32),mint:1,inputs:[{ref:f.seedRef,address:v.enterpriseAddress(f.ownerKeyHash),amount:ada('110000000')}],
    outputs:[{address:instance.address,amount:state,inline_datum:cbor(f.initialDatum)}]});
  chain.block(tip-19);
  chain.addTx({hash:'67'.repeat(32),inputs:[{ref:'66'.repeat(32)+'#0'}],outputs:[{address:instance.address,amount:state,inline_datum:cbor(granted)}]});
  chain.addTx({hash:'d0'.repeat(32),outputs:[{address:delegateAddress,amount:ada('5000000')},{address:delegateAddress,amount:ada('5000000')}]});
  for(let slot=tip-5;slot<=tip;slot++)chain.block(slot);
  const fetch=async(url,init)=>{
    const u=new URL(url),path=u.pathname.replace(/^\/api\/v0/,'');
    if(path==='/genesis')return new Response(JSON.stringify({network_magic:1,system_start:Number(SYSTEM_START/1000n),epoch_length:432000,slot_length:1}),{headers:{'content-type':'application/json'}});
    return chain.fetch('http://127.0.0.1/api/v1'+path+u.search,init);
  };
  const clock=()=>SLOT_ZERO+BigInt(chain.tip().slot)*1000n;
  const era={zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'90'};
  const provider=e.createBlockfrostProvider({network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',projectId:'synthetic',genesisHash,
    checkpoint:chain.profile.checkpoint,genesis:{networkMagic:1,systemStartMs:String(SYSTEM_START),epochLength:432000,slotLengthMs:'1000'},era,fetch,retry:{attempts:1}});
  const accountId='preprod:'+instance.scriptHash+'.5750';
  const pool={feeRefs:['d0'.repeat(32)+'#0'],collateralRef:'d0'.repeat(32)+'#1'};
  let monotonic=0n;
  const backend=e.createDelegateSigner({delegateKey,accounts:{[accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,
    delegateKeyHash:keyHash,payTo:T.payTo,expiryMs:granted.expiryMs}},pool,era,clock,monotonicClock:()=>monotonic});
  monotonic=241000n;
  const socketPath=join(mkdtempSync(join(tmpdir(),'e03p-ipc-')),'s.sock'),secret=Buffer.alloc(32,0x21);
  const worker=await startSignerWorker({socketPath,secret,accounts:new Set([accountId]),backend,clock});
  const signer=createSignerClient({socketPath,secret});
  const statusPath=join(dirname(socketPath),'signer-status.sock');
  const status=await e.serveSignerStatus({socketPath:statusPath,secret,backend,clock});
  const signerStatus=(override={})=>e.querySignerStatus({socketPath:statusPath,secret,clock,timeoutMs:1000,...override});
  const runtime=e.createEngineRuntime({ownerKeyHash:f.ownerKeyHash,provider,scripts,clock,delegateFunds:pool,signer,
    descriptors:[{accountId,ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,scriptHash:instance.scriptHash,blueprintHash:G1.sha256,creationTxId:'66'.repeat(32),genesisHash}]});
  const calls={sign:0,submit:0,quote:0,send:0};
  const wallet={...runtime.wallet,
    authorizePay:(d,p)=>{calls.sign++;return runtime.wallet.authorizePay(d,p);},
    submitDirect:a=>{calls.submit++;return runtime.wallet.submitDirect(a);}};
  const directory=mkdtempSync(join(tmpdir(),'e03p-state-'));
  const requestQuote=async()=>{calls.quote++;return c.createQuote(crypto.randomUUID(),{payTo:T.payTo,amount:T.amount},clock());};
  const report=c.createParameterReport({network:'preprod',point:{slot:String(tip),blockHash:'77'.repeat(32)},
    parameters:{maxTxSize:'16384',minFeeCoefficient:'44',minFeeConstant:'155381',coinsPerUtxoByte:'4310'}});
  const options={wallet,directory,accountId,spentInputs:['66'.repeat(32)+'#0'],signerStatus,requestQuote,clock,report:()=>report,
    facilitatorProfile:'synthetic',verify:async()=>{calls.send++;return {status:200,body:enc({isValid:true})};}};
  const passSlots=count=>{const from=chain.tip().slot;chain.block(from+count);chain.block(from+count+1);chain.block(from+count+2);};
  return {chain,provider,clock,wallet,runtime,options,calls,directory,worker,status,signerStatus,accountId,passSlots,
    setMonotonic:value=>{monotonic=value;},
    fallback:extra=>c.runDirectFallback({...options,observe:provider.observe,authorization:'synthetic lead reference',...extra})};
}
const run=async body=>{const s=await stack();try{await body(s);}finally{await s.status.close();await s.worker.close();}};
const file=(s,name)=>join(s.directory,name);

test('probe: one real signed attempt, one send, facilitator path recorded first and 0600',()=>run(async s=>{
  let atSend;
  const evidence=await c.runProbe({...s.options,verify:async body=>{s.calls.send++;atSend=JSON.parse(readFileSync(file(s,'facilitator.json'),'utf8'));
    const sent=JSON.parse(body);assert.equal(sent.paymentRequirements.amount,'2000000');return {status:200,body:enc({isValid:true})};}});
  assert.equal(atSend.path,'facilitator');assert.equal(atSend.txId,evidence.txId);
  assert.equal(evidence.verifyVerdict,'PASS');assert.equal(evidence.settleResult,'NOT_INVOKED');
  assert.equal(statSync(file(s,'facilitator.json')).mode&0o777,0o600);
  assert.equal(readFileSync(file(s,'facilitator.json'),'utf8').includes('signedCbor'),false);
  assert.deepEqual(s.calls,{sign:1,submit:0,quote:1,send:1});assert.equal(s.chain.submitted.length,0);
  await assert.rejects(c.runProbe(s.options),{code:'RECONCILE_REQUIRED'});
  assert.deepEqual(s.calls,{sign:1,submit:0,quote:1,send:1});
}));

test('probe: the engine refuses to submit the facilitator bytes',()=>run(async s=>{
  let signed;const wallet={...s.wallet,authorizePay:async(d,p)=>signed=await s.wallet.authorizePay(d,p)};
  await c.runProbe({...s.options,wallet});
  await assert.rejects(s.runtime.wallet.submitDirect(signed),{code:'SCOPE_DENIED'});
  assert.equal(s.chain.submitted.length,0);
}));

test('probe: a lost response stays UNKNOWN with no retry',()=>run(async s=>{
  const evidence=await c.runProbe({...s.options,verify:async()=>{s.calls.send++;throw new Error('lost');}});
  assert.equal(evidence.verifyVerdict,'UNKNOWN');assert.equal(evidence.httpStatus,null);assert.equal(s.calls.send,1);
  await assert.rejects(c.runProbe(s.options),{code:'RECONCILE_REQUIRED'});assert.equal(s.calls.send,1);
}));

test('probe: every terms mismatch and a short quote are refused before signing',()=>run(async s=>{
  const good=()=>c.createQuote(crypto.randomUUID(),{payTo:T.payTo,amount:T.amount},s.clock());
  const other=v.enterpriseAddress('33'.repeat(28));
  const altered=[
    {...good(),payTo:other},{...good(),amount:'3000000'},{...good(),asset:'other'},{...good(),network:'preview'},
    {...good(),requirements:{...good().requirements,network:'cardano:mainnet'}},
    c.createQuote(crypto.randomUUID(),{payTo:other,amount:T.amount},s.clock()),
    c.createQuote(crypto.randomUUID(),{payTo:T.payTo,amount:'3000000'},s.clock()),
    c.createQuote(crypto.randomUUID(),{payTo:T.payTo,amount:T.amount},s.clock()-61000n),
  ];
  for(const quote of altered)await assert.rejects(c.runProbe({...s.options,requestQuote:async()=>quote}));
  assert.equal(s.calls.sign,0);assert.equal(existsSync(file(s,'facilitator.json')),false);
  assert.equal(v.addressKeyHash(T.payTo),T.merchantHash);
}));

test('probe: a BUSY signing answer leaves no marker and nothing is sent',()=>run(async s=>{
  const busy={...s.wallet,authorizePay:async()=>{s.calls.sign++;throw new v.ContractError('BUSY','quarantine');}};
  await assert.rejects(c.runProbe({...s.options,wallet:busy}),{code:'BUSY'});
  assert.equal(s.calls.sign,1);assert.equal(s.calls.send,0);assert.equal(existsSync(file(s,'facilitator.json')),false);
}));

test('probe: only the fresh confirmed state is spendable; spent, stale and moved inputs are refused',()=>run(async s=>{
  const current=(await s.wallet.read(s.accountId)).stateRef;
  await assert.rejects(c.runProbe({...s.options,spentInputs:[current]}),{code:'STALE_STATE'});
  await assert.rejects(c.runProbe({...s.options,spentInputs:[]}),{code:'INVALID_INPUT'});
  const stale={...s.wallet,preview:async(...args)=>({...await s.wallet.preview(...args),stateRef:'66'.repeat(32)+'#0'})};
  await assert.rejects(c.runProbe({...s.options,wallet:stale}),{code:'STALE_STATE'});
  assert.equal(s.calls.sign,0);
  let reads=0;
  const moved={...s.wallet,read:async id=>{const account=await s.wallet.read(id);return ++reads>1?{...account,stateRef:'99'.repeat(32)+'#0'}:account;}};
  await assert.rejects(c.runProbe({...s.options,wallet:moved}),{code:'STALE_STATE'});
  assert.equal(s.calls.send,0);assert.equal(existsSync(file(s,'facilitator.json')),false);
}));

test('probe: a directory readable by others is refused',()=>run(async s=>{
  chmodSync(s.directory,0o750);
  await assert.rejects(c.runProbe(s.options),{code:'INVALID_INPUT'});assert.equal(s.calls.sign,0);
}));

test('fallback: refused until the facilitator txId is absent and past ttl, then a new single submit',()=>run(async s=>{
  const first=await c.runProbe(s.options);
  await assert.rejects(s.fallback(),{code:'RECONCILE_REQUIRED'});
  assert.equal((await c.reconcileProbe(s.provider.observe,s.directory)).disposition,'held');
  s.passSlots(200);
  assert.equal((await c.reconcileProbe(s.provider.observe,s.directory)).disposition,'retired');
  // The fake provider acknowledges a different hash: the outcome is unknown and is not retried.
  let seen;
  const wallet={...s.wallet,submitDirect:async attempt=>{s.calls.submit++;seen=JSON.parse(readFileSync(file(s,'direct.json'),'utf8'));
    assert.equal(seen.txId,attempt.txId);return attempt.txId;}};
  const second=await s.fallback({wallet});
  assert.equal(seen.path,'direct');assert.equal(second.submission,'acknowledged');assert.equal(second.x402,false);
  assert.notEqual(second.txId,first.txId);assert.notEqual(second.purchaseId,first.purchaseId);
  assert.equal(s.calls.submit,1);assert.equal(s.calls.send,1);
  await assert.rejects(s.fallback({wallet}),{code:'RECONCILE_REQUIRED'});assert.equal(s.calls.submit,1);
  await assert.rejects(c.runProbe(s.options),{code:'RECONCILE_REQUIRED'});
}));

test('fallback: an included facilitator attempt blocks a second payment',()=>run(async s=>{
  const first=await c.runProbe(s.options);
  s.chain.addTx({hash:first.txId,inputs:[{ref:first.inputRef}],outputs:[{address:T.payTo,amount:[{unit:'lovelace',quantity:T.amount}]}]});
  s.passSlots(200);
  assert.equal((await c.reconcileProbe(s.provider.observe,s.directory)).disposition,'included');
  await assert.rejects(s.fallback(),{code:'RECONCILE_REQUIRED'});assert.equal(s.calls.submit,0);
}));

test('fallback: unknown submission keeps the marker; a corrupt prior marker fails closed',()=>run(async s=>{
  const lost={...s.wallet,submitDirect:async()=>{s.calls.submit++;throw new v.ContractError('RECONCILE_REQUIRED','lost');}};
  const result=await s.fallback({wallet:lost});
  assert.equal(result.submission,'unknown');assert.equal(s.calls.submit,1);assert.ok(existsSync(file(s,'direct.json')));
  writeFileSync(file(s,'facilitator.json'),'{}',{mode:0o600});
  await assert.rejects(c.reconcileProbe(s.provider.observe,s.directory),{code:'INVALID_INPUT'});
}));

test('verify classification follows the runbook verdict table',()=>{
  const verdict=(status,value)=>c.classifyVerification(status,enc(value)).verdict;
  assert.equal(verdict(200,{isValid:true}),'PASS');
  assert.equal(verdict(200,{isValid:false,invalidReason:'invalid_exact_cardano_payload_script'}),'FAIL');
  for(const [status,value] of [[500,{isValid:true}],[200,{isValid:'true'}],[200,{isValid:true,invalidReason:'x'}],[200,[]],
    [200,{isValid:false,invalidReason:'invalid_exact_cardano_payload_lookup_failed'}],[200,{isValid:false}]])assert.equal(verdict(status,value),'UNKNOWN');
});

const settlement=(value)=>async()=>({status:200,body:enc({network:'cardano:preprod',...value})});
const include=(s,evidence,amount=T.amount)=>{s.chain.addTx({hash:evidence.txId,inputs:[{ref:evidence.inputRef}],
  outputs:[{address:T.payTo,amount:[{unit:'lovelace',quantity:amount}]}]});s.passSlots(5);};

test('settle: only after PASS, one call on the same bytes, recorded first; delivery waits for the chain',()=>run(async s=>{
  let verified,settled=0,atSend;
  const evidence=await c.runProbe({...s.options,
    verify:async body=>{verified=body;return {status:200,body:enc({isValid:true})};},
    settle:{authorization:'synthetic lead reference',send:async body=>{settled++;assert.equal(body,verified);
      atSend=JSON.parse(readFileSync(file(s,'facilitator.settle.json'),'utf8'));
      return settlement({success:true,transaction:atSend.txId})();}}});
  assert.equal(settled,1);assert.equal(atSend.txId,evidence.txId);
  assert.equal(evidence.settleResult.state,'success');assert.equal(evidence.settleResult.transaction,evidence.txId);
  assert.equal(evidence.delivered,false);assert.equal(s.calls.submit,0);
  const early=await c.checkDelivery(s.provider.observe,s.directory);
  assert.equal(early.delivered,false);assert.equal(early.resource,null);
  include(s,evidence);
  const late=await c.checkDelivery(s.provider.observe,s.directory);
  assert.equal(late.delivered,true);assert.equal(late.resourceHash,evidence.resourceHash);assert.ok(late.resource.bodyBase64);
  await assert.rejects(c.runProbe(s.options),{code:'RECONCILE_REQUIRED'});
  await assert.rejects(s.fallback(),{code:'RECONCILE_REQUIRED'});assert.equal(s.calls.submit,0);
}));

test('settle: a wrong output amount or altered resource bytes release nothing',()=>run(async s=>{
  const evidence=await c.runProbe(s.options);
  include(s,evidence,'1500000');
  assert.equal((await c.checkDelivery(s.provider.observe,s.directory)).delivered,false);
  const path=file(s,'facilitator.quote.json'),frozen=JSON.parse(readFileSync(path,'utf8'));
  writeFileSync(path,JSON.stringify({...frozen,resource:{...frozen.resource,bodyBase64:Buffer.from('{}').toString('base64')}}));
  await assert.rejects(c.checkDelivery(s.provider.observe,s.directory),{code:'INVALID_INPUT'});
}));

test('settle: verify FAIL or UNKNOWN never settles; no authorization is refused before signing',()=>run(async s=>{
  let settled=0;const send=async()=>{settled++;throw new Error('unused');};
  await assert.rejects(c.runProbe({...s.options,settle:{authorization:'',send}}),{code:'INVALID_INPUT'});
  assert.equal(s.calls.sign,0);
  const evidence=await c.runProbe({...s.options,settle:{authorization:'synthetic',send},
    verify:async()=>({status:200,body:enc({isValid:false,invalidReason:'invalid_exact_cardano_payload_script'})})});
  assert.equal(evidence.settleResult,'NOT_INVOKED');assert.equal(settled,0);
  assert.equal(existsSync(file(s,'facilitator.settle.json')),false);
}));

test('settle: a lost or odd answer is unknown, never repeated, and still blocks a second payment',()=>run(async s=>{
  let settled=0;
  const evidence=await c.runProbe({...s.options,settle:{authorization:'synthetic',send:async()=>{settled++;throw new Error('lost');}}});
  assert.equal(evidence.settleResult.state,'unknown');assert.equal(settled,1);assert.ok(existsSync(file(s,'facilitator.settle.json')));
  await assert.rejects(s.fallback(),{code:'RECONCILE_REQUIRED'});assert.equal(s.calls.submit,0);
}));

test('settlement classification is bounded and tied to the signed transaction',()=>{
  const tx='ab'.repeat(32),base={network:'cardano:preprod',transaction:tx};
  const state=(status,value)=>c.classifySettlement(status,enc(value),tx).state;
  assert.equal(state(200,{...base,success:true}),'success');
  assert.equal(state(200,{...base,success:false,errorReason:'settlement_pending'}),'pending');
  assert.equal(state(200,{...base,success:false,errorReason:'exact_cardano_settlement_definitively_rejected'}),'rejected');
  for(const [status,value] of [[202,{...base,success:true}],[200,{...base,success:true,transaction:'cd'.repeat(32)}],
    [200,{...base,success:true,network:'cardano:mainnet'}],[200,{...base,success:true,extraField:1}],[200,{success:'true'}]])
    assert.equal(state(status,value),'unknown');
});

const refusesFallback=async(s,observe)=>{
  const before={...s.calls};
  await assert.rejects(s.fallback(observe?{observe}:{}),{code:'RECONCILE_REQUIRED'});
  assert.deepEqual(s.calls,before,'no quote, signature, send or submit');
  assert.equal(existsSync(file(s,'direct.json')),false);
};

test('reconcile: unseen inside the ttl is held and the fallback refuses',()=>run(async s=>{
  const first=await c.runProbe(s.options);
  assert.ok(s.chain.tip().slot<Number(first.validToSlot));
  const state=await c.reconcileProbe(s.provider.observe,s.directory);
  assert.equal(state.observation.kind,'unseen');assert.equal(state.disposition,'held');
  await refusesFallback(s);
}));

test('reconcile: expired at depth 1 is held and the fallback refuses',()=>run(async s=>{
  const first=await c.runProbe(s.options);
  s.chain.block(Number(first.validToSlot)+1);
  const state=await c.reconcileProbe(s.provider.observe,s.directory);
  assert.equal(state.observation.kind,'expiredUnspent');assert.equal(state.observation.depth,'1');
  assert.equal(state.disposition,'held');
  await refusesFallback(s);
}));

test('reconcile: only expiredUnspent retires; every other kind is held at any depth',()=>run(async s=>{
  await c.runProbe(s.options);
  for(const kind of ['unseen','inMempool','conflicting','rolledBack','unknown']){
    const observe=async()=>({kind,point:{slot:'1',blockHash:'77'.repeat(32)},depth:'9',success:null,outputs:[]});
    assert.equal((await c.reconcileProbe(observe,s.directory)).disposition,'held',kind);
    await refusesFallback(s,observe);
  }
}));

test('probe: the facilitator path never submits, whatever the verdict',()=>run(async s=>{
  const answers={PASS:async()=>({status:200,body:enc({isValid:true})}),
    FAIL:async()=>({status:200,body:enc({isValid:false,invalidReason:'invalid_exact_cardano_payload_script'})}),
    UNKNOWN:async()=>({status:500,body:enc({})}),THROWN:async()=>{throw new Error('lost');}};
  for(const [name,verify] of Object.entries(answers)){
    const directory=mkdtempSync(join(tmpdir(),'e03p-state-'));
    // A fresh signer record per case is not available, so each case replays the same quote and attempt.
    s.quote??=await s.options.requestQuote();
    const evidence=await c.runProbe({...s.options,directory,requestQuote:async()=>s.quote,verify});
    assert.equal(evidence.verifyVerdict,name==='THROWN'?'UNKNOWN':name);
  }
  assert.equal(s.calls.submit,0);assert.equal(s.chain.submitted.length,0);
}));

test('probe: the facilitator wallet refuses submitDirect itself',async()=>{
  const {facilitatorWallet}=await import('../dist/probe.js');
  let submitted=0;
  const port=facilitatorWallet({submitDirect:async()=>{submitted++;return 'ab'.repeat(32);}},'66'.repeat(32)+'#0');
  await assert.rejects(port.submitDirect({}),{code:'POLICY_DENIED'});
  assert.equal(submitted,0);
});

const refusesBeforeQuote=async(s,signerStatus,code)=>{
  await assert.rejects(c.runProbe({...s.options,signerStatus}),{code});
  await assert.rejects(s.fallback({signerStatus}),{code});
  assert.deepEqual(s.calls,{sign:0,submit:0,quote:0,send:0});
  assert.equal(existsSync(file(s,'facilitator.json')),false);assert.equal(existsSync(file(s,'direct.json')),false);
};

test('signer status: a real BUSY answer refuses before any quote',()=>run(async s=>{
  s.setMonotonic(1000n);
  assert.equal((await s.signerStatus()).state,'BUSY');
  await refusesBeforeQuote(s,s.signerStatus,'BUSY');
}));

test('signer status: an unreachable status socket refuses before any quote',()=>run(async s=>{
  await s.status.close();
  await refusesBeforeQuote(s,s.signerStatus,'PROVIDER_UNAVAILABLE');
}));

test('signer status: a wrong MAC in either direction refuses before any quote',()=>run(async s=>{
  await refusesBeforeQuote(s,()=>s.signerStatus({secret:Buffer.alloc(32,0x22)}),'PROVIDER_UNAVAILABLE');
  // An impostor that answers READY without the secret.
  const path=join(mkdtempSync(join(tmpdir(),'e03p-bad-')),'s.sock');
  const server=createServer(socket=>{socket.on('error',()=>{});socket.write(JSON.stringify({v:1,nonce:'11'.repeat(32)})+'\n');
    socket.once('data',()=>socket.end(JSON.stringify({v:1,state:'READY',mac:'00'.repeat(32)})+'\n'));});
  await new Promise(done=>server.listen(path,done));
  try {await refusesBeforeQuote(s,()=>s.signerStatus({socketPath:path}),'PROVIDER_UNAVAILABLE');}
  finally {await new Promise(done=>server.close(done));}
}));

const payDirect=async s=>{
  let frozenAtSubmit;
  const wallet={...s.wallet,submitDirect:async attempt=>{s.calls.submit++;
    frozenAtSubmit=JSON.parse(readFileSync(file(s,'direct.quote.json'),'utf8'));return attempt.txId;}};
  const paid=await s.fallback({wallet});
  return {paid,frozenAtSubmit,report:s.options.report()};
};

test('direct delivery: resource frozen before submit, released only at depth >= 2, replayed after',()=>run(async s=>{
  const {paid,frozenAtSubmit,report}=await payDirect(s);
  assert.equal(frozenAtSubmit.resourceHash,report.resourceHash);assert.equal(paid.resourceHash,report.resourceHash);
  const deliver=(observe=s.provider.observe)=>c.deliverDirect(observe,s.directory,report,paid.txId);
  const early=await deliver();
  assert.equal(early.delivered,false);assert.equal(early.resource,null);
  s.chain.addTx({hash:paid.txId,inputs:[{ref:paid.inputRef}],outputs:[{address:T.payTo,amount:[{unit:'lovelace',quantity:T.amount}]}]});
  assert.equal((await deliver()).delivered,false,'depth 1');
  assert.equal(existsSync(file(s,'direct.delivery.json')),false);
  s.passSlots(5);
  const late=await deliver();
  assert.equal(late.delivered,true);assert.equal(late.x402,false);assert.deepEqual(late.resource,report.resource);
  const record=readFileSync(file(s,'direct.delivery.json'),'utf8');
  assert.equal((await deliver()).delivered,true);assert.equal(readFileSync(file(s,'direct.delivery.json'),'utf8'),record);
  assert.equal(s.calls.submit,1);assert.equal(s.calls.sign,1);
}));

test('direct delivery: other transaction, other bytes, short output, failed script and odd observations release nothing',()=>run(async s=>{
  const {paid,report}=await payDirect(s);
  const other=c.createParameterReport({network:'preprod',point:{slot:'1',blockHash:'88'.repeat(32)},
    parameters:{maxTxSize:'1',minFeeCoefficient:'1',minFeeConstant:'1',coinsPerUtxoByte:'1'}});
  const output={index:'1',address:T.payTo,lovelace:T.amount,assets:{},datumHash:null};
  const seen=(extra={})=>async()=>({kind:'included',point:{slot:'1',blockHash:'77'.repeat(32)},depth:'5',success:true,outputs:[output],...extra});
  await assert.rejects(c.deliverDirect(seen(),s.directory,report,'ab'.repeat(32)),{code:'INVALID_INPUT'});
  await assert.rejects(c.deliverDirect(seen(),s.directory,other,paid.txId),{code:'INVALID_INPUT'});
  await assert.rejects(c.deliverDirect(seen(),s.directory,{...report,resource:other.resource},paid.txId),{code:'INVALID_INPUT'});
  for(const extra of [{outputs:[{...output,lovelace:'1999999'}]},{outputs:[output,{...output,index:'2'}]},{success:false},
    {kind:'conflicting',success:null,outputs:[]},{depth:'1'}])
    assert.equal((await c.deliverDirect(seen(extra),s.directory,report,paid.txId)).delivered,false);
  assert.equal(existsSync(file(s,'direct.delivery.json')),false);
}));

test('direct delivery: an attempt that froze nothing needs the hash recorded from its run',()=>run(async s=>{
  const {paid,report}=await payDirect(s);
  // As written by the pinned 2f4b0e1 script: no resourceHash in the marker and no quote file.
  const {resourceHash,...old}=JSON.parse(readFileSync(file(s,'direct.json'),'utf8'));
  writeFileSync(file(s,'direct.json'),JSON.stringify(old));unlinkSync(file(s,'direct.quote.json'));
  s.chain.addTx({hash:paid.txId,inputs:[{ref:paid.inputRef}],outputs:[{address:T.payTo,amount:[{unit:'lovelace',quantity:T.amount}]}]});
  s.passSlots(5);
  await assert.rejects(c.deliverDirect(s.provider.observe,s.directory,{resource:report.resource,resourceHash:'00'.repeat(32)},paid.txId),{code:'INVALID_INPUT'});
  assert.equal((await c.deliverDirect(s.provider.observe,s.directory,report,paid.txId)).delivered,true);
}));

test('direct delivery: a recorded delivery for another transaction or resource is never overwritten or replayed',()=>run(async s=>{
  const {paid,report}=await payDirect(s);
  const output={index:'1',address:T.payTo,lovelace:T.amount,assets:{},datumHash:null};
  const seen=async()=>({kind:'included',point:{slot:'1',blockHash:'77'.repeat(32)},depth:'5',success:true,outputs:[output]});
  for(const other of [{txId:'ab'.repeat(32),resourceHash:report.resourceHash},{txId:paid.txId,resourceHash:'00'.repeat(32)}]){
    const record=JSON.stringify(other);writeFileSync(file(s,'direct.delivery.json'),record,{mode:0o600});
    await assert.rejects(c.deliverDirect(seen,s.directory,report,paid.txId),{code:'INVALID_INPUT'});
    assert.equal(readFileSync(file(s,'direct.delivery.json'),'utf8'),record);
  }
}));

test('fallback: a resource whose bytes do not match its hash stops before signing, marking or submitting',()=>run(async s=>{
  const good=s.options.report();
  for(const bad of [{...good,resourceHash:'00'.repeat(32)},{...good,resource:{...good.resource,bodyBase64:Buffer.from('{}').toString('base64')}}]){
    await assert.rejects(s.fallback({report:()=>bad}),{code:'INVALID_INPUT'});
    assert.equal(s.calls.sign,0);assert.equal(s.calls.submit,0);
    assert.equal(existsSync(file(s,'direct.json')),false);assert.equal(existsSync(file(s,'direct.quote.json')),false);
  }
  assert.equal(s.chain.submitted.length,0);
}));
