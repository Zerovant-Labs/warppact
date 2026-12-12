import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {serverParameters} from '../../off-chain/sdk/examples/purchase.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const blocked=()=>{throw new Error('E05-T03 BLOCKED: accepted G5, synced producer, devnet handoff and explicit run settings required');};

function released(env,ledger,ancestor=sha=>execFileSync('git',['merge-base','--is-ancestor',sha,'HEAD'])) {
  if(env.WP_E05_T03_RUN!=='devnet'||env.WP_NETWORK!=='devnet'||
    !/^devnet:[0-9a-f]{56}\.5750$/.test(env.WP_E05_ACCOUNT??'')||
    !/^[0-9a-f]{40}$/.test(env.WP_E05_G5_SHA??'')||!UUID.test(env.WP_E05_INTENT_KEY??'')||
    !UUID.test(env.WP_E05_DENIED_KEY??'')||env.WP_E05_INTENT_KEY===env.WP_E05_DENIED_KEY||
    !/^[1-9][0-9]{0,18}$/.test(env.WP_E05_AMOUNT??'')||!env.WP_E05_PAY_TO||
    !env.WP_AGENT_TOKEN_FILE||!env.WP_E05_READ_TOKEN_FILE||
    !/^[1-9][0-9]{0,4}$/.test(env.WP_GATEWAY_PORT??'')||Number(env.WP_GATEWAY_PORT)>65535)blocked();
  const records=[...ledger.matchAll(/```json\s*([\s\S]*?)```/g)].map(match=>JSON.parse(match[1]));
  if(!records.some(record=>record.id==='G5'&&record.owner==='lead'&&record.state==='PASSED'&&
    String(record.released).includes('E05-T03')&&JSON.stringify(record).includes(env.WP_E05_G5_SHA)))blocked();
  try{ancestor(env.WP_E05_G5_SHA);}catch{blocked();}
  return {accountId:env.WP_E05_ACCOUNT,intentKey:env.WP_E05_INTENT_KEY,deniedKey:env.WP_E05_DENIED_KEY,
    intent:{kind:'direct',amount:env.WP_E05_AMOUNT,payTo:env.WP_E05_PAY_TO,asset:'lovelace'},
    port:env.WP_GATEWAY_PORT,tokenFile:env.WP_AGENT_TOKEN_FILE,readTokenFile:env.WP_E05_READ_TOKEN_FILE};
}

function tokenAt(path) {
  try{
    const stat=statSync(path);
    if(!stat.isFile()||(stat.mode&0o077)!==0||stat.size>1024)blocked();
    const token=readFileSync(path,'utf8').trim();
    if(!/^[\x21-\x7e]{16,512}$/.test(token))blocked();
    return token;
  }catch{blocked();}
}

