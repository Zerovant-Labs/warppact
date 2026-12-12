import {TxBuilder,addWitnesses,minFee,signedKeyHashes,toUtxo,type Utxo} from '@meshsdk/transaction';
import {isDeepStrictEqual} from 'node:util';
import {deserializeTx,readTransactionItems} from '@meshsdk/core-cst';
import {ContractError,addressBytes,enterpriseAddress,parameterData,parseQuantity,schemas,
  type Account,type Descriptor,type Draft,type Observation,type OwnerPort,type Point,type Preview,type SignedAttempt,type WalletPort} from '@warppact/v1';
import {decodeAccount} from './account.js';
import {readSnapshot,type AccountProvider} from './provider.js';
import {paymentPreview} from './payment.js';
import {buildUnsigned,type BuildEnvironment,type UnsignedOptions,type UnsignedResult} from './mesh.js';
import {validityWindow,type EraProfile} from './time.js';
import type {ScriptSource} from './descriptor.js';

export type ConstructionContext={environment:BuildEnvironment;era:EraProfile;point:Point};
export interface ConstructionProvider extends AccountProvider {
  context():Promise<ConstructionContext>;
  resolve(refs:string[]):Promise<Utxo[]>;
  verifyCreation(descriptor:Descriptor):Promise<boolean>;
  submit?(signedCborHex:string):Promise<string>;
  submitWithOutcome?(signedCborHex:string,expectedTxId?:string):Promise<import('./blockfrost.js').SubmitResult>;
  identityProbe?():Promise<{path:string;ok:boolean;diagnostic?:import('./blockfrost.js').ProviderDiagnostic}[]>;
  observe?(txId:string,stateRef:string,validToSlot:string|null):Promise<Observation>;
}
export type RuntimeOptions={ownerKeyHash:string;provider:ConstructionProvider;scripts:ScriptSource;descriptors:Descriptor[];clock:()=>bigint;
  signer:Pick<WalletPort,'authorizePay'>|null;delegateFunds:{feeRefs:string[];collateralRef:string}|null;
  construct?:(options:UnsignedOptions)=>Promise<UnsignedResult>};
