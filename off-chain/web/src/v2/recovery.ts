import * as c from '@warppact/contracts-v2';
import type { Action, Failure, Point, Read, Scope, State } from '@warppact/contracts-v2';
import {
  signTransactionWithCip30,
  submitTransactionWithCip30,
  verifyConnectedOwnerKey,
  type ConnectedCip30Wallet,
} from './wallet.ts';

export type RecoveryMode = 'withdraw' | 'close' | 'recovery_start' | 'recovery_finish';

export type DeploymentManifestV2 = {
  readonly sha: string;
  readonly genesis: string;
  readonly toolchain: string;
  readonly lockDigest: string;
  readonly imageDigests: readonly string[];
  readonly blueprintDigest: string;
  readonly scriptHashes: readonly string[];
  readonly addresses: readonly string[];
  readonly policyIds: readonly string[];
  readonly providerProfiles: readonly string[];
  readonly evidenceRoot: string;
};

export type AccountManifestV2 = {
  readonly version: string;
  readonly network: string;
  readonly group: 'dedicated' | 'shared' | 'treasury';
  readonly seed: string;
  readonly marker: '575032';
  readonly address: string;
  readonly creationTx: string;
  readonly ownerSetHash: string;
  readonly artifactDigest: string;
  readonly point: Point;
};

export type RecoveryPayoutBreakdown = {
  readonly asset: { readonly policy: string; readonly name: string };
  readonly ownerPrincipalReturned: string;
  readonly accruedFeeSwept: string;
  readonly reserveReturned: string;
  readonly feeDestination: string | null;
};

export type RecoveryTimelockStatus = {
  readonly status: 'none' | 'pending_waiting' | 'ready';
  readonly startMs: string | null;
  readonly delayMs: string | null;
  readonly readyAtMs: string | null;
  readonly remainingMs: string;
  readonly pendingNewOwners: State['owners'] | null;
  readonly recoveryOwners: State['recovery'] extends infer R
    ? R extends { readonly owners: infer O }
      ? O | null
      : null
    : null;
};

export type WebRecoveryPlanInput = {
  readonly deploymentManifest: unknown;
  readonly accountManifest: unknown;
  readonly read: Read;
  readonly signerKeyHash: string;
  readonly ownerDestinationAddress: string;
  readonly mode: RecoveryMode;
  readonly nowMs: string;
  readonly withdrawAsset?: { readonly policy: string; readonly name: string };
  readonly withdrawAmount?: string;
  readonly newOwners?: State['owners'];
};

export type WebRecoveryPlan = {
  readonly requiresGateway: false;
  readonly gatewayRequired: false;
  readonly observerMode: 'read-only';
  readonly signingMode: 'owner-wallet-or-cli-offline';
  readonly mode: RecoveryMode;
  readonly networkGenesis: string;
  readonly accountAddress: string;
  readonly consumedRef: string;
  readonly canonicalEnvelopeJson: string;
  readonly envelope: ReturnType<typeof c.envelope>;
  readonly payouts: readonly RecoveryPayoutBreakdown[];
  readonly burnMarker: boolean;
  readonly firstSortedOwnerKey: string;
  readonly verificationSteps: readonly string[];
  readonly recoveryCliInputJson: string;
};

export class WebRecoveryError extends Error {
  readonly code: Failure['code'];
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(code: Failure['code'], message: string, retryable = false, op: string | null = null) {
    super(message);
    this.name = 'WebRecoveryError';
    this.code = code;
    this.op = op;
    this.retryable = retryable;
  }

  toFailure(): Failure {
    return { code: this.code, op: this.op, retryable: this.retryable };
  }
}

const SHA1_RE = /^[a-f0-9]{40}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const OUTREF_RE = /^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/;
const ADDR_HEX_RE = /^(?:[a-f0-9]{2}){29,128}$/;
const IMAGE_DIGEST_RE =
  /^(?:[a-z0-9._-]+(?::[0-9]+)?\/)*[a-z0-9._-]+(?::[A-Za-z0-9._-]+)?@sha256:[a-f0-9]{64}$/;
