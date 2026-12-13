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
