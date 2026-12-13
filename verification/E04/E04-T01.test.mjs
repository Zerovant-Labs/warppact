// E04-T01 gateway boundary and durable store.
// Environment: local fixtures only. No chain, provider, merchant or key is exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync,cpSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// The gateway compiles against the engine, so both E04 files share E02's locked build.
await (await import('../E02/fixtures.mjs')).buildOnce();
const {openStore}=await import('../../off-chain/gateway/dist/store.js');

const scratch=t=>{const dir=mkdtempSync(join(tmpdir(),'wp-e04-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const insert=(store,fields)=>{
  const row={op_id:'op1',account_id:'a',principal_id:'p',intent_key:'k1',intent_digest:'d',intent:'{}',mode:'direct',
    phase:'requested',delivery:'none',open:1,created_at:'t',updated_at:'t',...fields};
  const keys=Object.keys(row);
  store.run(`INSERT INTO operations(${keys}) VALUES (${keys.map(()=>'?')})`,...Object.values(row));
};

test('store: private files, durable pragmas and idempotent migration',t=>{
  const path=join(scratch(t),'gateway.sqlite');
  let store=openStore(path);
  assert.equal(statSync(path).mode&0o777,0o600);
  assert.equal(store.get('PRAGMA journal_mode').journal_mode,'wal');
  assert.equal(store.get('PRAGMA synchronous').synchronous,2);
  assert.equal(store.get('PRAGMA foreign_keys').foreign_keys,1);
  insert(store,{});store.close();
  store=openStore(path);
  assert.equal(store.all('SELECT * FROM schema_migrations').length,1);
  assert.equal(store.get('SELECT op_id FROM operations').op_id,'op1');
  store.close();
});

test('store: refuses a modified or newer schema and a shared data directory',t=>{
  const dir=scratch(t),path=join(dir,'gateway.sqlite'),migrations=join(dir,'migrations');
  cpSync('off-chain/gateway/migrations',migrations,{recursive:true});
  openStore(path,{migrations}).close();
  const file=join(migrations,'001-initial.sql'),original=readFileSync(file,'utf8');
  writeFileSync(file,original+'\n-- edited\n');
  assert.throws(()=>openStore(path,{migrations}),/modified/);
  writeFileSync(file,original);
  const second=join(migrations,'002-next.sql');
  writeFileSync(second,'CREATE TABLE next_table (x INTEGER) STRICT;');
  openStore(path,{migrations}).close();
  rmSync(second);
  assert.throws(()=>openStore(path,{migrations}),/newer/);
  chmodSync(dir,0o750);
  assert.throws(()=>openStore(join(dir,'other.sqlite')),/0700/);
});

test('store: a failed migration leaves no partial schema',t=>{
  const dir=scratch(t),path=join(dir,'gateway.sqlite'),migrations=join(dir,'migrations');
  cpSync('off-chain/gateway/migrations',migrations,{recursive:true});
  writeFileSync(join(migrations,'002-broken.sql'),'CREATE TABLE half (x INTEGER); NOT SQL;');
  assert.throws(()=>openStore(path,{migrations}));
  rmSync(join(migrations,'002-broken.sql'));
  const store=openStore(path,{migrations});
  assert.equal(store.get("SELECT count(*) AS n FROM sqlite_master WHERE name='half'").n,0);
  store.close();
});

test('store: one serving instance, reclaimed after the holder dies',t=>{
  const path=join(scratch(t),'gateway.sqlite');
  const first=openStore(path,{exclusive:true});
  assert.throws(()=>openStore(path,{exclusive:true}),/Another gateway instance/);
  first.close();
  const dead=Number(execFileSync(process.execPath,['-e','process.stdout.write(String(process.pid))'],{encoding:'utf8'}));
  writeFileSync(path+'.lock',String(dead),{mode:0o600});
  openStore(path,{exclusive:true}).close();
});

test('store: unique intent, transaction and purchase identities and one open attempt',t=>{
  const store=openStore(join(scratch(t),'gateway.sqlite'));
  insert(store,{tx_id:'tx1',purchase_id:'buy1'});
  assert.throws(()=>insert(store,{op_id:'op2',intent_key:'k2'}),/UNIQUE/);
  assert.throws(()=>insert(store,{op_id:'op3',open:0}),/UNIQUE/);
  assert.throws(()=>insert(store,{op_id:'op4',intent_key:'k4',open:0,tx_id:'tx1'}),/UNIQUE/);
  assert.throws(()=>insert(store,{op_id:'op5',intent_key:'k5',open:0,purchase_id:'buy1'}),/UNIQUE/);
  assert.throws(()=>insert(store,{op_id:'op6',intent_key:'k6',open:0,phase:'submitted'}),/CHECK/);
  insert(store,{op_id:'op7',intent_key:'k7',open:0});
  insert(store,{op_id:'op8',intent_key:'k1',open:0,principal_id:'other'});
  assert.throws(()=>store.tx(()=>{insert(store,{op_id:'op9',intent_key:'k9',open:0});throw new Error('abort');}),/abort/);
  assert.equal(store.get("SELECT count(*) AS n FROM operations WHERE op_id='op9'").n,0);
  assert.throws(()=>store.tx(async()=>{}),/synchronous/);
  store.close();
});

test('store: delivery history cannot be rewritten',t=>{
  const store=openStore(join(scratch(t),'gateway.sqlite'));
  insert(store,{});
  store.run('INSERT INTO deliveries VALUES (?,?,?,?,?)','op1','h','application/json','e30=','t');
  store.run('INSERT INTO delivery_events(op_id,event,recorded_at) VALUES (?,?,?)','op1','delivered','t');
  for(const sql of ["UPDATE deliveries SET body_base64=''",'DELETE FROM deliveries',"UPDATE delivery_events SET event='x'",'DELETE FROM delivery_events'])
    assert.throws(()=>store.run(sql),/immutable/);
  store.close();
});

const {createAuth,authorize,loadSecret}=await import('../../off-chain/gateway/dist/auth.js');
const {accountId,fixtureClock}=await import('@warppact/v1/testing');
const otherAccount='preprod:'+'ab'.repeat(28)+'.5750';
const code=expected=>error=>error?.code===expected;

test('auth: hashed tokens, rotation on a stable principal, revocation and scopes',t=>{
  const dir=scratch(t),store=openStore(join(dir,'gateway.sqlite'));
  const auth=createAuth(store,loadSecret(join(dir,'auth.key'),{create:true}),()=>fixtureClock);
  auth.registerPrincipal('agent-1',accountId,['pay','read']);
  assert.throws(()=>auth.registerPrincipal('agent-1',otherAccount,['read']),/different grant/);
  assert.throws(()=>auth.registerPrincipal('agent-2',accountId,['admin']),/Scopes/);
  const first=auth.issueToken('agent-1'),second=auth.issueToken('agent-1');
  const principal=auth.authenticate(`Bearer ${first.token}`);
  assert.deepEqual(principal,{principalId:'agent-1',accountId,scopes:['read','pay']});
  assert.deepEqual(auth.authenticate(`Bearer ${second.token}`),principal);
  assert.equal(JSON.stringify(store.all('SELECT * FROM tokens')).includes(first.token.split('.')[2]),false);

  authorize(principal,accountId,'pay');
  assert.throws(()=>authorize(principal,accountId,'preview'),code('SCOPE_DENIED'));
  assert.throws(()=>authorize(principal,otherAccount,'read'),code('SCOPE_DENIED'));

  assert.equal(auth.revokeToken(first.tokenId),true);
  assert.equal(auth.revokeToken(first.tokenId),false);
  const forged=second.token.slice(0,-1)+(second.token.endsWith('A')?'B':'A');
  for(const header of [`Bearer ${first.token}`,`Bearer ${forged}`,second.token,'Bearer x',undefined,['a']])
    assert.throws(()=>auth.authenticate(header),code('UNAUTHENTICATED'));
  auth.authenticate(`Bearer ${second.token}`);
  store.close();
});

test('auth: secret files must be private and well formed',t=>{
  const path=join(scratch(t),'auth.key');
  const created=loadSecret(path,{create:true});
  assert.equal(statSync(path).mode&0o777,0o600);
  assert.deepEqual(loadSecret(path,{create:true}),created);
  chmodSync(path,0o640);
  assert.throws(()=>loadSecret(path),/too open/);
  loadSecret(path,{allowGroupRead:true});
  chmodSync(path,0o604);
  assert.throws(()=>loadSecret(path,{allowGroupRead:true}),/too open/);
  chmodSync(path,0o600);writeFileSync(path,'short');
  assert.throws(()=>loadSecret(path),/invalid format/);
});

const {createGateway}=await import('../../off-chain/gateway/dist/operations.js');
const {spawn,spawnSync}=await import('node:child_process');
const fx=await import('./fixtures.mjs');
const {direct,purchase,key,included,includedOutputs,stateRef}=fx;
const agent={principalId:'agent-1',accountId,scopes:['read','preview','pay']};

function setup(t,options={}) {
  const dir=scratch(t),path=join(dir,'gateway.sqlite'),world=fx.createWorld(join(dir,'world.json'));
  const context={dir,path,world,store:null,gateway:null};
  context.boot=(extra={})=>{
    context.store?.close();
    context.store=openStore(path,{exclusive:true});
    context.gateway=createGateway({store:context.store,wallet:fx.createWallet(world),commerce:fx.createMerchant(world),
      network:'preprod',clock:()=>fixtureClock,...options,...extra});
    context.port=context.gateway.scoped(agent);
    return context;
  };
  context.row=opId=>context.store.get('SELECT * FROM operations WHERE op_id=?',opId);
  context.pay=(n=1,intent=direct,who=agent)=>context.gateway.request(who,accountId,intent,key(n));
  context.step=async(opId,observation)=>{
    if(observation)world.view['*']=observation;
    await context.gateway.reconcile();
    return context.port.getOperation(accountId,opId);
  };
  t.after(()=>context.store.close());
  return context.boot();
}
const crash=(c,boundary,mode='direct')=>{
  c.store.close();
  const run=spawnSync(process.execPath,['verification/E04/crash-harness.mjs',c.path,join(c.dir,'world.json'),boundary,mode],{encoding:'utf8'});
  assert.equal(run.signal,'SIGKILL',run.stderr);
  c.store=null;
};

test('operation: direct payment advances to confirmed with a receipt and releases its reservation',async t=>{
  const c=setup(t);
  const {operation,created}=await c.pay();
  assert.equal(created,true);
  assert.equal(operation.phase,'submitted');
  assert.equal(operation.delivery,'none');
  let view=await c.port.getAccount(accountId);
  assert.deepEqual([view.reserved,view.spendable],['3000000','22000000']);
  await assert.rejects(c.port.getReceipt(accountId,operation.opId),code('NOT_CONFIRMED'));
  assert.equal((await c.step(operation.opId,{kind:'inMempool'})).phase,'pending');
  assert.equal((await c.step(operation.opId,included('1'))).phase,'pending');
  assert.equal((await c.step(operation.opId,included('2'))).phase,'confirmed');
  const proof=await c.port.getReceipt(accountId,operation.opId);
  assert.deepEqual([proof.txId,proof.stateRef,proof.outputIndex,proof.amount,proof.depth,proof.delivery],
    [operation.txId,stateRef,'1','3000000','2','none']);
  view=await c.port.getAccount(accountId);
  assert.deepEqual([view.reserved,view.spendable],['0','25000000']);
  assert.equal((await c.pay(2)).created,true);
});

test('operation: duplicate intents sign and send once; a changed intent conflicts',async t=>{
  const c=setup(t);
  const both=await Promise.all([c.pay(),c.pay()]);
  // Intents are hashed asynchronously, so either request may be the one that creates the operation.
  assert.deepEqual(both.map(r=>r.created).sort(),[false,true]);
  assert.equal(both[0].operation.opId,both[1].operation.opId);
  const rotated=await c.pay();
  assert.equal(rotated.created,false);
  assert.equal(rotated.operation.opId,both[0].operation.opId);
  await assert.rejects(c.pay(1,{...direct,amount:'2000000'}),error=>error.code==='IDEMPOTENCY_CONFLICT'&&error.opId===rotated.operation.opId);
  assert.equal(c.world.read().signed,1);
  assert.equal(c.world.read().sent.length,1);
  assert.equal(c.store.all('SELECT * FROM operations').length,1);
});

test('concurrent_limit: simultaneous intents yield one attempt on the account',async t=>{
  const c=setup(t);
  const results=await Promise.allSettled([c.pay(1),c.pay(2),c.pay(3)]);
  // Any one of the three may reach the account first.
  const won=results.filter(r=>r.status==='fulfilled'),refused=results.filter(r=>r.status==='rejected');
  assert.deepEqual([won.length,refused.length],[1,2]);
  assert.equal(won[0].value.created,true);
  for(const result of refused)assert.equal(result.reason.code,'BUSY');
  assert.equal(c.world.read().signed,1);
  assert.equal(c.world.read().sent.length,1);
  assert.equal(c.store.all('SELECT * FROM operations').length,1);
});

test('operation: refusals and failures before signing are terminal and send nothing',async t=>{
  const c=setup(t);
  await assert.rejects(c.pay(1,{...direct,amount:'5000001'}),error=>error.code==='POLICY_DENIED'&&error.opId!==null&&!error.retryable);
  assert.equal((await c.pay(1,{...direct,amount:'5000001'})).operation.phase,'rejected');
  for(const [n,fault,expected,phase] of [[2,'preview','PROVIDER_UNAVAILABLE','failed'],[3,'sign','PROVIDER_UNAVAILABLE','failed']]){
    c.world.faults={[fault]:()=>{throw new Error('driver secret: project_id=SENTINEL');}};
    await assert.rejects(c.pay(n),error=>error.code===expected&&!error.message.includes('SENTINEL'));
    c.world.faults={};
    assert.equal((await c.pay(n)).operation.phase,phase);
  }
  assert.equal(JSON.stringify(c.store.all('SELECT * FROM operations')).includes('SENTINEL'),false);
  assert.equal(c.world.read().sent.length,0);
  assert.equal((await c.pay(4)).operation.phase,'submitted');
});

test('gateway_restart: a crash before the attempt is committed sends nothing and frees the account',async t=>{
  for(const boundary of ['sign','signed']){
    const c=setup(t);
    crash(c,boundary);
    c.boot();
    const {operation,created}=await c.pay(1);
    assert.deepEqual([created,operation.phase,operation.txId],[false,'failed',null]);
    assert.equal(c.world.read().sent.length,0);
    assert.equal((await c.pay(2)).operation.phase,'submitted');
  }
});

test('gateway_restart: a committed unsent attempt replays the same bytes and is never re-signed',async t=>{
  const c=setup(t);
  crash(c,'submit');
  c.boot();
  await assert.rejects(c.pay(2),code('BUSY'));
  const {operation,created}=await c.pay(1);
  assert.deepEqual([created,operation.phase],[false,'authorized']);
  const committed=c.row(operation.opId);
  assert.equal((await c.step(operation.opId)).phase,'submitted');
  const world=c.world.read();
  assert.equal(world.signed,1);
  assert.deepEqual(world.sent.map(a=>[a.txId,a.signedCborHex]),[[committed.tx_id,committed.signed_cbor]]);
});

test('ambiguous_restart: a lost acknowledgement keeps one operation and one transaction',async t=>{
  const c=setup(t);
  crash(c,'submitted');
  c.world.view['*']={kind:'inMempool'};
  c.boot();
  const {operation}=await c.pay(1);
  assert.equal((await c.step(operation.opId)).phase,'pending');
  assert.equal((await c.step(operation.opId,included())).phase,'confirmed');
  const world=c.world.read();
  assert.deepEqual([world.signed,world.sent.length],[1,1]);
});

test('ambiguous_restart: a transport error holds the account until the chain answers',async t=>{
  const c=setup(t);
  c.world.faults.submitted=()=>{throw new Error('socket hang up');};
  const {operation}=await c.pay();
  assert.equal(operation.phase,'reconciliation_required');
  assert.equal(operation.error.code,'RECONCILE_REQUIRED');
  await assert.rejects(c.pay(2),code('BUSY'));
  c.world.faults={};
  assert.equal((await c.step(operation.opId,{kind:'unknown'})).phase,'reconciliation_required');
  assert.equal((await c.step(operation.opId,{kind:'unseen',slot:'121'})).phase,'reconciliation_required');
  assert.equal(c.world.read().sent.length,1);
  assert.equal((await c.step(operation.opId,included())).error,null);
});

test('lag: an unobserved submission stays held; losing a seen one reopens reconciliation',async t=>{
  const c=setup(t);
  const {operation}=await c.pay();
  for(let i=0;i<3;i++)assert.equal((await c.step(operation.opId,{kind:'unseen'})).phase,'submitted');
  await assert.rejects(c.pay(2),code('BUSY'));
  await c.step(operation.opId,{kind:'inMempool'});
  assert.equal((await c.step(operation.opId,{kind:'unseen',slot:'121'})).phase,'reconciliation_required');
  assert.equal(c.world.read().signed,1);
  c.world.faults.observe=()=>{throw new Error('indexer down');};
  assert.equal((await c.step(operation.opId)).phase,'reconciliation_required');
});

test('operation: only conclusive chain evidence releases a hold',async t=>{
  for(const [evidence,error] of [[{kind:'expiredUnspent',depth:'2',slot:'130'},'STALE_STATE'],[{kind:'conflicting',depth:'2'},'STALE_STATE'],
      [included('2',{success:false,outputs:[]}),'POLICY_DENIED']]){
    const c=setup(t);
    const {operation}=await c.pay();
    await c.step(operation.opId,{...evidence,depth:'1'});
    await assert.rejects(c.pay(2),code('BUSY'));
    const done=await c.step(operation.opId,evidence);
    assert.deepEqual([done.phase,done.error.code,done.delivery],['failed',error,'none']);
    await assert.rejects(c.port.getReceipt(accountId,operation.opId),code('NOT_CONFIRMED'));
    assert.equal((await c.port.getAccount(accountId)).reserved,'0');
    c.world.view['*']={kind:'unseen'};
    assert.equal((await c.pay(2)).created,true);
  }
});

test('operation: a merchant output that differs from the intent is never confirmed',async t=>{
  for(const outputs of [includedOutputs('2999999'),[],[...includedOutputs(),...includedOutputs()]]){
    const c=setup(t);
    const {operation}=await c.pay();
    assert.equal((await c.step(operation.opId,included('2',{outputs}))).phase,'reconciliation_required');
    await assert.rejects(c.pay(2),code('BUSY'));
  }
});

test('rollback_receipt: a reorg disputes the receipt, fences the account and keeps history',async t=>{
  const c=setup(t);
  const {operation}=await c.pay();
  await c.step(operation.opId,included());
  const rolled=await c.step(operation.opId,{kind:'rolledBack'});
  assert.deepEqual([rolled.phase,rolled.delivery],['reconciliation_required','disputed']);
  assert.equal((await c.port.getReceipt(accountId,operation.opId)).delivery,'disputed');
  assert.equal((await c.port.getAccount(accountId)).reserved,'3000000');
  await assert.rejects(c.pay(2),code('BUSY'));
  c.boot();
  await assert.rejects(c.pay(2),code('BUSY'));
  assert.equal((await c.step(operation.opId,included('3'))).phase,'confirmed');
  assert.equal((await c.port.getReceipt(accountId,operation.opId)).delivery,'none');
  assert.deepEqual(c.store.all('SELECT event FROM delivery_events ORDER BY id').map(r=>r.event),['disputed','none']);
  assert.deepEqual(c.store.all('SELECT kind FROM observations ORDER BY id').map(r=>r.kind),['included','rolledBack','included']);
});

test('operation: restart reads the chain before an account takes new work; finality drops signed bytes',async t=>{
  const c=setup(t,{finalityDepth:3n});
  const {operation}=await c.pay();
  await c.step(operation.opId,included());
  assert.notEqual(c.row(operation.opId).signed_cbor,null);
  c.boot();
  await assert.rejects(c.pay(2),code('BUSY'));
  await c.step(operation.opId,included('3'));
  const row=c.row(operation.opId);
  assert.deepEqual([row.settled,row.signed_cbor,row.tx_id],[1,null,operation.txId]);
  assert.equal((await c.pay(2)).created,true);
});

test('operation: a hung port times out into reconciliation instead of holding the lock',async t=>{
  const c=setup(t,{portTimeoutMs:50});
  c.world.faults.submitted=()=>new Promise(()=>{});
  const {operation}=await c.pay();
  assert.equal(operation.phase,'reconciliation_required');
});

test('operation: scoped reads hide other principals and other accounts',async t=>{
  const c=setup(t);
  const {operation}=await c.pay();
  const other=c.gateway.scoped({...agent,principalId:'agent-2'});
  await assert.rejects(other.getOperation(accountId,operation.opId),code('NOT_FOUND'));
  await assert.rejects(other.getReceipt(accountId,operation.opId),code('NOT_FOUND'));
  const reader=c.gateway.scoped({...agent,scopes:['read']});
  await assert.rejects(reader.requestPayment(accountId,direct,key(9)),code('SCOPE_DENIED'));
  await assert.rejects(reader.preview(accountId,direct),code('SCOPE_DENIED'));
  await assert.rejects(c.port.getAccount(otherAccount),code('SCOPE_DENIED'));
  assert.deepEqual((await c.port.getPermissions(accountId)).allowedKinds,['direct','x402']);
  assert.equal((await c.port.preview(accountId,purchase)).amount,'3000000');
});

test('reconciled_receipt: x402 quote and attempt are durable before the merchant sees them',async t=>{
  const c=setup(t);
  c.world.faults.pay=()=>{
    const row=c.store.get('SELECT * FROM operations');
    assert.deepEqual([row.phase,row.purchase_id,row.signed_cbor===null],['authorized',key(1),false]);
  };
  const {operation}=await c.pay(1,purchase);
  assert.deepEqual([operation.phase,operation.delivery],['submitted','delivered']);
  assert.equal((await c.step(operation.opId,included())).phase,'confirmed');
  const proof=await c.port.getReceipt(accountId,operation.opId);
  assert.deepEqual([proof.delivery,proof.resourceId,proof.resource.mediaType],['delivered','report-v1','application/json']);
  assert.deepEqual([c.world.read().paid.length,c.world.read().sent.length],[1,0]);
});

test('reconciled_receipt: a lost merchant response is recovered by lookup, payment and delivery apart',async t=>{
  const c=setup(t);
  c.world.faults.paid=()=>{throw new Error('response lost');};
  const {operation}=await c.pay(1,purchase);
  assert.deepEqual([operation.phase,operation.delivery],['reconciliation_required','waiting']);
  c.world.faults={lookup:()=>{throw new Error('merchant down');}};
  const confirmed=await c.step(operation.opId,included());
  assert.deepEqual([confirmed.phase,confirmed.delivery],['confirmed','waiting']);
  assert.equal((await c.port.getReceipt(accountId,operation.opId)).resource,null);
  assert.equal((await c.pay(2,purchase)).created,true);
  c.world.faults={};
  await c.gateway.reconcile();
  assert.equal((await c.port.getOperation(accountId,operation.opId)).delivery,'delivered');
  assert.equal(c.world.read().paid.filter(a=>a.txId===operation.txId).length,1);
});

test('ambiguous_restart: killed around the merchant send, the same bytes are used and paid once',async t=>{
  for(const [boundary,paid] of [['pay',1],['paid',1]]){
    const c=setup(t);
    crash(c,boundary,'x402');
    c.boot();
    const {operation}=await c.pay(1,purchase);
    const committed=c.row(operation.opId);
    await c.step(operation.opId);
    const world=c.world.read();
    assert.equal(world.signed,1);
    assert.equal(world.paid.length,paid);
    assert.equal(world.paid[0].signedCborHex,committed.signed_cbor);
    assert.equal((await c.step(operation.opId,included())).delivery,'delivered');
  }
});

test('operation: untrusted merchant answers cannot deliver, release or replace anything',async t=>{
  for(const override of [{resourceHash:'0'.repeat(64)},{txId:'ab'.repeat(32)},{purchaseId:key(99)},{extra:'field'}]){
    const c=setup(t);
    c.world.faults.override=override;
    const {operation}=await c.pay(1,purchase);
    assert.deepEqual([operation.phase,operation.delivery],['reconciliation_required','waiting']);
    assert.equal(c.store.all('SELECT * FROM deliveries').length,0);
  }
  const c=setup(t);
  c.world.faults.state='denied';
  const {operation}=await c.pay(1,purchase);
  assert.equal((await c.step(operation.opId)).phase,'reconciliation_required');
  assert.equal(c.world.read().paid.length,1);
  await assert.rejects(c.pay(2,purchase),code('BUSY'));
  assert.equal((await c.step(operation.opId,{kind:'expiredUnspent',depth:'2',slot:'130'})).phase,'failed');
});

test('rollback_receipt: delivered then reorged is disputed with the delivered bytes preserved',async t=>{
  const c=setup(t);
  const {operation}=await c.pay(1,purchase);
  await c.step(operation.opId,included());
  const rolled=await c.step(operation.opId,{kind:'rolledBack'});
  assert.equal(rolled.delivery,'disputed');
  const proof=await c.port.getReceipt(accountId,operation.opId);
  assert.deepEqual([proof.delivery,proof.resource!==null],['disputed',true]);
  c.world.faults.state='denied';
  await c.step(operation.opId,{kind:'unseen'});
  c.world.faults={};
  const settled=await c.step(operation.opId,included());
  assert.deepEqual([settled.phase,settled.delivery],['confirmed','disputed']);
  assert.equal(c.store.all('SELECT * FROM deliveries').length,1);
  assert.equal(c.world.read().paid.length,1);
});

test('rollback_receipt: replay after a reorg reuses the identical bytes in both modes',async t=>{
  for(const [intent,sends] of [[direct,'sent'],[purchase,'paid']]){
    const c=setup(t);
    const {operation}=await c.pay(1,intent);
    await c.step(operation.opId,included());
    await c.step(operation.opId,{kind:'unseen'});
    const world=c.world.read();
    assert.equal(world.signed,1);
    assert.equal(world[sends].length,2);
    assert.deepEqual(world[sends][1],world[sends][0]);
    assert.equal(c.row(operation.opId).phase,'reconciliation_required');
    assert.equal((await c.step(operation.opId,included())).phase,'confirmed');
  }
});

test('reconciled_receipt: a purchase identity is bound to one operation',async t=>{
  const c=setup(t);
  const {operation}=await c.pay(1,purchase);
  await c.step(operation.opId,included());
  const second={...agent,principalId:'agent-2'};
  await assert.rejects(c.pay(1,purchase,second),code('IDEMPOTENCY_CONFLICT'));
  assert.equal(c.world.read().signed,1);
});

const {startSignerWorker}=await import('../../off-chain/gateway/dist/signer-worker.js');
const {createSignerClient,ipcMac,MAX_FRAME}=await import('../../off-chain/gateway/dist/signer-ipc.js');
const {createConnection,createServer}=await import('node:net');
const {randomBytes}=await import('node:crypto');
const {once}=await import('node:events');

const signing=async()=>{
  const wallet=fx.createWallet(fx.createWorld());
  const preview=await wallet.preview(accountId,direct,null);
  return {preview,draft:await wallet.buildPay(preview,preview.stateRef),wallet};
};
async function signer(t,overrides={}) {
  const dir=scratch(t),socketPath=join(dir,'signer.sock'),secret=randomBytes(32);
  const backend=fx.createWallet(fx.createWorld());
  const worker=await startSignerWorker({socketPath,secret,backend,accounts:new Set([accountId]),clock:()=>fixtureClock,...overrides});
  t.after(()=>worker.close());
  return {socketPath,secret,client:createSignerClient({socketPath,secret,timeoutMs:2000})};
}
const raw=(socketPath,write)=>new Promise(resolve=>{
  const socket=createConnection(socketPath);let received='';
  socket.on('data',chunk=>{received+=chunk;if(received.split('\n').length===2)write(socket,JSON.parse(received.split('\n')[0]));});
  socket.on('error',()=>{});
  socket.on('close',()=>resolve(received.split('\n').filter(Boolean).slice(1)));
});

test('signer: one typed method over a private socket, authenticated both ways',async t=>{
  const s=await signer(t),{draft,preview}=await signing();
  assert.equal(statSync(s.socketPath).mode&0o777,0o600);
  const attempt=await s.client.authorizePay(draft,preview);
  assert.deepEqual([attempt.inputRef,attempt.validToSlot],[draft.inputRef,draft.validToSlot]);
  const stranger=createSignerClient({socketPath:s.socketPath,secret:randomBytes(32),timeoutMs:500});
  await assert.rejects(stranger.authorizePay(draft,preview),code('PROVIDER_UNAVAILABLE'));
});

test('signer: refuses foreign accounts, other inputs, expiry, extra methods and oversized frames',async t=>{
  const s=await signer(t),{draft,preview}=await signing();
  await assert.rejects(s.client.authorizePay(draft,{...preview,accountId:otherAccount}),code('SIGN_DENIED'));
  await assert.rejects(s.client.authorizePay({...draft,inputRef:'ab'.repeat(32)+'#1'},preview),code('SIGN_DENIED'));
  await assert.rejects(s.client.authorizePay(draft,{...preview,expiresAtMs:String(fixtureClock)}),code('STALE_STATE'));
  for(const request of [{v:1,method:'signBytes',draft,preview},{v:1,method:'authorizePay',draft,preview,bytes:'00'}]){
    const [reply]=await raw(s.socketPath,(socket,hello)=>socket.write(JSON.stringify({...request,mac:ipcMac(s.secret,'request',hello.nonce,request)})+'\n'));
    assert.deepEqual([JSON.parse(reply).ok,JSON.parse(reply).code],[false,'SIGN_DENIED']);
  }
  assert.deepEqual(await raw(s.socketPath,socket=>socket.write('x'.repeat(MAX_FRAME+10))),[]);
  assert.deepEqual(await raw(s.socketPath,socket=>socket.write('{"v":1,"v":1}\n')),[]);
  await s.client.authorizePay(draft,preview);
});

test('signer: one signature at a time per account, and no backend means refusal',async t=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const inner=fx.createWallet(fx.createWorld());
  const s=await signer(t,{backend:{async authorizePay(...args){await gate;return inner.authorizePay(...args);}}});
  const {draft,preview}=await signing();
  const first=s.client.authorizePay(draft,preview);
  await new Promise(resolve=>setTimeout(resolve,50));
  await assert.rejects(s.client.authorizePay(draft,preview),code('BUSY'));
  release();await first;

  const closed=await signer(t,{backend:null});
  await assert.rejects(closed.client.authorizePay(draft,preview),code('PROVIDER_UNAVAILABLE'));
});

test('signer: rejects an impostor socket and an exposed or occupied socket path',{timeout:30000},async t=>{
  const dir=scratch(t),socketPath=join(dir,'rogue.sock');
  // The impostor has two peers: the client under test, then the second worker's liveness probe. The probe
  // hangs up with the greeting unread, which Linux reports here as ECONNRESET or EPIPE.
  const peers=[],closed=[],unexpected=[];
  let accepted;
  const bothPeers=new Promise(resolve=>{accepted=resolve;});
  const rogue=createServer(socket=>{
    peers.push(socket);
    socket.on('error',error=>{if(!['ECONNRESET','EPIPE'].includes(error.code))unexpected.push(error.code);});
    if(closed.push(new Promise(resolve=>socket.on('close',resolve)))===2)accepted();
    socket.write(JSON.stringify({v:1,nonce:'a'.repeat(64)})+'\n');
    socket.once('data',()=>socket.end(JSON.stringify({v:1,ok:true,attempt:{},mac:'0'.repeat(64)})+'\n'));
  });
  rogue.listen(socketPath);await once(rogue,'listening');
  t.after(()=>{for(const peer of peers)peer.destroy();rogue.close();});
  const {draft,preview}=await signing();
  await assert.rejects(createSignerClient({socketPath,secret:randomBytes(32)}).authorizePay(draft,preview),code('SIGN_DENIED'));

  // A worker that wrongly starts is still closed, so a regression fails the test and does not hang the run.
  const start=async path=>{
    const worker=await startSignerWorker({secret:randomBytes(32),backend:null,accounts:new Set(),socketPath:path});
    t.after(()=>worker.close());
  };
  await assert.rejects(start(socketPath),/already listening/);
  await bothPeers;await Promise.all(closed);
  assert.deepEqual(unexpected,[]);
  const file=join(dir,'file');writeFileSync(file,'');
  await assert.rejects(start(file),/occupied/);
  chmodSync(dir,0o755);
  await assert.rejects(start(join(dir,'new.sock')),/open to other users/);
});

test('signer: a gateway signs through a separate signer process and survives its loss',async t=>{
  const dir=scratch(t),socketPath=join(dir,'signer.sock'),secretPath=join(dir,'ipc.key');
  const secret=loadSecret(secretPath,{create:true});
  const script=`
    const {startSignerWorker}=await import('./off-chain/gateway/dist/signer-worker.js');
    const {loadSecret}=await import('./off-chain/gateway/dist/auth.js');
    const {accountId,fixtureClock}=await import('@warppact/v1/testing');
    const fx=await import('./verification/E04/fixtures.mjs');
    await startSignerWorker({socketPath:${JSON.stringify(socketPath)},secret:loadSecret(${JSON.stringify(secretPath)}),
      backend:fx.createWallet(fx.createWorld()),accounts:new Set([accountId]),clock:()=>fixtureClock});
    console.log('ready');`;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','pipe','inherit']});
  t.after(()=>child.kill('SIGKILL'));
  await once(child.stdout,'data');
  const c=setup(t);
  const client=createSignerClient({socketPath,secret,timeoutMs:2000});
  c.store.close();c.store=openStore(c.path,{exclusive:true});
  c.gateway=createGateway({store:c.store,wallet:{...fx.createWallet(c.world),authorizePay:client.authorizePay},
    commerce:null,network:'preprod',clock:()=>fixtureClock});
  c.port=c.gateway.scoped(agent);
  const {operation}=await c.pay();
  assert.equal(operation.phase,'submitted');
  await c.step(operation.opId,included());
  child.kill('SIGKILL');await once(child,'exit');
  await assert.rejects(c.pay(2),code('PROVIDER_UNAVAILABLE'));
  assert.equal(c.world.read().sent.length,1);
});

const {startFixtureServer}=await import('./fixture-server.mjs');
const {schemas,verifyReceipt}=await import('@warppact/v1');
const {request:httpRequest}=await import('node:http');

async function api(t) {
  const fixture=await startFixtureServer(scratch(t));
  t.after(()=>fixture.close());
  const token=readFileSync(fixture.tokenFile,'utf8');
  const root=`/v1/accounts/${fixture.accountId}`;
  const call=(path,{method='GET',headers={},body,auth=true}={})=>new Promise((resolve,reject)=>{
    const url=new URL(fixture.url);
    const outgoing=httpRequest({host:url.hostname,port:url.port,path,method,
      headers:{...(auth?{authorization:`Bearer ${token}`}:{}),...(body===undefined?{}:{'content-type':'application/json'}),...headers}},response=>{
      let text='';response.on('data',chunk=>{text+=chunk;});
      response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body:JSON.parse(text),text}));
    });
    outgoing.on('error',reject);
    outgoing.end(body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body));
  });
  const pay=(n,intent=direct,headers={})=>call(`${root}/operations`,{method:'POST',body:intent,headers:{'idempotency-key':key(n),...headers}});
  return {fixture,call,pay,root,token};
}

