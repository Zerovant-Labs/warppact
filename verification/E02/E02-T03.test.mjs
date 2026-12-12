import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {buildOnce} from './fixtures.mjs';
await buildOnce();
// E02-T03. One scenario, two chains: the in-process fake chain (always) and a real local Yaci devnet when
// WP_E02_DEVNET=1 (start it first; see the engine README). Keys are generated per run. Nothing can reach Preprod.
const v=await import('../../shared/v1/dist/index.js');
const e=await import('../../off-chain/engine/dist/index.js');
const fixtures=await import('./fixtures.mjs');
const {utxoCbor}=await import('./owner-keyfile.mjs');
const {deserializeTx,scriptHashToBech32}=await import('@meshsdk/core-cst');
const {blake2b}=await import('blakejs');
const dir=mkdtempSync(join(tmpdir(),'e02t03-'));
const ADA=1000000n;
const refOf=u=>u.txHash+'#'+u.outputIndex;

async function fakeBackend() {
  const chain=fixtures.fakeChain();
  chain.profile.era.ttlSlots='120';
  await fixtures.fixtureChainParams(chain);
  chain.setEvaluate(async body=>({result:{EvaluationResult:Object.fromEntries((await fixtures.aikenSimulate(chain,String(body),{dir}))
    .map(u=>[u.tag+':'+u.index,{memory:u.mem,steps:u.steps}]))}}));
  chain.block(5);
  let funded=0;
  const mine=()=>{chain.block(chain.tip().slot+1);chain.block(chain.tip().slot+1);};
  const fetch=async(url,init={})=>{
    if(new URL(url).pathname.endsWith('/tx/submit')&&init.method==='POST') {
      const tx=deserializeTx(typeof init.body==='string'?init.body:Buffer.from(init.body).toString('hex')),body=tx.body(),id=String(tx.getId());
      chain.addTx({hash:id,mint:body.mint()?.size?1:0,
        inputs:body.inputs().values().map(i=>({ref:i.transactionId()+'#'+Number(i.index())})),
        outputs:body.outputs().map(o=>({address:o.address().toBech32(),
          amount:[{unit:'lovelace',quantity:o.amount().coin().toString()},...[...(o.amount().multiasset()?.entries()??[])].map(([u,q])=>({unit:String(u),quantity:q.toString()}))],
          inline_datum:o.datum()?.asInlineData()?.toCbor()??null}))});
      return new Response(JSON.stringify(id),{status:200,headers:{'content-type':'application/json'}});
    }
    return chain.fetch(url,init);
  };
  const profile={...chain.profile,fetch};
  return {name:'fake chain',profile,
    clock:()=>BigInt(chain.profile.genesis.systemStartMs)+BigInt(chain.tip().slot)*1000n,
    async fund(address,lovelace) {
      const hash=(++funded).toString(16).padStart(64,'e');
      chain.addTx({hash,outputs:[{address,amount:[{unit:'lovelace',quantity:String(lovelace)}]}]});mine();
      return hash+'#0';
    },
    async settle(){mine();}};
}

