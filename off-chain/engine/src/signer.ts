import {createHmac,createPrivateKey,createPublicKey,randomBytes,sign,timingSafeEqual,type KeyObject} from 'node:crypto';
import {chmodSync,lstatSync,rmSync} from 'node:fs';
import {createConnection,createServer,type Socket} from 'node:net';
import {Cbor,CborArray,CborBytes,CborMap,CborUInt} from '@harmoniclabs/cbor';
import {blake2b} from 'blakejs';
import {deserializeTx,readTransactionItems} from '@meshsdk/core-cst';
import {ContractError,actionData,addressBytes,addressKeyHash,dataToCbor,enterpriseAddress,parseQuantity,schemas,
  type Draft,type Preview,type SignedAttempt,type WalletPort} from '@warppact/v1';
import {assemble} from './witness.js';
import type {EraProfile} from './time.js';

export type SignerAccount={scriptHash:string;scriptAddress:string;delegateKeyHash:string;payTo:string;expiryMs:string};
export type DelegateSignerConfig={
  delegateKey:Uint8Array;
  accounts:Readonly<Record<string,SignerAccount>>;
  pool:{feeRefs:readonly string[];collateralRef:string};
  era:EraProfile;
  clock:()=>bigint;
  monotonicClock?:()=>bigint;
  clockSkewMarginMs?:string;
};
/** READY, or BUSY for as long as this process's restart quarantine lasts. Nothing else is ever reported. */
export type SignerStatus={state:'READY'}|{state:'BUSY';quarantineEndsAtMs:string};
export type DelegateSignerBackend=Pick<WalletPort,'authorizePay'>&{quarantineEnded:Promise<void>;status():SignerStatus};
type GuardRecord={bodyHash:string;releaseAtMs:bigint;attempt:Promise<SignedAttempt>};
function denied():never {throw new ContractError('SIGN_DENIED','Delegate signer refused the request');}
function stale():never {throw new ContractError('STALE_STATE','Payment authorization has expired');}
function busy():never {throw new ContractError('BUSY','Delegate signer is temporarily unavailable');}
const refPattern=/^[0-9a-f]{64}#(0|[1-9][0-9]*)$/;
const hex=(value:ArrayLike<number>)=>Buffer.from(value).toString('hex');

function parseKey(bytes:Uint8Array):{key:KeyObject;publicKey:Buffer;keyHash:string} {
  if(!(bytes instanceof Uint8Array)||bytes.length>4096)denied();
  const envelope=JSON.parse(Buffer.from(bytes).toString('utf8'));
  if(envelope?.type!=='PaymentSigningKeyShelley_ed25519'||!/^5820[0-9a-f]{64}$/.test(envelope.cborHex??''))denied();
  const encoded=Buffer.from('302e020100300506032b657004220420'+envelope.cborHex.slice(4),'hex');
  const key=createPrivateKey({key:encoded,format:'der',type:'pkcs8'});
  encoded.fill(0);
  const exported=createPublicKey(key).export({format:'jwk'});
  if(typeof exported.x!=='string')denied();
  const publicKey=Buffer.from(exported.x,'base64url');
  return {key,publicKey,keyHash:hex(blake2b(publicKey,undefined,28))};
}

function reference(value:string):void {
  if(!refPattern.test(value))denied();
  parseQuantity(value.split('#')[1]);
}

function compareReferences(left:string,right:string):number {
  const [leftHash,leftIndex]=left.split('#'),[rightHash,rightIndex]=right.split('#');
  if(leftHash!==rightHash)return leftHash<rightHash?-1:1;
  const difference=BigInt(leftIndex)-BigInt(rightIndex);
  return difference<0n?-1:difference>0n?1:0;
}

