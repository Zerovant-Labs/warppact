import type { Action, Point, Read, State } from '@warppact/contracts-v2';
import {
  WarpPactV2Error,
  accountManifestSchema,
  addressHex,
  assertNoSecretFields,
  confidenceSchema,
  contractsV2 as c,
  deploymentManifestSchema,
  encodeWire,
  evenHex,
  hexHash,
  hexKey,
  invalidInput,
  pointSchema,
  strictChoice,
  utxoRef,
  type AccountManifestV2,
  type DeploymentManifestV2,
} from './codecs.ts';

export type RecoveryMode =
  | 'withdraw'
  | 'close'
  | 'recovery_start'
  | 'recovery_finish'
  | 'recovery_cancel';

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

export type NodeNetwork = 'preprod' | 'devnet';

export type NodeIdentity = {
  readonly provider: string;
  readonly kind: string;
  readonly network: NodeNetwork;
  readonly genesisHash: string;
};

export type NodeTip = {
  readonly provider: string;
  readonly network: NodeNetwork;
  readonly genesisHash: string;
  readonly point: Point;
  readonly height: string;
  readonly blockTimeMs: string;
};

export type NodeUtxo = {
  readonly ref: string;
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly lovelace: string;
  readonly assets: Readonly<Record<string, string>>;
  readonly inlineDatumHex: string | null;
  readonly datumHash: string | null;
  readonly block: string | null;
  readonly slot: string | null;
};

export type NodeTxObservation = {
  readonly kind: 'included' | 'inMempool' | 'unseen' | 'conflicting' | 'expiredUnspent' | 'unknown';
  readonly txId: string;
  readonly point: Point;
  readonly depth: string;
  readonly validContract: boolean | null;
};

export type NodeSubmitResult = {
  readonly outcome: 'NOT_SUBMITTED' | 'REJECTED' | 'ACKNOWLEDGED' | 'AMBIGUOUS';
  readonly txId?: string;
};

export interface ReadOnlyNodePort {
  readonly name: string;
  readonly role: 'primary' | 'observer';
  readonly network: NodeNetwork;
  readonly genesisHash: string;
  verifyIdentity(nowMs?: bigint): Promise<NodeIdentity>;
  getTip(nowMs?: bigint): Promise<NodeTip>;
  getUtxosAtAddress(address: string, asset?: string): Promise<readonly NodeUtxo[]>;
  resolveUtxos?(refs: readonly string[]): Promise<readonly NodeUtxo[]>;
  observeTx(txId: string, stateRef?: string, validToSlot?: string | null): Promise<NodeTxObservation>;
  submitTx?(signedCborHex: string, expectedTxId?: string): Promise<NodeSubmitResult>;
}

