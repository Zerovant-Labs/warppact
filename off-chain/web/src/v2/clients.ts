import * as c from '@warppact/contracts-v2';
import type {
  Failure,
  Intent,
  Lock,
  Operation,
  Point,
  Pool,
  Preview,
  Read,
  Receipt,
  Scope,
} from '@warppact/contracts-v2';
import { signOwnerChallengeWithCip30, signTransactionWithCip30, type ConnectedCip30Wallet } from './wallet.ts';

export class WebApiError extends Error {
  readonly code: Failure['code'];
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(code: Failure['code'], message: string, retryable = false, op: string | null = null) {
    super(message);
    this.name = 'WebApiError';
    this.code = code;
    this.op = op;
    this.retryable = retryable;
  }

  toFailure(): Failure {
    return { code: this.code, op: this.op, retryable: this.retryable };
  }
}

export type OrgBaseParams = {
  readonly network: string;
  readonly org: string;
};

export type VaultBaseParams = OrgBaseParams & {
  readonly account: string;
};

export type OwnerChallengePayload = {
  readonly domain: 'warppact-owner-receipt-v2';
  readonly origin: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly ownerKeyHash: string;
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
};

export type OwnerChallengeResponse = {
  readonly challenge: OwnerChallengePayload;
  readonly messageText: string;
  readonly messageHex: string;
  readonly nonce: string;
  readonly expiresAtMs: string;
};

export type OwnerChallengeProof =
  | {
      readonly scheme: 'ed25519';
      readonly nonce: string;
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly nonce: string;
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };

export type SignedReceiptArtifact = {
  readonly keyId: string;
  readonly algorithm: 'Ed25519';
  readonly publicKeyHex: string;
  readonly payload: {
    readonly domain: 'warppact-merchant-receipt-v2';
    readonly quoteId: string;
    readonly network: string;
    readonly org: string;
    readonly account: string;
    readonly receipt: Receipt;
    readonly confirmed: boolean;
    readonly deliveredHistoryPreserved: boolean;
    readonly issuedAtMs: string;
  };
  readonly payloadHash: string;
  readonly signatureHex: string;
};

export type OwnerReceiptItem = {
  readonly receipt: Receipt;
  readonly confirmed: boolean;
  readonly delivery: Receipt['delivery'];
  readonly resourceHash: string | null;
  readonly resource: { readonly mediaType: string; readonly bodyBase64: string } | null;
  readonly deliveredHistoryPreserved: boolean;
  readonly signedReceipt?: SignedReceiptArtifact;
};

export type RequestOptions = {
  readonly fetchFn?: typeof fetch;
  readonly headers?: Readonly<Record<string, string>>;
  readonly readRetries?: number;
  readonly retryDelayMs?: number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
};

const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_RESPONSE_BYTES = 262144;
const RETRYABLE_CODES = new Set<Failure['code']>(['STALE', 'UNKNOWN']);

function assertOrgBase(base: OrgBaseParams): void {
  if (!HEX64_RE.test(base.network) || !UUID_RE.test(base.org)) {
    throw new WebApiError('INVALID', 'Invalid network genesis or org UUID');
  }
}

