import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';

for (const args of [['node_modules/typescript/bin/tsc','-p','shared/v1'],['node_modules/typescript/bin/tsc','-p','off-chain/engine'],
  ['node_modules/esbuild/bin/esbuild','off-chain/engine/src/browser.ts','--bundle','--platform=browser','--format=esm','--outfile=off-chain/engine/dist/browser.bundle.js','--log-level=warning']]) {
  const result=spawnSync(process.execPath,args,{encoding:'utf8'});
  assert.equal(result.status,0,result.stdout+result.stderr);
}
const v=await import('../../shared/v1/dist/index.js');
const f=await import('../../shared/v1/dist/testing.js');
const e=await import('../../off-chain/engine/dist/index.js');
const fixtures=await import('./fixtures.mjs');
const descriptor={accountId:f.accountId,ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,
  scriptHash:'55'.repeat(28),blueprintHash:'bb'.repeat(32),creationTxId:'66'.repeat(32),genesisHash:'cc'.repeat(32)};

test('carried review: malformed provider output fields use PROVIDER_UNAVAILABLE',async()=>{
  const output={stateRef:f.stateRef,address:'addr_test1wp24242424242424242424242424242424242424242424gkrv2sl',
    values:[{unit:'lovelace',quantity:'105000000'},{unit:descriptor.scriptHash+'.5750',quantity:'1'}],
    datum:v.datumData(f.datum),depth:'2'};
  for(const change of [o=>o.stateRef='bad',o=>o.address='bad',o=>o.depth='01',
    o=>o.values[0].quantity='-1',o=>o.values[0].quantity='9223372036854775808',
    o=>o.values[0].unit='ADA',o=>o.datum={constructor:0,fields:[]}]) {
    const bad=structuredClone(output);change(bad);
    const provider={network:'preprod',genesisHash:descriptor.genesisHash,
      async health(){return {ready:true,genesisHash:this.genesisHash};},
      async snapshot(){return {point:f.account.point,canonical:true,outputs:[bad]};}};
    const wallet=e.createWalletEngine({provider,signer:null,descriptors:[descriptor],clock:()=>f.fixtureClock});
    await assert.rejects(wallet.read(f.accountId),{code:'PROVIDER_UNAVAILABLE'});
  }
});

test('account_lifecycle: all seven plans preserve fixed lifetime accounting',()=>{
  const context={ownerKeyHash:f.ownerKeyHash,signerKeyHash:f.ownerKeyHash,upperTimeMs:f.fixtureClock+30000n};
  const created=e.accountTransition(null,{kind:'Create',ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,principal:'100000000',reserve:'5000000'},context);
  assert.deepEqual(created.datum,f.initialDatum);assert.equal(created.lovelace,'105000000');assert.equal(created.mint,1);
  const funded=e.accountTransition(f.afterPay,{kind:'Fund',deltaPrincipal:'10000000',deltaReserve:'1000000'},context);
  assert.equal(funded.lovelace,'113000000');assert.equal(funded.datum.spent,'3000000');assert.equal(funded.datum.reserve,'6000000');
  const set=e.accountTransition(f.afterPay,{...f.actions.Set,limit:'20000000'},context);
  assert.equal(set.datum.ceiling,'20000000');assert.equal(set.datum.spent,'3000000');
  const pay=e.accountTransition(f.account,{kind:'Pay',amount:'3000000'},{...context,signerKeyHash:f.delegateKeyHash});
  assert.equal(pay.lovelace,'102000000');assert.equal(pay.datum.spent,'3000000');assert.equal(pay.payout.lovelace,'3000000');
  assert.equal(pay.payout.address,f.intent.payTo);assert.equal(pay.datum.reserve,'5000000');
  const revoke=e.accountTransition(f.afterPay,{kind:'Revoke'},context);
  assert.equal(revoke.datum.enabled,false);assert.equal(revoke.datum.spent,'3000000');assert.equal(revoke.datum.ceiling,'25000000');
  const withdraw=e.accountTransition(f.afterPay,{kind:'Withdraw',amount:'1000000'},context);
  assert.equal(withdraw.lovelace,'101000000');assert.equal(withdraw.payout.lovelace,'1000000');
  const close=e.accountTransition(f.afterPay,{kind:'Close'},context);
  assert.equal(close.datum,null);assert.equal(close.mint,-1);assert.equal(close.payout.lovelace,'102000000');
  assert.equal(close.payout.address,v.enterpriseAddress(f.ownerKeyHash));
});

test('plans reject self-grants, enlarged/reset budgets, invalid authority and overflow',()=>{
  const c={ownerKeyHash:f.ownerKeyHash,signerKeyHash:f.ownerKeyHash,upperTimeMs:f.fixtureClock+30000n};
  for(const action of [{...f.actions.Set,limit:'26000000'}, {...f.actions.Set,limit:'2000000',cap:'1000000'},
    {...f.actions.Set,delegate:f.ownerKeyHash}, {...f.actions.Set,merchant:v.enterpriseAddress(f.ownerKeyHash)},
    {...f.actions.Set,expiryMs:c.upperTimeMs.toString()}, {kind:'Withdraw',amount:'97000001'}]) {
    assert.throws(()=>e.accountTransition(f.afterPay,action,c),{code:'POLICY_DENIED'});
  }
  assert.throws(()=>e.accountTransition(f.account,{kind:'Revoke'},{...c,signerKeyHash:f.delegateKeyHash}),{code:'SIGN_DENIED'});
  assert.throws(()=>e.accountTransition(f.account,{kind:'Pay',amount:'3000000'},c),{code:'SIGN_DENIED'});
  assert.throws(()=>e.accountTransition({...f.account,seq:'9223372036854775807'},{kind:'Revoke'},c),{code:'INVALID_INPUT'});
});

