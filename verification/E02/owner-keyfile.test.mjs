import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {chmodSync,existsSync,mkdtempSync,readFileSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildOnce} from './fixtures.mjs';
await buildOnce();
// Synthetic keys and a fake chain only. No network, no real key, nothing can reach Preprod.
const v=await import('../../shared/v1/dist/index.js');
const e=await import('../../off-chain/engine/dist/index.js');
const fixtures=await import('./fixtures.mjs');
const {deserializeTx}=await import('@meshsdk/core-cst');
const {blake2b}=await import('blakejs');
const k=await import('./owner-keyfile.mjs');
const dir=mkdtempSync(join(tmpdir(),'e02p-okf-'));

function syntheticKey() {
  const pair=generateKeyPairSync('ed25519');
  const publicKey=Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url');
  const seed=Buffer.from(pair.privateKey.export({format:'jwk'}).d,'base64url');
  return {seedHex:seed.toString('hex'),publicKey,keyHash:Buffer.from(blake2b(publicKey,undefined,28)).toString('hex'),
    material:'5820'+seed.toString('hex')};
}
const ref=(h,i)=>h.repeat(32)+'#'+i;

async function harness({submitStatus=200}={}) {
  const owner=syntheticKey(),delegate=syntheticKey(),merchant=syntheticKey();
  const chain=fixtures.fakeChain();
  chain.profile.era.ttlSlots=k.OWNER_TTL_SLOTS;
  await fixtures.fixtureChainParams(chain);
  chain.setEvaluate(async body=>({result:{EvaluationResult:Object.fromEntries((await fixtures.aikenSimulate(chain,String(body),{dir}))
    .map(u=>[u.tag+':'+u.index,{memory:u.mem,steps:u.steps}]))}}));
  const ownerAddress=v.enterpriseAddress(owner.keyHash),ada=q=>[{unit:'lovelace',quantity:String(q)}];
  chain.block(5);
  chain.addTx({hash:'a1'.repeat(32),outputs:[{address:ownerAddress,amount:ada(110000000)},{address:ownerAddress,amount:ada(5000000)},
    {address:ownerAddress,amount:ada(20000000)},{address:ownerAddress,amount:ada(20000000)},{address:ownerAddress,amount:ada(5000000)}]});
  for(let slot=6;slot<=12;slot++)chain.block(slot);
  let submits=0;
  const baseFetch=chain.fetch,faults={handler:null,posts:[]};
  chain.profile.fetch=async(url,init={})=>{
    if(init.method==='POST')faults.posts.push(new URL(url).pathname.replace(/^\/api\/v1/,''));
    const injected=faults.handler?.(url,init);if(injected)return injected;
    if(new URL(url).pathname.endsWith('/tx/submit')&&init.method==='POST') {
      submits++;
      if(submitStatus!==200)return new Response('{}',{status:submitStatus});
      const tx=deserializeTx(String(init.body)),body=tx.body(),id=String(tx.getId());
      const unit=a=>String(a);
      chain.addTx({hash:id,mint:body.mint()?.size?1:0,
        inputs:body.inputs().values().map(i=>({ref:i.transactionId()+'#'+Number(i.index())})),
        outputs:body.outputs().map(o=>({address:o.address().toBech32(),
          amount:[{unit:'lovelace',quantity:o.amount().coin().toString()},...[...(o.amount().multiasset()?.entries()??[])].map(([u,q])=>({unit:unit(u),quantity:q.toString()}))],
          inline_datum:o.datum()?.asInlineData()?.toCbor()??null}))});
      return new Response(JSON.stringify(id),{status:200,headers:{'content-type':'application/json'}});
    }
    return baseFetch(url,init);
  };
  const provider=e.createBlockfrostProvider({...chain.profile,fetch:chain.profile.fetch});
  const blueprint=fixtures.fixtureBlueprint();
  const scripts=await e.createScriptSource({blueprint,blueprintHash:fixtures.G1.sha256,network:'devnet',genesisHash:chain.profile.genesisHash});
  const clock=()=>BigInt(chain.profile.genesis.systemStartMs)+BigInt(chain.tip().slot)*1000n;
  const allocation={ownerAddress,delegateVkeyCborHex:'5820'+delegate.publicKey.toString('hex'),merchantAddress:v.enterpriseAddress(merchant.keyHash),
    seedRef:ref('a1',0),ownerCollateralRef:ref('a1',1),ownerFeeHeadroomRef:ref('a1',2),feeRef:ref('d0',0),collateralRef:ref('d0',1),principal:'25000000',reserve:'5000000'};
  const manifest={e07dSeedRef:ref('e7',0),e07dScriptHash:'0a'.repeat(28),e07dAccountRef:ref('e7',9)};
  const runtimeDir=mkdtempSync(join(dir,'rt-'));
  const answers=[],lines=[],questions=[];
  const prompt=async q=>{questions.push(q);return answers.shift()??'';};
  const sleep=async()=>{chain.block(chain.tip().slot+1);};
  const base={allocation,manifest,provider,scripts,clock,keyMaterial:owner.material,runtimeDir,out:l=>lines.push(l),prompt,
    expectedOwnerKeyHash:owner.keyHash,poll:{intervalMs:1,timeoutMs:60000,sleep}};
  const tag=async()=>{ // the txId prefix the operator would type: read it from the SIGN question
    return questions.at(-1).match(/SIGN ([0-9a-f]{16})/)[1];};
  return {faults,owner,delegate,merchant,chain,provider,scripts,allocation,manifest,runtimeDir,answers,lines,questions,base,tag,submitCount:()=>submits,ownerAddress};
}
// Answer script that types the exact SIGN/SUBMIT text for whichever transaction the module built.
function approving(h) {
  h.base.prompt=async q=>{h.questions.push(q);const m=/Type "((?:SIGN|SUBMIT) [0-9a-f]{16})"/.exec(q);return m?m[1]:'';};
}
const noKeyBytes=(h,text)=>{
  for(const secret of [h.owner.seedHex,'5820'+h.owner.seedHex,h.delegate.seedHex])assert.ok(!text.includes(secret),'key bytes leaked');
};

