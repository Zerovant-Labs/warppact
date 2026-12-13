import {addressKeyHash} from './address.js';
import {ContractError, type Datum, type SpendAction} from './models.js';
import {parseQuantity,schemas} from './schema.js';
export const PARAMETER_ORDER=['ownerKeyHash','seedRef'] as const;
export const DATUM_ORDER=['version','seq','reserve','ceiling','spent','enabled','delegate','cap','merchant','expiryMs'] as const;
export const SPEND_TAGS={Fund:0,Set:1,Pay:2,Revoke:3,Withdraw:4,Close:5} as const;
export type Data={int:string}|{bytes:string}|{constructor:number;fields:Data[]};
const integer=(x:string):Data=>{parseQuantity(x);return {int:x};};
const bytes=(x:string):Data=>{if(!/^([0-9a-f]{2})*$/.test(x))throw new ContractError('INVALID_INPUT','Invalid data bytes');return {bytes:x};};
const constr=(constructor:number,fields:Data[]):Data=>({constructor,fields});
const optional=(x:Data|null):Data=>x===null?constr(1,[]):constr(0,[x]);
const ledgerAddress=(address:string):Data=>constr(0,[constr(0,[bytes(addressKeyHash(address))]),constr(1,[])]);
export function parameterData(ownerKeyHash:string,seedRef:string):Data[] {
  if(!/^[0-9a-f]{56}$/.test(ownerKeyHash)||!/^[0-9a-f]{64}#(0|[1-9][0-9]*)$/.test(seedRef))throw new ContractError('INVALID_INPUT','Invalid parameters');
  const [tx,index]=seedRef.split('#');return [bytes(ownerKeyHash),constr(0,[bytes(tx),integer(index)])];
}
export function datumData(input:Datum):Data {
  const d=schemas.datum.parse(input);
  return constr(0,[integer(d.version),integer(d.seq),integer(d.reserve),optional(d.ceiling===null?null:integer(d.ceiling)),integer(d.spent),integer(d.enabled?'1':'0'),optional(d.delegate===null?null:bytes(d.delegate)),integer(d.cap),optional(d.merchant===null?null:ledgerAddress(d.merchant)),integer(d.expiryMs)]);
}
export function actionData(action:SpendAction):Data {
  schemas.spendAction.parse(action);
  if(action.kind==='Pay'){if(parseQuantity(action.amount)===0n)throw new ContractError('INVALID_INPUT','Zero payment');return constr(2,[integer(action.amount)]);}
  const a=schemas.ownerAction.parse(action);
  switch(a.kind){
    case 'Fund':return constr(0,[integer(a.deltaPrincipal),integer(a.deltaReserve)]);
    case 'Set':return constr(1,[integer(a.limit),bytes(a.delegate),integer(a.cap),ledgerAddress(a.merchant),integer(a.expiryMs)]);
    case 'Revoke':return constr(3,[]);
    case 'Withdraw':return constr(4,[integer(a.amount)]);
    case 'Close':return constr(5,[]);
    default:throw new ContractError('INVALID_INPUT','Create is a mint action');
  }
}
export function mintData(kind:'Create'|'Destroy'):Data {
  if(kind!=='Create'&&kind!=='Destroy')throw new ContractError('INVALID_INPUT','Invalid mint action');
  return constr(kind==='Create'?0:1,[]);
}
function head(major:number,n:bigint):string {
  const m=major<<5;
  if(n<24n)return (m+Number(n)).toString(16).padStart(2,'0');
  const size=n<=255n?1:n<=65535n?2:n<=4294967295n?4:8;
  return (m+({1:24,2:25,4:26,8:27}[size]!)).toString(16)+n.toString(16).padStart(size*2,'0');
}
export function dataToCbor(data:Data):string {
  if('int' in data)return head(0,parseQuantity(data.int));
  if('bytes' in data){bytes(data.bytes);return head(2,BigInt(data.bytes.length/2))+data.bytes;}
  if(!Number.isInteger(data.constructor)||data.constructor<0||data.constructor>6)throw new ContractError('INVALID_INPUT','Unsupported V1 constructor');
  return head(6,BigInt(121+data.constructor))+head(4,BigInt(data.fields.length))+data.fields.map(dataToCbor).join('');
}
