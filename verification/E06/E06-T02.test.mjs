// E06-T02 owner lifecycle forms. Fixture-backed browser acceptance for create,
// fund, withdraw, policy grant/change, revoke, close/recover and the agent
// connection page. Run from the repo root:
//   node --test verification/E06/E06-T02.test.mjs
// Uses WP_WEB_PORT+1 (default 8562) on 127.0.0.1 so it can run beside E06-T01.
// The CIP-30 wallet is a scripted fake: no key, provider or public chain.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import http,{createServer} from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const WEB='off-chain/web',OUT=`${WEB}/dist/e06-t02`;
const PORT=Number(process.env.WP_WEB_PORT??8561)+1;
const BASE=`http://127.0.0.1:${PORT}`;
const ACCOUNT='preprod:'+'55'.repeat(28)+'.5750';
const ENC=encodeURIComponent(ACCOUNT);
const OWNER='11'.repeat(28),DELEGATE='22'.repeat(28),SUBMITTED='5e'.repeat(32);
const DESKTOP={width:1280,height:800},PHONE={width:375,height:812};

let server,browser,owner,v1;

function tsc(project){
 const r=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','-p',project],{encoding:'utf8'});
 assert.equal(r.status,0,`tsc -p ${project}\n${r.stdout}${r.stderr}`);
}

before(async()=>{
 assert.ok(existsSync(`${WEB}/index.html`),'run from the repository root');
 tsc('shared/v1');
 tsc(WEB);
 const common={bundle:true,target:'es2022',logLevel:'silent'};
 await build({...common,entryPoints:[`${WEB}/tests/fixture-entry.ts`],outfile:`${OUT}/fixture/app.js`,format:'esm',platform:'browser'});
 await build({...common,entryPoints:[`${WEB}/src/main.ts`],outfile:`${OUT}/live/app.js`,format:'esm',platform:'browser'});
 await build({...common,entryPoints:[`${WEB}/src/owner.ts`],outdir:`${OUT}/node`,format:'esm',platform:'node',outExtension:{'.js':'.mjs'}});
 const live=readFileSync(`${OUT}/live/app.js`,'utf8');
 for(const marker of ['createGatewayFixture','createOwnerFixture','wpBumpSeq','1797163140000','55'.repeat(28)])assert.ok(!live.includes(marker),`production bundle must not contain fixture code (${marker})`);
 owner=await import(new URL(`../../${OUT}/node/owner.mjs`,import.meta.url));
 v1=await import('@warppact/v1');
 server=createServer((req,res)=>{
  const path=new URL(req.url,BASE).pathname;
  const send=(type,body,status=200)=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(body);};
  if(path==='/assets/app.js')return send('text/javascript',readFileSync(`${OUT}/fixture/app.js`));
  if(path==='/assets/styles.css')return send('text/css',readFileSync(`${WEB}/src/styles.css`));
  if(path.startsWith('/assets/'))return send('text/plain','not found',404);
  send('text/html; charset=utf-8',readFileSync(`${WEB}/index.html`));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(PORT,'127.0.0.1',resolve);});
 browser=await chromium.launch();
 console.log(`E06-T02 environment: node ${process.version}, chromium ${browser.version()}, ${BASE}, mode fixture, fake CIP-30 wallet`);
});

after(async()=>{await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());});

// Fake CIP-30 wallet. Records every signTx/submitTx call in window.wpCalls.
function walletScript(variant){
 return `(()=>{const v=${JSON.stringify(variant)};if(v==='none')return;
 window.wpCalls=[];let reads=0;
 const utxo='82825820'+'44'.repeat(32)+'00'+'82581d60'+'11'.repeat(28)+'1a05f5e100';
 window.cardano={testwallet:{name:'Test Wallet',apiVersion:'0.1.0',icon:'',isEnabled:async()=>false,
  enable:async()=>({
   getNetworkId:async()=>0,
   getChangeAddress:async()=>{reads++;return '60'+(v==='switch'&&reads>1?'99'.repeat(28):'11'.repeat(28));},
   getUtxos:async()=>v==='empty'?[]:[utxo],
   getCollateral:async()=>[utxo],
   signTx:async(tx,partial)=>{window.wpCalls.push(['signTx',tx,partial]);if(v==='decline')throw {code:2,info:'User declined'};return '80';},
   submitTx:async tx=>{window.wpCalls.push(['submitTx',tx]);return '${SUBMITTED}';},
  })}};})();`;
}