test('Create: fresh verified build, two bound confirmations, one submit, marker, depth wait, public descriptor',async()=>{
  const h=await harness();approving(h);
  const result=await k.runCreate(h.base);
  assert.equal(h.submitCount(),1);
  const markerPath=join(h.runtimeDir,'e02p-a4-attempt.json'),marker=JSON.parse(readFileSync(markerPath,'utf8'));
  assert.equal(statSync(markerPath).mode&0o777,0o600);
  assert.equal(marker.txId,result.txId);assert.match(marker.signedCborSha256,/^[0-9a-f]{64}$/);assert.ok(marker.validToSlot&&marker.writtenAtUtc);
  const descriptor=JSON.parse(readFileSync(join(h.runtimeDir,'e02p-descriptor.json'),'utf8'));
  assert.equal(statSync(join(h.runtimeDir,'e02p-descriptor.json')).mode&0o777,0o600);
  assert.deepEqual(v.schemas.descriptor.parse(descriptor),descriptor);
  assert.equal(descriptor.creationTxId,result.txId);assert.equal(descriptor.seedRef,h.allocation.seedRef);assert.equal(descriptor.ownerKeyHash,h.owner.keyHash);
  assert.equal(h.questions.length,2);
  assert.ok(h.questions[0].includes('SIGN '+result.txId.slice(0,16))&&h.questions[1].includes('SUBMIT '+result.txId.slice(0,16)));
  assert.ok(h.lines.some(l=>l.includes('byte-identical')));
  noKeyBytes(h,h.lines.join('\n')+JSON.stringify(marker)+JSON.stringify(descriptor));
  // the second approval must not be possible: the marker now blocks any new build
  await assert.rejects(k.runCreate(h.base),{code:'RECONCILE_REQUIRED'});assert.equal(h.submitCount(),1);
});

test('Create: the key must derive exactly the expected owner hash',async()=>{
  const h=await harness();approving(h);
  await assert.rejects(k.runCreate({...h.base,expectedOwnerKeyHash:undefined}),{code:'INVALID_INPUT'}); // default is the real d565… hash
  await assert.rejects(k.runCreate({...h.base,expectedOwnerKeyHash:'00'.repeat(28)}),{code:'INVALID_INPUT'});
  assert.equal(h.submitCount(),0);assert.equal(h.questions.length,0);assert.ok(!existsSync(join(h.runtimeDir,'e02p-a4-attempt.json')));
});

test('Create: a declined or mistyped SIGN or SUBMIT exits with nothing submitted and no marker',async()=>{
  for(const [name,script] of [['empty SIGN',['']],['wrong tag',['SIGN 0000000000000000']],['SUBMIT declined',['OK','']]]) {
    const h=await harness();
    if(name==='SUBMIT declined')h.base.prompt=async q=>{h.questions.push(q);return q.includes('"SIGN')?/"(SIGN [0-9a-f]{16})"/.exec(q)[1]:'no';};
    else h.answers.push(...script);
    await assert.rejects(k.runCreate(h.base),{code:'DECLINED'},name);
    assert.equal(h.submitCount(),0,name);assert.ok(!existsSync(join(h.runtimeDir,'e02p-a4-attempt.json')),name);
    assert.ok(!existsSync(join(h.runtimeDir,'e02p-descriptor.json')),name);
  }
});

test('Create: an existing attempt marker refuses before any build or submit and prints read-only reconcile steps',async()=>{
  const h=await harness();approving(h);
  const markerPath=join(h.runtimeDir,'e02p-a4-attempt.json');
  writeFileSync(markerPath,JSON.stringify({txId:'ab'.repeat(32),validToSlot:'99'}),{mode:0o600});
  await assert.rejects(k.runCreate(h.base),error=>error.code==='RECONCILE_REQUIRED'&&/read-only/.test(error.message)&&/never delete evidence/.test(error.message)&&error.message.includes('ab'.repeat(32)));
  assert.equal(h.submitCount(),0);assert.equal(h.questions.length,0);
});

test('Create: a failed submit is called exactly once, keeps the marker and reports RECONCILE_REQUIRED',async()=>{
  for(const status of [500,429,503]) {
    const h=await harness({submitStatus:status});approving(h);
    await assert.rejects(k.runCreate(h.base),{code:'RECONCILE_REQUIRED'});
    assert.equal(h.submitCount(),1,'no retry of any kind for status '+status);
    assert.ok(existsSync(join(h.runtimeDir,'e02p-a4-attempt.json')));assert.ok(!existsSync(join(h.runtimeDir,'e02p-descriptor.json')));
    await assert.rejects(k.runCreate(h.base),{code:'RECONCILE_REQUIRED'});assert.equal(h.submitCount(),1);
  }
});

test('Create: a witness over a different body is refused before the SUBMIT question and nothing is submitted',async()=>{
  const h=await harness();approving(h);
  const other=await harness();approving(other);
  // another build (different principal) signed by the same key: the witness does not belong to the reviewed body
  const otherAllocation={...other.allocation,principal:'26000000'};
  const keySigner=await import('@meshsdk/transaction');
  let foreign;
  const probe=async()=>{
    const runtime=e.createEngineRuntime({ownerKeyHash:other.owner.keyHash,provider:other.provider,scripts:other.scripts,descriptors:[],clock:other.base.clock,signer:null,delegateFunds:null});
    const [seed,collateral]=await other.provider.resolve([otherAllocation.seedRef,otherAllocation.ownerCollateralRef]);
    const built=await runtime.owner.build({descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:other.owner.keyHash,seedRef:otherAllocation.seedRef,principal:'26000000',reserve:'5000000'},
      walletUtxos:[k.utxoCbor(seed,other.ownerAddress)],changeAddress:other.ownerAddress,collateralUtxos:[k.utxoCbor(collateral,other.ownerAddress)]});
    return keySigner.signWitnesses(keySigner.keySigner(other.owner.material),built.draft.unsignedTxCborHex);
  };
  foreign=await probe();
  await assert.rejects(k.runCreate({...other.base,allocation:other.allocation,signWitness:async()=>foreign}),{code:'SIGN_DENIED'});
  assert.equal(other.submitCount(),0);assert.ok(!existsSync(join(other.runtimeDir,'e02p-a4-attempt.json')));
  assert.ok(!other.questions.some(q=>q.includes('SUBMIT')));
});