test('http: agent routes return V1 shapes with 202 for a new operation and 200 for a replay',async t=>{
  const {call,pay,root}=await api(t);
  schemas.health.parse((await call('/health',{auth:false})).body);
  schemas.account.parse((await call(root)).body);
  schemas.account.parse((await call(`/v1/accounts/${encodeURIComponent(accountId)}`)).body);
  schemas.permissions.parse((await call(`${root}/permissions`)).body);
  schemas.preview.parse((await call(`${root}/previews`,{method:'POST',body:direct})).body);
  const first=await pay(1,purchase);
  assert.equal(first.status,202);
  const operation=schemas.operation.parse(first.body);
  assert.equal(first.headers['cache-control'],'no-store');
  assert.equal((await pay(1,purchase)).status,200);
  const conflict=await pay(1,direct);
  assert.deepEqual([conflict.status,schemas.error.parse(conflict.body).code],[409,'IDEMPOTENCY_CONFLICT']);
  let status;
  for(let i=0;i<40&&status!=='confirmed';i++){
    status=schemas.operation.parse((await call(`${root}/operations/${operation.opId}`)).body).phase;
    if(status!=='confirmed')await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(status,'confirmed');
  const proof=await verifyReceipt((await call(`${root}/operations/${operation.opId}/receipt`)).body);
  assert.equal(proof.delivery,'delivered');
  const denied=await pay(2,{...direct,amount:'6000000'});
  assert.deepEqual([denied.status,denied.body.code,typeof denied.body.opId],[403,'POLICY_DENIED','string']);
});

test('http: authentication, scope, origin, host and body limits are enforced before any work',async t=>{
  const {call,pay,root,token}=await api(t);
  const expect=async(promise,status,expected)=>{
    const result=await promise;
    assert.deepEqual([result.status,schemas.error.parse(result.body).code],[status,expected],result.text);
    assert.equal(result.text.includes(token),false);
  };
  await expect(call(root,{auth:false}),401,'UNAUTHENTICATED');
  await expect(call(root,{headers:{authorization:'Bearer wp1.0000000000000000.'+'A'.repeat(43)}}),401,'UNAUTHENTICATED');
  await expect(call(`/v1/accounts/${otherAccount}`),403,'SCOPE_DENIED');
  await expect(call(root,{headers:{origin:'http://evil.example'}}),403,'SCOPE_DENIED');
  await expect(call(root,{headers:{host:'rebound.example'}}),403,'SCOPE_DENIED');
  await expect(call(`${root}/operations/not-a-uuid`),404,'NOT_FOUND');
  await expect(call(`${root}/operations/${key(77)}`),404,'NOT_FOUND');
  await expect(call(`${root}/sign`,{method:'POST',body:{}}),404,'NOT_FOUND');
  await expect(call(`${root}/operations`,{method:'POST',body:direct}),400,'INVALID_INPUT');
  await expect(pay(3,'{"kind":"direct","kind":"direct"}'),400,'INVALID_INPUT');
  await expect(pay(3,{...direct,accountId}),400,'INVALID_INPUT');
  await expect(pay(3,{...direct,amount:3000000}),400,'INVALID_INPUT');
  await expect(pay(3,' '.repeat(5000)),400,'INVALID_INPUT');
  await expect(pay(3,direct,{'content-type':'text/plain'}),400,'INVALID_INPUT');
  assert.equal((await pay(4)).status,202);
});

test('owner activity: one-time pairing, strict cookie, own account only, no agent token',async t=>{
  const {fixture,call,pay,root}=await api(t);
  await pay(1);
  const exchange=(code,origin=fixture.origin)=>call('/owner/v1/session',{method:'POST',auth:false,body:{code},headers:origin?{origin}:{}});
  assert.equal((await exchange(fixture.pairingCode,null)).status,403);
  assert.equal((await exchange(fixture.pairingCode,'http://127.0.0.1:1')).status,403);
  assert.equal((await exchange('WRONGWRONGWR')).status,401);
  const paired=await exchange(fixture.pairingCode.toLowerCase());
  assert.equal(paired.status,200);
  const [cookie]=paired.headers['set-cookie'];
  assert.match(cookie,/HttpOnly; SameSite=Strict; Path=\/owner; Max-Age=900$/);
  assert.equal((await exchange(fixture.pairingCode)).status,401);
  const session={auth:false,headers:{cookie:cookie.split(';')[0]}};
  const accounts=(await call('/owner/v1/accounts',session)).body;
  assert.deepEqual(accounts.map(a=>schemas.descriptor.parse(a).accountId),[accountId]);
  const page=schemas.activity.parse((await call(`/owner/v1/activity/${accountId}`,session)).body);
  assert.equal(page.items.length,1);
  const op=page.items[0].opId;
  const path=`/owner/v1/receipts/${encodeURIComponent(accountId)}/${op}`;
  assert.equal((await call(path,{auth:false})).status,401);
  assert.equal((await call(path)).status,401,'agent credential alone is not an owner session');
  assert.equal((await call(`/owner/v1/receipts/${otherAccount}/${op}`,session)).status,403);
  assert.equal((await call(path+'?cursor=1',session)).status,400);
  assert.equal((await call(`/owner/v1/receipts/${accountId}/bad`,session)).status,400);
  let result=await call(path,session);
  for(let n=0;n<40&&result.status===409;n++){
    assert.equal(result.body.code,'NOT_CONFIRMED');
    await new Promise(resolve=>setTimeout(resolve,100));
    result=await call(path,session);
  }
  assert.equal(result.status,200);
  assert.equal(result.headers['cache-control'],'no-store');
  const receipt=await verifyReceipt(result.body);
  assert.equal(receipt.accountId,accountId);
  assert.equal(receipt.opId,op);
  assert.deepEqual(receipt,(await call(`${root}/operations/${op}/receipt`)).body);
  assert.equal((await call(`/owner/v1/activity/${otherAccount}`,session)).status,403);
  assert.equal((await call(`/owner/v1/activity/${accountId}?cursor=x`,session)).status,400);
  assert.equal((await call('/owner/v1/accounts',{auth:false})).status,401);
  assert.equal((await call('/owner/v1/accounts')).status,401);
  assert.equal((await call(root,{auth:false,headers:session.headers})).status,401);
});

test('owner activity: pagination, code and session expiry, and pairing back-off',async t=>{
  let time=fixtureClock;
  const store=openStore(join(scratch(t),'gateway.sqlite'),{exclusive:true});
  t.after(()=>store.close());
  const gateway=createGateway({store,wallet:fx.createWallet(fx.createWorld()),commerce:null,network:'preprod',clock:()=>time});
  const {createOwnerActivity}=await import('../../off-chain/gateway/dist/owner-activity.js');
  const owner=createOwnerActivity({store,pepper:randomBytes(32),network:'preprod',clock:()=>time,activity:gateway.activity});
  const descriptor={accountId,ownerKeyHash:'11'.repeat(28),seedRef:'44'.repeat(32)+'#0',scriptHash:'55'.repeat(28),
    blueprintHash:'bb'.repeat(32),creationTxId:'dd'.repeat(32),genesisHash:'ee'.repeat(32)};
  owner.registerAccount(descriptor);
  owner.registerAccount({...descriptor});
  assert.throws(()=>owner.registerAccount({...descriptor,creationTxId:'ff'.repeat(32)}),/different descriptor/);
  assert.throws(()=>owner.createPairingCode(otherAccount),code('NOT_FOUND'));
  for(let n=0;n<51;n++)await assert.rejects(gateway.request(agent,accountId,{...direct,amount:'6000000'},key(n)));
  const first=gateway.activity(accountId,null);
  const second=gateway.activity(accountId,first.nextCursor);
  assert.deepEqual([first.items.length,second.items.length,second.nextCursor],[50,1,null]);
  assert.equal(second.items[0].intentKey,key(0));

  const stale=owner.createPairingCode(accountId);
  time+=600000n;
  assert.throws(()=>owner.exchange(stale),code('UNAUTHENTICATED'));
  const {session}=owner.exchange(owner.createPairingCode(accountId));
  owner.session(`other=1; wp_owner=${session}`);
  time+=900000n;
  assert.throws(()=>owner.session(`wp_owner=${session}`),code('UNAUTHENTICATED'));
  for(let i=0;i<10;i++)assert.throws(()=>owner.exchange('AAAAAAAAAAAA'),code('UNAUTHENTICATED'));
  assert.throws(()=>owner.exchange(owner.createPairingCode(accountId)),code('BUSY'));
});

test('operator commands: tokens reach only a private file and live serving fails closed',t=>{
  const dir=scratch(t),env={...process.env,WP_DB:join(dir,'gateway.sqlite'),WP_NETWORK:'preprod'};
  const cli=(...args)=>spawnSync(process.execPath,['off-chain/gateway/dist/main.js',...args],{encoding:'utf8',env});
  const ok=(...args)=>{const run=cli(...args);assert.equal(run.status,0,run.stderr);return run.stdout;};
  ok('add-principal','agent-1',accountId,'read,pay');
  const tokenFile=join(dir,'agent.token');
  const output=ok('issue-token','agent-1',tokenFile);
  const token=readFileSync(tokenFile,'utf8');
  assert.equal(statSync(tokenFile).mode&0o777,0o600);
  assert.match(token,/^wp1\./);
  assert.equal(output.includes(token),false);
  assert.notEqual(cli('issue-token','agent-1',tokenFile).status,0);
  ok('revoke-token',output.trim().split(' ').at(-1));
  for(const command of ['serve','signer']){
    const run=cli(command);
    assert.equal(run.status,1);
    assert.match(run.stderr,/PROVIDER_UNAVAILABLE/);
  }
});

test('gateway_restart: only the exclusive database holder can serve',t=>{
  const path=join(scratch(t),'gateway.sqlite');
  const serving=openStore(path,{exclusive:true}),admin=openStore(path);
  t.after(()=>{admin.close();serving.close();});
  assert.throws(()=>createGateway({store:admin,wallet:fx.createWallet(fx.createWorld()),commerce:null,network:'preprod'}),/exclusive/);
});

// G3 finding L1 and the signer environment: file modes from creation, ownership, role separation.
// Synthetic values in temporary directories only. One user runs these, so other identities are
// injected: they prove the refusals, not the kernel's enforcement between real users.
const fs=(await import('node:fs')).default;
const {syncBuiltinESMExports}=await import('node:module');
const {createIpcSecret,prepareSignerEnvironment}=await import('../../off-chain/gateway/dist/signer-ipc.js');
const {writeSecretFile}=await import('../../off-chain/gateway/dist/auth.js');

const bits=path=>fs.lstatSync(path).mode&0o7777;
const umask=(t,mask)=>{const prior=process.umask(mask);t.after(()=>process.umask(prior));};
/** Replaces a node:fs function, including in modules that imported it by name. */
function patch(t,name,replacement) {
  const original=fs[name];
  const restore=()=>{fs[name]=original;syncBuiltinESMExports();};
  fs[name]=replacement(original);syncBuiltinESMExports();t.after(restore);
  return restore;
}
/** A signer directory as provisioned: mode 02750, in a group that is not this process's primary one. */
function signerDirectory(t) {
  const ipcGid=process.getgroups().find(gid=>gid!==process.getgid()&&gid!==0);
  assert.ok(ipcGid,'these checks need one supplementary group');
  const directory=join(scratch(t),'signer');
  fs.mkdirSync(directory);fs.chownSync(directory,process.getuid(),ipcGid);fs.chmodSync(directory,0o2750);
  return {directory,ipcGid,ipcKey:join(directory,'ipc.key'),delegateKey:join(directory,'delegate.skey')};
}

test('L1: no secret file is ever more open than its final mode, even under umask 000',t=>{
  umask(t,0);
  const signerDir=signerDirectory(t),pepper=join(scratch(t),'pepper'),written=[];
  patch(t,'writeFileSync',original=>(target,...rest)=>{
    if(typeof target==='number'){const stat=fs.fstatSync(target);written.push([stat.mode&0o777,stat.size]);}
    return original(target,...rest);
  });
  // With every later mode change disabled, creation alone must still be owner-only.
  const restore=patch(t,'fchmodSync',()=>()=>{});
  loadSecret(pepper,{create:true});
  writeSecretFile(signerDir.delegateKey,'synthetic-delegate-key-not-a-key');
  assert.deepEqual([bits(pepper),bits(signerDir.delegateKey)],[0o600,0o600]);
  restore();written.length=0;fs.rmSync(pepper);fs.rmSync(signerDir.delegateKey);

  loadSecret(pepper,{create:true});
  createIpcSecret(signerDir.ipcKey);
  writeSecretFile(signerDir.delegateKey,'synthetic-delegate-key-not-a-key');
  // The mode seen while the file was still empty is the mode it keeps.
  assert.deepEqual(written,[[0o600,0],[0o640,0],[0o600,0]]);
  assert.deepEqual([bits(pepper),bits(signerDir.ipcKey),bits(signerDir.delegateKey)],[0o600,0o640,0o600]);
  assert.equal(fs.statSync(signerDir.ipcKey).gid,signerDir.ipcGid);
  assert.throws(()=>createIpcSecret(signerDir.ipcKey),{code:'EEXIST'});
  assert.throws(()=>writeSecretFile(signerDir.delegateKey,'other'),{code:'EEXIST'});
  assert.equal(readFileSync(signerDir.delegateKey,'utf8'),'synthetic-delegate-key-not-a-key');
  assert.throws(()=>writeSecretFile(join(signerDir.directory,'x'),'x',{gid:process.getgid()}),/wrong group/);
  assert.throws(()=>statSync(join(signerDir.directory,'x')),{code:'ENOENT'});

  const database=join(scratch(t),'gateway.sqlite'),store=openStore(database);
  assert.deepEqual([database,database+'-wal',database+'-shm'].map(bits),[0o600,0o600,0o600]);
  store.close();
});

test('L1: the IPC secret command needs the provisioned directory and no database',t=>{
  const {directory,ipcKey}=signerDirectory(t);
  const cli=path=>spawnSync(process.execPath,['off-chain/gateway/dist/main.js','create-ipc-secret',path],{encoding:'utf8',env:{}});
  assert.equal(cli(ipcKey).status,0);
  assert.equal(bits(ipcKey),0o640);
  assert.match(readFileSync(ipcKey,'utf8'),/^[0-9a-f]{64}$/);
  fs.chmodSync(directory,0o750);
  const refused=cli(join(directory,'second.key'));
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/02750/);
  assert.throws(()=>statSync(join(directory,'second.key')),{code:'ENOENT'});
});

