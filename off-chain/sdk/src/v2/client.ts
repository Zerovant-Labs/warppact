import type { Action, Intent, Lock, Operation, Point, Pool, Preview, Receipt, State } from '@warppact/contracts-v2';
import {
  HTTP_STATUS_V2,
  WarpPactV2Error,
  addMemberRequestSchema,
  agentAuthorizeRequestSchema,
  agentAuthorizeResponseSchema,
  agentItemSchema,
  agentStatusRequestSchema,
  agentStatusResponseSchema,
  assertNoSecretFields,
  balanceSnapshotSchema,
  buildOrgPath,
  buildVaultBasePath,
  canonicalJson,
  computeClaimableAt,
  computeDebit,
  computeFee,
  computeProposalDigestV2,
  computeVestedAt,
  contractsV2 as c,
  cursorPageSchema,
  encodeWire,
  enrollmentRequestSchema,
  expenseCreateRequestSchema,
  expenseItemSchema,
  extendedPageSchema,
  failureSchema,
  hexHash,
  hexKey,
  humanPageSchema,
  intentDigestV2,
  journalLegInputSchema,
  journalRowSchema,
  memberAssignRequestSchema,
  memberAssignResponseSchema,
  memberResponseSchema,
  memberStatusRequestSchema,
  memberStatusResponseSchema,
  merchantItemSchema,
  orgBase,
  orgHealthSchema,
  orgVaultItemSchema,
  pageCursor,
  pageMetadataResponseSchema,
  pageMetadataUpsertRequestSchema,
  parseEnrollmentResponse,
  payRequestSchema,
  permissionsSnapshotSchema,
  policySnapshotRequestSchema,
  policySnapshotResponseSchema,
  projectionItemSchema,
  proposalCancelResponseSchema,
  proposalCreateRequestSchema,
  proposalCreateResponseSchema,
  proposalExecuteResponseSchema,
  proposalItemSchema,
  proposalVoteRequestSchema,
  proposalVoteResponseSchema,
  provisionCredentialRequestSchema,
  provisionCredentialResponseSchema,
  registerAgentRequestSchema,
  registerAgentResponseSchema,
  registerMerchantRequestSchema,
  registerMerchantResponseSchema,
  registerVaultRequestSchema,
  registerVaultResponseSchema,
  rotateCredentialRequestSchema,
  rotateCredentialResponseSchema,
  rotateVaultCredentialRequestSchema,
  strictList,
  strictPlainJsonObject,
  strictRecord,
  strictText,
  uuidV4,
  validateRewardRedemptionPreview,
  vaultBase,
  vaultManifestPageSchema,
  vaultRotateOwnersRequestSchema,
  vaultRotateOwnersResponseSchema,
  type AgentItem,
  type AgentStatus,
  type BalanceSnapshot,
  type Decode,
  type ExpenseItem,
  type ExpenseStatus,
  type GrantRecord,
  type JournalLegInput,
  type JournalRow,
  type MemberRecord,
  type MemberStatus,
  type MerchantItem,
  type OrgBase,
  type OrgEnrollmentResponse,
  type OrgHealth,
  type OrgRole,
  type OrgVaultItem,
  type PermissionsSnapshot,
  type ProjectionItem,
  type ProposalItem,
  type VaultBase,
  type VaultManifestPage,
  type VaultType,
  type WalletVerb,
} from './codecs.ts';
import { createCommerceClientV2, type CommerceClientV2 } from './commerce.ts';
import {
  buildOfflineRecoveryPlan,
  createDirectRecoverySession,
  verifyAccountManifest,
  verifyDeploymentManifest,
} from './recovery.ts';
import type { ExtendedPageV2, HumanPageV2 } from './verbs.ts';

export type CallOptions = {
  readonly signal?: AbortSignal;
};

export type SelectOptions = CallOptions & {
  readonly after?: string;
  readonly limit?: number;
};

export type OrgQueryOptions = SelectOptions & {
  readonly account?: string;
};

export type StatusOptions = CallOptions & {
  readonly waitMs?: number;
};

export type WaitOptions = CallOptions & {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly maxIntervalMs?: number;
};

export type ClientV2Options = {
  readonly baseUrl: string;
  readonly token: string;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly writeTimeoutMs?: number;
  readonly readRetries?: number;
  readonly retryDelayMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly commerceTimeoutMs?: number;
  readonly commerceAccessToken?: string;
};

export type PageResultV2<T> = {
  readonly items: readonly T[];
  readonly next: string | null;
};

export interface WarpPactV2Client {
  select(base: OrgBase, options?: SelectOptions): Promise<VaultManifestPage>;
  balance(base: VaultBase, options?: CallOptions): Promise<BalanceSnapshot>;
  permissions(base: VaultBase, options?: CallOptions): Promise<PermissionsSnapshot>;
  preview(base: VaultBase, intent: Intent, options?: CallOptions): Promise<Preview>;
  pay(base: VaultBase, intent: Intent, digest: string, options?: CallOptions): Promise<Operation>;
  status(base: VaultBase, opId: string, options?: StatusOptions): Promise<Operation>;
  receipt(base: VaultBase, receiptId: string, options?: CallOptions): Promise<Receipt>;
  waitForOperation(base: VaultBase, opId: string, options?: WaitOptions): Promise<Operation>;

