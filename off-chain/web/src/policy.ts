import {addressKeyHash,parseQuantity,type Account} from '@warppact/v1';
import {h,amount,code,field,list,stats,notice,progressMeter,formatUtc,formatAda,input,adaValue} from './ui.js';
import {authority,checkPayment,confidenceNotice,type OwnerForm} from './owner.js';

export function policyView(account:Account,nowMs:bigint):HTMLElement {
 const policy=account.policy,auth=authority(account,nowMs);
 const confirmed=account.confidence==='confirmed';
 const status=!confirmed?h('span',{class:'badge warn'},account.confidence==='pending'?'Pending confirmation':'Possibly out of date')
  :auth.state==='active'?h('span',{class:'badge ok'},'Active')
  :auth.state==='expired'?h('span',{class:'badge warn'},'Expired')
  :h('span',{class:'badge'},policy.ceiling===null?'Never granted':'Revoked');
 const remaining=policy.ceiling===null?'0':(parseQuantity(policy.ceiling)-parseQuantity(policy.spent)).toString();
 const section=h('section',{'aria-labelledby':'wp-policy'});
 section.append(
  h('h2',{id:'wp-policy'},'Delegated spending'),
  confidenceNotice(account)??'',
  stats(
   field('Status',status,'wp-policy-status'),
   field('Lifetime budget',policy.ceiling===null?'Not set':amount(policy.ceiling)),
   field('Spent to date',amount(policy.spent),'wp-spent'),
   field('Budget remaining',amount(remaining)),
   field('Available now',amount(auth.available)),
  ),
  policy.ceiling!==null?progressMeter('Budget utilization',`${formatAda(policy.spent)} of ${formatAda(policy.ceiling)} spent`,policy.spent,policy.ceiling,'wp-budget-meter'):'',
  list(
   field('Per-payment cap',policy.enabled?amount(policy.cap):'None'),
   field('Delegate key hash',policy.delegateKeyHash?code(policy.delegateKeyHash):'None'),
   field('Approved merchant',policy.payTo?code(policy.payTo):'None'),
   field('Asset','ADA (lovelace)'),
   field('Expiry',policy.enabled?formatUtc(policy.expiryMs):'None'),
  ),
 );
 if(confirmed&&auth.state==='expired')section.append(notice('warn','Mandate expired','The delegate can no longer pay. Expiry needs no transaction; budget and spent amount are kept.'));
 if(confirmed&&auth.state==='inactive'&&policy.ceiling!==null)section.append(notice('info','Mandate revoked','Revocation keeps the lifetime budget and spent amount. A new grant cannot restore spent authority.'));
 section.append(h('p',{class:'muted'},'Policy changes take effect only after the owner-signed transaction is confirmed on chain.'));
 return section;
}

const MINUTE=60000n;
function toLocalInput(ms:bigint):string {return new Date(Number(ms)).toISOString().slice(0,16);}

