import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import {
  action as parseAction,
  amount as parseAmount,
  scope as parseScope,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, Engine, Scope, State } from '@warppact/contracts-v2';
import {
  cancelProposal as cancelOrgProposal,
  castProposalVote as castOrgProposalVote,
  createProposal as createOrgProposal,
  executeProposal as executeOrgProposal,
  recordPolicySnapshot,
  rotateVaultOwners as rotateOrgVaultOwners,
} from '../org/src/base/index.ts';
import { PolicyError, evaluateState } from '../../on-chain/lib/v2/policy/evaluator.ts';
import type { DbAdapter, TenantScope } from '../org/src/base/index.ts';
import type { TreasuryService } from '../org/src/treasury/index.ts';
import {
  DEFAULT_RECOVERY_DELAY_MS,
  compareHexBytes,
  computeProposalDigest,
  encodeGovernanceEnvelope,
  encodeSpendEnvelope,
  encodeState,
  isWellFormedGrants,
  isWellFormedOwners,
  isWellFormedRecovery,
  isWellFormedSettings,
  isWellFormedState,
  parseGovernanceEnvelope,
  stateDatumHash,
} from './codec.ts';
import type { GovernanceEnvelope, Owners, SpendEnvelope } from './codec.ts';
import {
  HEX56_RE,
  HEX64_RE,
  MAX_UINT,
  NONEMPTY_HEX_RE,
  SIG64_RE,
  assertAmount,
  assertHex56,
  assertHex64,
  assertNoSecretFields,
  assertOutRef,
  assertPlainObject,
  assertUuidV4,
  blake2b224Hex,
  canonicalJson,
  failGovernance,
  sha256Hex,
} from './errors.ts';
import type { Asset } from './errors.ts';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export type ProposalStatus =
  | 'open'
  | 'approved'
  | 'executed'
  | 'expired'
  | 'cancelled'
  | 'invalidated';

export type QuorumKind = 'owners' | 'approvalOwners' | 'recoveryOwners' | 'delegate';

export type Ed25519VoteWitness = {
  readonly scheme: 'ed25519';
  readonly publicKeyHex: string;
  readonly signatureHex: string;
};

export type CardanoTxVoteWitness = {
  readonly scheme: 'cardano-tx-witness';
  readonly bodyHash: string;
  readonly witnessSetHex: string;
};

export type NormalizedVoteWitness = Ed25519VoteWitness | CardanoTxVoteWitness;

export type CardanoWitnessVerifier = (
  digestHex: string,
  voterKeyHash: string,
  witness: CardanoTxVoteWitness,
) => Promise<boolean>;

export type RecordedVote = {
  readonly key: string;
  readonly witness: NormalizedVoteWitness;
  readonly votedAtMs: string;
};

export type GovernanceProposal = {
  readonly digest: string;
  readonly orgDigest: string;
  readonly unsignedBodyHex: string;
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly genesis: string;
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease: string;
  readonly expiry: string;
  readonly action: Action;
  readonly quorumKind: QuorumKind;
  readonly requiredThreshold: string;
  readonly eligibleKeys: readonly string[];
  readonly status: ProposalStatus;
  readonly votes: readonly RecordedVote[];
  readonly createdAtMs: string;
  readonly executedAtMs: string | null;
  readonly executedTx: string | null;
};

export type CreateGovernanceProposalInput = {
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease?: string;
  readonly expiry: string;
  readonly action: Action;
  readonly nowMs: string;
};

export type CastGovernanceVoteInput = {
  readonly digest: string;
  readonly key: string;
  readonly witness: unknown;
  readonly nowMs: string;
};

export type ExecuteGovernanceProposalInput = {
  readonly digest: string;
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly cosigners?: readonly string[];
};

export type ExecutedProposalBundle = {
  readonly proposal: GovernanceProposal;
  readonly envelope: GovernanceEnvelope;
  readonly spendEnvelope: SpendEnvelope;
  readonly envelopeCborHex: string;
  readonly spendEnvelopeCborHex: string;
  readonly nextState: State | null;
  readonly nextStateCborHex: string | null;
  readonly nextStateHash: string | null;
};

export type GovernanceCoordinatorConfig = {
  readonly scope: Scope;
  readonly genesis?: string;
  readonly ref: string;
  readonly initialState: State;
  readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
};

export interface GovernanceTreasuryAdapter {
  loadVaultGovernanceContext(scope: {
    readonly org: string;
    readonly network: string;
    readonly account: string;
  }): Promise<{ readonly ref: string; readonly state: State }>;
  persistProposal(proposal: GovernanceProposal): Promise<void>;
  persistVote(
    scope: { readonly org: string; readonly network: string; readonly account: string },
    digest: string,
    voterKey: string,
    witness: NormalizedVoteWitness,
    nextStatus: ProposalStatus,
  ): Promise<void>;
  persistCancel?(
    scope: { readonly org: string; readonly network: string; readonly account: string },
    digest: string,
    actorKey: string,
  ): Promise<void>;
  persistExecutedState(params: {
    readonly org: string;
    readonly network: string;
    readonly account: string;
    readonly digest: string;
    readonly txHash: string;
    readonly nextState: State | null;
    readonly invalidatedDigests: readonly string[];
  }): Promise<void>;
}

export function deriveCardanoKeyHash(publicKeyHex: string): string {
  const vk = assertHex64(publicKeyHex, 'publicKeyHex');
  return blake2b224Hex(Buffer.from(vk, 'hex'));
}

export function publicKeyFromPrivateKey(privateKeyHex: string): string {
  const seed = assertHex64(privateKeyHex, 'privateKeyHex');
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed, 'hex')]);
  const privKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const pubKey = createPublicKey(privKey);
  return pubKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex').toLowerCase();
}

export function generateOwnerKeyPair(): {
  readonly privateKeyHex: string;
  readonly publicKeyHex: string;
  readonly keyHash: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex').toLowerCase();
  const privateKeyHex = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('hex').toLowerCase();
  return {
    privateKeyHex,
    publicKeyHex,
    keyHash: deriveCardanoKeyHash(publicKeyHex),
  };
}

export function signProposalDigest(digestHex: string, privateKeyHex: string): Ed25519VoteWitness {
  const digest = assertHex64(digestHex, 'digest');
  const seed = assertHex64(privateKeyHex, 'privateKeyHex');
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed, 'hex')]);
  const privKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const pubKey = createPublicKey(privKey);
  const publicKeyHex = pubKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex').toLowerCase();
  const signatureHex = cryptoSign(null, Buffer.from(digest, 'hex'), privKey).toString('hex').toLowerCase();
  return {
    scheme: 'ed25519',
    publicKeyHex,
    signatureHex,
  };
}

