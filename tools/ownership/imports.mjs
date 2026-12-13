import ts from 'typescript';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve,dirname,sep} from 'node:path';
const root=process.cwd();
const prefixes={shared:'shared/v1',engine:'off-chain/engine',commerce:'off-chain/commerce',gateway:'off-chain/gateway',sdk:'off-chain/sdk',web:'off-chain/web'};
const allowed={shared:[],engine:['shared'],commerce:['shared'],gateway:['engine','commerce','shared'],sdk:['shared'],web:['sdk','engine','shared']};
const canonical=new Set(['Account','Policy','Intent','Preview','Operation','Receipt','Descriptor','WalletPort','CommercePort','GatewayPort']);
const webServerEntries=new Set(['off-chain/web/src/index.ts','off-chain/web/src/v2/server.ts','off-chain/web/src/v2/server-main.ts','off-chain/web/src/v2/owner-tx.ts']);
const webServerTargets=['src/index','dist/index','src/v2/server','dist/v2/server','src/v2/server-main','dist/v2/server-main','src/v2/owner-tx','dist/v2/owner-tx'];
const norm=p=>p.replace(/\\/g,'/');
const walk=p=>!existsSync(p)?[]:readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):e.name.endsWith('.ts')?[`${p}/${e.name}`]:[]);
let count=0;const violations=[];
const roots=[...Object.entries(prefixes).map(([owner,prefix])=>[owner,`${prefix}/src`]),['shared','shared/v2']];
for(const [owner,scanDir] of roots)for(const path of walk(scanDir)){
 const normPath=norm(path);
 const source=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);
 const webServerEntry=webServerEntries.has(normPath);
 const check=specifier=>{
  if(owner!=='shared'&&(/\/testing(?:\.js)?$/.test(specifier)||specifier.includes('/fixtures/')))violations.push(`${path}: production fixture import`);
  if((owner==='web'&&!webServerEntry||path.endsWith('/browser.ts'))&&specifier.startsWith('node:'))violations.push(`${path}: Node import in browser entry`);
  if(specifier==='@warppact/contracts-v2'&&owner!=='shared'&&!normPath.includes('/v2/'))violations.push(`${path}: V1 module cannot import @warppact/contracts-v2`);
  let target=null,allowedV2CommerceProvider=false;
  if(specifier.startsWith('.')){
   const absolute=resolve(dirname(path),specifier);
   if(owner==='web'&&!webServerEntry&&webServerTargets.some(entry=>absolute.replace(/\.(?:js|ts)$/,'')===resolve(root,'off-chain/web',entry)))violations.push(`${path}: web server entry imported by browser source`);
   if(owner==='web'&&!webServerEntry&&absolute.startsWith(resolve(root,'on-chain')+sep))violations.push(`${path}: on-chain module imported by browser source`);
   target=Object.keys(prefixes).find(x=>absolute.startsWith(resolve(root,prefixes[x])+sep));
   if(!target&&absolute.startsWith(resolve(root,'shared/v2')+sep))target='shared';
   allowedV2CommerceProvider=owner==='commerce'&&target==='engine'&&normPath.includes('/v2/')&&norm(absolute)===norm(resolve(root,'off-chain/engine/src/v2/provider/index.ts'));
  }else if(specifier.startsWith('@warppact/'))target=(specifier==='@warppact/v1'||specifier==='@warppact/contracts-v2')?'shared':specifier.split('/')[1];
  if(owner==='web'&&!webServerEntry&&specifier==='@warppact/web')violations.push(`${path}: web server entry imported by browser source`);
  if(target&&target!==owner&&!allowed[owner].includes(target)&&!allowedV2CommerceProvider)violations.push(`${path}: forbidden ${owner} -> ${target}`);
  if(owner==='web'&&!webServerEntry&&target==='engine'&&specifier!=='@warppact/engine/browser')violations.push(`${path}: engine browser entry required`);
 };
 function visit(node){
  if(owner==='web'&&!webServerEntry&&ts.isCallExpression(node)){
   const access=node.expression;
   const name=ts.isPropertyAccessExpression(access)?access.name.text:
    ts.isElementAccessExpression(access)&&ts.isStringLiteral(access.argumentExpression)?access.argumentExpression.text:null;
   if(name==='getBuiltinModule'&&ts.isIdentifier(access.expression)&&access.expression.text==='process')violations.push(`${path}: Node builtin access in browser entry`);
  }
  if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))check(node.moduleSpecifier.text);
  if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword){if(node.arguments.length!==1||!ts.isStringLiteral(node.arguments[0]))violations.push(`${path}: nonliteral dynamic import`);else check(node.arguments[0].text);}
  if(owner!=='shared'&&(ts.isInterfaceDeclaration(node)||ts.isTypeAliasDeclaration(node))&&canonical.has(node.name.text))violations.push(`${path}: local canonical schema copy ${node.name.text}`);
  ts.forEachChild(node,visit);
 }
 visit(source);count++;
}
for(const [owner,prefix] of Object.entries(prefixes)){
 const p=JSON.parse(readFileSync(`${prefix}/package.json`,'utf8'));
 for(const dep of Object.keys({...p.dependencies,...p.devDependencies}))if(dep.startsWith('@warppact/')){
  const target=(dep==='@warppact/v1'||dep==='@warppact/contracts-v2')?'shared':dep.split('/')[1];if(target!==owner&&!allowed[owner].includes(target))violations.push(`${prefix}: forbidden manifest dependency ${dep}`);
 }
}
if(violations.length){console.error(violations.join('\n'));process.exitCode=1;}else console.log(`Import boundaries: ${count} source files accepted`);
