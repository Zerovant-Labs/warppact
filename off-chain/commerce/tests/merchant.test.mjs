import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,chmodSync,statSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openMerchantStore} from '../dist/store.js';
import {createReferenceMerchant} from '../dist/merchant.js';
import {buildPaymentPayload,createCommerceClient} from '../dist/client.js';
import {createMerchantServer,createFacilitatorClient} from '../dist/http.js';
import {encodeHeader} from '../dist/profile.js';
import {resourceHash} from '../dist/delivery.js';
import {inspectProof} from '../dist/facilitator.js';
import {quote,fixtureClock,receipt,stateRef,createWalletFixture,accountId} from '@warppact/v1/testing';

const resource={mediaType:'application/json',bodyBase64:Buffer.from('{"report":"immutable fixture"}').toString('base64')};
const attempt={txId:receipt.txId,signedCborHex:'80',inputRef:stateRef,validToSlot:'120'};
const proof={x402Version:2,accepted:quote.requirements,payload:{transaction:'gA==',nonce:stateRef}};
function database(t) {
  const dir=mkdtempSync(join(tmpdir(),'wp-e03-merchant-'));chmodSync(dir,0o700);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));return join(dir,'merchant.sqlite');
}

test('durable immutable quote and proof claim survive reopening', t=>{
  const path=database(t);let store=openMerchantStore(path);
  const original=store.issue(quote.purchaseId,quote,resource);
  assert.equal(original.quote.amount,'3000000');
  store.claim(quote.purchaseId,attempt,proof);
  store.markVerified(quote.purchaseId);store.startSettlement(quote.purchaseId);
  store.close();store=openMerchantStore(path);t.after(()=>store.close());
  assert.equal(store.get(quote.purchaseId).attempt.txId,attempt.txId);
  assert.equal(store.get(quote.purchaseId).settlementStarted,true);
  assert.deepEqual(store.issue(quote.purchaseId,{...quote,amount:'1'},resource).quote,quote);
  assert.equal(statSync(path).mode&0o077,0);
});