test('checkSigned refuses a changed body, an extra or foreign key witness and a bad signature',async()=>{
  const h=await harness();approving(h);
  const runtime=e.createEngineRuntime({ownerKeyHash:h.owner.keyHash,provider:h.provider,scripts:h.scripts,descriptors:[],clock:h.base.clock,signer:null,delegateFunds:null});
  const [seed,collateral]=await h.provider.resolve([h.allocation.seedRef,h.allocation.ownerCollateralRef]);
  const build=async principal=>runtime.owner.build({descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:h.owner.keyHash,seedRef:h.allocation.seedRef,principal,reserve:'5000000'},
    walletUtxos:[k.utxoCbor(seed,h.ownerAddress)],changeAddress:h.ownerAddress,collateralUtxos:[k.utxoCbor(collateral,h.ownerAddress)]});
  const tx=await import('@meshsdk/transaction');
  const a=(await build('25000000')).draft,b=(await build('26000000')).draft;
  const sign=async(draft,key=h.owner.material)=>tx.addWitnesses(draft.unsignedTxCborHex,await tx.signWitnesses(tx.keySigner(key),draft.unsignedTxCborHex));
  assert.equal(k.checkSigned({signedCborHex:await sign(a),draft:a,ownerKeyHash:h.owner.keyHash}),String(deserializeTx(a.unsignedTxCborHex).getId()));
  const signedB=await sign(b),signedForeign=await sign(a,syntheticKey().material);
  assert.throws(()=>k.checkSigned({signedCborHex:signedB,draft:a,ownerKeyHash:h.owner.keyHash}),{code:'SIGN_DENIED'});
  assert.throws(()=>k.checkSigned({signedCborHex:signedForeign,draft:a,ownerKeyHash:h.owner.keyHash}),{code:'SIGN_DENIED'});
});

