// E04-T02 gateway over the real wallet engine, the real delegate signer and the published validator.
// Most cases run on the in-process Blockfrost-shaped chain of verification/E02/fixtures.mjs, with scripts in pinned Aiken.
// The last test repeats gateway_restart, ambiguous_restart and concurrent_limit on a real local Yaci devnet. It runs only
// with WP_E04_DEVNET=1 and a devnet that is already up. Keys are made per run. Nothing can reach Preprod; no merchant is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import * as chainFixtures from '../E02/fixtures.mjs';
await chainFixtures.buildOnce();
const v=await import('../../shared/v1/dist/index.js');
const testing=await import('@warppact/v1/testing');
const e=await import('../../off-chain/engine/dist/index.js');
const g=await import('../../off-chain/gateway/dist/index.js');
const scripted=await import('./fixtures.mjs');
const {utxoCbor}=await import('../E02/owner-keyfile.mjs');
const {deserializeTx}=await import('@meshsdk/core-cst');
const {blake2b}=await import('blakejs');

const ADA=1000000n,merchant=testing.intent.payTo;
const pay=(amount=2n*ADA,payTo=merchant)=>({kind:'direct',amount:String(amount),payTo,asset:'lovelace'});
const code=expected=>error=>error?.code===expected;
const scratch=t=>{const dir=mkdtempSync(join(tmpdir(),'wp-e04t02-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};

function delegateKey() {
  const pair=generateKeyPairSync('ed25519');
  const raw=name=>Buffer.from((name==='x'?pair.publicKey:pair.privateKey).export({format:'jwk'})[name],'base64url');
  return {keyHash:Buffer.from(blake2b(raw('x'),undefined,28)).toString('hex'),
    envelope:Buffer.from(JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',cborHex:'5820'+raw('d').toString('hex')}))};
}

/** A granted account, a delegate pool, a signer behind its socket and a gateway served over HTTP. */
async function setup(t,{fees=[5n*ADA],collateral=5n*ADA,quarantined=false,settledIntervalMs=0,signerTimes={}}={}) {
  const dir=scratch(t),key=delegateKey();
  const payer=await chainFixtures.fixturePayer(e,v,testing,{dir,delegateKeyHash:key.keyHash}),{chain,descriptor,scripts,clock,delegateAddress}=payer;
  const fund=(hash,amounts)=>chain.addTx({hash,outputs:amounts.map(amount=>({address:delegateAddress,amount}))});
  const ada=q=>[{unit:'lovelace',quantity:String(q)}];
  fund('d1'.repeat(32),[collateral,...fees].map(x=>typeof x==='bigint'?ada(x):x));
  const mine=(n=2)=>{for(let i=0;i<n;i++)chain.block(chain.tip().slot+1);};
  mine();
  const pool={feeRefs:fees.map((_,i)=>'d1'.repeat(32)+'#'+(i+1)),collateralRef:'d1'.repeat(32)+'#0'};

  // land: the ledger takes the bytes; answer: the sender hears about it.
  const submits=[],net={land:true,answer:true,reads:0};
  const apply=hex=>{
    const tx=deserializeTx(hex),body=tx.body(),id=String(tx.getId());
    if(!chain.txs.has(id))chain.addTx({hash:id,inputs:body.inputs().values().map(i=>({ref:i.transactionId()+'#'+Number(i.index())})),
      outputs:body.outputs().map(o=>({address:o.address().toBech32(),inline_datum:o.datum()?.asInlineData()?.toCbor()??null,
        amount:[...ada(o.amount().coin()),...[...(o.amount().multiasset()?.entries()??[])].map(([unit,q])=>({unit:String(unit),quantity:String(q)}))]}))});
    return id;
  };
  const provider=e.createBlockfrostProvider({...chain.profile,async fetch(url,init={}){
    if(!String(url).endsWith('/tx/submit')){net.reads++;return chain.fetch(url,init);}
    submits.push(String(init.body));
    const id=net.land?apply(String(init.body)):deserializeTx(String(init.body)).getId();
    if(!net.answer)throw new Error('connection reset');
    return new Response(JSON.stringify(String(id)),{headers:{'content-type':'application/json'}});
  }});

  const monotonic={now:0n};
  const instance=await scripts.verify(descriptor);
  const backend=e.createDelegateSigner({delegateKey:key.envelope,pool,era:chain.profile.era,clock,monotonicClock:()=>monotonic.now,
    accounts:{[descriptor.accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,delegateKeyHash:key.keyHash,payTo:merchant,expiryMs:testing.datum.expiryMs}}});
  if(!quarantined)monotonic.now=241000n;
  const ipc=randomBytes(32),socketPath=join(dir,'signer.sock'),statusPath=join(dir,'signer-status.sock');
  const worker=await g.startSignerWorker({socketPath,secret:ipc,backend,accounts:new Set([descriptor.accountId]),clock});
  t.after(()=>worker.close());
  const status=await e.serveSignerStatus({socketPath:statusPath,secret:ipc,backend,clock});
  t.after(()=>status.close());

  const path=join(dir,'gateway.sqlite'),pepper=g.loadSecret(join(dir,'auth.key'),{create:true});
  const c={chain,descriptor,accountId:descriptor.accountId,payer,pool,net,submits,mine,apply,clock,monotonic,provider,fund,ada,delegateAddress,path,store:null};
  c.stop=async()=>{if(c.service)await c.service.close();c.store?.close();c.service=c.store=null;};
  c.boot=async()=>{
    await c.stop();
    c.store=g.openStore(path,{exclusive:true});
    g.createOwnerActivity({store:c.store,pepper,network:'devnet',clock,activity:()=>({items:[],nextCursor:null})}).registerAccount(descriptor);
    const auth=g.createAuth(c.store,pepper,clock);
    auth.registerPrincipal('agent-1',c.accountId,['read','preview','pay']);auth.registerPrincipal('viewer',c.accountId,['read']);
    c.tokens={agent:auth.issueToken('agent-1').token,viewer:auth.issueToken('viewer').token};
    // The interval is far longer than any test: every pass after the first is an explicit c.pass().
    c.service=await g.startGateway({store:c.store,pepper,provider,scripts,era:chain.profile.era,clock,port:0,intervalMs:3600000,settledIntervalMs,
      signer:{...g.createSignerClient({socketPath,secret:ipc}),status:()=>e.querySignerStatus({socketPath:statusPath,secret:ipc,clock}),...signerTimes},
      pool:{...pool,accountId:c.accountId,delegateKeyHash:key.keyHash}});
    await c.service.gateway.reconcile();
  };
  c.pass=()=>c.service.gateway.reconcile();
  c.http=async(path,{body,token=c.tokens.agent,key:intentKey}={})=>{
    const response=await fetch(`http://127.0.0.1:${c.service.port}${path}`,{method:body?'POST':'GET',body:body&&JSON.stringify(body),
      headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{}),...(intentKey?{'idempotency-key':intentKey}:{})}});
    return {status:response.status,body:await response.json()};
  };
  const base=`/v1/accounts/${encodeURIComponent(c.accountId)}`;
  c.pay=(n=1,intent=pay(),token)=>c.http(base+'/operations',{body:intent,key:scripted.key(n),token});
  c.get=(suffix='',options)=>c.http(base+suffix,options);
  c.operation=async opId=>(await c.get('/operations/'+opId)).body;
  t.after(()=>c.stop());
  await c.boot();
  return c;
}
const inputsOf=hex=>deserializeTx(hex).body().inputs().values().map(i=>i.transactionId()+'#'+Number(i.index()));

test('direct payment: agent HTTP request, real signature, confirmed on chain with an exact receipt',async t=>{
  const c=await setup(t);
  const before=(await c.get()).body;
  assert.equal((await c.get('/permissions')).body.allowedKinds.join(),'direct');
  const preview=await c.get('/previews',{body:pay()});
  assert.equal(preview.status,200);assert.equal(preview.body.payTo,merchant);

  const first=await c.pay();
  assert.equal(first.status,202,JSON.stringify(first.body));
  assert.equal(first.body.phase,'submitted');
  const {opId,txId}=first.body;
  assert.equal((await c.get()).body.reserved==='0',true,'the state output already moved, so nothing is subtracted twice');
  assert.equal((await c.get(`/operations/${opId}/receipt`)).body.code,'NOT_CONFIRMED');
  await c.pass();assert.equal((await c.operation(opId)).phase,'pending');
  c.mine();await c.pass();
  assert.equal((await c.operation(opId)).phase,'confirmed');
  const receipt=(await c.get(`/operations/${opId}/receipt`)).body;
  assert.deepEqual([receipt.txId,receipt.amount,receipt.payTo,receipt.outputIndex,receipt.delivery],[txId,String(2n*ADA),merchant,'1','none']);

  const after=(await c.get()).body;
  assert.equal(BigInt(before.principal)-BigInt(after.principal),2n*ADA);
  assert.equal(after.policy.spent,String(2n*ADA));assert.equal(after.reserve,before.reserve);assert.equal(after.stateRef,txId+'#0');
  const replay=await c.pay();
  assert.deepEqual([replay.status,replay.body.opId,c.submits.length],[200,opId,1],'the same key never pays twice');
  assert.equal((await c.pay(1,pay(3n*ADA))).body.code,'IDEMPOTENCY_CONFLICT');
});

test('out of policy: the gateway refuses through the engine before anything is signed or sent',async t=>{
  let signatures=0;
  const c=await setup(t,{signerTimes:{async authorizePay(){signatures++;throw new Error('must not sign');}}});
  for(const [n,intent] of [[1,pay(6n*ADA)],[2,pay(2n*ADA,c.payer.ownerAddress)],[3,pay(90n*ADA)]]){
    const refused=await c.pay(n,intent);
    assert.equal(refused.body.code,'POLICY_DENIED');
    assert.equal((await c.operation(refused.body.opId)).phase,'rejected');
  }
  const purchase=await c.pay(4,{kind:'x402',resourceId:'report-v1',maxAmount:String(2n*ADA)});
  assert.equal(purchase.body.code,'COMMERCE_UNAVAILABLE','no merchant is wired, so nothing pretends to be one');
  assert.equal((await c.pay(5,pay(),c.tokens.viewer)).body.code,'SCOPE_DENIED');
  assert.equal((await c.get('/previews',{body:pay(),token:c.tokens.viewer})).body.code,'SCOPE_DENIED');
  assert.equal((await c.http('/v1/accounts/'+encodeURIComponent('devnet:'+'ab'.repeat(28)+'.5750'))).body.code,'SCOPE_DENIED');
  assert.deepEqual([signatures,c.submits.length],[0,0]);
  assert.equal((await c.get()).body.policy.spent,'0');
});

test('ambiguous_restart: a payment that landed while its answer was lost is found, not repeated',async t=>{
  const c=await setup(t);
  c.net.answer=false;
  const {body}=await c.pay();
  assert.equal(body.phase,'reconciliation_required');
  assert.equal((await c.pay(2)).body.code,'BUSY');
  c.net.answer=true;
  await c.boot();c.mine();await c.pass();
  assert.equal((await c.operation(body.opId)).phase,'confirmed');
  assert.equal(c.submits.length,1);
  assert.equal((await c.get()).body.policy.spent,String(2n*ADA));
});

test('ambiguous_restart: a payment that never arrived is sent again as the identical bytes after a restart',async t=>{
  const c=await setup(t);
  c.net.land=c.net.answer=false;
  const {body}=await c.pay();
  assert.equal(body.phase,'reconciliation_required');
  assert.equal((await c.get()).body.reserved,String(2n*ADA),'the amount stays reserved while the outcome is unknown');
  c.net.land=c.net.answer=true;
  await c.boot();
  assert.equal(c.submits.length,2);assert.equal(c.submits[0],c.submits[1]);
  c.mine();await c.pass();
  assert.equal((await c.operation(body.opId)).phase,'confirmed');
  assert.equal((await c.get()).body.policy.spent,String(2n*ADA));
});

test('gateway_restart: an attempt that expired unspent is released on chain evidence, then a new payment works',async t=>{
  const c=await setup(t);
  c.net.land=c.net.answer=false;
  const {body}=await c.pay();
  const row=c.store.get('SELECT valid_to_slot FROM operations WHERE op_id=?',body.opId);
  await c.stop();
  while(c.chain.tip().slot<Number(row.valid_to_slot))c.chain.block(c.chain.tip().slot+1);
  await c.boot();
  assert.notEqual((await c.operation(body.opId)).phase,'failed','one block of evidence is not enough');
  c.mine();await c.pass();
  const released=await c.operation(body.opId);
  assert.deepEqual([released.phase,released.error.code],['failed','STALE_STATE']);
  assert.equal((await c.get()).body.reserved,'0');
  c.net.land=c.net.answer=true;
  // The signer keeps its own 30 s margin for the same account input (DEC-E02-SIGNER).
  assert.equal((await c.pay(2)).body.code,'BUSY');
  c.mine(30);
  assert.equal((await c.pay(3)).body.phase,'submitted');
});

test('replay: only bytes this gateway committed can be sent',async t=>{
  const c=await setup(t);
  const wallet=await g.createLiveWallet({store:c.store,provider:c.provider,scripts:c.payer.scripts,descriptors:[c.descriptor],signer:null,pool:null,clock:c.clock});
  await assert.rejects(wallet.submitDirect({txId:'ab'.repeat(32),signedCborHex:'80',inputRef:c.payer.stateRef,validToSlot:'100'}),code('SCOPE_DENIED'));
  assert.equal(c.submits.length,0);
  c.net.land=c.net.answer=false;
  const row=c.store.get('SELECT * FROM operations WHERE op_id=?',(await c.pay()).body.opId);
  const attempt={txId:row.tx_id,signedCborHex:row.signed_cbor,inputRef:row.input_ref,validToSlot:row.valid_to_slot};
  await assert.rejects(wallet.submitDirect({...attempt,signedCborHex:row.signed_cbor.slice(0,-2)+'f5'}),code('SCOPE_DENIED'));
  assert.equal(c.submits.length,1);
  const preview=await wallet.preview(c.accountId,pay(),null);
  await assert.rejects(wallet.buildPay(preview,preview.stateRef),code('PROVIDER_UNAVAILABLE'),'no pool, no payment');
  await assert.rejects(wallet.read('devnet:'+'ab'.repeat(28)+'.5750'),code('NOT_FOUND'));
});

test('delegate pool: each payment takes an unspent input, and an empty pool stops payments',async t=>{
  const c=await setup(t,{fees:[3n*ADA,4n*ADA],collateral:3n*ADA});
  const [small,large]=c.pool.feeRefs;
  const settle=async n=>{const {body}=await c.pay(n);assert.equal(body.phase,'submitted',JSON.stringify(body));c.mine();await c.pass();return inputsOf(c.submits.at(-1));};
  const first=await settle(1);
  assert.ok(first.includes(large)&&!first.includes(small));
  const second=await settle(2);
  assert.ok(second.includes(small)&&!second.includes(large));
  const third=await c.pay(3);
  assert.equal(third.body.code,'PROVIDER_UNAVAILABLE');
  assert.equal((await c.operation(third.body.opId)).phase,'failed');
  assert.equal(c.submits.length,2);
});

test('delegate pool: more than 10 ADA, other tokens, a spent collateral or a malformed pool is refused',async t=>{
  const token='77'.repeat(28)+'01';
  for(const options of [{fees:[5n*ADA,1n*ADA]},{fees:[[{unit:'lovelace',quantity:'3000000'},{unit:token,quantity:'1'}]]}]){
    const c=await setup(t,options);
    assert.equal((await c.pay()).body.code,'COST_LIMIT');
    assert.equal(c.submits.length,0);
  }
  const c=await setup(t);
  c.chain.addTx({hash:'d2'.repeat(32),inputs:[{ref:c.pool.collateralRef}],outputs:[{address:c.delegateAddress,amount:c.ada(4n*ADA)}]});
  c.mine();
  assert.equal((await c.pay()).body.code,'PROVIDER_UNAVAILABLE');
  const open=pool=>g.createLiveWallet({store:c.store,provider:c.provider,scripts:c.payer.scripts,descriptors:[c.descriptor],signer:null,clock:c.clock,
    pool:{accountId:c.accountId,delegateKeyHash:'22'.repeat(28),...c.pool,...pool}});
  for(const pool of [{feeRefs:[]},{feeRefs:[c.pool.collateralRef]},{feeRefs:Array.from({length:9},(_,i)=>'d1'.repeat(32)+'#'+(i+1))},{accountId:'devnet:'+'ab'.repeat(28)+'.5750'}])
    await assert.rejects(open(pool),code('INVALID_INPUT'));
});

test('signer quarantine: BUSY is terminal for its key, health says so, and a new key pays afterwards',async t=>{
  const c=await setup(t,{quarantined:true});
  const health=async()=>(await c.http('/health')).body.ready;
  assert.equal(await health(),false);
  const {body}=await c.pay();
  assert.equal(body.code,'BUSY');assert.equal(body.retryable,false);
  const unsigned=()=>{
    const row=c.store.get('SELECT phase,open,fenced,tx_id,signed_cbor FROM operations WHERE op_id=?',body.opId);
    assert.deepEqual({...row},{phase:'failed',open:0,fenced:0,tx_id:null,signed_cbor:null});
    assert.equal(c.submits.length,0);
  };
  unsigned();
  assert.equal((await c.get()).body.reserved,'0');
  c.monotonic.now=241000n;
  assert.equal(await health(),true);
  const again=await c.pay();
  assert.deepEqual([again.body.opId,again.body.phase],[body.opId,'failed'],'the old key still names the failed operation');
  unsigned();
  assert.equal((await c.pay(2)).body.phase,'submitted');
  assert.equal(c.submits.length,1);
});

test('clock: nothing is signed when local time is behind the tip or the tip is old',async t=>{
  const {accountId,fixtureClock}=testing,agent={principalId:'agent-1',accountId,scopes:['read','preview','pay']};
  let skew=0n,n=0;
  const world=scripted.createWorld(),store=g.openStore(join(scratch(t),'gateway.sqlite'),{exclusive:true});
  t.after(()=>store.close());
  // The fixture preview was read at slot 100.
  const gateway=g.createGateway({store,wallet:scripted.createWallet(world),commerce:null,network:'preprod',clock:()=>fixtureClock,
    slotTimeMs:slot=>fixtureClock-skew+(slot-100n)*1000n});
  for(skew of [-2001n,120001n])await assert.rejects(gateway.request(agent,accountId,scripted.direct,scripted.key(++n)),code('PROVIDER_UNAVAILABLE'));
  assert.equal(world.read().signed,0);
  // Both limits are inclusive.
  let signed=0;
  for(skew of [-2000n,120000n]){
    const {operation}=await gateway.request(agent,accountId,scripted.direct,scripted.key(++n));
    assert.equal(world.read().signed,++signed);
    world.view[operation.txId]=scripted.included();await gateway.reconcile();
  }
});

test('clock: a slot that cannot be converted to time stops the payment before signing',async t=>{
  const {accountId,fixtureClock}=testing,agent={principalId:'agent-1',accountId,scopes:['read','preview','pay']};
  const world=scripted.createWorld(),store=g.openStore(join(scratch(t),'gateway.sqlite'),{exclusive:true});
  t.after(()=>store.close());
  let convert;
  const gateway=g.createGateway({store,wallet:scripted.createWallet(world),commerce:null,network:'preprod',clock:()=>fixtureClock,slotTimeMs:slot=>convert(slot)});
  let n=0;
  for(convert of [()=>{throw new RangeError('slot before the era');},()=>BigInt('not a number'),()=>undefined]){
    await assert.rejects(gateway.request(agent,accountId,scripted.direct,scripted.key(++n)),code('PROVIDER_UNAVAILABLE'));
    const row=store.get('SELECT phase,open,tx_id,signed_cbor FROM operations WHERE intent_key=?',scripted.key(n));
    assert.deepEqual({...row},{phase:'failed',open:0,tx_id:null,signed_cbor:null});
  }
  assert.deepEqual([world.read().signed,world.read().sent.length],[0,0]);
});

test('polling: a confirmed attempt is read again only at the slower rollback interval, and a rollback is still caught',async t=>{
  const c=await setup(t,{settledIntervalMs:10000});
  const {body}=await c.pay();
  c.mine();await c.pass();
  assert.equal((await c.operation(body.opId)).phase,'confirmed');
  const reads=c.net.reads;
  await c.pass();
  assert.equal(c.net.reads,reads);
  // The ledger forgets the payment, as after a reorg.
  const tx=c.chain.txs.get(body.txId);c.chain.txs.delete(body.txId);
  for(const output of [...c.chain.txs.values()].flatMap(x=>x.outputs))if(output.consumed_by_tx===tx.hash)output.consumed_by_tx=null;
  c.net.land=false;c.mine(10);await c.pass();
  assert.equal((await c.operation(body.opId)).phase,'reconciliation_required');
  assert.equal((await c.pay(2)).body.code,'BUSY');
});

test('commands: serve and signer name missing settings without values and refuse any network but preprod',()=>{
  const run=(command,env)=>spawnSync(process.execPath,['off-chain/gateway/dist/main.js',command],{encoding:'utf8',env:{PATH:process.env.PATH,...env}});
  for(const command of ['serve','signer']){
    const bare=run(command,{WP_NETWORK:'preprod',WP_SIGNER_SOCKET:'/synthetic-value/signer.sock'});
    assert.equal(bare.status,1);assert.match(bare.stderr,/PROVIDER_UNAVAILABLE: live settings are missing: .*WP_RUNTIME_DIR/);
    assert.equal(bare.stderr.includes('synthetic-value'),false);
  }
  const complete={WP_SIGNER_SOCKET:'/nowhere/signer.sock',WP_RUNTIME_DIR:'/nowhere',WP_DELEGATE_KEY_FILE:'/nowhere/key'};
  assert.match(run('signer',{...complete,WP_NETWORK:'mainnet'}).stderr,/NETWORK_MISMATCH/);
});

test('startLive: needs a ready provider, gateway settings and the same provider in both',async t=>{
  const c=await setup(t);
  const provider=c.provider,live={network:'devnet',manifest:{network:'devnet',genesisHash:provider.genesisHash},credentialsReady:true,fundedInput:c.pool.feeRefs[0],provider};
  await assert.rejects(g.startLive({}),code('PROVIDER_UNAVAILABLE'));
  await assert.rejects(g.startLive(live),code('PROVIDER_UNAVAILABLE'));
  await assert.rejects(g.startLive({...live,gateway:{provider:{...provider}}}),code('NETWORK_MISMATCH'));
});

/** One granted account on a running local Yaci devnet, with a signer and a gateway that can both be restarted. */
async function devnet(t) {
  const api='http://127.0.0.1:8080/api/v1',admin='http://127.0.0.1:10000/local-cluster/api';
  const get=async path=>{const r=await globalThis.fetch(api+path,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw new Error(path+' '+r.status);return r.json();};
  const genesis=await get('/genesis'),checkpoint=await get('/blocks/1');
  assert.equal(genesis.network_magic,42,'this is a local devnet');
  const startMs=String(BigInt(genesis.system_start)*1000n),slotLengthMs=String(genesis.slot_length*1000);
  const submits=[],net={land:true,answer:true};
  const profile={network:'devnet',baseUrl:api,genesisHash:checkpoint.hash,checkpoint:{height:'1',hash:checkpoint.hash},
    genesis:{networkMagic:genesis.network_magic,systemStartMs:startMs,epochLength:genesis.epoch_length,slotLengthMs},
    era:{zeroTimeMs:startMs,zeroSlot:'0',slotLengthMs,ttlSlots:'60'}};
  const owned=e.createBlockfrostProvider(profile);
  // Only the gateway's provider goes through the faulty network.
  const provider=e.createBlockfrostProvider({...profile,async fetch(url,init={}){
    if(!String(url).endsWith('/tx/submit'))return globalThis.fetch(url,init);
    submits.push(typeof init.body==='string'?init.body:Buffer.from(init.body).toString('hex'));
    const response=net.land?await globalThis.fetch(url,init):null;
    if(!net.answer)throw new Error('connection reset');
    return response;
  }});
  const clock=()=>BigInt(Date.now()),tip=()=>get('/blocks/latest');
  const settle=async(blocks=3)=>{const target=(await tip()).height+blocks;while((await tip()).height<target)await delay(300);};
  const utxosAt=async address=>{const r=await globalThis.fetch(`${api}/addresses/${address}/utxos`);return r.status===404?[]:r.json();};
  const fund=async(address,ada)=>{
    const before=new Set((await utxosAt(address)).map(u=>u.tx_hash+'#'+u.output_index));
    const r=await globalThis.fetch(admin+'/addresses/topup',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({address,adaAmount:ada}),signal:AbortSignal.timeout(30000)});
    assert.ok(r.ok,'faucet top-up');
    for(let i=0;i<60;i++){
      const fresh=(await utxosAt(address)).find(u=>!before.has(u.tx_hash+'#'+u.output_index));
      if(fresh){await settle();return fresh.tx_hash+'#'+fresh.output_index;}
      await delay(500);
    }
    throw new Error('faucet output not indexed');
  };

  const owner=await chainFixtures.fixtureOwnerKey(),key=delegateKey(),payTo=v.enterpriseAddress((await chainFixtures.fixtureOwnerKey()).keyHash);
  const ownerAddress=v.enterpriseAddress(owner.keyHash),delegateAddress=v.enterpriseAddress(key.keyHash);
  const blueprint=chainFixtures.fixtureBlueprint(),blueprintHash=chainFixtures.G1.sha256;
  const scripts=await e.createScriptSource({blueprint,blueprintHash,network:'devnet',genesisHash:owned.genesisHash}),descriptors=[];
  const runtime=()=>e.createEngineRuntime({ownerKeyHash:owner.keyHash,provider:owned,scripts,descriptors,clock,signer:null,delegateFunds:null});
  const cbor=async ref=>utxoCbor((await owned.resolve([ref]))[0],ownerAddress);
  const seedRef=await fund(ownerAddress,60),ownerCollateral=await fund(ownerAddress,5);
  let ownerFee=await fund(ownerAddress,200);
  async function ownerOp(ownerAction,descriptor=null) {
    const engine=runtime(),walletUtxos=[];
    for(const ref of descriptor?[ownerFee]:[seedRef,ownerFee])walletUtxos.push(await cbor(ref));
    const {draft}=await engine.owner.build({descriptor,ownerAction,walletUtxos,changeAddress:ownerAddress,collateralUtxos:[await cbor(ownerCollateral)]});
    const signed=await engine.owner.assemble(draft,await owner.witnessSet(draft.bodyCborHex));
    const made=descriptor??await engine.descriptorForDraft(draft),txId=await owned.submit(signed);
    await settle();
    if(inputsOf(signed).includes(ownerFee))ownerFee=txId+'#'+deserializeTx(signed).body().outputs().map((o,i)=>[o.address().toBech32(),i]).filter(([a])=>a===ownerAddress).at(-1)[1];
    return {made,txId};
  }
  const created=await ownerOp({kind:'Create',ownerKeyHash:owner.keyHash,seedRef,principal:String(25n*ADA),reserve:String(5n*ADA)}),descriptor=created.made;
  descriptors.push(descriptor);
  const expiryMs=String(clock()+86400000n);
  const granted=await ownerOp({kind:'Set',limit:String(6n*ADA),delegate:key.keyHash,cap:String(2n*ADA),merchant:payTo,expiryMs},descriptor);

  const dir=scratch(t),ipc=randomBytes(32),socketPath=join(dir,'signer.sock'),statusPath=join(dir,'signer-status.sock');
  const instance=await scripts.verify(descriptor),pepper=g.loadSecret(join(dir,'auth.key'),{create:true});
  const c={net,submits,tip,settle,payTo,utxosAt,descriptor,accountId:descriptor.accountId,setup:{create:created.txId,set:granted.txId},store:null};
  const base=`/v1/accounts/${encodeURIComponent(c.accountId)}`;
  c.stopGateway=async()=>{await c.service?.close();c.store?.close();c.service=c.store=null;};
  c.stopSigner=async()=>{await c.status?.close();await c.worker?.close();c.status=c.worker=null;};
  // A signer is started for one pool, as by the operator. Test only: its monotonic clock is past the 241 s quarantine.
  c.bootSigner=async pool=>{
    await c.stopSigner();
    let monotonic=0n;
    const backend=e.createDelegateSigner({delegateKey:Buffer.from(key.envelope),pool,era:profile.era,clock,monotonicClock:()=>monotonic,
      accounts:{[c.accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,delegateKeyHash:key.keyHash,payTo,expiryMs}}});
    monotonic=241000n;c.pool=pool;
    c.worker=await g.startSignerWorker({socketPath,secret:ipc,backend,accounts:new Set([c.accountId]),clock});
    c.status=await e.serveSignerStatus({socketPath:statusPath,secret:ipc,backend,clock});
  };
  c.boot=async()=>{
    await c.stopGateway();
    c.store=g.openStore(join(dir,'gateway.sqlite'),{exclusive:true});
    g.createOwnerActivity({store:c.store,pepper,network:'devnet',clock,activity:()=>({items:[],nextCursor:null})}).registerAccount(descriptor);
    const auth=g.createAuth(c.store,pepper,clock);
    auth.registerPrincipal('agent-1',c.accountId,['read','preview','pay']);
    c.token=auth.issueToken('agent-1').token;
    c.service=await g.startGateway({store:c.store,pepper,provider,scripts,era:profile.era,clock,port:0,intervalMs:3600000,settledIntervalMs:0,
      signer:{...g.createSignerClient({socketPath,secret:ipc}),status:()=>e.querySignerStatus({socketPath:statusPath,secret:ipc,clock})},
      pool:{...c.pool,accountId:c.accountId,delegateKeyHash:key.keyHash}});
    await c.service.gateway.reconcile();
  };
  c.http=async(path,body,intentKey)=>{
    const response=await globalThis.fetch(`http://127.0.0.1:${c.service.port}${path}`,{method:body?'POST':'GET',body:body&&JSON.stringify(body),
      headers:{authorization:`Bearer ${c.token}`,...(body?{'content-type':'application/json','idempotency-key':intentKey}:{})}});
    return {status:response.status,body:await response.json()};
  };
  c.pay=n=>c.http(base+'/operations',pay(2n*ADA,payTo),scripted.key(n));
  c.account=async()=>(await c.http(base)).body;
  c.operation=async opId=>(await c.http(`${base}/operations/${opId}`)).body;
  c.receipt=async opId=>(await c.http(`${base}/operations/${opId}/receipt`)).body;
  c.until=async(opId,phase)=>{
    for(let i=0;i<60;i++){
      await settle(1);await c.service.gateway.reconcile();
      const operation=await c.operation(opId);
      if(operation.phase===phase)return operation;
    }
    assert.fail(`${opId} did not become ${phase}: ${JSON.stringify(await c.operation(opId))}`);
  };
  t.after(async()=>{await c.stopGateway();await c.stopSigner();});
  await c.bootSigner({feeRefs:[await fund(delegateAddress,4),await fund(delegateAddress,3)],collateralRef:await fund(delegateAddress,3)});
  await c.boot();
  return c;
}

test('E04-T02 on a local Yaci devnet',{timeout:1200000,skip:process.env.WP_E04_DEVNET!=='1'&&'BLOCKED: no devnet in this run (set WP_E04_DEVNET=1 with Yaci running)'},async t=>{
  const c=await devnet(t),ids={...c.setup},start=await c.tip(),spent=async()=>(await c.account()).policy.spent;
  assert.equal((await c.http('/health')).body.ready,true);

  await t.test('ambiguous_restart: the answer is lost, the gateway restarts, and the one payment on chain is found',async()=>{
    const before=await c.account();
    c.net.answer=false;
    const {body}=await c.pay(1);
    assert.equal(body.phase,'reconciliation_required',JSON.stringify(body));
    assert.equal((await c.pay(2)).body.code,'BUSY');
    // Once the payment is in a block. A faster restart may send the same bytes again, which the next case covers.
    c.net.answer=true;await c.settle();
    await c.boot();
    const done=await c.until(body.opId,'confirmed');
    assert.equal(c.submits.length,1);
    const receipt=await c.receipt(body.opId),after=await c.account();
    assert.deepEqual([receipt.txId,receipt.amount,receipt.payTo,receipt.stateRef,receipt.delivery],[done.txId,String(2n*ADA),c.payTo,before.stateRef,'none']);
    assert.ok(BigInt(receipt.depth)>=2n);
    assert.equal(after.stateRef,done.txId+'#0');assert.equal(BigInt(before.principal)-BigInt(after.principal),2n*ADA);
    assert.deepEqual([after.policy.spent,after.reserve],[String(2n*ADA),before.reserve]);
    assert.equal((await c.pay(1)).body.opId,body.opId);assert.equal(c.submits.length,1);
    ids.lostAnswer=done.txId;
  });

  await t.test('gateway_restart: bytes that never arrived are sent again unchanged after a restart',async()=>{
    const sent=c.submits.length;
    c.net.land=c.net.answer=false;
    const {body}=await c.pay(3);
    assert.equal(body.phase,'reconciliation_required',JSON.stringify(body));
    assert.equal((await c.account()).reserved,String(2n*ADA));
    c.net.land=c.net.answer=true;
    await c.boot();
    const done=await c.until(body.opId,'confirmed');
    assert.equal(c.submits.length,sent+2);assert.equal(c.submits.at(-1),c.submits.at(-2));
    assert.equal(await spent(),String(4n*ADA));
    ids.resent=done.txId;
  });

  // Both fee inputs are spent. The operator starts the signer again for the change of the larger one.
  await c.bootSigner({feeRefs:[ids.lostAnswer+'#2'],collateralRef:c.pool.collateralRef});await c.boot();

  await t.test('gateway_restart: an attempt that expired while the gateway was down is released on chain evidence',async()=>{
    const sent=c.submits.length;
    c.net.land=c.net.answer=false;
    const {body}=await c.pay(4);
    assert.equal(body.phase,'reconciliation_required',JSON.stringify(body));
    const {valid_to_slot:bound,tx_id:txId}=c.store.get('SELECT valid_to_slot,tx_id FROM operations WHERE op_id=?',body.opId);
    await c.stopGateway();
    while((await c.tip()).slot<=Number(bound))await delay(1000);
    await c.settle();c.net.land=c.net.answer=true;
    await c.boot();
    const released=await c.until(body.opId,'failed');
    assert.equal(released.error.code,'STALE_STATE');
    assert.equal(c.submits.length,sent+1,'expired bytes are not sent again');
    assert.deepEqual([(await c.account()).reserved,await spent()],['0',String(4n*ADA)]);
    ids.neverSent=txId;
    // The signer holds the same account input for 30 s more (DEC-E02-SIGNER).
    while((await c.tip()).slot<=Number(bound)+35)await delay(1000);
  });

  await t.test('concurrent_limit: eight simultaneous intents give one canonical spend, and the budget then refuses the next',async()=>{
    const before=await c.account(),sent=c.submits.length;
    assert.equal(before.spendable,String(2n*ADA),'one payment is left in the grant');
    const answers=await Promise.all(Array.from({length:8},(_,i)=>c.pay(10+i)));
    const won=answers.filter(a=>a.body.phase!==undefined),lost=answers.filter(a=>a.body.code!==undefined);
    assert.equal(won.length,1,JSON.stringify(answers.map(a=>a.body)));
    assert.deepEqual([...new Set(lost.map(a=>a.body.code))],['BUSY']);
    const done=await c.until(won[0].body.opId,'confirmed');
    assert.equal(c.submits.length,sent+1);
    const after=await c.account();
    assert.deepEqual([after.stateRef,after.policy.spent,after.spendable],[done.txId+'#0',String(6n*ADA),'0']);
    const refused=await c.pay(30);
    assert.equal(refused.body.code,'POLICY_DENIED');assert.equal(c.submits.length,sent+1);
    ids.concurrent=done.txId;
  });

  // The ledger's own count: three payments, not one per attempt.
  const paid=await c.utxosAt(c.payTo);
  assert.deepEqual(paid.map(u=>u.tx_hash).sort(),[ids.lostAnswer,ids.resent,ids.concurrent].sort());
  assert.ok(paid.every(u=>u.amount.length===1&&String(u.amount[0].quantity)===String(2n*ADA)));
  const end=await c.tip();
  assert.ok(end.height>start.height);
  t.diagnostic(`devnet tip: height ${start.height} to ${end.height}, slot ${start.slot} to ${end.slot}`);
  t.diagnostic('devnet transactions '+JSON.stringify({accountId:c.accountId,...ids}));
});
