import {ContractError,addressBytes,enterpriseAddress,parseQuantity,type Account,type Descriptor,type Network,type OwnerAction,type OwnerBuildResult,type OwnerPort,type Quantity} from '@warppact/v1';
import {h,amount,code,field,list,stats,notice,formatUtc,formatAda,input,adaValue,loading,errorPanel,errorCode,announce,type Input} from './ui.js';
import {href} from './routes.js';

// Minimal CIP-30 surface used by the console. Wallet objects are untrusted input.
export interface Cip30Api {
 getNetworkId():Promise<number>;
 getChangeAddress():Promise<string>;
 getUtxos(...args:unknown[]):Promise<string[]|null|undefined>;
 getCollateral?(...args:unknown[]):Promise<string[]|null|undefined>;
 signTx(tx:string,partialSign?:boolean):Promise<string>;
 submitTx(tx:string):Promise<string>;
}
export type WalletInfo={key:string;name:string;apiVersion:string};
export type WalletState=
 {kind:'idle'}|{kind:'connecting';wallet:WalletInfo}|
 {kind:'connected';wallet:WalletInfo;api:Cip30Api;ownerKeyHash:string}|
 {kind:'refused';wallet:WalletInfo}|{kind:'wrongNetwork';wallet:WalletInfo}|
 {kind:'unsupported';wallet:WalletInfo}|{kind:'disconnected';wallet:WalletInfo};

type Injected={name?:unknown;apiVersion?:unknown;enable?:unknown};

export function discoverWallets(cardano:unknown):WalletInfo[] {
 if(cardano===null||typeof cardano!=='object')return [];
 const found:WalletInfo[]=[];
 for(const key of Object.keys(cardano)){
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(key))continue;
  let entry:Injected;
  try{entry=(cardano as Record<string,Injected>)[key];}catch{continue;}
  if(entry===null||typeof entry!=='object'||typeof entry.enable!=='function')continue;
  const name=typeof entry.name==='string'&&entry.name.trim()?entry.name.trim().slice(0,64):key;
  found.push({key,name,apiVersion:typeof entry.apiVersion==='string'?entry.apiVersion.slice(0,16):'unknown'});
 }
 return found.sort((a,b)=>a.name.localeCompare(b.name));
}

// Payment key hash from a CIP-30 hex address. Testnet key-payment headers only.
export function ownerKeyFromAddressHex(hex:string):string|null {
 if(typeof hex!=='string'||!/^([0-9a-f]{2})+$/i.test(hex))return null;
 const bytes=hex.toLowerCase();
 const header=parseInt(bytes.slice(0,2),16),kind=header>>4,network=header&15;
 if(network!==0)return null;
 const keyPayment=[0,2,4,6].includes(kind);
 const length=kind<=3?57:kind<=5?null:29;
 if(!keyPayment||(length!==null&&bytes.length!==length*2)||bytes.length<58)return null;
 return bytes.slice(2,58);
}

const CIP30_REFUSED=-3,CIP30_ACCOUNT_CHANGE=-4;
function cip30Code(error:unknown):number|null {
 const value=(error as {code?:unknown})?.code;
 return typeof value==='number'?value:null;
}

export async function connectWallet(cardano:unknown,wallet:WalletInfo):Promise<WalletState> {
 const entry=(cardano as Record<string,{enable:()=>Promise<Cip30Api>}>|undefined)?.[wallet.key];
 if(!entry||typeof entry.enable!=='function')return {kind:'disconnected',wallet};
 let api:Cip30Api;
 try{api=await entry.enable();}catch(error){
  return cip30Code(error)===CIP30_ACCOUNT_CHANGE?{kind:'disconnected',wallet}:{kind:'refused',wallet};
 }
 try{
  if(await api.getNetworkId()!==0)return {kind:'wrongNetwork',wallet};
  const ownerKeyHash=ownerKeyFromAddressHex(await api.getChangeAddress());
  if(!ownerKeyHash)return {kind:'unsupported',wallet};
  return {kind:'connected',wallet,api,ownerKeyHash};
 }catch(error){
  return cip30Code(error)===CIP30_REFUSED?{kind:'refused',wallet}:{kind:'disconnected',wallet};
 }
}

