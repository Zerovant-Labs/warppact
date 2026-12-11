import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

for (const project of ['shared/v1', 'off-chain/engine']) {
  const result = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', project], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stdout + result.stderr);
}
const v = await import('../../shared/v1/dist/index.js');
const f = await import('../../shared/v1/dist/testing.js');
const engine = await import('../../off-chain/engine/dist/index.js');

test('typed datum round trip preserves canonical F0 CBOR and integer bounds', () => {
  const golden = JSON.parse(readFileSync('shared/v1/fixtures/abi-v1.json', 'utf8'));
  for (const [datum, hex] of [[f.initialDatum, golden.initialDatum], [f.datum, golden.activeDatum]]) {
    const decoded = engine.decodeDatum(v.datumData(datum));
    assert.deepEqual(decoded, datum);
    assert.equal(v.dataToCbor(v.datumData(decoded)), hex);
  }
  const large = {...f.datum, seq:'9223372036854775807'};
  assert.deepEqual(engine.decodeDatum(v.datumData(large)), large);
});

test('datum decoding rejects malformed shapes, flags, addresses and quantities', () => {
  const change = (index, value) => {const data=v.datumData(f.datum);data.fields[index]=value;return data;};
  for (const data of [null, {}, {constructor:1,fields:[]}, {...v.datumData(f.datum), extra:1},
    change(0,{int:'2'}), change(1,{int:'01'}), change(1,{int:'9223372036854775808'}),
    change(5,{int:'2'}), change(6,{constructor:0,fields:[{bytes:'22'}]}),
    change(3,{constructor:1,fields:[{int:'1'}]}),
    change(8,{constructor:0,fields:[{constructor:0,fields:[]}]}),
    change(1,{int:'1',bytes:''})]) {
    assert.throws(() => engine.decodeDatum(data), {code:'INVALID_INPUT'});
  }
});

const descriptor = {accountId:f.accountId,ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,
  scriptHash:'55'.repeat(28),blueprintHash:'bb'.repeat(32),creationTxId:'66'.repeat(32),genesisHash:'cc'.repeat(32)};
const scriptAddress = 'addr_test1wp24242424242424242424242424242424242424242424gkrv2sl';
function setup() {
  const snapshot = {point:structuredClone(f.account.point),canonical:true,outputs:[{
    stateRef:f.stateRef,address:scriptAddress,values:[{unit:'lovelace',quantity:'105000000'},
      {unit:descriptor.scriptHash+'.5750',quantity:'1'}],datum:v.datumData(f.datum),depth:'2'}]};
  const provider = {network:'preprod',genesisHash:descriptor.genesisHash,
    async health(){return {ready:true,genesisHash:this.genesisHash};},
    async snapshot(){return structuredClone(snapshot);}};
  let now=f.fixtureClock;
  const signed=[];
  const signer={async authorizePay(...args){signed.push(args);throw new v.ContractError('SIGN_DENIED','No test signing');}};
  const wallet = engine.createWalletEngine({provider,signer,descriptors:[descriptor],clock:()=>now});
  return {wallet,provider,snapshot,signed,setNow(value){now=value;}};
}

test('account read uses the authentic marker only and keeps costs separate', async () => {
  const {wallet,snapshot} = setup();
  snapshot.outputs.push({...structuredClone(snapshot.outputs[0]),stateRef:'aa'.repeat(32)+'#0',
    values:[{unit:'lovelace',quantity:'900000000'}],datum:null});
  assert.deepEqual(await wallet.read(f.accountId), {...f.account,reserved:null});
  snapshot.outputs[0].values[0].quantity='9223372036854775807';
  assert.equal((await wallet.read(f.accountId)).principal,'9223372036849775807');
});

test('missing, duplicate, mixed, unmarked and under-reserved state fails closed', async () => {
  const mutations = [
    [s=>s.outputs.splice(0),'NOT_FOUND'],
    [s=>s.outputs.push({...structuredClone(s.outputs[0]),stateRef:'aa'.repeat(32)+'#0'}),'INVALID_INPUT'],
    [s=>s.outputs[0].values[1].quantity='2','INVALID_INPUT'],
    [s=>s.outputs[0].values.push({unit:'bb'.repeat(28)+'.01',quantity:'1'}),'INVALID_INPUT'],
    [s=>s.outputs[0].address=v.enterpriseAddress(f.ownerKeyHash),'INVALID_INPUT'],
    [s=>s.outputs[0].values[0].quantity='4999999','INVALID_INPUT'],
    [s=>s.outputs[0].values[0].quantity='9223372036854775808','PROVIDER_UNAVAILABLE'],
    [s=>s.outputs[0].datum.fields[6]={constructor:0,fields:[{bytes:f.ownerKeyHash}]},'INVALID_INPUT'],
  ];
  for (const [mutate,code] of mutations) {
    const {wallet,snapshot}=setup();mutate(snapshot);
    await assert.rejects(wallet.read(f.accountId),{code});
  }
});

test('preview quotes exact purchase authority with bounded external costs', async () => {
  const {wallet}=setup();
  const preview=await wallet.preview(f.accountId,f.intent,null);
  assert.deepEqual(preview,{accountId:f.accountId,stateRef:f.stateRef,intent:f.intent,amount:'3000000',
    payTo:f.intent.payTo,asset:'lovelace',feeUpper:'2000000',collateralUpper:'5000000',
    expiresAtMs:f.account.policy.expiryMs,point:f.account.point});
  assert.equal((await wallet.preview(f.accountId,{...f.intent,amount:'5000000'},null)).amount,'5000000');
  assert.equal((await wallet.preview(f.accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},f.quote)).amount,'3000000');
});

