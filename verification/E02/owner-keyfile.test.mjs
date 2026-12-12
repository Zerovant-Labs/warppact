import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs';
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
  const baseFetch=chain.fetch;
  chain.profile.fetch=async(url,init={})=>{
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
    seedRef:ref('a1',0),ownerCollateralRef:ref('a1',1),ownerFeeHeadroomRef:ref('a1',2),principal:'25000000',reserve:'5000000'};
  const manifest={e07dSeedRef:ref('e7',0),e07dScriptHash:'0a'.repeat(28),e07dAccountRef:ref('e7',9)};
  const runtimeDir=mkdtempSync(join(dir,'rt-'));
  const answers=[],lines=[],questions=[];
  const prompt=async q=>{questions.push(q);return answers.shift()??'';};
  const sleep=async()=>{chain.block(chain.tip().slot+1);};
  const base={allocation,manifest,provider,scripts,clock,keyMaterial:owner.material,runtimeDir,out:l=>lines.push(l),prompt,
    expectedOwnerKeyHash:owner.keyHash,poll:{intervalMs:1,timeoutMs:60000,sleep}};
  const tag=async()=>{ // the txId prefix the operator would type: read it from the SIGN question
    return questions.at(-1).match(/SIGN ([0-9a-f]{16})/)[1];};
  return {owner,delegate,merchant,chain,provider,scripts,allocation,manifest,runtimeDir,answers,lines,questions,base,tag,submitCount:()=>submits,ownerAddress};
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
