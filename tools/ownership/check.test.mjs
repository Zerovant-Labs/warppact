import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {ownerFor} from './policy.mjs';
const run=(cwd,args)=>spawnSync('git',args,{cwd,encoding:'utf8'});
test('path partition prioritizes nested dependencies, progress and unassigned paths',()=>{
 assert.equal(ownerFor('off-chain/commerce/src/example.ts',{}),'E03');
 assert.equal(ownerFor('off-chain/commerce/package.json',{}),'lead');
 assert.equal(ownerFor('verification/E03/package.json',{}),'lead');
 assert.equal(ownerFor('planning/progress/E04.md',{}),'E04');
 assert.equal(ownerFor('.gitleaksignore',{}),'lead');
 assert.equal(ownerFor('verification/E01/.gitleaksignore',{}),'E01');
 assert.equal(ownerFor('unknown.txt',{}),null);
 assert.throws(()=>ownerFor('../off-chain/commerce/private.ts',{}));
});
test('indexed and PR checks accept owned source, reject shared dependency and unknown paths',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'wp-f0-ownership-'));
 try {
  assert.equal(run(cwd,['init','-b','feat/e03-x402-commerce']).status,0);
  run(cwd,['config','user.name','F0 test']);run(cwd,['config','user.email','fixture@example.invalid']);
  mkdirSync(join(cwd,'tools/ownership'),{recursive:true});cpSync(resolve('tools/ownership'),join(cwd,'tools/ownership'),{recursive:true});
  run(cwd,['add','tools/ownership']);assert.equal(run(cwd,['commit','-m','fixture baseline']).status,0);
  const base=run(cwd,['rev-parse','HEAD']).stdout.trim();
  const check=(...args)=>spawnSync(process.execPath,['tools/ownership/check.mjs',...args],{cwd,encoding:'utf8'});
  for(const [file,status] of [['off-chain/commerce/src/example.ts',0],['off-chain/commerce/package.json',1],['unassigned.txt',1]]) {
   mkdirSync(join(cwd,file,'..'),{recursive:true});writeFileSync(join(cwd,file),'{}\n');run(cwd,['add','--',file]);
   const r=check('--staged','--owner','E03');assert.equal(r.status,status,r.stdout+r.stderr);
   run(cwd,['reset','--',file]);
  }
  run(cwd,['add','off-chain/commerce/src/example.ts']);run(cwd,['commit','-m','owned change']);
  assert.equal(check('--base',base,'--head','HEAD','--owner','E03').status,0);
  run(cwd,['add','off-chain/commerce/package.json']);run(cwd,['commit','-m','forbidden dependency']);
  assert.equal(check('--base',base,'--head','HEAD','--owner','E03').status,1);
 } finally {rmSync(cwd,{recursive:true,force:true});}
});

const importScript=resolve('tools/ownership/imports.mjs');
const packages=['shared/v1','off-chain/engine','off-chain/commerce','off-chain/gateway','off-chain/sdk','off-chain/web'];
function checkImports(t,files){
 const root=mkdtempSync(join(tmpdir(),'wp-import-policy-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const path of packages){mkdirSync(join(root,path,'src'),{recursive:true});writeFileSync(join(root,path,'package.json'),JSON.stringify({dependencies:{}}));}
 for(const [path,source] of Object.entries(files)){const dest=join(root,'off-chain/web/src',path);mkdirSync(join(dest,'..'),{recursive:true});writeFileSync(dest,source);}
 return spawnSync(process.execPath,[importScript],{cwd:root,encoding:'utf8'});
}
test('the web server entry may import Node builtins',t=>{
 const r=checkImports(t,{'index.ts':"import {createServer} from 'node:http';"});assert.equal(r.status,0,r.stderr);
});
test('browser sources still reject Node imports and builtin-module calls',t=>{
 for(const source of ["import {readFile} from 'node:fs/promises';","process.getBuiltinModule('node:fs');","process['getBuiltinModule']('node:fs');"]){
  const r=checkImports(t,{'main.ts':source});assert.notEqual(r.status,0);assert.match(r.stderr,/Node import in browser entry|Node builtin access in browser entry/);
 }
});
test('browser sources cannot import or re-export the web server entry',t=>{
 for(const source of ["import './index.js';","import '../dist/index.js';","export * from './index.js';","import('./index.js');","import '@warppact/web';"]){
  const r=checkImports(t,{'index.ts':'export {};','main.ts':source});assert.notEqual(r.status,0);assert.match(r.stderr,/server entry/);
 }
});
test('browser engine imports stay restricted to the browser export',t=>{
 const good=checkImports(t,{'main.ts':"import {assemble} from '@warppact/engine/browser';"});assert.equal(good.status,0,good.stderr);
 const bad=checkImports(t,{'main.ts':"import {createEngineRuntime} from '@warppact/engine';"});assert.notEqual(bad.status,0);assert.match(bad.stderr,/engine browser entry required/);
});
test('V2 web server entries allow Node builtins while V2 browser entries remain strictly isolated',t=>{
 const goodServer=checkImports(t,{
  'v2/server.ts':"import {createServer} from 'node:http'; import '@warppact/contracts-v2'; import './owner-tx.js';",
  'v2/server-main.ts':"import {readFileSync} from 'node:fs'; import './server.js';",
  'v2/owner-tx.ts':"import {createHash} from 'node:crypto'; import '@warppact/contracts-v2';",
  'v2/browser-main.ts':"import '@warppact/contracts-v2';",
 });
 assert.equal(goodServer.status,0,goodServer.stderr);
 for(const badSource of [
  "import {readFileSync} from 'node:fs';",
  "import './server.js';",
  "import './server-main.js';",
  "import './owner-tx.js';",
  "import {createEngineRuntime} from '@warppact/engine';",
 ]){
  const bad=checkImports(t,{'v2/server.ts':'export {};','v2/server-main.ts':'export {};','v2/owner-tx.ts':'export {};','v2/browser-main.ts':badSource});
  assert.notEqual(bad.status,0,badSource);
 }
});
