// TEST SCOPE ONLY. The agent API shape over the shared V1 gateway fixture. Every balance,
// transaction and receipt is fabricated; nothing here is evidence of a live gateway.
import {createServer} from 'node:http';
import {ContractError,HTTP_STATUS} from '@warppact/v1';
import {createGatewayFixture} from '@warppact/v1/testing';

export const token='fixture-only-'+'t'.repeat(32);

/** `intercept(request,response,seen)` returning true replaces the fixture answer for that request. */
export async function startFixtureGateway({scenario='active',intercept}={}) {
  const gateway=createGatewayFixture('fixture',scenario);
  const requests=[];
  const server=createServer(async(request,response)=>{
    let body='';
    for await(const chunk of request)body+=chunk;
    const seen={method:request.method,path:request.url,headers:request.headers,body};
    requests.push(seen);
    const reply=(status,value)=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(value));};
    if(intercept&&await intercept(request,response,{...seen,reply,count:requests.length}))return;
    try{
      if(request.headers.authorization!==`Bearer ${token}`)throw new ContractError('UNAUTHENTICATED','Valid bearer token required');
      const match=/^\/v1\/accounts\/([^/]+)(?:\/(permissions|previews|operations)(?:\/([^/]+)(?:\/(receipt))?)?)?$/.exec(request.url);
      if(!match)throw new ContractError('NOT_FOUND','No such route');
      const [,raw,section,opId,receipt]=match,id=decodeURIComponent(raw),input=body?JSON.parse(body):null;
      if(!section)return reply(200,await gateway.getAccount(id));
      if(section==='permissions')return reply(200,await gateway.getPermissions(id));
      if(section==='previews')return reply(200,await gateway.preview(id,input));
      if(!opId)return reply(202,await gateway.requestPayment(id,input,request.headers['idempotency-key']));
      return reply(200,receipt?await gateway.getReceipt(id,opId):await gateway.getOperation(id,opId));
    }catch(error){
      if(!(error instanceof ContractError))return reply(500,{});
      reply(HTTP_STATUS[error.code],error.toJSON());
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {
    url:`http://127.0.0.1:${server.address().port}`,requests,
    close:()=>new Promise(resolve=>{server.close(()=>resolve());server.closeAllConnections();}),
  };
}
