import type {WalletPort,CommercePort,GatewayPort,LiveConfig,Descriptor} from '@warppact/v1';
import {openLive,ContractError,enterpriseAddress,schemas} from '@warppact/v1';
import type {ConstructionProvider,EraProfile,ScriptSource,SignerStatus} from '@warppact/engine';
import {createAuth} from './auth.js';
import {createGateway} from './operations.js';
import {createOwnerActivity} from './owner-activity.js';
import {refuse} from './reconcile.js';
import {createGatewayServer} from './server.js';
import type {Store} from './store.js';
export type {WalletPort,CommercePort,GatewayPort} from '@warppact/v1';
export {openStore,type Store} from './store.js';
export {createAuth,authorize,loadSecret,readSecretFile,writeSecretFile,type Principal,type Scope,type SecretAccess} from './auth.js';
export {createGateway,type Gateway,type GatewayOptions} from './operations.js';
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

export type GatewayServiceOptions=Omit<LiveWalletOptions,'signer'|'descriptors'|'clock'>&{
  clock?:()=>bigint;
  pepper:Buffer;era:Pick<EraProfile,'zeroTimeMs'|'zeroSlot'|'slotLengthMs'>;
  signer:(Pick<WalletPort,'authorizePay'>&{status():Promise<SignerStatus>})|null;
  commerce?:CommercePort|null;
  /** Loopback port; 0 picks a free one. */
  port:number;
  /** Exact origin of the owner console. Without it there are no owner routes. */
  consoleOrigin?:string;
  intervalMs?:number;settledIntervalMs?:number;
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
  const gateway=createGateway({store,wallet,commerce:options.commerce??null,network,clock,
    settledIntervalMs:options.settledIntervalMs??600000,
    slotTimeMs:slot=>BigInt(era.zeroTimeMs)+(slot-BigInt(era.zeroSlot))*BigInt(era.slotLengthMs),
    health:async()=>(await provider.health()).ready===true&&(!pool||signer!==null&&(await signer.status()).state==='READY')});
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