export async function verifyProposalWitness(
  digestHex: string,
  voterKeyHash: string,
  rawWitness: unknown,
  cardanoWitnessVerifier?: CardanoWitnessVerifier,
): Promise<NormalizedVoteWitness> {
  const digest = assertHex64(digestHex, 'digest');
  const voterKey = assertHex56(voterKeyHash, 'key');
  if (!rawWitness || typeof rawWitness !== 'object' || Array.isArray(rawWitness)) {
    failGovernance('INVALID', 'INVALID_WITNESS', 'Witness must be a plain object');
  }
  const obj = rawWitness as Record<string, unknown>;
  if (obj.scheme === 'ed25519') {
    const ed = assertPlainObject(
      obj,
      ['scheme', 'publicKeyHex', 'signatureHex'],
      ['scheme', 'publicKeyHex', 'signatureHex'],
      'ed25519Witness',
    );
    const publicKeyHex = assertHex64(ed.publicKeyHex, 'publicKeyHex');
    if (typeof ed.signatureHex !== 'string' || !SIG64_RE.test(ed.signatureHex)) {
      failGovernance('AUTH', 'MALFORMED_SIGNATURE', 'signatureHex must be 128 lowercase hex characters');
    }
    if (deriveCardanoKeyHash(publicKeyHex) !== voterKey) {
      failGovernance('AUTH', 'KEY_HASH_MISMATCH', 'Ed25519 public key does not match voter key hash');
    }
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]);
    let verified = false;
    try {
      const pubKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
      verified = cryptoVerify(null, Buffer.from(digest, 'hex'), pubKey, Buffer.from(ed.signatureHex, 'hex'));
    } catch {
      verified = false;
    }
    if (!verified) {
      failGovernance('AUTH', 'INVALID_SIGNATURE', 'Ed25519 signature verification failed for proposal digest');
    }
    return {
      scheme: 'ed25519',
      publicKeyHex,
      signatureHex: ed.signatureHex,
    };
  }

  const allowedKeys = Object.hasOwn(obj, 'scheme')
    ? ['scheme', 'bodyHash', 'witnessSetHex']
    : ['bodyHash', 'witnessSetHex'];
  const cw = assertPlainObject(obj, allowedKeys, ['bodyHash', 'witnessSetHex'], 'cardanoTxWitness');
  if (Object.hasOwn(cw, 'scheme') && cw.scheme !== 'cardano-tx-witness') {
    failGovernance('INVALID', 'UNSUPPORTED_WITNESS_SCHEME', 'Unsupported witness scheme');
  }
  const bodyHash = assertHex64(cw.bodyHash, 'bodyHash');
  if (bodyHash !== digest) {
    failGovernance('INVALID', 'WITNESS_BODY_HASH_MISMATCH', 'witness.bodyHash must match proposal digest');
  }
  if (typeof cw.witnessSetHex !== 'string' || !NONEMPTY_HEX_RE.test(cw.witnessSetHex)) {
    failGovernance('INVALID', 'INVALID_WITNESS_SET', 'witnessSetHex must be non-empty lowercase even hex');
  }
  const normalized: CardanoTxVoteWitness = {
    scheme: 'cardano-tx-witness',
    bodyHash,
    witnessSetHex: cw.witnessSetHex,
  };
  if (cardanoWitnessVerifier) {
    const ok = await cardanoWitnessVerifier(digest, voterKey, normalized);
    if (!ok) {
      failGovernance('AUTH', 'WITNESS_VERIFICATION_FAILED', 'Cardano witness verification failed');
    }
  }
  return normalized;
}

export function sortUniqueKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const k of keys) {
    const checked = assertHex56(k, 'key');
    if (seen.has(checked)) {
      failGovernance('CONFLICT', 'DUPLICATE_SIGNER', `Duplicate signer key ${checked}`);
    }
    seen.add(checked);
  }
  return Array.from(seen).sort(compareHexBytes);
}

export function verifyDistinctSignerQuorum(
  owners: Owners,
  signers: readonly string[],
  label = 'quorum',
): string[] {
  if (!isWellFormedOwners(owners)) {
    failGovernance('INVALID', 'MALFORMED_OWNERS', `${label} owners structure is invalid`);
  }
  const uniqueSorted = sortUniqueKeys(signers);
  for (const s of uniqueSorted) {
    if (!owners.keys.includes(s)) {
      failGovernance('SCOPE', 'UNAUTHORIZED_SIGNER', `Signer ${s} is not in authorized ${label} set`);
    }
  }
  if (BigInt(uniqueSorted.length) < BigInt(owners.threshold)) {
    failGovernance(
      'AUTH',
      'BELOW_THRESHOLD',
      `${label} requires at least ${owners.threshold} distinct signers, got ${uniqueSorted.length}`,
    );
  }
  return uniqueSorted;
}

function findBalanceIndex(balances: State['balances'], asset: Asset): number {
  return balances.findIndex((b) => b.asset.policy === asset.policy && b.asset.name === asset.name);
}

function creditPrincipal(balances: State['balances'], asset: State['balances'][number]['asset'], q: bigint): State['balances'] {
  const idx = findBalanceIndex(balances, asset);
  if (idx >= 0) {
    const cur = balances[idx];
    const nextPrincipal = BigInt(cur.principal) + q;
    if (nextPrincipal > MAX_UINT) {
      failGovernance('POLICY', 'UINT63_OVERFLOW', 'Balance principal exceeds uint63');
    }
    return balances.map((b, i) => (i === idx ? { ...b, principal: String(nextPrincipal) } : b));
  }
  if (balances.length >= 2) {
    failGovernance('POLICY', 'MAX_ASSETS_EXCEEDED', 'Vault supports at most 2 distinct assets');
  }
  const next = [...balances, { asset, principal: String(q), accrued: '0' }];
  next.sort((a, b) => {
    const p = compareHexBytes(a.asset.policy, b.asset.policy);
    return p !== 0 ? p : compareHexBytes(a.asset.name, b.asset.name);
  });
  return next;
}

function debitPrincipalAndAccrue(
  balances: State['balances'],
  asset: State['balances'][number]['asset'],
  debit: bigint,
  feeDelta: bigint,
): State['balances'] {
  const idx = findBalanceIndex(balances, asset);
  if (idx < 0) {
    failGovernance('POLICY', 'MISSING_ASSET_BALANCE', 'Asset balance not present in vault');
  }
  const cur = balances[idx];
  const principal = BigInt(cur.principal);
  const accrued = BigInt(cur.accrued);
  if (principal < debit) {
    failGovernance('POLICY', 'INSUFFICIENT_PRINCIPAL', 'Requested debit exceeds confirmed principal');
  }
  if (accrued + feeDelta > MAX_UINT) {
    failGovernance('POLICY', 'UINT63_OVERFLOW', 'Accrued fee exceeds uint63');
  }
  return balances.map((b, i) =>
    i === idx
      ? { ...b, principal: String(principal - debit), accrued: String(accrued + feeDelta) }
      : b,
  );
}

function resolveActionQuorum(state: State, action: Action): {
  readonly quorumKind: QuorumKind;
  readonly threshold: string;
  readonly eligibleKeys: readonly string[];
} {
  switch (action.name) {
    case 'Create':
      failGovernance('POLICY', 'CREATE_NOT_SPENDABLE', 'Create action cannot be proposed for an existing vault');
    case 'Start':
    case 'Finish': {
      if (!state.recovery) {
        failGovernance('POLICY', 'NO_RECOVERY_CONFIGURED', 'Vault has no recovery committee configured');
      }
      return {
        quorumKind: 'recoveryOwners',
        threshold: state.recovery.owners.threshold,
        eligibleKeys: [...state.recovery.owners.keys],
      };
    }
    case 'Pay': {
      const grant = state.grants.find((g) => g.id === action.grant);
      if (!grant || !grant.active) {
        failGovernance('POLICY', 'INACTIVE_OR_ABSENT_GRANT', 'Grant is missing or inactive');
      }
      const merchant = state.settings.merchants.find((m) => m.id === action.merchant);
      if (!merchant) {
        failGovernance('POLICY', 'UNKNOWN_MERCHANT', 'Merchant is not in vault allowlist');
      }
      const matchAsset = (r: { asset: { policy: string; name: string } }) =>
        r.asset.policy === action.asset.policy && r.asset.name === action.asset.name;
      const vRule = state.settings.vaultRules.find(matchAsset);
      const mRule = merchant.rules.find(matchAsset);
      const gRule = grant.rules.find(matchAsset);
      if (!vRule || !mRule || !gRule) {
        failGovernance('POLICY', 'MISSING_ASSET_RULE', 'No rule configured for asset across vault/merchant/grant');
      }
      const q = BigInt(action.q);
      const fee = (q * BigInt(state.settings.fee.bps)) / 10000n;
      const debit = q + fee;
      const needsApproval = [vRule.approvalAbove, mRule.approvalAbove, gRule.approvalAbove].some(
        (th) => th !== null && debit > BigInt(th),
      );
      if (needsApproval) {
        return {
          quorumKind: 'approvalOwners',
          threshold: state.settings.approvalOwners.threshold,
          eligibleKeys: [...state.settings.approvalOwners.keys],
        };
      }
      const delegateKeys = grant.sessionKey && grant.sessionKey !== grant.key
        ? [grant.key, grant.sessionKey].sort(compareHexBytes)
        : [grant.key];
      return {
        quorumKind: 'delegate',
        threshold: String(delegateKeys.length),
        eligibleKeys: delegateKeys,
      };
    }
    default:
      return {
        quorumKind: 'owners',
        threshold: state.owners.threshold,
        eligibleKeys: [...state.owners.keys],
      };
  }
}

