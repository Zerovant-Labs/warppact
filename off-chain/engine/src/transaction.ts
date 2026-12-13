import {addressKeyHash,ContractError,enterpriseAddress,parseQuantity,schemas,type Account,type Datum,type OwnerAction,type SpendAction} from '@warppact/v1';

export type Transition={datum:Datum|null;lovelace:string;mint:-1|0|1;payout:{address:string;lovelace:string}|null};
export type TransitionContext={ownerKeyHash:string;signerKeyHash:string;upperTimeMs:bigint};
const checked=(value:bigint):string=>{const text=value.toString();parseQuantity(text);return text;};
function denied(message:string):never {throw new ContractError('POLICY_DENIED',message);}
export function accountDatum(account:Account):Datum {
  return schemas.datum.parse({version:'1',seq:account.seq,reserve:account.reserve,ceiling:account.policy.ceiling,
    spent:account.policy.spent,enabled:account.policy.enabled,delegate:account.policy.delegateKeyHash,
    cap:account.policy.cap,merchant:account.policy.payTo,expiryMs:account.policy.expiryMs});
}
export function accountTransition(account:Account|null,input:OwnerAction|SpendAction,context:TransitionContext):Transition {
  const action=input.kind==='Pay'?schemas.spendAction.parse(input):schemas.ownerAction.parse(input);
  const owner=enterpriseAddress(context.ownerKeyHash);
  const required=action.kind==='Pay'?account?.policy.delegateKeyHash:context.ownerKeyHash;
  if (context.signerKeyHash!==required) throw new ContractError('SIGN_DENIED','Signer does not control this action');
  if (action.kind==='Create') {
    if (account!==null || action.ownerKeyHash!==context.ownerKeyHash) denied('Creation owner mismatch');
    return {datum:{version:'1',seq:'0',reserve:action.reserve,ceiling:null,spent:'0',enabled:false,
      delegate:null,cap:'0',merchant:null,expiryMs:'0'},lovelace:checked(BigInt(action.principal)+BigInt(action.reserve)),mint:1,payout:null};
  }
  if (!account) throw new ContractError('NOT_FOUND','Account state is required');
  schemas.account.parse(account);
  if (account.ownerKeyHash!==context.ownerKeyHash) denied('Account owner mismatch');
  if (account.confidence!=='confirmed') throw new ContractError(account.confidence==='stale'?'STALE_STATE':'NOT_CONFIRMED','Confirmed canonical account state is required');
  const value=BigInt(account.principal)+BigInt(account.reserve);
  if (action.kind==='Close') return {datum:null,lovelace:'0',mint:-1,payout:{address:owner,lovelace:checked(value)}};
  const datum={...accountDatum(account),seq:checked(BigInt(account.seq)+1n)};
  switch(action.kind) {
    case 'Fund':
      datum.reserve=checked(BigInt(datum.reserve)+BigInt(action.deltaReserve));
      return {datum,lovelace:checked(value+BigInt(action.deltaPrincipal)+BigInt(action.deltaReserve)),mint:0,payout:null};
    case 'Set': {
      const limit=BigInt(action.limit);
      if (limit<BigInt(datum.spent) || datum.ceiling!==null && limit>BigInt(datum.ceiling)) denied('Lifetime ceiling cannot expand or reset spent authority');
      if (action.delegate===context.ownerKeyHash || addressKeyHash(action.merchant)===context.ownerKeyHash ||
          BigInt(action.expiryMs)<=context.upperTimeMs) denied('Invalid mandate destination, delegate or expiry');
      Object.assign(datum,{ceiling:action.limit,delegate:action.delegate,cap:action.cap,merchant:action.merchant,expiryMs:action.expiryMs,enabled:true});
      return {datum:schemas.datum.parse(datum),lovelace:checked(value),mint:0,payout:null};
    }
    case 'Revoke':
      Object.assign(datum,{enabled:false,delegate:null,merchant:null,cap:'0',expiryMs:'0'});
      return {datum,lovelace:checked(value),mint:0,payout:null};
    case 'Withdraw': {
      const amount=BigInt(action.amount);
      if (amount>BigInt(account.principal)) denied('Withdrawal exceeds principal');
      return {datum,lovelace:checked(value-amount),mint:0,payout:{address:owner,lovelace:action.amount}};
    }
    case 'Pay': {
      const amount=BigInt(action.amount);
      if (!datum.enabled || datum.ceiling===null || datum.merchant===null || context.upperTimeMs>=BigInt(datum.expiryMs) ||
          amount>BigInt(datum.cap) || amount>BigInt(account.principal) || BigInt(datum.spent)+amount>BigInt(datum.ceiling)) denied('Payment exceeds active mandate');
      datum.spent=checked(BigInt(datum.spent)+amount);
      return {datum,lovelace:checked(value-amount),mint:0,payout:{address:datum.merchant,lovelace:action.amount}};
    }
  }
}
