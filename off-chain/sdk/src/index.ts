import type {GatewayPort,LiveConfig} from '@warppact/v1';
import {openLive,ContractError} from '@warppact/v1';
export type {Account,ErrorCode,ErrorEnvelope,GatewayPort,Intent,Operation,Permissions,Policy,Preview,Receipt,Resource} from '@warppact/v1';
export {ContractError,parseQuantity,resourceBytes,verifyReceipt} from '@warppact/v1';
export {createClient,isSettled} from './client.js';
export type {CallOptions,ClientOptions,WaitOptions,WarpPactClient} from './client.js';
export {WarpPactError} from './errors.js';
export function inject(gateway:GatewayPort):GatewayPort {return gateway;}
/** The SDK holds no ledger provider; reach a gateway with createClient. This entry stays closed. */
export async function startLive(config:LiveConfig):Promise<never> {
 await openLive(config);throw new ContractError('PROVIDER_UNAVAILABLE','The SDK has no provider-backed live entry; use createClient');
}