test('preview refuses cap, destination, lifetime, expiry, revoked and missing quote', async () => {
  for (const intent of [{...f.intent,amount:'5000001'}, {...f.intent,payTo:v.enterpriseAddress('44'.repeat(28))}]) {
    await assert.rejects(setup().wallet.preview(f.accountId,intent,null),{code:'POLICY_DENIED'});
  }
  const {wallet,snapshot,setNow}=setup();
  snapshot.outputs[0].datum=v.datumData({...f.datum,spent:'23000000'});
  await assert.rejects(wallet.preview(f.accountId,f.intent,null),{code:'POLICY_DENIED'});
  snapshot.outputs[0].datum=v.datumData(f.datum);
  setNow(BigInt(f.datum.expiryMs));
  assert.equal((await wallet.read(f.accountId)).spendable,'0');
  await assert.rejects(wallet.preview(f.accountId,f.intent,null),{code:'POLICY_DENIED'});
  setNow(f.fixtureClock);
  snapshot.outputs[0].datum=v.datumData({...f.initialDatum,ceiling:'25000000',spent:'3000000'});
  assert.equal((await wallet.read(f.accountId)).policy.spent,'3000000');
  await assert.rejects(wallet.preview(f.accountId,f.intent,null),{code:'POLICY_DENIED'});
  await assert.rejects(setup().wallet.preview(f.accountId,{kind:'x402',resourceId:'report-v1',maxAmount:'3000000'},null),{code:'COMMERCE_UNAVAILABLE'});
});

test('noncanonical and insufficiently confirmed state cannot authorize previews', async () => {
  const {wallet,snapshot}=setup();
  snapshot.canonical=false;
  assert.equal((await wallet.read(f.accountId)).confidence,'stale');
  assert.equal((await wallet.read(f.accountId)).spendable,'0');
  await assert.rejects(wallet.preview(f.accountId,f.intent,null),{code:'STALE_STATE'});
  snapshot.canonical=true;snapshot.outputs[0].depth='1';
  assert.equal((await wallet.read(f.accountId)).confidence,'pending');
  await assert.rejects(wallet.preview(f.accountId,f.intent,null),{code:'NOT_CONFIRMED'});
});

test('provider outage and network mismatch are sanitized and never use fixtures', async () => {
  const {wallet,provider}=setup();
  provider.health=async()=>{throw new Error('private provider credential');};
  await assert.rejects(wallet.read(f.accountId),{code:'PROVIDER_UNAVAILABLE',message:'Provider is unavailable'});
  const other=setup();other.provider.genesisHash='ee'.repeat(32);
  await assert.rejects(other.wallet.read(f.accountId),{code:'NETWORK_MISMATCH'});
  await assert.rejects(setup().wallet.read('devnet:'+descriptor.scriptHash+'.5750'),{code:'NETWORK_MISMATCH'});
});

test('transaction methods remain unavailable until verified T02 integration', async () => {
  const {wallet,signed,snapshot,setNow}=setup();const preview=await wallet.preview(f.accountId,f.intent,null);
  await assert.rejects(wallet.buildPay(preview,f.stateRef),{code:'PROVIDER_UNAVAILABLE'});
  const draft={bodyCborHex:'80',unsignedTxCborHex:'80',inputRef:f.stateRef,validToSlot:'120',fee:'1',collateralAtRisk:'1'};
  await assert.rejects(wallet.authorizePay(draft,preview),{code:'PROVIDER_UNAVAILABLE'});
  assert.equal(signed.length,0);
  snapshot.outputs[0].stateRef='aa'.repeat(32)+'#0';
  await assert.rejects(wallet.buildPay(preview,f.stateRef),{code:'STALE_STATE'});
  snapshot.outputs[0].stateRef=f.stateRef;setNow(BigInt(preview.expiresAtMs));
  await assert.rejects(wallet.buildPay(preview,f.stateRef),{code:'STALE_STATE'});
  await assert.rejects(engine.startLive({}),{code:'PROVIDER_UNAVAILABLE'});
});

test('malformed provider responses cannot escape as driver errors', async () => {
  for (const health of [null,undefined,{}, {ready:'yes',genesisHash:descriptor.genesisHash}]) {
    const {wallet,provider}=setup();provider.health=async()=>health;
    await assert.rejects(wallet.read(f.accountId),{code:'PROVIDER_UNAVAILABLE'});
  }
  for (const snapshot of [null, {}, {canonical:true,point:f.account.point,outputs:[{}]}]) {
    const {wallet,provider}=setup();provider.snapshot=async()=>snapshot;
    await assert.rejects(wallet.read(f.accountId),{code:'PROVIDER_UNAVAILABLE'});
  }
});

test('quote expiry, maximum and network cannot expand authority', async () => {
  const intent={kind:'x402',resourceId:'report-v1',maxAmount:'2999999'};
  await assert.rejects(setup().wallet.preview(f.accountId,intent,f.quote),{code:'POLICY_DENIED'});
  const expired={...f.quote,expiresAtMs:f.fixtureClock.toString()};
  await assert.rejects(setup().wallet.preview(f.accountId,{...intent,maxAmount:'3000000'},expired),{code:'POLICY_DENIED'});
});
