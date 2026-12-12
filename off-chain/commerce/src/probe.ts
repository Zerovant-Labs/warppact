// E03-P verify-only probe and the direct ADA fallback. Nothing here settles, holds a key or retries.
// The wallet is the engine's WalletPort with the E02 signer behind authorizePay.
// One state directory holds one marker per path, and each signed attempt has exactly one broadcaster.
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,openSync,readFileSync,statSync,writeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {addressKeyHash,ContractError,parseJson,schemas,type Account,type Observation,type Quote,type Resource,type SignedAttempt,type WalletPort} from '@warppact/v1';
import {preparePurchase,systemClock,type Clock} from './client.js';
import {inspectProof,type PaymentProof} from './facilitator.js';
import {jsonBytes,readSettlement,requestBounded} from './http.js';
import {checkResource,confirmedPayment} from './delivery.js';
import {validateRequirements} from './profile.js';
import {validateQuote} from './quote.js';

export const HOSTED_VERIFY_URL='https://x402.preprod.cardanofoundation.org/verify';
export const HOSTED_SETTLE_URL='https://x402.preprod.cardanofoundation.org/settle';
export const PROBE_TERMS=Object.freeze({payTo:'addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz',
  merchantHash:'5a6e21922088a7efe8a2f28c32bd4cabebae99813b9bf1dbacd3d050',amount:'2000000',asset:'lovelace' as const,network:'preprod' as const});
/** Quote lifetime that must remain before a signature is requested, and again before the send. */
const SIGN_MARGIN_MS=60000n,SEND_MARGIN_MS=15000n;

export type ProbeVerdict='PASS'|'FAIL'|'UNKNOWN';
/** Sends the request body to the facilitator, once. A throw means the outcome is unknown. */
export type ProbeVerifier=(body:string)=>Promise<{status:number;body:Uint8Array}>;
/** Read-only chain observation, the engine provider's observe. It needs validToSlot to prove expiry. */
export type ProbeObserver=(txId:string,inputRef:string,validToSlot:string)=>Promise<Observation>;
export type AttemptOptions={wallet:WalletPort;directory:string;accountId:string;
  /** Inputs already consumed by earlier payments, including the A7 smoke input. */
  spentInputs:string[];
  /** The engine's authenticated querySignerStatus. No quote is requested unless it answers READY. */
  signerStatus:()=>Promise<{state:'READY'}|{state:'BUSY';quarantineEndsAtMs:string}>;requestQuote:()=>Promise<unknown>;clock?:Clock};
export type ProbeOptions=AttemptOptions&{verify:ProbeVerifier;facilitatorProfile:string;
  /** The frozen resource and its hash, read after the quote. Nothing is released until the payment is confirmed. */
  report:()=>{resource:Resource;resourceHash:string};
  /** Absent means verify only. Settling is a payment and needs its own authorization. */
  settle?:{send:ProbeVerifier;authorization:string}};
export type SettleResult={state:'success'|'pending'|'rejected'|'unknown';httpStatus:number|null;transaction:string|null;errorReason:string|null;responseSha256:string|null};
export type FallbackOptions=AttemptOptions&{observe:ProbeObserver;authorization:string;
  /** The merchant's resource for this purchase, frozen on disk before the only submission. */
  report:()=>{resource:Resource;resourceHash:string}};
type Marker={path:'facilitator'|'direct';accountId:string;purchaseId:string;payTo:string;amount:string;txId:string;
  inputRef:string;validToSlot:string;atMs:string;[key:string]:string};

export const hostedVerifier:ProbeVerifier=body=>requestBounded(HOSTED_VERIFY_URL,
  {method:'POST',headers:{'Content-Type':'application/json'},body},65536,20000);

/** One send; the facilitator may hold the request while it waits for confirmation. */
export const hostedSettler:ProbeVerifier=body=>requestBounded(HOSTED_SETTLE_URL,
  {method:'POST',headers:{'Content-Type':'application/json'},body},65536,90000);

const sha256=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const markerFile=(directory:string,path:Marker['path'])=>join(directory,path+'.json');
const OUT_REF=/^[0-9a-f]{64}#(0|[1-9][0-9]*)$/;
function refuse(code:'POLICY_DENIED'|'STALE_STATE'|'BUSY'|'RECONCILE_REQUIRED'|'INVALID_INPUT'|'SIGN_DENIED'|'PROVIDER_UNAVAILABLE',message:string):never {
  throw new ContractError(code,message);
}