async function devnetBackend() {
  const api='http://127.0.0.1:8080/api/v1',admin='http://127.0.0.1:10000/local-cluster/api';
  const get=async path=>{const r=await globalThis.fetch(api+path,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw new Error(path+' '+r.status);return r.json();};
  const genesis=await get('/genesis'),checkpoint=await get('/blocks/1'),startMs=String(BigInt(genesis.system_start)*1000n);
  assert.equal(genesis.network_magic,42,'this is a local devnet');
  const slotLengthMs=String(genesis.slot_length*1000);
  const profile={network:'devnet',baseUrl:api,genesisHash:checkpoint.hash,checkpoint:{height:'1',hash:checkpoint.hash},
    genesis:{networkMagic:genesis.network_magic,systemStartMs:startMs,epochLength:genesis.epoch_length,slotLengthMs},
    era:{zeroTimeMs:startMs,zeroSlot:'0',slotLengthMs,ttlSlots:'120'}};
  const height=async()=>(await get('/blocks/latest')).height;
  const settle=async()=>{const target=await height()+3;while(await height()<target)await delay(500);};
  const utxosAt=async address=>{const r=await globalThis.fetch(api+'/addresses/'+address+'/utxos');if(r.status===404)return [];return r.json();};
  return {name:'Yaci devnet',profile,clock:()=>BigInt(Date.now()),settle,
    async fund(address,lovelace) {
      const before=new Set((await utxosAt(address)).map(u=>u.tx_hash+'#'+u.output_index));
      const r=await globalThis.fetch(admin+'/addresses/topup',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({address,adaAmount:Number(lovelace/ADA)}),signal:AbortSignal.timeout(30000)});
      assert.ok(r.ok,'faucet top-up');
      for(let i=0;i<60;i++) {
        const fresh=(await utxosAt(address)).find(u=>!before.has(u.tx_hash+'#'+u.output_index));
        if(fresh) {await settle();return fresh.tx_hash+'#'+fresh.output_index;}
        await delay(500);
      }
      throw new Error('faucet output not indexed');
    }};
}

