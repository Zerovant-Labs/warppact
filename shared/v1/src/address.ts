import { ContractError } from './models.js';
const alphabet='qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values:number[]):number {
  let c=1;
  for(const value of values) {
    const top=c>>>25;c=((c&0x1ffffff)<<5)^value;
    [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3].forEach((g,i)=>{if((top>>>i)&1)c^=g;});
  }
  return c>>>0;
}
const hrp=[...Array.from('addr_test',c=>c.charCodeAt(0)>>>5),0,...Array.from('addr_test',c=>c.charCodeAt(0)&31)];
function convert(values:number[],from:number,to:number,pad:boolean):number[] {
  let acc=0,bits=0;const out:number[]=[];
  for(const x of values) {acc=(acc<<from)|x;bits+=from;while(bits>=to){bits-=to;out.push((acc>>>bits)&((1<<to)-1));}}
  if(pad&&bits)out.push((acc<<(to-bits))&((1<<to)-1));
  if(!pad&&(bits>=from||((acc<<(to-bits))&((1<<to)-1))))throw new ContractError('INVALID_INPUT','Invalid address padding');
  return out;
}
export function enterpriseAddress(keyHash:string):string {
  if(!/^[0-9a-f]{56}$/.test(keyHash))throw new ContractError('INVALID_INPUT','Invalid key hash');
  const data=convert([0x60,...keyHash.match(/../g)!.map(x=>parseInt(x,16))],8,5,true);
  const check=polymod([...hrp,...data,0,0,0,0,0,0])^1;
  return 'addr_test1'+[...data,...Array.from({length:6},(_,i)=>(check>>>(5*(5-i)))&31)].map(x=>alphabet[x]).join('');
}
export function addressBytes(address:unknown):number[] {
  if(typeof address!=='string'||!/^addr_test1[ac-hj-np-z02-9]+$/.test(address))throw new ContractError('INVALID_INPUT','Invalid enterprise testnet address');
  const data=Array.from(address.slice(10),c=>alphabet.indexOf(c));
  if(polymod([...hrp,...data])!==1)throw new ContractError('INVALID_INPUT','Invalid address checksum');
  const bytes=convert(data.slice(0,-6),5,8,false);
  const kind=bytes[0]>>>4;
  if((bytes[0]&15)!==0||!(kind<=3&&bytes.length===57||[6,7].includes(kind)&&bytes.length===29))throw new ContractError('INVALID_INPUT','Expected testnet base or enterprise address');
  return bytes;
}
export function addressKeyHash(address:unknown):string {
  const bytes=addressBytes(address);
  if(bytes[0]!==0x60)throw new ContractError('INVALID_INPUT','Expected key enterprise testnet address');
  return bytes.slice(1).map(x=>x.toString(16).padStart(2,'0')).join('');
}
