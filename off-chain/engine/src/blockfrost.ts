import {customNetwork,networkConfig,type Action,type Protocol} from '@meshsdk/common';
import type {Utxo} from '@meshsdk/transaction';
import {parseDatumCbor,resolveDataHash,scriptHashToBech32} from '@meshsdk/core-cst';
import {isDeepStrictEqual} from 'node:util';
import {ContractError,addressBytes,parameterData,parseJson,parseQuantity,schemas,
  type Data,type Descriptor,type IndexedOutput,type Network,type Observation,type Point} from '@warppact/v1';
import {decodeDatum} from './codec.js';
import type {ConstructionProvider} from './owner.js';
import type {AccountOutput} from './provider.js';
import type {EraProfile} from './time.js';

export type BlockfrostProfile={network:Network;baseUrl:string;genesisHash:string;checkpoint:{height:string;hash:string};
  genesis:{networkMagic:number;systemStartMs:string;epochLength:number;slotLengthMs:string};era:EraProfile;genesisEndpoint?:boolean};
export type BlockfrostConfig=BlockfrostProfile & {projectId?:string;fetch?:typeof globalThis.fetch};
type RecordValue=Record<string,unknown>;
type Block={hash:string;height:bigint;slot:bigint;epoch:number};
const unavailable=():never=>{throw new ContractError('PROVIDER_UNAVAILABLE','Chain provider data or operation is unavailable');};
const mismatch=():never=>{throw new ContractError('NETWORK_MISMATCH','Provider does not match the configured network profile');};
const stale=():never=>{throw new ContractError('STALE_STATE','Chain inputs changed; refresh the preview');};
const record=(value:unknown):RecordValue=>value!==null && typeof value==='object' && !Array.isArray(value)?value as RecordValue:unavailable();
const hash=(value:unknown):string=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value)?value:unavailable();
function whole(value:unknown):number {return typeof value==='number' && Number.isSafeInteger(value) && value>=0?value:unavailable();}
function quantity(value:unknown):string {if(typeof value!=='string')return unavailable();try{parseQuantity(value);return value;}catch{return unavailable();}}
const point=(block:Block):Point=>({slot:block.slot.toString(),blockHash:block.hash});
const ref=(utxo:Utxo)=>utxo.txHash+'#'+utxo.outputIndex;
function decodeData(input:unknown,depth=0):Data {
  if(depth>16)return unavailable();const item=record(input),keys=Object.keys(item);
  if(keys.length===1 && keys[0]==='int') return {int:quantity(typeof item.int==='bigint'?item.int.toString():typeof item.int==='number' && Number.isSafeInteger(item.int)?String(item.int):item.int)};
  if(keys.length===1 && keys[0]==='bytes' && typeof item.bytes==='string' && /^(?:[0-9a-f]{2}){0,64}$/.test(item.bytes))return {bytes:item.bytes};
  if(keys.length===2 && keys.includes('constructor') && keys.includes('fields') && Array.isArray(item.fields) && item.fields.length<=32) {
    const tag=typeof item.constructor==='bigint'?Number(item.constructor):item.constructor;
    if(typeof tag!=='number' || !Number.isInteger(tag) || tag<0 || tag>6)return unavailable();
    return {constructor:tag,fields:item.fields.map(field=>decodeData(field,depth+1))};
  }
  return unavailable();
}
function inline(input:unknown):string|null {
  if(input===null || input===undefined)return null;
  return typeof input==='string' && input.length<=65536 && /^(?:[0-9a-f]{2})+$/.test(input)?input:unavailable();
}
function utxo(input:unknown,txHash?:string):Utxo {
  const row=record(input),address=row.address;addressBytes(address);
  if(row.reference_script_hash!==null && row.reference_script_hash!==undefined)return unavailable();
  if(!Array.isArray(row.amount) || row.amount.length===0 || row.amount.length>64)return unavailable();
  const value:Record<string,bigint>={};
  for(const raw of row.amount) {
    const asset=record(raw),unit=asset.unit;
    if(typeof unit!=='string' || unit!=='lovelace' && !/^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/.test(unit) || Object.hasOwn(value,unit))return unavailable();
    value[unit]=BigInt(quantity(asset.quantity));
  }
  if(value.lovelace===undefined)return unavailable();
  const datum=inline(row.inline_datum),datumHash=row.data_hash;
  if(datumHash!==null && datumHash!==undefined)hash(datumHash);
  if(datum && datumHash && String(resolveDataHash(datum,'CBOR'))!==datumHash)return unavailable();
  return {txHash:txHash??hash(row.tx_hash),outputIndex:whole(row.output_index),address:address as string,value:{...value,lovelace:value.lovelace},
    ...(datum?{datum:{type:'inline',data:{type:'CBOR',content:datum}} as const}:datumHash?{datum:{type:'hash',hash:datumHash as string} as const}:{})};
}
function indexed(input:Utxo):IndexedOutput {
  const assets:Record<string,string>={};for(const [unit,value] of Object.entries(input.value))if(unit!=='lovelace')assets[unit.slice(0,56)+'.'+unit.slice(56)]=value.toString();
  return {index:String(input.outputIndex),address:input.address,lovelace:input.value.lovelace.toString(),assets,
    datumHash:input.datum?.type==='inline'?String(resolveDataHash(input.datum.data.content,'CBOR')):input.datum?.hash??null};
}
function protocol(input:unknown):{params:Protocol;costModels:number[][]} {
  const p=record(input),n=(key:string)=>{const value=p[key];return typeof value==='string'?whole(Number(quantity(value))):whole(value);};
  const decimal=(key:string)=>typeof p[key]==='number' && Number.isFinite(p[key]) && p[key]>=0?p[key] as number:unavailable();
  const params:Protocol={epoch:n('epoch'),coinsPerUtxoSize:n('coins_per_utxo_size'),collateralPercent:n('collateral_percent'),decentralisation:decimal('decentralisation_param'),
    keyDeposit:n('key_deposit'),poolDeposit:n('pool_deposit'),minPoolCost:quantity(p.min_pool_cost),
    minFeeA:n('min_fee_a'),minFeeB:n('min_fee_b'),maxBlockSize:n('max_block_size'),maxBlockHeaderSize:n('max_block_header_size'),maxTxSize:n('max_tx_size'),
    maxCollateralInputs:n('max_collateral_inputs'),maxValSize:n('max_val_size'),priceMem:decimal('price_mem'),priceStep:decimal('price_step'),
    maxTxExMem:quantity(p.max_tx_ex_mem),maxTxExSteps:quantity(p.max_tx_ex_steps),maxBlockExMem:quantity(p.max_block_ex_mem),maxBlockExSteps:quantity(p.max_block_ex_steps),
    minFeeRefScriptCostPerByte:decimal('min_fee_ref_script_cost_per_byte')};
  if(params.coinsPerUtxoSize===0 || params.maxTxSize===0 || params.maxCollateralInputs===0)return unavailable();
  const models=record(p.cost_models_raw),costModels=['PlutusV1','PlutusV2','PlutusV3'].map(language=>{
    const values=models[language];if(!Array.isArray(values) || values.length===0 || values.length>1000 || values.some(value=>typeof value!=='number' || !Number.isSafeInteger(value)))return unavailable();
    return [...values] as number[];
  });
  return {params,costModels};
}