export function walletNotice(state:WalletState,network:Network):HTMLElement|null {
 const label=network==='preprod'?'Preprod':'the local devnet';
 switch(state.kind){
  case 'refused':return notice('warn','Connection refused',`${state.wallet.name} did not grant access. Nothing was shared or signed.`);
  case 'wrongNetwork':return notice('error','Wrong network',`${state.wallet.name} is not on a test network. Switch it to ${label} and connect again.`);
  case 'unsupported':return notice('error','Unsupported wallet address','The wallet change address is not a testnet key address, so it cannot act as an account owner.');
  case 'disconnected':return notice('warn','Wallet disconnected',`${state.wallet.name} is no longer available. Reconnect to sign owner actions.`);
  default:return null;
 }
}

export function accountCard(descriptor:Descriptor,wallet:WalletState):HTMLLIElement {
 const mine=wallet.kind==='connected'&&wallet.ownerKeyHash===descriptor.ownerKeyHash;
 const badge=wallet.kind!=='connected'?null:mine
  ?h('span',{class:'badge ok'},'Owned by connected wallet')
  :h('span',{class:'badge warn'},'Different owner key');
 const link=h('a',{href:href({name:'account',id:descriptor.accountId}),'data-link':true},'Open account');
 return h('li',{class:'card'},
  h('h3',null,'Account'),
  list(field('Account ID',code(descriptor.accountId)),field('Owner key hash',code(descriptor.ownerKeyHash)),field('Creation transaction',code(descriptor.creationTxId))),
  badge,h('p',null,link));
}

export type Authority={state:'active'|'expired'|'inactive';available:string};
export function authority(account:Account,nowMs:bigint):Authority {
 const policy=account.policy;
 if(!policy.enabled)return {state:'inactive',available:'0'};
 if(nowMs>=parseQuantity(policy.expiryMs))return {state:'expired',available:'0'};
 return {state:'active',available:account.spendable};
}

// Pay rule from 04 against the last confirmed state: 0 < a <= cap, spent + a <= ceiling, a <= principal,
// enabled and before expiry. Min-output and fees are checked by the wallet engine at request time.
// Like the engine, it answers only for a confirmed account: anything else fails closed, so a confidence value
// added later is refused until this check is taught about it.
export type PaymentCheck={ok:true;remainingAfter:string;principalAfter:string}|{ok:false;reason:string};
export function checkPayment(account:Account,nowMs:bigint,amount:bigint):PaymentCheck {
 if(account.confidence!=='confirmed')return {ok:false,reason:account.confidence==='stale'
  ?'This view could not be refreshed. Reload the account before checking a payment.'
  :'A change to this account is not confirmed yet. Wait for it to confirm on chain before checking a payment.'};
 const p=account.policy;
 if(!p.enabled||p.ceiling===null||!p.payTo)return {ok:false,reason:'No active mandate. Grant one on the policy page first.'};
 if(nowMs>=parseQuantity(p.expiryMs))return {ok:false,reason:'The mandate has expired.'};
 if(amount<=0n)return {ok:false,reason:'A payment must be above zero.'};
 if(amount>parseQuantity(p.cap))return {ok:false,reason:`Above the per-payment cap of ${formatAda(p.cap)}.`};
 const remaining=parseQuantity(p.ceiling)-parseQuantity(p.spent);
 if(amount>remaining)return {ok:false,reason:`Above the remaining lifetime budget of ${formatAda(remaining.toString())}.`};
 const principal=parseQuantity(account.principal);
 if(amount>principal)return {ok:false,reason:`Above the principal of ${formatAda(account.principal)}.`};
 return {ok:true,remainingAfter:(remaining-amount).toString(),principalAfter:(principal-amount).toString()};
}

