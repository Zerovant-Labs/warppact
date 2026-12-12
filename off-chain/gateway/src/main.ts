// Operator commands for the local gateway database. Run by a human, never by an agent runtime.
import {closeSync,lstatSync,openSync,readFileSync,statSync,writeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ContractError,parseJson} from '@warppact/v1';
import type {Network} from '@warppact/v1';
import {createAuth,loadSecret} from './auth.js';
import {createOwnerActivity} from './owner-activity.js';
import {createDirectMerchant,startGateway} from './index.js';
import {createIpcSecret,createSignerClient,prepareSignerEnvironment,type SignerLayout} from './signer-ipc.js';
import {startSignerWorker} from './signer-worker.js';
import {openStore} from './store.js';
import type {EraProfile,SignerAccount} from '@warppact/engine';

const USAGE=`Usage (set WP_DB and WP_NETWORK):
  register-account <descriptor.json>
  add-principal <principalId> <accountId> <read,preview,pay>
  issue-token <principalId> <new-token-file>
  revoke-token <tokenId>
  pair <accountId>
  create-ipc-secret <new-file>   as the signer user, in its 02750 directory (no database needed)
  serve              as the gateway user; also needs BLOCKFROST_PROJECT_ID, WP_SIGNER_SOCKET, WP_RUNTIME_DIR, WP_GATEWAY_PORT, WP_WEB_PORT
  signer             as the signer user; needs WP_NETWORK, WP_SIGNER_SOCKET, WP_RUNTIME_DIR, WP_DELEGATE_KEY_FILE`;

// Reviewed pins, the same as release/frontend.mjs: Preprod identity, a fixed checkpoint and the G1 blueprint.
const PREPROD={network:'preprod' as const,baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',
  genesisHash:'162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',
  checkpoint:{height:'5215715',hash:'a31c9616f0eb18b62f738b160c0bff1036f2713a7ca5ab00108773d995bcf5d4'},
  genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},
  era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'120'}};
const BLUEPRINT_HASH='ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae';
const BLUEPRINT=fileURLToPath(new URL('../../../blueprint/warppact-v1.json',import.meta.url));

/** Public settings written by `signer-launch.mjs config` after the owner's Set. Both roles read the same file. */
type SignerConfig={layout:SignerLayout;accounts:Record<string,SignerAccount>;pool:{feeRefs:string[];collateralRef:string};era:EraProfile};

function settings<K extends string>(...names:K[]):Record<K,string> {
  const missing=names.filter(name=>!process.env[name]?.trim());
  if(missing.length)throw new Error(`PROVIDER_UNAVAILABLE: live settings are missing: ${missing.join(', ')}`);
  if(process.env.WP_NETWORK!=='preprod')throw new Error('NETWORK_MISMATCH: live commands run on preprod only');
  return Object.fromEntries(names.map(name=>[name,process.env[name]!.trim()])) as Record<K,string>;
}

function signerConfig(runtimeDir:string,socketPath:string):SignerConfig {
  const path=join(runtimeDir,'signer-config.json'),stat=lstatSync(path);
  const owners=[0,process.getuid!(),statSync(dirname(socketPath)).uid];
  if(!stat.isFile()||(stat.mode&0o022)!==0||!owners.includes(stat.uid))throw new Error('signer-config.json must be a regular file that other users cannot write');
  const config=parseJson(readFileSync(path,'utf8')) as SignerConfig;
  if(socketPath!==join(config.layout.directory,'signer.sock'))throw new Error('WP_SIGNER_SOCKET must be signer.sock inside the configured signer directory');
  return config;
}

const statusSocket=(socketPath:string)=>join(dirname(socketPath),'signer-status.sock');
const onStop=(close:()=>Promise<void>)=>{
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>void close().then(()=>process.exit(0),()=>process.exit(1)));
};

