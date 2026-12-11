import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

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
