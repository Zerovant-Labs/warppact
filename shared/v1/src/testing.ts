import {enterpriseAddress} from './address.js';
import {ContractError, type Account, type Datum, type Draft, type Intent, type Operation, type Preview, type Quote, type Receipt, type SpendAction} from './models.js';
import type {CommercePort,GatewayPort,WalletPort,OwnerPort} from './ports.js';
import {schemas,parseQuantity,verifyReceipt,intentDigest} from './schema.js';
export const ownerKeyHash='11'.repeat(28),delegateKeyHash='22'.repeat(28),merchantKeyHash='33'.repeat(28);
export const seedRef='44'.repeat(32)+'#0';
export const accountId='preprod:'+'55'.repeat(28)+'.5750';
export const stateRef='66'.repeat(32)+'#0';
export const intentKey='10000000-0000-4000-8000-000000000001',opId='10000000-0000-4000-8000-000000000002';
export const fixtureClock=1797163140000n;
export const account:Account={accountId,ownerKeyHash,stateRef,seq:'1',principal:'100000000',reserve:'5000000',asset:'lovelace',policy:{enabled:true,ceiling:'25000000',spent:'0',delegateKeyHash,cap:'5000000',payTo:enterpriseAddress(merchantKeyHash),expiryMs:'1797163200000'},point:{slot:'100',blockHash:'77'.repeat(32)},confidence:'confirmed',spendable:'25000000',reserved:'0'};
export const afterPay:Account={...account,stateRef:'88'.repeat(32)+'#0',seq:'2',principal:'97000000',policy:{...account.policy,spent:'3000000'},spendable:'22000000'};
export const initialDatum:Datum={version:'1',seq:'0',reserve:'5000000',ceiling:null,spent:'0',enabled:false,delegate:null,cap:'0',merchant:null,expiryMs:'0'};
export const datum:Datum={version:'1',seq:account.seq,reserve:account.reserve,ceiling:account.policy.ceiling,spent:'0',enabled:true,delegate:delegateKeyHash,cap:account.policy.cap,merchant:account.policy.payTo,expiryMs:account.policy.expiryMs};
export const actions:Record<string,SpendAction>={Fund:{kind:'Fund',deltaPrincipal:'10000000',deltaReserve:'0'},Set:{kind:'Set',limit:'25000000',delegate:delegateKeyHash,cap:'5000000',merchant:account.policy.payTo!,expiryMs:account.policy.expiryMs},Pay:{kind:'Pay',amount:'3000000'},Revoke:{kind:'Revoke'},Withdraw:{kind:'Withdraw',amount:'1000000'},Close:{kind:'Close'}};
export const intent:Intent={kind:'direct',amount:'3000000',payTo:account.policy.payTo!,asset:'lovelace'};
export const resource={mediaType:'application/json',bodyBase64:btoa('{"report":"Cardano parameters fixture V1"}')};
export const receipt:Receipt={opId,accountId,network:'preprod',stateRef,txId:'99'.repeat(32),outputIndex:'1',amount:'3000000',asset:'lovelace',payTo:intent.payTo,point:{slot:'102',blockHash:'aa'.repeat(32)},depth:'2',delivery:'delivered',resourceId:'report-v1',resourceHash:'51f02411001e7af612402f7852cb42dea0254041214f3e908e2e7eaa590a93f2',resource};
export const operation:Operation={opId,accountId,intentKey,phase:'confirmed',txId:receipt.txId,error:null,delivery:'delivered',updatedAt:new Date(Number(fixtureClock)).toISOString()};
export const quote:Quote={purchaseId:intentKey,resourceId:'report-v1',network:'preprod',asset:'lovelace',payTo:intent.payTo,amount:'3000000',expiresAtMs:account.policy.expiryMs,requirements:{scheme:'exact',network:'cardano:preprod',asset:'lovelace',amount:'3000000',payTo:intent.payTo,maxTimeoutSeconds:120,extra:{assetTransferMethod:'default',confirmationPolicy:{l1Confirmations:1}}}};
export type Scenario='active'|'revoked'|'expired'|'timeout'|'rollback'|'unavailable';
function fixtureOnly(mode:string){if(mode!=='fixture')throw new ContractError('PROVIDER_UNAVAILABLE','Explicit fixture mode required');}
function idCheck(id:string){if(id!==accountId)throw new ContractError('NOT_FOUND','Fixture account not found');}
const copy=<V>(x:V):V=>structuredClone(x);
export function createWalletFixture(mode:string,scenario:Scenario='active'):WalletPort {
  fixtureOnly(mode);
  const ready=(id:string)=>{idCheck(id);if(scenario==='unavailable')throw new ContractError('PROVIDER_UNAVAILABLE','Fixture provider unavailable');};
  return {
    async read(id){ready(id);const a=copy(account);if(scenario==='revoked'){a.policy={...a.policy,enabled:false,delegateKeyHash:null,payTo:null,cap:'0',expiryMs:'0'};a.spendable='0';}if(scenario==='expired')a.spendable='0';return a;},
    async preview(id,input,terms){ready(id);const i=schemas.intent.parse(input);if(['revoked','expired'].includes(scenario))throw new ContractError('POLICY_DENIED','Inactive fixture mandate');
      const amount=i.kind==='direct'?i.amount:terms?.amount??quote.amount;
      const payTo=i.kind==='direct'?i.payTo:terms?.payTo??quote.payTo;
      if(parseQuantity(amount)>5000000n||payTo!==account.policy.payTo||(i.kind==='x402'&&parseQuantity(amount)>parseQuantity(i.maxAmount)))throw new ContractError('POLICY_DENIED','Fixture policy denied');
      return schemas.preview.parse({accountId:id,stateRef,intent:i,amount,payTo,asset:'lovelace',feeUpper:'2000000',collateralUpper:'5000000',expiresAtMs:account.policy.expiryMs,point:account.point});},
    async buildPay(preview,expectedRef){schemas.preview.parse(preview);if(expectedRef!==stateRef||preview.stateRef!==stateRef)throw new ContractError('STALE_STATE','Fixture input changed');return {bodyCborHex:'80',unsignedTxCborHex:'80',inputRef:stateRef,validToSlot:'120',fee:'2000000',collateralAtRisk:'5000000'};},
    async authorizePay(draft,preview){schemas.draft.parse(draft);schemas.preview.parse(preview);return {txId:receipt.txId,signedCborHex:'80',inputRef:stateRef,validToSlot:draft.validToSlot};},
    async submitDirect(attempt){schemas.signedAttempt.parse(attempt);if(scenario==='timeout')throw new ContractError('RECONCILE_REQUIRED','Fixture acknowledgement lost',opId);return attempt.txId;},
    async observe(){return {kind:scenario==='rollback'?'rolledBack':'included',point:receipt.point,depth:'2',success:scenario==='rollback'?null:true,outputs:[]};},
  };
}
export function createCommerceFixture(mode:string,scenario:Scenario='active'):CommercePort {
  fixtureOnly(mode);
  const result=()=>{if(scenario==='unavailable')throw new ContractError('COMMERCE_UNAVAILABLE','Fixture merchant unavailable');return {purchaseId:intentKey,txId:receipt.txId,state:scenario==='timeout'?'unknown' as const:'delivered' as const,resourceHash:receipt.resourceHash,resource};};
  return {async quote(id,key){if(id!=='report-v1'||key!==intentKey)throw new ContractError('INVALID_INPUT','Unknown fixture intent');return copy(quote);},async pay(){return result();},async lookup(){return result();}};
}
export function createGatewayFixture(mode:string,scenario:Scenario='active'):GatewayPort {
  fixtureOnly(mode);const wallet=createWalletFixture(mode,scenario);const attempts=new Map<string,string>();
  const ready=(id:string)=>{idCheck(id);if(scenario==='unavailable')throw new ContractError('PROVIDER_UNAVAILABLE','Fixture provider unavailable');};
  const getOperation=(id:string,operationId:string)=>{
    ready(id);if(operationId!==opId)throw new ContractError('NOT_FOUND','Unknown fixture operation');
    const result=copy(operation);
    if(scenario==='timeout'||scenario==='rollback'){
      result.phase='reconciliation_required';result.delivery=scenario==='rollback'?'disputed':'waiting';
      result.error=new ContractError('RECONCILE_REQUIRED',scenario==='rollback'?'Fixture inclusion rolled back':'Fixture acknowledgement lost',opId).toJSON();
    }
    return result;
  };
  return {
    async getAccount(id){return wallet.read(id);},
    async getPermissions(id){ready(id);return {policy:(await wallet.read(id)).policy,allowedKinds:['revoked','expired'].includes(scenario)?[]:['direct','x402']};},
    async preview(id,i){return wallet.preview(id,i,null);},
    async requestPayment(id,i,key){ready(id);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key))throw new ContractError('INVALID_INPUT','Invalid fixture key');await wallet.preview(id,i,null);const normalized=await intentDigest(id,i);const prior=attempts.get(key);if(prior&&prior!==normalized)throw new ContractError('IDEMPOTENCY_CONFLICT','Fixture intent changed');attempts.set(key,normalized);return {...getOperation(id,opId),intentKey:key};},
    async getOperation(id,operationId){return getOperation(id,operationId);},
    async getReceipt(id,operationId){ready(id);if(operationId!==opId)throw new ContractError('NOT_FOUND','Unknown fixture operation');if(scenario==='timeout')throw new ContractError('NOT_CONFIRMED','Fixture receipt pending',opId);return verifyReceipt(copy({...receipt,delivery:scenario==='rollback'?'disputed':'delivered'}));},
  };
}
export function createFixtureClient(gateway:GatewayPort):GatewayPort {
  return {
    async getAccount(id){return schemas.account.parse(await gateway.getAccount(id));},
    async getPermissions(id){return schemas.permissions.parse(await gateway.getPermissions(id));},
    async preview(id,i){return schemas.preview.parse(await gateway.preview(id,schemas.intent.parse(i)));},
    async requestPayment(id,i,key){return schemas.operation.parse(await gateway.requestPayment(id,schemas.intent.parse(i),key));},
    async getOperation(id,key){return schemas.operation.parse(await gateway.getOperation(id,key));},
    async getReceipt(id,key){return verifyReceipt(await gateway.getReceipt(id,key));},
  };
}
export function fixtureSummary(a:Account):{principal:string;spendable:string;network:string} {
  const checked=schemas.account.parse(a);return {principal:checked.principal,spendable:checked.spendable,network:checked.accountId.split(':')[0]};
}
export function createOwnerFixture(mode:string):OwnerPort {
  fixtureOnly(mode);
  return {
    async read(id){idCheck(id);return {...copy(account),reserved:null};},
    async build(input){const r=schemas.ownerBuildRequest.parse(input);return schemas.ownerBuildResult.parse({draft:{bodyCborHex:'80',unsignedTxCborHex:'80',inputRef:r.descriptor?.seedRef??seedRef,validToSlot:'120',fee:'2000000',collateralAtRisk:'5000000'},summary:{action:r.ownerAction.kind,accountId,stateRef:r.ownerAction.kind==='Create'?null:stateRef,...(r.ownerAction.kind==='Create'?{parameters:{ownerKeyHash:r.ownerAction.ownerKeyHash,seedRef:r.ownerAction.seedRef}}:{}),inputs:[stateRef],outputs:[],fee:'2000000',collateralAtRisk:'5000000',validToSlot:'120'}});},
    async assemble(draft,witness){schemas.draft.parse(draft);if(witness!=='80')throw new ContractError('SIGN_DENIED','Fixture witness refused');return '80';},
  };
}