const TOOLCHAIN_RE = /^[A-Za-z0-9._:/-]{2,120}$/;
const PROFILE_RE = /^[a-z0-9._-]{2,64}$/;
const PATH_RE = /^[A-Za-z0-9._/-]{2,128}$/;

function assertPlainRecord(input: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new WebRecoveryError('INVALID', `${label} must be a plain JSON object`);
  }
  const rec = input as Record<string, unknown>;
  if (Object.keys(rec).length !== keys.length) {
    throw new WebRecoveryError('INVALID', `${label} has unexpected or missing fields`);
  }
  for (const k of keys) {
    if (!Object.hasOwn(rec, k)) {
      throw new WebRecoveryError('INVALID', `${label} is missing required field ${k}`);
    }
  }
  return rec;
}

function assertPattern(val: unknown, re: RegExp, label: string): string {
  if (typeof val !== 'string' || !re.test(val)) {
    throw new WebRecoveryError('INVALID', `Invalid ${label}`);
  }
  return val;
}

function assertStringList(
  val: unknown,
  re: RegExp,
  min: number,
  max: number,
  label: string,
): readonly string[] {
  if (!Array.isArray(val) || val.length < min || val.length > max) {
    throw new WebRecoveryError('INVALID', `Invalid list bounds for ${label}`);
  }
  return val.map((item, idx) => assertPattern(item, re, `${label}[${idx}]`));
}

export function verifyDeploymentManifestV2(raw: unknown): DeploymentManifestV2 {
  const rec = assertPlainRecord(
    raw,
    [
      'sha',
      'genesis',
      'toolchain',
      'lockDigest',
      'imageDigests',
      'blueprintDigest',
      'scriptHashes',
      'addresses',
      'policyIds',
      'providerProfiles',
      'evidenceRoot',
    ],
    'deploymentManifest',
  );
  return {
    sha: assertPattern(rec.sha, SHA1_RE, 'deploymentManifest.sha'),
    genesis: assertPattern(rec.genesis, HEX64_RE, 'deploymentManifest.genesis'),
    toolchain: assertPattern(rec.toolchain, TOOLCHAIN_RE, 'deploymentManifest.toolchain'),
    lockDigest: assertPattern(rec.lockDigest, HEX64_RE, 'deploymentManifest.lockDigest'),
    imageDigests: assertStringList(rec.imageDigests, IMAGE_DIGEST_RE, 1, 20, 'imageDigests'),
    blueprintDigest: assertPattern(rec.blueprintDigest, HEX64_RE, 'deploymentManifest.blueprintDigest'),
    scriptHashes: assertStringList(rec.scriptHashes, HEX56_RE, 1, 16, 'scriptHashes'),
    addresses: assertStringList(rec.addresses, ADDR_HEX_RE, 1, 16, 'addresses'),
    policyIds: assertStringList(rec.policyIds, HEX56_RE, 1, 16, 'policyIds'),
    providerProfiles: assertStringList(rec.providerProfiles, PROFILE_RE, 1, 8, 'providerProfiles'),
    evidenceRoot: assertPattern(rec.evidenceRoot, PATH_RE, 'deploymentManifest.evidenceRoot'),
  };
}

