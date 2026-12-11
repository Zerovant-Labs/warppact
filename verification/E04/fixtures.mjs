// TEST SCOPE ONLY. A scripted chain and merchant behind the V1 ports. Nothing here is a
// provider, signer or merchant, and no result from it is evidence of settlement.
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {account,createWalletFixture,quote,resource,receipt,stateRef} from '@warppact/v1/testing';

const hash=text=>createHash('sha256').update(text).digest('hex');
export const blockHash='cc'.repeat(32);
export const merchantAddress=account.policy.payTo;

/** Shared chain and merchant records. With a file they survive a killed gateway process. */
export function createWorld(file=null) {
  const memory={signed:0,sent:[],paid:[],purchases:{}};
  return {
    read(){return file&&existsSync(file)?JSON.parse(readFileSync(file,'utf8')):memory;},
    update(change){const state=this.read();change(state);Object.assign(memory,state);if(file)writeFileSync(file,JSON.stringify(state));},
    /** What observe() will report, per transaction; '*' is the default. */
    view:{'*':{kind:'unseen'}},
    at(txId){return this.view[txId]??this.view['*'];},
    faults:{},
  };
}

export const includedOutputs=(amount='3000000',address=merchantAddress)=>[{index:'1',address,lovelace:amount,assets:{},datumHash:null}];
export const included=(depth='2',extra={})=>({kind:'included',depth,success:true,outputs:includedOutputs(),...extra});

export function createWallet(world) {
  const base=createWalletFixture('fixture');
  const fault=async name=>{if(world.faults[name])await world.faults[name]();};
  return {
    async read(id){await fault('read');return base.read(id);},
    async preview(id,intent,terms){await fault('preview');return base.preview(id,intent,terms);},
    async buildPay(preview,ref){await fault('build');return base.buildPay(preview,ref);},
    async authorizePay(draft){
      await fault('sign');
      let n;world.update(s=>{n=++s.signed;});
      await fault('signed');
      return {txId:hash('tx'+n),signedCborHex:'8200'+hash('cbor'+n),inputRef:draft.inputRef,validToSlot:draft.validToSlot};
    },
    async submitDirect(attempt){
      await fault('submit');
      world.update(s=>{s.sent.push(attempt);});
      await fault('submitted');
      return attempt.txId;
    },
    async observe(txId){
      await fault('observe');
      const seen=world.at(txId);
      return {kind:seen.kind,point:{slot:seen.slot??'100',blockHash},depth:seen.depth??'0',
        success:seen.kind==='included'?seen.success??true:null,outputs:seen.outputs??[]};
    },
  };
}

export function createMerchant(world) {
  const fault=async name=>{if(world.faults[name])await world.faults[name]();};
  const result=purchaseId=>{
    const entry=world.read().purchases[purchaseId];
    const state=world.faults.state??(entry?.attempt?'delivered':'awaiting');
    const delivered=state==='delivered';
    return {purchaseId,txId:entry?.attempt?.txId??null,state,resourceHash:delivered?receipt.resourceHash:null,
      resource:delivered?structuredClone(resource):null,...world.faults.override};
  };
  return {
    async quote(resourceId,intentKey){
      await fault('quote');
      world.update(s=>{s.purchases[intentKey]??={};});
      return {...structuredClone(quote),purchaseId:intentKey};
    },
    async pay(terms,attempt){
      await fault('pay');
      world.update(s=>{s.paid.push(attempt);s.purchases[terms.purchaseId]={attempt};});
      await fault('paid');
      return result(terms.purchaseId);
    },
    async lookup(purchaseId){await fault('lookup');return result(purchaseId);},
  };
}

export const direct={kind:'direct',amount:'3000000',payTo:merchantAddress,asset:'lovelace'};
export const purchase={kind:'x402',resourceId:'report-v1',maxAmount:'3000000'};
export const key=n=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export {account,stateRef};
