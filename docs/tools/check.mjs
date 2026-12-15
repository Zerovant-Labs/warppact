import {readFileSync,readdirSync,existsSync,statSync} from 'node:fs';
import {resolve,dirname,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {Marked} from 'marked';
import ts from 'typescript';
import Parser from '@apidevtools/swagger-parser';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');process.chdir(root);
const md=new Marked(),errors=[];
const walk=p=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?e.name==='node_modules'?[]:walk(p+'/'+e.name):[p+'/'+e.name]);
const slug=s=>s.toLowerCase().replace(/<[^>]*>/g,'').replace(/[`*_]/g,'').replace(/[^\p{L}\p{N}\s-]/gu,'').trim().replace(/\s/g,'-');
function anchors(file){const source=readFileSync(file,'utf8');if(file.endsWith('.html'))return new Set([...source.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));const ids=new Set(),counts=new Map();md.walkTokens(md.lexer(source),t=>{if(t.type==='heading'){const text=t.tokens.map(x=>x.text??x.raw??'').join('');let id=slug(text);const c=counts.get(id)??0;counts.set(id,c+1);if(c)id+='-'+c;ids.add(id);}});return ids;}
const cache=new Map();
function check(file,url){if(/^(?:https?:|mailto:|data:)/i.test(url))return;
 if(/^(?:javascript|vbscript):/i.test(url)){errors.push(file+': unsafe URL');return;}
 const [path,rawHash]=url.split('#');let target=path?resolve(dirname(file),decodeURIComponent(path)):resolve(file);
 if(existsSync(target)&&statSync(target).isDirectory())target+='/index.html';
 if(!existsSync(target)){errors.push(file+': missing '+url);return;}
 if(rawHash&&['.md','.html'].includes(extname(target))){if(!cache.has(target))cache.set(target,anchors(target));if(!cache.get(target).has(decodeURIComponent(rawHash)))errors.push(file+': missing fragment '+url);}
}
const sources=['README.md','docs/README.md',...walk('docs/v2').filter(f=>f.endsWith('.md')),...walk('docs/legacy').filter(f=>f.endsWith('.md'))];
for(const file of sources){md.walkTokens(md.lexer(readFileSync(file,'utf8')),t=>{
 if(t.type==='link'||t.type==='image')check(file,t.href);
 if(t.type==='code'&&t.lang==='json'){try{JSON.parse(t.text)}catch{errors.push(file+': invalid JSON example')}}
 if(t.type==='code'&&['js','javascript'].includes(t.lang)&&!file.includes('/legacy/')){const parsed=ts.createSourceFile(file+'.js',t.text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);for(const issue of parsed.parseDiagnostics)errors.push(file+': '+ts.flattenDiagnosticMessageText(issue.messageText,' '));}
 });}
for(const file of walk('site/v2').filter(f=>f.endsWith('.html'))){const text=readFileSync(file,'utf8');for(const m of text.matchAll(/\b(?:href|src)="([^"]+)"/g))check(file,m[1].replace(/&amp;/g,'&'));}
const specs=readdirSync('docs/v2/api').filter(f=>f.endsWith('openapi.json'));
for(const file of specs)await Parser.validate('docs/v2/api/'+file);
// Deterministic source-derived references must match regenerated output.
const generated=['docs/v2/api/reference.md','docs/v2/api/schemas.md','docs/v2/developer/interfaces.md','docs/v2/developer/cli.md','docs/v2/developer/console.md',...specs.map(f=>'docs/v2/api/'+f),'docs/v2/api/routes.json'];
const before=new Map(generated.map(f=>[f,readFileSync(f,'utf8')]));
const regen=spawnSync(process.execPath,['docs/tools/reference.mjs'],{encoding:'utf8'});if(regen.status!==0)errors.push(regen.stderr);
for(const [f,old]of before)if(readFileSync(f,'utf8')!==old)errors.push('Stale generated reference '+f);
const example=spawnSync(process.execPath,['docs/v2/examples.mjs'],{encoding:'utf8'});if(example.status!==0)errors.push(example.stderr);
const architecture=readFileSync('docs/v2/architecture.md','utf8');if([...architecture.matchAll(/```mermaid/g)].length!==9)errors.push('Expected topology plus eight workflow diagrams');
const manifest=JSON.parse(readFileSync('site/v2/docs/manifest.json','utf8'));
for(const {path:file,sha256:hash}of manifest.inputs)if(createHash('sha256').update(readFileSync(file)).digest('hex')!==hash)errors.push('Stale portal input '+file);
if(errors.length){console.error(errors.join('\n'));process.exitCode=1;}else console.log(JSON.stringify({ok:true,markdownFiles:sources.length,openapiDocuments:specs.length,htmlFiles:walk('site/v2').filter(f=>f.endsWith('.html')).length,examples:'PASS_SYNTHETIC',generatedReferences:'CURRENT'}));
