// Synthetic documentation fixtures. No provider calls, signatures, or submissions.
import assert from 'node:assert/strict';
import {intent as parseIntent,lock as parseLock,pool as parsePool} from '../../shared/v2/index.ts';
import {createClientV2} from '../../off-chain/sdk/src/v2/client.ts';
import {computeFee} from '../../on-chain/lib/v2/policy/evaluator.ts';
import {computeClaimableAt,computeVestedAt} from '../../off-chain/payroll/vesting.ts';
export const base={network:'162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',org:'11111111-1111-4111-8111-111111111111',account:'aa'.repeat(28)};
export const intent=parseIntent({key:'22222222-2222-4222-8222-222222222222',rail:'direct',merchant:'bb'.repeat(32),asset:{policy:'',name:''},q:'2000000',resource:null,quoteId:null});
export const lock=parseLock({id:'cc'.repeat(32),lockerOwners:{threshold:'1',keys:['11'.repeat(28)]},beneficiaryKey:'22'.repeat(28),asset:{policy:'',name:''},total:'10000000',claimed:'0',start:'1000000',cliff:'4600000',end:'15400000',steps:[],reserve:'2000000'});
export const pool=parsePool({id:'dd'.repeat(32),owners:{threshold:'1',keys:['11'.repeat(28)]},attestorKey:'33'.repeat(28),asset:{policy:'',name:''},remaining:'30000000',end:'15400000',usedHashes:[],revokedHashes:[],reserve:'2000000'});
assert.deepEqual(computeFee(25n,2000000n),{fee:5000n,debit:2005000n});
assert.equal(computeVestedAt(lock,8200000n),5000000n);
assert.equal(computeClaimableAt(lock,'8200000').claimable,'5000000');
const digest='ee'.repeat(32),opId='33333333-3333-4333-8333-333333333333',receiptId='44444444-4444-4444-8444-444444444444';
const tx='ff'.repeat(32),seen=[];
const client=createClientV2({baseUrl:'http://127.0.0.1:8083',token:'synthetic-token-for-docs-only',fetchFn:async(url,init)=>{
 seen.push({url:String(url),init});
 let result;
 if(String(url).endsWith('/preview'))result={ref:'aa'.repeat(32)+'#0',version:'1',q:'2000000',fee:'5000',reserve:'2000000',networkFee:'200000',attachment:'0',collateral:'5000000',upper:'1000000',digest};
 else if(init.method==='POST'){
 const body=JSON.parse(init.body);assert.deepEqual(body,{intent,digest});
 assert.equal(new Headers(init.headers).get('Idempotency-Key'),intent.key);
 result={id:opId,status:'confirmed',tx,delivery:'none',receiptId};
 }else if(String(url).includes('/receipts/'))result={id:receiptId,op:opId,tx,point:{slot:'1',block:'ab'.repeat(32)},asset:{policy:'',name:''},q:'2000000',fee:'5000',networkFee:'200000',collateralLoss:'0',merchant:intent.merchant,resourceHash:null,delivery:'none'};
 else result={id:opId,status:'confirmed',tx,delivery:'none',receiptId};
 return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
}});
const preview=await client.preview(base,intent);
const started=await client.pay(base,intent,preview.digest);
const operation=await client.waitForOperation(base,started.id);
assert.equal(operation.status,'confirmed');
const receipt=await client.receipt(base,operation.receiptId);
assert.equal(receipt.q,'2000000');
assert.ok(seen.every(x=>x.url.startsWith('http://127.0.0.1:8083/v2/'+base.network)));
console.log('PASS: synthetic intent/lock/pool, integer fees, vesting and SDK preview/pay/status/receipt request flow (no network)');