function writeNew(path:string,value:unknown):void {
  const file=openSync(path,'wx',0o600);
  try {writeSync(file,JSON.stringify(value));fsyncSync(file);} finally {closeSync(file);}
  const directory=openSync(dirname(path),'r');
  try {fsyncSync(directory);} finally {closeSync(directory);}
}

function checkQuote(value:unknown,now:bigint,marginMs:bigint):Quote {
  const quote=validateQuote(value,now),requirements=validateRequirements(quote.requirements);
  if(quote.network!==PROBE_TERMS.network||requirements.network!=='cardano:preprod')refuse('POLICY_DENIED','Probe network differs');
  if(quote.asset!==PROBE_TERMS.asset||requirements.asset!==PROBE_TERMS.asset)refuse('POLICY_DENIED','Probe asset differs');
  if(quote.payTo!==PROBE_TERMS.payTo||requirements.payTo!==PROBE_TERMS.payTo||addressKeyHash(quote.payTo)!==PROBE_TERMS.merchantHash)
    refuse('POLICY_DENIED','Probe merchant differs');
  if(quote.amount!==PROBE_TERMS.amount||requirements.amount!==PROBE_TERMS.amount)refuse('POLICY_DENIED','Probe amount differs');
  if(BigInt(quote.expiresAtMs)-now<marginMs)refuse('POLICY_DENIED','Merchant quote expires too soon');
  return quote;
}

/** Signer readiness, then a fresh confirmed account, then the quote. All refusals precede signing. */
async function begin(options:AttemptOptions,clock:Clock):Promise<{account:Account;quote:Quote}> {
  const stats=statSync(options.directory);
  if(!stats.isDirectory()||(stats.mode&0o077)!==0||stats.uid!==process.getuid!())refuse('INVALID_INPUT','Probe directory must be private');
  if(!options.accountId.startsWith(PROBE_TERMS.network+':'))refuse('POLICY_DENIED','Probe network differs');
  if(options.spentInputs.length===0)refuse('INVALID_INPUT','Earlier spent inputs are required');
  if(!options.spentInputs.every(ref=>OUT_REF.test(ref)))refuse('INVALID_INPUT','Invalid spent input reference');
  let state:string;
  try {state=(await options.signerStatus()).state;}
  catch {refuse('PROVIDER_UNAVAILABLE','Delegate signer status is unavailable');}
  if(state!=='READY')refuse('BUSY','Delegate signer is not ready');
  const account=schemas.account.parse(await options.wallet.read(options.accountId));
  if(account.accountId!==options.accountId||account.confidence!=='confirmed'||options.spentInputs.includes(account.stateRef))
    refuse('STALE_STATE','A fresh confirmed account state is required');
  if(account.policy.payTo!==PROBE_TERMS.payTo)refuse('POLICY_DENIED','Granted merchant differs');
  const quote=checkQuote(await options.requestQuote(),clock(),SIGN_MARGIN_MS);
  return {account,quote};
}

/** Records the chosen path durably before the only send. */
async function commit(options:AttemptOptions,clock:Clock,path:Marker['path'],quote:Quote,attempt:SignedAttempt,extra:Record<string,string>):Promise<Marker> {
  const current=await options.wallet.read(options.accountId);
  if(current.stateRef!==attempt.inputRef)refuse('STALE_STATE','Account changed after signing');
  checkQuote(quote,clock(),SEND_MARGIN_MS);
  const marker:Marker={path,accountId:options.accountId,purchaseId:quote.purchaseId,payTo:quote.payTo,amount:quote.amount,
    txId:attempt.txId,inputRef:attempt.inputRef,validToSlot:attempt.validToSlot,atMs:clock().toString(),...extra};
  writeNew(markerFile(options.directory,path),marker);
  return marker;
}

function readMarker(directory:string,path:Marker['path']):Marker {
  const marker=parseJson(readFileSync(markerFile(directory,path),'utf8')) as Marker;
  if(marker.path!==path||!OUT_REF.test(marker.inputRef)||!/^[0-9a-f]{64}$/.test(marker.txId)||!/^\d+$/.test(marker.validToSlot))refuse('INVALID_INPUT','Probe marker is invalid');
  return marker;
}

