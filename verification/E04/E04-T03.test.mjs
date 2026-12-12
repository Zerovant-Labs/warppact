// E04-T03 merchant delivery through the gateway: E03's reference merchant for direct ADA payments (decision D13).
// Same environment as E04-T02: real engine, signer and validator over an in-process chain. This is not x402, and
// nothing here reaches devnet or Preprod, so it is not G5 evidence by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {buildOnce} from '../E02/fixtures.mjs';
await buildOnce();
const g=await import('../../off-chain/gateway/dist/index.js');
const {PROBE_TERMS}=await import('../../off-chain/commerce/dist/index.js');
const {setupLive}=await import('./fixtures.mjs');

const ADA=1000000n,{payTo}=PROBE_TERMS;
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const pay=amount=>({kind:'direct',amount:String(amount),payTo,asset:'lovelace'});

/** The same chain under the name the merchant requires. `coins` stands for a later parameter change. */
const shopProvider=(c,shop={faults:{}})=>({network:'preprod',observe:(...args)=>(shop.faults.observe??c.provider.observe)(...args),
  async context(){
    await shop.faults.context?.();
    const context=await c.provider.context(),{environment}=context;
    return shop.coins?{...context,environment:{...environment,params:{...environment.params,coinsPerUtxoSize:shop.coins}}}:context;
  }});

/** A gateway whose owner granted the reference merchant. `shop` counts calls and injects faults. */
async function setup(t,options={}) {
  const shop={quotes:0,releases:0,faults:{}};
  const c=await setupLive(t,{payTo,...options,async directMerchant(c){
    const real=await g.createDirectMerchant({directory:join(c.dir,'merchant'),clock:c.clock,provider:shopProvider(c,shop)});
    return {...real,async quote(id){shop.quotes++;const quote=await real.quote(id);return shop.faults.quote?.(quote)??quote;},
      async release(id,payment){shop.releases++;await shop.faults.release?.();const result=await real.release(id,payment);return shop.faults.released?.(result)??result;}};
  }});
  c.receipt=async opId=>(await c.get(`/operations/${opId}/receipt`)).body;
  c.frozen=opId=>JSON.parse(readFileSync(join(c.dir,'merchant',opId,'direct.quote.json'),'utf8'));
  c.confirm=async()=>{c.mine();await c.pass();};
  c.forget=txId=>{const tx=c.chain.txs.get(txId);c.chain.txs.delete(txId);
    for(const output of [...c.chain.txs.values()].flatMap(x=>x.outputs))if(output.consumed_by_tx===txId)output.consumed_by_tx=null;return tx;};
  return Object.assign(c,{shop});
}

test('reconciled_receipt: a direct purchase is paid, confirmed and then delivered with the bytes frozen before signing',async t=>{
  const c=await setup(t),{params}=(await c.provider.context()).environment;
  const {body}=await c.pay();
  assert.deepEqual([body.phase,body.delivery],['submitted','waiting'],JSON.stringify(body));
  const frozen=c.frozen(body.opId);
  c.shop.coins=9999;
  await c.pass();
  assert.deepEqual([(await c.operation(body.opId)).phase,c.shop.releases],['pending',0],'one block is not enough to release');
  assert.equal((await c.receipt(body.opId)).code,'NOT_CONFIRMED');
  await c.confirm();
  const done=await c.operation(body.opId);
  assert.deepEqual([done.phase,done.delivery],['confirmed','delivered']);
  const receipt=await c.receipt(body.opId),bytes=Buffer.from(receipt.resource.bodyBase64,'base64');
  assert.deepEqual([receipt.txId,receipt.amount,receipt.payTo,receipt.delivery,receipt.resourceId],[body.txId,PROBE_TERMS.amount,payTo,'delivered','report-v1']);
  assert.ok(BigInt(receipt.depth)>=2n);
  assert.equal(sha256(bytes),receipt.resourceHash);assert.equal(receipt.resourceHash,frozen.resourceHash);
  assert.deepEqual(JSON.parse(bytes).parameters,{maxTxSize:String(params.maxTxSize),minFeeCoefficient:String(params.minFeeA),
    minFeeConstant:String(params.minFeeB),coinsPerUtxoByte:String(params.coinsPerUtxoSize)},'a later parameter change does not alter a sold report');
  const row=c.store.get('SELECT mode,phase FROM operations WHERE op_id=?',body.opId);
  assert.equal(row.mode,'direct','never recorded as x402');
  const delivery=JSON.parse(readFileSync(join(c.dir,'merchant',body.opId,'direct.delivery.json'),'utf8'));
  assert.deepEqual([delivery.txId,delivery.x402],[body.txId,false]);
  await c.pass();
  assert.deepEqual([c.shop.releases,c.submits.length],[1,1]);
  const directory=join(c.dir,'merchant',body.opId);
  assert.equal(statSync(directory).mode&0o077,0);assert.equal(statSync(join(directory,'direct.quote.json')).mode&0o077,0);
  assert.equal(readFileSync(join(directory,'direct.json'),'utf8').includes('cbor'),false,'the merchant never gets signed bytes');
});