export function verifyAccountManifestV2(
  rawAccount: unknown,
  rawDeployment: unknown,
): { readonly account: AccountManifestV2; readonly deployment: DeploymentManifestV2 } {
  const deployment = verifyDeploymentManifestV2(rawDeployment);
  const rec = assertPlainRecord(
    rawAccount,
    [
      'version',
      'network',
      'group',
      'seed',
      'marker',
      'address',
      'creationTx',
      'ownerSetHash',
      'artifactDigest',
      'point',
    ],
    'accountManifest',
  );
  const group = rec.group;
  if (group !== 'dedicated' && group !== 'shared' && group !== 'treasury') {
    throw new WebRecoveryError('INVALID', 'accountManifest.group must be dedicated, shared, or treasury');
  }
  const marker = rec.marker;
  if (marker !== '575032') {
    throw new WebRecoveryError('INVALID', 'accountManifest.marker must be 575032');
  }
  const pt = assertPlainRecord(rec.point, ['slot', 'block'], 'accountManifest.point');
  let slot: string;
  let version: string;
  try {
    version = c.amount(rec.version);
    slot = c.amount(pt.slot);
  } catch {
    throw new WebRecoveryError('INVALID', 'Invalid integer quantity in accountManifest');
  }
  const account: AccountManifestV2 = {
    version,
    network: assertPattern(rec.network, HEX64_RE, 'accountManifest.network'),
    group,
    seed: assertPattern(rec.seed, OUTREF_RE, 'accountManifest.seed'),
    marker: '575032',
    address: assertPattern(rec.address, ADDR_HEX_RE, 'accountManifest.address'),
    creationTx: assertPattern(rec.creationTx, HEX64_RE, 'accountManifest.creationTx'),
    ownerSetHash: assertPattern(rec.ownerSetHash, HEX64_RE, 'accountManifest.ownerSetHash'),
    artifactDigest: assertPattern(rec.artifactDigest, HEX64_RE, 'accountManifest.artifactDigest'),
    point: {
      slot,
      block: assertPattern(pt.block, HEX64_RE, 'accountManifest.point.block'),
    },
  };
  if (account.network !== deployment.genesis) {
    throw new WebRecoveryError(
      'SCOPE',
      'Account manifest network genesis does not match deployment manifest genesis.',
    );
  }
  if (!deployment.addresses.includes(account.address)) {
    throw new WebRecoveryError(
      'ABSENT',
      'Account address is not present in verified deployment manifest addresses.',
    );
  }
  return { account, deployment };
}

export function evaluateRecoveryTimelockV2(state: State, nowMsInput: string): RecoveryTimelockStatus {
  let checkedState: State;
  let nowStr: string;
  try {
    checkedState = c.state(state);
    nowStr = c.amount(nowMsInput);
  } catch {
    throw new WebRecoveryError('INVALID', 'Invalid state or nowMs for timelock evaluation');
  }
  const nowMs = BigInt(nowStr);
  if (checkedState.pending === null || checkedState.recovery === null) {
    return {
      status: 'none',
      startMs: null,
      delayMs: checkedState.recovery ? checkedState.recovery.delayMs : null,
      readyAtMs: null,
      remainingMs: '0',
      pendingNewOwners: null,
      recoveryOwners: checkedState.recovery ? checkedState.recovery.owners : null,
    };
  }
  const readyAt = BigInt(checkedState.pending.startMs) + BigInt(checkedState.recovery.delayMs);
  const remaining = readyAt > nowMs ? readyAt - nowMs : 0n;
  return {
    status: remaining === 0n ? 'ready' : 'pending_waiting',
    startMs: checkedState.pending.startMs,
    delayMs: checkedState.recovery.delayMs,
    readyAtMs: readyAt.toString(),
    remainingMs: remaining.toString(),
    pendingNewOwners: checkedState.pending.newOwners,
    recoveryOwners: checkedState.recovery.owners,
  };
}

