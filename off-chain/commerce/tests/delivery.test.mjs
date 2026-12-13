import test from 'node:test';
import assert from 'node:assert/strict';
import {createParameterReport,checkResource,confirmedPayment} from '../dist/delivery.js';
import {quote,receipt} from '@warppact/v1/testing';

export const snapshot={network:'preprod',point:receipt.point,parameters:{maxTxSize:'16384',minFeeCoefficient:'44',minFeeConstant:'155381',coinsPerUtxoByte:'4310'}};
const observation=()=>({kind:'included',point:receipt.point,depth:'2',success:true,outputs:[{index:'1',address:quote.payTo,lovelace:quote.amount,assets:{},datumHash:null}]});

test('parameter report bytes are bounded, deterministic and hash-bound',()=>{
  const a=createParameterReport(snapshot),b=createParameterReport(structuredClone(snapshot));
  assert.deepEqual(a,b);assert.equal(a.resource.mediaType,'application/json');
  assert.equal(checkResource(a.resource,a.resourceHash).bodyBase64,a.resource.bodyBase64);
  assert.throws(()=>checkResource(a.resource,'ff'.repeat(32)),{code:'INVALID_INPUT'});
  assert.throws(()=>checkResource({...a.resource,bodyBase64:Buffer.from('not JSON').toString('base64')},a.resourceHash),{code:'INVALID_INPUT'});
  assert.throws(()=>createParameterReport({...snapshot,parameters:{...snapshot.parameters,maxTxSize:'1.5'}}),{code:'INVALID_INPUT'});
});

test('confirmation requires canonical success, exact ADA output and inclusion plus one block',()=>{
  assert.equal(confirmedPayment(quote,observation()),true);
  for(const change of [{depth:'1'},{kind:'rolledBack',success:null},{success:false},{outputs:[]},{outputs:[{...observation().outputs[0],lovelace:'3000001'}]},{outputs:[{...observation().outputs[0],assets:{['ab'.repeat(28)+'.01']:'1'}}]},{outputs:[...observation().outputs,...observation().outputs]}])
    assert.equal(confirmedPayment(quote,{...observation(),...change}),false);
});