/** Read-only. Retired means the transaction is absent, its input unspent and its ttl passed. */
export async function reconcileProbe(observe:ProbeObserver,directory:string,path:Marker['path']='facilitator') {
  const marker=readMarker(directory,path);
  const observation=schemas.observation.parse(await observe(marker.txId,marker.inputRef,marker.validToSlot));
  const disposition=observation.kind==='included'?'included' as const:
    observation.kind==='expiredUnspent'&&BigInt(observation.depth)>=2n?'retired' as const:'held' as const;
  return {path,txId:marker.txId,disposition,observation};
}

export function classifyVerification(status:number,bytes:Uint8Array):{verdict:ProbeVerdict;invalidReason:string|null} {
  const unknown={verdict:'UNKNOWN' as const,invalidReason:null};
  if(status!==200||bytes.length>65536)return unknown;
  let value:unknown;
  try {value=parseJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));} catch {return unknown;}
  if(value===null||typeof value!=='object'||Array.isArray(value))return unknown;
  const {isValid,invalidReason}=value as {isValid?:unknown;invalidReason?:unknown};
  if(isValid===true)return invalidReason===undefined||invalidReason===null?{verdict:'PASS',invalidReason:null}:unknown;
  const reason=typeof invalidReason==='string'&&/^[a-z0-9_]{1,128}$/.test(invalidReason)?invalidReason:null;
  const definitive=isValid===false&&reason!==null&&!/(?:unavailable|lookup_failed|verification_error)$/.test(reason)&&
    /^(?:unsupported_scheme|network_mismatch|invalid_exact_cardano_(?:payload|requirements)(?:_[a-z0-9_]+)?)$/.test(reason);
  return {verdict:definitive?'FAIL':'UNKNOWN',invalidReason:reason};
}

/** Success only for this transaction on Preprod. A settle claim alone never releases the resource. */
export function classifySettlement(status:number,bytes:Uint8Array,txId:string):Omit<SettleResult,'httpStatus'|'responseSha256'> {
  const unknown={state:'unknown' as const,transaction:null,errorReason:null};
  if(status!==200||bytes.length>65536)return unknown;
  try {
    const value=readSettlement(jsonBytes(bytes)),reason=value.errorReason??null,transaction=value.transaction||null;
    const state=value.success?(transaction===txId?'success' as const:'unknown' as const):
      reason==='settlement_pending'?'pending' as const:
      reason==='exact_cardano_settlement_definitively_rejected'?'rejected' as const:'unknown' as const;
    return {state,transaction,errorReason:reason};
  } catch {return unknown;}
}

/** Read-only and repeatable: the merchant's own check of the chain and of the frozen resource bytes. */
export async function checkDelivery(observe:ProbeObserver,directory:string) {
  const marker=readMarker(directory,'facilitator');
  const frozen=parseJson(readFileSync(join(directory,'facilitator.quote.json'),'utf8')) as {quote:Quote;resource:Resource;resourceHash:string};
  const quote=schemas.quote.parse(frozen.quote);
  if(quote.purchaseId!==marker.purchaseId||quote.payTo!==marker.payTo||quote.amount!==marker.amount)refuse('INVALID_INPUT','Frozen quote differs from the marker');
  const resource=checkResource(frozen.resource,frozen.resourceHash);
  const observation=schemas.observation.parse(await observe(marker.txId,marker.inputRef,marker.validToSlot));
  const delivered=confirmedPayment(quote,observation);
  return {txId:marker.txId,kind:observation.kind,depth:observation.depth,delivered,resourceHash:frozen.resourceHash,
    resource:delivered?resource:null};
}

/** The wallet as the facilitator path sees it: current state only, and no way to submit. */
export function facilitatorWallet(wallet:WalletPort,stateRef:string):WalletPort {
  return {read:id=>wallet.read(id),preview:(id,intent,terms)=>wallet.preview(id,intent,terms),
    buildPay:(preview,ref)=>preview.stateRef===stateRef?wallet.buildPay(preview,ref):refuse('STALE_STATE','Preview is not on the current state'),
    authorizePay:(draft,preview)=>wallet.authorizePay(draft,preview),
    // The facilitator path owns these bytes: the engine can never be asked to submit them from here.
    submitDirect:async()=>refuse('POLICY_DENIED','Facilitator attempts are never submitted directly'),
    observe:(tx,ref)=>wallet.observe(tx,ref)};
}

