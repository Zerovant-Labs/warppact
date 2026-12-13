import type { State } from '@warppact/contracts-v2';
import { validatePolicyUpdate, type PolicyUpdateCheck } from './preview.ts';
import type { RbacRole } from './routes.ts';

export type EnrollmentInput = {
  readonly name: string;
  readonly network: string;
  readonly ownerKeyHash: string;
};

export type EnrollmentValidation =
  | { readonly ok: true; readonly payload: { readonly name: string; readonly network: string }; readonly initialRole: RbacRole }
  | { readonly ok: false; readonly errors: readonly string[] };

const ORG_NAME_RE = /^[A-Za-z0-9 _.-]{2,80}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const INT_RE = /^(0|[1-9][0-9]{0,18})$/;

export function validateOrgEnrollment(input: EnrollmentInput): EnrollmentValidation {
  const errors: string[] = [];
  const name = input.name.trim();
  const network = input.network.trim().toLowerCase();
  const ownerKeyHash = input.ownerKeyHash.trim().toLowerCase();

  if (!ORG_NAME_RE.test(name)) {
    errors.push('Organization name must be 2..80 ASCII characters (letters, digits, space, _ . -).');
  }
  if (!HEX64_RE.test(network)) {
    errors.push('Network genesis hash must be 64 lowercase hexadecimal characters.');
  }
  if (!HEX56_RE.test(ownerKeyHash)) {
    errors.push('Connected owner key hash must be 56 hexadecimal characters.');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    payload: { name, network },
    initialRole: 'owner',
  };
}

export type WizardStep = 1 | 2 | 3 | 4;
export type VaultKind = 'dedicated' | 'shared' | 'treasury';

export type MultiVaultWizardState = {
  readonly step: WizardStep;
  readonly org: string;
  readonly network: string;
  readonly vaultType: VaultKind;
  readonly label: string;
  readonly selectedWalletKey: string;
  readonly ownerKeys: readonly string[];
  readonly threshold: string;
  readonly initialPrincipalLovelace: string;
  readonly reserveLovelace: string;
  readonly recoveryDelayMs: string;
  readonly createdVaults: readonly {
    readonly account: string;
    readonly vaultType: VaultKind;
    readonly label: string;
  }[];
};

export function createWizardState(
  org: string,
  network: string,
  selectedWalletKey: string,
  ownerKeys: readonly string[],
): MultiVaultWizardState {
  return {
    step: 1,
    org,
    network,
    vaultType: 'dedicated',
    label: 'Agent Operating Vault',
    selectedWalletKey,
    ownerKeys,
    threshold: '1',
    initialPrincipalLovelace: '100000000',
    reserveLovelace: '5000000',
    recoveryDelayMs: '604800000',
    createdVaults: [],
  };
}

export function validateWizardStep(
  state: MultiVaultWizardState,
  step: WizardStep,
): readonly string[] {
  const errors: string[] = [];
  if (step >= 1) {
    if (!HEX64_RE.test(state.network)) errors.push('Invalid network genesis hash.');
    if (!state.label.trim() || state.label.trim().length > 64) {
      errors.push('Vault label must be 1..64 characters.');
    }
  }
  if (step >= 2) {
    if (state.ownerKeys.length < 1 || state.ownerKeys.length > 5) {
      errors.push('Owner key count must be between 1 and 5.');
    }
    for (const k of state.ownerKeys) {
      if (!HEX56_RE.test(k)) errors.push(`Invalid owner key hash: ${k}`);
    }
    if (!INT_RE.test(state.threshold)) {
      errors.push('Owner threshold must be a positive integer.');
    } else {
      const t = BigInt(state.threshold);
      if (t < 1n || t > BigInt(state.ownerKeys.length)) {
        errors.push('Threshold must be between 1 and owner key count.');
      }
    }
  }
  if (step >= 3) {
    if (!INT_RE.test(state.initialPrincipalLovelace) || BigInt(state.initialPrincipalLovelace) <= 0n) {
      errors.push('Initial principal must be greater than zero lovelace.');
    }
    if (!INT_RE.test(state.reserveLovelace) || BigInt(state.reserveLovelace) < 2000000n) {
      errors.push('Reserve must be at least 2000000 lovelace to cover min-ADA UTxO bounds.');
    }
  }
  return errors;
}

export function advanceWizardStep(
  state: MultiVaultWizardState,
  direction: 'next' | 'prev',
): { readonly state: MultiVaultWizardState; readonly errors: readonly string[] } {
  if (direction === 'prev') {
    const prev = state.step > 1 ? ((state.step - 1) as WizardStep) : 1;
    return { state: { ...state, step: prev }, errors: [] };
  }
  const errors = validateWizardStep(state, state.step);
  if (errors.length > 0) return { state, errors };
  const next = state.step < 4 ? ((state.step + 1) as WizardStep) : 4;
  return { state: { ...state, step: next }, errors: [] };
}