async function open(path,{fixture='active',wallet='ok',viewport=DESKTOP}={}){
 const context=await browser.newContext({viewport});
 await context.addInitScript({content:walletScript(wallet)});
 const page=await context.newPage();
 const errors=[];
 page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')errors.push(m.text());});
 page.on('pageerror',e=>errors.push(e.message));
 page.on('requestfailed',r=>errors.push(`request failed ${r.url()}`));
 await page.goto(`${BASE}${path}${path.includes('?')?'&':'?'}fixture=${fixture}`);
 await page.waitForSelector('h1');
 return {page,errors,async close(){assert.deepEqual(errors,[],'console and network must stay clean');await context.close();}};
}

async function connect(page){
 await page.click('#wp-connect');
 await page.click('[data-wallet="testwallet"]');
 await page.waitForSelector('#wp-wallet-state.ok');
 await page.waitForFunction(()=>!document.querySelector('[aria-busy="true"]'));
}
const calls=page=>page.evaluate(()=>window.wpCalls);
const text=(page,selector)=>page.locator(selector).first().innerText();
const activeId=page=>page.evaluate(()=>document.activeElement?.id);
const noOverflow=async page=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'no horizontal overflow');
const labelled=async page=>assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('input')].filter(i=>!i.labels?.length).map(i=>i.id)),[],'every input has a label');

async function openAction(page,id){
 await page.click(`#${id}`);
 await page.waitForSelector('#wp-action-dialog[open] form');
}
async function reviewAndSign(page){
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('#wp-review-title');
 assert.equal(await activeId(page),'wp-review-title','focus moves to the review');
 await page.click('#wp-sign');
 await page.waitForSelector('#wp-submitted');
}

test('unit_owner_helpers: CIP-30 output reference and change address decoding',()=>{
 assert.equal(owner.outRefFromUtxoHex('82825820'+'44'.repeat(32)+'00'+'a0'),'44'.repeat(32)+'#0');
 assert.equal(owner.outRefFromUtxoHex('82825820'+'44'.repeat(32)+'1818'),'44'.repeat(32)+'#24');
 assert.equal(owner.outRefFromUtxoHex('82825820'+'44'.repeat(32)+'190100'),'44'.repeat(32)+'#256');
 for(const bad of ['','zz','8282581f'+'44'.repeat(31)+'00','82825820'+'44'.repeat(32)+'20'])assert.equal(owner.outRefFromUtxoHex(bad),null,bad);
 assert.equal(owner.testnetAddressFromHex('60'+OWNER),v1.enterpriseAddress(OWNER));
 assert.match(owner.testnetAddressFromHex('00'+OWNER+'aa'.repeat(28)),/^addr_test1/);
 assert.equal(owner.testnetAddressFromHex('61'+OWNER),null,'mainnet header');
 assert.equal(owner.testnetAddressFromHex('60'+OWNER.slice(2)),null,'short');
});

test('create_requires_wallet: no form until the owner wallet is connected',async()=>{
 const {page,close}=await open('/accounts/new');
 assert.equal(await text(page,'h1'),'Create account');
 await page.waitForSelector('.notice:has-text("Connect the owner wallet")');
 assert.equal(await page.locator('form').count(),0);
 await close();
});

