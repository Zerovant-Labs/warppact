// E06-T03 live wallet walkthrough. Run from the repo root:
//   node --test verification/E06/E06-T03.test.mjs
// Local part (always): the production console refuses to start without its services and never shows
// fixture data. Live part (Preprod, G7): runs only after the lead's explicit release following
// G5-ACCEPTANCE. It reads what the operator's walkthrough produced through the running console. It signs,
// pays and submits nothing. Owner steps (connect, create, grant, revoke, close and recover) are done by the
// operator in the console with the CIP-30 wallet, as planning/progress/E06.md describes.
// Live variables, all or none (a partial set fails):
//   WP_E06_T03_RELEASE   the lead's release message ID, recorded with the evidence
//   WP_E06_T03_ORIGIN    console origin from `just frontend`, http://127.0.0.1:<port>
//   WP_E06_T03_ACCOUNT   the account ID created in the walkthrough
//   WP_E06_T03_OP        the opId of the agent's purchase made through the E05 SDK/MCP
//   WP_E06_T03_PAIRING   a fresh one-time gateway pairing code (12 characters)
//   WP_E06_T03_EVIDENCE  an existing directory outside the repository for screenshots and the summary
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';
import * as fixtures from '../E02/fixtures.mjs';

await fixtures.buildOnce();
const {startFrontendStack}=await import('@warppact/web');

const CANONICAL='Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07).';
const LIVE=['RELEASE','ORIGIN','ACCOUNT','OP','PAIRING','EVIDENCE'].map(k=>[k,process.env[`WP_E06_T03_${k}`]??'']);
const set=LIVE.filter(([,value])=>value!=='');
const live=Object.fromEntries(LIVE);
const DESKTOP={width:1280,height:900},PHONE={width:375,height:812};
const freePort=()=>new Promise((ok,no)=>{const s=createServer();s.once('error',no);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>ok(port));});});

let browser;
before(async()=>{browser=await chromium.launch();});
after(async()=>{await browser?.close();});

test('t03_fails_closed: no service, no console and no balance',async()=>{
 const [webPort,ownerPort,gatewayPort]=[await freePort(),await freePort(),await freePort()];
 const config={network:'preprod',manifest:{network:'preprod',genesisHash:'cc'.repeat(32)},credentialsReady:true,fundedInput:null,
  provider:{network:'preprod',genesisHash:'cc'.repeat(32),health:async()=>({ready:false})},providerUrl:'http://127.0.0.1:1/unused',ports:{webPort,ownerPort,gatewayPort}};
 await assert.rejects(startFrontendStack(config),{code:'PROVIDER_UNAVAILABLE'});
 await assert.rejects(fetch(`http://127.0.0.1:${webPort}/`),'a refused start leaves no listener');
 await assert.rejects(startFrontendStack({...config,network:'mainnet'}),{code:'PROVIDER_UNAVAILABLE'},'never mainnet');
});

test('t03_live_config: the live variables are all set or all absent',()=>{
 assert.ok(set.length===0||set.length===LIVE.length,`partial live configuration: set ${set.map(([k])=>k).join(', ')}`);
 if(set.length===0)return;
 assert.match(live.ORIGIN,/^http:\/\/127\.0\.0\.1:\d+$/,'the console origin is loopback');
 assert.match(live.ACCOUNT,/^preprod:/,'a Preprod account');
 assert.ok(/^[A-Za-z0-9]{12}$/.test(live.PAIRING.replace(/-/g,'')),'the pairing code has 12 characters (value not printed)');
 const evidence=resolve(live.EVIDENCE);
 assert.ok(existsSync(evidence)&&statSync(evidence).isDirectory(),'the evidence directory exists');
 assert.ok(!evidence.startsWith(resolve('.')+'/'),'evidence stays outside the repository');
});

test('t03_live_receipt: purchase confirmed and delivered, canonical status, desktop and phone',
 {skip:set.length===LIVE.length?false:'NOT_RUN: needs the lead release after G5-ACCEPTANCE and the WP_E06_T03_* variables',timeout:120000},async()=>{
 const context=await browser.newContext({viewport:DESKTOP});
 try{
  const page=await context.newPage(),account=encodeURIComponent(live.ACCOUNT);
  const health=await fetch(live.ORIGIN+'/health');assert.equal(health.status,200,'the console is running');
  await page.goto(`${live.ORIGIN}/accounts/${account}/activity`);
  assert.equal(await page.innerText('#wp-network'),'Preprod testnet');
  assert.equal(await page.locator('#wp-fixture').count(),0,'no fixture badge in the live console');
  await page.waitForSelector('#wp-pair-form[data-target="activity"]');
  await page.fill('#wp-pair-code',live.PAIRING);await page.keyboard.press('Enter');
  const card=page.locator(`#wp-activity [data-op="${live.OP}"]`);
  await card.waitFor({timeout:30000});
  assert.match(await card.innerText(),/Payment\s+Confirmed[\s\S]*Delivery\s+Delivered/);
  for(const text of await page.locator('#wp-activity > li').allInnerTexts())
   if(/Needs reconciliation|Pending confirmation|Submitted|Signed, not sent/.test(text))assert.doesNotMatch(text,/Payment\s+Confirmed/,'an unsettled outcome is never shown as success');
  await card.getByRole('link',{name:'View receipt'}).click();
  await page.waitForSelector('#wp-receipt-amount');
  const main=await page.innerText('main');
  assert.ok(main.includes(CANONICAL),'canonical commerce status');
  assert.match(main,/SHA-256 matches the receipt/);
  assert.equal(await page.innerText('#wp-receipt-delivery'),'Delivered');
  assert.doesNotMatch(main,/x402 (payment )?(confirmed|compliant)/i,'no x402 claim');
  const txId=(main.match(/Transaction\s+([0-9a-f]{64})/)??[])[1],hash=(main.match(/Resource hash\s+([0-9a-f]{64})/)??[])[1];
  assert.ok(txId&&hash,'transaction and resource hash shown');
  await page.screenshot({path:join(live.EVIDENCE,'e06-t03-receipt-desktop.png'),fullPage:true});
  await page.setViewportSize(PHONE);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'no horizontal overflow at 375px');
  await page.screenshot({path:join(live.EVIDENCE,'e06-t03-receipt-phone.png'),fullPage:true});
  writeFileSync(join(live.EVIDENCE,'e06-t03-summary.json'),JSON.stringify({release:live.RELEASE,network:'preprod',accountId:live.ACCOUNT,opId:live.OP,
   txId,resourceHash:hash,status:CANONICAL,checkedAt:new Date().toISOString()},null,1)+'\n');
 }finally{await context.close();}
});