export async function runProbe(options:ProbeOptions) {
  const clock=options.clock??systemClock,{wallet,directory}=options;
  if(existsSync(markerFile(directory,'facilitator'))||existsSync(markerFile(directory,'direct')))
    refuse('RECONCILE_REQUIRED','An attempt exists; reconcile it first');
  if(options.settle&&!/^[\x20-\x7e]{1,200}$/.test(options.settle.authorization))refuse('INVALID_INPUT','Settlement authorization reference is required');
  const {account,quote}=await begin(options,clock);
  const report=options.report();
  checkResource(report.resource,report.resourceHash);
  const fresh=facilitatorWallet(wallet,account.stateRef);
  const intent={kind:'x402' as const,resourceId:'report-v1' as const,maxAmount:PROBE_TERMS.amount};
  const {attempt,payload}=await preparePurchase(fresh,options.accountId,intent,quote,clock);
  const inspected=await inspectProof(payload as PaymentProof);
  if(inspected.txId!==attempt.txId||inspected.validToSlot!==attempt.validToSlot)refuse('SIGN_DENIED','Signed attempt identity differs');
  const body=JSON.stringify({x402Version:2,paymentPayload:payload,paymentRequirements:quote.requirements});
  const marker=await commit(options,clock,'facilitator',quote,attempt,{requestSha256:sha256(body),facilitatorProfile:options.facilitatorProfile,resourceHash:report.resourceHash});
  writeNew(join(directory,'facilitator.quote.json'),{quote,resource:report.resource,resourceHash:report.resourceHash});
  let httpStatus:number|null=null,responseSha256:string|null=null;
  let outcome:ReturnType<typeof classifyVerification>={verdict:'UNKNOWN',invalidReason:null};
  try {
    const response=await options.verify(body);
    httpStatus=response.status;responseSha256=sha256(response.body);
    outcome=classifyVerification(response.status,response.body);
  } catch { /* Sent or not is unknown. The marker stays and nothing is resent. */ }
  const verified={...marker,httpStatus,responseSha256,verifyVerdict:outcome.verdict,invalidReason:outcome.invalidReason,
    delivered:false,completedAtMs:clock().toString()};
  writeNew(markerFile(directory,'facilitator')+'.result',{...verified,settleResult:'NOT_INVOKED'});
  if(!options.settle||outcome.verdict!=='PASS')return {...verified,settleResult:'NOT_INVOKED' as const};
  // Same bytes, same broadcaster: recorded before the only settle call, which is never repeated.
  writeNew(join(directory,'facilitator.settle.json'),{txId:marker.txId,requestSha256:marker.requestSha256,
    authorization:options.settle.authorization,atMs:clock().toString()});
  let settleResult:SettleResult={state:'unknown',httpStatus:null,transaction:null,errorReason:null,responseSha256:null};
  try {
    const response=await options.settle.send(body);
    settleResult={...classifySettlement(response.status,response.body,marker.txId),httpStatus:response.status,responseSha256:sha256(response.body)};
  } catch { /* The facilitator may have broadcast. Reconcile the original txId. */ }
  const evidence={...verified,settleResult,completedAtMs:clock().toString()};
  writeNew(join(directory,'facilitator.settle.json.result'),evidence);
  return evidence;
}