function delegateKey() {
  const pair=generateKeyPairSync('ed25519');
  const publicKey=Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url');
  const seed=Buffer.from(pair.privateKey.export({format:'jwk'}).d,'base64url').toString('hex');
  return {keyHash:Buffer.from(blake2b(publicKey,undefined,28)).toString('hex'),
    envelope:Buffer.from(JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',cborHex:'5820'+seed}))};
}

async function scenario(t,backend) {
  const ownerKey=await fixtures.fixtureOwnerKey(),delegate=delegateKey(),merchantKey=await fixtures.fixtureOwnerKey();
  const owner=ownerKey.keyHash,ownerAddress=v.enterpriseAddress(owner),merchant=v.enterpriseAddress(merchantKey.keyHash),delegateAddress=v.enterpriseAddress(delegate.keyHash);
  const provider=e.createBlockfrostProvider(backend.profile),blueprint=fixtures.fixtureBlueprint(),blueprintHash=fixtures.G1.sha256;
  const scripts=await e.createScriptSource({blueprint,blueprintHash,network:'devnet',genesisHash:provider.genesisHash});
  const clock=backend.clock,descriptors=[];
  const seedA=await backend.fund(ownerAddress,60n*ADA),seedB=await backend.fund(ownerAddress,40n*ADA);
  let feeRef=await backend.fund(ownerAddress,200n*ADA);
  const collateralRef=await backend.fund(ownerAddress,5n*ADA);
  const delegateFee=await backend.fund(delegateAddress,5n*ADA),delegateCollateral=await backend.fund(delegateAddress,5n*ADA);
  let mono=0n;
  const pool={feeRefs:[delegateFee],collateralRef:delegateCollateral};
  const runtime=(signer=null,funds=null)=>e.createEngineRuntime({ownerKeyHash:owner,provider,scripts,descriptors,clock,signer,delegateFunds:funds});
  const read=async id=>runtime().owner.read(id);
  const resolveOne=async ref=>(await provider.resolve([ref]))[0];
  const lovelaceAt=async ref=>(await resolveOne(ref)).value.lovelace;
  const outputsOf=hex=>deserializeTx(hex).body().outputs().map(o=>({address:o.address().toBech32(),lovelace:o.amount().coin()}));
  const paidTo=(hex,address)=>outputsOf(hex).filter(o=>o.address===address).reduce((s,o)=>s+o.lovelace,0n);
  const settled=async(id,txId)=>{
    for(let i=0;i<40;i++) {
      await backend.settle();
      try {const account=await read(id);if(account.stateRef.startsWith(txId)&&account.confidence==='confirmed')return account;} catch(error) {if(!['STALE_STATE','NOT_FOUND'].includes(error.code))throw error;}
    }
    throw new Error('not confirmed: '+txId);
  };

  // Owner operations: build, owner witness over the exact body, submit once. The fee input is the owner's own change.
  async function ownerOp(action,{descriptor,seed}={}) {
    const r=runtime();
    const wallet=[...(seed?[seed]:[]),feeRef];
    const walletUtxos=[];for(const ref of wallet)walletUtxos.push(utxoCbor(await resolveOne(ref),ownerAddress));
    const request={descriptor:descriptor??null,ownerAction:action,walletUtxos,changeAddress:ownerAddress,collateralUtxos:[utxoCbor(await resolveOne(collateralRef),ownerAddress)]};
    const inputsBefore=new Map();
    for(const ref of wallet)inputsBefore.set(ref,await lovelaceAt(ref));
    const {draft,summary}=await r.owner.build(request);
    const signed=await r.owner.assemble(draft,await ownerKey.witnessSet(draft.bodyCborHex));
    const made=descriptor??await r.descriptorForDraft(draft);
    const txId=await provider.submit(signed),body=deserializeTx(signed).body();
    const used=body.inputs().values().map(i=>i.transactionId()+'#'+Number(i.index()));
    await backend.settle();
    const change=outputsOf(signed).map((o,i)=>({...o,i})).filter(o=>o.address===ownerAddress).at(-1);
    if(used.includes(feeRef))feeRef=txId+'#'+change.i;
    return {draft,summary,signed,txId,descriptor:made,fee:body.fee(),used,inputsBefore};
  }

  let A,B;
  await t.test('account_lifecycle: two identities, fund, inspect, withdraw, close, exact owner payouts',async()=>{
    const a=await ownerOp({kind:'Create',ownerKeyHash:owner,seedRef:seedA,principal:String(25n*ADA),reserve:String(5n*ADA)},{seed:seedA});
    A=a.descriptor;descriptors.push(A);await settled(A.accountId,a.txId);
    const b=await ownerOp({kind:'Create',ownerKeyHash:owner,seedRef:seedB,principal:String(10n*ADA),reserve:String(2n*ADA)},{seed:seedB});
    B=b.descriptor;descriptors.push(B);await settled(B.accountId,b.txId);
    assert.notEqual(A.accountId,B.accountId);
    let account=await read(A.accountId);
    assert.deepEqual([account.principal,account.reserve,account.policy.enabled],[String(25n*ADA),String(5n*ADA),false]);
    const funded=await ownerOp({kind:'Fund',deltaPrincipal:String(2n*ADA),deltaReserve:'0'},{descriptor:A});
    account=await settled(A.accountId,funded.txId);assert.equal(account.principal,String(27n*ADA));
    const withdrawn=await ownerOp({kind:'Withdraw',amount:String(3n*ADA)},{descriptor:B});
    account=await settled(B.accountId,withdrawn.txId);assert.equal(account.principal,String(7n*ADA));
    const inputSum=[...withdrawn.inputsBefore.values()].reduce((s,x)=>s+x,0n);
    assert.equal(paidTo(withdrawn.signed,ownerAddress),inputSum+3n*ADA-withdrawn.fee,'withdrawal pays the owner exactly');
    const closed=await ownerOp({kind:'Close'},{descriptor:B});
    const closeInputs=[...closed.inputsBefore.values()].reduce((s,x)=>s+x,0n);
    assert.equal(paidTo(closed.signed,ownerAddress),closeInputs+9n*ADA-closed.fee,'close returns all of principal and reserve');
    await assert.rejects(read(B.accountId));
    assert.equal((await read(A.accountId)).principal,String(27n*ADA),'the other account is untouched');
  });

  let account;
  await t.test('real_operations and cost_separation: preview equals the signed body and the chain; stale and revoked requests are refused',async()=>{
    const set=await ownerOp({kind:'Set',limit:String(10n*ADA),delegate:delegate.keyHash,cap:String(3n*ADA),merchant,expiryMs:String(clock()+86400000n)},{descriptor:A});
    account=await settled(A.accountId,set.txId);
    const instance=await scripts.verify(A);
    const signer=e.createDelegateSigner({delegateKey:Buffer.from(delegate.envelope),pool,era:backend.profile.era,clock,monotonicClock:()=>mono,
      accounts:{[A.accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,delegateKeyHash:delegate.keyHash,payTo:merchant,expiryMs:account.policy.expiryMs}}});
    mono=241000n; // test only: the real process waits out its quarantine
    const pay=runtime(signer,pool);
    const intent={kind:'direct',amount:String(2n*ADA),payTo:merchant,asset:'lovelace'};
    await assert.rejects(pay.wallet.preview(A.accountId,{...intent,amount:String(4n*ADA)},null),'over the cap');
    await assert.rejects(pay.wallet.preview(A.accountId,{...intent,payTo:ownerAddress},null),'another recipient');
    // cost_separation: a chain that would charge more than the signer limits is refused before anything is signed.
    for(const [label,change] of [['fee over 2 ADA',p=>{p.minFeeB=2500000;}],['collateral over 5 ADA',p=>{p.collateralPercent=3000;}]]) {
      const dear={...provider,context:async()=>{const c=await provider.context();change(c.environment.params);return c;}};
      const costly=e.createEngineRuntime({ownerKeyHash:owner,provider:dear,scripts,descriptors,clock,signer,delegateFunds:pool});
      await assert.rejects(async()=>{const p=await costly.wallet.preview(A.accountId,intent,null);await costly.wallet.authorizePay(await costly.wallet.buildPay(p,account.stateRef),p);},
        error=>typeof error.code==='string',label);
    }
    const preview=await pay.wallet.preview(A.accountId,intent,null);
    const draft=await pay.wallet.buildPay(preview,account.stateRef);
    const attempt=await pay.wallet.authorizePay(draft,preview);
    assert.deepEqual(outputsOf(attempt.signedCborHex),outputsOf(draft.unsignedTxCborHex));
    const delegateBefore=await lovelaceAt(delegateFee),ownerFeeBefore=await lovelaceAt(feeRef);
    const payState=account.stateRef;
    assert.equal(await pay.wallet.submitDirect(attempt),attempt.txId);
    const next=await settled(A.accountId,attempt.txId);
    assert.equal(BigInt(account.principal)-BigInt(next.principal),2n*ADA,'principal falls by the price only');
    assert.equal(next.reserve,account.reserve);assert.equal(next.policy.spent,String(2n*ADA));
    assert.equal(await lovelaceAt(attempt.txId+'#1'),2n*ADA,'merchant output on chain');
    assert.equal(await lovelaceAt(attempt.txId+'#2'),delegateBefore-BigInt(draft.fee),'the delegate alone pays the fee');
    assert.equal(await lovelaceAt(feeRef),ownerFeeBefore,'no owner input is spent');
    assert.ok(BigInt(draft.fee)<=2n*ADA&&BigInt(draft.collateralAtRisk)<=5n*ADA);
    await assert.rejects(pay.wallet.buildPay(preview,account.stateRef),{code:'STALE_STATE'},'old preview after the spend');
    await assert.rejects(pay.wallet.submitDirect(attempt),{code:'RECONCILE_REQUIRED'},'never a second submit');
    const seen=await provider.observe(attempt.txId,payState,attempt.validToSlot);
    assert.equal(seen.kind,'included');assert.ok(BigInt(seen.depth)>=2n);
    const revoke=await ownerOp({kind:'Revoke'},{descriptor:A});
    account=await settled(A.accountId,revoke.txId);
    assert.equal(account.policy.enabled,false);assert.equal(account.policy.spent,String(2n*ADA),'spent survives revocation');
    await assert.rejects(pay.wallet.preview(A.accountId,intent,null),'revoked');
    const lapsed=await provider.observe('f'.repeat(64),account.stateRef,'1');
    assert.equal(lapsed.kind,'expiredUnspent','an unsent transaction past its validity with a live input');
    assert.ok(BigInt(lapsed.depth)>=2n);
  });

  await t.test('offline_gateway_recovery: a standalone owner service, with no gateway or delegate, returns the full value',async()=>{
    const code='cd'.repeat(32),bundle=readFileSync('off-chain/engine/dist/browser.bundle.js','utf8');
    const service=await e.startRecovery({provider:backend.profile,blueprint,blueprintHash,ownerKeyHash:owner,descriptors:[A],operatorCode:code,port:0,browserBundle:bundle,clock});
    try {
      const call=(path,body,cookie)=>globalThis.fetch(service.origin+path,body===undefined?{headers:cookie?{cookie}:{}}:
        {method:'POST',headers:{origin:service.origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});
      const cookie=(await call('/owner/v1/session',{code})).headers.get('set-cookie').split(';')[0];
      const before=await lovelaceAt(feeRef),value=BigInt(account.principal)+BigInt(account.reserve);
      const request={descriptor:A,ownerAction:{kind:'Close'},walletUtxos:[utxoCbor(await resolveOne(feeRef),ownerAddress)],changeAddress:ownerAddress,
        collateralUtxos:[utxoCbor(await resolveOne(collateralRef),ownerAddress)]};
      const response=await call('/owner/v1/build',request,cookie);assert.equal(response.status,200,await response.clone().text());
      const {draft}=await response.json();
      const signed=await service.owner.assemble(draft,await ownerKey.witnessSet(draft.bodyCborHex));
      assert.equal(paidTo(signed,ownerAddress),before+value-deserializeTx(signed).body().fee(),'full payout of principal and reserve');
      const txId=await provider.submit(signed);await backend.settle();
      assert.equal(await lovelaceAt(txId+'#0'),value,'the account value arrives as its own owner output');
    } finally {await service.close();}
    await assert.rejects(read(A.accountId),'the account is gone');
  });
}

function yaciShapes(backend) {
  const inner=backend.profile.fetch;
  const reshape=value=>{
    if(Array.isArray(value))return value.map(reshape);
    if(!value||typeof value!=='object')return value;
    const out=Object.fromEntries(Object.entries(value).filter(([key])=>key!=='collateral'&&key!=='consumed_by_tx').map(([key,x])=>[key,reshape(x)]));
    if(typeof out.inline_datum==='string'&&!('block_number' in out))out.inline_datum_json={constructor:0,fields:[]};
    if(typeof out.valid_contract==='boolean') {out.invalid=!out.valid_contract;delete out.valid_contract;delete out.block;delete out.asset_mint_or_burn_count;}
    if('coins_per_utxo_size' in out)delete out.epoch;
    return out;
  };
  return async(url,init)=>{
    if(new URL(url).pathname.endsWith('/previous'))return new Response('{}',{status:404});
    const response=await inner(url,init);
    if(!response.ok)return response;
    return new Response(JSON.stringify(reshape(await response.json())),{status:response.status,headers:{'content-type':'application/json'}});
  };
}

test('E02-T03 on the fake chain with Yaci Store response shapes',{timeout:600000},async t=>{
  const backend=await fakeBackend();
  backend.profile={...backend.profile,fetch:yaciShapes(backend)};
  await scenario(t,backend);
});
test('the Yaci adaptations never apply to Preprod',async()=>{
  const chain=fixtures.fakeChain();
  await fixtures.fixtureChainParams(chain);
  chain.block(5);
  const body={hash:'ab'.repeat(32),block_height:1,slot:1,invalid:false,inline_datum_json:{constructor:0}};
  const preprod='https://cardano-preprod.blockfrost.io/api/v0'; // never contacted: every request goes to the fake chain
  const json=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
  const fetch=async(url,init)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/txs/'+body.hash))return json(body);
    if(String(url)===preprod+'/genesis')return json({network_magic:1,system_start:1654041600,epoch_length:432000,slot_length:1});
    return chain.fetch(String(url).replace(preprod,chain.profile.baseUrl),init);
  };
  const read=network=>e.createBlockfrostProvider({...chain.profile,network,fetch,...(network==='preprod'?{baseUrl:preprod,projectId:'preprodSyntheticOnly',
    genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},
    era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'120'}}:{})})
    .observe(body.hash,'cd'.repeat(32)+'#0',null);
  await assert.rejects(read('preprod'),error=>error.diagnostic?.path==='/txs/'+body.hash&&error.diagnostic.kind==='malformed','Preprod parses the body untouched');
  const devnet=await read('devnet').then(()=>null,error=>error);
  assert.notEqual(devnet?.diagnostic?.kind,'malformed','devnet drops the redundant datum JSON');
});

