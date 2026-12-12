// The privileged side of the signer socket. It runs as its own process (and, for live use, its
// own OS user). The backend that holds the delegate key and verifies the transaction body is
// injected; without one the worker refuses every request.
import {randomBytes} from 'node:crypto';
import {chmodSync,lstatSync,rmSync,statSync} from 'node:fs';
import {createConnection,createServer,type Socket} from 'node:net';
import {dirname} from 'node:path';
import {ContractError,schemas} from '@warppact/v1';
import type {ErrorCode,WalletPort} from '@warppact/v1';
import {refuse} from './reconcile.js';
import {frames,ipcMac,requireIpcSecret,validMac} from './signer-ipc.js';

export type SignerBackend=Pick<WalletPort,'authorizePay'>;
export type SignerWorkerOptions={
  socketPath:string;secret:Buffer;backend:SignerBackend|null;
  /** The only accounts this signer will ever sign for. */
  accounts:ReadonlySet<string>;
  clock?:()=>bigint;timeoutMs?:number;
  /** 0o660 lets a gateway running as another user in the same group connect. */
  socketMode?:0o600|0o660;
};

async function clearStaleSocket(path:string):Promise<void> {
  let stat;
  try{stat=lstatSync(path);}catch(error:any){if(error?.code==='ENOENT')return;throw error;}
  if(!stat.isSocket())throw new Error('Signer socket path is occupied by another file');
  const live=await new Promise<boolean>(resolve=>{
    const probe=createConnection(path);
    probe.on('connect',()=>{probe.destroy();resolve(true);});
    probe.on('error',()=>resolve(false));
  });
  if(live)throw new Error('Another signer is already listening');
  rmSync(path);
}

export async function startSignerWorker(options:SignerWorkerOptions):Promise<{close():Promise<void>}> {
  requireIpcSecret(options.secret);
  const parent=statSync(dirname(options.socketPath));
  if((parent.mode&0o027)!==0)throw new Error('Signer socket directory is open to other users');
  if(parent.uid!==process.getuid!())throw new Error('Signer socket directory belongs to another user');
  await clearStaleSocket(options.socketPath);
  const clock=options.clock??(()=>BigInt(Date.now()));
  const busy=new Set<string>();

  async function authorize(request:Record<string,unknown>) {
    if(Object.keys(request).length!==4||request.v!==1||request.method!=='authorizePay')throw refuse('SIGN_DENIED');
    const draft=schemas.draft.parse(request.draft),preview=schemas.preview.parse(request.preview);
    if(!options.accounts.has(preview.accountId)||draft.inputRef!==preview.stateRef)throw refuse('SIGN_DENIED');
    if(BigInt(preview.expiresAtMs)<=clock())throw refuse('STALE_STATE');
    if(!options.backend)throw refuse('PROVIDER_UNAVAILABLE');
    if(busy.has(preview.accountId))throw refuse('BUSY');
    busy.add(preview.accountId);
    try{
      const attempt=schemas.signedAttempt.parse(await options.backend.authorizePay(draft,preview));
      if(attempt.inputRef!==draft.inputRef||attempt.validToSlot!==draft.validToSlot)throw refuse('SIGN_DENIED');
      return attempt;
    }finally{busy.delete(preview.accountId);}
  }

  const open=new Set<Socket>();
  const server=createServer(socket=>{
    open.add(socket);socket.on('close',()=>open.delete(socket));
    const channel=frames(socket,options.timeoutMs??30000);
    const nonce=randomBytes(32).toString('hex');
    channel.write({v:1,nonce});
    void (async()=>{
      const {mac,...request}=await channel.read();
      // An unauthenticated peer learns nothing, not even a refusal code.
      if(!validMac(ipcMac(options.secret,'request',nonce,request),mac)){socket.destroy();return;}
      let response:Record<string,unknown>;
      try{response={v:1,ok:true,attempt:await authorize(request)};}
      catch(error){
        const code:ErrorCode=error instanceof ContractError?error.code:'PROVIDER_UNAVAILABLE';
        response={v:1,ok:false,code};
      }
      channel.write({...response,mac:ipcMac(options.secret,'response',nonce,response)});
      socket.end();
    })().catch(()=>socket.destroy());
  });
  server.maxConnections=8;
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    // listen() binds before it returns, so under this umask the socket is born no wider than 0600.
    const umask=process.umask(0o177);
    try{server.listen(options.socketPath,resolve);}finally{process.umask(umask);}
  });
  chmodSync(options.socketPath,options.socketMode??0o600);
  return {
    close:()=>new Promise<void>(resolve=>{server.close(()=>resolve());for(const socket of open)socket.destroy();}),
  };
}