test('L1: a secret that is linked, not a file, too open or wrongly owned is refused',t=>{
  const dir=scratch(t),path=join(dir,'key'),link=join(dir,'link'),fifo=join(dir,'fifo');
  loadSecret(path,{create:true});
  fs.symlinkSync(path,link);
  assert.throws(()=>loadSecret(link),/symbolic link/);
  assert.throws(()=>loadSecret(dir),/not a regular file/);
  execFileSync('mkfifo',['-m','600',fifo]);
  assert.throws(()=>loadSecret(fifo),/not a regular file/);
  for(const mode of [0o640,0o620,0o604,0o602,0o601]){chmodSync(path,mode);assert.throws(()=>loadSecret(path),/too open/);}
  chmodSync(path,0o600);
  assert.throws(()=>loadSecret(path,{ownerUid:process.getuid()+1}),/unexpected owner/);
  assert.throws(()=>loadSecret(path,{gid:fs.statSync(path).gid+1}),/unexpected group/);
  const uid=process.getuid();
  t.mock.method(process,'getuid',()=>uid+1);
  assert.throws(()=>loadSecret(path),/unexpected owner/);
});

test('L1: the signer socket is never more open than 0600 before its mode is set',async t=>{
  umask(t,0);
  const start=async socketMode=>{
    const socketPath=join(scratch(t),'signer.sock');
    const worker=await startSignerWorker({socketPath,secret:randomBytes(32),backend:null,accounts:new Set(),socketMode});
    t.after(()=>worker.close());
    return bits(socketPath);
  };
  const restore=patch(t,'chmodSync',()=>()=>{});
  assert.equal(await start(0o660),0o600);
  restore();
  assert.equal(await start(),0o600);
  assert.equal(await start(0o660),0o660);
  assert.equal(process.umask(0),0,'the umask is restored after binding');
});

