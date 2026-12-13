// Test-only browser entry. Bundled by verification/E06 and never by the
// production build. Every value comes from the shared V1 fixtures.
import {ContractError,schemas,type Account,type ActivityPage,type Descriptor,type OwnerActivityPort,type OwnerPort} from '@warppact/v1';
import * as f from '@warppact/v1/testing';
import {mount} from '../src/app.js';

const params=new URLSearchParams(location.search);
const scenario=params.get('fixture')??sessionStorage.getItem('wp-fixture')??'active';
sessionStorage.setItem('wp-fixture',scenario);

const descriptor:Descriptor=schemas.descriptor.parse({accountId:f.accountId,ownerKeyHash:f.ownerKeyHash,seedRef:f.seedRef,scriptHash:'55'.repeat(28),blueprintHash:'ab'.repeat(32),creationTxId:'cd'.repeat(32),genesisHash:'ef'.repeat(32)});
const gatewayScenario=scenario==='rollback'||scenario==='timeout'||scenario==='revoked'||scenario==='unavailable'?scenario:'active';
const receipts=f.createFixtureClient(f.createGatewayFixture('fixture',gatewayScenario));
const baseOwner=f.createOwnerFixture('fixture');

let release:()=>void=()=>{};
const gate=scenario==='slow'?new Promise<void>(resolve=>{release=resolve;}):Promise.resolve();
(window as unknown as {wpRelease:()=>void}).wpRelease=()=>release();
// Simulates a confirmed state change by someone else between review and signature.
let bumped=false;
(window as unknown as {wpBumpSeq:()=>void}).wpBumpSeq=()=>{bumped=true;};

function unavailable():never {throw new ContractError('PROVIDER_UNAVAILABLE','Fixture provider unavailable');}

async function readAccount(id:string):Promise<Account> {
 await gate;
 if(scenario==='unavailable')unavailable();
 let account:Account={...await baseOwner.read(id)};
 if(scenario==='revoked')account={...await f.createWalletFixture('fixture','revoked').read(id),reserved:null};
 if(scenario==='stale')account.confidence='stale';
 if(scenario==='pending')account.confidence='pending';
 if(scenario==='afterpay')account={...f.afterPay,reserved:null};
 if(bumped)account={...account,seq:(BigInt(account.seq)+1n).toString(),stateRef:'ab'.repeat(32)+'#0'};
 return schemas.account.parse(account);
}

const owner:OwnerPort={build:baseOwner.build,assemble:baseOwner.assemble,read:readAccount};

const pending=schemas.operation.parse({...f.operation,opId:'10000000-0000-4000-8000-000000000003',intentKey:'10000000-0000-4000-8000-000000000004',phase:'pending',delivery:'waiting'});
const refused=schemas.operation.parse({...f.operation,opId:'10000000-0000-4000-8000-000000000005',intentKey:'10000000-0000-4000-8000-000000000006',phase:'rejected',txId:null,delivery:'none',error:new ContractError('POLICY_DENIED','Amount exceeds the per-payment cap').toJSON()});

const activity:OwnerActivityPort={
 async accounts(){
  await gate;
  if(scenario==='unavailable')unavailable();
  if(scenario==='unpaired')throw new ContractError('UNAUTHENTICATED','Owner session not paired');
  return scenario==='empty'?[]:[descriptor];
 },
 async activity(id,cursor):Promise<ActivityPage>{
  await gate;
  if(scenario==='unavailable')unavailable();
  if(id!==f.accountId)throw new ContractError('NOT_FOUND','Fixture account not found');
  if(scenario==='empty')return schemas.activity.parse({items:[],nextCursor:null});
  const first=scenario==='rollback'||scenario==='timeout'?await receipts.getOperation(id,f.opId):f.operation;
  if(cursor===null)return schemas.activity.parse({items:scenario==='pending'?[pending,first]:[first],nextCursor:'page-2'});
  if(cursor==='page-2')return schemas.activity.parse({items:[refused],nextCursor:null});
  throw new ContractError('INVALID_INPUT','Unknown fixture cursor');
 },
};

const now=scenario==='expired'?BigInt(f.account.policy.expiryMs)+1n:f.fixtureClock;
// Lets a test move time forward after a page has rendered.
let elapsedMs=0n;
function advanceClock(milliseconds:string):void {elapsedMs+=BigInt(milliseconds);}
(window as unknown as {wpAdvanceClock:(milliseconds:string)=>void}).wpAdvanceClock=advanceClock;
function currentTime():bigint {return now+elapsedMs;}

const root=document.getElementById('app');
if(root)mount(root,{mode:'fixture',network:'preprod',owner,activity,receipts,cardano:()=>(globalThis as {cardano?:unknown}).cardano,now:currentTime});
