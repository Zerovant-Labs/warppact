import {ContractError,schemas,parseJson,type ActivityPage,type Descriptor,type OwnerActivityPort} from '@warppact/v1';

// Browser client for the gateway's read-only owner routes (05, E04 -> E06). The console
// reaches them on its own origin under /owner/v1 through the loopback launcher, so the
// HttpOnly session cookie is never readable by this code and no agent credential exists here.
export type Pairing={accountId:string;expiresAtMs:string};
export type OwnerSessionClient=OwnerActivityPort&{pair(code:string):Promise<Pairing>};

const MAX_RESPONSE_BYTES=1<<20;
export const PAIRING_CODE=/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/;

/** Same normalization as the gateway: case-insensitive, spaces and hyphens ignored. */
export function normalizePairingCode(raw:string):string|null {
 const code=raw.toUpperCase().replace(/[\s-]/g,'');
 return PAIRING_CODE.test(code)?code:null;
}

type Fetch=(input:string,init:RequestInit)=>Promise<Response>;
const unavailable=()=>new ContractError('PROVIDER_UNAVAILABLE','The owner activity service is not reachable');

export function ownerSessionClient(options:{base?:string;fetch?:Fetch}={}):OwnerSessionClient {
 const base=options.base??'';
 const send:Fetch=options.fetch??((input,init)=>fetch(input,init));

 async function call<T>(path:string,init:RequestInit,read:(value:unknown)=>T):Promise<T> {
  let response:Response;
  try{response=await send(base+path,{...init,credentials:'same-origin',cache:'no-store',redirect:'error'});}
  catch{throw unavailable();}
  const type=response.headers.get('content-type')??'';
  // Anything that is not the gateway's JSON (an HTML fallback page, a proxy error) fails closed.
  if(!/^application\/json\b/i.test(type))throw unavailable();
  const text=await response.text();
  if(text.length>MAX_RESPONSE_BYTES)throw unavailable();
  let value:unknown;
  try{value=parseJson(text);}catch{throw unavailable();}
  if(!response.ok){
   let envelope;
   try{envelope=schemas.error.parse(value);}catch{throw unavailable();}
   throw new ContractError(envelope.code,envelope.message,envelope.opId,envelope.retryable);
  }
  try{return read(value);}catch{throw unavailable();}
 }

 return {
  async pair(code){
   return call('/owner/v1/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})},value=>{
    const v=value as Record<string,unknown>;
    if(!v||typeof v!=='object'||typeof v.accountId!=='string'||typeof v.expiresAtMs!=='string'||!/^\d+$/.test(v.expiresAtMs))throw new Error('shape');
    return {accountId:v.accountId,expiresAtMs:v.expiresAtMs};
   });
  },
  async accounts():Promise<Descriptor[]> {
   return call('/owner/v1/accounts',{method:'GET'},value=>{
    if(!Array.isArray(value))throw new Error('shape');
    return value.map(d=>schemas.descriptor.parse(d));
   });
  },
  async activity(accountId,cursor):Promise<ActivityPage> {
   const query=cursor===null?'':`?cursor=${encodeURIComponent(cursor)}`;
   return call(`/owner/v1/activity/${encodeURIComponent(accountId)}${query}`,{method:'GET'},value=>schemas.activity.parse(value));
  },
 };
}