export function confidenceNotice(account:Account):HTMLElement|null {
 if(account.confidence==='stale')return notice('warn','Possibly out of date',`This view was read at slot ${account.point.slot} and could not be refreshed. Reload before acting on it.`);
 if(account.confidence==='pending')return notice('warn','Pending confirmation','A change to this account is not confirmed yet. The values below are the last confirmed state; the change is not effective until confirmed on chain.');
 return null;
}

export function accountView(account:Account,nowMs:bigint,network:Network):HTMLElement {
 const auth=authority(account,nowMs);
 const authorityLabel=auth.state==='active'?'Available to the delegate':auth.state==='expired'?'Available to the delegate (mandate expired)':'Available to the delegate (no active mandate)';
 const section=h('section',{'aria-labelledby':'wp-balance'});
 section.append(
  h('h2',{id:'wp-balance'},'Balance'),
  confidenceNotice(account)??'',
  stats(
   field('Principal',amount(account.principal),'wp-principal'),
   field('Reserve (minimum output floor)',amount(account.reserve)),
   field(authorityLabel,amount(auth.available),'wp-available'),
   field('Pending reservations',account.reserved===null?'Not shown in the owner view':amount(account.reserved)),
   field('Confirmation',h('span',{class:`badge ${account.confidence==='confirmed'?'ok':'warn'}`},account.confidence)),
  ),
  h('h2',null,'Ledger position'),
  list(
   field('Account ID',code(account.accountId)),
   field('Owner key hash',code(account.ownerKeyHash)),
   field('Owner payout address',code(enterpriseAddress(account.ownerKeyHash))),
   field('Current state output',code(account.stateRef)),
   field('Sequence',account.seq),
   field('Chain point',h('span',null,`slot ${account.point.slot}, block `,code(account.point.blockHash))),
  ),
  h('h2',null,'Receive and fund'),
  h('p',null,`Add funds with an owner-signed Fund action on ${network==='preprod'?'Preprod':'the local devnet'}. Fund keeps the lifetime budget and amount already spent.`),
  notice('warn','Do not send ADA directly to the script address','Raw transfers to the account script address are not tracked as principal and are outside the owner recovery guarantee.'),
 );
 if(account.policy.enabled)section.append(h('p',{class:'muted'},`Mandate expiry: ${formatUtc(account.policy.expiryMs)}`));
 return section;
}

const B32='qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values:number[]):number {
 let c=1;
 for(const value of values){
  const top=c>>>25;c=((c&0x1ffffff)<<5)^value;
  [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3].forEach((g,i)=>{if((top>>>i)&1)c^=g;});
 }
 return c>>>0;
}

// CIP-30 returns raw address bytes; the owner endpoint takes bech32. Testnet key or base addresses only.
export function testnetAddressFromHex(hex:string):string|null {
 if(typeof hex!=='string'||!/^([0-9a-f]{2})+$/i.test(hex))return null;
 const bytes=hex.toLowerCase().match(/../g)!.map(x=>parseInt(x,16));
 const data:number[]=[];let acc=0,bits=0;
 for(const b of bytes){acc=(acc<<8)|b;bits+=8;while(bits>=5){bits-=5;data.push((acc>>>bits)&31);}acc&=(1<<bits)-1;}
 if(bits)data.push((acc<<(5-bits))&31);
 const hrp=[...Array.from('addr_test',c=>c.charCodeAt(0)>>>5),0,...Array.from('addr_test',c=>c.charCodeAt(0)&31)];
 const check=polymod([...hrp,...data,0,0,0,0,0,0])^1;
 const address='addr_test1'+[...data,...Array.from({length:6},(_,i)=>(check>>>(5*(5-i)))&31)].map(x=>B32[x]).join('');
 try{addressBytes(address);}catch{return null;}
 return address;
}