test('E02-T03 on the fake chain',{timeout:600000},async t=>scenario(t,await fakeBackend()));
test('E02-T03 on a local Yaci devnet',{timeout:900000,skip:process.env.WP_E02_DEVNET!=='1'&&'BLOCKED: no devnet in this run (set WP_E02_DEVNET=1 with Yaci running)'},
  async t=>scenario(t,await devnetBackend()));

const PREPROD_BASE='https://cardano-preprod.blockfrost.io/api/v0';

// A Preprod-profile provider over an in-process chain with one account: nothing leaves the process. `reshape` rewrites
// a successful chain answer and `respond` replaces one, so a test can present what Preprod must refuse.
async function preprodRig(createBlockfrostProvider,{reshape,respond}={}) {
  const chain=fixtures.fakeChain();await fixtures.fixtureChainParams(chain);
  const trace=[];
  const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
  const fetch=async(url,init={})=>{
    const method=init.method??'GET',path=String(url).slice(PREPROD_BASE.length);
    trace.push(method+' '+path);
    const replaced=respond?.(path);
    if(replaced)return json(...replaced);
    if(path==='/genesis')return json({network_magic:1,system_start:1654041600,epoch_length:432000,slot_length:1});
    const response=await chain.fetch(chain.profile.baseUrl+path,init);
    return reshape&&response.ok?json(reshape(path.split('?')[0],await response.json()),response.status):response;
  };
  const provider=createBlockfrostProvider({...chain.profile,network:'preprod',baseUrl:PREPROD_BASE,projectId:'preprodSyntheticOnly',fetch,
    genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},
    era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'120'},
    retry:{attempts:4,backoffMs:[1],sleep:async()=>{}}});

  const owner='11'.repeat(28),scriptHash='22'.repeat(28),marker=scriptHash+'5750';
  const ownerAddress=v.enterpriseAddress(owner);
  const address=String(scriptHashToBech32(scriptHash,undefined,0));
  const seed='aa'.repeat(32),creation='bb'.repeat(32);
  chain.block(10);
  chain.addTx({hash:seed,outputs:[{address:ownerAddress,amount:[{unit:'lovelace',quantity:'50000000'}]}]});
  chain.block(20);
  chain.addTx({hash:creation,mint:1,inputs:[{ref:seed+'#0'}],outputs:[{address,inline_datum:'d8798a01001a004c4b40d87a800000d87a8000d87a8000',
    amount:[{unit:'lovelace',quantity:'30000000'},{unit:marker,quantity:'1'}]}]});
  chain.block(30);chain.block(40);chain.block(50);
  const descriptor={accountId:'preprod:'+scriptHash+'.5750',scriptHash,seedRef:seed+'#0',ownerKeyHash:owner,blueprintHash:fixtures.G1.sha256,creationTxId:creation,genesisHash:chain.profile.genesisHash};
  return {provider,descriptor,seed,creation,trace};
}

