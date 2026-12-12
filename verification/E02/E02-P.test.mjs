// Synthetic signer and preparation tests use generated test keys and a local fake chain.
// Live account creation, grants, real-key use and submission require their own approvals.
// Passing this suite alone does not accept E02-P.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {blake2b} from 'blakejs';
import {Cbor,CborArray,CborBytes,CborMap,CborUInt} from '@harmoniclabs/cbor';

for (const args of [['node_modules/typescript/bin/tsc','-p','shared/v1'],['node_modules/typescript/bin/tsc','-p','off-chain/engine']]) {
  const result=spawnSync(process.execPath,args,{encoding:'utf8'});
  assert.equal(result.status,0,result.stdout+result.stderr);
}
const v=await import('../../shared/v1/dist/index.js');
const f=await import('../../shared/v1/dist/testing.js');
const e=await import('../../off-chain/engine/dist/index.js');
const fixtures=await import('./fixtures.mjs');
const dir=mkdtempSync(join(tmpdir(),'e02p-prep-'));
const setup=async()=>{
  const payer=await fixtures.fixturePayer(e,v,f,{dir}),runtime=payer.runtime(),id=payer.descriptor.accountId;
  const account=await runtime.wallet.read(id),preview=await runtime.wallet.preview(id,f.intent,null);
  return {payer,runtime,id,account,preview,draft:await runtime.wallet.buildPay(preview,account.stateRef)};
};
const slotTimeMs=(payer,slot)=>BigInt(payer.chain.profile.genesis.systemStartMs)+BigInt(slot)*1000n;

