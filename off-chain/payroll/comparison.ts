import type { Lock } from '../../shared/v2/index.ts';
import { computeVestedAt } from './vesting.ts';

type LibraryVestedFn = (
  total: bigint,
  startTime: number,
  endTime: number,
  now: number,
) => bigint;

async function loadLibraryVestedQuantity(): Promise<LibraryVestedFn> {
  const pkgName = '@contracts-library/meshjs';
  const mod = (await import(pkgName)) as { vestedQuantity: LibraryVestedFn };
  return mod.vestedQuantity;
}

export interface LibraryComparisonItem {
  readonly area: string;
  readonly contractsLibraryBehavior: string;
  readonly warppact05Requirement: string;
  readonly compatible: boolean;
  readonly resolution: string;
}

export const PINNED_VESTING_SOURCE_VERSION = {
  aikenPackage: 'input-output-hk/contracts-library-aiken@v0.2.0',
  meshPackage: '@contracts-library/meshjs@0.2.0',
  aikenModules: [
    'contracts_library/vesting/types.ak',
    'contracts_library/vesting/linear.ak',
  ],
  decision: 'separate-lock-per-05-POLICY-SYSTEM',
} as const;

export const CONTRACTS_LIBRARY_VESTING_COMPARISON: readonly LibraryComparisonItem[] = [
  {
    area: 'cancellation-and-grace',
    contractsLibraryBehavior:
      'VestingDatum.recovery_time allows locker Cancel after recovery_time to seize all remaining funds, including vested but unclaimed tokens.',
    warppact05Requirement:
      'INV-11 / 05-POLICY-SYSTEM: No early cancellation or assumed grace; vested entitlement belongs exclusively to beneficiary.',
    compatible: false,
    resolution: 'Removed Cancel and recovery_time; added Claim(q) and Complete.',
  },
  {
    area: 'cliff-and-installments',
    contractsLibraryBehavior:
      'linear.ak only implements uncliffed linear vesting between start_time and end_time.',
    warppact05Requirement:
      '05-POLICY-SYSTEM: Zero vested before cliff, then linear floor(total*elapsed/duration) or cumulative sorted installments totaling grant by end.',
    compatible: false,
    resolution: 'Implemented cliff and sorted cumulative steps validation in payroll.ak and vesting.ts.',
  },
  {
    area: 'stateful-claimed-and-reserve',
    contractsLibraryBehavior:
      'VestingDatum is immutable with no claimed counter, no min-ADA reserve tracking, and allows surplus/unlisted ada/tokens to be swept.',
    warppact05Requirement:
      '05-POLICY-SYSTEM: Explicit Lock.claimed advancement, exact value conservation, and exact reserve return to lockerOwners on final burn.',
    compatible: false,
    resolution: 'Added Lock datum with claimed and reserve fields, strict value match, and reserve payout on final Claim/Complete.',
  },
  {
    area: 'lock-identity-and-locker-quorum',
    contractsLibraryBehavior:
      'No seed UTxO one-shot mint NFT per beneficiary lock; single Credential locker instead of Owners(threshold, keys[1..5]).',
    warppact05Requirement:
      '05-POLICY-SYSTEM: One seed NFT per beneficiary lock, M-of-N lockerOwners threshold, and sole marked continuation.',
    compatible: false,
    resolution: 'Parameterized payroll(genesis32, seed) mint/spend validator composing checks.members_signed, vault_nft.nft_of, mint.validate_burn, and hidden_outflow_logic.no_hidden_outflows.',
  },
  {
    area: 'linear-floor-arithmetic',
    contractsLibraryBehavior:
      'vested_quantity(total, start, end, now) computes 0 for now <= start, total for now >= end, floor(total*(now-start)/(end-start)) otherwise.',
    warppact05Requirement:
      '05-POLICY-SYSTEM: Exact match when cliff == start and steps == [] (e.g. 101 over 10 days at day 5 permits 50).',
    compatible: true,
    resolution: 'Preserved exact floored integer formula after cliff check.',
  },
];

export async function compareLinearWithLibraryVestedQuantity(
  lock: Lock,
  atMs: number,
  libraryVestedFn?: LibraryVestedFn,
): Promise<{ readonly warppactVested: bigint; readonly libraryVested: bigint; readonly equal: boolean }> {
  const fn = libraryVestedFn ?? (await loadLibraryVestedQuantity());
  const warppactVested = computeVestedAt(lock, BigInt(atMs));
  const libraryVested = fn(
    BigInt(lock.total),
    Number(lock.start),
    Number(lock.end),
    atMs,
  );
  return {
    warppactVested,
    libraryVested,
    equal: warppactVested === libraryVested,
  };
}
