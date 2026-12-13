import type {Account,Descriptor,GatewayPort,Network,OwnerAction,OwnerActivityPort} from '@warppact/v1';
import {h,notice,code,errorPanel,errorCode,loading,announce,icon,input,type IconName} from './ui.js';
import {parseRoute,href,title,type Route} from './routes.js';
import {discoverWallets,connectWallet,walletNotice,accountCard,accountView,runOwnerFlow,withSeed,createForm,fundForm,withdrawForm,closeForm,submissionsNotice,Halt,ACTION_LABEL,type ConnectedWallet,type ConsoleOwner,type FlowContext,type OwnerForm,type Submission,type WalletInfo,type WalletState} from './owner.js';
import {policyView,setForm,revokeForm,paymentPreview} from './policy.js';
import {normalizeCode,operationItem,receiptView,type Pair,type PairTarget} from './activity.js';

export type Mode='fixture'|'live';
export type AppDeps={
 mode:Mode;
 network:Network;
 owner:ConsoleOwner;
 activity:OwnerActivityPort;
 receipts:Pick<GatewayPort,'getReceipt'>|null;
 /** Exchanges a one-time operator code for an HttpOnly session cookie of that service. */
 pair?:Pair;
 cardano:()=>unknown;
 now:()=>bigint;
};

