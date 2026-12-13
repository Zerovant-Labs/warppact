import {ContractError, enterpriseAddress, parseQuantity, schemas, type Datum} from '@warppact/v1';

function record(value:unknown, keys:string[]):Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key))) {
    throw new ContractError('INVALID_INPUT','Invalid datum shape');
  }
  return value as Record<string,unknown>;
}
function fields(value:unknown, tag:number, count:number):unknown[] {
  const data=record(value,['constructor','fields']);
  if (data['constructor' as string] !== tag || !Array.isArray(data.fields) || data.fields.length !== count) {
    throw new ContractError('INVALID_INPUT','Invalid datum constructor');
  }
  return data.fields;
}
function integer(value:unknown):string {
  const data=record(value,['int']);parseQuantity(data.int);return data.int as string;
}
function key(value:unknown):string {
  const data=record(value,['bytes']);
  if (typeof data.bytes !== 'string' || !/^[0-9a-f]{56}$/.test(data.bytes)) {
    throw new ContractError('INVALID_INPUT','Invalid datum key');
  }
  return data.bytes;
}
function optional<T>(value:unknown, decode:(value:unknown)=>T):T|null {
  const data=record(value,['constructor','fields']);
  if (data['constructor' as string] === 1) {fields(value,1,0);return null;}
  return decode(fields(value,0,1)[0]);
}
function merchant(value:unknown):string {
  const address=fields(value,0,2);
  const hash=key(fields(address[0],0,1)[0]);fields(address[1],1,0);
  return enterpriseAddress(hash);
}
export function decodeDatum(value:unknown):Datum {
  const d=fields(value,0,10);
  const enabled=integer(d[5]);
  if (!['0','1'].includes(enabled)) throw new ContractError('INVALID_INPUT','Invalid datum enabled flag');
  return schemas.datum.parse({version:integer(d[0]),seq:integer(d[1]),reserve:integer(d[2]),
    ceiling:optional(d[3],integer),spent:integer(d[4]),enabled:enabled==='1',
    delegate:optional(d[6],key),cap:integer(d[7]),merchant:optional(d[8],merchant),expiryMs:integer(d[9])});
}
