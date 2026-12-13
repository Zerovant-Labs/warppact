import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {closeSync,constants,fchmodSync,fstatSync,openSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {ContractError} from '@warppact/v1';
import type {Store} from './store.js';

export type Scope='read'|'preview'|'pay';
export type Principal={principalId:string;accountId:string;scopes:readonly Scope[]};
const SCOPES:readonly Scope[]=['read','preview','pay'];

/**
 * Creates a secret file that is never more open than its final mode, whatever the umask. It never
 * overwrites. Group and mode are settled while the file is still empty.
 */
export function writeSecretFile(path:string,content:string,options:{groupRead?:boolean;gid?:number}={}):void {
  const fd=openSync(path,'wx',0o600);
  try{
    if(options.gid!==undefined&&fstatSync(fd).gid!==options.gid)throw new Error('Secret file would belong to the wrong group');
    fchmodSync(fd,options.groupRead?0o640:0o600);
    writeFileSync(fd,content);
  }catch(error){rmSync(path,{force:true});throw error;}
  finally{closeSync(fd);}
}

/** A private file must belong to this process. A group-readable one belongs to whoever `ownerUid` names. */
export type SecretAccess={allowGroupRead?:boolean;ownerUid?:number;gid?:number};

/** Reads a protected file. The checks and the read use one descriptor, so the file cannot be swapped between them. */
export function readSecretFile(path:string,options:SecretAccess={}):Buffer {
  let fd:number;
  try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
  catch(error:any){if(error?.code==='ELOOP')throw new Error('Secret file must not be a symbolic link');throw error;}
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile())throw new Error('Secret path is not a regular file');
    if((stat.mode&(options.allowGroupRead?0o037:0o077))!==0)throw new Error('Secret file permissions are too open');
    const owner=options.ownerUid??(options.allowGroupRead?undefined:process.getuid!());
    if(owner!==undefined&&stat.uid!==owner)throw new Error('Secret file has an unexpected owner');
    if(options.gid!==undefined&&stat.gid!==options.gid)throw new Error('Secret file has an unexpected group');
    return readFileSync(fd);
  }finally{closeSync(fd);}
}

/** Reads a 32-byte hex secret from a protected file, optionally creating it first. */
export function loadSecret(path:string,options:{create?:boolean}&SecretAccess={}):Buffer {
  if(options.create){
    try{writeSecretFile(path,randomBytes(32).toString('hex'));}
    catch(error:any){if(error?.code!=='EEXIST')throw error;}
  }
  const text=readSecretFile(path,options).toString('utf8').trim();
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