function bumpVersion(state: State): string {
  const nextVersion = BigInt(state.version) + 1n;
  if (nextVersion > MAX_UINT) {
    failGovernance('POLICY', 'UINT63_OVERFLOW', 'Version overflow');
  }
  return String(nextVersion);
}

/**
 * Pay and Configure follow the v2/policy evaluator, the same rules the
 * validators enforce: counters, lifetime totals, windows, hours, and what a
 * Configure may not drop.
 */
function applyVaultPolicy(
  account: string | undefined,
  state: State,
  action: Action,
  env: GovernanceEnvelope,
  lowerMs: bigint,
  upperMs: bigint,
): State {
  if (account === undefined) {
    failGovernance('INVALID', 'ACCOUNT_REQUIRED', `${env.action.name} needs the vault account to key its counters`);
  }
  try {
    return evaluateState(state, action, String(lowerMs), String(upperMs), account);
  } catch (err) {
    if (err instanceof PolicyError) {
      failGovernance(err.code, err.reason, err.message);
    }
    throw err;
  }
}

export function deriveNextStateForAction(params: {
  readonly account?: string;
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly envelope: GovernanceEnvelope;
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly cosigners?: readonly string[];
}): State | null {
  const genesis = assertHex64(params.genesis, 'genesis');
  const ref = assertOutRef(params.ref, 'ref');
  let state: State;
  try {
    state = parseState(params.state);
  } catch {
    failGovernance('INVALID', 'INVALID_STATE', 'State fails shared/v2 schema');
  }
  if (!isWellFormedState(state)) {
    failGovernance('INVALID', 'MALFORMED_STATE', 'State fails canonical ordering or bounds');
  }
  const env = parseGovernanceEnvelope(params.envelope);
  if (env.ref !== ref) {
    failGovernance('CONFLICT', 'REF_MISMATCH', 'GovernanceEnvelope.ref does not match target UTxO ref');
  }
  if (env.version !== state.version) {
    failGovernance(
      'CONFLICT',
      'STALE_PROPOSAL_VERSION',
      `Proposal version ${env.version} is stale against vault version ${state.version}`,
    );
  }
  if (env.nonce !== state.nonce) {
    failGovernance(
      'CONFLICT',
      'STALE_PROPOSAL_NONCE',
      `Proposal nonce ${env.nonce} is stale against vault nonce ${state.nonce}`,
    );
  }

  const lowerMs = BigInt(assertAmount(params.validityLowerMs, 'validityLowerMs'));
  const upperMs = BigInt(assertAmount(params.validityUpperMs, 'validityUpperMs'));
  const expiryMs = BigInt(env.expiry);
  if (lowerMs >= upperMs) {
    failGovernance('INVALID', 'INVALID_VALIDITY_RANGE', 'validityLowerMs must be strictly less than validityUpperMs');
  }
  if (upperMs > expiryMs) {
    failGovernance('POLICY', 'PROPOSAL_EXPIRED', 'Transaction validity upper bound exceeds proposal expiry');
  }

  const expectedDigest = computeProposalDigest({
    genesis,
    ref: env.ref,
    version: env.version,
    nonce: env.nonce,
    action: env.action,
    expiry: env.expiry,
  });
  if (env.digest !== expectedDigest) {
    failGovernance('INVALID', 'DIGEST_MISMATCH', 'GovernanceEnvelope.digest does not match canonical proposal digest');
  }

  const nextNonceBig = BigInt(state.nonce) + 1n;
  if (nextNonceBig > MAX_UINT) {
    failGovernance('POLICY', 'UINT63_OVERFLOW', 'Nonce overflow');
  }
  const nextNonce = String(nextNonceBig);
  const cosigners = params.cosigners ?? [];
  const act = env.action;

  if (state.pending !== null && act.name !== 'Cancel' && act.name !== 'Finish') {
    failGovernance('POLICY', 'VAULT_FROZEN_IN_RECOVERY', `Action ${act.name} is blocked while recovery is pending`);
  }

  switch (act.name) {
    case 'Create':
      failGovernance('POLICY', 'CREATE_NOT_SPENDABLE', 'Create cannot run during spend');

    case 'Fund': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      const isAda = act.asset.policy === '' && act.asset.name === '';
      const resInc = BigInt(env.reserveIncrease);
      if (!isAda && resInc !== 0n) {
        failGovernance('POLICY', 'NON_ADA_RESERVE_INCREASE', 'Reserve increase is ADA-only');
      }
      const nextReserve = BigInt(state.reserve) + resInc;
      if (nextReserve > MAX_UINT) {
        failGovernance('POLICY', 'UINT63_OVERFLOW', 'Reserve exceeds uint63');
      }
      const nextBalances = creditPrincipal(state.balances, act.asset, BigInt(act.q));
      return parseState({
        ...state,
        nonce: nextNonce,
        reserve: String(nextReserve),
        balances: nextBalances,
      });
    }

    case 'Configure': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      if (!isWellFormedSettings(act.settings)) {
        failGovernance('INVALID', 'MALFORMED_SETTINGS', 'Configure.settings fails canonical ordering or bounds');
      }
      if (!isWellFormedGrants(act.grants)) {
        failGovernance('INVALID', 'MALFORMED_GRANTS', 'Configure.grants fails canonical ordering or bounds');
      }
      if (act.settings.fee.bps !== state.settings.fee.bps) {
        failGovernance('POLICY', 'FEE_BPS_IMMUTABLE', 'Configure cannot alter immutable fee.bps');
      }
      return applyVaultPolicy(params.account, state, act, env, lowerMs, upperMs);
    }

    case 'Pay': {
      if (state.paused) {
        failGovernance('POLICY', 'VAULT_PAUSED', 'Vault is paused');
      }
      const grant = state.grants.find((g) => g.id === act.grant);
      if (!grant || !grant.active) {
        failGovernance('POLICY', 'INACTIVE_OR_ABSENT_GRANT', 'Grant is missing or inactive');
      }
      if (lowerMs < BigInt(grant.start) || upperMs > BigInt(grant.end) || upperMs - lowerMs > 120_000n) {
        failGovernance('POLICY', 'OUTSIDE_GRANT_WINDOW', 'Validity interval is outside grant window or exceeds 120s');
      }
      const merchant = state.settings.merchants.find((m) => m.id === act.merchant);
      if (!merchant) {
        failGovernance('POLICY', 'UNKNOWN_MERCHANT', 'Merchant is not allowlisted');
      }
      const matchAsset = (r: { asset: { policy: string; name: string } }) =>
        r.asset.policy === act.asset.policy && r.asset.name === act.asset.name;
      const vRule = state.settings.vaultRules.find(matchAsset);
      const mRule = merchant.rules.find(matchAsset);
      const gRule = grant.rules.find(matchAsset);
      if (!vRule || !mRule || !gRule) {
        failGovernance('POLICY', 'MISSING_ASSET_RULE', 'Missing rule for payment asset');
      }
      const q = BigInt(act.q);
      const fee = (q * BigInt(state.settings.fee.bps)) / 10000n;
      const debit = q + fee;
      for (const r of [vRule, mRule, gRule]) {
        if (r.single !== null && debit > BigInt(r.single)) {
          failGovernance('POLICY', 'SINGLE_CAP_EXCEEDED', 'Payment debit exceeds single cap');
        }
      }
      const needsDao = [vRule.approvalAbove, mRule.approvalAbove, gRule.approvalAbove].some(
        (th) => th !== null && debit > BigInt(th),
      );
      if (needsDao) {
        verifyDistinctSignerQuorum(state.settings.approvalOwners, env.signers, 'approvalOwners');
      } else {
        const expectedDelegate = grant.sessionKey && grant.sessionKey !== grant.key
          ? [grant.key, grant.sessionKey].sort(compareHexBytes)
          : [grant.key];
        if (
          env.signers.length !== expectedDelegate.length ||
          env.signers.some((s, i) => s !== expectedDelegate[i])
        ) {
          failGovernance('AUTH', 'DELEGATE_SIGNER_MISMATCH', 'Delegate signer set does not match grant');
        }
      }
      return applyVaultPolicy(params.account, state, act, env, lowerMs, upperMs);
    }

    case 'Withdraw': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      const nextBalances = debitPrincipalAndAccrue(state.balances, act.asset, BigInt(act.q), 0n);
      return parseState({
        ...state,
        nonce: nextNonce,
        balances: nextBalances,
      });
    }

    case 'Sweep': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      const idx = findBalanceIndex(state.balances, act.asset);
      if (idx < 0) {
        failGovernance('POLICY', 'MISSING_ASSET_BALANCE', 'Asset balance not found');
      }
      const accrued = BigInt(state.balances[idx].accrued);
      if (accrued <= 0n) {
        failGovernance('POLICY', 'NOTHING_TO_SWEEP', 'No accrued fee balance to sweep');
      }
      const thEntry = state.settings.fee.thresholdByAsset.find(
        (t) => t.asset.policy === act.asset.policy && t.asset.name === act.asset.name,
      );
      if (thEntry && accrued < BigInt(thEntry.threshold)) {
        failGovernance('POLICY', 'BELOW_SWEEP_THRESHOLD', 'Accrued fee below sweep threshold');
      }
      const nextBalances = state.balances.map((b, i) => (i === idx ? { ...b, accrued: '0' } : b));
      return parseState({
        ...state,
        nonce: nextNonce,
        balances: nextBalances,
      });
    }

    case 'Close': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      return null;
    }

    case 'Rotate': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      if (!isWellFormedOwners(act.owners)) {
        failGovernance('INVALID', 'MALFORMED_NEW_OWNERS', 'Rotate.owners must be well-formed');
      }
      if (act.recovery !== null && !isWellFormedRecovery(act.recovery)) {
        failGovernance('INVALID', 'MALFORMED_RECOVERY', 'Rotate.recovery must be well-formed');
      }
      verifyDistinctSignerQuorum(act.owners, cosigners.length > 0 ? cosigners : act.owners.keys, 'incomingOwners');
      const recoveryChanged = canonicalJson(act.recovery) !== canonicalJson(state.recovery);
      if (recoveryChanged && state.recovery !== null) {
        verifyDistinctSignerQuorum(
          state.recovery.owners,
          cosigners,
          'existingRecoveryOwners',
        );
      }
      return parseState({
        ...state,
        version: bumpVersion(state),
        nonce: nextNonce,
        owners: act.owners,
        recovery: act.recovery,
      });
    }

    case 'Start': {
      if (!state.recovery) {
        failGovernance('POLICY', 'NO_RECOVERY_CONFIGURED', 'Vault has no recovery committee');
      }
      if (!isWellFormedOwners(act.newOwners)) {
        failGovernance('INVALID', 'MALFORMED_NEW_OWNERS', 'Start.newOwners must be well-formed');
      }
      verifyDistinctSignerQuorum(state.recovery.owners, env.signers, 'recoveryOwners');
      verifyDistinctSignerQuorum(
        act.newOwners,
        cosigners.length > 0 ? cosigners : act.newOwners.keys,
        'incomingOwners',
      );
      return parseState({
        ...state,
        version: bumpVersion(state),
        nonce: nextNonce,
        paused: true,
        pending: {
          newOwners: act.newOwners,
          startMs: String(upperMs),
        },
      });
    }

    case 'Cancel': {
      if (state.pending === null) {
        failGovernance('CONFLICT', 'NO_PENDING_RECOVERY', 'No pending recovery to cancel');
      }
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      return parseState({
        ...state,
        version: bumpVersion(state),
        nonce: nextNonce,
        paused: false,
        pending: null,
      });
    }

    case 'Finish': {
      if (state.pending === null || state.recovery === null) {
        failGovernance('CONFLICT', 'NO_PENDING_RECOVERY', 'No active pending recovery to finish');
      }
      const readyAt = BigInt(state.pending.startMs) + BigInt(state.recovery.delayMs);
      if (lowerMs < readyAt) {
        failGovernance(
          'POLICY',
          'TIMELOCK_NOT_ELAPSED',
          `Recovery timelock ready at ${readyAt}ms; validity lower ${lowerMs}ms is early`,
        );
      }
      verifyDistinctSignerQuorum(state.recovery.owners, env.signers, 'recoveryOwners');
      verifyDistinctSignerQuorum(
        state.pending.newOwners,
        cosigners.length > 0 ? cosigners : state.pending.newOwners.keys,
        'incomingOwners',
      );
      return parseState({
        ...state,
        version: bumpVersion(state),
        nonce: nextNonce,
        owners: state.pending.newOwners,
        paused: false,
        grants: state.grants.map((g) => ({ ...g, active: false })),
        pending: null,
      });
    }

    case 'Allocate': {
      verifyDistinctSignerQuorum(state.owners, env.signers, 'owners');
      const nextBalances = debitPrincipalAndAccrue(state.balances, act.asset, BigInt(act.q), 0n);
      return parseState({
        ...state,
        nonce: nextNonce,
        balances: nextBalances,
      });
    }
  }
}

