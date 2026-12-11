import {ContractError,type Network} from '@warppact/v1';

export function ownerPage(network:Network,nonce:string):string {
  if (!['preprod','devnet'].includes(network) || !/^[0-9a-f]{64}$/.test(nonce)) throw new ContractError('INVALID_INPUT','Invalid owner page configuration');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WarpPact owner recovery</title><style nonce="${nonce}">
:root{color-scheme:light dark;--surface:#fafafa;--ink:#202126;--line:#c7c7d0;--accent:#6140cc;--muted:#555560}
@media(prefers-color-scheme:dark){:root{--surface:#17181c;--ink:#f3f3f6;--line:#666672;--muted:#c2c2cc}}
*{box-sizing:border-box}body{margin:0;background:var(--surface);color:var(--ink);font:1rem/1.5 system-ui,sans-serif}main{max-width:52rem;margin:auto;padding:1.5rem}h1{font-size:1.75rem;margin:.5rem 0}h2{font-size:1.2rem}p{margin:.75rem 0}.network{font-weight:650}.muted{color:var(--muted)}fieldset{min-width:0;border:1px solid var(--line);border-radius:.5rem;padding:1rem;margin:1rem 0}label{display:block;margin:.75rem 0}input,select,textarea,button{font:inherit;max-width:100%;border:1px solid var(--line);border-radius:.25rem;padding:.5rem}input,select,textarea{display:block;width:100%;margin-top:.25rem;background:var(--surface);color:var(--ink)}button{cursor:pointer;margin:.25rem .5rem .25rem 0}button.primary{background:var(--accent);color:white;border-color:var(--accent)}button:disabled{cursor:default;opacity:.55}:focus-visible{outline:3px solid var(--accent);outline-offset:3px}pre{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);padding:1rem;border-radius:.25rem;max-height:28rem;overflow:auto}[hidden]{display:none!important}#status{padding:.75rem;border-left:3px solid var(--accent);overflow-wrap:anywhere}
</style></head><body><main><p class="network">${network==='preprod'?'Preprod':'Devnet'} · local owner service</p>
<h1>WarpPact owner recovery</h1><p>Use your owner wallet to inspect, administer or recover an account. The gateway can be stopped. Transaction fees and collateral require separate wallet funds.</p>
<p class="muted">Use the matching test network in your wallet. Create and Fund build owner-authorized transactions; do not send a raw deposit to a script address.</p>
<p id="status" role="status" aria-live="polite">Loading owner controls…</p>
<form id="pair"><fieldset><legend>1. Pair this local owner session</legend><label>One-time operator code<input id="code" type="password" autocomplete="off" required></label><button class="primary" type="submit">Pair owner session</button></fieldset></form>
<fieldset><legend>2. Connect the owner wallet</legend><label>Installed wallet<select id="wallet"></select></label><button id="connect" type="button">Connect wallet</button><p id="wallet-status" class="muted">No wallet connected.</p></fieldset>
<fieldset><legend>3. Inspect or rediscover an account</legend><label>Approved account<select id="account"><option value="">No account selected</option></select></label><button id="refresh" type="button">Refresh chain state</button>
<details><summary>Rediscover from a public descriptor</summary><p>Start the local service with this operator-approved descriptor, then refresh it here. No owner key or gateway is required for discovery.</p><label>Public descriptor JSON<textarea id="descriptor" rows="5" spellcheck="false"></textarea></label><button id="discover" type="button">Rediscover approved account</button></details><pre id="account-state" tabindex="0" aria-label="Chain account state">Pair the session to list approved accounts.</pre></fieldset>
<form id="build"><fieldset><legend>4. Build an owner transaction</legend><label>Owner action<select id="action"><option>Close</option><option>Withdraw</option><option>Revoke</option><option>Fund</option><option>Set</option><option>Create</option></select></label>
<div id="fields">
<label data-actions="Create">Owner-controlled seed reference (transaction hash#index)<input id="seed" spellcheck="false"></label>
<label data-actions="Create">Principal (integer lovelace)<input id="principal" inputmode="numeric" value="0"></label>
<label data-actions="Create">Recoverable reserve (integer lovelace)<input id="reserve" inputmode="numeric" value="5000000"></label>
<label data-actions="Withdraw">Withdrawal (integer lovelace)<input id="amount" inputmode="numeric"></label>
<label data-actions="Fund">Added principal (integer lovelace)<input id="deltaPrincipal" inputmode="numeric" value="0"></label>
<label data-actions="Fund">Added reserve (integer lovelace)<input id="deltaReserve" inputmode="numeric" value="0"></label>
<label data-actions="Set">Lifetime ceiling (integer lovelace)<input id="limit" inputmode="numeric"></label>
<label data-actions="Set">Delegate payment key hash<input id="delegate" spellcheck="false"></label>
<label data-actions="Set">Per-payment cap (integer lovelace)<input id="cap" inputmode="numeric"></label>
<label data-actions="Set">Approved merchant address<input id="merchant" spellcheck="false"></label>
<label data-actions="Set">Expiry (Unix milliseconds)<input id="expiryMs" inputmode="numeric"></label>
</div><p class="muted">The lifetime ceiling can only decrease. Funding and revocation preserve expenditure. Close returns the principal and recoverable reserve to the owner.</p><button class="primary" type="submit">Build transaction preview</button></fieldset></form>
<section aria-labelledby="preview-heading"><h2 id="preview-heading">5. Review exact outputs and cost limits</h2><pre id="preview" tabindex="0">No transaction preview.</pre><button id="sign" class="primary" type="button" disabled>Approve in owner wallet and submit</button></section>
<script type="module" nonce="${nonce}">
import {assemble,bodyHash,verifyOwnerDraft,cip30ChangeAddress,paymentKeyHash} from '/owner/browser.js';
const el=id=>document.getElementById(id),value=id=>el(id).value.trim();
let wallet=null,descriptors=[],preview=null,request=null,busy=false;
const status=text=>{el('status').textContent=text;};
function invalidate(){preview=null;request=null;el('sign').disabled=true;}
async function api(path,body){const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw Object.assign(new Error(result.message),{code:result.code});return result;}
async function run(work){if(busy)return;busy=true;try{await work();}catch(error){invalidate();status((typeof error.code==='string'?error.code+': ':'')+'Owner action refused. Refresh state and build a new preview.');}finally{busy=false;}}
async function list(){const selected=value('account');descriptors=await api('/owner/v1/accounts');el('account').replaceChildren(new Option('Select an approved account',''),...descriptors.map(d=>new Option(d.accountId,d.accountId)));if(descriptors.some(d=>d.accountId===selected))el('account').value=selected;status(descriptors.length?'Owner session paired. Select an account or Create.':'Owner session paired. No approved account is registered.');}
function fields(){invalidate();for(const label of el('fields').children){const active=label.dataset.actions.split(' ').includes(value('action'));label.hidden=!active;const input=label.querySelector('input');input.disabled=!active;input.required=active;}}
el('pair').onsubmit=event=>{event.preventDefault();run(async()=>{await api('/owner/v1/session',{code:value('code')});el('code').value='';el('pair').hidden=true;await list();el('connect').focus();});};
const wallets=Object.keys(window.cardano||{}).filter(name=>typeof window.cardano[name]?.enable==='function');el('wallet').replaceChildren(...wallets.map(name=>new Option(name,name)));el('connect').disabled=wallets.length===0;
el('connect').onclick=()=>run(async()=>{invalidate();wallet=await window.cardano[value('wallet')].enable();if(await wallet.getNetworkId()!==0){wallet=null;throw new Error('Network mismatch');}el('wallet-status').textContent='Test-network wallet connected. Confirm its selected chain matches this local service.';status('Wallet connected. Build a fresh transaction preview.');});
el('action').onchange=fields;el('fields').oninput=invalidate;el('account').onchange=invalidate;
el('refresh').onclick=()=>run(async()=>{invalidate();if(!value('account'))throw new Error('Select an account');const account=await api('/owner/v1/accounts/'+encodeURIComponent(value('account')));el('account-state').textContent=JSON.stringify(account,null,2);status('Chain observation: '+account.confidence+'. Amounts are integer lovelace.');});
el('discover').onclick=()=>run(async()=>{invalidate();const descriptor=JSON.parse(value('descriptor'));const account=await api('/owner/v1/descriptors',descriptor);await list();el('account').value=account.accountId;el('account-state').textContent=JSON.stringify(account,null,2);status('Descriptor checked against the configured chain: '+account.confidence+'.');});
el('build').onsubmit=event=>{event.preventDefault();run(async()=>{invalidate();if(!wallet)throw new Error('Connect wallet');const kind=value('action'),descriptor=descriptors.find(d=>d.accountId===value('account'))||null,changeAddress=cip30ChangeAddress(await wallet.getChangeAddress());let ownerAction={kind};
if(kind==='Create')ownerAction={kind,ownerKeyHash:paymentKeyHash(changeAddress),seedRef:value('seed'),principal:value('principal'),reserve:value('reserve')};
if(kind==='Fund')ownerAction={kind,deltaPrincipal:value('deltaPrincipal'),deltaReserve:value('deltaReserve')};
if(kind==='Withdraw')ownerAction={kind,amount:value('amount')};
if(kind==='Set')ownerAction={kind,limit:value('limit'),delegate:value('delegate'),cap:value('cap'),merchant:value('merchant'),expiryMs:value('expiryMs')};
if(kind!=='Create'&&!descriptor)throw new Error('Select an account');const collateral=((await (wallet.getCollateral?wallet.getCollateral():wallet.experimental?.getCollateral?.()))||[]).slice(0,1);if(!collateral.length)throw Object.assign(new Error('Collateral'),{code:'COST_LIMIT'});request={descriptor:kind==='Create'?null:descriptor,ownerAction,walletUtxos:((await wallet.getUtxos())||[]).filter(u=>u!==collateral[0]).slice(0,512),changeAddress,collateralUtxos:collateral};
preview=await api('/owner/v1/build',request);await verifyOwnerDraft(preview.draft,preview.summary,request);el('preview').textContent=JSON.stringify(preview.summary,null,2);el('sign').disabled=false;status('Review every output, fee, collateral and validity bound before approving in your wallet.');el('preview').focus();});};
el('sign').onclick=()=>run(async()=>{if(!wallet||!preview||!request)throw new Error('Build preview');el('sign').disabled=true;const current=preview,input=request;invalidate();if(input.descriptor){const account=await api('/owner/v1/accounts/'+encodeURIComponent(input.descriptor.accountId));if(account.stateRef!==current.draft.inputRef)throw new Error('Stale state');}
await verifyOwnerDraft(current.draft,current.summary,input);const candidate=input.ownerAction.kind==='Create'?await api('/owner/v1/descriptor-candidate',current.draft):null;
const witnesses=await wallet.signTx(current.draft.unsignedTxCborHex,true),signed=await assemble(current.draft,witnesses),expected=bodyHash(signed);const txId=await wallet.submitTx(signed);if(txId!==expected)throw Object.assign(new Error('Unknown submission outcome'),{code:'RECONCILE_REQUIRED'});
status('Submitted '+txId+'. Confirmation is pending; refresh chain state before another action.');if(candidate){const url=URL.createObjectURL(new Blob([JSON.stringify(candidate,null,2)],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='warppact-public-descriptor.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);await list();el('account').value=candidate.accountId;status('Submitted '+txId+'. Public descriptor exported; creation confirmation is pending.');}});
fields();status(wallets.length?'Pair the local session, then connect the owner wallet.':'No CIP-30 wallet detected. Pairing and read-only account inspection remain available.');
</script></main></body></html>`;
}
