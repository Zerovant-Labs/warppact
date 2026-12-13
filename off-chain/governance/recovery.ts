import {
  asset as parseAsset,
  envelope as parseSpendEnvelope,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, State } from '@warppact/contracts-v2';
import {
  DEFAULT_RECOVERY_DELAY_MS,
  computeProposalDigest,
  encodeGovernanceEnvelope,
  encodeSpendEnvelope,
  encodeState,
  isWellFormedOwners,
  isWellFormedRecovery,
  isWellFormedState,
  parseGovernanceEnvelope,
  stateDatumHash,
} from './codec.ts';
import type { Asset, GovernanceEnvelope, Owners, Recovery, SpendEnvelope } from './codec.ts';
import {
  assertAddressHex,
  assertAmount,
  assertHex64,
  assertOutRef,
  assertPlainObject,
  assertPositiveAmount,
  canonicalJson,
  failGovernance,
} from './errors.ts';
import { deriveNextStateForAction, verifyDistinctSignerQuorum } from './governance.ts';

export type RecoveryTimelockEvaluation = {
  readonly status: 'none' | 'pending_waiting' | 'ready';
  readonly startMs: string | null;
  readonly delayMs: string | null;
  readonly readyAtMs: string | null;
  readonly remainingMs: string;
  readonly pendingNewOwners: Owners | null;
  readonly recoveryOwners: Owners | null;
};

export type GovernanceTxPayloadPlan = {
  readonly actionName: Action['name'];
  readonly gatewayRequired: false;
  readonly genesis: string;
  readonly consumedRef: string;
  readonly currentVersion: string;
  readonly currentNonce: string;
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
  readonly proposalDigest: string;
  readonly envelope: GovernanceEnvelope;
  readonly spendEnvelope: SpendEnvelope;
  readonly envelopeCborHex: string;
  readonly spendEnvelopeCborHex: string;
  readonly nextState: State | null;
  readonly nextStateCborHex: string | null;
  readonly nextStateHash: string | null;
  readonly readyAtMs: string | null;
  readonly burnMarker: boolean;
};

export type IndependentExitPayout = {
  readonly asset: Asset;
  readonly ownerPrincipalReturned: string;
  readonly accruedFeeSwept: string;
  readonly reserveReturned: string;
  readonly feeDestination: string | null;
};

export type IndependentOwnerExitPlan = GovernanceTxPayloadPlan & {
  readonly firstSortedOwnerKey: string;
  readonly payouts: readonly IndependentExitPayout[];
};

function validateBaseStateAndWindow(params: {
  readonly genesis: unknown;
  readonly ref: unknown;
  readonly state: unknown;
  readonly validityLowerMs: unknown;
  readonly validityUpperMs: unknown;
  readonly expiryMs: unknown;
}): {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly lowerMs: string;
  readonly upperMs: string;
  readonly expiryMs: string;
} {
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
  const lowerMs = assertAmount(params.validityLowerMs, 'validityLowerMs');
  const upperMs = assertAmount(params.validityUpperMs, 'validityUpperMs');
  const expiryMs = assertAmount(params.expiryMs, 'expiryMs');
  if (BigInt(lowerMs) >= BigInt(upperMs)) {
    failGovernance('INVALID', 'INVALID_VALIDITY_RANGE', 'validityLowerMs must be < validityUpperMs');
  }
  if (BigInt(upperMs) > BigInt(expiryMs)) {
    failGovernance('POLICY', 'PROPOSAL_EXPIRED', 'validityUpperMs exceeds expiryMs');
  }
  return { genesis, ref, state, lowerMs, upperMs, expiryMs };
}