test('create_review_sign: exact amounts, seed input, partial sign then wallet submit',async()=>{
 const {page,close}=await open('/accounts/new');
 await connect(page);
 await page.fill('#wp-principal-input','1.1234567');
 await page.fill('#wp-reserve-input','0');
 await page.click('button[type="submit"]');
 await page.waitForSelector('#wp-principal-input[aria-invalid="true"]');
 assert.equal(await activeId(page),'wp-principal-input');
 assert.match(await text(page,'#wp-principal-input-error'),/at most six decimal places/);
 assert.match(await text(page,'#wp-reserve-input-error'),/more than zero/);
 await page.fill('#wp-principal-input','100');
 await page.fill('#wp-reserve-input','5');
 await page.click('button[type="submit"]');
 await page.waitForSelector('#wp-review-title');
 const review=await page.innerText('.review');
 assert.match(review,/Create account/);
 assert.match(review,/100\.000000 ADA 100000000 lovelace/);
 assert.match(review,/5\.000000 ADA 5000000 lovelace/);
 assert.match(review,new RegExp('44'.repeat(32)+'#0'),'seed taken from the wallet input');
 assert.match(await text(page,'#wp-review-fee'),/2\.000000 ADA 2000000 lovelace/);
 assert.match(await text(page,'#wp-review-collateral'),/5\.000000 ADA/);
 assert.deepEqual(await calls(page),[],'nothing signed before the explicit click');
 await page.click('#wp-sign');
 await page.waitForSelector('#wp-submitted');
 assert.equal(await text(page,'#wp-submitted-tx'),SUBMITTED);
 assert.match(await text(page,'#wp-submitted'),/waiting for confirmation/);
 assert.deepEqual(await calls(page),[['signTx','80',true],['submitTx','80']]);
 await close();
});

test('create_no_wallet_input: refuses without a seed input',async()=>{
 const {page,close}=await open('/accounts/new',{wallet:'empty'});
 await connect(page);
 await page.fill('#wp-principal-input','10');
 await page.click('button[type="submit"]');
 await page.waitForSelector('.notice:has-text("No wallet input available")');
 assert.deepEqual(await calls(page),[]);
 await close();
});

test('fund_no_optimistic_balance: submitted fund keeps the confirmed balance',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`);
 await connect(page);
 await page.waitForSelector('#wp-action-fund');
 await openAction(page,'wp-action-fund');
 assert.equal(await activeId(page),'wp-fund-principal');
 await page.fill('#wp-fund-principal','0');
 await page.click('#wp-action-dialog button[type="submit"]');
 assert.match(await text(page,'#wp-fund-principal-error'),/Enter an amount to add/);
 await page.fill('#wp-fund-principal','10.5');
 await reviewAndSign(page);
 await page.click('#wp-done');
 await page.waitForSelector('#wp-submissions');
 assert.match(await text(page,'#wp-submissions'),new RegExp(`Fund account: ${SUBMITTED}`));
 assert.match(await text(page,'#wp-principal'),/^100\.000000 ADA/,'principal stays at the confirmed value');
 await page.waitForFunction(()=>document.activeElement?.id==='wp-action-fund');
 await close();
});

test('sign_refused: declined signature submits nothing and returns to the form',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`,{wallet:'decline'});
 await connect(page);
 await openAction(page,'wp-action-fund');
 await page.fill('#wp-fund-principal','1');
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.click('#wp-sign');
 await page.waitForSelector('.notice:has-text("Signature declined")');
 assert.deepEqual((await calls(page)).map(c=>c[0]),['signTx'],'no submitTx after a refusal');
 await page.click('text=Back to the form');
 assert.equal(await page.inputValue('#wp-fund-principal'),'1');
 assert.equal(await activeId(page),'wp-fund-principal');
 await page.keyboard.press('Escape');
 await page.waitForSelector('#wp-action-dialog:not([open])',{state:'attached'});
 assert.equal(await page.locator('#wp-submissions').count(),0);
 await close();
});