// Grant or change the mandate. Limits follow 04: the lifetime budget can only go down and never below spent.
export function setForm(account:Account,nowMs:bigint):OwnerForm {
 const p=account.policy,ceiling=p.ceiling===null?null:parseQuantity(p.ceiling),spent=parseQuantity(p.spent);
 const ada=(q:bigint|string)=>formatAda(q.toString()).replace(' ADA','');
 const limit=input('wp-set-limit','Lifetime budget (ADA)',ceiling===null
  ?'Total the delegate may ever spend. Later changes can only lower it.'
  :`At most ${formatAda(ceiling.toString())} (current lifetime budget) and at least ${formatAda(spent.toString())} (already spent). It can only go down.`,
  {inputmode:'decimal',value:ceiling===null?'':ada(ceiling)});
 const cap=input('wp-set-cap','Per-payment cap (ADA)','Largest single payment. Above zero and not more than the lifetime budget.',{inputmode:'decimal',value:p.enabled?ada(p.cap):''});
 const delegate=input('wp-set-delegate','Delegate key hash','28-byte payment key hash of the agent signer, 56 hex characters. Must differ from the owner key.',{value:p.delegateKeyHash??'',maxlength:'56'});
 const merchant=input('wp-set-merchant','Approved merchant address','Testnet enterprise key address (addr_test1...). Payments go only here.',{value:p.payTo??''});
 const defaultExpiry=p.enabled&&parseQuantity(p.expiryMs)>nowMs?parseQuantity(p.expiryMs):nowMs+7n*24n*60n*MINUTE;
 const expiry=input('wp-set-expiry','Expiry (UTC)','After this time the delegate cannot pay. Expiry needs no transaction. At least 10 minutes from now.',{type:'datetime-local',step:'60',value:toLocalInput(defaultExpiry)});
 const node=h('div',{class:'form-body'},limit.wrap,cap.wrap,delegate.wrap,merchant.wrap,expiry.wrap,
  h('p',{class:'muted'},'Asset: ADA (lovelace) only. A new grant keeps the amount already spent and cannot restore it.'));
 return {node,read(){
  const l=adaValue(limit,v=>v<=0n?'Enter a budget above zero':ceiling!==null&&v>ceiling?'The lifetime budget cannot be raised':v<spent?'The budget cannot be below the amount already spent':null);
  const c=adaValue(cap,v=>v<=0n?'Enter a cap above zero':l!==null&&v>BigInt(l)?'The cap cannot exceed the lifetime budget':null);
  const d=delegate.input.value.trim().toLowerCase();
  const dOk=delegate.fail(!/^[0-9a-f]{56}$/.test(d)?'Enter 56 hexadecimal characters':d===account.ownerKeyHash?'The delegate must not be the owner key':null);
  const m=merchant.input.value.trim();
  let mKey:string|null=null;
  try{mKey=addressKeyHash(m);}catch{mKey=null;}
  const mOk=merchant.fail(mKey===null?'Enter a testnet enterprise key address':mKey===account.ownerKeyHash?'The merchant must not be the owner':mKey===d?'The merchant must not be the delegate':null);
  const parsed=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(expiry.input.value)?Date.parse(expiry.input.value+':00Z'):NaN;
  const eOk=expiry.fail(Number.isNaN(parsed)?'Enter a date and time':BigInt(parsed)<nowMs+10n*MINUTE?'Expiry must be at least 10 minutes in the future':null);
  if(l===null||c===null||!dOk||!mOk||!eOk){node.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();return null;}
  return {kind:'Set',limit:l,delegate:d,cap:c,merchant:m,expiryMs:BigInt(parsed).toString()};
 }};
}

export function revokeForm(account:Account):OwnerForm {
 const node=h('div',{class:'form-body'},
  list(field('Lifetime budget kept',account.policy.ceiling===null?'Not set':amount(account.policy.ceiling)),field('Spent to date, kept',amount(account.policy.spent))),
  h('p',null,'The delegate loses the ability to pay as soon as the revocation is confirmed on chain. Until then the current mandate stays in force.'));
 return {node,read(){return {kind:'Revoke'};}};
}

// Read-only check of a payment against the last confirmed mandate. Sends nothing; the ledger enforces the same limits.
// The clock is read when the form is submitted, so a page left open past expiry stops answering "Permitted".
export function paymentPreview(account:Account,now:()=>bigint):HTMLElement {
 const amountInput=input('wp-preview-amount','Payment amount (ADA)','Checked against the last confirmed mandate. Nothing is signed or sent.',{inputmode:'decimal'});
 const result=h('div',{id:'wp-preview-result','aria-live':'polite'});
 const form=h('form',{novalidate:true,class:'owner-form'},amountInput.wrap,h('p',{class:'actions'},h('button',{type:'submit',class:'secondary'},'Check payment')));
 form.addEventListener('submit',event=>{
  event.preventDefault();
  const value=adaValue(amountInput,()=>null);
  if(value===null){result.replaceChildren();amountInput.input.focus();return;}
  const check=checkPayment(account,now(),BigInt(value));
  result.replaceChildren(check.ok
   ?notice('ok','Permitted',`A payment of ${formatAda(value)} to the approved merchant fits the last confirmed mandate.`,
     list(field('Payee',code(account.policy.payTo!)),field('Budget remaining after',amount(check.remainingAfter)),field('Principal after',amount(check.principalAfter))),
     h('p',{class:'muted'},'Network fees come from the operating wallet, not from the budget. Minimum output is checked when the agent requests the payment. The ledger decides at the time of the payment: close to expiry it can still refuse.'))
   :notice('warn','Not permitted',check.reason));
 });
 return h('section',{'aria-labelledby':'wp-preview'},h('h2',{id:'wp-preview'},'Permitted payment preview'),
  h('p',null,'Check whether a payment of a given amount fits the current mandate. The ledger enforces these limits for every agent payment.'),form,result);
}
