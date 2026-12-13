// E06-T01 wallet routes and states. Fixture-backed browser acceptance at
// desktop and 375px. Run from the repo root:
//   node --test verification/E06/E06-T01.test.mjs
// Uses WP_WEB_PORT (default 8561) on 127.0.0.1. No network, wallet key or
// public chain is touched; every value comes from the shared V1 fixtures.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {buildOnce} from '../E02/fixtures.mjs';

const WEB='off-chain/web',OUT=`${WEB}/dist/e06-t01`;
const PORT=Number(process.env.WP_WEB_PORT??8561);
const BASE=`http://127.0.0.1:${PORT}`;
const ACCOUNT='preprod:'+'55'.repeat(28)+'.5750';
const ENC=encodeURIComponent(ACCOUNT);
const OP='10000000-0000-4000-8000-000000000002';
const DESKTOP={width:1280,height:800},PHONE={width:375,height:812};

let server,browser,bundle='fixture',ui,routes,owner;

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
 await build({...common,entryPoints:[`${WEB}/src/ui.ts`,`${WEB}/src/routes.ts`,`${WEB}/src/owner.ts`],outdir:`${OUT}/node`,format:'esm',platform:'node',outExtension:{'.js':'.mjs'}});
 const live=readFileSync(`${OUT}/live/app.js`,'utf8');
 for(const marker of ['createGatewayFixture','createOwnerFixture','1797163140000','55'.repeat(28)])assert.ok(!live.includes(marker),`production bundle must not contain fixture data (${marker})`);
 [ui,routes,owner]=await Promise.all(['ui','routes','owner'].map(n=>import(new URL(`../../${OUT}/node/${n}.mjs`,import.meta.url))));
 server=createServer((req,res)=>{
  const path=new URL(req.url,BASE).pathname;
  const send=(type,body,status=200)=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(body);};
  if(path==='/assets/app.js')return send('text/javascript',readFileSync(`${OUT}/${bundle}/app.js`));
  if(path==='/assets/styles.css')return send('text/css',readFileSync(`${WEB}/src/styles.css`));
  if(path.startsWith('/assets/'))return send('text/plain','not found',404);
  send('text/html; charset=utf-8',readFileSync(`${WEB}/index.html`));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(PORT,'127.0.0.1',resolve);});
 browser=await chromium.launch();
 console.log(`E06-T01 environment: node ${process.version}, chromium ${browser.version()}, ${BASE}, mode fixture, viewports ${DESKTOP.width}x${DESKTOP.height} and ${PHONE.width}x${PHONE.height}`);
});

after(async()=>{await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());});

function walletScript(variant){
 return `(()=>{const v=${JSON.stringify(variant)};if(v==='none')return;
 const key=v==='other'?'99'.repeat(28):'11'.repeat(28);
 window.cardano={testwallet:{name:'Test Wallet',apiVersion:'0.1.0',icon:'',isEnabled:async()=>false,
  enable:async()=>{if(v==='refuse')throw {code:-3,info:'User declined'};
   return {getNetworkId:async()=>v==='mainnet'?1:0,getChangeAddress:async()=>'60'+key,getUtxos:async()=>[],getCollateral:async()=>[],signTx:async()=>{throw {code:2,info:'not used'};}};}}};})();`;
}

async function open(path,{fixture='active',wallet='ok',viewport=DESKTOP,colorScheme='light',reducedMotion='no-preference'}={}){
 const context=await browser.newContext({viewport,colorScheme,reducedMotion});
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

const text=(page,selector)=>page.locator(selector).first().innerText();
const active=page=>page.evaluate(()=>({id:document.activeElement?.id,tag:document.activeElement?.tagName,text:document.activeElement?.textContent?.trim()}));
const noOverflow=async page=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'no horizontal overflow');
const named=async page=>assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('button,a[href]')].filter(e=>!(e.getAttribute('aria-label')||e.textContent.trim())).map(e=>e.outerHTML)),[],'every control has an accessible name');

