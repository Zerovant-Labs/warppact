import {ContractError, parseJson, schemas, type PaymentRequirements} from '@warppact/v1';

export const MAX_REQUIRED_HEADER = 16384;
export const MAX_SUPPORT_BYTES = 65536;
export type RegisteredTerms = {resourceUrl:string; payTo:string; amount:string};
const invalid = ():never => {throw new ContractError('INVALID_INPUT','Unsupported or altered commerce terms');};

export function closedObject(value:unknown, required:string[], optional:string[]=[]):Record<string,unknown> {
  if(value===null || typeof value!=='object' || Array.isArray(value)) return invalid();
  const object=value as Record<string,unknown>;
  if(required.some(key=>!Object.hasOwn(object,key)) || Object.keys(object).some(key=>!required.includes(key)&&!optional.includes(key))) return invalid();
  return object;
}

export function decodeHeader(header:unknown, maxBytes=MAX_REQUIRED_HEADER):unknown {
  if(typeof header!=='string' || header.length===0 || header.length>maxBytes || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(header)) return invalid();
  let binary:string;
  try {binary=atob(header);} catch {return invalid();}
  if(btoa(binary)!==header) return invalid();
  try {return parseJson(new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(binary,c=>c.charCodeAt(0))));} catch {return invalid();}
}

export function encodeHeader(value:unknown):string {
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  return btoa(Array.from(bytes,x=>String.fromCharCode(x)).join(''));
}

export function validateRequirements(value:unknown):PaymentRequirements {
  const requirements=closedObject(value,['scheme','network','asset','amount','payTo','maxTimeoutSeconds','extra']);
  const extra=closedObject(requirements.extra,['assetTransferMethod','confirmationPolicy']);
  closedObject(extra.confirmationPolicy,['l1Confirmations']);
  return schemas.quote.parse({purchaseId:'00000000-0000-4000-8000-000000000000',resourceId:'report-v1',network:'preprod',asset:'lovelace',payTo:requirements.payTo,amount:requirements.amount,expiresAtMs:'0',requirements}).requirements;
}

export async function parsePaymentRequired(header:unknown, registered:RegisteredTerms) {
  const raw=closedObject(decodeHeader(header),['x402Version','resource','accepts'],['error','extensions']);
  const resource=closedObject(raw.resource,['url'],['mimeType','description']);
  if(raw.x402Version!==2 || resource.url!==registered.resourceUrl || resource.mimeType!=='application/json' ||
     resource.description!==undefined&&(typeof resource.description!=='string'||resource.description.length>256) ||
     raw.error!==undefined&&(typeof raw.error!=='string'||raw.error.length>256)) return invalid();
  if(raw.extensions!==undefined) closedObject(raw.extensions,[]);
  if(!Array.isArray(raw.accepts)||raw.accepts.length!==1) return invalid();
  const requirements=validateRequirements(raw.accepts[0]);
  if(requirements.payTo!==registered.payTo||requirements.amount!==registered.amount) return invalid();
  const {PaymentRequiredSchema}=await import('@x402/core/schemas');
  if(!PaymentRequiredSchema.safeParse(raw).success) return invalid();
  return {requirements:structuredClone(requirements),resource:{url:registered.resourceUrl,mimeType:'application/json'}};
}

export function inspectSupport(text:string):{profile:'supported'|'unsupported';scriptPayer:'unknown';fullLedgerValidationHook:'unknown'} {
  if(typeof text!=='string'||new TextEncoder().encode(text).length>MAX_SUPPORT_BYTES) return invalid();
  const response=closedObject(parseJson(text),['kinds'],['extensions','signers']);
  if(!Array.isArray(response.kinds)||response.kinds.length>16) return invalid();
  const supported=response.kinds.some((entry:unknown)=>{
    const kind=closedObject(entry,['x402Version','scheme','network'],['extra']);
    if(kind.x402Version!==2||kind.scheme!=='exact'||kind.network!=='cardano:preprod') return false;
    const extra=closedObject(kind.extra,['assetTransferMethods','areFeesSponsored','l1Confirmations']);
    const policy=closedObject(extra.l1Confirmations,['minimum','maximum']);
    return Array.isArray(extra.assetTransferMethods)&&extra.assetTransferMethods.length<=3&&
      extra.assetTransferMethods.every(x=>['default','masumi','script'].includes(x))&&extra.assetTransferMethods.includes('default')&&
      typeof extra.areFeesSponsored==='boolean'&&Number.isInteger(policy.minimum)&&Number.isInteger(policy.maximum)&&
      Number(policy.minimum)<=1&&Number(policy.maximum)>=1;
  });
  return {profile:supported?'supported':'unsupported',scriptPayer:'unknown',fullLedgerValidationHook:'unknown'};
}