test('one transaction and proof cannot pay two purchases; contradictory replay is refused', t=>{
  const store=openMerchantStore(database(t));t.after(()=>store.close());
  store.issue(quote.purchaseId,quote,resource);
  const second='20000000-0000-4000-8000-000000000001';
  store.issue(second,{...quote,purchaseId:second},resource);
  store.claim(quote.purchaseId,attempt,proof);
  assert.throws(()=>store.claim(second,attempt,proof),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(store.get(second).attempt,null);
  assert.throws(()=>store.claim(quote.purchaseId,{...attempt,txId:'aa'.repeat(32)},proof),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(store.claim(quote.purchaseId,attempt,proof).attempt.txId,attempt.txId);
});

test('merchant database refuses permissive directories and simultaneous serving handles', t=>{
  const path=database(t);chmodSync(join(path,'..'),0o755);
  assert.throws(()=>openMerchantStore(path),{code:'COMMERCE_UNAVAILABLE'});
  chmodSync(join(path,'..'),0o700);
  const store=openMerchantStore(path);t.after(()=>store.close());
  assert.throws(()=>openMerchantStore(path),{code:'COMMERCE_UNAVAILABLE'});
});

test('committed claim survives actual process death and releases the SQLite serving lock', t=>{
  const path=database(t);
  const script=`import {openMerchantStore} from ${JSON.stringify(new URL('../dist/store.js',import.meta.url).href)};
    const [path,quote,resource,attempt,proof]=process.argv.slice(1).map((x,i)=>i===0?x:JSON.parse(x));
    const store=openMerchantStore(path);store.issue(quote.purchaseId,quote,resource);
    store.claim(quote.purchaseId,attempt,proof);store.markVerified(quote.purchaseId);store.startSettlement(quote.purchaseId);
    process.kill(process.pid,'SIGKILL');`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',script,path,JSON.stringify(quote),JSON.stringify(resource),JSON.stringify(attempt),JSON.stringify(proof)]);
  assert.equal(child.signal,'SIGKILL');
  const store=openMerchantStore(path);t.after(()=>store.close());
  const row=store.get(quote.purchaseId);
  assert.equal(row.attempt.txId,attempt.txId);assert.equal(row.verified,true);assert.equal(row.settlementStarted,true);
  assert.equal(row.state,'pending');assert.equal(row.deliveredOnce,false);
});

function service(t,changes={}) {
  const path=database(t),store=openMerchantStore(path);t.after(()=>store.close());
  const wallet=createWalletFixture('fixture');
  const observed={kind:'included',point:receipt.point,depth:'2',success:true,outputs:[{index:'1',address:quote.payTo,lovelace:quote.amount,assets:{},datumHash:null}]};
  wallet.observe=changes.observe??(async()=>structuredClone(observed));
  let verified=0,settled=0,now=fixtureClock;
  const facilitator={async inspect(){return {txId:receipt.txId,validToSlot:'120'};},
    async verify(){verified++;return changes.valid!==false;},
    async settle(){settled++;if(changes.timeout)throw new Error('private facilitator sentinel');return {state:'submitted',txId:receipt.txId};}};
  const snapshot={network:'preprod',point:receipt.point,parameters:{maxTxSize:'16384',minFeeCoefficient:'44',minFeeConstant:'155381',coinsPerUtxoByte:'4310'}};
  const merchant=createReferenceMerchant({mode:'fixture',store,wallet,facilitator,payTo:quote.payTo,amount:quote.amount,
    resourceUrl:'http://127.0.0.1:8534/reports/cardano-parameters',snapshot:async()=>snapshot,clock:()=>now});
  return {merchant,store,path,wallet,facilitator,observed,setNow(n){now=n;},counts:()=>({verified,settled}),snapshot};
}

async function payment(env,key=quote.purchaseId) {
  const terms=await env.merchant.quote('report-v1',key);
  const preview=await env.wallet.preview(accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},terms);
  const signed=await env.wallet.authorizePay(await env.wallet.buildPay(preview,stateRef),preview);
  const payload=await buildPaymentPayload(terms,signed,()=>fixtureClock);
  return {terms,signed,payload};
}

test('merchant verifies, settles and delivers the persisted resource; replay never settles twice',async t=>{
  const env=service(t),p=await payment(env);
  const result=await env.merchant.payProof(p.terms.purchaseId,p.payload);
  assert.equal(result.state,'delivered');assert.equal(result.txId,p.signed.txId);
  const retired=env.store.get(p.terms.purchaseId);
  assert.equal(retired.attempt,null);assert.equal(retired.proof,null);assert.equal(retired.txId,p.signed.txId);
  assert.equal(readFileSync(env.path).includes(Buffer.from('"transaction":"gA=="')),false);
  assert.equal(statSync(env.path+'-wal').size,0);
  assert.equal(Buffer.from(result.resource.bodyBase64,'base64').toString().includes('cardano-parameters-v1'),true);
  env.setNow(fixtureClock+200000n);
  assert.deepEqual(await env.merchant.payProof(p.terms.purchaseId,p.payload),result);
  assert.deepEqual(env.counts(),{verified:1,settled:1});
  assert.deepEqual(await env.merchant.quote('report-v1',quote.purchaseId),p.terms);
});

test('semantic verification refusal and unconfirmed or script-invalid settlement never deliver',async t=>{
  const refused=service(t,{valid:false}),p=await payment(refused);
  assert.equal((await refused.merchant.payProof(p.terms.purchaseId,p.payload)).state,'denied');
  assert.equal(refused.counts().settled,0);
  assert.equal(refused.store.get(p.terms.purchaseId).attempt,null);
  const pending=service(t,{observe:async()=>({kind:'included',point:receipt.point,depth:'1',success:true,outputs:[]})}),q=await payment(pending);
  const result=await pending.merchant.payProof(q.terms.purchaseId,q.payload);
  assert.equal(result.state,'pending');assert.equal(result.resource,null);
  pending.wallet.observe=async()=>({kind:'included',point:receipt.point,depth:'2',success:false,outputs:[]});
  assert.equal((await pending.merchant.lookup(q.terms.purchaseId)).state,'denied');
});

test('settlement timeout reconciles by original tx after restart without another broadcast',async t=>{
  const env=service(t,{timeout:true}),p=await payment(env);
  const unknown=await env.merchant.payProof(p.terms.purchaseId,p.payload);
  assert.equal(unknown.state,'unknown');assert.equal(unknown.resource,null);
  assert.equal(JSON.stringify(unknown).includes('sentinel'),false);
  env.store.close();
  const store=openMerchantStore(env.path);t.after(()=>store.close());
  const resumed=createReferenceMerchant({mode:'fixture',store,wallet:env.wallet,facilitator:env.facilitator,payTo:quote.payTo,amount:quote.amount,
    resourceUrl:'http://127.0.0.1:8534/reports/cardano-parameters',snapshot:async()=>env.snapshot,clock:()=>fixtureClock+200000n});
  assert.equal((await resumed.lookup(p.terms.purchaseId)).state,'delivered');
  assert.deepEqual(env.counts(),{verified:1,settled:1});
});

test('altered proof terms, new expired purchases and concurrent cross-purchase replay are refused',async t=>{
  const env=service(t),p=await payment(env);
  await assert.rejects(env.merchant.payProof(p.terms.purchaseId,{...p.payload,accepted:{...p.payload.accepted,amount:'1'}}),{code:'INVALID_INPUT'});
  const second=await payment(env,'20000000-0000-4000-8000-000000000002');
  const results=await Promise.allSettled([env.merchant.payProof(p.terms.purchaseId,p.payload),env.merchant.payProof(second.terms.purchaseId,second.payload)]);
  assert.equal(results.filter(r=>r.status==='fulfilled'&&r.value.state==='delivered').length,1);
  assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.code==='IDEMPOTENCY_CONFLICT').length,1);
  assert.equal(env.counts().settled,1);
  const expired=service(t),q=await payment(expired);expired.setNow(fixtureClock+120000n);
  await assert.rejects(expired.merchant.payProof(q.terms.purchaseId,q.payload),{code:'POLICY_DENIED'});
  assert.equal(expired.counts().settled,0);
});

