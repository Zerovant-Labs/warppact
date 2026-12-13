import type {WalletPort,CommercePort,Quote,MerchantResult} from '../../../src/index.js';
export async function consume(wallet:WalletPort,commerce:CommercePort,id:string,quote:Quote):Promise<MerchantResult> {
 const preview=await wallet.preview(id,{kind:'x402',resourceId:'report-v1',maxAmount:quote.amount},quote);
 const draft=await wallet.buildPay(preview,preview.stateRef);return commerce.pay(quote,await wallet.authorizePay(draft,preview));
}
