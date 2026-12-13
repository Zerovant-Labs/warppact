// E06-T02 console server and live adapters. The production console, started by startFrontendStack,
// against the real E02 owner service and the real E04 gateway in test mode. Run from the repo root:
//   node --test verification/E06/E06-T02-gateway.test.mjs
// Everything is local and synthetic: the chain is the in-process fake chain of verification/E02, with
// scripts evaluated by the pinned Aiken, and all keys are generated per run. It does not qualify G5 or G7.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createServer,request as httpRequest} from 'node:http';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import * as fixtures from '../E02/fixtures.mjs';

await fixtures.buildOnce();
for(const pkg of ['off-chain/sdk','off-chain/web']){
 const built=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','-p',pkg],{encoding:'utf8'});
 assert.equal(built.status,0,`${pkg} build\n${built.stdout}${built.stderr}`);
}
const v=await import('@warppact/v1'),f=await import('@warppact/v1/testing'),e=await import('@warppact/engine'),g=await import('@warppact/gateway'),sdk=await import('@warppact/sdk');
const {startFrontendStack}=await import('@warppact/web');
const {startFixtureServer}=await import('../E04/fixture-server.mjs');
const {direct}=await import('../E04/fixtures.mjs');
const {utxoCbor}=await import('../E02/owner-keyfile.mjs');
const {deserializeTx}=await import('@meshsdk/core-cst');
const {blake2b}=await import('blakejs');

const ADA=1000000n,OPERATOR='cd'.repeat(32);
const temp=name=>mkdtempSync(join(tmpdir(),`wp-e06-${name}-`));
const enc=encodeURIComponent;
const freePort=()=>new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});
const config=(network,ports,genesisHash='cc'.repeat(32))=>({network,manifest:{network,genesisHash},credentialsReady:true,fundedInput:f.seedRef,
 provider:{network,genesisHash,health:async()=>({ready:false,genesisHash})},providerUrl:'http://127.0.0.1:1/unused',ports});
const listenOwner=(port,network,extra={})=>e.listenOwner({port,network,ownerKeyHash:f.ownerKeyHash,operatorCode:OPERATOR,owner:f.createOwnerFixture('fixture'),
 descriptors:[],clock:()=>BigInt(Date.now()),browserBundle:'export {};',...extra});
const post=(origin,path,body,headers={})=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
const codeOf=async response=>(await response.json()).code;

let browser;
before(async()=>{browser=await chromium.launch();});
after(async()=>{await browser?.close();});

test('server_static: loopback console, headers, no secret or Node code in the bundle',async()=>{
 const [webPort,ownerPort,gatewayPort]=[await freePort(),await freePort(),await freePort()];
 await assert.rejects(startFrontendStack(config('preprod',{webPort,ownerPort,gatewayPort})),{code:'PROVIDER_UNAVAILABLE'},'no service is running');
 await assert.rejects(fetch(`http://127.0.0.1:${webPort}`),'a refused start leaves no listener');
 const owner=await listenOwner(ownerPort,'preprod');
 const stack=await startFrontendStack(config('preprod',{webPort,ownerPort,gatewayPort}));
 try{
  assert.equal(stack.origin,`http://127.0.0.1:${webPort}`);
  for(const path of ['/','/accounts/new',`/accounts/${enc(f.accountId)}/activity`]){
   const page=await fetch(stack.origin+path);
   assert.equal(page.status,200);assert.match(await page.text(),/data-network="preprod"/);
   assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
   assert.equal(page.headers.get('cache-control'),'no-store');
  }
  const bundle=await (await fetch(stack.origin+'/assets/app.js')).text();
  for(const marker of [/getBuiltinModule/,/node:/,/@meshsdk/,/createOwnerFixture/,/createGatewayFixture/,/BLOCKFROST/,/Bearer /])assert.doesNotMatch(bundle,marker);
  assert.equal((await fetch(stack.origin+'/assets/../package.json')).headers.get('content-type'),'text/html; charset=utf-8','unknown paths are the console page, never a file');
  assert.equal((await fetch(stack.origin+'/assets/none.js')).status,404);
  await assert.rejects(startFrontendStack(config('preprod',{webPort,ownerPort,gatewayPort})),{code:'PROVIDER_UNAVAILABLE',message:/port \d+ is not available/},'a taken port is an error');
  // Both services are gone: health is not ready and every owner route fails closed.
  await owner.close();
  assert.deepEqual(await (await fetch(stack.origin+'/health')).json(),{service:'warppact-web',network:'preprod',ready:false,schemaVersion:'1.0.0'});
  for(const path of ['/owner/v1/accounts',`/gateway/owner/v1/activity/${enc(f.accountId)}`]){
   const answer=await fetch(stack.origin+path);assert.equal(answer.status,503);assert.equal(await codeOf(answer),'PROVIDER_UNAVAILABLE');
  }
 }finally{await stack.close();await owner.close().catch(()=>{});}
 await assert.rejects(fetch(stack.origin),'port released');
 await assert.rejects(startFrontendStack({network:'preprod',ports:{webPort:0,ownerPort,gatewayPort}}),{code:'PROVIDER_UNAVAILABLE'},'incomplete live config');
 await assert.rejects(startFrontendStack(config('mainnet',{webPort:0,ownerPort,gatewayPort})),{code:'PROVIDER_UNAVAILABLE'});
});

