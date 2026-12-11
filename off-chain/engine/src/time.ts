import {ContractError,parseQuantity,type Point} from '@warppact/v1';

export type EraProfile={zeroTimeMs:string;zeroSlot:string;slotLengthMs:string;ttlSlots:string};
export type ValidityWindow={from:string;until:string;upperTimeMs:string};
export function validityWindow(era:EraProfile,point:Point,now:bigint,expiry:bigint|null):ValidityWindow {
  const zero=parseQuantity(era.zeroTimeMs),slotZero=parseQuantity(era.zeroSlot),length=parseQuantity(era.slotLengthMs),ttl=parseQuantity(era.ttlSlots);
  if (length===0n || ttl===0n || ttl*length>120000n || now<zero) throw new ContractError('INVALID_INPUT','Invalid network era profile');
  const clockSlot=slotZero+(now-zero)/length,tip=parseQuantity(point.slot);
  if (tip>clockSlot+1n || clockSlot>tip+ttl) throw new ContractError('STALE_STATE','Clock and canonical tip require refresh');
  const from=tip>clockSlot?tip:clockSlot;
  let until=from+ttl;
  if (expiry!==null) {
    if (expiry<=zero) throw new ContractError('STALE_STATE','Validity interval has expired');
    const beforeExpiry=slotZero+(expiry-1n-zero)/length;
    if (beforeExpiry<until) until=beforeExpiry;
  }
  if (until<=from) throw new ContractError('STALE_STATE','No safe finite validity interval remains');
  const result={from:from.toString(),until:until.toString(),upperTimeMs:(zero+(until-slotZero)*length).toString()};
  Object.values(result).forEach(parseQuantity);return result;
}
