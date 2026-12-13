import * as c from '@warppact/contracts-v2';
import type { Action, Read, State } from '@warppact/contracts-v2';
import { mountV2, type WriteFormSnapshot } from './app.ts';
import {
  createGatewayReadClient,
  createOrgConsoleClient,
  createOwnerReceiptsClient,
  createOwnerTxClient,
  requestJsonBounded,
} from './clients.ts';
import type { NetworkKind } from './explorer.ts';
import type { PageContext } from './pages.ts';
import { computeBrowserPreview } from './preview.ts';
import {
  buildWebRecoveryPlan,
  fetchIndependentReadOnlyState,
  type RecoveryMode,
  type WebRecoveryPlan,
} from './recovery.ts';
import {
  outRefFromUtxoHex,
  plainAdaLovelaceFromUtxoHex,
  selectWalletInputs,
  signOwnerChallengeWithCip30,
  signTransactionWithCip30,
  submitTransactionWithCip30,
  applyWalletConnection,
  connectCip30Wallet,
  disconnectWalletFromRoster,
  discoverCip30Wallets,
  emptyWalletRoster,
  switchActiveWallet,
  type ConnectedCip30Wallet,
  type MultiWalletRoster,
} from './wallet.ts';
import {
  advanceWizardStep,
  buildGrantRevokeDraft,
  buildPolicyConfigureDraft,
  createWizardState,
  switchWizardWallet,
  updateWizardFields,
  validateOrgEnrollment,
  type MultiVaultWizardState,
  type VaultKind,
} from './wizard.ts';

type BrowserBootstrapConfig = {
  readonly network: NetworkKind;
  readonly genesis: string;
  readonly org: string;
  readonly orgName: string;
  readonly role: PageContext['role'];
  readonly gatewayConfigured?: boolean;
  readonly observerConfigured?: boolean;
  readonly ownerTxConfigured?: boolean;
  readonly initialState?: State | null;
  readonly initialContext?: Partial<PageContext>;
  readonly deploymentManifest?: unknown;
  readonly accountManifest?: unknown;
  readonly initialRead?: Read | null;
};

function readBootstrapConfig(): BrowserBootstrapConfig {
  const meta = document.querySelector('meta[name="warppact-v2-config"]');
  const fallback: BrowserBootstrapConfig = {
    network: 'preprod',
    genesis: '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',
    org: '22222222-2222-4222-8222-222222222222',
    orgName: 'WarpPact Ops',
    role: 'owner',
  };
  if (!meta) return fallback;
  const raw = meta.getAttribute('content');
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<BrowserBootstrapConfig>;
    return {
      ...fallback,
      ...parsed,
      network: parsed.network === 'devnet' ? 'devnet' : 'preprod',
    };
  } catch {
    return fallback;
  }
}

