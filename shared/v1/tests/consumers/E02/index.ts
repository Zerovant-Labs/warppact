import type {WalletPort,OwnerPort,Account,Draft,Preview} from '../../../src/index.js';
export async function consume(wallet:WalletPort,owner:OwnerPort,id:string,preview:Preview):Promise<[Account,Draft,string]> {
 const account=await wallet.read(id);const draft=await wallet.buildPay(preview,account.stateRef);
 return [account,draft,await owner.assemble(draft,'80')];
}