export function createBlockfrostProvider(config:BlockfrostConfig):ConstructionProvider {
  const profile=structuredClone({network:config.network,baseUrl:config.baseUrl,genesisHash:config.genesisHash,checkpoint:config.checkpoint,genesis:config.genesis,era:config.era,genesisEndpoint:config.genesisEndpoint});
  let base:URL;
  try {base=new URL(profile.baseUrl);}catch{throw new ContractError('INVALID_INPUT','Invalid provider profile');}
  const local=base.protocol==='http:' && ['127.0.0.1','[::1]'].includes(base.hostname);
  if(!['devnet','preprod'].includes(profile.network) || base.username || base.password || base.search || base.hash ||
      profile.network==='preprod' && base.href.replace(/\/$/,'')!=='https://cardano-preprod.blockfrost.io/api/v0' ||
      profile.network==='devnet' && !local || !/^(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(base.pathname) ||
      config.projectId!==undefined && (config.projectId.length>128 || !/^[a-zA-Z0-9_-]+$/.test(config.projectId)) ||
      profile.network==='preprod' && !config.projectId)throw new ContractError('INVALID_INPUT','Invalid provider profile');
  hash(profile.genesisHash);hash(profile.checkpoint.hash);parseQuantity(profile.checkpoint.height);
  const genesis=profile.genesis,era=profile.era;
  const start=parseQuantity(genesis.systemStartMs),slotLength=parseQuantity(genesis.slotLengthMs),zeroTime=parseQuantity(era.zeroTimeMs),zeroSlot=parseQuantity(era.zeroSlot),ttl=parseQuantity(era.ttlSlots);
  if(!Number.isSafeInteger(genesis.networkMagic) || genesis.networkMagic<0 || !Number.isSafeInteger(genesis.epochLength) || genesis.epochLength<=0 ||
      start>BigInt(Number.MAX_SAFE_INTEGER) || zeroTime>BigInt(Number.MAX_SAFE_INTEGER) || zeroSlot>BigInt(Number.MAX_SAFE_INTEGER) || slotLength<=0n || slotLength>120000n ||
      era.slotLengthMs!==genesis.slotLengthMs || ttl<=0n || ttl*slotLength>120000n || profile.network==='preprod' && (genesis.networkMagic!==1 || profile.genesisEndpoint===false)) {
    throw new ContractError('INVALID_INPUT','Invalid network era profile');
  }
  const network=profile.network==='preprod'?networkConfig('preprod'):customNetwork({name:'devnet',networkId:0,magic:genesis.networkMagic,
    systemStart:Number(zeroTime),slotLengthMs:Number(slotLength),epochLength:genesis.epochLength,zeroSlot:Number(zeroSlot)});
  if(profile.network==='preprod' && (String(network.slotConfig.zeroTime)!==era.zeroTimeMs || String(network.slotConfig.zeroSlot)!==era.zeroSlot ||
      String(network.slotConfig.slotLength)!==era.slotLengthMs || network.slotConfig.epochLength!==genesis.epochLength))throw new ContractError('INVALID_INPUT','Preprod era profile does not match the pinned network');
  const fetcher=config.fetch??globalThis.fetch,baseUrl=base.href.replace(/\/$/,''),projectId=config.projectId;
  async function request(path:string,options:{method?:'POST';body?:BodyInit;contentType?:string;optional?:boolean}={}):Promise<unknown|null> {
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
    try {
      const response=await fetcher(baseUrl+path,{method:options.method??'GET',redirect:'error',credentials:'omit',signal:controller.signal,
        headers:{accept:'application/json',...(projectId?{project_id:projectId}:{}),...(options.contentType?{'content-type':options.contentType}:{})},...(options.body===undefined?{}:{body:options.body})});
      if(response.status===404 && options.optional)return null;
      if(!response.ok || !response.body)return unavailable();
      const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
      try {for(;;){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>2*1024*1024){await reader.cancel();return unavailable();}parts.push(next.value);}}
      finally {reader.releaseLock();}
      const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}
      return parseJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    } catch(error) {if(error instanceof ContractError)throw error;return unavailable();}
    finally {clearTimeout(timeout);}
  }
  function block(input:unknown):Block {const row=record(input);return {hash:hash(row.hash),height:BigInt(whole(row.height)),slot:BigInt(whole(row.slot)),epoch:whole(row.epoch)};}
  async function identity():Promise<void> {
    const checkpoint=record(await request('/blocks/'+profile.checkpoint.height));
    if(checkpoint.hash!==profile.checkpoint.hash || String(whole(checkpoint.height))!==profile.checkpoint.height)mismatch();
    if(profile.genesisEndpoint!==false) {
      const actual=record(await request('/genesis'));
      if(whole(actual.network_magic)!==genesis.networkMagic || BigInt(whole(actual.system_start))*1000n!==start ||
          whole(actual.epoch_length)!==genesis.epochLength || BigInt(whole(actual.slot_length))*1000n!==slotLength)mismatch();
    }
  }
  async function begin():Promise<Block> {await identity();const tip=block(await request('/blocks/latest'));if(tip.height<BigInt(profile.checkpoint.height))return mismatch();return tip;}
  async function finish(anchor:Block):Promise<void> {
    const canonical=block(await request('/blocks/'+anchor.height)),latest=block(await request('/blocks/latest'));
    if(canonical.hash!==anchor.hash || latest.height<anchor.height)stale();
  }
  async function canonicalTx(txId:string,anchor:Block,optional=false):Promise<{info:RecordValue;depth:bigint}|null> {
    const raw=await request('/txs/'+txId,{optional});if(raw===null)return null;const info=record(raw);
    if(hash(info.hash)!==txId || typeof info.valid_contract!=='boolean')return unavailable();
    const height=BigInt(whole(info.block_height)),canonical=block(await request('/blocks/'+height));
    if(canonical.hash!==hash(info.block) || canonical.height!==height || canonical.slot!==BigInt(whole(info.slot)) || height>anchor.height)stale();
    return {info,depth:anchor.height-height+1n};
  }
  async function list(address:string,asset?:string):Promise<unknown[]> {
    addressBytes(address);const rows:unknown[]=[],seen=new Set<string>();
    for(let page=1;page<=41;page++) {
      const batch=await request('/addresses/'+encodeURIComponent(address)+'/utxos'+(asset?'/'+asset:'')+'?count=100&page='+page+'&order=asc',{optional:true});
      if(batch===null)return rows;
      if(!Array.isArray(batch) || batch.length>100 || rows.length+batch.length>4096)return unavailable();
      for(const raw of batch) {const item=utxo(raw),id=ref(item);if(item.address!==address || seen.has(id))return unavailable();seen.add(id);rows.push(raw);}
      if(batch.length<100)return rows;
    }
    return unavailable();
  }
  async function txUtxos(txId:string):Promise<RecordValue> {
    const result=record(await request('/txs/'+txId+'/utxos'));
    if(hash(result.hash)!==txId || !Array.isArray(result.inputs) || result.inputs.length>256 || !Array.isArray(result.outputs) || result.outputs.length>256)return unavailable();
    return result;
  }
  async function blocksSince(anchor:Block,slot:bigint):Promise<bigint> {
    const rows=await request('/blocks/'+anchor.hash+'/previous?count=100');
    if(!Array.isArray(rows) || rows.length>100)return unavailable();
    const blocks=rows.map(block).sort((a,b)=>a.height<b.height?-1:a.height>b.height?1:0);
    if(blocks.some((b,i)=>b.height!==anchor.height-BigInt(blocks.length-i)))return unavailable();
    let depth=1n;for(let i=blocks.length-1;i>=0 && blocks[i].slot>=slot;i--)depth++;
    return depth;
  }
  function descriptor(input:Descriptor):Descriptor {
    const d=schemas.descriptor.parse(input);if(!d.accountId.startsWith(profile.network+':') || d.genesisHash!==profile.genesisHash)mismatch();return d;
  }
  const evaluator={async evaluateTx(tx:string):Promise<Omit<Action,'data'>[]> {
    if(!/^(?:[0-9a-f]{2})+$/.test(tx) || tx.length>131072)return unavailable();
    const data=record(await request('/utils/txs/evaluate',{method:'POST',contentType:'application/cbor',body:tx}));
    const evaluation=record(record(data.result).EvaluationResult),entries=Object.entries(evaluation);
    if(entries.length===0 || entries.length>64)return unavailable();
    return entries.map(([key,value])=>{const match=/^(spend|mint):(0|[1-9][0-9]*)$/.exec(key),budget=record(value);
      if(!match)return unavailable();const index=whole(Number(match[2])),mem=whole(budget.memory),steps=whole(budget.steps);
      if(mem===0 || steps===0)return unavailable();return {tag:match[1]==='spend'?'SPEND':'MINT',index,budget:{mem,steps}};
    });
  }};
  return {network:profile.network,genesisHash:profile.genesisHash,
    async health(){try{const anchor=await begin();await finish(anchor);return {ready:true,genesisHash:profile.genesisHash};}catch(error){if(error instanceof ContractError && error.code==='NETWORK_MISMATCH')throw error;return {ready:false,genesisHash:profile.genesisHash};}},
    async context(){const anchor=await begin(),current=protocol(await request('/epochs/latest/parameters'));if(current.params.epoch!==anchor.epoch)stale();await finish(anchor);
      return {point:point(anchor),era:structuredClone(era),environment:{networkName:profile.network,network,params:current.params,costModels:current.costModels,evaluator}};},
    async snapshot(input){const d=descriptor(input),anchor=await begin(),address=String(scriptHashToBech32(d.scriptHash,undefined,0)),rows=await list(address,d.scriptHash+'5750'),outputs:AccountOutput[]=[];
      for(const raw of rows){const row=record(raw),item=utxo(row),tx=await canonicalTx(item.txHash,anchor);if(!tx || tx.info.valid_contract!==true || row.block!==tx.info.block || item.datum?.type!=='inline')return unavailable();
        const data=decodeData(parseDatumCbor(item.datum.data.content));decodeDatum(data);
        outputs.push({stateRef:ref(item),address:item.address,values:Object.entries(item.value).map(([unit,value])=>({unit:unit==='lovelace'?unit:unit.slice(0,56)+'.'+unit.slice(56),quantity:value.toString()})),datum:data,depth:tx.depth.toString()});}
      await finish(anchor);return {point:point(anchor),canonical:true,outputs};},
    async resolve(refs){if(refs.length===0 || refs.length>128 || new Set(refs).size!==refs.length)throw new ContractError('INVALID_INPUT','Input references must be unique and bounded');
      refs.forEach(value=>parameterData('11'.repeat(28),value));const anchor=await begin(),result:Utxo[]=[],addresses=new Map<string,unknown[]>();
      for(const id of refs){const [txId,index]=id.split('#'),transaction=await canonicalTx(txId,anchor,true);if(!transaction)stale();
        const data=await txUtxos(txId),raw=(data.outputs as unknown[]).find(row=>String(whole(record(row).output_index))===index);if(!raw)stale();
        const row=record(raw);if(row.consumed_by_tx!==null && row.consumed_by_tx!==undefined)stale();const item=utxo(row,txId);
        let current=addresses.get(item.address);if(!current){current=await list(item.address);addresses.set(item.address,current);}
        const live=current.map(value=>utxo(value)).find(value=>ref(value)===id);if(!live || !isDeepStrictEqual(item,live))stale();result.push(item);
      }
      await finish(anchor);return result;},
    async verifyCreation(input){const d=descriptor(input),anchor=await begin(),tx=await canonicalTx(d.creationTxId,anchor,true);if(!tx || tx.depth<2n || tx.info.valid_contract!==true || tx.info.asset_mint_or_burn_count!==1)return false;
      const data=await txUtxos(d.creationTxId),inputs=data.inputs as unknown[],outputs=data.outputs as unknown[],marker=d.scriptHash+'5750';
      const seed=inputs.find(raw=>{const row=record(raw);return row.tx_hash+'#'+row.output_index===d.seedRef && row.collateral===false && row.reference!==true;});
      if(!seed)return false;const ownerAddress=addressBytes(record(seed).address);if(![0,2,6].includes(ownerAddress[0]>>>4) || Buffer.from(ownerAddress.slice(1,29)).toString('hex')!==d.ownerKeyHash)return false;
      if(inputs.some(raw=>{const amounts=record(raw).amount;if(!Array.isArray(amounts))return unavailable();return amounts.some(value=>record(value).unit===marker);} ))return false;
      const minted=outputs.map(raw=>utxo(raw,d.creationTxId)).filter(value=>value.value[marker]!==undefined);
      if(minted.length!==1 || minted[0].value[marker]!==1n || Object.keys(minted[0].value).length!==2 || minted[0].address!==String(scriptHashToBech32(d.scriptHash,undefined,0)) || minted[0].datum?.type!=='inline')return false;
      const initial=decodeDatum(decodeData(parseDatumCbor(minted[0].datum.data.content)));
      if(initial.seq!=='0' || initial.ceiling!==null || initial.spent!=='0' || initial.enabled || BigInt(initial.reserve)>minted[0].value.lovelace)return false;
      await finish(anchor);return true;},
    async submit(hex){if(!/^(?:[0-9a-f]{2})+$/.test(hex) || hex.length>131072)throw new ContractError('INVALID_INPUT','Invalid signed transaction');await identity();
      return hash(await request('/tx/submit',{method:'POST',contentType:profile.network==='devnet'?'text/plain':'application/cbor',body:profile.network==='devnet'?hex:new Uint8Array(Buffer.from(hex,'hex'))}));},
    // Observation semantics relied on by E04 reconciliation: point is the current canonical view;
    // depth counts confirmations of the evidence (inclusion, conflicting spend, or blocks at or after
    // the attempt's invalid-hereafter slot while its input stayed unspent); unseen carries the view slot.
    async observe(txId,stateRef,validToSlot){hash(txId);parameterData('11'.repeat(28),stateRef);if(validToSlot!==null)parseQuantity(validToSlot);
      const anchor=await begin(),view=point(anchor),tx=await canonicalTx(txId,anchor,true);
      const evidence=async(kind:Observation['kind'],depth:bigint):Promise<Observation>=>{await finish(anchor);return {kind,point:view,depth:depth.toString(),success:null,outputs:[]};};
      if(tx){const data=await txUtxos(txId),success=tx.info.valid_contract as boolean,outputs=(data.outputs as unknown[]).filter(raw=>record(raw).collateral===(success?false:true)).map(raw=>indexed(utxo(raw,txId))).sort((a,b)=>Number(BigInt(a.index)-BigInt(b.index)));
        if(new Set(outputs.map(out=>out.index)).size!==outputs.length)return unavailable();await finish(anchor);
        return schemas.observation.parse({kind:'included',point:view,depth:tx.depth.toString(),success,outputs}) as Observation;}
      const [source,index]=stateRef.split('#');
      if(!await canonicalTx(source,anchor,true))return evidence('unknown',0n);
      const raw=((await txUtxos(source)).outputs as unknown[]).find(row=>String(whole(record(row).output_index))===index);
      if(!raw)return evidence('unknown',0n);
      const row=record(raw),consumer=row.consumed_by_tx;
      if(consumer!==null && consumer!==undefined) {
        const spender=hash(consumer),conflict=spender===txId?null:await canonicalTx(spender,anchor,true);
        return conflict?evidence('conflicting',conflict.depth):evidence('unknown',0n);
      }
      const input=utxo(row,source);
      if(!(await list(input.address)).some(value=>ref(utxo(value))===stateRef))return evidence('unknown',0n);
      if(validToSlot!==null && anchor.slot>=BigInt(validToSlot))return evidence('expiredUnspent',await blocksSince(anchor,BigInt(validToSlot)));
      let pending=false;try{pending=await request('/mempool/'+txId,{optional:true})!==null;}catch{pending=false;}
      return evidence(pending?'inMempool':'unseen',0n);}
  };
}
