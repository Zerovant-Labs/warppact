import {ContractError,HTTP_STATUS,MAX_QUANTITY,parseQuantity,type ErrorCode,type Quantity} from '@warppact/v1';

type Child=Node|string|null|undefined|false;
type Attrs=Record<string,string|boolean|undefined>;

// Builds DOM nodes. Strings are appended as text nodes, never parsed as HTML.
export function h<K extends keyof HTMLElementTagNameMap>(tag:K,attrs?:Attrs|null,...children:Child[]):HTMLElementTagNameMap[K] {
 const node=document.createElement(tag);
 for(const [key,value] of Object.entries(attrs??{})){
  if(value===undefined||value===false)continue;
  node.setAttribute(key,value===true?'':value);
 }
 for(const child of children)if(child!==null&&child!==undefined&&child!==false)node.append(child);
 return node;
}

const LOVELACE_PER_ADA=1000000n;

export function formatAda(lovelace:Quantity):string {
 const n=parseQuantity(lovelace);
 return `${n/LOVELACE_PER_ADA}.${(n%LOVELACE_PER_ADA).toString().padStart(6,'0')} ADA`;
}

// User input in ADA with at most six fractional digits; returns exact lovelace.
export function parseAdaInput(text:string):Quantity {
 const match=/^(0|[1-9][0-9]*)(?:\.([0-9]{1,6}))?$/.exec(text.trim());
 if(!match)throw new ContractError('INVALID_INPUT','Enter an ADA amount with at most six decimal places');
 const value=BigInt(match[1])*LOVELACE_PER_ADA+BigInt((match[2]??'').padEnd(6,'0'));
 if(value>MAX_QUANTITY)throw new ContractError('INVALID_INPUT','Amount exceeds the V1 bound');
 return value.toString();
}

export function amount(lovelace:Quantity):HTMLSpanElement {
 return h('span',{class:'amount'},h('data',{value:lovelace},formatAda(lovelace)),' ',h('span',{class:'lovelace'},`${lovelace} lovelace`));
}

export function formatUtc(ms:Quantity):string {
 const value=Number(parseQuantity(ms));
 return new Date(value).toISOString().replace('T',' ').replace(/\.\d{3}Z$/,' UTC');
}

export function code(text:string):HTMLElement {return h('code',{class:'hash'},text);}

// One dt/dd pair, grouped in a div as HTML allows inside dl.
export function field(label:string,value:Child,id?:string):HTMLDivElement {
 return h('div',{class:'row'},h('dt',null,label),h('dd',id?{id}:null,value));
}

export function list(...entries:(Node|null)[]):HTMLDListElement {
 const dl=h('dl',{class:'fields'});
 for(const entry of entries)if(entry)dl.append(entry);
 return dl;
}

// Same as list, laid out as tiles for headline figures.
export function stats(...entries:(Node|null)[]):HTMLDListElement {
 const dl=list(...entries);dl.classList.add('stats');
 return dl;
}

export type IconName='accounts'|'plus'|'agent'|'menu'|'close'|'wallet';
const ICONS:Record<IconName,string>={
 accounts:'M4 7h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Zm0 0V6a2 2 0 0 1 2-2h10M15 13h2',
 plus:'M12 5v14M5 12h14',
 agent:'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4',
 menu:'M4 7h16M4 12h16M4 17h16',
 close:'M6 6l12 12M18 6 6 18',
 wallet:'M3 8h15a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Zm0 0 12-4v4M16 13h1',
};
// Decorative inline SVG; the accessible name always comes from visible text next to it.
export function icon(name:IconName):SVGSVGElement {
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg');
 for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:'20',height:'20',fill:'none',stroke:'currentColor','stroke-width':'1.75','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false',class:'icon'}))svg.setAttribute(k,v);
 const path=document.createElementNS(ns,'path');path.setAttribute('d',ICONS[name]);svg.append(path);
 return svg;
}

export type Tone='info'|'warn'|'error'|'ok';
export function notice(tone:Tone,title:string,body:string,...extra:Child[]):HTMLDivElement {
 return h('div',{class:`notice ${tone}`,role:tone==='error'?'alert':undefined},h('p',{class:'notice-title'},title),h('p',null,body),...extra);
}