test('server_boundary: origin, host, allowlist, identity and session isolation over the real services',async()=>{
 const ownerPort=await freePort(),webPort=await freePort(),origin=`http://127.0.0.1:${webPort}`;
 const owner=await listenOwner(ownerPort,'preprod');
 const gateway=await startFixtureServer(temp('gw'),{origin});
 const gatewayPort=Number(new URL(gateway.url).port);
 const stack=await startFrontendStack(config('preprod',{webPort,ownerPort,gatewayPort}));
 try{
  assert.equal(await codeOf(await post(origin,'/owner/v1/session',{code:OPERATOR},{origin:'http://127.0.0.1:1'})),'SCOPE_DENIED');
  assert.equal(await codeOf(await fetch(origin+'/owner/v1/accounts',{headers:{origin:'https://foreign.invalid'}})),'SCOPE_DENIED');
  const raw=(headers,path='/')=>new Promise((resolve,reject)=>httpRequest({host:'127.0.0.1',port:webPort,path,headers},res=>{res.resume();resolve(res.statusCode);}).on('error',reject).end());
  assert.equal(await raw({host:`rebound.invalid:${webPort}`}),403);
  for(const [path,method] of [['/v1/accounts/x','GET'],['/gateway/v1/accounts/x','GET'],['/owner/v1/activity/x','GET'],['/owner/browser.js','GET'],['/gateway/health','GET'],['/owner/v1/accounts','DELETE'],['/gateway/owner/v1/build','POST'],['/owner/v1/accounts/a/b','GET']]){
   const answer=await fetch(origin+path,{method,headers:{origin}});assert.equal(answer.status,404,path);
  }
  assert.equal((await post(origin,'/owner/v1/build',{data:'x'.repeat(65536)})).status,400,'bounded body');

  const ownerPair=await post(origin,'/owner/v1/session',{code:OPERATOR});assert.equal(ownerPair.status,200);
  const ownerCookie=ownerPair.headers.getSetCookie();assert.equal(ownerCookie.length,1);
  assert.match(ownerCookie[0],/^wp_console_owner=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/owner; Max-Age=600$/);
  const gatewayPair=await post(origin,'/gateway/owner/v1/session',{code:gateway.pairingCode});assert.equal(gatewayPair.status,200);
  const gatewayCookie=gatewayPair.headers.getSetCookie();
  assert.match(gatewayCookie[0],/^wp_console_activity=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/gateway; Max-Age=900$/);
  const a=ownerCookie[0].split(';')[0],b=gatewayCookie[0].split(';')[0],activity=`/gateway/owner/v1/activity/${enc(gateway.accountId)}`;
  // Both cookies at once, as a careless client would send them: each service still gets only its own.
  assert.equal((await fetch(origin+'/owner/v1/accounts',{headers:{cookie:`${a}; ${b}`}})).status,200);
  assert.equal((await fetch(origin+activity,{headers:{cookie:`${a}; ${b}`}})).status,200);
  assert.equal((await fetch(origin+activity,{headers:{cookie:a.replace('wp_console_owner','wp_console_activity')}})).status,401,'an owner session is nothing to the gateway');
  assert.equal((await fetch(origin+'/owner/v1/accounts',{headers:{cookie:b.replace('wp_console_activity','wp_owner')}})).status,401,'raw upstream cookie names are not accepted');
  const token=readFileSync(gateway.tokenFile,'utf8').trim();
  assert.equal((await fetch(origin+activity,{headers:{authorization:`Bearer ${token}`}})).status,401,'credentials in headers are dropped');
  assert.equal((await (await fetch(origin+'/health')).json()).ready,false,'fixture owner service has no chain health');
 }finally{await stack.close();await owner.close();await gateway.close();}

 // A service on another network, or something else on the port, never receives a code.
 const right=await listenOwner(ownerPort,'preprod');
 const seen=[];const stranger=createServer((req,res)=>{seen.push(req.url);res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');});
 await new Promise(resolve=>stranger.listen(0,'127.0.0.1',resolve));
 const second=await startFrontendStack(config('preprod',{webPort,ownerPort,gatewayPort:stranger.address().port}));
 await right.close();
 assert.equal((await fetch(origin+'/owner/v1/accounts')).status,503);
 const wrong=await listenOwner(ownerPort,'devnet');
 try{
  assert.equal(await codeOf(await post(origin,'/owner/v1/session',{code:OPERATOR})),'NETWORK_MISMATCH');
  assert.equal(await codeOf(await post(origin,'/gateway/owner/v1/session',{code:'ABCDEFGHJKMN'})),'PROVIDER_UNAVAILABLE');
  assert.deepEqual([...new Set(seen)],['/health']);
 }finally{await second.close();await wrong.close();await new Promise(resolve=>{stranger.close(resolve);stranger.closeAllConnections();});}
});

test('gateway_pairing: activity pairing form, one-time code, scope and no stored code',async()=>{
 const webPort=await freePort(),ownerPort=await freePort(),origin=`http://127.0.0.1:${webPort}`;
 const gateway=await startFixtureServer(temp('pair'),{origin});
 const stack=await startFrontendStack(config('preprod',{webPort,ownerPort,gatewayPort:Number(new URL(gateway.url).port)}));
 const context=await browser.newContext({viewport:{width:375,height:812}});
 try{
  const page=await context.newPage(),sent=[];
  page.on('request',q=>{if(q.method()==='POST')sent.push(q.url());});
  const token=readFileSync(gateway.tokenFile,'utf8').trim();
  const answer=await fetch(`${gateway.url}/v1/accounts/${enc(gateway.accountId)}/operations`,{method:'POST',
   headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(direct)});
  const op=await answer.json();assert.ok(op.opId,JSON.stringify(op));

  await page.goto(`${origin}/accounts/${enc(gateway.accountId)}/activity`);
  await page.waitForSelector('#wp-pair-form[data-target="activity"]');
  assert.equal(await page.getByLabel('Gateway pairing code').count(),1);
  assert.equal(await page.locator('#wp-pair-code').getAttribute('autocomplete'),'off');
  await page.focus('#wp-pair-code');await page.keyboard.type('short');await page.keyboard.press('Enter');
  assert.match(await page.innerText('#wp-pair-code-error'),/12-character code/);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'wp-pair-code');
  assert.deepEqual(sent,[],'a malformed code is not sent');
  await page.fill('#wp-pair-code','2222-2222-2222');await page.keyboard.press('Enter');
  await page.waitForSelector('#wp-pair-code-error:has-text("Code not accepted")');
  assert.equal(await page.locator('#wp-pair-code').getAttribute('aria-invalid'),'true');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'no horizontal overflow');
  await page.fill('#wp-pair-code',gateway.pairingCode.toLowerCase().replace(/(.{4})(?=.)/g,'$1-'));await page.keyboard.press('Enter');
  await page.waitForSelector(`#wp-activity [data-op="${op.opId}"]`);
  assert.equal(await page.evaluate(()=>document.cookie),'','the session cookie is HttpOnly');
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
  for(const secret of [gateway.pairingCode,token])assert.ok(!(await page.content()).includes(secret));
  assert.ok(!page.url().includes(gateway.pairingCode));

  // The owner service is down: activity works, balances stay closed.
  await page.click('.tabs a:text("Overview")');
  await page.waitForSelector('.notice.error:has-text("Chain provider unavailable")');
  assert.doesNotMatch(await page.innerText('main'),/\d+\.\d{6} ADA/);
  // Another account needs its own code, and a used code is refused.
  await page.goto(`${origin}/accounts/${enc('preprod:'+'66'.repeat(28)+'.5750')}/activity`);
  await page.waitForSelector('#wp-pair-form[data-target="activity"]');
  await page.fill('#wp-pair-code',gateway.pairingCode);await page.keyboard.press('Enter');
  await page.waitForSelector('#wp-pair-code-error:has-text("Code not accepted")');
  await gateway.close();
  await page.fill('#wp-pair-code','ABCDEFGHJKMN');await page.keyboard.press('Enter');
  await page.waitForSelector('#wp-pair-result .notice.error:has-text("PROVIDER_UNAVAILABLE")');
 }finally{await context.close();await stack.close();await gateway.close().catch(()=>{});}
});