// The Preprod provider request by request.
async function preprodTrace(createBlockfrostProvider) {
  let failing=null;
  const {provider,descriptor,seed,creation,trace}=await preprodRig(createBlockfrostProvider,
    {respond:path=>failing&&path.startsWith(failing)?[{},500]:null});
  const step=async(name,run)=>{
    trace.push('--- '+name);
    try {trace.push('=> '+JSON.stringify(await run(),(key,x)=>key==='evaluator'?undefined:typeof x==='bigint'?x.toString():x));}
    catch(error) {trace.push('!! '+error.code+' '+JSON.stringify(error.diagnostic??null));}
  };
  await step('health',()=>provider.health());
  await step('context',()=>provider.context());
  await step('verifyCreation',()=>provider.verifyCreation(descriptor));
  await step('snapshot',()=>provider.snapshot(descriptor));
  await step('resolve',()=>provider.resolve([creation+'#0']));
  await step('observe included',()=>provider.observe(creation,seed+'#0',null));
  await step('observe unseen',()=>provider.observe('cc'.repeat(32),creation+'#0',null));
  await step('observe expired',()=>provider.observe('cc'.repeat(32),creation+'#0','25'));
  await step('submit once',()=>provider.submitWithOutcome('84a0'));
  failing='/tx/submit';await step('submit fails',()=>provider.submitWithOutcome('84a0'));
  failing='/epochs/';await step('read retries',()=>provider.context());
  return trace;
}