const MESSAGES:Partial<Record<ErrorCode,[string,string]>>={
 PROVIDER_UNAVAILABLE:['Chain provider unavailable','No balance or policy is shown until a verified provider responds.'],
 UNAUTHENTICATED:['Owner session not paired','Pair this browser with the local owner service using the code from the operator console.'],
 SCOPE_DENIED:['Access denied','This owner session is not allowed to read that account.'],
 NOT_FOUND:['Not found','It is not registered for this owner session, or the chain has no current output for it. A closed account reads this way.'],
 NETWORK_MISMATCH:['Network mismatch','The wallet, provider and deployment manifest must all be on the same network.'],
 NOT_CONFIRMED:['Not confirmed yet','This is available after inclusion plus one newer block.'],
 COMMERCE_UNAVAILABLE:['Merchant unavailable','The merchant service did not respond.'],
 INVALID_INPUT:['Request refused','The request or its transaction preview did not pass validation. Nothing was signed.'],
 COST_LIMIT:['Wallet funds do not fit','Owner actions need one separate ADA-only collateral input and plain ADA for the fee, within the cost limit. Nothing was signed.'],
 SIGN_DENIED:['Signature not accepted','The wallet signature does not match this transaction and owner key. Nothing was submitted.'],
 BUSY:['Busy','The service is limiting requests. Wait a minute, then try again.'],
 STALE_STATE:['State changed','The account changed on chain. Reload and review again.'],
};

export function errorCode(error:unknown):ErrorCode|null {
 const value=(error as {code?:unknown})?.code;
 return typeof value==='string'&&Object.hasOwn(HTTP_STATUS,value)?value as ErrorCode:null;
}

export function errorPanel(error:unknown,retry?:()=>void):HTMLDivElement {
 const known=errorCode(error);
 const [title,body]=(known&&MESSAGES[known])??['Request failed','The service returned an unexpected response. Nothing was changed.'];
 const panel=notice('error',title,body,h('p',{class:'error-code'},`Code: ${known??'UNKNOWN'}`));
 if(retry){const button=h('button',{type:'button',class:'secondary'},'Try again');button.addEventListener('click',retry);panel.append(button);}
 return panel;
}

export type Input={wrap:HTMLDivElement;input:HTMLInputElement;fail(message:string|null):boolean};
// Labelled input with a hint and an error line wired through aria-describedby.
export function input(id:string,label:string,hint:string,attrs:Attrs={}):Input {
 const control=h('input',{id,name:id,type:'text',autocomplete:'off',spellcheck:'false','aria-describedby':`${id}-hint`,...attrs});
 const error=h('p',{id:`${id}-error`,class:'field-error'});
 error.hidden=true;
 const wrap=h('div',{class:'form-field'},h('label',{for:id},label),h('p',{id:`${id}-hint`,class:'hint'},hint),control,error);
 return {wrap,input:control,fail(message){
  error.hidden=!message;error.textContent=message??'';
  if(message){control.setAttribute('aria-invalid','true');control.setAttribute('aria-describedby',`${id}-hint ${id}-error`);}
  else{control.removeAttribute('aria-invalid');control.setAttribute('aria-describedby',`${id}-hint`);}
  return !message;
 }};
}

// Reads an ADA field into exact lovelace, or records the field error and returns null.
export function adaValue(field:Input,check:(lovelace:bigint)=>string|null):Quantity|null {
 let value:Quantity;
 try{value=parseAdaInput(field.input.value);}catch(error){field.fail((error as Error).message);return null;}
 return field.fail(check(BigInt(value)))?value:null;
}

export function loading(label:string):HTMLParagraphElement {
 return h('p',{class:'loading','aria-busy':'true'},label);
}

export function announce(text:string):void {
 const region=document.getElementById('wp-status');
 if(!region)return;
 region.textContent='';
 setTimeout(()=>{region.textContent=text;},30);
}

const METER_SCALE=10000n;
/** Accessible proportion meter using BigInt-scaled integer values (CSP style-src 'self' safe). */
export function progressMeter(label:string,summary:string,numerator:Quantity,denominator:Quantity,id?:string):HTMLDivElement {
 const num=parseQuantity(numerator),den=parseQuantity(denominator);
 const scaled=den>0n?Number(((num>den?den:num)*METER_SCALE)/den):0;
 const bar=h('progress',{class:'budget-meter',id,max:String(Number(METER_SCALE)),value:String(scaled),'aria-label':`${label}: ${summary}`});
 return h('div',{class:'meter-block'},
  h('div',{class:'meter-head'},h('span',{class:'meter-title'},label),h('span',{class:'meter-value'},summary)),
  bar);
}
