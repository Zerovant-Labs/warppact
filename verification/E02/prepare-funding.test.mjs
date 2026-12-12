import test from 'node:test';
import assert from 'node:assert/strict';
import {networkConfig,DEFAULT_PROTOCOL_PARAMETERS} from '@meshsdk/common';
import {TxBuilder} from '@meshsdk/transaction';
import {buildOnce} from './fixtures.mjs';
await buildOnce();
const {enterpriseAddress}=await import('@warppact/v1');
const {buildFundingDraft}=await import('./prepare-funding.mjs');

function fixture() {
  const allocation={ownerAddress:enterpriseAddress('11'.repeat(28)),delegateVkeyCborHex:'5820'+'22'.repeat(32),merchantAddress:enterpriseAddress('33'.repeat(28))};
  const nowMs=Date.parse('2026-12-11T23:20:00Z');
  const slot=new TxBuilder({network:networkConfig('preprod')}).slotAt(nowMs);
  const block={height:100,hash:'aa'.repeat(32),slot:slot-15,epoch:330};
  const row=(hash,index,amount)=>({tx_hash:hash.repeat(32),output_index:index,address:allocation.ownerAddress,
    amount:[{unit:'lovelace',quantity:amount}],data_hash:null,inline_datum:null,reference_script_hash:null});
  const p=DEFAULT_PROTOCOL_PARAMETERS;
  const snapshot={network:'preprod',capturedAt:new Date(nowMs).toISOString(),tipBefore:{...block},tipAfter:{...block},
    genesis:{network_magic:1,system_start:1654041600,epoch_length:432000,slot_length:1},
    owner:{address:allocation.ownerAddress,httpStatus:200,utxos:[row('44',4,'100000000'),row('55',2,'5000000'),row('66',1,'9000000')]},
    delegate:{address:'addr_test1vqcnxxxatdgmqdmz0rhg72kn3n0egek5s0nqcvfy9ztyltc9sly4l',httpStatus:404,utxos:[]},
    protocolParameters:{epoch:330,min_fee_a:p.minFeeA,min_fee_b:p.minFeeB,max_tx_size:p.maxTxSize,max_val_size:String(p.maxValSize),coins_per_utxo_size:String(p.coinsPerUtxoSize),
      max_block_size:p.maxBlockSize,max_block_header_size:p.maxBlockHeaderSize,key_deposit:p.keyDeposit,pool_deposit:p.poolDeposit,
      decentralisation_param:p.decentralisation,min_pool_cost:p.minPoolCost,price_mem:p.priceMem,price_step:p.priceStep,
      max_tx_ex_mem:p.maxTxExMem,max_tx_ex_steps:p.maxTxExSteps,max_block_ex_mem:p.maxBlockExMem,max_block_ex_steps:p.maxBlockExSteps,
      collateral_percent:p.collateralPercent,max_collateral_inputs:p.maxCollateralInputs,min_fee_ref_script_cost_per_byte:p.minFeeRefScriptCostPerByte}};
  return {allocation,snapshot,inputRef:'44'.repeat(32)+'#4',collateralRef:'55'.repeat(32)+'#2',feeHeadroomRef:'66'.repeat(32)+'#1',nowMs};
}

test('A2 offline funding preserves owner operating inputs and creates exactly two separate 5 tADA outputs',async()=>{
  const input=fixture();
  const draft=await buildFundingDraft(input);
  const p=draft.preview;
  assert.deepEqual(p.inputs.map(i=>i.ref),[input.inputRef]);
  assert.deepEqual(p.outputs.map(o=>o.value),[{lovelace:'5000000'},{lovelace:'5000000'},{lovelace:(90000000n-BigInt(p.fee)).toString()}]);
  assert.equal(p.outputs[0].address,p.outputs[1].address);
  assert.equal(p.outputs[2].address,input.allocation.ownerAddress);
  assert.equal(p.requiredSigners[0],'11'.repeat(28));
  assert.equal(BigInt(p.validityInterval.invalidHereafter)-BigInt(p.validityInterval.invalidBefore),600n);
  assert.deepEqual(p.collateral,[]);
  assert.deepEqual(p.referenceInputs,[]);
  assert.equal(p.mint,null);
  assert.equal(draft.authorization,'AWAITING_EXPLICIT_APPROVAL');
  assert.equal(draft.requiresLiveRevalidationBeforeSigning,true);
  assert.deepEqual(draft.preservedOwnerOutputs.map(o=>o.ref),[input.collateralRef,input.feeHeadroomRef]);
  assert.deepEqual(draft.plannedDelegateRefs.map(o=>o.ref),[p.txId+'#0',p.txId+'#1']);
});

test('A2 offline funding refuses changed network, identity, pool, owner input or preservation bounds',async()=>{
  const changes=[
    x=>{x.snapshot.network='mainnet';},
    x=>{x.snapshot.genesis.network_magic=2;},
    x=>{x.snapshot.tipAfter.hash='bb'.repeat(32);},
    x=>{x.snapshot.delegate.utxos=[{}];},
    x=>{x.snapshot.delegate.httpStatus=500;},
    x=>{x.snapshot.owner.utxos[0].amount.push({unit:'ab'.repeat(28),quantity:'1'});},
    x=>{x.snapshot.owner.utxos[0].reference_script_hash='dd'.repeat(28);},
    x=>{x.snapshot.owner.utxos[0].address=x.allocation.merchantAddress;},
    x=>{x.snapshot.owner.utxos[1].amount[0].quantity='4999999';},
    x=>{x.snapshot.owner.utxos[2].amount[0].quantity='4999999';},
    x=>{x.inputRef=x.collateralRef;},
    x=>{x.snapshot.protocolParameters.epoch=329;},
    x=>{delete x.snapshot.protocolParameters.coins_per_utxo_size;},
    x=>{x.snapshot.owner.utxos.push(x.snapshot.owner.utxos[0]);},
  ];
  for(const change of changes) {
    const input=fixture();change(input);
    await assert.rejects(buildFundingDraft(input),/A2 draft refused/);
  }
});
