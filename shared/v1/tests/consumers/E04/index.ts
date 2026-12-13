import type {WalletPort,CommercePort,GatewayPort,Operation,Intent} from '../../../src/index.js';
export async function consume(wallet:WalletPort,commerce:CommercePort,gateway:GatewayPort,id:string,intent:Intent,key:string):Promise<Operation> {
 await wallet.read(id);await commerce.quote('report-v1',key);return gateway.requestPayment(id,intent,key);
}