export function switchWizardWallet(
  state: MultiVaultWizardState,
  walletKey: string,
  ownerKeyHash: string,
): MultiVaultWizardState {
  if (!HEX56_RE.test(ownerKeyHash)) return state;
  const nextKeys = state.ownerKeys.includes(ownerKeyHash)
    ? state.ownerKeys
    : [ownerKeyHash, ...state.ownerKeys.slice(0, 4)];
  return {
    ...state,
    selectedWalletKey: walletKey,
    ownerKeys: nextKeys,
  };
}

export function updateWizardFields(
  state: MultiVaultWizardState,
  patch: Partial<
    Pick<
      MultiVaultWizardState,
      'vaultType' | 'label' | 'threshold' | 'initialPrincipalLovelace' | 'reserveLovelace' | 'recoveryDelayMs'
    >
  >,
): MultiVaultWizardState {
  return {
    ...state,
    ...patch,
  };
}

export function addWizardOwnerKey(
  state: MultiVaultWizardState,
  rawKeyHash: string,
): { readonly state: MultiVaultWizardState; readonly error: string | null } {
  const key = rawKeyHash.trim().toLowerCase();
  if (!HEX56_RE.test(key)) {
    return { state, error: 'Owner key hash must be 56 lowercase hexadecimal characters.' };
  }
  if (state.ownerKeys.includes(key)) {
    return { state, error: null };
  }
  if (state.ownerKeys.length >= 5) {
    return { state, error: 'Maximum of 5 owner keys permitted per vault.' };
  }
  return { state: { ...state, ownerKeys: [...state.ownerKeys, key] }, error: null };
}

export function removeWizardOwnerKey(
  state: MultiVaultWizardState,
  keyHash: string,
): MultiVaultWizardState {
  const nextKeys = state.ownerKeys.filter((k) => k !== keyHash);
  if (nextKeys.length === 0) return state;
  const threshold = BigInt(state.threshold) > BigInt(nextKeys.length) ? String(nextKeys.length) : state.threshold;
  return { ...state, ownerKeys: nextKeys, threshold };
}

export type VaultCreationSpec = {
  readonly org: string;
  readonly network: string;
  readonly vaultType: VaultKind;
  readonly label: string;
  readonly owners: { readonly threshold: string; readonly keys: readonly string[] };
  readonly initialPrincipalLovelace: string;
  readonly reserveLovelace: string;
  readonly recoveryDelayMs: string;
  readonly seedRef: string;
  readonly marker: '575032';
};

