// Typed client for the loopback agent API (planning/05-INTERFACES.md). It holds one scoped
// bearer token, signs nothing, never invents an intent key and never repeats a write by itself.
import {ContractError,HTTP_STATUS,intentDigest,parseJson,schemas,verifyReceipt} from '@warppact/v1';
import type {Account,GatewayPort,Intent,Operation,Permissions,Preview,Receipt} from '@warppact/v1';
import {WarpPactError,sanitized} from './errors.js';

export type ClientOptions={
  /** http://127.0.0.1:<port>; the agent API is loopback only. */
  baseUrl:string;token:string;
  timeoutMs?:number;writeTimeoutMs?:number;
  /** Extra attempts for reads that fail as unavailable or busy, 0 to 5. */
  readRetries?:number;retryDelayMs?:number;
};
export type CallOptions={signal?:AbortSignal};
export type WaitOptions={signal?:AbortSignal;timeoutMs?:number;intervalMs?:number;maxIntervalMs?:number};
export interface WarpPactClient extends GatewayPort {
  getAccount(accountId:string,options?:CallOptions):Promise<Account>;
  getPermissions(accountId:string,options?:CallOptions):Promise<Permissions>;
  preview(accountId:string,intent:Intent,options?:CallOptions):Promise<Preview>;
  requestPayment(accountId:string,intent:Intent,intentKey:string,options?:CallOptions):Promise<Operation>;
  getOperation(accountId:string,opId:string,options?:CallOptions):Promise<Operation>;
  getReceipt(accountId:string,opId:string,options?:CallOptions):Promise<Receipt>;
  /** Polls until the operation settles or the time runs out, then returns what was last seen. */
  waitForOperation(accountId:string,opId:string,options?:WaitOptions):Promise<Operation>;
}

const MAX_RESPONSE=131072;
const ACCOUNT=/^(preprod|devnet):[0-9a-f]{56}\.5750$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TRANSIENT=['PROVIDER_UNAVAILABLE','COMMERCE_UNAVAILABLE','BUSY'];

/** Whether polling has nothing further to learn. A rollback can still reopen a confirmed one. */
export const isSettled=(operation:Operation):boolean=>
  operation.phase==='rejected'||operation.phase==='failed'||(operation.phase==='confirmed'&&operation.delivery!=='waiting');

function bounded(value:number|undefined,fallback:number,min:number,max:number):number {
  const chosen=value??fallback;
  if(!Number.isInteger(chosen)||chosen<min||chosen>max)throw new WarpPactError('INVALID_INPUT');
  return chosen;
}
function matches(value:unknown,pattern:RegExp):string {
  if(typeof value!=='string'||!pattern.test(value))throw new WarpPactError('INVALID_INPUT');
  return value;
}
function endpoint(baseUrl:string):string {
  let url:URL;
  try{url=new URL(baseUrl);}catch{throw new WarpPactError('INVALID_INPUT');}
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)
    throw new WarpPactError('INVALID_INPUT');
  return url.origin;
}
const jittered=(ms:number)=>ms/2+Math.random()*ms/2;
function pause(ms:number,signal?:AbortSignal):Promise<void> {
  return new Promise(resolve=>{
    if(signal?.aborted)return resolve();
    const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();};
    const timer=setTimeout(done,ms);
    signal?.addEventListener('abort',done);
  });
}
/** Reads at most MAX_RESPONSE bytes of UTF-8. */
async function text(response:Response):Promise<string> {
  const reader=response.body?.getReader();
  if(!reader)return '';
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let out='',size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)return out+decoder.decode();
    size+=value.byteLength;
    if(size>MAX_RESPONSE){await reader.cancel();throw new RangeError('oversized');}
    out+=decoder.decode(value,{stream:true});
  }
}