test('stale_sequence_forces_review: a state change after review blocks signing',async()=>{
 const {page,close}=await open(`/accounts/${ENC}/policy`);
 await connect(page);
 await openAction(page,'wp-action-revoke');
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('#wp-sign');
 await page.evaluate(()=>window.wpBumpSeq());
 await page.click('#wp-sign');
 await page.waitForSelector('.notice:has-text("State changed")');
 assert.deepEqual(await calls(page),[],'nothing signed against a stale state');
 await page.getByRole('button',{name:'Reload and review again'}).click();
 await page.waitForSelector('#wp-action-dialog:not([open])',{state:'attached'});
 await page.waitForFunction(()=>document.getElementById('wp-action-revoke'));
 await page.click('nav.tabs a:text("Overview")');
 await page.waitForSelector('#wp-principal');
 assert.match(await page.innerText('main'),new RegExp('ab'.repeat(32)+'#0'),'fresh state is shown');
 await close();
});

test('wallet_context_change: switching wallet account stops the action',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`,{wallet:'switch'});
 await connect(page);
 await openAction(page,'wp-action-withdraw');
 await page.fill('#wp-withdraw-amount','1');
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('.notice:has-text("Not the owner wallet")');
 assert.equal(await page.locator('#wp-sign').count(),0);
 assert.deepEqual(await calls(page),[]);
 await close();
});

test('set_policy_limits: budget only goes down, cap, keys, merchant and expiry checked',async()=>{
 const {page,close}=await open(`/accounts/${ENC}/policy`);
 await connect(page);
 await openAction(page,'wp-action-set');
 assert.equal(await page.inputValue('#wp-set-limit'),'25.000000','prefilled from the confirmed policy');
 await page.fill('#wp-set-limit','30');
 await page.fill('#wp-set-cap','0');
 await page.fill('#wp-set-delegate',OWNER);
 await page.fill('#wp-set-merchant','addr_test1notanaddress');
 await page.fill('#wp-set-expiry','2020-01-01T00:00');
 await page.click('#wp-action-dialog button[type="submit"]');
 assert.match(await text(page,'#wp-set-limit-error'),/cannot be raised/);
 assert.match(await text(page,'#wp-set-cap-error'),/above zero/);
 assert.match(await text(page,'#wp-set-delegate-error'),/must not be the owner/);
 assert.match(await text(page,'#wp-set-merchant-error'),/enterprise key address/);
 assert.match(await text(page,'#wp-set-expiry-error'),/10 minutes in the future/);
 assert.equal(await activeId(page),'wp-set-limit');
 await page.fill('#wp-set-limit','20');
 await page.fill('#wp-set-cap','21');
 await page.fill('#wp-set-delegate',DELEGATE);
 await page.fill('#wp-set-merchant',v1.enterpriseAddress(DELEGATE));
 await page.click('#wp-action-dialog button[type="submit"]');
 assert.match(await text(page,'#wp-set-cap-error'),/cannot exceed the lifetime budget/);
 assert.match(await text(page,'#wp-set-merchant-error'),/must not be the delegate/);
 await page.fill('#wp-set-cap','4.5');
 await page.fill('#wp-set-merchant',v1.enterpriseAddress('33'.repeat(28)));
 await page.fill('#wp-set-expiry','2027-01-01T00:00');
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('#wp-review-title');
 const review=await page.innerText('.review');
 assert.match(review,/20\.000000 ADA 20000000 lovelace/);
 assert.match(review,/4\.500000 ADA 4500000 lovelace/);
 assert.match(review,/2027-01-01 00:00:00 UTC/);
 await page.click('#wp-sign');
 await page.waitForSelector('#wp-submitted');
 await page.click('#wp-done');
 await page.waitForSelector('#wp-submissions');
 assert.equal(await text(page,'#wp-policy-status'),'Active');
 assert.match(await page.innerText('main'),/Per-payment cap\s*5\.000000 ADA/,'old confirmed cap stays until confirmation');
 await close();
});

test('revoke_pending_not_effective: revocation is not shown as effective after submit',async()=>{
 const {page,close}=await open(`/accounts/${ENC}/policy`);
 await connect(page);
 await openAction(page,'wp-action-revoke');
 assert.match(await page.innerText('#wp-action-dialog'),/Until then the current mandate stays in force/);
 await reviewAndSign(page);
 await page.click('#wp-done');
 await page.waitForSelector('#wp-submissions');
 assert.match(await text(page,'#wp-submissions'),/Revoke mandate/);
 assert.equal(await text(page,'#wp-policy-status'),'Active');
 await close();
});

test('close_recovery_dialog: full payout, explicit confirmation and external costs',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`);
 await connect(page);
 await openAction(page,'wp-action-close');
 assert.match(await text(page,'#wp-close-payout'),/^105\.000000 ADA 105000000 lovelace/);
 assert.match(await page.innerText('#wp-action-dialog'),/does not need the gateway or the delegate/);
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('#wp-close-error:not([hidden])');
 assert.equal(await activeId(page),'wp-close-confirm');
 await page.check('#wp-close-confirm');
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('#wp-review-payout');
 assert.match(await text(page,'#wp-review-payout'),/^105\.000000 ADA/);
 assert.match(await text(page,'#wp-review-fee'),/2\.000000 ADA/);
 assert.match(await page.innerText('.review'),new RegExp(v1.enterpriseAddress(OWNER)));
 await page.click('#wp-sign');
 await page.waitForSelector('#wp-submitted');
 await close();
});

