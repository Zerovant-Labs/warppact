import {TxBuilder,collateral,collateralReturn,getUtxoMinLovelace,guard,minCoin,minFee,mint,output,spend,toMeshUtxo,toUtxo,validity,
  type BuiltTx,type OutputPart,type TxBuilderOptions,type TxPart,type Utxo} from '@meshsdk/transaction';
import {deserializePlutusScript,deserializeTx,parseDatumCbor,readTransactionItems,resolveDataHash} from '@meshsdk/core-cst';
import {ContractError,actionData,addressBytes,dataToCbor,datumData,enterpriseAddress,mintData,parseQuantity,schemas,
  type Account,type Draft,type IndexedOutput,type OwnerAction,type OwnerSummary,type SpendAction} from '@warppact/v1';
import {accountDatum,accountTransition} from './transaction.js';
import type {ScriptInstance} from './descriptor.js';
import type {ValidityWindow} from './time.js';

export type BuildEnvironment=Pick<TxBuilderOptions,'network'|'params'|'costModels'|'evaluator'> & {networkName:'devnet'|'preprod'};
export type UnsignedOptions={instance:ScriptInstance;environment:BuildEnvironment;account:Account|null;state:Utxo|null;
  feeInputs:Utxo[];collateralInput:Utxo;signerKeyHash:string;changeAddress:string;validity:ValidityWindow;action:OwnerAction|SpendAction};
export type UnsignedSummary=OwnerSummary|{action:'Pay';accountId:string;stateRef:string;inputs:string[];outputs:IndexedOutput[];
  fee:string;collateralAtRisk:string;validToSlot:string};
export type BuildOptions=UnsignedOptions;
export type BuildResult=UnsignedResult;
export type UnsignedResult={draft:Draft;summary:UnsignedSummary};
const ref=(utxo:Utxo)=>utxo.txHash+'#'+utxo.outputIndex;
const invalid=(message:string):never=>{throw new ContractError('INVALID_INPUT',message);};
const cost=(message:string):never=>{throw new ContractError('COST_LIMIT',message);};
function dataIdentity(hex:string):string {
  try {return JSON.stringify(parseDatumCbor(hex),(_,value)=>typeof value==='bigint'?value.toString():value);}
  catch {return invalid('Invalid account datum CBOR');}
}
function keyOf(address:string):string {
  const bytes=addressBytes(address),kind=bytes[0]>>>4;
  if (![0,2,6].includes(kind)) return invalid('External funds must use a payment key');
  return Buffer.from(bytes.slice(1,29)).toString('hex');
}
function plainKey(input:Utxo,signer:string):Utxo {
  let utxo:Utxo;
  try {utxo=toUtxo(input);} catch {return invalid('Invalid external input');}
  if (utxo.datum || utxo.script || Object.keys(utxo.value).some(unit=>unit!=='lovelace') || keyOf(utxo.address)!==signer) {
    return invalid('External inputs must be plain ADA controlled by the required signer');
  }
  parseQuantity(utxo.value.lovelace.toString());return utxo;
}
function minimum(utxo:Utxo,coinsPerUtxoSize:number):bigint {
  return getUtxoMinLovelace(toMeshUtxo(utxo).output,coinsPerUtxoSize);
}
function requireMinimum(part:OutputPart,amount:bigint,coinsPerUtxoSize:number):void {
  if (amount<minCoin(part,{coinsPerUtxoSize})) throw new ContractError('MIN_OUTPUT','Output is below its current minimum');
}
function indexed(utxo:Utxo,index:number):IndexedOutput {
  const assets:Record<string,string>={};
  for (const [unit,quantity] of Object.entries(utxo.value)) if (unit!=='lovelace') assets[unit.slice(0,56)+'.'+unit.slice(56)]=quantity.toString();
  return {index:index.toString(),address:utxo.address,lovelace:utxo.value.lovelace.toString(),assets,
    datumHash:utxo.datum?.type==='inline'?String(resolveDataHash(utxo.datum.data.content,'CBOR')):utxo.datum?.hash??null};
}
function sameOutput(actual:Utxo,expected:Utxo):boolean {
  return actual.address===expected.address && !actual.script && !expected.script &&
    Object.keys(actual.value).length===Object.keys(expected.value).length &&
    Object.entries(expected.value).every(([unit,quantity])=>actual.value[unit]===quantity) &&
    (expected.datum?.type==='inline'?actual.datum?.type==='inline' && dataIdentity(actual.datum.data.content)===dataIdentity(expected.datum.data.content):actual.datum===undefined);
}

