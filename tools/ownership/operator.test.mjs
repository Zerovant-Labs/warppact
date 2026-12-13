import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

test('all product skeletons reject live startup and preserve typed injection',async()=>{
 const npmArgs={encoding:'utf8',shell:process.platform==='win32'};
 const build=spawnSync('npm',['run','build','--workspace','@warppact/v1'],npmArgs);assert.equal(build.status,0,build.stdout+build.stderr);
 const packages=spawnSync('npm',['run','build:packages'],npmArgs);assert.equal(packages.status,0,packages.stdout+packages.stderr);
 for(const name of ['engine','commerce','gateway','sdk','web']){
  const module=await import(`@warppact/${name}`);assert.equal(typeof module.inject,'function');
  await assert.rejects(module.startLive({}),{code:'PROVIDER_UNAVAILABLE'});
  const hash='aa'.repeat(32);
  await assert.rejects(module.startLive({network:'preprod',manifest:{network:'preprod',genesisHash:hash},credentialsReady:true,fundedInput:'44'.repeat(32)+'#0',provider:{network:'preprod',genesisHash:hash,async health(){return {ready:true,genesisHash:hash};}}}),{code:'PROVIDER_UNAVAILABLE'});
 }
});
test('the root environment template contains blank values and the connection seam remains separate',()=>{
 const text=readFileSync('.env.example','utf8');
 for(const line of text.split('\n'))if(line&&!line.startsWith('#'))assert.match(line,/^[A-Z][A-Z0-9_]*=$/);
 for(const key of ['WP_MANIFEST','WP_NETWORK','WP_PROVIDER_URL','BLOCKFROST_PROJECT_ID','WP_SIGNER_SOCKET','INDEXER_URL','OGMIOS_URL'])assert.ok(text.includes(key+'='));
});
