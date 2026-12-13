// E05-T01: typed scoped SDK against the shared V1 gateway fixture. FIXTURE environment only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {inspect} from 'node:util';

// Build first so the dynamic imports below exercise the current source, not an old dist.
execFileSync('npm',['run','build','--workspace','@warppact/v1','--workspace','@warppact/sdk'],{stdio:'pipe'});
const {createClient,isSettled,WarpPactError}=await import('@warppact/sdk');
const fx=await import('@warppact/v1/testing');
const {startFixtureGateway,token}=await import('./fixture-gateway.mjs');

const {accountId,opId,intentKey,intent}=fx;
const purchase={kind:'x402',resourceId:'report-v1',maxAmount:'3000000'};
const otherKey='10000000-0000-4000-8000-000000000009';

async function withGateway(options,run) {
  const gateway=await startFixtureGateway(options);
  const client=createClient({baseUrl:gateway.url,token,retryDelayMs:1});
  try{await run(client,gateway);}finally{await gateway.close();}
}
const rejects=(promise,expected)=>assert.rejects(promise,error=>{
  assert.ok(error instanceof WarpPactError,inspect(error));
  for(const [field,value] of Object.entries(expected))assert.equal(error[field],value,`${field}: ${inspect(error)}`);
  return true;
});
const posts=gateway=>gateway.requests.filter(r=>r.method==='POST'&&r.path.endsWith('/operations'));

test('conformance: the six calls match the shared gateway fixture client, including a verified purchase',async()=>{
  await withGateway({},async client=>{
    const direct=fx.createFixtureClient(fx.createGatewayFixture('fixture'));
    assert.deepEqual(await client.getAccount(accountId),await direct.getAccount(accountId));
    assert.deepEqual(await client.getPermissions(accountId),await direct.getPermissions(accountId));
    for(const kind of [intent,purchase])assert.deepEqual(await client.preview(accountId,kind),await direct.preview(accountId,kind));
    const operation=await client.requestPayment(accountId,purchase,intentKey);
    assert.deepEqual(operation,await direct.requestPayment(accountId,purchase,intentKey));
    assert.deepEqual(await client.getOperation(accountId,opId),await direct.getOperation(accountId,opId));
    const receipt=await client.getReceipt(accountId,opId);
    assert.equal(receipt.resourceHash,fx.receipt.resourceHash);
    assert.equal(receipt.resource.bodyBase64,fx.resource.bodyBase64);
  });
});

test('quantities stay exact decimal strings on the wire and anything else is refused unsent',async()=>{
  await withGateway({},async(client,gateway)=>{
    await client.requestPayment(accountId,intent,intentKey);
    assert.equal(posts(gateway)[0].body,JSON.stringify({kind:'direct',amount:'3000000',payTo:intent.payTo,asset:'lovelace'}));
    // The largest V1 quantity reaches the server digit for digit.
    await rejects(client.requestPayment(accountId,{...intent,amount:'9223372036854775807'},otherKey),{code:'POLICY_DENIED'});
    assert.match(posts(gateway)[1].body,/"amount":"9223372036854775807"/);
    const sent=gateway.requests.length;
    for(const amount of [3000000,3000000n,'3000000.0','03000000','-1','0','9223372036854775808','3e6'])
      await rejects(client.requestPayment(accountId,{...intent,amount},intentKey),{code:'INVALID_INPUT'});
    await rejects(client.preview(accountId,{...intent,extra:'1'}),{code:'INVALID_INPUT'});
    await rejects(client.getAccount('preprod:../health'),{code:'INVALID_INPUT'});
    await rejects(client.getOperation(accountId,'../permissions'),{code:'INVALID_INPUT'});
    assert.equal(gateway.requests.length,sent);
  });
});

test('allowed, refused and unavailable: V1 codes and operation identity survive',async()=>{
  await withGateway({},async client=>{
    await rejects(client.preview(accountId,{...intent,amount:'5000001'}),{code:'POLICY_DENIED',retryable:false,intentKey:null});
    await rejects(client.requestPayment(accountId,{...intent,amount:'5000001'},intentKey),{code:'POLICY_DENIED',intentKey});
    await rejects(client.getReceipt(accountId,otherKey),{code:'NOT_FOUND',opId:otherKey});
  });
  await withGateway({scenario:'revoked'},async client=>{
    assert.deepEqual((await client.getPermissions(accountId)).allowedKinds,[]);
    await rejects(client.requestPayment(accountId,intent,intentKey),{code:'POLICY_DENIED'});
  });
  await withGateway({scenario:'unavailable'},async(client,gateway)=>{
    await rejects(client.getAccount(accountId),{code:'PROVIDER_UNAVAILABLE'});
    assert.equal(gateway.requests.length,1,'the fixture marks this envelope not retryable');
  });
  await withGateway({},async(_client,gateway)=>{
    const stranger=createClient({baseUrl:gateway.url,token:'w'.repeat(43)});
    await rejects(stranger.getAccount(accountId),{code:'UNAUTHENTICATED'});
  });
});