test('L1: a weak IPC secret or a socket directory owned by someone else stops both ends',async t=>{
  const socketPath=join(scratch(t),'signer.sock'),options={socketPath,backend:null,accounts:new Set()};
  // A worker that wrongly starts is still closed, so a regression fails the test and does not hang the run.
  const start=async secret=>{const worker=await startSignerWorker({...options,secret});t.after(()=>worker.close());};
  for(const length of [0,31,33]){
    await assert.rejects(start(Buffer.alloc(length,1)),/32 bytes/);
    assert.throws(()=>createSignerClient({socketPath,secret:Buffer.alloc(length,1)}),/32 bytes/);
  }
  const uid=process.getuid();
  t.mock.method(process,'getuid',()=>uid+1);
  await assert.rejects(start(randomBytes(32)),/belongs to another user/);
  assert.throws(()=>statSync(socketPath),{code:'ENOENT'});
  const database=join(scratch(t),'gateway.sqlite');
  assert.throws(()=>openStore(database),/data directory/);
});

test('L1: a database owned by someone else is refused inside a private directory',t=>{
  const database=join(scratch(t),'gateway.sqlite');
  openStore(database).close();
  // Only the database file reports another owner; the directory check before it still passes.
  patch(t,'statSync',original=>(path,...rest)=>{
    const stat=original(path,...rest);
    if(path===database)stat.uid+=1;
    return stat;
  });
  assert.throws(()=>openStore(database),/Gateway database/);
});