test('withdraw_bounds: amount must be positive and within principal',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`);
 await connect(page);
 await openAction(page,'wp-action-withdraw');
 for(const [value,message] of [['100.000001',/exceeds the principal/],['0',/above zero/],['abc',/six decimal places/]]){
  await page.fill('#wp-withdraw-amount',value);
  await page.click('#wp-action-dialog button[type="submit"]');
  assert.match(await text(page,'#wp-withdraw-amount-error'),message,value);
 }
 await page.fill('#wp-withdraw-amount','50');
 await page.click('#wp-action-dialog button[type="submit"]');
 await page.waitForSelector('#wp-review-amount');
 assert.match(await text(page,'#wp-review-amount'),/^50\.000000 ADA 50000000 lovelace/);
 await close();
});

test('actions_paused_when_unconfirmed: pending or stale state offers no owner action',async()=>{
 for(const fixture of ['pending','stale']){
  const {page,close}=await open(`/accounts/${ENC}`,{fixture});
  await page.waitForSelector('.notice:has-text("Actions paused")');
  assert.equal(await page.locator('#wp-action-fund').count(),0,fixture);
  await close();
 }
});

test('actions_unpaired: owner actions need a paired owner session',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`,{fixture:'unpaired'});
 await page.waitForSelector('.notice.error:has-text("Owner session not paired")');
 assert.equal(await page.locator('#wp-action-fund').count(),0);
 await close();
});

test('connect_agent_view: scoped tools, account IDs and no credential shown',async()=>{
 const {page,close}=await open('/connect-agent');
 assert.equal(await text(page,'h1'),'Connect an agent');
 await page.waitForSelector('#wp-agent-accounts');
 assert.match(await text(page,'#wp-agent-accounts'),new RegExp(ACCOUNT.replace('.','\\.')));
 assert.deepEqual(await page.locator('#wp-agent-tool-list li').allInnerTexts(),['wallet_balance','wallet_permissions','wallet_preview','wallet_pay','wallet_status','wallet_receipt']);
 assert.match(await page.innerText('main'),/never sees, stores or displays it/);
 assert.equal(await page.locator('input').count(),0,'no credential field');
 await close();
});

test('forms_responsive_a11y: dialogs at 375px, labels, no overflow',async()=>{
 for(const [path,id] of [[`/accounts/${ENC}`,'wp-action-fund'],[`/accounts/${ENC}/policy`,'wp-action-set'],[`/accounts/${ENC}`,'wp-action-close']]){
  const {page,close}=await open(path,{viewport:PHONE});
  await connect(page);
  await openAction(page,id);
  await labelled(page);await noOverflow(page);
  await page.click('#wp-action-dialog button[type="submit"]');
  await page.waitForFunction(()=>document.querySelector('#wp-review-title,[aria-invalid="true"]'));
  await noOverflow(page);
  await page.keyboard.press('Escape');
  await page.waitForFunction(id=>document.activeElement?.id===id,id);
  await close();
 }
 const create=await open('/accounts/new',{viewport:PHONE});
 await connect(create.page);
 await labelled(create.page);await noOverflow(create.page);
 await create.close();
});