// Output reference of a CIP-30 TransactionUnspentOutput: [[txId, index], output].
export function outRefFromUtxoHex(hex:string):string|null {
 if(typeof hex!=='string'||!/^([0-9a-f]{2})+$/i.test(hex))return null;
 const s=hex.toLowerCase();
 if(!s.startsWith('82825820')||s.length<74)return null;
 const txId=s.slice(8,72),head=parseInt(s.slice(72,74),16);
 let index:number;
 if(head<=0x17)index=head;
 else if(head===0x18&&s.length>=76)index=parseInt(s.slice(74,76),16);
 else if(head===0x19&&s.length>=78)index=parseInt(s.slice(74,78),16);
 else return null;
 return `${txId}#${index}`;
}

export const ACTION_LABEL:Record<OwnerAction['kind'],string>={
 Create:'Create account',Fund:'Fund account',Set:'Grant or change mandate',
 Revoke:'Revoke mandate',Withdraw:'Withdraw principal',Close:'Close account and recover funds',
};

export type FlowContext={
 owner:OwnerPort;
 wallet:()=>WalletState;
 descriptor:Descriptor|null;
 account:Account|null;
};
export type FlowHooks={submitted(txId:string,accountId:string):void;restart():void;back():void};
type OwnerWallet={api:Cip30Api;ownerKeyHash:string};

class Halt extends Error {constructor(public panel:HTMLElement){super(panel.textContent??'halt');}}

// CIP-30 APIError -3 refused / -4 account change, TxSignError 1 proof / 2 declined, TxSendError 1 refused / 2 failure.
function walletFailure(error:unknown,stage:'sign'|'submit'|'read'):HTMLElement {
 const value=(error as {code?:unknown})?.code;
 if(value===-4)return notice('warn','Wallet account changed','The wallet switched accounts. Nothing was signed or submitted. Reconnect and review again.');
 if(stage==='sign'&&(value===2||value===-3))return notice('warn','Signature declined','You declined in the wallet. Nothing was signed or submitted.');
 if(stage==='sign')return notice('error','Wallet could not sign','The wallet did not return a signature. Nothing was submitted.');
 if(stage==='submit')return notice('error','Submission refused','The wallet did not submit the transaction. Nothing changed on chain.');
 return notice('warn','Wallet unavailable','The wallet did not respond. Reconnect and try again.');
}

async function ownerWallet(ctx:FlowContext):Promise<OwnerWallet> {
 const state=ctx.wallet();
 if(state.kind!=='connected')throw new Halt(notice('warn','Connect the owner wallet','Owner actions are signed in the wallet that owns the account. Connect it first.'));
 let key:string|null;
 try{key=ownerKeyFromAddressHex(await state.api.getChangeAddress());}catch(error){throw new Halt(walletFailure(error,'read'));}
 const expected=ctx.descriptor?.ownerKeyHash??state.ownerKeyHash;
 if(key!==state.ownerKeyHash||key!==expected)throw new Halt(notice('error','Not the owner wallet','The connected wallet account does not own this account. Switch accounts in the wallet and reconnect.'));
 return {api:state.api,ownerKeyHash:key};
}

// Re-reads the account; any change since the form opened forces a fresh review.
async function ensureFresh(ctx:FlowContext,stateRef:string|null):Promise<void> {
 if(!ctx.descriptor||!ctx.account)return;
 const fresh=await ctx.owner.read(ctx.descriptor.accountId);
 if(fresh.seq!==ctx.account.seq||fresh.stateRef!==ctx.account.stateRef||(stateRef!==null&&stateRef!==fresh.stateRef))
  throw new ContractError('STALE_STATE','Account changed since this form was opened');
 if(fresh.confidence!=='confirmed')throw new Halt(notice('warn','Account not confirmed','The account has an unconfirmed change or could not be refreshed. Wait for confirmation, then review again.'));
}

