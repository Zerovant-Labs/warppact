/// <reference types="node" />
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import type {GatewayPort,OwnerPort,LiveConfig} from '@warppact/v1';
import {openLive,requireLive,parseJson,schemas,ContractError,HTTP_STATUS} from '@warppact/v1';
export type {GatewayPort,OwnerPort} from '@warppact/v1';
export function inject(client:GatewayPort,owner:OwnerPort):{client:GatewayPort;owner:OwnerPort} {return {client,owner};}
export async function startLive(config:LiveConfig):Promise<never> {
 await openLive(config);throw new ContractError('PROVIDER_UNAVAILABLE','The web console starts through startFrontendStack');
}

// Node entry of this package: the loopback console server. The browser bundle starts at main.ts and
// never includes this file. It serves the console and forwards an allowlist of owner routes, so the
// browser talks to one origin. It holds no provider key, agent credential, signer or database, and it
// answers no chain question itself: when a service is down, its routes fail closed.
//
//   /owner/v1/*            E02 owner service on ports.ownerPort
//   /gateway/owner/v1/*    E04 gateway on ports.gatewayPort, without the /gateway prefix
//
// Both services call their cookie wp_owner, and cookies ignore ports. The browser therefore gets one
// cookie name and path per service, and each service receives only its own value back.
export type FrontendConfig=LiveConfig&{providerUrl?:string;ports:{webPort:number;ownerPort:number;gatewayPort:number}};
export type FrontendStack={origin:string;close():Promise<void>};

type Upstream={service:string;prefix:string;cookie:string;path:string;port:number;timeoutMs:number;origin:string;verified:boolean;routes:[string,RegExp][]};
const MAX_BODY=65536,MAX_ANSWER=1<<20;
const SEGMENT='[A-Za-z0-9%._:~-]{1,256}';
const CSP="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'";
const refuse=(code:ContractError['code'],message:string)=>new ContractError(code,message);