export function createDelegateSigner(config:DelegateSignerConfig):DelegateSignerBackend {
  let material:ReturnType<typeof parseKey>;
  let accounts:Map<string,SignerAccount>;
  let fees:Set<string>;
  let collateral:string;
  let zero:bigint,zeroSlot:bigint,length:bigint,window:bigint,margin:bigint;
  try {
    material=parseKey(config.delegateKey);
    accounts=new Map(Object.entries(config.accounts).map(([id,input])=>{
      const account={...input};
      const match=/^(preprod|devnet):([0-9a-f]{56})\.5750$/.exec(id);
      const address=addressBytes(account.scriptAddress);
      if(!match||match[2]!==account.scriptHash||address.length!==29||address[0]!==0x70||
        hex(address.slice(1))!==account.scriptHash||account.delegateKeyHash!==material.keyHash||
        addressKeyHash(account.payTo)===material.keyHash||parseQuantity(account.expiryMs)===0n)denied();
      return [id,account];
    }));
    if(accounts.size===0||config.pool.feeRefs.length===0||config.pool.feeRefs.length>64)denied();
    fees=new Set(config.pool.feeRefs);
    collateral=config.pool.collateralRef;
    [...fees,collateral].forEach(reference);
    if(fees.size!==config.pool.feeRefs.length||fees.has(collateral))denied();
    zero=parseQuantity(config.era.zeroTimeMs);
    zeroSlot=parseQuantity(config.era.zeroSlot);
    length=parseQuantity(config.era.slotLengthMs);
    const ttl=parseQuantity(config.era.ttlSlots);
    margin=parseQuantity(config.clockSkewMarginMs??'30000');
    if(length===0n||length>1000n||ttl===0n||ttl*length>120000n||margin===0n||margin>120000n)denied();
    window=(ttl+1n)*length;
    if(typeof config.clock!=='function')denied();
  } catch {
    throw new ContractError('INVALID_INPUT','Delegate signer configuration is invalid');
  }
  const clock=config.clock;
  const monotonic=config.monotonicClock??(()=>process.hrtime.bigint()/1000000n);
  let started:bigint;
  try {
    started=monotonic();
    if(typeof started!=='bigint'||started<0n)throw new Error();
  } catch {throw new ContractError('INVALID_INPUT','Delegate signer clock is invalid');}
  const records=new Map<string,Map<string,GuardRecord>>();
  let finishQuarantine!:()=>void;
  let finished=false;
  let timer:ReturnType<typeof setTimeout>;
  const quarantineEnded=new Promise<void>(resolve=>{finishQuarantine=resolve;});
  const quarantineComplete=():boolean=>{
    const elapsed=monotonic()-started;
    if(elapsed<241000n)return false;
    if(!finished){finished=true;clearTimeout(timer);finishQuarantine();}
    return true;
  };
  const checkTimer=()=>{
    try{if(quarantineComplete())return;}catch{/* Keep quarantine closed if the injected clock fails. */}
    timer=setTimeout(checkTimer,1000);timer.unref();
  };
  timer=setTimeout(checkTimer,241000);timer.unref();
  const slotTime=(slot:bigint)=>zero+(slot-zeroSlot)*length;

  function validate(draft:Draft,preview:Preview,now:bigint):{hash:string;release:bigint;validUntil:bigint} {
    const account=accounts.get(preview.accountId);
    if(!account||draft.inputRef!==preview.stateRef||preview.payTo!==account.payTo||preview.asset!=='lovelace')denied();
    if(now>=BigInt(preview.expiresAtMs)||now>=BigInt(account.expiryMs))stale();
    const raw=Cbor.parse(draft.unsignedTxCborHex);
    if(!(raw instanceof CborArray)||raw.indefinite||raw.array.length!==4||
      hex(Cbor.encode(raw).toBuffer())!==draft.unsignedTxCborHex)denied();
    const body=raw.array[0],witnesses=raw.array[1];
    if(!(body instanceof CborMap)||!(witnesses instanceof CborMap)||body.indefinite||witnesses.indefinite)denied();
    const required=[0,1,2,3,8,11,13,14,16,17];
    const keys=body.map.map(({k})=>k instanceof CborUInt?Number(k.num):-1);
    if(new Set(keys).size!==keys.length||keys.some(k=>!required.includes(k)&&k!==15)||required.some(k=>!keys.includes(k)))denied();
    const witnessKeys=witnesses.map.map(({k})=>k instanceof CborUInt?Number(k.num):-1);
    if(witnessKeys.length!==2||new Set(witnessKeys).size!==2||!witnessKeys.includes(5)||!witnessKeys.includes(7))denied();
    const items=readTransactionItems(draft.unsignedTxCborHex);
    if(hex(items.top.items[0])!==draft.bodyCborHex||hex(items.top.items[2])!=='f5'||hex(items.top.items[3])!=='f6')denied();
    const hash=hex(blake2b(Buffer.from(draft.bodyCborHex,'hex'),undefined,32));
    const transaction=deserializeTx(draft.unsignedTxCborHex),decoded=transaction.body(),witness=transaction.witnessSet();
    if(String(transaction.getId())!==hash||!transaction.isValid()||(witness.vkeys()?.size()??0)!==0||
      decoded.networkId()!==undefined&&decoded.networkId()!==0)denied();
    const inputRefs=decoded.inputs().values().map(i=>String(i.transactionId())+'#'+i.index().toString());
    const sortedInputs=[...inputRefs].sort(compareReferences);
    if(new Set(inputRefs).size!==inputRefs.length||inputRefs.length<2||!inputRefs.includes(draft.inputRef)||
      fees.has(draft.inputRef)||draft.inputRef===collateral||inputRefs.some(r=>r!==draft.inputRef&&!fees.has(r)))denied();
    const collateralRefs=decoded.collateral()?.values().map(i=>String(i.transactionId())+'#'+i.index().toString())??[];
    if(collateralRefs.length!==1||collateralRefs[0]!==collateral||inputRefs.includes(collateral))denied();
    const signers=decoded.requiredSigners()?.values().map(k=>k.value().toString())??[];
    if(signers.length!==1||signers[0]!==material.keyHash)denied();
    const scripts=witness.plutusV3Scripts()?.values()??[];
    const redeemers=witness.redeemers()?.values()??[];
    if(scripts.length!==1||String(scripts[0].hash())!==account.scriptHash||redeemers.length!==1||
      Number(redeemers[0].tag())!==0||Number(redeemers[0].index())!==sortedInputs.indexOf(draft.inputRef)||
      redeemers[0].data().toCbor()!==dataToCbor(actionData({kind:'Pay',amount:preview.amount})))denied();
    const outputs=decoded.outputs();
    if(outputs.length<2||outputs.length>3)denied();
    const successor=outputs[0],merchant=outputs[1],change=outputs[2];
    const assets=successor.amount().multiasset();
    if(successor.address().toBech32()!==account.scriptAddress||successor.scriptRef()||!successor.datum()?.asInlineData()||
      !assets||assets.size!==1||assets.get(account.scriptHash+'5750')!==1n)denied();
    const plain=(out:typeof merchant,address:string)=>out.address().toBech32()===address&&!out.datum()&&!out.scriptRef()&&
      (out.amount().multiasset()?.size??0)===0;
    const delegateAddress=enterpriseAddress(material.keyHash);
    if(!plain(merchant,account.payTo)||merchant.amount().coin()!==BigInt(preview.amount)||
      change&&!plain(change,delegateAddress))denied();
    const fee=decoded.fee(),risk=decoded.totalCollateral(),returned=decoded.collateralReturn();
    if(fee<=0n||fee>2000000n||fee>BigInt(preview.feeUpper)||fee.toString()!==draft.fee||
      risk===undefined||risk<=0n||risk>5000000n||risk>BigInt(preview.collateralUpper)||risk.toString()!==draft.collateralAtRisk||
      !returned||!plain(returned,delegateAddress))denied();
    const ttlValue=decoded.ttl(),fromValue=decoded.validityStartInterval();
    if(!Number.isSafeInteger(ttlValue)||!Number.isSafeInteger(fromValue)||ttlValue===undefined||fromValue===undefined)denied();
    const ttl=BigInt(ttlValue),from=BigInt(fromValue);
    if(ttl.toString()!==draft.validToSlot||ttl<=from||
      slotTime(ttl)>BigInt(preview.expiresAtMs)||slotTime(ttl)>BigInt(account.expiryMs)||slotTime(ttl)>now+window)denied();
    if(slotTime(ttl)<=now)stale();
    return {hash,release:slotTime(ttl)+margin,validUntil:slotTime(ttl)};
  }

  return {quarantineEnded,status():SignerStatus {
    try {
      if(quarantineComplete())return {state:'READY'};
      return {state:'BUSY',quarantineEndsAtMs:String(clock()+241000n-(monotonic()-started))};
    } catch {return busy();}
  },async authorizePay(draftInput,previewInput){
    try {
      if(!quarantineComplete())busy();
      const draft={...schemas.draft.parse(draftInput)},preview=schemas.preview.parse(previewInput);
      const now=clock();parseQuantity(now.toString());
      const checked=validate(draft,preview,now);
      let accountRecords=records.get(preview.accountId);
      if(!accountRecords){accountRecords=new Map();records.set(preview.accountId,accountRecords);}
      for(const [ref,record] of accountRecords)if(now>=record.releaseAtMs)accountRecords.delete(ref);
      const existing=accountRecords.get(draft.inputRef);
      if(existing){
        if(existing.bodyHash!==checked.hash)busy();
        return {...await existing.attempt};
      }
      if(accountRecords.size>=4)busy();
      const attempt=Promise.resolve().then(async()=>{
        if(clock()>=checked.validUntil)stale();
        const signature=sign(null,Buffer.from(checked.hash,'hex'),material.key);
        const witness=new CborMap([{k:new CborUInt(0),v:new CborArray([new CborArray([new CborBytes(material.publicKey),new CborBytes(signature)])])}]);
        const signedCborHex=await assemble(draft,hex(Cbor.encode(witness).toBuffer()));
        return schemas.signedAttempt.parse({txId:checked.hash,signedCborHex,inputRef:draft.inputRef,validToSlot:draft.validToSlot});
      });
      accountRecords.set(draft.inputRef,{bodyHash:checked.hash,releaseAtMs:checked.release,attempt});
      return {...await attempt};
    } catch(error) {
      if(error instanceof ContractError&&error.code==='STALE_STATE')return stale();
      if(error instanceof ContractError&&error.code==='BUSY')return busy();
      return denied();
    }
  }};
}