export function buildWebRecoveryPlan(input: WebRecoveryPlanInput): WebRecoveryPlan {
  const { account, deployment } = verifyAccountManifestV2(
    input.accountManifest,
    input.deploymentManifest,
  );
  if (
    input.mode !== 'withdraw' &&
    input.mode !== 'close' &&
    input.mode !== 'recovery_start' &&
    input.mode !== 'recovery_finish'
  ) {
    throw new WebRecoveryError('INVALID', 'Unsupported recovery mode');
  }
  if (!input.read || typeof input.read !== 'object') {
    throw new WebRecoveryError('INVALID', 'Independent readback snapshot is required');
  }
  if (input.read.confidence === 'stale') {
    throw new WebRecoveryError(
      'STALE',
      'Independent node readback is stale; wait for tip sync before building recovery.',
      true,
    );
  }
  if (input.read.confidence !== 'confirmed' && input.read.confidence !== 'pending') {
    throw new WebRecoveryError('INVALID', 'Invalid readback confidence value');
  }

  let state: State;
  let ref: string;
  let nowStr: string;
  let signerKey: string;
  let ownerDest: string;
  let point: Point;
  try {
    state = c.state(input.read.state);
    ref = assertPattern(input.read.ref, OUTREF_RE, 'read.ref');
    nowStr = c.amount(input.nowMs);
    signerKey = assertPattern(input.signerKeyHash, HEX56_RE, 'signerKeyHash');
    ownerDest = assertPattern(input.ownerDestinationAddress, ADDR_HEX_RE, 'ownerDestinationAddress');
    const pt = assertPlainRecord(input.read.point, ['slot', 'block'], 'read.point');
    point = {
      slot: c.amount(pt.slot),
      block: assertPattern(pt.block, HEX64_RE, 'read.point.block'),
    };
  } catch (err) {
    if (err instanceof WebRecoveryError) throw err;
    throw new WebRecoveryError('INVALID', 'Malformed state, ref, or signer parameters');
  }

  const now = BigInt(nowStr);
  const sortedOwners = [...state.owners.keys].sort();
  if (sortedOwners.length === 0) {
    throw new WebRecoveryError('POLICY', 'State contains no owner keys');
  }
  const primaryOwner = sortedOwners[0];

  let action: Action;
  const payouts: RecoveryPayoutBreakdown[] = [];
  let burnMarker = false;

  if (input.mode === 'withdraw') {
    if (!sortedOwners.includes(signerKey)) {
      throw new WebRecoveryError('SCOPE', 'Signer key hash is not an active vault owner');
    }
    let targetAsset: { readonly policy: string; readonly name: string };
    let q: string;
    try {
      targetAsset = input.withdrawAsset ? c.asset(input.withdrawAsset) : { policy: '', name: '' };
      q = c.amount(input.withdrawAmount ?? '0');
    } catch {
      throw new WebRecoveryError('INVALID', 'Invalid withdrawal asset or integer quantity');
    }
    if (q === '0') {
      throw new WebRecoveryError('INVALID', 'Withdrawal amount must be positive');
    }
    const bal = state.balances.find(
      (b) => b.asset.policy === targetAsset.policy && b.asset.name === targetAsset.name,
    );
    if (!bal || BigInt(bal.principal) < BigInt(q)) {
      throw new WebRecoveryError('POLICY', 'Requested withdrawal exceeds confirmed principal');
    }
    action = { name: 'Withdraw', asset: targetAsset, q };
    payouts.push({
      asset: targetAsset,
      ownerPrincipalReturned: q,
      accruedFeeSwept: '0',
      reserveReturned: '0',
      feeDestination: null,
    });
  } else if (input.mode === 'close') {
    if (!sortedOwners.includes(signerKey)) {
      throw new WebRecoveryError('SCOPE', 'Signer key hash is not an active vault owner');
    }
    action = { name: 'Close' };
    burnMarker = true;
    for (const bal of state.balances) {
      const isAda = bal.asset.policy === '' && bal.asset.name === '';
      payouts.push({
        asset: bal.asset,
        ownerPrincipalReturned: bal.principal,
        accruedFeeSwept: bal.accrued,
        reserveReturned: isAda ? state.reserve : '0',
        feeDestination: BigInt(bal.accrued) > 0n ? state.settings.fee.destination : null,
      });
    }
  } else if (input.mode === 'recovery_start') {
    if (!state.recovery || !state.recovery.owners.keys.includes(signerKey)) {
      throw new WebRecoveryError('SCOPE', 'Signer key hash is not in configured recovery owners');
    }
    if (!input.newOwners) {
      throw new WebRecoveryError('INVALID', 'newOwners is required to start delayed recovery');
    }
    let threshold: string;
    let keys: string[];
    try {
      threshold = c.amount(input.newOwners.threshold);
      keys = input.newOwners.keys.map((k) => assertPattern(k, HEX56_RE, 'newOwners.key'));
    } catch (err) {
      if (err instanceof WebRecoveryError) throw err;
      throw new WebRecoveryError('INVALID', 'Invalid newOwners threshold or keys');
    }
    if (BigInt(threshold) <= 0n || BigInt(threshold) > BigInt(keys.length)) {
      throw new WebRecoveryError('INVALID', 'newOwners threshold exceeds key count');
    }
    action = { name: 'Start', newOwners: { threshold, keys } };
  } else {
    if (!state.recovery || !state.pending) {
      throw new WebRecoveryError('POLICY', 'No pending recovery transition in current vault state');
    }
    const allowed =
      state.recovery.owners.keys.includes(signerKey) ||
      state.pending.newOwners.keys.includes(signerKey);
    if (!allowed) {
      throw new WebRecoveryError('SCOPE', 'Signer key hash is not authorized to finish recovery');
    }
    const readyAt = BigInt(state.pending.startMs) + BigInt(state.recovery.delayMs);
    if (now < readyAt) {
      throw new WebRecoveryError(
        'POLICY',
        `Recovery timelock has not elapsed yet; ready at ${readyAt.toString()} ms`,
      );
    }
    action = { name: 'Finish' };
  }

  const envelope = c.envelope({
    ref,
    version: state.version,
    nonce: state.nonce,
    reserveIncrease: '0',
    action,
  });

  const canonicalEnvelopeJson = c.encode(c.envelope, envelope);
  const recoveryCliInputJson = JSON.stringify(
    {
      deploymentManifest: deployment,
      accountManifest: account,
      read: input.read,
      signerKeyHash: signerKey,
      ownerDestinationAddress: ownerDest,
      mode: input.mode,
      nowMs: nowStr,
      ...(input.withdrawAsset ? { withdrawAsset: input.withdrawAsset } : {}),
      ...(input.withdrawAmount ? { withdrawAmount: input.withdrawAmount } : {}),
      ...(input.newOwners ? { newOwners: input.newOwners } : {}),
    },
    null,
    2,
  );

  return {
    requiresGateway: false,
    gatewayRequired: false,
    observerMode: 'read-only',
    signingMode: 'owner-wallet-or-cli-offline',
    mode: input.mode,
    networkGenesis: deployment.genesis,
    accountAddress: account.address,
    consumedRef: ref,
    canonicalEnvelopeJson,
    envelope,
    payouts,
    burnMarker,
    firstSortedOwnerKey: primaryOwner,
    verificationSteps: [
      `Verified deployment manifest ${deployment.sha} on genesis ${deployment.genesis}`,
      `Verified independent read-only node point slot ${point.slot} (${input.read.confidence})`,
      `Verified script address ${account.address} and marker ${account.marker}`,
      `Prepared gateway-off ${action.name} envelope paying owner address ${ownerDest} (primary owner ${primaryOwner})`,
      'Sign transaction body in CIP-30 owner wallet or offline CLI; submit directly to Cardano node',
    ],
    recoveryCliInputJson,
  };
}

