import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,existsSync} from 'node:fs';
// Compile V1 and rebuild the engine (tsc + esbuild platform=browser bundle) before any import,
// so every run, filtered or not, exercises the current bundle.
for (const args of [['node_modules/typescript/bin/tsc','-p','shared/v1'],['node_modules/typescript/bin/tsc','-p','off-chain/engine'],
  ['node_modules/esbuild/bin/esbuild','off-chain/engine/src/browser.ts','--bundle','--platform=browser','--format=esm','--outfile=off-chain/engine/dist/browser.bundle.js','--log-level=warning']]) {
  const result=spawnSync(process.execPath,args,{encoding:'utf8'});
  assert.equal(result.status,0,result.stdout+result.stderr);
}
const v=await import('../../shared/v1/dist/index.js');
const f=await import('../../shared/v1/dist/testing.js');
const e=await import('../../off-chain/engine/dist/owner-server.js');

test('standalone owner listener serves bounded same-origin requests without a gateway',async()=>{
  const code='ab'.repeat(32),server=await e.listenOwner({port:0,network:'preprod',ownerKeyHash:f.ownerKeyHash,
    operatorCode:code,owner:f.createOwnerFixture('fixture'),descriptors:[],clock:()=>f.fixtureClock,
    browserBundle:'export const unavailable = true;'});
  try {
    const page=await fetch(server.origin);assert.equal(page.status,200);
    assert.match(await page.text(),/WarpPact owner recovery/);
    assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    const health=await fetch(server.origin+'/health');assert.equal((await health.json()).ready,false);
    const malformed=await fetch(server.origin+'/owner/v1/session',{method:'POST',headers:{origin:server.origin,'content-type':'application/json'},body:new Uint8Array([0xff])});
    assert.equal(malformed.status,400);assert.equal((await malformed.json()).code,'INVALID_INPUT');
    const pair=await fetch(server.origin+'/owner/v1/session',{method:'POST',headers:{origin:server.origin,'content-type':'application/json'},body:JSON.stringify({code})});
    assert.equal(pair.status,200);const cookie=pair.headers.get('set-cookie').split(';')[0];
    const list=await fetch(server.origin+'/owner/v1/accounts',{headers:{cookie}});assert.deepEqual(await list.json(),[]);
    const foreign=await fetch(server.origin+'/owner/v1/session',{method:'POST',headers:{origin:'https://foreign.invalid','content-type':'application/json'},body:JSON.stringify({code})});
    assert.equal(foreign.status,403);
    const oversized=await fetch(server.origin+'/owner/v1/build',{method:'POST',headers:{origin:server.origin,cookie,'content-type':'application/json'},body:JSON.stringify({data:'x'.repeat(65536)})});
    assert.equal(oversized.status,400);
  } finally {await server.close();}
  await assert.rejects(fetch(server.origin));
  assert.equal(v.SCHEMA_VERSION,'1.0.0');
});

// Browser witness entry: real Mesh-built owner drafts, a per-run WebCrypto Ed25519 owner key
// and the actual esbuild platform=browser bundle (DEP-E02-2 bundle and runtime conditions).
const BUNDLE='off-chain/engine/dist/browser.bundle.js';
async function ownerCase(input) {
  const engine=await import('../../off-chain/engine/dist/index.js'),fixtures=await import('./fixtures.mjs');
  const m=await import('@meshsdk/core'),c=await import('@meshsdk/core-cst');
  const key=await fixtures.fixtureOwnerKey(),base=await fixtures.fixtureBuildInputs(engine,v,f,key.keyHash);
  const action=typeof input==='function'?input(key.keyHash):input;
  const built=await engine.buildUnsigned({...base,action,...(action.kind==='Create'?{account:null,state:null}:{})});
  const asCbor=u=>c.toTxUnspentOutput(m.toMeshUtxo(u)).toCbor();
  const descriptor={accountId:base.account.accountId,ownerKeyHash:key.keyHash,seedRef:f.seedRef,scriptHash:base.instance.scriptHash,
    blueprintHash:base.instance.blueprintHash,creationTxId:'66'.repeat(32),genesisHash:'cc'.repeat(32)};
  const request={descriptor:action.kind==='Create'?null:descriptor,ownerAction:action,walletUtxos:base.feeInputs.map(asCbor),
    changeAddress:base.changeAddress,collateralUtxos:[asCbor(base.collateralInput)]};
  return {key,base,built,request,m,c};
}