// ---------------------------------------------------------------------------------------------------------------------
// Status channel. It is served by the process that holds the key and the quarantine, on its own socket beside
// signer.sock (the signing protocol is unchanged). Both directions carry an HMAC with the IPC secret; the server nonce
// stops a request from being replayed, the client nonce stops an answer from being replayed.
// ---------------------------------------------------------------------------------------------------------------------
const STATUS_SKEW_MS=30000n;
const STATUS_FRAME=1024;
const noncePattern=/^[0-9a-f]{64}$/;
export type SignerStatusOptions={socketPath:string;secret:Buffer;clock?:()=>bigint;timeoutMs?:number};

function statusMac(secret:Buffer,parts:readonly string[]):Buffer {
  return createHmac('sha256',secret).update(['warppact-signer-status',...parts].join('\n')).digest();
}
function sameMac(expected:Buffer,actual:unknown):boolean {
  return typeof actual==='string'&&noncePattern.test(actual)&&timingSafeEqual(expected,Buffer.from(actual,'hex'));
}
function statusSecret(secret:Buffer):void {
  if(!Buffer.isBuffer(secret)||secret.length!==32)throw new ContractError('INVALID_INPUT','IPC secret must be 32 bytes');
}
/** One bounded newline-delimited JSON object per call. */
function lines(socket:Socket,timeoutMs:number):()=>Promise<Record<string,unknown>> {
  let buffer='',failed=false,wake:(()=>void)|null=null;
  const fail=()=>{failed=true;socket.destroy();wake?.();};
  const timer=setTimeout(fail,timeoutMs);
  socket.setEncoding('utf8');
  socket.on('data',(chunk:string)=>{buffer+=chunk;if(buffer.length>STATUS_FRAME)fail();wake?.();});
  socket.on('error',fail);
  socket.on('close',()=>{clearTimeout(timer);failed=true;wake?.();});
  return async()=>{
    for(;;){
      const end=buffer.indexOf('\n');
      if(end>=0){
        const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
        const value=JSON.parse(line);
        if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid status frame');
        return value as Record<string,unknown>;
      }
      if(failed)throw new Error('Status socket closed');
      await new Promise<void>(resolve=>{wake=resolve;});
      wake=null;
    }
  };
}