export async function fetchIndependentReadOnlyState(
  observerBaseUrl: string,
  scopeVal: Pick<Scope, 'network' | 'org' | 'account'>,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<{ readonly read: Read; readonly observerMode: 'read-only' }> {
  const network = assertPattern(scopeVal.network, HEX64_RE, 'network');
  const account = assertPattern(scopeVal.account, HEX56_RE, 'account');
  const base = observerBaseUrl.replace(/\/+$/, '');
  const url = `${base}/read?network=${encodeURIComponent(network)}&account=${encodeURIComponent(account)}`;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new WebRecoveryError('UNKNOWN', 'Independent read-only observer node is unreachable', true);
  }
  const text = await response.text();
  if (text.length > 262144) {
    throw new WebRecoveryError('INVALID', 'Observer response exceeded 256 KiB bound');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WebRecoveryError('INVALID', 'Observer returned malformed JSON');
  }
  if (!response.ok) {
    const failObj = parsed as { code?: Failure['code']; message?: string } | null;
    const code = failObj?.code ?? 'UNKNOWN';
    throw new WebRecoveryError(
      code,
      failObj?.message ?? `Observer read failed (${response.status})`,
      code === 'STALE' || code === 'UNKNOWN',
    );
  }
  const rec = assertPlainRecord(parsed, ['state', 'ref', 'point', 'confidence'], 'observerRead');
  const read: Read = {
    state: c.state(rec.state),
    ref: assertPattern(rec.ref, OUTREF_RE, 'observerRead.ref'),
    point: (() => {
      const pt = assertPlainRecord(rec.point, ['slot', 'block'], 'observerRead.point');
      return {
        slot: c.amount(pt.slot),
        block: assertPattern(pt.block, HEX64_RE, 'observerRead.point.block'),
      };
    })(),
    confidence:
      rec.confidence === 'confirmed' || rec.confidence === 'pending' || rec.confidence === 'stale'
        ? rec.confidence
        : (() => {
            throw new WebRecoveryError('INVALID', 'Invalid observerRead.confidence');
          })(),
  };
  if (read.confidence === 'stale') {
    throw new WebRecoveryError('STALE', 'Independent observer tip is stale; recovery writes paused', true);
  }
  return { read, observerMode: 'read-only' };
}

