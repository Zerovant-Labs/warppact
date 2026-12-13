import {ContractError,enterpriseAddress,HTTP_STATUS,parseJson,schemas,sha256,type Account,type Descriptor,type Draft,type OwnerPort} from '@warppact/v1';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {ownerPage} from './owner-page.js';
import type {Network} from '@warppact/v1';

export type OwnerHandlerOptions={
  origin:string;operatorCode:string;ownerKeyHash:string;owner:OwnerPort;descriptors:Descriptor[];clock:()=>bigint;
  discover?:(descriptor:Descriptor)=>Promise<Account>;
  descriptorForDraft?:(draft:Draft)=>Promise<Descriptor>;
};
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
const denied=()=>new ContractError('SCOPE_DENIED','Owner session does not permit this request');
export function createOwnerHandler(options:OwnerHandlerOptions):(request:Request)=>Promise<Response> {
  const origin=new URL(options.origin);
  if (origin.origin!==options.origin || origin.protocol!=='http:' || origin.hostname!=='127.0.0.1' ||
      !/^[0-9a-f]{64}$/.test(options.operatorCode)) throw new ContractError('INVALID_INPUT','Invalid local owner service configuration');
  enterpriseAddress(options.ownerKeyHash);
  const descriptors=new Map(options.descriptors.map(input=>{const d=structuredClone(schemas.descriptor.parse(input));return [d.accountId,d];}));
  if ([...descriptors.values()].some(d=>d.ownerKeyHash!==options.ownerKeyHash)) throw new ContractError('INVALID_INPUT','Owner descriptor scope mismatch');
  const sessions=new Map<string,{expires:bigint;descriptors:Map<string,Descriptor>}>();
  const encoder=new TextEncoder();
  const pairKey=crypto.subtle.generateKey({name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const pairProof=pairKey.then(key=>crypto.subtle.sign('HMAC',key,encoder.encode(options.operatorCode)));
  let attempts=0,resetAt=0n,paired=false;
  const sameDescriptor=(left:Descriptor|undefined,right:Descriptor)=>!!left && Object.keys(left).every(key=>left[key as keyof Descriptor]===right[key as keyof Descriptor]);
  const json=(value:unknown,status=200,extra:Record<string,string>={})=>new Response(JSON.stringify(value),{status,headers:{
    'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',
    'x-frame-options':'DENY','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",...extra}});
  async function body(request:Request):Promise<unknown> {
    if (request.headers.get('content-type')?.split(';')[0]!=='application/json') throw new ContractError('INVALID_INPUT','Expected JSON request');
    const bytes=new Uint8Array(await request.arrayBuffer());
    if (bytes.length>65536) throw new ContractError('INVALID_INPUT','Request is too large');
    let text:string;
    try {text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch {throw new ContractError('INVALID_INPUT','Expected UTF-8 JSON request');}
    return parseJson(text);
  }
  return async request=>{
    try {
      const url=new URL(request.url);
      if (url.origin!==origin.origin || request.headers.get('host')!==origin.host ||
          request.method==='POST' && request.headers.get('origin')!==origin.origin) throw denied();
      if (request.method==='POST' && url.pathname==='/owner/v1/session') {
        if (paired) throw new ContractError('UNAUTHENTICATED','Owner pairing refused');
        const now=options.clock();
        if (now>=resetAt) {attempts=0;resetAt=now+60000n;}
        if (++attempts>5) throw new ContractError('BUSY','Owner pairing temporarily unavailable');
        const input=await body(request);
        const code=input && typeof input==='object' && Object.keys(input).length===1 && 'code' in input ? input.code : null;
        if (typeof code!=='string' || code.length>128 || !await crypto.subtle.verify('HMAC',await pairKey,await pairProof,encoder.encode(code))) {
          throw new ContractError('UNAUTHENTICATED','Owner pairing refused');
        }
        if (paired) throw new ContractError('UNAUTHENTICATED','Owner pairing refused');
        paired=true;
        const token=randomToken();sessions.set(await sha256(token),{expires:now+600000n,descriptors:new Map(descriptors)});
        return json({ready:true},200,{'set-cookie':`wp_owner=${token}; HttpOnly; SameSite=Strict; Path=/owner/v1; Max-Age=600`});
      }
      const cookies=(request.headers.get('cookie')??'').split(';').map(part=>part.trim()).filter(part=>part.startsWith('wp_owner='));
      const token=cookies.length===1?cookies[0].slice(9):'';
      const session=/^[0-9a-f]{64}$/.test(token)?sessions.get(await sha256(token)):undefined;
      if (!session || session.expires<=options.clock()) {
        throw new ContractError('UNAUTHENTICATED','Owner session required');
      }
      if (request.method==='GET' && url.pathname==='/owner/v1/accounts') return json([...session.descriptors.values()]);
      const accountPath=/^\/owner\/v1\/accounts\/([^/]+)$/.exec(url.pathname);
      if (request.method==='GET' && accountPath) {
        const id=decodeURIComponent(accountPath[1]);if (!session.descriptors.has(id)) throw denied();
        return json(schemas.account.parse(await options.owner.read(id)));
      }
      if (request.method==='POST' && url.pathname==='/owner/v1/descriptors') {
        const descriptor=schemas.descriptor.parse(await body(request));
        if (!sameDescriptor(session.descriptors.get(descriptor.accountId),descriptor)) throw denied();
        if (!options.discover) throw new ContractError('PROVIDER_UNAVAILABLE','Descriptor discovery is unavailable');
        const account=schemas.account.parse(await options.discover(descriptor));
        if (account.accountId!==descriptor.accountId || account.ownerKeyHash!==descriptor.ownerKeyHash) throw denied();
        return json(account);
      }
      if (request.method==='POST' && url.pathname==='/owner/v1/descriptor-candidate') {
        const draft=schemas.draft.parse(await body(request));
        if (!options.descriptorForDraft) throw new ContractError('PROVIDER_UNAVAILABLE','Descriptor export is unavailable');
        const descriptor=schemas.descriptor.parse(await options.descriptorForDraft(draft));
        if (descriptor.ownerKeyHash!==options.ownerKeyHash || descriptor.seedRef!==draft.inputRef) throw denied();
        session.descriptors.set(descriptor.accountId,structuredClone(descriptor));return json(descriptor);
      }
      if (request.method==='POST' && url.pathname==='/owner/v1/build') {
        const input=schemas.ownerBuildRequest.parse(await body(request));
        if (input.descriptor) {
          if (!sameDescriptor(session.descriptors.get(input.descriptor.accountId),input.descriptor)) throw denied();
        }
        if (input.ownerAction.kind==='Create' && input.ownerAction.ownerKeyHash!==options.ownerKeyHash) throw denied();
        return json(schemas.ownerBuildResult.parse(await options.owner.build(input)));
      }
      throw new ContractError('NOT_FOUND','Owner route not found');
    } catch (error) {
      const safe=error instanceof ContractError?error:new ContractError('PROVIDER_UNAVAILABLE','Owner service is unavailable');
      return json(safe.toJSON(),HTTP_STATUS[safe.code]);
    }
  };
}

export async function listenOwner(options:Omit<OwnerHandlerOptions,'origin'> & {port?:number;network:Network;browserBundle?:string;health?:()=>Promise<boolean>}):Promise<{origin:string;close:()=>Promise<void>}> {
  if (!['preprod','devnet'].includes(options.network) || options.descriptors.some(d=>!d.accountId.startsWith(options.network+':'))) throw new ContractError('NETWORK_MISMATCH','Owner service network mismatch');
  let bundle=options.browserBundle;
  if (bundle===undefined) {
    try {bundle=await readFile(new URL('./browser.bundle.js',import.meta.url),'utf8');}
    catch {throw new ContractError('PROVIDER_UNAVAILABLE','Owner browser bundle is unavailable; build the engine first');}
  }
  if (!bundle || bundle.length>2*1024*1024) throw new ContractError('PROVIDER_UNAVAILABLE','Owner browser bundle is unavailable');
  let origin='',handler:ReturnType<typeof createOwnerHandler>|null=null;
  const server=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:5000,keepAliveTimeout:1000},async(incoming,outgoing)=>{
    try {
      if (!handler || incoming.headers.host!==new URL(origin).host || incoming.method!=='GET' && incoming.headers.origin!==origin) throw denied();
      const chunks:Uint8Array[]=[];let length=0;
      for await (const chunk of incoming) {
        const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);length+=bytes.length;
        if (length>65536) throw new ContractError('INVALID_INPUT','Request is too large');chunks.push(bytes);
      }
      const headers=new Headers();for (const [key,value] of Object.entries(incoming.headers)) if (value!==undefined) headers.set(key,Array.isArray(value)?value.join(','):value);
      const url=new URL(incoming.url??'/',origin);
      if (url.origin!==origin) throw denied();
      let response:Response;
      if (incoming.method==='GET' && url.pathname==='/') {
        const nonce=randomToken();response=new Response(ownerPage(options.network,nonce),{headers:{'content-type':'text/html; charset=utf-8',
          'content-security-policy':`default-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`}});
      } else if (incoming.method==='GET' && url.pathname==='/owner/browser.js') {
        response=new Response(bundle,{headers:{'content-type':'text/javascript; charset=utf-8'}});
      } else if (incoming.method==='GET' && url.pathname==='/health') {
        let ready=false;try {ready=await options.health?.()??false;} catch {}
        response=new Response(JSON.stringify({service:'warppact-owner',network:options.network,ready,schemaVersion:'1.0.0'}),{headers:{'content-type':'application/json'}});
      } else {
        response=await handler(new Request(url,{method:incoming.method,headers,...(length?{body:new Uint8Array(Buffer.concat(chunks))}:{})}));
      }
      response.headers.set('cache-control','no-store');response.headers.set('x-content-type-options','nosniff');response.headers.set('x-frame-options','DENY');response.headers.set('referrer-policy','no-referrer');
      const responseHeaders:Record<string,string>={};response.headers.forEach((value,key)=>{responseHeaders[key]=value;});
      outgoing.writeHead(response.status,responseHeaders);outgoing.end(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      const safe=error instanceof ContractError?error:new ContractError('PROVIDER_UNAVAILABLE','Owner service is unavailable');
      outgoing.writeHead(HTTP_STATUS[safe.code],{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});outgoing.end(JSON.stringify(safe.toJSON()));
    }
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??8522,'127.0.0.1',()=>resolve());});
  const address=server.address();
  if (!address || typeof address==='string') {server.close();throw new ContractError('PROVIDER_UNAVAILABLE','Owner listener is unavailable');}
  origin='http://127.0.0.1:'+address.port;
  try {handler=createOwnerHandler({...options,origin});} catch (error) {server.close();throw error;}
  return {origin,close:()=>new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeIdleConnections();})};
}
