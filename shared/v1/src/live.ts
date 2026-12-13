import {ContractError} from './models.js';
import type {ProviderPort} from './ports.js';
import {parameterData} from './abi.js';
export type LiveConfig={network?:string;manifest?:{network:string;genesisHash:string};credentialsReady?:boolean;fundedInput?:string;provider?:ProviderPort};
export function requireLive(config:LiveConfig):ProviderPort {
  if(!['devnet','preprod'].includes(config.network??'')||!config.manifest||!config.credentialsReady||!config.fundedInput||!config.provider)throw new ContractError('PROVIDER_UNAVAILABLE','Live configuration is incomplete');
  if(!/^[0-9a-f]{64}$/.test(config.manifest.genesisHash)||!/^[0-9a-f]{64}$/.test(config.provider.genesisHash))throw new ContractError('NETWORK_MISMATCH','Invalid genesis identity');
  parameterData('00'.repeat(28),config.fundedInput);
  if(config.provider.network!==config.network||config.manifest.network!==config.network||config.manifest.genesisHash!==config.provider.genesisHash)throw new ContractError('NETWORK_MISMATCH','Provider and manifest do not match');
  return config.provider;
}
export async function openLive(config:LiveConfig):Promise<ProviderPort> {
  const provider=requireLive(config);let health;
  try{health=await provider.health();}catch{throw new ContractError('PROVIDER_UNAVAILABLE','Live provider is unavailable');}
  if(!health.ready)throw new ContractError('PROVIDER_UNAVAILABLE','Live provider is unavailable');
  if(health.genesisHash!==provider.genesisHash)throw new ContractError('NETWORK_MISMATCH','Provider genesis mismatch');return provider;
}