test('unit_amounts: exact ADA display and six-digit input parsing',()=>{
 assert.equal(ui.formatAda('100000000'),'100.000000 ADA');
 assert.equal(ui.formatAda('1'),'0.000001 ADA');
 assert.equal(ui.formatAda('0'),'0.000000 ADA');
 assert.equal(ui.formatAda('9223372036854775807'),'9223372036854.775807 ADA');
 assert.throws(()=>ui.formatAda('1.5'));
 assert.equal(ui.parseAdaInput('25'),'25000000');
 assert.equal(ui.parseAdaInput(' 1.5 '),'1500000');
 assert.equal(ui.parseAdaInput('0.000001'),'1');
 assert.equal(ui.parseAdaInput('9223372036854.775807'),'9223372036854775807');
 for(const bad of ['','1.','.5','1.1234567','01','-1','1e6','1,5','0x10','9223372036854.775808','Infinity'])
  assert.throws(()=>ui.parseAdaInput(bad),{code:'INVALID_INPUT'},bad);
});

test('unit_routes: route table, account identity and operation query',()=>{
 const p=routes.parseRoute;
 assert.deepEqual(p('/'),{name:'home'});
 assert.deepEqual(p('/accounts/new'),{name:'new'});
 assert.deepEqual(p('/connect-agent/'),{name:'connect'});
 assert.deepEqual(p(`/accounts/${ENC}`),{name:'account',id:ACCOUNT});
 assert.deepEqual(p(`/accounts/${ENC}/policy`),{name:'policy',id:ACCOUNT});
 assert.deepEqual(p(`/accounts/${ENC}/activity`,`?op=${OP}`),{name:'activity',id:ACCOUNT,op:OP});
 assert.deepEqual(p(`/accounts/${ENC}/activity`,'?op=bad'),{name:'activity',id:ACCOUNT,op:null});
 assert.equal(p('/accounts/mainnet:'+'55'.repeat(28)+'.5750').name,'notFound');
 assert.equal(p('/accounts/%E0%A4%A').name,'notFound');
 assert.equal(routes.href({name:'activity',id:ACCOUNT,op:OP}),`/accounts/${ENC}/activity?op=${OP}`);
});

test('unit_cip30: wallet discovery and owner key extraction',()=>{
 const key='11'.repeat(28),stake='aa'.repeat(28);
 assert.equal(owner.ownerKeyFromAddressHex('60'+key),key);
 assert.equal(owner.ownerKeyFromAddressHex('00'+key+stake),key);
 assert.equal(owner.ownerKeyFromAddressHex('61'+key),null,'mainnet header');
 assert.equal(owner.ownerKeyFromAddressHex('70'+key),null,'script payment');
 assert.equal(owner.ownerKeyFromAddressHex('60'+key.slice(2)),null,'short');
 assert.equal(owner.ownerKeyFromAddressHex('zz'),null);
 const found=owner.discoverWallets({b:{name:'Beta',apiVersion:'0.1.0',enable(){}},a:{name:'Alpha',enable(){}},bad:{name:'x'},'no space':{enable(){}},n:null});
 assert.deepEqual(found.map(w=>w.key),['a','b']);
 assert.deepEqual(owner.discoverWallets(undefined),[]);
});

test('entry_desktop: network banner, fixture label, discovery and clean console',async()=>{
 const {page,close}=await open('/');
 assert.equal(await text(page,'#wp-network'),'Preprod testnet');
 assert.match(await text(page,'#wp-fixture'),/Synthetic test data/);
 assert.equal(await text(page,'h1'),'Owner console');
 await page.waitForSelector('.cards .card');
 assert.match(await text(page,'.cards .card'),new RegExp(ACCOUNT.replace('.','\\.')));
 assert.equal(await page.title(),'Owner console - WarpPact');
 await noOverflow(page);await named(page);
 await close();
});

