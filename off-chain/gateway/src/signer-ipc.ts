// Gateway side of the signer socket, plus what both ends share: framing, the IPC secret and the
// startup preflight. The protocol has one method, which takes a typed draft and preview. It
// cannot sign arbitrary bytes.
import {randomBytes} from 'node:crypto';
import {lstatSync,statSync} from 'node:fs';
import {createConnection,type Socket} from 'node:net';
import {dirname,join} from 'node:path';
import {ContractError,HTTP_STATUS,parseJson,schemas} from '@warppact/v1';
import type {ErrorCode,WalletPort} from '@warppact/v1';
import {equalBytes,keyedHash,loadSecret,readSecretFile,writeSecretFile} from './auth.js';
import {refuse} from './reconcile.js';

export const MAX_FRAME=131072;

/** Newline-delimited JSON with a hard size bound and a deadline for the whole exchange. */
export function frames(socket:Socket,timeoutMs:number) {
  let buffer='',failure:Error|null=null,waiting:(()=>void)|null=null;
  const stop=(error:Error)=>{failure??=error;socket.destroy();waiting?.();};
  const timer=setTimeout(()=>stop(new Error('Signer socket timed out')),timeoutMs);
  socket.setEncoding('utf8');
  socket.on('data',(chunk:string)=>{
    buffer+=chunk;
    if(Buffer.byteLength(buffer)>MAX_FRAME+1)stop(new Error('Signer frame too large'));
    waiting?.();
  });
  socket.on('error',error=>{failure??=error;waiting?.();});
  socket.on('close',()=>{clearTimeout(timer);failure??=new Error('Signer socket closed');waiting?.();});
  return {
    async read():Promise<Record<string,unknown>>{
      for(;;){
        const end=buffer.indexOf('\n');
        if(end>=0){
          const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
          const value=parseJson(line);
          if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid signer frame');
          return value as Record<string,unknown>;
        }
        if(failure)throw failure;
        await new Promise<void>(resolve=>{waiting=resolve;});
        waiting=null;
      }
    },
    write(value:unknown):void{socket.write(JSON.stringify(value)+'\n');},
  };
}

export const ipcMac=(secret:Buffer,direction:'request'|'response',nonce:string,payload:unknown):string=>
  keyedHash(secret,`signer-${direction}`,`${nonce}\n${JSON.stringify(payload)}`).toString('hex');

export function validMac(expected:string,actual:unknown):boolean {
  return typeof actual==='string'&&equalBytes(Buffer.from(expected),Buffer.from(actual));
}

/** An empty or short key would let anyone who reaches the socket authenticate. */
export function requireIpcSecret(secret:Buffer):void {
  if(!Buffer.isBuffer(secret)||secret.length!==32)throw new Error('IPC secret must be 32 bytes');
}

/** Run by the signer user. The IPC group of its directory can read the file; nobody else can. */
export function createIpcSecret(path:string):void {
  const parent=statSync(dirname(path));
  if(parent.uid!==process.getuid!()||(parent.mode&0o7777)!==0o2750){
    throw new Error('Create the IPC secret as the signer user, inside its mode 02750 directory');
  }
  writeSecretFile(path,randomBytes(32).toString('hex'),{groupRead:true,gid:parent.gid});
}

export type SignerLayout={
  signerUid:number;gatewayUid:number;agentUid:number;
  /** Made for this socket alone: supplementary for the gateway, nobody's primary group. */
  ipcGid:number;
  /** Holds signer.sock and ipc.key. */
  directory:string;
};
export type ProcessIdentity={uid:number;gid:number;groups:number[];env:Record<string,string|undefined>};

// The signer gets an exact environment. The gateway is refused the other roles' credentials.
const SIGNER_ENV=new Set(['HOME','LANG','LOGNAME','PATH','TMPDIR','USER','__CF_USER_TEXT_ENCODING',
  'WP_DELEGATE_KEY_FILE','WP_MANIFEST','WP_MODE','WP_NETWORK','WP_RUNTIME_DIR','WP_SIGNER_SOCKET']);
const GATEWAY_REFUSED=new Set(['WP_AGENT_TOKEN_FILE','WP_DELEGATE_KEY_FILE','WP_PAIRING_FILE',
  'DYLD_INSERT_LIBRARIES','DYLD_LIBRARY_PATH','LD_LIBRARY_PATH','LD_PRELOAD','NODE_OPTIONS','NODE_PATH']);