test('rollback withholds bytes while retaining delivery history, then restores identical replay',async t=>{
  const env=service(t),p=await payment(env),paid=await env.merchant.payProof(p.terms.purchaseId,p.payload);
  env.wallet.observe=async()=>({...env.observed,kind:'rolledBack',success:null});
  assert.equal((await env.merchant.lookup(p.terms.purchaseId)).state,'unknown');
  assert.equal(env.store.get(p.terms.purchaseId).deliveredOnce,true);
  env.wallet.observe=async()=>structuredClone(env.observed);
  assert.deepEqual((await env.merchant.lookup(p.terms.purchaseId)).resource,paid.resource);
  assert.deepEqual(env.counts(),{verified:1,settled:1});
});

const accessToken='fixture-merchant-access-token-for-local-tests';
async function listen(t,server) {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}
async function httpService(t,changes={}) {
  const env=service(t,changes),server=createMerchantServer(env.merchant,{mode:'fixture',accessToken});
  const base=await listen(t,server),resourceUrl=base+'/reports/cardano-parameters';
  const client=createCommerceClient({mode:'fixture',resourceUrl,accessToken,payTo:quote.payTo,amount:quote.amount,clock:()=>fixtureClock});
  return {...env,base,server,client,resourceUrl};
}

test('script_x402 actual HTTP 402/proof/resource flow uses SDK adaptation and replays exact bytes',async t=>{
  const env=await httpService(t);
  const terms=await env.client.quote('report-v1',quote.purchaseId);
  const preview=await env.wallet.preview(accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},terms);
  const signed=await env.wallet.authorizePay(await env.wallet.buildPay(preview,stateRef),preview);
  const delivered=await env.client.pay(terms,signed);
  assert.equal(delivered.state,'delivered');
  assert.equal(resourceHash(Buffer.from(delivered.resource.bodyBase64,'base64')),delivered.resourceHash);
  const payload=await buildPaymentPayload(terms,signed,()=>fixtureClock);
  const replay=await fetch(env.resourceUrl,{headers:{Authorization:'Bearer '+accessToken,'PAYMENT-SIGNATURE':encodeHeader(payload),'X-WarpPact-Purchase-Id':terms.purchaseId}});
  assert.equal(replay.status,200);
  assert.equal(Buffer.from(await replay.arrayBuffer()).toString('base64'),delivered.resource.bodyBase64);
  assert.deepEqual(env.counts(),{verified:1,settled:1});
  assert.deepEqual(await env.client.lookup(terms.purchaseId),delivered);
});

