import {createServer} from 'node:http';
import {readFileSync,existsSync,statSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,extname,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');process.chdir(root);
const webRoot=resolve('site/v2');
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.json':'application/json'};
const server=createServer((req,res)=>{let path=resolve(webRoot,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));if(existsSync(path)&&statSync(path).isDirectory())path+='/index.html';if(!path.startsWith(webRoot+'/')||!existsSync(path)){res.writeHead(404);res.end('Not found');return;}res.setHeader('content-type',mime[extname(path)]??'text/plain');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");res.end(readFileSync(path));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
let browser;const failures=[],screens=[];
const walk=p=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?e.name==='source'?[]:walk(p+'/'+e.name):[p+'/'+e.name]);
try{
 browser=await chromium.launch({headless:true});const context=await browser.newContext({permissions:['clipboard-read','clipboard-write']});const page=await context.newPage();
 page.on('pageerror',e=>failures.push(e.message));page.on('console',m=>{if(m.type()==='error')failures.push(m.text());});
 page.on('response',r=>{if(r.status()>=400)failures.push(r.status()+' '+r.url());});
 const pages=walk('site/v2/docs').filter(f=>f.endsWith('.html'));
 for(const file of pages){await page.goto(origin+'/'+file.slice('site/v2/'.length));assert.equal(await page.locator('h1').count(),1,file);assert.ok(await page.locator('main').innerText());assert.equal(await page.locator('nav[aria-label="Documentation"] a[aria-current="page"]').count(),file.includes('tutorials/')&&!file.endsWith('index.html')||file.endsWith('README-v0.1.html')||file.endsWith('maintenance.html')?0:1,file);}
 await page.goto(origin+'/docs/');await page.locator('#search').fill('payroll');await page.locator('#results a').first().waitFor();assert.ok((await page.locator('#results a').allTextContents()).some(x=>x.toLowerCase().includes('payroll')));
 await page.locator('#results a').filter({hasText:'Payroll and vesting'}).first().click();assert.ok(page.url().endsWith('/products/payroll.html'));
 await page.locator('#search').fill('nothingmatchesxyz');assert.match(await page.locator('#search-status').innerText(),/No matching/);
 await page.locator('#search').press('Escape');assert.equal(await page.locator('#search').inputValue(),'');
 await page.goto(origin+'/docs/tutorials/agents.html');const copy=page.locator('.copy').first();await copy.click();await page.waitForFunction(()=>document.querySelector('.copy')?.textContent==='Copied');assert.equal(await copy.innerText(),'Copied');assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/createClientV2/);
 await page.goto(origin+'/docs/architecture.html');assert.equal(await page.locator('.figure img').count(),9);for(const img of await page.locator('.figure img').all())assert.equal(await img.evaluate(el=>el.complete&&el.naturalWidth>0),true);
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1000});await page.goto(origin+'/docs/architecture.html');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow '+width);
  await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Skip to content');
  await page.keyboard.press('Enter');assert.equal(await page.evaluate(()=>document.activeElement?.id),'main');
 }
 const dir=process.env.DOCS_SCREENSHOT_DIR??'/private/tmp/warppact-docs-browser';mkdirSync(dir,{recursive:true});
 for(const [name,url,width]of [['portal-desktop','/docs/',1440],['architecture','/docs/architecture.html',1440],['portal-mobile','/docs/',320],['search','/docs/',1440]]){
  await page.setViewportSize({width,height:1000});await page.goto(origin+url);if(name==='search')await page.locator('#search').fill('treasury');const path=dir+'/'+name+'.png';await page.screenshot({path,fullPage:name==='portal-mobile'});screens.push(path);
 }
 assert.deepEqual(failures,[]);
 console.log(JSON.stringify({ok:true,pages:pages.length,diagrams:9,viewports:[320,768,1024,1440],checks:['search-and-result-navigation','empty-search','escape-key','code-copy','diagram-images','no-document-overflow','keyboard-skip-focus','strict-CSP','no-console-or-request-errors'],screenshots:screens}));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
