import {ContractError, parseQuantity, schemas, type Quote} from '@warppact/v1';

export const QUOTE_TTL_MS = 120000n;
export type MerchantTerms = {payTo:string;amount:string};

export function validateQuote(value:unknown, now:bigint):Quote {
  const quote=schemas.quote.parse(value);
  const expiry=parseQuantity(quote.expiresAtMs);
  if(expiry<=now) throw new ContractError('POLICY_DENIED','Merchant quote expired');
  if(expiry>now+QUOTE_TTL_MS) throw new ContractError('INVALID_INPUT','Merchant quote lifetime exceeds profile');
  return quote;
}

export function immutableQuote(value:Quote):Quote {
  const copy=structuredClone(value);
  Object.freeze(copy.requirements.extra.confirmationPolicy);
  Object.freeze(copy.requirements.extra);
  Object.freeze(copy.requirements);
  return Object.freeze(copy);
}

export function createQuote(purchaseId:string, terms:MerchantTerms, now:bigint):Quote {
  const quote:Quote={purchaseId,resourceId:'report-v1',network:'preprod',asset:'lovelace',payTo:terms.payTo,amount:terms.amount,
    expiresAtMs:String(now+QUOTE_TTL_MS),requirements:{scheme:'exact',network:'cardano:preprod',asset:'lovelace',payTo:terms.payTo,amount:terms.amount,
      maxTimeoutSeconds:120,extra:{assetTransferMethod:'default',confirmationPolicy:{l1Confirmations:1}}}};
  return immutableQuote(validateQuote(quote,now));
}