test('connect_keyboard: dialog returns focus, connection announced, owner matched',async()=>{
 const {page,close}=await open('/');
 await page.waitForSelector('.cards .card');
 await page.keyboard.press('Tab');
 assert.equal((await active(page)).text,'Skip to main content');
 for(let i=0;i<10&&(await active(page)).id!=='wp-connect';i++)await page.keyboard.press('Tab');
 assert.equal((await active(page)).id,'wp-connect');
 await page.keyboard.press('Enter');
 await page.waitForSelector('dialog[open]');
 assert.equal(await page.evaluate(()=>document.querySelector('dialog').contains(document.activeElement)),true);
 await page.keyboard.press('Escape');
 await page.waitForSelector('dialog:not([open])',{state:'attached'});
 assert.equal((await active(page)).id,'wp-connect','focus returns to the opener');
 await page.keyboard.press('Enter');
 await page.waitForSelector('dialog[open]');
 assert.equal((await active(page)).text,'Test Wallet CIP-30 0.1.0');
 await page.keyboard.press('Enter');
 await page.waitForSelector('#wp-wallet-state.ok');
 assert.equal(await text(page,'#wp-wallet-state'),'Test Wallet connected');
 await page.waitForFunction(()=>document.activeElement?.id==='wp-wallet-state');
 await page.waitForFunction(()=>document.getElementById('wp-status').textContent==='Test Wallet connected');
 assert.equal(await text(page,'#wp-owner-key'),'11'.repeat(28));
 await page.waitForSelector('.badge.ok:text("Owned by connected wallet")');
 await page.getByRole('button',{name:'Disconnect'}).click();
 await page.waitForSelector('#wp-connect');
 await close();
});

for(const [variant,expected] of [['refuse','Connection refused'],['mainnet','Wrong network']]){
 test(`wallet_${variant}: denied connection shows ${expected} and keeps nothing connected`,async()=>{
  const {page,close}=await open('/',{wallet:variant});
  await page.click('#wp-connect');
  await page.click('dialog [data-wallet="testwallet"]');
  await page.waitForSelector(`.notice:has-text("${expected}")`);
  assert.equal(await page.locator('#wp-wallet-state').count(),0);
  await page.waitForFunction(t=>document.getElementById('wp-status').textContent===t,expected);
  await page.waitForFunction(()=>document.activeElement?.id==='wp-connect');
  await close();
 });
}

test('wallet_other_owner: accounts of another key are flagged',async()=>{
 const {page,close}=await open('/',{wallet:'other'});
 await page.click('#wp-connect');
 await page.click('dialog [data-wallet="testwallet"]');
 await page.waitForSelector('.badge.warn:text("Different owner key")');
 await close();
});

test('wallet_none: empty discovery state',async()=>{
 const {page,close}=await open('/',{wallet:'none'});
 await page.waitForSelector('.notice:has-text("No wallet found")');
 await page.click('#wp-connect');
 await page.waitForSelector('dialog[open] .notice:has-text("No wallet found")');
 await page.keyboard.press('Escape');
 await page.waitForFunction(()=>document.activeElement?.id==='wp-connect');
 await close();
});

test('account_exact_amounts: confirmed balance, reserve and authority in ADA and lovelace',async()=>{
 const {page,close}=await open(`/accounts/${ENC}`);
 await page.waitForSelector('#wp-principal');
 assert.equal(await text(page,'#wp-principal'),'100.000000 ADA 100000000 lovelace');
 assert.match(await text(page,'#wp-available'),/^25\.000000 ADA 25000000 lovelace$/);
 assert.equal(await page.locator('.tabs a[aria-current="page"]').innerText(),'Overview');
 assert.match(await page.innerText('main'),/Do not send ADA directly to the script address/);
 assert.match(await page.innerText('main'),/Not shown in the owner view/);
 await close();
 const after=await open(`/accounts/${ENC}/policy`,{fixture:'afterpay'});
 await after.page.waitForSelector('#wp-spent');
 assert.equal(await text(after.page,'#wp-spent'),'3.000000 ADA 3000000 lovelace');
 assert.match(await after.page.innerText('main'),/Available now\s+22\.000000 ADA 22000000 lovelace/);
 await after.close();
});

