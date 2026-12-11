import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,chmodSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {openMerchantStore} from '../dist/store.js';
import {createReferenceMerchant} from '../dist/merchant.js';
import {buildPaymentPayload} from '../dist/client.js';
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
