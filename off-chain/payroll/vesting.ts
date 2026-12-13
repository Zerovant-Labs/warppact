import { lock as parseLock } from '../../shared/v2/index.ts';
import type { Claim, Lock, Payroll } from '../../shared/v2/index.ts';
import {
  assertAmount,
  assertPlainObject,
  assertPositiveAmount,
  failPayroll,
} from './errors.ts';
import type { Asset } from './errors.ts';

export const MAX_UINT = 9223372036854775807n;
export const MAX_OWNERS = 5;
export const MAX_STEPS = 32;
export const LOCK_NFT_NAME_HEX = '4c4f434b';
export const ADA_ASSET: Asset = { policy: '', name: '' };

const KEY_HASH_RE = /^[a-f0-9]{56}$/;

export type Owners = Lock['lockerOwners'];
export type LockStep = Lock['steps'][number];

export interface ClaimableSummary {
  readonly vested: string;
  readonly claimed: string;
  readonly claimable: string;
  readonly remaining: string;
}

export interface PayrollTransitionResult {
  readonly nextLock: Lock;
  readonly payout: string;
  readonly reserveReturned: string;
  readonly burnNft: boolean;
  readonly isFinal: boolean;
  readonly vested: string;
  readonly remaining: string;
}

export interface MultiBeneficiaryItem {
  readonly lock: Lock;
  readonly action: Claim;
}

export interface MultiBeneficiaryResultItem {
  readonly id: string;
  readonly beneficiaryKey: string;
  readonly result: PayrollTransitionResult;
}

export function isUint(n: bigint): boolean {
  return n >= 0n && n <= MAX_UINT;
}

export function isPosUint(n: bigint): boolean {
  return n >= 1n && n <= MAX_UINT;
}

export function compareHexBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function assetEqual(a: Asset, b: Asset): boolean {
  return a.policy === b.policy && a.name === b.name;
}

export function compareAsset(a: Asset, b: Asset): number {
  const byPolicy = compareHexBytes(a.policy, b.policy);
  return byPolicy !== 0 ? byPolicy : compareHexBytes(a.name, b.name);
}

export function isWellFormedOwners(owners: Owners): boolean {
  const threshold = BigInt(owners.threshold);
  if (
    owners.keys.length < 1 ||
    owners.keys.length > MAX_OWNERS ||
    threshold < 1n ||
    threshold > BigInt(owners.keys.length)
  ) {
    return false;
  }
  for (let i = 0; i < owners.keys.length; i += 1) {
    const k = owners.keys[i];
    if (!KEY_HASH_RE.test(k)) return false;
    if (i > 0 && compareHexBytes(owners.keys[i - 1], k) >= 0) {
      return false;
    }
  }
  return true;
}

export function isWellFormedSteps(
  steps: readonly LockStep[],
  cliff: bigint,
  end: bigint,
  total: bigint,
): boolean {
  if (steps.length > MAX_STEPS) return false;
  if (steps.length === 0) return true;
  let sum = 0n;
  let prevAt: bigint | null = null;
  for (const step of steps) {
    const at = BigInt(step.at);
    const q = BigInt(step.q);
    if (!isUint(at) || !isPosUint(q)) return false;
    if (at < cliff || at > end) return false;
    if (prevAt !== null && at <= prevAt) return false;
    sum += q;
    if (!isUint(sum)) return false;
    prevAt = at;
  }
  return sum === total;
}

export function isWellFormedLock(rawLock: unknown): rawLock is Lock {
  try {
    const l = parseLock(rawLock);
    if (!isWellFormedOwners(l.lockerOwners)) return false;
    const total = BigInt(l.total);
    const claimed = BigInt(l.claimed);
    const start = BigInt(l.start);
    const cliff = BigInt(l.cliff);
    const end = BigInt(l.end);
    const reserve = BigInt(l.reserve);
    if (claimed > total) return false;
    if (!(start < end && start <= cliff && cliff <= end)) return false;
    if (assetEqual(l.asset, ADA_ASSET) && !isUint(total + reserve)) return false;
    return isWellFormedSteps(l.steps, cliff, end, total);
  } catch {
    return false;
  }
}