const DEFAULT_MAX_STALE_MS = 120_000n;
const DEFAULT_MAX_SLOT_SKEW = 2n;
const DEFAULT_MIN_CONFIRMATIONS = 3n;
const MAX_SIGNED_TX_HEX_LEN = 65_536;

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
  assertNoSecretFields(input);
  const { account, deployment } = verifyAccountManifest(
    input.accountManifest,
    input.deploymentManifest,
  );
  const mode = strictChoice(
    'withdraw',
    'close',
    'recovery_start',
    'recovery_finish',
    'recovery_cancel',
  )(input.mode);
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
    if (state.pending !== null) {
      throw new WarpPactV2Error('POLICY');
    }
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
    if (state.pending !== null) {
      throw new WarpPactV2Error('POLICY');
    }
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
    if (state.pending !== null) {
      throw new WarpPactV2Error('POLICY');
    }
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
    if (
      BigInt(validatedOwners.threshold) <= 0n ||
      BigInt(validatedOwners.threshold) > BigInt(validatedOwners.keys.length)
    ) {
      throw new WarpPactV2Error('INVALID');
    }
    action = { name: 'Start', newOwners: validatedOwners };
  } else if (mode === 'recovery_cancel') {
    if (state.pending === null) {
      throw new WarpPactV2Error('POLICY');
    }
    if (!sortedOwners.includes(signerKey)) {
      throw new WarpPactV2Error('SCOPE');
    }
    action = { name: 'Cancel' };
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

export function assertObserverReadOnly(observer: ReadOnlyNodePort): void {
  if (observer.role !== 'observer') {
    throw new WarpPactV2Error('SCOPE');
  }
  const raw = observer as unknown as Record<string, unknown>;
  if (typeof raw.submitTx === 'function' || typeof raw.sign === 'function' || typeof raw.signTx === 'function') {
    throw new WarpPactV2Error('SCOPE');
  }
}

export type DualAgreementResult = {
  readonly primaryTip: NodeTip;
  readonly observerTip: NodeTip | null;
  readonly agreedPoint: Point;
  readonly confidence: 'confirmed' | 'pending';
};

export async function verifyNodeFreshnessAndAgreement(options: {
  readonly primary: ReadOnlyNodePort;
  readonly observer?: ReadOnlyNodePort;
  readonly expectedNetwork: NodeNetwork;
  readonly expectedGenesis: string;
  readonly nowMs: bigint;
  readonly maxStaleMs?: bigint;
  readonly maxTipSlotSkew?: bigint;
}): Promise<DualAgreementResult> {
  const maxStaleMs = options.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
  const maxSkew = options.maxTipSlotSkew ?? DEFAULT_MAX_SLOT_SKEW;
  const expectedGenesis = hexHash(options.expectedGenesis);

  const primaryId = await options.primary.verifyIdentity(options.nowMs);
  if (primaryId.network !== options.expectedNetwork || primaryId.genesisHash !== expectedGenesis) {
    throw new WarpPactV2Error('SCOPE');
  }
  const primaryTip = await options.primary.getTip(options.nowMs);
  if (primaryTip.network !== options.expectedNetwork || primaryTip.genesisHash !== expectedGenesis) {
    throw new WarpPactV2Error('SCOPE');
  }
  const primaryAge = options.nowMs - BigInt(primaryTip.blockTimeMs);
  if (primaryAge > maxStaleMs) {
    throw new WarpPactV2Error('STALE');
  }

  if (!options.observer) {
    return {
      primaryTip,
      observerTip: null,
      agreedPoint: pointSchema(primaryTip.point),
      confidence: 'confirmed',
    };
  }

  assertObserverReadOnly(options.observer);
  const obsId = await options.observer.verifyIdentity(options.nowMs);
  if (obsId.network !== options.expectedNetwork || obsId.genesisHash !== expectedGenesis) {
    throw new WarpPactV2Error('SCOPE');
  }
  const observerTip = await options.observer.getTip(options.nowMs);
  if (observerTip.network !== options.expectedNetwork || observerTip.genesisHash !== expectedGenesis) {
    throw new WarpPactV2Error('SCOPE');
  }
  const obsAge = options.nowMs - BigInt(observerTip.blockTimeMs);
  if (obsAge > maxStaleMs) {
    throw new WarpPactV2Error('STALE');
  }

  const slotA = BigInt(primaryTip.point.slot);
  const slotB = BigInt(observerTip.point.slot);
  const diff = slotA >= slotB ? slotA - slotB : slotB - slotA;
  if (diff > maxSkew) {
    throw new WarpPactV2Error('STALE');
  }

  const agreedPoint = slotA <= slotB ? pointSchema(primaryTip.point) : pointSchema(observerTip.point);
  return {
    primaryTip,
    observerTip,
    agreedPoint,
    confidence: 'confirmed',
  };
}

export type DirectRecoverySessionDeps = {
  readonly primary: ReadOnlyNodePort;
  readonly observer?: ReadOnlyNodePort;
  readonly network: NodeNetwork;
  readonly deploymentManifest: DeploymentManifestV2;
  readonly accountManifest: AccountManifestV2;
  readonly decodeInlineDatum?: (inlineDatumHex: string) => State;
  readonly maxStaleMs?: bigint;
  readonly maxTipSlotSkew?: bigint;
  readonly minConfirmations?: bigint;
  readonly clock?: () => bigint;
};

export function createDirectRecoverySession(deps: DirectRecoverySessionDeps) {
  const { account, deployment } = verifyAccountManifest(
    deps.accountManifest,
    deps.deploymentManifest,
  );
  if (deps.observer) {
    assertObserverReadOnly(deps.observer);
  }
  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const minConfirmations = deps.minConfirmations ?? DEFAULT_MIN_CONFIRMATIONS;

  return {
    async prepareRecoveryPlan(input: {
      readonly signerKeyHash: string;
      readonly ownerDestinationAddress: string;
      readonly mode: RecoveryMode;
      readonly withdrawAsset?: { readonly policy: string; readonly name: string };
      readonly withdrawAmount?: string;
      readonly newOwners?: State['owners'];
      readonly assetFilter?: string;
      readonly fallbackState?: State;
    }): Promise<{
      readonly plan: RecoveryBuilderPlan;
      readonly utxo: NodeUtxo;
      readonly read: Read;
      readonly agreement: DualAgreementResult;
    }> {
      assertNoSecretFields(input);
      const nowMs = clock();
      const agreement = await verifyNodeFreshnessAndAgreement({
        primary: deps.primary,
        observer: deps.observer,
        expectedNetwork: deps.network,
        expectedGenesis: deployment.genesis,
        nowMs,
        maxStaleMs: deps.maxStaleMs,
        maxTipSlotSkew: deps.maxTipSlotSkew,
      });

      const utxos = await deps.primary.getUtxosAtAddress(account.address, input.assetFilter);
      const markerAssetSuffix = account.marker;
      const candidate =
        utxos.find((u) =>
          Object.keys(u.assets).some((unit) => unit.endsWith(markerAssetSuffix)) &&
          u.inlineDatumHex !== null,
        ) ?? utxos.find((u) => u.inlineDatumHex !== null);

      if (!candidate) {
        throw new WarpPactV2Error('ABSENT');
      }

      if (deps.observer) {
        const obsUtxos = await deps.observer.getUtxosAtAddress(account.address, input.assetFilter);
        const match = obsUtxos.find((u) => u.ref === candidate.ref);
        if (!match || match.inlineDatumHex !== candidate.inlineDatumHex) {
          throw new WarpPactV2Error('CONFLICT');
        }
      }

      let state: State;
      if (candidate.inlineDatumHex !== null && deps.decodeInlineDatum) {
        state = c.state(deps.decodeInlineDatum(candidate.inlineDatumHex));
      } else if (input.fallbackState !== undefined) {
        state = c.state(input.fallbackState);
      } else {
        throw new WarpPactV2Error('INVALID');
      }

      const utxoSlot = candidate.slot ?? agreement.agreedPoint.slot;
      const utxoBlock = candidate.block ?? agreement.agreedPoint.block;
      const depth = BigInt(agreement.agreedPoint.slot) >= BigInt(utxoSlot)
        ? BigInt(agreement.agreedPoint.slot) - BigInt(utxoSlot)
        : 0n;
      const confidence: Read['confidence'] =
        candidate.block !== null && depth >= minConfirmations ? 'confirmed' : 'pending';

      const read: Read = {
        state,
        ref: utxoRef(candidate.ref),
        point: pointSchema({ slot: utxoSlot, block: utxoBlock }),
        confidence,
      };

      const plan = buildOfflineRecoveryPlan({
        deploymentManifest: deployment,
        accountManifest: account,
        read,
        signerKeyHash: input.signerKeyHash,
        ownerDestinationAddress: input.ownerDestinationAddress,
        mode: input.mode,
        nowMs: nowMs.toString(),
        withdrawAsset: input.withdrawAsset,
        withdrawAmount: input.withdrawAmount,
        newOwners: input.newOwners,
      });

      return { plan, utxo: candidate, read, agreement };
    },

    async submitSignedRecoveryTx(input: {
      readonly signedTxCborHex: string;
      readonly expectedTxId?: string;
    }): Promise<{
      readonly outcome: NodeSubmitResult['outcome'];
      readonly txId: string | null;
      readonly submittedVia: 'direct-node-no-gateway';
      readonly tipSlot: string;
    }> {
      assertNoSecretFields(input);
      if (
        typeof input.signedTxCborHex !== 'string' ||
        input.signedTxCborHex.length === 0 ||
        input.signedTxCborHex.length > MAX_SIGNED_TX_HEX_LEN
      ) {
        invalidInput();
      }
      const cborHex = evenHex(input.signedTxCborHex);
      const expectedTxId =
        input.expectedTxId !== undefined ? hexHash(input.expectedTxId) : undefined;
      if (!deps.primary.submitTx) {
        throw new WarpPactV2Error('POLICY');
      }

      const nowMs = clock();
      const agreement = await verifyNodeFreshnessAndAgreement({
        primary: deps.primary,
        observer: deps.observer,
        expectedNetwork: deps.network,
        expectedGenesis: deployment.genesis,
        nowMs,
        maxStaleMs: deps.maxStaleMs,
        maxTipSlotSkew: deps.maxTipSlotSkew,
      });

      const submitRes = await deps.primary.submitTx(cborHex, expectedTxId);
      return {
        outcome: submitRes.outcome,
        txId: submitRes.txId ?? expectedTxId ?? null,
        submittedVia: 'direct-node-no-gateway',
        tipSlot: agreement.agreedPoint.slot,
      };
    },

    async observeRecoveryTx(txId: string, stateRef?: string): Promise<{
      readonly confirmed: boolean;
      readonly observation: NodeTxObservation;
    }> {
      const checkedTxId = hexHash(txId);
      const checkedRef = stateRef !== undefined ? utxoRef(stateRef) : undefined;
      const obs = await deps.primary.observeTx(checkedTxId, checkedRef);
      if (deps.observer) {
        assertObserverReadOnly(deps.observer);
        const obs2 = await deps.observer.observeTx(checkedTxId, checkedRef);
        if (obs.kind !== obs2.kind || obs.point.block !== obs2.point.block) {
          return { confirmed: false, observation: { ...obs, kind: 'unknown' } };
        }
      }
      const confirmed =
        obs.kind === 'included' &&
        obs.validContract === true &&
        BigInt(obs.depth) >= minConfirmations;
      return { confirmed, observation: obs };
    },
  };
}

export type HttpReadOnlyNodeConfig = {
  readonly name: string;
  readonly network: NodeNetwork;
  readonly genesisHash: string;
  readonly baseUrl: string;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchFn?: typeof fetch;
};

export function createHttpReadOnlyNodeAdapter(config: HttpReadOnlyNodeConfig): ReadOnlyNodePort {
  let parsed: URL;
  try {
    parsed = new URL(config.baseUrl);
  } catch {
    invalidInput();
  }
  const loopback =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]' ||
    parsed.hostname === '::1';
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.protocol !== 'https:' && !(config.allowLoopbackHttp && parsed.protocol === 'http:' && loopback))
  ) {
    invalidInput();
  }
  const baseUrl = parsed.href.replace(/\/$/, '');
  const fetchImpl = config.fetchFn ?? globalThis.fetch;
  const timeoutMs = config.timeoutMs ?? 12_000;
  const genesisHash = hexHash(config.genesisHash);

  async function getJson(path: string): Promise<unknown> {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', ...(config.headers ?? {}) },
    });
    if (!res.ok) {
      throw new WarpPactV2Error(res.status === 404 ? 'ABSENT' : 'STALE', null, true);
    }
    return res.json();
  }

  return {
    name: config.name,
    role: 'observer',
    network: config.network,
    genesisHash,
    async verifyIdentity(): Promise<NodeIdentity> {
      let raw: Record<string, unknown>;
      try {
        raw = (await getJson('/genesis')) as Record<string, unknown>;
      } catch (err) {
        if (!(err instanceof WarpPactV2Error && err.code === 'ABSENT')) throw err;
        raw = (await getJson('/health')) as Record<string, unknown>;
      }
      return {
        provider: config.name,
        kind: 'http-readonly',
        network: config.network,
        genesisHash: typeof raw.genesisHash === 'string' ? hexHash(raw.genesisHash) : genesisHash,
      };
    },
    async getTip(): Promise<NodeTip> {
      const raw = (await getJson('/blocks/latest')) as Record<string, unknown>;
      const block = hexHash(raw.hash);
      const slot = c.amount(String(raw.slot));
      const height = c.amount(String(raw.height ?? '0'));
      const timeSec = raw.time !== undefined ? BigInt(c.amount(String(raw.time))) * 1000n : BigInt(Date.now());
      return {
        provider: config.name,
        network: config.network,
        genesisHash,
        point: { slot, block },
        height,
        blockTimeMs: timeSec.toString(),
      };
    },
    async getUtxosAtAddress(address: string, asset?: string): Promise<readonly NodeUtxo[]> {
      const addr = encodeURIComponent(address);
      const suffix = asset ? `/${encodeURIComponent(asset)}` : '';
      const raw = (await getJson(`/addresses/${addr}/utxos${suffix}`)) as unknown[];
      if (!Array.isArray(raw)) throw new WarpPactV2Error('UNKNOWN', null, true);
      return raw.map((item) => {
        const u = item as Record<string, unknown>;
        const txHash = hexHash(u.tx_hash ?? u.txHash);
        const outputIndex = Number(u.output_index ?? u.outputIndex ?? 0);
        const amounts = Array.isArray(u.amount) ? (u.amount as Array<{ unit: string; quantity: string }>) : [];
        let lovelace = typeof u.lovelace === 'string' ? c.amount(u.lovelace) : '0';
        const assets: Record<string, string> = {};
        for (const a of amounts) {
          if (a.unit === 'lovelace') lovelace = c.amount(a.quantity);
          else assets[a.unit] = c.amount(a.quantity);
        }
        return {
          ref: `${txHash}#${outputIndex}`,
          txHash,
          outputIndex,
          address,
          lovelace,
          assets,
          inlineDatumHex: typeof u.inline_datum === 'string' ? evenHex(u.inline_datum) : null,
          datumHash: typeof u.data_hash === 'string' ? hexHash(u.data_hash) : null,
          block: typeof u.block === 'string' ? hexHash(u.block) : null,
          slot: u.slot !== undefined && u.slot !== null ? c.amount(String(u.slot)) : null,
        };
      });
    },
    async observeTx(txId: string): Promise<NodeTxObservation> {
      const checked = hexHash(txId);
      try {
        const raw = (await getJson(`/txs/${checked}`)) as Record<string, unknown>;
        return {
          kind: 'included',
          txId: checked,
          point: {
            slot: c.amount(String(raw.slot ?? '0')),
            block: hexHash(raw.block),
          },
          depth: c.amount(String(raw.confirmations ?? '0')),
          validContract: raw.valid_contract === undefined ? true : Boolean(raw.valid_contract),
        };
      } catch (err) {
        if (err instanceof WarpPactV2Error && err.code === 'ABSENT') {
          try {
            const obs = (await getJson(`/tx/${checked}`)) as Record<string, unknown>;
            if (obs.kind === 'included' && obs.point && typeof obs.point === 'object') {
              const pt = obs.point as Record<string, unknown>;
              return {
                kind: 'included',
                txId: checked,
                point: {
                  slot: c.amount(String(pt.slot ?? '0')),
                  block: hexHash(pt.block),
                },
                depth: c.amount(String(obs.depth ?? '0')),
                validContract: obs.success === null || obs.success === undefined ? true : Boolean(obs.success),
              };
            }
            return {
              kind: 'unseen',
              txId: checked,
              point: { slot: '0', block: '0'.repeat(64) },
              depth: '0',
              validContract: null,
            };
          } catch (obsErr) {
            if (obsErr instanceof WarpPactV2Error && obsErr.code === 'ABSENT') {
              return {
                kind: 'unseen',
                txId: checked,
                point: { slot: '0', block: '0'.repeat(64) },
                depth: '0',
                validContract: null,
              };
            }
            throw obsErr;
          }
        }
        throw err;
      }
    },
  };
}