test('browser bundle stays free of Node built-ins, Mesh and external module loads',()=>{
  const bundle=readFileSync(BUNDLE,'utf8');
  for (const forbidden of [/(^|[^\w$])require\(/m,/^\s*import[\s{*(]/m,/\bimport\(/,/node:/,/@meshsdk/,/@cardano-sdk/,/\bBuffer\./,/\bprocess\./,/\bglobal\./]) {
    assert.doesNotMatch(bundle,forbidden);
  }
  assert.ok(bundle.length<1024*1024);
});

test('bundle verifies a real owner draft and assembles one verified Ed25519 witness without changing bytes',async()=>{
  const w=await import('../../'+BUNDLE);
  const {key,built,request,m}=await ownerCase(f.actions.Close);
  const checked=w.verifyOwnerDraft(built.draft,built.summary,request);
  assert.equal(checked.ownerKeyHash,key.keyHash);assert.equal(checked.txId,w.bodyHash(built.draft.unsignedTxCborHex));
  const signed=await w.assemble(built.draft,await key.witnessSet(built.draft.bodyCborHex));
  assert.equal(w.bodyHash(signed),checked.txId);
  assert.equal(signed.includes(built.draft.bodyCborHex),true);
  assert.deepEqual(await m.signedKeyHashes(signed),[key.keyHash]);
  const unsignedSet=(await import('@meshsdk/core-cst')).deserializeTx(built.draft.unsignedTxCborHex).witnessSet();
  const signedSet=(await import('@meshsdk/core-cst')).deserializeTx(signed).witnessSet();
  assert.equal(signedSet.redeemers().toCbor(),unsignedSet.redeemers().toCbor());
  assert.equal(signedSet.plutusV3Scripts().toCbor(),unsignedSet.plutusV3Scripts().toCbor());
});

test('bundle refuses wrong, forged, extra or non-key witnesses and tampered drafts',async()=>{
  const w=await import('../../'+BUNDLE),{Cbor,CborArray,CborBytes,CborMap,CborUInt}=await import('@harmoniclabs/cbor');
  const {key,built,request}=await ownerCase(f.actions.Withdraw);
  const body=built.draft.bodyCborHex,other=new Uint8Array(32).fill(7);
  const flip=s=>{const out=Uint8Array.from(s);out[0]^=1;return out;};
  for (const set of [await key.witnessSet(body,{key:other}),await key.witnessSet(body,{mutate:flip}),
    await key.witnessSet(body,{extra:[new CborArray([new CborBytes(other),new CborBytes(new Uint8Array(64))])]}),
    Buffer.from(Cbor.encode(new CborMap([{k:new CborUInt(0),v:new CborArray([])}])).toBuffer()).toString('hex'),
    Buffer.from(Cbor.encode(new CborMap([{k:new CborUInt(1),v:new CborArray([])}])).toBuffer()).toString('hex')]) {
    await assert.rejects(w.assemble(built.draft,set),{code:'SIGN_DENIED'});
  }
  const valid=await key.witnessSet(body);
  const tamperedFee={...built.draft,fee:(BigInt(built.draft.fee)+1n).toString()};
  assert.throws(()=>w.verifyOwnerDraft(tamperedFee,{...built.summary,fee:tamperedFee.fee},request),{code:'INVALID_INPUT'});
  const otherBody={...built.draft,bodyCborHex:body.slice(0,-2)+(body.endsWith('00')?'01':'00')};
  await assert.rejects(w.assemble(otherBody,valid),{code:'INVALID_INPUT'});
  const moved=structuredClone(built.summary);moved.outputs[0].lovelace=(BigInt(moved.outputs[0].lovelace)-1n).toString();
  assert.throws(()=>w.verifyOwnerDraft(built.draft,moved,request),{code:'INVALID_INPUT'});
  assert.throws(()=>w.verifyOwnerDraft(built.draft,built.summary,{...request,ownerAction:{kind:'Withdraw',amount:'1'}}),{code:'INVALID_INPUT'});
  assert.throws(()=>w.verifyOwnerDraft(built.draft,built.summary,{...request,changeAddress:v.enterpriseAddress(f.delegateKeyHash)}),{code:'INVALID_INPUT'});
  assert.throws(()=>w.verifyOwnerDraft(built.draft,built.summary,{...request,walletUtxos:[request.collateralUtxos[0]]}),{code:'INVALID_INPUT'});
  const original=Object.getOwnPropertyDescriptor(globalThis,'crypto');
  Object.defineProperty(globalThis,'crypto',{value:undefined,configurable:true});
  try {await assert.rejects(w.assemble(built.draft,valid),{code:'SIGN_DENIED'});}
  finally {Object.defineProperty(globalThis,'crypto',original);}
});

test('bundle checks Create mint and value, and encodes CIP-30 change addresses exactly',async()=>{
  const w=await import('../../'+BUNDLE),core=await import('@meshsdk/core-cst');
  const {built,request}=await ownerCase(k=>({kind:'Create',ownerKeyHash:k,seedRef:f.seedRef,principal:'100000000',reserve:'5000000'}));
  assert.equal(w.verifyOwnerDraft(built.draft,built.summary,request).txId,w.bodyHash(built.draft.unsignedTxCborHex));
  const richer={...request,ownerAction:{...request.ownerAction,principal:'100000001'}};
  assert.throws(()=>w.verifyOwnerDraft(built.draft,built.summary,richer),{code:'INVALID_INPUT'});
  for (const hex of ['60'+'11'.repeat(28),'00'+'11'.repeat(28)+'22'.repeat(28),'20'+'11'.repeat(28)+'33'.repeat(28)]) {
    const address=w.cip30ChangeAddress(hex);
    assert.equal(Buffer.from(core.Address.fromBech32(address).toBytes(),'hex').toString('hex'),hex);
    assert.equal(w.paymentKeyHash(address),'11'.repeat(28));
  }
  for (const bad of ['61'+'11'.repeat(28),'70'+'11'.repeat(28),'10'+'11'.repeat(56),'00'+'11'.repeat(28)]) {
    assert.throws(()=>w.cip30ChangeAddress(bad),{code:'INVALID_INPUT'});
  }
});

test('Chromium runtime executes the served bundle with WebCrypto Ed25519',{skip:(()=>{try{return existsSync(require_chromium())?false:'Playwright Chromium is not installed on this host';}catch{return 'Playwright Chromium is not installed on this host';}})()},async()=>{
  const {chromium}=await import('playwright'),{key,built,request}=await ownerCase(f.actions.Close);
  const witnesses=await key.witnessSet(built.draft.bodyCborHex),code='ab'.repeat(32);
  const server=await e.listenOwner({port:0,network:'devnet',ownerKeyHash:key.keyHash,operatorCode:code,owner:f.createOwnerFixture('fixture'),
    descriptors:[],clock:()=>f.fixtureClock,browserBundle:readFileSync(BUNDLE,'utf8')});
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();await page.goto(server.origin+'/');
    const result=await page.evaluate(async([draft,summary,input,set])=>{
      const w=await import('/owner/browser.js');const checked=w.verifyOwnerDraft(draft,summary,input);
      const signed=await w.assemble(draft,set);
      let refused=null;try{await w.assemble(draft,set.slice(0,-2)+(set.endsWith('00')?'01':'00'));}catch(error){refused=error.code;}
      return {txId:checked.txId,signedId:w.bodyHash(signed),refused,ua:navigator.userAgent};
    },[built.draft,built.summary,request,witnesses]);
    assert.equal(result.signedId,result.txId);assert.equal(result.refused,'SIGN_DENIED');
  } finally {await browser.close();await server.close();}
});
function require_chromium() {return spawnSync(process.execPath,['-e',"process.stdout.write(require('playwright').chromium.executablePath())"],{encoding:'utf8'}).stdout;}