export class GovernanceCoordinator {
  readonly scope: Scope;
  readonly genesis: string;
  private ref: string;
  private currentState: State;
  private closed = false;
  private readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
  private readonly proposals = new Map<string, GovernanceProposal>();

  constructor(config: GovernanceCoordinatorConfig) {
    let validScope: Scope;
    try {
      validScope = parseScope(config.scope);
    } catch {
      failGovernance('INVALID', 'INVALID_SCOPE', 'Invalid V2 Scope');
    }
    this.scope = validScope;
    this.genesis = config.genesis !== undefined
      ? assertHex64(config.genesis, 'genesis')
      : validScope.network;
    this.ref = assertOutRef(config.ref, 'ref');
    let checkedState: State;
    try {
      checkedState = parseState(config.initialState);
    } catch {
      failGovernance('INVALID', 'INVALID_STATE', 'initialState fails shared/v2 schema');
    }
    if (!isWellFormedState(checkedState)) {
      failGovernance('INVALID', 'MALFORMED_STATE', 'initialState fails canonical ordering or bounds');
    }
    this.currentState = checkedState;
    this.cardanoWitnessVerifier = config.cardanoWitnessVerifier;
  }

  getState(): State {
    return this.currentState;
  }

  getRef(): string {
    return this.ref;
  }

