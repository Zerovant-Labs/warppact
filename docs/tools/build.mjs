import {readFileSync,writeFileSync,mkdirSync,readdirSync,existsSync,copyFileSync} from 'node:fs';
import {resolve,dirname,relative,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {Marked} from 'marked';
import {chromium} from 'playwright';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');process.chdir(root);
const out=resolve(root,'site/v2/docs');mkdirSync(out,{recursive:true});
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const slug=s=>s.toLowerCase().replace(/<[^>]*>/g,'').replace(/[`*_]/g,'').replace(/[^\p{L}\p{N}\s-]/gu,'').trim().replace(/\s/g,'-');
export {slug};
function walk(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(dir+'/'+e.name):[dir+'/'+e.name]);}
const pages=['docs/v2/index.md',...walk('docs/v2').filter(p=>p.endsWith('.md')&&!p.endsWith('/index.md')).sort(),'docs/v2/tutorials/index.md','docs/legacy/index.md','docs/legacy/README-v0.1.md','docs/README.md'];
const href=p=>p==='docs/README.md'?'maintenance.html':p==='docs/v2/index.md'?'index.html':p.startsWith('docs/legacy/')?'legacy/'+p.slice(12).replace(/\.md$/,'.html'):p.slice(8).replace(/\.md$/,'.html');
const nav=[['Start','docs/v2/index.md'],['Architecture','docs/v2/architecture.md'],['Smart accounts & vaults','docs/v2/products/accounts.md'],['Organizations & identities','docs/v2/products/organizations.md'],['Treasury & budgets','docs/v2/products/treasury.md'],['Payroll & vesting','docs/v2/products/payroll.md'],['Rewards & campaigns','docs/v2/products/rewards.md'],['Multisig governance','docs/v2/products/governance.md'],['Agents & policies','docs/v2/products/agents.md'],['Commerce & settlement','docs/v2/products/commerce.md'],['Analytics & reporting','docs/v2/products/reporting.md'],['Financial semantics','docs/v2/protocol/accounting.md'],['Five validators','docs/v2/protocol/contracts.md'],['API reference','docs/v2/api/reference.md'],['Wire schemas','docs/v2/api/schemas.md'],['Web console','docs/v2/developer/console.md'],['TypeScript SDK','docs/v2/developer/sdk.md'],['CLI','docs/v2/developer/cli.md'],['MCP & OAuth','docs/v2/developer/mcp.md'],['x402','docs/v2/developer/x402.md'],['Source interfaces','docs/v2/developer/interfaces.md'],['Business tutorials','docs/v2/tutorials/index.md'],['Security','docs/v2/security.md'],['Self-hosting','docs/v2/operations/self-hosting.md'],['Environment','docs/v2/operations/configuration.md'],['Reconciliation & recovery','docs/v2/operations/recovery.md'],['Verification','docs/v2/operations/verification.md'],['Coverage','docs/v2/coverage.md'],['Validation report','docs/v2/validation.md'],['Remaining gaps','docs/v2/gaps.md'],['V0.1 archive','docs/legacy/index.md']];
const server=createServer((req,res)=>{const p=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));if(!p.startsWith(root+'/')||!existsSync(p)){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',p.endsWith('.mjs')||p.endsWith('.js')?'application/javascript':'text/plain');res.end(readFileSync(p));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({headless:true});const page=await browser.newPage();
 await page.goto(`http://127.0.0.1:${server.address().port}/docs/package.json`);
 await page.evaluate(async()=>{const{default:mermaid}=await import('/docs/node_modules/mermaid/dist/mermaid.esm.min.mjs');globalThis.mermaid=mermaid;mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral',deterministicIds:true,flowchart:{htmlLabels:false},sequence:{useMaxWidth:true}});});
 const diagramAssets=new Map();
 const allDiagrams=[...new Set(pages.flatMap(p=>[...readFileSync(p,'utf8').matchAll(/```mermaid\n([\s\S]*?)```/g)].map(m=>m[1])))];
 mkdirSync(out+'/diagrams',{recursive:true});
 for(const [i,code]of allDiagrams.entries()){
  const name=createHash('sha256').update(code).digest('hex').slice(0,16)+'.svg';
  const svg=await page.evaluate(async({code,id})=>(await globalThis.mermaid.render(id,code)).svg,{code,id:'diagram'+i});
  writeFileSync(out+'/diagrams/'+name,svg);diagramAssets.set(code,'diagrams/'+name);
 }
 const index=[];
 for(const p of pages){
  const source=readFileSync(p,'utf8'),target=href(p),dest=out+'/'+target;mkdirSync(dirname(dest),{recursive:true});
  const prefix=relative(dirname(dest),out).split('\\').join('/')||'.';const local=q=>prefix+'/'+q;
  const title=source.match(/^# (.+)$/m)?.[1]??p;const headings=[],counts=new Map();
  function rewrite(url){if(/^(https?:|mailto:|#)/.test(url))return url;
   const [path,hash]=url.split('#'),resolved=resolve(root,dirname(p),path),repo=relative(root,resolved).split('\\').join('/');
   if(pages.includes(repo))return local(href(repo))+(hash?'#'+hash:'');
   if(repo.startsWith('docs/')&&!repo.endsWith('.json')){const dst=out+'/source/'+repo;mkdirSync(dirname(dst),{recursive:true});copyFileSync(repo,dst);return local('source/'+repo)+(hash?'#'+hash:'');}
   if(repo.startsWith('docs/v2/api/')&&repo.endsWith('.json'))return local('api/'+repo.split('/').at(-1));
   return 'https://github.com/Zerovant-Labs/warppact/blob/2e2ebe4/'+repo+(hash?'#'+hash:'');
  }
  const marked=new Marked({gfm:true,renderer:{
   html({text}){return esc(text);},
   heading({tokens,depth}){const text=this.parser.parseInline(tokens),plain=tokens.map(t=>t.text??t.raw??'').join('');let id=slug(plain);const count=counts.get(id)??0;counts.set(id,count+1);if(count)id+='-'+count;if(depth===2)headings.push({id,title:plain});return `<h${depth} id="${id}"><a class="section-link" href="#${id}">${text}</a></h${depth}>`;},
   link({href,title,tokens}){return `<a href="${esc(rewrite(href))}"${title?' title="'+esc(title)+'"':''}>${this.parser.parseInline(tokens)}</a>`;},
   image({href,text}){return `<img src="${esc(rewrite(href))}" alt="${esc(text)}">`;},
   code({text,lang}){if(lang==='mermaid')return `<figure class="figure"><img src="${local(diagramAssets.get(text+'\n')??diagramAssets.get(text))}" alt="Workflow diagram; text equivalent in Mermaid source below"><figcaption>${esc(title)} — source-backed workflow, verification scope stated in text.</figcaption></figure><details class="diagram-source"><summary>Mermaid source and text equivalent</summary><pre><code>${esc(text)}</code></pre></details>`;
   return `<div class="code-block"><button class="copy" type="button" aria-label="Copy code example">Copy code</button><pre><code class="language-${esc(lang??'text')}">${esc(text)}</code></pre></div>`;}
  }});
  let content=marked.parse(source).replace(/<table>/g,'<div class="table-scroll" tabindex="0" role="region" aria-label="Scrollable reference table"><table>').replace(/<\/table>/g,'</table></div>');
  const toc=headings.length?'<nav class="toc" aria-label="On this page"><strong>On this page</strong><ul>'+headings.map(h=>`<li><a href="#${h.id}">${esc(h.title)}</a></li>`).join('')+'</ul></nav>':'';
  // TOC follows the page title.
  content=content.replace(/<\/h1>/,'</h1>'+toc);
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"><title>${esc(title)} · WarpPact V2 Docs</title><link rel="stylesheet" href="${local('portal.css')}"><script src="${local('search-index.js')}" defer></script><script src="${local('portal.js')}" defer></script></head><body><a class="skip" href="#main">Skip to content</a><header class="top"><a class="brand" href="${local('index.html')}">WarpPact / Documentation</a><span class="version">${p.includes('/legacy/')?'V0.1 archive':'V2 · Preprod prototype'}</span><nav aria-label="Version and site"><a href="${local('../index.html')}">Website</a><a href="${local('index.html')}">V2 docs</a><a href="${local('legacy/index.html')}">V0.1 archive</a></nav></header><div class="layout"><aside class="sidebar"><label for="search">Search documentation</label><input type="search" id="search" placeholder="Product, endpoint, error…" autocomplete="off"><p id="search-status" role="status" aria-live="polite">Search V2 documentation</p><ul id="results" aria-label="Search results"></ul><details id="contents" open><summary>Documentation contents</summary><nav aria-label="Documentation"><ul>${nav.map(([label,path])=>`<li><a href="${local(href(path))}"${p===path?' aria-current="page"':''}>${esc(label)}</a></li>`).join('')}</ul></nav></details></aside><main id="main" tabindex="-1"><p class="eyebrow">Source 2e2ebe4 · inspected 13 December 2026</p><article>${content}</article><footer>Unaudited prototype · Mainnet unsupported · <a href="${local('gaps.html')}">Verification limits</a><p class="source-link"><a href="${local('source/'+p)}">Markdown source</a> · Application source links pin the inspected baseline.</p></footer></main></div></body></html>`;
  writeFileSync(dest,html);const rawPath=out+'/source/'+p;mkdirSync(dirname(rawPath),{recursive:true});copyFileSync(p,rawPath);
  if(!p.includes('/legacy/'))index.push({title,href:target,text:source.replace(/```[\s\S]*?```/g,' ').replace(/[#*`|\[\]()]/g,' ').replace(/\s+/g,' ')});
 }
 for(const f of readdirSync('docs/v2/api').filter(f=>f.endsWith('.json'))){mkdirSync(out+'/api',{recursive:true});copyFileSync('docs/v2/api/'+f,out+'/api/'+f)}
 copyFileSync('docs/tools/portal.css',out+'/portal.css');copyFileSync('docs/tools/portal.js',out+'/portal.js');
 writeFileSync(out+'/search-index.js','globalThis.WARPPACT_DOCS_ROOT = new URL(".", document.currentScript.src).href;\nglobalThis.WARPPACT_DOCS_INDEX = '+JSON.stringify(index).replace(/</g,'\\u003c')+';\n');
 const inputs=[...pages,...readdirSync('docs/v2/api').filter(f=>f.endsWith('.json')).map(f=>'docs/v2/api/'+f),'docs/tools/build.mjs','docs/tools/portal.css','docs/tools/portal.js'];
 const manifest={sourceRevision:'2e2ebe4',pages:pages.length,diagrams:allDiagrams.length,inputs:inputs.map(p=>({path:p,sha256:createHash('sha256').update(readFileSync(p)).digest('hex')}))};writeFileSync(out+'/manifest.json',JSON.stringify(manifest,null,2)+'\n');
 console.log(JSON.stringify({pages:pages.length,diagrams:allDiagrams.length,searchPages:index.length,output:'site/v2/docs'}));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
