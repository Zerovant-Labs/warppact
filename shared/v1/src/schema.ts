import * as T from './models.js';
import {addressKeyHash,addressBytes} from './address.js';
type Check=(x:unknown)=>void;
export const MAX_QUANTITY=9223372036854775807n;
const fail=(message='Invalid V1 input'):never=>{throw new T.ContractError('INVALID_INPUT',message);};
export function parseQuantity(x:unknown):bigint {
  if(typeof x!=='string'||x.length>19||!/^(0|[1-9][0-9]*)$/.test(x))fail('Expected canonical unsigned decimal string');
  const n=BigInt(x as string);if(n>MAX_QUANTITY)fail('Quantity exceeds V1 bound');return n;
}
const q:Check=x=>{parseQuantity(x);};
const str:Check=x=>{if(typeof x!=='string'||x.length>4096)fail();};
const bool:Check=x=>{if(typeof x!=='boolean')fail();};
const one=(...options:unknown[]):Check=>x=>{if(!options.includes(x))fail();};
const nullable=(check:Check):Check=>x=>{if(x!==null)check(x);};
const hex=(bytes:number):Check=>x=>{if(typeof x!=='string'||!new RegExp(`^[0-9a-f]{${bytes*2}}$`).test(x))fail('Invalid lowercase hash');};
const cbor:Check=x=>{if(typeof x!=='string'||x.length===0||x.length>65536||!/^([0-9a-f]{2})+$/.test(x))fail('Invalid CBOR hex');};
const uuid:Check=x=>{if(typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x))fail('Expected UUIDv4');};
const address:Check=x=>{addressKeyHash(x);};
const anyAddress:Check=x=>{addressBytes(x);};
const accountId:Check=x=>{if(typeof x!=='string'||!/^(preprod|devnet):[0-9a-f]{56}\.5750$/.test(x))fail('Invalid account identity');};
const outRef:Check=x=>{if(typeof x!=='string'||!/^[0-9a-f]{64}#(0|[1-9][0-9]*)$/.test(x))fail('Invalid output reference');parseQuantity((x as string).split('#')[1]);};
const array=(check:Check):Check=>x=>{if(!Array.isArray(x)||x.length>256)fail();(x as unknown[]).forEach(check);};
const object=(fields:Record<string,Check>,extra?:(x:Record<string,any>)=>void):Check=>x=>{
  if(x===null||typeof x!=='object'||Array.isArray(x)||![Object.prototype,null].includes(Object.getPrototypeOf(x)))fail();
  const v=x as Record<string,unknown>;const keys=Object.keys(v);
  if(keys.length!==Object.keys(fields).length||keys.some(k=>!Object.hasOwn(fields,k)))fail('Unexpected or missing field');
  for(const [k,check] of Object.entries(fields))check(v[k]);extra?.(v);
};
const positive=(x:unknown)=>{if(parseQuantity(x)===0n)fail('Expected positive quantity');};
const point=object({slot:q,blockHash:hex(32)});
const network=one('preprod','devnet');const asset=one('lovelace');
const delivery=one('none','waiting','delivered','disputed');
const policy=object({enabled:bool,ceiling:nullable(q),spent:q,delegateKeyHash:nullable(hex(28)),cap:q,payTo:nullable(address),expiryMs:q},p=>{
  if(p.ceiling===null&&p.spent!=='0')fail();
  if(p.ceiling!==null&&parseQuantity(p.spent)>parseQuantity(p.ceiling))fail();
  if(p.enabled){if(p.ceiling===null||p.delegateKeyHash===null||p.payTo===null)fail();positive(p.cap);positive(p.expiryMs);if(parseQuantity(p.cap)>parseQuantity(p.ceiling)||addressKeyHash(p.payTo)===p.delegateKeyHash)fail();}
  else if(p.delegateKeyHash!==null||p.payTo!==null||p.cap!=='0'||p.expiryMs!=='0')fail();
});
const account=object({accountId,ownerKeyHash:hex(28),stateRef:outRef,seq:q,principal:q,reserve:q,asset,policy,point,confidence:one('pending','confirmed','stale'),spendable:q,reserved:nullable(q)},a=>{
  const max=a.policy.enabled?min(parseQuantity(a.principal),parseQuantity(a.policy.ceiling)-parseQuantity(a.policy.spent)):0n;
  if(parseQuantity(a.spendable)>max)fail('Spendable exceeds ledger authority');
  if(a.reserved!==null&&parseQuantity(a.reserved)>parseQuantity(a.principal))fail();
  if(a.policy.delegateKeyHash===a.ownerKeyHash||a.policy.payTo!==null&&addressKeyHash(a.policy.payTo)===a.ownerKeyHash)fail();
  if(parseQuantity(a.principal)+parseQuantity(a.reserve)>MAX_QUANTITY)fail();
});
function min(a:bigint,b:bigint){return a<b?a:b;}
const direct=object({kind:one('direct'),amount:positive,payTo:address,asset});
const x402=object({kind:one('x402'),resourceId:one('report-v1'),maxAmount:positive});
const intent:Check=x=>{if((x as any)?.kind==='direct')direct(x);else x402(x);};
const preview=object({accountId,stateRef:outRef,intent,amount:positive,payTo:address,asset,feeUpper:q,collateralUpper:q,expiresAtMs:q,point},p=>{
  if(parseQuantity(p.feeUpper)>2000000n||parseQuantity(p.collateralUpper)>5000000n)fail('Cost bounds exceeded');
  if(p.intent.kind==='direct'&&(p.intent.amount!==p.amount||p.intent.payTo!==p.payTo))fail();
  if(p.intent.kind==='x402'&&parseQuantity(p.amount)>parseQuantity(p.intent.maxAmount))fail();
});
const error=object({code:one(...Object.keys(T.HTTP_STATUS)),message:str,opId:nullable(uuid),retryable:bool});
const utc:Check=x=>{if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x)||!Number.isFinite(Date.parse(x)))fail();};
const operation=object({opId:uuid,accountId,intentKey:uuid,phase:one('requested','validated','authorized','submitted','pending','confirmed','rejected','failed','reconciliation_required'),txId:nullable(hex(32)),error:nullable(error),delivery,updatedAt:utc},o=>{
  if(['authorized','submitted','pending','confirmed'].includes(o.phase)&&o.txId===null)fail();
  if(o.phase==='reconciliation_required'&&o.error?.code!=='RECONCILE_REQUIRED')fail();
});
export function resourceBytes(x:T.Resource):Uint8Array {
  if(typeof x.bodyBase64!=='string'||x.bodyBase64.length>21848||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(x.bodyBase64))fail('Invalid bounded base64');
  let decoded:string;try{decoded=atob(x.bodyBase64);}catch{fail();}
  if(decoded!.length>16384||btoa(decoded!)!==x.bodyBase64)fail('Noncanonical resource');
  return Uint8Array.from(decoded!,c=>c.charCodeAt(0));
}
const resource=object({mediaType:str,bodyBase64:x=>{if(typeof x!=='string'||x.length>21848)fail();}},x=>{resourceBytes(x as T.Resource);});
const receipt=object({opId:uuid,accountId,network,stateRef:outRef,txId:hex(32),outputIndex:q,amount:positive,asset,payTo:address,point,depth:q,delivery,resourceId:nullable(one('report-v1')),resourceHash:nullable(hex(32)),resource:nullable(resource)},r=>{
  if(!r.accountId.startsWith(r.network+':'))fail();
  if(parseQuantity(r.depth)<2n)fail('Receipt requires inclusion plus a newer block');
  if(r.resource!==null&&(r.resourceId===null||r.resourceHash===null||!['delivered','disputed'].includes(r.delivery)))fail();
  if(r.delivery==='delivered'&&r.resourceId!==null&&r.resource===null)fail();
});
const descriptor=object({accountId,ownerKeyHash:hex(28),seedRef:outRef,scriptHash:hex(28),blueprintHash:hex(32),creationTxId:hex(32),genesisHash:hex(32)},d=>{if(d.accountId.split(':')[1]!==d.scriptHash+'.5750')fail();});
const draft=object({bodyCborHex:cbor,unsignedTxCborHex:cbor,inputRef:outRef,validToSlot:q,fee:q,collateralAtRisk:q},d=>{if(parseQuantity(d.fee)>2000000n||parseQuantity(d.collateralAtRisk)>5000000n)fail();});
const signedAttempt=object({txId:hex(32),signedCborHex:cbor,inputRef:outRef,validToSlot:q});
const assets:Check=x=>{if(x===null||typeof x!=='object'||Array.isArray(x)||Object.keys(x).length>64)fail();for(const [k,v] of Object.entries(x as object)){if(!/^[0-9a-f]{56}\.(?:[0-9a-f]{2}){0,32}$/.test(k))fail();q(v);}};
const indexedOutput=object({index:q,address:anyAddress,lovelace:q,assets,datumHash:nullable(hex(32))});
const observation=object({kind:one('unseen','inMempool','included','expiredUnspent','conflicting','rolledBack','unknown'),point,depth:q,success:nullable(bool),outputs:array(indexedOutput)},o=>{if((o.kind==='included')!==(o.success!==null))fail();});
const requirements=object({scheme:one('exact'),network:one('cardano:preprod'),asset,amount:positive,payTo:address,maxTimeoutSeconds:one(120),extra:object({assetTransferMethod:one('default'),confirmationPolicy:object({l1Confirmations:one(1)})})});
const quote=object({purchaseId:uuid,resourceId:one('report-v1'),network,asset,payTo:address,amount:positive,expiresAtMs:q,requirements},x=>{if(x.network!=='preprod'||x.amount!==x.requirements.amount||x.payTo!==x.requirements.payTo)fail();});
const merchantResult=object({purchaseId:uuid,txId:nullable(hex(32)),state:one('awaiting','pending','delivered','denied','unknown'),resourceHash:nullable(hex(32)),resource:nullable(resource)},r=>{if(r.state==='delivered'&&(r.txId===null||r.resource===null||r.resourceHash===null))fail();});
const ownerActions:Record<T.OwnerAction['kind'],Check>={
  Create:object({kind:one('Create'),ownerKeyHash:hex(28),seedRef:outRef,principal:q,reserve:q},a=>{if(parseQuantity(a.principal)+parseQuantity(a.reserve)>MAX_QUANTITY)fail();}),
  Fund:object({kind:one('Fund'),deltaPrincipal:q,deltaReserve:q},a=>{if(parseQuantity(a.deltaPrincipal)+parseQuantity(a.deltaReserve)===0n||parseQuantity(a.deltaPrincipal)+parseQuantity(a.deltaReserve)>MAX_QUANTITY)fail();}),
  Set:object({kind:one('Set'),limit:positive,delegate:hex(28),cap:positive,merchant:address,expiryMs:positive},a=>{if(parseQuantity(a.cap)>parseQuantity(a.limit)||a.delegate===addressKeyHash(a.merchant))fail();}),
  Revoke:object({kind:one('Revoke')}),Withdraw:object({kind:one('Withdraw'),amount:positive}),Close:object({kind:one('Close')}),
};
const ownerAction:Check=x=>{const k=(x as any)?.kind;if(!Object.hasOwn(ownerActions,k))fail();ownerActions[k as T.OwnerAction['kind']](x);};
const ownerBuildRequest=object({descriptor:nullable(descriptor),ownerAction,walletUtxos:array(cbor),changeAddress:anyAddress,collateralUtxos:array(cbor)},x=>{if((x.ownerAction.kind==='Create')!==(x.descriptor===null))fail();});
const summaryFields={accountId,inputs:array(outRef),outputs:array(indexedOutput),fee:q,collateralAtRisk:q,validToSlot:q};
const createSummary=object({...summaryFields,action:one('Create'),stateRef:one(null),parameters:object({ownerKeyHash:hex(28),seedRef:outRef})});
const updateSummary=object({...summaryFields,action:one('Fund','Set','Revoke','Withdraw','Close'),stateRef:outRef});
const ownerSummary:Check=x=>{if((x as any)?.action==='Create')createSummary(x);else updateSummary(x);};
const spendAction:Check=x=>{if((x as any)?.kind==='Pay')object({kind:one('Pay'),amount:positive})(x);else{ownerAction(x);if((x as any).kind==='Create')fail();}};
const datum=object({version:one('1'),seq:q,reserve:q,ceiling:nullable(q),spent:q,enabled:bool,delegate:nullable(hex(28)),cap:q,merchant:nullable(address),expiryMs:q},d=>{policy({enabled:d.enabled,ceiling:d.ceiling,spent:d.spent,delegateKeyHash:d.delegate,cap:d.cap,payTo:d.merchant,expiryMs:d.expiryMs});});
const schema=<V>(check:Check)=>({parse(x:unknown):V{check(x);return x as V;}});
export const schemas={
  account:schema<T.Account>(account),policy:schema<T.Policy>(policy),intent:schema<T.Intent>(intent),
  preview:schema<T.Preview>(preview),operation:schema<T.Operation>(operation),receipt:schema<T.Receipt>(receipt),
  error:schema<T.ErrorEnvelope>(error),descriptor:schema<T.Descriptor>(descriptor),draft:schema<T.Draft>(draft),
  signedAttempt:schema<T.SignedAttempt>(signedAttempt),observation:schema<T.Observation>(observation),
  quote:schema<T.Quote>(quote),merchantResult:schema<T.MerchantResult>(merchantResult),
  ownerAction:schema<T.OwnerAction>(ownerAction),ownerBuildRequest:schema<T.OwnerBuildRequest>(ownerBuildRequest),
  ownerBuildResult:schema<T.OwnerBuildResult>(object({draft,summary:ownerSummary})),datum:schema<T.Datum>(datum),
  spendAction:schema<T.SpendAction>(spendAction),
  permissions:schema<T.Permissions>(object({policy,allowedKinds:array(one('direct','x402'))},p=>{if(!p.policy.enabled&&p.allowedKinds.length)fail();})),
  health:schema<T.Health>(object({service:str,network,ready:bool,schemaVersion:one(T.SCHEMA_VERSION)})),
  activity:schema<T.ActivityPage>(object({items:array(operation),nextCursor:nullable(str)})),
};
export async function sha256(text:string|Uint8Array):Promise<string> {
  const bytes=typeof text==='string'?new TextEncoder().encode(text):text;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),x=>x.toString(16).padStart(2,'0')).join('');
}
export async function intentDigest(id:string,input:T.Intent):Promise<string> {
  accountId(id);const i=schemas.intent.parse(input);
  return sha256(JSON.stringify(i.kind==='direct'?[id,i.kind,i.amount,i.payTo,i.asset]:[id,i.kind,i.resourceId,i.maxAmount]));
}
export async function verifyReceipt(input:unknown):Promise<T.Receipt> {
  const r=schemas.receipt.parse(input);
  if(r.resource!==null&&await sha256(resourceBytes(r.resource))!==r.resourceHash)fail('Resource hash mismatch');return r;
}