  isClosed(): boolean {
    return this.closed;
  }

  getProposal(digest: string): GovernanceProposal {
    const d = assertHex64(digest, 'digest');
    const prop = this.proposals.get(d);
    if (!prop) {
      failGovernance('ABSENT', 'PROPOSAL_NOT_FOUND', `Proposal ${d} not found`);
    }
    return prop;
  }

  listProposals(nowMs?: string): GovernanceProposal[] {
    if (nowMs !== undefined) {
      this.reconcileExpiry(nowMs);
    }
    return Array.from(this.proposals.values()).sort((a, b) => (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0));
  }

  reconcileExpiry(nowMsInput: string): string[] {
    const nowMs = BigInt(assertAmount(nowMsInput, 'nowMs'));
    const expired: string[] = [];
    for (const [digest, prop] of this.proposals.entries()) {
      if ((prop.status === 'open' || prop.status === 'approved') && BigInt(prop.expiry) <= nowMs) {
        this.proposals.set(digest, { ...prop, status: 'expired' });
        expired.push(digest);
      }
    }
    return expired;
  }

  createProposal(input: CreateGovernanceProposalInput): GovernanceProposal {
    if (this.closed) {
      failGovernance('CONFLICT', 'VAULT_CLOSED', 'Vault has been closed');
    }
    assertNoSecretFields(input);
    const body = assertPlainObject(
      input,
      ['ref', 'version', 'nonce', 'reserveIncrease', 'expiry', 'action', 'nowMs'],
      ['ref', 'version', 'nonce', 'expiry', 'action', 'nowMs'],
      'CreateGovernanceProposalInput',
    );
    const ref = assertOutRef(body.ref, 'ref');
    const version = assertAmount(body.version, 'version');
    const nonce = assertAmount(body.nonce, 'nonce');
    const reserveIncrease = body.reserveIncrease !== undefined
      ? assertAmount(body.reserveIncrease, 'reserveIncrease')
      : '0';
    const expiry = assertAmount(body.expiry, 'expiry');
    const nowMs = assertAmount(body.nowMs, 'nowMs');
    let checkedAction: Action;
    try {
      checkedAction = parseAction(body.action);
    } catch {
      failGovernance('INVALID', 'INVALID_ACTION', 'Proposal action fails shared/v2 schema');
    }

    if (BigInt(expiry) <= BigInt(nowMs)) {
      failGovernance('INVALID', 'EXPIRY_NOT_FUTURE', 'Proposal expiry must exceed current timestamp');
    }
    if (ref !== this.ref) {
      failGovernance('CONFLICT', 'REF_MISMATCH', 'Proposal ref must match active vault UTxO ref');
    }
    if (version !== this.currentState.version || nonce !== this.currentState.nonce) {
      failGovernance('CONFLICT', 'STALE_PROPOSAL_VERSION', 'Proposal version/nonce does not match current vault state');
    }
    if (checkedAction.name !== 'Fund' && reserveIncrease !== '0') {
      failGovernance('INVALID', 'NON_ZERO_RESERVE_INCREASE', 'Only Fund may include reserveIncrease');
    }
    if (
      this.currentState.pending !== null &&
      checkedAction.name !== 'Cancel' &&
      checkedAction.name !== 'Finish'
    ) {
      failGovernance('POLICY', 'VAULT_FROZEN_IN_RECOVERY', 'Vault is frozen during pending recovery');
    }
    if (checkedAction.name === 'Configure') {
      if (!isWellFormedSettings(checkedAction.settings) || !isWellFormedGrants(checkedAction.grants)) {
        failGovernance('INVALID', 'MALFORMED_CONFIGURE', 'Configure settings or grants failed canonical validation');
      }
      if (checkedAction.settings.fee.bps !== this.currentState.settings.fee.bps) {
        failGovernance('POLICY', 'FEE_BPS_IMMUTABLE', 'Configure cannot alter fee.bps');
      }
    }
    if (checkedAction.name === 'Rotate') {
      if (!isWellFormedOwners(checkedAction.owners)) {
        failGovernance('INVALID', 'MALFORMED_OWNERS', 'Rotate.owners must be well-formed');
      }
      if (checkedAction.recovery !== null && !isWellFormedRecovery(checkedAction.recovery)) {
        failGovernance('INVALID', 'MALFORMED_RECOVERY', 'Rotate.recovery must be well-formed');
      }
    }
    if (checkedAction.name === 'Start' && !isWellFormedOwners(checkedAction.newOwners)) {
      failGovernance('INVALID', 'MALFORMED_OWNERS', 'Start.newOwners must be well-formed');
    }

    const quorum = resolveActionQuorum(this.currentState, checkedAction);
    const digest = computeProposalDigest({
      genesis: this.genesis,
      ref,
      version,
      nonce,
      action: checkedAction,
      expiry,
    });

    if (this.proposals.has(digest)) {
      failGovernance('CONFLICT', 'DUPLICATE_PROPOSAL', `Proposal ${digest} already exists`);
    }

    const orgCanonicalText = canonicalJson({
      account: this.scope.account,
      action: checkedAction,
      expiry,
      network: this.scope.network,
      nonce,
      org: this.scope.org,
      ref,
      version,
    });
    const orgDigest = sha256Hex(orgCanonicalText);
    const unsignedBodyHex = Buffer.from(orgCanonicalText, 'utf8').toString('hex');

    const record: GovernanceProposal = {
      digest,
      orgDigest,
      unsignedBodyHex,
      org: this.scope.org,
      network: this.scope.network,
      account: this.scope.account,
      genesis: this.genesis,
      ref,
      version,
      nonce,
      reserveIncrease,
      expiry,
      action: checkedAction,
      quorumKind: quorum.quorumKind,
      requiredThreshold: quorum.threshold,
      eligibleKeys: quorum.eligibleKeys,
      status: 'open',
      votes: [],
      createdAtMs: nowMs,
      executedAtMs: null,
      executedTx: null,
    };
    this.proposals.set(digest, record);
    return record;
  }

