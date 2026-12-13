import {closeSync,lstatSync,openSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ContractError,parseJson,schemas,type Quote,type Resource,type SignedAttempt,type MerchantResult,type Observation} from '@warppact/v1';
import {checkResource,resourceHash,confirmedPayment} from './delivery.js';

export type StoredPurchase={intentKey:string;quote:Quote;resource:Resource;resourceHash:string;attempt:SignedAttempt|null;
  txId:string|null;inputRef:string|null;validToSlot:string|null;cborHash:string|null;
  proof:unknown;proofHash:string|null;verified:boolean;settlementStarted:boolean;deliveredOnce:boolean;state:MerchantResult['state']};
export type MerchantStore={
  get(purchaseId:string):StoredPurchase|undefined;
  byIntent(intentKey:string):StoredPurchase|undefined;
  issue(intentKey:string,quote:Quote,resource:Resource):StoredPurchase;
  claim(purchaseId:string,attempt:SignedAttempt,proof:unknown):StoredPurchase;
  markVerified(purchaseId:string):void;startSettlement(purchaseId:string):void;
  record(purchaseId:string,state:MerchantResult['state'],observation?:Observation):void;
  close():void;
};
const unavailable=()=>new ContractError('COMMERCE_UNAVAILABLE','Merchant store unavailable');
const conflict=()=>new ContractError('IDEMPOTENCY_CONFLICT','Purchase or transaction already claimed');
const uuid=(s:string)=>{if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s))throw new ContractError('INVALID_INPUT','Expected purchase UUID');};