function actionFields(action:OwnerAction,summary:OwnerBuildResult['summary'],ctx:FlowContext):HTMLDivElement[] {
 switch(action.kind){
  case 'Create':return [field('Principal',amount(action.principal)),field('Reserve (minimum output floor)',amount(action.reserve)),field('Owner key hash',code(action.ownerKeyHash)),field('Seed input',code(action.seedRef)),field('New account ID',code(summary.accountId),'wp-review-account')];
  case 'Fund':return [field('Add to principal',amount(action.deltaPrincipal)),field('Add to reserve',amount(action.deltaReserve))];
  case 'Set':return [field('Lifetime budget',amount(action.limit)),field('Per-payment cap',amount(action.cap)),field('Delegate key hash',code(action.delegate)),field('Approved merchant',code(action.merchant)),field('Asset','ADA (lovelace)'),field('Expiry',formatUtc(action.expiryMs))];
  case 'Revoke':return [field('Effect','The delegate can no longer pay. Lifetime budget and spent amount are kept.')];
  case 'Withdraw':return [field('Amount to owner',amount(action.amount),'wp-review-amount'),field('Payout address',code(enterpriseAddress(ctx.descriptor!.ownerKeyHash)))];
  case 'Close':{
   const a=ctx.account!;
   return [field('Full payout to owner',amount((parseQuantity(a.principal)+parseQuantity(a.reserve)).toString()),'wp-review-payout'),field('Payout address',code(enterpriseAddress(a.ownerKeyHash))),field('Effect','The account identity is retired permanently. Any mandate ends.')];
  }
 }
}

function reviewNode(result:OwnerBuildResult,action:OwnerAction,ctx:FlowContext):HTMLElement {
 const s=result.summary;
 const outputs=s.outputs.length
  ?h('ul',{class:'outputs'},...s.outputs.map(o=>h('li',null,code(o.address),' ',amount(o.lovelace))))
  :notice('warn','Outputs not decoded','The owner service did not list decoded outputs. Check the outputs in the wallet before signing.');
 return h('section',{class:'review','aria-labelledby':'wp-review-title'},
  h('h3',{id:'wp-review-title',tabindex:'-1'},'Review before signing'),
  notice('info','Not effective yet','Nothing changes until you sign in the wallet and the transaction is confirmed on chain.'),
  list(
   field('Action',ACTION_LABEL[action.kind],'wp-review-action'),
   ...actionFields(action,s,ctx),
   field('Account',code(s.accountId)),
   field('Current state output',s.stateRef?code(s.stateRef):'None (new account)'),
   field('Network fee, paid by your wallet',amount(s.fee),'wp-review-fee'),
   field('Collateral at risk if the script fails',amount(s.collateralAtRisk),'wp-review-collateral'),
   field('Valid until slot',s.validToSlot),
  ),
  h('h4',null,'Expected outputs'),outputs);
}