// Golden: sha256 of the trace captured with engine/src/blockfrost.ts as on develop before the Yaci adaptations
// (sha256 6347f37a…), over the same script. A change here means Preprod's live behaviour changed.
test('Preprod request trace, results and diagnostics are unchanged by the devnet adaptations',async()=>{
  const trace=await preprodTrace(e.createBlockfrostProvider);
  assert.equal(trace.filter(line=>line==='POST /tx/submit').length,2,'one POST per submit call, including the failing one');
  assert.equal(createHash('sha256').update(trace.join('\n')+'\n').digest('hex'),'425625d758a1e34f48f55708772d6764f8611fadecb4b5a8450b4a2ab14f3dfb',trace.join('\n'));
});

// One refusal per devnet guard: each answer below is what Yaci Store sends, and Preprod must not adapt it.
const drop=(object,key)=>{const {[key]:_,...rest}=object;return rest;};
const rig=reshape=>preprodRig(e.createBlockfrostProvider,{reshape});

test('Preprod refuses protocol parameters without an epoch',async()=>{
  const {provider}=await rig((path,body)=>path==='/epochs/latest/parameters'?drop(body,'epoch'):body);
  await assert.rejects(provider.context(),{code:'PROVIDER_UNAVAILABLE'});
});
test('Preprod does not default a missing mint count',async()=>{
  const plain=await rig();
  assert.equal(await plain.provider.verifyCreation(plain.descriptor),true,'the untouched account verifies');
  const {provider,descriptor}=await rig((path,body)=>/^\/txs\/[0-9a-f]{64}$/.test(path)?drop(body,'asset_mint_or_burn_count'):body);
  assert.equal(await provider.verifyCreation(descriptor),false);
});
test('Preprod does not derive valid_contract from an invalid flag',async()=>{
  const {provider,descriptor,seed,creation}=await rig((path,body)=>/^\/txs\/[0-9a-f]{64}$/.test(path)?{...drop(body,'valid_contract'),invalid:false}:body);
  await assert.rejects(provider.verifyCreation(descriptor),{code:'PROVIDER_UNAVAILABLE'});
  await assert.rejects(provider.observe(creation,seed+'#0',null),{code:'PROVIDER_UNAVAILABLE'});
});
test('Preprod does not match a seed input that lacks the collateral flag',async()=>{
  const {provider,descriptor}=await rig((path,body)=>path.endsWith('/utxos')&&body.inputs?{...body,inputs:body.inputs.map(row=>drop(row,'collateral'))}:body);
  assert.equal(await provider.verifyCreation(descriptor),false);
});
test('Preprod does not select outputs that lack the collateral flag',async()=>{
  const {provider,seed,creation}=await rig((path,body)=>path.endsWith('/utxos')&&body.outputs?{...body,outputs:body.outputs.map(row=>drop(row,'collateral'))}:body);
  const seen=await provider.observe(creation,seed+'#0',null);
  assert.deepEqual([seen.kind,seen.outputs],['included',[]]);
});
test('Preprod never walks block heights when the previous-blocks listing is missing',async()=>{
  const {provider,creation,trace}=await preprodRig(e.createBlockfrostProvider,{respond:path=>path.includes('/previous')?[{},404]:null});
  await assert.rejects(provider.observe('cc'.repeat(32),creation+'#0','25'),{code:'PROVIDER_UNAVAILABLE'});
  const listing=trace.findIndex(line=>line.includes('/previous'));
  assert.ok(listing>=0);
  assert.deepEqual(trace.slice(listing).filter(line=>!line.includes('/previous')),[],'no /blocks/{height} request follows');
});
