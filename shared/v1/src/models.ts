export const SCHEMA_VERSION = '1.0.0' as const;
export type Quantity = string;
export type Network = 'preprod' | 'devnet';
export type AccountId = string;
export type OutRef = string;
export type TxId = string;
export type Point = { slot: Quantity; blockHash: string };
export type Confidence = 'pending' | 'confirmed' | 'stale';
export type Policy = {
  enabled: boolean; ceiling: Quantity | null; spent: Quantity;
  delegateKeyHash: string | null; cap: Quantity; payTo: string | null; expiryMs: Quantity;
};
export type Account = {
  accountId: AccountId; ownerKeyHash: string; stateRef: OutRef; seq: Quantity;
  principal: Quantity; reserve: Quantity; asset: 'lovelace'; policy: Policy;
  point: Point; confidence: Confidence; spendable: Quantity; reserved: Quantity | null;
};
export type Intent = {kind:'direct'; amount:Quantity; payTo:string; asset:'lovelace'} |
  {kind:'x402'; resourceId:'report-v1'; maxAmount:Quantity};
export type Preview = {
  accountId: AccountId; stateRef: OutRef; intent: Intent; amount: Quantity; payTo: string;
  asset:'lovelace'; feeUpper:Quantity; collateralUpper:Quantity; expiresAtMs:Quantity; point:Point;
};
export type Phase = 'requested' | 'validated' | 'authorized' | 'submitted' | 'pending' |
  'confirmed' | 'rejected' | 'failed' | 'reconciliation_required';
export type Delivery = 'none' | 'waiting' | 'delivered' | 'disputed';
export const HTTP_STATUS = {
  INVALID_INPUT:400, UNAUTHENTICATED:401, SCOPE_DENIED:403, POLICY_DENIED:403,
  NOT_FOUND:404, STALE_STATE:409, BUSY:409, IDEMPOTENCY_CONFLICT:409, NOT_CONFIRMED:409,
  MIN_OUTPUT:422, COST_LIMIT:422, NETWORK_MISMATCH:422, PROVIDER_UNAVAILABLE:503,
  COMMERCE_UNAVAILABLE:503, RECONCILE_REQUIRED:202, SIGN_DENIED:403,
} as const;
export type ErrorCode = keyof typeof HTTP_STATUS;
export type ErrorEnvelope = {code:ErrorCode; message:string; opId:string|null; retryable:boolean};
export class ContractError extends Error implements ErrorEnvelope {
  constructor(public code:ErrorCode, message:string, public opId:string|null=null, public retryable=false) {
    super(message); this.name='ContractError';
  }
  toJSON():ErrorEnvelope { return {code:this.code,message:this.message,opId:this.opId,retryable:this.retryable}; }
}
export type Operation = {
  opId:string; accountId:AccountId; intentKey:string; phase:Phase; txId:TxId|null;
  error:ErrorEnvelope|null; delivery:Delivery; updatedAt:string;
};
export type Resource = {mediaType:string; bodyBase64:string};
export type Receipt = {
  opId:string; accountId:AccountId; network:Network; stateRef:OutRef; txId:TxId;
  outputIndex:Quantity; amount:Quantity; asset:'lovelace'; payTo:string; point:Point;
  depth:Quantity; delivery:Delivery; resourceId:'report-v1'|null; resourceHash:string|null;
  resource:Resource|null;
};
export type Descriptor = {
  accountId:AccountId; ownerKeyHash:string; seedRef:OutRef; scriptHash:string;
  blueprintHash:string; creationTxId:TxId; genesisHash:string;
};
export type Draft = {
  bodyCborHex:string; unsignedTxCborHex:string; inputRef:OutRef; validToSlot:Quantity;
  fee:Quantity; collateralAtRisk:Quantity;
};
export type SignedAttempt = {txId:TxId; signedCborHex:string; inputRef:OutRef; validToSlot:Quantity};
export type IndexedOutput = {index:Quantity; address:string; lovelace:Quantity; assets:Record<string,Quantity>; datumHash:string|null};
export type Observation = {
  kind:'unseen'|'inMempool'|'included'|'expiredUnspent'|'conflicting'|'rolledBack'|'unknown';
  point:Point; depth:Quantity; success:boolean|null; outputs:IndexedOutput[];
};
export type PaymentRequirements = {
  scheme:'exact'; network:'cardano:preprod'; asset:'lovelace'; amount:Quantity;
  payTo:string; maxTimeoutSeconds:120;
  extra:{assetTransferMethod:'default';confirmationPolicy:{l1Confirmations:1}};
};
export type Quote = {
  purchaseId:string; resourceId:'report-v1'; network:Network; asset:'lovelace'; payTo:string;
  amount:Quantity; expiresAtMs:Quantity; requirements:PaymentRequirements;
};
export type MerchantResult = {
  purchaseId:string; txId:TxId|null; state:'awaiting'|'pending'|'delivered'|'denied'|'unknown';
  resourceHash:string|null; resource:Resource|null;
};
export type OwnerAction =
  {kind:'Create';ownerKeyHash:string;seedRef:OutRef;principal:Quantity;reserve:Quantity} |
  {kind:'Fund';deltaPrincipal:Quantity;deltaReserve:Quantity} |
  {kind:'Set';limit:Quantity;delegate:string;cap:Quantity;merchant:string;expiryMs:Quantity} |
  {kind:'Revoke'} | {kind:'Withdraw';amount:Quantity} | {kind:'Close'};
export type OwnerSummary = {
  accountId:AccountId;
  inputs:OutRef[];outputs:IndexedOutput[];fee:Quantity;collateralAtRisk:Quantity;validToSlot:Quantity;
} & ({action:'Create';stateRef:null;parameters:{ownerKeyHash:string;seedRef:OutRef}} |
  {action:Exclude<OwnerAction['kind'],'Create'>;stateRef:OutRef});
export type OwnerBuildRequest = {
  descriptor:Descriptor|null; ownerAction:OwnerAction; walletUtxos:string[];
  changeAddress:string; collateralUtxos:string[];
};
export type OwnerBuildResult = {draft:Draft;summary:OwnerSummary};
export type Permissions = {policy:Policy;allowedKinds:Intent['kind'][]};
export type Health = {service:string;network:Network;ready:boolean;schemaVersion:typeof SCHEMA_VERSION};
export type ActivityPage = {items:Operation[];nextCursor:string|null};
export type Datum = {
  version:Quantity;seq:Quantity;reserve:Quantity;ceiling:Quantity|null;spent:Quantity;
  enabled:boolean;delegate:string|null;cap:Quantity;merchant:string|null;expiryMs:Quantity;
};
export type SpendAction = Exclude<OwnerAction,{kind:'Create'}> | {kind:'Pay';amount:Quantity};