test('stale_and_pending: views never present unconfirmed state as effective',async()=>{
 for(const route of [`/accounts/${ENC}`,`/accounts/${ENC}/policy`]){
  const stale=await open(route,{fixture:'stale'});
  await stale.page.waitForSelector('.notice:has-text("Possibly out of date")');
  await stale.close();
  const pending=await open(route,{fixture:'pending'});
  await pending.page.waitForSelector('.notice:has-text("Pending confirmation")');
  assert.match(await pending.page.innerText('main'),/not effective until confirmed/);
  assert.doesNotMatch(await pending.page.innerText('main'),/values below are the last confirmed state/i);
  if(route.endsWith('/policy'))assert.equal(await pending.page.innerText('#wp-policy-status'),'Pending confirmation');
  await pending.close();
 }
 const {page,close}=await open(`/accounts/${ENC}/activity`,{fixture:'pending'});
 const first=page.locator('#wp-activity > li').first();
 await first.waitFor();
 assert.match(await first.innerText(),/Pending confirmation/);
 assert.match(await first.innerText(),/Waiting for delivery/);
 await close();
});

test('revoked_expired: inactive mandates show zero authority and keep spent',async()=>{
 const revoked=await open(`/accounts/${ENC}/policy`,{fixture:'revoked'});
 await revoked.page.waitForSelector('#wp-policy-status');
 assert.equal(await text(revoked.page,'#wp-policy-status'),'Revoked');
 assert.match(await revoked.page.innerText('main'),/Available now\s+0\.000000 ADA/);
 await revoked.page.waitForSelector('.notice:has-text("Mandate revoked")');
 await revoked.close();
 const expired=await open(`/accounts/${ENC}`,{fixture:'expired'});
 await expired.page.waitForSelector('#wp-available');
 assert.match(await text(expired.page,'#wp-available'),/^0\.000000 ADA/);
 await expired.page.click('.tabs a:text("Policy")');
 await expired.page.waitForSelector('#wp-policy-status');
 assert.equal(await text(expired.page,'#wp-policy-status'),'Expired');
 await expired.close();
});

test('activity_receipt: payment and delivery are separate, paging and verified receipt',async()=>{
 const {page,close}=await open(`/accounts/${ENC}/activity`);
 const items=page.locator('#wp-activity > li');
 await items.first().waitFor();
 assert.equal(await items.count(),1);
 assert.match(await items.first().innerText(),/Payment\s+Confirmed[\s\S]*Delivery\s+Delivered/);
 await page.getByRole('button',{name:'Load older activity'}).click();
 await page.waitForFunction(()=>document.querySelectorAll('#wp-activity > li').length===2);
 assert.match(await items.nth(1).innerText(),/Rejected[\s\S]*Not established[\s\S]*POLICY_DENIED/);
 assert.equal(await page.getByRole('button',{name:'Load older activity'}).count(),0);
 await page.click(`a[href$="op=${OP}"]`);
 await page.waitForSelector('#wp-receipt-amount');
 assert.equal(await text(page,'#wp-receipt-amount'),'3.000000 ADA 3000000 lovelace');
 assert.equal(await text(page,'#wp-receipt-delivery'),'Delivered');
 assert.match(await text(page,'pre.resource'),/Cardano parameters fixture V1/);
 assert.match(await page.innerText('main'),/SHA-256 matches the receipt/);
 assert.match(await page.innerText('main'),/Direct ADA payment confirmed and resource delivered \(authorized fallback; not x402\)\. x402 commerce is incomplete \(P0-07\)\./);
 assert.equal((await active(page)).tag,'H1');
 await close();
});