  readonly orgs: {
    enroll(input: { readonly name: string; readonly network: string }, options?: CallOptions): Promise<OrgEnrollmentResponse>;
    health(base: OrgBase, options?: CallOptions): Promise<OrgHealth>;
    readonly members: {
      list(base: OrgBase, options?: SelectOptions): Promise<PageResultV2<Record<string, unknown>>>;
      add(
        base: OrgBase,
        input: { readonly userId: string; readonly role: OrgRole; readonly status?: MemberStatus },
        options?: CallOptions,
      ): Promise<MemberRecord>;
      updateStatus(
        base: OrgBase,
        userId: string,
        status: MemberStatus,
        options?: CallOptions,
      ): Promise<ReturnType<typeof memberStatusResponseSchema>>;
      assignVault(
        base: OrgBase,
        userId: string,
        account: string,
        options?: CallOptions,
      ): Promise<ReturnType<typeof memberAssignResponseSchema>>;
    };
    readonly pages: {
      list(base: OrgBase, page: ExtendedPageV2, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
      upsert(
        base: OrgBase,
        page: HumanPageV2,
        input: { readonly id: string; readonly version: string; readonly record: Record<string, unknown> },
        options?: CallOptions,
      ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    };
  };

  readonly vaults: {
    select(base: OrgBase, options?: SelectOptions): Promise<VaultManifestPage>;
    list(base: OrgBase, options?: SelectOptions): Promise<PageResultV2<OrgVaultItem>>;
    register(
      base: OrgBase,
      input: {
        readonly account: string;
        readonly type: VaultType;
        readonly manifest: Record<string, unknown>;
        readonly version?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof registerVaultResponseSchema>>;
    rotateOwners(
      base: VaultBase,
      input: {
        readonly expectedVersion: string;
        readonly owners: { readonly threshold: string; readonly keys: readonly string[] };
        readonly nextVersion?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof vaultRotateOwnersResponseSchema>>;
    projections(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<ProjectionItem>>;
    balance(base: VaultBase, options?: CallOptions): Promise<BalanceSnapshot>;
    permissions(base: VaultBase, options?: CallOptions): Promise<PermissionsSnapshot>;
  };

  readonly agents: {
    list(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<AgentItem>>;
    register(
      base: VaultBase,
      input: {
        readonly principal: string;
        readonly grant: GrantRecord;
        readonly expiry: string;
        readonly keyHash: string;
        readonly verbs?: readonly WalletVerb[];
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof registerAgentResponseSchema>>;
    provision(
      base: VaultBase,
      principal: string,
      input: { readonly expiry: string },
      options?: CallOptions,
    ): Promise<ReturnType<typeof provisionCredentialResponseSchema>>;
    rotate(
      base: VaultBase,
      principal: string,
      input: {
        readonly expiry: string;
        readonly oldCredentialId?: string;
        readonly newKeyHash?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof rotateCredentialResponseSchema>>;
    rotateVaultCredential(
      base: VaultBase,
      input: {
        readonly principal: string;
        readonly expiry: string;
        readonly oldCredentialId?: string;
        readonly newKeyHash?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof rotateCredentialResponseSchema>>;
    updateStatus(
      base: VaultBase,
      principal: string,
      status: AgentStatus,
      options?: CallOptions,
    ): Promise<ReturnType<typeof agentStatusResponseSchema>>;
    authorize(
      base: VaultBase,
      verb: WalletVerb | string,
      options?: CallOptions,
    ): Promise<ReturnType<typeof agentAuthorizeResponseSchema>>;
  };

  readonly merchants: {
    list(base: OrgBase, options?: SelectOptions): Promise<PageResultV2<MerchantItem>>;
    register(
      base: OrgBase,
      input: { readonly id: string; readonly address: string; readonly label: string },
      options?: CallOptions,
    ): Promise<ReturnType<typeof registerMerchantResponseSchema>>;
    updateMetadata(
      base: OrgBase,
      input: { readonly id: string; readonly version: string; readonly record: Record<string, unknown> },
      options?: CallOptions,
    ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    readonly commerce: CommerceClientV2;
  };

  readonly policies: {
    list(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    recordSnapshot(
      base: VaultBase,
      input: { readonly version: string; readonly state: State; readonly point: Point },
      options?: CallOptions,
    ): Promise<ReturnType<typeof policySnapshotResponseSchema>>;
    permissions(base: VaultBase, options?: CallOptions): Promise<PermissionsSnapshot>;
    proposeConfigure(
      base: VaultBase,
      input: {
        readonly settings: State['settings'];
        readonly grants: State['grants'];
        readonly paused: boolean;
        readonly ref: string;
        readonly version: string;
        readonly expiry: string;
        readonly nonce?: string;
        readonly threshold?: string;
        readonly eligibleKeys?: readonly string[];
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCreateResponseSchema>>;
    readonly computeFee: typeof computeFee;
    readonly computeDebit: typeof computeDebit;
  };

  readonly payments: {
    preview(base: VaultBase, intent: Intent, options?: CallOptions): Promise<Preview>;
    pay(base: VaultBase, intent: Intent, digest: string, options?: CallOptions): Promise<Operation>;
    status(base: VaultBase, opId: string, options?: StatusOptions): Promise<Operation>;
    receipt(base: VaultBase, receiptId: string, options?: CallOptions): Promise<Receipt>;
    waitForOperation(base: VaultBase, opId: string, options?: WaitOptions): Promise<Operation>;
    readonly intentDigest: typeof intentDigestV2;
  };

  readonly treasury: {
    list(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    listExpenses(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<ExpenseItem>>;
    createExpense(
      base: VaultBase,
      input: { readonly id?: string; readonly op: string; readonly category: string; readonly status?: ExpenseStatus },
      options?: CallOptions,
    ): Promise<ExpenseItem>;
    recordJournalLegs(
      base: VaultBase,
      legs: readonly JournalLegInput[],
      options?: CallOptions,
    ): Promise<{ readonly inserted: number }>;
    proposeAllocate(
      base: VaultBase,
      input: {
        readonly targetAddress: string;
        readonly datumHash: string;
        readonly asset: { readonly policy: string; readonly name: string };
        readonly q: string;
        readonly ref: string;
        readonly version: string;
        readonly expiry: string;
        readonly nonce?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCreateResponseSchema>>;
  };

  readonly payroll: {
    listLocks(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    upsertLock(
      base: OrgBase,
      input: { readonly id: string; readonly version: string; readonly lock: Lock },
      options?: CallOptions,
    ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    readonly computeVestedAt: typeof computeVestedAt;
    readonly computeClaimableAt: typeof computeClaimableAt;
  };

  readonly rewards: {
    listPools(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    upsertPool(
      base: OrgBase,
      input: { readonly id: string; readonly version: string; readonly pool: Pool },
      options?: CallOptions,
    ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    readonly validateRedemption: typeof validateRewardRedemptionPreview;
  };

  readonly governance: {
    listProposals(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<ProposalItem>>;
    createProposal(
      base: VaultBase,
      input: {
        readonly action: Action;
        readonly expiry: string;
        readonly ref?: string;
        readonly version?: string;
        readonly nonce?: string;
        readonly digest?: string;
        readonly threshold?: string;
        readonly eligibleKeys?: readonly string[];
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCreateResponseSchema>>;
    castVote(
      base: VaultBase,
      digest: string,
      input: {
        readonly key: string;
        readonly witness: { readonly bodyHash: string; readonly witnessSetHex: string };
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalVoteResponseSchema>>;
    executeProposal(
      base: VaultBase,
      digest: string,
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalExecuteResponseSchema>>;
    cancelProposal(
      base: VaultBase,
      digest: string,
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCancelResponseSchema>>;
    readonly computeProposalDigest: typeof computeProposalDigestV2;
  };

  readonly analytics: {
    overview(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    summary(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
  };

  readonly reports: {
    journalJson(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<JournalRow>>;
    journalCsv(base: OrgBase, options?: OrgQueryOptions): Promise<string>;
    exportPage(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
  };

  readonly recovery: {
    readonly verifyDeploymentManifest: typeof verifyDeploymentManifest;
    readonly verifyAccountManifest: typeof verifyAccountManifest;
    readonly buildPlan: typeof buildOfflineRecoveryPlan;
    readonly createDirectSession: typeof createDirectRecoverySession;
  };
}

const MAX_RESPONSE_BYTES = 1048576;
const CURSOR_PATTERN = /^[A-Za-z0-9._~-]{1,1024}$/;
const TOKEN_PATTERN = /^[\x21-\x7e]{16,2048}$/;
const RETRYABLE_READ_CODES = new Set(['STALE', 'UNKNOWN']);

export function isSettledV2(op: Operation): boolean {
  return (
    op.status === 'rejected' ||
    op.status === 'failed' ||
    (op.status === 'confirmed' && op.delivery !== 'waiting')
  );
}

function boundedInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const chosen = value ?? fallback;
  if (!Number.isInteger(chosen) || chosen < min || chosen > max) {
    throw new WarpPactV2Error('INVALID');
  }
  return chosen;
}

function validateEndpoint(rawUrl: string, allowLoopbackHttp: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WarpPactV2Error('INVALID');
  }
  const isLoopback =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]' ||
    parsed.hostname === '::1';
  const validProtocol =
    parsed.protocol === 'https:' || (allowLoopbackHttp && parsed.protocol === 'http:' && isLoopback);
  if (
    !validProtocol ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new WarpPactV2Error('INVALID');
  }
  return parsed.origin;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}

async function readBoundedUtf8(response: Response): Promise<string> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) {
    await response.body?.cancel().catch(() => {});
    throw new RangeError('Response exceeded maximum allowed bytes');
  }
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let out = '';
  let bytes = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return out + decoder.decode();
    bytes += chunk.value.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new RangeError('Response exceeded maximum allowed bytes');
    }
    out += decoder.decode(chunk.value, { stream: true });
  }
}

function buildOrgQuery(opts: OrgQueryOptions = {}): string {
  const params = new URLSearchParams();
  if (opts.after !== undefined) {
    params.set('after', strictText(CURSOR_PATTERN)(opts.after));
  }
  if (opts.limit !== undefined) {
    params.set('limit', String(boundedInt(opts.limit, 50, 1, 100)));
  }
  if (opts.account !== undefined) {
    params.set('account', hexKey(opts.account));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function buildSelectQuery(opts: SelectOptions = {}): string {
  const params = new URLSearchParams();
  if (opts.after !== undefined) {
    params.set('after', strictText(CURSOR_PATTERN)(opts.after));
  }
  if (opts.limit !== undefined) {
    params.set('limit', String(boundedInt(opts.limit, 50, 1, 100)));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function createClientV2(options: ClientV2Options): WarpPactV2Client {
  const allowLoopback = options.allowLoopbackHttp ?? true;
  const origin = validateEndpoint(options.baseUrl, allowLoopback);
  const token = strictText(TOKEN_PATTERN)(options.token);
  const timeoutMs = boundedInt(options.timeoutMs, 30000, 1, 600000);
  const writeTimeoutMs = boundedInt(options.writeTimeoutMs, 120000, 1, 600000);
  const readRetries = boundedInt(options.readRetries, 2, 0, 5);
  const retryDelayMs = boundedInt(options.retryDelayMs, 250, 0, 10000);
  const fetchImpl = options.fetchFn ?? globalThis.fetch;

  const commerceClient = createCommerceClientV2({
    allowLoopbackHttp: allowLoopback,
    timeoutMs: options.commerceTimeoutMs ?? timeoutMs,
    accessToken: options.commerceAccessToken,
    fetchFn: fetchImpl,
  });

  type HttpCall = {
    readonly method: 'GET' | 'POST';
    readonly readOnly: boolean;
    readonly path: string;
    readonly signal?: AbortSignal;
    readonly bodyText?: string;
    readonly idempotencyKey?: string;
    readonly opId?: string;
    readonly acceptHeader?: string;
  };

  async function executeRawText(call: HttpCall): Promise<{ readonly status: number; readonly raw: string }> {
    const isWrite = !call.readOnly;
    const opId = call.opId ?? null;
    const intentKey = call.idempotencyKey ?? null;
    const lost = () => new WarpPactV2Error('UNKNOWN', opId, true, intentKey);

    if (call.signal?.aborted) {
      throw new WarpPactV2Error('UNKNOWN', opId, true, intentKey);
    }

    const timeout = AbortSignal.timeout(isWrite ? writeTimeoutMs : timeoutMs);
    const signal = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout;

    let statusCode: number;
    let raw: string;
    try {
      const headers: Record<string, string> = {
        accept: call.acceptHeader ?? 'application/json',
        authorization: `Bearer ${token}`,
      };
      if (call.bodyText !== undefined) {
        headers['content-type'] = 'application/json';
      }
      if (call.idempotencyKey !== undefined) {
        headers['idempotency-key'] = call.idempotencyKey;
      }
      const response = await fetchImpl(origin + call.path, {
        method: call.method,
        redirect: 'error',
        signal,
        headers,
        ...(call.bodyText === undefined ? {} : { body: call.bodyText }),
      });
      statusCode = response.status;
      raw = await readBoundedUtf8(response);
      if (raw.includes(token)) {
        throw lost();
      }
    } catch {
      throw lost();
    }

    return { status: statusCode, raw };
  }

  async function executeOnce<T>(call: HttpCall, accept: Decode<T>): Promise<T> {
    const isWrite = !call.readOnly;
    const opId = call.opId ?? null;
    const intentKey = call.idempotencyKey ?? null;
    const lost = () => new WarpPactV2Error('UNKNOWN', opId, true, intentKey);

    const { status: statusCode, raw } = await executeRawText(call);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw lost();
    }

    if (
      parsedJson !== null &&
      typeof parsedJson === 'object' &&
      !Array.isArray(parsedJson) &&
      Object.hasOwn(parsedJson, 'code')
    ) {
      let envelope;
      try {
        envelope = failureSchema(parsedJson);
      } catch {
        throw lost();
      }
      if (HTTP_STATUS_V2[envelope.code] !== statusCode) {
        throw lost();
      }
      throw new WarpPactV2Error(
        envelope.code,
        envelope.op ?? opId,
        envelope.retryable,
        intentKey,
      );
    }

    const okStatus =
      statusCode === 200 || (isWrite && (statusCode === 201 || statusCode === 202));
    if (!okStatus) {
      throw lost();
    }

    try {
      return accept(parsedJson);
    } catch (err) {
      if (err instanceof WarpPactV2Error) {
        throw err;
      }
      throw new WarpPactV2Error('INVALID', opId, false, intentKey);
    }
  }

  async function executeRead<T>(
    call: Omit<HttpCall, 'method' | 'readOnly'>,
    accept: Decode<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await executeOnce({ ...call, method: 'GET', readOnly: true }, accept);
      } catch (error) {
        if (
          attempt >= readRetries ||
          call.signal?.aborted ||
          !(error instanceof WarpPactV2Error) ||
          !error.retryable ||
          !RETRYABLE_READ_CODES.has(error.code)
        ) {
          throw error;
        }
        const jitter = 0.5 + Math.random() * 0.5;
        await pause(Math.floor(retryDelayMs * 2 ** attempt * jitter), call.signal);
      }
    }
  }

  async function executeReadCsv(
    call: Omit<HttpCall, 'method' | 'readOnly'>,
  ): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { status, raw } = await executeRawText({
          ...call,
          method: 'GET',
          readOnly: true,
          acceptHeader: 'text/csv, application/json',
        });
        if (status !== 200) {
          let errBody: unknown = null;
          try {
            errBody = JSON.parse(raw);
          } catch {
            // Non-JSON error body maps to UNKNOWN.
          }
          if (errBody && typeof errBody === 'object' && Object.hasOwn(errBody, 'code')) {
            const env = failureSchema(errBody);
            throw new WarpPactV2Error(env.code, env.op ?? null, env.retryable, null);
          }
          throw new WarpPactV2Error('UNKNOWN', null, true, null);
        }
        return raw;
      } catch (error) {
        if (
          attempt >= readRetries ||
          call.signal?.aborted ||
          !(error instanceof WarpPactV2Error) ||
          !error.retryable ||
          !RETRYABLE_READ_CODES.has(error.code)
        ) {
          throw error;
        }
        const jitter = 0.5 + Math.random() * 0.5;
        await pause(Math.floor(retryDelayMs * 2 ** attempt * jitter), call.signal);
      }
    }
  }

  async function select(base: OrgBase, opts: SelectOptions = {}): Promise<VaultManifestPage> {
    const b = orgBase(base);
    const path = `${buildVaultBasePath(b)}${buildSelectQuery(opts)}`;
    return executeRead({ path, signal: opts.signal }, (value) => {
      const page = vaultManifestPageSchema(value);
      for (const item of page.items) {
        if (item.network !== b.network || item.org !== b.org) {
          throw new WarpPactV2Error('SCOPE');
        }
      }
      return page;
    });
  }

  async function balance(base: VaultBase, opts: CallOptions = {}): Promise<BalanceSnapshot> {
    const b = vaultBase(base);
    const path = `${buildVaultBasePath(b)}/balance`;
    return executeRead({ path, signal: opts.signal }, balanceSnapshotSchema);
  }

  async function permissions(base: VaultBase, opts: CallOptions = {}): Promise<PermissionsSnapshot> {
    const b = vaultBase(base);
    const path = `${buildVaultBasePath(b)}/permissions`;
    return executeRead({ path, signal: opts.signal }, permissionsSnapshotSchema);
  }

  async function preview(base: VaultBase, rawIntent: Intent, opts: CallOptions = {}): Promise<Preview> {
    const b = vaultBase(base);
    const checkedIntent = c.intent(rawIntent);
    const path = `${buildVaultBasePath(b)}/preview`;
    return executeOnce(
      {
        method: 'POST',
        readOnly: true,
        path,
        signal: opts.signal,
        bodyText: encodeWire(c.intent, checkedIntent),
      },
      (value) => {
        const prev = c.preview(value);
        if (prev.q !== checkedIntent.q) {
          throw new WarpPactV2Error('INVALID');
        }
        return prev;
      },
    );
  }

  async function pay(
    base: VaultBase,
    rawIntent: Intent,
    digest: string,
    opts: CallOptions = {},
  ): Promise<Operation> {
    const b = vaultBase(base);
    const checkedIntent = c.intent(rawIntent);
    const checkedDigest = hexHash(digest);
    const path = `${buildVaultBasePath(b)}/operations`;
    return executeOnce(
      {
        method: 'POST',
        readOnly: false,
        path,
        signal: opts.signal,
        idempotencyKey: checkedIntent.key,
        bodyText: encodeWire(payRequestSchema, {
          intent: checkedIntent,
          digest: checkedDigest,
        }),
      },
      c.operation,
    );
  }

  async function status(
    base: VaultBase,
    opId: string,
    opts: StatusOptions = {},
  ): Promise<Operation> {
    const b = vaultBase(base);
    const id = uuidV4(opId);
    if (opts.waitMs !== undefined) {
      const waitMs = boundedInt(opts.waitMs, 0, 0, 30000);
      if (waitMs > 0) {
        return waitForOperation(b, id, { signal: opts.signal, timeoutMs: waitMs });
      }
    }
    const path = `${buildVaultBasePath(b)}/operations/${id}`;
    return executeRead({ path, signal: opts.signal, opId: id }, (value) => {
      const op = c.operation(value);
      if (op.id !== id) throw new WarpPactV2Error('INVALID', id, false);
      return op;
    });
  }

  async function waitForOperation(
    base: VaultBase,
    opId: string,
    wait: WaitOptions = {},
  ): Promise<Operation> {
    const b = vaultBase(base);
    const id = uuidV4(opId);
    const total = boundedInt(wait.timeoutMs, 60000, 1, 600000);
    const ceiling = boundedInt(wait.maxIntervalMs, 5000, 1, 60000);
    let interval = boundedInt(wait.intervalMs, 500, 1, ceiling);
    const deadline = Date.now() + total;
    const timeout = AbortSignal.timeout(total);
    const signal = wait.signal ? AbortSignal.any([wait.signal, timeout]) : timeout;
    let lastSeen: Operation | null = null;
    let lastError: unknown = null;

    for (;;) {
      try {
        lastSeen = await status(b, id, { signal });
      } catch (error) {
        if (
          !(error instanceof WarpPactV2Error) ||
          !error.retryable ||
          !RETRYABLE_READ_CODES.has(error.code)
        ) {
          throw error;
        }
        lastError = error;
      }
      if (wait.signal?.aborted) {
        throw new WarpPactV2Error('UNKNOWN', id, true);
      }
      if (lastSeen && isSettledV2(lastSeen)) {
        return lastSeen;
      }
      const remaining = deadline - Date.now();
      if (remaining > 0 && !timeout.aborted) {
        await pause(Math.min(interval, remaining), signal);
      }
      if (wait.signal?.aborted) {
        throw new WarpPactV2Error('UNKNOWN', id, true);
      }
      if (timeout.aborted || Date.now() >= deadline) {
        if (lastSeen) return lastSeen;
        if (lastError instanceof Error) throw lastError;
        throw new WarpPactV2Error('UNKNOWN', id, true);
      }
      interval = Math.min(interval * 2, ceiling);
    }
  }

  async function receipt(base: VaultBase, receiptId: string, opts: CallOptions = {}): Promise<Receipt> {
    const b = vaultBase(base);
    const id = uuidV4(receiptId);
    const path = `${buildVaultBasePath(b)}/receipts/${id}`;
    return executeRead({ path, signal: opts.signal, opId: id }, (value) => {
      const rec = c.receipt(value);
      if (rec.id !== id) throw new WarpPactV2Error('INVALID', id, false);
      return rec;
    });
  }

  const genericPageSchema = cursorPageSchema(strictPlainJsonObject);

  async function listOrgPage(
    base: OrgBase,
    page: ExtendedPageV2,
    opts: OrgQueryOptions = {},
  ): Promise<PageResultV2<Record<string, unknown>>> {
    const b = orgBase(base);
    const checkedPage = extendedPageSchema(page);
    const path = `${buildOrgPath(b, `/${checkedPage}`)}${buildOrgQuery(opts)}`;
    return executeRead({ path, signal: opts.signal }, genericPageSchema);
  }

  async function upsertOrgPage(
    base: OrgBase,
    page: HumanPageV2,
    input: { readonly id: string; readonly version: string; readonly record: Record<string, unknown> },
    opts: CallOptions = {},
  ) {
    const b = orgBase(base);
    const checkedPage = humanPageSchema(page);
    const body = pageMetadataUpsertRequestSchema(input);
    assertNoSecretFields(body.record);
    const path = buildOrgPath(b, `/${checkedPage}`);
    return executeOnce(
      {
        method: 'POST',
        readOnly: false,
        path,
        signal: opts.signal,
        bodyText: canonicalJson(body),
      },
      pageMetadataResponseSchema,
    );
  }

  async function createProposal(
    base: VaultBase,
    input: {
      readonly action: Action;
      readonly expiry: string;
      readonly ref?: string;
      readonly version?: string;
      readonly nonce?: string;
      readonly digest?: string;
      readonly threshold?: string;
      readonly eligibleKeys?: readonly string[];
    },
    opts: CallOptions = {},
  ) {
    const b = vaultBase(base);
    const checked = proposalCreateRequestSchema(input);
    const path = `${buildVaultBasePath(b)}/proposals`;
    return executeOnce(
      {
        method: 'POST',
        readOnly: false,
        path,
        signal: opts.signal,
        bodyText: canonicalJson(checked),
      },
      proposalCreateResponseSchema,
    );
  }

  const orgVaultPageSchema = cursorPageSchema(orgVaultItemSchema);
  const agentPageSchema = cursorPageSchema(agentItemSchema);
  const merchantPageSchema = cursorPageSchema(merchantItemSchema);
  const projectionPageSchema = cursorPageSchema(projectionItemSchema);
  const proposalPageSchema = cursorPageSchema(proposalItemSchema);
  const expensePageSchema = cursorPageSchema(expenseItemSchema);
  const journalPageSchema = cursorPageSchema(journalRowSchema);
  const journalBatchResponseSchema = strictRecord({
    inserted: (x: unknown) => {
      if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) {
        throw new WarpPactV2Error('INVALID');
      }
      return x;
    },
  });

  return {
    select,
    balance,
    permissions,
    preview,
    pay,
    status,
    receipt,
    waitForOperation,

    orgs: {
      async enroll(input, opts = {}) {
        const body = enrollmentRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: '/v2/orgs',
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          parseEnrollmentResponse,
        );
      },

      async health(base, opts = {}) {
        const b = orgBase(base);
        return executeRead(
          { path: buildOrgPath(b, '/health'), signal: opts.signal },
          orgHealthSchema,
        );
      },

      members: {
        list(base, opts = {}) {
          return listOrgPage(base, 'members', opts);
        },
        async add(base, input, opts = {}) {
          const b = orgBase(base);
          const body = addMemberRequestSchema(input);
          return executeOnce(
            {
              method: 'POST',
              readOnly: false,
              path: buildOrgPath(b, '/members'),
              signal: opts.signal,
              bodyText: canonicalJson(body),
            },
            memberResponseSchema,
          );
        },
        async updateStatus(base, userId, nextStatus, opts = {}) {
          const b = orgBase(base);
          const uid = uuidV4(userId);
          const body = memberStatusRequestSchema({ status: nextStatus });
          return executeOnce(
            {
              method: 'POST',
              readOnly: false,
              path: buildOrgPath(b, `/members/${uid}/status`),
              signal: opts.signal,
              bodyText: canonicalJson(body),
            },
            memberStatusResponseSchema,
          );
        },
        async assignVault(base, userId, account, opts = {}) {
          const b = orgBase(base);
          const uid = uuidV4(userId);
          const body = memberAssignRequestSchema({ account });
          return executeOnce(
            {
              method: 'POST',
              readOnly: false,
              path: buildOrgPath(b, `/members/${uid}/assignment`),
              signal: opts.signal,
              bodyText: canonicalJson(body),
            },
            memberAssignResponseSchema,
          );
        },
      },

      pages: {
        list: listOrgPage,
        upsert: upsertOrgPage,
      },
    },

    vaults: {
      select,
      async list(base, opts = {}) {
        const b = orgBase(base);
        const path = `${buildVaultBasePath(b)}${buildSelectQuery(opts)}`;
        return executeRead({ path, signal: opts.signal }, orgVaultPageSchema);
      },
      async register(base, input, opts = {}) {
        const b = orgBase(base);
        const body = registerVaultRequestSchema(input);
        assertNoSecretFields(body.manifest);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: buildOrgPath(b, '/vaults'),
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          registerVaultResponseSchema,
        );
      },
      async rotateOwners(base, input, opts = {}) {
        const b = vaultBase(base);
        const body = vaultRotateOwnersRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/rotate`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          vaultRotateOwnersResponseSchema,
        );
      },
      async projections(base, opts = {}) {
        const b = vaultBase(base);
        const path = `${buildVaultBasePath(b)}/projections${buildSelectQuery(opts)}`;
        return executeRead({ path, signal: opts.signal }, projectionPageSchema);
      },
      balance,
      permissions,
    },

    agents: {
      async list(base, opts = {}) {
        const b = vaultBase(base);
        const path = `${buildVaultBasePath(b)}/agents${buildSelectQuery(opts)}`;
        return executeRead({ path, signal: opts.signal }, agentPageSchema);
      },
      async register(base, input, opts = {}) {
        const b = vaultBase(base);
        const body = registerAgentRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/agents`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          registerAgentResponseSchema,
        );
      },
      async provision(base, principal, input, opts = {}) {
        const b = vaultBase(base);
        const pid = uuidV4(principal);
        const body = provisionCredentialRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/agents/${pid}/provision`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          provisionCredentialResponseSchema,
        );
      },
      async rotate(base, principal, input, opts = {}) {
        const b = vaultBase(base);
        const pid = uuidV4(principal);
        const body = rotateCredentialRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/agents/${pid}/rotate`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          rotateCredentialResponseSchema,
        );
      },
      async rotateVaultCredential(base, input, opts = {}) {
        const b = vaultBase(base);
        const body = rotateVaultCredentialRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/credentials/rotate`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          rotateCredentialResponseSchema,
        );
      },
      async updateStatus(base, principal, nextStatus, opts = {}) {
        const b = vaultBase(base);
        const pid = uuidV4(principal);
        const body = agentStatusRequestSchema({ status: nextStatus });
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/agents/${pid}/status`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          agentStatusResponseSchema,
        );
      },
      async authorize(base, verb, opts = {}) {
        const b = vaultBase(base);
        const body = agentAuthorizeRequestSchema({ verb });
        return executeOnce(
          {
            method: 'POST',
            readOnly: true,
            path: `${buildVaultBasePath(b)}/authorize`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          agentAuthorizeResponseSchema,
        );
      },
    },

    merchants: {
      async list(base, opts = {}) {
        const b = orgBase(base);
        const path = `${buildOrgPath(b, '/merchants')}${buildSelectQuery(opts)}`;
        return executeRead({ path, signal: opts.signal }, merchantPageSchema);
      },
      async register(base, input, opts = {}) {
        const b = orgBase(base);
        const body = registerMerchantRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: buildOrgPath(b, '/merchants'),
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          registerMerchantResponseSchema,
        );
      },
      async updateMetadata(base, input, opts = {}) {
        return upsertOrgPage(base, 'merchants', input, opts);
      },
      commerce: commerceClient,
    },

    policies: {
      list(base, opts = {}) {
        return listOrgPage(base, 'policies', opts);
      },
      async recordSnapshot(base, input, opts = {}) {
        const b = vaultBase(base);
        const body = policySnapshotRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/policy`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          policySnapshotResponseSchema,
        );
      },
      permissions,
      async proposeConfigure(base, input, opts = {}) {
        return createProposal(
          base,
          {
            action: {
              name: 'Configure',
              settings: input.settings,
              grants: input.grants,
              paused: input.paused,
            },
            ref: input.ref,
            version: input.version,
            nonce: input.nonce,
            expiry: input.expiry,
            threshold: input.threshold,
            eligibleKeys: input.eligibleKeys,
          },
          opts,
        );
      },
      computeFee,
      computeDebit,
    },

    payments: {
      preview,
      pay,
      status,
      receipt,
      waitForOperation,
      intentDigest: intentDigestV2,
    },

    treasury: {
      list(base, opts = {}) {
        return listOrgPage(base, 'treasury', opts);
      },
      async listExpenses(base, opts = {}) {
        const b = vaultBase(base);
        const path = `${buildVaultBasePath(b)}/expenses${buildSelectQuery(opts)}`;
        return executeRead({ path, signal: opts.signal }, expensePageSchema);
      },
      async createExpense(base, input, opts = {}) {
        const b = vaultBase(base);
        const body = expenseCreateRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/expenses`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          expenseItemSchema,
        );
      },
      async recordJournalLegs(base, legs, opts = {}) {
        const b = vaultBase(base);
        const checkedLegs = strictList(journalLegInputSchema, 200, 1)(legs);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/journal`,
            signal: opts.signal,
            bodyText: canonicalJson({ legs: checkedLegs }),
          },
          journalBatchResponseSchema,
        );
      },
      async proposeAllocate(base, input, opts = {}) {
        return createProposal(
          base,
          {
            action: {
              name: 'Allocate',
              targetAddress: input.targetAddress,
              datumHash: input.datumHash,
              asset: input.asset,
              q: input.q,
            },
            ref: input.ref,
            version: input.version,
            nonce: input.nonce,
            expiry: input.expiry,
          },
          opts,
        );
      },
    },

    payroll: {
      listLocks(base, opts = {}) {
        return listOrgPage(base, 'payroll', opts);
      },
      async upsertLock(base, input, opts = {}) {
        const b = orgBase(base);
        const checkedLock = c.lock(input.lock);
        const id = strictText(/^[A-Za-z0-9._:-]{1,128}$/)(input.id);
        const version = c.amount(input.version);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: buildOrgPath(b, '/payroll'),
            signal: opts.signal,
            bodyText: canonicalJson({ id, version, record: checkedLock }),
          },
          pageMetadataResponseSchema,
        );
      },
      computeVestedAt,
      computeClaimableAt,
    },

    rewards: {
      listPools(base, opts = {}) {
        return listOrgPage(base, 'campaigns', opts);
      },
      async upsertPool(base, input, opts = {}) {
        const b = orgBase(base);
        const checkedPool = c.pool(input.pool);
        const id = strictText(/^[A-Za-z0-9._:-]{1,128}$/)(input.id);
        const version = c.amount(input.version);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: buildOrgPath(b, '/campaigns'),
            signal: opts.signal,
            bodyText: canonicalJson({ id, version, record: checkedPool }),
          },
          pageMetadataResponseSchema,
        );
      },
      validateRedemption: validateRewardRedemptionPreview,
    },

    governance: {
      async listProposals(base, opts = {}) {
        const b = vaultBase(base);
        const path = `${buildVaultBasePath(b)}/proposals${buildSelectQuery(opts)}`;
        return executeRead({ path, signal: opts.signal }, proposalPageSchema);
      },
      createProposal,
      async castVote(base, digest, input, opts = {}) {
        const b = vaultBase(base);
        const d = hexHash(digest);
        const body = proposalVoteRequestSchema(input);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/proposals/${d}/votes`,
            signal: opts.signal,
            bodyText: canonicalJson(body),
          },
          proposalVoteResponseSchema,
        );
      },
      async executeProposal(base, digest, opts = {}) {
        const b = vaultBase(base);
        const d = hexHash(digest);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/proposals/${d}/execute`,
            signal: opts.signal,
            bodyText: '{}',
          },
          proposalExecuteResponseSchema,
        );
      },
      async cancelProposal(base, digest, opts = {}) {
        const b = vaultBase(base);
        const d = hexHash(digest);
        return executeOnce(
          {
            method: 'POST',
            readOnly: false,
            path: `${buildVaultBasePath(b)}/proposals/${d}/cancel`,
            signal: opts.signal,
            bodyText: '{}',
          },
          proposalCancelResponseSchema,
        );
      },
      computeProposalDigest: computeProposalDigestV2,
    },

    analytics: {
      overview(base, opts = {}) {
        return listOrgPage(base, 'overview', opts);
      },
      summary(base, opts = {}) {
        return listOrgPage(base, 'analytics', opts);
      },
    },

    reports: {
      async journalJson(base, opts = {}) {
        const b = orgBase(base);
        const params = new URLSearchParams();
        if (opts.after !== undefined) params.set('after', pageCursor(opts.after));
        if (opts.limit !== undefined) params.set('limit', String(boundedInt(opts.limit, 50, 1, 100)));
        if (opts.account !== undefined) params.set('account', hexKey(opts.account));
        params.set('format', 'json');
        const path = `${buildOrgPath(b, '/reports/journal')}?${params.toString()}`;
        return executeRead({ path, signal: opts.signal }, journalPageSchema);
      },
      async journalCsv(base, opts = {}) {
        const b = orgBase(base);
        const params = new URLSearchParams();
        if (opts.after !== undefined) params.set('after', pageCursor(opts.after));
        if (opts.limit !== undefined) params.set('limit', String(boundedInt(opts.limit, 50, 1, 100)));
        if (opts.account !== undefined) params.set('account', hexKey(opts.account));
        params.set('format', 'csv');
        const path = `${buildOrgPath(b, '/reports/journal')}?${params.toString()}`;
        return executeReadCsv({ path, signal: opts.signal });
      },
      exportPage(base, opts = {}) {
        return listOrgPage(base, 'reports', opts);
      },
    },

    recovery: {
      verifyDeploymentManifest,
      verifyAccountManifest,
      buildPlan: buildOfflineRecoveryPlan,
      createDirectSession: createDirectRecoverySession,
    },
  };
}
