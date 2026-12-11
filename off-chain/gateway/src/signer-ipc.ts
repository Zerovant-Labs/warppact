// Gateway side of the signer socket, plus the framing both ends share. The protocol has one
// method, which takes a typed draft and preview. It cannot sign arbitrary bytes.
import {createConnection,type Socket} from 'node:net';
import {ContractError,HTTP_STATUS,parseJson,schemas} from '@warppact/v1';
import type {ErrorCode,WalletPort} from '@warppact/v1';
import {equalBytes,keyedHash} from './auth.js';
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

export function createSignerClient(options:{socketPath:string;secret:Buffer;timeoutMs?:number}):Pick<WalletPort,'authorizePay'> {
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
