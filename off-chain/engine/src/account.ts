import {addressBytes, ContractError, parseQuantity, MAX_QUANTITY, schemas, type Account, type Descriptor} from '@warppact/v1';
import {decodeDatum} from './codec.js';
import type {AccountSnapshot} from './provider.js';

export function decodeAccount(descriptor:Descriptor, snapshot:AccountSnapshot, now:bigint):Account {
  schemas.descriptor.parse(descriptor);
  if (typeof snapshot.canonical !== 'boolean') throw new ContractError('INVALID_INPUT','Missing canonical chain status');
  const marker=descriptor.scriptHash+'.5750';
  const candidates=snapshot.outputs.filter(output=>output.values.some(value=>value.unit===marker));
  if (candidates.length===0) throw new ContractError('NOT_FOUND','Account marker not found');
  if (candidates.length!==1) throw new ContractError('INVALID_INPUT','Account marker is not unique');
  const output=candidates[0];
  const address=addressBytes(output.address);
  if (address[0]!==0x70 || address.slice(1).map(b=>b.toString(16).padStart(2,'0')).join('')!==descriptor.scriptHash) {
    throw new ContractError('INVALID_INPUT','Account script address mismatch');
  }
  const values=new Map<string,bigint>();
  for (const value of output.values) {
    if (![marker,'lovelace'].includes(value.unit)) throw new ContractError('INVALID_INPUT','Unsupported account asset');
    const total=(values.get(value.unit)??0n)+parseQuantity(value.quantity);
    if (total>MAX_QUANTITY) throw new ContractError('INVALID_INPUT','Account value overflow');
    values.set(value.unit,total);
  }
  if (values.get(marker)!==1n) throw new ContractError('INVALID_INPUT','Invalid account marker quantity');
  const datum=decodeDatum(output.datum);
  const principal=(values.get('lovelace')??0n)-BigInt(datum.reserve);
  if (principal<0n) throw new ContractError('INVALID_INPUT','Account value is below reserve');
  const confidence=!snapshot.canonical?'stale':parseQuantity(output.depth)>=2n?'confirmed':'pending';
  const residual=datum.ceiling===null?0n:BigInt(datum.ceiling)-BigInt(datum.spent);
  const spendable=confidence==='confirmed' && datum.enabled && now<BigInt(datum.expiryMs)
    ? (principal<residual?principal:residual) : 0n;
  return schemas.account.parse({accountId:descriptor.accountId,ownerKeyHash:descriptor.ownerKeyHash,
    stateRef:output.stateRef,seq:datum.seq,principal:principal.toString(),reserve:datum.reserve,asset:'lovelace',
    policy:{enabled:datum.enabled,ceiling:datum.ceiling,spent:datum.spent,delegateKeyHash:datum.delegate,
      cap:datum.cap,payTo:datum.merchant,expiryMs:datum.expiryMs},point:snapshot.point,confidence,
    spendable:spendable.toString(),reserved:null});
}
