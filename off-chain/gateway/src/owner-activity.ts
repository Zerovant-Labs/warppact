// Read-only owner activity. A one-time code printed by the operator becomes a short-lived
// cookie session scoped to one account. It authorizes reads only: every ledger administration
// still needs the owner's CIP-30 signature, which never passes through this process.
import {randomBytes,randomInt} from 'node:crypto';
import {ContractError,schemas} from '@warppact/v1';
import {storedReceipt} from './operations.js';
import type {ActivityPage,GatewayPort,Network,OwnerActivityPort} from '@warppact/v1';
import {keyedHash} from './auth.js';
import {refuse} from './reconcile.js';
import type {Store} from './store.js';

const ALPHABET='23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_TTL_MS=600000n;
export const SESSION_TTL_SECONDS=900;
export const SESSION_COOKIE='wp_owner';

export function createOwnerActivity(options:{
  store:Store;pepper:Buffer;network:Network;clock?:()=>bigint;
  activity:(accountId:string,cursor:string|null)=>ActivityPage;
}) {
  const {store,pepper,network}=options;
  const clock=options.clock??(()=>BigInt(Date.now()));
  let failures:number[]=[];
  const unauthenticated=()=>new ContractError('UNAUTHENTICATED','Pairing or session is not valid');

  return {
    /** The operator allows a public descriptor locally. An account identity cannot be redefined. */
    registerAccount(input:unknown):string {
      const descriptor=schemas.descriptor.parse(input);
      if(!descriptor.accountId.startsWith(network+':'))throw refuse('NETWORK_MISMATCH');
      const text=JSON.stringify(descriptor,Object.keys(descriptor).sort());
      store.tx(()=>{
        const prior=store.get('SELECT descriptor FROM accounts WHERE account_id=?',descriptor.accountId);
        if(prior){if(prior.descriptor!==text)throw new Error('Account is already registered with a different descriptor');return;}
        store.run('INSERT INTO accounts(account_id,descriptor,registered_at) VALUES (?,?,?)',descriptor.accountId,text,new Date(Number(clock())).toISOString());
      });
      return descriptor.accountId;
    },
    createPairingCode(accountId:string):string {
      if(!store.get('SELECT 1 AS x FROM accounts WHERE account_id=?',accountId))throw refuse('NOT_FOUND');
      const code=Array.from({length:12},()=>ALPHABET[randomInt(ALPHABET.length)]).join('');
      store.run('INSERT INTO pairing_codes(mac,account_id,expires_ms) VALUES (?,?,?)',keyedHash(pepper,'pairing',code),accountId,Number(clock()+CODE_TTL_MS));
      return code;
    },
    /** Consumes a code once. Ten wrong codes in a minute pause pairing. */
    exchange(code:unknown):{session:string;accountId:string;expiresAtMs:string} {
      const now=Number(clock());
      failures=failures.filter(at=>now-at<60000);
      if(failures.length>=10)throw refuse('BUSY',null,true);
      const normalized=typeof code==='string'&&code.length<=32?code.toUpperCase().replace(/[\s-]/g,''):'';
      return store.tx(()=>{
        const mac=keyedHash(pepper,'pairing',normalized);
        const used=store.run('UPDATE pairing_codes SET used_ms=? WHERE mac=? AND used_ms IS NULL AND expires_ms>?',now,mac,now);
        if(used!==1){failures.push(now);throw unauthenticated();}
        const accountId=store.get('SELECT account_id FROM pairing_codes WHERE mac=?',mac)!.account_id as string;
        const session=randomBytes(32).toString('base64url');
        const expires=now+SESSION_TTL_SECONDS*1000;
        store.run('DELETE FROM owner_sessions WHERE expires_ms<=?',now);
        store.run('INSERT INTO owner_sessions(mac,account_id,expires_ms) VALUES (?,?,?)',keyedHash(pepper,'session',session),accountId,expires);
        return {session,accountId,expiresAtMs:String(expires)};
      });
    },
    /** Resolves the session cookie to a view that can reach only its own account. */
    session(cookieHeader:unknown):OwnerActivityPort & Pick<GatewayPort,'getReceipt'> {
      const values=typeof cookieHeader==='string'?cookieHeader.split(';').map(part=>part.trim()).filter(part=>part.startsWith(SESSION_COOKIE+'=')):[];
      if(values.length!==1)throw unauthenticated();
      const row=store.get('SELECT account_id FROM owner_sessions WHERE mac=? AND expires_ms>?',
        keyedHash(pepper,'session',values[0].slice(SESSION_COOKIE.length+1)),Number(clock()));
      if(!row)throw unauthenticated();
      const allowed=row.account_id as string;
      return {
        async accounts(){
          return store.all('SELECT descriptor FROM accounts WHERE account_id=?',allowed).map(r=>schemas.descriptor.parse(JSON.parse(r.descriptor)));
        },
        async getReceipt(accountId,opId){
          if(accountId!==allowed)throw refuse('SCOPE_DENIED');
          const operation=store.get('SELECT * FROM operations WHERE account_id=? AND op_id=?',allowed,opId);
          if(!operation)throw refuse('NOT_FOUND');
          // A historical receipt can survive rollback. Never present it as current payment proof.
          if(operation.phase!=='confirmed'&&operation.delivery!=='disputed')
            throw refuse('NOT_CONFIRMED',opId,operation.open===1);
          return storedReceipt(store,network,operation);
        },
        async activity(accountId,cursor){
          if(accountId!==allowed)throw refuse('SCOPE_DENIED');
          return options.activity(accountId,cursor);
        },
      };
    },
  };
}
export type OwnerActivity=ReturnType<typeof createOwnerActivity>;