  async castVote(input: CastGovernanceVoteInput): Promise<{
    readonly digest: string;
    readonly key: string;
    readonly votes: string;
    readonly threshold: string;
    readonly status: 'open' | 'approved';
  }> {
    assertNoSecretFields(input);
    const body = assertPlainObject(
      input,
      ['digest', 'key', 'witness', 'nowMs'],
      ['digest', 'key', 'witness', 'nowMs'],
      'CastGovernanceVoteInput',
    );
    const digest = assertHex64(body.digest, 'digest');
    const key = assertHex56(body.key, 'key');
    const nowMs = assertAmount(body.nowMs, 'nowMs');
    const prop = this.getProposal(digest);

    if (prop.status === 'open' && BigInt(prop.expiry) <= BigInt(nowMs)) {
      this.proposals.set(digest, { ...prop, status: 'expired' });
      failGovernance('CONFLICT', 'PROPOSAL_EXPIRED', 'Proposal has expired');
    }
    if (
      prop.status === 'open' &&
      (prop.version !== this.currentState.version || prop.nonce !== this.currentState.nonce || prop.ref !== this.ref)
    ) {
      this.proposals.set(digest, { ...prop, status: 'invalidated' });
      failGovernance('CONFLICT', 'STALE_PROPOSAL_VERSION', 'Proposal invalidated by state rotation or version update');
    }
    if (prop.status !== 'open') {
      failGovernance('CONFLICT', 'PROPOSAL_NOT_OPEN', `Cannot vote on proposal in status ${prop.status}`);
    }
    if (!prop.eligibleKeys.includes(key)) {
      failGovernance('SCOPE', 'UNAUTHORIZED_VOTER', 'Voter key is not in eligible quorum keys');
    }
    if (prop.votes.some((v) => v.key === key)) {
      failGovernance('CONFLICT', 'DUPLICATE_VOTE', `Duplicate vote from key ${key} rejected`);
    }

    const verifiedWitness = await verifyProposalWitness(
      digest,
      key,
      body.witness,
      this.cardanoWitnessVerifier,
    );

    const nextVotes: RecordedVote[] = [
      ...prop.votes,
      { key, witness: verifiedWitness, votedAtMs: nowMs },
    ].sort((a, b) => compareHexBytes(a.key, b.key));
    const voteCount = BigInt(nextVotes.length);
    const threshold = BigInt(prop.requiredThreshold);
    const nextStatus: 'open' | 'approved' = voteCount >= threshold ? 'approved' : 'open';

    this.proposals.set(digest, {
      ...prop,
      votes: nextVotes,
      status: nextStatus,
    });

    return {
      digest,
      key,
      votes: String(voteCount),
      threshold: prop.requiredThreshold,
      status: nextStatus,
    };
  }

  async cancelProposal(digestInput: string, actorKeyInput: string): Promise<GovernanceProposal> {
    const digest = assertHex64(digestInput, 'digest');
    const actorKey = assertHex56(actorKeyInput, 'actorKey');
    const prop = this.getProposal(digest);
    if (!this.currentState.owners.keys.includes(actorKey)) {
      failGovernance('SCOPE', 'UNAUTHORIZED_CANCELLER', 'Only current vault owner keys may cancel proposals');
    }
    if (prop.status !== 'open' && prop.status !== 'approved') {
      failGovernance('CONFLICT', 'CANNOT_CANCEL_STATUS', `Cannot cancel proposal in status ${prop.status}`);
    }
    const cancelled: GovernanceProposal = { ...prop, status: 'cancelled' };
    this.proposals.set(digest, cancelled);
    return cancelled;
  }

  buildExecutionBundle(input: ExecuteGovernanceProposalInput): ExecutedProposalBundle {
    if (this.closed) {
      failGovernance('CONFLICT', 'VAULT_CLOSED', 'Vault has been closed');
    }
    const body = assertPlainObject(
      input,
      ['digest', 'validityLowerMs', 'validityUpperMs', 'cosigners'],
      ['digest', 'validityLowerMs', 'validityUpperMs'],
      'ExecuteGovernanceProposalInput',
    );
    const digest = assertHex64(body.digest, 'digest');
    const validityLowerMs = assertAmount(body.validityLowerMs, 'validityLowerMs');
    const validityUpperMs = assertAmount(body.validityUpperMs, 'validityUpperMs');
    const cosigners = body.cosigners !== undefined
      ? (Array.isArray(body.cosigners) ? body.cosigners.map((k) => assertHex56(k, 'cosigner')) : failGovernance('INVALID', 'INVALID_COSIGNERS', 'cosigners must be array'))
      : undefined;

    const prop = this.getProposal(digest);
    if ((prop.status === 'open' || prop.status === 'approved') && BigInt(prop.expiry) < BigInt(validityUpperMs)) {
      this.proposals.set(digest, { ...prop, status: 'expired' });
      failGovernance('POLICY', 'PROPOSAL_EXPIRED', 'Proposal expired before transaction validity upper bound');
    }
    if (prop.version !== this.currentState.version || prop.nonce !== this.currentState.nonce || prop.ref !== this.ref) {
      if (prop.status === 'open' || prop.status === 'approved') {
        this.proposals.set(digest, { ...prop, status: 'invalidated' });
      }
      failGovernance('CONFLICT', 'STALE_PROPOSAL_VERSION', 'Proposal is stale against current vault version or nonce');
    }
    if (prop.status !== 'approved') {
      failGovernance('CONFLICT', 'PROPOSAL_NOT_APPROVED', `Proposal status ${prop.status} is not approved`);
    }

    const signers = sortUniqueKeys(prop.votes.map((v) => v.key));
    if (BigInt(signers.length) < BigInt(prop.requiredThreshold)) {
      failGovernance('AUTH', 'BELOW_THRESHOLD', 'Collected distinct votes below threshold');
    }

    const envelope = parseGovernanceEnvelope({
      ref: prop.ref,
      version: prop.version,
      nonce: prop.nonce,
      reserveIncrease: prop.reserveIncrease,
      expiry: prop.expiry,
      digest: prop.digest,
      signers,
      action: prop.action,
    });
    const spendEnvelope: SpendEnvelope = {
      ref: prop.ref,
      version: prop.version,
      nonce: prop.nonce,
      reserveIncrease: prop.reserveIncrease,
      action: prop.action,
    };

    const nextState = deriveNextStateForAction({
      account: this.scope.account,
      genesis: this.genesis,
      ref: this.ref,
      state: this.currentState,
      envelope,
      validityLowerMs,
      validityUpperMs,
      cosigners,
    });

    return {
      proposal: prop,
      envelope,
      spendEnvelope,
      envelopeCborHex: encodeGovernanceEnvelope(envelope),
      spendEnvelopeCborHex: encodeSpendEnvelope(spendEnvelope),
      nextState,
      nextStateCborHex: nextState ? encodeState(nextState) : null,
      nextStateHash: nextState ? stateDatumHash(nextState) : null,
    };
  }

  commitExecutedProposal(params: {
    readonly digest: string;
    readonly nextRef: string | null;
    readonly nextState: State | null;
    readonly txHash: string;
    readonly nowMs: string;
  }): { readonly proposal: GovernanceProposal; readonly invalidatedDigests: readonly string[] } {
    const digest = assertHex64(params.digest, 'digest');
    const txHash = assertHex64(params.txHash, 'txHash');
    const nowMs = assertAmount(params.nowMs, 'nowMs');
    const prop = this.getProposal(digest);
    if (prop.status !== 'approved') {
      failGovernance('CONFLICT', 'PROPOSAL_NOT_APPROVED', `Cannot commit proposal in status ${prop.status}`);
    }

    const executed: GovernanceProposal = {
      ...prop,
      status: 'executed',
      executedAtMs: nowMs,
      executedTx: txHash,
    };
    this.proposals.set(digest, executed);

    if (params.nextState === null) {
      this.closed = true;
    } else {
      if (!params.nextRef) {
        failGovernance('INVALID', 'MISSING_NEXT_REF', 'Continuing vault transition requires nextRef');
      }
      this.ref = assertOutRef(params.nextRef, 'nextRef');
      this.currentState = parseState(params.nextState);
    }

    const invalidatedDigests = this.invalidateStaleProposals(digest);
    return { proposal: executed, invalidatedDigests };
  }

  syncConfirmedState(nextRef: string, nextState: State): { readonly invalidatedDigests: readonly string[] } {
    this.ref = assertOutRef(nextRef, 'nextRef');
    const checked = parseState(nextState);
    if (!isWellFormedState(checked)) {
      failGovernance('INVALID', 'MALFORMED_STATE', 'Synced state fails structural invariants');
    }
    this.currentState = checked;
    return { invalidatedDigests: this.invalidateStaleProposals() };
  }