function downloadJsonFile(filename: string, rawJson: string): void {
  const blob = new Blob([rawJson], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function startBrowserConsoleV2(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const cfg = readBootstrapConfig();
  const orgClient = createOrgConsoleClient('/v2/api/org');
  const gatewayClient = createGatewayReadClient('/v2/api/gateway');
  const receiptsClient = createOwnerReceiptsClient('/v2/api/merchant');
  const ownerTxClient = createOwnerTxClient('/v2/api/owner/tx');

  let roster: MultiWalletRoster = emptyWalletRoster();
  let wizard: MultiVaultWizardState = createWizardState(cfg.org, cfg.genesis, 'none', []);
  let wizardErrors: readonly string[] = [];
  let walletActionMessage: string | null = null;
  let recoveryPlan: WebRecoveryPlan | null = null;
  let recoveryRead: Read | null = cfg.initialRead ?? null;
  let recoveryAccountManifest: Record<string, unknown> | null =
    cfg.accountManifest && typeof cfg.accountManifest === 'object'
      ? (cfg.accountManifest as Record<string, unknown>)
      : null;
  let currentRead: Read | null = cfg.initialRead ?? null;
  let recoveryMode: RecoveryMode = 'close';
  let recoveryDestination = '';
  let lastChallengeNonce: string | null = null;
  let mountedHandle: { readonly refresh: () => Promise<void> } | null = null;
  const activePollTimers = new Set<ReturnType<typeof setTimeout>>();

  let currentCtx: PageContext = {
    network: cfg.network,
    genesis: cfg.genesis,
    org: cfg.org,
    orgName: cfg.orgName,
    role: cfg.role,
    access: 'allowed',
    loadingState: 'ready',
    confidence:
      cfg.initialContext?.confidence ??
      cfg.initialRead?.confidence ??
      'unobserved',
    point: cfg.initialRead?.point ?? { slot: '0', block: '0'.repeat(64) },
    state: cfg.initialState ?? cfg.initialRead?.state ?? null,
    vaults: [],
    selectedVaultAccount: null,
    connectedWallets: [],
    pendingOps: [],
    operations: [],
    receipts: [],
    journalRows: [],
    agents: [],
    allocations: [],
    expenses: [],
    locks: [],
    pools: [],
    proposals: [],
    members: [{ user: 'owner@warppact.local', role: cfg.role, status: 'active' }],
    billingTier: 'free-self-host',
    previewResult: null,
    wizard,
    wizardErrors: [],
    signedConfirmation: null,
    vaultActionMessage: null,
    error: null,
    errorMessage: null,
    errorOpKind: null,
    nowMs: String(Date.now()),
    ...(cfg.initialContext ?? {}),
  };

  function syncWalletViewIntoCtx(): void {
    const cardano = (globalThis as { cardano?: unknown }).cardano;
    const availableWallets = discoverCip30Wallets(cardano);
    const activeKey = roster.active.kind === 'connected' ? roster.active.wallet.key : null;
    const connectedWallets = roster.connected.map((w) => ({
      key: w.wallet.key,
      name: w.wallet.name,
      keyHash: w.ownerKeyHash,
      active: w.wallet.key === activeKey,
    }));
    if (roster.active.kind === 'connected' && !recoveryDestination) {
      recoveryDestination = `60${roster.active.ownerKeyHash}`;
    }
    currentCtx = {
      ...currentCtx,
      availableWallets,
      connectedWallets,
      activeWalletStatus: roster.active.kind,
      walletActionMessage,
      wizard,
      wizardErrors,
      recoveryPlan,
      recoveryMode,
      recoveryDestination,
      nowMs: String(Date.now()),
    };
  }

  async function fetchVaultReadDirect(account: string): Promise<Read | null> {
    const scopePayload = {
      network: currentCtx.genesis,
      org: currentCtx.org,
      account,
      principal: currentCtx.org,
    };
    if (cfg.ownerTxConfigured) {
      try {
        const res = await ownerTxClient.readVault({ scope: scopePayload });
        if (res.data.found && res.data.read) {
          currentRead = res.data.read;
          return res.data.read;
        }
      } catch {
        // Fallback to independent observer below when configured.
      }
    }
    if (cfg.observerConfigured) {
      try {
        const obs = await fetchIndependentReadOnlyState('/v2/api/observer', {
          network: currentCtx.genesis,
          org: currentCtx.org,
          account,
        });
        currentRead = obs.read;
        return obs.read;
      } catch {
        return null;
      }
    }
    return null;
  }

  async function refreshFromBackend(): Promise<void> {
    const selectedAccount = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
    if (!selectedAccount) return;
    try {
      const directRead = await fetchVaultReadDirect(selectedAccount);
      if (directRead) {
        currentCtx = {
          ...currentCtx,
          loadingState: 'ready',
          error: null,
          errorMessage: null,
          errorOpKind: null,
          state: directRead.state,
          point: directRead.point,
          confidence: directRead.confidence,
        };
        return;
      }
      const bal = (await gatewayClient.balance({
        network: currentCtx.genesis,
        org: currentCtx.org,
        account: selectedAccount,
      })) as {
        readonly data: { readonly state: State };
        readonly point: { readonly slot: string; readonly block: string };
        readonly confidence: PageContext['confidence'];
      };
      currentCtx = {
        ...currentCtx,
        loadingState: 'ready',
        error: null,
        errorMessage: null,
        errorOpKind: null,
        state: bal.data.state,
        point: bal.point,
        confidence: bal.confidence,
      };
    } catch (err) {
      const failObj =
        err && typeof err === 'object' && 'toFailure' in err
          ? (err as { toFailure(): NonNullable<PageContext['error']> }).toFailure()
          : { code: 'UNKNOWN' as const, op: null, retryable: true };
      currentCtx = {
        ...currentCtx,
        loadingState: 'error',
        error: failObj,
        errorMessage: err instanceof Error ? err.message : 'Unable to read vault state from ledger.',
        errorOpKind: 'read',
      };
    }
  }

  async function submitSignedTxOnce(wallet: ConnectedCip30Wallet, signedTxCborHex: string): Promise<string> {
    const sub = await submitTransactionWithCip30(wallet.api, signedTxCborHex);
    if (sub.ok) {
      return sub.txHash;
    }
    if (sub.outcome === 'refused') {
      throw new Error(sub.reason);
    }
    const nodeRes = await ownerTxClient.submitSignedTx(signedTxCborHex);
    if (nodeRes.data.txId) {
      return nodeRes.data.txId;
    }
    throw new Error(`Submission returned ${nodeRes.data.outcome} without txId`);
  }

  async function waitForTxIncluded(
    txHash: string,
    maxWaitMs = 120_000,
    intervalMs = 3_000,
  ): Promise<{ readonly confirmed: boolean; readonly depth: string }> {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() <= deadline) {
      try {
        const obs = await ownerTxClient.observeTx(txHash);
        const depth = Number.parseInt(obs.data.depth ?? '0', 10);
        if (obs.data.kind === 'included' && Number.isFinite(depth) && depth >= 1) {
          return { confirmed: true, depth: String(depth) };
        }
      } catch {
        // Keep waiting until timeout while node indexes tx.
      }
      if (Date.now() + intervalMs > deadline) break;
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
    }
    return { confirmed: false, depth: '0' };
  }

  function schedulePendingConfirmationCheck(
    txHash: string,
    summaryMeta: {
      readonly actionName: string;
      readonly q: string;
      readonly fee: string;
      readonly networkFee: string;
      readonly attachment: string;
      readonly collateral: string;
      readonly reserveDelta: string;
      readonly account: string;
    },
  ): void {
    let attempts = 0;
    const poll = async (): Promise<void> => {
      attempts += 1;
      try {
        const obs = await ownerTxClient.observeTx(txHash);
        const depth = Number.parseInt(obs.data.depth ?? '0', 10);
        if (obs.data.kind === 'included' && Number.isFinite(depth) && depth >= 1) {
          const read = await fetchVaultReadDirect(summaryMeta.account);
          const resolvedPoint = obs.data.point ?? read?.point ?? currentCtx.point;
          currentCtx = {
            ...currentCtx,
            pendingOps: currentCtx.pendingOps.filter((op) => op.tx !== txHash),
            ...(resolvedPoint
              ? {
                  signedConfirmation: {
                    actionName: summaryMeta.actionName,
                    tx: txHash,
                    q: summaryMeta.q,
                    fee: summaryMeta.fee,
                    networkFee: summaryMeta.networkFee,
                    attachment: summaryMeta.attachment,
                    collateral: summaryMeta.collateral,
                    reserveDelta: summaryMeta.reserveDelta,
                    point: resolvedPoint,
                    asset: { policy: '', name: '' },
                  },
                }
              : {}),
            ...(read
              ? {
                  state: read.state,
                  point: read.point,
                  confidence: read.confidence,
                  policyDraftStatus:
                    summaryMeta.actionName === 'Configure' && currentCtx.policyDraftStatus
                      ? {
                          ...currentCtx.policyDraftStatus,
                          confirmationStatus:
                            read.confidence === 'confirmed'
                              ? 'Confirmed on-chain'
                              : 'Observed on-chain (awaiting 3-block confirmation)',
                        }
                      : currentCtx.policyDraftStatus,
                }
              : {}),
            vaultActionMessage: `${summaryMeta.actionName} tx ${txHash} observed on-chain (depth ${depth}).`,
          };
          await mountedHandle?.refresh();
          return;
        }
      } catch {
        // Ignore transient poll errors while waiting.
      }
      if (attempts < 40) {
        const timer = setTimeout(() => {
          activePollTimers.delete(timer);
          void poll();
        }, 5_000);
        if (typeof (timer as { unref?: () => void }).unref === 'function') {
          (timer as { unref: () => void }).unref();
        }
        activePollTimers.add(timer);
      }
    };
    const timer = setTimeout(() => {
      activePollTimers.delete(timer);
      void poll();
    }, 5_000);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    activePollTimers.add(timer);
  }

  function newIntentKey(): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async function requireWalletInputsForOwnerTx(wallet: ConnectedCip30Wallet): Promise<{
    readonly feeUtxosHex: readonly string[];
    readonly collateralUtxoHex: string;
  }> {
    const inputs = await selectWalletInputs(wallet.api);
    if (inputs.collateral.length === 0) {
      throw new Error(
        'CIP-30 wallet has no collateral UTxO from getCollateral(). Set collateral in your wallet; collateral is never used as a fee input.',
      );
    }
    if (inputs.utxos.length === 0) {
      throw new Error('CIP-30 wallet has no spendable non-collateral UTxOs for fees.');
    }
    return {
      feeUtxosHex: inputs.utxos,
      collateralUtxoHex: inputs.collateral[0],
    };
  }

  syncWalletViewIntoCtx();

  mountedHandle = mountV2(root, {
    getContext: () => {
      syncWalletViewIntoCtx();
      return currentCtx;
    },

    async onRetryRead() {
      await refreshFromBackend();
    },

    async onConnectWallet(walletKey) {
      const cardano = (globalThis as { cardano?: unknown }).cardano;
      const found = discoverCip30Wallets(cardano).find((w) => w.key === walletKey);
      if (!found) {
        walletActionMessage = `CIP-30 wallet ${walletKey} not detected.`;
        return;
      }
      const res = await connectCip30Wallet(cardano, found, currentCtx.network);
      roster = applyWalletConnection(roster, res);
      if (res.kind === 'connected') {
        walletActionMessage = null;
        wizard = switchWizardWallet(wizard, res.wallet.key, res.ownerKeyHash);
        recoveryDestination = `60${res.ownerKeyHash}`;
      } else if (res.kind === 'wrongNetwork') {
        walletActionMessage = `${found.name} is on mainnet. Switch wallet to ${currentCtx.network} testnet.`;
      } else if (res.kind === 'refused') {
        walletActionMessage = `${found.name} connection was refused. Nothing was shared.`;
      } else if (res.kind === 'unsupported') {
        walletActionMessage = `${found.name} address is not a testnet payment-key address.`;
      } else {
        walletActionMessage = `${found.name} disconnected or unavailable.`;
      }
    },

    async onSwitchWallet(walletKey) {
      roster = switchActiveWallet(roster, walletKey);
      if (roster.active.kind === 'connected') {
        wizard = switchWizardWallet(wizard, roster.active.wallet.key, roster.active.ownerKeyHash);
        recoveryDestination = `60${roster.active.ownerKeyHash}`;
        walletActionMessage = null;
      }
    },

    async onDisconnectWallet(walletKey) {
      roster = disconnectWalletFromRoster(roster, walletKey);
      walletActionMessage = null;
    },

    async onSelectVault(account) {
      currentCtx = { ...currentCtx, selectedVaultAccount: account };
      await refreshFromBackend();
    },

    async onWizardStep(direction, values) {
      wizard = updateWizardFields(wizard, {
        label: values['wp-v2-wiz-label'] ?? wizard.label,
        vaultType: ((values['wp-v2-wiz-type'] as VaultKind) || wizard.vaultType),
        initialPrincipalLovelace: values['wp-v2-wiz-principal'] ?? wizard.initialPrincipalLovelace,
        reserveLovelace: values['wp-v2-wiz-reserve'] ?? wizard.reserveLovelace,
      });
      const stepRes = advanceWizardStep(wizard, direction);
      wizard = stepRes.state;
      wizardErrors = stepRes.errors;
    },

    async onBrowserPreview(values) {
      const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
      let read: Read | null = currentRead;
      if (!read && account) {
        read = await fetchVaultReadDirect(account);
      }
      if (!read) {
        currentCtx = {
          ...currentCtx,
          previewResult: {
            permitted: false,
            code: 'INVALID',
            reason: 'No verified observer read loaded yet. Select an existing vault or retry read before running preview.',
            q: values['wp-v2-prev-amount'] ?? '0',
            fee: '0',
            debit: values['wp-v2-prev-amount'] ?? '0',
          },
        };
        return;
      }
      const nowMs = BigInt(Date.now());
      const merchantId =
        values['wp-v2-prev-merchant']?.trim() ||
        read.state.settings.merchants[0]?.id ||
        '';
      const grantId =
        values['wp-v2-prev-grant']?.trim() ||
        read.state.grants[0]?.id ||
        '';
      const q = values['wp-v2-prev-amount']?.trim() || '2000000';
      if (!/^[a-f0-9]{64}$/.test(merchantId) || !/^[a-f0-9]{64}$/.test(grantId)) {
        currentCtx = {
          ...currentCtx,
          previewResult: {
            permitted: false,
            code: 'INVALID',
            reason: 'Specify a valid 64-hex merchant ID and 64-hex grant ID for preview.',
            q,
            fee: '0',
            debit: q,
          },
        };
        return;
      }
      const intentVal = c.intent({
        key: newIntentKey(),
        rail: 'direct',
        merchant: merchantId,
        asset: { policy: '', name: '' },
        q,
        resource: null,
        quoteId: null,
      });

      let networkFee = String(210_000n + BigInt(read.state.grants.length) * 15_000n);
      let attachment = '0';
      let collateral = read.state.grants.find((g) => g.id === grantId)?.rules[0]?.maxCollateral ?? '5000000';
      let lowerMs = nowMs.toString();
      let upperMs = (nowMs + 60_000n).toString();

      if (account && cfg.gatewayConfigured) {
        try {
          const gwRes = (await gatewayClient.preview(
            { network: currentCtx.genesis, org: currentCtx.org, account },
            intentVal,
          )) as {
            readonly preview?: {
              readonly networkFee?: string;
              readonly attachment?: string;
              readonly collateral?: string;
              readonly upper?: string;
            };
          };
          if (gwRes.preview) {
            if (gwRes.preview.networkFee) networkFee = gwRes.preview.networkFee;
            if (gwRes.preview.attachment) attachment = gwRes.preview.attachment;
            if (gwRes.preview.collateral) collateral = gwRes.preview.collateral;
            if (gwRes.preview.upper) upperMs = gwRes.preview.upper;
          }
        } catch {
          // Local deterministic evaluation still uses verified real read.ref and dynamic intent key.
        }
      }

      const result = computeBrowserPreview({
        read,
        intent: intentVal,
        grantId,
        lowerMs,
        upperMs,
        networkFee,
        attachment,
        collateral,
      });
      currentCtx = {
        ...currentCtx,
        state: read.state,
        point: read.point,
        confidence: read.confidence,
        previewResult: result,
      };
    },

    async onFetchOwnerReceipts() {
      if (roster.active.kind !== 'connected') {
        currentCtx = {
          ...currentCtx,
          ownerReceiptsError: 'Connect the vault owner CIP-30 wallet first to authorize owner receipts.',
        };
        return;
      }
      const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
      if (!account) {
        currentCtx = { ...currentCtx, ownerReceiptsError: 'Select a vault before fetching owner receipts.' };
        return;
      }
      try {
        const scope = c.scope({
          network: currentCtx.genesis,
          org: currentCtx.org,
          account,
          principal: '77777777-7777-4777-8777-777777777777',
        });
        const challenge = await receiptsClient.requestChallenge(
          scope,
          roster.active.ownerKeyHash,
          location.origin,
        );
        const signed = await signOwnerChallengeWithCip30(
          roster.active.api,
          roster.active.changeAddressHex,
          challenge.messageHex,
          challenge.nonce,
        );
        if (!signed.ok) {
          currentCtx = { ...currentCtx, ownerReceiptsError: signed.reason };
          return;
        }
        lastChallengeNonce = challenge.nonce;
        const list = await receiptsClient.listReceipts(scope, signed.proof, location.origin, 50);
        currentCtx = { ...currentCtx, ownerReceipts: list, ownerReceiptsError: null };
      } catch (err) {
        currentCtx = {
          ...currentCtx,
          ownerReceiptsError: err instanceof Error ? err.message : 'Failed to load owner receipts.',
        };
      }
    },

    async onDownloadOwnerReceipt(quoteId) {
      if (roster.active.kind !== 'connected') return;
      const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
      if (!account) return;
      try {
        const scope = c.scope({
          network: currentCtx.genesis,
          org: currentCtx.org,
          account,
          principal: '77777777-7777-4777-8777-777777777777',
        });
        const challenge = await receiptsClient.requestChallenge(
          scope,
          roster.active.ownerKeyHash,
          location.origin,
        );
        const signed = await signOwnerChallengeWithCip30(
          roster.active.api,
          roster.active.changeAddressHex,
          challenge.messageHex,
          challenge.nonce,
        );
        if (!signed.ok) {
          currentCtx = { ...currentCtx, ownerReceiptsError: signed.reason };
          return;
        }
        void lastChallengeNonce;
        const dl = await receiptsClient.downloadSignedReceipt(
          currentCtx.genesis,
          quoteId,
          signed.proof,
          location.origin,
        );
        downloadJsonFile(dl.filename, dl.rawJson);
      } catch (err) {
        currentCtx = {
          ...currentCtx,
          ownerReceiptsError: err instanceof Error ? err.message : 'Signed receipt download failed.',
        };
      }
    },

    async onBuildRecoveryPlan(values) {
      recoveryMode = (values['wp-v2-rec-mode'] as RecoveryMode) || 'close';
      recoveryDestination =
        values['wp-v2-rec-dest']?.trim() ||
        (roster.active.kind === 'connected' ? `60${roster.active.ownerKeyHash}` : '');
      const withdrawAmount = values['wp-v2-rec-amount']?.trim() || '10000000';
      const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;

      try {
        let read: Read | null = null;
        if (account) {
          read = await fetchVaultReadDirect(account);
        }
        if (!read && cfg.initialRead) {
          read = cfg.initialRead;
        }
        if (!read) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'ABSENT', op: null, retryable: false },
            errorMessage:
              'Missing verified ledger read (state, ref, point, confidence) from independent observer. Cannot fabricate recovery inputs.',
            errorOpKind: 'read',
          };
          return;
        }
        const deploymentManifest = cfg.deploymentManifest;
        const accountManifest = cfg.accountManifest;
        const missingFields: string[] = [];
        if (!deploymentManifest || typeof deploymentManifest !== 'object') {
          missingFields.push('deploymentManifest (sha, genesis, imageDigests, blueprintDigest, scriptHashes)');
        }
        if (!accountManifest || typeof accountManifest !== 'object') {
          missingFields.push('accountManifest (seed, ownerSetHash, artifactDigest, creationTx)');
        }
        if (missingFields.length > 0) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'ABSENT', op: null, retryable: false },
            errorMessage: `Refusing recovery plan with missing verified manifest fields: ${missingFields.join('; ')}.`,
            errorOpKind: 'write',
          };
          return;
        }

        const signerKeyHash =
          roster.active.kind === 'connected'
            ? roster.active.ownerKeyHash
            : read.state.owners.keys[0];
        const ownerDest = recoveryDestination || `60${signerKeyHash}`;
        const res = await requestJsonBounded<WebRecoveryPlan>(
          '/v2/api/recovery/plan',
          {
            method: 'POST',
            body: {
              deploymentManifest,
              accountManifest,
              read,
              signerKeyHash,
              ownerDestinationAddress: ownerDest,
              mode: recoveryMode,
              nowMs: String(Date.now()),
              ...(recoveryMode === 'withdraw' ? { withdrawAmount } : {}),
            },
          },
          { readRetries: 0 },
        ).catch(() => ({
          data: buildWebRecoveryPlan({
            deploymentManifest,
            accountManifest,
            read: read!,
            signerKeyHash,
            ownerDestinationAddress: ownerDest,
            mode: recoveryMode,
            nowMs: String(Date.now()),
            ...(recoveryMode === 'withdraw' ? { withdrawAmount } : {}),
          }),
        }));
        recoveryRead = read;
        recoveryAccountManifest = accountManifest as Record<string, unknown>;
        recoveryPlan = res.data;
        currentCtx = {
          ...currentCtx,
          loadingState: 'ready',
          error: null,
          errorMessage: null,
          recoveryPlan,
        };
      } catch (err) {
        const failObj =
          err && typeof err === 'object' && 'toFailure' in err
            ? (err as { toFailure(): NonNullable<PageContext['error']> }).toFailure()
            : { code: 'POLICY' as const, op: null, retryable: false };
        currentCtx = {
          ...currentCtx,
          loadingState: 'error',
          error: failObj,
          errorMessage: err instanceof Error ? err.message : 'Recovery plan validation failed.',
          errorOpKind: 'write',
        };
      }
    },

    async onWriteAction(actionId, _route, values = {}) {
      if (actionId === 'wp-v2-enroll-org') {
        const name = values['wp-v2-enroll-name'] ?? currentCtx.orgName;
        const network = values['wp-v2-enroll-network'] ?? currentCtx.genesis;
        const ownerKeyHash =
          roster.active.kind === 'connected'
            ? roster.active.ownerKeyHash
            : currentCtx.connectedWallets[0]?.keyHash ?? '';
        const check = validateOrgEnrollment({ name, network, ownerKeyHash });
        if (!check.ok) {
          currentCtx = { ...currentCtx, enrollMessage: check.errors.join(' ') };
          return;
        }
        try {
          const enrolled = await orgClient.enrollOrg(check.payload.name, check.payload.network);
          currentCtx = {
            ...currentCtx,
            org: enrolled.org,
            orgName: enrolled.name,
            enrollMessage: `Enrolled organization ${enrolled.name} (${enrolled.org}) with owner role.`,
          };
        } catch (err) {
          currentCtx = {
            ...currentCtx,
            enrollMessage: err instanceof Error ? err.message : 'Organization enrollment refused.',
          };
        }
        return;
      }

      if (actionId === 'wp-v2-vault-create') {
        if (roster.active.kind !== 'connected') {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'AUTH', op: null, retryable: false },
            errorMessage: 'Connect a Preprod CIP-30 owner wallet before creating a vault.',
            errorOpKind: 'write',
          };
          return;
        }
        const wallet = roster.active;
        const wizUpdated = updateWizardFields(wizard, {
          label: values['wp-v2-wiz-label'] ?? wizard.label,
          vaultType: ((values['wp-v2-wiz-type'] as VaultKind) || wizard.vaultType),
          initialPrincipalLovelace: values['wp-v2-wiz-principal'] ?? wizard.initialPrincipalLovelace,
          reserveLovelace: values['wp-v2-wiz-reserve'] ?? wizard.reserveLovelace,
        });
        wizard = wizUpdated;
        try {
          const walletInputs = await selectWalletInputs(wallet.api);
          if (walletInputs.collateral.length === 0) {
            throw new Error(
              'CIP-30 wallet has no collateral UTxO from getCollateral(). Collateral is required and never used for fees.',
            );
          }
          const plainCandidates = walletInputs.utxos
            .map((hex) => ({
              hex,
              ref: outRefFromUtxoHex(hex),
              lovelace: plainAdaLovelaceFromUtxoHex(hex),
            }))
            .filter((u): u is { readonly hex: string; readonly ref: string; readonly lovelace: bigint } =>
              u.ref !== null && u.lovelace !== null,
            )
            .sort((a, b) => (a.lovelace < b.lovelace ? -1 : a.lovelace > b.lovelace ? 1 : 0));

          const viableSeed = plainCandidates.find((u) => u.lovelace >= 1_500_000n) ?? plainCandidates[0];
          if (!viableSeed || walletInputs.utxos.filter((hex) => hex !== viableSeed.hex).length === 0) {
            throw new Error(
              'Creating a vault requires at least two spendable UTxOs (plus collateral) so the seed output stays unspent while publishing the core script first.',
            );
          }
          const seedUtxoHex = viableSeed.hex;
          const publishFeeUtxosHex = walletInputs.utxos.filter((hex) => hex !== seedUtxoHex);
          const owners = { threshold: '1', keys: [wallet.ownerKeyHash] };
          const placeholderScope = {
            network: currentCtx.genesis,
            org: currentCtx.org,
            account: '00'.repeat(28),
            principal: currentCtx.org,
          };

          const pubRes = await ownerTxClient.buildAndSignPublishScript(
            wallet,
            {
              scope: placeholderScope,
              seedUtxoHex,
              owners,
              feeUtxosHex: publishFeeUtxosHex,
              collateralUtxoHex: walletInputs.collateral[0],
              changeAddress: wallet.changeAddressHex,
              signerKeyHashes: [wallet.ownerKeyHash],
            },
            true,
          );

          const pubTxHash = await submitSignedTxOnce(wallet, pubRes.assembled.signedTxCborHex);
          currentCtx = {
            ...currentCtx,
            loadingState: 'ready',
            error: null,
            errorMessage: null,
            confidence: 'pending',
            pendingOps: [
              ...currentCtx.pendingOps,
              {
                id: newIntentKey(),
                status: 'submitted',
                tx: pubTxHash,
                delivery: 'none',
                receiptId: null,
              },
            ],
            vaultActionMessage: `Step 1/2: Core script publish tx ${pubTxHash} submitted (pending). Waiting for confirmation before building Create; seed ${pubRes.built.seedRef} remains unspent.`,
          };
          await mountedHandle?.refresh();

          const pubConfirm = await waitForTxIncluded(pubTxHash);
          if (!pubConfirm.confirmed) {
            currentCtx = {
              ...currentCtx,
              vaultActionMessage: `Step 1/2 tx ${pubTxHash} still pending confirmation. Seed ${pubRes.built.seedRef} stayed unspent; retry Create once confirmed (ref ${pubTxHash}#0).`,
            };
            return;
          }

          const postPubInputs = await selectWalletInputs(wallet.api);
          const createCollateralHex = postPubInputs.collateral[0] ?? walletInputs.collateral[0];
          const createFeeUtxosHex = postPubInputs.utxos.filter((hex) => hex !== seedUtxoHex);
          if (createFeeUtxosHex.length === 0) {
            createFeeUtxosHex.push(...publishFeeUtxosHex);
          }

          const initialState = c.state({
            version: '0',
            nonce: '0',
            owners,
            recovery: null,
            paused: false,
            reserve: wizUpdated.reserveLovelace,
            balances: [
              {
                asset: { policy: '', name: '' },
                principal: wizUpdated.initialPrincipalLovelace,
                accrued: '0',
              },
            ],
            settings: {
              vaultRules: [],
              merchants: [],
              deniedAddresses: [],
              fee: {
                bps: '0',
                destination: `60${wallet.ownerKeyHash}`,
                thresholdByAsset: [],
              },
              approvalOwners: owners,
            },
            grants: [],
            counters: [],
            pending: null,
          });

          const createdAccount = pubRes.built.scriptHash;
          const createScope = {
            network: currentCtx.genesis,
            org: currentCtx.org,
            account: createdAccount,
            principal: currentCtx.org,
          };

          const createRes = await ownerTxClient.buildAndSignWithWallet(
            wallet,
            {
              scope: createScope,
              read: null,
              action: { name: 'Create' },
              initialState,
              seedUtxoHex,
              referenceScriptRef: pubRes.built.proposedReferenceScriptRef,
              feeUtxosHex: createFeeUtxosHex,
              collateralUtxoHex: createCollateralHex,
              changeAddress: wallet.changeAddressHex,
              signerKeyHashes: [wallet.ownerKeyHash],
              role: 'owner',
            },
            true,
          );

          const createTxHash = await submitSignedTxOnce(wallet, createRes.assembled.signedTxCborHex);

          try {
            await orgClient.registerVault(
              { network: currentCtx.genesis, org: currentCtx.org },
              {
                account: createdAccount,
                vaultType: wizUpdated.vaultType,
                address: pubRes.built.scriptAddress,
                creationTx: createTxHash,
                ownerSetHash: pubRes.built.initialOwnersHash32,
                marker: '575032',
                label: wizUpdated.label,
                seedRef: pubRes.built.seedRef,
                genesis32: pubRes.built.genesis32,
                initialOwnersHash32: pubRes.built.initialOwnersHash32,
                referenceScriptRef: pubRes.built.proposedReferenceScriptRef,
              },
            );
          } catch {
            // Vault registration in org API is optional if human session is not signed in.
          }

          currentCtx = {
            ...currentCtx,
            loadingState: 'ready',
            error: null,
            errorMessage: null,
            selectedVaultAccount: createdAccount,
            confidence: 'pending',
            pendingOps: [
              ...currentCtx.pendingOps.filter((op) => op.tx !== pubTxHash),
              {
                id: newIntentKey(),
                status: 'submitted',
                tx: createTxHash,
                delivery: 'none',
                receiptId: null,
              },
            ],
            vaults: [
              ...currentCtx.vaults.filter((v) => v.account !== createdAccount),
              {
                account: createdAccount,
                label: wizUpdated.label,
                vaultType: wizUpdated.vaultType,
                address: pubRes.built.scriptAddress,
                creationTx: createTxHash,
                version: '1',
              },
            ],
            vaultActionMessage: `Step 2/2: Vault Create tx ${createTxHash} submitted (pending confirmation). Network fee=${createRes.built.draft.preview.networkFee}. Never marked confirmed until settled on-chain.`,
          };

          schedulePendingConfirmationCheck(createTxHash, {
            actionName: 'Create',
            q: wizUpdated.initialPrincipalLovelace,
            fee: createRes.built.draft.preview.fee,
            networkFee: createRes.built.draft.preview.networkFee,
            attachment: createRes.built.draft.preview.attachment,
            collateral: createRes.built.draft.preview.collateral,
            reserveDelta: wizUpdated.reserveLovelace,
            account: createdAccount,
          });
        } catch (err) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'POLICY', op: null, retryable: false },
            errorMessage: err instanceof Error ? err.message : 'Vault creation failed.',
            vaultActionMessage: err instanceof Error ? err.message : 'Vault creation failed.',
            errorOpKind: 'write',
          };
        }
        return;
      }

      if (actionId === 'wp-v2-vault-fund' || actionId === 'wp-v2-vault-withdraw' || actionId === 'wp-v2-vault-close') {
        if (roster.active.kind !== 'connected') {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'AUTH', op: null, retryable: false },
            errorMessage: 'Connect the vault owner CIP-30 wallet first.',
            errorOpKind: 'write',
          };
          return;
        }
        const wallet = roster.active;
        const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
        if (!account) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'ABSENT', op: null, retryable: false },
            errorMessage: 'Select a vault before submitting owner transactions.',
            errorOpKind: 'write',
          };
          return;
        }
        try {
          const read = await fetchVaultReadDirect(account);
          if (!read) {
            throw new Error('Cannot load verified on-chain vault UTxO state from observer.');
          }
          const { feeUtxosHex, collateralUtxoHex } = await requireWalletInputsForOwnerTx(wallet);
          const amount = values['wp-v2-vault-amount']?.trim() || '10000000';
          const action: Action =
            actionId === 'wp-v2-vault-fund'
              ? { name: 'Fund', asset: { policy: '', name: '' }, q: amount }
              : actionId === 'wp-v2-vault-withdraw'
                ? { name: 'Withdraw', asset: { policy: '', name: '' }, q: amount }
                : { name: 'Close' };

          const scopePayload = {
            network: currentCtx.genesis,
            org: currentCtx.org,
            account,
            principal: currentCtx.org,
          };

          const builtSigned = await ownerTxClient.buildAndSignWithWallet(
            wallet,
            {
              scope: scopePayload,
              read,
              action,
              feeUtxosHex,
              collateralUtxoHex,
              changeAddress: wallet.changeAddressHex,
              signerKeyHashes: [wallet.ownerKeyHash],
              role: 'owner',
            },
            true,
          );

          const txHash = await submitSignedTxOnce(wallet, builtSigned.assembled.signedTxCborHex);
          currentCtx = {
            ...currentCtx,
            loadingState: 'ready',
            error: null,
            errorMessage: null,
            confidence: 'pending',
            pendingOps: [
              ...currentCtx.pendingOps,
              {
                id: newIntentKey(),
                status: 'submitted',
                tx: txHash,
                delivery: 'none',
                receiptId: null,
              },
            ],
            vaultActionMessage: `${action.name} tx ${txHash} submitted (pending confirmation). Network fee=${builtSigned.built.draft.preview.networkFee}.`,
          };
          schedulePendingConfirmationCheck(txHash, {
            actionName: action.name,
            q: builtSigned.built.draft.preview.q,
            fee: builtSigned.built.draft.preview.fee,
            networkFee: builtSigned.built.draft.preview.networkFee,
            attachment: builtSigned.built.draft.preview.attachment,
            collateral: builtSigned.built.draft.preview.collateral,
            reserveDelta: '0',
            account,
          });
        } catch (err) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'POLICY', op: null, retryable: false },
            errorMessage: err instanceof Error ? err.message : 'Owner vault action failed.',
            vaultActionMessage: err instanceof Error ? err.message : 'Owner vault action failed.',
            errorOpKind: 'write',
          };
        }
        return;
      }

      if (actionId === 'wp-v2-policy-grant' || actionId === 'wp-v2-policy-revoke') {
        const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
        let read = currentRead;
        if (!read && account) {
          read = await fetchVaultReadDirect(account);
        }
        if (!read || !account) {
          currentCtx = {
            ...currentCtx,
            policyDraftStatus: {
              valid: false,
              confirmationStatus: 'Observer read missing',
              message: 'Select a vault and load its verified on-chain state before modifying policy.',
            },
          };
          return;
        }
        const grantId = values['wp-v2-pol-grant-id'] ?? read.state.grants[0]?.id ?? '';
        const draftRes =
          actionId === 'wp-v2-policy-revoke'
            ? buildGrantRevokeDraft(read.state, grantId)
            : (() => {
                const nowMs = BigInt(Date.now());
                return buildPolicyConfigureDraft(read.state, {
                  grantId,
                  delegateKeyHash: values['wp-v2-pol-delegate'] ?? '',
                  singleCapLovelace: values['wp-v2-pol-single'] ?? '0',
                  totalCapLovelace: values['wp-v2-pol-total'] ?? '0',
                  startMs: nowMs.toString(),
                  endMs: (nowMs + 7n * 86400000n).toString(),
                });
              })();

        if (!draftRes.ok) {
          currentCtx = {
            ...currentCtx,
            policyDraftStatus: {
              valid: false,
              confirmationStatus:
                actionId === 'wp-v2-policy-revoke' ? 'Revocation blocked' : 'Policy update rejected',
              message: draftRes.errors.join(' '),
            },
          };
          return;
        }

        if (roster.active.kind !== 'connected') {
          currentCtx = {
            ...currentCtx,
            policyDraftStatus: {
              valid: false,
              confirmationStatus: 'Owner wallet required',
              message: 'Connect the owner CIP-30 wallet to build, sign, and submit Configure.',
            },
          };
          return;
        }

        try {
          const wallet = roster.active;
          const { feeUtxosHex, collateralUtxoHex } = await requireWalletInputsForOwnerTx(wallet);
          const builtSigned = await ownerTxClient.buildAndSignWithWallet(
            wallet,
            {
              scope: {
                network: currentCtx.genesis,
                org: currentCtx.org,
                account,
                principal: currentCtx.org,
              },
              read,
              action: {
                name: 'Configure',
                settings: read.state.settings,
                grants: draftRes.nextGrants,
                paused: draftRes.paused,
              },
              feeUtxosHex,
              collateralUtxoHex,
              changeAddress: wallet.changeAddressHex,
              signerKeyHashes: [wallet.ownerKeyHash],
              role: 'owner',
            },
            true,
          );

          const txHash = await submitSignedTxOnce(wallet, builtSigned.assembled.signedTxCborHex);
          currentCtx = {
            ...currentCtx,
            confidence: 'pending',
            pendingOps: [
              ...currentCtx.pendingOps,
              {
                id: newIntentKey(),
                status: 'submitted',
                tx: txHash,
                delivery: 'none',
                receiptId: null,
              },
            ],
            policyDraftStatus: {
              valid: true,
              confirmationStatus: 'Submitted (pending on-chain confirmation; not active until confirmed)',
              message: `Configure tx ${txHash} submitted for v${draftRes.check.nextVersion} (fee=${builtSigned.built.draft.preview.networkFee}); spend counters preserved.`,
            },
          };
          schedulePendingConfirmationCheck(txHash, {
            actionName: 'Configure',
            q: builtSigned.built.draft.preview.q,
            fee: builtSigned.built.draft.preview.fee,
            networkFee: builtSigned.built.draft.preview.networkFee,
            attachment: builtSigned.built.draft.preview.attachment,
            collateral: builtSigned.built.draft.preview.collateral,
            reserveDelta: '0',
            account,
          });
        } catch (err) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'POLICY', op: null, retryable: false },
            errorMessage: err instanceof Error ? err.message : 'Configure transaction failed.',
            policyDraftStatus: {
              valid: false,
              confirmationStatus: 'Configure failed',
              message: err instanceof Error ? err.message : 'Configure transaction failed.',
            },
            errorOpKind: 'write',
          };
        }
        return;
      }

      if (actionId === 'wp-v2-recovery-execute') {
        if (roster.active.kind !== 'connected') {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'AUTH', op: null, retryable: false },
            errorMessage: 'Connect the owner CIP-30 wallet before executing recovery.',
            errorOpKind: 'write',
          };
          return;
        }
        if (!recoveryPlan) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'ABSENT', op: null, retryable: false },
            errorMessage: 'Build and verify the gateway-off recovery plan first.',
            errorOpKind: 'write',
          };
          return;
        }
        const account = currentCtx.selectedVaultAccount ?? currentCtx.vaults[0]?.account;
        const read = recoveryRead ?? currentRead;
        if (!account || !read) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'ABSENT', op: null, retryable: false },
            errorMessage: 'Missing verified vault account or observer Read for recovery execution.',
            errorOpKind: 'write',
          };
          return;
        }

        try {
          const wallet = roster.active;
          const { feeUtxosHex, collateralUtxoHex } = await requireWalletInputsForOwnerTx(wallet);
          const actionName = recoveryPlan.envelope.action.name;
          const role = actionName === 'Start' || actionName === 'Finish' ? 'recovery' : 'owner';

          const explicitManifest =
            recoveryAccountManifest &&
            typeof recoveryAccountManifest.seed === 'string' &&
            typeof recoveryAccountManifest.network === 'string' &&
            typeof recoveryAccountManifest.ownerSetHash === 'string'
              ? {
                  seedRef: recoveryAccountManifest.seed,
                  genesis32: recoveryAccountManifest.network,
                  initialOwnersHash32: recoveryAccountManifest.ownerSetHash,
                  referenceScriptRef:
                    typeof recoveryAccountManifest.referenceScriptRef === 'string'
                      ? recoveryAccountManifest.referenceScriptRef
                      : null,
                }
              : undefined;

          const builtSigned = await ownerTxClient.buildAndSignWithWallet(
            wallet,
            {
              scope: {
                network: currentCtx.genesis,
                org: currentCtx.org,
                account,
                principal: currentCtx.org,
              },
              read,
              action: recoveryPlan.envelope.action,
              feeUtxosHex,
              collateralUtxoHex,
              changeAddress: wallet.changeAddressHex,
              signerKeyHashes: [wallet.ownerKeyHash],
              role,
              ...(explicitManifest ? { manifest: explicitManifest } : {}),
            },
            true,
          );

          const txHash = await submitSignedTxOnce(wallet, builtSigned.assembled.signedTxCborHex);
          currentCtx = {
            ...currentCtx,
            loadingState: 'ready',
            error: null,
            errorMessage: null,
            pendingOps: [
              ...currentCtx.pendingOps,
              {
                id: newIntentKey(),
                status: 'submitted',
                tx: txHash,
                delivery: 'none',
                receiptId: null,
              },
            ],
            confidence: 'pending',
            vaultActionMessage: `Gateway-off ${actionName} tx ${txHash} assembled and submitted (pending confirmation).`,
          };
          schedulePendingConfirmationCheck(txHash, {
            actionName,
            q: builtSigned.built.draft.preview.q,
            fee: builtSigned.built.draft.preview.fee,
            networkFee: builtSigned.built.draft.preview.networkFee,
            attachment: builtSigned.built.draft.preview.attachment,
            collateral: builtSigned.built.draft.preview.collateral,
            reserveDelta: '0',
            account,
          });
        } catch (err) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: {
              code: err instanceof Error && /unknown|ambiguous/i.test(err.message) ? 'UNKNOWN' : 'POLICY',
              op: null,
              retryable: err instanceof Error && /unknown|ambiguous/i.test(err.message),
            },
            errorMessage: err instanceof Error ? err.message : 'Recovery execution failed.',
            errorOpKind: 'write',
          };
        }
      }
    },
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => startBrowserConsoleV2());
}