export function createClient(options:ClientOptions):WarpPactClient {
  const origin=endpoint(options.baseUrl);
  // Held only in this closure. Checked here so a bad value can never surface in a header error.
  const token=matches(options.token,/^[\x21-\x7e]{16,512}$/);
  const timeoutMs=bounded(options.timeoutMs,30000,1,600000);
  const writeTimeoutMs=bounded(options.writeTimeoutMs,120000,1,600000);
  const readRetries=bounded(options.readRetries,2,0,5);
  const retryDelayMs=bounded(options.retryDelayMs,250,0,10000);

  type Call={signal?:AbortSignal;body?:unknown;intentKey?:string;opId?:string};

  /** One request, one validated answer. Anything unrecognised after a write is an unknown outcome. */
  async function once<T>(method:'GET'|'POST',path:string,call:Call,accept:(value:unknown)=>T|Promise<T>):Promise<T> {
    const write=call.intentKey!==undefined,opId=call.opId??null,intentKey=call.intentKey??null;
    const lost=()=>new WarpPactError(write?'RECONCILE_REQUIRED':'PROVIDER_UNAVAILABLE',opId,true,intentKey);
    if(call.signal?.aborted)throw new WarpPactError('PROVIDER_UNAVAILABLE',opId,true,intentKey);
    const timeout=AbortSignal.timeout(write?writeTimeoutMs:timeoutMs);
    let status:number,value:unknown;
    try{
      const response=await fetch(origin+path,{
        method,redirect:'error',
        signal:call.signal?AbortSignal.any([call.signal,timeout]):timeout,
        headers:{authorization:`Bearer ${token}`,accept:'application/json',
          ...(call.body===undefined?{}:{'content-type':'application/json'}),
          ...(write?{'idempotency-key':call.intentKey!}:{})},
        ...(call.body===undefined?{}:{body:JSON.stringify(call.body)}),
      });
      status=response.status;
      const raw=await text(response);
      if(raw.includes(token))throw lost();
      value=parseJson(raw);
    }catch(error){
      // A refused connection proves that nothing left this process.
      if((error as {cause?:{code?:unknown}}).cause?.code==='ECONNREFUSED')throw new WarpPactError('PROVIDER_UNAVAILABLE',opId,true,intentKey);
      throw lost();
    }
    if(value!==null&&typeof value==='object'&&Object.hasOwn(value,'code')){
      let envelope;
      try{envelope=schemas.error.parse(value);}catch{throw lost();}
      if(HTTP_STATUS[envelope.code]!==status)throw lost();
      throw new WarpPactError(envelope.code,envelope.opId??opId,envelope.retryable,intentKey);
    }
    if(status!==200&&!(write&&status===202))throw lost();
    try{return await accept(value);}catch{throw lost();}
  }

  async function read<T>(method:'GET'|'POST',path:string,call:Call,accept:(value:unknown)=>T|Promise<T>):Promise<T> {
    for(let attempt=0;;attempt++){
      try{return await once(method,path,call,accept);}
      catch(error){
        if(attempt>=readRetries||call.signal?.aborted||!(error instanceof ContractError)||!error.retryable||!TRANSIENT.includes(error.code))throw error;
        await pause(jittered(retryDelayMs*2**attempt),call.signal);
      }
    }
  }

  const root=(accountId:string)=>`/v1/accounts/${encodeURIComponent(matches(accountId,ACCOUNT))}`;
  const same=(actual:string,expected:string)=>{if(actual!==expected)throw new WarpPactError('INVALID_INPUT');};
  const operation=(value:unknown,accountId:string)=>{
    const parsed=schemas.operation.parse(value);
    same(parsed.accountId,accountId);
    return {...parsed,error:parsed.error&&sanitized(parsed.error)};
  };
  function intentOf(input:Intent):Intent {
    try{return schemas.intent.parse(input);}catch{throw new WarpPactError('INVALID_INPUT');}
  }

  async function getOperation(accountId:string,opId:string,call:CallOptions={}):Promise<Operation> {
    const path=`${root(accountId)}/operations/${matches(opId,UUID)}`;
    return read('GET',path,{signal:call.signal,opId},value=>{
      const parsed=operation(value,accountId);same(parsed.opId,opId);return parsed;
    });
  }

  return {
    async getAccount(accountId,call={}){
      return read('GET',root(accountId),{signal:call.signal},value=>{
        const parsed=schemas.account.parse(value);same(parsed.accountId,accountId);return parsed;
      });
    },
    async getPermissions(accountId,call={}){
      return read('GET',`${root(accountId)}/permissions`,{signal:call.signal},value=>schemas.permissions.parse(value));
    },
    async preview(accountId,input,call={}){
      const intent=intentOf(input),path=`${root(accountId)}/previews`;
      const digest=await intentDigest(accountId,intent);
      return once('POST',path,{signal:call.signal,body:intent},async value=>{
        const parsed=schemas.preview.parse(value);
        same(parsed.accountId,accountId);same(await intentDigest(accountId,parsed.intent),digest);
        return parsed;
      });
    },
    async requestPayment(accountId,input,intentKey,call={}){
      const intent=intentOf(input),path=`${root(accountId)}/operations`;
      matches(intentKey,UUID);
      return once('POST',path,{signal:call.signal,body:intent,intentKey},value=>{
        const parsed=operation(value,accountId);same(parsed.intentKey,intentKey);return parsed;
      });
    },
    getOperation,
    async getReceipt(accountId,opId,call={}){
      const path=`${root(accountId)}/operations/${matches(opId,UUID)}/receipt`;
      return read('GET',path,{signal:call.signal,opId},async value=>{
        const parsed=await verifyReceipt(value);same(parsed.accountId,accountId);same(parsed.opId,opId);return parsed;
      });
    },
    async waitForOperation(accountId,opId,wait={}){
      const total=bounded(wait.timeoutMs,60000,1,600000);
      const ceiling=bounded(wait.maxIntervalMs,5000,1,60000);
      let interval=bounded(wait.intervalMs,500,1,ceiling);
      const deadline=Date.now()+total,timeout=AbortSignal.timeout(total);
      const signal=wait.signal?AbortSignal.any([wait.signal,timeout]):timeout;
      const cancelled=()=>new WarpPactError('PROVIDER_UNAVAILABLE',opId,true);
      let seen:Operation|null=null;
      for(;;){
        let failure:unknown=null;
        try{seen=await getOperation(accountId,opId,{signal});}
        catch(error){
          if(!(error instanceof ContractError)||!error.retryable||!TRANSIENT.includes(error.code))throw error;
          failure=error;
        }
        if(wait.signal?.aborted)throw cancelled();
        if(seen&&isSettled(seen))return seen;
        const remaining=deadline-Date.now();
        if(remaining>0&&!timeout.aborted)await pause(Math.min(jittered(interval),remaining),signal);
        if(wait.signal?.aborted)throw cancelled();
        if(timeout.aborted||Date.now()>=deadline){
          if(seen)return seen;
          throw failure??cancelled();
        }
        interval=Math.min(interval*2,ceiling);
      }
    },
  };
}