export function buildVaultCreationSpec(
  state: MultiVaultWizardState,
  seedRef: string,
): { readonly ok: true; readonly spec: VaultCreationSpec } | { readonly ok: false; readonly errors: readonly string[] } {
  const errors = [...validateWizardStep(state, 4)];
  if (!/^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/.test(seedRef)) {
    errors.push('A spendable plain-ADA wallet UTxO seedRef (tx#index) is required.');
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  const sortedKeys = [...state.ownerKeys].sort();
  return {
    ok: true,
    spec: {
      org: state.org,
      network: state.network,
      vaultType: state.vaultType,
      label: state.label.trim(),
      owners: {
        threshold: state.threshold,
        keys: sortedKeys,
      },
      initialPrincipalLovelace: state.initialPrincipalLovelace,
      reserveLovelace: state.reserveLovelace,
      recoveryDelayMs: state.recoveryDelayMs,
      seedRef,
      marker: '575032',
    },
  };
}

export type GrantEffectiveStatus = 'confirmed-active' | 'confirmed-expired' | 'confirmed-revoked';

export function evaluateGrantEffectiveStatus(
  grant: State['grants'][number],
  nowMs: string,
): GrantEffectiveStatus {
  if (!grant.active) return 'confirmed-revoked';
  if (INT_RE.test(nowMs) && BigInt(nowMs) >= BigInt(grant.end)) {
    return 'confirmed-expired';
  }
  return 'confirmed-active';
}

export type PolicyEditInput = {
  readonly grantId: string;
  readonly delegateKeyHash: string;
  readonly singleCapLovelace: string;
  readonly totalCapLovelace: string;
  readonly startMs: string;
  readonly endMs: string;
  readonly paused?: boolean;
};

export type PolicyConfigureDraftResult =
  | {
      readonly ok: true;
      readonly nextGrants: State['grants'];
      readonly nextCounters: State['counters'];
      readonly paused: boolean;
      readonly check: PolicyUpdateCheck;
      readonly confirmationStatus: 'pending-owner-signature';
    }
  | {
      readonly ok: false;
      readonly errors: readonly string[];
    };

export function buildPolicyConfigureDraft(
  prevState: State,
  edit: PolicyEditInput,
): PolicyConfigureDraftResult {
  const errors: string[] = [];
  const grantId = edit.grantId.trim().toLowerCase();
  const delegateKey = edit.delegateKeyHash.trim().toLowerCase();
  if (!HEX64_RE.test(grantId)) errors.push('Grant ID must be 64 lowercase hex characters.');
  if (!HEX56_RE.test(delegateKey)) errors.push('Delegate key hash must be 56 lowercase hex characters.');
  if (prevState.owners.keys.includes(delegateKey)) {
    errors.push('Delegate key hash cannot match an account owner key.');
  }
  if (!INT_RE.test(edit.singleCapLovelace) || BigInt(edit.singleCapLovelace) <= 0n) {
    errors.push('Per-payment cap must be greater than zero lovelace.');
  }
  if (!INT_RE.test(edit.totalCapLovelace) || BigInt(edit.totalCapLovelace) <= 0n) {
    errors.push('Lifetime budget cap must be greater than zero lovelace.');
  }
  if (
    INT_RE.test(edit.singleCapLovelace) &&
    INT_RE.test(edit.totalCapLovelace) &&
    BigInt(edit.singleCapLovelace) > BigInt(edit.totalCapLovelace)
  ) {
    errors.push('Per-payment cap cannot exceed lifetime budget cap.');
  }
  if (!INT_RE.test(edit.startMs) || !INT_RE.test(edit.endMs) || BigInt(edit.endMs) <= BigInt(edit.startMs)) {
    errors.push('Grant end timestamp must be strictly greater than start timestamp.');
  }
  if (errors.length > 0) return { ok: false, errors };

  const existingIdx = prevState.grants.findIndex((g) => g.id === grantId);
  if (existingIdx !== -1 && !prevState.grants[existingIdx].active) {
    return {
      ok: false,
      errors: ['Revoked grant slot stays tombstoned and cannot be re-activated; allocate a fresh grant ID.'],
    };
  }
  if (existingIdx === -1 && prevState.grants.length >= 2) {
    return {
      ok: false,
      errors: ['Maximum of 2 grant slots reached on-chain; existing tombstones cannot be removed.'],
    };
  }

  const baseRule =
    prevState.settings.vaultRules[0] ?? {
      asset: { policy: '', name: '' },
      single: edit.singleCapLovelace,
      total: edit.totalCapLovelace,
      count: '100',
      windows: [],
      hours: [],
      approvalAbove: null,
      maxNetworkFee: '1000000',
      maxAttachment: '2000000',
      maxCollateral: '5000000',
    };

  const nextGrant: State['grants'][number] = {
    id: grantId,
    key: delegateKey,
    sessionKey: existingIdx !== -1 ? prevState.grants[existingIdx].sessionKey : null,
    start: edit.startMs,
    end: edit.endMs,
    active: true,
    rules: [
      {
        ...baseRule,
        single: edit.singleCapLovelace,
        total: edit.totalCapLovelace,
      },
    ],
  };

  const nextGrants =
    existingIdx !== -1
      ? prevState.grants.map((g, i) => (i === existingIdx ? nextGrant : g))
      : [...prevState.grants, nextGrant];

  // Counters are always preserved monotonically across policy updates (FIX-03).
  const check = validatePolicyUpdate(prevState, nextGrants, prevState.counters);
  if (!check.valid) {
    return { ok: false, errors: check.errors };
  }

  return {
    ok: true,
    nextGrants,
    nextCounters: prevState.counters,
    paused: edit.paused ?? prevState.paused,
    check,
    confirmationStatus: 'pending-owner-signature',
  };
}

export function buildGrantRevokeDraft(
  prevState: State,
  grantIdInput: string,
): PolicyConfigureDraftResult {
  const grantId = grantIdInput.trim().toLowerCase();
  const target = prevState.grants.find((g) => g.id === grantId);
  if (!target) {
    return { ok: false, errors: ['Target grant was not found on-chain.'] };
  }
  if (!target.active) {
    return { ok: false, errors: ['Target grant is already confirmed revoked / tombstoned on-chain.'] };
  }
  const nextGrants = prevState.grants.map((g) =>
    g.id === grantId ? { ...g, active: false } : g,
  );
  const check = validatePolicyUpdate(prevState, nextGrants, prevState.counters);
  if (!check.valid) {
    return { ok: false, errors: check.errors };
  }
  return {
    ok: true,
    nextGrants,
    nextCounters: prevState.counters,
    paused: prevState.paused,
    check,
    confirmationStatus: 'pending-owner-signature',
  };
}
