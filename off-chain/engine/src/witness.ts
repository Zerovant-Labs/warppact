import {Cbor,CborArray,CborBytes,CborMap,CborNegInt,CborTag,CborUInt,LazyCborArray,type CborObj} from '@harmoniclabs/cbor';
import {blake2b} from 'blakejs';
import {ContractError,addressBytes,enterpriseAddress,schemas,type Draft,type IndexedOutput,type OwnerBuildRequest,type OwnerSummary} from '@warppact/v1';

// Browser-safe owner witness handling. Imports only the lead-approved CBOR and BLAKE2b
// packages plus V1; no Mesh, provider or Node built-ins. Raw element spans are compared
// byte-for-byte so re-encoding can never silently alter a signed body or script witness.
type Code=ConstructorParameters<typeof ContractError>[0];
const fail=(code:Code,message:string):never=>{throw new ContractError(code,message);};
const refuse=(message:string):never=>fail('SIGN_DENIED',message);
const mismatch=(message:string):never=>fail('INVALID_INPUT',message);
const MAX_TX=32768;

function fromHex(hex:unknown,limit=MAX_TX):Uint8Array {
  if(typeof hex!=='string' || hex.length===0 || hex.length>limit*2 || !/^(?:[0-9a-f]{2})+$/.test(hex))return mismatch('Expected bounded lowercase CBOR hex');
  const out=new Uint8Array(hex.length/2);for(let i=0;i<out.length;i++)out[i]=parseInt(hex.slice(i*2,i*2+2),16);return out;
}
const toHex=(bytes:Uint8Array):string=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const same=(a:Uint8Array,b:Uint8Array)=>a.length===b.length && a.every((x,i)=>x===b[i]);
const hash=(bytes:Uint8Array,size:28|32)=>toHex(blake2b(bytes,undefined,size));

type Parts={body:Uint8Array;witnesses:Uint8Array;valid:Uint8Array;aux:Uint8Array};
function split(hex:unknown):Parts {
  const bytes=fromHex(hex);let parsed;
  try {parsed=Cbor.parseLazyWithOffset(bytes);} catch {return mismatch('Malformed transaction CBOR');}
  const top=parsed.parsed;
  if(parsed.offset!==bytes.length || !(top instanceof LazyCborArray) || top.indefinite || top.array.length!==4)return mismatch('Transaction must be one definite four-element array');
  const [body,witnesses,valid,aux]=top.array;
  if(valid.length!==1 || valid[0]!==0xf5 || aux.length!==1 || aux[0]!==0xf6)return mismatch('Transaction must be valid and carry no metadata');
  return {body,witnesses,valid,aux};
}
function entries(raw:Uint8Array):Map<number,CborObj> {
  const map=parse(raw);
  if(!(map instanceof CborMap) || map.indefinite || map.map.length>8)return mismatch('Witness set must be one definite map');
  const out=new Map<number,CborObj>();
  for(const {k,v} of map.map) {
    const key=k instanceof CborUInt && k.num<24n?Number(k.num):-1;
    if(key<0 || out.has(key))return mismatch('Witness set keys must be unique small integers');
    out.set(key,v);
  }
  return out;
}
function parse(raw:Uint8Array):CborObj {
  let obj:CborObj;try {obj=Cbor.parse(raw);} catch {return mismatch('Malformed CBOR element');}
  if(!same(Cbor.encode(obj).toBuffer(),raw))return mismatch('CBOR element is not byte-stable');
  return obj;
}
const uint=(obj:CborObj|undefined):bigint=>obj instanceof CborUInt?obj.num:mismatch('Expected unsigned integer');
const bytesOf=(obj:CborObj|undefined,size?:number):Uint8Array=>obj instanceof CborBytes && (size===undefined || obj.bytes.length===size)?obj.bytes:mismatch('Expected byte string');
function list(obj:CborObj|undefined):CborObj[] {
  const inner=obj instanceof CborTag && obj.tag===258n?obj.data:obj;
  return inner instanceof CborArray?inner.array:mismatch('Expected array or set');
}
function field(map:CborMap,key:number):CborObj|undefined {return map.map.find(e=>e.k instanceof CborUInt && e.k.num===BigInt(key))?.v;}

/** Transaction ID: BLAKE2b-256 of the exact body bytes of a transaction. */
export function bodyHash(txCborHex:string):string {return hash(split(txCborHex).body,32);}