export async function serveSignerStatus(options:SignerStatusOptions&{backend:Pick<DelegateSignerBackend,'status'>;socketMode?:0o600|0o660}):
  Promise<{close():Promise<void>}> {
  statusSecret(options.secret);
  const clock=options.clock??(()=>BigInt(Date.now()));
  try {
    // The caller starts the signing worker first, which refuses a second signer, so a socket found here is stale.
    if(!lstatSync(options.socketPath).isSocket())throw new ContractError('INVALID_INPUT','Status socket path is occupied by another file');
    rmSync(options.socketPath);
  } catch(error:any) {if(error?.code!=='ENOENT')throw error;}
  const open=new Set<Socket>();
  const server=createServer(socket=>{
    open.add(socket);socket.on('close',()=>open.delete(socket));
    const read=lines(socket,options.timeoutMs??5000);
    const serverNonce=randomBytes(32).toString('hex');
    socket.write(JSON.stringify({v:1,nonce:serverNonce})+'\n');
    void (async()=>{
      const {v,method,nonce,atMs,mac,...extra}=await read();
      const skew=typeof atMs==='string'&&/^(0|[1-9][0-9]{0,15})$/.test(atMs)?clock()-BigInt(atMs):null;
      // Anything unauthenticated or stale is dropped without an answer.
      if(v!==1||method!=='status'||Object.keys(extra).length!==0||typeof nonce!=='string'||!noncePattern.test(nonce)||
        skew===null||skew>STATUS_SKEW_MS||skew<-STATUS_SKEW_MS||
        !sameMac(statusMac(options.secret,['request',serverNonce,nonce,atMs as string]),mac)){socket.destroy();return;}
      const status=options.backend.status();
      const ends=status.state==='BUSY'?status.quarantineEndsAtMs:'';
      socket.end(JSON.stringify({v:1,...status,mac:statusMac(options.secret,['response',serverNonce,nonce,status.state,ends]).toString('hex')})+'\n');
    })().catch(()=>socket.destroy());
  });
  server.maxConnections=8;
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    const umask=process.umask(0o177);
    try {server.listen(options.socketPath,resolve);} finally {process.umask(umask);}
  });
  chmodSync(options.socketPath,options.socketMode??0o660);
  return {close:()=>new Promise<void>(resolve=>{server.close(()=>resolve());for(const socket of open)socket.destroy();})};
}