export function assertWellFormedLock(rawLock: unknown): Lock {
  let l: Lock;
  try {
    l = parseLock(rawLock);
  } catch {
    failPayroll('INVALID', 'INVALID_LOCK_SCHEMA', 'Lock failed canonical V2 schema check');
  }
  if (!isWellFormedOwners(l.lockerOwners)) {
    failPayroll('INVALID', 'INVALID_LOCKER_OWNERS', 'Locker owners must be 1..5 unique sorted keys');
  }
  const total = BigInt(l.total);
  const claimed = BigInt(l.claimed);
  const start = BigInt(l.start);
  const cliff = BigInt(l.cliff);
  const end = BigInt(l.end);
  const reserve = BigInt(l.reserve);
  if (claimed > total) {
    failPayroll('INVALID', 'CLAIMED_EXCEEDS_TOTAL', 'Lock claimed exceeds total grant');
  }
  if (!(start < end && start <= cliff && cliff <= end)) {
    failPayroll('INVALID', 'INVALID_SCHEDULE', 'Schedule must satisfy start <= cliff <= end and start < end');
  }
  if (assetEqual(l.asset, ADA_ASSET) && !isUint(total + reserve)) {
    failPayroll('INVALID', 'ADA_OVERFLOW', 'ADA total + reserve exceeds uint63 bound');
  }
  if (!isWellFormedSteps(l.steps, cliff, end, total)) {
    failPayroll(
      'INVALID',
      'INVALID_STEPS',
      'Installment steps must be sorted strictly ascending in [cliff, end] and sum to total',
    );
  }
  return l;
}

export function parseClaimAction(rawAction: unknown): Claim {
  if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) {
    failPayroll('INVALID', 'INVALID_CLAIM_ACTION', 'Claim action must be a plain object');
  }
  const rec = rawAction as Record<string, unknown>;
  if (rec.name === 'Claim') {
    const obj = assertPlainObject(rawAction, ['name', 'q'], ['name', 'q'], 'Claim');
    return {
      name: 'Claim',
      q: assertPositiveAmount(obj.q, 'Claim.q'),
    };
  }
  if (rec.name === 'Complete') {
    assertPlainObject(rawAction, ['name'], ['name'], 'Complete');
    return { name: 'Complete' };
  }
  failPayroll(
    'POLICY',
    'UNSUPPORTED_PAYROLL_ACTION',
    'Only Claim(q) and Complete actions are allowed; cancellation is forbidden',
  );
}

export function computeVestedAt(rawLock: Lock, atMs: bigint): bigint {
  const l = assertWellFormedLock(rawLock);
  if (!isUint(atMs)) {
    failPayroll('INVALID', 'INVALID_TIMESTAMP', 'Timestamp must be in uint63 range');
  }
  const start = BigInt(l.start);
  const cliff = BigInt(l.cliff);
  const end = BigInt(l.end);
  const total = BigInt(l.total);

  if (atMs < cliff) {
    return 0n;
  }
  if (l.steps.length === 0) {
    if (atMs <= start) return 0n;
    if (atMs >= end) return total;
    const elapsed = atMs - start;
    const duration = end - start;
    return (total * elapsed) / duration;
  }
  let vested = 0n;
  for (const step of l.steps) {
    if (BigInt(step.at) <= atMs) {
      vested += BigInt(step.q);
    }
  }
  return vested;
}