  private invalidateStaleProposals(excludeDigest?: string): string[] {
    const invalidated: string[] = [];
    for (const [digest, p] of this.proposals.entries()) {
      if (digest === excludeDigest) continue;
      if (p.status !== 'open' && p.status !== 'approved') continue;
      if (
        this.closed ||
        p.version !== this.currentState.version ||
        p.nonce !== this.currentState.nonce ||
        p.ref !== this.ref
      ) {
        this.proposals.set(digest, { ...p, status: 'invalidated' });
        invalidated.push(digest);
      }
    }
    return invalidated.sort();
  }
}

export function createGovernanceCoordinator(config: GovernanceCoordinatorConfig): GovernanceCoordinator {
  return new GovernanceCoordinator(config);
}

/**
 * Thin M09 org-treasury bridge exported for M12B integration with off-chain/org/src/treasury.
 */
export function createM09TreasuryBridge(params: {
  readonly scope: Scope;
  readonly genesis?: string;
  readonly adapter: GovernanceTreasuryAdapter;
  readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
}) {
  const validScope = parseScope(params.scope);
  const genesis = params.genesis ? assertHex64(params.genesis, 'genesis') : validScope.network;
  const tenantRef = { org: validScope.org, network: validScope.network, account: validScope.account };

  return {
    async openProposal(input: Omit<CreateGovernanceProposalInput, 'ref' | 'version' | 'nonce'>): Promise<GovernanceProposal> {
      const ctx = await params.adapter.loadVaultGovernanceContext(tenantRef);
      const coord = new GovernanceCoordinator({
        scope: validScope,
        genesis,
        ref: ctx.ref,
        initialState: ctx.state,
        cardanoWitnessVerifier: params.cardanoWitnessVerifier,
      });
      const prop = coord.createProposal({
        ...input,
        ref: ctx.ref,
        version: ctx.state.version,
        nonce: ctx.state.nonce,
      });
      await params.adapter.persistProposal(prop);
      return prop;
    },

    async castVote(paramsVote: {
      readonly proposal: GovernanceProposal;
      readonly key: string;
      readonly witness: unknown;
      readonly nowMs: string;
    }): Promise<{
      readonly proposal: GovernanceProposal;
      readonly result: {
        readonly digest: string;
        readonly key: string;
        readonly votes: string;
        readonly threshold: string;
        readonly status: 'open' | 'approved';
      };
    }> {
      const ctx = await params.adapter.loadVaultGovernanceContext(tenantRef);
      const coord = new GovernanceCoordinator({
        scope: validScope,
        genesis,
        ref: ctx.ref,
        initialState: ctx.state,
        cardanoWitnessVerifier: params.cardanoWitnessVerifier,
      });
      const rebuilt = coord.createProposal({
        ref: paramsVote.proposal.ref,
        version: paramsVote.proposal.version,
        nonce: paramsVote.proposal.nonce,
        reserveIncrease: paramsVote.proposal.reserveIncrease,
        expiry: paramsVote.proposal.expiry,
        action: paramsVote.proposal.action,
        nowMs: paramsVote.proposal.createdAtMs,
      });
      if (rebuilt.digest !== paramsVote.proposal.digest) {
        failGovernance('CONFLICT', 'PROPOSAL_DIGEST_MISMATCH', 'Stored proposal digest mismatch');
      }
      for (const existing of paramsVote.proposal.votes) {
        await coord.castVote({
          digest: rebuilt.digest,
          key: existing.key,
          witness: existing.witness,
          nowMs: existing.votedAtMs,
        });
      }
      const result = await coord.castVote({
        digest: rebuilt.digest,
        key: paramsVote.key,
        witness: paramsVote.witness,
        nowMs: paramsVote.nowMs,
      });
      const updated = coord.getProposal(rebuilt.digest);
      const latestVote = updated.votes.find((v) => v.key === result.key);
      if (!latestVote) {
        failGovernance('INVALID', 'VOTE_NOT_RECORDED', 'Verified vote missing from coordinator state');
      }
      await params.adapter.persistVote(tenantRef, rebuilt.digest, result.key, latestVote.witness, result.status);
      return { proposal: updated, result };
    },

    async cancelProposal(paramsCancel: {
      readonly proposal: GovernanceProposal;
      readonly actorKey: string;
    }): Promise<GovernanceProposal> {
      const ctx = await params.adapter.loadVaultGovernanceContext(tenantRef);
      const coord = new GovernanceCoordinator({
        scope: validScope,
        genesis,
        ref: ctx.ref,
        initialState: ctx.state,
        cardanoWitnessVerifier: params.cardanoWitnessVerifier,
      });
      const rebuilt = coord.createProposal({
        ref: paramsCancel.proposal.ref,
        version: paramsCancel.proposal.version,
        nonce: paramsCancel.proposal.nonce,
        reserveIncrease: paramsCancel.proposal.reserveIncrease,
        expiry: paramsCancel.proposal.expiry,
        action: paramsCancel.proposal.action,
        nowMs: paramsCancel.proposal.createdAtMs,
      });
      if (rebuilt.digest !== paramsCancel.proposal.digest) {
        failGovernance('CONFLICT', 'PROPOSAL_DIGEST_MISMATCH', 'Stored proposal digest mismatch');
      }
      for (const existing of paramsCancel.proposal.votes) {
        await coord.castVote({
          digest: rebuilt.digest,
          key: existing.key,
          witness: existing.witness,
          nowMs: existing.votedAtMs,
        });
      }
      const cancelled = await coord.cancelProposal(rebuilt.digest, paramsCancel.actorKey);
      if (params.adapter.persistCancel) {
        await params.adapter.persistCancel(tenantRef, rebuilt.digest, paramsCancel.actorKey);
      }
      return cancelled;
    },

    async executePreparedProposal(paramsExec: {
      readonly proposal: GovernanceProposal;
      readonly validityLowerMs: string;
      readonly validityUpperMs: string;
      readonly cosigners?: readonly string[];
      readonly txHash: string;
      readonly nextRef: string | null;
      readonly nowMs: string;
    }): Promise<{ readonly bundle: ExecutedProposalBundle; readonly invalidatedDigests: readonly string[] }> {
      const ctx = await params.adapter.loadVaultGovernanceContext(tenantRef);
      const coord = new GovernanceCoordinator({
        scope: validScope,
        genesis,
        ref: ctx.ref,
        initialState: ctx.state,
        cardanoWitnessVerifier: params.cardanoWitnessVerifier,
      });
      const rebuilt = coord.createProposal({
        ref: paramsExec.proposal.ref,
        version: paramsExec.proposal.version,
        nonce: paramsExec.proposal.nonce,
        reserveIncrease: paramsExec.proposal.reserveIncrease,
        expiry: paramsExec.proposal.expiry,
        action: paramsExec.proposal.action,
        nowMs: paramsExec.proposal.createdAtMs,
      });
      if (rebuilt.digest !== paramsExec.proposal.digest) {
        failGovernance('CONFLICT', 'PROPOSAL_DIGEST_MISMATCH', 'Stored proposal digest mismatch');
      }
      for (const vote of paramsExec.proposal.votes) {
        await coord.castVote({
          digest: rebuilt.digest,
          key: vote.key,
          witness: vote.witness,
          nowMs: vote.votedAtMs,
        });
      }
      const bundle = coord.buildExecutionBundle({
        digest: rebuilt.digest,
        validityLowerMs: paramsExec.validityLowerMs,
        validityUpperMs: paramsExec.validityUpperMs,
        cosigners: paramsExec.cosigners,
      });
      const committed = coord.commitExecutedProposal({
        digest: rebuilt.digest,
        nextRef: paramsExec.nextRef,
        nextState: bundle.nextState,
        txHash: paramsExec.txHash,
        nowMs: paramsExec.nowMs,
      });
      await params.adapter.persistExecutedState({
        ...tenantRef,
        digest: rebuilt.digest,
        txHash: assertHex64(paramsExec.txHash, 'txHash'),
        nextState: bundle.nextState,
        invalidatedDigests: committed.invalidatedDigests,
      });
      return { bundle, invalidatedDigests: committed.invalidatedDigests };
    },
  };
}