async function signingSetup() {
  const pair=generateKeyPairSync('ed25519');
  const publicKey=Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url');
  const seed=Buffer.from(pair.privateKey.export({format:'jwk'}).d,'base64url');
  const keyHash=Buffer.from(blake2b(publicKey,undefined,28)).toString('hex');
  const delegateKey=Buffer.from(JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',cborHex:'5820'+seed.toString('hex')}));
  const payer=await fixtures.fixturePayer(e,v,f,{dir,delegateKeyHash:keyHash});
  const runtime=payer.runtime(),account=await runtime.wallet.read(payer.descriptor.accountId);
  const preview=await runtime.wallet.preview(account.accountId,f.intent,null);
  const draft=await runtime.wallet.buildPay(preview,account.stateRef);
  let now=payer.clock(),monotonic=0n;
  const config={delegateKey,accounts:{[account.accountId]:{scriptHash:payer.instance.scriptHash,scriptAddress:payer.instance.address,
    delegateKeyHash:keyHash,payTo:preview.payTo,expiryMs:account.policy.expiryMs}},pool:payer.pool,
    era:payer.chain.profile.era,clock:()=>now,monotonicClock:()=>monotonic};
  return {payer,account,preview,draft,config,keyHash,runtime,
    setNow(value){now=value;},setMonotonic(value){monotonic=value;},now:()=>now,
    signer(overrides={}){return e.createDelegateSigner({...config,...overrides});}};
}

const rawField=(map,key)=>map.map.find(entry=>entry.k.num===BigInt(key));
const arrayItems=value=>value.array??value.data.array;
function mutated(draft,change) {
  const raw=Cbor.parse(draft.unsignedTxCborHex);
  change(raw,raw.array[0],raw.array[1]);
  return {...draft,bodyCborHex:Buffer.from(Cbor.encode(raw.array[0]).toBuffer()).toString('hex'),
    unsignedTxCborHex:Buffer.from(Cbor.encode(raw).toBuffer()).toString('hex')};
}

function alternativeFee(draft) {
  const next=mutated(draft,(_,body)=>{
    rawField(body,2).v=new CborUInt(BigInt(draft.fee)+1n);
    const change=arrayItems(rawField(body,1).v)[2];
    change.array[1]=new CborUInt(change.array[1].num-1n);
  });
  return {...next,fee:(BigInt(draft.fee)+1n).toString()};
}

test('E02-P signer: mandatory quarantine, deterministic witness and ledger-compatible byte preservation',async()=>{
  const s=await signingSetup(),signer=s.signer();
  await assert.rejects(signer.authorizePay(s.draft,s.preview),{code:'BUSY'});
  s.setMonotonic(241000n);
  const [one,two]=await Promise.all([signer.authorizePay(s.draft,s.preview),signer.authorizePay(s.draft,s.preview)]);
  await signer.quarantineEnded;
  assert.deepEqual(one,two);
  const expectedId=one.txId;one.txId='00'.repeat(32);
  assert.equal((await signer.authorizePay(s.draft,s.preview)).txId,expectedId);
  const c=await import('@meshsdk/core-cst'),tx=await import('@meshsdk/transaction');
  assert.deepEqual(await tx.signedKeyHashes(one.signedCborHex),[s.keyHash]);
  assert.equal(c.deserializeTx(one.signedCborHex).witnessSet().vkeys().size(),1);
  const before=c.readTransactionItems(s.draft.unsignedTxCborHex),after=c.readTransactionItems(one.signedCborHex);
  assert.deepEqual(after.top.items[0],before.top.items[0]);
  assert.deepEqual(after.entries.filter(item=>item.key!==0n),before.entries);
  assert.equal(one.inputRef,s.draft.inputRef);
  assert.equal(one.validToSlot,s.draft.validToSlot);
  assert.ok((await fixtures.aikenSimulate(s.payer.chain,one.signedCborHex,{dir})).length===1);
  assert.equal(s.payer.chain.submitted.length,0);
});

test('E02-P signer: every privileged body mutation and expired preview refuses without leaking inputs',async()=>{
  const s=await signingSetup(),signer=s.signer();s.setMonotonic(241000n);
  const cases=[
    d=>({...d,bodyCborHex:'00'}),
    d=>({...d,validToSlot:(BigInt(d.validToSlot)+1n).toString()}),
    d=>mutated(d,(_,body)=>{body.map=body.map.filter(entry=>entry.k.num!==3n);}),
    d=>mutated(d,(_,body)=>{body.map.push({k:new CborUInt(15),v:new CborUInt(1)});}),
    d=>mutated(d,(_,body)=>{body.map.push({k:new CborUInt(4),v:new CborArray([])});}),
    d=>mutated(d,(_,body)=>{body.map.push(body.map[0]);}),
    d=>mutated(d,(_,body)=>{rawField(body,14).v=new CborArray([new CborBytes(Buffer.alloc(28,0x44))]);}),
    d=>mutated(d,(_,body)=>{arrayItems(rawField(body,0).v).pop();}),
    d=>mutated(d,(_,body,witness)=>{arrayItems(rawField(body,0).v).reverse();rawField(witness,5).v.map[0].k.array[1]=new CborUInt(1);}),
    d=>mutated(d,(_,body)=>{arrayItems(rawField(body,13).v)[0].array[0]=new CborBytes(Buffer.alloc(32,0x44));}),
    d=>mutated(d,(_,body)=>{rawField(body,17).v=new CborUInt(5000001);}),
    d=>mutated(d,(_,body)=>{rawField(body,2).v=new CborUInt(2000001);}),
    d=>mutated(d,(_,body)=>{arrayItems(rawField(body,1).v)[1].array[1]=new CborUInt(1);}),
    d=>mutated(d,(_,body)=>{arrayItems(rawField(body,1).v)[2].array[0]=new CborBytes(Buffer.from(v.addressBytes(v.enterpriseAddress('44'.repeat(28)))));}),
    d=>mutated(d,(_,body)=>{rawField(body,16).v.array[0]=new CborBytes(Buffer.from(v.addressBytes(v.enterpriseAddress('44'.repeat(28)))));}),
    d=>mutated(d,(_,body)=>{arrayItems(rawField(body,1).v).push(arrayItems(rawField(body,1).v)[1]);}),
    d=>mutated(d,(_,__,witness)=>{witness.map.push({k:new CborUInt(0),v:new CborArray([])});}),
    d=>mutated(d,(_,__,witness)=>{rawField(witness,7).v=new CborArray([new CborBytes(Buffer.from('00','hex'))]);}),
    d=>mutated(d,(_,__,witness)=>{rawField(witness,5).v=new CborMap([]);}),
    d=>mutated(d,(_,__,witness)=>{rawField(witness,5).v.map[0].k.array[0]=new CborUInt(1);}),
    d=>mutated(d,(_,__,witness)=>{rawField(witness,5).v.map[0].k.array[1]=new CborUInt(1);}),
    d=>mutated(d,(_,__,witness)=>{rawField(witness,5).v.map[0].v.array[0]=Cbor.parse(v.dataToCbor(v.actionData({kind:'Pay',amount:'1'})));}),
    d=>mutated(d,(_,body)=>{const out=arrayItems(rawField(body,1).v)[0];rawField(out,1).v.array[1].map[0].v.map[0].v=new CborUInt(2);}),
    d=>mutated(d,(_,body)=>{const out=arrayItems(rawField(body,1).v)[0];out.map=out.map.filter(entry=>entry.k.num!==2n);}),
    d=>mutated(d,(raw)=>{raw.array[2]=Cbor.parse('f4');}),
    d=>mutated(d,(raw)=>{raw.array[3]=new CborUInt(0);}),
  ];
  for(const change of cases) {
    const bad=change(s.draft);
    await assert.rejects(signer.authorizePay(bad,s.preview),error=>error.code==='SIGN_DENIED'&&
      !error.message.includes(s.config.delegateKey.toString())&&!error.message.includes(bad.unsignedTxCborHex));
  }
  await assert.rejects(signer.authorizePay(s.draft,{...s.preview,expiresAtMs:s.now().toString()}),{code:'STALE_STATE'});
  const wrong=v.enterpriseAddress('44'.repeat(28));
  await assert.rejects(signer.authorizePay(s.draft,{...s.preview,payTo:wrong,intent:{...s.preview.intent,payTo:wrong}}),{code:'SIGN_DENIED'});
  await assert.rejects(signer.authorizePay(s.draft,{...s.preview,accountId:'devnet:'+'44'.repeat(28)+'.5750'}),{code:'SIGN_DENIED'});
  const far=mutated(s.draft,(_,body)=>{rawField(body,3).v=new CborUInt(BigInt(s.draft.validToSlot)+60n);});
  far.validToSlot=(BigInt(s.draft.validToSlot)+60n).toString();
  await assert.rejects(signer.authorizePay(far,{...s.preview,expiresAtMs:(s.now()+200000n).toString()}),{code:'SIGN_DENIED'});
  assert.equal(s.payer.chain.submitted.length,0);
});

test('E02-P signer: same-input conflicts, per-input concurrency, four-record bound and release',async()=>{
  const s=await signingSetup(),signer=s.signer();s.setMonotonic(241000n);
  await signer.authorizePay(s.draft,s.preview);
  const alternative=alternativeFee(s.draft);
  await assert.rejects(signer.authorizePay(alternative,s.preview),{code:'BUSY'});
  for(let i=0;i<4;i++) {
    const hash=(0x60+i).toString(16).repeat(32),inputRef=hash+'#0';
    const draft=mutated(s.draft,(_,body)=>{arrayItems(rawField(body,0).v)[0].array[0]=new CborBytes(Buffer.from(hash,'hex'));});
    draft.inputRef=inputRef;
    const result=signer.authorizePay(draft,{...s.preview,stateRef:inputRef});
    if(i===3)await assert.rejects(result,{code:'BUSY'});
    else assert.equal((await result).inputRef,inputRef);
  }
  s.setNow(s.now()+61000n);
  const fresh=mutated(alternative,(_,body)=>{
    rawField(body,3).v=new CborUInt(BigInt(s.draft.validToSlot)+61n);
    rawField(body,8).v=new CborUInt(BigInt(rawField(body,8).v.num)+61n);
  });
  fresh.validToSlot=(BigInt(s.draft.validToSlot)+61n).toString();
  const preview={...s.preview,expiresAtMs:(BigInt(s.preview.expiresAtMs)+61000n).toString()};
  assert.notEqual((await signer.authorizePay(fresh,preview)).txId,(await import('@meshsdk/core-cst')).deserializeTx(s.draft.unsignedTxCborHex).getId().toString());
});

test('E02-P signer: fixed 241-second monotonic restart quarantine, configuration refusal and safe errors',async()=>{
  const s=await signingSetup();
  for(const overrides of [{era:{...s.config.era,slotLengthMs:'1001'}},{delegateKey:Buffer.from('SECRET-KEY-PATH-SENTINEL')},
    {clockSkewMarginMs:'120001'},{pool:{...s.config.pool,feeRefs:[s.config.pool.collateralRef]}},
    {accounts:{[s.account.accountId]:{...s.config.accounts[s.account.accountId],delegateKeyHash:'44'.repeat(28)}}},
    {monotonicClock:()=>{throw new Error('SECRET-CLOCK-SENTINEL');}}]) {
    assert.throws(()=>s.signer(overrides),error=>error.code==='INVALID_INPUT'&&!error.message.includes('SENTINEL'));
  }
  const signer=s.signer({era:{...s.config.era,ttlSlots:'120'},clockSkewMarginMs:'120000'});
  const initial=s.now();s.setNow(initial+86400000n);s.setMonotonic(240999n);
  await assert.rejects(signer.authorizePay(s.draft,s.preview),{code:'BUSY'});
  s.setNow(initial);s.setMonotonic(241000n);
  assert.ok((await signer.authorizePay(s.draft,s.preview)).signedCborHex);
  await signer.quarantineEnded;
  const restarted=s.signer({clockSkewMarginMs:'1'});
  await assert.rejects(restarted.authorizePay(s.draft,s.preview),{code:'BUSY'});
  s.setMonotonic(482000n);
  assert.ok((await restarted.authorizePay(s.draft,s.preview)).signedCborHex);
  const leaking=s.signer({clock:()=>{throw new v.ContractError('SIGN_DENIED','SECRET-SENTINEL');}});
  s.setMonotonic(723000n);
  await assert.rejects(leaking.authorizePay(s.draft,s.preview),error=>error.code==='SIGN_DENIED'&&!error.message.includes('SENTINEL'));
});

test('E02-P signer: real scoped IPC round trip with a synthetic key returns a verified attempt without submission',async()=>{
  const s=await signingSetup(),backend=s.signer();s.setMonotonic(241000n);
  const {startSignerWorker,createSignerClient}=await import('@warppact/gateway');
  const socketPath=join(mkdtempSync(join(tmpdir(),'e02p-signer-ipc-')),'signer.sock'),secret=Buffer.alloc(32,0x21);
  const worker=await startSignerWorker({socketPath,secret,accounts:new Set([s.account.accountId]),backend,clock:s.config.clock});
  try {
    const client=createSignerClient({socketPath,secret});
    const runtime=s.payer.runtime({signer:client});
    const preview=await runtime.wallet.preview(s.account.accountId,f.intent,null);
    const draft=await runtime.wallet.buildPay(preview,s.account.stateRef);
    const attempt=await runtime.wallet.authorizePay(draft,preview);
    assert.deepEqual(await (await import('@meshsdk/transaction')).signedKeyHashes(attempt.signedCborHex),[s.keyHash]);
    assert.equal(s.payer.chain.submitted.length,0);
  } finally {await worker.close();}
});

test('E02-P signer: one account conflict does not block an independently instantiated account',async()=>{
  const s=await signingSetup();
  const second=await fixtures.fixturePayer(e,v,{...f,seedRef:'45'.repeat(32)+'#0'},{dir,delegateKeyHash:s.keyHash});
  const old=second.chain.txs.get('67'.repeat(32));
  second.chain.addTx({hash:'68'.repeat(32),inputs:[{ref:'67'.repeat(32)+'#0'}],outputs:old.outputs.map(out=>({address:out.address,amount:out.amount,inline_datum:out.inline_datum}))});
  second.chain.block(13);second.chain.block(14);
  const runtime=second.runtime(),account=await runtime.wallet.read(second.descriptor.accountId);
  const preview=await runtime.wallet.preview(account.accountId,f.intent,null);
  const draft=await runtime.wallet.buildPay(preview,account.stateRef);
  const signer=s.signer({accounts:{...s.config.accounts,[account.accountId]:{scriptHash:second.instance.scriptHash,
    scriptAddress:second.instance.address,delegateKeyHash:s.keyHash,payTo:preview.payTo,expiryMs:account.policy.expiryMs}}});
  s.setMonotonic(241000n);
  await signer.authorizePay(s.draft,s.preview);
  const conflicting=alternativeFee(s.draft);
  await assert.rejects(signer.authorizePay(conflicting,s.preview),{code:'BUSY'});
  s.setNow(second.clock());
  assert.equal((await signer.authorizePay(draft,preview)).inputRef,account.stateRef);
});

test('E02-P signer: Spend position uses ledger ordering and numeric output indexes',async()=>{
  const s=await signingSetup();
  const hash='67'.repeat(32),inputRef=hash+'#10',feeRef=hash+'#2';
  const draft=mutated(s.draft,(_,body,witness)=>{
    const inputs=arrayItems(rawField(body,0).v);
    inputs[0].array[1]=new CborUInt(10);
    inputs[1].array[0]=new CborBytes(Buffer.from(hash,'hex'));
    inputs[1].array[1]=new CborUInt(2);
    inputs.reverse();
    rawField(witness,5).v.map[0].k.array[1]=new CborUInt(1);
  });
  draft.inputRef=inputRef;
  const signer=s.signer({pool:{feeRefs:[feeRef],collateralRef:s.payer.pool.collateralRef}});
  s.setMonotonic(241000n);
  assert.equal((await signer.authorizePay(draft,{...s.preview,stateRef:inputRef})).inputRef,inputRef);
});

test('E02-P signer: exact W and release boundaries are enforced',async()=>{
  const s=await signingSetup(),initial=s.now(),signer=s.signer();s.setMonotonic(241000n);
  const bounded=mutated(s.draft,(_,body)=>{rawField(body,3).v=new CborUInt(BigInt(s.draft.validToSlot)+1n);});
  bounded.validToSlot=(BigInt(s.draft.validToSlot)+1n).toString();
  const preview={...s.preview,expiresAtMs:(initial+40000n).toString()};
  assert.ok((await signer.authorizePay(bounded,preview)).signedCborHex);
  s.setNow(initial-1n);
  await assert.rejects(signer.authorizePay(bounded,preview),{code:'SIGN_DENIED'});

  const separate=s.signer();s.setMonotonic(482000n);s.setNow(initial);
  await separate.authorizePay(s.draft,s.preview);
  const fresh=mutated(s.draft,(_,body)=>{
    rawField(body,3).v=new CborUInt(BigInt(s.draft.validToSlot)+60n);
    rawField(body,8).v=new CborUInt(BigInt(rawField(body,8).v.num)+60n);
  });
  fresh.validToSlot=(BigInt(s.draft.validToSlot)+60n).toString();
  const nextPreview={...s.preview,expiresAtMs:(BigInt(s.preview.expiresAtMs)+60000n).toString()};
  s.setNow(initial+59999n);
  await assert.rejects(separate.authorizePay(fresh,nextPreview),{code:'BUSY'});
  s.setNow(initial+60000n);
  assert.ok((await separate.authorizePay(fresh,nextPreview)).signedCborHex);
});

test('E02-P signer: timer resolves the quarantine promise without a signing request',async(context)=>{
  const s=await signingSetup();
  context.mock.timers.enable({apis:['setTimeout']});
  const signer=s.signer();let ended=false;
  signer.quarantineEnded.then(()=>{ended=true;});
  s.setNow(s.now()+86400000n);s.setMonotonic(240999n);
  context.mock.timers.tick(240999);await Promise.resolve();
  assert.equal(ended,false);
  s.setMonotonic(241000n);context.mock.timers.tick(1);
  await signer.quarantineEnded;
  assert.equal(ended,true);
});

test('E02-P prep: synthetic unsigned Pay draft carries every fact the isolated signer must check',async()=>{
  const {payer,account,preview,draft}=await setup(),facts=await fixtures.payDraftFacts(draft),vectors=fixtures.g1Vectors();
  assert.equal(account.confidence,'confirmed');assert.equal(account.stateRef,payer.stateRef);
  assert.equal(draft.inputRef,preview.stateRef);
  // Identity: the signer signs blake2b-256 of exactly this body, embedded unchanged, unsigned, phase-2 valid flag set.
  assert.equal(facts.bodyHash,facts.txId);assert.ok(facts.bodyEmbedded);assert.equal(facts.isValid,true);assert.equal(facts.vkeyWitnesses,0);
  assert.deepEqual(facts.bodyKeys,['collateral','collateral_return','fee','inputs','outputs','required_signers','script_data_hash','total_collateral','ttl','validity_start_interval']);
  assert.deepEqual(facts.witnessKeys,['plutus_v3_scripts','redeemers']);
  // Inputs: the account state plus configured delegate fee inputs only; one separate configured collateral.
  assert.deepEqual(facts.inputs.slice().sort(),[payer.stateRef,...payer.pool.feeRefs].sort());
  assert.deepEqual(facts.collateral,[payer.pool.collateralRef]);
  assert.deepEqual(facts.requiredSigners,[f.delegateKeyHash]);
  // Script: the published G1 instance inline (no reference inputs), one Spend redeemer equal to the golden Pay vector.
  assert.deepEqual(facts.scriptHashes,[payer.instance.scriptHash]);
  assert.equal(payer.instance.scriptHash,vectors.instances.find(i=>i.name==='abi-fixture').scriptHash);
  assert.deepEqual(facts.redeemers,[{tag:0,index:facts.inputs.indexOf(payer.stateRef),data:vectors.vectors.spend.Pay.cbor}]);
  assert.equal(v.dataToCbor(v.actionData({kind:'Pay',amount:preview.amount})),vectors.vectors.spend.Pay.cbor);
  // Outputs: successor, exact merchant payment, at most one ADA-only delegate change; nothing else.
  const marker=payer.instance.scriptHash+'5750',[successor,merchant,...change]=facts.outputs;
  assert.equal(successor.address,payer.instance.address);assert.deepEqual(successor.assets,{[marker]:'1'});
  assert.equal(successor.coin,(105000000n-BigInt(preview.amount)).toString());assert.equal(successor.script,false);assert.equal(successor.datumHash,false);
  assert.equal(successor.inlineDatum,v.dataToCbor(v.datumData({...f.datum,seq:'2',spent:preview.amount})));
  assert.deepEqual(merchant,{address:preview.payTo,coin:preview.amount,assets:{},datumHash:false,inlineDatum:null,script:false});
  assert.ok(change.length<=1);
  for (const out of [...change,facts.collateralReturn]) assert.deepEqual({...out,coin:undefined},{address:payer.delegateAddress,coin:undefined,assets:{},datumHash:false,inlineDatum:null,script:false});
  // Costs: bounded fee and collateral, exactly as the draft declares; delegate pool loses at most fee (+ collateral on phase-2 failure).
  assert.equal(facts.fee,draft.fee);assert.ok(BigInt(facts.fee)<=2000000n && BigInt(facts.fee)<=BigInt(preview.feeUpper));
  assert.equal(facts.totalCollateral,draft.collateralAtRisk);assert.ok(BigInt(draft.collateralAtRisk)<=5000000n && BigInt(draft.collateralAtRisk)<=BigInt(preview.collateralUpper));
  assert.equal(BigInt(facts.totalCollateral)+BigInt(facts.collateralReturn.coin),5000000n);
  assert.equal(BigInt(change[0]?.coin??0n),5000000n-BigInt(facts.fee));
  // Validity: the signed body cannot land after the preview or the policy expiry.
  assert.equal(facts.ttl,draft.validToSlot);
  assert.ok(slotTimeMs(payer,facts.ttl)<=BigInt(preview.expiresAtMs) && slotTimeMs(payer,facts.ttl)<=BigInt(account.policy.expiryMs));
  assert.ok(BigInt(facts.ttl)-BigInt(facts.validFrom)<=30n);
});

test('E02-P prep: pinned Aiken accepts the draft against the published script and refuses changed state',async()=>{
  const {payer,draft}=await setup();
  const units=await fixtures.aikenSimulate(payer.chain,draft.unsignedTxCborHex,{dir});
  assert.equal(units.length,1);assert.equal(units[0].tag,'spend');assert.ok(units[0].mem>0 && units[0].steps>0);
  const state=payer.chain.txs.get('67'.repeat(32)).outputs[0],original=state.inline_datum;
  for (const changed of [{...f.datum,cap:'2000000'},{...f.datum,merchant:v.enterpriseAddress('44'.repeat(28))},{...f.datum,spent:'23000000'},{...f.datum,delegate:'44'.repeat(28)}]) {
    state.inline_datum=v.dataToCbor(v.datumData(changed));
    await assert.rejects(fixtures.aikenSimulate(payer.chain,draft.unsignedTxCborHex,{dir}),/Aiken simulate refused: [\s\S]*failed script execution/);
  }
  state.inline_datum=original;
});

test('E02-P prep: payer bounds refuse before any signer is reached',async()=>{
  const {payer,runtime,id,account}=await setup(),bad=async(intent,code)=>assert.rejects(runtime.wallet.preview(id,intent,null),{code});
  await bad({...f.intent,amount:'5000001'},'POLICY_DENIED');
  await bad({...f.intent,payTo:v.enterpriseAddress('44'.repeat(28))},'POLICY_DENIED');
  const build=async(delegateFunds)=>{const r=payer.runtime({delegateFunds});return r.wallet.buildPay(await r.wallet.preview(id,f.intent,null),account.stateRef);};
  await assert.rejects(build(null),{code:'PROVIDER_UNAVAILABLE'});
  const pool=payer.pool,refused=['INVALID_INPUT','COST_LIMIT'];
  for (const funds of [{...pool,collateralRef:payer.tokenRef},{...pool,feeRefs:[payer.tokenRef]},{...pool,feeRefs:[payer.ownerRef]},
    {...pool,collateralRef:payer.ownerRef},{...pool,collateralRef:pool.feeRefs[0]},{...pool,feeRefs:[...pool.feeRefs,payer.extraRef]}]) {
    await assert.rejects(build(funds),error=>refused.includes(error.code),JSON.stringify(funds));
  }
});

test('E02-P prep: frozen signer seam fails closed without a signer and rejects an unsigned or mismatched attempt',async()=>{
  const {payer,runtime:unsigned,preview,draft}=await setup(),facts=await fixtures.payDraftFacts(draft);
  await assert.rejects(unsigned.wallet.authorizePay(draft,preview),{code:'PROVIDER_UNAVAILABLE'});
  const attempt={txId:facts.txId,signedCborHex:draft.unsignedTxCborHex,inputRef:draft.inputRef,validToSlot:draft.validToSlot};
  for (const signer of [
    {async authorizePay(){return attempt;}},
    {async authorizePay(){return {...attempt,txId:'00'.repeat(32)};}},
    {async authorizePay(){throw new Error('backend-secret-sentinel');}}]) {
    const runtime=payer.runtime({signer}),id=payer.descriptor.accountId,account=await runtime.wallet.read(id);
    const fresh=await runtime.wallet.preview(id,f.intent,null),built=await runtime.wallet.buildPay(fresh,account.stateRef);
    await assert.rejects(runtime.wallet.authorizePay(built,fresh),error=>error.code==='SIGN_DENIED' && !String(error.message).includes('sentinel'));
  }
  const runtime=payer.runtime({signer:{async authorizePay(){throw new v.ContractError('STALE_STATE','Signer refused stale state');}}});
  const account=await runtime.wallet.read(payer.descriptor.accountId),fresh=await runtime.wallet.preview(payer.descriptor.accountId,f.intent,null);
  await assert.rejects(runtime.wallet.authorizePay(await runtime.wallet.buildPay(fresh,account.stateRef),fresh),{code:'STALE_STATE'});
});