function roles(t) {
  const files=signerDirectory(t),uid=process.getuid(),gid=process.getgid();
  createIpcSecret(files.ipcKey);
  writeSecretFile(files.delegateKey,'synthetic-delegate-key-not-a-key');
  const layout={signerUid:uid,gatewayUid:uid+1,agentUid:uid+2,ipcGid:files.ipcGid,directory:files.directory};
  const signerSelf={uid,gid,groups:[gid],env:{WP_DELEGATE_KEY_FILE:files.delegateKey,WP_NETWORK:'devnet'}};
  // The files belong to this user, who plays the signer; the gateway is a different, injected user.
  const gatewaySelf={uid:uid+1,gid,groups:[gid,files.ipcGid],env:{WP_NETWORK:'devnet',BLOCKFROST_PROJECT_ID:'synthetic'}};
  return {...files,layout,signerSelf,gatewaySelf,
    asSigner:(l={},s={})=>prepareSignerEnvironment('signer',{...layout,...l},{...signerSelf,...s}),
    asGateway:(l={},s={})=>prepareSignerEnvironment('gateway',{...layout,...l},{...gatewaySelf,...s})};
}

test('L1: signer and gateway start only as separate users with a dedicated group and exact files',t=>{
  const r=roles(t),{uid,gid}=r.signerSelf;
  assert.equal(r.asSigner().delegateKey.toString(),'synthetic-delegate-key-not-a-key');
  assert.equal(r.asSigner().ipcSecret.length,32);
  assert.deepEqual([r.asGateway().ipcSecret,r.asGateway().delegateKey],[r.asSigner().ipcSecret,null]);

  for(const layout of [{gatewayUid:uid},{agentUid:uid},{agentUid:uid+1},{agentUid:0},{signerUid:undefined}]){
    assert.throws(()=>r.asSigner(layout),/three different non-root users/);
  }
  assert.throws(()=>r.asSigner({},{uid:uid+2}),/not running as the signer user/);
  assert.throws(()=>r.asGateway({},{uid}),/not running as the gateway user/);
  for(const ipcGid of [0,gid,undefined])assert.throws(()=>r.asSigner({ipcGid}),/dedicated/);
  assert.throws(()=>r.asGateway({},{groups:[gid]}),/not a member of the IPC group/);

  for(const mode of [0o750,0o2770,0o2751,0o700]){
    fs.chmodSync(r.directory,mode);assert.throws(()=>r.asSigner(),/02750/);assert.throws(()=>r.asGateway(),/02750/);
  }
  fs.chmodSync(r.directory,0o2750);
  assert.throws(()=>r.asSigner({ipcGid:r.ipcGid+100000}),/02750/);
  fs.chmodSync(r.ipcKey,0o644);
  assert.throws(()=>r.asSigner(),/too open/);assert.throws(()=>r.asGateway(),/too open/);
  fs.chmodSync(r.ipcKey,0o640);
  fs.chmodSync(r.delegateKey,0o640);
  assert.throws(()=>r.asSigner(),/too open/);
  fs.chmodSync(r.delegateKey,0o600);
  const loose=scratch(t);
  writeSecretFile(join(loose,'delegate.skey'),'synthetic');fs.chmodSync(loose,0o770);
  assert.throws(()=>r.asSigner({},{env:{WP_DELEGATE_KEY_FILE:join(loose,'delegate.skey')}}),/replaceable/);
  assert.throws(()=>r.asSigner({},{env:{}}),/WP_DELEGATE_KEY_FILE/);
  assert.throws(()=>r.asSigner({},{env:{WP_DELEGATE_KEY_FILE:r.delegateKey+'.missing'}}),{code:'ENOENT'});
});

