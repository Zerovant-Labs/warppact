import { amount as parseAmount, pool as parsePool } from '@warppact/contracts-v2';
import type { Pool, Reward, Rewards } from '@warppact/contracts-v2';
import {
  MAX_REWARD_SLOTS,
  insertSortedHash,
  isWellFormedPool,
  validateRewardAction,
} from './codec.ts';
import {
  HASH28_RE,
  HASH32_RE,
  computeNullifier,
  deriveAttestorKeyHash,
  verifyAttestation,
} from './crypto.ts';
import { RewardsError } from './errors.ts';

export type RewardsConfig = {
  readonly genesis: string;
  readonly attestorKeys?: readonly string[] | Readonly<Record<string, string>>;
};

function parseInterval(lowerRaw: unknown, upperRaw: unknown): { lower: bigint; upper: bigint } {
  let lowerStr: string;
  let upperStr: string;
  try {
    lowerStr = parseAmount(lowerRaw);
    upperStr = parseAmount(upperRaw);
  } catch {
    throw new RewardsError('INVALID', 'INVALID_INTERVAL', 'Validity bounds must be canonical uint63 strings');
  }
  const lower = BigInt(lowerStr);
  const upper = BigInt(upperStr);
  if (lower >= upper) {
    throw new RewardsError('INVALID', 'INVALID_INTERVAL', 'Interval must satisfy 0 <= lower < upper');
  }
  return { lower, upper };
}

function buildAttestorMap(
  input?: readonly string[] | Readonly<Record<string, string>>,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!input) return map;
  if (Array.isArray(input)) {
    for (const pk of input) {
      if (typeof pk !== 'string' || !HASH32_RE.test(pk)) {
        throw new RewardsError('INVALID', 'INVALID_ATTESTOR_KEY', 'Attestor public key must be 64 lowercase hex chars');
      }
      map.set(deriveAttestorKeyHash(pk), pk);
    }
    return map;
  }
  for (const [keyHash, pk] of Object.entries(input)) {
    if (!HASH28_RE.test(keyHash) || typeof pk !== 'string' || !HASH32_RE.test(pk)) {
      throw new RewardsError('INVALID', 'INVALID_ATTESTOR_KEY', 'Attestor map entries must be 56-hex hash -> 64-hex key');
    }
    if (deriveAttestorKeyHash(pk) !== keyHash) {
      throw new RewardsError('INVALID', 'ATTESTOR_HASH_MISMATCH', 'Attestor public key does not match key hash');
    }
    map.set(keyHash, pk);
  }
  return map;
}

