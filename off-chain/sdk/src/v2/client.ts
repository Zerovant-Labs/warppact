import type { Intent, Operation, Preview, Receipt } from '@warppact/contracts-v2';
import {
  HTTP_STATUS_V2,
  WarpPactV2Error,
  balanceSnapshotSchema,
  buildVaultBasePath,
  contractsV2 as c,
  encodeWire,
  failureSchema,
  hexHash,
  orgBase,
  payRequestSchema,
  permissionsSnapshotSchema,
  strictText,
  uuidV4,
  vaultBase,
  vaultManifestPageSchema,
  type BalanceSnapshot,
  type Decode,
  type OrgBase,
  type PermissionsSnapshot,
  type VaultBase,
  type VaultManifestPage,
} from './codecs.ts';
import { VERB_BY_NAME, type VerbName } from './verbs.ts';

export type CallOptions = {
  readonly signal?: AbortSignal;
};

export type SelectOptions = CallOptions & {
  readonly after?: string;
  readonly limit?: number;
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
}

const MAX_RESPONSE_BYTES = 262144;
const CURSOR_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;
const TOKEN_PATTERN = /^[\x21-\x7e]{16,1024}$/;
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
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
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

export function createClientV2(options: ClientV2Options): WarpPactV2Client {
  const origin = validateEndpoint(options.baseUrl, options.allowLoopbackHttp ?? true);
  const token = strictText(TOKEN_PATTERN)(options.token);
  const timeoutMs = boundedInt(options.timeoutMs, 30000, 1, 600000);
  const writeTimeoutMs = boundedInt(options.writeTimeoutMs, 120000, 1, 600000);
  const readRetries = boundedInt(options.readRetries, 2, 0, 5);
  const retryDelayMs = boundedInt(options.retryDelayMs, 250, 0, 10000);
  const fetchImpl = options.fetchFn ?? globalThis.fetch;

  type RequestCall = {
    readonly verb: VerbName;
    readonly path: string;
    readonly signal?: AbortSignal;
    readonly bodyText?: string;
    readonly idempotencyKey?: string;
    readonly opId?: string;
  };

  async function executeOnce<T>(call: RequestCall, accept: Decode<T>): Promise<T> {
    const spec = VERB_BY_NAME[call.verb];
    const isWrite = !spec.readOnly;
    const opId = call.opId ?? null;
    const intentKey = call.idempotencyKey ?? null;
    const lost = () => new WarpPactV2Error('UNKNOWN', opId, true, intentKey);

    if (call.signal?.aborted) {
      throw new WarpPactV2Error('UNKNOWN', opId, true, intentKey);
    }

    const timeout = AbortSignal.timeout(isWrite ? writeTimeoutMs : timeoutMs);
    const signal = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout;

    let statusCode: number;
    let parsedJson: unknown;
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      };
      if (call.bodyText !== undefined) {
        headers['content-type'] = 'application/json';
      }
      if (call.idempotencyKey !== undefined) {
        headers['idempotency-key'] = call.idempotencyKey;
      }
      const response = await fetchImpl(origin + call.path, {
        method: spec.httpMethod,
        redirect: 'error',
        signal,
        headers,
        ...(call.bodyText === undefined ? {} : { body: call.bodyText }),
      });
      statusCode = response.status;
      const raw = await readBoundedUtf8(response);
      if (raw.includes(token)) {
        throw lost();
      }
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

    if (statusCode !== 200 && !(isWrite && statusCode === 202)) {
      throw lost();
    }

    try {
      return accept(parsedJson);
    } catch {
      throw new WarpPactV2Error('INVALID', opId, false, intentKey);
    }
  }

  async function executeRead<T>(call: RequestCall, accept: Decode<T>): Promise<T> {
    const spec = VERB_BY_NAME[call.verb];
    if (spec.httpMethod !== 'GET') {
      throw new WarpPactV2Error('INVALID');
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await executeOnce(call, accept);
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

  async function status(
    base: VaultBase,
    opId: string,
    options: StatusOptions = {},
  ): Promise<Operation> {
    const b = vaultBase(base);
    const id = uuidV4(opId);
    if (options.waitMs !== undefined) {
      const waitMs = boundedInt(options.waitMs, 0, 0, 30000);
      if (waitMs > 0) {
        return waitForOperation(b, id, { signal: options.signal, timeoutMs: waitMs });
      }
    }
    const path = `${buildVaultBasePath(b)}/operations/${id}`;
    return executeRead({ verb: 'status', path, signal: options.signal, opId: id }, (value) => {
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

  return {
    async select(base: OrgBase, opts: SelectOptions = {}): Promise<VaultManifestPage> {
      const b = orgBase(base);
      const params = new URLSearchParams();
      if (opts.after !== undefined) {
        params.set('after', strictText(CURSOR_PATTERN)(opts.after));
      }
      if (opts.limit !== undefined) {
        params.set('limit', String(boundedInt(opts.limit, 50, 1, 100)));
      }
      const qs = params.toString();
      const path = `${buildVaultBasePath(b)}${qs ? `?${qs}` : ''}`;
      return executeRead({ verb: 'select', path, signal: opts.signal }, (value) => {
        const page = vaultManifestPageSchema(value);
        for (const item of page.items) {
          if (item.network !== b.network || item.org !== b.org) {
            throw new WarpPactV2Error('SCOPE');
          }
        }
        return page;
      });
    },

    async balance(base: VaultBase, opts: CallOptions = {}): Promise<BalanceSnapshot> {
      const b = vaultBase(base);
      const path = `${buildVaultBasePath(b)}/balance`;
      return executeRead({ verb: 'balance', path, signal: opts.signal }, balanceSnapshotSchema);
    },

    async permissions(base: VaultBase, opts: CallOptions = {}): Promise<PermissionsSnapshot> {
      const b = vaultBase(base);
      const path = `${buildVaultBasePath(b)}/permissions`;
      return executeRead(
        { verb: 'permissions', path, signal: opts.signal },
        permissionsSnapshotSchema,
      );
    },

    async preview(base: VaultBase, rawIntent: Intent, opts: CallOptions = {}): Promise<Preview> {
      const b = vaultBase(base);
      const checkedIntent = c.intent(rawIntent);
      const path = `${buildVaultBasePath(b)}/preview`;
      return executeOnce(
        {
          verb: 'preview',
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
    },

    async pay(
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
          verb: 'pay',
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
    },

    status,

    async receipt(base: VaultBase, receiptId: string, opts: CallOptions = {}): Promise<Receipt> {
      const b = vaultBase(base);
      const id = uuidV4(receiptId);
      const path = `${buildVaultBasePath(b)}/receipts/${id}`;
      return executeRead({ verb: 'receipt', path, signal: opts.signal, opId: id }, (value) => {
        const rec = c.receipt(value);
        if (rec.id !== id) throw new WarpPactV2Error('INVALID', id, false);
        return rec;
      });
    },

    waitForOperation,
  };
}