/** A new direct payment with a new quote. It never reuses the bytes of a facilitator attempt. */
export async function runDirectFallback(options:FallbackOptions) {
  const clock=options.clock??systemClock,{wallet,directory}=options;
  if(!/^[\x20-\x7e]{1,200}$/.test(options.authorization))refuse('INVALID_INPUT','Lead authorization reference is required');
  if(existsSync(markerFile(directory,'direct')))refuse('RECONCILE_REQUIRED','A direct attempt exists; reconcile it first');
  let prior:Marker|null=null;
  if(existsSync(markerFile(directory,'facilitator'))){
    prior=readMarker(directory,'facilitator');
    if((await reconcileProbe(options.observe,directory)).disposition!=='retired')
      refuse('RECONCILE_REQUIRED','The facilitator attempt is not yet proven absent and expired');
  }
  const {account,quote}=await begin(options,clock);
  if(prior&&quote.purchaseId===prior.purchaseId)refuse('POLICY_DENIED','The fallback needs a new quote');
  const intent={kind:'direct' as const,amount:PROBE_TERMS.amount,payTo:PROBE_TERMS.payTo,asset:PROBE_TERMS.asset};
  const report=options.report();
  checkResource(report.resource,report.resourceHash);
  const preview=schemas.preview.parse(await wallet.preview(options.accountId,intent,null));
  if(preview.stateRef!==account.stateRef||preview.payTo!==PROBE_TERMS.payTo||preview.amount!==PROBE_TERMS.amount||preview.intent.kind!=='direct')
    refuse('STALE_STATE','Direct preview differs from the current state or terms');
  const draft=schemas.draft.parse(await wallet.buildPay(preview,preview.stateRef));
  if(draft.inputRef!==account.stateRef)refuse('STALE_STATE','Draft input is not the current state');
  const attempt=schemas.signedAttempt.parse(await wallet.authorizePay(draft,preview));
  if(attempt.inputRef!==draft.inputRef||attempt.validToSlot!==draft.validToSlot)refuse('SIGN_DENIED','Signed attempt differs from wallet draft');
  if(prior&&attempt.txId===prior.txId)refuse('POLICY_DENIED','The fallback must be a new transaction');
  const marker=await commit(options,clock,'direct',quote,attempt,{authorization:options.authorization,resourceHash:report.resourceHash});
  writeNew(join(directory,'direct.quote.json'),{quote,resource:report.resource,resourceHash:report.resourceHash});
  let submission:'acknowledged'|'unknown'='unknown';
  try {if(await wallet.submitDirect(attempt)===attempt.txId)submission='acknowledged';}
  catch { /* Outcome unknown: keep the marker and reconcile the original txId. */ }
  const evidence={...marker,submission,x402:false as const,completedAtMs:clock().toString()};
  writeNew(markerFile(directory,'direct')+'.result',evidence);
  return evidence;
}

/**
 * The merchant's release for a direct payment. Read-only on the chain; it signs and submits nothing and is not x402.
 * The bytes must hash to the value frozen with the attempt, or, for an attempt that froze nothing, to the value
 * the caller recorded from that run. One direct marker releases one resource; a repeat returns the same bytes.
 */
export async function deliverDirect(observe:ProbeObserver,directory:string,rebuilt:{resource:Resource;resourceHash:string},txId:string) {
  const marker=readMarker(directory,'direct');
  if(marker.txId!==txId)refuse('INVALID_INPUT','Transaction differs from the direct attempt');
  if(marker.payTo!==PROBE_TERMS.payTo||marker.amount!==PROBE_TERMS.amount)refuse('POLICY_DENIED','Direct attempt terms differ');
  if(marker.resourceHash!==undefined&&marker.resourceHash!==rebuilt.resourceHash)refuse('INVALID_INPUT','Resource differs from the one frozen for this attempt');
  const resource=checkResource(rebuilt.resource,rebuilt.resourceHash);
  const record=join(directory,'direct.delivery.json');
  const prior=existsSync(record)?parseJson(readFileSync(record,'utf8')) as {txId:string;resourceHash:string}:null;
  if(prior&&(prior.txId!==txId||prior.resourceHash!==rebuilt.resourceHash))refuse('INVALID_INPUT','A different delivery is already recorded');
  const observation=schemas.observation.parse(await observe(marker.txId,marker.inputRef,marker.validToSlot));
  const delivered=confirmedPayment(marker,observation);
  if(delivered&&!prior)writeNew(record,{txId,purchaseId:marker.purchaseId,resourceHash:rebuilt.resourceHash,depth:observation.depth,
    deliveredAtMs:String(Date.now()),x402:false});
  return {txId,kind:observation.kind,depth:observation.depth,delivered,resourceHash:rebuilt.resourceHash,x402:false as const,
    resource:delivered?resource:null};
}
