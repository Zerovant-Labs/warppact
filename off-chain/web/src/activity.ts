import {ContractError,parseJson,schemas,verifyReceipt,resourceBytes,type ActivityPage,type Delivery,type Operation,type Phase,type Receipt} from '@warppact/v1';
import {h,amount,code,field,list,notice} from './ui.js';
import {href} from './routes.js';

export const PHASE_LABEL:Record<Phase,string>={
 requested:'Requested',validated:'Validated',authorized:'Signed, not sent',submitted:'Submitted',
 pending:'Pending confirmation',confirmed:'Confirmed',rejected:'Rejected',failed:'Failed',
 reconciliation_required:'Needs reconciliation',
};
export const DELIVERY_LABEL:Record<Delivery,string>={
 none:'No resource delivery',waiting:'Waiting for delivery',delivered:'Delivered',disputed:'Payment disputed',
};
const PHASE_TONE:Partial<Record<Phase,string>>={confirmed:'ok',rejected:'error',failed:'error',reconciliation_required:'warn',pending:'warn',submitted:'warn',authorized:'warn'};

// Lead canonical wording (PR #67): x402 is incomplete, so every purchase receipt comes from the
// authorized direct ADA fallback. Never shown for a receipt that is not delivered.
export const COMMERCE_STATUS='Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07).';

export function operationItem(op:Operation):HTMLLIElement {
 const receiptLink=op.txId===null?null:h('a',{href:href({name:'activity',id:op.accountId,op:op.opId}),'data-link':true},'View receipt');
 return h('li',{class:'card','data-op':op.opId},
  h('h3',null,'Operation ',code(op.opId)),
  list(
   field('Payment',h('span',{class:`badge ${PHASE_TONE[op.phase]??''}`.trim()},PHASE_LABEL[op.phase])),
   field('Delivery',DELIVERY_LABEL[op.delivery]),
   field('Transaction',op.txId===null?'Not established':code(op.txId)),
   field('Updated',op.updatedAt.replace('T',' ').replace(/(\.\d+)?Z$/,' UTC')),
   op.error?field('Error',`${op.error.code}: ${op.error.message}`):null,
  ),
  receiptLink?h('p',null,receiptLink):null);
}

function resourcePreview(receipt:Receipt):HTMLElement|null {
 if(receipt.resource===null)return null;
 const bytes=resourceBytes(receipt.resource);
 const body=h('div',null,h('p',null,`${receipt.resource.mediaType}, ${bytes.length} bytes, SHA-256 matches the receipt.`));
 if(/^(application\/json|text\/)/.test(receipt.resource.mediaType))body.append(h('pre',{class:'resource'},new TextDecoder().decode(bytes)));
 return body;
}

export async function receiptView(input:Receipt):Promise<HTMLElement> {
 const receipt=await verifyReceipt(input);
 const section=h('section',{'aria-labelledby':'wp-receipt',class:'receipt'});
 section.append(h('h2',{id:'wp-receipt',tabindex:'-1'},'Receipt'));
 if(receipt.delivery==='delivered'&&receipt.resourceId!==null)section.append(notice('info','Direct ADA payment confirmed and resource delivered',COMMERCE_STATUS));
 if(receipt.delivery==='disputed')section.append(notice('warn','Payment disputed','This receipt records a previous chain observation. Check current payment and delivery status in activity before relying on it.'));
 section.append(list(
  field(receipt.delivery==='disputed'?'Historical payment amount':'Amount paid',amount(receipt.amount),'wp-receipt-amount'),
  field('Paid to',code(receipt.payTo)),
  field('Network',receipt.network),
  field('Transaction',code(receipt.txId)),
  field('Output index',receipt.outputIndex),
  field('Spent account state',code(receipt.stateRef)),
  field('Chain point',h('span',null,`slot ${receipt.point.slot}, block `,code(receipt.point.blockHash))),
  field('Depth',`${receipt.depth} blocks`),
  field('Delivery',receipt.delivery==='disputed'&&receipt.resource!==null?'Delivered, payment disputed':DELIVERY_LABEL[receipt.delivery],'wp-receipt-delivery'),
  field('Resource',receipt.resourceId??'None (direct payment)'),
  field('Resource hash',receipt.resourceHash?code(receipt.resourceHash):'None'),
 ));
 const preview=resourcePreview(receipt);
 if(preview)section.append(h('h3',null,'Delivered resource'),preview);
 return section;
}

// Same-origin JSON calls through the console server (src/index.ts). Anything that is not a V1 JSON
// answer (an HTML fallback page, a proxy error, an unknown shape) fails closed as unavailable.
export type Fetch=(input:string,init:RequestInit)=>Promise<Response>;
const MAX_RESPONSE=1<<20;
export async function callService<T>(send:Fetch,path:string,body:unknown,read:(value:unknown)=>T):Promise<T> {
 const unavailable=()=>new ContractError('PROVIDER_UNAVAILABLE','The local service is not reachable');
 let text:string,ok:boolean;
 try{
  const response=await send(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
   ...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
  if(!/^application\/json\b/i.test(response.headers.get('content-type')??''))throw unavailable();
  ok=response.ok;text=await response.text();
 }catch{throw unavailable();}
 if(text.length>MAX_RESPONSE)throw unavailable();
 let envelope;
 try{
  const value=parseJson(text);
  if(ok)return read(value);
  envelope=schemas.error.parse(value);
 }catch{throw unavailable();}
 throw new ContractError(envelope.code,envelope.message,envelope.opId,envelope.retryable);
}

// One-time codes. Each service issues its own; neither is ever stored by the console.
export type PairTarget='owner'|'activity';
export type Pair=(target:PairTarget,code:string)=>Promise<void>;
export function normalizeCode(target:PairTarget,raw:string):string|null {
 const code=raw.replace(/[\s-]/g,'');
 if(target==='owner')return /^[0-9a-f]{64}$/i.test(code)?code.toLowerCase():null;
 return /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/i.test(code)?code.toUpperCase():null;
}

// Read-only activity from the gateway's paired owner routes. It can sign nothing.
export function activityClient(send:Fetch):{pair(code:string):Promise<void>;activity(accountId:string,cursor:string|null):Promise<ActivityPage>;getReceipt(accountId:string,opId:string):Promise<Receipt>} {
 return {
  pair:code=>callService(send,'/gateway/owner/v1/session',{code},value=>{
   if(typeof (value as {accountId?:unknown}|null)?.accountId!=='string')throw new Error('shape');
  }),
  async getReceipt(accountId,opId){
   const receipt=await callService(send,
    `/gateway/owner/v1/receipts/${encodeURIComponent(accountId)}/${encodeURIComponent(opId)}`,undefined,value=>{
     const result=schemas.receipt.parse(value);
     if(result.accountId!==accountId||result.opId!==opId)throw new Error('scope');
     return result;
    });
   return verifyReceipt(receipt);
  },
  activity:(accountId,cursor)=>callService(send,
   `/gateway/owner/v1/activity/${encodeURIComponent(accountId)}${cursor===null?'':`?cursor=${encodeURIComponent(cursor)}`}`,undefined,value=>{
    const page=schemas.activity.parse(value);
    if(page.items.some(op=>op.accountId!==accountId))throw new Error('scope');
    return page;
   }),
 };
}