function finalizePlan(params: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly lowerMs: string;
  readonly upperMs: string;
  readonly expiryMs: string;
  readonly signers: readonly string[];
  readonly cosigners?: readonly string[];
  readonly action: Action;
  readonly readyAtMs?: string | null;
  readonly burnMarker?: boolean;
}): GovernanceTxPayloadPlan {
  const proposalDigest = computeProposalDigest({
    genesis: params.genesis,
    ref: params.ref,
    version: params.state.version,
    nonce: params.state.nonce,
    action: params.action,
    expiry: params.expiryMs,
  });
  const envelope = parseGovernanceEnvelope({
    ref: params.ref,
    version: params.state.version,
    nonce: params.state.nonce,
    reserveIncrease: '0',
    expiry: params.expiryMs,
    digest: proposalDigest,
    signers: params.signers,
    action: params.action,
  });
  const spendEnvelope = parseSpendEnvelope({
    ref: params.ref,
    version: params.state.version,
    nonce: params.state.nonce,
    reserveIncrease: '0',
    action: params.action,
  });
  const nextState = deriveNextStateForAction({
    genesis: params.genesis,
    ref: params.ref,
    state: params.state,
    envelope,
    validityLowerMs: params.lowerMs,
    validityUpperMs: params.upperMs,
    cosigners: params.cosigners,
  });
  return {
    actionName: params.action.name,
    gatewayRequired: false,
    genesis: params.genesis,
    consumedRef: params.ref,
    currentVersion: params.state.version,
    currentNonce: params.state.nonce,
    validityLowerMs: params.lowerMs,
    validityUpperMs: params.upperMs,
    expiryMs: params.expiryMs,
    proposalDigest,
    envelope,
    spendEnvelope,
    envelopeCborHex: encodeGovernanceEnvelope(envelope),
    spendEnvelopeCborHex: encodeSpendEnvelope(spendEnvelope),
    nextState,
    nextStateCborHex: nextState ? encodeState(nextState) : null,
    nextStateHash: nextState ? stateDatumHash(nextState) : null,
    readyAtMs: params.readyAtMs ?? null,
    burnMarker: params.burnMarker ?? false,
  };
}

export function evaluateRecoveryTimelock(rawState: State, nowMsInput: string): RecoveryTimelockEvaluation {
  let state: State;
  try {
    state = parseState(rawState);
  } catch {
    failGovernance('INVALID', 'INVALID_STATE', 'State fails shared/v2 schema');
  }
  if (!isWellFormedState(state)) {
    failGovernance('INVALID', 'MALFORMED_STATE', 'State fails canonical ordering or bounds');
  }
  const nowMs = BigInt(assertAmount(nowMsInput, 'nowMs'));
  if (state.pending === null || state.recovery === null) {
    return {
      status: 'none',
      startMs: null,
      delayMs: state.recovery ? state.recovery.delayMs : null,
      readyAtMs: null,
      remainingMs: '0',
      pendingNewOwners: null,
      recoveryOwners: state.recovery ? state.recovery.owners : null,
    };
  }
  const readyAt = BigInt(state.pending.startMs) + BigInt(state.recovery.delayMs);
  const remaining = readyAt > nowMs ? readyAt - nowMs : 0n;
  return {
    status: remaining === 0n ? 'ready' : 'pending_waiting',
    startMs: state.pending.startMs,
    delayMs: state.recovery.delayMs,
    readyAtMs: String(readyAt),
    remainingMs: String(remaining),
    pendingNewOwners: state.pending.newOwners,
    recoveryOwners: state.recovery.owners,
  };
}

