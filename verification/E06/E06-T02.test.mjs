// E06-T02 owner lifecycle forms. Fixture-backed browser acceptance for create,
// fund, withdraw, policy grant/change, revoke, close/recover and the agent
// connection page. Run from the repo root:
//   node --test verification/E06/E06-T02.test.mjs
// Uses WP_WEB_PORT+1 (default 8562) on 127.0.0.1 so it can run beside E06-T01.
// The CIP-30 wallet is a scripted fake: no key, provider or public chain.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {buildOnce} from '../E02/fixtures.mjs';

const WEB='off-chain/web',OUT=`${WEB}/dist/e06-t02`;
const PORT=Number(process.env.WP_WEB_PORT??8561)+1;
const BASE=`http://127.0.0.1:${PORT}`;
const ACCOUNT='preprod:'+'55'.repeat(28)+'.5750';
const ENC=encodeURIComponent(ACCOUNT);
const OWNER='11'.repeat(28),DELEGATE='22'.repeat(28),SUBMITTED='5e'.repeat(32);
const DESKTOP={width:1280,height:800},PHONE={width:375,height:812};
const PREVIEW_LOVELACE=3000000n;

let server,browser,owner,v1;

function tsc(project){
 const r=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','--noEmit','-p',project],{encoding:'utf8'});
 assert.equal(r.status,0,`tsc -p ${project}\n${r.stdout}${r.stderr}`);
}

