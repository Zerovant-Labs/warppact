import {mount} from './app.js';
import {activityClient} from './activity.js';
import {ownerServiceClient} from './owner.js';

// Browser production entry. Accounts and owner actions come from the E02 owner service, activity from
// the E04 gateway, both through the console server on this origin (src/index.ts). Either one can be
// down: its views then fail closed. Receipts need an agent credential, which this console never has.
const send=(path:string,init:RequestInit)=>fetch(path,init);
const network=document.documentElement.dataset.network==='devnet'?'devnet':'preprod';
const owner=ownerServiceClient(send,network),gateway=activityClient(send);

const root=document.getElementById('app');
if(root)mount(root,{mode:'live',network,owner,activity:{accounts:owner.accounts,activity:gateway.activity},receipts:null,
 pair:(target,code)=>target==='owner'?owner.pair(code):gateway.pair(code),
 cardano:()=>(globalThis as {cardano?:unknown}).cardano,now:()=>BigInt(Date.now())});
