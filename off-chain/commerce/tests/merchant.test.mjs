import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,chmodSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {openMerchantStore} from '../dist/store.js';
import {quote,fixtureClock,receipt,stateRef} from '@warppact/v1/testing';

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
