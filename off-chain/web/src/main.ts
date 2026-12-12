import {ContractError,type GatewayPort,type OwnerActivityPort,type OwnerPort} from '@warppact/v1';
import {mount} from './app.js';
import {ownerSessionClient} from './gateway.js';

// Browser production entry. Owner activity reads use the gateway's paired owner
// routes on this origin (/owner/v1, served by the loopback launcher); without that
// service every read fails closed. The owner service and receipts are wired at
// G2 and G7 (E06-T03): until then no balance, policy or receipt is shown.
const unavailable=async():Promise<never>=>{throw new ContractError('PROVIDER_UNAVAILABLE','Live services are not configured');};
const owner:OwnerPort={build:unavailable,read:unavailable,assemble:unavailable};
const session=ownerSessionClient();
const activity:OwnerActivityPort={accounts:()=>session.accounts(),activity:(id,cursor)=>session.activity(id,cursor)};
const receipts:GatewayPort={getAccount:unavailable,getPermissions:unavailable,preview:unavailable,requestPayment:unavailable,getOperation:unavailable,getReceipt:unavailable};

const root=document.getElementById('app');
if(root)mount(root,{mode:'live',network:'preprod',owner,activity,receipts,pair:code=>session.pair(code),cardano:()=>(globalThis as {cardano?:unknown}).cardano,now:()=>BigInt(Date.now())});
