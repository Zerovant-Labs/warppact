// Intake and scoped reads. The ledger, reached through the injected wallet port, stays the
// authority; this layer only ever narrows what an agent may ask for.
import {randomUUID} from 'node:crypto';
import {ContractError,SCHEMA_VERSION,intentDigest,schemas,verifyReceipt} from '@warppact/v1';
import type {ActivityPage,CommercePort,ErrorCode,GatewayPort,Intent,Network,Permissions,Preview,Quote,WalletPort} from '@warppact/v1';
import {authorize,type Principal} from './auth.js';
import {createLocks,createReconciler,operationView,refuse,timed,type DirectMerchant} from './reconcile.js';
import type {Row,Store} from './store.js';

export type GatewayOptions={
  store:Store;wallet:WalletPort;commerce:CommercePort|null;network:Network;
  directMerchant?:DirectMerchant|null;
  clock?:()=>bigint;health?:()=>Promise<boolean>;finalityDepth?:bigint;portTimeoutMs?:number;
  /** Chain time of a slot. When set, nothing is signed unless this host's clock agrees with the tip. */
  slotTimeMs?:(slot:bigint)=>bigint;
  /** How often an already confirmed or failed attempt is read again until finality. 0 reads it every pass. */
  settledIntervalMs?:number;
};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ACCOUNT=/^(preprod|devnet):[0-9a-f]{56}\.5750$/;
const REFUSALS:readonly ErrorCode[]=['INVALID_INPUT','POLICY_DENIED','STALE_STATE','NOT_CONFIRMED','MIN_OUTPUT','COST_LIMIT','NETWORK_MISMATCH','SIGN_DENIED','IDEMPOTENCY_CONFLICT'];
const RETRYABLE:readonly ErrorCode[]=['PROVIDER_UNAVAILABLE','COMMERCE_UNAVAILABLE','BUSY'];

// Both callers must select the operation within their own authorization scope first.
export function storedReceipt(store:Store,network:Network,row:Row) {
  const {op_id:opId,account_id:accountId}=row;
  const receipt=store.get('SELECT * FROM receipts WHERE op_id=?',opId);
  if(!receipt)throw refuse('NOT_CONFIRMED',opId,row.open===1);
  const delivery=store.get('SELECT * FROM deliveries WHERE op_id=?',opId);
  return verifyReceipt({opId,accountId,network,stateRef:row.input_ref,txId:row.tx_id,outputIndex:receipt.output_index,
    amount:row.amount,asset:'lovelace',payTo:row.pay_to,point:{slot:receipt.slot,blockHash:receipt.block_hash},depth:receipt.depth,
    delivery:row.delivery,resourceId:row.purchase_id===null?null:'report-v1',resourceHash:delivery?.resource_hash??null,
    resource:delivery?{mediaType:delivery.media_type,bodyBase64:delivery.body_base64}:null});
}

