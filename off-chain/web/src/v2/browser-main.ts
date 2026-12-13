import * as c from '@warppact/contracts-v2';
import type { Read, State } from '@warppact/contracts-v2';
import { mountV2, type WriteFormSnapshot } from './app.ts';
import {
  createGatewayReadClient,
  createOrgConsoleClient,
  createOwnerReceiptsClient,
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
  signOwnerChallengeWithCip30,
  signTransactionWithCip30,
  submitTransactionWithCip30,
  applyWalletConnection,
  connectCip30Wallet,
  disconnectWalletFromRoster,
  discoverCip30Wallets,
  emptyWalletRoster,
  switchActiveWallet,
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

  let roster: MultiWalletRoster = emptyWalletRoster();
  let wizard: MultiVaultWizardState = createWizardState(cfg.org, cfg.genesis, 'none', []);
  let wizardErrors: readonly string[] = [];
  let walletActionMessage: string | null = null;
  let recoveryPlan: WebRecoveryPlan | null = null;
  let recoveryMode: RecoveryMode = 'close';
  let recoveryDestination = '';
  let lastChallengeNonce: string | null = null;

  let currentCtx: PageContext = {
    network: cfg.network,
    genesis: cfg.genesis,
    org: cfg.org,
    orgName: cfg.orgName,
    role: cfg.role,
    access: 'allowed',
    loadingState: 'ready',
    confidence: 'confirmed',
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
    error: null,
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

  async function refreshFromBackend(): Promise<void> {
    const selectedAccount = currentCtx.selectedVaultAccount;
    if (!selectedAccount) return;
    try {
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
        errorOpKind: 'read',
      };
    }
  }

  syncWalletViewIntoCtx();

  mountV2(root, {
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
      if (!currentCtx.state) {
        currentCtx = {
          ...currentCtx,
          previewResult: {
            permitted: false,
            code: 'INVALID',
            reason: 'Load a confirmed vault state before running policy preview.',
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
        currentCtx.state.settings.merchants[0]?.id ||
        '55'.repeat(32);
      const grantId =
        values['wp-v2-prev-grant']?.trim() ||
        currentCtx.state.grants[0]?.id ||
        '33'.repeat(32);
      const q = values['wp-v2-prev-amount']?.trim() || '2000000';
      const intentVal = c.intent({
        key: '11111111-1111-4111-8111-111111111111',
        rail: 'direct',
        merchant: merchantId,
        asset: { policy: '', name: '' },
        q,
        resource: null,
        quoteId: null,
      });
      const result = computeBrowserPreview({
        read: {
          state: currentCtx.state,
          ref: `${'ab'.repeat(32)}#0`,
          point: currentCtx.point ?? { slot: '0', block: '0'.repeat(64) },
          confidence: currentCtx.confidence,
        },
        intent: intentVal,
        grantId,
        lowerMs: nowMs.toString(),
        upperMs: (nowMs + 60000n).toString(),
        networkFee: '220000',
        attachment: '0',
        collateral: '5000000',
      });
      currentCtx = { ...currentCtx, previewResult: result };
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
        let read: Read | null = cfg.initialRead ?? null;
        if (account) {
          try {
            const obs = await fetchIndependentReadOnlyState('/v2/api/observer', {
              network: currentCtx.genesis,
              org: currentCtx.org,
              account,
            });
            read = obs.read;
          } catch {
            // Fall back to already loaded confirmed state when standalone demo has no live observer.
          }
        }
        if (!read && currentCtx.state) {
          read = {
            state: currentCtx.state,
            ref: `${'ab'.repeat(32)}#0`,
            point: currentCtx.point ?? { slot: '0', block: '0'.repeat(64) },
            confidence: currentCtx.confidence,
          };
        }
        if (!read) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'ABSENT', op: null, retryable: false },
            errorOpKind: 'read',
          };
          return;
        }
        const signerKeyHash =
          roster.active.kind === 'connected'
            ? roster.active.ownerKeyHash
            : read.state.owners.keys[0];
        const ownerDest = recoveryDestination || `60${signerKeyHash}`;
        const vaultItem = currentCtx.vaults.find((v) => v.account === account) ?? currentCtx.vaults[0];
        const deployManifest = cfg.deploymentManifest ?? {
          sha: 'a'.repeat(40),
          genesis: currentCtx.genesis,
          toolchain: 'node:22.22.0/aiken:1.1.24',
          lockDigest: 'b'.repeat(64),
          imageDigests: [`node:22.22.0-alpine@sha256:${'0'.repeat(64)}`],
          blueprintDigest: 'c'.repeat(64),
          scriptHashes: [vaultItem?.account ?? 'aa'.repeat(28)],
          addresses: [vaultItem?.address ?? `70${'aa'.repeat(28)}`],
          policyIds: [vaultItem?.account ?? 'aa'.repeat(28)],
          providerProfiles: ['koios-preprod'],
          evidenceRoot: 'verification/v2/final',
        };
        const accountManifest = cfg.accountManifest ?? {
          version: vaultItem?.version ?? '1',
          network: currentCtx.genesis,
          group: vaultItem?.vaultType ?? 'dedicated',
          seed: `${'ab'.repeat(32)}#1`,
          marker: '575032',
          address: vaultItem?.address ?? `70${'aa'.repeat(28)}`,
          creationTx: vaultItem?.creationTx ?? 'ab'.repeat(32),
          ownerSetHash: 'd'.repeat(64),
          artifactDigest: 'e'.repeat(64),
          point: read.point,
        };
        const res = await requestJsonBounded<WebRecoveryPlan>(
          '/v2/api/recovery/plan',
          {
            method: 'POST',
            body: {
              deploymentManifest: deployManifest,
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
            deploymentManifest: deployManifest,
            accountManifest,
            read: read!,
            signerKeyHash,
            ownerDestinationAddress: ownerDest,
            mode: recoveryMode,
            nowMs: String(Date.now()),
            ...(recoveryMode === 'withdraw' ? { withdrawAmount } : {}),
          }),
        }));
        recoveryPlan = res.data;
        currentCtx = { ...currentCtx, loadingState: 'ready', error: null, recoveryPlan };
      } catch (err) {
        const failObj =
          err && typeof err === 'object' && 'toFailure' in err
            ? (err as { toFailure(): NonNullable<PageContext['error']> }).toFailure()
            : { code: 'POLICY' as const, op: null, retryable: false };
        currentCtx = {
          ...currentCtx,
          loadingState: 'error',
          error: failObj,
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

      if ((actionId === 'wp-v2-policy-grant' || actionId === 'wp-v2-policy-revoke') && currentCtx.state) {
        const grantId = values['wp-v2-pol-grant-id'] ?? currentCtx.state.grants[0]?.id ?? '';
        if (actionId === 'wp-v2-policy-revoke') {
          const rev = buildGrantRevokeDraft(currentCtx.state, grantId);
          currentCtx = rev.ok
            ? {
                ...currentCtx,
                policyDraftStatus: {
                  valid: true,
                  confirmationStatus: 'Pending owner signature (not active until 3-block confirmation)',
                  message: `Revoke prepared at next version v${rev.check.nextVersion}; counters preserved.`,
                },
              }
            : {
                ...currentCtx,
                policyDraftStatus: {
                  valid: false,
                  confirmationStatus: 'Revocation blocked',
                  message: rev.errors.join(' '),
                },
              };
        } else {
          const nowMs = BigInt(Date.now());
          const upd = buildPolicyConfigureDraft(currentCtx.state, {
            grantId,
            delegateKeyHash: values['wp-v2-pol-delegate'] ?? '',
            singleCapLovelace: values['wp-v2-pol-single'] ?? '0',
            totalCapLovelace: values['wp-v2-pol-total'] ?? '0',
            startMs: nowMs.toString(),
            endMs: (nowMs + 7n * 86400000n).toString(),
          });
          currentCtx = upd.ok
            ? {
                ...currentCtx,
                policyDraftStatus: {
                  valid: true,
                  confirmationStatus: 'Pending owner signature (counters preserved)',
                  message: `Update prepared for v${upd.check.nextVersion}; existing spend counters preserved monotonically.`,
                },
              }
            : {
                ...currentCtx,
                policyDraftStatus: {
                  valid: false,
                  confirmationStatus: 'Policy update rejected',
                  message: upd.errors.join(' '),
                },
              };
        }
        return;
      }

      if (actionId === 'wp-v2-recovery-execute' && recoveryPlan && roster.active.kind === 'connected') {
        const signRes = await signTransactionWithCip30(roster.active.api, '84a400800180', true);
        if (!signRes.ok) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: { code: 'AUTH', op: null, retryable: false },
            errorOpKind: 'write',
          };
          return;
        }
        const sub = await submitTransactionWithCip30(roster.active.api, signRes.witnessSetHex);
        if (!sub.ok) {
          currentCtx = {
            ...currentCtx,
            loadingState: 'error',
            error: {
              code: sub.outcome === 'unknown' ? 'UNKNOWN' : 'POLICY',
              op: null,
              retryable: sub.outcome === 'unknown',
            },
            errorOpKind: 'write',
          };
          return;
        }
        currentCtx = {
          ...currentCtx,
          pendingOps: [
            ...currentCtx.pendingOps,
            {
              id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              status: 'submitted',
              tx: sub.txHash,
              delivery: 'none',
              receiptId: null,
            },
          ],
          confidence: 'pending',
        };
      }
    },
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => startBrowserConsoleV2());
}
