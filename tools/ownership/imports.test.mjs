import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const script=resolve('tools/ownership/imports.mjs');
const packages=['shared/v1','off-chain/engine','off-chain/commerce','off-chain/gateway','off-chain/sdk','off-chain/web'];
function check(t,files){
 const root=mkdtempSync(join(tmpdir(),'wp-import-policy-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const path of packages){mkdirSync(join(root,path,'src'),{recursive:true});writeFileSync(join(root,path,'package.json'),JSON.stringify({dependencies:{}}));}
 for(const [path,source] of Object.entries(files))writeFileSync(join(root,'off-chain/web/src',path),source);
 return spawnSync(process.execPath,[script],{cwd:root,encoding:'utf8'});
}
test('the web server entry may import Node builtins',t=>{
 const r=check(t,{'index.ts':"import {createServer} from 'node:http';"});assert.equal(r.status,0,r.stderr);
});
test('browser sources still reject Node imports and builtin-module calls',t=>{
 for(const source of ["import {readFile} from 'node:fs/promises';","process.getBuiltinModule('node:fs');","process['getBuiltinModule']('node:fs');"]){
  const r=check(t,{'main.ts':source});assert.notEqual(r.status,0);assert.match(r.stderr,/Node import in browser entry|Node builtin access in browser entry/);
 }
});
test('browser sources cannot import or re-export the web server entry',t=>{
 for(const source of ["import './index.js';","import '../dist/index.js';","export * from './index.js';","import('./index.js');","import '@warppact/web';"]){
  const r=check(t,{'index.ts':'export {};','main.ts':source});assert.notEqual(r.status,0);assert.match(r.stderr,/server entry/);
 }
});
test('browser engine imports stay restricted to the browser export',t=>{
 const good=check(t,{'main.ts':"import {assemble} from '@warppact/engine/browser';"});assert.equal(good.status,0,good.stderr);
 const bad=check(t,{'main.ts':"import {createEngineRuntime} from '@warppact/engine';"});assert.notEqual(bad.status,0);assert.match(bad.stderr,/engine browser entry required/);
});
