import {createHash} from 'node:crypto';
import {ContractError,parseJson,parseQuantity,resourceBytes,schemas,type Observation,type Quote,type Resource,type Point} from '@warppact/v1';
import {closedObject} from './profile.js';

export type ParameterSnapshot={network:'preprod';point:Point;parameters:{maxTxSize:string;minFeeCoefficient:string;minFeeConstant:string;coinsPerUtxoByte:string}};
export const resourceHash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

export function checkResource(value:Resource,hash:string):Resource {
  closedObject(value,['mediaType','bodyBase64']);
  if(value.mediaType!=='application/json'||!/^[0-9a-f]{64}$/.test(hash)) throw new ContractError('INVALID_INPUT','Invalid merchant resource');
  const bytes=resourceBytes(value);
  if(resourceHash(bytes)!==hash) throw new ContractError('INVALID_INPUT','Resource hash mismatch');
  try {parseJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {throw new ContractError('INVALID_INPUT','Invalid JSON resource');}
  return structuredClone(value);
}

export function createParameterReport(value:ParameterSnapshot):{resource:Resource;resourceHash:string} {
  closedObject(value,['network','point','parameters']);
  if(value.network!=='preprod') throw new ContractError('NETWORK_MISMATCH','Merchant requires Preprod parameters');
  const point=schemas.observation.parse({kind:'unknown',point:value.point,depth:'0',success:null,outputs:[]}).point;
  const p=closedObject(value.parameters,['maxTxSize','minFeeCoefficient','minFeeConstant','coinsPerUtxoByte']);
  for(const n of Object.values(p)) if(parseQuantity(n)===0n) throw new ContractError('INVALID_INPUT','Invalid protocol parameter');
  const body=JSON.stringify({version:'cardano-parameters-v1',network:'preprod',point,
    parameters:{maxTxSize:p.maxTxSize,minFeeCoefficient:p.minFeeCoefficient,minFeeConstant:p.minFeeConstant,coinsPerUtxoByte:p.coinsPerUtxoByte}});
  const bytes=new TextEncoder().encode(body);
  const resource={mediaType:'application/json',bodyBase64:Buffer.from(bytes).toString('base64')};
  const hash=resourceHash(bytes);checkResource(resource,hash);return {resource,resourceHash:hash};
}

export function confirmedPayment(quote:Pick<Quote,'payTo'|'amount'>,value:Observation):boolean {
  const observed=schemas.observation.parse(value);
  if(observed.kind!=='included'||observed.success!==true||parseQuantity(observed.depth)<2n) return false;
  const outputs=observed.outputs.filter(output=>output.address===quote.payTo);
  return outputs.length===1&&outputs[0].lovelace===quote.amount&&Object.keys(outputs[0].assets).length===0;
}
