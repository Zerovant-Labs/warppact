import type {WalletPort,CommercePort,GatewayPort,LiveConfig} from '@warppact/v1';
import {openLive,ContractError} from '@warppact/v1';
export type {WalletPort,CommercePort,GatewayPort} from '@warppact/v1';
export {openStore,type Store} from './store.js';
export {createAuth,authorize,loadSecret,readSecretFile,writeSecretFile,type Principal,type Scope,type SecretAccess} from './auth.js';
export {createGateway,type Gateway,type GatewayOptions} from './operations.js';
export {createGatewayServer,type ServerOptions} from './server.js';
export {createOwnerActivity,type OwnerActivity} from './owner-activity.js';
export {createSignerClient,createIpcSecret,prepareSignerEnvironment,type SignerLayout,type ProcessIdentity} from './signer-ipc.js';
export {startSignerWorker,type SignerBackend,type SignerWorkerOptions} from './signer-worker.js';
export function inject(wallet:WalletPort,commerce:CommercePort,gateway:GatewayPort):{wallet:WalletPort;commerce:CommercePort;gateway:GatewayPort} {return {wallet,commerce,gateway};}
export async function startLive(config:LiveConfig):Promise<never> {
 await openLive(config);throw new ContractError('PROVIDER_UNAVAILABLE','E04 live provider integration is not yet available');
}
