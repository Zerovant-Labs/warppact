// Operator commands for the local gateway database. Run by a human, never by an agent runtime.
import {closeSync,openSync,readFileSync,writeSync} from 'node:fs';
import {parseJson} from '@warppact/v1';
import type {Network} from '@warppact/v1';
import {createAuth,loadSecret} from './auth.js';
import {createOwnerActivity} from './owner-activity.js';
import {createIpcSecret} from './signer-ipc.js';
import {openStore} from './store.js';

const USAGE=`Usage (set WP_DB and WP_NETWORK):
  register-account <descriptor.json>
  add-principal <principalId> <accountId> <read,preview,pay>
  issue-token <principalId> <new-token-file>
  revoke-token <tokenId>
  pair <accountId>
  create-ipc-secret <new-file>   as the signer user, in its 02750 directory (no database needed)
  serve | signer     unavailable until the wallet engine is integrated (E04-T02)`;

function run(args:string[]):void {
  const [command,...rest]=args;
  const arity:Record<string,number>={'register-account':1,'add-principal':3,'issue-token':2,'revoke-token':1,pair:1};
  if(command==='serve'||command==='signer')throw new Error('PROVIDER_UNAVAILABLE: live integration is E04-T02');
  if(command==='create-ipc-secret'){
    if(rest.length!==1)throw new Error(USAGE);
    return createIpcSecret(rest[0]);
  }
  if(!Object.hasOwn(arity,command)||rest.length!==arity[command])throw new Error(USAGE);
  const database=process.env.WP_DB,network=process.env.WP_NETWORK as Network;
  if(!database||!['preprod','devnet'].includes(network))throw new Error(USAGE);
  process.umask(0o077);
  const store=openStore(database);
  try{
    const pepper=loadSecret(database+'.key',{create:true});
    const clock=()=>BigInt(Date.now());
    const auth=createAuth(store,pepper,clock);
    const owner=createOwnerActivity({store,pepper,network,activity:()=>({items:[],nextCursor:null})});
    if(command==='register-account')console.log(owner.registerAccount(parseJson(readFileSync(rest[0],'utf8'))));
    else if(command==='add-principal')auth.registerPrincipal(rest[0],rest[1],rest[2].split(','));
    else if(command==='issue-token'){
      // The token goes only to a new private file, never to the terminal or a log.
      const fd=openSync(rest[1],'wx',0o600);
      try{const {tokenId,token}=auth.issueToken(rest[0]);writeSync(fd,token);console.log(`Issued token ${tokenId}`);}
      finally{closeSync(fd);}
    }
    else if(command==='revoke-token'){if(!auth.revokeToken(rest[0]))throw new Error('No active token with that ID');}
    else console.log(`One-time pairing code (10 minutes): ${owner.createPairingCode(rest[0])}`);
  }finally{store.close();}
}

try{run(process.argv.slice(2));}
catch(error){console.error(error instanceof Error?error.message:'Command failed');process.exitCode=1;}
