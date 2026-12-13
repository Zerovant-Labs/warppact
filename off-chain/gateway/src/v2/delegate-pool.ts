import type { Scope, State } from '@warppact/contracts-v2';
import type {
  ProviderAdapter,
  ProviderUtxo,
  createDualObserverProvider,
} from '../../../engine/src/v2/provider/index.ts';
import { parseAddress } from '../../../engine/src/v2/settlement/address.ts';
import {
  SettlementError,
  type DelegateFundingProvider,
  type DelegatePoolSupply,
} from '../../../engine/src/v2/settlement/index.ts';

const HEX56_RE = /^[0-9a-f]{56}$/;
const MIN_COLLATERAL_LOVELACE = 5_000_000n;
const DEFAULT_RESERVATION_TTL_MS = 180_000n;

export type DelegateFeePoolOptions = {
  readonly network: 'preprod' | 'devnet';
  readonly dual?: ReturnType<typeof createDualObserverProvider> | null;
  readonly provider?: ProviderAdapter;
  readonly clock?: () => bigint;
  readonly reservationTtlMs?: bigint;
};

export interface LiveDelegateFundingProvider extends DelegateFundingProvider {
  release(refs: readonly string[]): void;
  reservedRefs(): readonly string[];
}

function isPlainAdaUtxo(u: ProviderUtxo): boolean {
  return (
    Object.keys(u.assets).length === 0 &&
    u.inlineDatumHex === null &&
    u.datumHash === null &&
    u.referenceScriptHash === null &&
    BigInt(u.lovelace) > 0n
  );
}

function sortByLovelaceAsc(utxos: readonly ProviderUtxo[]): ProviderUtxo[] {
  return [...utxos].sort((a, b) => {
    const la = BigInt(a.lovelace);
    const lb = BigInt(b.lovelace);
    if (la < lb) return -1;
    if (la > lb) return 1;
    return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
  });
}

function sortByLovelaceDesc(utxos: readonly ProviderUtxo[]): ProviderUtxo[] {
  return [...utxos].sort((a, b) => {
    const la = BigInt(a.lovelace);
    const lb = BigInt(b.lovelace);
    if (la > lb) return -1;
    if (la < lb) return 1;
    return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
  });
}

export function delegateEnterpriseAddress(delegateKeyHash: string, _network: 'preprod' | 'devnet'): string {
  const clean = delegateKeyHash.trim().toLowerCase();
  if (!HEX56_RE.test(clean)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'delegateKeyHash must be 56 lowercase hex characters');
  }
  return parseAddress(`60${clean}`, 0).bech32;
}

export function createLiveDelegatePool(options: DelegateFeePoolOptions): LiveDelegateFundingProvider {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const reservationTtlMs = options.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS;
  const reservedUntilMs = new Map<string, bigint>();

  function pruneExpired(nowMs: bigint): void {
    for (const [ref, expiresAt] of reservedUntilMs.entries()) {
      if (expiresAt <= nowMs) {
        reservedUntilMs.delete(ref);
      }
    }
  }

  return {
    release(refs: readonly string[]): void {
      for (const ref of refs) {
        reservedUntilMs.delete(ref);
      }
    },

    reservedRefs(): readonly string[] {
      pruneExpired(clock());
      return [...reservedUntilMs.keys()];
    },

    async getFunds(context: {
      readonly scope: Scope | null;
      readonly state: State;
      readonly grantId: string;
      readonly delegateKeyHash: string;
    }): Promise<DelegatePoolSupply> {
      const changeAddress = delegateEnterpriseAddress(context.delegateKeyHash, options.network);
      const rawUtxos = options.dual
        ? (await options.dual.getVerifiedUtxos(changeAddress, undefined, { strictWrite: true, nowMs: clock() })).utxos
        : options.provider
          ? await options.provider.getUtxosAtAddress(changeAddress)
          : (() => {
              throw new SettlementError(
                'UNKNOWN',
                'PROVIDER_UNAVAILABLE',
                'No provider configured for delegate funding pool',
              );
            })();

      // Reserve synchronously after awaiting chain reads so concurrent requests cannot pick the same outputs.
      const nowMs = clock();
      pruneExpired(nowMs);

      const plainUnreserved = rawUtxos.filter(
        (u) => isPlainAdaUtxo(u) && !reservedUntilMs.has(u.ref),
      );

      const collateralCandidates = sortByLovelaceAsc(
        plainUnreserved.filter((u) => BigInt(u.lovelace) >= MIN_COLLATERAL_LOVELACE),
      );
      if (collateralCandidates.length === 0) {
        throw new SettlementError(
          'POLICY',
          'COIN_SELECTION_FAILED',
          `Delegate address ${changeAddress} lacks an unreserved >= 5 ADA plain collateral UTxO`,
        );
      }
      const collateralUtxo = collateralCandidates[0];

      const feeCandidates = sortByLovelaceDesc(
        plainUnreserved.filter((u) => u.ref !== collateralUtxo.ref),
      );
      if (feeCandidates.length === 0) {
        throw new SettlementError(
          'POLICY',
          'COIN_SELECTION_FAILED',
          `Delegate address ${changeAddress} lacks a separate unreserved plain ADA fee UTxO`,
        );
      }

      const selectedFees: ProviderUtxo[] = [];
      let feeSum = 0n;
      for (const u of feeCandidates) {
        selectedFees.push(u);
        feeSum += BigInt(u.lovelace);
        if (feeSum >= 5_000_000n) {
          break;
        }
      }

      const expiresAt = nowMs + reservationTtlMs;
      reservedUntilMs.set(collateralUtxo.ref, expiresAt);
      for (const f of selectedFees) {
        reservedUntilMs.set(f.ref, expiresAt);
      }

      return {
        feeUtxos: selectedFees,
        collateralUtxo,
        changeAddress,
      };
    },
  };
}