test('unit_payment_check: Pay limits from 04 against the confirmed state',async()=>{
 const f=await import('@warppact/v1/testing');
 const now=f.fixtureClock,a=f.account;
 assert.deepEqual(owner.checkPayment(a,now,5000000n),{ok:true,remainingAfter:'20000000',principalAfter:'95000000'});
 assert.equal(owner.checkPayment(f.afterPay,now,5000000n).remainingAfter,'17000000','spent reduces the remaining budget');
 assert.match(owner.checkPayment(a,now,5000001n).reason,/per-payment cap/);
 assert.match(owner.checkPayment(a,now,0n).reason,/above zero/);
 assert.match(owner.checkPayment({...a,policy:{...a.policy,spent:'22000000'}},now,4000000n).reason,/remaining lifetime budget of 3\.000000 ADA/);
 assert.match(owner.checkPayment({...a,principal:'2000000'},now,3000000n).reason,/principal/);
 assert.match(owner.checkPayment(a,BigInt(a.policy.expiryMs),1n).reason,/expired/);
 assert.match(owner.checkPayment({...a,policy:{...a.policy,enabled:false}},now,1n).reason,/No active mandate/);
});

test('payment_preview: permitted and refused amounts, nothing signed',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`);
 await page.waitForSelector('#wp-preview-amount');
 await page.fill('#wp-preview-amount','5');
 await page.click('text=Check payment');
 await page.waitForSelector('#wp-preview-result .notice.ok');
 const ok=await text(page,'#wp-preview-result');
 assert.match(ok,/Permitted/);
 assert.match(ok,/20\.000000 ADA 20000000 lovelace/);
 assert.match(ok,/95\.000000 ADA 95000000 lovelace/);
 assert.match(ok,new RegExp(v1.enterpriseAddress('33'.repeat(28))));
 await page.fill('#wp-preview-amount','5.000001');
 await page.click('text=Check payment');
 await page.waitForSelector('#wp-preview-result .notice.warn');
 assert.match(await text(page,'#wp-preview-result'),/per-payment cap of 5\.000000 ADA/);
 await page.fill('#wp-preview-amount','1.1234567');
 await page.click('text=Check payment');
 assert.match(await text(page,'#wp-preview-amount-error'),/six decimal places/);
 assert.equal(await text(page,'#wp-preview-result'),'');
 assert.deepEqual(await calls(page),[],'the preview never touches the wallet');
 await close();
 for(const [fixture,reason] of [['revoked',/No active mandate/],['expired',/expired/]]){
  const r=await open(`/accounts/${ENC}`,{fixture});
  await r.page.fill('#wp-preview-amount','1');
  await r.page.click('text=Check payment');
  await r.page.waitForSelector('#wp-preview-result .notice.warn');
  assert.match(await text(r.page,'#wp-preview-result'),reason,fixture);
  await r.close();
 }
});

// G3 handoff (ledger G3 dependents): the production bundle against the merged E04 gateway
// over its scripted test adapter (verification/E04/fixture-server.mjs). Every balance and
// operation it returns is fabricated. A test-only server serves the console and forwards
// /owner/* to the gateway on the same origin, as the loopback launcher does.
let gw=null;
async function gatewayEnv(){
 if(gw)return gw;
 const {mkdtempSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const r=spawnSync('npm',['run','build','--workspace','@warppact/gateway'],{encoding:'utf8',shell:process.platform==='win32'});
 assert.equal(r.status,0,`gateway build\n${r.stdout}${r.stderr}`);
 await build({entryPoints:[`${WEB}/src/gateway.ts`],outfile:`${OUT}/node/gateway.mjs`,bundle:true,target:'es2022',logLevel:'silent',format:'esm',platform:'node'});
 const client=await import(new URL(`../../${OUT}/node/gateway.mjs`,import.meta.url));
 const {startFixtureServer}=await import('../E04/fixture-server.mjs');
 const {direct}=await import('../E04/fixtures.mjs');
 const seen=[];
 let target=null;
 const proxy=createServer((req,res)=>{
  const path=new URL(req.url,'http://x').pathname;
  if(path.startsWith('/owner/')){
   seen.push({method:req.method,path,authorization:req.headers.authorization??null,cookie:req.headers.cookie??null});
   const up=new URL(target);
   const headers={...req.headers,host:up.host};
   const forward=http.request({host:up.hostname,port:up.port,method:req.method,path:req.url,headers},answer=>{res.writeHead(answer.statusCode,answer.headers);answer.pipe(res);});
   forward.on('error',()=>{res.writeHead(502,{'content-type':'text/plain'});res.end('bad gateway');});
   return req.pipe(forward);
  }
  const send=(type,body,status=200)=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store'});res.end(body);};
  if(path==='/assets/app.js')return send('text/javascript',readFileSync(`${OUT}/live/app.js`));
  if(path==='/assets/styles.css')return send('text/css',readFileSync(`${WEB}/src/styles.css`));
  if(path.startsWith('/assets/'))return send('text/plain','not found',404);
  send('text/html; charset=utf-8',readFileSync(`${WEB}/index.html`));
 });
 await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
 const origin=`http://127.0.0.1:${proxy.address().port}`;
 const fixture=await startFixtureServer(mkdtempSync(join(tmpdir(),'wp-e06-gw-')),{origin});
 target=fixture.url;
 const token=readFileSync(fixture.tokenFile,'utf8').trim();
 gw={client,fixture,origin,seen,token,direct,
  close:async()=>{await fixture.close();await new Promise(resolve=>{proxy.close(()=>resolve());proxy.closeAllConnections();});}};
 return gw;
}
after(async()=>{await gw?.close();});