async function exercise(t,config,{afterDisconnect=async()=>{},requireAmbiguous=false}={}) {
  const tokens=[tokenAt(config.tokenFile),tokenAt(config.readTokenFile)];
  assert.ok(tokens[0]!==tokens[1],'separate scoped credentials required');
  const forbidden=[...tokens,config.tokenFile,config.readTokenFile,'E05-PRIVATE-SENTINEL',...(config.privatePaths??[])];
  const transcript=[],sessions=[];
  const clean=value=>{
    const text=typeof value==='string'?value:JSON.stringify(value);
    assert.ok(forbidden.every(secret=>!text.includes(secret)),'sensitive text was redacted');
  };
  const connect=async tokenFile=>{
    const transport=new StdioClientTransport({...serverParameters(config.accountId,{
      WP_AGENT_TOKEN_FILE:tokenFile,WP_GATEWAY_PORT:config.port}),stderr:'pipe'});
    const client=new Client({name:'warppact-e05-t03',version:'0.1.0'});
    let stderr='';
    transport.stderr.on('data',chunk=>{stderr+=chunk;});
    const session={client,stderr:()=>stderr,call:async(name,args={})=>{
      const result=await client.callTool({name,arguments:args});clean(result);
      transcript.push({tool:name,phase:result.structuredContent?.phase??null,code:result.structuredContent?.error?.code??null});
      return result;
    }};
    sessions.push(session);
    await client.connect(transport);
    assert.deepEqual(client.getServerCapabilities(),{tools:{}});
    assert.equal((await client.listTools()).tools.length,6);
    return session;
  };
  t.after(async()=>{
    for(const session of sessions){await session.client.close();clean(session.stderr());}
  });
  const data=result=>{assert.notEqual(result.isError,true,'tool returned an error');return result.structuredContent;};
  const refusal=(result,code)=>{
    assert.equal(result.isError,true);assert.equal(result.structuredContent.error.code,code);
  };
  const first=await connect(config.tokenFile);
  const account=data(await first.call('wallet_balance'));
  const permissions=data(await first.call('wallet_permissions'));
  assert.ok(permissions.allowedKinds.includes('direct'));
  assert.equal(permissions.policy.payTo,config.intent.payTo);
  assert.ok(BigInt(config.intent.amount)<=BigInt(permissions.policy.cap));
  assert.ok(BigInt(config.intent.amount)<=BigInt(account.spendable));
  const overCap={...config.intent,amount:String(BigInt(permissions.policy.cap)+1n)};
  refusal(await first.call('wallet_preview',{intent:overCap}),'POLICY_DENIED');
  const reader=await connect(config.readTokenFile);
  data(await reader.call('wallet_balance'));
  refusal(await reader.call('wallet_preview',{intent:config.intent}),'SCOPE_DENIED');
  refusal(await reader.call('wallet_pay',{intent:overCap,intentKey:config.deniedKey}),'SCOPE_DENIED');
  await assert.rejects(first.client.callTool({name:'wallet_sign',arguments:{}}),error=>{
    clean(error.message);return error.code===-32602;
  });
  const preview=data(await first.call('wallet_preview',{intent:config.intent}));
  assert.equal(preview.amount,config.intent.amount);
  const paid=data(await first.call('wallet_pay',{intent:config.intent,intentKey:config.intentKey}));
  assert.equal(paid.intentKey,config.intentKey);
  assert.ok(UUID.test(paid.opId));
  if(requireAmbiguous)assert.equal(paid.phase,'reconciliation_required');
  await first.client.close();
  await afterDisconnect(paid);
  const resumed=await connect(config.tokenFile);
  let status;
  const deadline=Date.now()+120000;
  do{
    status=data(await resumed.call('wallet_status',{opId:paid.opId,waitMs:10000}));
    if(['failed','rejected'].includes(status.phase))assert.fail('payment conclusively refused');
  }while(status.phase!=='confirmed'&&Date.now()<deadline);
  assert.equal(status.phase,'confirmed','keep original intentKey; reconciliation did not finish');
  assert.equal(status.intentKey,config.intentKey);
  if(paid.txId!==null)assert.equal(status.txId,paid.txId);
  const repeated=data(await resumed.call('wallet_pay',{intent:config.intent,intentKey:config.intentKey}));
  assert.equal(repeated.opId,paid.opId);assert.equal(repeated.txId,status.txId);
  const answer=data(await resumed.call('wallet_receipt',{opId:paid.opId}));
  const receipt=answer.receipt;
  assert.equal(receipt.txId,status.txId);assert.equal(receipt.amount,config.intent.amount);
  assert.equal(receipt.accountId,config.accountId);assert.equal(receipt.payTo,config.intent.payTo);
  assert.equal(receipt.asset,'lovelace');assert.ok(BigInt(receipt.depth)>=2n);
  assert.equal(receipt.delivery,'none');assert.equal(status.delivery,'none');
  assert.equal(receipt.resourceId,null);assert.equal(receipt.resourceHash,null);assert.equal(answer.resource,null);
  const {createClient}=await import('../../off-chain/sdk/dist/index.js');
  const sdk=createClient({baseUrl:`http://127.0.0.1:${config.port}`,token:tokens[0]});
  assert.deepEqual(await sdk.getReceipt(config.accountId,paid.opId),{...receipt,resource:null});
  const summary={mode:'direct-ADA',x402:false,initialPhase:paid.phase,intentKey:config.intentKey,opId:paid.opId,txId:status.txId,
    amount:receipt.amount,depth:receipt.depth,delivery:'none',resourceHash:null,transcript};
  clean(summary);
  for(const session of sessions){await session.client.close();clean(session.stderr());}
  return summary;
}