export function paymentKeyHash(address:string):string {
  const bytes=addressBytes(address),kind=bytes[0]>>>4;
  if(![0,2,6].includes(kind))return mismatch('Owner address must use a payment key');
  return toHex(Uint8Array.from(bytes.slice(1,29)));
}
const alphabet='qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values:number[]):number {
  let c=1;for(const value of values){const top=c>>>25;c=((c&0x1ffffff)<<5)^value;
    [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3].forEach((g,i)=>{if((top>>>i)&1)c^=g;});}
  return c>>>0;
}
/** CIP-30 getChangeAddress returns raw address bytes; encode testnet key or base addresses as bech32. */
export function cip30ChangeAddress(hex:string):string {
  const bytes=fromHex(hex,57),kind=bytes[0]>>>4;
  if((bytes[0]&15)!==0 || !([0,2].includes(kind) && bytes.length===57 || kind===6 && bytes.length===29))return mismatch('Owner wallet must use a test-network payment key address');
  if(kind===6)return enterpriseAddress(toHex(bytes.slice(1)));
  const data:number[]=[];let acc=0,bits=0;
  for(const byte of bytes){acc=(acc<<8)|byte;bits+=8;while(bits>=5){bits-=5;data.push((acc>>>bits)&31);}}
  if(bits)data.push((acc<<(5-bits))&31);
  const prefix=[...Array.from('addr_test',c=>c.charCodeAt(0)>>>5),0,...Array.from('addr_test',c=>c.charCodeAt(0)&31)];
  const check=polymod([...prefix,...data,0,0,0,0,0,0])^1;
  const address='addr_test1'+[...data,...Array.from({length:6},(_,i)=>(check>>>(5*(5-i)))&31)].map(x=>alphabet[x]).join('');
  if(!same(Uint8Array.from(addressBytes(address)),bytes))return mismatch('Address encoding mismatch');
  return address;
}

function utxoRef(hex:string):{ref:string;address:Uint8Array} {
  const item=list(parse(fromHex(hex,16384)));
  if(item.length!==2)return mismatch('Expected CIP-30 TransactionUnspentOutput');
  const input=list(item[0]),output=item[1];
  if(input.length!==2)return mismatch('Expected transaction input');
  const address=output instanceof CborMap?bytesOf(field(output,0)):bytesOf(list(output)[0]);
  return {ref:toHex(bytesOf(input[0],32))+'#'+uint(input[1]).toString(),address};
}
function inputRefs(obj:CborObj|undefined):string[] {
  const refs=list(obj).map(item=>{const pair=list(item);if(pair.length!==2)return mismatch('Expected transaction input');return toHex(bytesOf(pair[0],32))+'#'+uint(pair[1]).toString();});
  if(new Set(refs).size!==refs.length)return mismatch('Duplicate transaction input');
  return refs;
}
type Output={address:Uint8Array;lovelace:bigint;assets:Record<string,string>;datumHash:string|null};
function decodeValue(obj:CborObj|undefined):{lovelace:bigint;assets:Record<string,string>} {
  if(obj instanceof CborUInt)return {lovelace:obj.num,assets:{}};
  const pair=obj instanceof CborArray?obj.array:mismatch('Expected output value');
  if(pair.length!==2 || !(pair[1] instanceof CborMap))return mismatch('Expected multi-asset value');
  const assets:Record<string,string>={};
  for(const policy of pair[1].map) {
    if(!(policy.v instanceof CborMap))return mismatch('Expected asset map');
    for(const asset of policy.v.map) {
      const unit=toHex(bytesOf(policy.k,28))+'.'+toHex(bytesOf(asset.k));
      if(Object.hasOwn(assets,unit))return mismatch('Duplicate asset');
      assets[unit]=uint(asset.v).toString();
    }
  }
  return {lovelace:uint(pair[0]),assets};
}
function decodeOutput(obj:CborObj):Output {
  if(obj instanceof CborMap) {
    if(obj.map.some(e=>!(e.k instanceof CborUInt) || e.k.num>2n))return mismatch('Outputs may not carry reference scripts or unknown fields');
    const value=decodeValue(field(obj,1)),datum=field(obj,2);let datumHash:string|null=null;
    if(datum!==undefined) {
      const option=list(datum);
      if(option.length!==2)return mismatch('Unexpected datum option');
      if(uint(option[0])===0n)datumHash=toHex(bytesOf(option[1],32));
      else if(uint(option[0])===1n && option[1] instanceof CborTag && option[1].tag===24n)datumHash=hash(bytesOf(option[1].data),32);
      else return mismatch('Unexpected datum option');
    }
    return {address:bytesOf(field(obj,0)),...value,datumHash};
  }
  const legacy=obj instanceof CborArray?obj.array:mismatch('Expected transaction output');
  if(legacy.length<2 || legacy.length>3)return mismatch('Expected transaction output');
  return {address:bytesOf(legacy[0]),...decodeValue(legacy[1]),datumHash:legacy[2]===undefined?null:toHex(bytesOf(legacy[2],32))};
}
function sameOutput(actual:Output,expected:IndexedOutput):boolean {
  const keys=Object.keys(expected.assets);
  return same(actual.address,Uint8Array.from(addressBytes(expected.address))) && actual.lovelace.toString()===expected.lovelace &&
    keys.length===Object.keys(actual.assets).length && keys.every(k=>actual.assets[k]===expected.assets[k]) && actual.datumHash===expected.datumHash;
}

