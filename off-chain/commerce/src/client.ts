import {Buffer} from 'node:buffer';
import {ContractError, schemas, type WalletPort, type Quote, type SignedAttempt, type Intent,type CommercePort,type MerchantResult} from '@warppact/v1';
import {validateQuote, immutableQuote} from './quote.js';
import {validateRequirements,parsePaymentRequired,closedObject,decodeHeader,encodeHeader} from './profile.js';
import {fixtureEndpoint,jsonBytes,requestBounded} from './http.js';
import {checkResource} from './delivery.js';

export type Clock = ()=>bigint;
export const systemClock:Clock = ()=>BigInt(Date.now());

export async function buildPaymentPayload(value:Quote, signed:SignedAttempt, clock:Clock=systemClock) {
  const quote=immutableQuote(validateQuote(value,clock()));
  validateRequirements(quote.requirements);
  const attempt=structuredClone(schemas.signedAttempt.parse(signed));
  const {ExactCardanoScheme}=await import('@x402/cardano/exact/client');
  validateQuote(quote,clock());
  const scheme=new ExactCardanoScheme({
    getAddress:()=>'',
    buildAndSignPaymentTransaction:()=>({transaction:Buffer.from(attempt.signedCborHex,'hex').toString('base64'),nonce:attempt.inputRef}),
  });
  const result=await scheme.createPaymentPayload(2,quote.requirements);
  return {x402Version:2 as const,accepted:structuredClone(quote.requirements),payload:result.payload};
}

export async function preparePurchase(wallet:WalletPort, accountId:string, value:Intent, terms:Quote, clock:Clock=systemClock) {
  const intent=schemas.intent.parse(value);
  if(intent.kind!=='x402') throw new ContractError('INVALID_INPUT','Commerce requires a registered resource intent');
  const quote=immutableQuote(validateQuote(terms,clock()));
  if(BigInt(quote.amount)>BigInt(intent.maxAmount)) throw new ContractError('POLICY_DENIED','Merchant price exceeds intent maximum');
  const preview=schemas.preview.parse(await wallet.preview(accountId,intent,quote));
  if(preview.accountId!==accountId||preview.amount!==quote.amount||preview.payTo!==quote.payTo||preview.asset!==quote.asset||
     preview.intent.kind!=='x402'||preview.intent.resourceId!==intent.resourceId||preview.intent.maxAmount!==intent.maxAmount||
     BigInt(preview.expiresAtMs)<=clock()||BigInt(preview.expiresAtMs)>BigInt(quote.expiresAtMs))
    throw new ContractError('POLICY_DENIED','Wallet preview differs from registered quote');
  const draft=schemas.draft.parse(await wallet.buildPay(preview,preview.stateRef));
  if(draft.inputRef!==preview.stateRef) throw new ContractError('STALE_STATE','Wallet draft input differs from preview');
  validateQuote(quote,clock());
  const attempt=schemas.signedAttempt.parse(await wallet.authorizePay(draft,preview));
  if(attempt.inputRef!==draft.inputRef||attempt.validToSlot!==draft.validToSlot) throw new ContractError('SIGN_DENIED','Signed attempt differs from wallet draft');
  const payload=await buildPaymentPayload(quote,attempt,clock);
  return {preview,attempt,payload};
}

