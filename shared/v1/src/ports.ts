import type {Account, AccountId, ActivityPage, Descriptor, Draft, Intent, MerchantResult, Observation, Operation, OutRef, OwnerBuildRequest, OwnerBuildResult, Permissions, Preview, Quote, Receipt, SignedAttempt, TxId} from './models.js';

export interface WalletPort {
  read(accountId:AccountId):Promise<Account>;
  preview(accountId:AccountId,intent:Intent,quote:Quote|null):Promise<Preview>;
  buildPay(preview:Preview,expectedRef:OutRef):Promise<Draft>;
  authorizePay(draft:Draft,preview:Preview):Promise<SignedAttempt>;
  submitDirect(attempt:SignedAttempt):Promise<TxId>;
  observe(txId:TxId,stateRef:OutRef):Promise<Observation>;
}
export interface CommercePort {
  quote(resourceId:'report-v1',intentKey:string):Promise<Quote>;
  pay(quote:Quote,attempt:SignedAttempt):Promise<MerchantResult>;
  lookup(purchaseId:string):Promise<MerchantResult>;
}
export interface GatewayPort {
  getAccount(accountId:AccountId):Promise<Account>;
  getPermissions(accountId:AccountId):Promise<Permissions>;
  preview(accountId:AccountId,intent:Intent):Promise<Preview>;
  requestPayment(accountId:AccountId,intent:Intent,intentKey:string):Promise<Operation>;
  getOperation(accountId:AccountId,opId:string):Promise<Operation>;
  getReceipt(accountId:AccountId,opId:string):Promise<Receipt>;
}
export interface OwnerPort {
  build(request:OwnerBuildRequest):Promise<OwnerBuildResult>;
  read(accountId:AccountId):Promise<Account>;
  assemble(draft:Draft,witnessSetCborHex:string):Promise<string>;
}
export interface OwnerActivityPort {
  accounts():Promise<Descriptor[]>;
  activity(accountId:AccountId,cursor:string|null):Promise<ActivityPage>;
}
export interface ProviderPort {
  network:'devnet'|'preprod';genesisHash:string;
  health():Promise<{ready:boolean;genesisHash:string}>;
}
