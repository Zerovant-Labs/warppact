import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {closeSync,openSync,readFileSync,statSync,writeSync} from 'node:fs';
import {ContractError} from '@warppact/v1';
import type {Store} from './store.js';

export type Scope='read'|'preview'|'pay';
export type Principal={principalId:string;accountId:string;scopes:readonly Scope[]};
const SCOPES:readonly Scope[]=['read','preview','pay'];

/** Reads a 32-byte hex secret from a protected file, optionally creating it first. */
export function loadSecret(path:string,options:{create?:boolean;allowGroupRead?:boolean}={}):Buffer {
  if(options.create){
    try{const fd=openSync(path,'wx',0o600);writeSync(fd,randomBytes(32).toString('hex'));closeSync(fd);}
    catch(error:any){if(error?.code!=='EEXIST')throw error;}
  }
  const stat=statSync(path);
  if(!stat.isFile()||(stat.mode&(options.allowGroupRead?0o037:0o077))!==0)throw new Error('Secret file permissions are too open');
  const text=readFileSync(path,'utf8').trim();
  if(!/^[0-9a-f]{64}$/.test(text))throw new Error('Secret file has an invalid format');
  return Buffer.from(text,'hex');
}

export const keyedHash=(key:Buffer,domain:string,value:string):Buffer=>createHmac('sha256',key).update(`${domain}\n${value}`).digest();
export const equalBytes=(a:Uint8Array,b:Uint8Array):boolean=>a.length===b.length&&timingSafeEqual(a,b);

const unauthenticated=()=>new ContractError('UNAUTHENTICATED','Valid bearer token required');
const denied=()=>new ContractError('SCOPE_DENIED','Credential does not permit this request');

export function createAuth(store:Store,pepper:Buffer,clock:()=>bigint) {
  const now=()=>new Date(Number(clock())).toISOString();
  const principalRow=(id:string)=>store.get('SELECT account_id,scopes FROM principals WHERE principal_id=?',id);
  return {
    /** A principal's account and scopes are fixed; rotation issues new tokens for the same principal. */
    registerPrincipal(principalId:string,accountId:string,scopes:readonly string[]):void {
      if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(principalId))throw new Error('Invalid principal identifier');
      if(!/^(preprod|devnet):[0-9a-f]{56}\.5750$/.test(accountId))throw new Error('Invalid account identity');
      if(!scopes.length||scopes.some(s=>!SCOPES.includes(s as Scope)))throw new Error('Scopes must be drawn from read, preview, pay');
      const normalized=SCOPES.filter(s=>scopes.includes(s)).join(',');
      store.tx(()=>{
        const prior=principalRow(principalId);
        if(prior){
          if(prior.account_id!==accountId||prior.scopes!==normalized)throw new Error('Principal already exists with a different grant');
          return;
        }
        store.run('INSERT INTO principals(principal_id,account_id,scopes,created_at) VALUES (?,?,?,?)',principalId,accountId,normalized,now());
      });
    },
    /** The token is returned once and only its keyed hash is kept. */
    issueToken(principalId:string):{tokenId:string;token:string} {
      if(!principalRow(principalId))throw new Error('Unknown principal');
      const tokenId=randomBytes(8).toString('hex');
      const token=`wp1.${tokenId}.${randomBytes(32).toString('base64url')}`;
      store.run('INSERT INTO tokens(token_id,principal_id,mac,created_at) VALUES (?,?,?,?)',tokenId,principalId,keyedHash(pepper,'token',token),now());
      return {tokenId,token};
    },
    revokeToken(tokenId:string):boolean {
      return store.run('UPDATE tokens SET revoked_at=? WHERE token_id=? AND revoked_at IS NULL',now(),tokenId)===1;
    },
    authenticate(header:unknown):Principal {
      const match=typeof header==='string'?/^Bearer (wp1\.([0-9a-f]{16})\.[A-Za-z0-9_-]{43})$/.exec(header):null;
      if(!match)throw unauthenticated();
      const row=store.get('SELECT t.mac,t.revoked_at,t.principal_id,p.account_id,p.scopes FROM tokens t JOIN principals p USING (principal_id) WHERE t.token_id=?',match[2]);
      // The comparison runs even for an unknown token ID.
      const matches=equalBytes(keyedHash(pepper,'token',match[1]),row?row.mac:Buffer.alloc(32));
      if(!row||!matches||row.revoked_at!==null)throw unauthenticated();
      return {principalId:row.principal_id,accountId:row.account_id,scopes:row.scopes.split(',')};
    },
  };
}

export function authorize(principal:Principal,accountId:string,scope:Scope):void {
  if(principal.accountId!==accountId||!principal.scopes.includes(scope))throw denied();
}