// Build, review, sign in the wallet, assemble and submit. Never shows the result as effective.
export async function runOwnerFlow(slot:HTMLElement,ctx:FlowContext,prepare:(wallet:OwnerWallet)=>Promise<OwnerAction>,hooks:FlowHooks):Promise<void> {
 const fail=(error:unknown,stage:'sign'|'submit'|'read'|'build')=>{
  const back=h('button',{type:'button',class:'secondary'},'Back to the form');back.addEventListener('click',hooks.back);
  let panel:HTMLElement,actions:HTMLElement[]=[back];
  if(error instanceof Halt)panel=error.panel;
  else if(errorCode(error)==='STALE_STATE'){
   panel=errorPanel(error);
   const again=h('button',{type:'button'},'Reload and review again');again.addEventListener('click',hooks.restart);actions=[again];
  }else if(errorCode(error))panel=errorPanel(error);
  else panel=walletFailure(error,stage==='build'?'read':stage);
  slot.replaceChildren(panel,h('p',{class:'actions'},...actions));
  announce(panel.querySelector('.notice-title')?.textContent??'Action stopped');
  (actions[0] as HTMLElement).focus();
 };
 slot.replaceChildren(loading('Building the transaction preview...'));
 let wallet:OwnerWallet,action:OwnerAction,result:OwnerBuildResult;
 try{
  wallet=await ownerWallet(ctx);
  await ensureFresh(ctx,null);
  action=await prepare(wallet);
  const utxos=(await wallet.api.getUtxos())??[];
  const collateral=(await wallet.api.getCollateral?.({amount:'5000000'}))??[];
  const changeAddress=testnetAddressFromHex(await wallet.api.getChangeAddress());
  if(!changeAddress)throw new Halt(notice('error','Unsupported wallet address','The wallet change address is not a testnet address.'));
  result=await ctx.owner.build({descriptor:ctx.descriptor,ownerAction:action,walletUtxos:utxos,changeAddress,collateralUtxos:collateral});
  if(result.summary.action!==action.kind||(ctx.descriptor&&result.summary.accountId!==ctx.descriptor.accountId))
   throw new Halt(notice('error','Preview does not match','The owner service returned a preview for a different action or account. Nothing was signed.'));
  if(ctx.account&&result.summary.stateRef!==ctx.account.stateRef)throw new ContractError('STALE_STATE','Preview built against another state');
 }catch(error){return fail(error,'build');}
 const sign=h('button',{type:'button',id:'wp-sign'},'Sign in wallet');
 const cancel=h('button',{type:'button',class:'secondary'},'Back to the form');
 cancel.addEventListener('click',hooks.back);
 const review=reviewNode(result,action,ctx);
 slot.replaceChildren(review,h('p',{class:'actions'},sign,cancel));
 review.querySelector<HTMLElement>('#wp-review-title')?.focus();
 announce('Review the transaction before signing');
 sign.addEventListener('click',async()=>{
  sign.disabled=true;cancel.disabled=true;
  const status=loading('Waiting for the wallet signature...');
  slot.append(status);
  let stage:'read'|'sign'|'submit'='read';
  try{
   await ownerWallet(ctx);
   await ensureFresh(ctx,result.summary.stateRef);
   stage='sign';
   const witness=await wallet.api.signTx(result.draft.unsignedTxCborHex,true);
   const signed=await ctx.owner.assemble(result.draft,witness);
   stage='submit';
   status.textContent='Submitting through the wallet...';
   const txId=await wallet.api.submitTx(signed);
   if(typeof txId!=='string'||!/^[0-9a-f]{64}$/.test(txId))throw new Halt(notice('error','Unexpected wallet response','The wallet did not return a transaction ID. Check the wallet history before trying again.'));
   const done=notice('info','Submitted, waiting for confirmation','The wallet accepted the transaction. Balances and policy keep showing the last confirmed state until it is on chain.',
    list(field('Transaction ID',code(txId),'wp-submitted-tx'),field('Account',code(result.summary.accountId))));
   done.setAttribute('id','wp-submitted');
   slot.replaceChildren(done);
   announce('Transaction submitted, waiting for confirmation');
   hooks.submitted(txId,result.summary.accountId);
  }catch(error){fail(error,stage);}
 });
}

export type OwnerForm={node:HTMLElement;read():Promise<OwnerAction|null>|OwnerAction|null};

function firstInvalid(form:HTMLElement):void {form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();}

export function createForm(ctx:FlowContext):OwnerForm {
 const principal=input('wp-principal-input','Principal (ADA)','Funds the delegate may spend from. Up to six decimal places.',{inputmode:'decimal'});
 const reserve=input('wp-reserve-input','Reserve (ADA)','Minimum output floor kept with the account. Recovered on close.',{inputmode:'decimal',value:'5'});
 const node=h('div',{class:'form-body'},principal.wrap,reserve.wrap,
  h('p',{class:'muted'},'One input from your wallet becomes the account seed, so the account ID is unique. The account is empty of any mandate until you grant one.'));
 return {node,async read(){
  const p=adaValue(principal,()=>null),r=adaValue(reserve,v=>v>0n?null:'Reserve must be more than zero');
  if(p===null||r===null){firstInvalid(node);return null;}
  const state=ctx.wallet();
  if(state.kind!=='connected')throw new Halt(notice('warn','Connect the owner wallet','Connect the wallet that will own the account.'));
  return {kind:'Create',ownerKeyHash:state.ownerKeyHash,seedRef:'',principal:p,reserve:r};
 }};
}

