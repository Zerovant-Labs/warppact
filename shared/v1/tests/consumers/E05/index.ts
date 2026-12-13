import type {GatewayPort,Account,Receipt} from '../../../src/index.js';
export async function consume(client:GatewayPort,id:string,opId:string):Promise<[Account,Receipt]> {
 return [await client.getAccount(id),await client.getReceipt(id,opId)];
}
