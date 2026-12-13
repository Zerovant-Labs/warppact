import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import blake from 'blakejs';
import {Cbor} from '@harmoniclabs/cbor';
import {networkConfig} from '@meshsdk/common';
import {deserializeTx,readTransactionItems} from '@meshsdk/core-cst';
import {TxBuilder,spend,output,guard,validity,minFee,minCoin} from '@meshsdk/transaction';
import {addressBytes,addressKeyHash,enterpriseAddress} from '@warppact/v1';
import {describeUnsignedTransaction,PREPROD_DEFAULTS} from '../../release/frontend.mjs';

const quantity=/^(0|[1-9][0-9]{0,18})$/;
const outref=/^[0-9a-f]{64}#(0|[1-9][0-9]{0,3})$/;
const poolOutput=5000000n;
const maxFee=2000000n;
const refuse=message=>{throw new Error('A2 draft refused: '+message);};
const ref=u=>u.tx_hash+'#'+u.output_index;

function plainOwnerOutput(row,ownerAddress) {
  if(!row||row.address!==ownerAddress||!outref.test(ref(row))||!Number.isSafeInteger(row.output_index)||row.output_index<0||
    row.amount?.length!==1||row.amount[0].unit!=='lovelace'||!quantity.test(row.amount[0].quantity)||
    row.data_hash||row.inline_datum||row.reference_script_hash)refuse('selected owner UTxO must be plain ADA');
  return {txHash:row.tx_hash,outputIndex:row.output_index,address:row.address,value:{lovelace:BigInt(row.amount[0].quantity)}};
}

