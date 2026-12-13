import type {
  Failure,
  Lock,
  Operation,
  Point,
  Pool,
  Receipt,
  State,
} from '@warppact/contracts-v2';
import { renderUtilizationSvg, type UtilizationBar } from './charts.ts';
import {
  checkPoolRedeemEligibility,
  computeLockClaimSummary,
  type OwnerReceiptItem,
} from './clients.ts';
import {
  escapeHtml,
  explorerAddressUrl,
  explorerPolicyUrl,
  explorerTxUrl,
  formatAssetQuantity,
  formatUtcMs,
  type NetworkKind,
} from './explorer.ts';
import { computeBrowserPreview, type BrowserPreviewResult } from './preview.ts';
import { evaluateRecoveryTimelockV2, type RecoveryMode, type WebRecoveryPlan } from './recovery.ts';
import { exportJournalCsv, exportJournalJson, type Confidence, type JournalExportRow } from './reports.ts';
import {
  V2_PAGES,
  V2_PAGE_CATALOG,
  hrefV2,
  roleCanWrite,
  type RbacRole,
  type RouteV2Page,
  type V2PageName,
} from './routes.ts';
import { evaluateGrantEffectiveStatus, type MultiVaultWizardState } from './wizard.ts';

export type SignedConfirmationSummary = {
  readonly actionName: string;
  readonly tx: string;
  readonly point: Point | null;
  readonly q: string;
  readonly fee: string;
  readonly networkFee: string;
  readonly attachment: string;
  readonly collateral: string;
  readonly reserveDelta: string;
  readonly asset: { readonly policy: string; readonly name: string };
};

export type VaultSummaryItem = {
  readonly account: string;
  readonly label: string;
  readonly vaultType: 'dedicated' | 'shared' | 'treasury';
  readonly address: string;
  readonly creationTx: string;
  readonly version: string;
};

export type AgentRegistryItem = {
  readonly principal: string;
  readonly label: string;
  readonly grantId: string;
  readonly status: 'registered' | 'provisioned' | 'active' | 'suspended' | 'revoked' | 'retired';
  readonly keyHash: string;
  readonly expiryMs: string;
};

export type GovernanceProposalItem = {
  readonly digest: string;
  readonly action: string;
  readonly votes: number;
  readonly threshold: number;
  readonly expiryMs: string;
  readonly status: 'open' | 'executed' | 'expired' | 'invalidated';
};

export type BillingTierKey = 'free-self-host' | 'team-29' | 'org-79' | 'multi-dept-299' | 'dedicated';

export type PageContext = {
  readonly network: NetworkKind;
  readonly genesis: string;
  readonly org: string;
  readonly orgName: string;
  readonly role: RbacRole;
  readonly access: 'allowed' | 'read_only' | 'denied';
  readonly loadingState: 'idle' | 'loading' | 'ready' | 'error';
  readonly confidence: Confidence;
  readonly point: Point | null;
  readonly state: State | null;
  readonly vaults: readonly VaultSummaryItem[];
  readonly selectedVaultAccount: string | null;
  readonly connectedWallets: readonly { readonly name: string; readonly keyHash: string; readonly active: boolean; readonly key?: string }[];
  readonly pendingOps: readonly Operation[];
  readonly operations: readonly Operation[];
  readonly receipts: readonly Receipt[];
  readonly journalRows: readonly JournalExportRow[];
  readonly agents: readonly AgentRegistryItem[];
  readonly allocations: readonly { readonly tx: string; readonly child: string; readonly asset: { readonly policy: string; readonly name: string }; readonly q: string }[];
  readonly expenses: readonly { readonly id: string; readonly op: string; readonly category: string; readonly status: string }[];
  readonly locks: readonly Lock[];
  readonly pools: readonly Pool[];
  readonly proposals: readonly GovernanceProposalItem[];
  readonly members: readonly { readonly user: string; readonly role: RbacRole; readonly status: string }[];
  readonly billingTier: BillingTierKey;
  readonly previewResult?: BrowserPreviewResult | null;
  readonly wizard?: MultiVaultWizardState | null;
  readonly wizardErrors?: readonly string[];
  readonly signedConfirmation?: SignedConfirmationSummary | null;
  readonly error?: Failure | null;
  readonly errorMessage?: string | null;
  readonly errorOpKind?: 'read' | 'write' | null;
  readonly vaultActionMessage?: string | null;
  readonly nowMs: string;
  readonly activeWalletStatus?: 'idle' | 'connecting' | 'connected' | 'refused' | 'wrongNetwork' | 'unsupported' | 'disconnected';
  readonly walletActionMessage?: string | null;
  readonly availableWallets?: readonly { readonly key: string; readonly name: string; readonly apiVersion: string }[];
  readonly ownerReceipts?: readonly OwnerReceiptItem[] | null;
  readonly ownerReceiptsError?: string | null;
  readonly recoveryPlan?: WebRecoveryPlan | null;
  readonly recoveryMode?: RecoveryMode;
  readonly recoveryDestination?: string;
  readonly recoveryNodeStatus?: 'idle' | 'reachable' | 'unreachable';
  readonly policyDraftStatus?: { readonly valid: boolean; readonly message: string; readonly confirmationStatus: string } | null;
  readonly commercePreview?: BrowserPreviewResult | null;
  readonly enrollMessage?: string | null;
};

function writeButton(
  id: string,
  label: string,
  ctx: PageContext,
  page: V2PageName,
  secondary = false,
  extraAttrs = '',
): string {
  if (ctx.access === 'denied' || ctx.access === 'read_only' || !roleCanWrite(ctx.role, page)) {
    return '';
  }
  const staleBlocked = ctx.confidence === 'stale';
  const cls = secondary ? 'secondary' : '';
  const disabledAttr = staleBlocked ? ' disabled data-blocked-by="stale"' : '';
  const attrTail = extraAttrs ? ` ${extraAttrs}` : '';
  return `<button type="button" id="${escapeHtml(id)}" class="${cls}" data-write-action="true"${disabledAttr}${attrTail}>${escapeHtml(label)}</button>`;
}

function submitWriteButton(
  id: string,
  label: string,
  ctx: PageContext,
  page: V2PageName,
  secondary = false,
): string {
  if (ctx.access === 'denied' || ctx.access === 'read_only' || !roleCanWrite(ctx.role, page)) {
    return '';
  }
  const staleBlocked = ctx.confidence === 'stale';
  const cls = secondary ? 'secondary' : '';
  const disabledAttr = staleBlocked ? ' disabled data-blocked-by="stale"' : '';
  return `<button type="submit" id="${escapeHtml(id)}" class="${cls}" data-write-action="true"${disabledAttr}>${escapeHtml(label)}</button>`;
}

function canShowWriteControls(ctx: PageContext, page: V2PageName): boolean {
  return ctx.access === 'allowed' && roleCanWrite(ctx.role, page);
}

function renderConfidenceBanner(ctx: PageContext): string {
  if (ctx.confidence === 'stale') {
    return `<div class="notice error" role="alert" id="wp-v2-stale-banner"><p class="notice-title">Stale chain state (503 STALE)</p><p>Verified observer lag exceeds threshold. Write actions are disabled until a non-stale readback arrives.</p></div>`;
  }
  if (ctx.confidence === 'pending') {
    return `<div class="notice warn" id="wp-v2-pending-banner"><p class="notice-title">Tentative readback (pending)</p><p>Showing last confirmed ledger balances separately from tentative unconfirmed operations. Pending transactions are never labeled confirmed.</p></div>`;
  }
  const slot = ctx.point?.slot ?? '0';
  const block = ctx.point?.block ?? '0'.repeat(64);
  if (ctx.confidence === 'unobserved' || (!ctx.state && slot === '0' && block === '0'.repeat(64))) {
    return `<div class="notice warn" id="wp-v2-unobserved-banner"><p class="notice-title">Ledger state unobserved</p><p>No vault loaded yet. Connect or select a vault to query confirmed ledger state.</p></div>`;
  }
  return `<div class="notice ok" id="wp-v2-confirmed-banner"><p class="notice-title">Confirmed ledger state</p><p>Point: slot ${escapeHtml(slot)}, block <code class="hash">${escapeHtml(block)}</code>.</p></div>`;
}

