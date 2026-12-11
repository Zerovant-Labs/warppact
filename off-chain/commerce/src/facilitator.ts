import {ContractError,schemas,type PaymentRequirements,type Quote} from '@warppact/v1';
import {closedObject,validateRequirements} from './profile.js';

export type PaymentProof={x402Version:2;accepted:PaymentRequirements;payload:{transaction:string;nonce:string}};
export type InspectedPayment={txId:string;validToSlot:string};
export type Settlement={state:'submitted'|'pending'|'denied'|'unknown';txId:string|null};
export type FacilitatorPort={
  inspect(proof:PaymentProof):Promise<InspectedPayment>;
  verify(proof:PaymentProof,requirements:PaymentRequirements):Promise<boolean>;
  settle(proof:PaymentProof,requirements:PaymentRequirements):Promise<Settlement>;
};

export async function normalizeProof(value:unknown,quote:Quote,resourceUrl:string):Promise<PaymentProof> {
  const raw=closedObject(value,['x402Version','accepted','payload'],['resource']);
  const payload=closedObject(raw.payload,['transaction','nonce']);
  if(raw.x402Version!==2)throw new ContractError('INVALID_INPUT','Unsupported payment proof');
  if(raw.resource!==undefined){const r=closedObject(raw.resource,['url'],['mimeType','description']);if(r.url!==resourceUrl||r.mimeType!==undefined&&r.mimeType!=='application/json'||r.description!==undefined&&(typeof r.description!=='string'||r.description.length>256))throw new ContractError('INVALID_INPUT','Resource scope differs');}
  const requirements=validateRequirements(raw.accepted);
  if(requirements.amount!==quote.amount||requirements.payTo!==quote.payTo)throw new ContractError('INVALID_INPUT','Proof terms differ from quote');
  const transaction=payload.transaction;
  if(typeof transaction!=='string'||transaction.length===0||transaction.length>43692||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(transaction))throw new ContractError('INVALID_INPUT','Invalid payment encoding');
  const bytes=Buffer.from(transaction,'base64');
  if(bytes.length>32768||bytes.toString('base64')!==transaction)throw new ContractError('INVALID_INPUT','Invalid payment encoding');
  schemas.signedAttempt.parse({txId:'00'.repeat(32),signedCborHex:bytes.toString('hex'),inputRef:payload.nonce,validToSlot:'0'});
  const proof:PaymentProof={x402Version:2,accepted:structuredClone(quote.requirements),payload:{transaction,nonce:payload.nonce as string}};
  const {PaymentPayloadSchema}=await import('@x402/core/schemas');
  if(!PaymentPayloadSchema.safeParse(proof).success)throw new ContractError('INVALID_INPUT','Invalid payment proof');
  return proof;
}

export async function inspectProof(proof:PaymentProof):Promise<InspectedPayment> {
  try {
    const {decodeCardanoTransaction}=await import('@x402/cardano');
    const decoded=decodeCardanoTransaction(proof.payload.transaction);
    if(!decoded.inputs.includes(proof.payload.nonce)||decoded.ttlSlot===undefined||!decoded.isValid||!decoded.signaturesValid)
      throw new Error('Invalid transaction identity');
    return {txId:decoded.txHash,validToSlot:decoded.ttlSlot.toString()};
  } catch {throw new ContractError('INVALID_INPUT','Invalid transaction proof');}
}