before(async()=>{
 assert.ok(existsSync(`${WEB}/index.html`),'run from the repository root');
 await buildOnce(); // V1 and the engine browser entry the console imports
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
 const collateral='82825820'+'aa'.repeat(32)+'00'+'82581d60'+'11'.repeat(28)+'1a3b9aca00';
 if(v==='multi'){
  const makeApi=(name,keyHash)=>({
   name,apiVersion:'0.1.0',icon:'',isEnabled:async()=>false,
   enable:async()=>({
    getNetworkId:async()=>0,
    getChangeAddress:async()=>'60'+keyHash,
    getUtxos:async()=>[collateral,utxo],
    getCollateral:async()=>[collateral],
    signTx:async(tx,partial)=>{window.wpCalls.push([name,'signTx',tx,partial]);return '80';},
    submitTx:async tx=>{window.wpCalls.push([name,'submitTx',tx]);return '${SUBMITTED}';},
   }),
  });
  window.cardano={alpha:makeApi('Alpha Vault','11'.repeat(28)),beta:makeApi('Beta Treasury','88'.repeat(28))};
  return;
 }
 window.cardano={testwallet:{name:'Test Wallet',apiVersion:'0.1.0',icon:'',isEnabled:async()=>false,
  enable:async()=>({
   getNetworkId:async()=>0,
   getChangeAddress:async()=>{reads++;return '60'+(v==='switch'&&reads>1?'99'.repeat(28):'11'.repeat(28));},
   getUtxos:async()=>v==='empty'?[collateral]:[collateral,utxo],
   getCollateral:async()=>[collateral],
   signTx:async(tx,partial)=>{window.wpCalls.push(['signTx',tx,partial]);if(v==='decline')throw {code:2,info:'User declined'};return '80';},
   submitTx:async tx=>{window.wpCalls.push(['submitTx',tx]);if(v==='refuse')throw {code:1,info:'Refused'};if(v==='lost')throw {code:2,info:'Failure'};return '${SUBMITTED}';},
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

test('submit_outcome: only an explicit refusal says nothing was sent; anything else stays unknown',async()=>{
 const r=await open(`/accounts/${ENC}`,{wallet:'refuse'});
 await connect(r.page);await openAction(r.page,'wp-action-fund');
 await r.page.fill('#wp-fund-principal','1');
 await r.page.click('#wp-action-dialog button[type="submit"]');await r.page.click('#wp-sign');
 await r.page.waitForSelector('.notice:has-text("Submission refused")');
 await r.close();
 const u=await open(`/accounts/${ENC}`,{wallet:'lost'});
 await connect(u.page);await openAction(u.page,'wp-action-fund');
 await u.page.fill('#wp-fund-principal','1');
 await u.page.click('#wp-action-dialog button[type="submit"]');await u.page.click('#wp-sign');
 await u.page.waitForSelector('#wp-outcome-unknown');
 assert.match(await text(u.page,'#wp-outcome-unknown'),/outcome unknown[\s\S]*Do not repeat/i);
 assert.equal(await u.page.locator('#wp-submitted').count(),0,'never shown as submitted');
 await u.page.click('#wp-done');
 await u.page.waitForSelector('#wp-submissions');
 assert.match(await text(u.page,'#wp-submissions'),/Fund account \(outcome unknown\)/);
 await u.close();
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
 assert.match(ok,/last confirmed mandate/,'the result names the state it was checked against');
 assert.match(ok,/close to expiry it can still refuse/,'near expiry the ledger can still refuse');
 assert.doesNotMatch(ok,/could pay/,'no promise that the payment can be made now');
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

// PR #26 review findings: the preview must not answer "Permitted" when the engine would refuse.
async function checkPaymentWithConfidence(confidence){
 const {account,fixtureClock}=await import('@warppact/v1/testing');
 return owner.checkPayment({...account,confidence,spendable:'0'},fixtureClock,PREVIEW_LOVELACE);
}

async function refusesPaymentForPendingAccount(){
 const check=await checkPaymentWithConfidence('pending');
 assert.equal(check.ok,false,'a pending account must not be permitted');
 assert.match(check.reason,/confirm/i);
}

async function refusesPaymentForStaleAccount(){
 const check=await checkPaymentWithConfidence('stale');
 assert.equal(check.ok,false,'a stale account must not be permitted');
 assert.match(check.reason,/reload/i);
}

async function refusesPaymentForUnrecognizedConfidence(){
 const check=await checkPaymentWithConfidence('confirmed-later');
 assert.equal(check.ok,false,'a confidence value other than confirmed must fail closed');
 assert.match(check.reason,/not confirmed/i);
}

function advanceFixtureClock(milliseconds){window.wpAdvanceClock(milliseconds);}

async function refusesPaymentCheckedAfterExpiry(){
 const {account,fixtureClock}=await import('@warppact/v1/testing');
 const {page,close}=await open(`/accounts/${ENC}`);
 await page.waitForSelector('#wp-preview-amount');
 await page.evaluate(advanceFixtureClock,(BigInt(account.policy.expiryMs)-fixtureClock+1n).toString());
 await page.fill('#wp-preview-amount','3');
 await page.click('text=Check payment');
 await page.waitForSelector('#wp-preview-result .notice');
 const preview=await text(page,'#wp-preview-result');
 await page.click('.tabs a:has-text("Policy")');
 await page.waitForSelector('#wp-policy-status');
 assert.match(await text(page,'#wp-policy-status'),/Expired/,'control: the clock moved past expiry');
 assert.match(preview,/mandate has expired/);
 await close();
}

test('unit_payment_pending: no permission while the account is unconfirmed',refusesPaymentForPendingAccount);
test('unit_payment_stale: no permission on a view that could not be refreshed',refusesPaymentForStaleAccount);
test('unit_payment_unrecognized_confidence: anything other than confirmed is refused',refusesPaymentForUnrecognizedConfidence);
test('payment_preview_expiry: the clock is read when the payment is checked',refusesPaymentCheckedAfterExpiry);

test('multiwallet_switcher: connect multiple CIP-30 wallets, switch active owner wallet, and enforce mobile layout',async()=>{
 const {page,close}=await open('/',{wallet:'multi',viewport:PHONE});
 await page.click('#wp-connect');
 await page.click('[data-wallet="alpha"]');
 await page.waitForSelector('#wp-wallet-state.ok');
 assert.equal(await text(page,'#wp-wallet-state'),'Alpha Vault connected');
 assert.equal(await text(page,'#wp-owner-key'),'11'.repeat(28));
 assert.match(await text(page,'#wp-vault-summary'),/Registered vaults: 1[\s\S]*Connected wallets: 1[\s\S]*Owned by active wallet: 1/);
 await page.click('#wp-wallets-manage');
 await page.waitForSelector('#wp-wallet-dialog[open]');
 await page.click('[data-wallet="beta"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Beta Treasury connected');
 assert.equal(await text(page,'#wp-wallets-manage'),'Wallets (2)');
 assert.equal(await text(page,'#wp-owner-key'),'88'.repeat(28));
 assert.equal(await page.locator('#wp-wallet-roster li').count(),2);
 assert.match(await text(page,'#wp-vault-summary'),/Connected wallets: 2[\s\S]*Owned by active wallet: 0/);
 assert.match(await text(page,'[data-account-card]'),/Owned by Alpha Vault/);
 await noOverflow(page);
 await page.click('[data-switch-owner="alpha"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Alpha Vault connected');
 assert.match(await text(page,'#wp-vault-summary'),/Owned by active wallet: 1/);
 await page.click('#wp-wallets-manage');
 await page.click('[data-switch-wallet="beta"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallet-state')?.textContent==='Beta Treasury connected');
 await page.click('#wp-wallets-manage');
 await page.click('[data-remove-wallet="alpha"]');
 await page.waitForFunction(()=>document.getElementById('wp-wallets-manage')?.textContent==='Add wallet');
 await page.getByRole('button',{name:'Disconnect'}).click();
 await page.waitForSelector('#wp-connect');
 await close();
});

test('ui_meters_and_agent_snippets: exact meters and developer stdio command without secrets',async()=>{
 const ov=await open(`/accounts/${ENC}`);
 await ov.page.waitForSelector('#wp-principal-meter');
 assert.equal(await ov.page.getAttribute('#wp-principal-meter','aria-label'),'Principal vs total locked ADA: 100.000000 ADA principal / 105.000000 ADA total');
 await ov.close();
 const pol=await open(`/accounts/${ENC}/policy`,{fixture:'afterpay'});
 await pol.page.waitForSelector('#wp-budget-meter');
 assert.equal(await pol.page.getAttribute('#wp-budget-meter','aria-label'),'Budget utilization: 3.000000 ADA of 25.000000 ADA spent');
 await pol.close();
 const ag=await open('/connect-agent');
 await ag.page.waitForSelector('#wp-agent-accounts pre.resource');
 assert.match(await text(ag.page,'#wp-agent-accounts pre.resource'),new RegExp(`stdio-server\\.js --account ${ACCOUNT.replace('.','\\.')}`));
 assert.equal(await ag.page.locator('input').count(),0);
 await ag.close();
});