/**
 * Checks, in the owner's browser and independently of the service that built it, that the
 * unsigned transaction is exactly the summarized owner action over the wallet's own inputs.
 */
export function verifyOwnerDraft(draftInput:Draft,summaryInput:OwnerSummary,requestInput:OwnerBuildRequest):{txId:string;ownerKeyHash:string} {
  const request=schemas.ownerBuildRequest.parse(requestInput);
  const {draft,summary}=schemas.ownerBuildResult.parse({draft:draftInput,summary:summaryInput});
  const parts=split(draft.unsignedTxCborHex);
  if(toHex(parts.body)!==draft.bodyCborHex)mismatch('Draft body does not match its transaction');
  const witnesses=entries(parts.witnesses);
  if(witnesses.has(0) || witnesses.has(2) || [...witnesses.keys()].some(k=>![5,7].includes(k)))mismatch('Unsigned draft carries unexpected witnesses');
  const body=parse(parts.body);
  if(!(body instanceof CborMap))return mismatch('Transaction body must be a map');
  const allowed=new Set([0,1,2,3,8,9,11,13,14,15,16,17]),keys=body.map.map(e=>Number(uint(e.k)));
  if(keys.some(k=>!allowed.has(k)) || new Set(keys).size!==keys.length)mismatch('Transaction body has unexpected fields');
  const owner=paymentKeyHash(request.changeAddress),action=request.ownerAction;
  if(summary.action!==action.kind || action.kind==='Create' && action.ownerKeyHash!==owner)mismatch('Summary does not describe the requested owner action');
  const signers=list(field(body,14)).map(s=>toHex(bytesOf(s,28)));
  if(signers.length!==1 || signers[0]!==owner)mismatch('Owner must be the only required signer');
  if(uint(field(body,2)).toString()!==draft.fee || draft.fee!==summary.fee || uint(field(body,3)).toString()!==draft.validToSlot ||
     draft.validToSlot!==summary.validToSlot || uint(field(body,17)).toString()!==draft.collateralAtRisk || draft.collateralAtRisk!==summary.collateralAtRisk ||
     field(body,15)!==undefined && uint(field(body,15))!==0n || field(body,8)===undefined)mismatch('Fee, collateral or validity differs from the summary');
  if(BigInt(draft.fee)>2000000n || BigInt(draft.collateralAtRisk)>5000000n)fail('COST_LIMIT','Owner transaction cost exceeds its bound');
  const wallet=request.walletUtxos.map(utxoRef),collateral=request.collateralUtxos.map(utxoRef),inputs=inputRefs(field(body,0));
  const known=new Set(wallet.map(u=>u.ref)),stateRef=summary.stateRef;
  if(inputs.length!==summary.inputs.length || inputs.some(r=>!summary.inputs.includes(r)) ||
     inputs.some(r=>r!==stateRef && !known.has(r)) || stateRef!==null && !inputs.includes(stateRef) ||
     action.kind==='Create' && (!inputs.includes(action.seedRef) || draft.inputRef!==action.seedRef) || action.kind!=='Create' && draft.inputRef!==stateRef)mismatch('Inputs differ from the owner wallet selection');
  const collateralInputs=inputRefs(field(body,13));
  if(collateralInputs.length!==1 || !collateral.some(u=>u.ref===collateralInputs[0]) || inputs.includes(collateralInputs[0]))mismatch('Collateral must be one separate owner wallet input');
  const change=Uint8Array.from(addressBytes(request.changeAddress)),ownerAddress=Uint8Array.from(addressBytes(enterpriseAddress(owner)));
  const collateralReturn=field(body,16);
  if(collateralReturn!==undefined){const out=decodeOutput(collateralReturn);if(!same(out.address,change) || Object.keys(out.assets).length || out.datumHash!==null)mismatch('Collateral return must go to the owner change address');}
  const scriptHash=summary.accountId.slice(summary.accountId.indexOf(':')+1,-5),script=fromHex('70'+scriptHash,29),marker=scriptHash+'.5750';
  const outputs=list(field(body,1)).map(decodeOutput);
  if(outputs.length!==summary.outputs.length || outputs.some((o,i)=>!sameOutput(o,summary.outputs[i]) || summary.outputs[i].index!==String(i)))mismatch('Outputs differ from the summary');
  const continuing=outputs.filter(o=>same(o.address,script));
  for(const o of outputs) {
    const atScript=same(o.address,script);
    if(!atScript && !same(o.address,ownerAddress) && !same(o.address,change))mismatch('Output pays an address outside the owner and account');
    if(atScript?Object.keys(o.assets).length!==1 || o.assets[marker]!=='1' || o.datumHash===null:Object.keys(o.assets).length || o.datumHash!==null)mismatch('Unexpected asset or datum placement');
  }
  const mint=field(body,9);let minted:bigint|null=null;
  if(mint!==undefined) {
    const policies=mint instanceof CborMap?mint.map:mismatch('Expected mint map');
    const names=policies.length===1 && toHex(bytesOf(policies[0].k,28))===scriptHash && policies[0].v instanceof CborMap?policies[0].v.map:mismatch('Unexpected mint policy');
    if(names.length!==1 || toHex(bytesOf(names[0].k))!=='5750')mismatch('Unexpected minted asset');
    const q=names[0].v;minted=q instanceof CborUInt?q.num:q instanceof CborNegInt?q.num:mismatch('Unexpected mint quantity');
  }
  const expectMint=action.kind==='Create'?1n:action.kind==='Close'?-1n:null;
  if(minted!==expectMint || continuing.length!==(action.kind==='Close'?0:1))mismatch('Marker mint or account continuation differs from the action');
  if(action.kind==='Create' && continuing[0].lovelace!==BigInt(action.principal)+BigInt(action.reserve))mismatch('Created account value differs from the request');
  if(action.kind==='Withdraw' && !outputs.some(o=>same(o.address,ownerAddress) && o.lovelace===BigInt(action.amount)))mismatch('Withdrawal payout differs from the request');
  return {txId:hash(parts.body,32),ownerKeyHash:owner};
}