function renderPendingZone(ctx: PageContext): string {
  if (ctx.pendingOps.length === 0) {
    return `<section class="panel pending-zone" id="wp-v2-pending-region" aria-labelledby="wp-v2-pending-h"><h2 id="wp-v2-pending-h">Pending unconfirmed operations</h2><p class="muted">No tentative or pending operations in flight.</p></section>`;
  }
  const items = ctx.pendingOps
    .map(
      (op) =>
        `<li class="card"><div class="card-head"><h3>Operation <code class="hash">${escapeHtml(op.id)}</code></h3><span class="badge pending">Pending (unconfirmed: ${escapeHtml(op.status)})</span></div><p>Delivery: ${escapeHtml(op.delivery)}${op.tx ? ` | Tx: <code class="hash">${escapeHtml(op.tx)}</code>` : ''}</p></li>`,
    )
    .join('');
  return `<section class="panel pending-zone" id="wp-v2-pending-region" aria-labelledby="wp-v2-pending-h"><h2 id="wp-v2-pending-h">Pending unconfirmed operations</h2><p class="muted">Pending transactions have not reached 3-block canonical confirmation and are excluded from confirmed balances.</p><ul class="cards">${items}</ul></section>`;
}

function renderSignedConfirmationPanel(ctx: PageContext): string {
  const s = ctx.signedConfirmation;
  if (!s) return '';
  const txHref = explorerTxUrl(ctx.network, s.tx);
  const debit = (BigInt(s.q) + BigInt(s.fee)).toString();
  const totalOutflow = (
    BigInt(s.q) +
    BigInt(s.fee) +
    BigInt(s.networkFee) +
    BigInt(s.attachment) +
    BigInt(s.reserveDelta)
  ).toString();
  return [
    `<section class="panel confirmed-zone" id="wp-v2-signed-confirmation" aria-labelledby="wp-v2-signed-h">`,
    `<h2 id="wp-v2-signed-h">Signed confirmation cost summary: ${escapeHtml(s.actionName)}</h2>`,
    `<dl class="fields stats">`,
    `<div class="row"><dt>Principal amount (q)</dt><dd>${escapeHtml(formatAssetQuantity(s.q, s.asset))}</dd></div>`,
    `<div class="row"><dt>Platform fee</dt><dd>${escapeHtml(formatAssetQuantity(s.fee, s.asset))}</dd></div>`,
    `<div class="row"><dt>Ledger debit (q + fee)</dt><dd>${escapeHtml(formatAssetQuantity(debit, s.asset))}</dd></div>`,
    `<div class="row"><dt>Network fee</dt><dd>${escapeHtml(formatAssetQuantity(s.networkFee, { policy: '', name: '' }))}</dd></div>`,
    `<div class="row"><dt>Min-ADA attachment</dt><dd>${escapeHtml(formatAssetQuantity(s.attachment, { policy: '', name: '' }))}</dd></div>`,
    `<div class="row"><dt>Collateral exposure</dt><dd>${escapeHtml(formatAssetQuantity(s.collateral, { policy: '', name: '' }))}</dd></div>`,
    `<div class="row"><dt>Reserve delta</dt><dd>${escapeHtml(formatAssetQuantity(s.reserveDelta, { policy: '', name: '' }))}</dd></div>`,
    `<div class="row"><dt>Total ledger outflow</dt><dd>${escapeHtml(formatAssetQuantity(totalOutflow, { policy: '', name: '' }))}</dd></div>`,
    `</dl>`,
    `<p>Transaction: <code class="hash">${escapeHtml(s.tx)}</code> <a href="${escapeHtml(txHref)}" target="_blank" rel="noopener noreferrer">View on ${escapeHtml(ctx.network)} explorer</a></p>`,
    `</section>`,
  ].join('');
}

function renderErrorRegion(ctx: PageContext): string {
  if (ctx.loadingState !== 'error' || !ctx.error) return '';
  const canRetryRead = ctx.error.retryable && ctx.errorOpKind === 'read';
  return [
    `<div class="notice error" role="alert" id="wp-v2-error-region">`,
    `<p class="notice-title">Error ${escapeHtml(ctx.error.code)}</p>`,
    `<p>${ctx.errorMessage ? escapeHtml(ctx.errorMessage) : ctx.error.code === 'UNKNOWN' ? 'Outcome is unknown. Reconcile operation status before issuing a new intent.' : 'Operation could not complete.'}</p>`,
    canRetryRead
      ? `<div class="actions"><button type="button" id="wp-v2-retry-read" class="secondary">Retry read</button></div>`
      : '',
    `</div>`,
  ].join('');
}

function renderUtilizationForState(state: State): string {
  const bars: UtilizationBar[] = [];
  for (const grant of state.grants) {
    for (const rule of grant.rules) {
      if (rule.total !== null) {
        const life = state.counters.find(
          (c) =>
            c.scope === '1' &&
            c.id === grant.id &&
            c.kind === '0' &&
            c.asset.policy === rule.asset.policy &&
            c.asset.name === rule.asset.name,
        );
        const spent = life ? life.spent : '0';
        bars.push({
          label: `Grant ${grant.id.slice(0, 8)} lifetime`,
          used: spent,
          limit: rule.total,
          displaySummary: `${spent} / ${rule.total}`,
        });
      }
      for (const w of rule.windows) {
        if (w.cap !== null) {
          const pCounter = state.counters.find(
            (c) =>
              c.scope === '1' &&
              c.id === grant.id &&
              c.kind === w.kind &&
              c.asset.policy === rule.asset.policy &&
              c.asset.name === rule.asset.name,
          );
          const spent = pCounter ? pCounter.spent : '0';
          bars.push({
            label: `Grant ${grant.id.slice(0, 8)} window ${w.kind}`,
            used: spent,
            limit: w.cap,
            displaySummary: `${spent} / ${w.cap}`,
          });
        }
      }
    }
  }
  return renderUtilizationSvg('Confirmed Policy & Period Utilization', bars);
}

function renderOverviewPage(ctx: PageContext): string {
  if (!ctx.state) {
    return `<section class="panel" aria-labelledby="wp-v2-empty-overview"><h2 id="wp-v2-empty-overview">No vault state loaded</h2><p>Select or create a smart-account vault to inspect confirmed balances and utilization.</p><div class="actions"><a class="btn-link" href="${hrefV2({ version: 'v2', page: 'vaults', target: 'create' })}" data-link="true">Launch multi-vault wizard</a><a class="btn-link secondary" href="${hrefV2({ version: 'v2', page: 'settings', target: null })}" data-link="true">Enroll organization</a></div></section>`;
  }
  const balanceItems = ctx.state.balances
    .map(
      (b) =>
        `<div class="row"><dt>Confirmed Principal</dt><dd>${escapeHtml(formatAssetQuantity(b.principal, b.asset))}</dd></div>` +
        `<div class="row"><dt>Accrued Fee Balance</dt><dd>${escapeHtml(formatAssetQuantity(b.accrued, b.asset))}</dd></div>`,
    )
    .join('');

  return [
    `<section class="panel confirmed-zone" id="wp-v2-confirmed-region" aria-labelledby="wp-v2-ov-bal">`,
    `<h2 id="wp-v2-ov-bal">Last confirmed ledger balances <span class="badge confirmed">Confirmed</span></h2>`,
    `<dl class="fields stats">${balanceItems}<div class="row"><dt>Reserve ADA</dt><dd>${escapeHtml(formatAssetQuantity(ctx.state.reserve, { policy: '', name: '' }))}</dd></div><div class="row"><dt>State version / nonce</dt><dd>v${escapeHtml(ctx.state.version)} / n${escapeHtml(ctx.state.nonce)}</dd></div></dl>`,
    renderUtilizationForState(ctx.state),
    `</section>`,
    renderPendingZone(ctx),
  ].join('');
}

function renderTreasuryPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'treasury');
  const allocHtml =
    ctx.allocations.length === 0
      ? `<p class="muted">No child vault allocations yet.</p>`
      : `<table class="data-table"><thead><tr><th scope="col">Tx</th><th scope="col">Child vault</th><th scope="col">Amount</th></tr></thead><tbody>${ctx.allocations
          .map(
            (a) =>
              `<tr><td><a href="${escapeHtml(explorerTxUrl(ctx.network, a.tx))}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.tx.slice(0, 12))}...</a></td><td><code class="hash">${escapeHtml(a.child)}</code></td><td>${escapeHtml(formatAssetQuantity(a.q, a.asset))}</td></tr>`,
          )
          .join('')}</tbody></table>`;

  const expHtml =
    ctx.expenses.length === 0
      ? `<p class="muted">No expense classifications recorded.</p>`
      : `<table class="data-table"><thead><tr><th scope="col">Expense ID</th><th scope="col">Operation</th><th scope="col">Category</th><th scope="col">Status</th></tr></thead><tbody>${ctx.expenses
          .map(
            (e) =>
              `<tr><td>${escapeHtml(e.id)}</td><td><code class="hash">${escapeHtml(e.op)}</code></td><td>${escapeHtml(e.category)}</td><td><span class="badge">${escapeHtml(e.status)}</span></td></tr>`,
          )
          .join('')}</tbody></table>`;

  const allocForm = showWrite
    ? `<form id="wp-v2-alloc-form" class="v2-form"><div class="form-grid"><div class="form-field"><label for="wp-v2-alloc-child">Child vault account (56 hex)</label><input id="wp-v2-alloc-child" name="child" type="text" placeholder="56 lowercase hex chars" maxlength="56"></div><div class="form-field"><label for="wp-v2-alloc-amount">Allocation amount (lovelace)</label><input id="wp-v2-alloc-amount" name="q" type="text" inputmode="numeric" value="10000000"></div></div><div class="actions">${writeButton('wp-v2-alloc-btn', 'Create allocation proposal', ctx, 'treasury')}</div></form>`
    : '';

  return [
    `<section class="panel" aria-labelledby="wp-v2-tr-alloc"><h2 id="wp-v2-tr-alloc">Child vault allocations</h2><p class="muted">Internal parent-to-child transfers net to zero across organization totals.</p>${allocHtml}${allocForm}</section>`,
    `<section class="panel" aria-labelledby="wp-v2-tr-exp"><h2 id="wp-v2-tr-exp">Categorized expenses</h2>${expHtml}</section>`,
  ].join('');
}

function renderVaultsPage(ctx: PageContext, target: string | null): string {
  const walletNotice = ctx.walletActionMessage
    ? `<div class="notice warn" id="wp-v2-wallet-notice"><p>${escapeHtml(ctx.walletActionMessage)}</p></div>`
    : '';

  const available = ctx.availableWallets ?? [];
  const connectChoices =
    available.length === 0
      ? ''
      : `<div class="actions">${available
          .map((w) => `<button type="button" class="secondary" data-connect-wallet="${escapeHtml(w.key)}">Connect ${escapeHtml(w.name)} (${escapeHtml(w.apiVersion)})</button>`)
          .join('')}</div>`;

  const walletsHtml =
    ctx.connectedWallets.length === 0
      ? `<p class="muted">No CIP-30 owner wallet connected yet.</p>${connectChoices}`
      : `<ul class="cards" id="wp-v2-wallet-list">${ctx.connectedWallets
          .map((w, idx) => {
            const wKey = w.key ?? `wallet-${idx}`;
            const switchBtn = w.active
              ? ''
              : `<button type="button" class="secondary" data-switch-wallet="${escapeHtml(wKey)}" data-switch-keyhash="${escapeHtml(w.keyHash)}">Use as active</button>`;
            const dropBtn = `<button type="button" class="secondary" data-disconnect-wallet="${escapeHtml(wKey)}">Disconnect</button>`;
            return `<li class="card"><div class="card-head"><strong>${escapeHtml(w.name)}</strong><span class="badge ${w.active ? 'ok' : ''}">${w.active ? 'Active owner' : 'Standby'}</span></div><p><code class="hash">${escapeHtml(w.keyHash)}</code></p><div class="actions">${switchBtn}${dropBtn}</div></li>`;
          })
          .join('')}</ul>${connectChoices}`;

  const activeOwnerHash = ctx.connectedWallets.find((w) => w.active)?.keyHash ?? null;
  const vaultsHtml =
    ctx.vaults.length === 0
      ? `<p class="muted">No registered vaults for this organization.</p>`
      : `<ul class="cards" id="wp-v2-vault-roster">${ctx.vaults
          .map((v) => {
            const isSelected = v.account === ctx.selectedVaultAccount;
            const ownershipHint =
              activeOwnerHash && ctx.state?.owners.keys.includes(activeOwnerHash) && isSelected
                ? '<span class="badge ok">Owned by active wallet</span>'
                : '';
            const selectBtn = isSelected
              ? ''
              : `<button type="button" class="secondary" data-select-vault="${escapeHtml(v.account)}">Select vault</button>`;
            return `<li class="card"><div class="card-head"><h3>${escapeHtml(v.label)}</h3><span class="badge ${isSelected ? 'ok' : ''}">${isSelected ? 'Selected' : escapeHtml(v.vaultType)}</span>${ownershipHint}</div><dl class="fields"><div class="row"><dt>Account</dt><dd><code class="hash">${escapeHtml(v.account)}</code></dd></div><div class="row"><dt>Address</dt><dd><a href="${escapeHtml(explorerAddressUrl(ctx.network, v.address))}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.address.slice(0, 18))}...</a></dd></div><div class="row"><dt>Creation Tx</dt><dd><a href="${escapeHtml(explorerTxUrl(ctx.network, v.creationTx))}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.creationTx.slice(0, 14))}...</a></dd></div></dl><div class="actions">${selectBtn}</div></li>`;
          })
          .join('')}</ul>`;

  const wizardStep = ctx.wizard?.step ?? 1;
  const wizErrors =
    ctx.wizardErrors && ctx.wizardErrors.length > 0
      ? `<div class="notice error" role="alert" id="wp-v2-wizard-errors"><p class="notice-title">Check wizard inputs</p><ul>${ctx.wizardErrors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>`
      : '';

  const vaultActionNotice = ctx.vaultActionMessage
    ? `<div class="notice info" id="wp-v2-vault-action-notice"><p>${escapeHtml(ctx.vaultActionMessage)}</p></div>`
    : '';
  const wizardHtml = canShowWriteControls(ctx, 'vaults')
    ? [
        `<section class="panel" id="wp-v2-multi-vault-wizard" aria-labelledby="wp-v2-wiz-h">`,
        `<h2 id="wp-v2-wiz-h">Multi-vault wizard${target ? ` (${escapeHtml(target)})` : ''}</h2>`,
        vaultActionNotice,
        `<ol class="wizard-steps">`,
        `<li class="wizard-step${wizardStep === 1 ? ' current' : ''}">1. Network &amp; Label</li>`,
        `<li class="wizard-step${wizardStep === 2 ? ' current' : ''}">2. Owners &amp; Threshold</li>`,
        `<li class="wizard-step${wizardStep === 3 ? ' current' : ''}">3. Principal &amp; Reserve</li>`,
        `<li class="wizard-step${wizardStep === 4 ? ' current' : ''}">4. Review &amp; Owner Sign</li>`,
        `</ol>`,
        wizErrors,
        `<div class="form-grid">`,
        `<div class="form-field"><label for="wp-v2-wiz-label">Vault label</label><input id="wp-v2-wiz-label" type="text" value="${escapeHtml(ctx.wizard?.label ?? 'Agent Operating Vault')}" maxlength="64"></div>`,
        `<div class="form-field"><label for="wp-v2-wiz-type">Vault kind</label><select id="wp-v2-wiz-type"><option value="dedicated"${ctx.wizard?.vaultType === 'dedicated' || !ctx.wizard ? ' selected' : ''}>Dedicated agent</option><option value="shared"${ctx.wizard?.vaultType === 'shared' ? ' selected' : ''}>Shared</option><option value="treasury"${ctx.wizard?.vaultType === 'treasury' ? ' selected' : ''}>Treasury</option></select></div>`,
        `<div class="form-field"><label for="wp-v2-wiz-principal">Initial principal (lovelace)</label><input id="wp-v2-wiz-principal" type="text" inputmode="numeric" value="${escapeHtml(ctx.wizard?.initialPrincipalLovelace ?? '100000000')}"></div>`,
        `<div class="form-field"><label for="wp-v2-wiz-reserve">Reserve floor (lovelace, min 2000000)</label><input id="wp-v2-wiz-reserve" type="text" inputmode="numeric" value="${escapeHtml(ctx.wizard?.reserveLovelace ?? '5000000')}"></div>`,
        `<div class="form-field"><label for="wp-v2-vault-amount">Fund / Withdraw amount (lovelace)</label><input id="wp-v2-vault-amount" type="text" inputmode="numeric" value="10000000"></div>`,
        `<div class="form-field"><label for="wp-v2-vault-dest">Owner payout address (optional, hex/bech32)</label><input id="wp-v2-vault-dest" type="text" value="" placeholder="Defaults to connected CIP-30 wallet"></div>`,
        `</div>`,
        `<div class="actions">`,
        `<button type="button" id="wp-v2-wiz-prev" class="secondary">Previous step</button>`,
        `<button type="button" id="wp-v2-wiz-next" class="secondary">Next step</button>`,
        writeButton('wp-v2-vault-create', 'Create vault', ctx, 'vaults'),
        writeButton('wp-v2-vault-fund', 'Fund vault', ctx, 'vaults', true),
        writeButton('wp-v2-vault-withdraw', 'Withdraw', ctx, 'vaults', true),
        writeButton('wp-v2-vault-close', 'Close and recover', ctx, 'vaults', true),
        `</div>`,
        `</section>`,
      ].join('')
    : '';

  return [
    `<section class="panel" aria-labelledby="wp-v2-wallets-h"><h2 id="wp-v2-wallets-h">Connected CIP-30 owner wallets</h2>${walletNotice}${walletsHtml}</section>`,
    `<section class="panel" aria-labelledby="wp-v2-vaults-h"><h2 id="wp-v2-vaults-h">Vault manifests</h2>${vaultsHtml}</section>`,
    wizardHtml,
  ].join('');
}

function renderAgentsPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'agents');
  const rows =
    ctx.agents.length === 0
      ? `<p class="muted">No agent credentials registered. Provision a scoped credential bound to one vault and grant.</p>`
      : `<table class="data-table"><thead><tr><th scope="col">Principal</th><th scope="col">Label</th><th scope="col">Status</th><th scope="col">Grant</th><th scope="col">Expiry</th></tr></thead><tbody>${ctx.agents
          .map(
            (a) =>
              `<tr><td><code class="hash">${escapeHtml(a.principal)}</code></td><td>${escapeHtml(a.label)}</td><td><span class="badge">${escapeHtml(a.status)}</span></td><td><code class="hash">${escapeHtml(a.grantId.slice(0, 12))}...</code></td><td>${escapeHtml(formatUtcMs(a.expiryMs))}</td></tr>`,
          )
          .join('')}</tbody></table>`;
  return `<section class="panel" aria-labelledby="wp-v2-ag-h"><h2 id="wp-v2-ag-h">Agent credential registry</h2><p class="muted">Lifecycle: registered -&gt; provisioned -&gt; active &lt;-&gt; suspended -&gt; revoked -&gt; retired. Revoking an API credential is separate from on-chain grant revocation.</p>${rows}${showWrite ? `<div class="actions">${writeButton('wp-v2-agent-provision', 'Provision agent', ctx, 'agents')}${writeButton('wp-v2-agent-rotate', 'Rotate credential', ctx, 'agents', true)}${writeButton('wp-v2-agent-revoke', 'Revoke credential', ctx, 'agents', true)}</div>` : ''}</section>`;
}

function renderPoliciesPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'policies');
  const grants = ctx.state?.grants ?? [];
  const grantCards =
    grants.length === 0
      ? `<p class="muted">No delegate spending grants on chain yet.</p>`
      : `<ul class="cards">${grants
          .map((g) => {
            const eff = evaluateGrantEffectiveStatus(g, ctx.nowMs);
            const badgeCls = eff === 'confirmed-active' ? 'ok' : eff === 'confirmed-expired' ? 'warn' : 'error';
            const badgeText =
              eff === 'confirmed-active'
                ? 'Confirmed Active On-Chain'
                : eff === 'confirmed-expired'
                  ? 'Confirmed Expired On-Chain'
                  : 'Confirmed Revoked / Tombstoned';
            return `<li class="card"><div class="card-head"><h3>Grant <code class="hash">${escapeHtml(g.id.slice(0, 12))}...</code></h3><span class="badge ${badgeCls}">${badgeText}</span></div><dl class="fields"><div class="row"><dt>Delegate key</dt><dd><code class="hash">${escapeHtml(g.key)}</code></dd></div><div class="row"><dt>Window</dt><dd>${escapeHtml(formatUtcMs(g.start))} to ${escapeHtml(formatUtcMs(g.end))}</dd></div><div class="row"><dt>Rules count</dt><dd>${g.rules.length}</dd></div></dl></li>`;
          })
          .join('')}</ul>`;

  const draftNotice = ctx.policyDraftStatus
    ? `<div class="notice ${ctx.policyDraftStatus.valid ? 'warn' : 'error'}" id="wp-v2-policy-draft-status"><p class="notice-title">${escapeHtml(ctx.policyDraftStatus.confirmationStatus)}</p><p>${escapeHtml(ctx.policyDraftStatus.message)}</p></div>`
    : '';

  const policyEditorHtml = showWrite
    ? [
        `<form id="wp-v2-policy-form" class="v2-form">`,
        `<div class="form-grid">`,
        `<div class="form-field"><label for="wp-v2-pol-grant-id">Grant ID (64 hex)</label><input id="wp-v2-pol-grant-id" type="text" value="${escapeHtml(grants[0]?.id ?? '33'.repeat(32))}" maxlength="64"></div>`,
        `<div class="form-field"><label for="wp-v2-pol-delegate">Delegate key hash (56 hex)</label><input id="wp-v2-pol-delegate" type="text" value="${escapeHtml(grants[0]?.key ?? 'dd'.repeat(28))}" maxlength="56"></div>`,
        `<div class="form-field"><label for="wp-v2-pol-single">Per-payment cap (lovelace)</label><input id="wp-v2-pol-single" type="text" inputmode="numeric" value="${escapeHtml(grants[0]?.rules[0]?.single ?? '5000000')}"></div>`,
        `<div class="form-field"><label for="wp-v2-pol-total">Lifetime budget cap (lovelace)</label><input id="wp-v2-pol-total" type="text" inputmode="numeric" value="${escapeHtml(grants[0]?.rules[0]?.total ?? '25000000')}"></div>`,
        `</div>`,
        `<div class="actions">${writeButton('wp-v2-policy-grant', 'Grant or update mandate', ctx, 'policies')}${writeButton('wp-v2-policy-revoke', 'Revoke mandate on-chain', ctx, 'policies', true)}</div>`,
        `</form>`,
      ].join('')
    : '';

  const previewHtml = ctx.previewResult
    ? ctx.previewResult.permitted
      ? `<div class="notice ok" id="wp-v2-browser-preview-result"><p class="notice-title">Preview permitted</p><p>Amount q=${escapeHtml(ctx.previewResult.q)}, platform fee=${escapeHtml(ctx.previewResult.fee)}, total debit=${escapeHtml(ctx.previewResult.debit)}, remaining grant budget=${escapeHtml(ctx.previewResult.remainingGrantBudget ?? 'unbounded')}.</p></div>`
      : `<div class="notice warn" id="wp-v2-browser-preview-result"><p class="notice-title">Preview denied (${escapeHtml(ctx.previewResult.code)})</p><p>${escapeHtml(ctx.previewResult.reason)}</p></div>`
    : `<p class="muted" id="wp-v2-browser-preview-result">Enter an amount and merchant in the preview calculator to check against confirmed on-chain policy.</p>`;

  const firstMerchantId = ctx.state?.settings.merchants[0]?.id ?? '';
  const previewForm = [
    `<form id="wp-v2-preview-form" class="v2-form">`,
    `<div class="form-grid">`,
    `<div class="form-field"><label for="wp-v2-prev-amount">Payment amount (lovelace)</label><input id="wp-v2-prev-amount" type="text" inputmode="numeric" value="2000000"></div>`,
    `<div class="form-field"><label for="wp-v2-prev-merchant">Merchant ID (64 hex)</label><input id="wp-v2-prev-merchant" type="text" value="${escapeHtml(firstMerchantId)}" maxlength="64"></div>`,
    `<div class="form-field"><label for="wp-v2-prev-grant">Grant ID (64 hex)</label><input id="wp-v2-prev-grant" type="text" value="${escapeHtml(grants[0]?.id ?? '')}" maxlength="64"></div>`,
    `</div>`,
    `<div class="actions"><button type="submit" id="wp-v2-prev-submit" class="secondary">Run browser policy preview</button></div>`,
    `</form>`,
  ].join('');

  return [
    `<section class="panel" aria-labelledby="wp-v2-pol-grants"><h2 id="wp-v2-pol-grants">Settings &amp; delegate grants</h2><p class="muted">Policy updates preserve all spend counters and take effect only after owner-signed on-chain confirmation. Revoked grant slots stay tombstoned and never reset spent authority.</p>${draftNotice}${grantCards}${policyEditorHtml}</section>`,
    `<section class="panel" aria-labelledby="wp-v2-pol-preview"><h2 id="wp-v2-pol-preview">Browser policy preview</h2>${previewForm}${previewHtml}</section>`,
  ].join('');
}

function renderCommercePage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'commerce');
  const previewNote = ctx.commercePreview
    ? ctx.commercePreview.permitted
      ? `<div class="notice ok" id="wp-v2-com-preview-result"><p class="notice-title">Intent preview permitted</p><p>Debit ${escapeHtml(ctx.commercePreview.debit)} lovelace (q=${escapeHtml(ctx.commercePreview.q)}, fee=${escapeHtml(ctx.commercePreview.fee)}).</p></div>`
      : `<div class="notice warn" id="wp-v2-com-preview-result"><p class="notice-title">Intent preview denied (${escapeHtml(ctx.commercePreview.code)})</p><p>${escapeHtml(ctx.commercePreview.reason)}</p></div>`
    : '';
  const formHtml = showWrite
    ? `<form id="wp-v2-commerce-form" class="v2-form"><div class="form-grid"><div class="form-field"><label for="wp-v2-com-rail">Payment rail</label><select id="wp-v2-com-rail"><option value="x402">x402</option><option value="direct">direct</option><option value="merchant">merchant</option></select></div><div class="form-field"><label for="wp-v2-com-amount">Amount (lovelace)</label><input id="wp-v2-com-amount" type="text" inputmode="numeric" value="2000000"></div><div class="form-field"><label for="wp-v2-com-resource">Resource HTTPS URL (for x402/merchant)</label><input id="wp-v2-com-resource" type="url" value="https://merchant.example/report"></div></div><div class="actions">${writeButton('wp-v2-com-preview', 'Preview intent', ctx, 'commerce', true)}${writeButton('wp-v2-com-pay', 'Execute payment', ctx, 'commerce')}</div></form>`
    : '';
  return `<section class="panel" aria-labelledby="wp-v2-com-h"><h2 id="wp-v2-com-h">Commerce Intent &amp; x402 purchase</h2><p class="muted">Supports direct, merchant, and HTTP 402 PAYMENT-REQUIRED v2 flows. Payment confirmation and merchant delivery remain distinct states.</p><dl class="fields"><div class="row"><dt>Supported rails</dt><dd>direct, x402, merchant</dd></div><div class="row"><dt>Active merchants</dt><dd>${ctx.state?.settings.merchants.length ?? 0}</dd></div></dl>${previewNote}${formHtml}</section>`;
}

function renderMerchantsPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'merchants');
  const merchants = ctx.state?.settings.merchants ?? [];
  const denied = ctx.state?.settings.deniedAddresses ?? [];
  const merchantHtml =
    merchants.length === 0
      ? `<p class="muted">No approved merchants configured.</p>`
      : `<ul class="cards">${merchants
          .map(
            (m) =>
              `<li class="card"><h3>Merchant <code class="hash">${escapeHtml(m.id.slice(0, 12))}...</code></h3><p>Address: <a href="${escapeHtml(explorerAddressUrl(ctx.network, m.addressData))}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.addressData.slice(0, 16))}...</a></p><p>Asset rules: ${m.rules.length}</p></li>`,
          )
          .join('')}</ul>`;
  return `<section class="panel" aria-labelledby="wp-v2-mer-h"><h2 id="wp-v2-mer-h">Merchant allowlist &amp; blocklist</h2>${merchantHtml}<p class="muted">Denied addresses blocked by policy: ${denied.length}</p>${showWrite ? `<div class="actions">${writeButton('wp-v2-merchant-update', 'Update merchant allowlist', ctx, 'merchants')}</div>` : ''}</section>`;
}

function renderPayrollPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'payroll');
  const locksHtml =
    ctx.locks.length === 0
      ? `<p class="muted">No vesting or payroll locks allocated.</p>`
      : `<ul class="cards">${ctx.locks
          .map((l) => {
            const summary = computeLockClaimSummary(l, ctx.nowMs);
            return `<li class="card"><div class="card-head"><h3>Lock <code class="hash">${escapeHtml(l.id.slice(0, 12))}...</code></h3><span class="badge ${summary.cliffReached ? 'ok' : 'warn'}">${summary.cliffReached ? 'Cliff reached' : 'Pre-cliff'}</span></div><dl class="fields"><div class="row"><dt>Total</dt><dd>${escapeHtml(formatAssetQuantity(l.total, l.asset))}</dd></div><div class="row"><dt>Vested now</dt><dd>${escapeHtml(formatAssetQuantity(summary.vested, l.asset))}</dd></div><div class="row"><dt>Claimed</dt><dd>${escapeHtml(formatAssetQuantity(l.claimed, l.asset))}</dd></div><div class="row"><dt>Claimable now</dt><dd>${escapeHtml(formatAssetQuantity(summary.claimable, l.asset))}</dd></div><div class="row"><dt>Schedule</dt><dd>${escapeHtml(formatUtcMs(l.start))} to ${escapeHtml(formatUtcMs(l.end))}</dd></div></dl></li>`;
          })
          .join('')}</ul>`;
  return `<section class="panel" aria-labelledby="wp-v2-pay-h"><h2 id="wp-v2-pay-h">Payroll vesting locks</h2>${locksHtml}${showWrite ? `<div class="actions">${writeButton('wp-v2-payroll-claim', 'Claim vested tranche', ctx, 'payroll')}</div>` : ''}</section>`;
}

function renderCampaignsPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'campaigns');
  const poolsHtml =
    ctx.pools.length === 0
      ? `<p class="muted">No active campaign reward pools.</p>`
      : `<ul class="cards">${ctx.pools
          .map((p) => {
            const sampleCheck = checkPoolRedeemEligibility(p, 'aa'.repeat(32), '1000000', ctx.nowMs);
            return `<li class="card"><div class="card-head"><h3>Pool <code class="hash">${escapeHtml(p.id.slice(0, 12))}...</code></h3><span class="badge ${sampleCheck.eligible ? 'ok' : 'warn'}">${sampleCheck.eligible ? 'Open' : 'Restricted'}</span></div><dl class="fields"><div class="row"><dt>Remaining</dt><dd>${escapeHtml(formatAssetQuantity(p.remaining, p.asset))}</dd></div><div class="row"><dt>Used / Revoked</dt><dd>${p.usedHashes.length} / ${p.revokedHashes.length} (max 32)</dd></div><div class="row"><dt>End</dt><dd>${escapeHtml(formatUtcMs(p.end))}</dd></div></dl></li>`;
          })
          .join('')}</ul>`;
  return `<section class="panel" aria-labelledby="wp-v2-camp-h"><h2 id="wp-v2-camp-h">Campaign reward pools</h2>${poolsHtml}${showWrite ? `<div class="actions">${writeButton('wp-v2-campaign-redeem', 'Redeem attested reward', ctx, 'campaigns')}</div>` : ''}</section>`;
}

function renderGovernancePage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'governance');
  const timelock = ctx.state ? evaluateRecoveryTimelockV2(ctx.state, ctx.nowMs) : null;
  const timelockBanner =
    timelock && timelock.status !== 'none'
      ? `<div class="notice warn" id="wp-v2-gov-timelock"><p class="notice-title">Pending delayed recovery (${escapeHtml(timelock.status)})</p><p>Ready at ${escapeHtml(formatUtcMs(timelock.readyAtMs ?? '0'))}; remaining ${escapeHtml(timelock.remainingMs)} ms.</p></div>`
      : '';
  const propsHtml =
    ctx.proposals.length === 0
      ? `<p class="muted">No multisig proposals open.</p>`
      : `<table class="data-table"><thead><tr><th scope="col">Digest</th><th scope="col">Action</th><th scope="col">Votes</th><th scope="col">Status</th></tr></thead><tbody>${ctx.proposals
          .map(
            (p) =>
              `<tr><td><code class="hash">${escapeHtml(p.digest.slice(0, 14))}...</code></td><td>${escapeHtml(p.action)}</td><td>${p.votes} / ${p.threshold}</td><td><span class="badge">${escapeHtml(p.status)}</span></td></tr>`,
          )
          .join('')}</tbody></table>`;
  return `<section class="panel" aria-labelledby="wp-v2-gov-h"><h2 id="wp-v2-gov-h">Multisig proposals &amp; votes</h2><p class="muted">Pending proposals invalidate automatically upon owner rotation.</p>${timelockBanner}${propsHtml}${showWrite ? `<div class="actions">${writeButton('wp-v2-gov-propose', 'Create proposal', ctx, 'governance')}${writeButton('wp-v2-gov-vote', 'Sign vote witness', ctx, 'governance', true)}</div>` : ''}</section>`;
}

function renderAnalyticsPage(ctx: PageContext): string {
  const bars: UtilizationBar[] = ctx.vaults.map((v, idx) => ({
    label: v.label,
    used: String((idx + 1) * 2000000),
    limit: '10000000',
    displaySummary: `v${v.version}`,
  }));
  const stateChart = ctx.state ? renderUtilizationForState(ctx.state) : '';
  return `<section class="panel" aria-labelledby="wp-v2-ana-h"><h2 id="wp-v2-ana-h">Journal &amp; utilization analytics</h2>${stateChart}${renderUtilizationSvg('Vault Fleet Activity', bars)}</section>`;
}

function renderActivityPage(ctx: PageContext): string {
  const opList =
    ctx.operations.length === 0
      ? `<p class="muted">No recorded operations yet.</p>`
      : `<ul class="cards">${ctx.operations
          .map(
            (op) =>
              `<li class="card"><h3>Op <code class="hash">${escapeHtml(op.id)}</code></h3><p>Status: <span class="badge ${op.status === 'confirmed' ? 'ok' : op.status === 'pending' ? 'pending' : 'error'}">${escapeHtml(op.status)}</span> | Delivery: ${escapeHtml(op.delivery)}</p>${op.tx ? `<p><a href="${escapeHtml(explorerTxUrl(ctx.network, op.tx))}" target="_blank" rel="noopener noreferrer">Explorer tx ${escapeHtml(op.tx.slice(0, 12))}...</a></p>` : ''}</li>`,
          )
          .join('')}</ul>`;

  const recList =
    ctx.receipts.length === 0
      ? `<p class="muted">No confirmed receipts issued yet.</p>`
      : `<ul class="cards">${ctx.receipts
          .map(
            (r) =>
              `<li class="card"><h3>Receipt <code class="hash">${escapeHtml(r.id)}</code></h3><dl class="fields"><div class="row"><dt>Amount</dt><dd>${escapeHtml(formatAssetQuantity(r.q, r.asset))}</dd></div><div class="row"><dt>Fees / Collateral</dt><dd>fee=${escapeHtml(r.fee)}, net=${escapeHtml(r.networkFee)}, loss=${escapeHtml(r.collateralLoss)}</dd></div><div class="row"><dt>Chain point</dt><dd>${r.point ? `slot ${escapeHtml(r.point.slot)}` : 'unconfirmed'}</dd></div><div class="row"><dt>Delivery</dt><dd><span class="badge">${escapeHtml(r.delivery)}</span></dd></div><div class="row"><dt>Explorer</dt><dd><a href="${escapeHtml(explorerTxUrl(ctx.network, r.tx))}" target="_blank" rel="noopener noreferrer">Open transaction</a></dd></div></dl></li>`,
          )
          .join('')}</ul>`;

  const ownerRecItems = ctx.ownerReceipts ?? [];
  const ownerRecErr = ctx.ownerReceiptsError
    ? `<div class="notice error" role="alert"><p>${escapeHtml(ctx.ownerReceiptsError)}</p></div>`
    : '';
  const ownerRecHtml =
    ownerRecItems.length === 0
      ? `<p class="muted">Authenticate via CIP-30 owner challenge (never agent tokens) to list and download signed merchant receipts.</p>`
      : `<ul class="cards" id="wp-v2-owner-receipt-list">${ownerRecItems
          .map((item) => {
            const quoteId = item.signedReceipt?.payload.quoteId ?? item.receipt.id;
            return `<li class="card"><div class="card-head"><h3>Owner Receipt <code class="hash">${escapeHtml(item.receipt.id.slice(0, 12))}...</code></h3><span class="badge ${item.confirmed ? 'ok' : 'warn'}">${item.confirmed ? 'Confirmed on-chain' : 'Unconfirmed'}</span></div><dl class="fields"><div class="row"><dt>Delivery</dt><dd>${escapeHtml(item.delivery)}</dd></div><div class="row"><dt>Amount</dt><dd>${escapeHtml(formatAssetQuantity(item.receipt.q, item.receipt.asset))}</dd></div><div class="row"><dt>Signer Key ID</dt><dd><code class="hash">${escapeHtml(item.signedReceipt?.keyId ?? 'unsigned')}</code></dd></div></dl>${item.signedReceipt ? `<div class="actions"><button type="button" class="secondary" data-download-owner-receipt="${escapeHtml(quoteId)}">Download signed JSON</button></div>` : ''}</li>`;
          })
          .join('')}</ul>`;

  return [
    `<section class="panel" aria-labelledby="wp-v2-act-ops"><h2 id="wp-v2-act-ops">Operations</h2>${opList}</section>`,
    `<section class="panel" aria-labelledby="wp-v2-act-rec"><h2 id="wp-v2-act-rec">Confirmed receipts &amp; explorer links</h2>${recList}</section>`,
    `<section class="panel" aria-labelledby="wp-v2-act-owner-rec"><h2 id="wp-v2-act-owner-rec">Owner-authorized merchant receipts (FIX-06)</h2>${ownerRecErr}${ownerRecHtml}<div class="actions"><button type="button" id="wp-v2-owner-receipts-fetch" class="secondary">Verify &amp; load owner receipts via CIP-30</button></div></section>`,
  ].join('');
}

function renderDeveloperPage(ctx: PageContext): string {
  const verbs = ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'];
  const rows = verbs
    .map(
      (v) =>
        `<tr><td><code>${v}</code></td><td><code>wallet_${v}</code></td><td><code>wallet.${v}</code></td></tr>`,
    )
    .join('');
  return `<section class="panel" aria-labelledby="wp-v2-dev-h"><h2 id="wp-v2-dev-h">SDK, CLI, stdio &amp; remote OAuth PKCE parity</h2><p class="muted">No raw signing endpoints are exposed to SDK or MCP callers. Remote /v2/mcp enforces HTTPS TLS, OAuth 2.0 Authorization Code with S256 PKCE, resource audience, and short-lived scoped tokens.</p><table class="data-table"><thead><tr><th scope="col">SDK / CLI verb</th><th scope="col">MCP tool</th><th scope="col">OAuth Scope</th></tr></thead><tbody>${rows}</tbody></table><p>Example CLI (via <code>node off-chain/sdk/src/v2/cli.ts</code>): <code>warppact-v2 balance --network ${escapeHtml(ctx.genesis)} --org ${escapeHtml(ctx.org)} --account ${escapeHtml(ctx.selectedVaultAccount ?? '<56hex>')}</code></p></section>`;
}

function renderReportsPage(ctx: PageContext): string {
  const csvSample = exportJournalCsv(ctx.journalRows);
  const jsonSample = exportJournalJson(ctx.journalRows);
  return `<section class="panel" aria-labelledby="wp-v2-rep-h"><h2 id="wp-v2-rep-h">Canonical journal exports (CSV / JSON)</h2><p class="muted">Includes receipt ID, asset, q, fees, collateral loss, chain point, and full provenance.</p><div class="actions"><button type="button" id="wp-v2-export-csv">Download CSV</button><button type="button" id="wp-v2-export-json" class="secondary">Download JSON</button></div><pre class="hash" id="wp-v2-csv-preview">${escapeHtml(csvSample.slice(0, 800))}</pre><pre class="hash" id="wp-v2-json-preview">${escapeHtml(jsonSample.slice(0, 800))}</pre></section>`;
}

function renderSecurityPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'security');
  const policyLink =
    ctx.selectedVaultAccount
      ? `<a href="${escapeHtml(explorerPolicyUrl(ctx.network, ctx.selectedVaultAccount))}" target="_blank" rel="noopener noreferrer">Inspect script policy on explorer</a>`
      : '';
  const plan = ctx.recoveryPlan ?? null;
  const planHtml = plan
    ? [
        `<div class="notice ok" id="wp-v2-recovery-plan-summary">`,
        `<p class="notice-title">Gateway-off recovery plan ready (${escapeHtml(plan.mode)}, gatewayRequired=false, observerMode=${escapeHtml(plan.observerMode)})</p>`,
        `<p>Consumed ref: <code class="hash">${escapeHtml(plan.consumedRef)}</code> | Primary owner key: <code class="hash">${escapeHtml(plan.firstSortedOwnerKey)}</code></p>`,
        `<ul>${plan.payouts
          .map(
            (p) =>
              `<li>Principal returned: ${escapeHtml(formatAssetQuantity(p.ownerPrincipalReturned, p.asset))}, accrued fee swept: ${escapeHtml(p.accruedFeeSwept)}, reserve returned: ${escapeHtml(p.reserveReturned)}</li>`,
          )
          .join('')}</ul>`,
        `<div class="actions"><button type="button" id="wp-v2-download-recovery-json" class="secondary">Download recovery-input.json</button></div>`,
        `</div>`,
      ].join('')
    : '';
  const mode = ctx.recoveryMode ?? 'close';
  const recoveryForm = [
    `<form id="wp-v2-recovery-form" class="v2-form">`,
    `<div class="form-grid">`,
    `<div class="form-field"><label for="wp-v2-rec-mode">Recovery mode</label><select id="wp-v2-rec-mode"><option value="close"${mode === 'close' ? ' selected' : ''}>Close vault &amp; burn marker (full owner exit)</option><option value="withdraw"${mode === 'withdraw' ? ' selected' : ''}>Withdraw principal</option><option value="recovery_start"${mode === 'recovery_start' ? ' selected' : ''}>Start 7-day delayed recovery</option><option value="recovery_finish"${mode === 'recovery_finish' ? ' selected' : ''}>Finish delayed recovery</option></select></div>`,
    `<div class="form-field"><label for="wp-v2-rec-dest">Owner payout address hex</label><input id="wp-v2-rec-dest" type="text" value="${escapeHtml(ctx.recoveryDestination ?? '')}" placeholder="60 + 56-hex owner key hash"></div>`,
    `<div class="form-field"><label for="wp-v2-rec-amount">Withdraw amount (lovelace, for withdraw mode)</label><input id="wp-v2-rec-amount" type="text" inputmode="numeric" value="10000000"></div>`,
    `</div>`,
    `<div class="actions"><button type="button" id="wp-v2-recovery-build" class="secondary">Verify node &amp; build recovery plan (Gateway-Off)</button>${showWrite ? writeButton('wp-v2-recovery-execute', 'Sign & submit recovery via CIP-30', ctx, 'security') : ''}</div>`,
    `</form>`,
  ].join('');
  const securityActionNotice = ctx.vaultActionMessage
    ? `<div class="notice info" id="wp-v2-vault-action-notice"><p>${escapeHtml(ctx.vaultActionMessage)}</p></div>`
    : '';
  return `<section class="panel" aria-labelledby="wp-v2-sec-h"><h2 id="wp-v2-sec-h">Independent gateway-off owner recovery &amp; emergency pause</h2><p>Owner exit never requires cooperation from an agent delegate or a hosted gateway. The local owner recovery workflow verifies deployment manifests against an independent read-only node and builds an unsigned Close, Withdraw, or Delayed Recovery envelope for CIP-30 or offline CLI approval.</p><pre class="hash">warppact-v2 recovery-plan --input ./recovery-input.json</pre><p class="muted">Source entrypoint: <code>node off-chain/sdk/src/v2/cli.ts recovery-plan --input ./recovery-input.json</code>.</p><p><a id="wp-v2-local-recovery-link" href="${hrefV2({ version: 'v2', page: 'security', target: 'recovery-builder' })}" data-link="true">Open local recovery builder specification</a> ${policyLink}</p>${securityActionNotice}${recoveryForm}${planHtml}${showWrite ? `<div class="actions">${writeButton('wp-v2-sec-pause', ctx.state?.paused ? 'Unpause vault' : 'Emergency pause vault', ctx, 'security')}${writeButton('wp-v2-sec-recover', 'Start 7-day recovery', ctx, 'security', true)}</div>` : ''}</section>${renderPendingZone(ctx)}`;
}

function renderSettingsPage(ctx: PageContext): string {
  const showWrite = canShowWriteControls(ctx, 'settings');
  const membersHtml = ctx.members
    .map(
      (m) =>
        `<tr><td>${escapeHtml(m.user)}</td><td><span class="badge">${escapeHtml(m.role)}</span></td><td>${escapeHtml(m.status)}</td></tr>`,
    )
    .join('');
  const tiers: readonly { readonly id: BillingTierKey; readonly label: string; readonly price: string }[] = [
    { id: 'free-self-host', label: 'Self-Hosted Free', price: '$0/mo' },
    { id: 'team-29', label: 'Team', price: '$29/mo' },
    { id: 'org-79', label: 'Organization', price: '$79/mo' },
    { id: 'multi-dept-299', label: 'Multi-Dept', price: '$299/mo' },
    { id: 'dedicated', label: 'Dedicated', price: 'Custom' },
  ];
  const tierHtml = tiers
    .map(
      (t) =>
        `<li class="card"><h3>${escapeHtml(t.label)}</h3><p><strong>${escapeHtml(t.price)}</strong>${t.id === ctx.billingTier ? ' <span class="badge ok">Selected</span>' : ''}</p></li>`,
    )
    .join('');
  const enrollFeedback = ctx.enrollMessage
    ? `<div class="notice info" id="wp-v2-enroll-feedback"><p>${escapeHtml(ctx.enrollMessage)}</p></div>`
    : '';
  const enrollForm = showWrite
    ? `<form id="wp-v2-enroll-form" class="v2-form"><div class="form-grid"><div class="form-field"><label for="wp-v2-enroll-name">Organization name</label><input id="wp-v2-enroll-name" type="text" value="${escapeHtml(ctx.orgName)}" maxlength="80"></div><div class="form-field"><label for="wp-v2-enroll-network">Network genesis (64 hex)</label><input id="wp-v2-enroll-network" type="text" value="${escapeHtml(ctx.genesis)}" maxlength="64"></div></div><div class="actions">${writeButton('wp-v2-enroll-org', 'Enroll new organization', ctx, 'settings')}</div></form>`
    : '';

  return [
    `<section class="panel" aria-labelledby="wp-v2-set-enroll"><h2 id="wp-v2-set-enroll">Organization self-enrollment</h2><p>Organization: <strong>${escapeHtml(ctx.orgName)}</strong> (<code class="hash">${escapeHtml(ctx.org)}</code>)</p>${enrollFeedback}${enrollForm}</section>`,
    `<section class="panel" aria-labelledby="wp-v2-set-members"><h2 id="wp-v2-set-members">Members &amp; RBAC roles</h2><table class="data-table"><thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col">Status</th></tr></thead><tbody>${membersHtml}</tbody></table></section>`,
    `<section class="panel" aria-labelledby="wp-v2-set-billing"><h2 id="wp-v2-set-billing">Billing tier (hypotheses; settlement bps requires explicit consent)</h2><ul class="cards">${tierHtml}</ul></section>`,
  ].join('');
}

