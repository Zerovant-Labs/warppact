import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {ContractError,HTTP_STATUS,parseJson,resourceBytes,type PaymentRequirements} from '@warppact/v1';
import {closedObject,decodeHeader,encodeHeader} from './profile.js';
import {checkResource} from './delivery.js';
import {inspectProof,type FacilitatorPort} from './facilitator.js';
import type {ReferenceMerchant} from './merchant.js';

export function fixtureEndpoint(value:string):URL {
  let url:URL;try{url=new URL(value);}catch{throw new ContractError('COMMERCE_UNAVAILABLE','Invalid fixture endpoint');}
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.search||url.hash)
    throw new ContractError('COMMERCE_UNAVAILABLE','Only explicit loopback fixture endpoints are enabled');
  return url;
}

export function jsonBytes(bytes:Uint8Array):unknown {
  try{return parseJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{throw new ContractError('INVALID_INPUT','Invalid commerce JSON');}
}

export async function requestBounded(url:string,init:RequestInit={},maxBytes=65536,timeoutMs=10000) {
  try {
    const response=await fetch(url,{...init,redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});
    if(response.status>=300&&response.status<400){await response.body?.cancel();throw new ContractError('COMMERCE_UNAVAILABLE','Commerce redirect refused');}
    const declared=response.headers.get('content-length');
    if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maxBytes)){await response.body?.cancel();throw new ContractError('INVALID_INPUT','Commerce response too large');}
    const reader=response.body?.getReader();if(!reader)throw new ContractError('COMMERCE_UNAVAILABLE','Empty commerce response');
    const parts:Uint8Array[]=[];let size=0;
    try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>maxBytes)throw new ContractError('INVALID_INPUT','Commerce response too large');parts.push(next.value);}}
    catch(error){await reader.cancel().catch(()=>{});throw error;}
    return {status:response.status,headers:response.headers,body:Buffer.concat(parts)};
  } catch(error){if(error instanceof ContractError)throw error;throw new ContractError('COMMERCE_UNAVAILABLE','Commerce transport unavailable');}
}

/** Bounded, closed shape of a facilitator settle response. */
export function readSettlement(input:unknown) {
  const value=closedObject(input,['success','transaction','network'],['payer','errorReason','errorMessage','extra']);
  if(typeof value.success!=='boolean'||typeof value.transaction!=='string'||! /^(?:[0-9a-f]{64})?$/.test(value.transaction)||value.network!=='cardano:preprod')throw new ContractError('INVALID_INPUT','Invalid settlement response');
  for(const key of ['payer','errorReason','errorMessage'])if(value[key]!==undefined&&(typeof value[key]!=='string'||String(value[key]).length>1024))throw new ContractError('INVALID_INPUT','Invalid settlement response');
  if(value.extra!==undefined){const extra=closedObject(value.extra,[],['status','transactionId','confirmations']);
    if(extra.transactionId!==undefined&&extra.transactionId!==value.transaction||extra.status!==undefined&&(typeof extra.status!=='string'||extra.status.length>64)||extra.confirmations!==undefined&&(!Number.isSafeInteger(extra.confirmations)||Number(extra.confirmations)<-1))throw new ContractError('INVALID_INPUT','Invalid settlement evidence');}
  return value as {success:boolean;transaction:string;network:string;errorReason?:string};
}

export function createFacilitatorClient(options:{mode:'fixture';endpoint:string;inspect?:FacilitatorPort['inspect']}):FacilitatorPort {
  if(options.mode!=='fixture')throw new ContractError('COMMERCE_UNAVAILABLE','Hosted facilitator remains gated');
  const endpoint=fixtureEndpoint(options.endpoint);if(endpoint.pathname!=='/')throw new ContractError('COMMERCE_UNAVAILABLE','Invalid facilitator fixture path');
  const call=async(path:string,proof:Parameters<FacilitatorPort['verify']>[0],requirements:PaymentRequirements)=>{
    const body=JSON.stringify({x402Version:2,paymentPayload:proof,paymentRequirements:requirements});
    if(Buffer.byteLength(body)>98304)throw new ContractError('INVALID_INPUT','Payment envelope too large');
    const response=await requestBounded(new URL(path,endpoint).href,{method:'POST',headers:{'Content-Type':'application/json'},body});
    if(response.status!==200)throw new ContractError('COMMERCE_UNAVAILABLE','Facilitator unavailable');
    if(response.headers.get('content-type')?.split(';')[0]!=='application/json')throw new ContractError('INVALID_INPUT','Invalid facilitator response');
    return jsonBytes(response.body);
  };
  return {
    inspect:options.inspect??inspectProof,
    async verify(proof,requirements){
      const value=closedObject(await call('/verify',proof,requirements),['isValid'],['payer','invalidReason','invalidMessage']);
      if(typeof value.isValid!=='boolean'||Object.entries(value).some(([key,v])=>key!=='isValid'&&(typeof v!=='string'||v.length>1024)))throw new ContractError('INVALID_INPUT','Invalid verification response');
      if(value.isValid)return true;
      const reason=value.invalidReason;
      if(typeof reason!=='string'||/(?:unavailable|lookup_failed|verification_error)$/.test(reason)||
        !/^(?:unsupported_scheme|network_mismatch|invalid_exact_cardano_(?:payload|requirements)(?:_[a-z0-9_]+)?)$/.test(reason))
        throw new ContractError('COMMERCE_UNAVAILABLE','Verification evidence unavailable');
      return false;
    },
    async settle(proof,requirements){
      const value=readSettlement(await call('/settle',proof,requirements));
      return {txId:value.transaction||null,state:value.success?'submitted':value.errorReason==='settlement_pending'?'pending':value.errorReason==='exact_cardano_settlement_definitively_rejected'?'denied':'unknown'};
    },
  };
}

