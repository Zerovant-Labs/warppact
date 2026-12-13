// E06-T03 live wallet walkthrough. Run from the repo root:
//   node --test verification/E06/E06-T03.test.mjs
// Local part (always): the production console refuses to start without its services and never shows
// fixture data. Live part (Preprod, G7): runs only after the lead's explicit release following
// G5-ACCEPTANCE (AUTH-G7-READONLY-CONSOLE, option A). Read-only: one gateway pairing, then the activity
// and receipt routes. It signs, pays and submits nothing and takes no owner action. The live console has no
// agent credential. The paired activity session reads the same receipt as the SDK.
// Live revoke and recover are NOT_RUN here.
// Live variables, all or none (a partial set fails):
//   WP_E06_T03_RELEASE   the lead's release message ID, recorded with the evidence
//   WP_E06_T03_ORIGIN    console origin from `just frontend`, http://127.0.0.1:<port>
//   WP_E06_T03_ACCOUNT   the existing Preprod account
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

test('t03_live_console: G6 purchase Confirmed and Delivered in activity, receipt rendered by the paired console, desktop and phone',
 {skip:set.length===LIVE.length?false:'NOT_RUN: needs the lead release and the WP_E06_T03_* variables',timeout:120000},async()=>{
 const context=await browser.newContext({viewport:DESKTOP});
 const page=await context.newPage();
 try{
  const account=encodeURIComponent(live.ACCOUNT),shot=name=>page.screenshot({path:join(live.EVIDENCE,`e06-t03-${name}.png`),fullPage:true});
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'no horizontal overflow');
  const health=await fetch(live.ORIGIN+'/health');assert.equal(health.status,200,'the console is running');
  await page.goto(`${live.ORIGIN}/accounts/${account}/activity`);
  assert.equal(await page.innerText('#wp-network'),'Preprod testnet');
  assert.equal(await page.locator('#wp-fixture').count(),0,'no fixture badge in the live console');
  await page.waitForSelector('#wp-pair-form[data-target="activity"]');
  await page.fill('#wp-pair-code',live.PAIRING);await page.keyboard.press('Enter');
  const card=page.locator(`#wp-activity [data-op="${live.OP}"]`);
  await card.waitFor({timeout:30000});
  const cardText=await card.innerText();
  assert.match(cardText,/Payment\s+Confirmed[\s\S]*Delivery\s+Delivered/);
  const txId=(cardText.match(/Transaction\s+([0-9a-f]{64})/)??[])[1];
  assert.ok(txId,'the card shows the transaction');
  const cards=await page.locator('#wp-activity > li').allInnerTexts();
  for(const text of cards)
   if(/Needs reconciliation|Pending confirmation|Submitted|Signed, not sent/.test(text))assert.doesNotMatch(text,/Payment\s+Confirmed/,'an unsettled outcome is never shown as success');
  await shot('activity-desktop');
  await page.setViewportSize(PHONE);await fits();await shot('activity-phone');await page.setViewportSize(DESKTOP);
  // No second pairing or agent token is supplied.
  await card.getByRole('link',{name:'View receipt'}).click();
  const receipt=page.locator('section.receipt');
  await receipt.waitFor({timeout:30000});
  const main=await receipt.innerText();
  assert.ok(main.includes(txId),'receipt is for the selected transaction');
  assert.ok(main.includes(CANONICAL),'receipt identifies direct fallback');
  assert.match(await receipt.locator('#wp-receipt-delivery').innerText(),/Delivered/);
  assert.equal(await receipt.locator('#wp-receipt-amount data').getAttribute('value'),'2000000');
  assert.match(main,/SHA-256 matches the receipt/);
  assert.doesNotMatch(main,/x402 (payment )?(confirmed|compliant)/i,'no x402 claim');
  await shot('receipt-route-desktop');
  await page.setViewportSize(PHONE);await fits();await shot('receipt-route-phone');
  writeFileSync(join(live.EVIDENCE,'e06-t03-summary.json'),JSON.stringify({
   release:live.RELEASE,scope:'read-only console and one pairing; no payment, no owner action',network:'preprod',
   accountId:live.ACCOUNT,opId:live.OP,txId,activity:{payment:'Confirmed',delivery:'Delivered',unsettledShownAsSuccess:false,cards:cards.length},
   receipt:'SHOWN_BY_PAIRED_CONSOLE',receiptEvidence:'Selected transaction, amount, delivery and resource integrity checked in this run',
   ownerLifecycle:{revoke:'NOT_RUN',recover:'NOT_RUN',priorEvidence:'G2-G5 records in planning/integration-ledger.md, in their original environment and scope; not live G7'},
   commerceStatus:'Direct ADA fallback (not x402); x402 commerce is incomplete (P0-07)',
   screenshots:['activity-desktop','activity-phone','receipt-route-desktop','receipt-route-phone'].map(n=>`e06-t03-${n}.png`),
   checkedAt:new Date().toISOString()},null,1)+'\n');
 }catch(error){
  // Diagnostics for a failed live run: what the console showed, never the pairing code.
  const shown=(await page.innerText('main').catch(()=>'')).split(live.PAIRING).join('[REDACTED]');
  writeFileSync(join(live.EVIDENCE,'e06-t03-failure.txt'),`${new Date().toISOString()}\n${page.url()}\n${String(error.message).split(live.PAIRING).join('[REDACTED]')}\n---\n${shown}\n`);
  await page.screenshot({path:join(live.EVIDENCE,'e06-t03-failure.png'),fullPage:true}).catch(()=>{});
  throw error;
 }finally{await context.close();}
});