test('unit_gateway_client: pairing code normalization and fail-closed responses',async()=>{
 const {client}=await gatewayEnv();
 assert.equal(client.normalizePairingCode(' abcd-efgh-jkmn '),'ABCDEFGHJKMN');
 for(const bad of ['','ABCDEFGHJKM','ABCDEFGHJKMNP','ABCDEFGHJKM0','ABCDEFGHJKMI'])assert.equal(client.normalizePairingCode(bad),null,bad);
 const fake=(status,type,body)=>client.ownerSessionClient({fetch:async()=>new Response(body,{status,headers:{'content-type':type}})});
 const code=async promise=>{try{await promise;return 'resolved';}catch(error){return error.code;}};
 assert.equal(await code(fake(200,'text/html','<!doctype html>').accounts()),'PROVIDER_UNAVAILABLE','HTML fallback is not data');
 assert.equal(await code(fake(200,'application/json','{"x":1}').accounts()),'PROVIDER_UNAVAILABLE','wrong shape');
 assert.equal(await code(fake(200,'application/json','[{"accountId":"x"}]').accounts()),'PROVIDER_UNAVAILABLE','invalid descriptor');
 assert.equal(await code(fake(401,'application/json',JSON.stringify({code:'UNAUTHENTICATED',message:'m',opId:null,retryable:false})).accounts()),'UNAUTHENTICATED');
 assert.equal(await code(fake(500,'application/json','{"code":"NOPE"}').accounts()),'PROVIDER_UNAVAILABLE','unknown error envelope');
 assert.equal(await code(client.ownerSessionClient({fetch:async()=>{throw new TypeError('offline');}}).activity('a',null)),'PROVIDER_UNAVAILABLE');
 let request=null;
 await code(client.ownerSessionClient({fetch:async(url,init)=>{request={url,init};throw new TypeError('x');}}).activity('preprod:a.1','c 1'));
 assert.equal(request.url,'/owner/v1/activity/preprod%3Aa.1?cursor=c%201');
 assert.equal(request.init.credentials,'same-origin');
});