export function openMerchantStore(path:string):MerchantStore {
  let db:DatabaseSync|undefined;
  try {
    const directory=lstatSync(dirname(path));
    if(!directory.isDirectory()||directory.isSymbolicLink()||(directory.mode&0o077)!==0) throw unavailable();
    try {closeSync(openSync(path,'ax',0o600));} catch(error) {if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const file=lstatSync(path);
    if(!file.isFile()||file.isSymbolicLink()||(file.mode&0o077)!==0) throw unavailable();
    db=new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout=100; PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON');
    const version=db.prepare('PRAGMA user_version').get()?.user_version;
    if(version!==0&&version!==1&&version!==2) throw unavailable();
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS purchases (
        purchase_id TEXT PRIMARY KEY, intent_key TEXT NOT NULL UNIQUE, network TEXT NOT NULL,
        quote_json TEXT NOT NULL, resource_json TEXT NOT NULL, resource_hash TEXT NOT NULL,
        attempt_json TEXT, tx_id TEXT, input_ref TEXT, valid_to_slot TEXT, cbor_hash TEXT, proof_json TEXT, proof_hash TEXT UNIQUE,
        verified INTEGER NOT NULL DEFAULT 0, settlement_started INTEGER NOT NULL DEFAULT 0,
        delivered_once INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'awaiting',
        first_confirmation TEXT, last_observation TEXT, UNIQUE(network,tx_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS immutable_purchase BEFORE UPDATE OF purchase_id,intent_key,network,quote_json,resource_json,resource_hash ON purchases
      BEGIN SELECT RAISE(ABORT,'Immutable merchant quote'); END;
      `);
    if(version===1){
      db.exec('ALTER TABLE purchases ADD COLUMN input_ref TEXT; ALTER TABLE purchases ADD COLUMN valid_to_slot TEXT; ALTER TABLE purchases ADD COLUMN cbor_hash TEXT');
      for(const row of db.prepare('SELECT purchase_id,attempt_json FROM purchases WHERE attempt_json IS NOT NULL').all()){
        const attempt=schemas.signedAttempt.parse(parseJson(String(row.attempt_json)));
        db.prepare('UPDATE purchases SET input_ref=?,valid_to_slot=?,cbor_hash=? WHERE purchase_id=?').run(attempt.inputRef,attempt.validToSlot,resourceHash(Buffer.from(attempt.signedCborHex,'hex')),String(row.purchase_id));
      }
      db.exec("UPDATE purchases SET attempt_json=NULL,proof_json=NULL WHERE delivered_once=1 OR state='denied'");
    }
    db.exec('PRAGMA user_version=2; COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {try{db?.close();}catch{}throw unavailable();}
  const database=db;
  const read=(row:Record<string,unknown>|undefined):StoredPurchase|undefined=>{
    if(!row)return undefined;
    const quote=schemas.quote.parse(parseJson(String(row.quote_json)));
    const resource=checkResource(parseJson(String(row.resource_json)) as Resource,String(row.resource_hash));
    return {intentKey:String(row.intent_key),quote,resource,resourceHash:String(row.resource_hash),
      attempt:row.attempt_json===null?null:schemas.signedAttempt.parse(parseJson(String(row.attempt_json))),
      txId:row.tx_id===null?null:String(row.tx_id),inputRef:row.input_ref===null?null:String(row.input_ref),
      validToSlot:row.valid_to_slot===null?null:String(row.valid_to_slot),cborHash:row.cbor_hash===null?null:String(row.cbor_hash),
      proof:row.proof_json===null?null:parseJson(String(row.proof_json)),proofHash:row.proof_hash===null?null:String(row.proof_hash),
      verified:row.verified===1,settlementStarted:row.settlement_started===1,deliveredOnce:row.delivered_once===1,
      state:schemas.merchantResult.parse({purchaseId:quote.purchaseId,txId:row.tx_id,state:row.state,resourceHash:null,resource:null,
        ...(row.state==='delivered'?{resourceHash:String(row.resource_hash),resource}: {})}).state};
  };
  const guard=<T>(work:()=>T):T=>{try{return work();}catch(error){if(error instanceof ContractError)throw error;throw unavailable();}};
  const tx=<T>(work:()=>T):T=>guard(()=>{database.exec('BEGIN IMMEDIATE');try{const result=work();database.exec('COMMIT');return result;}catch(error){database.exec('ROLLBACK');throw error;}});
  const get=(id:string)=>guard(()=>{uuid(id);return read(database.prepare('SELECT * FROM purchases WHERE purchase_id=?').get(id));});
  const required=(id:string)=>{const row=get(id);if(!row)throw new ContractError('NOT_FOUND','Unknown merchant purchase');return row;};
  let closed=false;
  return {
    get,
    byIntent(key){return guard(()=>{uuid(key);return read(database.prepare('SELECT * FROM purchases WHERE intent_key=?').get(key));});},
    issue(key,quote,resource){return tx(()=>{
      uuid(key);const existing=read(database.prepare('SELECT * FROM purchases WHERE intent_key=?').get(key));if(existing)return existing;
      schemas.quote.parse(quote);const bytes=Buffer.from(resource.bodyBase64,'base64'),hash=resourceHash(bytes);checkResource(resource,hash);
      database.prepare('INSERT INTO purchases(purchase_id,intent_key,network,quote_json,resource_json,resource_hash) VALUES(?,?,?,?,?,?)')
        .run(quote.purchaseId,key,quote.network,JSON.stringify(quote),JSON.stringify(resource),hash);
      return required(quote.purchaseId);
    });},
    claim(id,attempt,proof){return tx(()=>{
      const row=required(id);schemas.signedAttempt.parse(attempt);
      const encoded=JSON.stringify(proof),hash=resourceHash(new TextEncoder().encode(encoded));
      if(encoded.length>98304)throw new ContractError('INVALID_INPUT','Payment proof too large');
      const cborHash=resourceHash(Buffer.from(attempt.signedCborHex,'hex'));
      if(row.txId){if(row.txId!==attempt.txId||row.inputRef!==attempt.inputRef||row.cborHash!==cborHash||row.validToSlot!==attempt.validToSlot||row.proofHash!==hash)throw conflict();return row;}
      const used=database.prepare('SELECT purchase_id FROM purchases WHERE (network=? AND tx_id=?) OR proof_hash=?').get(row.quote.network,attempt.txId,hash);
      if(used)throw conflict();
      database.prepare("UPDATE purchases SET attempt_json=?,tx_id=?,input_ref=?,valid_to_slot=?,cbor_hash=?,proof_json=?,proof_hash=?,state='unknown' WHERE purchase_id=?")
        .run(JSON.stringify(attempt),attempt.txId,attempt.inputRef,attempt.validToSlot,cborHash,encoded,hash,id);
      return required(id);
    });},
    markVerified(id){tx(()=>{required(id);database.prepare('UPDATE purchases SET verified=1 WHERE purchase_id=?').run(id);});},
    startSettlement(id){tx(()=>{const row=required(id);if(!row.verified||!row.attempt)throw unavailable();database.prepare("UPDATE purchases SET settlement_started=1,state='pending' WHERE purchase_id=?").run(id);});},
    record(id,state,observation){const retired=tx(()=>{
      const row=required(id);
      if(!['awaiting','pending','delivered','denied','unknown'].includes(state))throw unavailable();
      if(state==='delivered'&&(!row.verified||!row.settlementStarted||!observation||!confirmedPayment(row.quote,observation)))throw unavailable();
      const encoded=observation?JSON.stringify(schemas.observation.parse(observation)):null;
      database.prepare("UPDATE purchases SET state=?,delivered_once=MAX(delivered_once,?),first_confirmation=COALESCE(first_confirmation,?),last_observation=?,attempt_json=CASE WHEN ? IN ('delivered','denied') THEN NULL ELSE attempt_json END,proof_json=CASE WHEN ? IN ('delivered','denied') THEN NULL ELSE proof_json END WHERE purchase_id=?")
        .run(state,state==='delivered'?1:0,state==='delivered'?encoded:null,encoded,state,state,id);
      return (state==='delivered'||state==='denied')&&row.attempt!==null;
    });if(retired)guard(()=>database.exec('PRAGMA wal_checkpoint(TRUNCATE)'));},
    close(){if(!closed){closed=true;database.close();}},
  };
}
