// TEST SCOPE ONLY. A scripted chain and merchant behind the V1 ports. Nothing here is a
// provider, signer or merchant, and no result from it is evidence of settlement.
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as testing from '@warppact/v1/testing';
import {account,createWalletFixture,quote,resource,receipt,stateRef} from '@warppact/v1/testing';

const hash=text=>createHash('sha256').update(text).digest('hex');
export const blockHash='cc'.repeat(32);
export const merchantAddress=account.policy.payTo;

/** Shared chain and merchant records. With a file they survive a killed gateway process. */
export function createWorld(file=null) {
  const memory={signed:0,sent:[],paid:[],purchases:{}};
  return {
    read(){return file&&existsSync(file)?JSON.parse(readFileSync(file,'utf8')):memory;},
    update(change){const state=this.read();change(state);Object.assign(memory,state);if(file)writeFileSync(file,JSON.stringify(state));},
    /** What observe() will report, per transaction; '*' is the default. */
    view:{'*':{kind:'unseen'}},
    at(txId){return this.view[txId]??this.view['*'];},
    faults:{},
  };
}

export const includedOutputs=(amount='3000000',address=merchantAddress)=>[{index:'1',address,lovelace:amount,assets:{},datumHash:null}];
export const included=(depth='2',extra={})=>({kind:'included',depth,success:true,outputs:includedOutputs(),...extra});

export function createWallet(world) {
  const base=createWalletFixture('fixture');
  const fault=async name=>{if(world.faults[name])await world.faults[name]();};
  return {
    async read(id){await fault('read');return base.read(id);},
    async preview(id,intent,terms){await fault('preview');return base.preview(id,intent,terms);},
    async buildPay(preview,ref){await fault('build');return base.buildPay(preview,ref);},
    async authorizePay(draft){
      await fault('sign');
      let n;world.update(s=>{n=++s.signed;});
      await fault('signed');
      return {txId:hash('tx'+n),signedCborHex:'8200'+hash('cbor'+n),inputRef:draft.inputRef,validToSlot:draft.validToSlot};
    },
    async submitDirect(attempt){
      await fault('submit');
      world.update(s=>{s.sent.push(attempt);});
      await fault('submitted');
      return attempt.txId;
    },
    async observe(txId){
      await fault('observe');
      const seen=world.at(txId);
      return {kind:seen.kind,point:{slot:seen.slot??'100',blockHash},depth:seen.depth??'0',
        success:seen.kind==='included'?seen.success??true:null,outputs:seen.outputs??[]};
    },
  };
}

export function createMerchant(world) {
  const fault=async name=>{if(world.faults[name])await world.faults[name]();};
  const result=purchaseId=>{
    const entry=world.read().purchases[purchaseId];
    const state=world.faults.state??(entry?.attempt?'delivered':'awaiting');
    const delivered=state==='delivered';
    return {purchaseId,txId:entry?.attempt?.txId??null,state,resourceHash:delivered?receipt.resourceHash:null,
      resource:delivered?structuredClone(resource):null,...world.faults.override};
  };
  return {
    async quote(resourceId,intentKey){
      await fault('quote');
      world.update(s=>{s.purchases[intentKey]??={};});
      return {...structuredClone(quote),purchaseId:intentKey};
    },
    async pay(terms,attempt){
      await fault('pay');
      world.update(s=>{s.paid.push(attempt);s.purchases[terms.purchaseId]={attempt};});
      await fault('paid');
      return result(terms.purchaseId);
    },
    async lookup(purchaseId){await fault('lookup');return result(purchaseId);},
  };
}

export const direct={kind:'direct',amount:'3000000',payTo:merchantAddress,asset:'lovelace'};
export const purchase={kind:'x402',resourceId:'report-v1',maxAmount:'3000000'};
export const key=n=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export {account,stateRef};