export function createMerchantServer(merchant:ReferenceMerchant,options:{mode:'fixture';accessToken:string}) {
  if(options.mode!=='fixture'||typeof options.accessToken!=='string'||options.accessToken.length<32||options.accessToken.length>256||!/^[\x21-\x7e]+$/.test(options.accessToken))throw new ContractError('COMMERCE_UNAVAILABLE','Paired fixture merchant configuration required');
  const expected=Buffer.from('Bearer '+options.accessToken);
  const server=createServer({maxHeaderSize:98304,headersTimeout:5000,requestTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'");res.setHeader('Connection','close');
    const json=(status:number,value:unknown)=>{const body=Buffer.from(JSON.stringify(value));res.writeHead(status,{'Content-Type':'application/json','Content-Length':body.length});res.end(body);};
    try {
      const address=server.address(),host=address&&typeof address!=='string'?`127.0.0.1:${address.port}`:'';
      if(!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'')||req.headers.host!==host||req.headers.origin!==undefined)throw new ContractError('SCOPE_DENIED','Merchant origin refused');
      for(const name of ['authorization','payment-signature','idempotency-key','x-warppact-purchase-id'])if(req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()===name).length>1)throw new ContractError('INVALID_INPUT','Duplicate merchant header');
      const supplied=Buffer.from(typeof req.headers.authorization==='string'?req.headers.authorization:'');
      if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw new ContractError('UNAUTHENTICATED','Merchant authentication required');
      if(req.method!=='GET'||req.headers['transfer-encoding']!==undefined||req.headers['content-length']!==undefined&&req.headers['content-length']!=='0')throw new ContractError('INVALID_INPUT','Unsupported merchant request');
      if(req.url==='/reports/cardano-parameters'){
        const signature=req.headers['payment-signature'];
        if(signature===undefined){
          const key=req.headers['idempotency-key'];if(typeof key!=='string')throw new ContractError('INVALID_INPUT','Intent key required');
          const quote=await merchant.quote('report-v1',key);
          res.setHeader('PAYMENT-REQUIRED',encodeHeader({x402Version:2,resource:{url:`http://${host}/reports/cardano-parameters`,mimeType:'application/json'},accepts:[quote.requirements]}));
          json(402,{quote});return;
        }
        const id=req.headers['x-warppact-purchase-id'];if(typeof id!=='string'||typeof signature!=='string')throw new ContractError('INVALID_INPUT','Purchase proof required');
        const result=await merchant.payProof(id,decodeHeader(signature,65536));
        if(result.state==='delivered'){
          const resource=checkResource(result.resource!,result.resourceHash!),body=resourceBytes(resource);
          res.setHeader('PAYMENT-RESPONSE',encodeHeader({success:true,transaction:result.txId,network:'cardano:preprod'}));res.setHeader('X-WarpPact-Resource-Hash',result.resourceHash!);
          res.writeHead(200,{'Content-Type':resource.mediaType,'Content-Length':body.length});res.end(body);return;
        }
        json(result.state==='denied'?403:202,{result});return;
      }
      const match=/^\/purchases\/([0-9a-f-]{36})$/.exec(req.url??'');
      if(match){json(200,{result:await merchant.lookup(match[1])});return;}
      throw new ContractError('NOT_FOUND','Unknown merchant resource');
    } catch(error){
      const code=error instanceof ContractError?error.code:'COMMERCE_UNAVAILABLE';
      if(!res.headersSent)json(HTTP_STATUS[code],{error:new ContractError(code,'Merchant request refused').toJSON()});else res.destroy();
    }
  });
  return server;
}
