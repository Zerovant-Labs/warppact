import {ContractError,enterpriseAddress,schemas,type Descriptor} from '@warppact/v1';
import {createBlockfrostProvider,type BlockfrostConfig} from './blockfrost.js';
import {createScriptSource} from './descriptor.js';
import {createEngineRuntime} from './owner.js';
import {listenOwner} from './owner-server.js';

// Standalone owner recovery: composes only an independent chain provider, the pinned Aiken
// script source and the owner runtime behind the loopback owner listener. It has no gateway,
// database, agent token or delegate signer; every ledger action still needs the owner's CIP-30
// signature, assembled and submitted from the owner's own browser wallet.
export type RecoveryConfig={provider:BlockfrostConfig;blueprint:string;blueprintHash:string;ownerKeyHash:string;descriptors:Descriptor[];
  operatorCode:string;port?:number;browserBundle?:string;clock?:()=>bigint};
export async function startRecovery(config:RecoveryConfig) {
  enterpriseAddress(config.ownerKeyHash);
  const descriptors=config.descriptors.map(input=>structuredClone(schemas.descriptor.parse(input)));
  if (descriptors.some(d=>d.ownerKeyHash!==config.ownerKeyHash)) throw new ContractError('SCOPE_DENIED','Recovery descriptors must belong to this owner');
  const provider=createBlockfrostProvider(config.provider);
  if (descriptors.some(d=>!d.accountId.startsWith(provider.network+':') || d.genesisHash!==provider.genesisHash)) throw new ContractError('NETWORK_MISMATCH','Descriptor network does not match the provider profile');
  const scripts=await createScriptSource({blueprint:config.blueprint,blueprintHash:config.blueprintHash,network:provider.network,genesisHash:provider.genesisHash});
  const clock=config.clock??(()=>BigInt(Date.now()));
  const runtime=createEngineRuntime({ownerKeyHash:config.ownerKeyHash,provider,scripts,descriptors,clock,signer:null,delegateFunds:null});
  const service=await listenOwner({port:config.port,network:provider.network,ownerKeyHash:config.ownerKeyHash,operatorCode:config.operatorCode,
    owner:runtime.owner,descriptors,clock,discover:runtime.discover,descriptorForDraft:runtime.descriptorForDraft,health:runtime.health,
    ...(config.browserBundle===undefined?{}:{browserBundle:config.browserBundle})});
  return {origin:service.origin,close:service.close,owner:runtime.owner};
}