const ADA=1000000n;
export const scratch=t=>{const dir=mkdtempSync(join(tmpdir(),'wp-e04-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
// Loaded on use: these need a finished build.
const live=async()=>({v:await import('../../shared/v1/dist/index.js'),e:await import('../../off-chain/engine/dist/index.js'),
  g:await import('../../off-chain/gateway/dist/index.js'),chainFixtures:await import('../E02/fixtures.mjs'),
  deserializeTx:(await import('@meshsdk/core-cst')).deserializeTx,blake2b:(await import('blakejs')).blake2b});

export function delegateKey(blake2b) {
  const pair=generateKeyPairSync('ed25519');
  const raw=name=>Buffer.from((name==='x'?pair.publicKey:pair.privateKey).export({format:'jwk'})[name],'base64url');
  return {keyHash:Buffer.from(blake2b(raw('x'),undefined,28)).toString('hex'),
    envelope:Buffer.from(JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',cborHex:'5820'+raw('d').toString('hex')}))};
}

/** A granted account, a delegate pool, a signer behind its socket and a gateway served over HTTP. */
export async function setupLive(t,{fees=[5n*ADA],collateral=5n*ADA,quarantined=false,settledIntervalMs=0,signerTimes={},
  payTo=merchantAddress,directMerchant=async()=>null}={}) {
  const {v,e,g,chainFixtures,deserializeTx,blake2b}=await live();
  const dir=scratch(t),delegate=delegateKey(blake2b);
  const payer=await chainFixtures.fixturePayer(e,v,{...testing,datum:{...testing.datum,merchant:payTo}},{dir,delegateKeyHash:delegate.keyHash}),{chain,descriptor,scripts,clock,delegateAddress}=payer;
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
  const backend=e.createDelegateSigner({delegateKey:delegate.envelope,pool,era:chain.profile.era,clock,monotonicClock:()=>monotonic.now,
    accounts:{[descriptor.accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,delegateKeyHash:delegate.keyHash,payTo,expiryMs:testing.datum.expiryMs}}});
  if(!quarantined)monotonic.now=241000n;
  const ipc=randomBytes(32),socketPath=join(dir,'signer.sock'),statusPath=join(dir,'signer-status.sock');
  const worker=await g.startSignerWorker({socketPath,secret:ipc,backend,accounts:new Set([descriptor.accountId]),clock});
  t.after(()=>worker.close());
  const status=await e.serveSignerStatus({socketPath:statusPath,secret:ipc,backend,clock});
  t.after(()=>status.close());

  const path=join(dir,'gateway.sqlite'),pepper=g.loadSecret(join(dir,'auth.key'),{create:true});
  const c={dir,chain,descriptor,accountId:descriptor.accountId,payer,pool,net,submits,mine,apply,clock,monotonic,provider,fund,ada,delegateAddress,path,store:null};
  c.stop=async()=>{if(c.service)await c.service.close();c.store?.close();c.service=c.store=null;};
  c.boot=async()=>{
    await c.stop();
    c.store=g.openStore(path,{exclusive:true});
    g.createOwnerActivity({store:c.store,pepper,network:'devnet',clock,activity:()=>({items:[],nextCursor:null})}).registerAccount(descriptor);
    const auth=g.createAuth(c.store,pepper,clock);
    auth.registerPrincipal('agent-1',c.accountId,['read','preview','pay']);auth.registerPrincipal('viewer',c.accountId,['read']);
    c.tokens={agent:auth.issueToken('agent-1').token,viewer:auth.issueToken('viewer').token};
    // The interval is far longer than any test: every pass after the first is an explicit c.pass().
    c.service=await g.startGateway({store:c.store,directMerchant:await directMerchant(c),pepper,provider,scripts,era:chain.profile.era,clock,port:0,intervalMs:3600000,settledIntervalMs,
      signer:{...g.createSignerClient({socketPath,secret:ipc}),status:()=>e.querySignerStatus({socketPath:statusPath,secret:ipc,clock}),...signerTimes},
      pool:{...pool,accountId:c.accountId,delegateKeyHash:delegate.keyHash}});
    await c.service.gateway.reconcile();
  };
  c.pass=()=>c.service.gateway.reconcile();
  c.http=async(path,{body,token=c.tokens.agent,key:intentKey}={})=>{
    const response=await fetch(`http://127.0.0.1:${c.service.port}${path}`,{method:body?'POST':'GET',body:body&&JSON.stringify(body),
      headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{}),...(intentKey?{'idempotency-key':intentKey}:{})}});
    return {status:response.status,body:await response.json()};
  };
  const base=`/v1/accounts/${encodeURIComponent(c.accountId)}`;
  c.pay=(n=1,intent={kind:'direct',amount:String(2n*ADA),payTo,asset:'lovelace'},token)=>c.http(base+'/operations',{body:intent,key:key(n),token});
  c.get=(suffix='',options)=>c.http(base+suffix,options);
  c.operation=async opId=>(await c.get('/operations/'+opId)).body;
  t.after(()=>c.stop());
  await c.boot();
  return c;
}
