import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,writeSync} from 'node:fs';
import {join} from 'node:path';
import type {WalletPort,CommercePort,GatewayPort,LiveConfig,Descriptor,Quote,Resource} from '@warppact/v1';
import {openLive,ContractError,enterpriseAddress,parseJson,schemas} from '@warppact/v1';
import type {ConstructionProvider,EraProfile,ScriptSource,SignerStatus} from '@warppact/engine';
import {createAuth} from './auth.js';
import {createGateway} from './operations.js';
import {createOwnerActivity} from './owner-activity.js';
import {refuse,timed,type DirectMerchant} from './reconcile.js';
import {createGatewayServer} from './server.js';
import type {Store} from './store.js';
export type {WalletPort,CommercePort,GatewayPort} from '@warppact/v1';
export {openStore,type Store} from './store.js';
export {createAuth,authorize,loadSecret,readSecretFile,writeSecretFile,type Principal,type Scope,type SecretAccess} from './auth.js';
export {createGateway,type Gateway,type GatewayOptions} from './operations.js';
export type {DirectMerchant} from './reconcile.js';
export {createGatewayServer,type ServerOptions} from './server.js';
export {createOwnerActivity,type OwnerActivity} from './owner-activity.js';
export {createSignerClient,createIpcSecret,prepareSignerEnvironment,type SignerLayout,type ProcessIdentity} from './signer-ipc.js';
export {startSignerWorker,type SignerBackend,type SignerWorkerOptions} from './signer-worker.js';
export function inject(wallet:WalletPort,commerce:CommercePort,gateway:GatewayPort):{wallet:WalletPort;commerce:CommercePort;gateway:GatewayPort} {return {wallet,commerce,gateway};}

const MAX_FEE_REFS=8;
const MAX_FLOAT=10000000n; // lovelace: all live delegate fee inputs plus the collateral

/** The delegate's operating inputs: the same references the signer was started with. They serve one account. */
export type DelegatePool={accountId:string;delegateKeyHash:string;feeRefs:readonly string[];collateralRef:string};
export type LiveWalletOptions={
  store:Store;provider:ConstructionProvider;scripts:ScriptSource;descriptors:readonly Descriptor[];
  signer:Pick<WalletPort,'authorizePay'>|null;
  /** Null serves reads and previews only. */
  pool:DelegatePool|null;
  clock:()=>bigint;
};

/**
 * The engine's wallet behind the V1 port, plus what only the gateway knows: which pool input is
 * still unspent, and the durable validity bound and bytes of attempts made before a restart.
 */