// Fake chain with a submit route that applies the transaction, as in verification/E02/E02-T03.test.mjs.
async function chainBackend(){
 const chain=fixtures.fakeChain(),dir=temp('sim');
 chain.profile.era.ttlSlots='120';
 await fixtures.fixtureChainParams(chain);
 chain.setEvaluate(async body=>({result:{EvaluationResult:Object.fromEntries((await fixtures.aikenSimulate(chain,String(body),{dir})).map(u=>[u.tag+':'+u.index,{memory:u.mem,steps:u.steps}]))}}));
 chain.block(5);
 const settle=()=>{for(let i=0;i<3;i++)chain.block(chain.tip().slot+1);};
 const submit=hex=>{
  const tx=deserializeTx(hex),body=tx.body(),id=String(tx.getId());
  chain.addTx({hash:id,mint:body.mint()?.size?1:0,inputs:body.inputs().values().map(i=>({ref:i.transactionId()+'#'+Number(i.index())})),
   outputs:body.outputs().map(o=>({address:o.address().toBech32(),amount:[{unit:'lovelace',quantity:o.amount().coin().toString()},
    ...[...(o.amount().multiasset()?.entries()??[])].map(([u,q])=>({unit:String(u),quantity:q.toString()}))],inline_datum:o.datum()?.asInlineData()?.toCbor()??null}))});
  return id;
 };
 const fetchChain=async(url,init={})=>new URL(url).pathname.endsWith('/tx/submit')&&init.method==='POST'
  ?Response.json(submit(typeof init.body==='string'?init.body:Buffer.from(init.body).toString('hex'))):chain.fetch(url,init);
 let funded=0;
 return {chain,settle,submit,profile:{...chain.profile,fetch:fetchChain},
  clock:()=>BigInt(chain.profile.genesis.systemStartMs)+BigInt(chain.tip().slot)*1000n,
  fund(address,lovelace){const hash=(++funded).toString(16).padStart(64,'e');chain.addTx({hash,outputs:[{address,amount:[{unit:'lovelace',quantity:String(lovelace)}]}]});settle();return hash+'#0';},
  unspent:address=>[...chain.txs.values()].flatMap(t=>t.outputs.filter(o=>o.address===address&&o.consumed_by_tx===null)
   .map(o=>({txHash:t.hash,outputIndex:o.output_index,address,value:Object.fromEntries(o.amount.map(a=>[a.unit,BigInt(a.quantity)]))})))};
}