test('rollback_timeout: disputed delivery and pending receipt states',async()=>{
 const rollback=await open(`/accounts/${ENC}/activity?op=${OP}`,{fixture:'rollback'});
 await rollback.page.waitForSelector('.notice:has-text("Payment disputed")');
 assert.match(await rollback.page.locator('#wp-activity > li').first().innerText(),/Needs reconciliation[\s\S]*Payment disputed[\s\S]*RECONCILE_REQUIRED/);
 assert.doesNotMatch(await rollback.page.innerText('main'),/resource delivered \(authorized fallback/);
 await rollback.close();
 const timeout=await open(`/accounts/${ENC}/activity?op=${OP}`,{fixture:'timeout'});
 await timeout.page.waitForSelector('.notice:has-text("Receipt pending")');
 assert.match(await timeout.page.locator('#wp-activity > li').first().innerText(),/Needs reconciliation[\s\S]*Waiting for delivery/);
 assert.doesNotMatch(await timeout.page.innerText('main'),/resource delivered \(authorized fallback/);
 await timeout.close();
});

test('unavailable_fails_closed: fixture and production entry show no balances',async()=>{
 for(const route of ['/',`/accounts/${ENC}`,`/accounts/${ENC}/policy`,`/accounts/${ENC}/activity?op=${OP}`]){
  const {page,close}=await open(route,{fixture:'unavailable'});
  await page.waitForSelector('.notice.error:has-text("Chain provider unavailable")');
  assert.match(await page.innerText('main'),/Code: PROVIDER_UNAVAILABLE/);
  assert.doesNotMatch(await page.innerText('main'),/\d+\.\d{6} ADA/);
  await close();
 }
 bundle='live';
 try{
  for(const route of ['/',`/accounts/${ENC}`]){
   const {page,close}=await open(route);
   await page.waitForSelector('.notice.error:has-text("Chain provider unavailable")');
   assert.equal(await page.locator('#wp-fixture').count(),0,'live entry has no fixture label');
   assert.equal(await text(page,'#wp-network'),'Preprod testnet');
   assert.doesNotMatch(await page.innerText('main'),/\d+\.\d{6} ADA/);
   await close();
  }
 }finally{bundle='fixture';}
});

test('unpaired_denied: owner session refusal',async()=>{
 const {page,close}=await open('/',{fixture:'unpaired'});
 await page.waitForSelector('.notice.error:has-text("Owner session not paired")');
 assert.match(await page.innerText('main'),/Code: UNAUTHENTICATED/);
 await close();
});

test('loading_and_empty: busy state then empty account and activity states',async()=>{
 const slow=await open('/',{fixture:'slow'});
 await slow.page.waitForSelector('.loading[aria-busy="true"]:text("Loading accounts...")');
 await slow.page.evaluate(()=>window.wpRelease());
 await slow.page.waitForSelector('.cards .card');
 await slow.close();
 const empty=await open('/',{fixture:'empty'});
 await empty.page.waitForSelector('.notice:has-text("No accounts yet")');
 await empty.close();
 const none=await open(`/accounts/${ENC}/activity`,{fixture:'empty'});
 await none.page.waitForSelector('.notice:has-text("No activity yet")');
 await none.close();
});

test('responsive_all_routes: desktop and 375px without clipping, named controls',async()=>{
 const paths=['/',`/accounts/${ENC}`,`/accounts/${ENC}/policy`,`/accounts/${ENC}/activity?op=${OP}`,'/accounts/new','/connect-agent','/nowhere'];
 for(const viewport of [DESKTOP,PHONE])for(const path of paths){
  const {page,close}=await open(path,{viewport});
  await page.waitForFunction(()=>!document.querySelector('[aria-busy="true"]'));
  await noOverflow(page);await named(page);
  assert.equal(await page.locator('#wp-network').isVisible(),true);
  await close();
 }
 const missing=await open('/nowhere');
 assert.equal(await text(missing.page,'h1'),'Page not found');
 await missing.close();
 const later=await open('/accounts/new');
 await later.page.waitForSelector('.notice:has-text("Connect the owner wallet")');
 await later.close();
});

test('route_focus: keyboard navigation moves focus to the page heading and back',async()=>{
 const {page,close}=await open('/');
 await page.waitForSelector('.cards .card');
 for(let i=0;i<15&&(await active(page)).text!=='Open account';i++)await page.keyboard.press('Tab');
 assert.equal((await active(page)).text,'Open account');
 await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.activeElement?.tagName==='H1'&&document.activeElement.textContent==='Account');
 assert.equal(new URL(page.url()).pathname,`/accounts/${ENC}`);
 await page.waitForFunction(()=>document.getElementById('wp-status').textContent==='Account');
 await page.goBack();
 await page.waitForFunction(()=>document.activeElement?.tagName==='H1'&&document.activeElement.textContent==='Owner console');
 await close();
});

test('reduced_motion: transitions are disabled when requested',async()=>{
 const reduce=await open('/',{reducedMotion:'reduce'});
 assert.equal(await reduce.page.$eval('#wp-connect',e=>getComputedStyle(e).transitionDuration),'0s');
 await reduce.close();
 const normal=await open('/');
 assert.notEqual(await normal.page.$eval('#wp-connect',e=>getComputedStyle(e).transitionDuration),'0s');
 await normal.close();
});

test('contrast_light_dark: text and controls meet 4.5:1',async()=>{
 for(const colorScheme of ['light','dark']){
  const {page,close}=await open('/',{colorScheme,fixture:'unpaired'});
  await page.waitForSelector('.notice.error');
  const ratios=await page.evaluate(()=>{
   const lum=c=>{const [r,g,b]=c.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
   const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
   const bodyBg=getComputedStyle(document.body).backgroundColor;
   const pair=(sel,bgSel)=>{const e=document.querySelector(sel);const bg=bgSel?getComputedStyle(document.querySelector(bgSel)).backgroundColor:bodyBg;return [sel,ratio(getComputedStyle(e).color,bg)];};
   return [pair('body'),pair('.lead'),pair('#wp-network','#wp-network'),pair('#wp-fixture','#wp-fixture'),pair('#wp-connect','#wp-connect'),pair('.notice.error','.notice.error'),pair('.site-footer')];
  });
  for(const [selector,ratio] of ratios)assert.ok(ratio>=4.5,`${colorScheme} ${selector} contrast ${ratio.toFixed(2)}`);
  await close();
 }
});
test('side_nav: real pages only, current page marked, keyboard menu on small screens',async()=>{
 const {page,close}=await open('/');
 await page.waitForSelector('.cards .card');
 const links=await page.$$eval('#wp-nav a',a=>a.map(e=>[e.getAttribute('href'),e.textContent.trim()]));
 assert.deepEqual(links,[['/','Accounts'],['/accounts/new','Create account'],['/connect-agent','Connect an agent']]);
 assert.equal(await page.$$eval('.sidebar button',b=>b.map(e=>e.id).join()),'wp-menu','no other controls in the sidebar');
 for(const [href,label] of links){
  await page.click(`#wp-nav a[href="${href}"]`);
  await page.waitForFunction(()=>document.activeElement?.tagName==='H1');
  assert.equal(await page.$eval('#wp-nav a[aria-current="page"]',e=>e.textContent.trim()),label);
  assert.doesNotMatch(await page.innerText('main'),/Page not found/);
 }
 await page.goto(`${BASE}/accounts/${ENC}/policy`);await page.waitForSelector('#wp-policy-status');
 assert.equal(await page.$eval('#wp-nav a[aria-current="page"]',e=>e.textContent.trim()),'Accounts','account pages belong to Accounts');
 assert.equal(await page.isVisible('#wp-menu'),false,'menu button hidden on desktop');
 await close();

 const phone=await open('/',{viewport:PHONE,colorScheme:'dark'});
 await phone.page.waitForSelector('.cards .card');
 assert.equal(await phone.page.isVisible('#wp-nav'),false,'navigation collapsed on small screens');
 await phone.page.focus('#wp-menu');
 await phone.page.keyboard.press('Enter');
 assert.equal(await phone.page.getAttribute('#wp-menu','aria-expanded'),'true');
 assert.equal((await active(phone.page)).text,'Accounts','focus moves into the menu');
 await phone.page.keyboard.press('Escape');
 assert.equal(await phone.page.getAttribute('#wp-menu','aria-expanded'),'false');
 assert.equal((await active(phone.page)).id,'wp-menu','focus returns to the menu button');
 await phone.page.keyboard.press('Space');
 await phone.page.keyboard.press('Tab');
 await phone.page.keyboard.press('Enter');
 await phone.page.waitForFunction(()=>document.activeElement?.tagName==='H1');
 assert.equal(new URL(phone.page.url()).pathname,'/accounts/new');
 assert.equal(await phone.page.isVisible('#wp-nav'),false,'menu closes after navigation');
 await noOverflow(phone.page);await named(phone.page);
 await phone.close();
});