type BuiltContext={draft:Draft;options:UnsignedOptions;preview:Preview|null;descriptor:Descriptor|null;signed:SignedAttempt|null;submitted:boolean};
const ref=(u:Utxo)=>u.txHash+'#'+u.outputIndex;
const equal=isDeepStrictEqual;
const fail=(code:ConstructorParameters<typeof ContractError>[0],message:string):never=>{throw new ContractError(code,message);};
function paymentKey(address:string):string {
  const bytes=addressBytes(address);if (![0,2,6].includes(bytes[0]>>>4)) return fail('INVALID_INPUT','Expected payment key address');
  return Buffer.from(bytes.slice(1,29)).toString('hex');
}
export function createEngineRuntime(options:RuntimeOptions) {
  enterpriseAddress(options.ownerKeyHash);
  const descriptors=new Map<string,Descriptor>(),built=new Map<string,BuiltContext>(),previews=new Map<string,Preview>(),attempts=new Map<string,{inputRef:string;validToSlot:string}>();
  for (const input of options.descriptors) {
    const d=structuredClone(schemas.descriptor.parse(input));
    if (d.ownerKeyHash!==options.ownerKeyHash || descriptors.has(d.accountId)) fail('INVALID_INPUT','Owner descriptor scope mismatch');
    descriptors.set(d.accountId,d);
  }
  const safe=async<T>(work:()=>Promise<T>):Promise<T>=>{try{return await work();}catch(error){if(error instanceof ContractError)throw error;return fail('PROVIDER_UNAVAILABLE','Chain operation is unavailable');}};
  const discover=async(input:Descriptor):Promise<Account>=>safe(async()=>{
    const descriptor=structuredClone(schemas.descriptor.parse(input));
    if(descriptor.ownerKeyHash!==options.ownerKeyHash)fail('SCOPE_DENIED','Descriptor is outside owner scope');
    await options.scripts.verify(descriptor);
    if(await options.provider.verifyCreation(descriptor)!==true)fail('NOT_CONFIRMED','Account creation is not confirmed');
    const snapshot=await readSnapshot(options.provider,descriptor);
    const account=decodeAccount(descriptor,snapshot,options.clock());
    descriptors.set(descriptor.accountId,descriptor);return account;
  });
  const read=async(id:string):Promise<Account>=>{
    const descriptor=descriptors.get(id);if(!descriptor)return fail('NOT_FOUND','Account descriptor is not registered');
    return discover(descriptor);
  };
  const resolve=async(refs:string[]):Promise<Utxo[]>=>{
    if(refs.length===0 || refs.length>128 || new Set(refs).size!==refs.length)fail('INVALID_INPUT','Input references must be unique and bounded');
    refs.forEach(r=>parameterData(options.ownerKeyHash,r));
    const inputs=await safe(()=>options.provider.resolve(refs));
    if(!Array.isArray(inputs) || inputs.length!==refs.length || inputs.some(u=>!refs.includes(ref(u))) || new Set(inputs.map(ref)).size!==refs.length)fail('STALE_STATE','Wallet inputs changed; refresh the preview');
    return inputs.map(u=>toUtxo(u));
  };
  const context=async()=>{
    const health=await safe(()=>options.provider.health());
    if(health.ready!==true)fail('PROVIDER_UNAVAILABLE','Chain provider is not ready');
    if(health.genesisHash!==options.provider.genesisHash)fail('NETWORK_MISMATCH','Provider genesis changed');
    const ctx=await safe(()=>options.provider.context());
    if(ctx.environment.networkName!==options.provider.network)fail('NETWORK_MISMATCH','Construction network mismatch');
    parseQuantity(ctx.point.slot);if(!/^[0-9a-f]{64}$/.test(ctx.point.blockHash))fail('PROVIDER_UNAVAILABLE','Invalid canonical point');
    return ctx;
  };
  const remember=(result:UnsignedResult,input:UnsignedOptions,preview:Preview|null):BuiltContext=>{
    const draft=schemas.draft.parse(result.draft);
    let descriptor:Descriptor|null=null;
    if(input.action.kind==='Create') {
      const txId=String(deserializeTx(draft.unsignedTxCborHex).getId());
      descriptor=schemas.descriptor.parse({accountId:input.instance.network+':'+input.instance.scriptHash+'.5750',
        ownerKeyHash:input.instance.ownerKeyHash,seedRef:input.instance.seedRef,scriptHash:input.instance.scriptHash,
        blueprintHash:input.instance.blueprintHash,creationTxId:txId,genesisHash:input.instance.genesisHash});
    }
    const {environment,...publicInput}=input;
    const item:BuiltContext={draft:structuredClone(draft),options:{...structuredClone(publicInput),environment},preview:preview?structuredClone(preview):null,descriptor,signed:null,submitted:false};
    if(built.size>=64)built.delete(built.keys().next().value!);built.set(draft.bodyCborHex,item);return item;
  };
  const lookup=(draft:Draft):BuiltContext=>{
    const canonical=schemas.draft.parse(draft),item=built.get(canonical.bodyCborHex);
    if(!item || !equal(canonical,item.draft))return fail('INVALID_INPUT','Draft was not built by this engine');
    if(options.clock()>=BigInt(item.options.validity.upperTimeMs))fail('STALE_STATE','Draft has expired; build a new preview');
    return item;
  };
  const verifySigned=async(item:BuiltContext,hex:string):Promise<SignedAttempt>=>{
    try {
      const before=readTransactionItems(item.draft.unsignedTxCborHex),after=readTransactionItems(hex);
      const signedTx=deserializeTx(hex),witnessSet=signedTx.witnessSet();
      if(new Set(after.entries.map(e=>e.key)).size!==after.entries.length || (witnessSet.vkeys()?.values().length??0)!==1 ||
        (witnessSet.bootstraps()?.values().length??0)!==0)fail('SIGN_DENIED','Exactly one key witness is required');
      const sameBytes=(a:Uint8Array|undefined,b:Uint8Array|undefined)=>a!==undefined&&b!==undefined&&Buffer.from(a).equals(Buffer.from(b));
      if(before.top.items.length!==after.top.items.length || !sameBytes(before.top.items[0],after.top.items[0]) ||
        !sameBytes(before.top.items[2],after.top.items[2]) || before.top.items.length===4&&!sameBytes(before.top.items[3],after.top.items[3]) ||
        signedTx.isValid()!==true)fail('SIGN_DENIED','Signed transaction changed the approved body');
      const nonKeys=(tx:typeof before)=>tx.entries.filter(e=>e.key!==0n).map(e=>[e.key.toString(),Buffer.from(e.value).toString('hex')]);
      if(!equal(nonKeys(before),nonKeys(after)))fail('SIGN_DENIED','Signed transaction changed script witnesses');
      const env=item.options.environment;
      const decoded=await new TxBuilder({network:env.network,params:env.params}).fromCbor(hex,{knownUtxos:[...item.options.feeInputs,item.options.collateralInput,...(item.options.state?[item.options.state]:[])]});
      const keys=await signedKeyHashes(hex);
      if(keys.length!==1 || keys[0]!==item.options.signerKeyHash || hex.length/2>(env.params?.maxTxSize??0))fail('SIGN_DENIED','Unexpected or missing transaction signature');
      if(!env.params)return fail('PROVIDER_UNAVAILABLE','Protocol parameters are unavailable');
      const extraBytes=Math.max(0,hex.length/2-item.draft.unsignedTxCborHex.length/2-112);
      const fee=minFee(decoded.prototype,{params:env.params,vkeyWitnesses:1,inputs:[...item.options.feeInputs,item.options.collateralInput,...(item.options.state?[item.options.state]:[])]})+BigInt(extraBytes)*BigInt(env.params.minFeeA);
      if(decoded.fee<fee)fail('COST_LIMIT','Signed transaction fee does not cover its witness size');
      return schemas.signedAttempt.parse({txId:decoded.txHash,signedCborHex:hex,inputRef:item.draft.inputRef,validToSlot:item.draft.validToSlot});
    } catch(error) {if(error instanceof ContractError)throw error;return fail('SIGN_DENIED','Transaction witnesses were refused');}
  };
  const owner:OwnerPort={read,async build(input){
    const request=schemas.ownerBuildRequest.parse(input),action=request.ownerAction;
    if(paymentKey(request.changeAddress)!==options.ownerKeyHash || action.kind==='Create'&&action.ownerKeyHash!==options.ownerKeyHash)fail('SCOPE_DENIED','Owner wallet does not match this service');
    const descriptor=request.descriptor;
    if(descriptor && !equal(descriptors.get(descriptor.accountId),descriptor))fail('SCOPE_DENIED','Descriptor is outside owner scope');
    // CIP-30 getUtxos returns the whole wallet. Select a bounded set of plain-ADA inputs under the
    // owner payment key (always the Create seed), never the collateral; inputs are then re-read.
    let wallet:Utxo[],collateral:Utxo;
    if(request.collateralUtxos.length!==1 || request.walletUtxos.length===0 || request.walletUtxos.length>512)fail('COST_LIMIT','Select one separate collateral input and external fee inputs');
    try{wallet=request.walletUtxos.map(hex=>toUtxo(hex));collateral=toUtxo(request.collateralUtxos[0]);}catch{return fail('INVALID_INPUT','Malformed wallet input CBOR');}
    const seed=action.kind==='Create'?action.seedRef:null;
    const plain=(u:Utxo)=>!u.datum && !u.script && Object.keys(u.value).every(unit=>unit==='lovelace') && paymentKey(u.address)===options.ownerKeyHash;
    const candidates=[...new Map(wallet.filter(u=>ref(u)!==ref(collateral) && (plain(u) || ref(u)===seed)).map(u=>[ref(u),u])).values()]
      .sort((a,b)=>ref(a)===seed?-1:ref(b)===seed?1:a.value.lovelace===b.value.lovelace?0:a.value.lovelace>b.value.lovelace?-1:1).slice(0,8);
    if(candidates.length===0 || seed!==null && ref(candidates[0])!==seed)fail(seed===null?'COST_LIMIT':'INVALID_INPUT',seed===null?'No plain ADA owner input is available for fees':'The Create seed must be a plain ADA owner input from this wallet');
    const supplied=[...candidates,collateral],canonical=await resolve(supplied.map(ref));
    if(supplied.some(u=>!equal(u,canonical.find(c=>ref(c)===ref(u)))))fail('STALE_STATE','Wallet input differs from the chain');
    const account=descriptor?await discover(descriptor):null;
    const instance=descriptor?await options.scripts.verify(descriptor):await options.scripts.derive(options.ownerKeyHash,(action as Extract<typeof action,{kind:'Create'}>).seedRef);
    if(instance.genesisHash!==options.provider.genesisHash || instance.network!==options.provider.network)fail('NETWORK_MISMATCH','Script source does not match provider genesis');
    const state=account?(await resolve([account.stateRef]))[0]:null,ctx=await context();
    const args:UnsignedOptions={instance,environment:ctx.environment,account,state,action,feeInputs:canonical.filter(u=>candidates.some(c=>ref(c)===ref(u))),
      collateralInput:canonical.find(u=>ref(u)===ref(collateral))!,signerKeyHash:options.ownerKeyHash,changeAddress:request.changeAddress,
      validity:validityWindow(ctx.era,ctx.point,options.clock(),null)};
    const result=await safe(()=>(options.construct??buildUnsigned)(args));remember(result,args,null);
    return schemas.ownerBuildResult.parse(result);
  },async assemble(draft,witnesses){const item=lookup(draft);
    if(item.options.account){const account=await read(item.options.account.accountId);if(account.stateRef!==draft.inputRef || account.confidence!=='confirmed')fail('STALE_STATE','Account changed before witness assembly');}
    let hex:string;try{hex=await addWitnesses(item.draft.unsignedTxCborHex,witnesses);}catch{return fail('SIGN_DENIED','Owner witness assembly refused');}return (await verifySigned(item,hex)).signedCborHex;}};
  const wallet:WalletPort={read,async preview(id,intent,quote){
    const preview=paymentPreview(await read(id),intent,quote,options.clock());
    if(previews.size>=64)previews.delete(previews.keys().next().value!);previews.set(JSON.stringify(preview),structuredClone(preview));return preview;
  },async buildPay(input,expectedRef){
    const preview=schemas.preview.parse(input),account=await read(preview.accountId);
    if(!previews.has(JSON.stringify(preview)))fail('INVALID_INPUT','Payment preview was not issued by this engine');
    if(account.stateRef!==expectedRef || preview.stateRef!==expectedRef || options.clock()>=BigInt(preview.expiresAtMs))fail('STALE_STATE','Payment requires a new preview');
    const check=paymentPreview(account,{kind:'direct',amount:preview.amount,payTo:preview.payTo,asset:'lovelace'},null,options.clock());
    if(preview.feeUpper!==check.feeUpper || preview.collateralUpper!==check.collateralUpper)fail('INVALID_INPUT','Preview cost bounds differ');
    const funds=options.delegateFunds,delegate=account.policy.delegateKeyHash;
    if(!funds || !delegate)return fail('PROVIDER_UNAVAILABLE','Delegate operating funds are unavailable');
    const resolved=await resolve([...funds.feeRefs,funds.collateralRef,account.stateRef]);
    const ctx=await context(),instance=await options.scripts.verify(descriptors.get(account.accountId)!);
    const args:UnsignedOptions={instance,environment:ctx.environment,account,state:resolved.find(u=>ref(u)===account.stateRef)!,
      feeInputs:resolved.filter(u=>funds.feeRefs.includes(ref(u))),collateralInput:resolved.find(u=>ref(u)===funds.collateralRef)!,
      signerKeyHash:delegate,changeAddress:enterpriseAddress(delegate),action:{kind:'Pay',amount:preview.amount},
      validity:validityWindow(ctx.era,ctx.point,options.clock(),BigInt(preview.expiresAtMs)<BigInt(account.policy.expiryMs)?BigInt(preview.expiresAtMs):BigInt(account.policy.expiryMs))};
    const result=await safe(()=>(options.construct??buildUnsigned)(args));remember(result,args,preview);return result.draft;
  },async authorizePay(draft,preview){
    const item=lookup(draft);if(item.options.action.kind!=='Pay' || !equal(item.preview,schemas.preview.parse(preview)))fail('SCOPE_DENIED','Draft does not match the payment preview');
    if(item.signed)return structuredClone(item.signed);
    const account=await read(preview.accountId);
    if(account.stateRef!==draft.inputRef || account.confidence!=='confirmed')fail('STALE_STATE','State changed before signing');
    paymentPreview(account,{kind:'direct',amount:preview.amount,payTo:preview.payTo,asset:'lovelace'},null,options.clock());
    const signer=options.signer;if(!signer)return fail('PROVIDER_UNAVAILABLE','Delegate signer is unavailable');
    let attempt:SignedAttempt;try{attempt=schemas.signedAttempt.parse(await signer.authorizePay(structuredClone(draft),structuredClone(preview)));}catch(error){if(error instanceof ContractError)throw error;return fail('SIGN_DENIED','Delegate signing refused');}
    const verified=await verifySigned(item,attempt.signedCborHex);if(!equal(attempt,verified))fail('SIGN_DENIED','Signer returned inconsistent transaction identity');
    item.signed=verified;if(attempts.size>=4096)attempts.delete(attempts.keys().next().value!);attempts.set(verified.txId,{inputRef:verified.inputRef,validToSlot:verified.validToSlot});return structuredClone(verified);
  },async submitDirect(input){
    const attempt=schemas.signedAttempt.parse(input),item=[...built.values()].find(c=>equal(c.signed,attempt));
    if(!item || item.preview?.intent.kind!=='direct')return fail('SCOPE_DENIED','Direct submission requires this engine’s direct payment attempt');
    lookup(item.draft);
    if(item.submitted)fail('RECONCILE_REQUIRED','Submission requires reconciliation');
    const submit=options.provider.submit?.bind(options.provider);if(!submit)return fail('PROVIDER_UNAVAILABLE','Chain submission is unavailable');
    item.submitted=true;
    try{const id=await submit(attempt.signedCborHex);if(id!==attempt.txId)fail('RECONCILE_REQUIRED','Submission acknowledgement is ambiguous');return id;}
    catch{return fail('RECONCILE_REQUIRED','Submission outcome is unknown; retain the original attempt');}
  },async observe(txId,stateRef){
    parameterData(options.ownerKeyHash,stateRef);if(!/^[0-9a-f]{64}$/.test(txId))fail('INVALID_INPUT','Invalid transaction identity');
    // validToSlot is known only for attempts this process authorized; otherwise expiry cannot be
    // proven, so the observation stays unseen/unknown and E04 holds the reservation (fail-safe).
    const attempt=attempts.get(txId)??null;if(attempt && attempt.inputRef!==stateRef)fail('INVALID_INPUT','Observation input does not match the attempt');
    if(!options.provider.observe)fail('PROVIDER_UNAVAILABLE','Chain observation is unavailable');
    const observation=schemas.observation.parse(await safe(()=>options.provider.observe!(txId,stateRef,attempt?.validToSlot??null)));
    if(BigInt(observation.depth)>0n !== ['included','conflicting','expiredUnspent'].includes(observation.kind))fail('PROVIDER_UNAVAILABLE','Inconsistent chain observation');
    return observation;
  }};
  return {owner,wallet,discover,async descriptorForDraft(draft:Draft){const item=lookup(draft);if(!item.descriptor)return fail('SCOPE_DENIED','Only this runtime’s Create draft has a descriptor');return structuredClone(item.descriptor);},
    async health(){try{const h=await options.provider.health();return h.ready===true&&h.genesisHash===options.provider.genesisHash;}catch{return false;}}};
}
