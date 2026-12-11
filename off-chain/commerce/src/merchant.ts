import {randomUUID} from 'node:crypto';
import {ContractError,schemas,type CommercePort,type MerchantResult,type Quote,type WalletPort,type SignedAttempt} from '@warppact/v1';
import {createQuote,immutableQuote,validateQuote,type MerchantTerms} from './quote.js';
import {createParameterReport,confirmedPayment,type ParameterSnapshot} from './delivery.js';
import {normalizeProof,type FacilitatorPort,type PaymentProof} from './facilitator.js';
import type {MerchantStore,StoredPurchase} from './store.js';
import {systemClock,type Clock} from './client.js';

export type MerchantOptions=MerchantTerms&{mode:'fixture';resourceUrl:string;store:MerchantStore;wallet:WalletPort;facilitator:FacilitatorPort;snapshot:()=>Promise<ParameterSnapshot>;clock?:Clock};
export type ReferenceMerchant={quote:CommercePort['quote'];lookup:CommercePort['lookup'];payProof(purchaseId:string,proof:unknown):Promise<MerchantResult>};

export function createReferenceMerchant(options:MerchantOptions):ReferenceMerchant {
  if(options.mode!=='fixture')throw new ContractError('COMMERCE_UNAVAILABLE','Live commerce remains gated');
  const clock=options.clock??systemClock,store=options.store;
  createQuote(randomUUID(),options,clock());
  const inflight=new Map<string,Promise<MerchantResult>>();
  const required=(id:string)=>{const row=store.get(id);if(!row)throw new ContractError('NOT_FOUND','Unknown merchant purchase');return row;};
  const result=(row:StoredPurchase):MerchantResult=>schemas.merchantResult.parse({purchaseId:row.quote.purchaseId,txId:row.attempt?.txId??null,state:row.state,
    resourceHash:row.state==='delivered'?row.resourceHash:null,resource:row.state==='delivered'?row.resource:null});
  const state=(id:string,value:MerchantResult['state'])=>{store.record(id,value);return result(required(id));};
  async function lookup(id:string):Promise<MerchantResult> {
    const row=required(id);
    if(!row.attempt||!row.verified||!row.settlementStarted||row.state==='denied')return result(row);
    try {
      const observed=schemas.observation.parse(await options.wallet.observe(row.attempt.txId,row.attempt.inputRef));
      const next=confirmedPayment(row.quote,observed)?'delivered':observed.kind==='included'&&BigInt(observed.depth)>=2n?'denied':
        observed.kind==='included'||observed.kind==='inMempool'?'pending':'unknown';
      store.record(id,next,observed);return result(required(id));
    } catch {return state(id,'unknown');}
  }
  async function execute(id:string,proof:PaymentProof):Promise<MerchantResult> {
    let row=required(id);
    if(row.state==='denied')return result(row);
    if(row.settlementStarted)return lookup(id);
    validateQuote(row.quote,clock());
    if(!row.verified){
      let valid:boolean;
      try{valid=await options.facilitator.verify(structuredClone(proof),structuredClone(row.quote.requirements));}
      catch{return state(id,'unknown');}
      if(valid!==true)return state(id,'denied');
      store.markVerified(id);row=required(id);
    }
    try{validateQuote(row.quote,clock());}catch{return state(id,'denied');}
    store.startSettlement(id);
    try {
      const settled=await options.facilitator.settle(structuredClone(proof),structuredClone(row.quote.requirements));
      if(settled.txId!==row.attempt!.txId)return state(id,'unknown');
      if(settled.state==='denied')return state(id,'denied');
      if(settled.state!=='submitted'&&settled.state!=='pending')return state(id,'unknown');
    } catch{return state(id,'unknown');}
    return lookup(id);
  }
  return {
    async quote(resourceId,intentKey){
      if(resourceId!=='report-v1')throw new ContractError('INVALID_INPUT','Unregistered resource');
      const prior=store.byIntent(intentKey);if(prior)return immutableQuote(prior.quote);
      const report=createParameterReport(await options.snapshot());
      const quote=createQuote(randomUUID(),options,clock());
      return immutableQuote(store.issue(intentKey,quote,report.resource).quote);
    },
    lookup,
    async payProof(id,value){
      const row=required(id),proof=await normalizeProof(value,row.quote,options.resourceUrl);
      if(!row.attempt)validateQuote(row.quote,clock());
      const inspected=await options.facilitator.inspect(structuredClone(proof));
      const attempt:SignedAttempt=schemas.signedAttempt.parse({txId:inspected.txId,validToSlot:inspected.validToSlot,inputRef:proof.payload.nonce,
        signedCborHex:Buffer.from(proof.payload.transaction,'base64').toString('hex')});
      if(!row.attempt)validateQuote(row.quote,clock());
      store.claim(id,attempt,proof);
      const active=inflight.get(id);if(active)return active;
      const work=execute(id,proof).finally(()=>inflight.delete(id));inflight.set(id,work);return work;
    },
  };
}