function assertVaultBase(base: VaultBaseParams): void {
  assertOrgBase(base);
  if (!HEX56_RE.test(base.account)) {
    throw new WebApiError('INVALID', 'Invalid 56-hex vault account key');
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new WebApiError('INVALID', 'Non-finite number in JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (const k of keys) {
      if (obj[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new WebApiError('INVALID', 'Unsupported JSON value');
}

export async function sha256Utf8Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let out = '';
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) return out + decoder.decode();
    total += next.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new WebApiError('INVALID', 'Response exceeded maximum byte bound');
    }
    out += decoder.decode(next.value, { stream: true });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractErrorEnvelope(parsed: unknown): Failure | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const target =
    obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
      ? (obj.error as Record<string, unknown>)
      : obj;
  if (
    typeof target.code === 'string' &&
    ['INVALID', 'AUTH', 'SCOPE', 'ABSENT', 'CONFLICT', 'POLICY', 'STALE', 'UNKNOWN'].includes(target.code)
  ) {
    return {
      code: target.code as Failure['code'],
      op: typeof target.op === 'string' && UUID_RE.test(target.op) ? target.op : null,
      retryable: typeof target.retryable === 'boolean' ? target.retryable : false,
    };
  }
  return null;
}

export async function requestJsonBounded<T>(
  url: string,
  init: {
    readonly method: 'GET' | 'POST';
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: unknown;
  },
  opts: RequestOptions = {},
): Promise<{ readonly status: number; readonly headers: Headers; readonly data: T; readonly rawText: string }> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const maxBytes = opts.maxBytes ?? MAX_RESPONSE_BYTES;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const retries = init.method === 'GET' ? (opts.readRetries ?? 2) : 0;
  const retryDelayMs = opts.retryDelayMs ?? 100;

  let lastError: WebApiError | null = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        ...(opts.headers ?? {}),
        ...(init.headers ?? {}),
      };
      let bodyText: string | undefined;
      if (init.body !== undefined) {
        headers['content-type'] = 'application/json';
        bodyText = JSON.stringify(init.body);
      }
      const res = await fetchFn(url, {
        method: init.method,
        redirect: 'error',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        ...(bodyText === undefined ? {} : { body: bodyText }),
      });
      const rawText = await readBoundedText(res, maxBytes);
      let parsed: unknown;
      try {
        parsed = rawText.length > 0 ? JSON.parse(rawText) : {};
      } catch {
        throw new WebApiError('INVALID', `Malformed JSON response from ${url}`);
      }
      if (!res.ok) {
        const failEnv = extractErrorEnvelope(parsed);
        if (failEnv) {
          throw new WebApiError(failEnv.code, `Backend returned ${failEnv.code}`, failEnv.retryable, failEnv.op);
        }
        throw new WebApiError(
          res.status === 401
            ? 'AUTH'
            : res.status === 403
              ? 'SCOPE'
              : res.status === 404
                ? 'ABSENT'
                : res.status === 409
                  ? 'CONFLICT'
                  : res.status === 422
                    ? 'POLICY'
                    : 'UNKNOWN',
          `Backend HTTP ${res.status}`,
          res.status >= 500,
        );
      }
      return { status: res.status, headers: res.headers, data: parsed as T, rawText };
    } catch (err) {
      const mapped =
        err instanceof WebApiError
          ? err
          : new WebApiError('UNKNOWN', 'Backend service unavailable', true);
      lastError = mapped;
      if (init.method !== 'GET' || attempt >= retries || !mapped.retryable || !RETRYABLE_CODES.has(mapped.code)) {
        throw mapped;
      }
      await sleep(retryDelayMs * (attempt + 1));
    }
  }
  throw lastError ?? new WebApiError('UNKNOWN', 'Backend request failed', true);
}