test('the caller intent key is sent unchanged on every repeat and never generated',async()=>{
  await withGateway({},async(client,gateway)=>{
    await client.requestPayment(accountId,intent,intentKey);
    await client.requestPayment(accountId,intent,intentKey);
    assert.deepEqual(posts(gateway).map(r=>r.headers['idempotency-key']),[intentKey,intentKey]);
    assert.equal(posts(gateway)[0].body,posts(gateway)[1].body);
    await rejects(client.requestPayment(accountId,{...intent,amount:'2000000'},intentKey),{code:'IDEMPOTENCY_CONFLICT',intentKey});
    const sent=gateway.requests.length;
    for(const key of [undefined,'',intentKey.toUpperCase()+'A','not-a-key'])await rejects(client.requestPayment(accountId,intent,key),{code:'INVALID_INPUT'});
    assert.equal(gateway.requests.length,sent);
  });
});

test('an unknown write outcome is reported once as RECONCILE_REQUIRED with the same key',async t=>{
  const faults={
    'connection dropped after the request':(request,response)=>{response.socket.destroy();},
    'truncated JSON':(_r,response)=>{response.writeHead(202);response.end('{"opId":');},
    'oversized body':(_r,response)=>{response.writeHead(202);response.end('"'+'a'.repeat(140000)+'"');},
    'bare server error':(_r,_s,{reply})=>reply(500,{}),
    'another intent key in the answer':(_r,_s,{reply})=>reply(202,{...fx.operation,intentKey:otherKey}),
    'error code under the wrong status':(_r,_s,{reply})=>reply(200,{code:'POLICY_DENIED',message:'x',opId:null,retryable:false}),
    'no answer before the deadline':()=>{},
  };
  for(const [name,fault] of Object.entries(faults))await t.test(name,async()=>{
    await withGateway({intercept:(...args)=>{fault(...args);return true;}},async(_client,gateway)=>{
      const client=createClient({baseUrl:gateway.url,token,writeTimeoutMs:200,retryDelayMs:1});
      await rejects(client.requestPayment(accountId,intent,intentKey),{code:'RECONCILE_REQUIRED',intentKey,opId:null,retryable:true});
      assert.equal(posts(gateway).length,1,'a write is never repeated automatically');
    });
  });
  await t.test('cancellation in flight',async()=>{
    const cancel=new AbortController();
    await withGateway({intercept:()=>{cancel.abort();return true;}},async client=>{
      await rejects(client.requestPayment(accountId,intent,intentKey,{signal:cancel.signal}),{code:'RECONCILE_REQUIRED',intentKey});
    });
  });
  await t.test('cancelled before sending, or nothing listening, is plain unavailability',async()=>{
    const probe=createServer();
    await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
    const {port}=probe.address();
    await new Promise(resolve=>probe.close(resolve));
    const client=createClient({baseUrl:`http://127.0.0.1:${port}`,token});
    await rejects(client.requestPayment(accountId,intent,intentKey),{code:'PROVIDER_UNAVAILABLE',intentKey});
    await withGateway({},async(live,gateway)=>{
      await rejects(live.requestPayment(accountId,intent,intentKey,{signal:AbortSignal.abort()}),{code:'PROVIDER_UNAVAILABLE',intentKey});
      assert.equal(gateway.requests.length,0);
    });
  });
});

test('server-side ambiguity keeps the operation identity',async()=>{
  await withGateway({intercept:(_r,_s,{reply})=>{reply(202,{code:'RECONCILE_REQUIRED',message:'x',opId,retryable:false});return true;}},async client=>{
    await rejects(client.requestPayment(accountId,intent,intentKey),{code:'RECONCILE_REQUIRED',opId,intentKey,retryable:false});
  });
  await withGateway({scenario:'timeout'},async client=>{
    const operation=await client.requestPayment(accountId,intent,intentKey);
    assert.equal(operation.phase,'reconciliation_required');
    assert.equal(operation.opId,opId);
    assert.equal(operation.error.code,'RECONCILE_REQUIRED');
    await rejects(client.getReceipt(accountId,opId),{code:'NOT_CONFIRMED',opId});
  });
});