export async function createLiveWallet(options:LiveWalletOptions):Promise<WalletPort> {
  const {store,provider,pool,clock}=options;
  const {createEngineRuntime}=await import('@warppact/engine');
  if(pool&&(pool.feeRefs.length===0||pool.feeRefs.length>MAX_FEE_REFS||new Set([...pool.feeRefs,pool.collateralRef]).size!==pool.feeRefs.length+1||
    !options.descriptors.some(d=>d.accountId===pool.accountId))){
    throw new ContractError('INVALID_INPUT','The delegate pool needs 1 to 8 fee inputs, a separate collateral and a registered account');
  }
  // The engine reads this object when it builds, so each build gets the input chosen for it.
  const funds={feeRefs:[] as string[],collateralRef:pool?.collateralRef??''};
  const wallets=new Map(options.descriptors.map(descriptor=>[descriptor.accountId,createEngineRuntime({
    ownerKeyHash:descriptor.ownerKeyHash,descriptors:[descriptor],provider,scripts:options.scripts,clock,signer:options.signer,
    delegateFunds:descriptor.accountId===pool?.accountId?funds:null}).wallet]));
  const walletOf=(accountId:string):WalletPort=>{
    const wallet=wallets.get(accountId);
    if(!wallet)throw refuse('NOT_FOUND');
    return wallet;
  };

  /**
   * Re-reads the pool and returns its largest unspent fee input. There is no input to reserve for
   * another payment: the pool serves one account, and an account has one unresolved attempt.
   */
  async function feeInput({delegateKeyHash,feeRefs,collateralRef}:DelegatePool):Promise<string> {
    const address=enterpriseAddress(delegateKeyHash);
    const live:{ref:string;lovelace:bigint}[]=[];
    for(const ref of [collateralRef,...feeRefs]){
      try{
        const [utxo]=await provider.resolve([ref]);
        if(utxo.address!==address||utxo.datum||utxo.script||Object.keys(utxo.value).join()!=='lovelace')throw refuse('COST_LIMIT');
        live.push({ref,lovelace:utxo.value.lovelace});
      }catch(error){
        // Spent, which is how a fee input ends. Anything else stops the payment.
        if(!(error instanceof ContractError)||error.code!=='STALE_STATE')throw error;
      }
    }
    const fees=live.filter(u=>u.ref!==collateralRef);
    if(fees.length===live.length||fees.length===0)throw refuse('PROVIDER_UNAVAILABLE');
    if(live.reduce((sum,u)=>sum+u.lovelace,0n)>MAX_FLOAT)throw refuse('COST_LIMIT');
    return fees.reduce((best,u)=>u.lovelace>best.lovelace?u:best).ref;
  }

  // Signed by this process and not handed over yet. The engine sends those itself, once.
  const unsent=new Map<string,WalletPort>();
  return {
    async read(accountId){return walletOf(accountId).read(accountId);},
    async preview(accountId,intent,quote){return walletOf(accountId).preview(accountId,intent,quote);},
    async buildPay(preview,expectedRef){
      const wallet=walletOf(preview.accountId);
      if(!pool||preview.accountId!==pool.accountId)throw refuse('PROVIDER_UNAVAILABLE');
      funds.feeRefs=[await feeInput(pool)];
      return wallet.buildPay(preview,expectedRef);
    },
    async authorizePay(draft,preview){
      const wallet=walletOf(preview.accountId),attempt=await wallet.authorizePay(draft,preview);
      unsent.set(attempt.txId,wallet);
      return attempt;
    },
    async submitDirect(attempt){
      const first=unsent.get(attempt.txId);
      if(first){unsent.delete(attempt.txId);return first.submitDirect(attempt);}
      // A replay: only the bytes this gateway committed, which the ledger can accept at most once.
      const row=store.get("SELECT signed_cbor FROM operations WHERE tx_id=? AND mode='direct'",attempt.txId);
      if(!row||row.signed_cbor!==attempt.signedCborHex)throw refuse('SCOPE_DENIED');
      if(!provider.submit)throw refuse('PROVIDER_UNAVAILABLE');
      return provider.submit(attempt.signedCborHex);
    },
    async observe(txId,stateRef){
      if(!provider.observe)throw refuse('PROVIDER_UNAVAILABLE');
      // The engine forgets validity bounds on restart; without one an expired attempt could never be released.
      const row=store.get('SELECT valid_to_slot FROM operations WHERE tx_id=? AND input_ref=?',txId,stateRef);
      return provider.observe(txId,stateRef,row?.valid_to_slot??null);
    },
  };
}

export type DirectMerchantOptions={
  /** Private to the merchant side and apart from the gateway database. Created with mode 0700. */
  directory:string;
  /** The report sold is the Preprod protocol parameters read here. */
  provider:Pick<ConstructionProvider,'network'|'context'|'observe'>;
  clock?:()=>bigint;
};

/**
 * E03's reference merchant for direct ADA payments (decision D13), run in this process. One directory per
 * purchase holds the resource frozen before signing, the claiming transaction and E03's delivery record.
 * E03's `deliverDirect` decides the release from its own chain read.
 */