/** Call before requesting a quote or building a Pay. Throws PROVIDER_UNAVAILABLE when no authentic answer arrives. */
export async function querySignerStatus(options:SignerStatusOptions):Promise<SignerStatus> {
  statusSecret(options.secret);
  const clock=options.clock??(()=>BigInt(Date.now()));
  const socket=createConnection(options.socketPath);
  try {
    const read=lines(socket,options.timeoutMs??5000);
    const hello=await read();
    if(hello.v!==1||typeof hello.nonce!=='string'||!noncePattern.test(hello.nonce))throw new Error();
    const nonce=randomBytes(32).toString('hex'),atMs=String(clock());
    socket.write(JSON.stringify({v:1,method:'status',nonce,atMs,
      mac:statusMac(options.secret,['request',hello.nonce,nonce,atMs]).toString('hex')})+'\n');
    const answer=await read();
    const state=answer.state,ends=state==='BUSY'?answer.quarantineEndsAtMs:'';
    if(answer.v!==1||(state!=='READY'&&state!=='BUSY')||typeof ends!=='string'||
      !sameMac(statusMac(options.secret,['response',hello.nonce,nonce,state,ends]),answer.mac))throw new Error();
    return state==='READY'?{state}:{state,quarantineEndsAtMs:ends};
  } catch {
    throw new ContractError('PROVIDER_UNAVAILABLE','Delegate signer status is unavailable');
  } finally {socket.destroy();}
}