test('only the exact price buys the report; any other payment to the same merchant delivers nothing',async t=>{
  const c=await setup(t);
  const {body}=await c.pay(1,pay(3n*ADA));
  await c.confirm();
  assert.equal((await c.operation(body.opId)).phase,'confirmed');
  const receipt=await c.receipt(body.opId);
  assert.deepEqual([receipt.delivery,receipt.resourceId,receipt.resourceHash,receipt.resource],['none',null,null,null]);
  assert.deepEqual([c.shop.quotes,c.shop.releases],[0,0]);
  assert.deepEqual((await c.get('/permissions')).body.allowedKinds,['direct'],'x402 is not offered');
  assert.equal((await c.pay(2,{kind:'x402',resourceId:'report-v1',maxAmount:PROBE_TERMS.amount})).body.code,'COMMERCE_UNAVAILABLE');
});

test('no frozen report, no payment: a merchant that cannot quote, or quotes other terms, stops it before signing',async t=>{
  const c=await setup(t);
  for(const [n,faults] of [[1,{context(){throw new Error('down');}}],[2,{quote:q=>({...q,purchaseId:'10000000-0000-4000-8000-00000000000f'})}],
    [3,{quote:q=>({...q,amount:'1000000',requirements:{...q.requirements,amount:'1000000'}})}]]){
    c.shop.faults=faults;
    const {body}=await c.pay(n);
    assert.equal(body.code,'COMMERCE_UNAVAILABLE');
    const op=await c.operation(body.opId);
    assert.deepEqual([op.phase,op.txId,op.delivery],['failed',null,'none']);
  }
  assert.equal(c.submits.length,0);
  assert.deepEqual([(await c.get()).body.policy.spent,(await c.get()).body.reserved],['0','0']);
  c.shop.faults={};
  assert.equal((await c.pay(4)).body.phase,'submitted','a new key works once the merchant is back');
});

test('lost merchant answer: payment stays confirmed, the account is free, and the same bytes arrive later',async t=>{
  const c=await setup(t,{fees:[3n*ADA,4n*ADA],collateral:3n*ADA});
  const {body}=await c.pay();
  // The merchant released and recorded, but its answer was lost.
  c.shop.faults={released(){throw new Error('response lost');}};
  await c.confirm();
  const waiting=await c.operation(body.opId);
  assert.deepEqual([waiting.phase,waiting.delivery],['confirmed','waiting']);
  const undelivered=await c.receipt(body.opId);
  assert.deepEqual([undelivered.delivery,undelivered.resource,undelivered.resourceHash],['waiting',null,null],'a receipt for the payment alone claims no delivery');
  assert.equal((await c.get()).body.reserved,'0');
  const second=await c.pay(2,pay(1n*ADA));
  assert.equal(second.body.phase,'submitted',JSON.stringify(second.body));
  c.shop.faults={};
  await c.boot();await c.confirm();
  assert.equal((await c.operation(body.opId)).delivery,'delivered');
  assert.equal((await c.receipt(body.opId)).resourceHash,c.frozen(body.opId).resourceHash);
  assert.equal(c.submits.length,2,'the purchase was paid once');
});