async function constructUnsigned(options:UnsignedOptions):Promise<UnsignedResult> {
  const {instance,environment}=options;
  if (!environment.evaluator || !environment.params || !environment.costModels || typeof environment.evaluator.evaluateTx!=='function') {
    throw new ContractError('PROVIDER_UNAVAILABLE','Current protocol parameters and a script evaluator are required');
  }
  if (environment.networkName!==instance.network) throw new ContractError('NETWORK_MISMATCH','Builder network does not match account');
  enterpriseAddress(instance.ownerKeyHash);enterpriseAddress(options.signerKeyHash);
  const action=options.action.kind==='Pay'?schemas.spendAction.parse(options.action):schemas.ownerAction.parse(options.action);
  const window=options.validity;
  const from=parseQuantity(window.from),until=parseQuantity(window.until),upper=parseQuantity(window.upperTimeMs);
  if (until<=from || from>100000000000n || until>100000000000n) invalid('A finite bounded validity interval is required');
  if (environment.params.minFeeB>2000000) cost('Protocol minimum fee exceeds the attempt limit');
  const builder=new TxBuilder({network:environment.network,params:environment.params,costModels:environment.costModels,evaluator:environment.evaluator});
  if (builder.network.name!==environment.networkName || builder.network.networkId!==0 ||
      BigInt(builder.timeAt(until))!==upper || builder.timeAt(until)-builder.timeAt(from)>120000 ||
      builder.scriptAddress({code:instance.code,version:'V3'})!==instance.address ||
      deserializePlutusScript(instance.code,'V3').hash().toString()!==instance.scriptHash) invalid('Script identity or network validity profile mismatch');
  const transition=accountTransition(options.account,action,{ownerKeyHash:instance.ownerKeyHash,signerKeyHash:options.signerKeyHash,upperTimeMs:upper});
  if (!Array.isArray(options.feeInputs) || options.feeInputs.length===0 || options.feeInputs.length>64) invalid('Bounded explicit fee inputs are required');
  const fees=options.feeInputs.map(input=>plainKey(input,options.signerKeyHash));
  const collateralInput=plainKey(options.collateralInput,options.signerKeyHash);
  const refs=new Set(fees.map(ref));
  if (refs.size!==fees.length || refs.has(ref(collateralInput)) || collateralInput.value.lovelace===0n) invalid('Collateral must be separate from normal inputs');
  if (keyOf(options.changeAddress)!==options.signerKeyHash) invalid('Change address is not controlled by the required signer');
  if (action.kind==='Pay' && (options.changeAddress!==enterpriseAddress(options.signerKeyHash) ||
      transition.payout?.address===options.changeAddress ||
      fees.reduce((sum,input)=>sum+input.value.lovelace,collateralInput.value.lovelace)>10000000n)) cost('Delegate operating pool or change exceeds its bounds');
  const marker=instance.scriptHash+'5750',script={code:instance.code,version:'V3' as const};
  const parts:TxPart[]=fees.map(utxo=>spend.pubKey({utxo}));
  const expected:Utxo[]=[],known=[...fees,collateralInput];
  let state:Utxo|null=null;
  if (action.kind==='Create') {
    if (options.state!==null || action.seedRef!==instance.seedRef || !refs.has(action.seedRef)) invalid('Creation must consume its exact parameter seed');
  } else {
    if (!options.account || !options.state) invalid('An authentic account input is required');
    try {state=toUtxo(options.state!);} catch {return invalid('Invalid account input');}
    if (ref(state)!==options.account!.stateRef || refs.has(ref(state)) || ref(state)===ref(collateralInput) || state.address!==instance.address ||
        options.account!.accountId!==instance.network+':'+instance.scriptHash+'.5750' || state.script ||
        Object.keys(state.value).length!==2 || state.value[marker]!==1n ||
        state.value.lovelace!==BigInt(options.account!.principal)+BigInt(options.account!.reserve) ||
        state.datum?.type!=='inline' || dataIdentity(state.datum.data.content)!==dataIdentity(dataToCbor(datumData(accountDatum(options.account!))))) invalid('Account input does not match its confirmed state');
    parts.push(spend.plutus({utxo:state,script,redeemer:{data:{type:'CBOR',content:dataToCbor(actionData(action))}}}));known.push(state);
  }
  if (transition.mint) parts.push(mint.plutus({script,assets:{'5750':BigInt(transition.mint)},redeemer:{data:{type:'CBOR',content:dataToCbor(mintData(transition.mint===1?'Create':'Destroy'))}}}));
  if (transition.datum) {
    const datum={type:'inline' as const,data:{type:'CBOR' as const,content:dataToCbor(datumData(transition.datum))}};
    const next:Utxo={txHash:'00'.repeat(32),outputIndex:0,address:instance.address,value:{lovelace:BigInt(transition.lovelace),[marker]:1n},datum};
    const worstDatum={...transition.datum,seq:'9223372036854775807',reserve:'9223372036854775807',ceiling:'9223372036854775807',spent:'9223372036854775807',enabled:true,
      delegate:'00'.repeat(28),cap:'9223372036854775807',merchant:enterpriseAddress('01'.repeat(28)),expiryMs:'9223372036854775807'};
    const worst={...next,value:{lovelace:9223372036854775807n,[marker]:1n},datum:{type:'inline' as const,data:{type:'CBOR' as const,content:dataToCbor(datumData(worstDatum))}}};
    if (BigInt(transition.datum.reserve)<minimum(worst,environment.params.coinsPerUtxoSize) || next.value.lovelace<minimum(next,environment.params.coinsPerUtxoSize)) {
      throw new ContractError('MIN_OUTPUT','Account reserve or continuation is below the current minimum');
    }
    const part=output({address:next.address,value:next.value,datum,label:'account'});parts.push(part);expected.push(next);
  }
  if (transition.payout) {
    let amount=BigInt(transition.payout.lovelace);
    const part=output({address:transition.payout.address,value:{lovelace:amount},label:'payout'});
    if (action.kind==='Close') {const min=minCoin(part,environment.params);if (amount<min) amount=min;}
    else requireMinimum(part,amount,environment.params.coinsPerUtxoSize);
    const payout:Utxo={txHash:'00'.repeat(32),outputIndex:expected.length,address:transition.payout.address,value:{lovelace:amount}};
    parts.push(output({address:payout.address,value:payout.value,label:'payout'}));expected.push(payout);
  }
  parts.push(collateral({utxo:collateralInput}),collateralReturn({address:options.changeAddress}),guard.pubKey({keyHash:options.signerKeyHash}),validity({invalidBefore:from,invalidHereafter:until}));
  let built!:BuiltTx;
  try {
    let fee:bigint|undefined;
    for (let attempt=0;attempt<4;attempt++) {
      built=await builder.build(parts,{payer:{changeAddress:options.changeAddress,utxos:[]},canSelect:()=>false,topUpCollateral:false,collateralReturn:true,...(fee===undefined?{}:{fee})});
      const parsed=await new TxBuilder({network:environment.network}).fromCbor(built.tx,{knownUtxos:known});
      const required=minFee(parsed.prototype,{params:environment.params,vkeyWitnesses:1,inputs:known});
      if (parsed.fee>=required) break;
      if (required>2000000n) cost('Required signed fee exceeds the attempt limit');
      fee=required;
    }
  }
  catch (error) {
    if (error instanceof ContractError) throw error;
    const code=error && typeof error==='object' && 'code' in error?error.code:null;
    if (code==='INSUFFICIENT_FUNDS' || code==='INSUFFICIENT_COLLATERAL' || code==='TX_TOO_LARGE' || code==='EX_UNITS_TOO_LARGE') cost('External funds, collateral or protocol limits prevent this attempt');
    throw new ContractError('PROVIDER_UNAVAILABLE','Transaction construction or script evaluation is unavailable');
  }
  const decoded=await new TxBuilder({network:environment.network}).fromCbor(built.tx,{knownUtxos:known});
  const body=decoded.prototype.body;
  const allowed=new Set(['inputs','outputs','fee','ttl','validity_start_interval','mint','required_signers','script_data_hash','collateral','collateral_return','total_collateral','network_id']);
  if (!deserializeTx(built.tx).isValid() || Object.entries(body).some(([key,value])=>value!==undefined && value!==null && !allowed.has(key)) ||
      decoded.referenceInputs.length || decoded.signers.keyHashes.length!==1 || decoded.signers.keyHashes[0]!==options.signerKeyHash ||
      body.required_signers?.length!==1 || String(body.required_signers[0])!==options.signerKeyHash ||
      decoded.validity?.invalidBefore!==Number(from) || decoded.validity?.invalidHereafter!==Number(until) ||
      decoded.inputs.length!==fees.length+(state?1:0) || decoded.inputs.some(input=>!refs.has(ref(input)) && (!state || ref(input)!==ref(state))) ||
      decoded.outputs.length<expected.length || decoded.outputs.length>expected.length+1 || expected.some((want,index)=>!sameOutput(decoded.outputs[index],want))) invalid('Constructed transaction does not match its authorized body');
  const change=decoded.outputs.slice(expected.length);
  if (change.some(out=>out.address!==options.changeAddress || out.datum || out.script || Object.keys(out.value).length!==1)) invalid('Unexpected change output');
  const expectedMint=transition.mint?{[instance.scriptHash]:{'5750':BigInt(transition.mint)}}:undefined;
  const actualMint=body.mint;
  if (JSON.stringify(actualMint??{},(_,value)=>typeof value==='bigint'?value.toString():value)!==JSON.stringify(expectedMint??{},(_,value)=>typeof value==='bigint'?value.toString():value)) invalid('Unexpected marker mint or burn');
  const witness=deserializeTx(built.tx).witnessSet(),scripts=witness.plutusV3Scripts()?.values()??[];
  const expectedRedeemers=[...(state?[{tag:'SPEND',index:decoded.inputs.findIndex(input=>ref(input)===ref(state!)),data:dataToCbor(actionData(action as SpendAction))}]:[]),
    ...(transition.mint?[{tag:'MINT',index:0,data:dataToCbor(mintData(transition.mint===1?'Create':'Destroy'))}]:[])];
  if (scripts.length!==1 || scripts[0].hash().toString()!==instance.scriptHash ||
      Object.entries(decoded.prototype.witness_set).some(([key,value])=>value!==undefined && value!==null && !['plutus_v3_scripts','redeemers'].includes(key)) ||
      readTransactionItems(built.tx).top.items[3]?.some((byte,index)=>index!==0 || byte!==0xf6) ||
      decoded.redeemers.length!==expectedRedeemers.length || expectedRedeemers.some(want=>!decoded.redeemers.some(actual=>
        actual.tag===want.tag && actual.index===want.index && actual.exUnits.mem>0n && actual.exUnits.steps>0n && dataIdentity(actual.data)===dataIdentity(want.data)))) {
    invalid('Constructed script witnesses or purposes do not match the authorized action');
  }
  if (decoded.fee>2000000n || decoded.fee<minFee(decoded.prototype,{params:environment.params,vkeyWitnesses:1,inputs:known}) ||
      decoded.exUnits.mem<=0n || decoded.exUnits.steps<=0n || decoded.exUnits.mem>BigInt(environment.params.maxTxExMem) || decoded.exUnits.steps>BigInt(environment.params.maxTxExSteps) ||
      built.tx.length/2+112>environment.params.maxTxSize) cost('Fee, execution budget or signed size exceeds current bounds');
  const collat=decoded.collateral;
  if (!collat) return cost('Collateral is required');
  if ( collat.inputs.length!==1 || ref(collat.inputs[0])!==ref(collateralInput) ||
      collat.total>5000000n || collat.total<(decoded.fee*BigInt(environment.params.collateralPercent)+99n)/100n ||
      collat.total+(collat.return?.value.lovelace??0n)!==collateralInput.value.lovelace) cost('Collateral exposure exceeds current bounds');
  if (collat.return && (collat.return.address!==options.changeAddress || collat.return.datum || collat.return.script ||
      Object.keys(collat.return.value).length!==1 || collat.return.value.lovelace<minimum(collat.return,environment.params.coinsPerUtxoSize))) invalid('Unexpected collateral return');
  for (const out of decoded.outputs) if (out.value.lovelace<minimum(out,environment.params.coinsPerUtxoSize)) throw new ContractError('MIN_OUTPUT','Constructed output is below its current minimum');
  const totalIn=decoded.inputs.reduce((sum,input)=>sum+input.value.lovelace,0n),totalOut=decoded.outputs.reduce((sum,out)=>sum+out.value.lovelace,0n);
  if (totalIn!==totalOut+decoded.fee) invalid('Constructed transaction is not value balanced');
  const draft=schemas.draft.parse({bodyCborHex:Buffer.from(readTransactionItems(built.tx).top.items[0]).toString('hex'),unsignedTxCborHex:built.tx,
    inputRef:action.kind==='Create'?action.seedRef:options.account!.stateRef,validToSlot:window.until,fee:decoded.fee.toString(),collateralAtRisk:collat.total.toString()});
  const summary={action:action.kind,accountId:instance.network+':'+instance.scriptHash+'.5750',stateRef:action.kind==='Create'?null:options.account!.stateRef,
    ...(action.kind==='Create'?{parameters:{ownerKeyHash:instance.ownerKeyHash,seedRef:instance.seedRef}}:{}),inputs:decoded.inputs.map(ref),outputs:decoded.outputs.map(indexed),
    fee:draft.fee,collateralAtRisk:draft.collateralAtRisk,validToSlot:draft.validToSlot};
  if (action.kind!=='Pay') return {draft,summary:schemas.ownerBuildResult.parse({draft,summary}).summary};
  return {draft,summary:summary as Extract<UnsignedSummary,{action:'Pay'}>};
}

export async function buildUnsigned(options:UnsignedOptions):Promise<UnsignedResult> {
  try {return await constructUnsigned(options);}
  catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError('PROVIDER_UNAVAILABLE','Transaction construction is unavailable');
  }
}