export function createGateway(options:GatewayOptions) {
  const {store,wallet,commerce,network}=options,directMerchant=options.directMerchant??null;
  // Startup recovery assumes no other process is part-way through signing against this database.
  if(!store.exclusive)throw new Error('The gateway needs a store opened with {exclusive:true}');
  const clock=options.clock??(()=>BigInt(Date.now()));
  const portTimeoutMs=options.portTimeoutMs??60000;
  const reconciler=createReconciler({store,wallet,commerce,directMerchant,clock,portTimeoutMs,finalityDepth:options.finalityDepth??2160n});
  const locked=createLocks();
  const now=()=>new Date(Number(clock())).toISOString();

  // Startup: nothing signed was ever committed for these, so nothing can have left the process.
  for(const row of store.all("SELECT op_id FROM operations WHERE phase IN ('requested','validated')"))terminate(row.op_id,'failed','PROVIDER_UNAVAILABLE');
  // Accounts with unsettled attempts take no new work until the chain has been read once.
  const unverified=new Set<string>(store.all('SELECT DISTINCT account_id FROM operations WHERE tx_id IS NOT NULL AND settled=0').map(r=>r.account_id));

  function terminate(opId:string,phase:'rejected'|'failed',code:ErrorCode):void {
    store.run(`UPDATE operations SET phase=?,open=0,settled=1,delivery='none',error=?,updated_at=? WHERE op_id=?`,
      phase,JSON.stringify(refuse(code,opId).toJSON()),now(),opId);
  }

  /** Calls a port or parses its answer; anything unrecognised becomes the fallback code. */
  async function port<T>(fallback:ErrorCode,work:()=>Promise<unknown>,schema:{parse(x:unknown):T}):Promise<T> {
    let value:unknown;
    try{value=await timed(work(),portTimeoutMs);}
    catch(error){const code=error instanceof ContractError?error.code:fallback;throw refuse(code,null,RETRYABLE.includes(code));}
    try{return schema.parse(value);}catch{throw refuse(fallback,null,RETRYABLE.includes(fallback));}
  }

  // The signer's equivocation guard assumes local time tracks chain time (DEC-E02-SIGNER).
  function clockAgrees(slot:string):boolean {
    if(!options.slotTimeMs)return true;
    const ahead=clock()-options.slotTimeMs(BigInt(slot));
    return ahead>=-2000n&&ahead<=120000n;
  }

  function onNetwork(accountId:string):void {
    if(!ACCOUNT.test(accountId))throw refuse('INVALID_INPUT');
    if(!accountId.startsWith(network+':'))throw refuse('NETWORK_MISMATCH');
  }

  async function quoteFor(intent:Intent,intentKey:string):Promise<Quote|null> {
    if(intent.kind!=='x402')return null;
    if(!commerce)throw refuse('COMMERCE_UNAVAILABLE',null,true);
    const quote=await port('COMMERCE_UNAVAILABLE',()=>commerce.quote(intent.resourceId,intentKey),schemas.quote);
    if(quote.network!==network)throw refuse('NETWORK_MISMATCH');
    if(BigInt(quote.amount)>BigInt(intent.maxAmount)||BigInt(quote.expiresAtMs)<=clock())throw refuse('POLICY_DENIED');
    return quote;
  }

  /** A direct payment of exactly this merchant's price buys its resource. Any other payment buys nothing. */
  async function saleFor(opId:string,intent:Intent):Promise<Quote|null> {
    if(intent.kind!=='direct'||!directMerchant||intent.payTo!==directMerchant.payTo||intent.amount!==directMerchant.amount)return null;
    const sale=await port('COMMERCE_UNAVAILABLE',()=>directMerchant.quote(opId),schemas.quote);
    if(sale.purchaseId!==opId||sale.payTo!==intent.payTo||sale.amount!==intent.amount)throw refuse('COMMERCE_UNAVAILABLE');
    return sale;
  }

  async function previewFor(accountId:string,intent:Intent,quote:Quote|null):Promise<Preview> {
    const preview=await port('PROVIDER_UNAVAILABLE',()=>wallet.preview(accountId,intent,quote),schemas.preview);
    const amount=intent.kind==='direct'?intent.amount:quote!.amount;
    const payTo=intent.kind==='direct'?intent.payTo:quote!.payTo;
    const sameIntent=await intentDigest(accountId,preview.intent)===await intentDigest(accountId,intent);
    if(preview.accountId!==accountId||!sameIntent||preview.amount!==amount||preview.payTo!==payTo)throw refuse('POLICY_DENIED');
    if(BigInt(preview.expiresAtMs)<=clock())throw refuse('STALE_STATE');
    return preview;
  }

  /** requested → validated → authorized, then hand-off. Runs under the account lock. */
  async function pipeline(opId:string,accountId:string,intent:Intent,intentKey:string):Promise<void> {
    try{
      const quote=await quoteFor(intent,intentKey);
      const preview=await previewFor(accountId,intent,quote);
      const purchase=quote??await saleFor(opId,intent);
      try{
        store.run("UPDATE operations SET phase='validated',amount=?,pay_to=?,quote=?,purchase_id=?,delivery=?,updated_at=? WHERE op_id=?",
          preview.amount,preview.payTo,purchase&&JSON.stringify(purchase),purchase?.purchaseId??null,purchase?'waiting':'none',now(),opId);
      }catch(error){
        if(String(error).includes('UNIQUE'))throw refuse('IDEMPOTENCY_CONFLICT');
        throw error;
      }
      const draft=await port('PROVIDER_UNAVAILABLE',()=>wallet.buildPay(preview,preview.stateRef),schemas.draft);
      if(draft.inputRef!==preview.stateRef)throw refuse('STALE_STATE');
      if(!clockAgrees(preview.point.slot))throw refuse('PROVIDER_UNAVAILABLE');
      const attempt=await port('PROVIDER_UNAVAILABLE',()=>wallet.authorizePay(draft,preview),schemas.signedAttempt);
      if(attempt.inputRef!==draft.inputRef||attempt.validToSlot!==draft.validToSlot)throw refuse('SIGN_DENIED');
      // The signed attempt is durable before any broadcaster or merchant can receive it.
      store.run("UPDATE operations SET phase='authorized',tx_id=?,input_ref=?,valid_to_slot=?,collateral=?,signed_cbor=?,updated_at=? WHERE op_id=?",
        attempt.txId,attempt.inputRef,attempt.validToSlot,draft.collateralAtRisk,attempt.signedCborHex,now(),opId);
    }catch(error){
      const code=error instanceof ContractError?error.code:'PROVIDER_UNAVAILABLE';
      terminate(opId,REFUSALS.includes(code)?'rejected':'failed',code);
      // Terminal for this intent key, so never marked retryable.
      throw refuse(code,opId);
    }
    await reconciler.send(opId);
  }

  const blocked=(accountId:string)=>unverified.has(accountId)||
    store.get('SELECT 1 AS x FROM operations WHERE account_id=? AND (open=1 OR fenced=1) LIMIT 1',accountId)!==undefined;

  function owned(principal:Principal,accountId:string,opId:string) {
    authorize(principal,accountId,'read');
    const row=store.get('SELECT * FROM operations WHERE op_id=? AND account_id=? AND principal_id=?',opId,accountId,principal.principalId);
    if(!row)throw refuse('NOT_FOUND');
    return row;
  }

  async function request(principal:Principal,accountId:string,input:unknown,intentKey:string) {
    authorize(principal,accountId,'pay');
    onNetwork(accountId);
    const intent=schemas.intent.parse(input);
    if(typeof intentKey!=='string'||!UUID.test(intentKey))throw refuse('INVALID_INPUT');
    const digest=await intentDigest(accountId,intent);
    const {opId,created}=store.tx(()=>{
      const prior=store.get('SELECT op_id,intent_digest FROM operations WHERE account_id=? AND principal_id=? AND intent_key=?',
        accountId,principal.principalId,intentKey);
      if(prior){
        if(prior.intent_digest!==digest)throw refuse('IDEMPOTENCY_CONFLICT',prior.op_id);
        return {opId:prior.op_id as string,created:false};
      }
      if(intent.kind==='x402'&&!commerce)throw refuse('COMMERCE_UNAVAILABLE',null,true);
      if(blocked(accountId))throw refuse('BUSY',null,true);
      const id=randomUUID();
      store.run(`INSERT INTO operations(op_id,account_id,principal_id,intent_key,intent_digest,intent,mode,phase,delivery,open,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'requested',?,1,?,?)`,id,accountId,principal.principalId,intentKey,digest,JSON.stringify(intent),
        intent.kind,intent.kind==='x402'?'waiting':'none',now(),now());
      return {opId:id,created:true};
    });
    if(created)await locked(accountId,()=>pipeline(opId,accountId,intent,intentKey));
    return {operation:operationView(reconciler.load(opId)),created};
  }

  /** The ledger view with this gateway's still-unreflected reservations subtracted once. */
  async function account(accountId:string) {
    onNetwork(accountId);
    const view=await port('PROVIDER_UNAVAILABLE',()=>wallet.read(accountId),schemas.account);
    if(view.accountId!==accountId)throw refuse('PROVIDER_UNAVAILABLE',null,true);
    let held=store.all(`SELECT amount FROM operations WHERE account_id=? AND (open=1 OR fenced=1) AND amount IS NOT NULL
      AND (input_ref IS NULL OR input_ref=?)`,accountId,view.stateRef).reduce((sum,r)=>sum+BigInt(r.amount),0n);
    if(held>BigInt(view.principal))held=BigInt(view.principal);
    const spendable=BigInt(view.spendable)-held;
    return schemas.account.parse({...view,reserved:held.toString(),spendable:(spendable>0n?spendable:0n).toString()});
  }

  const scoped=(principal:Principal):GatewayPort=>({
    async getAccount(accountId){authorize(principal,accountId,'read');return account(accountId);},
    async getPermissions(accountId):Promise<Permissions>{
      authorize(principal,accountId,'read');
      const {policy}=await account(accountId);
      const active=policy.enabled&&clock()<BigInt(policy.expiryMs);
      return schemas.permissions.parse({policy,allowedKinds:active?['direct',...(commerce?['x402']:[])]:[]});
    },
    async preview(accountId,input){
      authorize(principal,accountId,'preview');onNetwork(accountId);
      const intent=schemas.intent.parse(input);
      return previewFor(accountId,intent,await quoteFor(intent,randomUUID()));
    },
    async requestPayment(accountId,intent,intentKey){return (await request(principal,accountId,intent,intentKey)).operation;},
    async getOperation(accountId,opId){return operationView(owned(principal,accountId,opId));},
    async getReceipt(accountId,opId){
      const row=owned(principal,accountId,opId);
      return storedReceipt(store,network,row);
    },
  });

  const readAt=new Map<string,bigint>();
  /** A decided attempt only needs watching for a rollback, so it does not cost a provider read every pass. */
  const due=(row:Row)=>!(['confirmed','failed'].includes(row.phase)&&row.delivery!=='waiting')||
    clock()-(readAt.get(row.op_id)??0n)>=BigInt(options.settledIntervalMs??0);

  let running:Promise<void>|null=null;
  /** One reconciliation pass; concurrent callers share it. */
  function reconcile():Promise<void> {
    return running??=(async()=>{
      const rows=store.all('SELECT op_id,account_id,phase,delivery FROM operations WHERE tx_id IS NOT NULL AND settled=0 ORDER BY serial').filter(due);
      const dark=new Set<string>();
      await Promise.all(rows.map(row=>locked(row.account_id,async()=>{
        try{if(await reconciler.reconcile(row.op_id))readAt.set(row.op_id,clock());else dark.add(row.account_id);}
        catch{dark.add(row.account_id);}
      })));
      for(const accountId of unverified)if(!dark.has(accountId))unverified.delete(accountId);
    })().finally(()=>{running=null;});
  }

  return {
    network,scoped,request,reconcile,
    /** Operations of one account, newest first, for the paired owner console. */
    activity(accountId:string,cursor:string|null):ActivityPage {
      if(cursor!==null&&!/^[1-9][0-9]{0,15}$/.test(cursor))throw refuse('INVALID_INPUT');
      const rows=store.all('SELECT * FROM operations WHERE account_id=? AND serial<? ORDER BY serial DESC LIMIT 51',
        accountId,cursor===null?Number.MAX_SAFE_INTEGER:Number(cursor));
      const page=rows.slice(0,50);
      return schemas.activity.parse({items:page.map(operationView),nextCursor:rows.length>50?String(page[49].serial):null});
    },
    async health(){
      let ready=true;
      if(options.health){try{ready=await options.health()===true;}catch{ready=false;}}
      return schemas.health.parse({service:'warppact-gateway',network,ready,schemaVersion:SCHEMA_VERSION});
    },
    /** Reconciles now and then on an interval; the returned function stops and drains. */
    start(intervalMs=5000):()=>Promise<void> {
      let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
      const tick=async()=>{
        try{await reconcile();}catch{}
        if(!stopped)timer=setTimeout(tick,intervalMs);
      };
      const first=tick();
      return async()=>{stopped=true;clearTimeout(timer);await first;await running;};
    },
  };
}
export type Gateway=ReturnType<typeof createGateway>;