export function derivePoolState(
  rawPool: Pool,
  rawReward: Reward,
  lowerRaw: string,
  upperRaw: string,
  config: { readonly genesis: string; readonly attestorKeys: ReadonlyMap<string, string> },
): Pool | null {
  if (typeof config.genesis !== 'string' || !HASH32_RE.test(config.genesis)) {
    throw new RewardsError('INVALID', 'INVALID_GENESIS', 'Genesis must be 64 lowercase hex chars');
  }
  let pool: Pool;
  try {
    pool = parsePool(rawPool);
  } catch {
    throw new RewardsError('INVALID', 'INVALID_POOL', 'Malformed Pool record');
  }
  if (!isWellFormedPool(pool)) {
    throw new RewardsError('INVALID', 'MALFORMED_POOL', 'Pool fails structural or slot-capacity invariants');
  }
  const reward = validateRewardAction(rawReward);
  const { lower, upper } = parseInterval(lowerRaw, upperRaw);

  switch (reward.name) {
    case 'Redeem': {
      const q = BigInt(reward.q);
      const remaining = BigInt(pool.remaining);
      const poolEnd = BigInt(pool.end);
      const expiry = BigInt(reward.expiry);

      if (upper > poolEnd) {
        throw new RewardsError('POLICY', 'POOL_EXPIRED', 'Validity upper exceeds pool end');
      }
      if (upper > expiry) {
        throw new RewardsError('POLICY', 'ATTESTATION_EXPIRED', 'Validity upper exceeds attestation expiry');
      }
      if (q > remaining) {
        throw new RewardsError('POLICY', 'INSUFFICIENT_POOL', 'Redeem quantity exceeds pool remaining');
      }

      const nullifier = computeNullifier(pool.id, reward.event, reward.key);
      if (pool.usedHashes.includes(nullifier)) {
        throw new RewardsError('CONFLICT', 'DUPLICATE_NULLIFIER', 'Reward nullifier was already redeemed');
      }
      if (pool.revokedHashes.includes(nullifier)) {
        throw new RewardsError('POLICY', 'REVOKED_NULLIFIER', 'Reward nullifier was revoked');
      }
      if (pool.usedHashes.length + pool.revokedHashes.length >= MAX_REWARD_SLOTS) {
        throw new RewardsError('POLICY', 'NULLIFIER_CAPACITY_EXCEEDED', 'Combined nullifier slots reached 32');
      }

      const attestorPk = config.attestorKeys.get(pool.attestorKey);
      if (!attestorPk) {
        throw new RewardsError('AUTH', 'UNKNOWN_ATTESTOR_KEY', 'No Ed25519 public key registered for pool attestorKey');
      }
      const sigOk = verifyAttestation(
        {
          genesis: config.genesis,
          poolId: pool.id,
          event: reward.event,
          key: reward.key,
          q: reward.q,
          expiry: reward.expiry,
          signature: reward.signature,
        },
        attestorPk,
      );
      if (!sigOk) {
        throw new RewardsError('AUTH', 'INVALID_ATTESTATION_SIGNATURE', 'Attestor Ed25519 signature verification failed');
      }

      return {
        ...pool,
        remaining: (remaining - q).toString(),
        usedHashes: insertSortedHash(pool.usedHashes, nullifier),
      };
    }

    case 'Revoke': {
      if (pool.usedHashes.includes(reward.hash)) {
        throw new RewardsError('CONFLICT', 'ALREADY_USED', 'Cannot revoke a nullifier that has already been redeemed');
      }
      if (pool.revokedHashes.includes(reward.hash)) {
        throw new RewardsError('CONFLICT', 'ALREADY_REVOKED', 'Nullifier is already revoked');
      }
      if (pool.usedHashes.length + pool.revokedHashes.length >= MAX_REWARD_SLOTS) {
        throw new RewardsError('POLICY', 'NULLIFIER_CAPACITY_EXCEEDED', 'Combined nullifier slots reached 32');
      }
      return {
        ...pool,
        revokedHashes: insertSortedHash(pool.revokedHashes, reward.hash),
      };
    }

    case 'Close': {
      const exhausted = BigInt(pool.remaining) === 0n;
      const afterEnd = lower >= BigInt(pool.end);
      if (!exhausted && !afterEnd) {
        throw new RewardsError('POLICY', 'POOL_ACTIVE', 'Cannot close non-exhausted pool before pool.end');
      }
      return null;
    }
  }
}

export class RewardsTransition implements Rewards {
  readonly genesis: string;
  private readonly attestorMap: Map<string, string>;

  constructor(config: RewardsConfig) {
    if (!config || typeof config.genesis !== 'string' || !HASH32_RE.test(config.genesis)) {
      throw new RewardsError('INVALID', 'INVALID_GENESIS', 'Genesis must be 64 lowercase hex chars');
    }
    this.genesis = config.genesis;
    this.attestorMap = buildAttestorMap(config.attestorKeys);
  }

  registerAttestorKey(publicKeyHex: string): string {
    if (typeof publicKeyHex !== 'string' || !HASH32_RE.test(publicKeyHex)) {
      throw new RewardsError('INVALID', 'INVALID_ATTESTOR_KEY', 'Attestor public key must be 64 lowercase hex chars');
    }
    const keyHash = deriveAttestorKeyHash(publicKeyHex);
    this.attestorMap.set(keyHash, publicKeyHex);
    return keyHash;
  }

  async derive(state: Pool, action: Reward, lower: string, upper: string): Promise<Pool | null> {
    return derivePoolState(state, action, lower, upper, {
      genesis: this.genesis,
      attestorKeys: this.attestorMap,
    });
  }
}

export function createRewards(config: RewardsConfig): RewardsTransition {
  return new RewardsTransition(config);
}