async function assets(network:string):Promise<Map<string,{type:string;body:Uint8Array|string}>> {
 // dist/index.js and src/index.ts both sit one level below the package root.
 const file=(path:string)=>fileURLToPath(new URL('../'+path,import.meta.url));
 const {build}=await import('esbuild');
 const bundle=await build({entryPoints:[file('src/main.ts')],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',logLevel:'silent'});
 const html=(await readFile(file('index.html'),'utf8')).replace('<html lang="en">',`<html lang="en" data-network="${network}">`);
 return new Map([
  ['/',{type:'text/html; charset=utf-8',body:html}],
  ['/assets/app.js',{type:'text/javascript; charset=utf-8',body:bundle.outputFiles[0].contents}],
  ['/assets/styles.css',{type:'text/css; charset=utf-8',body:await readFile(file('src/styles.css'),'utf8')}],
 ]);
}

/** Serves the console on 127.0.0.1 and forwards owner routes. The services are started separately. */
export async function startFrontendStack(config:FrontendConfig):Promise<FrontendStack> {
 requireLive(config);
 const network=config.network!,{webPort,ownerPort,gatewayPort}=config.ports;
 for(const port of [webPort,ownerPort,gatewayPort])if(!Number.isInteger(port)||port<0||port>65535)throw refuse('INVALID_INPUT','Invalid loopback port');
 let files;
 try{files=await assets(network);}
 catch{throw refuse('PROVIDER_UNAVAILABLE','The console could not be bundled; run npm ci and build the packages first');}
 let origin='';

 const upstreams:Upstream[]=[
  {service:'warppact-owner',prefix:'',cookie:'wp_console_owner',path:'/owner',port:ownerPort,timeoutMs:60000,origin:`http://127.0.0.1:${ownerPort}`,verified:false,routes:[
   ['GET',/^\/owner\/v1\/accounts$/],['GET',new RegExp(`^/owner/v1/accounts/${SEGMENT}$`)],
   ['POST',/^\/owner\/v1\/(?:session|build|descriptors|descriptor-candidate)$/]]},
  {service:'warppact-gateway',prefix:'/gateway',cookie:'wp_console_activity',path:'/gateway',port:gatewayPort,timeoutMs:15000,origin:'',verified:false,routes:[
   ['POST',/^\/owner\/v1\/session$/],['GET',/^\/owner\/v1\/accounts$/],['GET',new RegExp(`^/owner/v1/activity/${SEGMENT}$`)],
   ['GET',new RegExp(`^/owner/v1/receipts/${SEGMENT}/[a-f0-9-]{36}$`)]]},
 ];

 async function call(upstream:Upstream,path:string,init:RequestInit):Promise<{status:number;value:unknown;text:string;cookies:string[]}> {
  try{
   const response=await fetch(`http://127.0.0.1:${upstream.port}${path}`,{...init,redirect:'error',signal:AbortSignal.timeout(upstream.timeoutMs)});
   const text=await response.text();
   if(text.length>MAX_ANSWER||!/^application\/json\b/i.test(response.headers.get('content-type')??''))throw new Error();
   return {status:response.status,value:parseJson(text),text,cookies:response.headers.getSetCookie()};
  }catch{
   upstream.verified=false;
   throw refuse('PROVIDER_UNAVAILABLE',`The ${upstream.service} service is not reachable`);
  }
 }
 async function health(upstream:Upstream):Promise<boolean> {
  const {value}=await call(upstream,'/health',{});
  let answer;
  try{answer=schemas.health.parse(value);}catch{throw refuse('PROVIDER_UNAVAILABLE',`Port ${upstream.port} does not answer as ${upstream.service}`);}
  if(answer.service!==upstream.service)throw refuse('PROVIDER_UNAVAILABLE',`Port ${upstream.port} does not answer as ${upstream.service}`);
  if(answer.network!==network)throw refuse('NETWORK_MISMATCH',`The ${upstream.service} service runs on another network`);
  upstream.verified=true;
  return answer.ready;
 }

 async function forward(upstream:Upstream,request:Request,url:URL):Promise<Response> {
  const path=url.pathname.slice(upstream.prefix.length);
  if(!upstream.routes.some(([method,route])=>method===request.method&&route.test(path)))throw refuse('NOT_FOUND','Route not found');
  const headers:Record<string,string>={origin:upstream.origin||origin};
  const own=(request.headers.get('cookie')??'').split(';').map(c=>c.trim()).filter(c=>c.startsWith(upstream.cookie+'='));
  if(own.length===1)headers.cookie='wp_owner='+own[0].slice(upstream.cookie.length+1);
  let body:string|undefined;
  if(request.method==='POST'){
   if(!/^application\/json\b/i.test(request.headers.get('content-type')??''))throw refuse('INVALID_INPUT','Expected a JSON request');
   headers['content-type']='application/json';
   body=await request.text();
  }
  // Never hand a pairing code or session to whatever else may be listening on that port.
  if(!upstream.verified)await health(upstream);
  const answer=await call(upstream,path+(request.method==='GET'?url.search:''),{method:request.method,headers,...(body===undefined?{}:{body})});
  const out=new Headers({'content-type':'application/json; charset=utf-8'});
  for(const cookie of answer.cookies){
   const match=/^wp_owner=([A-Za-z0-9_-]{16,128});.*?\bMax-Age=(\d{1,5})\b/i.exec(cookie);
   if(match)out.append('set-cookie',`${upstream.cookie}=${match[1]}; HttpOnly; SameSite=Strict; Path=${upstream.path}; Max-Age=${match[2]}`);
  }
  return new Response(answer.text,{status:answer.status,headers:out});
 }

 async function handle(request:Request):Promise<Response> {
  const url=new URL(request.url),from=request.headers.get('origin');
  if((from!==null&&from!==origin)||(request.method!=='GET'&&from===null))throw refuse('SCOPE_DENIED','Request origin refused');
  if(url.pathname==='/health'&&request.method==='GET'){
   const ready=(await Promise.all(upstreams.map(u=>health(u).catch(()=>false)))).every(Boolean);
   return Response.json({service:'warppact-web',network,ready,schemaVersion:'1.0.0'});
  }
  if(/^\/(?:owner|gateway)(?:\/|$)/.test(url.pathname))return forward(url.pathname.startsWith('/gateway')?upstreams[1]:upstreams[0],request,url);
  if(request.method!=='GET'||url.pathname.startsWith('/v1/'))throw refuse('NOT_FOUND','Route not found');
  const asset=files!.get(url.pathname)??(url.pathname.startsWith('/assets/')?undefined:files!.get('/'));
  if(!asset)throw refuse('NOT_FOUND','Asset not found');
  return new Response(asset.body as BodyInit,{headers:{'content-type':asset.type}});
 }

 const server=createServer({maxHeaderSize:16384,requestTimeout:15000,headersTimeout:5000},(incoming,outgoing)=>{
  void (async()=>{
   let response:Response;
   try{
    // A rebound DNS name reaches loopback with a foreign Host header.
    if(incoming.headers.host!==new URL(origin).host)throw refuse('SCOPE_DENIED',`Open the console at ${origin}`);
    const chunks:Uint8Array[]=[];let size=0;
    for await(const chunk of incoming){
     size+=chunk.length;
     if(size>MAX_BODY)throw refuse('INVALID_INPUT','Request is too large');
     chunks.push(chunk);
    }
    const headers=new Headers();
    for(const name of ['origin','cookie','content-type'])if(typeof incoming.headers[name]==='string')headers.set(name,incoming.headers[name] as string);
    const target=new URL(incoming.url??'/',origin);
    if(target.origin!==origin)throw refuse('SCOPE_DENIED','Request target refused');
    response=await handle(new Request(target,{method:incoming.method,headers,...(size?{body:new Uint8Array(Buffer.concat(chunks))}:{})}));
   }catch(error){
    const safe=error instanceof ContractError?error:refuse('PROVIDER_UNAVAILABLE','The console could not answer');
    response=Response.json(safe.toJSON(),{status:HTTP_STATUS[safe.code]});
   }
   const headers:Record<string,string|string[]>={'cache-control':'no-store','x-content-type-options':'nosniff','x-frame-options':'DENY','referrer-policy':'no-referrer','content-security-policy':CSP};
   response.headers.forEach((value,key)=>{if(key!=='set-cookie')headers[key]=value;});
   const cookies=response.headers.getSetCookie();if(cookies.length)headers['set-cookie']=cookies;
   if(!incoming.complete)headers.connection='close';
   outgoing.writeHead(response.status,headers);outgoing.end(new Uint8Array(await response.arrayBuffer()));
  })().catch(()=>outgoing.destroy());
 });
 // With nothing behind it the console could only show errors, so it does not start at all.
 const states:string[]=[];
 for(const upstream of upstreams){
  const state=await health(upstream).then(ready=>ready?'ready':'running, but its chain provider is not ready',error=>(error as Error).message);
  states.push(`  ${upstream.service} on 127.0.0.1:${upstream.port}: ${state}`);
 }
 if(!upstreams.some(u=>u.verified))throw refuse('PROVIDER_UNAVAILABLE',['Start the owner service or the gateway first',...states].join('\n'));
 await new Promise<void>((resolve,reject)=>{
  server.once('error',()=>reject(refuse('PROVIDER_UNAVAILABLE',`Console port ${webPort} is not available on 127.0.0.1`)));
  server.listen(webPort,'127.0.0.1',resolve);
 });
 origin='http://127.0.0.1:'+(server.address() as {port:number}).port;

 console.log([`WarpPact console: ${origin} (${network})`,...states].join('\n'));
 return {origin,close:()=>new Promise(resolve=>{server.close(()=>resolve());server.closeAllConnections();})};
}