export async function buildFundingDraft({allocation,snapshot,inputRef,collateralRef,feeHeadroomRef,nowMs=Date.now()}) {
  if(snapshot.network!=='preprod'||snapshot.genesis?.network_magic!==1||snapshot.genesis.system_start!==1654041600||
    snapshot.genesis.epoch_length!==432000||snapshot.genesis.slot_length!==1)refuse('Preprod genesis mismatch');
  const captured=Date.parse(snapshot.capturedAt);
  if(!Number.isSafeInteger(nowMs)||!Number.isFinite(captured)||captured>nowMs+1000)refuse('invalid capture or draft time');
  const before=snapshot.tipBefore,after=snapshot.tipAfter;
  if(!before||!after||!Number.isSafeInteger(after.height)||!Number.isSafeInteger(after.slot)||after.slot<0||
    !/^[0-9a-f]{64}$/.test(after.hash)||['hash','height','slot','epoch'].some(k=>before[k]!==after[k]))refuse('snapshot must have matching collection tips');
  const ownerBytes=addressBytes(allocation.ownerAddress);
  if((ownerBytes[0]&15)!==0||![0,2,6].includes(ownerBytes[0]>>>4)||!/^5820[0-9a-f]{64}$/.test(allocation.delegateVkeyCborHex??''))refuse('invalid public owner/delegate identity');
  const ownerKeyHash=Buffer.from(ownerBytes.slice(1,29)).toString('hex');
  const ownerAddress=enterpriseAddress(ownerKeyHash);
  const delegateKeyHash=Buffer.from(blake.blake2b(Buffer.from(allocation.delegateVkeyCborHex.slice(4),'hex'),undefined,28)).toString('hex');
  const delegateAddress=enterpriseAddress(delegateKeyHash);
  if(new Set([ownerKeyHash,delegateKeyHash,addressKeyHash(allocation.merchantAddress)]).size!==3)refuse('owner, delegate and merchant must be distinct');
  if(snapshot.owner?.httpStatus!==200||snapshot.owner.address!==ownerAddress||!Array.isArray(snapshot.owner.utxos)||
    snapshot.delegate?.address!==delegateAddress||![200,404].includes(snapshot.delegate.httpStatus)||
    !Array.isArray(snapshot.delegate.utxos)||snapshot.delegate.utxos.length)refuse('owner snapshot unavailable or delegate pool already funded');
  const rows=snapshot.owner.utxos;
  if(new Set(rows.map(ref)).size!==rows.length)refuse('duplicate owner UTxOs');
  const chosen=[inputRef,collateralRef,feeHeadroomRef];
  if(!chosen.every(r=>outref.test(r??''))||new Set(chosen).size!==3)refuse('funding, preserved collateral and fee-headroom refs must be distinct');
  const [input,collateral,headroom]=chosen.map(r=>plainOwnerOutput(rows.find(u=>ref(u)===r),ownerAddress));
  if(collateral.value.lovelace<5000000n||headroom.value.lovelace<5000000n)refuse('preserve at least 5 tADA each for owner collateral and fee headroom');
  if(input.value.lovelace<2n*poolOutput+maxFee+5000000n)refuse('funding input must retain owner change after pool and fee');
  const raw=snapshot.protocolParameters;
  if(raw?.epoch!==after.epoch)refuse('protocol parameters and snapshot tip epoch mismatch');
  const fields={epoch:'epoch',minFeeA:'min_fee_a',minFeeB:'min_fee_b',maxTxSize:'max_tx_size',maxValSize:'max_val_size',coinsPerUtxoSize:'coins_per_utxo_size',
    maxBlockSize:'max_block_size',maxBlockHeaderSize:'max_block_header_size',keyDeposit:'key_deposit',poolDeposit:'pool_deposit',
    decentralisation:'decentralisation_param',minPoolCost:'min_pool_cost',priceMem:'price_mem',priceStep:'price_step',
    maxTxExMem:'max_tx_ex_mem',maxTxExSteps:'max_tx_ex_steps',maxBlockExMem:'max_block_ex_mem',maxBlockExSteps:'max_block_ex_steps',
    collateralPercent:'collateral_percent',maxCollateralInputs:'max_collateral_inputs',minFeeRefScriptCostPerByte:'min_fee_ref_script_cost_per_byte'};
  const strings=new Set(['minPoolCost','maxTxExMem','maxTxExSteps','maxBlockExMem','maxBlockExSteps']);
  const decimals=new Set(['decentralisation','priceMem','priceStep','minFeeRefScriptCostPerByte']);
  const params={};
  for(const [target,source] of Object.entries(fields)) {
    const value=raw[source];
    if(decimals.has(target)) {
      if(typeof value!=='number'||!Number.isFinite(value)||value<0)refuse('invalid decimal protocol parameter');
      params[target]=value;
    } else {
      if(!quantity.test(String(value))||!Number.isSafeInteger(Number(value)))refuse('invalid integer protocol parameter');
      params[target]=strings.has(target)?String(value):Number(value);
    }
  }
  if(['minFeeA','minFeeB','maxTxSize','maxValSize','coinsPerUtxoSize'].some(key=>params[key]<=0))refuse('nonpositive key-payment protocol parameter');
  const network=networkConfig('preprod');
  const builder=new TxBuilder({network,params});
  const from=BigInt(builder.slotAt(nowMs)),until=from+600n;
  if(from<BigInt(after.slot))refuse('draft clock precedes the snapshot tip');
  const parts=[spend.pubKey({utxo:input}),
    output({address:delegateAddress,value:{lovelace:poolOutput},label:'delegate-fee'}),
    output({address:delegateAddress,value:{lovelace:poolOutput},label:'delegate-collateral'}),
    guard.pubKey({keyHash:ownerKeyHash}),validity({invalidBefore:from,invalidHereafter:until})];
  let built,decoded,fee;
  for(let attempt=0;attempt<4;attempt++) {
    built=await builder.build(parts,{payer:{changeAddress:ownerAddress,utxos:[]},canSelect:()=>false,...(fee===undefined?{}:{fee})});
    decoded=await new TxBuilder({network}).fromCbor(built.tx,{knownUtxos:[input]});
    const required=minFee(decoded.prototype,{params,vkeyWitnesses:1,inputs:[input]});
    if(decoded.fee>=required)break;
    if(required>maxFee)refuse('signed fee exceeds 2 tADA');
    fee=required;
  }
  const preview=await describeUnsignedTransaction({network:'preprod',genesisHash:PREPROD_DEFAULTS.shelleyGenesisHash,unsignedTxCborHex:built.tx,knownUtxos:[input]});
  const tx=deserializeTx(built.tx),items=readTransactionItems(built.tx);
  const allowed=new Set([0,1,2,3,8,14,15]);
  if(Cbor.parse(preview.bodyCborHex).map.some(e=>!allowed.has(Number(e.k.num)))||items.entries.length||!tx.isValid()||
    preview.inputs.length!==1||preview.inputs[0].ref!==inputRef||preview.outputs.length!==3||
    preview.requiredSigners.length!==1||preview.requiredSigners[0]!==ownerKeyHash)refuse('unexpected transaction body or witnesses');
  const expected=[delegateAddress,delegateAddress,ownerAddress];
  for(const [i,out] of preview.outputs.entries()) {
    if(out.address!==expected[i]||Object.keys(out.value).length!==1||out.datum||out.scriptRef||
      i<2&&BigInt(out.value.lovelace)!==poolOutput||
      BigInt(out.value.lovelace)<minCoin(output({address:out.address,value:{lovelace:BigInt(out.value.lovelace)}}),params))refuse('unexpected output or minimum ADA');
  }
  const change=BigInt(preview.outputs[2].value.lovelace);
  if(decoded.fee<=0n||decoded.fee>maxFee||decoded.fee<minFee(decoded.prototype,{params,vkeyWitnesses:1,inputs:[input]})||
    input.value.lovelace!==change+2n*poolOutput+decoded.fee||change<5000000n||built.tx.length/2+112>params.maxTxSize)refuse('fee, signed size, change or conservation failure');
  if(preview.validityInterval.invalidBefore!==from.toString()||preview.validityInterval.invalidHereafter!==until.toString())refuse('validity interval mismatch');
  return {purpose:'E02-P A2 unsigned delegate operating-pool funding review',authorization:'AWAITING_EXPLICIT_APPROVAL',
    sourceCapturedAt:snapshot.capturedAt,draftedAt:new Date(nowMs).toISOString(),snapshotTip:{height:after.height,slot:after.slot,hash:after.hash},
    validityTimes:{from:new Date(builder.timeAt(from)).toISOString(),until:new Date(builder.timeAt(until)).toISOString()},
    preservedOwnerOutputs:[{role:'owner-collateral',ref:collateralRef,lovelace:collateral.value.lovelace.toString()},
      {role:'owner-fee-headroom',ref:feeHeadroomRef,lovelace:headroom.value.lovelace.toString()}],
    plannedDelegateRefs:[{role:'fee',ref:preview.txId+'#0',lovelace:'5000000'},
      {role:'collateral',ref:preview.txId+'#1',lovelace:'5000000'}],
    requiresLiveRevalidationBeforeSigning:true,preview,unsignedTxCborHex:built.tx};
}

async function main() {
  const [allocationPath,snapshotPath,inputRef,collateralRef,feeHeadroomRef,destination]=process.argv.slice(2);
  if(process.argv.length!==8)refuse('usage: prepare-funding.mjs allocation.json snapshot.json inputRef collateralRef feeHeadroomRef new-output.json');
  const snapshotBytes=readFileSync(snapshotPath),allocationBytes=readFileSync(allocationPath);
  const draft=await buildFundingDraft({allocation:JSON.parse(allocationBytes),snapshot:JSON.parse(snapshotBytes),inputRef,collateralRef,feeHeadroomRef});
  draft.sourceHashes={snapshotSha256:createHash('sha256').update(snapshotBytes).digest('hex'),allocationSha256:createHash('sha256').update(allocationBytes).digest('hex')};
  writeFileSync(destination,JSON.stringify(draft,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({output:resolve(destination),txId:draft.preview.txId,fee:draft.preview.fee,validityTimes:draft.validityTimes},null,2));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