export type LiveM09TreasuryAdapterOptions = {
  readonly db: DbAdapter;
  readonly actorUserId: string;
  readonly engine?: Pick<Engine, 'read' | 'submit' | 'observe'>;
  readonly treasury?: Pick<TreasuryService, 'reconcileTreasury' | 'syncProjectedOperation'>;
  readonly clock?: () => bigint;
  readonly scopePrincipal?: string;
  readonly resolvePoint?: () => { readonly slot: string; readonly block: string };
  readonly reconcileOnExecute?: boolean;
};

function encodeWitnessSetForOrg(witness: NormalizedVoteWitness): string {
  if (witness.scheme === 'cardano-tx-witness') {
    return witness.witnessSetHex;
  }
  return `${witness.publicKeyHex}${witness.signatureHex}`;
}

export function createLiveM09TreasuryAdapter(options: LiveM09TreasuryAdapterOptions): GovernanceTreasuryAdapter {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const actorUserId = assertUuidV4(options.actorUserId, 'actorUserId');
  const scopePrincipal = options.scopePrincipal ? assertUuidV4(options.scopePrincipal, 'scopePrincipal') : actorUserId;

  return {
    async loadVaultGovernanceContext(scopeInput) {
      const tenant: TenantScope = { org: scopeInput.org, network: scopeInput.network };
      const account = assertHex56(scopeInput.account, 'account');
      if (options.engine) {
        const read = await options.engine.read({
          org: tenant.org,
          network: tenant.network,
          account,
          principal: scopePrincipal,
        });
        return { ref: read.ref, state: parseState(read.state) };
      }

      const row = await options.db.withTenantTx(tenant, async (tx) => {
        const pol = await tx.queryOne<{ state: string | State }>(
          `SELECT state FROM policy
           WHERE org_id = $1 AND network = $2 AND account = $3
           ORDER BY version DESC LIMIT 1`,
          [tenant.org, tenant.network, account],
        );
        const refMeta = await tx.queryOne<{ record: string | { readonly ref?: string } }>(
          `SELECT record FROM page_metadata
           WHERE org_id = $1 AND network = $2 AND page = 'governance' AND id = $3`,
          [tenant.org, tenant.network, `${account}:vault-ref`],
        );
        return { pol, refMeta };
      });
      if (!row.pol) {
        failGovernance('ABSENT', 'VAULT_POLICY_ABSENT', 'No policy state recorded for vault');
      }
      const rawState = typeof row.pol.state === 'string' ? JSON.parse(row.pol.state) : row.pol.state;
      const rawMeta = row.refMeta
        ? (typeof row.refMeta.record === 'string' ? JSON.parse(row.refMeta.record) : row.refMeta.record)
        : null;
      const refValue = rawMeta && typeof rawMeta.ref === 'string' ? rawMeta.ref : null;
      if (!refValue) {
        failGovernance('ABSENT', 'VAULT_REF_ABSENT', 'No vault UTxO ref recorded and no live engine provided');
      }
      return { ref: assertOutRef(refValue, 'ref'), state: parseState(rawState) };
    },

    async persistProposal(proposal) {
      const tenant: TenantScope = { org: proposal.org, network: proposal.network };
      await createOrgProposal(
        options.db,
        tenant,
        actorUserId,
        proposal.account,
        {
          digest: proposal.digest,
          action: proposal.action,
          expiry: proposal.expiry,
          ref: proposal.ref,
          version: proposal.version,
          nonce: proposal.nonce,
          threshold: proposal.requiredThreshold,
          eligibleKeys: proposal.eligibleKeys,
        },
        clock,
      );
    },

    async persistVote(scopeInput, digest, voterKey, witness, _nextStatus) {
      const tenant: TenantScope = { org: scopeInput.org, network: scopeInput.network };
      await castOrgProposalVote(
        options.db,
        tenant,
        actorUserId,
        scopeInput.account,
        digest,
        {
          key: voterKey,
          witness: {
            bodyHash: digest,
            witnessSetHex: encodeWitnessSetForOrg(witness),
          },
        },
        clock,
      );
    },

    async persistCancel(scopeInput, digest, _actorKey) {
      const tenant: TenantScope = { org: scopeInput.org, network: scopeInput.network };
      await cancelOrgProposal(options.db, tenant, actorUserId, scopeInput.account, digest);
    },

    async persistExecutedState(paramsExec) {
      const tenant: TenantScope = { org: paramsExec.org, network: paramsExec.network };
      const account = assertHex56(paramsExec.account, 'account');
      await executeOrgProposal(options.db, tenant, actorUserId, account, paramsExec.digest, clock);

      if (paramsExec.nextState !== null) {
        const point = options.resolvePoint ? options.resolvePoint() : { slot: '0', block: paramsExec.txHash };
        const latestPol = await options.db.withTenantTx(tenant, async (tx) =>
          tx.queryOne<{ version: number | string | bigint }>(
            `SELECT version FROM policy
             WHERE org_id = $1 AND network = $2 AND account = $3
             ORDER BY version DESC LIMIT 1`,
            [tenant.org, tenant.network, account],
          ),
        );
        const nextVer = BigInt(paramsExec.nextState.version);
        if (!latestPol || nextVer > BigInt(latestPol.version)) {
          await recordPolicySnapshot(options.db, tenant, actorUserId, account, {
            version: paramsExec.nextState.version,
            state: paramsExec.nextState,
            point,
          });
        } else {
          await options.db.withTenantTx(tenant, async (tx) => {
            await tx.execute(
              `UPDATE policy SET state = $4, point = $5
               WHERE org_id = $1 AND network = $2 AND account = $3 AND version = $6`,
              [
                tenant.org,
                tenant.network,
                account,
                canonicalJson(paramsExec.nextState),
                canonicalJson(point),
                nextVer,
              ],
            );
            for (const invDigest of paramsExec.invalidatedDigests) {
              await tx.execute(
                `UPDATE proposal SET status = 'invalidated'
                 WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 AND status IN ('open', 'approved')`,
                [tenant.org, tenant.network, account, invDigest],
              );
            }
          });
        }
      }

      if (options.reconcileOnExecute && options.treasury) {
        await options.treasury.reconcileTreasury(tenant, actorUserId, account);
      }
    },
  };
}

export function createLiveM09GovernanceBridge(
  options: LiveM09TreasuryAdapterOptions & {
    readonly scope: Scope;
    readonly genesis?: string;
    readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
  },
) {
  const validScope = parseScope(options.scope);
  const adapter = createLiveM09TreasuryAdapter(options);
  const bridge = createM09TreasuryBridge({
    scope: validScope,
    genesis: options.genesis,
    adapter,
    cardanoWitnessVerifier: options.cardanoWitnessVerifier,
  });
  const tenant: TenantScope = { org: validScope.org, network: validScope.network };
  const actorUserId = assertUuidV4(options.actorUserId, 'actorUserId');

  return {
    ...bridge,
    adapter,
    async rotateVaultOwners(input: {
      readonly expectedVersion: string;
      readonly owners: Owners;
      readonly nextVersion?: string;
    }) {
      return rotateOrgVaultOwners(options.db, tenant, actorUserId, validScope.account, input);
    },
  };
}

export { DEFAULT_RECOVERY_DELAY_MS, assertUuidV4 };