export function buildRecoveryStartPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly newOwners: Owners;
  readonly recoverySigners: readonly string[];
  readonly incomingSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan {
  const obj = assertPlainObject(
    input,
    [
      'genesis',
      'ref',
      'state',
      'newOwners',
      'recoverySigners',
      'incomingSigners',
      'validityLowerMs',
      'validityUpperMs',
      'expiryMs',
    ],
    undefined,
    'RecoveryStartPlanInput',
  );
  const base = validateBaseStateAndWindow(obj as {
    genesis: unknown;
    ref: unknown;
    state: unknown;
    validityLowerMs: unknown;
    validityUpperMs: unknown;
    expiryMs: unknown;
  });
  if (base.state.pending !== null) {
    failGovernance('CONFLICT', 'RECOVERY_ALREADY_PENDING', 'Recovery is already pending');
  }
  if (base.state.recovery === null) {
    failGovernance('POLICY', 'NO_RECOVERY_CONFIGURED', 'Vault has no recovery committee configured');
  }
  const newOwners = obj.newOwners as Owners;
  if (!isWellFormedOwners(newOwners)) {
    failGovernance('INVALID', 'MALFORMED_NEW_OWNERS', 'newOwners must be 1..5 unique sorted keys with valid threshold');
  }
  if (!Array.isArray(obj.recoverySigners) || !Array.isArray(obj.incomingSigners)) {
    failGovernance('INVALID', 'INVALID_SIGNERS', 'recoverySigners and incomingSigners must be arrays');
  }
  const recoverySigners = verifyDistinctSignerQuorum(
    base.state.recovery.owners,
    obj.recoverySigners,
    'recoveryOwners',
  );
  const incomingSigners = verifyDistinctSignerQuorum(
    newOwners,
    obj.incomingSigners,
    'incomingOwners',
  );
  const readyAtMs = String(BigInt(base.upperMs) + BigInt(base.state.recovery.delayMs));

  return finalizePlan({
    ...base,
    signers: recoverySigners,
    cosigners: incomingSigners,
    action: { name: 'Start', newOwners },
    readyAtMs,
  });
}

export function buildRecoveryCancelPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly ownerSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan {
  const obj = assertPlainObject(
    input,
    ['genesis', 'ref', 'state', 'ownerSigners', 'validityLowerMs', 'validityUpperMs', 'expiryMs'],
    undefined,
    'RecoveryCancelPlanInput',
  );
  const base = validateBaseStateAndWindow(obj as {
    genesis: unknown;
    ref: unknown;
    state: unknown;
    validityLowerMs: unknown;
    validityUpperMs: unknown;
    expiryMs: unknown;
  });
  if (base.state.pending === null) {
    failGovernance('CONFLICT', 'NO_PENDING_RECOVERY', 'No pending recovery to cancel');
  }
  if (!Array.isArray(obj.ownerSigners)) {
    failGovernance('INVALID', 'INVALID_SIGNERS', 'ownerSigners must be an array');
  }
  const ownerSigners = verifyDistinctSignerQuorum(base.state.owners, obj.ownerSigners, 'owners');
  return finalizePlan({
    ...base,
    signers: ownerSigners,
    action: { name: 'Cancel' },
  });
}

export function buildRecoveryFinishPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly recoverySigners: readonly string[];
  readonly incomingSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan {
  const obj = assertPlainObject(
    input,
    [
      'genesis',
      'ref',
      'state',
      'recoverySigners',
      'incomingSigners',
      'validityLowerMs',
      'validityUpperMs',
      'expiryMs',
    ],
    undefined,
    'RecoveryFinishPlanInput',
  );
  const base = validateBaseStateAndWindow(obj as {
    genesis: unknown;
    ref: unknown;
    state: unknown;
    validityLowerMs: unknown;
    validityUpperMs: unknown;
    expiryMs: unknown;
  });
  if (base.state.pending === null || base.state.recovery === null) {
    failGovernance('CONFLICT', 'NO_PENDING_RECOVERY', 'No active pending recovery to finish');
  }
  if (!Array.isArray(obj.recoverySigners) || !Array.isArray(obj.incomingSigners)) {
    failGovernance('INVALID', 'INVALID_SIGNERS', 'recoverySigners and incomingSigners must be arrays');
  }
  const readyAt = BigInt(base.state.pending.startMs) + BigInt(base.state.recovery.delayMs);
  if (BigInt(base.lowerMs) < readyAt) {
    failGovernance(
      'POLICY',
      'TIMELOCK_NOT_ELAPSED',
      `Recovery timelock ready at ${readyAt}ms (remaining ${readyAt - BigInt(base.lowerMs)}ms)`,
    );
  }
  const recoverySigners = verifyDistinctSignerQuorum(
    base.state.recovery.owners,
    obj.recoverySigners,
    'recoveryOwners',
  );
  const incomingSigners = verifyDistinctSignerQuorum(
    base.state.pending.newOwners,
    obj.incomingSigners,
    'incomingOwners',
  );
  return finalizePlan({
    ...base,
    signers: recoverySigners,
    cosigners: incomingSigners,
    action: { name: 'Finish' },
    readyAtMs: String(readyAt),
  });
}

