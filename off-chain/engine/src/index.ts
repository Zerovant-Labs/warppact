import type {WalletPort,OwnerPort,ProviderPort,LiveConfig} from '@warppact/v1';
import {openLive,ContractError,schemas,parseQuantity,type Descriptor} from '@warppact/v1';
import {decodeAccount} from './account.js';
import {readSnapshot,type AccountProvider} from './provider.js';
import {paymentPreview} from './payment.js';
export type {WalletPort,OwnerPort,ProviderPort} from '@warppact/v1';
export {decodeDatum} from './codec.js';
export {decodeAccount} from './account.js';
export {accountTransition,accountDatum} from './transaction.js';
export {validityWindow} from './time.js';
export type {EraProfile,ValidityWindow} from './time.js';
export {createOwnerHandler} from './owner-server.js';
export {createScriptSource} from './descriptor.js';
export type {ScriptInstance,ScriptSource} from './descriptor.js';
export {buildUnsigned} from './mesh.js';
export {createEngineRuntime} from './owner.js';
export type {ConstructionProvider,ConstructionContext,RuntimeOptions} from './owner.js';
export {createBlockfrostProvider,ProviderFailure,scrubReason} from './blockfrost.js';
export type {BlockfrostConfig,BlockfrostProfile,ProviderDiagnostic,SubmitOutcome,SubmitResult,RetryConfig} from './blockfrost.js';
export {listenOwner} from './owner-server.js';
export {startRecovery} from './recovery.js';
export type {RecoveryConfig} from './recovery.js';
export {createDelegateSigner,serveSignerStatus,querySignerStatus} from './signer.js';
export type {DelegateSignerConfig,DelegateSignerBackend,SignerAccount,SignerStatus,SignerStatusOptions} from './signer.js';
export type {AccountProvider,AccountSnapshot,AccountOutput} from './provider.js';
export function inject(wallet:WalletPort):WalletPort {return wallet;}
export type DelegateSigner=Pick<WalletPort,'authorizePay'>;
export type EngineOptions={provider:AccountProvider;signer:DelegateSigner|null;descriptors:Descriptor[];clock:()=>bigint};
export function createWalletEngine(options:EngineOptions):WalletPort {
 const descriptors=new Map<string,Descriptor>();
 for (const input of options.descriptors) {
  const descriptor=structuredClone(schemas.descriptor.parse(input));
  if (descriptors.has(descriptor.accountId)) throw new ContractError('INVALID_INPUT','Duplicate descriptor');
  descriptors.set(descriptor.accountId,descriptor);
 }
 const unavailable=async():Promise<never>=>{throw new ContractError('PROVIDER_UNAVAILABLE','Transaction integration is unavailable');};
 const read:WalletPort['read']=async id=>{
  if (typeof id!=='string' || !/^(preprod|devnet):[0-9a-f]{56}\.5750$/.test(id)) throw new ContractError('INVALID_INPUT','Invalid account identity');
  if (!id.startsWith(options.provider.network+':')) throw new ContractError('NETWORK_MISMATCH','Account network mismatch');
  const descriptor=descriptors.get(id);
  if (!descriptor) throw new ContractError('NOT_FOUND','Account descriptor not registered');
  const snapshot=await readSnapshot(options.provider,descriptor);
  const now=options.clock();parseQuantity(now.toString());
  return decodeAccount(descriptor,snapshot,now);
 };
 return {read,async preview(id,intent,quote){return paymentPreview(await read(id),intent,quote,options.clock());},
  async buildPay(input,expectedRef){
   const preview=schemas.preview.parse(input);
   const account=await read(preview.accountId);
   if (expectedRef!==account.stateRef || preview.stateRef!==account.stateRef || options.clock()>=BigInt(preview.expiresAtMs)) {
    throw new ContractError('STALE_STATE','Payment requires a new preview');
   }
   paymentPreview(account,{kind:'direct',amount:preview.amount,payTo:preview.payTo,asset:preview.asset},null,options.clock());
   return unavailable();
  },authorizePay:unavailable,submitDirect:unavailable,observe:unavailable};
}
export async function startLive(config:LiveConfig):Promise<never> {
 await openLive(config);throw new ContractError('PROVIDER_UNAVAILABLE','E02 implementation is not yet available');
}