export async function createDirectMerchant(options:DirectMerchantOptions):Promise<DirectMerchant> {
  const {createParameterReport,createQuote,deliverDirect,PROBE_TERMS}=await import('@warppact/commerce');
  const clock=options.clock??(()=>BigInt(Date.now())),{payTo,amount}=PROBE_TERMS,{provider}=options,{observe}=provider;
  if(provider.network!=='preprod')throw new ContractError('NETWORK_MISMATCH','The reference merchant sells on Preprod only');
  if(!observe)throw new ContractError('PROVIDER_UNAVAILABLE','The merchant needs a provider that observes transactions');
  const home=(purchaseId:string)=>join(options.directory,purchaseId);
  /** Whole or absent, also after a crash. */
  const write=(path:string,value:unknown)=>{
    const fd=openSync(path+'.tmp','w',0o600);
    try{writeSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(path+'.tmp',path);
  };
  const read=(path:string)=>parseJson(readFileSync(path,'utf8')) as any;
  return {
    payTo,amount,
    async quote(purchaseId){
      const {point,environment:{params}}=await provider.context();
      if(!params)throw refuse('PROVIDER_UNAVAILABLE');
      const report=createParameterReport({network:'preprod',point,parameters:{maxTxSize:String(params.maxTxSize),
        minFeeCoefficient:String(params.minFeeA),minFeeConstant:String(params.minFeeB),coinsPerUtxoByte:String(params.coinsPerUtxoSize)}});
      const quote=createQuote(purchaseId,{payTo,amount},clock());
      mkdirSync(home(purchaseId),{recursive:true,mode:0o700});
      const path=join(home(purchaseId),'direct.quote.json');
      if(!existsSync(path))write(path,{quote,resource:report.resource,resourceHash:report.resourceHash});
      return schemas.quote.parse(read(path).quote);
    },
    async release(purchaseId,{txId,inputRef,validToSlot}){
      const directory=home(purchaseId),marker=join(directory,'direct.json');
      const frozen=read(join(directory,'direct.quote.json')) as {quote:Quote;resource:Resource;resourceHash:string};
      // The first transaction keeps the purchase; deliverDirect refuses any other.
      if(!existsSync(marker))write(marker,{path:'direct',purchaseId,payTo:frozen.quote.payTo,amount:frozen.quote.amount,
        txId,inputRef,validToSlot,resourceHash:frozen.resourceHash,atMs:clock().toString()});
      const {delivered,resourceHash,resource}=await deliverDirect(observe,directory,frozen,txId);
      return schemas.merchantResult.parse({purchaseId,txId,state:delivered?'delivered':'pending',
        resourceHash:delivered?resourceHash:null,resource});
    },
  };
}

/** Why `/health` says `ready:false`. The V1 answer has no field for it, so it goes to the operator only. */
export type NotReady='provider_timeout'|'provider_unavailable'|'network_mismatch'|'signer_busy'|'signer_unavailable';
export type ReadinessOptions={
  probe:()=>Promise<{ready:boolean}>;
  /** Null when nothing is signed here. */
  signerStatus:(()=>Promise<{state:string}>)|null;
  /** Called when the answer changes; null means ready. */
  onChange?:(reason:NotReady|null)=>void;
  deadlineMs?:number;freshMs?:number;now?:()=>number;
};

/**
 * The provider check is several reads in a row, each with retries, so one slow answer is no evidence of an
 * outage. The deadline leaves room for retries and stays below the console's 15 s. A read that is later
 * still counts for the next caller, and meanwhile a good answer of the last minute stands. A refusal
 * clears that answer. The signer is asked every time. Payments do not rely on any of this.
 */
export function createReadiness(options:ReadinessOptions):()=>Promise<boolean> {
  const {deadlineMs=12000,freshMs=60000,now=()=>performance.now()}=options;
  let reading:Promise<NotReady|null>|null=null,goodAt:number|null=null,last:NotReady|null|undefined;
  const read=()=>reading??=(async():Promise<NotReady|null>=>{
    try{
      if((await options.probe()).ready!==true)throw refuse('PROVIDER_UNAVAILABLE');
      goodAt=now();
      return null;
    }catch(error){
      goodAt=null;
      return error instanceof ContractError&&error.code==='NETWORK_MISMATCH'?'network_mismatch':'provider_unavailable';
    }
  })().finally(()=>{reading=null;});
  const provider=()=>timed(read(),deadlineMs).catch(():NotReady|null=>goodAt!==null&&now()-goodAt<=freshMs?null:'provider_timeout');
  const signer=async():Promise<NotReady|null>=>{
    if(!options.signerStatus)return null;
    try{return (await timed(options.signerStatus(),Math.min(deadlineMs,5000))).state==='READY'?null:'signer_busy';}
    catch{return 'signer_unavailable';}
  };
  return async()=>{
    const [chain,signing]=await Promise.all([provider(),signer()]),reason=chain??signing;
    if(reason!==last)options.onChange?.(last=reason);
    return reason===null;
  };
}

export type GatewayServiceOptions=Omit<LiveWalletOptions,'signer'|'descriptors'|'clock'>&{
  clock?:()=>bigint;
  pepper:Buffer;era:Pick<EraProfile,'zeroTimeMs'|'zeroSlot'|'slotLengthMs'>;
  signer:(Pick<WalletPort,'authorizePay'>&{status():Promise<SignerStatus>})|null;
  commerce?:CommercePort|null;
  directMerchant?:DirectMerchant|null;
  /** Loopback port; 0 picks a free one. */
  port:number;
  /** Exact origin of the owner console. Without it there are no owner routes. */
  consoleOrigin?:string;
  intervalMs?:number;settledIntervalMs?:number;
  onReadiness?:ReadinessOptions['onChange'];
};

/** Runs the gateway over the real wallet for every account registered in its database. */
export async function startGateway(options:GatewayServiceOptions) {
  const {store,pepper,provider,era,signer,pool}=options;
  const clock=options.clock??(()=>BigInt(Date.now()));
  const {network}=provider;
  const descriptors=store.all('SELECT descriptor FROM accounts ORDER BY account_id').map(row=>schemas.descriptor.parse(JSON.parse(row.descriptor)));
  if(descriptors.length===0)throw new ContractError('INVALID_INPUT','No account is registered');
  if(descriptors.some(d=>d.genesisHash!==provider.genesisHash||!d.accountId.startsWith(network+':')))
    throw new ContractError('NETWORK_MISMATCH','A registered account belongs to another network');
  const wallet=await createLiveWallet({...options,descriptors,clock});
  const gateway=createGateway({store,wallet,commerce:options.commerce??null,directMerchant:options.directMerchant??null,network,clock,
    settledIntervalMs:options.settledIntervalMs??600000,
    slotTimeMs:slot=>BigInt(era.zeroTimeMs)+(slot-BigInt(era.zeroSlot))*BigInt(era.slotLengthMs),
    health:createReadiness({probe:()=>provider.health(),onChange:options.onReadiness,
      signerStatus:pool?async()=>{if(!signer)throw refuse('PROVIDER_UNAVAILABLE');return signer.status();}:null})});
  const activity=createOwnerActivity({store,pepper,network,clock,activity:gateway.activity});
  const server=createGatewayServer({gateway,auth:createAuth(store,pepper,clock),
    ...(options.consoleOrigin?{owner:{activity,origin:options.consoleOrigin}}:{})});
  const port=await server.listen(options.port);
  const stop=gateway.start(options.intervalMs??20000);
  return {gateway,port,async close():Promise<void>{await server.close();await stop();}};
}

export async function startLive(config:LiveConfig&{gateway?:GatewayServiceOptions}) {
  const provider=await openLive(config);
  if(!config.gateway)throw new ContractError('PROVIDER_UNAVAILABLE','Gateway settings are required');
  if(config.gateway.provider!==provider)throw new ContractError('NETWORK_MISMATCH','The gateway needs the verified provider');
  return startGateway(config.gateway);
}
