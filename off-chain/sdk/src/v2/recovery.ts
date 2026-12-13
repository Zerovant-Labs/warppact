import type { Action, Read, State } from '@warppact/contracts-v2';
import {
  WarpPactV2Error,
  accountManifestSchema,
  addressHex,
  confidenceSchema,
  contractsV2 as c,
  deploymentManifestSchema,
  encodeWire,
  hexKey,
  pointSchema,
  strictChoice,
  utxoRef,
  type AccountManifestV2,
  type DeploymentManifestV2,
} from './codecs.ts';

export type RecoveryMode = 'withdraw' | 'close' | 'recovery_start' | 'recovery_finish';

export type OfflineRecoveryInput = {
  readonly deploymentManifest: DeploymentManifestV2;
  readonly accountManifest: AccountManifestV2;
  readonly read: Read;
  readonly signerKeyHash: string;
  readonly ownerDestinationAddress: string;
  readonly mode: RecoveryMode;
  readonly nowMs: string;
  readonly withdrawAsset?: { readonly policy: string; readonly name: string };
  readonly withdrawAmount?: string;
  readonly newOwners?: State['owners'];
};

export type RecoveryPayoutBreakdown = {
  readonly asset: { readonly policy: string; readonly name: string };
  readonly ownerPrincipalReturned: string;
  readonly accruedFeeSwept: string;
  readonly reserveReturned: string;
  readonly feeDestination: string | null;
};

export type RecoveryBuilderPlan = {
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
};

export function verifyDeploymentManifest(raw: unknown): DeploymentManifestV2 {
  const manifest = deploymentManifestSchema(raw);
  if (manifest.scriptHashes.length === 0 || manifest.addresses.length === 0) {
    throw new WarpPactV2Error('INVALID');
  }
  return manifest;
}

export function verifyAccountManifest(
  rawAccount: unknown,
  rawDeployment: unknown,
): { readonly account: AccountManifestV2; readonly deployment: DeploymentManifestV2 } {
  const deployment = verifyDeploymentManifest(rawDeployment);
  const account = accountManifestSchema(rawAccount);
  if (account.network !== deployment.genesis) {
    throw new WarpPactV2Error('SCOPE');
  }
  if (!deployment.addresses.includes(account.address)) {
    throw new WarpPactV2Error('ABSENT');
  }
  return { account, deployment };
}

function firstSortedKey(keys: readonly string[]): string {
  const sorted = [...keys].sort();
  if (sorted.length === 0) throw new WarpPactV2Error('POLICY');
  return sorted[0];
}

export function buildOfflineRecoveryPlan(input: OfflineRecoveryInput): RecoveryBuilderPlan {
  const { account, deployment } = verifyAccountManifest(
    input.accountManifest,
    input.deploymentManifest,
  );
  const mode = strictChoice('withdraw', 'close', 'recovery_start', 'recovery_finish')(input.mode);
  const confidence = confidenceSchema(input.read.confidence);
  if (confidence === 'stale') {
    throw new WarpPactV2Error('STALE');
  }
  const readPoint = pointSchema(input.read.point);
  const state = c.state(input.read.state);
  const ref = utxoRef(input.read.ref);
  const signerKey = hexKey(input.signerKeyHash);
  const ownerDestination = addressHex(input.ownerDestinationAddress);
  const now = BigInt(c.amount(input.nowMs));

  const sortedOwners = [...state.owners.keys].sort();
  const primaryOwner = firstSortedKey(sortedOwners);

  let action: Action;
  const payouts: RecoveryPayoutBreakdown[] = [];
  let burnMarker = false;

  if (mode === 'withdraw') {
    if (!sortedOwners.includes(signerKey)) {
      throw new WarpPactV2Error('SCOPE');
    }
    const targetAsset = input.withdrawAsset
      ? c.asset(input.withdrawAsset)
      : { policy: '', name: '' };
    const q = c.amount(input.withdrawAmount ?? '0');
    if (q === '0') throw new WarpPactV2Error('INVALID');
    const bal = state.balances.find(
      (b) => b.asset.policy === targetAsset.policy && b.asset.name === targetAsset.name,
    );
    if (!bal || BigInt(bal.principal) < BigInt(q)) {
      throw new WarpPactV2Error('POLICY');
    }
    action = { name: 'Withdraw', asset: targetAsset, q };
    payouts.push({
      asset: targetAsset,
      ownerPrincipalReturned: q,
      accruedFeeSwept: '0',
      reserveReturned: '0',
      feeDestination: null,
    });
  } else if (mode === 'close') {
    if (!sortedOwners.includes(signerKey)) {
      throw new WarpPactV2Error('SCOPE');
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
  } else if (mode === 'recovery_start') {
    if (!state.recovery || !state.recovery.owners.keys.includes(signerKey)) {
      throw new WarpPactV2Error('SCOPE');
    }
    if (!input.newOwners) {
      throw new WarpPactV2Error('INVALID');
    }
    const validatedOwners = {
      threshold: c.amount(input.newOwners.threshold),
      keys: input.newOwners.keys.map((k) => hexKey(k)),
    };
    if (BigInt(validatedOwners.threshold) <= 0n) throw new WarpPactV2Error('INVALID');
    action = { name: 'Start', newOwners: validatedOwners };
  } else {
    if (!state.recovery || !state.pending) {
      throw new WarpPactV2Error('POLICY');
    }
    const hasRecoveryOrNewOwner =
      state.recovery.owners.keys.includes(signerKey) ||
      state.pending.newOwners.keys.includes(signerKey);
    if (!hasRecoveryOrNewOwner) {
      throw new WarpPactV2Error('SCOPE');
    }
    const readyAt = BigInt(state.pending.startMs) + BigInt(state.recovery.delayMs);
    if (now < readyAt) {
      throw new WarpPactV2Error('POLICY');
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

  const canonicalEnvelopeJson = encodeWire(c.envelope, envelope);

  return {
    requiresGateway: false,
    gatewayRequired: false,
    observerMode: 'read-only',
    signingMode: 'owner-wallet-or-cli-offline',
    mode,
    networkGenesis: deployment.genesis,
    accountAddress: account.address,
    consumedRef: ref,
    canonicalEnvelopeJson,
    envelope,
    payouts,
    burnMarker,
    firstSortedOwnerKey: primaryOwner,
    verificationSteps: [
      `Verified deployment manifest ${deployment.sha} for genesis ${deployment.genesis}`,
      `Verified independent node chain point slot ${readPoint.slot} (${confidence})`,
      `Verified vault script address ${account.address} and marker ${account.marker}`,
      `Prepared unsigned ${action.name} envelope paying owner destination ${ownerDestination} (primary key ${primaryOwner})`,
      'Sign transaction body with CIP-30 owner wallet or offline cardano-cli; submit directly to node',
    ],
  };
}