test('HTTP merchant denies unpaired, browser-origin, altered proof and oversized proof requests',async t=>{
  const env=await httpService(t);
  assert.equal((await fetch(env.resourceUrl)).status,401);
  assert.equal((await fetch(env.resourceUrl,{headers:{Authorization:'Bearer '+accessToken,Origin:'https://untrusted.example'}})).status,403);
  const p=await payment(env);
  for(const payload of [{...p.payload,accepted:{...p.payload.accepted,payTo:quote.payTo+'x'}},{...p.payload,payload:{...p.payload.payload,transaction:'gA'} }]) {
    const response=await fetch(env.resourceUrl,{headers:{Authorization:'Bearer '+accessToken,'PAYMENT-SIGNATURE':encodeHeader(payload),'X-WarpPact-Purchase-Id':p.terms.purchaseId}});
    assert.equal(response.status,400);
  }
  const large=await fetch(env.resourceUrl,{headers:{Authorization:'Bearer '+accessToken,'PAYMENT-SIGNATURE':'A'.repeat(65537),'X-WarpPact-Purchase-Id':p.terms.purchaseId}});
  assert.equal(large.status,400);assert.equal(env.counts().settled,0);
});

test('merchant bounds proof bytes, collections and strings before inspection or verification',async t=>{
  const env=service(t),p=await payment(env);let inspected=0;
  env.facilitator.inspect=async()=>{inspected++;return {txId:receipt.txId,validToSlot:'120'};};
  const tooManyBytes=Buffer.alloc(32769).toString('base64');
  assert.equal(tooManyBytes.length,43692);
  const values=[
    {...p.payload,payload:{...p.payload.payload,transaction:tooManyBytes}},
    {...p.payload,payload:{...p.payload.payload,transaction:Buffer.alloc(32770).toString('base64')}},
    {...p.payload,payload:{...p.payload.payload,nonce:stateRef+'0'.repeat(4096)}},
    {...p.payload,accepted:{...p.payload.accepted,amount:'9'.repeat(20)}},
    {...p.payload,accepted:{...p.payload.accepted,payTo:'x'.repeat(4097)}},
    {...p.payload,accepted:Array(17).fill(p.payload.accepted)},
    {...p.payload,accepted:{...p.payload.accepted,extra:{...p.payload.accepted.extra,confirmationPolicy:{l1Confirmations:Array(17).fill(1)}}}},
    {...p.payload,resource:{url:'http://127.0.0.1:8534/reports/cardano-parameters',description:'x'.repeat(257)}},
  ];
  for(const value of values)await assert.rejects(env.merchant.payProof(p.terms.purchaseId,value),{code:'INVALID_INPUT'});
  assert.equal(inspected,0);assert.deepEqual(env.counts(),{verified:0,settled:0});
  assert.equal(env.store.get(p.terms.purchaseId).txId,null);
  const http=await httpService(t),terms=await http.client.quote('report-v1',quote.purchaseId);
  const header=encodeHeader({...proof,payload:{...proof.payload,transaction:tooManyBytes}});
  assert.ok(header.length<65536);
  const response=await fetch(http.resourceUrl,{headers:{Authorization:'Bearer '+accessToken,'PAYMENT-SIGNATURE':header,'X-WarpPact-Purchase-Id':terms.purchaseId}});
  assert.equal(response.status,400);assert.deepEqual(http.counts(),{verified:0,settled:0});
});

test('standalone inspector and SDK client reject oversized canonical transaction encodings',async()=>{
  for(const bytes of [32769,32770])await assert.rejects(inspectProof({...proof,payload:{...proof.payload,transaction:Buffer.alloc(bytes).toString('base64')}}),{code:'INVALID_INPUT'});
  await assert.rejects(buildPaymentPayload(quote,{...attempt,signedCborHex:'00'.repeat(32769)},()=>fixtureClock),{code:'INVALID_INPUT'});
});

test('HTTP returns no resource before confirmation and refuses malformed snapshot without a quote',async t=>{
  const env=await httpService(t);env.observed.depth='1';
  const terms=await env.client.quote('report-v1',quote.purchaseId);
  const preview=await env.wallet.preview(accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},terms);
  const signed=await env.wallet.authorizePay(await env.wallet.buildPay(preview,stateRef),preview);
  const pending=await env.client.pay(terms,signed);
  assert.equal(pending.state,'pending');assert.equal(pending.resource,null);
  env.observed.depth='2';assert.equal((await env.client.lookup(terms.purchaseId)).state,'delivered');
  const store=openMerchantStore(database(t));t.after(()=>store.close());
  const broken=createReferenceMerchant({mode:'fixture',store,wallet:env.wallet,facilitator:env.facilitator,payTo:quote.payTo,amount:quote.amount,clock:()=>fixtureClock,
    resourceUrl:env.resourceUrl,snapshot:async()=>({...env.snapshot,parameters:{...env.snapshot.parameters,maxTxSize:'NaN'}})});
  await assert.rejects(broken.quote('report-v1',quote.purchaseId),{code:'INVALID_INPUT'});
  assert.equal(store.byIntent(quote.purchaseId),undefined);
});