async function signer():Promise<void> {
  const env=settings('WP_NETWORK','WP_SIGNER_SOCKET','WP_RUNTIME_DIR','WP_DELEGATE_KEY_FILE'),socketPath=env.WP_SIGNER_SOCKET;
  const {layout,accounts,pool,era}=signerConfig(env.WP_RUNTIME_DIR,socketPath);
  const {ipcSecret,delegateKey}=prepareSignerEnvironment('signer',layout);
  const {createDelegateSigner,serveSignerStatus}=await import('@warppact/engine');
  const clock=()=>BigInt(Date.now());
  let backend;
  try{backend=createDelegateSigner({delegateKey:delegateKey!,accounts,pool,era,clock});}finally{delegateKey!.fill(0);}
  // The worker listens first: it refuses a second signer, so the status socket is never taken over.
  const worker=await startSignerWorker({socketPath,secret:ipcSecret,backend,accounts:new Set(Object.keys(accounts)),clock,socketMode:0o660});
  let status:{close():Promise<void>};
  try{status=await serveSignerStatus({socketPath:statusSocket(socketPath),secret:ipcSecret,backend,clock,socketMode:0o660});}
  catch(error){await worker.close();throw error;}
  onStop(async()=>{await status.close();await worker.close();});
  const now=backend.status();
  console.log(now.state==='BUSY'?`Signer quarantine started; BUSY until ${new Date(Number(now.quarantineEndsAtMs)).toISOString()}`:'Signer READY');
  void backend.quarantineEnded.then(()=>console.log('Signer quarantine ended; READY'));
}

async function serve():Promise<void> {
  const env=settings('WP_DB','WP_NETWORK','BLOCKFROST_PROJECT_ID','WP_SIGNER_SOCKET','WP_RUNTIME_DIR','WP_GATEWAY_PORT','WP_WEB_PORT');
  const [port,webPort]=[env.WP_GATEWAY_PORT,env.WP_WEB_PORT].map(Number);
  if(![port,webPort].every(p=>Number.isInteger(p)&&p>0&&p<65536)||port===webPort)throw new Error('WP_GATEWAY_PORT and WP_WEB_PORT must be two different ports');
  const socketPath=env.WP_SIGNER_SOCKET,config=signerConfig(env.WP_RUNTIME_DIR,socketPath);
  const {ipcSecret:secret}=prepareSignerEnvironment('gateway',config.layout);
  const [entry,...others]=Object.entries(config.accounts);
  if(!entry||others.length)throw new Error('The delegate pool serves exactly one account');
  const {createBlockfrostProvider,createScriptSource,querySignerStatus}=await import('@warppact/engine');
  const provider=createBlockfrostProvider({...PREPROD,projectId:env.BLOCKFROST_PROJECT_ID});
  const directMerchant=await createDirectMerchant({directory:join(dirname(env.WP_DB),'merchant'),provider});
  const scripts=await createScriptSource({blueprint:readFileSync(BLUEPRINT,'utf8'),blueprintHash:BLUEPRINT_HASH,network:'preprod',genesisHash:PREPROD.genesisHash});
  process.umask(0o077);
  const store=openStore(env.WP_DB,{exclusive:true});
  try{
    const service=await startGateway({store,pepper:loadSecret(env.WP_DB+'.key',{create:true}),provider,scripts,era:PREPROD.era,
      signer:{...createSignerClient({socketPath,secret}),status:()=>querySignerStatus({socketPath:statusSocket(socketPath),secret})},
      pool:{...config.pool,accountId:entry[0],delegateKeyHash:entry[1].delegateKeyHash},
      onReadiness:reason=>console.log(`${new Date().toISOString()} ${reason?`Gateway not ready: ${reason}`:'Gateway ready'}`),
      directMerchant,port,consoleOrigin:`http://127.0.0.1:${webPort}`});
    onStop(async()=>{await service.close();store.close();});
    console.log(`Gateway on http://127.0.0.1:${service.port} for ${entry[0]}`);
  }catch(error){store.close();throw error;}
}

async function run(args:string[]):Promise<void> {
  const [command,...rest]=args;
  const arity:Record<string,number>={'register-account':1,'add-principal':3,'issue-token':2,'revoke-token':1,pair:1};
  if(rest.length===0&&command==='serve')return serve();
  if(rest.length===0&&command==='signer')return signer();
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

run(process.argv.slice(2)).catch(error=>{
  console.error(error instanceof ContractError?`${error.code}: ${error.message}`:error instanceof Error?error.message:'Command failed');
  process.exit(1);
});