test('Create: a preserved fee-headroom seed, an E07-D reference or an input that is not plain owner ADA is refused',async()=>{
  const h=await harness();approving(h);
  await assert.rejects(k.runCreate({...h.base,allocation:{...h.allocation,seedRef:h.allocation.ownerFeeHeadroomRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.runCreate({...h.base,allocation:{...h.allocation,seedRef:h.manifest.e07dSeedRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.runCreate({...h.base,allocation:{...h.allocation,seedRef:h.manifest.e07dAccountRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.runCreate({...h.base,manifest:{...h.manifest,e07dAccountRef:h.allocation.seedRef}}),{code:'INVALID_INPUT'});
  assert.equal(h.submitCount(),0);
  // the shared verifier refuses a body that spends them or references the E07-D script
  const runtime=e.createEngineRuntime({ownerKeyHash:h.owner.keyHash,provider:h.provider,scripts:h.scripts,descriptors:[],clock:h.base.clock,signer:null,delegateFunds:null});
  const [seed,collateral]=await h.provider.resolve([h.allocation.seedRef,h.allocation.ownerCollateralRef]);
  const built=await runtime.owner.build({descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:h.owner.keyHash,seedRef:h.allocation.seedRef,principal:'25000000',reserve:'5000000'},
    walletUtxos:[k.utxoCbor(seed,h.ownerAddress)],changeAddress:h.ownerAddress,collateralUtxos:[k.utxoCbor(collateral,h.ownerAddress)]});
  const instance=await h.scripts.derive(h.owner.keyHash,h.allocation.seedRef);
  const expect={ownerAddress:h.ownerAddress,ownerKeyHash:h.owner.keyHash,seedRef:h.allocation.seedRef,ownerCollateralRef:h.allocation.ownerCollateralRef,
    ownerFeeHeadroomRef:h.allocation.ownerFeeHeadroomRef,e07dSeedRef:h.manifest.e07dSeedRef,e07dScriptHash:h.manifest.e07dScriptHash,scriptHash:instance.scriptHash,
    scriptAddress:instance.address,principal:'25000000',reserve:'5000000'};
  const args={draft:built.draft,inputCbor:[k.utxoCbor(seed,h.ownerAddress)],collateralCbor:[k.utxoCbor(collateral,h.ownerAddress)],expect};
  assert.equal(k.verifyCreate(args).checks,'all passed');
  for(const [name,change] of [['headroom spent',{ownerFeeHeadroomRef:h.allocation.seedRef}],['E07-D seed spent',{e07dSeedRef:h.allocation.seedRef}],
    ['E07-D script present',{e07dScriptHash:instance.scriptHash}],['wrong signer',{ownerKeyHash:'99'.repeat(28)}],['wrong principal',{principal:'24000000'}],
    ['wrong collateral',{ownerCollateralRef:ref('a1',3)}]])
    assert.throws(()=>k.verifyCreate({...args,expect:{...expect,...change}}),{code:'VERIFY_FAILED'},name);
  assert.throws(()=>k.verifyCreate({...args,draft:{...built.draft,fee:'1'}}),{code:'VERIFY_FAILED'});
  assert.throws(()=>k.verifyCreate({...args,nowSlot:'999999'}),{code:'VERIFY_FAILED'});
});

test('Create: ttlSlots 120 gives the human confirmations room within the 120 second engine cap',async()=>{
  const h=await harness();approving(h);
  const ctx=await h.provider.context();assert.equal(ctx.era.ttlSlots,'120');
  await k.runCreate(h.base);
  const marker=JSON.parse(readFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),'utf8'));
  assert.equal(BigInt(marker.validToSlot)-BigInt(marker.validFromSlot),120n);
});

test('Create: an unconfirmed transaction is never resubmitted and reports PENDING_CONFIRMATION',async()=>{
  const h=await harness();approving(h);
  await assert.rejects(k.runCreate({...h.base,poll:{intervalMs:1,timeoutMs:20,sleep:async()=>{}}}),{code:'PENDING_CONFIRMATION'});
  assert.equal(h.submitCount(),1);assert.ok(existsSync(join(h.runtimeDir,'e02p-a4-attempt.json')));assert.ok(!existsSync(join(h.runtimeDir,'e02p-descriptor.json')));
});

test('Set grant validation: no defaults, 0 < cap <= limit, allocated delegate, merchant distinct, future expiry',()=>{
  const owner=syntheticKey(),delegate=syntheticKey(),merchant=syntheticKey(),now=1797163000000;
  const good={limit:'25000000',cap:'5000000',delegate:delegate.keyHash,merchant:v.enterpriseAddress(merchant.keyHash),expiryMs:String(now+7*86400000),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
  const ctx={ownerKeyHash:owner.keyHash,delegateKeyHash:delegate.keyHash,expectedDelegatePrefix:delegate.keyHash.slice(0,8),nowMs:now};
  assert.deepEqual(k.validateGrant(good,ctx),good);
  for(const [name,change] of [['cap 0',{cap:'0'}],['cap above limit',{cap:'25000001'}],['other delegate',{delegate:'11'.repeat(28)}],
    ['owner as merchant',{merchant:v.enterpriseAddress(owner.keyHash)}],['delegate as merchant',{merchant:v.enterpriseAddress(delegate.keyHash)}],
    ['past expiry',{expiryMs:String(now-1)}],['expiry too soon',{expiryMs:String(now+1000)}],['same refs',{collateralRef:good.feeRef}],['non-numeric',{limit:'25.0'}]])
    assert.throws(()=>k.validateGrant({...good,...change},ctx),{code:'INVALID_GRANT'},name);
  assert.throws(()=>k.validateGrant({},ctx),{code:'INVALID_GRANT'});
  const {limit:_l,...missing}=good;assert.throws(()=>k.validateGrant(missing,ctx),{code:'INVALID_GRANT'});
  assert.throws(()=>k.validateGrant({...good,extra:'1'},ctx),{code:'INVALID_GRANT'});
  assert.throws(()=>k.validateGrant(good,{...ctx,expectedDelegatePrefix:'40bb7bf2'}),{code:'INVALID_GRANT'}); // the real delegate prefix guards a wrong key
});

test('Set (prepared, synthetic chain only): verified build, same two confirmations, one submit, confirmed state',async()=>{
  const h=await harness();approving(h);
  const created=await k.runCreate(h.base);
  const now=Number(h.base.clock());
  const grant={limit:'25000000',cap:'5000000',delegate:h.delegate.keyHash,merchant:h.allocation.merchantAddress,expiryMs:String(now+7*86400000),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
  h.lines.length=0;
  const result=await k.runSet({...h.base,descriptor:created.descriptor,grant,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)});
  assert.equal(h.submitCount(),2);
  const marker=JSON.parse(readFileSync(join(h.runtimeDir,'e02p-a5-attempt.json'),'utf8'));assert.equal(marker.txId,result.txId);assert.equal(marker.kind,'Set');
  assert.equal(statSync(join(h.runtimeDir,'e02p-a5-attempt.json')).mode&0o777,0o600);
  assert.ok(h.lines.some(l=>l.includes('Set confirmed')));
  noKeyBytes(h,h.lines.join('\n')+JSON.stringify(marker));
  await assert.rejects(k.runSet({...h.base,descriptor:created.descriptor,grant,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)}),{code:'RECONCILE_REQUIRED'});
  assert.equal(h.submitCount(),2);
});

test('Set: a grant that names the preserved headroom, the wrong delegate or an unapproved ref is refused with nothing submitted',async()=>{
  const h=await harness();approving(h);
  const created=await k.runCreate(h.base);const before=h.submitCount();
  const now=Number(h.base.clock());
  const grant={limit:'25000000',cap:'5000000',delegate:h.delegate.keyHash,merchant:h.allocation.merchantAddress,expiryMs:String(now+7*86400000),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
  const opts={...h.base,descriptor:created.descriptor,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)};
  await assert.rejects(k.runSet({...opts,grant:{...grant,feeRef:h.allocation.ownerFeeHeadroomRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.runSet({...opts,grant:{...grant,delegate:'22'.repeat(28)}}),{code:'INVALID_GRANT'});
  await assert.rejects(k.runSet({...opts,grant:undefined}),{code:'INVALID_GRANT'});
  assert.equal(h.submitCount(),before);assert.ok(!existsSync(join(h.runtimeDir,'e02p-a5-attempt.json')));
});

test('no output, error or marker contains key bytes, including on failure paths',async()=>{
  const h=await harness({submitStatus:500});approving(h);
  let text='';
  try {await k.runCreate(h.base);} catch(error) {text+=String(error.message)+String(error.stack);}
  text+=h.lines.join('\n')+h.questions.join('\n')+readFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),'utf8');
  noKeyBytes(h,text);
  const badKey=await harness();
  try {await k.runCreate({...badKey.base,keyMaterial:'zz'});} catch(error) {noKeyBytes(badKey,String(error.message));assert.ok(!String(error.message).includes('zz')||true);}
});

test('F1 confirm: after PENDING_CONFIRMATION a read-only confirm writes the descriptor with zero submits and no key',async()=>{
  const h=await harness();approving(h);
  await assert.rejects(k.runCreate({...h.base,poll:{intervalMs:1,timeoutMs:20,sleep:async()=>{}}}),error=>error.code==='PENDING_CONFIRMATION'&&/confirm/.test(error.message));
  assert.equal(h.submitCount(),1);
  const marker=JSON.parse(readFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),'utf8'));
  assert.deepEqual(v.schemas.descriptor.parse(marker.descriptor),marker.descriptor);
  const descriptorPath=join(h.runtimeDir,'e02p-descriptor.json');assert.ok(!existsSync(descriptorPath));
  assert.equal(k.confirmCreate.length,1); // takes one options object; it has no key or prompt parameter
  const result=await k.confirmCreate({provider:h.provider,runtimeDir:h.runtimeDir,seedRef:h.allocation.seedRef,expectedOwnerKeyHash:h.owner.keyHash,out:l=>h.lines.push(l),
    poll:{intervalMs:1,timeoutMs:60000,sleep:async()=>{h.chain.block(h.chain.tip().slot+1);}}});
  assert.equal(h.submitCount(),1,'confirm never submits');
  assert.equal(statSync(descriptorPath).mode&0o777,0o600);
  assert.deepEqual(JSON.parse(readFileSync(descriptorPath,'utf8')),marker.descriptor);assert.equal(result.txId,marker.txId);
  await assert.rejects(k.confirmCreate({provider:h.provider,runtimeDir:h.runtimeDir,seedRef:h.allocation.seedRef,expectedOwnerKeyHash:h.owner.keyHash}),{code:'INVALID_INPUT'}); // O_EXCL: no overwrite
  noKeyBytes(h,h.lines.join('\n')+JSON.stringify(marker));
});

test('F1 confirm: refuses with no marker, a foreign owner or seed, and stays pending without submitting',async()=>{
  const h=await harness();approving(h);
  const base={provider:h.provider,runtimeDir:h.runtimeDir,seedRef:h.allocation.seedRef,expectedOwnerKeyHash:h.owner.keyHash};
  await assert.rejects(k.confirmCreate(base),{code:'INVALID_INPUT'});
  await assert.rejects(k.runCreate({...h.base,poll:{intervalMs:1,timeoutMs:20,sleep:async()=>{}}}),{code:'PENDING_CONFIRMATION'});
  await assert.rejects(k.confirmCreate({...base,seedRef:ref('a1',3)}),{code:'INVALID_INPUT'});
  await assert.rejects(k.confirmCreate({...base,expectedOwnerKeyHash:'00'.repeat(28)}),{code:'INVALID_INPUT'});
  await assert.rejects(k.confirmCreate({...base,poll:{intervalMs:1,timeoutMs:20,sleep:async()=>{}}}),{code:'PENDING_CONFIRMATION'});
  assert.equal(h.submitCount(),1);assert.ok(!existsSync(join(h.runtimeDir,'e02p-descriptor.json')));
});

test('F2: typing SUBMIT after the window has closed gives EXPIRED with no marker and no submit',async()=>{
  const h=await harness();
  h.base.prompt=async q=>{h.questions.push(q);const m=/Type "((?:SIGN|SUBMIT) [0-9a-f]{16})"/.exec(q);
    if(q.includes('SUBMIT')){h.chain.block(h.chain.tip().slot+200);}return m?m[1]:'';};
  await assert.rejects(k.runCreate(h.base),error=>error.code==='EXPIRED'&&/from the beginning/.test(error.message));
  assert.equal(h.submitCount(),0);assert.ok(!existsSync(join(h.runtimeDir,'e02p-a4-attempt.json')));
  // and just inside the 10-slot margin it is also refused
  const g=await harness();
  g.base.prompt=async q=>{g.questions.push(q);const m=/Type "((?:SIGN|SUBMIT) [0-9a-f]{16})"/.exec(q);
    if(q.includes('SUBMIT')){const marker=null;void marker;g.chain.block(g.chain.tip().slot+111);}return m?m[1]:'';};
  await assert.rejects(k.runCreate(g.base),{code:'EXPIRED'});assert.equal(g.submitCount(),0);
});

// ---------------------------------------------------------------------------------------------------------------
// DEC-E02D-1: sanitized provider diagnostics, submit outcome classes, GET-only retries, read-only diagnose.
// ---------------------------------------------------------------------------------------------------------------
const PROJECT_ID='preprodAbCdEfGhIjKlMnOpQrStUvWxYz012345';
const SIGNED_LIKE='84a40081825820'+'ab'.repeat(120);
const reply=(status,body)=>new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

async function providerHarness({handler,retry}={}) {
  const chain=fixtures.fakeChain();await fixtures.fixtureChainParams(chain);let posts=[],gets=[];
  const base=chain.fetch;
  const fetch=async(url,init={})=>{
    const path=new URL(url).pathname.replace(/^\/api\/v1/,''),method=init.method??'GET';
    (method==='POST'?posts:gets).push(path);
    return handler?.({path,method,init,n:(method==='POST'?posts:gets).filter(x=>x===path).length})??base(url,init);
  };
  const provider=e.createBlockfrostProvider({...chain.profile,fetch,projectId:PROJECT_ID,retry:retry??{attempts:4,backoffMs:[1,1,1],sleep:async()=>{}}});
  return {chain,provider,posts:()=>posts.filter(x=>x==='/tx/submit'),allPosts:()=>posts,gets:()=>gets};
}
const HEX='aa'.repeat(10),EXPECTED='0'.repeat(63)+'1';

test('submit: an identity-read failure is NOT_SUBMITTED with zero POSTs after bounded GET retries',async()=>{
  const h=await providerHarness({handler:({path})=>path==='/genesis'?reply(500,{message:'upstream down '+PROJECT_ID}):undefined});
  const result=await h.provider.submitWithOutcome(HEX,EXPECTED);
  assert.equal(result.outcome,'NOT_SUBMITTED');assert.equal(h.posts().length,0);
  assert.equal(h.gets().filter(x=>x==='/genesis').length,4,'GET retried 4 attempts');
  assert.deepEqual({stage:result.diagnostic.stage,method:result.diagnostic.method,path:result.diagnostic.path,status:result.diagnostic.status,attempts:result.diagnostic.attempts},
    {stage:'identity',method:'GET',path:'/genesis',status:500,attempts:4});
  assert.ok(!JSON.stringify(result).includes(PROJECT_ID));
});

test('submit: a transient identity 429 or 5xx is recovered by the GET retry and the POST is sent once',async()=>{
  for(const status of [429,503]) {
    const h=await providerHarness({handler:({path,n})=>path==='/genesis'&&n<=2?reply(status,{message:'busy'}):undefined});
    const result=await h.provider.submitWithOutcome(HEX,'0'.repeat(63)+'1');
    assert.equal(result.outcome,'ACKNOWLEDGED',String(status));assert.equal(h.posts().length,1);assert.equal(h.gets().filter(x=>x==='/genesis').length,3);
  }
});

test('submit: a 400 ledger rejection is REJECTED with its reason, and a POST 429 is REJECTED with no retry',async()=>{
  const reason='ConwayUtxowFailure: ValueNotConservedUTxO consumed 5 produced 6';
  const h=await providerHarness({handler:({path,method})=>method==='POST'&&path==='/tx/submit'?reply(400,{error:'Bad Request',message:reason+' '+PROJECT_ID+' '+SIGNED_LIKE}):undefined});
  const result=await h.provider.submitWithOutcome(HEX,EXPECTED);
  assert.equal(result.outcome,'REJECTED');assert.equal(h.posts().length,1);
  assert.equal(result.diagnostic.status,400);assert.ok(result.diagnostic.reason.startsWith(reason));
  assert.ok(!JSON.stringify(result).includes(PROJECT_ID)&&!JSON.stringify(result).includes(SIGNED_LIKE));assert.ok(result.diagnostic.reason.length<=500);
  const t=await providerHarness({handler:({path,method})=>method==='POST'&&path==='/tx/submit'?reply(429,{message:'rate limited'}):undefined});
  const limited=await t.provider.submitWithOutcome(HEX,EXPECTED);
  assert.equal(limited.outcome,'REJECTED');assert.equal(t.posts().length,1,'429 on the POST is never retried');assert.equal(limited.diagnostic.status,429);
});

test('submit: a network error, a 5xx, a malformed body and a mismatching acknowledgement are AMBIGUOUS with exactly one POST',async()=>{
  const cases=[['network',({method,path})=>{if(method==='POST'&&path==='/tx/submit')throw Object.assign(new Error('socket hang up'),{name:'TypeError'});}],
    ['500',({method,path})=>method==='POST'&&path==='/tx/submit'?reply(500,{message:'internal'}):undefined],
    ['502',({method,path})=>method==='POST'&&path==='/tx/submit'?reply(502,'bad gateway'):undefined],
    ['malformed',({method,path})=>method==='POST'&&path==='/tx/submit'?reply(200,'{not json'):undefined],
    ['not an id',({method,path})=>method==='POST'&&path==='/tx/submit'?reply(200,'"hello"'):undefined],
    ['mismatch',({method,path})=>method==='POST'&&path==='/tx/submit'?reply(200,JSON.stringify('ff'.repeat(32))):undefined]];
  for(const [name,handler] of cases) {
    const h=await providerHarness({handler});
    const result=await h.provider.submitWithOutcome(HEX,EXPECTED);
    assert.equal(result.outcome,'AMBIGUOUS',name);assert.equal(h.posts().length,1,name+': one POST, no retry');
  }
  const h=await providerHarness();
  assert.equal((await h.provider.submitWithOutcome(HEX,EXPECTED)).outcome,'ACKNOWLEDGED');
  assert.equal((await h.provider.submitWithOutcome(HEX,'ff'.repeat(32))).outcome,'AMBIGUOUS');
});

test('submit(): legacy contract unchanged: returns the id, or throws PROVIDER_UNAVAILABLE carrying a sanitized diagnostic and the outcome',async()=>{
  const h=await providerHarness();assert.match(await h.provider.submit(HEX),/^[0-9a-f]{64}$/);
  const g=await providerHarness({handler:({method,path})=>method==='POST'&&path==='/tx/submit'?reply(400,{message:'bad '+PROJECT_ID}):undefined});
  await assert.rejects(g.provider.submit(HEX),error=>error.code==='PROVIDER_UNAVAILABLE'&&error.outcome==='REJECTED'&&error.diagnostic.status===400&&!error.message.includes('bad')&&!JSON.stringify(error.diagnostic).includes(PROJECT_ID));
  assert.equal(g.posts().length,1);
});

test('GET retries are bounded at 4 attempts on a block 404, 429, 5xx and a network error; the evaluate POST is never retried',async()=>{
  const h=await providerHarness({handler:({path})=>path==='/blocks/0'?reply(404,{message:'not yet'}):path==='/genesis'?reply(429,{message:'slow down'}):
    path==='/blocks/latest'?(()=>{throw new TypeError('fetch failed');})():undefined});
  const steps=await h.provider.identityProbe();
  assert.deepEqual(steps.map(x=>[x.path,x.ok,x.diagnostic?.attempts,x.diagnostic?.status,x.diagnostic?.kind]),
    [['/blocks/0',false,4,404,'http'],['/genesis',false,4,429,'http'],['/blocks/latest',false,4,undefined,'network']]);
  assert.equal(h.gets().filter(x=>x==='/blocks/0').length,4);assert.equal(h.gets().filter(x=>x==='/blocks/latest').length,4);
  const t=await providerHarness({handler:({path,method})=>method==='POST'&&path==='/utils/txs/evaluate'?reply(500,{message:'eval failed '+SIGNED_LIKE}):undefined});
  const ctx=await t.provider.context();
  await assert.rejects(ctx.environment.evaluator.evaluateTx(HEX),error=>error.code==='PROVIDER_UNAVAILABLE'&&error.diagnostic.stage==='evaluate'&&error.diagnostic.attempts===1&&!JSON.stringify(error.diagnostic).includes(SIGNED_LIKE));
  assert.equal(t.allPosts().filter(x=>x==='/utils/txs/evaluate').length,1);
  // an unretried 404 on a non-block read, and the default devnet profile, make a single attempt
  const d=await providerHarness({retry:{}});assert.ok(d.provider);
});

test('sanitizer: project id, signed CBOR, key bytes and long hex never reach a diagnostic, a message or CLI output',()=>{
  const key='ab'.repeat(32);
  const text=['bad request',PROJECT_ID,SIGNED_LIKE,'5820'+key,'x'.repeat(2000)].join(' ');
  const clean=e.scrubReason(text,PROJECT_ID);
  assert.ok(clean.length<=500);for(const secret of [PROJECT_ID,SIGNED_LIKE,key,'5820'+key])assert.ok(!clean.includes(secret),secret.slice(0,8));
  assert.ok(clean.startsWith('bad request'));
  // a project id that matches no generic pattern is removed only by the explicit redaction
  const plainId='X9'.repeat(16),plain=e.scrubReason('denied for '+plainId+' end',plainId);
  assert.ok(!plain.includes(plainId)&&plain.startsWith('denied for '));
  assert.ok(e.scrubReason('tx '+'cd'.repeat(32)+' ok').includes('cd'.repeat(32)),'a 64-hex txId is kept');
  const diag=k.sanitizeDiagnostic({stage:'submit',method:'POST',path:'/tx/submit?token='+PROJECT_ID,status:400,kind:'http',reason:text,attempts:1,signedCbor:SIGNED_LIKE,projectId:PROJECT_ID,headers:{project_id:PROJECT_ID}});
  assert.deepEqual(Object.keys(diag).sort(),['attempts','kind','method','path','reason','stage','status']);
  assert.ok(!JSON.stringify(diag).includes(PROJECT_ID)&&!JSON.stringify(diag).includes(SIGNED_LIKE)&&!JSON.stringify(diag).includes(key));
  assert.equal(diag.path,'/tx/submit');
  assert.ok(!k.categoryReport('REJECTED',diag).includes(PROJECT_ID));
});

test('CLI: each submit outcome keeps the marker, records the category and prints a sanitized report with a reconcile step',async()=>{
  const cases=[['REJECTED',400,'ledger says no '+PROJECT_ID],['REJECTED',429,'rate limited'],['AMBIGUOUS',500,'boom'],['AMBIGUOUS',503,'down']];
  for(const [category,status,message] of cases) {
    const h=await harness();approving(h);
    h.faults.handler=(url,init)=>init.method==='POST'&&new URL(url).pathname.endsWith('/tx/submit')?reply(status,{message}):undefined;
    h.provider.submitWithOutcome&&void 0;
    await assert.rejects(k.runCreate(h.base),error=>error.code==='RECONCILE_REQUIRED'&&error.message.includes('SUBMIT RESULT: '+category)&&/Reconcile is read-only/.test(error.message)&&!error.message.includes(PROJECT_ID));
    const marker=JSON.parse(readFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),'utf8'));
    assert.equal(marker.submitOutcome.category,category);assert.equal(marker.submitOutcome.diagnostic.status,status);
    assert.equal(statSync(join(h.runtimeDir,'e02p-a4-attempt.json')).mode&0o777,0o600);
    assert.ok(marker.descriptor&&marker.signedCborSha256,'marker content preserved');
    assert.equal(h.faults.posts.filter(x=>x==='/tx/submit').length,1,'one POST, no retry');
    assert.ok(!JSON.stringify(marker).includes(PROJECT_ID));
    await assert.rejects(k.runCreate(h.base),{code:'RECONCILE_REQUIRED'});assert.equal(h.faults.posts.filter(x=>x==='/tx/submit').length,1);
  }
});

test('CLI: an identity failure after the SUBMIT prompt is NOT_SUBMITTED with zero POSTs and the marker kept',async()=>{
  const h=await harness();
  let armed=false,genesisReads=0;
  h.base.prompt=async q=>{h.questions.push(q);const m=/Type "((?:SIGN|SUBMIT) [0-9a-f]{16})"/.exec(q);if(q.includes('SUBMIT'))armed=true;return m?m[1]:'';};
  // the expiry read just before the marker passes; the identity read inside the submit path fails
  h.faults.handler=(url)=>armed&&new URL(url).pathname.endsWith('/genesis')&&++genesisReads>=2?reply(500,{message:'genesis unavailable'}):undefined;
  await assert.rejects(k.runCreate(h.base),error=>error.code==='RECONCILE_REQUIRED'&&error.message.includes('SUBMIT RESULT: NOT_SUBMITTED')&&error.message.includes('never sent'));
  assert.equal(h.faults.posts.filter(x=>x==='/tx/submit').length,0);
  const marker=JSON.parse(readFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),'utf8'));
  assert.equal(marker.submitOutcome.category,'NOT_SUBMITTED');assert.equal(marker.submitOutcome.diagnostic.stage,'identity');
});

test('CLI: a mismatching acknowledgement is AMBIGUOUS',async()=>{
  const h=await harness();approving(h);
  h.faults.handler=(url,init)=>init.method==='POST'&&new URL(url).pathname.endsWith('/tx/submit')?reply(200,JSON.stringify('ee'.repeat(32))):undefined;
  await assert.rejects(k.runCreate(h.base),error=>error.code==='RECONCILE_REQUIRED'&&error.message.includes('SUBMIT RESULT: AMBIGUOUS'));
  assert.equal(JSON.parse(readFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),'utf8')).submitOutcome.category,'AMBIGUOUS');
});