export function createCommerceClient(options:{mode:'fixture';resourceUrl:string;accessToken:string;payTo:string;amount:string;clock?:Clock}):CommercePort {
  if(options.mode!=='fixture')throw new ContractError('COMMERCE_UNAVAILABLE','Live commerce remains gated');
  const endpoint=fixtureEndpoint(options.resourceUrl),clock=options.clock??systemClock;
  if(endpoint.pathname!=='/reports/cardano-parameters'||typeof options.accessToken!=='string'||options.accessToken.length<32||options.accessToken.length>256||!/^[\x21-\x7e]+$/.test(options.accessToken))throw new ContractError('COMMERCE_UNAVAILABLE','Invalid merchant fixture configuration');
  const headers={Authorization:'Bearer '+options.accessToken};
  const checked=(value:unknown,id:string)=>{
    const result=schemas.merchantResult.parse(value);if(result.purchaseId!==id)throw new ContractError('INVALID_INPUT','Merchant purchase differs');
    if(result.state==='delivered')checkResource(result.resource!,result.resourceHash!);return result;
  };
  const unknown=(id:string,txId:string|null):MerchantResult=>({purchaseId:id,txId,state:'unknown',resourceHash:null,resource:null});
  const lookup:CommercePort['lookup']=async(id)=>{
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))throw new ContractError('INVALID_INPUT','Invalid purchase identifier');
    try{
      const response=await requestBounded(new URL('/purchases/'+id,endpoint).href,{headers});
      if(response.status!==200)throw new ContractError('COMMERCE_UNAVAILABLE','Merchant lookup unavailable');
      return checked(closedObject(jsonBytes(response.body),['result']).result,id);
    }catch{return unknown(id,null);}
  };
  return {
    async quote(resourceId,key){
      if(resourceId!=='report-v1'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key))throw new ContractError('INVALID_INPUT','Invalid merchant intent');
      const response=await requestBounded(endpoint.href,{headers:{...headers,'Idempotency-Key':key}});
      if(response.status!==402)throw new ContractError('COMMERCE_UNAVAILABLE','Merchant quote unavailable');
      const parsed=await parsePaymentRequired(response.headers.get('PAYMENT-REQUIRED'),options);
      const terms=immutableQuote(validateQuote(closedObject(jsonBytes(response.body),['quote']).quote,clock()));
      if(terms.payTo!==parsed.requirements.payTo||terms.amount!==parsed.requirements.amount)throw new ContractError('INVALID_INPUT','Contradictory merchant quote');
      return terms;
    },
    lookup,
    async pay(value,signed){
      const quote=immutableQuote(schemas.quote.parse(value)),attempt=schemas.signedAttempt.parse(signed);
      if(quote.amount!==options.amount||quote.payTo!==options.payTo)throw new ContractError('POLICY_DENIED','Unregistered merchant terms');
      if(BigInt(quote.expiresAtMs)<=clock()){
        const prior=await lookup(quote.purchaseId);
        if(prior.txId!==null&&prior.txId!==attempt.txId)throw new ContractError('IDEMPOTENCY_CONFLICT','Merchant transaction differs');
        if(prior.state==='awaiting')throw new ContractError('POLICY_DENIED','Merchant quote expired');
        return {...prior,txId:prior.txId??attempt.txId};
      }
      const payload=await buildPaymentPayload(quote,attempt,clock);
      try{
        const response=await requestBounded(endpoint.href,{headers:{...headers,'PAYMENT-SIGNATURE':encodeHeader(payload),'X-WarpPact-Purchase-Id':quote.purchaseId}});
        if(response.status===200){
          const settled=closedObject(decodeHeader(response.headers.get('PAYMENT-RESPONSE')),['success','transaction','network']);
          if(settled.success!==true||settled.transaction!==attempt.txId||settled.network!=='cardano:preprod')throw new ContractError('INVALID_INPUT','Settlement identity differs');
          const resourceHash=response.headers.get('X-WarpPact-Resource-Hash')??'',resource={mediaType:response.headers.get('content-type')??'',bodyBase64:response.body.toString('base64')};
          checkResource(resource,resourceHash);return checked({purchaseId:quote.purchaseId,txId:attempt.txId,state:'delivered',resourceHash,resource},quote.purchaseId);
        }
        if(response.status!==202&&response.status!==403)throw new ContractError('COMMERCE_UNAVAILABLE','Merchant payment outcome unknown');
        const result=checked(closedObject(jsonBytes(response.body),['result']).result,quote.purchaseId);
        if(result.txId!==attempt.txId||result.state==='delivered')throw new ContractError('INVALID_INPUT','Payment identity differs');return result;
      }catch{return unknown(quote.purchaseId,attempt.txId);}
    },
  };
}
