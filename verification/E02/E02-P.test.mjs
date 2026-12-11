// E02-P PREPARATION ONLY. Synthetic accounts and keys on a local fake chain; unsigned drafts;
// no provider, devnet, Preprod, key file or submission. Passing these cases is not E02-P
// acceptance: the real script payer seam is added here only after E07-D is accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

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