test('owner_journey: create, grant, agent payment in activity, revoke and recovery through the real services',{timeout:300000},async t=>{
 const backend=await chainBackend(),{clock,settle}=backend;
 const key=await fixtures.fixtureOwnerKey(),merchant=v.enterpriseAddress((await fixtures.fixtureOwnerKey()).keyHash),ownerAddress=v.enterpriseAddress(key.keyHash);
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const delegateHash=Buffer.from(blake2b(publicKey.export({format:'der',type:'spki'}).subarray(-32),undefined,28)).toString('hex');
 const delegateKey=JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',description:'test only',cborHex:'5820'+privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('hex')});
 backend.fund(ownerAddress,200n*ADA);
 const collateralRef=backend.fund(ownerAddress,5n*ADA);
 const pool={feeRefs:[backend.fund(v.enterpriseAddress(delegateHash),5n*ADA)],collateralRef:backend.fund(v.enterpriseAddress(delegateHash),5n*ADA)};
 const blueprint=fixtures.fixtureBlueprint(),[webPort,gatewayPort]=[await freePort(),await freePort()],origin=`http://127.0.0.1:${webPort}`;
 const owner=await e.startRecovery({provider:backend.profile,blueprint,blueprintHash:fixtures.G1.sha256,ownerKeyHash:key.keyHash,descriptors:[],operatorCode:OPERATOR,port:0,clock});
 const ownerPort=Number(new URL(owner.origin).port);
 const stack=await startFrontendStack(config('devnet',{webPort,ownerPort,gatewayPort}));
 const context=await browser.newContext({viewport:{width:1280,height:900},acceptDownloads:true});
 const closers=[()=>context.close(),()=>stack.close(),()=>owner.close().catch(()=>{})];
 t.after(async()=>{for(const close of closers)await close();});
 const calls=[];let submitMode='ok';
 const ref=u=>u.txHash+'#'+u.outputIndex,cbor=u=>utxoCbor(u,ownerAddress);
 await context.exposeFunction('wpWallet',async(method,arg)=>{
  const mine=backend.unspent(ownerAddress);
  if(method==='utxos')return mine.map(cbor);
  if(method==='collateral')return mine.filter(u=>ref(u)===collateralRef).map(cbor);
  calls.push(method);
  if(method==='sign')return key.witnessSet(Buffer.from(deserializeTx(arg).body().toCbor(),'hex').toString('hex'));
  if(submitMode==='lost'){backend.submit(arg);return null;}
  return backend.submit(arg);
 });
 await context.addInitScript({content:`window.cardano={testwallet:{name:'Test Wallet',apiVersion:'1',enable:async()=>({getNetworkId:async()=>0,getChangeAddress:async()=>'60${key.keyHash}',
  getUtxos:()=>wpWallet('utxos'),getCollateral:()=>wpWallet('collateral'),signTx:tx=>wpWallet('sign',tx),
  submitTx:async tx=>{const id=await wpWallet('submit',tx);if(id===null)throw {code:2,info:'Failure'};return id;}})}};`});
 context.setDefaultTimeout(15000);
 const page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.clock.setFixedTime(Number(clock()));
 const text=selector=>page.locator(selector).first().innerText();
 const connect=async()=>{await page.click('#wp-connect');await page.click('[data-wallet="testwallet"]');await page.waitForSelector('#wp-wallet-state.ok');};
 const signed=async()=>{await page.click('#wp-sign');await page.waitForSelector('#wp-done');const id=await text('#wp-submitted-tx');await page.click('#wp-done');return id;};
 const refresh=async()=>{settle();await page.clock.setFixedTime(Number(clock()));await page.click('#wp-refresh');await page.waitForFunction(()=>!document.querySelector('main [aria-busy="true"]'));};

 // Pair and create.
 await page.goto(origin+'/');
 await page.waitForSelector('#wp-pair-form[data-target="owner"]');
 assert.equal(await text('#wp-network'),'Local devnet');
 await page.fill('#wp-pair-code','ab'.repeat(32));await page.keyboard.press('Enter');
 await page.waitForSelector('#wp-pair-code-error:has-text("Code not accepted")');
 await page.fill('#wp-pair-code',OPERATOR);await page.keyboard.press('Enter');
 await page.waitForSelector('.notice:has-text("No accounts yet")');
 assert.ok(!(await page.content()).includes(OPERATOR));
 await connect();
 await page.click('#wp-nav a[href="/accounts/new"]');
 await page.fill('#wp-principal-input','25');await page.click('button:text("Review transaction")');
 await page.waitForSelector('#wp-review-title');
 const accountId=await text('#wp-review-account');
 assert.match(accountId,/^devnet:[0-9a-f]{56}\.5750$/);
 assert.ok(await page.locator('.outputs li').count()>=1,'decoded outputs are listed');
 await page.click('#wp-sign');await page.waitForSelector('#wp-done');
 const [download]=await Promise.all([page.waitForEvent('download'),page.click('#wp-save-descriptor')]);
 const descriptor=JSON.parse(readFileSync(await download.path(),'utf8'));
 assert.equal(descriptor.accountId,accountId);assert.equal(descriptor.creationTxId,await text('#wp-submitted-tx'));
 await page.click('#wp-done');
 settle();
 await page.click(`a[href="/accounts/${enc(accountId)}"]`);
 await page.waitForSelector('#wp-principal');
 assert.match(await text('#wp-principal'),/25\.000000 ADA/);

 // Grant.
 await page.click('.tabs a:text("Policy")');await page.click('#wp-action-set');
 for(const [id,value] of [['limit','10'],['cap','3'],['delegate',delegateHash],['merchant',merchant],['expiry',new Date(Number(clock())+86400000).toISOString().slice(0,16)]])await page.fill(`#wp-set-${id}`,value);
 await page.click('#wp-action-dialog button[type="submit"]');await page.waitForSelector('#wp-review-title');
 await signed();await page.waitForSelector('#wp-policy-status');
 await refresh();
 assert.equal(await text('#wp-policy-status'),'Active');
 assert.equal(await page.locator('#wp-submissions').count(),0,'the confirmed grant is no longer listed as pending');

 // The gateway starts with the registered descriptor and the E02 engine; the agent pays through its API.
 const provider=e.createBlockfrostProvider(backend.profile),scripts=await e.createScriptSource({blueprint,blueprintHash:fixtures.G1.sha256,network:'devnet',genesisHash:provider.genesisHash});
 const instance=await scripts.verify(descriptor),granted=await owner.owner.read(accountId);
 let mono=0n;
 const signer=e.createDelegateSigner({delegateKey:Buffer.from(delegateKey),pool,era:backend.profile.era,clock,monotonicClock:()=>mono,
  accounts:{[accountId]:{scriptHash:instance.scriptHash,scriptAddress:instance.address,delegateKeyHash:delegateHash,payTo:merchant,expiryMs:granted.policy.expiryMs}}});
 mono=241000n; // test only: the real process waits out its quarantine
 const runtime=e.createEngineRuntime({ownerKeyHash:key.keyHash,provider,scripts,descriptors:[descriptor],clock,signer,delegateFunds:pool});
 const dir=temp('live'),store=g.openStore(join(dir,'gateway.sqlite'),{exclusive:true}),pepper=g.loadSecret(join(dir,'auth.key'),{create:true});
 const none=async()=>{throw new v.ContractError('COMMERCE_UNAVAILABLE','No merchant in this test');};
 const gateway=g.createGateway({store,wallet:runtime.wallet,commerce:{quote:none,verify:none,settle:none,deliver:none},network:'devnet',clock});
 const auth=g.createAuth(store,pepper,clock);auth.registerPrincipal('agent',accountId,['read','preview','pay']);
 const bearer=auth.issueToken('agent').token;
 const activity=g.createOwnerActivity({store,pepper,network:'devnet',clock,activity:gateway.activity});activity.registerAccount(descriptor);
 const server=g.createGatewayServer({gateway,auth,owner:{activity,origin}});await server.listen(gatewayPort);
 const stop=gateway.start(100);
 closers.unshift(async()=>{await stop();await server.close();store.close();});
 const agent=(path,init={})=>fetch(`http://127.0.0.1:${gatewayPort}/v1/accounts/${enc(accountId)}${path}`,{...init,headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json',...init.headers}});
 const paid=await agent('/operations',{method:'POST',headers:{'idempotency-key':randomUUID()},body:JSON.stringify({kind:'direct',amount:String(2n*ADA),payTo:merchant,asset:'lovelace'})});
 const op=await paid.json();assert.equal(paid.status,202,JSON.stringify(op));
 const denied=await agent('/operations',{method:'POST',headers:{'idempotency-key':randomUUID()},body:JSON.stringify({kind:'direct',amount:String(4n*ADA),payTo:merchant,asset:'lovelace'})});
 assert.ok(denied.status>=400,'over the cap');
 let last=op;
 for(let i=0;i<60&&last.phase!=='confirmed';i++){settle();await new Promise(resolve=>setTimeout(resolve,100));last=await (await agent(`/operations/${op.opId}`)).json();}
 assert.equal(last.phase,'confirmed',JSON.stringify(last));

 await page.click('.tabs a:text("Activity")');
 await page.waitForSelector('#wp-pair-form[data-target="activity"]');
 await page.fill('#wp-pair-code',activity.createPairingCode(accountId));await page.keyboard.press('Enter');
 await page.waitForSelector(`#wp-activity [data-op="${op.opId}"]`);
 assert.match(await text(`[data-op="${op.opId}"]`),/Confirmed/);
 assert.ok((await text(`[data-op="${op.opId}"]`)).includes(last.txId));
 await page.locator(`[data-op="${op.opId}"]`).getByRole('link',{name:'View receipt'}).click();
 await page.waitForSelector('#wp-receipt-amount');
 assert.equal(await text('#wp-receipt-amount'),'2.000000 ADA 2000000 lovelace');
 assert.ok((await text('section.receipt')).includes(last.txId));
 assert.equal(await text('#wp-receipt-delivery'),'No resource delivery');
 await page.click('.tabs a:text("Policy")');await page.waitForSelector('#wp-spent');
 assert.match(await text('#wp-spent'),/2\.000000 ADA/);

 // Revoke. The wallet loses its answer: the outcome is unknown here even though the chain has it.
 submitMode='lost';
 await page.click('#wp-action-revoke');await page.click('#wp-action-dialog button[type="submit"]');await page.waitForSelector('#wp-review-title');
 await page.click('#wp-sign');await page.waitForSelector('#wp-outcome-unknown');
 assert.equal(await page.locator('#wp-submitted').count(),0);
 assert.match(await text('#wp-unknown-tx'),/^[0-9a-f]{64}$/);
 submitMode='ok';
 await page.click('#wp-done');
 await refresh();
 assert.equal(await text('#wp-policy-status'),'Revoked');
 assert.equal(await page.locator('#wp-submissions').count(),0,'resolved by the confirmed read');
 assert.ok((await agent('/operations',{method:'POST',headers:{'idempotency-key':randomUUID()},body:JSON.stringify({kind:'direct',amount:String(ADA),payTo:merchant,asset:'lovelace'})})).status>=400,'revoked');

 // Recovery with the gateway stopped.
 await closers.shift()();
 await page.click('.tabs a:text("Overview")');await page.click('#wp-action-close');
 assert.match(await text('#wp-close-payout'),/28\.000000 ADA/);
 await page.check('#wp-close-confirm');await page.click('#wp-action-dialog button[type="submit"]');await page.waitForSelector('#wp-review-title');
 const closeTx=await signed();
 settle();
 const payout=backend.chain.txs.get(closeTx).outputs.filter(o=>o.address===ownerAddress).reduce((sum,o)=>sum+BigInt(o.amount[0].quantity),0n);
 assert.ok(payout>=28n*ADA);
 await page.click('#wp-refresh');await page.waitForSelector('.notice:has-text("No account output on chain")');
 assert.equal(await text('#wp-close-tx'),closeTx);
 assert.doesNotMatch(await page.innerText('main'),/\d+\.\d{6} ADA/);
 assert.deepEqual(calls,['sign','submit','sign','submit','sign','submit','sign','submit']);
 assert.deepEqual(errors,[]);
});

test('multi_vault_demo_agents_e2e: multiwallet owner, two vaults and two demo SDK agents with independent gateway recovery',{timeout:300000},async t=>{
 const backend=await chainBackend(),{clock,settle}=backend;
 const ownerKey=await fixtures.fixtureOwnerKey(),otherWalletKey=await fixtures.fixtureOwnerKey();
 const merchant1=v.enterpriseAddress((await fixtures.fixtureOwnerKey()).keyHash);
 const merchant2=v.enterpriseAddress((await fixtures.fixtureOwnerKey()).keyHash);
 const ownerAddress=v.enterpriseAddress(ownerKey.keyHash);
 const mkDelegate=()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  return {
   hash:Buffer.from(blake2b(publicKey.export({format:'der',type:'spki'}).subarray(-32),undefined,28)).toString('hex'),
   keyJson:JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',description:'test only',cborHex:'5820'+privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('hex')}),
  };
 };
 const d1=mkDelegate(),d2=mkDelegate();
 backend.fund(ownerAddress,120n*ADA);
 backend.fund(ownerAddress,150n*ADA);
 const collateralRef=backend.fund(ownerAddress,5n*ADA);
 const pool1={feeRefs:[backend.fund(v.enterpriseAddress(d1.hash),5n*ADA)],collateralRef:backend.fund(v.enterpriseAddress(d1.hash),5n*ADA)};
 const pool2={feeRefs:[backend.fund(v.enterpriseAddress(d2.hash),5n*ADA)],collateralRef:backend.fund(v.enterpriseAddress(d2.hash),5n*ADA)};
 const blueprint=fixtures.fixtureBlueprint(),[webPort,gwPort1,gwPort2]=[await freePort(),await freePort(),await freePort()],origin=`http://127.0.0.1:${webPort}`;
 const ownerSvc=await e.startRecovery({provider:backend.profile,blueprint,blueprintHash:fixtures.G1.sha256,ownerKeyHash:ownerKey.keyHash,descriptors:[],operatorCode:OPERATOR,port:0,clock});
 const ownerPort=Number(new URL(ownerSvc.origin).port);
 const stack=await startFrontendStack(config('devnet',{webPort,ownerPort,gatewayPort:gwPort1}));
 const context=await browser.newContext({viewport:{width:1280,height:900},acceptDownloads:true});
 const closers=[()=>context.close(),()=>stack.close(),()=>ownerSvc.close().catch(()=>{})];
 t.after(async()=>{for(const close of closers)await close();});
 const ref=u=>u.txHash+'#'+u.outputIndex,cbor=u=>utxoCbor(u,ownerAddress);
 await context.exposeFunction('wpMultiWallet',async(walletName,method,arg)=>{
  if(walletName==='beta'){
   if(method==='utxos'||method==='collateral')return [];
   throw {code:2,info:'wrong owner'};
  }
  const mine=backend.unspent(ownerAddress);
  if(method==='utxos')return mine.map(cbor);
  if(method==='collateral')return mine.filter(u=>ref(u)===collateralRef).map(cbor);
  if(method==='sign')return ownerKey.witnessSet(Buffer.from(deserializeTx(arg).body().toCbor(),'hex').toString('hex'));
  return backend.submit(arg);
 });
 await context.addInitScript({content:`window.cardano={
  alpha:{name:'Owner Alpha',apiVersion:'1',enable:async()=>({getNetworkId:async()=>0,getChangeAddress:async()=>'60${ownerKey.keyHash}',
   getUtxos:()=>wpMultiWallet('alpha','utxos'),getCollateral:()=>wpMultiWallet('alpha','collateral'),
   signTx:tx=>wpMultiWallet('alpha','sign',tx),submitTx:tx=>wpMultiWallet('alpha','submit',tx)})},
  beta:{name:'Vault Auditor',apiVersion:'1',enable:async()=>({getNetworkId:async()=>0,getChangeAddress:async()=>'60${otherWalletKey.keyHash}',
   getUtxos:()=>wpMultiWallet('beta','utxos'),getCollateral:()=>wpMultiWallet('beta','collateral'),
   signTx:tx=>wpMultiWallet('beta','sign',tx),submitTx:tx=>wpMultiWallet('beta','submit',tx)})}
 };`});
 context.setDefaultTimeout(15000);
 const page=await context.newPage(),errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 await page.clock.setFixedTime(Number(clock()));
 const text=selector=>page.locator(selector).first().innerText();
 const signed=async()=>{await page.click('#wp-sign');await page.waitForSelector('#wp-done');const id=await text('#wp-submitted-tx');await page.click('#wp-done');return id;};
 const refresh=async()=>{settle();await page.clock.setFixedTime(Number(clock()));await page.click('#wp-refresh');await page.waitForFunction(()=>!document.querySelector('main [aria-busy="true"]'));};

 await page.goto(origin+'/');
 await page.waitForSelector('#wp-pair-form[data-target="owner"]');
 await page.fill('#wp-pair-code',OPERATOR);await page.keyboard.press('Enter');
 await page.waitForSelector('.notice:has-text("No accounts yet")');

 // Connect both CIP-30 wallets (Owner Alpha active + Vault Auditor standby).
 await page.click('#wp-connect');await page.click('[data-wallet="alpha"]');await page.waitForSelector('#wp-wallet-state.ok');
 await page.click('#wp-wallets-manage');await page.click('[data-wallet="beta"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Vault Auditor connected');
 await page.click('#wp-wallets-manage');await page.click('[data-switch-wallet="alpha"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Owner Alpha connected');

 // Create Vault 1 (25 ADA principal) and Vault 2 (20 ADA principal) via UI.
 const createVault=async principal=>{
  await page.click('#wp-nav a[href="/accounts/new"]');
  await page.fill('#wp-principal-input',principal);
  await page.click('button:text("Review transaction")');
  await page.waitForSelector('#wp-review-title');
  const id=await text('#wp-review-account');
  await signed();
  settle();
  return id;
 };
 const vault1=await createVault('25');
 const vault2=await createVault('20');
 assert.notEqual(vault1,vault2,'independent vaults must get distinct script identities (WP-09)');

 await page.click('#wp-nav a[href="/"]');
 await page.waitForSelector('#wp-vault-summary');
 assert.match(await text('#wp-vault-summary'),/Registered vaults: 2[\s\S]*Connected wallets: 2[\s\S]*Owned by active wallet: 2/);

 // Switch to Vault Auditor -> UI flags Owner Alpha ownership and refuses signing; switch back in 1 click.
 await page.click('[data-roster-switch="beta"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Vault Auditor connected');
 assert.match(await text('#wp-vault-summary'),/Owned by active wallet: 0/);
 await page.click(`[data-account-card="${vault1}"] a`);
 await page.waitForSelector('#wp-action-withdraw');
 await page.click('#wp-action-withdraw');await page.fill('#wp-withdraw-amount','1');await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('.notice:has-text("Not the owner wallet")');
 await page.keyboard.press('Escape');
 await page.click('#wp-wallets-manage');await page.click('[data-switch-wallet="alpha"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Owner Alpha connected');

 const openVault=async(vaultId,tab='Overview')=>{
  await page.click('#wp-nav a[href="/"]');
  await page.waitForSelector(`[data-account-card="${vaultId}"] a`);
  await page.click(`[data-account-card="${vaultId}"] a`);
  await page.waitForSelector('#wp-principal');
  if(tab!=='Overview')await page.click(`.tabs a:text("${tab}")`);
 };
 // Grant distinct mandates on Vault 1 (10 ADA budget, 3 ADA cap) and Vault 2 (8 ADA budget, 4 ADA cap).
 const expiry=new Date(Number(clock())+86400000).toISOString().slice(0,16);
 const grantVault=async(vaultId,limit,cap,delegateHash,merchant)=>{
  await openVault(vaultId,'Policy');
  await page.waitForSelector('#wp-action-set');
  await page.click('#wp-action-set');
  for(const [k,val] of [['limit',limit],['cap',cap],['delegate',delegateHash],['merchant',merchant],['expiry',expiry]])await page.fill(`#wp-set-${k}`,val);
  await page.click('#wp-action-dialog button[type="submit"]');await page.waitForSelector('#wp-review-title');
  await signed();
  await refresh();
  assert.equal(await text('#wp-policy-status'),'Active');
 };
 await grantVault(vault1,'10','3',d1.hash,merchant1);
 await grantVault(vault2,'8','4',d2.hash,merchant2);

 // Start isolated gateways/engines for Demo Agent 1 (Vault 1) and Demo Agent 2 (Vault 2) using @warppact/sdk.
 const provider=e.createBlockfrostProvider(backend.profile);
 const scripts=await e.createScriptSource({blueprint,blueprintHash:fixtures.G1.sha256,network:'devnet',genesisHash:provider.genesisHash});
 const startAgentStack=async(label,vaultId,delegate,pool,merchant,port)=>{
  const acc=await ownerSvc.owner.read(vaultId);
  const dRaw=await page.evaluate(async()=>{const r=await fetch('/owner/v1/accounts');return r.json();});
  const descriptor=dRaw.find(x=>x.accountId===vaultId);
  const inst=await scripts.verify(descriptor);
  let mono=0n;
  const signer=e.createDelegateSigner({delegateKey:Buffer.from(delegate.keyJson),pool,era:backend.profile.era,clock,monotonicClock:()=>mono,
   accounts:{[vaultId]:{scriptHash:inst.scriptHash,scriptAddress:inst.address,delegateKeyHash:delegate.hash,payTo:merchant,expiryMs:acc.policy.expiryMs}}});
  mono=241000n;
  const runtime=e.createEngineRuntime({ownerKeyHash:ownerKey.keyHash,provider,scripts,descriptors:[descriptor],clock,signer,delegateFunds:pool});
  const dir=temp(label),store=g.openStore(join(dir,'gateway.sqlite'),{exclusive:true}),pepper=g.loadSecret(join(dir,'auth.key'),{create:true});
  const none=async()=>{throw new v.ContractError('COMMERCE_UNAVAILABLE','No merchant in this test');};
  const gateway=g.createGateway({store,wallet:runtime.wallet,commerce:{quote:none,verify:none,settle:none,deliver:none},network:'devnet',clock});
  const auth=g.createAuth(store,pepper,clock);auth.registerPrincipal(label,vaultId,['read','preview','pay']);
  const bearer=auth.issueToken(label).token;
  const activity=g.createOwnerActivity({store,pepper,network:'devnet',clock,activity:gateway.activity});activity.registerAccount(descriptor);
  const server=g.createGatewayServer({gateway,auth,owner:{activity,origin}});await server.listen(port);
  const stop=gateway.start(100);
  closers.unshift(async()=>{await stop();await server.close();store.close();});
  return {client:sdk.createClient({baseUrl:`http://127.0.0.1:${port}`,token:bearer}),activity};
 };
 const s1=await startAgentStack('demo-agent-1',vault1,d1,pool1,merchant1,gwPort1);
 const s2=await startAgentStack('demo-agent-2',vault2,d2,pool2,merchant2,gwPort2);

 // Cross-vault scoping check: Agent 1 cannot spend from Vault 2.
 await assert.rejects(
  s1.client.requestPayment(vault2,{kind:'direct',amount:String(2n*ADA),payTo:merchant2,asset:'lovelace'},randomUUID()),
  err=>err instanceof sdk.WarpPactError&&err.code==='SCOPE_DENIED');

 // Both demo agents execute permitted payments on their respective vaults.
 const op1=await s1.client.requestPayment(vault1,{kind:'direct',amount:String(2n*ADA),payTo:merchant1,asset:'lovelace'},randomUUID());
 const op2=await s2.client.requestPayment(vault2,{kind:'direct',amount:String(3n*ADA),payTo:merchant2,asset:'lovelace'},randomUUID());
 const poll=async(client,vaultId,opId)=>{
  for(let i=0;i<60;i++){
   settle();
   const cur=await client.getOperation(vaultId,opId);
   if(cur.phase==='confirmed')return cur;
   await new Promise(r=>setTimeout(r,80));
  }
  throw new Error('operation did not confirm');
 };
 const res1=await poll(s1.client,vault1,op1.opId);
 const res2=await poll(s2.client,vault2,op2.opId);
 assert.equal(res1.phase,'confirmed');
 assert.equal(res2.phase,'confirmed');
 const rec1=await s1.client.getReceipt(vault1,op1.opId);
 const rec2=await s2.client.getReceipt(vault2,op2.opId);
 assert.equal(rec1.amount,String(2n*ADA));
 assert.equal(rec2.amount,String(3n*ADA));

 // Web UI shows Vault 1 activity via paired session + exact updated spend meters for BOTH vaults.
 await openVault(vault1,'Activity');
 await page.waitForSelector('#wp-pair-form[data-target="activity"]');
 await page.fill('#wp-pair-code',s1.activity.createPairingCode(vault1));await page.keyboard.press('Enter');
 await page.waitForSelector(`#wp-activity [data-op="${op1.opId}"]`);
 assert.match(await text(`[data-op="${op1.opId}"]`),/Confirmed/);
 await page.click('.tabs a:text("Policy")');await page.waitForSelector('#wp-spent');
 assert.match(await text('#wp-spent'),/2\.000000 ADA/);
 assert.equal(await page.getAttribute('#wp-budget-meter','aria-label'),'Budget utilization: 2.000000 ADA of 10.000000 ADA spent');

 await openVault(vault2,'Policy');
 await page.waitForSelector('#wp-spent');
 assert.match(await text('#wp-spent'),/3\.000000 ADA/);
 assert.equal(await page.getAttribute('#wp-budget-meter','aria-label'),'Budget utilization: 3.000000 ADA of 8.000000 ADA spent');

 // Stop gateways cleanly, then independently close Vault 1 (28 ADA payout) while Vault 2 remains unaffected.
 await closers.shift()();
 await closers.shift()();
 await openVault(vault1,'Overview');
 await page.waitForSelector('#wp-action-close');
 await page.click('#wp-action-close');
 assert.match(await text('#wp-close-payout'),/28\.000000 ADA/);
 await page.check('#wp-close-confirm');await page.click('#wp-action-dialog button[type="submit"]');await page.waitForSelector('#wp-review-title');
 const closeTx=await signed();
 settle();
 const payout=backend.chain.txs.get(closeTx).outputs.filter(o=>o.address===ownerAddress).reduce((sum,o)=>sum+BigInt(o.amount[0].quantity),0n);
 assert.ok(payout>=28n*ADA);
 await page.click('#wp-refresh');await page.waitForSelector('.notice:has-text("No account output on chain")');
 await openVault(vault2,'Overview');
 await page.waitForSelector('#wp-principal');
 assert.match(await text('#wp-principal'),/17\.000000 ADA/,'Vault 2 principal stays 17 ADA untouched by Vault 1 close');
 assert.deepEqual(errors,[]);
});
