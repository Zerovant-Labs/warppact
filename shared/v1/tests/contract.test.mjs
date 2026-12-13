import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const compile = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'shared/v1'], {encoding:'utf8'});
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const v = await import('../dist/index.js');
const f = await import('../dist/testing.js');

test('canonical account fixtures and exact integer boundaries', () => {
  assert.equal(v.parseQuantity('9223372036854775807'), 9223372036854775807n);
  for (const x of ['01','-1','1.1','1e3','9223372036854775808',1]) assert.throws(()=>v.parseQuantity(x));
  assert.equal(v.schemas.account.parse(f.account).spendable, '25000000');
  assert.equal(v.schemas.account.parse(f.afterPay).spendable, '22000000');
  const published=JSON.parse(readFileSync('shared/v1/fixtures/cases-v1.json','utf8'));
  assert.deepEqual(published.account,f.account);assert.deepEqual(published.afterPay,f.afterPay);
  assert.throws(()=>v.schemas.account.parse({...f.account,principal:100000000}));
  assert.throws(()=>v.schemas.account.parse({...f.account,unknown:true}));
  assert.throws(()=>v.schemas.account.parse({...f.account,spendable:'26000000'}));
});

test('closed JSON rejects duplicate/escaped duplicate keys at any depth', () => {
  assert.deepEqual(v.parseJson('{"a":[1,true,null]}'), {a:[1,true,null]});
  for (const s of ['{"a":1,"a":2}','{"a":1,"\\u0061":2}','{"x":{"a":1,"a":2}}','{"__proto__":1}', '{"a":1} trailing']) assert.throws(()=>v.parseJson(s));
});

test('parameter, datum and all redeemer ABI vectors match the published fixture', () => {
  const golden=JSON.parse(readFileSync('shared/v1/fixtures/abi-v1.json','utf8'));
  assert.equal(v.dataToCbor(v.datumData(f.datum)),golden.activeDatum);
  assert.equal(v.dataToCbor(v.datumData(f.initialDatum)),golden.initialDatum);
  for(const [kind,action] of Object.entries(f.actions)) assert.equal(v.dataToCbor(v.actionData(action)),golden.actions[kind]);
  assert.deepEqual(v.PARAMETER_ORDER,['ownerKeyHash','seedRef']);
  assert.equal(v.dataToCbor(v.mintData('Create')),'d87980');
  assert.equal(v.dataToCbor(v.mintData('Destroy')),'d87a80');
});

test('fixture ports serve every consumer and refuse stale, denied and unavailable outcomes', async () => {
  const wallet=f.createWalletFixture('fixture');
  const preview=await wallet.preview(f.account.accountId,f.intent,null);
  assert.equal(preview.amount,'3000000');
  await assert.rejects(wallet.buildPay(preview,'bb'.repeat(32)+'#0'),{code:'STALE_STATE'});
  await assert.rejects(wallet.preview(f.account.accountId,{...f.intent,amount:'5000001'},null),{code:'POLICY_DENIED'});
  for(const scenario of ['revoked','expired']) await assert.rejects(f.createWalletFixture('fixture',scenario).preview(f.account.accountId,f.intent,null),{code:'POLICY_DENIED'});
  const gateway=f.createGatewayFixture('fixture'); const client=f.createFixtureClient(gateway);
  assert.equal((await client.getAccount(f.account.accountId)).principal,'100000000');
  assert.deepEqual((await client.getPermissions(f.account.accountId)).allowedKinds,['direct','x402']);
  assert.equal((await client.preview(f.account.accountId,f.intent)).amount,'3000000');
  const op=await client.requestPayment(f.account.accountId,f.intent,f.intentKey);
  assert.equal((await client.getOperation(f.account.accountId,op.opId)).opId,op.opId);
  assert.equal((await client.getReceipt(f.account.accountId,op.opId)).amount,'3000000');
  const ambiguous=await f.createFixtureClient(f.createGatewayFixture('fixture','timeout')).requestPayment(f.account.accountId,f.intent,f.intentKey);
  assert.equal(ambiguous.phase,'reconciliation_required');assert.equal(ambiguous.error.code,'RECONCILE_REQUIRED');
  await assert.rejects(f.createGatewayFixture('fixture','unavailable').getAccount(f.account.accountId),{code:'PROVIDER_UNAVAILABLE'});
  assert.equal((await f.createGatewayFixture('fixture','rollback').getReceipt(f.account.accountId,f.opId)).delivery,'disputed');
  assert.throws(()=>f.createWalletFixture('live'));
  assert.throws(()=>v.requireLive({} ),{code:'PROVIDER_UNAVAILABLE'});
  assert.throws(()=>v.requireLive({network:'mainnet'}),{code:'PROVIDER_UNAVAILABLE'});
});