test('gateway_pairing_reads_scope: production bundle pairs read-only against the E04 test gateway',async()=>{
 const env=await gatewayEnv();
 const enc=encodeURIComponent(env.fixture.accountId);
 const context=await browser.newContext({viewport:DESKTOP});
 const page=await context.newPage();
 await page.goto(env.origin+'/');
 await page.waitForSelector('#wp-pair-form');
 assert.equal(await page.locator('#wp-pair-form').getByText('Pairing cannot sign, pay or change anything.').count(),1);

 await page.fill('#wp-pair-code','abc');await page.click('#wp-pair-submit');
 assert.match(await page.innerText('#wp-pair-code-error'),/12-character code/);
 assert.equal((await page.evaluate(()=>document.activeElement?.id)),'wp-pair-code');
 assert.equal(env.seen.filter(s=>s.method==='POST').length,0,'invalid code is not sent');

 await page.fill('#wp-pair-code','2222-2222-2222');await page.click('#wp-pair-submit');
 await page.waitForFunction(()=>!document.getElementById('wp-pair-code-error').hidden&&/not accepted/.test(document.getElementById('wp-pair-code-error').textContent));

 const typed=env.fixture.pairingCode.toLowerCase().replace(/(.{4})(?=.)/g,'$1-');
 await page.fill('#wp-pair-code',typed);await page.click('#wp-pair-submit');
 await page.waitForSelector('.cards .card');
 assert.match(await page.innerText('.cards'),new RegExp(env.fixture.accountId.replace('.','\\.')));
 assert.equal(await page.evaluate(()=>document.cookie),'','session cookie is HttpOnly');
 assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0,'nothing stored by the console');
 assert.ok(!(await page.content()).includes(env.fixture.pairingCode),'code is not kept in the page');
 assert.ok(!(await page.content()).includes(env.token),'agent credential never reaches the console');

 // An agent payment through the agent API (token stays in this Node process).
 const opRes=await fetch(`${env.fixture.url}/v1/accounts/${enc}/operations`,{method:'POST',
  headers:{authorization:`Bearer ${env.token}`,'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify(env.direct)});
 assert.ok([200,202].includes(opRes.status),`agent request ${opRes.status}`);
 const op=await opRes.json();

 await page.click(`a[href="/accounts/${enc}"]`);
 await page.waitForSelector('main .notice.error');
 assert.match(await page.innerText('main'),/Code: PROVIDER_UNAVAILABLE/,'owner reads stay closed until G2');
 assert.doesNotMatch(await page.innerText('main'),/\d+\.\d{6} ADA/,'no balance without the owner service');
 await page.click('.tabs a:text("Activity")');
 await page.waitForSelector(`#wp-activity [data-op="${op.opId}"]`);
 assert.match(await page.innerText(`[data-op="${op.opId}"]`),/Payment/);

 const other=encodeURIComponent('preprod:'+'66'.repeat(28)+'.1');
 await page.goto(`${env.origin}/accounts/${other}/activity`);
 await page.waitForSelector('main .notice.error');
 assert.match(await page.innerText('main'),/Code: SCOPE_DENIED/,'session reaches only its own account');

 assert.ok(env.seen.every(s=>s.authorization===null),'browser never sends an Authorization header');
 assert.ok(env.seen.some(s=>s.cookie?.startsWith('wp_owner=')),'reads use the session cookie');
 await context.close();

 const second=await browser.newContext({viewport:PHONE});
 const p2=await second.newPage();
 await p2.goto(env.origin+'/');
 await p2.waitForSelector('#wp-pair-form');
 await p2.fill('#wp-pair-code',env.fixture.pairingCode);await p2.click('#wp-pair-submit');
 await p2.waitForFunction(()=>/not accepted/.test(document.getElementById('wp-pair-code-error').textContent));
 assert.ok(await p2.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'no horizontal overflow');
 await second.close();
});