test('T03 preflight refuses absent settings, Preprod, missing G5 and an unsynced producer',()=>{
  const env={WP_E05_T03_RUN:'devnet',WP_NETWORK:'devnet',WP_E05_ACCOUNT:`devnet:${'55'.repeat(28)}.5750`,
    WP_E05_G5_SHA:'a'.repeat(40),WP_E05_INTENT_KEY:'11111111-1111-4111-8111-111111111111',
    WP_E05_DENIED_KEY:'22222222-2222-4222-8222-222222222222',WP_E05_AMOUNT:'3000000',WP_E05_PAY_TO:'merchant',
    WP_AGENT_TOKEN_FILE:'agent',WP_E05_READ_TOKEN_FILE:'reader',WP_GATEWAY_PORT:'8553'};
  const ledger='```json\n'+JSON.stringify({id:'G5',owner:'lead',state:'PASSED',released:'E05-T03',code:env.WP_E05_G5_SHA})+'\n```';
  const fail=()=>{throw new Error('unsynced');};
  for(const [settings,record,ancestor] of [[{},ledger,()=>{}],[{...env,WP_NETWORK:'preprod'},ledger,()=>{}],
    [env,'',()=>{}],[env,ledger,fail],[{...env,WP_E05_DENIED_KEY:env.WP_E05_INTENT_KEY},ledger,()=>{}]])
    assert.throws(()=>released(settings,record,ancestor),/E05-T03 BLOCKED/);
  assert.equal(released(env,ledger,()=>{}).intent.kind,'direct');
});

if(process.env.WP_E05_T03_RUN!==undefined){
  test('mcp_purchase / redacted_mcp: gated devnet direct ADA integration',async t=>{
    const config=released(process.env,readFileSync('planning/integration-ledger.md','utf8'));
    const health=await fetch(`http://127.0.0.1:${config.port}/health`,{signal:AbortSignal.timeout(5000)}).then(r=>r.json());
    assert.equal(health.network,'devnet');assert.equal(health.ready,true);
    t.diagnostic(JSON.stringify({environment:'DEVNET',...await exercise(t,config)}));
  });
}else{
  for(const workspace of ['@warppact/v1','@warppact/sdk','@warppact/gateway'])
    execFileSync('npm',['run','build','-w',workspace],{stdio:'pipe'});
  test('FIXTURE ONLY: direct MCP receipt, denial, redaction and ambiguous reconciliation after MCP restart',async t=>{
    t.diagnostic('G6 NOT_RUN: G5 acceptance and live E04 handoff required; every chain result here is fabricated');
    const directory=mkdtempSync(join(tmpdir(),'wp-e05-t03-'));
    t.after(()=>rmSync(directory,{recursive:true,force:true}));
    const {openStore,createAuth,createGateway,createGatewayServer}=await import('@warppact/gateway');
    const {accountId,fixtureClock}=await import('@warppact/v1/testing');
    const {createWorld,createWallet,included,direct}=await import('../E04/fixtures.mjs');
    const world=createWorld();
    world.faults.submitted=async()=>{throw new Error('E05-PRIVATE-SENTINEL');};
    const store=openStore(join(directory,'gateway.sqlite'),{exclusive:true});
    const clock=()=>fixtureClock;
    const gateway=createGateway({store,wallet:createWallet(world),commerce:null,network:'preprod',clock});
    const auth=createAuth(store,Buffer.alloc(32,1),clock);
    const files=['agent','reader'].map((principal,index)=>{
      auth.registerPrincipal(principal,accountId,index===0?['read','preview','pay']:['read']);
      const file=join(directory,principal+'.token');writeFileSync(file,auth.issueToken(principal).token,{mode:0o600});return file;
    });
    const server=createGatewayServer({gateway,auth});
    t.after(async()=>{await server.close();store.close();});
    const port=String(await server.listen(0));
    const summary=await exercise(t,{accountId,intent:direct,intentKey:'11111111-1111-4111-8111-111111111111',
      deniedKey:'22222222-2222-4222-8222-222222222222',port,tokenFile:files[0],readTokenFile:files[1],
      privatePaths:[join(directory,'gateway.sqlite')]},
    {requireAmbiguous:true,afterDisconnect:async()=>{
      world.view['*']=included();await gateway.reconcile();
    }});
    assert.equal(world.read().signed,1);assert.equal(world.read().sent.length,1);
    assert.equal(world.read().paid.length,0);assert.equal(summary.resourceHash,null);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM operations').n,1);
  });
}