test('reads retry unavailability a bounded number of times',async()=>{
  const unavailable={code:'PROVIDER_UNAVAILABLE',message:'x',opId:null,retryable:true};
  await withGateway({intercept:(_r,_s,{reply,count})=>count<3&&(reply(503,unavailable),true)},async(client,gateway)=>{
    assert.equal((await client.getAccount(accountId)).principal,'100000000');
    assert.equal(gateway.requests.length,3);
  });
  await withGateway({intercept:(_r,_s,{reply})=>(reply(503,unavailable),true)},async(client,gateway)=>{
    await rejects(client.getAccount(accountId),{code:'PROVIDER_UNAVAILABLE'});
    assert.equal(gateway.requests.length,3);
  });
});

test('polling is bounded, returns the unresolved state and can be cancelled',async()=>{
  await withGateway({},async client=>{
    const done=await client.waitForOperation(accountId,opId);
    assert.ok(isSettled(done));assert.equal(done.phase,'confirmed');
  });
  await withGateway({scenario:'timeout'},async(client,gateway)=>{
    const started=Date.now();
    const last=await client.waitForOperation(accountId,opId,{timeoutMs:200,intervalMs:20,maxIntervalMs:50});
    assert.equal(last.phase,'reconciliation_required');assert.equal(last.opId,opId);assert.equal(isSettled(last),false);
    assert.ok(Date.now()-started<2000);
    assert.ok(gateway.requests.length>1&&gateway.requests.length<=25,String(gateway.requests.length));
    const cancel=new AbortController();
    setTimeout(()=>cancel.abort(),50);
    await rejects(client.waitForOperation(accountId,opId,{signal:cancel.signal,intervalMs:5000}),{opId});
    assert.ok(Date.now()-started<4000,'cancellation interrupts the pause');
  });
  await withGateway({intercept:()=>true},async client=>{
    await rejects(client.waitForOperation(accountId,opId,{timeoutMs:100}),{code:'PROVIDER_UNAVAILABLE',opId});
  });
});

test('receipts are verified: tampered bytes and another operation are refused',async()=>{
  const tampered={mediaType:'application/json',bodyBase64:Buffer.from('{"report":"changed"}').toString('base64')};
  for(const body of [{...fx.receipt,resource:tampered},{...fx.receipt,opId:otherKey},{...fx.receipt,amount:3000000}])
    await withGateway({intercept:(_r,_s,{reply})=>(reply(200,body),true)},async client=>{
      await rejects(client.getReceipt(accountId,opId),{code:'PROVIDER_UNAVAILABLE',opId});
    });
});

test('redaction: the token and server text never reach errors, results or the client object',async()=>{
  const sentinel='SENTINEL-do-not-repeat';
  const bodies=[
    {code:'POLICY_DENIED',message:`${sentinel} Bearer ${token}`,opId:null,retryable:false},
    {code:'POLICY_DENIED',message:sentinel,opId:null,retryable:false},
    {detail:sentinel},
  ];
  for(const body of bodies)await withGateway({intercept:(_r,_s,{reply})=>(reply(403,body),true)},async client=>{
    await assert.rejects(client.getAccount(accountId),error=>{
      for(const text of [inspect(error,{depth:5,showHidden:true}),JSON.stringify(error),String(error.stack)]){
        assert.ok(!text.includes(token));assert.ok(!text.includes(sentinel));
      }
      return true;
    });
    assert.ok(!inspect(client,{depth:5,showHidden:true}).includes(token));
  });
  const failed={...fx.operation,phase:'failed',delivery:'none',error:{code:'SIGN_DENIED',message:sentinel,opId,retryable:false}};
  await withGateway({intercept:(_r,_s,{reply})=>(reply(200,failed),true)},async client=>{
    assert.ok(!JSON.stringify(await client.getOperation(accountId,opId)).includes(sentinel));
  });
  assert.throws(()=>createClient({baseUrl:'http://127.0.0.1:1',token:`bad token ${sentinel}`}),
    error=>!inspect(error).includes(sentinel)&&error.code==='INVALID_INPUT');
});

test('scoped endpoint: loopback only and redirects are not followed',async()=>{
  for(const baseUrl of ['https://127.0.0.1:8553','http://localhost:8553','http://10.0.0.1:8553','http://127.0.0.1.example:8553',
    'http://user:pw@127.0.0.1:8553','http://127.0.0.1:8553/v1','http://127.0.0.1:8553/?a=1','nonsense'])
    assert.throws(()=>createClient({baseUrl,token}),{code:'INVALID_INPUT'},baseUrl);
  await withGateway({},async(_other,target)=>{
    const redirect=(_r,response)=>{response.writeHead(307,{location:target.url+'/v1/stolen'});response.end();return true;};
    await withGateway({intercept:redirect},async client=>{
      await rejects(client.requestPayment(accountId,intent,intentKey),{code:'RECONCILE_REQUIRED'});
    });
    assert.equal(target.requests.length,0);
  });
});
