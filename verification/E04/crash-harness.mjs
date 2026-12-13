// TEST SCOPE ONLY. Runs one payment request and kills the whole process at a named boundary.
import {openStore} from '../../off-chain/gateway/dist/store.js';
import {createGateway} from '../../off-chain/gateway/dist/operations.js';
import {accountId,fixtureClock} from '@warppact/v1/testing';
import {createMerchant,createWallet,createWorld,direct,key,purchase} from './fixtures.mjs';

const [database,worldFile,boundary,mode]=process.argv.slice(2);
const world=createWorld(worldFile);
world.faults[boundary]=()=>process.kill(process.pid,'SIGKILL');
const store=openStore(database,{exclusive:true});
const gateway=createGateway({store,wallet:createWallet(world),commerce:createMerchant(world),network:'preprod',clock:()=>fixtureClock});
const principal={principalId:'agent-1',accountId,scopes:['read','preview','pay']};
await gateway.request(principal,accountId,mode==='x402'?purchase:direct,key(1));
process.exit(3);