export function createOrgConsoleClient(basePrefix = '/v2/api/org', defaults: RequestOptions = {}) {
  const base = basePrefix.replace(/\/+$/, '');
  const call = async <T>(
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
    authToken?: string,
  ): Promise<T> => {
    const headers: Record<string, string> = {};
    if (authToken) headers.authorization = `Bearer ${authToken}`;
    const res = await requestJsonBounded<T>(`${base}${path}`, { method, headers, body }, defaults);
    return res.data;
  };

  const vaultPath = (b: VaultBaseParams) => {
    assertVaultBase(b);
    return `/v2/${b.network}/orgs/${b.org}/vaults/${b.account}`;
  };
  const orgPath = (b: OrgBaseParams) => {
    assertOrgBase(b);
    return `/v2/${b.network}/orgs/${b.org}`;
  };

  return {
    enrollOrg(name: string, network: string, authToken?: string) {
      return call<{ readonly org: string; readonly name: string; readonly network: string }>(
        '/v2/orgs',
        'POST',
        { name, network },
        authToken,
      );
    },
    listPage<T = unknown>(
      b: OrgBaseParams,
      page: string,
      query: { readonly after?: string; readonly limit?: number; readonly account?: string } = {},
      authToken?: string,
    ) {
      const params = new URLSearchParams();
      if (query.after) params.set('after', query.after);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.account) params.set('account', query.account);
      const qs = params.toString();
      return call<{ readonly items: readonly T[]; readonly next: string | null }>(
        `${orgPath(b)}/${encodeURIComponent(page)}${qs ? `?${qs}` : ''}`,
        'GET',
        undefined,
        authToken,
      );
    },
    upsertPageMetadata(
      b: OrgBaseParams,
      page: string,
      payload: { readonly id: string; readonly version: string; readonly record: Record<string, unknown> },
      authToken?: string,
    ) {
      return call<{ readonly id: string; readonly version: string; readonly record: unknown }>(
        `${orgPath(b)}/${encodeURIComponent(page)}`,
        'POST',
        payload,
        authToken,
      );
    },
    registerVault(
      b: OrgBaseParams,
      payload: {
        readonly account: string;
        readonly vaultType: 'dedicated' | 'shared' | 'treasury';
        readonly address: string;
        readonly creationTx: string;
        readonly ownerSetHash: string;
        readonly marker?: '575032';
        readonly version?: string;
        readonly label?: string;
        readonly seedRef?: string;
        readonly genesis32?: string;
        readonly initialOwnersHash32?: string;
        readonly referenceScriptRef?: string | null;
      },
      authToken?: string,
    ) {
      return call(
        `${orgPath(b)}/vaults`,
        'POST',
        {
          account: payload.account,
          type: payload.vaultType,
          manifest: {
            address: payload.address,
            creationTx: payload.creationTx,
            ownerSetHash: payload.ownerSetHash,
            marker: payload.marker ?? '575032',
            ...(payload.label !== undefined ? { label: payload.label } : {}),
            ...(payload.seedRef !== undefined ? { seedRef: payload.seedRef } : {}),
            ...(payload.genesis32 !== undefined ? { genesis32: payload.genesis32 } : {}),
            ...(payload.initialOwnersHash32 !== undefined
              ? { initialOwnersHash32: payload.initialOwnersHash32 }
              : {}),
            ...(payload.referenceScriptRef !== undefined
              ? { referenceScriptRef: payload.referenceScriptRef }
              : {}),
          },
          ...(payload.version !== undefined ? { version: payload.version } : {}),
        },
        authToken,
      );
    },
    listAgents(b: VaultBaseParams, authToken?: string) {
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${vaultPath(b)}/agents`,
        'GET',
        undefined,
        authToken,
      );
    },
    registerAgent(b: VaultBaseParams, payload: { readonly label: string; readonly grantId: string; readonly expiryMs: string }, authToken?: string) {
      return call(`${vaultPath(b)}/agents`, 'POST', payload, authToken);
    },
    provisionAgent(b: VaultBaseParams, principal: string, payload: Record<string, unknown>, authToken?: string) {
      return call(`${vaultPath(b)}/agents/${encodeURIComponent(principal)}/provision`, 'POST', payload, authToken);
    },
    rotateCredential(b: VaultBaseParams, principal: string, payload: Record<string, unknown>, authToken?: string) {
      return call(`${vaultPath(b)}/agents/${encodeURIComponent(principal)}/rotate`, 'POST', payload, authToken);
    },
    transitionAgentStatus(b: VaultBaseParams, principal: string, status: string, authToken?: string) {
      return call(`${vaultPath(b)}/agents/${encodeURIComponent(principal)}/status`, 'POST', { status }, authToken);
    },
    listProposals(b: VaultBaseParams, authToken?: string) {
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${vaultPath(b)}/proposals`,
        'GET',
        undefined,
        authToken,
      );
    },
    createProposal(b: VaultBaseParams, payload: { readonly action: unknown; readonly ref: string; readonly version: string; readonly expiry: string }, authToken?: string) {
      return call(`${vaultPath(b)}/proposals`, 'POST', payload, authToken);
    },
    castProposalVote(b: VaultBaseParams, digest: string, payload: { readonly key: string; readonly witness: string }, authToken?: string) {
      return call(`${vaultPath(b)}/proposals/${encodeURIComponent(digest)}/votes`, 'POST', payload, authToken);
    },
    executeProposal(b: VaultBaseParams, digest: string, authToken?: string) {
      return call(`${vaultPath(b)}/proposals/${encodeURIComponent(digest)}/execute`, 'POST', {}, authToken);
    },
    cancelProposal(b: VaultBaseParams, digest: string, authToken?: string) {
      return call(`${vaultPath(b)}/proposals/${encodeURIComponent(digest)}/cancel`, 'POST', {}, authToken);
    },
    listPayroll(b: OrgBaseParams, account?: string, authToken?: string) {
      const qs = account ? `?account=${encodeURIComponent(account)}` : '';
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${orgPath(b)}/payroll${qs}`,
        'GET',
        undefined,
        authToken,
      );
    },
    upsertPayroll(b: OrgBaseParams, payload: Record<string, unknown>, authToken?: string) {
      return call(`${orgPath(b)}/payroll`, 'POST', payload, authToken);
    },
    listCampaigns(b: OrgBaseParams, account?: string, authToken?: string) {
      const qs = account ? `?account=${encodeURIComponent(account)}` : '';
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${orgPath(b)}/campaigns${qs}`,
        'GET',
        undefined,
        authToken,
      );
    },
    upsertCampaign(b: OrgBaseParams, payload: Record<string, unknown>, authToken?: string) {
      return call(`${orgPath(b)}/campaigns`, 'POST', payload, authToken);
    },
    listJournalReport(b: OrgBaseParams, account?: string, authToken?: string) {
      const qs = account ? `?account=${encodeURIComponent(account)}` : '';
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${orgPath(b)}/reports/journal${qs}`,
        'GET',
        undefined,
        authToken,
      );
    },
    listDepartments(b: OrgBaseParams, authToken?: string) {
      return call<{ readonly items: readonly unknown[] }>(
        `${orgPath(b)}/treasury/departments`,
        'GET',
        undefined,
        authToken,
      );
    },
    upsertDepartment(b: OrgBaseParams, payload: Record<string, unknown>, authToken?: string) {
      return call(`${orgPath(b)}/treasury/departments`, 'POST', payload, authToken);
    },
    listAllocations(b: OrgBaseParams, account?: string, authToken?: string) {
      const qs = account ? `?account=${encodeURIComponent(account)}` : '';
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${orgPath(b)}/treasury/allocations${qs}`,
        'GET',
        undefined,
        authToken,
      );
    },
    requestAllocation(b: VaultBaseParams, payload: Record<string, unknown>, authToken?: string) {
      return call(`${vaultPath(b)}/treasury/allocations`, 'POST', payload, authToken);
    },
    confirmAllocation(b: VaultBaseParams, payload: Record<string, unknown>, authToken?: string) {
      return call(`${vaultPath(b)}/treasury/allocations/confirm`, 'POST', payload, authToken);
    },
    cancelAllocation(b: VaultBaseParams, allocationId: string, authToken?: string) {
      return call(
        `${vaultPath(b)}/treasury/allocations/${encodeURIComponent(allocationId)}/cancel`,
        'POST',
        {},
        authToken,
      );
    },
    listExpenses(b: OrgBaseParams, account?: string, authToken?: string) {
      const qs = account ? `?account=${encodeURIComponent(account)}` : '';
      return call<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${orgPath(b)}/treasury/expenses${qs}`,
        'GET',
        undefined,
        authToken,
      );
    },
    submitExpense(b: VaultBaseParams, payload: Record<string, unknown>, authToken?: string) {
      return call(`${vaultPath(b)}/treasury/expenses`, 'POST', payload, authToken);
    },
    approveExpense(b: VaultBaseParams, expenseId: string, authToken?: string) {
      return call(
        `${vaultPath(b)}/treasury/expenses/${encodeURIComponent(expenseId)}/approve`,
        'POST',
        {},
        authToken,
      );
    },
    rejectExpense(b: VaultBaseParams, expenseId: string, reason: string, authToken?: string) {
      return call(
        `${vaultPath(b)}/treasury/expenses/${encodeURIComponent(expenseId)}/reject`,
        'POST',
        { reason },
        authToken,
      );
    },
    getVaultAccounting(b: VaultBaseParams, authToken?: string) {
      return call(`${vaultPath(b)}/treasury/accounting`, 'GET', undefined, authToken);
    },
    reconcileTreasury(b: VaultBaseParams, authToken?: string) {
      return call(`${vaultPath(b)}/treasury/reconcile`, 'POST', {}, authToken);
    },
    getTreasuryReport(b: OrgBaseParams, account?: string, authToken?: string) {
      const qs = account ? `?account=${encodeURIComponent(account)}` : '';
      return call(`${orgPath(b)}/treasury/reports${qs}`, 'GET', undefined, authToken);
    },
    verifyInternalNetZero(b: OrgBaseParams, authToken?: string) {
      return call<{ readonly balanced: boolean; readonly internalNetDelta: string }>(
        `${orgPath(b)}/treasury/internal-audit`,
        'GET',
        undefined,
        authToken,
      );
    },
  };
}

export type OwnerTxBuildResponse = {
  readonly draft: {
    readonly preview: Preview;
    readonly bodyHex: string;
    readonly bodyHash: string;
  };
  readonly unsignedTxHex: string;
  readonly nextState: unknown;
  readonly action: unknown;
  readonly role: 'owner' | 'recovery';
  readonly requiredSignerHashes: readonly string[];
  readonly validToSlot: string;
  readonly upperMs: string;
  readonly changeAddress: string;
  readonly payouts: readonly unknown[];
};

export type OwnerTxPublishResponse = {
  readonly draft: OwnerTxBuildResponse['draft'];
  readonly unsignedTxHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly scriptHash: string;
  readonly scriptAddress: string;
  readonly genesis32: string;
  readonly seedRef: string;
  readonly initialOwnersHash32: string;
  readonly referenceOutputIndex: 0;
  readonly proposedReferenceScriptRef: string;
};

export type OwnerVaultReadResponse = {
  readonly found: boolean;
  readonly read: Read | null;
  readonly descriptor?: {
    readonly account: string;
    readonly scriptHash: string;
    readonly scriptAddress: string;
    readonly scriptAddressHex: string;
    readonly markerAssetNameHex: string;
    readonly version: 'V3';
    readonly genesis32: string;
    readonly seedRef: string;
    readonly initialOwnersHash32: string;
  };
};

export function createOwnerTxClient(basePrefix = '/v2/api/owner/tx', defaults: RequestOptions = {}) {
  const base = basePrefix.replace(/\/+$/, '');
  const vaultReadUrl = base.endsWith('/tx') ? `${base.slice(0, -3)}/vault/read` : `${base}/vault/read`;
  const apiRoot = base.startsWith('/v2/api/') ? '/v2/api' : '';
  return {
    publishScript(payload: Record<string, unknown>) {
      return requestJsonBounded<OwnerTxPublishResponse>(`${base}/publish-script`, {
        ...defaults,
        method: 'POST',
        body: payload,
      });
    },
    readVault(payload: Record<string, unknown>) {
      return requestJsonBounded<OwnerVaultReadResponse>(vaultReadUrl, {
        ...defaults,
        method: 'POST',
        body: payload,
      });
    },
    build(payload: Record<string, unknown>) {
      return requestJsonBounded<OwnerTxBuildResponse>(`${base}/build`, {
        ...defaults,
        method: 'POST',
        body: payload,
      });
    },
    assemble(payload: {
      readonly draft: OwnerTxBuildResponse['draft'];
      readonly witness: { readonly bodyHash: string; readonly witnessSetHex: string };
      readonly network?: 'preprod' | 'devnet';
    }) {
      return requestJsonBounded<{ readonly signedTxCborHex: string; readonly txHash: string }>(
        `${base}/assemble`,
        {
          ...defaults,
          method: 'POST',
          body: payload,
        },
      );
    },
    submitSignedTx(signedTxCborHex: string, nodeSubmitPath = `${apiRoot}/node/submit`) {
      return requestJsonBounded<{ readonly outcome: string; readonly txId?: string | null }>(
        nodeSubmitPath,
        {
          ...defaults,
          method: 'POST',
          body: { signedTxCborHex },
        },
      );
    },
    observeTx(txId: string, observerBase = `${apiRoot}/observer`) {
      return requestJsonBounded<{
        readonly kind: string;
        readonly depth?: string;
        readonly point?: Point | null;
        readonly success?: boolean | null;
      }>(`${observerBase.replace(/\/+$/, '')}/tx/${txId}`, {
        ...defaults,
        method: 'GET',
      });
    },
    async buildAndSignPublishScript(
      wallet: ConnectedCip30Wallet,
      payload: Record<string, unknown>,
      partialSign = true,
    ) {
      const builtRes = await this.publishScript(payload);
      const built = builtRes.data;
      const signed = await signTransactionWithCip30(wallet.api, built.unsignedTxHex, partialSign);
      if (!signed.ok) {
        throw new WebApiError(signed.code === 'DECLINED' ? 'AUTH' : 'POLICY', signed.reason);
      }
      const assembled = await this.assemble({
        draft: built.draft,
        witness: {
          bodyHash: built.draft.bodyHash,
          witnessSetHex: signed.witnessSetHex,
        },
      });
      return { built, assembled: assembled.data };
    },
    async buildAndSignWithWallet(
      wallet: ConnectedCip30Wallet,
      payload: Record<string, unknown>,
      partialSign = true,
    ) {
      const builtRes = await this.build(payload);
      const built = builtRes.data;
      const signed = await signTransactionWithCip30(wallet.api, built.unsignedTxHex, partialSign);
      if (!signed.ok) {
        throw new WebApiError(signed.code === 'DECLINED' ? 'AUTH' : 'POLICY', signed.reason);
      }
      const assembled = await this.assemble({
        draft: built.draft,
        witness: {
          bodyHash: built.draft.bodyHash,
          witnessSetHex: signed.witnessSetHex,
        },
      });
      return { built, assembled: assembled.data };
    },
  };
}

export function createGatewayReadClient(basePrefix = '/v2/api/gateway', defaults: RequestOptions = {}) {
  const base = basePrefix.replace(/\/+$/, '');
  const vaultPath = (b: VaultBaseParams) => {
    assertVaultBase(b);
    return `/v2/${b.network}/orgs/${b.org}/vaults/${b.account}`;
  };
  return {
    async selectVaults(b: OrgBaseParams, authToken?: string) {
      assertOrgBase(b);
      const headers: Record<string, string> = authToken ? { authorization: `Bearer ${authToken}` } : {};
      const res = await requestJsonBounded<{ readonly items: readonly unknown[]; readonly next: string | null }>(
        `${base}/v2/${b.network}/orgs/${b.org}/vaults`,
        { method: 'GET', headers },
        defaults,
      );
      return res.data;
    },
    async balance(b: VaultBaseParams, authToken?: string) {
      const headers: Record<string, string> = authToken ? { authorization: `Bearer ${authToken}` } : {};
      const res = await requestJsonBounded(
        `${base}${vaultPath(b)}/balance`,
        { method: 'GET', headers },
        defaults,
      );
      return res.data;
    },
    async permissions(b: VaultBaseParams, authToken?: string) {
      const headers: Record<string, string> = authToken ? { authorization: `Bearer ${authToken}` } : {};
      const res = await requestJsonBounded(
        `${base}${vaultPath(b)}/permissions`,
        { method: 'GET', headers },
        defaults,
      );
      return res.data;
    },
    async preview(b: VaultBaseParams, intentVal: Intent, authToken?: string): Promise<Preview> {
      const checked = c.intent(intentVal);
      const headers: Record<string, string> = authToken ? { authorization: `Bearer ${authToken}` } : {};
      const res = await requestJsonBounded<unknown>(
        `${base}${vaultPath(b)}/preview`,
        { method: 'POST', headers, body: checked },
        defaults,
      );
      return c.preview(res.data);
    },
    async status(b: VaultBaseParams, opId: string, authToken?: string): Promise<Operation> {
      if (!UUID_RE.test(opId)) throw new WebApiError('INVALID', 'Invalid operation UUID');
      const headers: Record<string, string> = authToken ? { authorization: `Bearer ${authToken}` } : {};
      const res = await requestJsonBounded<unknown>(
        `${base}${vaultPath(b)}/operations/${opId}`,
        { method: 'GET', headers },
        defaults,
      );
      return c.operation(res.data);
    },
    async receipt(b: VaultBaseParams, receiptId: string, authToken?: string): Promise<Receipt> {
      if (!UUID_RE.test(receiptId)) throw new WebApiError('INVALID', 'Invalid receipt UUID');
      const headers: Record<string, string> = authToken ? { authorization: `Bearer ${authToken}` } : {};
      const res = await requestJsonBounded<unknown>(
        `${base}${vaultPath(b)}/receipts/${receiptId}`,
        { method: 'GET', headers },
        defaults,
      );
      return c.receipt(res.data);
    },
  };
}

export function createOwnerReceiptsClient(basePrefix = '/v2/api/merchant', defaults: RequestOptions = {}) {
  const base = basePrefix.replace(/\/+$/, '');

  // Owner receipt queries must never transmit agent bearer credentials (FIX-06).
  const sanitizedHeaders = (callerOrigin: string): Record<string, string> => ({
    origin: callerOrigin,
  });

  return {
    async requestChallenge(
      scopeVal: Scope,
      ownerKeyHash: string,
      callerOrigin: string,
    ): Promise<OwnerChallengeResponse> {
      const checkedScope = c.scope(scopeVal);
      if (!HEX56_RE.test(ownerKeyHash)) {
        throw new WebApiError('INVALID', 'ownerKeyHash must be 56 lowercase hex chars');
      }
      const res = await requestJsonBounded<OwnerChallengeResponse>(
        `${base}/owner/receipts/challenge`,
        {
          method: 'POST',
          headers: sanitizedHeaders(callerOrigin),
          body: { origin: callerOrigin, scope: checkedScope, ownerKeyHash },
        },
        defaults,
      );
      return res.data;
    },

    async listReceipts(
      scopeVal: Scope,
      proof: OwnerChallengeProof,
      callerOrigin: string,
      limit = 50,
    ): Promise<readonly OwnerReceiptItem[]> {
      const checkedScope = c.scope(scopeVal);
      const res = await requestJsonBounded<{ readonly receipts: readonly OwnerReceiptItem[] }>(
        `${base}/owner/receipts`,
        {
          method: 'POST',
          headers: sanitizedHeaders(callerOrigin),
          body: { origin: callerOrigin, scope: checkedScope, proof, limit },
        },
        defaults,
      );
      if (!Array.isArray(res.data.receipts)) {
        throw new WebApiError('INVALID', 'Malformed owner receipt list');
      }
      return res.data.receipts;
    },

    async downloadSignedReceipt(
      network: string,
      quoteId: string,
      proof: OwnerChallengeProof,
      callerOrigin: string,
    ): Promise<{
      readonly artifact: SignedReceiptArtifact;
      readonly filename: string;
      readonly rawJson: string;
      readonly payloadHashValid: boolean;
      readonly signatureHeader: string | null;
      readonly keyIdHeader: string | null;
    }> {
      if (!HEX64_RE.test(network) || !UUID_RE.test(quoteId)) {
        throw new WebApiError('INVALID', 'Invalid network or quoteId for receipt download');
      }
      const res = await requestJsonBounded<SignedReceiptArtifact>(
        `${base}/owner/receipts/${quoteId}/download`,
        {
          method: 'POST',
          headers: sanitizedHeaders(callerOrigin),
          body: { origin: callerOrigin, network, proof },
        },
        defaults,
      );
      const artifact = res.data;
      if (
        !artifact ||
        artifact.algorithm !== 'Ed25519' ||
        artifact.payload?.domain !== 'warppact-merchant-receipt-v2'
      ) {
        throw new WebApiError('INVALID', 'Invalid signed receipt artifact format');
      }
      const computedHash = await sha256Utf8Hex(canonicalJson(artifact.payload));
      const payloadHashValid = computedHash === artifact.payloadHash;
      if (!payloadHashValid) {
        throw new WebApiError('POLICY', 'Signed receipt payload hash mismatch');
      }
      const disp = res.headers.get('content-disposition') ?? '';
      const fnMatch = /filename="([^"]+)"/.exec(disp);
      const filename = fnMatch ? fnMatch[1] : `warppact-receipt-${artifact.payload.receipt.id}.json`;
      return {
        artifact,
        filename,
        rawJson: res.rawText,
        payloadHashValid,
        signatureHeader: res.headers.get('x-warppact-receipt-signature'),
        keyIdHeader: res.headers.get('x-warppact-receipt-key-id'),
      };
    },

    async listWithCip30Wallet(
      wallet: ConnectedCip30Wallet,
      scopeVal: Scope,
      callerOrigin: string,
      limit = 50,
    ): Promise<readonly OwnerReceiptItem[]> {
      const challenge = await this.requestChallenge(scopeVal, wallet.ownerKeyHash, callerOrigin);
      const signed = await signOwnerChallengeWithCip30(
        wallet.api,
        wallet.changeAddressHex,
        challenge.messageHex,
        challenge.nonce,
      );
      if (!signed.ok) {
        throw new WebApiError(signed.code === 'DECLINED' ? 'AUTH' : 'POLICY', signed.reason);
      }
      return this.listReceipts(scopeVal, signed.proof, callerOrigin, limit);
    },
  };
}

export function computeLockClaimSummary(
  rawLock: Lock,
  atMsInput: string,
): {
  readonly vested: string;
  readonly claimed: string;
  readonly claimable: string;
  readonly remaining: string;
  readonly cliffReached: boolean;
} {
  const lock = c.lock(rawLock);
  const atMs = BigInt(c.amount(atMsInput));
  const start = BigInt(lock.start);
  const cliff = BigInt(lock.cliff);
  const end = BigInt(lock.end);
  const total = BigInt(lock.total);
  const claimed = BigInt(lock.claimed);

  let vested = 0n;
  if (atMs >= cliff) {
    if (lock.steps.length === 0) {
      if (atMs >= end) {
        vested = total;
      } else if (atMs > start && end > start) {
        vested = (total * (atMs - start)) / (end - start);
      }
    } else {
      for (const step of lock.steps) {
        if (BigInt(step.at) <= atMs) vested += BigInt(step.q);
      }
    }
  }
  const claimable = vested > claimed ? vested - claimed : 0n;
  const remaining = total > claimed ? total - claimed : 0n;
  return {
    vested: vested.toString(),
    claimed: claimed.toString(),
    claimable: claimable.toString(),
    remaining: remaining.toString(),
    cliffReached: atMs >= cliff,
  };
}

export function checkPoolRedeemEligibility(
  rawPool: Pool,
  nullifierHex: string,
  qInput: string,
  nowMsInput: string,
): { readonly eligible: boolean; readonly reason: string } {
  const pool = c.pool(rawPool);
  if (!HEX64_RE.test(nullifierHex)) {
    return { eligible: false, reason: 'Invalid 64-hex nullifier hash.' };
  }
  const q = BigInt(c.amount(qInput));
  const now = BigInt(c.amount(nowMsInput));
  if (q <= 0n) {
    return { eligible: false, reason: 'Redemption amount must be positive.' };
  }
  if (now >= BigInt(pool.end)) {
    return { eligible: false, reason: 'Campaign reward pool has expired.' };
  }
  if (q > BigInt(pool.remaining)) {
    return { eligible: false, reason: 'Redemption exceeds remaining pool balance.' };
  }
  if (pool.usedHashes.includes(nullifierHex)) {
    return { eligible: false, reason: 'Nullifier has already been redeemed.' };
  }
  if (pool.revokedHashes.includes(nullifierHex)) {
    return { eligible: false, reason: 'Nullifier has been revoked by pool owner.' };
  }
  if (pool.usedHashes.length + pool.revokedHashes.length >= 32) {
    return { eligible: false, reason: 'Pool nullifier slot capacity (32) reached.' };
  }
  return { eligible: true, reason: 'Eligible for attested reward redemption.' };
}