test('slot validity uses the injected era and an upper time strictly below expiry',()=>{
  const era={zeroTimeMs:(f.fixtureClock-100000n).toString(),zeroSlot:'0',slotLengthMs:'1000',ttlSlots:'30'};
  const interval=e.validityWindow(era,f.account.point,f.fixtureClock,f.fixtureClock+15000n);
  assert.deepEqual(interval,{from:'100',until:'114',upperTimeMs:(f.fixtureClock+14000n).toString()});
  assert.throws(()=>e.validityWindow(era,f.account.point,f.fixtureClock,f.fixtureClock+1000n),{code:'STALE_STATE'});
  assert.throws(()=>e.validityWindow({...era,slotLengthMs:'0'},f.account.point,f.fixtureClock,null),{code:'INVALID_INPUT'});
});

test('Pay rejects cap, lifetime, principal, revocation and exact expiry boundaries; regrant preserves history',()=>{
  const c={ownerKeyHash:f.ownerKeyHash,signerKeyHash:f.delegateKeyHash,upperTimeMs:f.fixtureClock+30000n};
  for(const [account,amount,upper] of [[f.account,'5000001',c.upperTimeMs],
    [{...f.afterPay,spendable:'1000000',policy:{...f.afterPay.policy,ceiling:'4000000',cap:'4000000'}},'1000001',c.upperTimeMs],
    [{...f.account,principal:'1',spendable:'1'},'2',c.upperTimeMs],
    [{...f.account,spendable:'0',policy:{...f.account.policy,enabled:false,delegateKeyHash:null,payTo:null,cap:'0',expiryMs:'0'}},'1',c.upperTimeMs],
    [f.account,'1',BigInt(f.account.policy.expiryMs)]]) {
    const signer=account.policy.delegateKeyHash??f.delegateKeyHash;
    assert.throws(()=>e.accountTransition(account,{kind:'Pay',amount},{...c,signerKeyHash:signer,upperTimeMs:upper}),
      {code:account.policy.delegateKeyHash===null?'SIGN_DENIED':'POLICY_DENIED'});
  }
  const revoked=e.accountTransition(f.afterPay,{kind:'Revoke'},{...c,signerKeyHash:f.ownerKeyHash});
  const account={...f.afterPay,seq:revoked.datum.seq,policy:{...f.afterPay.policy,enabled:false,delegateKeyHash:null,payTo:null,cap:'0',expiryMs:'0'},spendable:'0'};
  const regrant=e.accountTransition(account,{...f.actions.Set,limit:'20000000'},{...c,signerKeyHash:f.ownerKeyHash});
  assert.equal(regrant.datum.spent,'3000000');assert.equal(regrant.datum.ceiling,'20000000');
});

test('concurrent pairing consumes the operator code once',async()=>{
  const origin='http://127.0.0.1:8522',code='ab'.repeat(32);
  const handler=e.createOwnerHandler({origin,operatorCode:code,ownerKeyHash:f.ownerKeyHash,owner:f.createOwnerFixture('fixture'),descriptors:[],clock:()=>f.fixtureClock});
  const pair=()=>handler(new Request(origin+'/owner/v1/session',{method:'POST',headers:{host:'127.0.0.1:8522',origin,'content-type':'application/json'},body:JSON.stringify({code})}));
  assert.deepEqual((await Promise.all([pair(),pair()])).map(r=>r.status).sort(),[200,401]);
});