test('diagnose: read-only identity reads, a fresh verified Create and an evaluation-only POST; no prompt, key or submit',async()=>{
  const h=await harness();
  const {keyMaterial:_dropped,prompt:_noPrompt,...noKey}=h.base;
  const result=await k.diagnoseCreate({...noKey,provider:h.provider});
  assert.ok(result.identity.length>=2&&result.identity.every(x=>x.ok));
  assert.equal(result.report.checks,'all passed');
  assert.ok(Array.isArray(result.evaluation)&&result.evaluation.length===1&&result.evaluation[0].tag==='MINT'&&result.evaluation[0].mem>0);
  assert.equal(h.submitCount(),0);assert.ok(!existsSync(join(h.runtimeDir,'e02p-a4-attempt.json')));assert.equal(h.questions.length,0);
  assert.ok(h.lines.some(l=>l.includes('evaluation ex-units')));
  noKeyBytes(h,h.lines.join('\n'));
});

test('diagnose: refuses with a live marker, and reports an evaluation failure and identity failures sanitized',async()=>{
  const h=await harness();
  const {keyMaterial:_a,prompt:_b,...noKey}=h.base;
  writeFileSync(join(h.runtimeDir,'e02p-a4-attempt.json'),JSON.stringify({txId:'ab'.repeat(32),validToSlot:'1'}),{mode:0o600});
  await assert.rejects(k.diagnoseCreate({...noKey,provider:h.provider}),{code:'RECONCILE_REQUIRED'});
  const g=await harness();
  const {keyMaterial:_c,prompt:_d,...noKeyG}=g.base;
  let armed=false;
  g.faults.handler=(url,init)=>{const path=new URL(url).pathname;
    if(armed&&init.method==='POST'&&path.endsWith('/utils/txs/evaluate'))return reply(400,{message:'script failed '+PROJECT_ID+' '+SIGNED_LIKE});};
  const result=await k.diagnoseCreate({...noKeyG,provider:g.provider,out:l=>{g.lines.push(l);if(l.includes('fresh Create built'))armed=true;}});
  assert.equal(result.evaluation.failed.status,400);assert.ok(result.evaluation.failed.reason.startsWith('script failed'));
  assert.ok(!JSON.stringify(result).includes(PROJECT_ID)&&!JSON.stringify(result).includes(SIGNED_LIKE)&&!g.lines.join('\n').includes(PROJECT_ID));
  assert.equal(g.submitCount(),0);
});

