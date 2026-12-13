// Everything that happens to a signed attempt once it is durably committed: sending,
// chain observation, merchant delivery, same-bytes replay and rollback handling.
import {ContractError,resourceBytes,schemas,sha256} from '@warppact/v1';
import type {CommercePort,Delivery,ErrorCode,MerchantResult,Observation,Phase,Quote,WalletPort} from '@warppact/v1';
import type {Row,Store} from './store.js';

const MESSAGES:Record<ErrorCode,string>={
  INVALID_INPUT:'Invalid request',UNAUTHENTICATED:'Valid bearer token required',SCOPE_DENIED:'Credential does not permit this request',
  POLICY_DENIED:'Request is outside the granted authority',NOT_FOUND:'Not found',STALE_STATE:'Account state changed',
  BUSY:'Account has outstanding work',IDEMPOTENCY_CONFLICT:'Intent key was already used for a different intent',
  NOT_CONFIRMED:'Payment is not confirmed',MIN_OUTPUT:'Amount is below the ledger minimum',COST_LIMIT:'Cost bound exceeded',
  NETWORK_MISMATCH:'Network does not match',PROVIDER_UNAVAILABLE:'Chain provider or signer unavailable',
  COMMERCE_UNAVAILABLE:'Merchant unavailable',RECONCILE_REQUIRED:'Outcome unknown; poll this operation and do not send a new intent',
  SIGN_DENIED:'Signer refused the request',
};
/** Messages are fixed per code so driver, provider and merchant text never reaches a caller. */
export function refuse(code:ErrorCode,opId:string|null=null,retryable=false):ContractError {
  return new ContractError(code,MESSAGES[code],opId,retryable);
}

export function createLocks() {
  const tails=new Map<string,Promise<unknown>>();
  return <T>(key:string,work:()=>Promise<T>):Promise<T>=>{
    const result=(tails.get(key)??Promise.resolve()).then(work);
    const tail=result.then(()=>{},()=>{});
    tails.set(key,tail);
    void tail.then(()=>{if(tails.get(key)===tail)tails.delete(key);});
    return result;
  };
}

/** A port that never answers must not hold an account forever. A timeout is an unknown outcome. */
export function timed<T>(work:Promise<T>,ms:number):Promise<T> {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Port timed out')),ms);
    work.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
  });
}

export function operationView(row:Row) {
  return schemas.operation.parse({opId:row.op_id,accountId:row.account_id,intentKey:row.intent_key,phase:row.phase,
    txId:row.tx_id,error:row.error===null?null:JSON.parse(row.error),delivery:row.delivery,updatedAt:row.updated_at});
}

/**
 * A merchant that sells report-v1 for a plain direct payment of one fixed price. This is not x402:
 * the gateway stays the only broadcaster and the merchant never receives signed bytes.
 */
export type DirectMerchant={
  payTo:string;amount:string;
  /** Freezes the resource under this purchase ID, before anything is signed. */
  quote(purchaseId:string):Promise<Quote>;
  /** The merchant's own check of the chain. Repeatable: one purchase releases one resource. */
  release(purchaseId:string,payment:{txId:string;inputRef:string;validToSlot:string}):Promise<MerchantResult>;
};

export type ReconcilerDeps={
  store:Store;wallet:WalletPort;commerce:CommercePort|null;directMerchant:DirectMerchant|null;clock:()=>bigint;finalityDepth:bigint;portTimeoutMs:number;
};