export function renderPageBodyHtml(route: RouteV2Page, ctx: PageContext): string {
  const meta = V2_PAGE_CATALOG[route.page];
  const deniedBanner =
    ctx.access === 'denied'
      ? `<div class="notice error" role="alert" id="wp-v2-denied-banner"><p class="notice-title">Access denied (403 SCOPE)</p><p>Your current credential or role (${escapeHtml(ctx.role)}) cannot perform write actions on ${escapeHtml(meta.label)}.</p></div>`
      : '';
  const loadingIndicator =
    ctx.loadingState === 'loading'
      ? `<p class="loading" aria-busy="true" id="wp-v2-loading">Loading ${escapeHtml(meta.label)} state...</p>`
      : '';

  let bodyHtml = '';
  switch (route.page) {
    case 'overview':
      bodyHtml = renderOverviewPage(ctx);
      break;
    case 'treasury':
      bodyHtml = renderTreasuryPage(ctx);
      break;
    case 'vaults':
      bodyHtml = renderVaultsPage(ctx, route.target);
      break;
    case 'agents':
      bodyHtml = renderAgentsPage(ctx);
      break;
    case 'policies':
      bodyHtml = renderPoliciesPage(ctx);
      break;
    case 'commerce':
      bodyHtml = renderCommercePage(ctx);
      break;
    case 'merchants':
      bodyHtml = renderMerchantsPage(ctx);
      break;
    case 'payroll':
      bodyHtml = renderPayrollPage(ctx);
      break;
    case 'campaigns':
      bodyHtml = renderCampaignsPage(ctx);
      break;
    case 'governance':
      bodyHtml = renderGovernancePage(ctx);
      break;
    case 'analytics':
      bodyHtml = renderAnalyticsPage(ctx);
      break;
    case 'activity':
      bodyHtml = renderActivityPage(ctx);
      break;
    case 'developer':
      bodyHtml = renderDeveloperPage(ctx);
      break;
    case 'reports':
      bodyHtml = renderReportsPage(ctx);
      break;
    case 'security':
      bodyHtml = renderSecurityPage(ctx);
      break;
    case 'settings':
      bodyHtml = renderSettingsPage(ctx);
      break;
  }

  return [
    `<h1 tabindex="-1">${escapeHtml(meta.label)}</h1>`,
    `<p class="lead">${escapeHtml(meta.subtitle)}</p>`,
    renderConfidenceBanner(ctx),
    deniedBanner,
    renderErrorRegion(ctx),
    renderSignedConfirmationPanel(ctx),
    loadingIndicator,
    bodyHtml,
  ].join('');
}