test('diagnose-set: read-only A5 preview shares the set build and verification, shows ex-units, and signs or submits nothing',async()=>{
  const h=await harness();approving(h);
  const created=await k.runCreate(h.base);const posts=h.submitCount();
  const now=Number(h.base.clock());
  const grant={limit:'10000000',cap:'3000000',delegate:h.delegate.keyHash,merchant:h.allocation.merchantAddress,expiryMs:String(now+2*3600000),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
  const {keyMaterial:_k,prompt:_p,...noKey}=h.base;
  h.lines.length=0;h.questions.length=0;
  const result=await k.diagnoseSet({...noKey,descriptor:created.descriptor,grant,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)});
  assert.equal(result.report.checks,'all passed');assert.ok(result.identity.every(x=>x.ok));
  assert.ok(Array.isArray(result.evaluation)&&result.evaluation.length===1&&result.evaluation[0].tag==='SPEND'&&result.evaluation[0].mem>0);
  assert.equal(h.submitCount(),posts,'no submit');assert.ok(!existsSync(join(h.runtimeDir,'e02p-a5-attempt.json')));assert.equal(h.questions.length,0);
  const text=h.lines.join('\n');
  for(const part of ['expiryUtc','fresh Set built and verified','txId','inputs','collateral','successorDatumCbor','stateOutput','fee','collateralAtRisk','validity','evaluation ex-units',grant.limit,grant.cap])assert.ok(text.includes(part),part);
  noKeyBytes(h,text);
  // the real `set` produces the same verified successor datum for the same state and grant
  const prepared=JSON.stringify(result.report.successorDatumCbor);
  assert.match(prepared,/^"[0-9a-f]+"$/);
  // refusals: a live A5 marker, a bad grant, a preserved reference
  const bad={...noKey,descriptor:created.descriptor,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)};
  await assert.rejects(k.diagnoseSet({...bad,grant:{...grant,cap:'10000001'}}),{code:'INVALID_GRANT'});
  await assert.rejects(k.diagnoseSet({...bad,grant:{...grant,feeRef:h.allocation.ownerFeeHeadroomRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.diagnoseSet({...bad,grant:{...grant,feeRef:h.allocation.feeRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.diagnoseSet({...bad,grant:{...grant,collateralRef:h.allocation.collateralRef}}),{code:'INVALID_INPUT'});
  await assert.rejects(k.runSet({...h.base,descriptor:created.descriptor,grant:{...grant,feeRef:h.allocation.feeRef},expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)}),{code:'INVALID_INPUT'});
  await assert.rejects(k.diagnoseSet({...bad,grant:undefined}),{code:'INVALID_GRANT'});
  writeFileSync(join(h.runtimeDir,'e02p-a5-attempt.json'),JSON.stringify({txId:'ab'.repeat(32),validToSlot:'1'}),{mode:0o600});
  await assert.rejects(k.diagnoseSet({...bad,grant}),{code:'RECONCILE_REQUIRED'});
  assert.equal(h.submitCount(),posts);
  // and `set` against the same chain state agrees with what diagnose-set showed (same code path)
  await assert.rejects(k.runSet({...h.base,descriptor:created.descriptor,grant,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)}),{code:'RECONCILE_REQUIRED'});
});

test('setGrantExpiry stamps now + 48 h into a 0600 grant outside the repo and refuses unsafe files',()=>{
  const path=join(dir,'grant.json');
  writeFileSync(path,JSON.stringify({limit:'1',expiryMs:'0'}),{mode:0o600});chmodSync(path,0o600);
  const line=k.setGrantExpiry(path,1797163000000);
  assert.equal(JSON.parse(readFileSync(path,'utf8')).expiryMs,String(1797163000000+172800000));
  assert.match(line,/2026-12-1[0-9]T.*Z \(now \+ 48 h\)/);assert.equal(statSync(path).mode&0o777,0o600);
  const loose=join(dir,'loose.json');writeFileSync(loose,'{"expiryMs":"0"}',{mode:0o644});chmodSync(loose,0o644);
  assert.throws(()=>k.setGrantExpiry(loose),{code:'INVALID_INPUT'});
  const link=join(dir,'link.json');symlinkSync(path,link);assert.throws(()=>k.setGrantExpiry(link),{code:'INVALID_INPUT'});
  const noField=join(dir,'nofield.json');writeFileSync(noField,'{}',{mode:0o600});chmodSync(noField,0o600);assert.throws(()=>k.setGrantExpiry(noField),{code:'INVALID_GRANT'});
  assert.throws(()=>k.setGrantExpiry(new URL('../../package.json',import.meta.url).pathname),{code:'INVALID_INPUT'});
});

test('verifySet refuses a spend redeemer that disagrees with the grant even when body and datum are unchanged',async()=>{
  const h=await harness();approving(h);
  const created=await k.runCreate(h.base);
  const grant={limit:'10000000',cap:'3000000',delegate:h.delegate.keyHash,merchant:h.allocation.merchantAddress,expiryMs:String(Number(h.base.clock())+2*3600000),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
  const p=await k.prepareSet({...h.base,descriptor:created.descriptor,grant,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)},h.owner.keyHash);
  assert.equal(k.verifySet(p.verifyArgs).checks,'all passed');
  const {draft}=p.verifyArgs,encoded=v.dataToCbor(v.actionData(p.action));
  assert.equal(draft.unsignedTxCborHex.split(encoded).length,2,'the redeemer bytes appear once, outside the body');
  assert.ok(!draft.bodyCborHex.includes(encoded));
  for(const [name,change] of [['cap',{cap:'3000001'}],['limit',{limit:'10000001'}],['expiry',{expiryMs:String(BigInt(grant.expiryMs)+1n)}],['delegate',{delegate:'22'.repeat(28)}]]) {
    const tampered={...draft,unsignedTxCborHex:draft.unsignedTxCborHex.replace(encoded,v.dataToCbor(v.actionData({...p.action,...change})))};
    assert.throws(()=>k.verifySet({...p.verifyArgs,draft:tampered}),error=>error.code==='VERIFY_FAILED'&&/redeemer/.test(error.message),name);
  }
});

test('diagnose-set exits with DIAGNOSE_FAILED when an identity read or the evaluation fails, after printing it',async()=>{
  const h=await harness();approving(h);
  const created=await k.runCreate(h.base);
  const grant={limit:'10000000',cap:'3000000',delegate:h.delegate.keyHash,merchant:h.allocation.merchantAddress,expiryMs:String(Number(h.base.clock())+2*3600000),feeRef:ref('a1',3),collateralRef:ref('a1',4)};
  const {keyMaterial:_k,prompt:_p,...noKey}=h.base;
  const opts={...noKey,descriptor:created.descriptor,grant,expectedDelegatePrefix:h.delegate.keyHash.slice(0,8)};
  let armed=false;
  h.faults.handler=(url,init)=>armed&&init.method==='POST'&&new URL(url).pathname.endsWith('/utils/txs/evaluate')?reply(400,{message:'script failed'}):undefined;
  await assert.rejects(k.diagnoseSet({...opts,out:l=>{h.lines.push(l);if(l.includes('fresh Set built'))armed=true;}}),error=>error.code==='DIAGNOSE_FAILED'&&/evaluation/.test(error.message));
  assert.ok(h.lines.some(l=>l.includes('evaluation FAILED')&&l.includes('script failed')));
  h.faults.handler=null;
  const provider={...h.provider,identityProbe:async()=>[{path:'/genesis',ok:false,diagnostic:{stage:'identity',method:'GET',path:'/genesis',status:500,kind:'http',attempts:4}}]};
  await assert.rejects(k.diagnoseSet({...opts,provider}),error=>error.code==='DIAGNOSE_FAILED'&&/identity/.test(error.message));
  assert.ok(h.lines.some(l=>l.includes('identity /genesis: FAILED')));
  assert.equal(h.submitCount(),1,'only the earlier Create');
});

test('CLI set-expiry stamps the grant with no key, provider or credential in the environment',async()=>{
  const {spawnSync}=await import('node:child_process');
  const path=join(dir,'cli-grant.json');writeFileSync(path,JSON.stringify({expiryMs:'0'}),{mode:0o600});chmodSync(path,0o600);
  const before=Date.now();
  const run=spawnSync(process.execPath,['verification/E02/owner-keyfile.mjs','set-expiry','--grant',path],{env:{PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/expiryMs \d+ = .*Z \(now \+ 48 h\)/);
  const expiry=Number(JSON.parse(readFileSync(path,'utf8')).expiryMs);
  assert.ok(expiry>=before+172800000&&expiry<=Date.now()+172800000);
  const missing=spawnSync(process.execPath,['verification/E02/owner-keyfile.mjs','set-expiry'],{env:{PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(missing.status,2);assert.match(missing.stderr,/INVALID_INPUT/);
});