async function verifySignature(key:Uint8Array,signature:Uint8Array,message:Uint8Array):Promise<boolean> {
  const subtle=globalThis.crypto?.subtle;
  if(!subtle)return refuse('WebCrypto Ed25519 verification is unavailable');
  try {
    const imported=await subtle.importKey('raw',Uint8Array.from(key),{name:'Ed25519'},false,['verify']);
    return await subtle.verify({name:'Ed25519'},imported,Uint8Array.from(signature),Uint8Array.from(message));
  } catch {return refuse('WebCrypto Ed25519 verification is unavailable');}
}

/**
 * Adds the CIP-30 owner witness set (signTx(tx,true)) to an unsigned draft. Exactly one key
 * witness, for the body's sole required signer, verified with WebCrypto Ed25519; the body and
 * every existing script witness remain byte-identical. Fails closed.
 */
export async function assemble(draftInput:Draft,witnessSetCborHex:string):Promise<string> {
  const draft=schemas.draft.parse(draftInput),parts=split(draft.unsignedTxCborHex);
  if(toHex(parts.body)!==draft.bodyCborHex)return mismatch('Draft body does not match its transaction');
  const walletSet=fromHex(witnessSetCborHex,4096),existing=entries(parts.witnesses),added=entries(walletSet);
  if(existing.has(0) || added.size!==1 || !added.has(0))return refuse('Wallet must return only key witnesses for an unsigned draft');
  const body=parse(parts.body);
  const signers=body instanceof CborMap?list(field(body,14)).map(s=>toHex(bytesOf(s,28))):mismatch('Transaction body must be a map');
  const vkeys=list(added.get(0));
  if(signers.length!==1 || vkeys.length!==1)return refuse('Exactly one owner key witness is required');
  const pair=list(vkeys[0]);
  if(pair.length!==2)return refuse('Malformed key witness');
  const key=bytesOf(pair[0],32),signature=bytesOf(pair[1],64);
  if(hash(key,28)!==signers[0])return refuse('Witness key is not the required owner signer');
  if(!await verifySignature(key,signature,blake2b(parts.body,undefined,32)))return refuse('Owner signature does not verify');
  const map=[...existing.entries(),[0,added.get(0)!] as const].sort((a,b)=>a[0]-b[0]).map(([k,v])=>({k:new CborUInt(k),v}));
  const signed=Cbor.encode(new CborArray([body,new CborMap(map),parse(parts.valid),parse(parts.aux)])).toBuffer();
  // Prove byte preservation: the body is identical, removing the key witnesses restores the
  // original witness set exactly, and the key witnesses are exactly the wallet's bytes.
  const check=split(toHex(signed)),after=parse(check.witnesses);
  const without=after instanceof CborMap?after.map.filter(e=>!(e.k instanceof CborUInt && e.k.num===0n)):[];
  const only=after instanceof CborMap?after.map.filter(e=>e.k instanceof CborUInt && e.k.num===0n):[];
  if(!same(check.body,parts.body) || !same(Cbor.encode(new CborMap(without)).toBuffer(),parts.witnesses) ||
     only.length!==1 || !same(Cbor.encode(new CborMap(only)).toBuffer(),walletSet))return refuse('Witness assembly changed signed bytes');
  return toHex(signed);
}