export function renderShellHtml(route: RouteV2Page, ctx: PageContext): string {
  const navItems = V2_PAGES.map((p) => {
    const m = V2_PAGE_CATALOG[p];
    const current = p === route.page ? ' aria-current="page"' : '';
    return `<li><a href="${hrefV2({ version: 'v2', page: p, target: null })}" data-link="true"${current}>${escapeHtml(m.label)}</a></li>`;
  }).join('');

  const activeWallet = ctx.connectedWallets.find((w) => w.active);
  const headerWalletBadge = activeWallet
    ? `<span class="badge ok" id="wp-v2-wallet-badge">${escapeHtml(activeWallet.name)} (${escapeHtml(activeWallet.keyHash.slice(0, 8))}...)</span>`
    : `<a class="btn-link secondary" id="wp-v2-header-connect" href="/v2/vaults" data-link="true">Connect CIP-30 wallet</a>`;

  return [
    `<a class="skip-link" href="#main">Skip to main content</a>`,
    `<div class="shell-v2">`,
    `<aside class="sidebar-v2" id="wp-v2-sidebar">`,
    `<div class="sidebar-top"><a class="brand" href="/v2/overview" data-link="true"><span class="brand-mark" aria-hidden="true"></span>WarpPact V2</a><button type="button" id="wp-v2-menu" class="menu-toggle secondary" aria-expanded="false" aria-controls="wp-v2-nav">Menu</button></div>`,
    `<nav id="wp-v2-nav" class="side-nav" aria-label="WarpPact V2 Navigation"><ul>${navItems}</ul></nav>`,
    `<p class="muted"><a href="/" data-link="true">Switch to V1 Owner Console</a></p>`,
    `</aside>`,
    `<div class="content-v2">`,
    `<header class="site-header"><div class="header-badges"><span class="badge">${escapeHtml(ctx.network)}</span><span class="badge ${ctx.confidence}">${escapeHtml(ctx.confidence)}</span><span class="badge info">${escapeHtml(ctx.role)}</span></div><div class="header-wallet">${headerWalletBadge}</div></header>`,
    `<main id="main" tabindex="-1">${renderPageBodyHtml(route, ctx)}</main>`,
    `<footer class="site-footer"><span>Owner keys stay in CIP-30 wallet or offline CLI.</span><a href="${hrefV2({ version: 'v2', page: 'security', target: 'recovery' })}" data-link="true">Local gateway-off recovery builder</a></footer>`,
    `</div>`,
    `</div>`,
    `<div id="wp-v2-status" class="visually-hidden" role="status" aria-live="polite"></div>`,
  ].join('');
}

export { computeBrowserPreview };