test('real facilitator HTTP translation checks isValid and sends identical verify/settle envelopes',async t=>{
  const bodies=[];let valid=false;
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part; bodies.push(JSON.parse(body));
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(req.url==='/verify'?{isValid:valid,payer:'',...(!valid?{invalidReason:'invalid_exact_cardano_payload_amount_insufficient'}:{})}:{success:false,errorReason:'settlement_pending',transaction:receipt.txId,network:'cardano:preprod'}));
  });
  const endpoint=await listen(t,server);
  const facade=createFacilitatorClient({mode:'fixture',endpoint,inspect:async()=>({txId:receipt.txId,validToSlot:'120'})});
  assert.equal(await facade.verify(proof,quote.requirements),false);
  valid=true;assert.equal(await facade.verify(proof,quote.requirements),true);
  assert.equal((await facade.settle(proof,quote.requirements)).state,'pending');
  assert.deepEqual(bodies[1],bodies[2]);
  assert.equal(bodies[1].x402Version,2);
  assert.throws(()=>createFacilitatorClient({mode:'fixture',endpoint:'https://x402.preprod.cardanofoundation.org'}),{code:'COMMERCE_UNAVAILABLE'});
});

test('facilitator transport loss stays unknown and redirects or oversized remote bodies are refused',async t=>{
  const env=service(t);let mode='loss';
  const server=createServer(async(req,res)=>{
    for await(const part of req){};
    if(mode==='loss'){res.destroy();return;}
    if(mode==='redirect'){res.writeHead(302,{Location:'http://127.0.0.1:1/never-follow'});res.end();return;}
    res.setHeader('Content-Type','application/json');res.write('{"isValid":true,"padding":"');res.end('x'.repeat(70000)+'"}');
  });
  const endpoint=await listen(t,server);
  const facade=createFacilitatorClient({mode:'fixture',endpoint,inspect:async()=>({txId:receipt.txId,validToSlot:'120'})});
  await assert.rejects(facade.settle(proof,quote.requirements),{code:'COMMERCE_UNAVAILABLE'});
  mode='redirect';await assert.rejects(facade.verify(proof,quote.requirements));
  mode='large';await assert.rejects(facade.verify(proof,quote.requirements));
  assert.equal(env.counts().settled,0);
});

test('HTTP settlement acknowledgement loss preserves one original attempt and later delivers by lookup',async t=>{
  let settlements=0;
  const endpoint=await listen(t,createServer(async(req,res)=>{
    for await(const part of req){};
    if(req.url==='/settle'){settlements++;res.destroy();return;}
    res.setHeader('Content-Type','application/json');res.end('{"isValid":true,"payer":""}');
  }));
  const env=await httpService(t);
  Object.assign(env.facilitator,createFacilitatorClient({mode:'fixture',endpoint,inspect:async()=>({txId:receipt.txId,validToSlot:'120'})}));
  const terms=await env.client.quote('report-v1',quote.purchaseId);
  const preview=await env.wallet.preview(accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},terms);
  const signed=await env.wallet.authorizePay(await env.wallet.buildPay(preview,stateRef),preview);
  const unknown=await env.client.pay(terms,signed);
  assert.equal(unknown.state,'unknown');assert.equal(unknown.txId,signed.txId);assert.equal(unknown.resource,null);
  const recovered=await env.client.lookup(terms.purchaseId);
  assert.equal(recovered.state,'delivered');assert.equal(recovered.txId,signed.txId);
  assert.deepEqual(await env.client.pay(terms,signed),recovered);assert.equal(settlements,1);
});

test('a rolled-back script-invalid observation reopens reconciliation rather than freezing denial',async t=>{
  const env=service(t,{observe:async()=>({kind:'included',point:receipt.point,depth:'2',success:false,outputs:[]})});
  const p=await payment(env);
  assert.equal((await env.merchant.payProof(p.terms.purchaseId,p.payload)).state,'denied');
  env.wallet.observe=async()=>({...env.observed,kind:'rolledBack',success:null});
  assert.equal((await env.merchant.lookup(p.terms.purchaseId)).state,'unknown');
});