export function buildOwnerRotatePlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly nextOwners: Owners;
  readonly nextRecovery: Recovery | null;
  readonly currentOwnerSigners: readonly string[];
  readonly incomingOwnerSigners: readonly string[];
  readonly existingRecoverySigners?: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan {
  const obj = assertPlainObject(
    input,
    [
      'genesis',
      'ref',
      'state',
      'nextOwners',
      'nextRecovery',
      'currentOwnerSigners',
      'incomingOwnerSigners',
      'existingRecoverySigners',
      'validityLowerMs',
      'validityUpperMs',
      'expiryMs',
    ],
    [
      'genesis',
      'ref',
      'state',
      'nextOwners',
      'nextRecovery',
      'currentOwnerSigners',
      'incomingOwnerSigners',
      'validityLowerMs',
      'validityUpperMs',
      'expiryMs',
    ],
    'OwnerRotatePlanInput',
  );
  const base = validateBaseStateAndWindow(obj as {
    genesis: unknown;
    ref: unknown;
    state: unknown;
    validityLowerMs: unknown;
    validityUpperMs: unknown;
    expiryMs: unknown;
  });
  if (base.state.pending !== null) {
    failGovernance('POLICY', 'VAULT_FROZEN_IN_RECOVERY', 'Cannot rotate owners while recovery is pending');
  }
  const nextOwners = obj.nextOwners as Owners;
  const nextRecovery = obj.nextRecovery as Recovery | null;
  if (!isWellFormedOwners(nextOwners)) {
    failGovernance('INVALID', 'MALFORMED_NEW_OWNERS', 'nextOwners must be well-formed');
  }
  if (nextRecovery !== null && !isWellFormedRecovery(nextRecovery)) {
    failGovernance('INVALID', 'MALFORMED_RECOVERY', 'nextRecovery must be well-formed');
  }
  if (!Array.isArray(obj.currentOwnerSigners) || !Array.isArray(obj.incomingOwnerSigners)) {
    failGovernance('INVALID', 'INVALID_SIGNERS', 'currentOwnerSigners and incomingOwnerSigners must be arrays');
  }
  const currentOwnerSigners = verifyDistinctSignerQuorum(
    base.state.owners,
    obj.currentOwnerSigners,
    'owners',
  );
  const incomingOwnerSigners = verifyDistinctSignerQuorum(
    nextOwners,
    obj.incomingOwnerSigners,
    'incomingOwners',
  );
  const recoveryChanged = canonicalJson(nextRecovery) !== canonicalJson(base.state.recovery);
  let cosigners = [...incomingOwnerSigners];
  if (recoveryChanged && base.state.recovery !== null) {
    const recSignersInput = Array.isArray(obj.existingRecoverySigners) ? obj.existingRecoverySigners : [];
    const recSigners = verifyDistinctSignerQuorum(
      base.state.recovery.owners,
      recSignersInput,
      'existingRecoveryOwners',
    );
    cosigners = Array.from(new Set([...cosigners, ...recSigners]));
  }

  return finalizePlan({
    ...base,
    signers: currentOwnerSigners,
    cosigners,
    action: { name: 'Rotate', owners: nextOwners, recovery: nextRecovery },
  });
}

export function buildIndependentOwnerExitPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly mode: 'withdraw' | 'close' | 'cancel';
  readonly ownerSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
  readonly withdrawAsset?: Asset;
  readonly withdrawAmount?: string;
  readonly feeDestinationOverride?: string;
}): IndependentOwnerExitPlan {
  const obj = assertPlainObject(
    input,
    [
      'genesis',
      'ref',
      'state',
      'mode',
      'ownerSigners',
      'validityLowerMs',
      'validityUpperMs',
      'expiryMs',
      'withdrawAsset',
      'withdrawAmount',
      'feeDestinationOverride',
    ],
    ['genesis', 'ref', 'state', 'mode', 'ownerSigners', 'validityLowerMs', 'validityUpperMs', 'expiryMs'],
    'IndependentOwnerExitInput',
  );
  const base = validateBaseStateAndWindow(obj as {
    genesis: unknown;
    ref: unknown;
    state: unknown;
    validityLowerMs: unknown;
    validityUpperMs: unknown;
    expiryMs: unknown;
  });
  if (!Array.isArray(obj.ownerSigners)) {
    failGovernance('INVALID', 'INVALID_SIGNERS', 'ownerSigners must be an array');
  }
  const ownerSigners = verifyDistinctSignerQuorum(base.state.owners, obj.ownerSigners, 'owners');
  const firstSortedOwnerKey = base.state.owners.keys[0];
  if (obj.feeDestinationOverride !== undefined) {
    assertAddressHex(obj.feeDestinationOverride, 'feeDestinationOverride');
  }

  let action: Action;
  const payouts: IndependentExitPayout[] = [];
  let burnMarker = false;

  if (obj.mode === 'cancel') {
    if (base.state.pending === null) {
      failGovernance('CONFLICT', 'NO_PENDING_RECOVERY', 'No pending recovery to cancel');
    }
    action = { name: 'Cancel' };
  } else if (obj.mode === 'withdraw') {
    if (base.state.pending !== null) {
      failGovernance('POLICY', 'VAULT_FROZEN_IN_RECOVERY', 'Cancel pending recovery before withdrawing');
    }
    const targetAsset = obj.withdrawAsset !== undefined
      ? (() => {
          try {
            return parseAsset(obj.withdrawAsset);
          } catch {
            failGovernance('INVALID', 'INVALID_ASSET', 'Invalid withdrawAsset');
          }
        })()
      : { policy: '', name: '' };
    const q = assertPositiveAmount(obj.withdrawAmount, 'withdrawAmount');
    action = { name: 'Withdraw', asset: targetAsset, q };
    payouts.push({
      asset: targetAsset,
      ownerPrincipalReturned: q,
      accruedFeeSwept: '0',
      reserveReturned: '0',
      feeDestination: null,
    });
  } else if (obj.mode === 'close') {
    if (base.state.pending !== null) {
      failGovernance('POLICY', 'VAULT_FROZEN_IN_RECOVERY', 'Cancel pending recovery before closing');
    }
    action = { name: 'Close' };
    burnMarker = true;
    for (const bal of base.state.balances) {
      const isAda = bal.asset.policy === '' && bal.asset.name === '';
      payouts.push({
        asset: bal.asset,
        ownerPrincipalReturned: bal.principal,
        accruedFeeSwept: bal.accrued,
        reserveReturned: isAda ? base.state.reserve : '0',
        feeDestination: BigInt(bal.accrued) > 0n ? base.state.settings.fee.destination : null,
      });
    }
  } else {
    failGovernance('INVALID', 'INVALID_EXIT_MODE', 'mode must be withdraw, close, or cancel');
  }

  const plan = finalizePlan({
    ...base,
    signers: ownerSigners,
    action,
    burnMarker,
  });

  return {
    ...plan,
    firstSortedOwnerKey,
    payouts,
  };
}

export { DEFAULT_RECOVERY_DELAY_MS };