export type DirectRecoveryDraft = {
  readonly unsignedTxCborHex: string;
  readonly expectedTxHash: string;
};

export type ExecuteGatewayOffRecoveryInput = {
  readonly wallet: ConnectedCip30Wallet;
  readonly deploymentManifest: unknown;
  readonly accountManifest: unknown;
  readonly read: Read;
  readonly mode: RecoveryMode;
  readonly nowMs: string;
  readonly ownerDestinationAddress: string;
  readonly withdrawAsset?: { readonly policy: string; readonly name: string };
  readonly withdrawAmount?: string;
  readonly newOwners?: State['owners'];
  readonly buildUnsignedTx: (plan: WebRecoveryPlan) => Promise<DirectRecoveryDraft>;
  readonly assembleSignedTx: (draft: DirectRecoveryDraft, witnessSetHex: string) => Promise<string>;
  readonly directNodeSubmit?: (signedTxCborHex: string) => Promise<string>;
};

export type ExecuteGatewayOffRecoveryResult = {
  readonly plan: WebRecoveryPlan;
  readonly txHash: string;
  readonly submittedVia: 'cip30-wallet' | 'independent-node';
  readonly gatewayRequired: false;
};

export async function executeGatewayOffRecovery(
  input: ExecuteGatewayOffRecoveryInput,
): Promise<ExecuteGatewayOffRecoveryResult> {
  const plan = buildWebRecoveryPlan({
    deploymentManifest: input.deploymentManifest,
    accountManifest: input.accountManifest,
    read: input.read,
    signerKeyHash: input.wallet.ownerKeyHash,
    ownerDestinationAddress: input.ownerDestinationAddress,
    mode: input.mode,
    nowMs: input.nowMs,
    withdrawAsset: input.withdrawAsset,
    withdrawAmount: input.withdrawAmount,
    newOwners: input.newOwners,
  });

  const requiredKeys =
    input.mode === 'recovery_start'
      ? input.read.state.recovery?.owners.keys ?? []
      : input.mode === 'recovery_finish'
        ? [
            ...(input.read.state.recovery?.owners.keys ?? []),
            ...(input.read.state.pending?.newOwners.keys ?? []),
          ]
        : input.read.state.owners.keys;

  const ownerCheck = await verifyConnectedOwnerKey(input.wallet, requiredKeys);
  if (!ownerCheck.ok) {
    throw new WebRecoveryError('SCOPE', ownerCheck.reason);
  }

  const draft = await input.buildUnsignedTx(plan);
  const signRes = await signTransactionWithCip30(input.wallet.api, draft.unsignedTxCborHex, true);
  if (!signRes.ok) {
    throw new WebRecoveryError(
      signRes.code === 'DECLINED' ? 'AUTH' : 'POLICY',
      signRes.reason,
    );
  }

  const signedTxHex = await input.assembleSignedTx(draft, signRes.witnessSetHex);

  if (input.directNodeSubmit) {
    const txHash = await input.directNodeSubmit(signedTxHex);
    if (!HEX64_RE.test(txHash)) {
      throw new WebRecoveryError('UNKNOWN', 'Independent node submit returned unexpected tx hash', true);
    }
    return {
      plan,
      txHash,
      submittedVia: 'independent-node',
      gatewayRequired: false,
    };
  }

  const submitRes = await submitTransactionWithCip30(
    input.wallet.api,
    signedTxHex,
    draft.expectedTxHash,
  );
  if (!submitRes.ok) {
    throw new WebRecoveryError(
      submitRes.outcome === 'unknown' ? 'UNKNOWN' : 'POLICY',
      submitRes.reason,
      submitRes.outcome === 'unknown',
    );
  }

  return {
    plan,
    txHash: submitRes.txHash,
    submittedVia: 'cip30-wallet',
    gatewayRequired: false,
  };
}