test('expired client replay retrieves stored bytes without creating or signing another proof',async t=>{
  const env=await httpService(t),terms=await env.client.quote('report-v1',quote.purchaseId);
  const preview=await env.wallet.preview(accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},terms);
  const signed=await env.wallet.authorizePay(await env.wallet.buildPay(preview,stateRef),preview);
  const paid=await env.client.pay(terms,signed);
  const resumed=createCommerceClient({mode:'fixture',resourceUrl:env.resourceUrl,accessToken,payTo:quote.payTo,amount:quote.amount,clock:()=>fixtureClock+200000n});
  assert.deepEqual(await resumed.pay(terms,signed),paid);
  assert.deepEqual(env.counts(),{verified:1,settled:1});
});

test('transient verification evidence failure remains unknown and identical replay can recover',async t=>{
  let verifications=0,settlements=0;
  const endpoint=await listen(t,createServer(async(req,res)=>{
    for await(const part of req){};
    res.setHeader('Content-Type','application/json');
    if(req.url==='/verify'){
      verifications++;res.end(JSON.stringify(verifications===1?{isValid:false,invalidReason:'exact_cardano_facilitator_chain_lookup_failed',payer:''}:{isValid:true,payer:''}));return;
    }
    settlements++;res.end(JSON.stringify({success:false,errorReason:'settlement_pending',transaction:receipt.txId,network:'cardano:preprod',extra:{status:'mempool',transactionId:receipt.txId,confirmations:-1}}));
  }));
  const env=await httpService(t);
  Object.assign(env.facilitator,createFacilitatorClient({mode:'fixture',endpoint,inspect:async()=>({txId:receipt.txId,validToSlot:'120'})}));
  env.wallet.observe=async()=>({kind:'inMempool',point:receipt.point,depth:'0',success:null,outputs:[]});
  const p=await payment(env);
  const first=await env.merchant.payProof(p.terms.purchaseId,p.payload);
  assert.equal(first.state,'unknown');assert.equal(settlements,0);
  const retried=await env.merchant.payProof(p.terms.purchaseId,p.payload);
  assert.equal(retried.state,'pending');assert.equal(retried.resource,null);
  assert.equal(verifications,2);assert.equal(settlements,1);
});

test('version-one fixture databases migrate without losing claims or retaining retired payloads',async t=>{
 for(const delivered of [false,true])await t.test(delivered?'previously delivered':'pending',t=>{
  const path=database(t),legacy=new DatabaseSync(path);
  legacy.exec(`CREATE TABLE purchases(purchase_id TEXT PRIMARY KEY,intent_key TEXT NOT NULL UNIQUE,network TEXT NOT NULL,
    quote_json TEXT NOT NULL,resource_json TEXT NOT NULL,resource_hash TEXT NOT NULL,attempt_json TEXT,tx_id TEXT,
    proof_json TEXT,proof_hash TEXT UNIQUE,verified INTEGER NOT NULL DEFAULT 0,settlement_started INTEGER NOT NULL DEFAULT 0,
    delivered_once INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'awaiting',first_confirmation TEXT,last_observation TEXT,UNIQUE(network,tx_id)) STRICT;
    PRAGMA user_version=1;`);
  const hash=resourceHash(Buffer.from(resource.bodyBase64,'base64')),proofHash=resourceHash(Buffer.from(JSON.stringify(proof)));
  legacy.prepare('INSERT INTO purchases(purchase_id,intent_key,network,quote_json,resource_json,resource_hash,attempt_json,tx_id,proof_json,proof_hash,verified,settlement_started,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(quote.purchaseId,quote.purchaseId,'preprod',JSON.stringify(quote),JSON.stringify(resource),hash,JSON.stringify(attempt),attempt.txId,JSON.stringify(proof),proofHash,1,1,'pending');
  if(delivered)legacy.exec("UPDATE purchases SET delivered_once=1,state='delivered'");
  legacy.close();chmodSync(path,0o600);
  assert.equal(readFileSync(path).includes(Buffer.from('"transaction":"gA=="')),true);
  const store=openMerchantStore(path);t.after(()=>store.close());
  const row=store.get(quote.purchaseId);
  assert.equal(row.txId,attempt.txId);assert.equal(row.inputRef,stateRef);assert.equal(row.validToSlot,'120');
  assert.equal(row.cborHash,resourceHash(Buffer.from('80','hex')));
  assert.equal(store.claim(quote.purchaseId,attempt,proof).settlementStarted,true);
  if(delivered){assert.equal(row.attempt,null);assert.equal(row.proof,null);assert.equal(readFileSync(path).includes(Buffer.from('"transaction":"gA=="')),false);}
 });
});