export function createReconciler({store,wallet,commerce,directMerchant,clock,finalityDepth,portTimeoutMs}:ReconcilerDeps) {
  const now=()=>new Date(Number(clock())).toISOString();
  const load=(opId:string):Row=>store.get('SELECT * FROM operations WHERE op_id=?',opId)!;
  const confirmedOnce=(opId:string)=>store.get('SELECT 1 AS x FROM receipts WHERE op_id=?',opId)!==undefined;
  const set=(opId:string,fields:Record<string,string|number|null>)=>{
    const keys=Object.keys(fields);
    store.run(`UPDATE operations SET ${keys.map(k=>`${k}=?`)},updated_at=? WHERE op_id=?`,...Object.values(fields),now(),opId);
  };
  const event=(opId:string,name:string)=>{
    const last=store.get('SELECT event FROM delivery_events WHERE op_id=? ORDER BY id DESC LIMIT 1',opId);
    if(last?.event!==name)store.run('INSERT INTO delivery_events(op_id,event,recorded_at) VALUES (?,?,?)',opId,name,now());
  };

  /** Payment and delivery are independent; delivery is derived from the durable evidence for both. */
  function refreshDelivery(opId:string):void {
    const row=load(opId);
    const reorged=confirmedOnce(opId)&&row.phase!=='confirmed';
    const delivered=store.get('SELECT 1 AS x FROM deliveries WHERE op_id=?',opId)!==undefined;
    const disputed=reorged||store.get("SELECT 1 AS x FROM delivery_events WHERE op_id=? AND event='merchant_denied_after_delivery'",opId)!==undefined;
    let delivery:Delivery;
    if(disputed)delivery='disputed';
    else if(row.purchase_id===null)delivery='none';
    else if(delivered)delivery='delivered';
    else delivery=['failed','rejected'].includes(row.phase)?'none':'waiting';
    if(delivery!==row.delivery){set(opId,{delivery});event(opId,delivery);}
  }

  // updatedAt moves only when something changed, however often the chain is polled.
  const ambiguous=(opId:string)=>store.tx(()=>{
    if(load(opId).phase!=='reconciliation_required')
      set(opId,{phase:'reconciliation_required',settled:0,error:JSON.stringify(refuse('RECONCILE_REQUIRED',opId).toJSON())});
    refreshDelivery(opId);
  });

  /** The chain contradicts a recorded confirmation or failure: fence the account until it is resolved. */
  const contradicted=(opId:string)=>store.tx(()=>{if(!load(opId).fenced)set(opId,{fenced:1});ambiguous(opId);});

  function markSubmitted(opId:string):void {
    store.tx(()=>{if(load(opId).phase==='authorized'){set(opId,{phase:'submitted'});refreshDelivery(opId);}});
  }

  async function applyMerchant(opId:string,input:unknown):Promise<MerchantResult|null> {
    const row=load(opId);
    let result:MerchantResult;
    try{result=schemas.merchantResult.parse(input);}catch{return null;}
    if(result.purchaseId!==row.purchase_id||result.txId!==null&&result.txId!==row.tx_id){
      store.tx(()=>event(opId,'merchant_identity_mismatch'));return null;
    }
    if(result.resource!==null&&(await sha256(resourceBytes(result.resource)))!==result.resourceHash){
      store.tx(()=>event(opId,'resource_hash_mismatch'));return null;
    }
    return store.tx(()=>{
      const prior=store.get('SELECT resource_hash FROM deliveries WHERE op_id=?',opId);
      if(result.state==='delivered'){
        if(prior&&prior.resource_hash!==result.resourceHash){event(opId,'resource_conflict');return null;}
        if(!prior){
          store.run('INSERT INTO deliveries(op_id,resource_hash,media_type,body_base64,delivered_at) VALUES (?,?,?,?,?)',
            opId,result.resourceHash,result.resource!.mediaType,result.resource!.bodyBase64,now());
          event(opId,'resource_stored');
        }
      }
      if(result.state==='denied')event(opId,prior?'merchant_denied_after_delivery':'merchant_denied');
      refreshDelivery(opId);
      return result;
    });
  }

  /** Hands the committed bytes to their one broadcaster. Never throws; an unclear answer is held. */
  async function send(opId:string):Promise<void> {
    const row=load(opId);
    if(row.signed_cbor===null)return;
    const attempt={txId:row.tx_id,signedCborHex:row.signed_cbor,inputRef:row.input_ref,validToSlot:row.valid_to_slot};
    try{
      if(row.mode==='direct'){
        if(await timed(wallet.submitDirect(attempt),portTimeoutMs)!==row.tx_id)throw new Error('Broadcaster returned another transaction');
      }else{
        const result=await applyMerchant(opId,await timed(commerce!.pay(JSON.parse(row.quote),attempt),portTimeoutMs));
        if(!result||!['pending','delivered'].includes(result.state))throw new Error('Merchant did not accept the attempt');
      }
      markSubmitted(opId);
    }catch{
      if(['authorized','submitted'].includes(load(opId).phase))ambiguous(opId);
    }
  }

  function matchingOutput(row:Row,observation:Observation):string|null {
    const paid=observation.outputs.filter(o=>o.address===row.pay_to);
    return paid.length===1&&paid[0].lovelace===row.amount&&Object.keys(paid[0].assets).length===0?paid[0].index:null;
  }

  function fail(opId:string,code:ErrorCode,depth:bigint):void {
    if(load(opId).phase!=='failed')set(opId,{phase:'failed',open:0,fenced:0,error:JSON.stringify(refuse(code,opId).toJSON())});
    if(depth>=finalityDepth)set(opId,{settled:1,signed_cbor:null});
    refreshDelivery(opId);
  }

  function apply(opId:string,observation:Observation):void {
    store.tx(()=>{
      const row=load(opId),depth=BigInt(observation.depth),deep=depth>=2n;
      const success=observation.success===null?null:Number(observation.success);
      const last=store.get('SELECT kind,success FROM observations WHERE op_id=? ORDER BY id DESC LIMIT 1',opId);
      if(last?.kind!==observation.kind||last?.success!==success){
        store.run('INSERT INTO observations(op_id,kind,success,slot,block_hash,depth,outputs,recorded_at) VALUES (?,?,?,?,?,?,?,?)',
          opId,observation.kind,success,observation.point.slot,observation.point.blockHash,observation.depth,JSON.stringify(observation.outputs),now());
      }
      const wasConfirmed=confirmedOnce(opId);
      const wasSeen=wasConfirmed||['pending','confirmed'].includes(row.phase);
      // A failed attempt that shows up alive, or a confirmed one that stops being so, is a rollback.
      const reopen=()=>{if(wasConfirmed||row.phase==='failed')contradicted(opId);else ambiguous(opId);};
      const pending=()=>{
        if(wasConfirmed||row.phase==='failed'){contradicted(opId);return;}
        if(row.phase!=='pending')set(opId,{phase:'pending',error:null});
        refreshDelivery(opId);
      };
      switch(observation.kind){
        case 'included':{
          if(!observation.success){
            // A script-invalid inclusion consumes collateral and pays nobody.
            if(deep)fail(opId,'POLICY_DENIED',depth);else pending();
            return;
          }
          if(!deep){pending();return;}
          const outputIndex=matchingOutput(row,observation);
          if(outputIndex===null){reopen();return;}
          store.run(`INSERT INTO receipts(op_id,output_index,slot,block_hash,depth) VALUES (?,?,?,?,?)
            ON CONFLICT(op_id) DO UPDATE SET output_index=excluded.output_index,slot=excluded.slot,block_hash=excluded.block_hash,depth=excluded.depth`,
            opId,outputIndex,observation.point.slot,observation.point.blockHash,observation.depth);
          if(row.phase!=='confirmed')set(opId,{phase:'confirmed',open:0,fenced:0,error:null});
          refreshDelivery(opId);
          if(depth>=finalityDepth&&load(opId).delivery!=='waiting')set(opId,{settled:1,signed_cbor:null});
          return;
        }
        case 'inMempool':pending();return;
        case 'rolledBack':reopen();return;
        // Not seeing a transaction that was never seen is ordinary indexing lag.
        case 'unseen':if(wasSeen)reopen();return;
        case 'expiredUnspent':
        case 'conflicting':
          if(deep)fail(opId,'STALE_STATE',depth);else if(wasSeen)reopen();
          return;
        case 'unknown':return;
      }
    });
  }

  /** One pass over one attempt. Returns false when the chain gave no evidence. */
  async function reconcile(opId:string):Promise<boolean> {
    let row=load(opId);
    if(row.tx_id===null||row.settled)return true;
    let observation:Observation;
    try{observation=schemas.observation.parse(await timed(wallet.observe(row.tx_id,row.input_ref),portTimeoutMs));}
    catch{return false;}
    apply(opId,observation);
    row=load(opId);

    let merchant:MerchantResult|null=null;
    const delivered=store.get('SELECT 1 AS x FROM deliveries WHERE op_id=?',opId)!==undefined;
    // After a delivery, the merchant is asked again only while the payment itself is in doubt.
    if(row.mode==='x402'&&commerce&&row.phase!=='failed'&&(!delivered||row.phase!=='confirmed')){
      try{merchant=await applyMerchant(opId,await timed(commerce.lookup(row.purchase_id),portTimeoutMs));}catch{}
    }
    // A direct purchase is released only for a confirmed payment. A failed call is repeated on the next pass.
    if(row.mode==='direct'&&directMerchant&&row.purchase_id!==null&&row.phase==='confirmed'&&!delivered){
      try{
        await applyMerchant(opId,await timed(directMerchant.release(row.purchase_id,
          {txId:row.tx_id,inputRef:row.input_ref,validToSlot:row.valid_to_slot}),portTimeoutMs));
      }catch{}
    }

    // Only the identical bytes, only through their original broadcaster, only while still valid.
    if(['authorized','reconciliation_required'].includes(row.phase)&&observation.kind==='unseen'&&
       BigInt(observation.point.slot)<=BigInt(row.valid_to_slot)){
      if(row.mode==='direct')await send(opId);
      else if(merchant&&(['awaiting','unknown'].includes(merchant.state)||confirmedOnce(opId)&&merchant.state!=='denied'))await send(opId);
      else if(merchant&&['pending','delivered'].includes(merchant.state))markSubmitted(opId);
    }
    return true;
  }

  return {send,reconcile,load};
}