const ownIdentity=():ProcessIdentity=>({uid:process.getuid!(),gid:process.getgid!(),groups:process.getgroups!(),env:process.env});

/**
 * Startup preflight for the live signer and gateway (E04-T02). It throws before any credential is
 * used and returns the bytes it checked. It cannot see other users' group memberships: that the
 * agent is outside the IPC group stays a provisioning check.
 */
export function prepareSignerEnvironment(role:'signer'|'gateway',layout:SignerLayout,self:ProcessIdentity=ownIdentity()):
  {ipcSecret:Buffer;delegateKey:Buffer|null} {
  const refused=(reason:string)=>new Error(`Signer environment refused: ${reason}`);
  const {signerUid,gatewayUid,agentUid,ipcGid,directory}=layout;
  const users=[signerUid,gatewayUid,agentUid];
  if(!users.every(uid=>Number.isInteger(uid)&&uid>0)||new Set(users).size!==3){
    throw refused('signer, gateway and agent need three different non-root users');
  }
  if(self.uid!==(role==='signer'?signerUid:gatewayUid))throw refused(`not running as the ${role} user`);
  if(!Number.isInteger(ipcGid)||ipcGid<=0||ipcGid===self.gid)throw refused('the IPC group must be dedicated, not root or a primary group');
  if(role==='gateway'&&!self.groups.includes(ipcGid))throw refused('not a member of the IPC group');
  // Names only: an error must never carry a value.
  const inherited=Object.keys(self.env).find(name=>role==='signer'?!SIGNER_ENV.has(name):GATEWAY_REFUSED.has(name));
  if(inherited)throw refused(`inherited ${inherited}`);

  const found=lstatSync(directory);
  if(!found.isDirectory()||found.uid!==signerUid||found.gid!==ipcGid||(found.mode&0o7777)!==0o2750){
    throw refused('the signer directory must belong to signer:IPC group with mode 02750');
  }
  const ipcSecret=loadSecret(join(directory,'ipc.key'),{allowGroupRead:true,ownerUid:signerUid,gid:ipcGid});
  if(role==='gateway')return {ipcSecret,delegateKey:null};

  const keyFile=self.env.WP_DELEGATE_KEY_FILE;
  if(!keyFile)throw refused('WP_DELEGATE_KEY_FILE is not set');
  const parent=statSync(dirname(keyFile));
  if(parent.uid!==signerUid||(parent.mode&0o022)!==0)throw refused('the delegate key is replaceable by another user');
  const delegateKey=readSecretFile(keyFile,{ownerUid:signerUid});
  // The format belongs to the engine's backend; a blank file is invalid in any format.
  if(!delegateKey.toString('utf8').trim())throw refused('the delegate key file is empty');
  return {ipcSecret,delegateKey};
}

export function createSignerClient(options:{socketPath:string;secret:Buffer;timeoutMs?:number}):Pick<WalletPort,'authorizePay'> {
  requireIpcSecret(options.secret);
  return {
    async authorizePay(draft,preview){
      const request={v:1,method:'authorizePay',draft:schemas.draft.parse(draft),preview:schemas.preview.parse(preview)};
      const socket=createConnection(options.socketPath);
      const channel=frames(socket,options.timeoutMs??30000);
      try{
        const hello=await channel.read();
        if(hello.v!==1||typeof hello.nonce!=='string'||!/^[0-9a-f]{64}$/.test(hello.nonce))throw new Error('Unexpected signer greeting');
        channel.write({...request,mac:ipcMac(options.secret,'request',hello.nonce,request)});
        const {mac,...response}=await channel.read();
        if(!validMac(ipcMac(options.secret,'response',hello.nonce,response),mac))throw refuse('SIGN_DENIED');
        if(response.ok!==true){
          throw refuse(Object.hasOwn(HTTP_STATUS,String(response.code))?response.code as ErrorCode:'SIGN_DENIED');
        }
        return schemas.signedAttempt.parse(response.attempt);
      }catch(error){
        // Nothing has been broadcast: a lost signer answer leaves no bytes anywhere to send.
        throw error instanceof ContractError?error:refuse('PROVIDER_UNAVAILABLE');
      }finally{socket.destroy();}
    },
  };
}
