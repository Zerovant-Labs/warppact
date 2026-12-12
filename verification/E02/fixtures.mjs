import {readFileSync,mkdirSync,rmSync,statSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

// Published G1 artifacts (E01-T03, merged 39c71a0). E02 consumes them as published and never
// regenerates them: the digest is pinned here and must also match E01's sidecar and vectors.
export const G1={blueprintPath:'blueprint/warppact-v1.json',vectorsPath:'blueprint/vectors-v1.json',sidecarPath:'blueprint/warppact-v1.sha256',
  sha256:'ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae'};

export function fixtureBlueprint() {
  const bytes=readFileSync(G1.blueprintPath),digest=createHash('sha256').update(bytes).digest('hex');
  const sidecar=readFileSync(G1.sidecarPath,'utf8').trim().split(/\s+/)[0],vectors=g1Vectors();
  if (digest!==G1.sha256 || sidecar!==G1.sha256 || vectors.blueprint.sha256!==G1.sha256 || vectors.blueprint.path!==G1.blueprintPath)
    throw new Error('Published G1 blueprint does not match the pinned digest');
  return bytes.toString('utf8');
}

export function g1Vectors() {return JSON.parse(readFileSync(G1.vectorsPath,'utf8'));}

// Test-only Mesh values come from the narrow packages the engine uses, not @meshsdk/core.
export async function fixtureMesh() {return {...await import('@meshsdk/common'),...await import('@meshsdk/transaction')};}

export async function fixtureEnvironment(clock) {
  const m=await fixtureMesh(),c=await import('@meshsdk/core-cst');
  return {networkName:'devnet',network:m.customNetwork({name:'devnet',networkId:0,magic:42,
    systemStart:Number(clock-100000n),slotLengthMs:1000,epochLength:600}),
    params:{...m.DEFAULT_PROTOCOL_PARAMETERS},
    costModels:[m.DEFAULT_V1_COST_MODEL_LIST,m.DEFAULT_V2_COST_MODEL_LIST,m.DEFAULT_V3_COST_MODEL_LIST],
    evaluator:{acceptsKnownUtxos:true,async evaluateTx(tx){
      return (c.transactionPrototypeFromHex(tx).witness_set.redeemers??[]).map(r=>({tag:r.tag.type,index:Number(r.index),budget:{mem:100000,steps:100000000}}));
    }}};
}

// Test-only Ed25519 owner key generated per run with WebCrypto; never persisted.
export async function fixtureOwnerKey() {
  const {blake2b}=await import('blakejs');
  const pair=await crypto.subtle.generateKey({name:'Ed25519'},false,['sign','verify']);
  const publicKey=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
  const hex=b=>Buffer.from(b).toString('hex');
  return {keyHash:hex(blake2b(publicKey,undefined,28)),publicKey,
    async witnessSet(bodyHex,{key=publicKey,mutate=s=>s,extra=[]}={}) {
      const {Cbor,CborArray,CborBytes,CborMap,CborUInt}=await import('@harmoniclabs/cbor');
      const signature=mutate(new Uint8Array(await crypto.subtle.sign('Ed25519',pair.privateKey,blake2b(Buffer.from(bodyHex,'hex'),undefined,32))));
      const witness=new CborArray([new CborBytes(key),new CborBytes(signature)]);
      return hex(Cbor.encode(new CborMap([{k:new CborUInt(0),v:new CborArray([witness,...extra])}])).toBuffer());
    }};
}

export async function fixtureBuildInputs(e,v,f,owner=f.ownerKeyHash) {
  const blueprint=fixtureBlueprint(),source=await e.createScriptSource({blueprint,blueprintHash:await v.sha256(blueprint),network:'devnet',genesisHash:'cc'.repeat(32)});
  const instance=await source.derive(owner,f.seedRef),environment=await fixtureEnvironment(f.fixtureClock);
  const keyUtxo=(hash,value,keyHash=owner)=>({txHash:hash.repeat(32),outputIndex:0,address:v.enterpriseAddress(keyHash),value:{lovelace:BigInt(value)}});
  const feeInputs=[keyUtxo('44','200000000')],collateralInput=keyUtxo('aa','5000000');
  const account={...structuredClone(f.account),ownerKeyHash:owner,accountId:'devnet:'+instance.scriptHash+'.5750'};
  const state={txHash:'66'.repeat(32),outputIndex:0,address:instance.address,
    value:{lovelace:105000000n,[instance.scriptHash+'5750']:1n},datum:{type:'inline',data:{type:'CBOR',content:v.dataToCbor(v.datumData(f.datum))}}};
  return {instance,environment,feeInputs,collateralInput,account,state,
    validity:{from:'100',until:'130',upperTimeMs:(f.fixtureClock+30000n).toString()},
    changeAddress:v.enterpriseAddress(owner),signerKeyHash:owner,source};
}

// Test-only Blockfrost-compatible chain served through an injected fetch. Everything it returns
// is fabricated local state for adapter tests; it never contacts a network.
export function fakeChain({genesisHash='cc'.repeat(32),systemStartMs=1797163000000n,epochLength=600}={}) {
  const hx=n=>n.toString(16).padStart(64,'0');
  const blocks=[],txs=new Map(),mempool=new Set();let params=null,evaluate=null;const submitted=[];
  const block=(slot)=>{const b={hash:hx(BigInt(blocks.length+1)*7919n),height:blocks.length,slot,epoch:Math.floor(slot/epochLength)};blocks.push(b);return b;};
  block(0);
  const tip=()=>blocks.at(-1);
  // tx: {hash, inputs:[{ref}], outputs:[{address, amount:[{unit,quantity}], inline_datum?, collateral?}], valid?, mint?}
  function addTx(tx,{at=tip()}={}) {
    const record={...tx,block:at.hash,block_height:at.height,slot:at.slot,valid_contract:tx.valid??true,
      outputs:tx.outputs.map((o,i)=>({output_index:i,collateral:false,reference_script_hash:null,data_hash:null,inline_datum:null,consumed_by_tx:null,...o}))};
    for (const input of tx.inputs??[]) {const [h,i]=input.ref.split('#');const out=txs.get(h)?.outputs[Number(i)];if(out && !input.collateral)out.consumed_by_tx=tx.hash;}
    txs.set(tx.hash,record);return record;
  }
  const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
  const view=b=>({hash:b.hash,height:b.height,slot:b.slot,epoch:b.epoch});
  async function fetch(url,init={}) {
    const path=new URL(url).pathname.replace(/^\/api\/v1/,''),query=new URL(url).searchParams;let m;
    if (path==='/blocks/latest') return json(view(tip()));
    if ((m=/^\/blocks\/([0-9a-f]{64})\/previous$/.exec(path))) {const i=blocks.findIndex(b=>b.hash===m[1]);const n=Number(query.get('count')??100);return json(blocks.slice(Math.max(0,i-n),i).map(view));}
    if ((m=/^\/blocks\/([0-9]+)$/.exec(path))) {const b=blocks[Number(m[1])];return b?json(view(b)):json({},404);}
    if (path==='/genesis') return json({network_magic:42,system_start:Number(systemStartMs/1000n),epoch_length:epochLength,slot_length:1});
    if ((m=/^\/txs\/([0-9a-f]{64})$/.exec(path))) {const t=txs.get(m[1]);return t?json({hash:t.hash,block:t.block,block_height:t.block_height,slot:t.slot,valid_contract:t.valid_contract,asset_mint_or_burn_count:t.mint??0}):json({},404);}
    if ((m=/^\/txs\/([0-9a-f]{64})\/utxos$/.exec(path))) {const t=txs.get(m[1]);if(!t)return json({},404);
      return json({hash:t.hash,inputs:(t.inputs??[]).map(i=>{const [h,x]=i.ref.split('#');const src=txs.get(h)?.outputs[Number(x)];return {tx_hash:h,output_index:Number(x),address:src?.address??i.address,amount:src?.amount??i.amount??[],collateral:!!i.collateral,reference:false};}),outputs:t.outputs});}
    if ((m=/^\/addresses\/([^/]+)\/utxos(?:\/([0-9a-f]+))?$/.exec(path))) {
      const address=decodeURIComponent(m[1]),page=Number(query.get('page')??1),rows=[];
      for (const t of txs.values()) for (const o of t.outputs) if (o.address===address && o.consumed_by_tx===null && !o.collateral===(t.valid_contract) && (!m[2] || o.amount.some(a=>a.unit===m[2])))
        rows.push({tx_hash:t.hash,output_index:o.output_index,address,amount:o.amount,block:t.block,data_hash:o.data_hash,inline_datum:o.inline_datum,reference_script_hash:null});
      return page===1&&rows.length?json(rows):json([],404);
    }
    if ((m=/^\/mempool\/([0-9a-f]{64})$/.exec(path))) return mempool.has(m[1])?json({tx:{hash:m[1]}}):json({},404);
    if (path==='/epochs/latest/parameters') return params?json({...params,epoch:tip().epoch}):json({},503);
    if (path==='/utils/txs/evaluate' && init.method==='POST') return evaluate?json(await evaluate(init.body)):json({},503);
    if (path==='/tx/submit' && init.method==='POST') {submitted.push(init.body);return json(hx(BigInt(submitted.length)));}
    return json({},404);
  }
  return {fetch,block,addTx,txs,blocks,mempool,submitted,tip,setParams(p){params=p;},setEvaluate(f){evaluate=f;},
    profile:{network:'devnet',baseUrl:'http://127.0.0.1:8080/api/v1',genesisHash,checkpoint:{height:'0',hash:blocks[0].hash},
      genesis:{networkMagic:42,systemStartMs:systemStartMs.toString(),epochLength,slotLengthMs:'1000'},
      era:{zeroTimeMs:systemStartMs.toString(),zeroSlot:'0',slotLengthMs:'1000',ttlSlots:'30'}}};
}

// Test-only protocol parameters for the fake chain, taken from the Mesh defaults.
export async function fixtureChainParams(chain) {
  const m=await fixtureMesh(),p=m.DEFAULT_PROTOCOL_PARAMETERS;
  chain.setParams({coins_per_utxo_size:String(p.coinsPerUtxoSize),collateral_percent:p.collateralPercent,decentralisation_param:0,key_deposit:String(p.keyDeposit),
    pool_deposit:String(p.poolDeposit),min_pool_cost:p.minPoolCost,min_fee_a:p.minFeeA,min_fee_b:p.minFeeB,max_block_size:p.maxBlockSize,max_block_header_size:p.maxBlockHeaderSize,
    max_tx_size:p.maxTxSize,max_collateral_inputs:p.maxCollateralInputs,max_val_size:String(p.maxValSize),price_mem:p.priceMem,price_step:p.priceStep,max_tx_ex_mem:p.maxTxExMem,
    max_tx_ex_steps:p.maxTxExSteps,max_block_ex_mem:p.maxBlockExMem,max_block_ex_steps:p.maxBlockExSteps,min_fee_ref_script_cost_per_byte:p.minFeeRefScriptCostPerByte,
    cost_models_raw:{PlutusV1:m.DEFAULT_V1_COST_MODEL_LIST,PlutusV2:m.DEFAULT_V2_COST_MODEL_LIST,PlutusV3:m.DEFAULT_V3_COST_MODEL_LIST}});
}

// Phase-2 evaluation of a transaction against the published script with pinned Aiken 1.1.24
// `tx simulate`, resolving inputs from the fake chain's own outputs. No network, no key.
export async function aikenSimulate(chain,txHex,{dir}) {
  const {execFileSync}=await import('node:child_process'),{writeFileSync,mkdtempSync}=await import('node:fs'),{join}=await import('node:path');
  const c=await import('@meshsdk/core-cst'),m=await fixtureMesh(),body=c.deserializeTx(txHex).body();
  const refs=[...body.inputs().values(),...(body.collateral()?.values()??[])].map(i=>i.transactionId()+'#'+Number(i.index()));
  const utxos=refs.map(r=>{const [h,i]=r.split('#'),o=chain.txs.get(h)?.outputs[Number(i)];if(!o)throw new Error('Unresolved fixture input '+r);
    return c.toTxUnspentOutput({input:{txHash:h,outputIndex:Number(i)},output:{address:o.address,amount:o.amount,...(o.inline_datum?{plutusData:o.inline_datum}:{})}});});
  const arr=items=>{if(items.length>=24)throw new Error('Too many fixture inputs');return (0x80+items.length).toString(16)+items.join('');};
  const work=mkdtempSync(join(dir,'sim-')),file=n=>join(work,n);
  writeFileSync(file('tx'),txHex);writeFileSync(file('in'),arr(utxos.map(u=>u.input().toCbor())));writeFileSync(file('out'),arr(utxos.map(u=>u.output().toCbor())));
  const zero=chain.profile.genesis.systemStartMs;
  let units;
  try {units=JSON.parse(execFileSync('aiken',['tx','simulate','--slot-length','1000','--zero-time',zero,'--zero-slot','0',file('tx'),file('in'),file('out')],
    {encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000}));}
  catch (error) {throw new Error('Aiken simulate refused: '+String(error.stdout??'')+String(error.stderr??''));}
  const redeemers=c.transactionPrototypeFromHex(txHex).witness_set.redeemers??[];
  if (units.length!==redeemers.length) throw new Error('Simulator redeemer count differs');
  return redeemers.map((r,i)=>({tag:r.tag.type.toLowerCase(),index:Number(r.index),mem:units[i].mem,steps:units[i].cpu}));
}

// Synthetic payer setup: an account created and granted on a fake chain (Create, then Set),
// plus a delegate operating pool of one 5 ADA fee UTxO and a separate 5 ADA ADA-only collateral
// UTxO. All keys are the shared synthetic hashes; nothing here can sign.
export async function fixturePayer(e,v,f,{dir,delegateKeyHash=f.delegateKeyHash}) {
  const chain=fakeChain(),blueprint=fixtureBlueprint();
  await fixtureChainParams(chain);
  chain.setEvaluate(async body=>({result:{EvaluationResult:Object.fromEntries((await aikenSimulate(chain,String(body),{dir}))
    .map(u=>[u.tag+':'+u.index,{memory:u.mem,steps:u.steps}]))}}));
  const scripts=await e.createScriptSource({blueprint,blueprintHash:G1.sha256,network:'devnet',genesisHash:chain.profile.genesisHash});
  const instance=await scripts.derive(f.ownerKeyHash,f.seedRef),marker=instance.scriptHash+'5750';
  const ada=q=>[{unit:'lovelace',quantity:q}],ownerAddress=v.enterpriseAddress(f.ownerKeyHash),delegateAddress=v.enterpriseAddress(delegateKeyHash);
  const stateValue=[...ada('105000000'),{unit:marker,quantity:'1'}],datumCbor=d=>v.dataToCbor(v.datumData(d));
  chain.block(5);
  chain.addTx({hash:'66'.repeat(32),mint:1,inputs:[{ref:f.seedRef,address:ownerAddress,amount:ada('110000000')}],
    outputs:[{address:instance.address,amount:stateValue,inline_datum:datumCbor(f.initialDatum)}]});
  chain.block(6);
  chain.addTx({hash:'67'.repeat(32),inputs:[{ref:'66'.repeat(32)+'#0'}],outputs:[{address:instance.address,amount:stateValue,inline_datum:datumCbor({...f.datum,delegate:delegateKeyHash})}]});
  chain.addTx({hash:'d0'.repeat(32),outputs:[{address:delegateAddress,amount:ada('5000000')},{address:delegateAddress,amount:ada('5000000')},
    {address:delegateAddress,amount:[...ada('2000000'),{unit:'77'.repeat(28)+'01',quantity:'9'}]},{address:ownerAddress,amount:ada('5000000')},
    {address:delegateAddress,amount:ada('1000000')}]});
  for (let slot=7;slot<=12;slot++) chain.block(slot);
  const clock=()=>BigInt(chain.profile.genesis.systemStartMs)+BigInt(chain.tip().slot)*1000n;
  const descriptor={accountId:'devnet:'+instance.scriptHash+'.5750',ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,scriptHash:instance.scriptHash,
    blueprintHash:G1.sha256,creationTxId:'66'.repeat(32),genesisHash:chain.profile.genesisHash};
  const provider=e.createBlockfrostProvider({...chain.profile,fetch:chain.fetch});
  const pool={feeRefs:['d0'.repeat(32)+'#0'],collateralRef:'d0'.repeat(32)+'#1'};
  const runtime=(overrides={})=>e.createEngineRuntime({ownerKeyHash:f.ownerKeyHash,provider,scripts,clock,descriptors:[descriptor],
    signer:null,delegateFunds:pool,...overrides});
  return {chain,instance,descriptor,provider,scripts,clock,pool,runtime,delegateAddress,ownerAddress,
    tokenRef:'d0'.repeat(32)+'#2',ownerRef:'d0'.repeat(32)+'#3',extraRef:'d0'.repeat(32)+'#4',stateRef:'67'.repeat(32)+'#0'};
}

// Decodes an unsigned Pay draft using only the draft itself, i.e. what an isolated signer sees
// (no provider, no resolved inputs). The E02-P signer backend must check the same facts.
export async function payDraftFacts(draft) {
  const c=await import('@meshsdk/core-cst'),{blake2b}=await import('blakejs');
  const tx=c.deserializeTx(draft.unsignedTxCborHex),body=tx.body(),proto=c.transactionPrototypeFromHex(draft.unsignedTxCborHex);
  const ref=i=>i.transactionId()+'#'+Number(i.index()),present=o=>Object.entries(o).filter(([,x])=>x!==undefined&&x!==null).map(([k])=>k).sort();
  const value=v=>{const assets={};for (const [unit,qty] of v.multiasset()?.entries()??[]) assets[unit]=qty.toString();return {coin:v.coin().toString(),assets};};
  const out=o=>({address:o.address().toBech32(),...value(o.amount()),datumHash:!!o.datum()?.asDataHash?.(),inlineDatum:o.datum()?.asInlineData()?.toCbor()??null,script:!!o.scriptRef()});
  const witness=tx.witnessSet(),ret=body.collateralReturn();
  return {
    bodyHash:Buffer.from(blake2b(Buffer.from(draft.bodyCborHex,'hex'),undefined,32)).toString('hex'),txId:tx.getId().toString(),
    bodyEmbedded:draft.unsignedTxCborHex.includes(draft.bodyCborHex),isValid:tx.isValid(),bodyKeys:present(proto.body),witnessKeys:present(proto.witness_set),
    networkId:body.networkId()??null,inputs:body.inputs().values().map(ref),collateral:body.collateral()?.values().map(ref)??[],
    collateralReturn:ret?out(ret):null,totalCollateral:body.totalCollateral()?.toString()??null,fee:body.fee().toString(),
    validFrom:body.validityStartInterval()?.toString()??null,ttl:body.ttl()?.toString()??null,
    requiredSigners:body.requiredSigners()?.values().map(s=>s.value().toString())??[],outputs:body.outputs().map(out),
    scriptHashes:(witness.plutusV3Scripts()?.values()??[]).map(s=>s.hash().toString()),vkeyWitnesses:witness.vkeys()?.size()??0,
    redeemers:(witness.redeemers()?.values()??[]).map(r=>({tag:Number(r.tag()),index:Number(r.index()),data:r.data().toCbor()}))};
}

// Shared engine build for every E02 test file. `node --test` runs files in parallel processes and each used to
// run tsc/esbuild into the same dist, so one file could import while another rewrote it. Build once per runner
// under an exclusive lock; other files wait, then import. A failed build fails every waiting file.

const buildRoot=resolve(import.meta.dirname,'../..');
const steps=[['node_modules/typescript/bin/tsc','-p','shared/v1'],['node_modules/typescript/bin/tsc','-p','off-chain/engine'],
  ['node_modules/typescript/bin/tsc','-p','off-chain/gateway'], // E02-P and the A6 launcher use E04's signer worker
  ['node_modules/esbuild/bin/esbuild','off-chain/engine/src/browser.ts','--bundle','--platform=browser','--format=esm','--outfile=off-chain/engine/dist/browser.bundle.js','--log-level=warning']];
const staleMs=180000,waitMs=240000;

function buildEngine() {
  for(const args of steps){
    const result=spawnSync(process.execPath,args,{cwd:buildRoot,encoding:'utf8'});
    if(result.status!==0)throw new Error('E02 shared build failed: '+args.slice(0,3).join(' ')+'\n'+result.stdout+result.stderr);
  }
}

export async function buildOnce() {
  // Inside `node --test` the runner is our parent, so its pid names the run. Alone, always build.
  const run=process.env.NODE_TEST_CONTEXT?String(process.ppid):null;
  if(run===null){buildEngine();return;}
  const base=join(tmpdir(),'warppact-e02-build-'+createHash('sha256').update(buildRoot).digest('hex').slice(0,12)+'-'+run);
  const lock=base+'.lock',done=base+'.done',failed=base+'.failed';
  const deadline=Date.now()+waitMs;
  for(;;){
    if(existsSync(failed))throw new Error('E02 shared build failed in another test file:\n'+readFileSync(failed,'utf8'));
    if(existsSync(done))return;
    try {
      mkdirSync(lock);
      try {buildEngine();writeFileSync(done,'ok');}
      catch(error) {writeFileSync(failed,String(error.message??error));throw error;}
      finally {rmSync(lock,{recursive:true,force:true});}
      return;
    } catch(error) {
      if(error.code!=='EEXIST')throw error;
    }
    try {if(Date.now()-statSync(lock).mtimeMs>staleMs)rmSync(lock,{recursive:true,force:true});} catch {/* lock just released */}
    if(Date.now()>deadline)throw new Error('E02 shared build: timed out waiting for the build lock');
    await sleep(100);
  }
}