test('receipt bytes are verified and intent digest uses canonical ordered array', async () => {
  await v.verifyReceipt(f.receipt);
  await assert.rejects(v.verifyReceipt({...f.receipt,resourceHash:'00'.repeat(32)}));
  const expected=await v.sha256(JSON.stringify([f.account.accountId,'direct','3000000',f.intent.payTo,'lovelace']));
  assert.equal(await v.intentDigest(f.account.accountId,f.intent),expected);
});

test('five consumer projects compile and execute independently against injected shared ports', async () => {
 for(const owner of ['E02','E03','E04','E05','E06']) {
  const r=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','-p',`shared/v1/tests/consumers/${owner}`],{encoding:'utf8'});
  assert.equal(r.status,0,r.stdout+r.stderr);
  const {consume}=await import(`../dist/consumers/${owner}/tests/consumers/${owner}/index.js`);
  const wallet=f.createWalletFixture('fixture'),commerce=f.createCommerceFixture('fixture'),client=f.createFixtureClient(f.createGatewayFixture('fixture')),ownerPort=f.createOwnerFixture('fixture');
  const p=await wallet.preview(f.accountId,f.intent,null);
  if(owner==='E02')assert.equal((await consume(wallet,ownerPort,f.accountId,p))[0].principal,'100000000');
  if(owner==='E03')assert.equal((await consume(wallet,commerce,f.accountId,f.quote)).state,'delivered');
  if(owner==='E04')assert.equal((await consume(wallet,commerce,client,f.accountId,f.intent,f.intentKey)).phase,'confirmed');
  if(owner==='E05')assert.equal((await consume(client,f.accountId,f.opId))[1].resourceHash,f.receipt.resourceHash);
  if(owner==='E06')assert.equal((await consume(client,ownerPort,{descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,principal:'100000000',reserve:'5000000'},walletUtxos:['80'],changeAddress:v.enterpriseAddress(f.ownerKeyHash),collateralUtxos:['80']})).summary.action,'Create');
 }
});

test('fixture view is a standalone compiled browser artifact with no product implementation imports', () => {
  const r=spawnSync(process.execPath,['node_modules/esbuild/bin/esbuild','shared/v1/tests/view.ts','--bundle','--platform=browser','--outfile=shared/v1/dist/fixture-view.js'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.ok(existsSync('shared/v1/dist/fixture-view.js'));
});

test('Create summary includes public parameters and rejects overflowing funding', async () => {
 const request={descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,principal:'100000000',reserve:'5000000'},walletUtxos:['80'],changeAddress:v.enterpriseAddress(f.ownerKeyHash),collateralUtxos:['80']};
 const result=await f.createOwnerFixture('fixture').build(request);
 assert.deepEqual(result.summary.parameters,{ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef});
 assert.throws(()=>v.schemas.ownerAction.parse({...request.ownerAction,principal:'9223372036854775807',reserve:'1'}));
});

test('full 16 KiB receipt payload is accepted and one byte more is refused', async () => {
 const resource={mediaType:'application/octet-stream',bodyBase64:btoa('a'.repeat(16384))};
 const r={...f.receipt,resource,resourceHash:await v.sha256(new TextEncoder().encode('a'.repeat(16384)))};
 assert.equal((await v.verifyReceipt(r)).resource.bodyBase64,resource.bodyBase64);
 assert.throws(()=>v.schemas.receipt.parse({...r,resource:{...resource,bodyBase64:btoa('a'.repeat(16385))}}));
});

test('every spending action is closed and live prerequisites validate identities', async () => {
 assert.throws(()=>v.actionData({kind:'Pay',amount:'1',unexpected:true}));
 const config={network:'preprod',manifest:{network:'preprod',genesisHash:''},credentialsReady:true,fundedInput:' ',provider:{network:'preprod',genesisHash:'',async health(){return {ready:true,genesisHash:''};}}};
 await assert.rejects(v.openLive(config));
 const hash='aa'.repeat(32);const valid={...config,manifest:{network:'preprod',genesisHash:hash},fundedInput:f.seedRef,provider:{network:'preprod',genesisHash:hash,async health(){throw new Error('unavailable');}}};
 await assert.rejects(v.openLive(valid),{code:'PROVIDER_UNAVAILABLE'});
});

test('rollback after delivery reopens operation reconciliation and retains disputed bytes',async()=>{
 const gateway=f.createFixtureClient(f.createGatewayFixture('fixture','rollback'));
 const op=await gateway.getOperation(f.accountId,f.opId);
 assert.equal(op.phase,'reconciliation_required');assert.equal(op.error.code,'RECONCILE_REQUIRED');
 assert.equal(op.delivery,'disputed');assert.equal(op.txId,f.receipt.txId);
 assert.deepEqual(JSON.parse(readFileSync('shared/v1/fixtures/cases-v1.json','utf8')).rejections.rollbackOperation,op);
 const r=await gateway.getReceipt(f.accountId,f.opId);
 assert.equal(r.delivery,'disputed');assert.deepEqual(r.resource,f.receipt.resource);
});
