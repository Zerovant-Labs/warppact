import {ContractError, parseQuantity, schemas, type Account, type Intent, type Preview, type Quote} from '@warppact/v1';

export function paymentPreview(account:Account, input:Intent, terms:Quote|null, now:bigint):Preview {
  const intent=schemas.intent.parse(input);
  if (account.confidence==='stale') throw new ContractError('STALE_STATE','Canonical account state is required');
  if (account.confidence!=='confirmed') throw new ContractError('NOT_CONFIRMED','Account requires inclusion and a newer block');
  if (!account.policy.enabled || now>=BigInt(account.policy.expiryMs)) {
    throw new ContractError('POLICY_DENIED','Mandate is inactive or expired');
  }
  let amount:string, payTo:string, expiresAtMs=account.policy.expiryMs;
  if (intent.kind==='direct') {amount=intent.amount;payTo=intent.payTo;}
  else {
    if (!terms) throw new ContractError('COMMERCE_UNAVAILABLE','A verified merchant quote is required');
    const quote=schemas.quote.parse(terms);
    if (!account.accountId.startsWith(quote.network+':')) throw new ContractError('NETWORK_MISMATCH','Quote network mismatch');
    if (quote.resourceId!==intent.resourceId || BigInt(quote.expiresAtMs)<=now || BigInt(quote.amount)>BigInt(intent.maxAmount)) {
      throw new ContractError('POLICY_DENIED','Quote is expired or exceeds intent');
    }
    amount=quote.amount;payTo=quote.payTo;
    if (BigInt(quote.expiresAtMs)<BigInt(expiresAtMs)) expiresAtMs=quote.expiresAtMs;
  }
  if (payTo!==account.policy.payTo || parseQuantity(amount)>BigInt(account.policy.cap) ||
      BigInt(amount)>BigInt(account.spendable)) {
    throw new ContractError('POLICY_DENIED','Payment exceeds granted authority');
  }
  return schemas.preview.parse({accountId:account.accountId,stateRef:account.stateRef,intent:structuredClone(intent),
    amount,payTo,asset:'lovelace',feeUpper:'2000000',collateralUpper:'5000000',expiresAtMs,point:structuredClone(account.point)});
}