test('offline_gateway_recovery: owner handler authenticates independently and builds canonical Close',async()=>{
  const origin='http://127.0.0.1:8522',code='ab'.repeat(32);
  const handler=e.createOwnerHandler({origin,operatorCode:code,ownerKeyHash:f.ownerKeyHash,owner:f.createOwnerFixture('fixture'),descriptors:[descriptor],clock:()=>f.fixtureClock});
  const request=(path,method='GET',body,cookie)=>new Request(origin+path,{method,headers:{host:'127.0.0.1:8522',origin,
    ...(body?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal((await handler(request('/owner/v1/accounts'))).status,401);
  assert.equal((await handler(request('/owner/v1/session','POST',{code:'wrong'}))).status,401);
  const session=await handler(request('/owner/v1/session','POST',{code}));
  assert.equal(session.status,200);
  assert.match(session.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
  const cookie=session.headers.get('set-cookie').split(';')[0];
  const accounts=await handler(request('/owner/v1/accounts','GET',null,cookie));
  assert.deepEqual(await accounts.json(),[descriptor]);
  const input={descriptor,ownerAction:{kind:'Close'},walletUtxos:['80'],changeAddress:v.enterpriseAddress(f.ownerKeyHash),collateralUtxos:['80']};
  const result=await handler(request('/owner/v1/build','POST',input,cookie));
  assert.equal(result.status,200);assert.equal((await result.json()).summary.action,'Close');
  const foreign=request('/owner/v1/build','POST',input,cookie);foreign.headers.set('origin','https://foreign.invalid');
  assert.equal((await handler(foreign)).status,403);
  const unknown={...descriptor,ownerKeyHash:'99'.repeat(28)};
  assert.equal((await handler(request('/owner/v1/build','POST',{...input,descriptor:unknown},cookie))).status,403);
});

test('owner boundary rejects expired sessions and redacts unavailable providers',async()=>{
  const origin='http://127.0.0.1:8522',code='ab'.repeat(32);let now=f.fixtureClock;
  const owner={...f.createOwnerFixture('fixture'),async read(){throw new Error('secret-provider-sentinel');}};
  const handler=e.createOwnerHandler({origin,operatorCode:code,ownerKeyHash:f.ownerKeyHash,owner,descriptors:[descriptor],clock:()=>now});
  const pair=()=>new Request(origin+'/owner/v1/session',{method:'POST',headers:{host:'127.0.0.1:8522',origin,'content-type':'application/json'},body:JSON.stringify({code})});
  const session=await handler(pair());const cookie=session.headers.get('set-cookie').split(';')[0];
  const read=()=>new Request(origin+'/owner/v1/accounts/'+encodeURIComponent(f.accountId),{headers:{host:'127.0.0.1:8522',cookie}});
  const unavailable=await handler(read());assert.equal(unavailable.status,503);
  const text=await unavailable.text();assert.match(text,/PROVIDER_UNAVAILABLE/);assert.doesNotMatch(text,/sentinel/);
  now+=600000n;assert.equal((await handler(read())).status,401);
  const foreign=pair();foreign.headers.set('host','foreign.invalid');assert.equal((await handler(foreign)).status,403);
});

test('owner pairing is one-time and cannot register an unapproved descriptor or creation owner',async()=>{
  const origin='http://127.0.0.1:8522',code='ab'.repeat(32);let discovered=0;
  const handler=e.createOwnerHandler({origin,operatorCode:code,ownerKeyHash:f.ownerKeyHash,owner:f.createOwnerFixture('fixture'),
    descriptors:[descriptor],clock:()=>f.fixtureClock,async discover(){discovered++;return f.account;}});
  const post=(path,input,cookie)=>new Request(origin+path,{method:'POST',headers:{host:'127.0.0.1:8522',origin,
    'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(input)});
  const session=await handler(post('/owner/v1/session',{code}));assert.equal(session.status,200);
  const cookie=session.headers.get('set-cookie').split(';')[0];
  assert.equal((await handler(post('/owner/v1/session',{code}))).status,401);
  assert.equal((await handler(post('/owner/v1/descriptors',{...descriptor,seedRef:'ee'.repeat(32)+'#0'},cookie))).status,403);
  assert.equal(discovered,0);
  const create={descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:f.delegateKeyHash,seedRef:f.seedRef,principal:'1',reserve:'5000000'},
    walletUtxos:['80'],changeAddress:v.enterpriseAddress(f.delegateKeyHash),collateralUtxos:['80']};
  assert.equal((await handler(post('/owner/v1/build',create,cookie))).status,403);
});

test('descriptor derivation matches canonical Aiken application and rejects changed identity',async()=>{
  const blueprint=fixtures.fixtureBlueprint(),hash=await v.sha256(blueprint);
  const source=await e.createScriptSource({blueprint,blueprintHash:hash,network:'preprod',genesisHash:descriptor.genesisHash});
  const instance=await source.derive(f.ownerKeyHash,f.seedRef);
  assert.match(instance.scriptHash,/^[0-9a-f]{56}$/);
  assert.equal(Buffer.from(v.addressBytes(instance.address).slice(1)).toString('hex'),instance.scriptHash);
  const other=await source.derive(f.ownerKeyHash,'44'.repeat(32)+'#1');
  assert.notEqual(other.scriptHash,instance.scriptHash);
  const imported={accountId:'preprod:'+instance.scriptHash+'.5750',ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,
    scriptHash:instance.scriptHash,blueprintHash:hash,creationTxId:'66'.repeat(32),genesisHash:descriptor.genesisHash};
  assert.equal((await source.verify(imported)).scriptHash,instance.scriptHash);
  await assert.rejects(source.verify({...imported,seedRef:'44'.repeat(32)+'#1'}),{code:'INVALID_INPUT'});
  await assert.rejects(e.createScriptSource({blueprint,blueprintHash:'00'.repeat(32),network:'preprod',genesisHash:descriptor.genesisHash}),{code:'INVALID_INPUT'});
});

test('G1 conformance: published instances and golden vectors are reproduced without regeneration',async()=>{
  const blueprint=fixtures.fixtureBlueprint(),vectors=fixtures.g1Vectors();
  assert.equal(await v.sha256(blueprint),fixtures.G1.sha256);
  const source=await e.createScriptSource({blueprint,blueprintHash:fixtures.G1.sha256,network:'preprod',genesisHash:descriptor.genesisHash});
  assert.equal(vectors.instances.length,2);
  for (const inst of vectors.instances) {
    assert.deepEqual(v.parameterData(inst.ownerKeyHash,inst.seedRef).map(v.dataToCbor),inst.parametersCbor,inst.name);
    const derived=await source.derive(inst.ownerKeyHash,inst.seedRef);
    assert.equal(derived.scriptHash,inst.scriptHash,inst.name);
    assert.equal(inst.markerPolicyId,inst.scriptHash);assert.equal(inst.markerAssetNameHex,'5750');
    assert.equal(Buffer.from(v.addressBytes(derived.address)).toString('hex'),inst.testnetEnterpriseAddressHex,inst.name);
    assert.equal('preprod:'+derived.scriptHash+'.5750',inst.accountId);
    const published={accountId:inst.accountId,ownerKeyHash:inst.ownerKeyHash,seedRef:inst.seedRef,scriptHash:inst.scriptHash,
      blueprintHash:fixtures.G1.sha256,creationTxId:'66'.repeat(32),genesisHash:descriptor.genesisHash};
    assert.equal((await source.verify(published)).scriptHash,inst.scriptHash);
  }
  // The golden datum and action vectors round-trip byte for byte through the V1 codecs.
  for (const [name,item] of Object.entries(vectors.vectors.datum)) if (item.cbor) {
    const datum=e.decodeDatum(item.data);
    assert.equal(v.dataToCbor(v.datumData(datum)),item.cbor,'datum '+name);
    assert.deepEqual(v.datumData(datum),item.data,'datum '+name);
  }
  const merchant=v.enterpriseAddress('33'.repeat(28)),actions={Fund:{kind:'Fund',deltaPrincipal:'10000000',deltaReserve:'0'},
    Set:{kind:'Set',limit:'25000000',delegate:'22'.repeat(28),cap:'5000000',merchant,expiryMs:'1797163200000'},
    Pay:{kind:'Pay',amount:'3000000'},Revoke:{kind:'Revoke'},Withdraw:{kind:'Withdraw',amount:'1000000'},Close:{kind:'Close'}};
  assert.deepEqual(Object.keys(vectors.vectors.spend),Object.keys(actions));
  for (const [name,item] of Object.entries(vectors.vectors.spend)) assert.equal(v.dataToCbor(v.actionData(actions[name])),item.cbor,'spend '+name);
  for (const [name,item] of Object.entries(vectors.vectors.mint)) assert.equal(v.dataToCbor(v.mintData(name)),item.cbor,'mint '+name);
  // Identity stays on the pinned Aiken path: no engine module applies parameters through Mesh.
  for (const file of readdirSync('off-chain/engine/dist').filter(n=>n.endsWith('.js')))
    assert.doesNotMatch(readFileSync('off-chain/engine/dist/'+file,'utf8'),/applyParamsToScript/,file);
});

test('real unsigned CBOR: Create, administrative transitions and Close use external costs',async()=>{
  const base=await fixtures.fixtureBuildInputs(e,v,f),m=await fixtures.fixtureMesh();
  const created=await e.buildUnsigned({...base,account:null,state:null,action:{kind:'Create',ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,principal:'100000000',reserve:'5000000'}});
  assert.equal(created.summary.action,'Create');assert.equal(created.summary.parameters.seedRef,f.seedRef);
  assert.equal(created.draft.inputRef,f.seedRef);assert.match(created.draft.bodyCborHex,/^[0-9a-f]+$/);
  for(const action of [f.actions.Fund,f.actions.Set,f.actions.Revoke,f.actions.Withdraw,f.actions.Close]) {
    const built=await e.buildUnsigned({...base,action});
    assert.equal(built.summary.action,action.kind);assert.equal(built.draft.inputRef,f.stateRef);
    assert.ok(BigInt(built.draft.fee)<=2000000n);assert.ok(BigInt(built.draft.collateralAtRisk)<=5000000n);
    const decoded=await new m.TxBuilder({network:base.environment.network}).fromCbor(built.draft.unsignedTxCborHex,{knownUtxos:[base.state,...base.feeInputs,base.collateralInput]});
    const principalOutput=decoded.outputs.find(output=>output.address===base.instance.address);
    if(action.kind==='Close') {assert.equal(principalOutput,undefined);assert.equal(decoded.outputs[0].value.lovelace,105000000n);}
    else {assert.equal(principalOutput.value.lovelace,action.kind==='Fund'?115000000n:action.kind==='Withdraw'?104000000n:105000000n);}
    assert.ok(!decoded.inputs.some(input=>input.txHash===base.collateralInput.txHash));
  }
});

test('cost_separation: Pay preserves reserve and rejects under-minimum outputs and excess costs',async()=>{
  const base=await fixtures.fixtureBuildInputs(e,v,f);
  const payer=v.enterpriseAddress(f.delegateKeyHash);
  const pay={...base,signerKeyHash:f.delegateKeyHash,changeAddress:payer,
    feeInputs:[{txHash:'bb'.repeat(32),outputIndex:0,address:payer,value:{lovelace:5000000n}}],
    collateralInput:{...base.collateralInput,address:payer},action:{kind:'Pay',amount:'3000000'}};
  const built=await e.buildUnsigned(pay);assert.equal(built.summary.outputs[0].lovelace,'102000000');
  assert.equal(built.summary.outputs[1].lovelace,'3000000');assert.equal(built.summary.outputs[1].address,f.intent.payTo);
  await assert.rejects(e.buildUnsigned({...pay,action:{kind:'Pay',amount:'1'}}),{code:'MIN_OUTPUT'});
  await assert.rejects(e.buildUnsigned({...pay,environment:{...base.environment,params:{...base.environment.params,minFeeB:2000001}}}),{code:'COST_LIMIT'});
  await assert.rejects(e.buildUnsigned({...pay,feeInputs:[{...pay.feeInputs[0],value:{lovelace:5000001n}}]}),{code:'COST_LIMIT'});
  await assert.rejects(e.buildUnsigned({...pay,environment:{...base.environment,evaluator:null}}),{code:'PROVIDER_UNAVAILABLE'});
  await assert.rejects(e.buildUnsigned({...pay,state:{...base.state,value:{...base.state.value,lovelace:104999999n}}}),{code:'INVALID_INPUT'});
  await assert.rejects(e.buildUnsigned({...pay,collateralInput:pay.feeInputs[0]}),{code:'INVALID_INPUT'});
  await assert.rejects(e.buildUnsigned({...pay,feeInputs:[{...pay.feeInputs[0],address:v.enterpriseAddress(f.ownerKeyHash)}]}),{code:'INVALID_INPUT'});
  await assert.rejects(e.buildUnsigned({...pay,validity:{...pay.validity,until:pay.validity.from}}),{code:'INVALID_INPUT'});
  await assert.rejects(e.buildUnsigned({...base,action:{kind:'Create',ownerKeyHash:f.ownerKeyHash,seedRef:'ee'.repeat(32)+'#0',principal:'100000000',reserve:'5000000'},account:null,state:null}),{code:'INVALID_INPUT'});
});

test('fresh owner runtime discovers descriptors without gateway state and refuses stale wallet inputs',async()=>{
  const base=await fixtures.fixtureBuildInputs(e,v,f),m=await fixtures.fixtureMesh(),c=await import('@meshsdk/core-cst');
  const source=await e.createScriptSource({blueprint:fixtures.fixtureBlueprint(),blueprintHash:base.instance.blueprintHash,network:'devnet',genesisHash:'cc'.repeat(32)});
  const imported={accountId:base.account.accountId,ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,scriptHash:base.instance.scriptHash,
    blueprintHash:base.instance.blueprintHash,creationTxId:'66'.repeat(32),genesisHash:'cc'.repeat(32)};
  let unspent=true,created=true,now=f.fixtureClock;
  const provider={network:'devnet',genesisHash:imported.genesisHash,
    async health(){return {ready:true,genesisHash:this.genesisHash};},
    async verifyCreation(){return created;},
    async context(){return {environment:base.environment,era:{zeroTimeMs:(f.fixtureClock-100000n).toString(),zeroSlot:'0',slotLengthMs:'1000',ttlSlots:'30'},point:f.account.point};},
    async resolve(refs){return unspent?[base.state,...base.feeInputs,base.collateralInput].filter(u=>refs.includes(u.txHash+'#'+u.outputIndex)):[];},
    async snapshot(){return {point:f.account.point,canonical:true,outputs:[{stateRef:f.stateRef,address:base.instance.address,
      values:[{unit:'lovelace',quantity:'105000000'},{unit:base.instance.scriptHash+'.5750',quantity:'1'}],datum:v.datumData(f.datum),depth:'2'}]};}};
  const runtime=e.createEngineRuntime({ownerKeyHash:f.ownerKeyHash,provider,scripts:source,clock:()=>now,descriptors:[imported],signer:null,delegateFunds:null});
  assert.equal((await runtime.discover(imported)).confidence,'confirmed');
  const asCbor=u=>c.toTxUnspentOutput(m.toMeshUtxo(u)).toCbor();
  const request={descriptor:imported,ownerAction:{kind:'Close'},walletUtxos:base.feeInputs.map(asCbor),changeAddress:base.changeAddress,collateralUtxos:[asCbor(base.collateralInput)]};
  const built=await runtime.owner.build(request);assert.equal(built.summary.action,'Close');
  const changed=structuredClone(built.draft);changed.fee='1';await assert.rejects(runtime.owner.assemble(changed,'a0'),{code:'INVALID_INPUT'});
  await assert.rejects(runtime.descriptorForDraft(built.draft),{code:'SCOPE_DENIED'});
  await assert.rejects(runtime.owner.build({...request,walletUtxos:request.collateralUtxos}),{code:'COST_LIMIT'});
  await assert.rejects(runtime.owner.build({...request,descriptor:null,ownerAction:{kind:'Create',ownerKeyHash:f.ownerKeyHash,seedRef:'ee'.repeat(32)+'#0',principal:'1',reserve:'5000000'}}),{code:'INVALID_INPUT'});
  unspent=false;await assert.rejects(runtime.owner.build(request),{code:'STALE_STATE'});unspent=true;
  created=false;await assert.rejects(runtime.discover(imported),{code:'NOT_CONFIRMED'});
});

test('observe gives E04 evidence: view slot when unseen, confirmation depth for inclusion, conflict and expiry',async()=>{
  const {createBlockfrostProvider}=await import('../../off-chain/engine/dist/blockfrost.js');
  const chain=fixtures.fakeChain(),provider=createBlockfrostProvider({...chain.profile,fetch:chain.fetch});
  const address=v.enterpriseAddress('55'.repeat(28)),ada=q=>[{unit:'lovelace',quantity:q}];
  const T='7a'.repeat(32),S='aa'.repeat(32),stateRef=S+'#0';
  chain.block(10);chain.addTx({hash:S,outputs:[{address,amount:ada('105000000')}]});chain.block(20);
  const seen=async(ref=stateRef,validTo=null,tx=T)=>{const o=await provider.observe(tx,ref,validTo);return [o.kind,o.depth,o.point.slot];};
  assert.deepEqual(await seen(stateRef,'40'),['unseen','0','20']);
  chain.mempool.add(T);assert.deepEqual(await seen(stateRef,'40'),['inMempool','0','20']);chain.mempool.delete(T);
  assert.deepEqual(await seen(stateRef,'15'),['expiredUnspent','1','20']);
  chain.block(25);assert.deepEqual(await seen(stateRef,'15'),['expiredUnspent','2','25']);
  assert.deepEqual(await seen(stateRef,'26'),['unseen','0','25']);
  assert.deepEqual(await seen(stateRef,null),['unseen','0','25'],'expiry is never inferred without the attempt validity');
  chain.block(30);chain.addTx({hash:'cf'.repeat(32),inputs:[{ref:stateRef}],outputs:[{address,amount:ada('1000000')}]});
  assert.deepEqual(await seen(stateRef,'15'),['conflicting','1','30']);
  chain.block(31);assert.deepEqual(await seen(stateRef,'15'),['conflicting','2','31']);
  const S2='ab'.repeat(32);chain.addTx({hash:S2,outputs:[{address,amount:ada('5000000')}]});chain.block(40);
  chain.addTx({hash:T,inputs:[{ref:S2+'#0'}],outputs:[{address:v.enterpriseAddress('33'.repeat(28)),amount:ada('3000000')}]});
  const once=await provider.observe(T,S2+'#0','99');assert.deepEqual([once.kind,once.depth,once.success],['included','1',true]);
  chain.block(41);const twice=await provider.observe(T,S2+'#0','99');
  assert.deepEqual([twice.kind,twice.depth,twice.outputs[0].lovelace],['included','2','3000000']);
  assert.deepEqual(await seen('bd'.repeat(32)+'#0','15','7c'.repeat(32)),['unknown','0','41']);
  const S3='ac'.repeat(32);chain.addTx({hash:S3,outputs:[{address,amount:ada('5000000')}]});chain.txs.get(S3).outputs[0].consumed_by_tx='7b'.repeat(32);
  assert.deepEqual(await seen(S3+'#0','15','7b'.repeat(32)),['unknown','0','41'],'own spend not yet visible is not evidence');
});

test('runtime observe passes only authorized validity, checks the input and rejects inconsistent evidence',async()=>{
  const calls=[];let reply={kind:'unseen',point:f.account.point,depth:'0',success:null,outputs:[]};
  const provider={network:'devnet',genesisHash:'cc'.repeat(32),async health(){return {ready:true,genesisHash:'cc'.repeat(32)};},
    async observe(txId,stateRef,validTo){calls.push(validTo);return structuredClone(reply);}};
  const runtime=e.createEngineRuntime({ownerKeyHash:f.ownerKeyHash,provider,scripts:{},clock:()=>f.fixtureClock,descriptors:[],signer:null,delegateFunds:null});
  assert.equal((await runtime.wallet.observe('7a'.repeat(32),f.stateRef)).kind,'unseen');assert.deepEqual(calls,[null]);
  reply={...reply,depth:'1'};await assert.rejects(runtime.wallet.observe('7a'.repeat(32),f.stateRef),{code:'PROVIDER_UNAVAILABLE'});
  reply={kind:'conflicting',point:f.account.point,depth:'0',success:null,outputs:[]};
  await assert.rejects(runtime.wallet.observe('7a'.repeat(32),f.stateRef),{code:'PROVIDER_UNAVAILABLE'});
  await assert.rejects(runtime.wallet.observe('bad',f.stateRef),{code:'INVALID_INPUT'});
});

test('offline_gateway_recovery: fresh standalone service discovers, builds Close and accepts only the owner witness',async()=>{
  for (const file of ['recovery','owner','owner-server','blockfrost','descriptor','mesh']) {
    assert.doesNotMatch((await import('node:fs')).readFileSync(`off-chain/engine/dist/${file}.js`,'utf8'),/gateway|signer\.js|@warppact\/(sdk|commerce|mcp)/);
  }
  const m=await fixtures.fixtureMesh(),c=await import('@meshsdk/core-cst'),core=c;
  const key=await fixtures.fixtureOwnerKey(),owner=key.keyHash,ownerAddress=v.enterpriseAddress(owner);
  const blueprint=fixtures.fixtureBlueprint(),blueprintHash=await v.sha256(blueprint);
  const chain=fixtures.fakeChain(),ada=q=>[{unit:'lovelace',quantity:q}];
  const scripts=await e.createScriptSource({blueprint,blueprintHash,network:'devnet',genesisHash:chain.profile.genesisHash});
  const instance=await scripts.derive(owner,f.seedRef),marker=instance.scriptHash+'5750';
  const p=m.DEFAULT_PROTOCOL_PARAMETERS;
  chain.setParams({coins_per_utxo_size:String(p.coinsPerUtxoSize),collateral_percent:p.collateralPercent,decentralisation_param:0,key_deposit:String(p.keyDeposit),
    pool_deposit:String(p.poolDeposit),min_pool_cost:p.minPoolCost,min_fee_a:p.minFeeA,min_fee_b:p.minFeeB,max_block_size:p.maxBlockSize,max_block_header_size:p.maxBlockHeaderSize,
    max_tx_size:p.maxTxSize,max_collateral_inputs:p.maxCollateralInputs,max_val_size:String(p.maxValSize),price_mem:p.priceMem,price_step:p.priceStep,max_tx_ex_mem:p.maxTxExMem,
    max_tx_ex_steps:p.maxTxExSteps,max_block_ex_mem:p.maxBlockExMem,max_block_ex_steps:p.maxBlockExSteps,min_fee_ref_script_cost_per_byte:p.minFeeRefScriptCostPerByte,
    cost_models_raw:{PlutusV1:m.DEFAULT_V1_COST_MODEL_LIST,PlutusV2:m.DEFAULT_V2_COST_MODEL_LIST,PlutusV3:m.DEFAULT_V3_COST_MODEL_LIST}});
  chain.setEvaluate(body=>({result:{EvaluationResult:Object.fromEntries((core.transactionPrototypeFromHex(String(body)).witness_set.redeemers??[])
    .map(r=>[r.tag.type.toLowerCase()+':'+Number(r.index),{memory:100000,steps:100000000}]))}}));
  chain.block(5);
  chain.addTx({hash:'66'.repeat(32),mint:1,inputs:[{ref:f.seedRef,address:ownerAddress,amount:ada('110000000')}],
    outputs:[{address:instance.address,amount:[...ada('105000000'),{unit:marker,quantity:'1'}],inline_datum:v.dataToCbor(v.datumData(f.initialDatum))}]});
  chain.addTx({hash:'f0'.repeat(32),outputs:[{address:ownerAddress,amount:ada('200000000')},{address:ownerAddress,amount:ada('5000000')},
    {address:ownerAddress,amount:[...ada('2000000'),{unit:'77'.repeat(28)+'01',quantity:'9'}]}]});
  chain.block(6);chain.block(7);
  const clock=()=>BigInt(chain.profile.genesis.systemStartMs)+BigInt(chain.tip().slot)*1000n;
  const descriptor={accountId:'devnet:'+instance.scriptHash+'.5750',ownerKeyHash:owner,seedRef:f.seedRef,scriptHash:instance.scriptHash,
    blueprintHash,creationTxId:'66'.repeat(32),genesisHash:chain.profile.genesisHash};
  let down=false;const fetch=(url,init)=>down?Promise.reject(new Error('provider-secret-sentinel')):chain.fetch(url,init);
  const code='cd'.repeat(32),bundle=(await import('node:fs')).readFileSync('off-chain/engine/dist/browser.bundle.js','utf8');
  const service=await e.startRecovery({provider:{...chain.profile,fetch},blueprint,blueprintHash,ownerKeyHash:owner,descriptors:[descriptor],operatorCode:code,port:0,browserBundle:bundle,clock});
  try {
    const call=(path,body,cookie)=>fetchGlobal(service.origin+path,body===undefined?{headers:cookie?{cookie}:{}}:
      {method:'POST',headers:{origin:service.origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});
    assert.equal((await (await call('/health')).json()).ready,true);
    const paired=await call('/owner/v1/session',{code});assert.equal(paired.status,200);const cookie=paired.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await (await call('/owner/v1/accounts',undefined,cookie)).json(),[descriptor]);
    const account=await (await call('/owner/v1/accounts/'+encodeURIComponent(descriptor.accountId),undefined,cookie)).json();
    assert.deepEqual([account.confidence,account.principal,account.reserve,account.stateRef],['confirmed','100000000','5000000','66'.repeat(32)+'#0']);
    const asCbor=u=>c.toTxUnspentOutput(m.toMeshUtxo(u)).toCbor(),utxo=(i,q)=>({txHash:'f0'.repeat(32),outputIndex:i,address:ownerAddress,value:{lovelace:BigInt(q)}});
    const token={...utxo(2,'2000000'),value:{lovelace:2000000n,['77'.repeat(28)+'01']:9n}};
    const request={descriptor,ownerAction:{kind:'Close'},walletUtxos:[asCbor(token),asCbor(utxo(1,'5000000')),asCbor(utxo(0,'200000000'))],changeAddress:ownerAddress,collateralUtxos:[asCbor(utxo(1,'5000000'))]};
    const response=await call('/owner/v1/build',request,cookie);assert.equal(response.status,200,await response.clone().text());
    const {draft,summary}=await response.json();
    assert.equal(summary.outputs[0].address,ownerAddress);assert.equal(summary.outputs[0].lovelace,'105000000');
    assert.deepEqual(summary.inputs.sort(),['66'.repeat(32)+'#0','f0'.repeat(32)+'#0'],'token and collateral UTxOs are never fee inputs');
    const w=await import('../../off-chain/engine/dist/browser.bundle.js'),checked=w.verifyOwnerDraft(draft,summary,request);
    const witnesses=await key.witnessSet(draft.bodyCborHex),signed=await w.assemble(draft,witnesses);
    assert.equal(w.bodyHash(signed),checked.txId);
    assert.equal(w.bodyHash(await service.owner.assemble(draft,witnesses)),checked.txId);
    await assert.rejects(service.owner.assemble(draft,await key.witnessSet(draft.bodyCborHex,{key:new Uint8Array(32).fill(9)})),{code:'SIGN_DENIED'});
    chain.block(8);chain.addTx({hash:'f1'.repeat(32),inputs:[{ref:'f0'.repeat(32)+'#0'}],outputs:[{address:ownerAddress,amount:ada('199000000')}]});chain.block(9);
    const stale=await call('/owner/v1/build',request,cookie);assert.equal(stale.status,409);assert.equal((await stale.json()).code,'STALE_STATE');
    down=true;const unavailable=await call('/owner/v1/accounts/'+encodeURIComponent(descriptor.accountId),undefined,cookie);
    assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/sentinel/);
  } finally {await service.close();}
  await assert.rejects(fetchGlobal(service.origin+'/health'));
});
const fetchGlobal=(...args)=>globalThis.fetch(...args);

// DEP-E02-3: the engine and gateway runtimes must not load Mesh providers or the vulnerable npm
// undici/busboy chain. A child process records every node_modules package resolved by the ESM
// loader (module.register hook) and every CommonJS module in require.cache.
function loadedPackages(entries) {
  const hook=`let port;export function initialize(d){port=d.port;}
export async function resolve(s,c,next){const r=await next(s,c);const m=/node_modules\\/((?:@[^/]+\\/)?[^/]+)/.exec(r.url);if(m)port.postMessage(m[1]);return r;}`;
  const program=`import {register,createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
const seen=new Set(),{port1,port2}=new MessageChannel();port1.on('message',m=>seen.add(m));
register('data:text/javascript,'+encodeURIComponent(${JSON.stringify(hook)}),{parentURL:pathToFileURL(process.cwd()+'/').href,data:{port:port2},transferList:[port2]});
for (const entry of ${JSON.stringify(entries)}) await import(entry.startsWith('@')?entry:pathToFileURL(entry).href);
for (const key of Object.keys(createRequire(import.meta.url).cache)){const m=/node_modules\\/((?:@[^/]+\\/)?[^/]+)/.exec(key);if(m)seen.add(m[1]);}
await new Promise(r=>setTimeout(r,250));port1.close();process.stdout.write(JSON.stringify([...seen].sort()));`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',program],{encoding:'utf8',timeout:60000});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
test('engine, owner recovery and gateway entry points do not load Mesh providers or npm undici',()=>{
  const gateway=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','-p','off-chain/gateway'],{encoding:'utf8'});
  assert.equal(gateway.status,0,gateway.stdout+gateway.stderr);
  const forbidden=['@meshsdk/core','@meshsdk/provider','@meshsdk/wallet','@utxorpc/sdk','@utxorpc/spec','@connectrpc/connect','@connectrpc/connect-node','undici','@fastify/busboy'];
  const control=loadedPackages(['@meshsdk/core']);
  for (const name of ['@meshsdk/provider','undici','@fastify/busboy']) assert.ok(control.includes(name),'detector must see '+name+' behind @meshsdk/core');
  for (const entries of [['off-chain/engine/dist/index.js'],['off-chain/engine/dist/recovery.js'],['off-chain/gateway/dist/index.js'],
    ['off-chain/gateway/dist/index.js','off-chain/engine/dist/index.js']]) {
    const loaded=loadedPackages(entries);
    assert.deepEqual(loaded.filter(name=>forbidden.includes(name)),[],entries.join(' + '));
    if (entries.includes('off-chain/engine/dist/index.js')) for (const name of ['@meshsdk/transaction','@meshsdk/common','@meshsdk/core-cst']) assert.ok(loaded.includes(name),name);
  }
  for (const file of ['blockfrost','mesh','owner','descriptor','recovery','owner-server','witness','index']) {
    assert.doesNotMatch(readFileSync(`off-chain/engine/src/${file}.ts`,'utf8'),/from '@meshsdk\/(core|provider|wallet)'/);
  }
});
