import {writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import * as v from '../dist/index.js';
import * as f from '../dist/testing.js';
const require=createRequire(new URL('../../../off-chain/package.json',import.meta.url));
const mesh=require('@meshsdk/core');
const normalize=x=>JSON.parse(JSON.stringify(x,(k,y)=>typeof y==='bigint'||k==='constructor'?String(y):y));
const encoded=data=>{
 const cbor=v.dataToCbor(data);assert.deepEqual(normalize(mesh.deserializeDatum(cbor)),normalize(data));return cbor;
};
const merchant={constructor:0,fields:[{constructor:0,fields:[{bytes:f.merchantKeyHash}]},{constructor:1,fields:[]}]};
assert.equal(mesh.serializeAddressObj(merchant,0),f.account.policy.payTo);
const abi={schemaVersion:v.SCHEMA_VERSION,encoding:'Definite-length Plutus Data CBOR, constructor tags 121..127; verified by Mesh 2.0.1 decoding',parameterOrder:v.PARAMETER_ORDER,datumOrder:v.DATUM_ORDER,parameters:v.parameterData(f.ownerKeyHash,f.seedRef).map(encoded),initialDatum:encoded(v.datumData(f.initialDatum)),activeDatum:encoded(v.datumData(f.datum)),mint:{Create:encoded(v.mintData('Create')),Destroy:encoded(v.mintData('Destroy'))},actions:Object.fromEntries(Object.entries(f.actions).map(([k,a])=>[k,encoded(v.actionData(a))]))};
const cases={schemaVersion:v.SCHEMA_VERSION,mode:'fixture',clockMs:f.fixtureClock.toString(),ownerAddress:v.enterpriseAddress(f.ownerKeyHash),delegateAddress:v.enterpriseAddress(f.delegateKeyHash),merchantAddress:f.account.policy.payTo,account:f.account,afterPay:f.afterPay,intent:f.intent,receipt:f.receipt,operation:f.operation,quote:f.quote,rejections:{capPlusOne:{intent:{...f.intent,amount:'5000001'},code:'POLICY_DENIED'},stale:{expectedRef:'bb'.repeat(32)+'#0',code:'STALE_STATE'},revoked:{policy:{...f.account.policy,enabled:false,delegateKeyHash:null,cap:'0',payTo:null,expiryMs:'0'},spendable:'0'},expired:{clockMs:f.account.policy.expiryMs,spendable:'0'},timeoutAfterSend:{...f.operation,phase:'reconciliation_required',delivery:'waiting',error:{code:'RECONCILE_REQUIRED',message:'Fixture acknowledgement lost',opId:f.opId,retryable:false}},rollbackAfterDelivery:{...f.receipt,delivery:'disputed'},missingProvider:{code:'PROVIDER_UNAVAILABLE'}}};
cases.rejections.rollbackOperation=await f.createGatewayFixture('fixture','rollback').getOperation(f.accountId,f.opId);
for(const [name,data] of Object.entries({'abi-v1.json':abi,'cases-v1.json':cases}))writeFileSync(new URL(name,import.meta.url),JSON.stringify(data,null,2)+'\n');
console.log('Generated ABI/fixture vectors; Mesh decoding and enterprise address cross-check passed');