export function mount(root:HTMLElement,deps:AppDeps):{navigate(path:string):void} {
 let wallet:WalletState={kind:'idle'};
 let connectedWallets:ConnectedWallet[]=[];
 let token=0;
 let opener:HTMLElement|null=null;
 let submissions:Submission[]=[];
 let actionOpener:string|null=null;
 let rerenderOnClose=false;

 const status=h('div',{id:'wp-status',class:'visually-hidden',role:'status','aria-live':'polite'});
 const walletArea=h('div',{class:'wallet-area'});
 const main=h('main',{id:'main',tabindex:'-1'});
 const dialog=h('dialog',{id:'wp-wallet-dialog','aria-labelledby':'wp-wallet-dialog-title'});
 const actionDialog=h('dialog',{id:'wp-action-dialog','aria-labelledby':'wp-action-title'});
 const networkLabel=deps.network==='preprod'?'Preprod testnet':'Local devnet';
 // Primary navigation lists only pages that exist in this build.
 const NAV:[string,string,IconName,(r:Route)=>boolean][]=[
  ['/','Accounts','accounts',r=>['home','account','policy','activity'].includes(r.name)],
  ['/accounts/new','Create account','plus',r=>r.name==='new'],
  ['/connect-agent','Connect an agent','agent',r=>r.name==='connect'],
 ];
 const navLinks=NAV.map(([path,label,name])=>h('a',{href:path,'data-link':true},icon(name),h('span',null,label)));
 const nav=h('nav',{id:'wp-nav',class:'side-nav','aria-label':'Main'},h('ul',null,...navLinks.map(a=>h('li',null,a))));
 const menuButton=h('button',{type:'button',id:'wp-menu',class:'menu-toggle secondary','aria-expanded':'false','aria-controls':'wp-nav'},icon('menu'),h('span',null,'Menu'));
 const sidebar=h('aside',{class:'sidebar'},
  h('div',{class:'sidebar-top'},h('a',{class:'brand',href:'/','data-link':true},h('span',{class:'brand-mark','aria-hidden':'true'}),'WarpPact'),menuButton),
  nav,
  h('p',{class:'sidebar-note'},'Owner console. Agents connect through the SDK or MCP server, never here.'));
 const header=h('header',{class:'site-header'},
  h('div',{class:'header-badges'},
   h('span',{class:'badge network',id:'wp-network'},networkLabel),
   deps.mode==='fixture'?h('span',{class:'badge fixture',id:'wp-fixture'},'Synthetic test data, not on chain'):null),
  walletArea);
 root.replaceChildren(
  h('a',{class:'skip-link',href:'#main'},'Skip to main content'),
  h('div',{class:'shell'},sidebar,h('div',{class:'content'},header,main,
   h('footer',{class:'site-footer'},h('p',null,`${networkLabel} only. Test funds have no value. Owner keys stay in your wallet.`)))),
  dialog,actionDialog,status);

 // Small screens: the menu button shows or hides the navigation. Escape closes it and returns focus.
 const setMenu=(open:boolean,focusButton=false)=>{
  sidebar.classList.toggle('open',open);menuButton.setAttribute('aria-expanded',String(open));
  menuButton.replaceChildren(icon(open?'close':'menu'),h('span',null,open?'Close menu':'Menu'));
  if(open)navLinks[0].focus();else if(focusButton)menuButton.focus();
 };
 menuButton.addEventListener('click',()=>setMenu(!sidebar.classList.contains('open')));
 sidebar.addEventListener('keydown',event=>{if(event.key==='Escape'&&sidebar.classList.contains('open')){event.preventDefault();setMenu(false,true);}});
 nav.addEventListener('click',event=>{if((event.target as Element).closest('a'))setMenu(false);});
 const markNav=(route:Route)=>NAV.forEach(([,,,match],i)=>{if(match(route))navLinks[i].setAttribute('aria-current','page');else navLinks[i].removeAttribute('aria-current');});

 root.querySelector('.skip-link')!.addEventListener('click',event=>{event.preventDefault();main.focus();});

 function activateWallet(entry:ConnectedWallet):void {
  wallet={kind:'connected',...entry};
  renderWalletArea();
  announce(`${entry.wallet.name} connected`);
  void render(false);
 }

 function disconnectWalletByKey(key:string):void {
  const removed=connectedWallets.find(x=>x.wallet.key===key);
  connectedWallets=connectedWallets.filter(x=>x.wallet.key!==key);
  if(wallet.kind==='connected'&&wallet.wallet.key===key){
   wallet=connectedWallets.length?{kind:'connected',...connectedWallets[0]}:{kind:'idle'};
  }else if(connectedWallets.length===0){
   wallet={kind:'idle'};
  }
  renderWalletArea();
  announce(wallet.kind==='connected'?`${wallet.wallet.name} connected`:`${removed?.wallet.name??'Wallet'} disconnected`);
  void render(false);
 }

 function renderWalletArea():void {
  walletArea.replaceChildren();
  if(wallet.kind==='connected'){
   const manage=h('button',{type:'button',id:'wp-wallets-manage',class:'secondary'},connectedWallets.length>1?`Wallets (${connectedWallets.length})`:'Add wallet');
   manage.addEventListener('click',()=>openWalletDialog(manage));
   const disconnect=h('button',{type:'button',class:'secondary'},'Disconnect');
   disconnect.addEventListener('click',()=>disconnectWalletByKey(wallet.kind==='connected'?wallet.wallet.key:''));
   walletArea.append(h('span',{class:'badge ok',id:'wp-wallet-state'},`${wallet.wallet.name} connected`),manage,disconnect);
  }else if(wallet.kind==='connecting'){
   walletArea.append(h('span',{class:'badge',id:'wp-wallet-state','aria-busy':'true'},`Connecting ${wallet.wallet.name}`));
  }else{
   const button=h('button',{type:'button',id:'wp-connect'},'Connect wallet');
   button.addEventListener('click',()=>openWalletDialog(button));
   walletArea.append(button);
  }
 }

 function openWalletDialog(from:HTMLElement):void {
  opener=from;
  const wallets=discoverWallets(deps.cardano());
  const close=h('button',{type:'button',class:'secondary'},connectedWallets.length?'Close':'Cancel');
  close.addEventListener('click',()=>dialog.close());
  const availableBody=wallets.length
   ?h('ul',{class:'wallet-list'},...wallets.map(w=>{
     const isConnected=connectedWallets.some(c=>c.wallet.key===w.key);
     const isActive=wallet.kind==='connected'&&wallet.wallet.key===w.key;
     const label=isActive?`${w.name} CIP-30 ${w.apiVersion} (active)`:isConnected?`${w.name} CIP-30 ${w.apiVersion} (connected)`:`${w.name} CIP-30 ${w.apiVersion}`;
     const b=h('button',{type:'button','data-wallet':w.key},label);
     b.addEventListener('click',()=>{dialog.close();void connect(w);});
     return h('li',null,b);
    }))
   :notice('info','No wallet found','No CIP-30 wallet extension was detected in this browser. Install a wallet that supports Preprod, then reload.');
  if(connectedWallets.length===0){
   dialog.replaceChildren(h('h2',{id:'wp-wallet-dialog-title'},'Connect an owner wallet'),
    h('p',null,'The wallet only shares its address and network now. Every owner action is reviewed and signed in the wallet.'),availableBody,h('p',null,close));
  }else{
   const connectedList=h('ul',{class:'wallet-list',id:'wp-connected-wallets'},...connectedWallets.map(entry=>{
    const isActive=wallet.kind==='connected'&&wallet.wallet.key===entry.wallet.key;
    const controls:HTMLElement[]=[];
    if(!isActive){
     const use=h('button',{type:'button','data-switch-wallet':entry.wallet.key},`Use ${entry.wallet.name}`);
     use.addEventListener('click',()=>{dialog.close();activateWallet(entry);});
     controls.push(use);
    }
    const drop=h('button',{type:'button',class:'secondary','data-remove-wallet':entry.wallet.key},'Remove');
    drop.addEventListener('click',()=>{dialog.close();disconnectWalletByKey(entry.wallet.key);});
    controls.push(drop);
    return h('li',{class:'connected-wallet-item'},
     h('div',{class:'connected-wallet-head'},
      h('strong',null,entry.wallet.name),
      isActive?h('span',{class:'badge ok'},'Active'):h('span',{class:'badge'},'Connected')),
     h('p',{class:'muted'},h('code',{class:'hash'},entry.ownerKeyHash)),
     h('div',{class:'actions'},...controls));
   }));
   const disconnectAll=connectedWallets.length>1?h('button',{type:'button',class:'secondary',id:'wp-disconnect-all'},'Disconnect all'):null;
   disconnectAll?.addEventListener('click',()=>{
    connectedWallets=[];wallet={kind:'idle'};dialog.close();renderWalletArea();announce('All wallets disconnected');void render(false);
   });
   dialog.replaceChildren(
    h('h2',{id:'wp-wallet-dialog-title'},'Manage owner wallets'),
    h('p',null,'Switch between connected owner wallets or connect another CIP-30 extension. Only the active wallet key signs owner actions.'),
    h('h3',null,'Connected wallets'),
    connectedList,
    h('h3',null,'Available CIP-30 extensions'),
    availableBody,
    h('div',{class:'actions'},disconnectAll,close));
  }
  dialog.showModal();
 }
 dialog.addEventListener('close',()=>{
  if(wallet.kind==='connecting')return;
  if(opener&&opener.isConnected)opener.focus();
  opener=null;
 });

 async function connect(info:WalletInfo):Promise<void> {
  wallet={kind:'connecting',wallet:info};renderWalletArea();announce(`Connecting ${info.name}`);
  const result=await connectWallet(deps.cardano(),info);
  if(result.kind==='connected'){
   connectedWallets=[...connectedWallets.filter(x=>x.wallet.key!==info.key),{wallet:result.wallet,api:result.api,ownerKeyHash:result.ownerKeyHash}];
  }
  wallet=result;
  renderWalletArea();
  announce(wallet.kind==='connected'?`${info.name} connected`:walletNotice(wallet,deps.network)?.querySelector('.notice-title')?.textContent??'Wallet not connected');
  await render(false);
  const target=wallet.kind==='connected'?document.getElementById('wp-wallet-state'):document.getElementById('wp-connect');
  (target as HTMLElement|null)?.setAttribute('tabindex','-1');
  (target as HTMLElement|null)?.focus();
  opener=null;
 }

 // Form, then review and wallet signature in the same container. Nothing is shown as effective after submit.
 function ownerAction(container:HTMLElement,kind:OwnerAction['kind'],form:OwnerForm,ctx:FlowContext,close:()=>void):void {
  const formSlot=h('form',{novalidate:true,class:'owner-form'});
  const flowSlot=h('div',{class:'flow'});
  const review=h('button',{type:'submit'},'Review transaction');
  const cancel=h('button',{type:'button',class:'secondary'},'Cancel');
  cancel.addEventListener('click',close);
  formSlot.append(form.node,h('p',{class:'actions'},review,cancel));
  const showForm=()=>{flowSlot.replaceChildren();formSlot.hidden=false;formSlot.querySelector<HTMLElement>('input')?.focus();};
  formSlot.addEventListener('submit',async event=>{
   event.preventDefault();
   let action:OwnerAction|null;
   try{action=await form.read();}catch(error){
    if(!(error instanceof Halt))throw error;
    flowSlot.replaceChildren(error.panel);announce(error.panel.querySelector('.notice-title')?.textContent??'');return;
   }
   if(!action){announce('Check the highlighted fields');return;}
   const chosen=action;
   formSlot.hidden=true;
   await runOwnerFlow(flowSlot,ctx,(w,utxos)=>withSeed(chosen,w,utxos),{
    back:showForm,
    restart(){rerenderOnClose=true;close();announce('The account changed. Review it again before acting.');},
    pairing:()=>deps.pair?pairingForm('owner',showForm):null,
    submitted(txId,accountId,outcome){
     submissions=[...submissions.filter(x=>x.txId!==txId),{accountId,kind,txId,seq:ctx.account?.seq??null,outcome}];
     rerenderOnClose=true;
     const done=h('button',{type:'button',id:'wp-done'},'Done');done.addEventListener('click',close);
     flowSlot.append(h('p',{class:'actions'},done));done.focus();
    },
   });
  });
  container.append(formSlot,flowSlot);
 }

 function openActionDialog(from:HTMLElement,kind:OwnerAction['kind'],form:OwnerForm,ctx:FlowContext):void {
  actionOpener=from.id||null;
  actionDialog.replaceChildren(h('h2',{id:'wp-action-title'},ACTION_LABEL[kind]));
  ownerAction(actionDialog,kind,form,ctx,()=>actionDialog.close());
  actionDialog.showModal();
  actionDialog.querySelector<HTMLElement>('input')?.focus();
 }
 actionDialog.addEventListener('close',()=>{
  actionDialog.replaceChildren();
  const restore=()=>{const target=actionOpener?document.getElementById(actionOpener):null;target?.focus();actionOpener=null;};
  if(rerenderOnClose){rerenderOnClose=false;void render(false).then(()=>setTimeout(restore,0));}else restore();
 });

 function pendingFor(accountId:string,account:Account|null):HTMLElement|null {
  if(account)submissions=submissions.filter(x=>x.accountId!==accountId||account.confidence!=='confirmed'||(x.seq!==null&&BigInt(account.seq)<=BigInt(x.seq)));
  return submissionsNotice(submissions.filter(x=>x.accountId===accountId));
 }

 function actionButton(id:string,label:string,secondary:boolean,run:(button:HTMLElement)=>void):HTMLButtonElement {
  const button=h('button',{type:'button',id,class:secondary?'secondary':undefined},label);
  button.addEventListener('click',()=>run(button));
  return button;
 }

 // Owner actions need the registered descriptor; loaded separately so read views never depend on it.
 function actionsSection(current:number,account:Account,which:'account'|'policy'):HTMLElement {
  const section=h('section',{'aria-labelledby':`wp-actions-${which}`},h('h2',{id:`wp-actions-${which}`},'Owner actions'));
  if(account.confidence!=='confirmed'){
   section.append(notice('warn','Actions paused','Owner actions are available once the account reads back confirmed. Reload when the pending change settles.'));
   return section;
  }
  const slot=h('div');section.append(slot);
  void load(current,slot,'Loading owner actions...',()=>deps.activity.accounts(),(descriptors:Descriptor[])=>{
   const descriptor=descriptors.find(d=>d.accountId===account.accountId)??null;
   if(!descriptor)return notice('info','Not registered for this session','The operator has not registered this account with the owner session, so owner actions are unavailable here.');
   const ctx:FlowContext={owner:deps.owner,wallet:()=>wallet,descriptor,account};
   const row=h('p',{class:'actions'});
   if(which==='account')row.append(
    actionButton('wp-action-fund','Fund',false,b=>openActionDialog(b,'Fund',fundForm(),ctx)),
    actionButton('wp-action-withdraw','Withdraw',true,b=>openActionDialog(b,'Withdraw',withdrawForm(account),ctx)),
    actionButton('wp-action-close','Close and recover',true,b=>openActionDialog(b,'Close',closeForm(account),ctx)));
   else{
    row.append(actionButton('wp-action-set',account.policy.enabled?'Change mandate':'Grant mandate',false,b=>openActionDialog(b,'Set',setForm(account,deps.now()),ctx)));
    if(account.policy.enabled)row.append(actionButton('wp-action-revoke','Revoke mandate',true,b=>openActionDialog(b,'Revoke',revokeForm(account),ctx)));
   }
   const f=document.createDocumentFragment();
   f.append(row);
   if(wallet.kind!=='connected')f.append(h('p',{class:'muted'},'Connect the owner wallet to sign these actions.'));
   return f;
  });
  return section;
 }

 function createView():HTMLElement[] {
  const container=h('section',{'aria-labelledby':'wp-create'},h('h2',{id:'wp-create'},'New account'));
  const nodes=[h('p',{class:'crumb'},h('a',{href:'/','data-link':true},'All accounts')),h('h1',{tabindex:'-1'},'Create account'),
   h('p',{class:'lead'},'Creates a script-controlled account owned by the connected wallet. No agent can spend until you grant a mandate.'),container];
  if(wallet.kind!=='connected'){
   container.append(walletNotice(wallet,deps.network)??notice('warn','Connect the owner wallet','Connect the wallet that will own the account, then fill in the amounts.'));
   return nodes;
  }
  const ctx:FlowContext={owner:deps.owner,wallet:()=>wallet,descriptor:null,account:null};
  ownerAction(container,'Create',createForm(ctx),ctx,()=>navigate('/'));
  return nodes;
 }

 function connectView(current:number):HTMLElement[] {
  const slot=h('div');
  void load(current,slot,'Loading accounts...',()=>deps.activity.accounts(),(descriptors:Descriptor[])=>descriptors.length
   ?h('ul',{class:'cards',id:'wp-agent-accounts'},...descriptors.map(d=>h('li',{class:'card'},
     h('div',{class:'card-head'},h('h3',null,'Account ID'),h('span',{class:'badge network'},deps.network)),
     h('p',null,h('code',{class:'hash'},d.accountId)),
     h('pre',{class:'resource'},`node off-chain/sdk/dist/stdio-server.js --account ${d.accountId}`))))
   :notice('info','No accounts yet','Create and register an account before connecting an agent.'));
  const tools=['wallet_balance','wallet_permissions','wallet_preview','wallet_pay','wallet_status','wallet_receipt'];
  return [
   h('h1',{tabindex:'-1'},'Connect an agent'),
   h('p',{class:'lead'},'Agents use the WarpPact SDK or the local MCP server. They get a narrow, account-scoped credential and never an owner key.'),
   h('section',{'aria-labelledby':'wp-agent-steps'},h('h2',{id:'wp-agent-steps'},'Steps'),
    h('ol',{class:'steps'},
     h('li',null,'Grant a mandate on the account policy page and wait until it is confirmed.'),
     h('li',null,'On the gateway host, the operator issues an agent credential scoped to one account. This console never sees, stores or displays it.'),
     h('li',null,'Configure the agent with the account ID below and the credential through the local launcher described in the SDK package README.'),
     h('li',null,'Payment requests are authenticated separately from this owner session and are checked against the on-chain mandate.'))),
   h('section',{'aria-labelledby':'wp-agent-tools'},h('h2',{id:'wp-agent-tools'},'What the agent can call'),
    h('ul',{id:'wp-agent-tool-list'},...tools.map(t=>h('li',null,h('code',null,t)))),
    notice('info','No owner capability','Agents cannot create, fund, change, revoke, withdraw or close accounts, and cannot submit arbitrary transactions.')),
   h('section',{'aria-labelledby':'wp-agent-accounts-title'},h('h2',{id:'wp-agent-accounts-title'},'Your accounts'),slot),
  ];
 }

 function tabs(route:Route&{id:string}):HTMLElement {
  const items:[Route,string][]=[[{name:'account',id:route.id},'Overview'],[{name:'policy',id:route.id},'Policy'],[{name:'activity',id:route.id,op:null},'Activity']];
  return h('nav',{class:'tabs','aria-label':'Account sections'},h('ul',null,...items.map(([target,label])=>
   h('li',null,h('a',{href:href(target),'data-link':true,'aria-current':target.name===route.name?'page':undefined},label)))));
 }

 async function load<T>(current:number,slot:HTMLElement,label:string,run:()=>Promise<T>,show:(value:T)=>Node|Promise<Node>,from:PairTarget='owner'):Promise<void> {
  slot.replaceChildren(loading(label));slot.setAttribute('aria-busy','true');
  let node:Node;
  try{node=await show(await run());}
  catch(error){
   const known=errorCode(error);
   // A gateway session covers one account, so another account needs its own code.
   const pairable=known==='UNAUTHENTICATED'||(from==='activity'&&known==='SCOPE_DENIED');
   node=deps.pair&&pairable?pairingForm(from,()=>void render(true)):errorPanel(error,()=>void load(current,slot,label,run,show,from));
  }
  if(current!==token)return;
  slot.replaceChildren(node);slot.removeAttribute('aria-busy');
 }

 // The code is sent once and never stored; the session lives in an HttpOnly cookie this page cannot read.
 const PAIRING:Record<PairTarget,{title:string;body:string;label:string;hint:string;invalid:string;refused:string}>={
  owner:{title:'Owner session not paired',
   body:'Pair this browser with the local owner service to read accounts and prepare owner actions. Pairing cannot sign: every change still needs your wallet.',
   label:'Owner service code',hint:'64 hexadecimal characters, from the private pairing file the owner service was started with.',
   invalid:'Enter all 64 hexadecimal characters of the owner service code.',
   refused:'Code not accepted. The owner service pairs once per start. If this code was used before, restart the owner service, then enter it again.'},
  activity:{title:'Activity not paired for this account',
   body:'Pair this browser with the local gateway to read payments, receipts and delivered resources for this account. Read only: it cannot sign, pay or change anything.',
   label:'Gateway pairing code',hint:'12 characters printed by the gateway pair command for this account. Spaces and hyphens are ignored.',
   invalid:'Enter the 12-character code exactly as printed.',
   refused:'Code not accepted. Each code works once and expires after 10 minutes. Ask the operator for a new one.'},
 };
 function pairingForm(target:PairTarget,paired:()=>void):HTMLElement {
  const text=PAIRING[target];
  const field=input('wp-pair-code',text.label,text.hint,{maxlength:'96'});
  const result=h('div',{id:'wp-pair-result'});
  const submit=h('button',{type:'submit',id:'wp-pair-submit'},'Pair browser');
  const form=h('form',{class:'owner-form',id:'wp-pair-form','data-target':target,novalidate:true},
   notice('info',text.title,text.body),field.wrap,h('p',{class:'actions'},submit),result);
  form.addEventListener('submit',async event=>{
   event.preventDefault();
   result.replaceChildren();
   const code=normalizeCode(target,field.input.value);
   if(!field.fail(code?null:text.invalid)){field.input.focus();return;}
   submit.disabled=true;
   try{await deps.pair!(target,code!);}
   catch(error){
    submit.disabled=false;
    const known=errorCode(error);
    if(known==='UNAUTHENTICATED'||known==='BUSY'){field.fail(known==='BUSY'?'Too many attempts. Wait a minute, then try again.':text.refused);field.input.focus();}
    else{result.replaceChildren(errorPanel(error));submit.focus();}
    return;
   }
   field.input.value='';announce('Browser paired');paired();
  });
  return form;
 }

 function homeView(current:number):HTMLElement[] {
  const walletSection=h('section',{'aria-labelledby':'wp-owner-wallet'},h('h2',{id:'wp-owner-wallet'},'Owner wallet'));
  if(wallet.kind==='connected'){
   walletSection.append(h('p',null,'Connected wallet key hash: ',h('code',{class:'hash',id:'wp-owner-key'},wallet.ownerKeyHash)));
   if(connectedWallets.length>1){
    const roster=h('ul',{class:'wallet-roster',id:'wp-wallet-roster'},...connectedWallets.map(entry=>{
     const isActive=wallet.kind==='connected'&&wallet.wallet.key===entry.wallet.key;
     const toggle=isActive?null:h('button',{type:'button',class:'secondary','data-roster-switch':entry.wallet.key},`Use ${entry.wallet.name}`);
     toggle?.addEventListener('click',()=>activateWallet(entry));
     return h('li',{class:`wallet-chip-card${isActive?' active':''}`},
      h('div',{class:'card-head'},h('strong',null,entry.wallet.name),isActive?h('span',{class:'badge ok'},'Active'):h('span',{class:'badge'},'Standby')),
      h('code',{class:'hash'},entry.ownerKeyHash),
      toggle?h('div',{class:'actions'},toggle):null);
    }));
    walletSection.append(roster);
   }
  }else{
   const notice_=walletNotice(wallet,deps.network);
   walletSection.append(notice_??h('p',null,'Connect the wallet that owns your accounts. Reading balances does not need a wallet; owner actions do.'));
   if(discoverWallets(deps.cardano()).length===0)walletSection.append(notice('info','No wallet found','No CIP-30 wallet extension was detected in this browser.'));
  }
  const accountsSlot=h('div');
  void load(current,accountsSlot,'Loading accounts...',()=>deps.activity.accounts(),descriptors=>{
   if(!descriptors.length)return notice('info','No accounts yet','No account is registered for this owner session.',h('p',null,h('a',{href:'/accounts/new','data-link':true},'Create an account')));
   const activeOwnerKey=wallet.kind==='connected'?wallet.ownerKeyHash:null;
   const activeOwned=activeOwnerKey===null?null:descriptors.filter(d=>d.ownerKeyHash===activeOwnerKey).length;
   const strip=h('div',{class:'overview-strip',id:'wp-vault-summary'},
    h('span',{class:'badge'},`Registered vaults: ${descriptors.length}`),
    connectedWallets.length>0?h('span',{class:'badge info'},`Connected wallets: ${connectedWallets.length}`):null,
    activeOwned!==null?h('span',{class:'badge ok'},`Owned by active wallet: ${activeOwned}`):null);
   const listNode=h('ul',{class:'cards'},...descriptors.map(d=>accountCard(d,wallet,connectedWallets,activateWallet)));
   return h('div',null,strip,listNode);
  });
  return [
   h('h1',{tabindex:'-1'},'Owner console'),
   h('p',{class:'lead'},'Fund a script-controlled account, grant an agent a narrow spending mandate and recover funds without the gateway.'),
   walletSection,
   h('section',{'aria-labelledby':'wp-accounts'},h('h2',{id:'wp-accounts'},'Accounts'),accountsSlot),
  ];
 }

 function accountRoute(route:Route&{id:string},current:number):HTMLElement[] {
  const slot=h('div');
  const heading=h('h1',{tabindex:'-1'},route.name==='account'?'Account':route.name==='policy'?'Spending policy':'Activity');
  const refresh=actionButton('wp-refresh','Refresh',true,()=>void render(false).then(()=>document.getElementById('wp-refresh')?.focus()));
  const nodes=[h('p',{class:'crumb'},h('a',{href:'/','data-link':true},'All accounts')),heading,h('p',{class:'account-id'},h('code',{class:'hash'},route.id)),tabs(route),h('p',{class:'actions'},refresh),slot];
  const withActions=(view:HTMLElement,a:Account,which:'account'|'policy')=>{const f=document.createDocumentFragment();const p=pendingFor(route.id,a);if(p)f.append(p);f.append(view);if(which==='account')f.append(paymentPreview(a,deps.now));f.append(actionsSection(current,a,which));return f;};
  const closing=submissions.find(x=>x.accountId===route.id&&x.kind==='Close');
  const read=()=>deps.owner.read(route.id).catch((error:unknown):null=>{if(closing&&errorCode(error)==='NOT_FOUND')return null;throw error;});
  const closed=()=>notice('info','No account output on chain','The chain has no current output for this account. That is what a confirmed Close looks like: check the payout to your owner address in this transaction.',h('p',{id:'wp-close-tx'},closing?.txId?code(closing.txId):'Transaction ID unknown'));
  if(route.name==='account')void load(current,slot,'Loading account...',read,a=>a?withActions(accountView(a,deps.now(),deps.network),a,'account'):closed());
  if(route.name==='policy')void load(current,slot,'Loading policy...',read,a=>a?withActions(policyView(a,deps.now()),a,'policy'):closed());
  if(route.name==='activity'){
   const receiptSlot=h('div');
   nodes.splice(nodes.length-1,0,receiptSlot);
   const showReceipt=()=>{
    const op=route.op;
    if(!op)return;
    if(!deps.receipts)receiptSlot.append(notice('info','Receipt unavailable','No receipt reader is configured for this console.'));
    else void load(current,receiptSlot,'Loading receipt...',async()=>{
     try{return await deps.receipts!.getReceipt(route.id,op);}catch(error){if(errorCode(error)==='NOT_CONFIRMED')return null;throw error;}
    },receipt=>receipt?receiptView(receipt):notice('warn','Receipt pending','This payment is not confirmed yet. A receipt exists only after inclusion plus one newer block.'),'activity');
   };
   const items=h('ol',{class:'cards',id:'wp-activity'});
   const more=h('p');
   const page=async(cursor:string|null):Promise<void>=>{
    const result=await deps.activity.activity(route.id,cursor);
    items.append(...result.items.map(operationItem));
    more.replaceChildren();
    if(result.nextCursor){const b=h('button',{type:'button',class:'secondary'},'Load older activity');b.addEventListener('click',()=>{b.disabled=true;void page(result.nextCursor).then(()=>announce('Older activity loaded'),error=>more.replaceChildren(errorPanel(error)));});more.append(b);}
   };
   void load(current,slot,'Loading activity...',()=>page(null),()=>{
    if(current===token)showReceipt();
    if(!items.children.length)return notice('info','No activity yet','No payment has been requested from this account.');
    const f=document.createDocumentFragment();f.append(h('h2',null,'Operations'),items,more);return f;
   },'activity');
  }
  return nodes;
 }

 async function render(moveFocus:boolean):Promise<void> {
  const current=++token;
  const route=parseRoute(location.pathname,location.search);
  document.title=title(route);
  markNav(route);
  let nodes:HTMLElement[];
  switch(route.name){
   case 'home':nodes=homeView(current);break;
   case 'account':case 'policy':case 'activity':nodes=accountRoute(route,current);break;
   case 'new':nodes=createView();break;
   case 'connect':nodes=connectView(current);break;
   default:nodes=[h('h1',{tabindex:'-1'},'Page not found'),h('p',null,h('a',{href:'/','data-link':true},'Back to the owner console'))];
  }
  main.replaceChildren(...nodes);
  if(moveFocus){main.querySelector('h1')?.focus();announce(document.title.replace(/ - WarpPact$/,''));}
 }

 function navigate(path:string):void {
  history.pushState(null,'',path);void render(true);
 }
 root.addEventListener('click',event=>{
  const link=(event.target as Element|null)?.closest?.('a[data-link]') as HTMLAnchorElement|null;
  if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  const url=new URL(link.href);
  if(url.origin!==location.origin)return;
  event.preventDefault();navigate(url.pathname+url.search);
 });
 addEventListener('popstate',()=>void render(true));
 renderWalletArea();
 void render(false);
 return {navigate};
}