test('L1: a blank delegate key is refused before any credential is released or socket opened',async t=>{
  const r=roles(t),socketPath=join(r.directory,'signer.sock');
  let signed=0;
  const backend={async authorizePay(){signed++;throw new Error('must not sign');}};
  // The order a live signer follows: the preflight, then the worker with what it returned.
  const start=async()=>{
    const {ipcSecret}=r.asSigner();
    const worker=await startSignerWorker({socketPath,secret:ipcSecret,backend,accounts:new Set([accountId])});
    t.after(()=>worker.close());
  };
  for(const blank of ['','\n',' \t\r\n \n']){
    fs.writeFileSync(r.delegateKey,blank);
    // The whole message is fixed, so nothing read from the file can appear in it.
    await assert.rejects(start(),{message:'Signer environment refused: the delegate key file is empty'});
  }
  assert.equal(signed,0);
  assert.throws(()=>statSync(socketPath),{code:'ENOENT'});
  // The same start succeeds once the file has content, so the blank check is what stopped it.
  fs.writeFileSync(r.delegateKey,'synthetic');
  await start();
  assert.equal(bits(socketPath),0o600);
});

test('L1: neither role starts with credentials or injection settings it should not have inherited',t=>{
  const r=roles(t),value='synthetic-value-that-must-not-appear';
  const refuses=(start,env,name)=>assert.throws(()=>start({},{env:{...env,[name]:value}}),error=>{
    assert.match(error.message,new RegExp(`inherited ${name}`));
    assert.equal(error.message.includes(value),false);
    return true;
  });
  for(const name of ['WP_AGENT_TOKEN_FILE','WP_PAIRING_FILE','WP_DB','BLOCKFROST_PROJECT_ID','NODE_OPTIONS','LD_PRELOAD','SSH_AUTH_SOCK']){
    refuses(r.asSigner,r.signerSelf.env,name);
  }
  for(const name of ['WP_DELEGATE_KEY_FILE','WP_AGENT_TOKEN_FILE','WP_PAIRING_FILE','NODE_OPTIONS','NODE_PATH','DYLD_INSERT_LIBRARIES']){
    refuses(r.asGateway,r.gatewaySelf.env,name);
  }
  // A real child, with its own identity and exactly the environment it is given.
  const script=`const {prepareSignerEnvironment}=await import('./off-chain/gateway/dist/signer-ipc.js');
    prepareSignerEnvironment('signer',${JSON.stringify(r.layout)});`;
  const child=extra=>spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',env:{...r.signerSelf.env,...extra}});
  const clean=child({});
  assert.equal(clean.status,0,clean.stderr);
  const dirty=child({WP_AGENT_TOKEN_FILE:value});
  assert.notEqual(dirty.status,0);
  assert.match(dirty.stderr,/inherited WP_AGENT_TOKEN_FILE/);
  assert.equal(dirty.stderr.includes(value),false);
});

test('gateway_restart: an expired attempt the restarted engine reports as unseen keeps its reservation',async t=>{
  const c=setup(t);
  const {operation}=await c.pay();
  c.boot();
  const after=await c.step(operation.opId,{kind:'unseen',slot:'999999999'});
  assert.notEqual(after.phase,'failed');
  assert.notEqual((await c.port.getAccount(accountId)).reserved,'0');
  await assert.rejects(c.pay(2),code('BUSY'));
});
