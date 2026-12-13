// Loopback HTTP JSON for the agent API, health and paired owner activity.
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {ContractError,HTTP_STATUS,parseJson} from '@warppact/v1';
import type {Gateway} from './operations.js';
import {SESSION_COOKIE,SESSION_TTL_SECONDS,type OwnerActivity} from './owner-activity.js';
import type {createAuth} from './auth.js';
import {refuse} from './reconcile.js';

const MAX_BODY=4096;
const AGENT=/^\/v1\/accounts\/([^/]+)(?:\/(permissions|previews|operations)(?:\/([^/]+)(?:\/(receipt))?)?)?$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type ServerOptions={
  gateway:Gateway;auth:ReturnType<typeof createAuth>;
  /** Owner routes exist only when both the pairing service and the console origin are set. */
  owner?:{activity:OwnerActivity;origin:string};
};

function reply(response:ServerResponse,status:number,body:unknown,headers:Record<string,string>={}):void {
  const text=JSON.stringify(body);
  response.writeHead(status,{'content-type':'application/json; charset=utf-8','content-length':Buffer.byteLength(text),
    'cache-control':'no-store','x-content-type-options':'nosniff',...headers});
  response.end(text);
}

async function body(request:IncomingMessage):Promise<unknown> {
  if(!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type']??''))throw refuse('INVALID_INPUT');
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of request){
    size+=chunk.length;
    if(size>MAX_BODY)throw refuse('INVALID_INPUT');
    chunks.push(chunk);
  }
  try{return parseJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
  catch{throw refuse('INVALID_INPUT');}
}

const decode=(segment:string)=>{try{return decodeURIComponent(segment);}catch{throw refuse('INVALID_INPUT');}};
const routeNotFound=()=>refuse('NOT_FOUND');

export function createGatewayServer({gateway,auth,owner}:ServerOptions) {
  let port=0;

  async function agent(request:IncomingMessage,response:ServerResponse,path:string):Promise<void> {
    // Agent runtimes are not browsers; refusing Origin closes cross-site requests to loopback.
    if(request.headers.origin!==undefined)throw refuse('SCOPE_DENIED');
    const principal=auth.authenticate(request.headers.authorization);
    const match=AGENT.exec(path);
    if(!match)throw routeNotFound();
    const [,rawAccount,section,opId,receipt]=match;
    const accountId=decode(rawAccount),port=gateway.scoped(principal);
    const method=request.method;
    if(opId!==undefined&&(section!=='operations'||!UUID.test(opId)))throw routeNotFound();
    if(method==='GET'&&!section)return reply(response,200,await port.getAccount(accountId));
    if(method==='GET'&&section==='permissions')return reply(response,200,await port.getPermissions(accountId));
    if(method==='POST'&&section==='previews')return reply(response,200,await port.preview(accountId,await body(request) as any));
    if(method==='POST'&&section==='operations'&&opId===undefined){
      const key=request.headers['idempotency-key'];
      if(typeof key!=='string')throw refuse('INVALID_INPUT');
      const {operation,created}=await gateway.request(principal,accountId,await body(request),key);
      return reply(response,created||operation.phase==='reconciliation_required'?202:200,operation);
    }
    if(method==='GET'&&opId!==undefined)return reply(response,200,receipt?await port.getReceipt(accountId,opId):await port.getOperation(accountId,opId));
    throw routeNotFound();
  }

  async function ownerRoute(request:IncomingMessage,response:ServerResponse,url:URL):Promise<void> {
    if(!owner)throw routeNotFound();
    const origin=request.headers.origin;
    if(origin!==undefined&&origin!==owner.origin)throw refuse('SCOPE_DENIED');
    if(request.method==='POST'&&url.pathname==='/owner/v1/session'){
      if(origin!==owner.origin)throw refuse('SCOPE_DENIED');
      const input=await body(request) as Record<string,unknown>|null;
      if(!input||typeof input!=='object'||Object.keys(input).join()!=='code')throw refuse('INVALID_INPUT');
      const {session,accountId,expiresAtMs}=owner.activity.exchange(input.code);
      return reply(response,200,{accountId,expiresAtMs},
        {'set-cookie':`${SESSION_COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/owner; Max-Age=${SESSION_TTL_SECONDS}`});
    }
    if(request.method!=='GET')throw routeNotFound();
    const session=owner.activity.session(request.headers.cookie);
    if(url.pathname==='/owner/v1/accounts')return reply(response,200,await session.accounts());
    const receipt=/^\/owner\/v1\/receipts\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if(receipt){
      if(url.search||!UUID.test(receipt[2]))throw refuse('INVALID_INPUT');
      return reply(response,200,await session.getReceipt(decode(receipt[1]),receipt[2]));
    }
    const match=/^\/owner\/v1\/activity\/([^/]+)$/.exec(url.pathname);
    if(!match)throw routeNotFound();
    return reply(response,200,await session.activity(decode(match[1]),url.searchParams.get('cursor')));
  }

  const server=createServer((request,response)=>{
    void (async()=>{
      // A rebound DNS name reaches loopback with a foreign Host header.
      const host=request.headers.host;
      if(host!==`127.0.0.1:${port}`&&host!==`localhost:${port}`)throw refuse('SCOPE_DENIED');
      const url=new URL(request.url??'/',`http://127.0.0.1:${port}`);
      if(url.pathname==='/health'&&request.method==='GET')return reply(response,200,await gateway.health());
      if(url.pathname.startsWith('/owner/'))return ownerRoute(request,response,url);
      if(url.pathname.startsWith('/v1/'))return agent(request,response,url.pathname);
      throw routeNotFound();
    })().catch(error=>{
      const safe=error instanceof ContractError?error:refuse('PROVIDER_UNAVAILABLE',null,true);
      if(response.headersSent)return response.destroy();
      reply(response,HTTP_STATUS[safe.code],safe.toJSON(),request.complete?{}:{connection:'close'});
    });
  });
  server.headersTimeout=5000;
  server.requestTimeout=15000;

  return {
    /** Binds to IPv4 loopback only; there is no option to expose the gateway. */
    async listen(requested:number):Promise<number> {
      await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(requested,'127.0.0.1',resolve);});
      return port=(server.address() as AddressInfo).port;
    },
    close:()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();}),
  };
}