// The seed input is chosen from the wallet at build time.
export async function withSeed(action:OwnerAction,wallet:OwnerWallet):Promise<OwnerAction> {
 if(action.kind!=='Create')return action;
 const refs=((await wallet.api.getUtxos())??[]).map(outRefFromUtxoHex).filter((x):x is string=>x!==null);
 if(!refs.length)throw new Halt(notice('error','No wallet input available','The wallet has no spendable input to use as the account seed. Add test ADA to the owner wallet first.'));
 return {...action,ownerKeyHash:wallet.ownerKeyHash,seedRef:refs[0]};
}

export function fundForm():OwnerForm {
 const principal=input('wp-fund-principal','Add to principal (ADA)','Increases what the delegate can reach. The lifetime budget does not change.',{inputmode:'decimal',value:'0'});
 const reserve=input('wp-fund-reserve','Add to reserve (ADA)','Optional. Raises the minimum output floor.',{inputmode:'decimal',value:'0'});
 const node=h('div',{class:'form-body'},principal.wrap,reserve.wrap);
 return {node,read(){
  const p=adaValue(principal,()=>null),r=adaValue(reserve,()=>null);
  if(p===null||r===null){firstInvalid(node);return null;}
  if(BigInt(p)+BigInt(r)===0n){principal.fail('Enter an amount to add');firstInvalid(node);return null;}
  return {kind:'Fund',deltaPrincipal:p,deltaReserve:r};
 }};
}

export function withdrawForm(account:Account):OwnerForm {
 const field_=input('wp-withdraw-amount','Amount to withdraw (ADA)',`Up to ${formatAda(account.principal)}, the full principal. The reserve stays until the account is closed.`,{inputmode:'decimal'});
 const node=h('div',{class:'form-body'},field_.wrap,
  h('p',{class:'muted'},'Paid to your owner key address. Withdrawing does not change the lifetime budget or the amount already spent.'));
 return {node,read(){
  const a=adaValue(field_,v=>v<=0n?'Enter an amount above zero':v>BigInt(account.principal)?'Amount exceeds the principal':null);
  if(a===null){firstInvalid(node);return null;}
  return {kind:'Withdraw',amount:a};
 }};
}

export function closeForm(account:Account):OwnerForm {
 const payout=(parseQuantity(account.principal)+parseQuantity(account.reserve)).toString();
 const box=h('input',{type:'checkbox',id:'wp-close-confirm'});
 const error=h('p',{class:'field-error',id:'wp-close-error'});error.hidden=true;
 const node=h('div',{class:'form-body'},
  list(field('Principal',amount(account.principal)),field('Reserve',amount(account.reserve)),field('Full payout to owner',amount(payout),'wp-close-payout'),field('Payout address',code(enterpriseAddress(account.ownerKeyHash)))),
  h('p',{class:'muted'},'Recovery uses the local owner service and your wallet only. It does not need the gateway or the delegate. Network fee and collateral come from your wallet and are shown on the next step.'),
  h('div',{class:'form-field check'},box,h('label',{for:'wp-close-confirm'},'I understand that closing retires this account permanently.')),error);
 return {node,read(){
  if(!(box as HTMLInputElement).checked){error.hidden=false;error.textContent='Confirm that you want to close the account';box.setAttribute('aria-invalid','true');box.setAttribute('aria-describedby','wp-close-error');box.focus();return null;}
  return {kind:'Close'};
 }};
}

export type Submission={accountId:string;kind:OwnerAction['kind'];txId:string;seq:Quantity|null};
export function submissionsNotice(items:Submission[]):HTMLElement|null {
 if(!items.length)return null;
 return notice('warn','Submitted, not confirmed','These owner transactions were submitted from this browser. They are not shown as effective until the account reads back with a newer confirmed state.',
  h('ul',{id:'wp-submissions'},...items.map(s=>h('li',null,`${ACTION_LABEL[s.kind]}: `,code(s.txId)))));
}

export {Halt};