test('merchant answers are checked: another purchase, transaction or altered bytes deliver nothing',async t=>{
  const c=await setup(t);
  const {body}=await c.pay();
  const altered={mediaType:'application/json',bodyBase64:Buffer.from('{}').toString('base64')};
  for(const change of [{purchaseId:'10000000-0000-4000-8000-00000000000f'},{txId:'ab'.repeat(32)},{resource:altered}]){
    c.shop.faults={released:result=>({...result,...change})};
    await c.confirm();
    assert.deepEqual([(await c.operation(body.opId)).phase,(await c.operation(body.opId)).delivery],['confirmed','waiting']);
  }
  c.shop.faults={};await c.pass();
  assert.equal((await c.receipt(body.opId)).resourceHash,c.frozen(body.opId).resourceHash);
});

test('the merchant trusts its own chain read and one purchase serves one transaction',async t=>{
  const c=await setup(t);
  const {body}=await c.pay();
  const {observe}=c.provider;
  c.shop.faults={observe:async(...args)=>({...await observe(...args),kind:'unseen',success:null,depth:'0',outputs:[]})};
  await c.confirm();
  assert.deepEqual([(await c.operation(body.opId)).phase,(await c.operation(body.opId)).delivery],['confirmed','waiting']);
  assert.equal(existsSync(join(c.dir,'merchant',body.opId,'direct.delivery.json')),false);
  const row=c.store.get('SELECT input_ref,valid_to_slot FROM operations WHERE op_id=?',body.opId);
  const payment={txId:body.txId,inputRef:row.input_ref,validToSlot:row.valid_to_slot},other={...payment,txId:'ab'.repeat(32)};
  const merchant=await g.createDirectMerchant({directory:join(c.dir,'merchant'),clock:c.clock,provider:shopProvider(c,c.shop)});
  assert.deepEqual(await merchant.release(body.opId,payment),{purchaseId:body.opId,txId:body.txId,state:'pending',resourceHash:null,resource:null});
  await assert.rejects(merchant.release(body.opId,other),error=>error.code==='INVALID_INPUT','the first transaction keeps the purchase');
  c.shop.faults={};await c.pass();
  assert.equal((await c.operation(body.opId)).delivery,'delivered');
  assert.equal((await merchant.release(body.opId,payment)).state,'delivered','a repeat returns the same resource');
  await assert.rejects(g.createDirectMerchant({directory:c.dir,provider:c.provider}),error=>error.code==='NETWORK_MISMATCH');
  await assert.rejects(merchant.release(body.opId,other),error=>error.code==='INVALID_INPUT');
});

test('rollback_receipt: a reorg after delivery disputes the payment, keeps the delivered bytes and blocks new work',async t=>{
  const c=await setup(t);
  const {body}=await c.pay();
  await c.confirm();
  const before=await c.receipt(body.opId);
  assert.equal(before.delivery,'delivered');
  c.forget(body.txId);c.net.land=false;c.mine();await c.pass();
  const rolled=await c.operation(body.opId);
  assert.deepEqual([rolled.phase,rolled.delivery],['reconciliation_required','disputed']);
  const disputed=await c.receipt(body.opId);
  assert.deepEqual([disputed.delivery,disputed.resourceHash,disputed.resource],['disputed',before.resourceHash,before.resource]);
  assert.equal((await c.pay(2)).body.code,'BUSY');
  // The identical transaction lands again.
  c.net.land=true;await c.pass();await c.confirm();
  const settled=await c.operation(body.opId);
  assert.deepEqual([settled.phase,settled.delivery],['confirmed','delivered']);
  assert.ok(c.submits.every(bytes=>bytes===c.submits[0]));
  assert.equal(c.shop.releases,1);
  assert.deepEqual(c.store.all('SELECT event FROM delivery_events ORDER BY id').map(r=>r.event),['resource_stored','delivered','disputed','delivered']);
});

test('a purchase that expires unpaid delivers nothing and frees the account',async t=>{
  const c=await setup(t);
  c.net.land=c.net.answer=false;
  const {body}=await c.pay();
  const row=c.store.get('SELECT valid_to_slot FROM operations WHERE op_id=?',body.opId);
  while(c.chain.tip().slot<=Number(row.valid_to_slot)+1)c.mine(1);
  await c.boot();await c.confirm();
  const op=await c.operation(body.opId);
  assert.deepEqual([op.phase,op.delivery],['failed','none']);
  assert.equal(c.shop.releases,0);
  assert.equal((await c.get()).body.reserved,'0');
});