export function computeClaimableAt(rawLock: Lock, lowerStr: string): ClaimableSummary {
  const l = assertWellFormedLock(rawLock);
  const lower = BigInt(assertAmount(lowerStr, 'lower'));
  const vested = computeVestedAt(l, lower);
  const claimed = BigInt(l.claimed);
  const total = BigInt(l.total);
  const claimable = vested > claimed ? vested - claimed : 0n;
  const remaining = total - claimed;
  return {
    vested: vested.toString(),
    claimed: claimed.toString(),
    claimable: claimable.toString(),
    remaining: remaining.toString(),
  };
}

export function evaluatePayrollTransition(
  rawLock: Lock,
  rawAction: Claim,
  lowerStr: string,
  upperStr: string,
): PayrollTransitionResult {
  const l = assertWellFormedLock(rawLock);
  const act = parseClaimAction(rawAction);
  const lower = BigInt(assertAmount(lowerStr, 'lower'));
  const upper = BigInt(assertAmount(upperStr, 'upper'));

  if (!(lower < upper)) {
    failPayroll('INVALID', 'INVALID_INTERVAL', 'Validity interval must satisfy 0 <= lower < upper');
  }

  const vested = computeVestedAt(l, lower);
  const claimed = BigInt(l.claimed);
  const total = BigInt(l.total);
  const available = vested > claimed ? vested - claimed : 0n;

  if (act.name === 'Claim') {
    const q = BigInt(act.q);
    if (lower < BigInt(l.cliff)) {
      failPayroll('POLICY', 'BEFORE_CLIFF', 'Cannot claim before vesting cliff');
    }
    if (q > available) {
      failPayroll('POLICY', 'EXCEEDS_VESTED', 'Requested claim exceeds vested minus claimed');
    }
    const nextClaimed = claimed + q;
    if (nextClaimed > total) {
      failPayroll('POLICY', 'EXCEEDS_TOTAL', 'Claim exceeds grant total');
    }
    const isFinal = nextClaimed === total;
    const nextLock: Lock = {
      ...l,
      claimed: nextClaimed.toString(),
    };
    return {
      nextLock,
      payout: q.toString(),
      reserveReturned: isFinal ? l.reserve : '0',
      burnNft: isFinal,
      isFinal,
      vested: vested.toString(),
      remaining: (total - nextClaimed).toString(),
    };
  }

  if (vested < total) {
    failPayroll(
      'POLICY',
      'EARLY_COMPLETION_DENIED',
      'Early cancellation or completion before full vesting is forbidden',
    );
  }
  const payout = total - claimed;
  const nextLock: Lock = {
    ...l,
    claimed: l.total,
  };
  return {
    nextLock,
    payout: payout.toString(),
    reserveReturned: l.reserve,
    burnNft: true,
    isFinal: true,
    vested: vested.toString(),
    remaining: '0',
  };
}

export function evaluateMultiBeneficiaryBatch(
  entries: readonly MultiBeneficiaryItem[],
  lowerStr: string,
  upperStr: string,
): readonly MultiBeneficiaryResultItem[] {
  const seenIds = new Set<string>();
  const results: MultiBeneficiaryResultItem[] = [];
  for (const entry of entries) {
    const checked = assertWellFormedLock(entry.lock);
    if (seenIds.has(checked.id)) {
      failPayroll('CONFLICT', 'DUPLICATE_LOCK_ID', `Duplicate lock id ${checked.id} in batch`);
    }
    seenIds.add(checked.id);
    const result = evaluatePayrollTransition(checked, entry.action, lowerStr, upperStr);
    results.push({
      id: checked.id,
      beneficiaryKey: checked.beneficiaryKey,
      result,
    });
  }
  return results;
}

export class PayrollPort implements Payroll {
  async derive(state: Lock, action: Claim, lower: string, upper: string): Promise<Lock | null> {
    try {
      const res = evaluatePayrollTransition(state, action, lower, upper);
      return res.nextLock;
    } catch {
      return null;
    }
  }
}

export function createPayroll(): Payroll {
  return new PayrollPort();
}

export const payroll: Payroll = new PayrollPort();
