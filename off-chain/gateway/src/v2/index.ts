// V2 Gateway: scoped HTTP/programmatic router, 4-vault FIFO scheduler, WAL FULL SQLite store, and isolated signer boundary.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createConnection, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  amount as amountCodec,
  asset as assetCodec,
  decode as decodeWire,
  encode as encodeWire,
  intent as intentCodec,
  operation as operationCodec,
  preview as previewCodec,
  receipt as receiptCodec,
  scope as scopeCodec,
} from '@warppact/contracts-v2';
import type {
  Draft,
  Engine,
  Failure,
  Gateway,
  Intent,
  Merchant,
  Operation,
  Organization,
  Point,
  Policy,
  Preview,
  Read,
  Receipt,
  Scope,
  Terms,
  Witness,
} from '@warppact/contracts-v2';

export type FailureCode = Failure['code'];

export const FAILURE_STATUS: Readonly<Record<FailureCode, number>> = {
  INVALID: 400,
  AUTH: 401,
  SCOPE: 403,
  ABSENT: 404,
  CONFLICT: 409,
  POLICY: 422,
  STALE: 503,
  UNKNOWN: 503,
};

const FAILURE_MESSAGES: Readonly<Record<FailureCode, string>> = {
  INVALID: 'Invalid request payload',
  AUTH: 'Authentication credential rejected or revoked',
  SCOPE: 'Caller is outside tenant or vault scope',
  ABSENT: 'Requested vault or operation does not exist',
  CONFLICT: 'Operation conflict or vault busy',
  POLICY: 'Operation denied by policy or lifecycle state',
  STALE: 'Chain state is stale or validity expired',
  UNKNOWN: 'Outcome unknown; reconciliation required',
};

export class GatewayFailure extends Error {
  readonly code: FailureCode;
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(code: FailureCode, op: string | null = null, retryable = false) {
    super(FAILURE_MESSAGES[code]);
    this.name = 'GatewayFailure';
    this.code = code;
    this.op = op;
    this.retryable = retryable;
  }

  toJSON(): Failure {
    return {
      code: this.code,
      op: this.op,
      retryable: this.retryable,
    };
  }
}

export function isFailureCode(value: unknown): value is FailureCode {
  return typeof value === 'string' && Object.hasOwn(FAILURE_STATUS, value);
}

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX_BYTES_RE = /^(?:[a-f0-9]{2})+$/;
const PAY_MAX_INTERVAL_MS = 120_000n;

type PolicyWithBounds = Policy & {
  checkExecutionBounds?(
    state: Read['state'],
    grantId: string,
    merchantId: string,
    asset: Intent['asset'],
    bounds: {
      readonly networkFee?: string;
      readonly attachment?: string;
      readonly collateral?: string;
    }
  ): unknown;
};

const SENSITIVE_KEYS = new Set([
  'key',
  'secret',
  'secretkey',
  'privatekey',
  'signingkey',
  'skey',
  'xprv',
  'mnemonic',
  'seed',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'witness',
  'witnesssethex',
  'signedref',
  'signedcbor',
  'bodyhex',
  'sealingkey',
  'pepper',
  'ipcsecret',
  'socketpath',
  'endpoint',
]);

function scrubText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bwp[12]\.[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .replace(/\b(?:skey|xprv)[A-Za-z0-9_=-]{8,}/gi, '[REDACTED_KEY]');
}

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[REDACTED_BYTES]';
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubText(value.message),
      code: isFailureCode((value as unknown as { code?: unknown }).code)
        ? (value as unknown as { code: FailureCode }).code
        : undefined,
    };
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const normalized = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (SENSITIVE_KEYS.has(normalized)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v, depth + 1);
      }
    }
    return out;
  }
  return '[UNSUPPORTED]';
}

export type VaultStatus = 'registered' | 'provisioned' | 'active' | 'suspended' | 'revoked' | 'retired';
export type CredentialStatus = 'registered' | 'provisioned' | 'active' | 'suspended' | 'revoked' | 'retired';

const VAULT_TRANSITIONS: Readonly<Record<VaultStatus, readonly VaultStatus[]>> = {
  registered: ['provisioned', 'revoked', 'retired'],
  provisioned: ['active', 'suspended', 'revoked', 'retired'],
  active: ['suspended', 'revoked', 'retired'],
  suspended: ['active', 'revoked', 'retired'],
  revoked: ['retired'],
  retired: [],
};

export type VaultRecord = {
  readonly v: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly status: VaultStatus;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
};

export type CredentialRecord = {
  readonly v: string;
  readonly principal: string;
  readonly id: string;
  readonly keyHash: string;
  readonly status: CredentialStatus;
  readonly expiryMs: string;
  readonly revokedAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
};

export const WALLET_VERBS_V2 = [
  'select',
  'balance',
  'permissions',
  'preview',
  'pay',
  'status',
  'receipt',
] as const;

export type WalletVerbV2 = (typeof WALLET_VERBS_V2)[number];

export type VaultType = 'dedicated' | 'shared' | 'treasury';

export type VaultManifestInput = {
  readonly vaultType: VaultType;
  readonly address: string;
  readonly version: string;
  readonly marker: string;
  readonly ownerSetHash: string;
  readonly creationTx: string;
  readonly point: Point;
};

export type VaultManifest = VaultManifestInput & {
  readonly account: string;
  readonly network: string;
  readonly org: string;
};

export type VaultManifestPage = {
  readonly items: readonly VaultManifest[];
  readonly next: string | null;
};

export type AssetAmount = {
  readonly asset: { readonly policy: string; readonly name: string };
  readonly q: string;
};

export type BalanceSnapshot = {
  readonly data: {
    readonly state: GatewayReadState;
    readonly available: readonly AssetAmount[];
    readonly reserved: readonly AssetAmount[];
  };
  readonly point: Point;
  readonly confidence: Read['confidence'];
};

export type GatewayReadState = Read['state'];

export type PermissionsSnapshot = {
  readonly data: {
    readonly grant: GatewayReadState['grants'][number] | null;
    readonly rules: readonly GatewayReadState['settings']['vaultRules'][number][];
  };
  readonly point: Point;
  readonly confidence: Read['confidence'];
};

export type AuthenticatedCaller = {
  readonly scope: Pick<Scope, 'network' | 'org' | 'principal'> & { readonly account?: string };
  readonly credentialId: string;
  readonly verbs?: readonly string[];
};

export type CallerAuthPort = {
  authenticate(input: {
    readonly authorization: string | undefined;
    readonly network: string;
    readonly org: string;
    readonly account?: string;
    readonly verb: string;
  }): Promise<AuthenticatedCaller>;
};

export type VaultDirectoryPort = {
  selectVaults(input: {
    readonly network: string;
    readonly org: string;
    readonly account?: string;
    readonly after?: string;
    readonly limit: number;
  }): Promise<VaultManifestPage>;
};

export type SignerPort = {
  sign(s: Scope, draft: Draft): Promise<Witness>;
};

export type SafeLogEvent = {
  readonly atMs: number;
  readonly event: string;
  readonly v: string | null;
  readonly op: string | null;
  readonly detail: unknown;
};

export type GatewayEnginePort = Engine & {
  releaseDraft?(draft: Draft): void;
};

export type GatewayV2Deps = {
  readonly engine: GatewayEnginePort;
  readonly merchant?: Merchant | null;
  readonly organization: Organization;
  readonly signer: SignerPort;
  readonly policy?: Policy | null;
  readonly policyForVault?: ((s: Scope) => Policy | null) | null;
  readonly independentObserver?: Pick<Engine, 'read' | 'observe'> | null;
  readonly dataDir: string;
  readonly sealingKey?: Buffer;
  readonly clock?: () => bigint;
  readonly portTimeoutMs?: number;
  readonly maxActiveVaults?: number;
  readonly minConfirmBlocks?: number;
  readonly requireRegisteredVault?: boolean;
  readonly requireRegisteredCredential?: boolean;
  readonly strictPolicyRequired?: boolean;
  readonly strictObserverRequired?: boolean;
  readonly verifyPreviewDigest?: boolean;
  readonly verifyDigest?: ((s: Scope, i: Intent, digest: string, preview: Preview) => boolean) | null;
  readonly readinessCheck?: (() => Promise<{ readonly ready: boolean; readonly reason?: string }>) | null;
  readonly verbs?: {
    readonly select?: string;
    readonly balance?: string;
    readonly permissions?: string;
    readonly preview?: string;
    readonly execute?: string;
    readonly get?: string;
    readonly receipt?: string;
  };
  readonly onEvent?: (evt: SafeLogEvent) => void;
};

export type IsolatedSignerOptions = {
  readonly signers?: ReadonlyMap<string, (draft: Draft) => Promise<Witness>>;
  readonly custody?: SealedKeyCustody;
  readonly signWithKey?: (s: Scope, keyBytes: Uint8Array, draft: Draft) => Promise<Witness>;
  readonly expectedNetwork?: string;
  readonly verifyDraft?: (s: Scope, draft: Draft) => Promise<void> | void;
  readonly verifyBodyHash?: (bodyHex: string) => string;
  readonly clock?: () => bigint;
  readonly maxNetworkFee?: bigint;
  readonly maxAttachment?: bigint;
  readonly maxCollateral?: bigint;
};

export type OutboxRow = {
  readonly seq: number;
  readonly v: string;
  readonly event: string;
  readonly op: string;
  readonly version: number;
  readonly payload: string;
  readonly acked: number;
};

export type ReservationRow = {
  readonly v: string;
  readonly op: string;
  readonly asset: string;
  readonly q: string;
  readonly active: number;
};

export type OperationRowView = {
  readonly v: string;
  readonly op: string;
  readonly principal: string;
  readonly intent: string;
  readonly digest: string;
  readonly status: Operation['status'];
  readonly delivery: Operation['delivery'];
  readonly resolved: number;
  readonly ref: string | null;
  readonly tx: string | null;
  readonly upper: string | null;
  readonly bodyHash: string | null;
  readonly hasSignedRef: boolean;
  readonly version: number;
  readonly receiptId: string | null;
};

export type VaultSnapshot = {
  readonly v: string;
  readonly journalMode: string;
  readonly synchronous: number;
  readonly operations: readonly OperationRowView[];
  readonly reservations: readonly ReservationRow[];
  readonly outbox: readonly OutboxRow[];
  readonly quotes: readonly { id: string; op: string; expiry: number }[];
  readonly receipts: readonly { id: string; op: string; data: Receipt }[];
};

export type ReconcileResult = {
  readonly reconciled: boolean;
  readonly status: Operation['status'] | null;
  readonly op: string | null;
};

export type RouterStats = {
  readonly activeCount: number;
  readonly queuedCount: number;
  readonly maxActive: number;
  readonly activeVaults: readonly string[];
  readonly queueOrder: readonly string[];
};

export interface GatewayV2 extends Gateway {
  vaultKey(s: Pick<Scope, 'network' | 'org' | 'account'>): string;
  tenantKey(s: Pick<Scope, 'network' | 'org'>): string;
  registerVault(
    s: Pick<Scope, 'network' | 'org' | 'account'>,
    initialStatus?: VaultStatus,
    manifest?: VaultManifestInput
  ): VaultRecord;
  transitionVault(
    s: Pick<Scope, 'network' | 'org' | 'account'>,
    nextStatus: VaultStatus
  ): VaultRecord;
  getVault(s: Pick<Scope, 'network' | 'org' | 'account'>): VaultRecord | null;
  listVaults(tenant?: Pick<Scope, 'network' | 'org'>): readonly VaultRecord[];
  setVaultManifest(
    s: Pick<Scope, 'network' | 'org' | 'account'>,
    manifest: VaultManifestInput
  ): VaultManifest;
  getVaultManifest(s: Pick<Scope, 'network' | 'org' | 'account'>): VaultManifest | null;
  selectVaults(
    tenant: Pick<Scope, 'network' | 'org'>,
    options?: { readonly account?: string; readonly afterAccount?: string; readonly limit?: number }
  ): { readonly items: readonly VaultManifest[]; readonly nextAccount: string | null };
  provisionCredential(
    s: Scope,
    credentialId: string,
    secretHash: string,
    expiryMs: string,
    verbs?: readonly string[]
  ): CredentialRecord;
  issueBearerToken(
    s: Scope,
    expiryMs: string,
    options?: { readonly credentialId?: string; readonly pepper?: Uint8Array; readonly verbs?: readonly string[] }
  ): { readonly credentialId: string; readonly token: string; readonly expiryMs: string; readonly record: CredentialRecord };
  authenticateBearer(
    authorizationHeader: unknown,
    target: { readonly network: string; readonly org: string; readonly account?: string; readonly verb?: string },
    pepper?: Uint8Array
  ): AuthenticatedCaller;
  rotateCredential(
    s: Scope,
    oldCredentialId: string,
    newCredentialId: string,
    newSecretHash: string,
    newExpiryMs: string
  ): { readonly expired: CredentialRecord; readonly active: CredentialRecord };
  revokeCredential(s: Scope, credentialId?: string): number;
  listCredentials(s: Scope): readonly Omit<CredentialRecord, 'keyHash'>[];
  verifyCredential(s: Scope, credentialId: string, secretHash: string): boolean;
  balanceSnapshot(s: Scope): Promise<BalanceSnapshot>;
  permissionsSnapshot(s: Scope): Promise<PermissionsSnapshot>;
  previewIntent(s: Scope, i: Intent): Promise<Preview>;
  receiptById(s: Scope, receiptId: string): Promise<Receipt>;
  healthStatus(): Promise<{
    readonly ok: boolean;
    readonly ready: boolean;
    readonly reason?: string;
    readonly router: RouterStats;
  }>;
  inspectVault(s: Pick<Scope, 'network' | 'org' | 'account'>): VaultSnapshot;
  availableBalance(
    s: Scope,
    targetAsset: { readonly policy: string; readonly name: string }
  ): Promise<{ readonly confirmed: string; readonly reserved: string; readonly available: string }>;
  reconcileVault(s: Scope): Promise<ReconcileResult>;
  relayOutbox(s: Scope): Promise<{ readonly relayed: number; readonly remaining: number }>;
  routerStats(): RouterStats;
  close(): Promise<void>;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashIntent(i: Intent): string {
  return sha256Hex(encodeWire(intentCodec, i));
}

export function vaultId(s: Pick<Scope, 'network' | 'org' | 'account'>): string {
  return `${s.network}:${s.org}:${s.account}`;
}

export function tenantId(s: Pick<Scope, 'network' | 'org'>): string {
  return `${s.network}:${s.org}`;
}

function canonicalAssetKey(a: { readonly policy: string; readonly name: string }): string {
  return `${a.policy}:${a.name}`;
}

function ensurePrivateDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const st = statSync(dir);
  if (!st.isDirectory()) {
    throw new Error('Gateway dataDir must be a directory');
  }
  if (typeof process.getuid === 'function') {
    if ((st.mode & 0o077) !== 0 || st.uid !== process.getuid()) {
      throw new Error('Gateway dataDir must be owner-only (0700)');
    }
  }
}

function configureSqlite(db: DatabaseSync): void {
  db.exec(
    'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;'
  );
}

function closeDbSafe(db: DatabaseSync): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // Ignore checkpoint failure when DB is closing or busy.
  }
  try {
    db.close();
  } catch (err) {
    if (!(err instanceof Error) || !/not open/i.test(err.message)) {
      throw err;
    }
  }
}

function runTx<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = work();
    if (out instanceof Promise) {
      throw new Error('SQLite transactions must be synchronous');
    }
    db.exec('COMMIT');
    return out;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure when transaction already aborted.
    }
    throw error;
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new GatewayFailure('UNKNOWN', null, true)), ms);
      work.then(resolve, reject);
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function sealSignedRef(sealingKey: Buffer, payload: Record<string, string>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealingKey, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v2:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function unsealSignedRef(sealingKey: Buffer, sealed: string): {
  bodyHex: string;
  bodyHash: string;
  witnessSetHex: string;
} {
  const parts = sealed.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v2') {
    throw new GatewayFailure('UNKNOWN', null, false);
  }
  const iv = Buffer.from(parts[2], 'hex');
  const tag = Buffer.from(parts[3], 'hex');
  const ciphertext = Buffer.from(parts[4], 'hex');
  const decipher = createDecipheriv('aes-256-gcm', sealingKey, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plain) as Record<string, string>;
  return {
    bodyHex: parsed.bodyHex,
    bodyHash: parsed.bodyHash,
    witnessSetHex: parsed.witnessSetHex,
  };
}

const REGISTRY_MIGRATION_V1 = `
CREATE TABLE vaults (
  v TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  org TEXT NOT NULL,
  account TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('registered','provisioned','active','suspended','revoked','retired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (network, account)
) STRICT;

CREATE TABLE credentials (
  v TEXT NOT NULL,
  principal TEXT NOT NULL,
  id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('registered','provisioned','active','suspended','revoked','retired')),
  expiry_ms TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (v, principal, id)
) STRICT;

CREATE INDEX credentials_by_principal ON credentials(principal, v);
`;

const REGISTRY_MIGRATION_V2 = `
CREATE TABLE IF NOT EXISTS vault_manifests (
  v TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  org TEXT NOT NULL,
  account TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS credential_verbs (
  v TEXT NOT NULL,
  principal TEXT NOT NULL,
  id TEXT NOT NULL,
  verbs_json TEXT NOT NULL,
  PRIMARY KEY (v, principal, id)
) STRICT;
`;

const VAULT_MIGRATION_V1 = `
CREATE TABLE operation (
  v TEXT NOT NULL,
  op TEXT NOT NULL PRIMARY KEY,
  principal TEXT NOT NULL,
  intent TEXT NOT NULL,
  intent_json TEXT NOT NULL,
  intent_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'requested','validated','constructed','signed','submitted',
    'pending','confirmed','rejected','failed','reconciliation-required'
  )),
  delivery TEXT NOT NULL CHECK (delivery IN ('none','waiting','delivered','disputed')),
  resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
  ref TEXT,
  nonce TEXT,
  tx TEXT,
  upper TEXT,
  body_hash TEXT,
  signed_ref TEXT,
  receipt_id TEXT,
  error_code TEXT,
  error_retryable INTEGER,
  confirm_blocks INTEGER NOT NULL DEFAULT 0,
  last_block TEXT,
  quote_id TEXT,
  merchant TEXT NOT NULL,
  rail TEXT NOT NULL CHECK (rail IN ('direct','x402','merchant')),
  asset_policy TEXT NOT NULL,
  asset_name TEXT NOT NULL,
  q TEXT NOT NULL,
  fee TEXT NOT NULL DEFAULT '0',
  network_fee TEXT NOT NULL DEFAULT '0',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (v, principal, intent)
) STRICT;

CREATE UNIQUE INDEX operation_one_unresolved_idx ON operation(v) WHERE resolved = 0;
CREATE INDEX operation_status_idx ON operation(v, status);

CREATE TABLE reservation (
  v TEXT NOT NULL,
  op TEXT NOT NULL REFERENCES operation(op),
  asset TEXT NOT NULL,
  q TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  PRIMARY KEY (v, op, asset)
) STRICT;

CREATE INDEX reservation_active_idx ON reservation(v, asset, active);

CREATE TABLE outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  v TEXT NOT NULL,
  event TEXT NOT NULL,
  op TEXT NOT NULL REFERENCES operation(op),
  version INTEGER NOT NULL,
  payload TEXT NOT NULL,
  acked INTEGER NOT NULL DEFAULT 0 CHECK (acked IN (0, 1)),
  UNIQUE (v, op, version)
) STRICT;

CREATE INDEX outbox_unacked_idx ON outbox(v, acked, seq);

CREATE TABLE quote (
  v TEXT NOT NULL,
  id TEXT NOT NULL,
  terms TEXT NOT NULL,
  expiry INTEGER NOT NULL,
  op TEXT NOT NULL REFERENCES operation(op),
  PRIMARY KEY (v, id)
) STRICT;

CREATE TABLE receipt (
  v TEXT NOT NULL,
  op TEXT NOT NULL PRIMARY KEY REFERENCES operation(op),
  id TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL
) STRICT;
`;

function applyMigrationStep(db: DatabaseSync, version: number, name: string, sql: string): void {
  const hash = sha256Hex(sql);
  runTx(db, () => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL) STRICT'
    );
    const existing = db.prepare('SELECT name, sha256 FROM schema_migrations WHERE version = ?').get(version) as
      | { name: string; sha256: string }
      | undefined;
    if (existing) {
      if (existing.name !== name || existing.sha256 !== hash) {
        throw new Error(`Migration mismatch for ${name}`);
      }
      return;
    }
    db.exec(sql);
    db.prepare('INSERT INTO schema_migrations(version, name, sha256) VALUES (?, ?, ?)').run(version, name, hash);
  });
}

function applyMigration(db: DatabaseSync, name: string, sql: string): void {
  applyMigrationStep(db, 1, name, sql);
}

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const ADDRESS_HEX_RE = /^(?:[a-f0-9]{2}){29,128}$/;
const CREDENTIAL_BEARER_RE =
  /^Bearer (wp2\.([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.[A-Za-z0-9_-]{43})$/;
const CURSOR_TOKEN_RE = /^[A-Za-z0-9._~-]{1,512}$/;
const DEFAULT_IPC_FRAME_BYTES = 131_072;

export function hmacSha256Hex(key: Uint8Array, domain: string, payload: string): string {
  return createHmac('sha256', key).update(`${domain}\n${payload}`).digest('hex');
}

export function hmacSha256Base64Url(key: Uint8Array, domain: string, payload: string): string {
  return createHmac('sha256', key).update(`${domain}\n${payload}`).digest('base64url');
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new GatewayFailure('INVALID', null, false);
    }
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
  throw new GatewayFailure('INVALID', null, false);
}

export function parseJsonStrict(text: string, maxBytes = 131_072, maxDepth = 32): unknown {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new GatewayFailure('INVALID', null, false);
  }
  let idx = 0;
  const skipWs = (): void => {
    while (idx < text.length) {
      const ch = text[idx];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        idx += 1;
      } else {
        break;
      }
    }
  };
  const readString = (): string => {
    const start = idx;
    idx += 1;
    while (idx < text.length) {
      const ch = text[idx];
      idx += 1;
      if (ch === '"') {
        try {
          return JSON.parse(text.slice(start, idx)) as string;
        } catch {
          throw new GatewayFailure('INVALID', null, false);
        }
      }
      if (ch === '\\') {
        if (idx >= text.length) {
          throw new GatewayFailure('INVALID', null, false);
        }
        idx += 1;
      } else if (ch.charCodeAt(0) < 0x20) {
        throw new GatewayFailure('INVALID', null, false);
      }
    }
    throw new GatewayFailure('INVALID', null, false);
  };
  const readValue = (depth: number): unknown => {
    if (depth > maxDepth) {
      throw new GatewayFailure('INVALID', null, false);
    }
    skipWs();
    if (idx >= text.length) {
      throw new GatewayFailure('INVALID', null, false);
    }
    const ch = text[idx];
    if (ch === '"') return readString();
    if (ch === '{') {
      idx += 1;
      skipWs();
      const out: Record<string, unknown> = {};
      if (idx < text.length && text[idx] === '}') {
        idx += 1;
        return out;
      }
      for (;;) {
        skipWs();
        if (idx >= text.length || text[idx] !== '"') {
          throw new GatewayFailure('INVALID', null, false);
        }
        const key = readString();
        if (FORBIDDEN_JSON_KEYS.has(key) || Object.hasOwn(out, key)) {
          throw new GatewayFailure('INVALID', null, false);
        }
        skipWs();
        if (idx >= text.length || text[idx] !== ':') {
          throw new GatewayFailure('INVALID', null, false);
        }
        idx += 1;
        out[key] = readValue(depth + 1);
        skipWs();
        if (idx >= text.length) {
          throw new GatewayFailure('INVALID', null, false);
        }
        if (text[idx] === '}') {
          idx += 1;
          return out;
        }
        if (text[idx] !== ',') {
          throw new GatewayFailure('INVALID', null, false);
        }
        idx += 1;
      }
    }
    if (ch === '[') {
      idx += 1;
      skipWs();
      const arr: unknown[] = [];
      if (idx < text.length && text[idx] === ']') {
        idx += 1;
        return arr;
      }
      for (;;) {
        arr.push(readValue(depth + 1));
        skipWs();
        if (idx >= text.length) {
          throw new GatewayFailure('INVALID', null, false);
        }
        if (text[idx] === ']') {
          idx += 1;
          return arr;
        }
        if (text[idx] !== ',') {
          throw new GatewayFailure('INVALID', null, false);
        }
        idx += 1;
      }
    }
    if (text.startsWith('true', idx)) {
      idx += 4;
      return true;
    }
    if (text.startsWith('false', idx)) {
      idx += 5;
      return false;
    }
    if (text.startsWith('null', idx)) {
      idx += 4;
      return null;
    }
    const numMatch = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(idx));
    if (numMatch) {
      idx += numMatch[0].length;
      const n = Number(numMatch[0]);
      if (!Number.isFinite(n)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      return n;
    }
    throw new GatewayFailure('INVALID', null, false);
  };

  const parsed = readValue(0);
  skipWs();
  if (idx !== text.length) {
    throw new GatewayFailure('INVALID', null, false);
  }
  return parsed;
}

function validatePointStrict(input: unknown): Point {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const obj = input as Record<string, unknown>;
  if (Object.keys(obj).length !== 2 || !Object.hasOwn(obj, 'slot') || !Object.hasOwn(obj, 'block')) {
    throw new GatewayFailure('INVALID', null, false);
  }
  let slot: string;
  try {
    slot = amountCodec(obj.slot);
  } catch {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (typeof obj.block !== 'string' || !HEX64_RE.test(obj.block)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  return { slot, block: obj.block };
}

function validateVaultManifestInput(input: unknown): VaultManifestInput {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const obj = input as Record<string, unknown>;
  const allowed = ['vaultType', 'address', 'version', 'marker', 'ownerSetHash', 'creationTx', 'point'];
  if (Object.keys(obj).length !== allowed.length || !allowed.every((k) => Object.hasOwn(obj, k))) {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (obj.vaultType !== 'dedicated' && obj.vaultType !== 'shared' && obj.vaultType !== 'treasury') {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (typeof obj.address !== 'string' || !ADDRESS_HEX_RE.test(obj.address)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  let version: string;
  try {
    version = amountCodec(obj.version);
  } catch {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (obj.marker !== '575032') {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (typeof obj.ownerSetHash !== 'string' || !HEX64_RE.test(obj.ownerSetHash)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (typeof obj.creationTx !== 'string' || !HEX64_RE.test(obj.creationTx)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  return {
    vaultType: obj.vaultType,
    address: obj.address,
    version,
    marker: obj.marker,
    ownerSetHash: obj.ownerSetHash,
    creationTx: obj.creationTx,
    point: validatePointStrict(obj.point),
  };
}

function normalizeWalletVerbStrict(verb: unknown): WalletVerbV2 {
  if (typeof verb !== 'string' || verb.length === 0) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const stripped = verb.startsWith('wallet.') ? verb.slice('wallet.'.length) : verb;
  if (!(WALLET_VERBS_V2 as readonly string[]).includes(stripped)) {
    throw new GatewayFailure('SCOPE', null, false);
  }
  return stripped as WalletVerbV2;
}

function normalizeVerbList(verbs?: readonly string[]): readonly WalletVerbV2[] | null {
  if (verbs === undefined) return null;
  if (!Array.isArray(verbs) || verbs.length === 0 || verbs.length > WALLET_VERBS_V2.length) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const seen = new Set<WalletVerbV2>();
  for (const v of verbs) {
    seen.add(normalizeWalletVerbStrict(v));
  }
  return Array.from(seen).sort();
}

export type SealedKeyCustody = {
  registerKey(s: Pick<Scope, 'network' | 'org' | 'account'>, rawKey: Uint8Array): void;
  hasKey(s: Pick<Scope, 'network' | 'org' | 'account'>): boolean;
  revokeKey(s: Pick<Scope, 'network' | 'org' | 'account'>): boolean;
  signWithKey<T>(
    s: Pick<Scope, 'network' | 'org' | 'account'>,
    fn: (keyBytes: Uint8Array) => Promise<T> | T
  ): Promise<T>;
  close(): void;
};

export function createSealedKeyCustody(masterKey?: Buffer): SealedKeyCustody {
  const key = Buffer.from(masterKey ?? randomBytes(32));
  if (key.length !== 32) {
    throw new Error('SealedKeyCustody masterKey must be 32 bytes');
  }
  const entries = new Map<string, { iv: Buffer; tag: Buffer; cipher: Buffer }>();
  let closed = false;

  function validateVaultRef(s: Pick<Scope, 'network' | 'org' | 'account'>): string {
    if (!s || !HEX64_RE.test(s.network) || !UUID_RE.test(s.org) || !/^[a-f0-9]{56}$/.test(s.account)) {
      throw new GatewayFailure('INVALID', null, false);
    }
    return vaultId(s);
  }

  return {
    registerKey(s, rawKey) {
      if (closed) throw new GatewayFailure('UNKNOWN', null, true);
      const v = validateVaultRef(s);
      if (!(rawKey instanceof Uint8Array) || rawKey.byteLength < 32 || rawKey.byteLength > 128) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const iv = randomBytes(12);
      const cipherObj = createCipheriv('aes-256-gcm', key, iv);
      cipherObj.setAAD(Buffer.from(v, 'utf8'));
      const encrypted = Buffer.concat([cipherObj.update(rawKey), cipherObj.final()]);
      const tag = cipherObj.getAuthTag();
      const prev = entries.get(v);
      if (prev) {
        prev.iv.fill(0);
        prev.tag.fill(0);
        prev.cipher.fill(0);
      }
      entries.set(v, { iv, tag, cipher: encrypted });
    },

    hasKey(s) {
      if (closed) return false;
      const v = validateVaultRef(s);
      return entries.has(v);
    },

    revokeKey(s) {
      const v = validateVaultRef(s);
      const entry = entries.get(v);
      if (!entry) return false;
      entry.iv.fill(0);
      entry.tag.fill(0);
      entry.cipher.fill(0);
      entries.delete(v);
      return true;
    },

    async signWithKey<T>(
      s: Pick<Scope, 'network' | 'org' | 'account'>,
      fn: (keyBytes: Uint8Array) => Promise<T> | T
    ): Promise<T> {
      if (closed) throw new GatewayFailure('UNKNOWN', null, true);
      const v = validateVaultRef(s);
      const entry = entries.get(v);
      if (!entry) {
        throw new GatewayFailure('SCOPE', null, false);
      }
      const decipher = createDecipheriv('aes-256-gcm', key, entry.iv);
      decipher.setAAD(Buffer.from(v, 'utf8'));
      decipher.setAuthTag(entry.tag);
      const raw = Buffer.concat([decipher.update(entry.cipher), decipher.final()]);
      try {
        return await fn(raw);
      } finally {
        raw.fill(0);
      }
    },

    close() {
      if (closed) return;
      closed = true;
      for (const entry of entries.values()) {
        entry.iv.fill(0);
        entry.tag.fill(0);
        entry.cipher.fill(0);
      }
      entries.clear();
      key.fill(0);
    },
  };
}

function mapPortFailure(err: unknown, fallback: FailureCode, op: string | null = null): GatewayFailure {
  if (err instanceof GatewayFailure) {
    return new GatewayFailure(err.code, err.op ?? op, err.retryable);
  }
  if (err && typeof err === 'object') {
    const maybeCode = (err as { code?: unknown }).code;
    if (isFailureCode(maybeCode)) {
      const retryable = Boolean((err as { retryable?: unknown }).retryable);
      const errOp = typeof (err as { op?: unknown }).op === 'string' ? (err as { op: string }).op : op;
      return new GatewayFailure(maybeCode, errOp, retryable);
    }
  }
  return new GatewayFailure(fallback, op, fallback === 'STALE' || fallback === 'UNKNOWN');
}

function asOperationView(row: Record<string, unknown>): Operation {
  return operationCodec({
    id: row.op,
    status: row.status,
    tx: row.tx ?? null,
    delivery: row.delivery,
    receiptId: row.receipt_id ?? null,
  });
}

export function createIsolatedSignerAdapter(options: IsolatedSignerOptions): SignerPort {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const maxNetworkFee = options.maxNetworkFee ?? 10_000_000n;
  const maxAttachment = options.maxAttachment ?? 10_000_000n;
  const maxCollateral = options.maxCollateral ?? 10_000_000n;
  const busyVaults = new Set<string>();

  return {
    async sign(s: Scope, draft: Draft): Promise<Witness> {
      let validScope: Scope;
      let validPreview: Preview;
      try {
        validScope = scopeCodec(s);
        validPreview = previewCodec(draft.preview);
      } catch {
        throw new GatewayFailure('INVALID', null, false);
      }

      if (options.expectedNetwork !== undefined && validScope.network !== options.expectedNetwork) {
        throw new GatewayFailure('SCOPE', null, false);
      }

      if (!HEX64_RE.test(draft.bodyHash) || !HEX_BYTES_RE.test(draft.bodyHex)) {
        throw new GatewayFailure('INVALID', null, false);
      }

      if (options.verifyBodyHash && options.verifyBodyHash(draft.bodyHex) !== draft.bodyHash) {
        throw new GatewayFailure('INVALID', null, false);
      }

      if (BigInt(validPreview.upper) <= clock()) {
        throw new GatewayFailure('STALE', null, true);
      }
      if (
        BigInt(validPreview.networkFee) > maxNetworkFee ||
        BigInt(validPreview.attachment) > maxAttachment ||
        BigInt(validPreview.collateral) > maxCollateral
      ) {
        throw new GatewayFailure('POLICY', null, false);
      }

      const v = vaultId(validScope);
      if (busyVaults.has(v)) {
        throw new GatewayFailure('CONFLICT', null, true);
      }
      busyVaults.add(v);

      try {
        if (options.verifyDraft) {
          try {
            await options.verifyDraft(validScope, draft);
          } catch (err) {
            throw mapPortFailure(err, 'POLICY', null);
          }
        }

        let witness: Witness;
        if (options.custody && options.signWithKey) {
          try {
            witness = await options.custody.signWithKey(validScope, (keyBytes) =>
              options.signWithKey!(validScope, keyBytes, draft)
            );
          } catch (err) {
            throw mapPortFailure(err, 'POLICY', null);
          }
        } else if (options.signers) {
          const handler = options.signers.get(v) ?? options.signers.get(validScope.account);
          if (!handler) {
            throw new GatewayFailure('SCOPE', null, false);
          }
          // If signers were keyed by account across vaults, reject if the map has an explicit different vault key.
          if (!options.signers.has(v)) {
            for (const key of options.signers.keys()) {
              if (key.includes(':') && key.endsWith(`:${validScope.account}`) && key !== v) {
                throw new GatewayFailure('SCOPE', null, false);
              }
            }
          }
          try {
            witness = await handler(draft);
          } catch (err) {
            throw mapPortFailure(err, 'POLICY', null);
          }
        } else {
          throw new GatewayFailure('SCOPE', null, false);
        }

        if (
          !witness ||
          typeof witness.bodyHash !== 'string' ||
          witness.bodyHash !== draft.bodyHash ||
          typeof witness.witnessSetHex !== 'string' ||
          !HEX_BYTES_RE.test(witness.witnessSetHex)
        ) {
          throw new GatewayFailure('POLICY', null, false);
        }

        return {
          bodyHash: witness.bodyHash,
          witnessSetHex: witness.witnessSetHex,
        };
      } finally {
        busyVaults.delete(v);
      }
    },
  };
}

export function defaultSignerIpcPath(dir: string, name = 'signer.sock'): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\wp2-${sha256Hex(`${dir}:${name}`).slice(0, 24)}`;
  }
  return join(dir, name);
}

function readSocketFrames(socket: Socket, timeoutMs: number, maxFrameBytes = DEFAULT_IPC_FRAME_BYTES) {
  let buffer = '';
  let failure: Error | null = null;
  let waiting: (() => void) | null = null;
  const stop = (err: Error) => {
    failure ??= err;
    socket.destroy();
    waiting?.();
  };
  const timer = setTimeout(() => stop(new GatewayFailure('UNKNOWN', null, true)), timeoutMs);
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer, 'utf8') > maxFrameBytes + 1) {
      stop(new GatewayFailure('INVALID', null, false));
      return;
    }
    waiting?.();
  });
  socket.on('error', (err) => {
    failure ??= err;
    waiting?.();
  });
  socket.on('close', () => {
    clearTimeout(timer);
    failure ??= new GatewayFailure('UNKNOWN', null, true);
    waiting?.();
  });

  return {
    async read(): Promise<Record<string, unknown>> {
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          const parsed = parseJsonStrict(line, maxFrameBytes, 16);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new GatewayFailure('INVALID', null, false);
          }
          return parsed as Record<string, unknown>;
        }
        if (failure) throw failure;
        await new Promise<void>((resolve) => {
          waiting = resolve;
        });
        waiting = null;
      }
    },
    write(payload: unknown): void {
      socket.write(`${JSON.stringify(payload)}\n`);
    },
    done(): void {
      clearTimeout(timer);
    },
  };
}

function signIpcMac(secret: Buffer, direction: 'req' | 'res', nonce: string, payload: unknown): string {
  return hmacSha256Hex(secret, `wp2-signer-${direction}`, `${nonce}\n${canonicalJson(payload)}`);
}

function verifyIpcMac(expectedHex: string, actual: unknown): boolean {
  if (typeof actual !== 'string' || !HEX64_RE.test(actual)) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actual, 'hex');
  return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf);
}

export type SignerIpcServerOptions = {
  readonly socketPath: string;
  readonly secret: Buffer;
  readonly signer: SignerPort;
  readonly timeoutMs?: number;
  readonly socketMode?: 0o600 | 0o660;
};

export type SignerIpcHandle = {
  readonly socketPath: string;
  close(): Promise<void>;
};

export async function startSignerIpcServer(options: SignerIpcServerOptions): Promise<SignerIpcHandle> {
  if (!Buffer.isBuffer(options.secret) || options.secret.length !== 32) {
    throw new Error('IPC secret must be 32 bytes');
  }
  const isNamedPipe = process.platform === 'win32' && options.socketPath.startsWith('\\\\.\\pipe\\');
  if (!isNamedPipe) {
    const parent = statSync(dirname(options.socketPath));
    if (typeof process.getuid === 'function') {
      if ((parent.mode & 0o027) !== 0 || parent.uid !== process.getuid()) {
        throw new Error('Signer socket directory must be private');
      }
    }
    try {
      const st = lstatSync(options.socketPath);
      if (st.isSocket()) {
        rmSync(options.socketPath, { force: true });
      } else {
        throw new Error('Signer socket path occupied by non-socket file');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
  }

  const openSockets = new Set<Socket>();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const server = createNetServer((socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
    const channel = readSocketFrames(socket, timeoutMs);
    const nonce = randomBytes(32).toString('hex');
    channel.write({ v: 2, nonce });
    void (async () => {
      try {
        const frame = await channel.read();
        const { mac, ...request } = frame;
        if (!verifyIpcMac(signIpcMac(options.secret, 'req', nonce, request), mac)) {
          socket.destroy();
          return;
        }
        let response: Record<string, unknown>;
        try {
          if (
            Object.keys(request).length !== 4 ||
            request.v !== 2 ||
            request.method !== 'sign' ||
            !request.scope ||
            !request.draft ||
            typeof request.draft !== 'object'
          ) {
            throw new GatewayFailure('POLICY', null, false);
          }
          const validScope = scopeCodec(request.scope);
          const rawDraft = request.draft as Record<string, unknown>;
          if (
            Object.keys(rawDraft).length !== 3 ||
            !Object.hasOwn(rawDraft, 'preview') ||
            !Object.hasOwn(rawDraft, 'bodyHex') ||
            !Object.hasOwn(rawDraft, 'bodyHash')
          ) {
            throw new GatewayFailure('INVALID', null, false);
          }
          const validDraft: Draft = {
            preview: previewCodec(rawDraft.preview),
            bodyHex: String(rawDraft.bodyHex),
            bodyHash: String(rawDraft.bodyHash),
          };
          const witness = await options.signer.sign(validScope, validDraft);
          response = { v: 2, ok: true, witness };
        } catch (err) {
          const failure = mapPortFailure(err, 'POLICY', null);
          response = {
            v: 2,
            ok: false,
            code: failure.code,
            op: failure.op,
            retryable: failure.retryable,
          };
        }
        channel.write({ ...response, mac: signIpcMac(options.secret, 'res', nonce, response) });
        socket.end();
      } catch {
        socket.destroy();
      } finally {
        channel.done();
      }
    })();
  });
  server.maxConnections = 16;

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    if (!isNamedPipe) {
      const prevUmask = process.umask(0o177);
      try {
        server.listen(options.socketPath);
      } finally {
        process.umask(prevUmask);
      }
    } else {
      server.listen(options.socketPath);
    }
  });
  if (!isNamedPipe && typeof process.getuid === 'function') {
    chmodSync(options.socketPath, options.socketMode ?? 0o600);
  }

  return {
    socketPath: options.socketPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          if (!isNamedPipe) {
            rmSync(options.socketPath, { force: true });
          }
          resolve();
        });
        for (const s of openSockets) {
          s.destroy();
        }
      }),
  };
}

export function createSignerIpcClient(options: {
  readonly socketPath: string;
  readonly secret: Buffer;
  readonly timeoutMs?: number;
}): SignerPort {
  if (!Buffer.isBuffer(options.secret) || options.secret.length !== 32) {
    throw new Error('IPC secret must be 32 bytes');
  }
  const timeoutMs = options.timeoutMs ?? 30_000;

  return {
    async sign(s: Scope, draft: Draft): Promise<Witness> {
      const validScope = scopeCodec(s);
      const validDraft: Draft = {
        preview: previewCodec(draft.preview),
        bodyHex: draft.bodyHex,
        bodyHash: draft.bodyHash,
      };
      if (!HEX64_RE.test(validDraft.bodyHash) || !HEX_BYTES_RE.test(validDraft.bodyHex)) {
        throw new GatewayFailure('INVALID', null, false);
      }

      const socket = createConnection(options.socketPath);
      const channel = readSocketFrames(socket, timeoutMs);
      try {
        const hello = await channel.read();
        if (hello.v !== 2 || typeof hello.nonce !== 'string' || !HEX64_RE.test(hello.nonce)) {
          throw new GatewayFailure('UNKNOWN', null, true);
        }
        const request = { v: 2, method: 'sign', scope: validScope, draft: validDraft };
        channel.write({ ...request, mac: signIpcMac(options.secret, 'req', hello.nonce, request) });
        const frame = await channel.read();
        const { mac, ...response } = frame;
        if (!verifyIpcMac(signIpcMac(options.secret, 'res', hello.nonce, response), mac)) {
          throw new GatewayFailure('POLICY', null, false);
        }
        if (response.ok !== true) {
          const code = isFailureCode(response.code) ? response.code : 'POLICY';
          const op = typeof response.op === 'string' && UUID_RE.test(response.op) ? response.op : null;
          throw new GatewayFailure(code, op, Boolean(response.retryable));
        }
        const w = response.witness as Record<string, unknown> | undefined;
        if (
          !w ||
          typeof w !== 'object' ||
          typeof w.bodyHash !== 'string' ||
          w.bodyHash !== validDraft.bodyHash ||
          typeof w.witnessSetHex !== 'string' ||
          !HEX_BYTES_RE.test(w.witnessSetHex)
        ) {
          throw new GatewayFailure('POLICY', null, false);
        }
        return {
          bodyHash: w.bodyHash,
          witnessSetHex: w.witnessSetHex,
        };
      } catch (err) {
        if (err instanceof GatewayFailure) throw err;
        throw new GatewayFailure('UNKNOWN', null, true);
      } finally {
        channel.done();
        socket.destroy();
      }
    },
  };
}

function accountLockKey(v: string): string {
  const parts = v.split(':');
  return parts.length === 3 ? `${parts[0]}:${parts[2]}` : v;
}

class VaultFifoRouter {
  private readonly maxActive: number;
  private readonly activeVaults = new Set<string>();
  private readonly queuedVaults: Array<{ readonly v: string; readonly accKey: string; readonly run: () => void }> = [];
  private readonly vaultBusy = new Set<string>();
  private readonly accountBusy = new Set<string>();
  private readonly drainWaiters: Array<() => void> = [];
  private closed = false;

  constructor(maxActive: number) {
    this.maxActive = Math.max(1, Math.min(4, maxActive));
  }

  stats(): RouterStats {
    return {
      activeCount: this.activeVaults.size,
      queuedCount: this.queuedVaults.length,
      maxActive: this.maxActive,
      activeVaults: Array.from(this.activeVaults),
      queueOrder: this.queuedVaults.map((item) => item.v),
    };
  }

  async schedule<T>(v: string, work: () => Promise<T>): Promise<T> {
    if (this.closed) {
      throw new GatewayFailure('UNKNOWN', null, true);
    }
    const accKey = accountLockKey(v);

    await new Promise<void>((resolve, reject) => {
      const attempt = () => {
        if (this.closed) {
          reject(new GatewayFailure('UNKNOWN', null, true));
          return;
        }
        this.activeVaults.add(v);
        this.vaultBusy.add(v);
        this.accountBusy.add(accKey);
        resolve();
      };

      if (
        this.activeVaults.size < this.maxActive &&
        !this.vaultBusy.has(v) &&
        !this.accountBusy.has(accKey)
      ) {
        attempt();
      } else {
        this.queuedVaults.push({ v, accKey, run: attempt });
      }
    });

    try {
      return await work();
    } finally {
      this.activeVaults.delete(v);
      this.vaultBusy.delete(v);
      this.accountBusy.delete(accKey);
      this.pump();
      if (this.closed && this.activeVaults.size === 0) {
        while (this.drainWaiters.length > 0) {
          this.drainWaiters.shift()?.();
        }
      }
    }
  }

  private pump(): void {
    if (this.closed) return;
    while (this.activeVaults.size < this.maxActive && this.queuedVaults.length > 0) {
      const nextIndex = this.queuedVaults.findIndex(
        (item) => !this.vaultBusy.has(item.v) && !this.accountBusy.has(item.accKey)
      );
      if (nextIndex === -1) break;
      const [next] = this.queuedVaults.splice(nextIndex, 1);
      next.run();
    }
  }

  async drain(): Promise<void> {
    this.closed = true;
    while (this.queuedVaults.length > 0) {
      const item = this.queuedVaults.shift();
      item?.run();
    }
    if (this.activeVaults.size > 0) {
      await new Promise<void>((resolve) => {
        this.drainWaiters.push(resolve);
      });
    }
  }
}

export function createGatewayV2(deps: GatewayV2Deps): GatewayV2 {
  ensurePrivateDir(deps.dataDir);
  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const portTimeoutMs = deps.portTimeoutMs ?? 30_000;
  const maxActiveVaults = Math.max(1, Math.min(4, deps.maxActiveVaults ?? 4));
  const minConfirmBlocks = Math.max(1, deps.minConfirmBlocks ?? 1);
  const requireRegisteredVault = deps.requireRegisteredVault ?? true;
  const requireRegisteredCredential = deps.requireRegisteredCredential ?? false;
  const verifyPreviewDigest = deps.verifyPreviewDigest ?? false;
  if (deps.strictPolicyRequired && !deps.policy && !deps.policyForVault) {
    throw new Error('strictPolicyRequired requires deps.policy or deps.policyForVault');
  }
  if (deps.strictObserverRequired && !deps.independentObserver) {
    throw new Error('strictObserverRequired requires deps.independentObserver');
  }
  const sealingKey = Buffer.from(deps.sealingKey ?? randomBytes(32));
  if (sealingKey.length !== 32) {
    throw new Error('sealingKey must be 32 bytes');
  }

  const selectVerb = deps.verbs?.select ?? 'wallet.select';
  const balanceVerb = deps.verbs?.balance ?? 'wallet.balance';
  const permissionsVerb = deps.verbs?.permissions ?? 'wallet.permissions';
  const previewVerb = deps.verbs?.preview ?? 'wallet.preview';
  const executeVerb = deps.verbs?.execute ?? 'wallet.pay';
  const getVerb = deps.verbs?.get ?? 'wallet.status';
  const receiptVerb = deps.verbs?.receipt ?? 'wallet.receipt';

  function resolvePolicyPort(s: Scope): Policy | null {
    return deps.policyForVault?.(s) ?? deps.policy ?? null;
  }

  const registryDb = new DatabaseSync(join(deps.dataDir, 'registry.sqlite'));
  const vaultDbs = new Map<string, DatabaseSync>();
  const openedVaultFiles = new Set<string>();
  const inFlight = new Map<string, Promise<Operation>>();
  const pendingCalls = new Set<Promise<unknown>>();
  const router = new VaultFifoRouter(maxActiveVaults);
  let closed = false;
  let closePromise: Promise<void> | null = null;

  function assertOpen(): void {
    if (closed) {
      throw new GatewayFailure('UNKNOWN', null, true);
    }
  }

  async function trackCall<T>(fn: () => Promise<T>): Promise<T> {
    assertOpen();
    const p = fn();
    pendingCalls.add(p);
    try {
      return await p;
    } finally {
      pendingCalls.delete(p);
    }
  }

  try {
    configureSqlite(registryDb);
    applyMigration(registryDb, '001-registry-v2', REGISTRY_MIGRATION_V1);
    applyMigrationStep(registryDb, 2, '002-registry-manifests-verbs-v2', REGISTRY_MIGRATION_V2);
  } catch (err) {
    closeDbSafe(registryDb);
    throw err;
  }

  function emit(event: string, v: string | null, op: string | null, detail: unknown): void {
    if (!deps.onEvent) return;
    deps.onEvent({
      atMs: Number(clock()),
      event,
      v,
      op,
      detail: redactSecrets(detail),
    });
  }

  function vaultDbFile(v: string): string {
    return join(deps.dataDir, `vault-${sha256Hex(v).slice(0, 24)}.sqlite`);
  }

  function insertOutbox(
    db: DatabaseSync,
    v: string,
    op: string,
    version: number,
    opView: Operation,
    eventName: string,
    extra: Record<string, unknown> = {}
  ): string {
    const eventId = randomUUID();
    const payload = JSON.stringify(
      redactSecrets({
        event: eventId,
        type: eventName,
        v,
        op,
        version,
        operation: opView,
        atMs: Number(clock()),
        ...extra,
      })
    );
    db.prepare(
      'INSERT INTO outbox(v, event, op, version, payload, acked) VALUES (?, ?, ?, ?, ?, 0)'
    ).run(v, eventId, op, version, payload);
    return eventId;
  }

  function recoverVaultStartup(db: DatabaseSync, v: string): void {
    const nowMs = Number(clock());
    runTx(db, () => {
      const dangling = db
        .prepare(
          "SELECT * FROM operation WHERE v = ? AND status IN ('requested','validated','constructed','signed','submitted','pending')"
        )
        .all(v) as Array<Record<string, unknown>>;

      for (const row of dangling) {
        const op = String(row.op);
        const currentVersion = Number(row.version);
        const nextVersion = currentVersion + 1;
        const status = String(row.status);
        const hasSignedRef = row.signed_ref !== null && row.signed_ref !== undefined;
        const hasTx = row.tx !== null && row.tx !== undefined;

        if (!hasSignedRef && !hasTx && (status === 'requested' || status === 'validated' || status === 'constructed')) {
          db.prepare(
            "UPDATE operation SET status = 'failed', resolved = 1, error_code = 'UNKNOWN', error_retryable = 0, version = ?, updated_at = ? WHERE op = ?"
          ).run(nextVersion, nowMs, op);
          db.prepare('UPDATE reservation SET active = 0 WHERE v = ? AND op = ?').run(v, op);
          const updated = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
          insertOutbox(db, v, op, nextVersion, asOperationView(updated), 'startup.aborted_unsigned');
        } else {
          db.prepare(
            "UPDATE operation SET status = 'reconciliation-required', resolved = 0, error_code = 'UNKNOWN', error_retryable = 0, version = ?, updated_at = ? WHERE op = ?"
          ).run(nextVersion, nowMs, op);
          const updated = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
          insertOutbox(db, v, op, nextVersion, asOperationView(updated), 'startup.fenced_unknown');
        }
      }
    });
  }

  function openVaultDb(v: string): DatabaseSync {
    assertOpen();
    const cached = vaultDbs.get(v);
    if (cached) return cached;
    const dbPath = vaultDbFile(v);
    const db = new DatabaseSync(dbPath);
    try {
      configureSqlite(db);
      applyMigration(db, '001-vault-v2', VAULT_MIGRATION_V1);
      recoverVaultStartup(db, v);
      vaultDbs.set(v, db);
      openedVaultFiles.add(dbPath);
      return db;
    } catch (err) {
      closeDbSafe(db);
      throw err;
    }
  }

  // Eagerly recover all registered vaults and any existing vault DBs on startup.
  try {
    const registeredRows = registryDb.prepare('SELECT v FROM vaults ORDER BY v').all() as Array<{ v: string }>;
    for (const row of registeredRows) {
      openVaultDb(row.v);
    }
    for (const file of readdirSync(deps.dataDir)) {
      if (!/^vault-[a-f0-9]{24}\.sqlite$/.test(file)) continue;
      const fullPath = join(deps.dataDir, file);
      if (openedVaultFiles.has(fullPath)) continue;
      const db = new DatabaseSync(fullPath);
      let retained = false;
      try {
        configureSqlite(db);
        applyMigration(db, '001-vault-v2', VAULT_MIGRATION_V1);
        const distinct = db.prepare('SELECT DISTINCT v FROM operation').all() as Array<{ v: string }>;
        for (const item of distinct) {
          if (!vaultDbs.has(item.v)) {
            recoverVaultStartup(db, item.v);
            vaultDbs.set(item.v, db);
            openedVaultFiles.add(fullPath);
            retained = true;
          }
        }
      } finally {
        if (!retained) {
          closeDbSafe(db);
        }
      }
    }
  } catch (err) {
    const closedSet = new Set<DatabaseSync>();
    for (const db of vaultDbs.values()) {
      if (!closedSet.has(db)) {
        closedSet.add(db);
        closeDbSafe(db);
      }
    }
    vaultDbs.clear();
    openedVaultFiles.clear();
    closeDbSafe(registryDb);
    throw err;
  }

  function parseScopeChecked(input: unknown): Scope {
    try {
      return scopeCodec(input);
    } catch {
      throw new GatewayFailure('INVALID', null, false);
    }
  }

  function parseBaseVault(input: Pick<Scope, 'network' | 'org' | 'account'>): {
    network: string;
    org: string;
    account: string;
    v: string;
  } {
    if (!input || typeof input !== 'object') {
      throw new GatewayFailure('INVALID', null, false);
    }
    if (!HEX64_RE.test(input.network) || !UUID_RE.test(input.org) || !/^[a-f0-9]{56}$/.test(input.account)) {
      throw new GatewayFailure('INVALID', null, false);
    }
    return {
      network: input.network,
      org: input.org,
      account: input.account,
      v: vaultId(input),
    };
  }

  function mapVaultRecord(row: Record<string, unknown>): VaultRecord {
    return {
      v: String(row.v),
      network: String(row.network),
      org: String(row.org),
      account: String(row.account),
      status: row.status as VaultStatus,
      createdAtMs: Number(row.created_at),
      updatedAtMs: Number(row.updated_at),
    };
  }

  function mapCredentialRecord(row: Record<string, unknown>): CredentialRecord {
    return {
      v: String(row.v),
      principal: String(row.principal),
      id: String(row.id),
      keyHash: String(row.key_hash),
      status: row.status as CredentialStatus,
      expiryMs: String(row.expiry_ms),
      revokedAtMs: row.revoked_at === null || row.revoked_at === undefined ? null : Number(row.revoked_at),
      createdAtMs: Number(row.created_at),
      updatedAtMs: Number(row.updated_at),
    };
  }

  function checkTenantVaultAndCredential(s: Scope, mode: 'write' | 'read'): void {
    const v = vaultId(s);

    // Reject foreign tenant when the same account exists under another org or network.
    const byAccount = registryDb
      .prepare('SELECT v, network, org, status FROM vaults WHERE account = ?')
      .all(s.account) as Array<{ v: string; network: string; org: string; status: VaultStatus }>;

    for (const row of byAccount) {
      if (row.network !== s.network || row.org !== s.org) {
        throw new GatewayFailure('SCOPE', null, false);
      }
    }

    // Reject principal bound to a different vault.
    const principalBindings = registryDb
      .prepare('SELECT DISTINCT v FROM credentials WHERE principal = ?')
      .all(s.principal) as Array<{ v: string }>;
    if (principalBindings.length > 0 && !principalBindings.some((b) => b.v === v)) {
      throw new GatewayFailure('SCOPE', null, false);
    }

    const vaultRow = registryDb.prepare('SELECT * FROM vaults WHERE v = ?').get(v) as
      | Record<string, unknown>
      | undefined;

    if (!vaultRow) {
      if (requireRegisteredVault) {
        throw new GatewayFailure('ABSENT', null, false);
      }
    } else {
      const status = vaultRow.status as VaultStatus;
      if (status === 'revoked' || status === 'retired') {
        throw new GatewayFailure('AUTH', null, false);
      }
      if (mode === 'write' && status !== 'active') {
        throw new GatewayFailure('POLICY', null, false);
      }
      if (mode === 'read' && status !== 'active' && status !== 'suspended') {
        throw new GatewayFailure('POLICY', null, false);
      }
    }

    // If credentials are registered for this principal on this vault, enforce active non-expired state.
    const creds = registryDb
      .prepare('SELECT * FROM credentials WHERE v = ? AND principal = ? ORDER BY updated_at DESC')
      .all(v, s.principal) as Array<Record<string, unknown>>;

    if (creds.length > 0) {
      const nowMs = clock();
      const activeValid = creds.some(
        (c) =>
          c.status === 'active' &&
          c.revoked_at === null &&
          BigInt(String(c.expiry_ms)) > nowMs
      );
      if (!activeValid) {
        throw new GatewayFailure('AUTH', null, false);
      }
    } else if (requireRegisteredCredential) {
      throw new GatewayFailure('AUTH', null, false);
    }
  }

  async function authorizeOrg(s: Scope, verb: string) {
    let grant;
    try {
      grant = await withTimeout(deps.organization.authorize(s, verb), portTimeoutMs);
    } catch (err) {
      throw mapPortFailure(err, 'SCOPE', null);
    }
    if (!grant || grant.active !== true) {
      throw new GatewayFailure('POLICY', null, false);
    }
    const nowMs = clock();
    if (nowMs < BigInt(grant.start) || nowMs >= BigInt(grant.end)) {
      throw new GatewayFailure('POLICY', null, false);
    }
    return grant;
  }

  function transitionOp(
    db: DatabaseSync,
    v: string,
    op: string,
    nextStatus: Operation['status'],
    fields: Record<string, string | number | null>,
    eventName: string,
    releaseReservation: boolean,
    extraEvent: Record<string, unknown> = {}
  ): { version: number; view: Operation; eventId: string } {
    return runTx(db, () => {
      const cur = db.prepare('SELECT * FROM operation WHERE op = ? AND v = ?').get(op, v) as
        | Record<string, unknown>
        | undefined;
      if (!cur) {
        throw new GatewayFailure('ABSENT', op, false);
      }
      const nextVersion = Number(cur.version) + 1;
      const nowMs = Number(clock());
      const cols = Object.keys(fields);
      const setClause = ['status = ?', 'version = ?', 'updated_at = ?', ...cols.map((c) => `${c} = ?`)].join(', ');
      db.prepare(`UPDATE operation SET ${setClause} WHERE op = ? AND v = ?`).run(
        nextStatus,
        nextVersion,
        nowMs,
        ...Object.values(fields),
        op,
        v
      );
      if (releaseReservation) {
        db.prepare('UPDATE reservation SET active = 0 WHERE v = ? AND op = ?').run(v, op);
      } else {
        db.prepare('UPDATE reservation SET active = 1 WHERE v = ? AND op = ?').run(v, op);
      }
      const updated = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
      const view = asOperationView(updated);
      const eventId = insertOutbox(db, v, op, nextVersion, view, eventName, extraEvent);
      return { version: nextVersion, view, eventId };
    });
  }

  async function tryRelayEvent(
    s: Scope,
    db: DatabaseSync,
    v: string,
    eventId: string,
    version: number,
    opView: Operation
  ): Promise<void> {
    try {
      const ackedVersion = await withTimeout(
        deps.organization.project(s, eventId, String(version), opView),
        portTimeoutMs
      );
      if (typeof ackedVersion === 'string' && /^\d+$/.test(ackedVersion) && BigInt(ackedVersion) >= BigInt(version)) {
        db.prepare('UPDATE outbox SET acked = 1 WHERE v = ? AND event = ?').run(v, eventId);
      }
    } catch {
      // At-least-once relay retains acked=0 on failure for later replay.
    }
  }

  function sumActiveReservations(db: DatabaseSync, v: string, aKey: string, excludeOp?: string): bigint {
    const rows = excludeOp
      ? (db
          .prepare('SELECT q FROM reservation WHERE v = ? AND asset = ? AND active = 1 AND op != ?')
          .all(v, aKey, excludeOp) as Array<{ q: string }>)
      : (db
          .prepare('SELECT q FROM reservation WHERE v = ? AND asset = ? AND active = 1')
          .all(v, aKey) as Array<{ q: string }>);
    return rows.reduce((sum, r) => sum + BigInt(r.q), 0n);
  }

  function confirmedAssetPrincipal(read: Read, targetAsset: { readonly policy: string; readonly name: string }): bigint {
    const match = read.state.balances.find(
      (b) => b.asset.policy === targetAsset.policy && b.asset.name === targetAsset.name
    );
    return match ? BigInt(match.principal) : 0n;
  }

  async function runPipeline(
    s: Scope,
    i: Intent,
    digest: string,
    v: string,
    db: DatabaseSync,
    op: string,
    grantId: string
  ): Promise<Operation> {
    const aKey = canonicalAssetKey(i.asset);
    let builtDraft: Draft | null = null;

    const terminatePreSign = async (
      status: 'rejected' | 'failed',
      code: FailureCode
    ): Promise<never> => {
      if (builtDraft) {
        deps.engine.releaseDraft?.(builtDraft);
        builtDraft = null;
      }
      const tr = transitionOp(
        db,
        v,
        op,
        status,
        {
          resolved: 1,
          error_code: code,
          error_retryable: 0,
        },
        `operation.${status}`,
        true,
        { reason: code }
      );
      emit(`operation.${status}`, v, op, { status, code });
      await tryRelayEvent(s, db, v, tr.eventId, tr.version, tr.view);
      throw new GatewayFailure(code, op, false);
    };

    let terms: Terms | null = null;
    if (i.rail !== 'direct') {
      if (!deps.merchant) {
        return terminatePreSign('failed', 'UNKNOWN');
      }
      try {
        terms = await withTimeout(deps.merchant.quote(s, i.resource!, i.key), portTimeoutMs);
      } catch (err) {
        const failure = mapPortFailure(err, 'UNKNOWN', op);
        return terminatePreSign(failure.code === 'POLICY' ? 'rejected' : 'failed', failure.code);
      }
      if (!terms || terms.quoteId !== i.quoteId || terms.resource !== i.resource) {
        return terminatePreSign('rejected', 'POLICY');
      }
      if (BigInt(terms.expiresAtMs) <= clock()) {
        return terminatePreSign('rejected', 'POLICY');
      }
      const reqAmount = terms.requirements?.amount;
      if (reqAmount !== undefined) {
        try {
          amountCodec(String(reqAmount));
        } catch {
          return terminatePreSign('rejected', 'INVALID');
        }
        if (BigInt(String(reqAmount)) > BigInt(i.q)) {
          return terminatePreSign('rejected', 'POLICY');
        }
      }
      runTx(db, () => {
        db.prepare(
          'INSERT OR REPLACE INTO quote(v, id, terms, expiry, op) VALUES (?, ?, ?, ?, ?)'
        ).run(v, terms!.quoteId, JSON.stringify(terms), Number(terms!.expiresAtMs), op);
      });
    }

    let read: Read;
    try {
      read = await withTimeout(deps.engine.read(s), portTimeoutMs);
    } catch (err) {
      const failure = mapPortFailure(err, 'UNKNOWN', op);
      return terminatePreSign(
        failure.code === 'POLICY' || failure.code === 'SCOPE' ? 'rejected' : 'failed',
        failure.code
      );
    }

    if (read.confidence === 'stale') {
      return terminatePreSign('failed', 'STALE');
    }
    if (read.state.paused || read.state.pending !== null) {
      return terminatePreSign('rejected', 'POLICY');
    }

    const otherReserved = sumActiveReservations(db, v, aKey, op);
    const confirmed = confirmedAssetPrincipal(read, i.asset);
    if (confirmed - otherReserved < BigInt(i.q)) {
      return terminatePreSign('rejected', 'POLICY');
    }

    const trVal = transitionOp(
      db,
      v,
      op,
      'validated',
      {
        ref: read.ref,
        nonce: read.state.nonce,
        quote_id: terms ? terms.quoteId : null,
      },
      'operation.validated',
      false
    );
    await tryRelayEvent(s, db, v, trVal.eventId, trVal.version, trVal.view);

    let draft: Draft;
    try {
      draft = await withTimeout(deps.engine.build(read, i), portTimeoutMs);
      builtDraft = draft;
      previewCodec(draft.preview);
    } catch (err) {
      const failure = mapPortFailure(err, 'POLICY', op);
      return terminatePreSign(
        failure.code === 'POLICY' || failure.code === 'INVALID' ? 'rejected' : 'failed',
        failure.code
      );
    }

    if (
      draft.preview.ref !== read.ref ||
      draft.preview.q !== i.q ||
      !HEX64_RE.test(draft.bodyHash) ||
      !HEX_BYTES_RE.test(draft.bodyHex)
    ) {
      return terminatePreSign('failed', 'STALE');
    }

    if (verifyPreviewDigest && draft.preview.digest !== digest) {
      return terminatePreSign('failed', 'STALE');
    }
    if (deps.verifyDigest && !deps.verifyDigest(s, i, digest, draft.preview)) {
      return terminatePreSign('rejected', 'POLICY');
    }

    const debit = BigInt(draft.preview.q) + BigInt(draft.preview.fee);
    if (confirmed - otherReserved < debit) {
      return terminatePreSign('rejected', 'POLICY');
    }

    const lowerMs = clock();
    if (BigInt(draft.preview.upper) <= lowerMs) {
      return terminatePreSign('failed', 'STALE');
    }
    if (BigInt(draft.preview.upper) - lowerMs > PAY_MAX_INTERVAL_MS) {
      return terminatePreSign('rejected', 'POLICY');
    }

    const activePolicy = resolvePolicyPort(s);
    if (activePolicy) {
      try {
        await withTimeout(
          activePolicy.evaluate(
            read.state,
            {
              name: 'Pay',
              grant: grantId,
              merchant: i.merchant,
              asset: i.asset,
              q: i.q,
              intent: hashIntent(i),
            },
            String(lowerMs),
            draft.preview.upper
          ),
          portTimeoutMs
        );
        const boundedPolicy = activePolicy as PolicyWithBounds;
        if (typeof boundedPolicy.checkExecutionBounds === 'function') {
          boundedPolicy.checkExecutionBounds(read.state, grantId, i.merchant, i.asset, {
            networkFee: draft.preview.networkFee,
            attachment: draft.preview.attachment,
            collateral: draft.preview.collateral,
          });
        }
      } catch (err) {
        const failure = mapPortFailure(err, 'POLICY', op);
        return terminatePreSign('rejected', failure.code);
      }
    }

    // Persist bodyHash and final debit reservation before invoking signer.
    const trCon = runTx(db, () => {
      db.prepare('UPDATE reservation SET q = ? WHERE v = ? AND op = ? AND asset = ?').run(
        String(debit),
        v,
        op,
        aKey
      );
      const cur = db.prepare('SELECT version FROM operation WHERE op = ?').get(op) as { version: number };
      const nextVersion = cur.version + 1;
      db.prepare(
        "UPDATE operation SET status = 'constructed', body_hash = ?, upper = ?, fee = ?, network_fee = ?, version = ?, updated_at = ? WHERE op = ?"
      ).run(
        draft.bodyHash,
        draft.preview.upper,
        draft.preview.fee,
        draft.preview.networkFee,
        nextVersion,
        Number(clock()),
        op
      );
      const updated = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
      const view = asOperationView(updated);
      const eventId = insertOutbox(db, v, op, nextVersion, view, 'operation.constructed', {
        bodyHash: draft.bodyHash,
      });
      return { version: nextVersion, view, eventId };
    });
    await tryRelayEvent(s, db, v, trCon.eventId, trCon.version, trCon.view);

    let witness: Witness;
    try {
      witness = await withTimeout(deps.signer.sign(s, draft), portTimeoutMs);
    } catch (err) {
      const failure = mapPortFailure(err, 'POLICY', op);
      return terminatePreSign(
        failure.code === 'STALE' || failure.code === 'UNKNOWN' ? 'failed' : 'rejected',
        failure.code
      );
    }

    if (!witness || witness.bodyHash !== draft.bodyHash || !HEX_BYTES_RE.test(witness.witnessSetHex)) {
      return terminatePreSign('rejected', 'POLICY');
    }

    // Persist encrypted signed handle before submit/settle leaves the process.
    const sealedHandle = sealSignedRef(sealingKey, {
      bodyHex: draft.bodyHex,
      bodyHash: draft.bodyHash,
      witnessSetHex: witness.witnessSetHex,
    });
    const trSigned = transitionOp(
      db,
      v,
      op,
      'signed',
      { signed_ref: sealedHandle },
      'operation.signed',
      false
    );
    await tryRelayEvent(s, db, v, trSigned.eventId, trSigned.version, trSigned.view);

    try {
      if (i.rail === 'direct') {
        const tx = await withTimeout(deps.engine.submit(draft, witness), portTimeoutMs);
        if (typeof tx !== 'string' || !HEX64_RE.test(tx)) {
          throw new GatewayFailure('UNKNOWN', op, false);
        }
        const trSub = transitionOp(
          db,
          v,
          op,
          'submitted',
          { tx },
          'operation.submitted',
          false
        );
        emit('operation.submitted', v, op, { tx });
        await tryRelayEvent(s, db, v, trSub.eventId, trSub.version, trSub.view);
        return trSub.view;
      } else {
        const settled = await withTimeout(deps.merchant!.settle(i.quoteId!, draft, witness), portTimeoutMs);
        const validOp = operationCodec(settled);
        if (validOp.status === 'rejected' && !validOp.tx) {
          return terminatePreSign('rejected', 'POLICY');
        }
        if (validOp.status === 'reconciliation-required' || !validOp.tx) {
          const trRecon = transitionOp(
            db,
            v,
            op,
            'reconciliation-required',
            {
              tx: validOp.tx ?? null,
              delivery: validOp.delivery,
              error_code: 'UNKNOWN',
              error_retryable: 0,
            },
            'operation.reconciliation_required',
            false
          );
          emit('operation.reconciliation_required', v, op, { tx: validOp.tx ?? null });
          await tryRelayEvent(s, db, v, trRecon.eventId, trRecon.version, trRecon.view);
          return trRecon.view;
        }
        // Merchant asserts delivery only; ledger confirmation requires chain observation.
        const nextStatus: Operation['status'] = validOp.status === 'pending' ? 'pending' : 'submitted';
        const trSub = transitionOp(
          db,
          v,
          op,
          nextStatus,
          {
            tx: validOp.tx,
            delivery: validOp.delivery,
          },
          `operation.${nextStatus}`,
          false
        );
        emit(`operation.${nextStatus}`, v, op, { tx: validOp.tx, delivery: validOp.delivery });
        await tryRelayEvent(s, db, v, trSub.eventId, trSub.version, trSub.view);
        return trSub.view;
      }
    } catch (err) {
      if (err instanceof GatewayFailure && err.code === 'POLICY' && err.op === op) {
        const cur = db.prepare('SELECT status FROM operation WHERE op = ?').get(op) as { status: string };
        if (cur.status === 'rejected') throw err;
      }
      // Ambiguous submit/settle retains reservation and fences vault.
      const trRecon = transitionOp(
        db,
        v,
        op,
        'reconciliation-required',
        {
          error_code: 'UNKNOWN',
          error_retryable: 0,
        },
        'operation.reconciliation_required',
        false
      );
      emit('operation.reconciliation_required', v, op, { reason: 'ambiguous_submit' });
      await tryRelayEvent(s, db, v, trRecon.eventId, trRecon.version, trRecon.view);
      return trRecon.view;
    }
  }

  return {
    vaultKey(s) {
      return parseBaseVault(s).v;
    },

    tenantKey(s) {
      if (!HEX64_RE.test(s.network) || !UUID_RE.test(s.org)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      return tenantId(s);
    },

    registerVault(s, initialStatus: VaultStatus = 'registered', manifest?: VaultManifestInput) {
      assertOpen();
      const base = parseBaseVault(s);
      if (!Object.hasOwn(VAULT_TRANSITIONS, initialStatus)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const checkedManifest = manifest !== undefined ? validateVaultManifestInput(manifest) : null;
      const nowMs = Number(clock());
      const rec = runTx(registryDb, () => {
        const conflict = registryDb
          .prepare('SELECT v FROM vaults WHERE network = ? AND account = ?')
          .get(base.network, base.account) as { v: string } | undefined;
        if (conflict) {
          if (conflict.v !== base.v) {
            throw new GatewayFailure('SCOPE', null, false);
          }
          throw new GatewayFailure('CONFLICT', null, false);
        }
        registryDb
          .prepare(
            'INSERT INTO vaults(v, network, org, account, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(base.v, base.network, base.org, base.account, initialStatus, nowMs, nowMs);
        if (checkedManifest) {
          const fullManifest: VaultManifest = {
            ...checkedManifest,
            account: base.account,
            network: base.network,
            org: base.org,
          };
          registryDb
            .prepare(
              'INSERT INTO vault_manifests(v, network, org, account, manifest_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run(base.v, base.network, base.org, base.account, canonicalJson(fullManifest), nowMs);
        }
        return registryDb.prepare('SELECT * FROM vaults WHERE v = ?').get(base.v) as Record<string, unknown>;
      });
      openVaultDb(base.v);
      emit('vault.registered', base.v, null, { status: initialStatus });
      return mapVaultRecord(rec);
    },

    transitionVault(s, nextStatus) {
      assertOpen();
      const base = parseBaseVault(s);
      if (!Object.hasOwn(VAULT_TRANSITIONS, nextStatus)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const nowMs = Number(clock());
      const rec = runTx(registryDb, () => {
        const existing = registryDb.prepare('SELECT * FROM vaults WHERE v = ?').get(base.v) as
          | Record<string, unknown>
          | undefined;
        if (!existing) {
          const byAcc = registryDb
            .prepare('SELECT v FROM vaults WHERE network = ? AND account = ?')
            .get(base.network, base.account) as { v: string } | undefined;
          if (byAcc) {
            throw new GatewayFailure('SCOPE', null, false);
          }
          throw new GatewayFailure('ABSENT', null, false);
        }
        const curStatus = existing.status as VaultStatus;
        if (!VAULT_TRANSITIONS[curStatus].includes(nextStatus)) {
          throw new GatewayFailure('POLICY', null, false);
        }
        registryDb
          .prepare('UPDATE vaults SET status = ?, updated_at = ? WHERE v = ?')
          .run(nextStatus, nowMs, base.v);
        return registryDb.prepare('SELECT * FROM vaults WHERE v = ?').get(base.v) as Record<string, unknown>;
      });
      emit('vault.transition', base.v, null, { status: nextStatus });
      return mapVaultRecord(rec);
    },

    getVault(s) {
      assertOpen();
      const base = parseBaseVault(s);
      const row = registryDb.prepare('SELECT * FROM vaults WHERE v = ?').get(base.v) as
        | Record<string, unknown>
        | undefined;
      return row ? mapVaultRecord(row) : null;
    },

    listVaults(tenant) {
      assertOpen();
      if (tenant) {
        if (!HEX64_RE.test(tenant.network) || !UUID_RE.test(tenant.org)) {
          throw new GatewayFailure('INVALID', null, false);
        }
        const rows = registryDb
          .prepare('SELECT * FROM vaults WHERE network = ? AND org = ? ORDER BY v')
          .all(tenant.network, tenant.org) as Array<Record<string, unknown>>;
        return rows.map(mapVaultRecord);
      }
      const rows = registryDb.prepare('SELECT * FROM vaults ORDER BY v').all() as Array<Record<string, unknown>>;
      return rows.map(mapVaultRecord);
    },

    setVaultManifest(s, manifest) {
      assertOpen();
      const base = parseBaseVault(s);
      const checked = validateVaultManifestInput(manifest);
      const fullManifest: VaultManifest = {
        ...checked,
        account: base.account,
        network: base.network,
        org: base.org,
      };
      const nowMs = Number(clock());
      runTx(registryDb, () => {
        const vault = registryDb.prepare('SELECT v FROM vaults WHERE v = ?').get(base.v) as { v: string } | undefined;
        if (!vault) {
          throw new GatewayFailure('ABSENT', null, false);
        }
        registryDb
          .prepare(
            `INSERT INTO vault_manifests(v, network, org, account, manifest_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(v) DO UPDATE SET manifest_json = excluded.manifest_json, updated_at = excluded.updated_at`
          )
          .run(base.v, base.network, base.org, base.account, canonicalJson(fullManifest), nowMs);
      });
      emit('vault.manifest_updated', base.v, null, { version: fullManifest.version });
      return fullManifest;
    },

    getVaultManifest(s) {
      assertOpen();
      const base = parseBaseVault(s);
      const row = registryDb
        .prepare('SELECT manifest_json FROM vault_manifests WHERE v = ?')
        .get(base.v) as { manifest_json: string } | undefined;
      if (!row) return null;
      return JSON.parse(row.manifest_json) as VaultManifest;
    },

    selectVaults(tenant, options) {
      assertOpen();
      if (!tenant || !HEX64_RE.test(tenant.network) || !UUID_RE.test(tenant.org)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      if (options?.account !== undefined && !/^[a-f0-9]{56}$/.test(options.account)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      if (options?.afterAccount !== undefined && !/^[a-f0-9]{56}$/.test(options.afterAccount)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const limit = options?.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new GatewayFailure('INVALID', null, false);
      }

      const rows = options?.account
        ? (registryDb
            .prepare(
              `SELECT m.manifest_json, m.account
               FROM vault_manifests m
               JOIN vaults v ON v.v = m.v
               WHERE m.network = ? AND m.org = ? AND m.account = ? AND v.status NOT IN ('revoked','retired')
                 AND (? IS NULL OR m.account > ?)
               ORDER BY m.account ASC
               LIMIT ?`
            )
            .all(
              tenant.network,
              tenant.org,
              options.account,
              options.afterAccount ?? null,
              options.afterAccount ?? null,
              limit + 1
            ) as Array<{ manifest_json: string; account: string }>)
        : (registryDb
            .prepare(
              `SELECT m.manifest_json, m.account
               FROM vault_manifests m
               JOIN vaults v ON v.v = m.v
               WHERE m.network = ? AND m.org = ? AND v.status NOT IN ('revoked','retired')
                 AND (? IS NULL OR m.account > ?)
               ORDER BY m.account ASC
               LIMIT ?`
            )
            .all(
              tenant.network,
              tenant.org,
              options?.afterAccount ?? null,
              options?.afterAccount ?? null,
              limit + 1
            ) as Array<{ manifest_json: string; account: string }>);

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      return {
        items: sliced.map((r) => JSON.parse(r.manifest_json) as VaultManifest),
        nextAccount: hasMore ? sliced[sliced.length - 1].account : null,
      };
    },

    provisionCredential(s, credentialId, secretHash, expiryMs, verbs) {
      assertOpen();
      const valid = parseScopeChecked(s);
      const v = vaultId(valid);
      if (!UUID_RE.test(credentialId) || !HEX64_RE.test(secretHash)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      try {
        amountCodec(expiryMs);
      } catch {
        throw new GatewayFailure('INVALID', null, false);
      }
      const normalizedVerbs = normalizeVerbList(verbs);
      const nowMs = Number(clock());
      const row = runTx(registryDb, () => {
        const vault = registryDb.prepare('SELECT status FROM vaults WHERE v = ?').get(v) as
          | { status: VaultStatus }
          | undefined;
        if (!vault) {
          throw new GatewayFailure('ABSENT', null, false);
        }
        if (vault.status === 'revoked' || vault.status === 'retired') {
          throw new GatewayFailure('POLICY', null, false);
        }
        const foreign = registryDb
          .prepare('SELECT DISTINCT v FROM credentials WHERE principal = ? AND v != ?')
          .get(valid.principal, v) as { v: string } | undefined;
        if (foreign) {
          throw new GatewayFailure('SCOPE', null, false);
        }
        registryDb
          .prepare(
            "INSERT INTO credentials(v, principal, id, key_hash, status, expiry_ms, revoked_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, NULL, ?, ?)"
          )
          .run(v, valid.principal, credentialId, secretHash, expiryMs, nowMs, nowMs);
        if (normalizedVerbs !== null) {
          registryDb
            .prepare('INSERT INTO credential_verbs(v, principal, id, verbs_json) VALUES (?, ?, ?, ?)')
            .run(v, valid.principal, credentialId, JSON.stringify(normalizedVerbs));
        }
        return registryDb
          .prepare('SELECT * FROM credentials WHERE v = ? AND principal = ? AND id = ?')
          .get(v, valid.principal, credentialId) as Record<string, unknown>;
      });
      emit('credential.provisioned', v, null, { principal: valid.principal, id: credentialId });
      return mapCredentialRecord(row);
    },

    issueBearerToken(s, expiryMs, options) {
      assertOpen();
      const valid = parseScopeChecked(s);
      const credId = options?.credentialId ?? randomUUID();
      if (!UUID_RE.test(credId)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      try {
        amountCodec(expiryMs);
      } catch {
        throw new GatewayFailure('INVALID', null, false);
      }
      if (BigInt(expiryMs) <= clock()) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const token = `wp2.${credId}.${randomBytes(32).toString('base64url')}`;
      const secretHash = options?.pepper
        ? hmacSha256Hex(options.pepper, 'agent-credential', token)
        : sha256Hex(token);
      const record = this.provisionCredential(valid, credId, secretHash, expiryMs, options?.verbs);
      return {
        credentialId: credId,
        token,
        expiryMs,
        record,
      };
    },

    authenticateBearer(authorizationHeader, target, pepper) {
      assertOpen();
      if (!target || !HEX64_RE.test(target.network) || !UUID_RE.test(target.org)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      if (target.account !== undefined && !/^[a-f0-9]{56}$/.test(target.account)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const reqVerb = target.verb !== undefined ? normalizeWalletVerbStrict(target.verb) : null;
      const match =
        typeof authorizationHeader === 'string' ? CREDENTIAL_BEARER_RE.exec(authorizationHeader) : null;
      if (!match) {
        throw new GatewayFailure('AUTH', null, false);
      }
      const fullToken = match[1];
      const credId = match[2];
      const presentedHash = pepper
        ? hmacSha256Hex(pepper, 'agent-credential', fullToken)
        : sha256Hex(fullToken);

      const row = registryDb
        .prepare(
          `SELECT c.v, c.principal, c.id, c.key_hash, c.status, c.expiry_ms, c.revoked_at,
                  v.network, v.org, v.account, v.status AS vault_status
           FROM credentials c
           JOIN vaults v ON v.v = c.v
           WHERE c.id = ?`
        )
        .get(credId) as
        | {
            v: string;
            principal: string;
            id: string;
            key_hash: string;
            status: CredentialStatus;
            expiry_ms: string;
            revoked_at: number | null;
            network: string;
            org: string;
            account: string;
            vault_status: VaultStatus;
          }
        | undefined;

      const expectedHex = row && HEX64_RE.test(row.key_hash) ? row.key_hash : '0'.repeat(64);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      const actualBuf = Buffer.from(presentedHash, 'hex');
      const hashOk = expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf);

      if (
        !row ||
        !hashOk ||
        row.status !== 'active' ||
        row.revoked_at !== null ||
        BigInt(row.expiry_ms) <= clock() ||
        row.vault_status === 'revoked' ||
        row.vault_status === 'retired'
      ) {
        throw new GatewayFailure('AUTH', null, false);
      }

      if (row.network !== target.network || row.org !== target.org) {
        throw new GatewayFailure('SCOPE', null, false);
      }
      if (target.account !== undefined && row.account !== target.account) {
        throw new GatewayFailure('SCOPE', null, false);
      }

      const verbRow = registryDb
        .prepare('SELECT verbs_json FROM credential_verbs WHERE v = ? AND principal = ? AND id = ?')
        .get(row.v, row.principal, row.id) as { verbs_json: string } | undefined;
      const verbs = verbRow ? (JSON.parse(verbRow.verbs_json) as string[]) : [...WALLET_VERBS_V2];
      if (reqVerb !== null && !verbs.includes(reqVerb)) {
        throw new GatewayFailure('SCOPE', null, false);
      }

      return {
        scope: {
          network: row.network,
          org: row.org,
          account: row.account,
          principal: row.principal,
        },
        credentialId: row.id,
        verbs,
      };
    },

    rotateCredential(s, oldCredentialId, newCredentialId, newSecretHash, newExpiryMs) {
      assertOpen();
      const valid = parseScopeChecked(s);
      const v = vaultId(valid);
      if (!UUID_RE.test(oldCredentialId) || !UUID_RE.test(newCredentialId) || !HEX64_RE.test(newSecretHash)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      try {
        amountCodec(newExpiryMs);
      } catch {
        throw new GatewayFailure('INVALID', null, false);
      }
      const nowMs = Number(clock());
      const pair = runTx(registryDb, () => {
        const oldRow = registryDb
          .prepare('SELECT * FROM credentials WHERE v = ? AND principal = ? AND id = ?')
          .get(v, valid.principal, oldCredentialId) as Record<string, unknown> | undefined;
        if (!oldRow) {
          throw new GatewayFailure('ABSENT', null, false);
        }
        if (oldRow.status !== 'active') {
          throw new GatewayFailure('POLICY', null, false);
        }
        registryDb
          .prepare(
            "UPDATE credentials SET status = 'retired', revoked_at = ?, updated_at = ? WHERE v = ? AND principal = ? AND id = ?"
          )
          .run(nowMs, nowMs, v, valid.principal, oldCredentialId);
        registryDb
          .prepare(
            "INSERT INTO credentials(v, principal, id, key_hash, status, expiry_ms, revoked_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, NULL, ?, ?)"
          )
          .run(v, valid.principal, newCredentialId, newSecretHash, newExpiryMs, nowMs, nowMs);
        const oldVerbs = registryDb
          .prepare('SELECT verbs_json FROM credential_verbs WHERE v = ? AND principal = ? AND id = ?')
          .get(v, valid.principal, oldCredentialId) as { verbs_json: string } | undefined;
        if (oldVerbs) {
          registryDb
            .prepare('INSERT INTO credential_verbs(v, principal, id, verbs_json) VALUES (?, ?, ?, ?)')
            .run(v, valid.principal, newCredentialId, oldVerbs.verbs_json);
        }
        const expired = registryDb
          .prepare('SELECT * FROM credentials WHERE v = ? AND principal = ? AND id = ?')
          .get(v, valid.principal, oldCredentialId) as Record<string, unknown>;
        const active = registryDb
          .prepare('SELECT * FROM credentials WHERE v = ? AND principal = ? AND id = ?')
          .get(v, valid.principal, newCredentialId) as Record<string, unknown>;
        return { expired, active };
      });
      emit('credential.rotated', v, null, {
        principal: valid.principal,
        oldId: oldCredentialId,
        newId: newCredentialId,
      });
      return {
        expired: mapCredentialRecord(pair.expired),
        active: mapCredentialRecord(pair.active),
      };
    },

    revokeCredential(s, credentialId) {
      assertOpen();
      const valid = parseScopeChecked(s);
      const v = vaultId(valid);
      if (credentialId !== undefined && !UUID_RE.test(credentialId)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const nowMs = Number(clock());
      const changed = runTx(registryDb, () => {
        if (credentialId) {
          const res = registryDb
            .prepare(
              "UPDATE credentials SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE v = ? AND principal = ? AND id = ? AND status != 'retired'"
            )
            .run(nowMs, nowMs, v, valid.principal, credentialId);
          return Number(res.changes);
        }
        const res = registryDb
          .prepare(
            "UPDATE credentials SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE v = ? AND principal = ? AND status NOT IN ('revoked','retired')"
          )
          .run(nowMs, nowMs, v, valid.principal);
        return Number(res.changes);
      });
      emit('credential.revoked', v, null, { principal: valid.principal, count: changed });
      return changed;
    },

    listCredentials(s) {
      assertOpen();
      const valid = parseScopeChecked(s);
      const v = vaultId(valid);
      const rows = registryDb
        .prepare('SELECT v, principal, id, status, expiry_ms, revoked_at, created_at, updated_at FROM credentials WHERE v = ? AND principal = ? ORDER BY created_at')
        .all(v, valid.principal) as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        v: String(row.v),
        principal: String(row.principal),
        id: String(row.id),
        status: row.status as CredentialStatus,
        expiryMs: String(row.expiry_ms),
        revokedAtMs: row.revoked_at === null || row.revoked_at === undefined ? null : Number(row.revoked_at),
        createdAtMs: Number(row.created_at),
        updatedAtMs: Number(row.updated_at),
      }));
    },

    verifyCredential(s, credentialId, secretHash) {
      assertOpen();
      const valid = parseScopeChecked(s);
      if (!UUID_RE.test(credentialId) || !HEX64_RE.test(secretHash)) {
        return false;
      }
      const v = vaultId(valid);
      const row = registryDb
        .prepare('SELECT key_hash, status, expiry_ms, revoked_at FROM credentials WHERE v = ? AND principal = ? AND id = ?')
        .get(v, valid.principal, credentialId) as
        | { key_hash: string; status: CredentialStatus; expiry_ms: string; revoked_at: number | null }
        | undefined;
      if (!row || row.status !== 'active' || row.revoked_at !== null || BigInt(row.expiry_ms) <= clock()) {
        return false;
      }
      const expected = Buffer.from(row.key_hash, 'hex');
      const actual = Buffer.from(secretHash, 'hex');
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    },

    execute(s, i, digest) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        let validIntent: Intent;
        try {
          validIntent = intentCodec(i);
        } catch {
          throw new GatewayFailure('INVALID', null, false);
        }
        if (typeof digest !== 'string' || !HEX64_RE.test(digest)) {
          throw new GatewayFailure('INVALID', null, false);
        }

        checkTenantVaultAndCredential(validScope, 'write');
        const grant = await authorizeOrg(validScope, executeVerb);
        assertOpen();

        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const canonicalIntent = encodeWire(intentCodec, validIntent);
        const intentHash = sha256Hex(canonicalIntent);
        const aKey = canonicalAssetKey(validIntent.asset);

        const intake = runTx(db, () => {
          const existing = db
            .prepare('SELECT * FROM operation WHERE v = ? AND principal = ? AND intent = ?')
            .get(v, validScope.principal, validIntent.key) as Record<string, unknown> | undefined;

          if (existing) {
            if (existing.digest !== digest || existing.intent_hash !== intentHash) {
              throw new GatewayFailure('CONFLICT', String(existing.op), false);
            }
            return {
              created: false as const,
              op: String(existing.op),
              view: asOperationView(existing),
            };
          }

          const unresolved = db
            .prepare('SELECT op, status FROM operation WHERE v = ? AND resolved = 0 LIMIT 1')
            .get(v) as { op: string; status: Operation['status'] } | undefined;

          if (unresolved) {
            const retryable = unresolved.status !== 'reconciliation-required';
            throw new GatewayFailure('CONFLICT', unresolved.op, retryable);
          }

          const op = randomUUID();
          const nowMs = Number(clock());
          const delivery: Operation['delivery'] = validIntent.rail === 'direct' ? 'none' : 'waiting';
          db.prepare(
            `INSERT INTO operation(
              v, op, principal, intent, intent_json, intent_hash, digest, status, delivery, resolved,
              merchant, rail, asset_policy, asset_name, q, fee, network_fee, version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?, 0, ?, ?, ?, ?, ?, '0', '0', 1, ?, ?)`
          ).run(
            v,
            op,
            validScope.principal,
            validIntent.key,
            canonicalIntent,
            intentHash,
            digest,
            delivery,
            validIntent.merchant,
            validIntent.rail,
            validIntent.asset.policy,
            validIntent.asset.name,
            validIntent.q,
            nowMs,
            nowMs
          );
          db.prepare(
            'INSERT INTO reservation(v, op, asset, q, active) VALUES (?, ?, ?, ?, 1)'
          ).run(v, op, aKey, validIntent.q);

          const createdRow = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
          const view = asOperationView(createdRow);
          insertOutbox(db, v, op, 1, view, 'operation.requested');
          return { created: true as const, op, view };
        });

        if (!intake.created) {
          const running = inFlight.get(intake.op);
          if (running) {
            return await running;
          }
          return intake.view;
        }

        const executionPromise = router
          .schedule(v, () => runPipeline(validScope, validIntent, digest, v, db, intake.op, grant.id))
          .finally(() => {
            inFlight.delete(intake.op);
          });

        inFlight.set(intake.op, executionPromise);
        return await executionPromise;
      });
    },

    get(s, op) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        if (typeof op !== 'string' || !UUID_RE.test(op)) {
          throw new GatewayFailure('INVALID', null, false);
        }
        checkTenantVaultAndCredential(validScope, 'read');
        await authorizeOrg(validScope, getVerb);
        assertOpen();

        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const row = db.prepare('SELECT * FROM operation WHERE op = ? AND v = ?').get(op, v) as
          | Record<string, unknown>
          | undefined;
        if (!row) {
          throw new GatewayFailure('ABSENT', op, false);
        }
        if (row.principal !== validScope.principal) {
          throw new GatewayFailure('SCOPE', op, false);
        }
        return asOperationView(row);
      });
    },

    receipt(s, op) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        if (typeof op !== 'string' || !UUID_RE.test(op)) {
          throw new GatewayFailure('INVALID', null, false);
        }
        checkTenantVaultAndCredential(validScope, 'read');
        await authorizeOrg(validScope, receiptVerb);
        assertOpen();

        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const row = db.prepare('SELECT * FROM operation WHERE op = ? AND v = ?').get(op, v) as
          | Record<string, unknown>
          | undefined;
        if (!row) {
          throw new GatewayFailure('ABSENT', op, false);
        }
        if (row.principal !== validScope.principal) {
          throw new GatewayFailure('SCOPE', op, false);
        }

        const recRow = db.prepare('SELECT data FROM receipt WHERE v = ? AND op = ?').get(v, op) as
          | { data: string }
          | undefined;
        if (!recRow) {
          throw new GatewayFailure('CONFLICT', op, row.resolved === 0);
        }
        return receiptCodec(JSON.parse(recRow.data));
      });
    },

    receiptById(s, receiptId) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        if (typeof receiptId !== 'string' || !UUID_RE.test(receiptId)) {
          throw new GatewayFailure('INVALID', null, false);
        }
        checkTenantVaultAndCredential(validScope, 'read');
        await authorizeOrg(validScope, receiptVerb);
        assertOpen();

        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const recRow = db
          .prepare(
            'SELECT r.data, r.op, o.principal FROM receipt r JOIN operation o ON o.op = r.op AND o.v = r.v WHERE r.v = ? AND r.id = ?'
          )
          .get(v, receiptId) as { data: string; op: string; principal: string } | undefined;
        if (!recRow) {
          const opRow = db
            .prepare('SELECT op, principal, resolved FROM operation WHERE op = ? AND v = ?')
            .get(receiptId, v) as { op: string; principal: string; resolved: number } | undefined;
          if (opRow) {
            if (opRow.principal !== validScope.principal) {
              throw new GatewayFailure('SCOPE', opRow.op, false);
            }
            throw new GatewayFailure('CONFLICT', opRow.op, opRow.resolved === 0);
          }
          throw new GatewayFailure('ABSENT', null, false);
        }
        if (recRow.principal !== validScope.principal) {
          throw new GatewayFailure('SCOPE', recRow.op, false);
        }
        return receiptCodec(JSON.parse(recRow.data));
      });
    },

    balanceSnapshot(s) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        checkTenantVaultAndCredential(validScope, 'read');
        await authorizeOrg(validScope, balanceVerb);
        assertOpen();

        const read = await withTimeout(deps.engine.read(validScope), portTimeoutMs);
        assertOpen();
        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const available: AssetAmount[] = [];
        const reserved: AssetAmount[] = [];
        const seenAssets = new Set<string>();

        for (const bal of read.state.balances) {
          const aKey = canonicalAssetKey(bal.asset);
          seenAssets.add(aKey);
          const conf = BigInt(bal.principal);
          const res = sumActiveReservations(db, v, aKey);
          const avail = conf > res ? conf - res : 0n;
          available.push({ asset: bal.asset, q: amountCodec(avail.toString()) });
          reserved.push({ asset: bal.asset, q: amountCodec(res.toString()) });
        }

        const extraResRows = db
          .prepare('SELECT asset, q FROM reservation WHERE v = ? AND active = 1')
          .all(v) as Array<{ asset: string; q: string }>;
        for (const r of extraResRows) {
          if (seenAssets.has(r.asset) || available.length >= 4) continue;
          seenAssets.add(r.asset);
          const sep = r.asset.indexOf(':');
          const assetObj = assetCodec({
            policy: sep >= 0 ? r.asset.slice(0, sep) : '',
            name: sep >= 0 ? r.asset.slice(sep + 1) : '',
          });
          const resTotal = sumActiveReservations(db, v, r.asset);
          available.push({ asset: assetObj, q: '0' });
          reserved.push({ asset: assetObj, q: amountCodec(resTotal.toString()) });
        }

        return {
          data: {
            state: read.state,
            available,
            reserved,
          },
          point: read.point,
          confidence: read.confidence,
        };
      });
    },

    permissionsSnapshot(s) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        checkTenantVaultAndCredential(validScope, 'read');
        const authGrant = await authorizeOrg(validScope, permissionsVerb);
        assertOpen();

        const read = await withTimeout(deps.engine.read(validScope), portTimeoutMs);
        assertOpen();
        const matchedGrant =
          read.state.grants.find((g) => g.id === authGrant.id) ??
          read.state.grants.find((g) => g.active) ??
          authGrant ??
          null;
        const merchantRules = read.state.settings.merchants.flatMap((m) => m.rules);
        const combinedRules = [
          ...(matchedGrant?.rules ?? []),
          ...read.state.settings.vaultRules,
          ...merchantRules,
        ];
        return {
          data: {
            grant: matchedGrant,
            rules: combinedRules,
          },
          point: read.point,
          confidence: read.confidence,
        };
      });
    },

    previewIntent(s, i) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        let validIntent: Intent;
        try {
          validIntent = intentCodec(i);
        } catch {
          throw new GatewayFailure('INVALID', null, false);
        }
        checkTenantVaultAndCredential(validScope, 'write');
        const grant = await authorizeOrg(validScope, previewVerb);
        assertOpen();

        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const aKey = canonicalAssetKey(validIntent.asset);

        const read = await withTimeout(deps.engine.read(validScope), portTimeoutMs);
        if (read.confidence === 'stale') {
          throw new GatewayFailure('STALE', null, true);
        }
        if (read.state.paused || read.state.pending !== null) {
          throw new GatewayFailure('POLICY', null, false);
        }

        const draft = await withTimeout(deps.engine.build(read, validIntent), portTimeoutMs);
        try {
          let validPreview: Preview;
          try {
            validPreview = previewCodec(draft.preview);
          } catch {
            throw new GatewayFailure('POLICY', null, false);
          }
          if (validPreview.ref !== read.ref || validPreview.q !== validIntent.q) {
            throw new GatewayFailure('STALE', null, true);
          }
          const lowerMs = clock();
          if (BigInt(validPreview.upper) <= lowerMs) {
            throw new GatewayFailure('STALE', null, true);
          }
          if (BigInt(validPreview.upper) - lowerMs > PAY_MAX_INTERVAL_MS) {
            throw new GatewayFailure('POLICY', null, false);
          }

          const confirmed = confirmedAssetPrincipal(read, validIntent.asset);
          const reserved = sumActiveReservations(db, v, aKey);
          const debit = BigInt(validPreview.q) + BigInt(validPreview.fee);
          if (confirmed - reserved < debit) {
            throw new GatewayFailure('POLICY', null, false);
          }

          const activePolicy = resolvePolicyPort(validScope);
          if (activePolicy) {
            try {
              await withTimeout(
                activePolicy.evaluate(
                  read.state,
                  {
                    name: 'Pay',
                    grant: grant.id,
                    merchant: validIntent.merchant,
                    asset: validIntent.asset,
                    q: validIntent.q,
                    intent: hashIntent(validIntent),
                  },
                  String(lowerMs),
                  validPreview.upper
                ),
                portTimeoutMs
              );
              const boundedPolicy = activePolicy as PolicyWithBounds;
              if (typeof boundedPolicy.checkExecutionBounds === 'function') {
                boundedPolicy.checkExecutionBounds(read.state, grant.id, validIntent.merchant, validIntent.asset, {
                  networkFee: validPreview.networkFee,
                  attachment: validPreview.attachment,
                  collateral: validPreview.collateral,
                });
              }
            } catch (err) {
              throw mapPortFailure(err, 'POLICY', null);
            }
          }

          return validPreview;
        } finally {
          deps.engine.releaseDraft?.(draft);
        }
      });
    },

    async healthStatus() {
      if (closed) {
        return { ok: false, ready: false, reason: 'closing', router: router.stats() };
      }
      if (!deps.readinessCheck) {
        return { ok: true, ready: true, router: router.stats() };
      }
      try {
        const res = await withTimeout(deps.readinessCheck(), portTimeoutMs);
        return {
          ok: res.ready,
          ready: res.ready,
          ...(res.reason ? { reason: res.reason } : {}),
          router: router.stats(),
        };
      } catch {
        return { ok: false, ready: false, reason: 'readiness_unavailable', router: router.stats() };
      }
    },

    inspectVault(s) {
      assertOpen();
      const base = parseBaseVault(s);
      const db = openVaultDb(base.v);
      const jm = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      const sync = db.prepare('PRAGMA synchronous').get() as { synchronous: number };
      const ops = db.prepare('SELECT * FROM operation WHERE v = ? ORDER BY created_at, op').all(base.v) as Array<
        Record<string, unknown>
      >;
      const res = db.prepare('SELECT v, op, asset, q, active FROM reservation WHERE v = ?').all(base.v) as ReservationRow[];
      const ob = db
        .prepare('SELECT seq, v, event, op, version, payload, acked FROM outbox WHERE v = ? ORDER BY seq')
        .all(base.v) as OutboxRow[];
      const qs = db.prepare('SELECT id, op, expiry FROM quote WHERE v = ?').all(base.v) as Array<{
        id: string;
        op: string;
        expiry: number;
      }>;
      const recs = db.prepare('SELECT id, op, data FROM receipt WHERE v = ?').all(base.v) as Array<{
        id: string;
        op: string;
        data: string;
      }>;
      return {
        v: base.v,
        journalMode: jm.journal_mode,
        synchronous: sync.synchronous,
        operations: ops.map((row) => ({
          v: String(row.v),
          op: String(row.op),
          principal: String(row.principal),
          intent: String(row.intent),
          digest: String(row.digest),
          status: row.status as Operation['status'],
          delivery: row.delivery as Operation['delivery'],
          resolved: Number(row.resolved),
          ref: row.ref === null ? null : String(row.ref),
          tx: row.tx === null ? null : String(row.tx),
          upper: row.upper === null ? null : String(row.upper),
          bodyHash: row.body_hash === null ? null : String(row.body_hash),
          hasSignedRef: row.signed_ref !== null && row.signed_ref !== undefined,
          version: Number(row.version),
          receiptId: row.receipt_id === null ? null : String(row.receipt_id),
        })),
        reservations: res.map((r) => ({ v: r.v, op: r.op, asset: r.asset, q: r.q, active: r.active })),
        outbox: ob.map((o) => ({
          seq: o.seq,
          v: o.v,
          event: o.event,
          op: o.op,
          version: o.version,
          payload: o.payload,
          acked: o.acked,
        })),
        quotes: qs.map((q) => ({ id: q.id, op: q.op, expiry: q.expiry })),
        receipts: recs.map((r) => ({ id: r.id, op: r.op, data: receiptCodec(JSON.parse(r.data)) })),
      };
    },

    availableBalance(s, targetAsset) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        const validAsset = assetCodec(targetAsset);
        checkTenantVaultAndCredential(validScope, 'read');
        const read = await withTimeout(deps.engine.read(validScope), portTimeoutMs);
        assertOpen();
        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const confirmed = confirmedAssetPrincipal(read, validAsset);
        const reserved = sumActiveReservations(db, v, canonicalAssetKey(validAsset));
        const available = confirmed > reserved ? confirmed - reserved : 0n;
        return {
          confirmed: confirmed.toString(),
          reserved: reserved.toString(),
          available: available.toString(),
        };
      });
    },

    reconcileVault(s) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        checkTenantVaultAndCredential(validScope, 'read');
        const v = vaultId(validScope);
        const db = openVaultDb(v);

        return await router.schedule(v, async () => {
        // First check confirmed operations for rollback/reorg.
        const confirmedRows = db
          .prepare("SELECT * FROM operation WHERE v = ? AND status = 'confirmed'")
          .all(v) as Array<Record<string, unknown>>;

        let read: Read | null = null;
        const loadRead = async (): Promise<Read> => {
          if (read) return read;
          read = await withTimeout(deps.engine.read(validScope), portTimeoutMs);
          return read;
        };

        for (const row of confirmedRows) {
          const op = String(row.op);
          const tx = String(row.tx);
          const recRow = db.prepare('SELECT id, data FROM receipt WHERE v = ? AND op = ?').get(v, op) as
            | { id: string; data: string }
            | undefined;
          if (!recRow) continue;
          const storedRec = receiptCodec(JSON.parse(recRow.data));
          let currentRead: Read;
          let txPoint: Point | null;
          try {
            currentRead = await loadRead();
            txPoint = await withTimeout(deps.engine.observe(tx), portTimeoutMs);
          } catch {
            return { reconciled: false, status: 'confirmed', op };
          }
          const blockMismatch =
            txPoint === null ||
            (storedRec.point !== null && txPoint.block !== storedRec.point.block) ||
            (row.ref !== null && currentRead.ref === row.ref);
          if (blockMismatch) {
            // Rollback removes confirmation only and preserves delivery.
            const updatedRec = receiptCodec({
              id: storedRec.id,
              op: storedRec.op,
              tx: storedRec.tx,
              point: null,
              asset: storedRec.asset,
              q: storedRec.q,
              fee: storedRec.fee,
              networkFee: storedRec.networkFee,
              collateralLoss: storedRec.collateralLoss,
              merchant: storedRec.merchant,
              resourceHash: storedRec.resourceHash,
              delivery: storedRec.delivery,
            });
            runTx(db, () => {
              db.prepare('UPDATE receipt SET data = ? WHERE v = ? AND op = ?').run(
                JSON.stringify(updatedRec),
                v,
                op
              );
              const cur = db.prepare('SELECT version FROM operation WHERE op = ?').get(op) as { version: number };
              const nextVersion = cur.version + 1;
              db.prepare(
                "UPDATE operation SET status = 'reconciliation-required', resolved = 0, error_code = 'UNKNOWN', error_retryable = 0, version = ?, updated_at = ? WHERE op = ?"
              ).run(nextVersion, Number(clock()), op);
              db.prepare('UPDATE reservation SET active = 1 WHERE v = ? AND op = ?').run(v, op);
              const updated = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
              insertOutbox(db, v, op, nextVersion, asOperationView(updated), 'operation.rollback_detected');
            });
            emit('operation.rollback_detected', v, op, { delivery: row.delivery });
            return { reconciled: true, status: 'reconciliation-required', op };
          }
        }

        const unresolved = db
          .prepare('SELECT * FROM operation WHERE v = ? AND resolved = 0 LIMIT 1')
          .get(v) as Record<string, unknown> | undefined;

        if (!unresolved) {
          return { reconciled: true, status: null, op: null };
        }

        const op = String(unresolved.op);
        let currentRead: Read;
        try {
          currentRead = await loadRead();
        } catch {
          return { reconciled: false, status: unresolved.status as Operation['status'], op };
        }

        let txHash = unresolved.tx === null ? null : String(unresolved.tx);

        // If crash happened in signed before tx was recorded on non-direct rail, check merchant lookup.
        if (!txHash && unresolved.quote_id !== null && deps.merchant) {
          try {
            const mRec = await withTimeout(deps.merchant.lookup(String(unresolved.quote_id)), portTimeoutMs);
            if (mRec && HEX64_RE.test(mRec.tx)) {
              txHash = mRec.tx;
              db.prepare('UPDATE operation SET tx = ?, updated_at = ? WHERE op = ?').run(
                txHash,
                Number(clock()),
                op
              );
            }
          } catch {
            // Keep txHash null and rely on tip/ref verification below.
          }
        }

        if (txHash) {
          let txPoint: Point | null;
          try {
            txPoint = await withTimeout(deps.engine.observe(txHash), portTimeoutMs);
          } catch {
            return { reconciled: false, status: unresolved.status as Operation['status'], op };
          }

          if (deps.independentObserver) {
            try {
              const indPoint = await withTimeout(deps.independentObserver.observe(txHash), portTimeoutMs);
              const indRead = await withTimeout(deps.independentObserver.read(validScope), portTimeoutMs);
              if (
                (txPoint === null) !== (indPoint === null) ||
                (txPoint && indPoint && txPoint.block !== indPoint.block) ||
                indRead.confidence !== currentRead.confidence ||
                (txPoint !== null && currentRead.confidence === 'confirmed' && indRead.ref !== currentRead.ref)
              ) {
                const trQuarantine = transitionOp(
                  db,
                  v,
                  op,
                  'reconciliation-required',
                  { error_code: 'UNKNOWN', error_retryable: 0 },
                  'operation.quarantined',
                  false
                );
                await tryRelayEvent(s, db, v, trQuarantine.eventId, trQuarantine.version, trQuarantine.view);
                return { reconciled: true, status: 'reconciliation-required', op };
              }
            } catch {
              return { reconciled: false, status: unresolved.status as Operation['status'], op };
            }
          }

          if (txPoint !== null) {
            const sameBlock = unresolved.last_block === currentRead.point.block;
            const prevBlocks = Number(unresolved.confirm_blocks ?? 0);
            const nextBlocks = currentRead.confidence === 'confirmed' ? (sameBlock && prevBlocks > 0 ? prevBlocks : prevBlocks + 1) : 0;

            if (
              currentRead.confidence === 'confirmed' &&
              unresolved.ref !== null &&
              currentRead.ref !== unresolved.ref &&
              nextBlocks >= minConfirmBlocks
            ) {
              let finalDelivery = unresolved.delivery as Operation['delivery'];
              let resourceHash: string | null = null;
              if (unresolved.quote_id !== null && deps.merchant) {
                try {
                  const mRec = await withTimeout(deps.merchant.lookup(String(unresolved.quote_id)), portTimeoutMs);
                  if (mRec) {
                    finalDelivery = mRec.delivery;
                    resourceHash = mRec.resourceHash;
                  }
                } catch {
                  // Delivery check can lag behind ledger confirmation.
                }
              }

              const receiptId =
                unresolved.receipt_id !== null && unresolved.receipt_id !== undefined
                  ? String(unresolved.receipt_id)
                  : randomUUID();
              const builtReceipt = receiptCodec({
                id: receiptId,
                op,
                tx: txHash,
                point: txPoint,
                asset: {
                  policy: String(unresolved.asset_policy),
                  name: String(unresolved.asset_name),
                },
                q: String(unresolved.q),
                fee: String(unresolved.fee),
                networkFee: String(unresolved.network_fee),
                collateralLoss: '0',
                merchant: String(unresolved.merchant),
                resourceHash,
                delivery: finalDelivery,
              });

              const trConf = runTx(db, () => {
                db.prepare(
                  'INSERT INTO receipt(v, op, id, data) VALUES (?, ?, ?, ?) ON CONFLICT(op) DO UPDATE SET data = excluded.data'
                ).run(v, op, receiptId, JSON.stringify(builtReceipt));
                const cur = db.prepare('SELECT version FROM operation WHERE op = ?').get(op) as { version: number };
                const nextVersion = cur.version + 1;
                db.prepare(
                  "UPDATE operation SET status = 'confirmed', resolved = 1, receipt_id = ?, delivery = ?, tx = ?, confirm_blocks = ?, last_block = ?, error_code = NULL, error_retryable = NULL, version = ?, updated_at = ? WHERE op = ?"
                ).run(
                  receiptId,
                  finalDelivery,
                  txHash,
                  nextBlocks,
                  currentRead.point.block,
                  nextVersion,
                  Number(clock()),
                  op
                );
                db.prepare('UPDATE reservation SET active = 0 WHERE v = ? AND op = ?').run(v, op);
                const updated = db.prepare('SELECT * FROM operation WHERE op = ?').get(op) as Record<string, unknown>;
                const view = asOperationView(updated);
                const eventId = insertOutbox(db, v, op, nextVersion, view, 'operation.confirmed', {
                  receiptId,
                });
                return { version: nextVersion, view, eventId };
              });
              emit('operation.confirmed', v, op, { tx: txHash, receiptId });
              await tryRelayEvent(s, db, v, trConf.eventId, trConf.version, trConf.view);
              return { reconciled: true, status: 'confirmed', op };
            }

            const trPend = transitionOp(
              db,
              v,
              op,
              'pending',
              {
                tx: txHash,
                confirm_blocks: nextBlocks,
                last_block: currentRead.point.block,
                error_code: null,
                error_retryable: null,
              },
              'operation.pending',
              false
            );
            await tryRelayEvent(s, db, v, trPend.eventId, trPend.version, trPend.view);
            return { reconciled: true, status: 'pending', op };
          }
        }

        // Absent on chain: unfreeze only when stable tip passed upper with ref unspent and independent absence verified.
        const upper = unresolved.upper === null ? null : BigInt(String(unresolved.upper));
        if (
          upper !== null &&
          currentRead.confidence === 'confirmed' &&
          BigInt(currentRead.point.slot) > upper &&
          unresolved.ref !== null &&
          currentRead.ref === unresolved.ref
        ) {
          if (deps.independentObserver) {
            try {
              const indRead = await withTimeout(deps.independentObserver.read(validScope), portTimeoutMs);
              const indObs = txHash
                ? await withTimeout(deps.independentObserver.observe(txHash), portTimeoutMs)
                : null;
              if (
                indRead.confidence !== 'confirmed' ||
                BigInt(indRead.point.slot) <= upper ||
                indRead.ref !== unresolved.ref ||
                indObs !== null
              ) {
                return { reconciled: false, status: unresolved.status as Operation['status'], op };
              }
            } catch {
              return { reconciled: false, status: unresolved.status as Operation['status'], op };
            }
          }
          const trFail = transitionOp(
            db,
            v,
            op,
            'failed',
            {
              resolved: 1,
              error_code: 'STALE',
              error_retryable: 0,
            },
            'operation.expired_unspent',
            true
          );
          emit('operation.expired_unspent', v, op, { upper: upper.toString() });
          await tryRelayEvent(s, db, v, trFail.eventId, trFail.version, trFail.view);
          return { reconciled: true, status: 'failed', op };
        }

        // Otherwise stay fenced in reconciliation-required with reservation retained.
        if (unresolved.status !== 'reconciliation-required') {
          const trFence = transitionOp(
            db,
            v,
            op,
            'reconciliation-required',
            { error_code: 'UNKNOWN', error_retryable: 0 },
            'operation.reconciliation_required',
            false
          );
          await tryRelayEvent(s, db, v, trFence.eventId, trFence.version, trFence.view);
        }
        return { reconciled: true, status: 'reconciliation-required', op };
        });
      });
    },

    relayOutbox(s) {
      return trackCall(async () => {
        const validScope = parseScopeChecked(s);
        checkTenantVaultAndCredential(validScope, 'read');
        const v = vaultId(validScope);
        const db = openVaultDb(v);
        const pending = db
          .prepare('SELECT * FROM outbox WHERE v = ? AND acked = 0 ORDER BY seq ASC')
          .all(v) as Array<OutboxRow>;

        let relayed = 0;
        for (const row of pending) {
          if (closed) break;
          const parsed = JSON.parse(row.payload) as { operation: Operation };
          try {
            const ackedVer = await withTimeout(
              deps.organization.project(validScope, row.event, String(row.version), operationCodec(parsed.operation)),
              portTimeoutMs
            );
            if (typeof ackedVer === 'string' && /^\d+$/.test(ackedVer) && BigInt(ackedVer) >= BigInt(row.version)) {
              db.prepare('UPDATE outbox SET acked = 1 WHERE v = ? AND seq = ?').run(v, row.seq);
              relayed += 1;
            } else {
              break;
            }
          } catch {
            break;
          }
        }
        const remRow = db
          .prepare('SELECT COUNT(*) AS cnt FROM outbox WHERE v = ? AND acked = 0')
          .get(v) as { cnt: number };
        return { relayed, remaining: Number(remRow.cnt) };
      });
    },

    routerStats() {
      return router.stats();
    },

    async close() {
      if (closePromise) return closePromise;
      closed = true;
      closePromise = (async () => {
        await router.drain();
        await Promise.allSettled(Array.from(pendingCalls));
        await Promise.allSettled(Array.from(inFlight.values()));
        const closedSet = new Set<DatabaseSync>();
        for (const db of vaultDbs.values()) {
          if (!closedSet.has(db)) {
            closedSet.add(db);
            closeDbSafe(db);
          }
        }
        vaultDbs.clear();
        openedVaultFiles.clear();
        closeDbSafe(registryDb);
        sealingKey.fill(0);
      })();
      return closePromise;
    },
  };
}

export function createRegistryAuthPort(gateway: GatewayV2, pepper?: Uint8Array): CallerAuthPort {
  return {
    async authenticate(input) {
      return gateway.authenticateBearer(
        input.authorization,
        {
          network: input.network,
          org: input.org,
          account: input.account,
          verb: input.verb,
        },
        pepper
      );
    },
  };
}

export type GatewayHttpServerOptions = {
  readonly gateway: GatewayV2;
  readonly auth?: CallerAuthPort;
  readonly tokenPepper?: Uint8Array;
  readonly cursorKey?: Uint8Array;
  readonly vaultDirectory?: VaultDirectoryPort;
  readonly maxBodyBytes?: number;
  readonly requestTimeoutMs?: number;
  readonly headersTimeoutMs?: number;
  readonly allowedHosts?: readonly string[];
  readonly allowOriginHeader?: boolean;
  readonly requireIdempotencyKeyHeader?: boolean;
  readonly clock?: () => bigint;
  readonly onEvent?: (evt: SafeLogEvent) => void;
};

export type GatewayHttpHandle = {
  readonly server: HttpServer;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
};

export type GatewayHttpServer = {
  readonly server: HttpServer;
  listen(port?: number, host?: string): Promise<GatewayHttpHandle>;
  close(): Promise<void>;
};

const SENSITIVE_HTTP_HEADERS = new Set([
  'authorization',
  'idempotency-key',
  'host',
  'origin',
  'content-type',
  'content-length',
]);

function checkNoDuplicateHttpHeaders(req: IncomingMessage): void {
  const seen = new Set<string>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (!SENSITIVE_HTTP_HEADERS.has(name)) continue;
    if (seen.has(name)) {
      throw new GatewayFailure('INVALID', null, false);
    }
    seen.add(name);
  }
}

async function readBoundedJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const ct = req.headers['content-type'];
  if (typeof ct !== 'string' || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(ct)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const declaredLen = req.headers['content-length'];
  if (typeof declaredLen === 'string') {
    if (!/^(0|[1-9][0-9]*)$/.test(declaredLen) || Number(declaredLen) > maxBytes) {
      throw new GatewayFailure('INVALID', null, false);
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new GatewayFailure('INVALID', null, false);
    }
    chunks.push(buf);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new GatewayFailure('INVALID', null, false);
  }
  return parseJsonStrict(text, maxBytes, 32);
}

function encodeVaultCursor(
  cursorKey: Uint8Array,
  network: string,
  org: string,
  boundAccount: string | undefined,
  lastAccount: string
): string {
  const body = canonicalJson({
    account: boundAccount ?? null,
    collection: 'vaults',
    last: lastAccount,
    network,
    org,
  });
  const payload = Buffer.from(body, 'utf8').toString('base64url');
  const sig = hmacSha256Base64Url(cursorKey, 'wp2-cursor', payload);
  return `${payload}.${sig}`;
}

function decodeVaultCursor(
  cursorKey: Uint8Array,
  cursor: string,
  network: string,
  org: string,
  boundAccount: string | undefined
): string {
  if (!CURSOR_TOKEN_RE.test(cursor)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const dot = cursor.indexOf('.');
  if (dot <= 0 || dot === cursor.length - 1 || cursor.indexOf('.', dot + 1) !== -1) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const payload = cursor.slice(0, dot);
  const sig = cursor.slice(dot + 1);
  const expectedSig = hmacSha256Base64Url(cursorKey, 'wp2-cursor', payload);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  let parsed: unknown;
  try {
    parsed = parseJsonStrict(Buffer.from(payload, 'base64url').toString('utf8'), 4096, 8);
  } catch {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.collection !== 'vaults') {
    throw new GatewayFailure('INVALID', null, false);
  }
  if (obj.network !== network || obj.org !== org) {
    throw new GatewayFailure('SCOPE', null, false);
  }
  if ((obj.account ?? null) !== (boundAccount ?? null)) {
    throw new GatewayFailure('SCOPE', null, false);
  }
  if (typeof obj.last !== 'string' || !/^[a-f0-9]{56}$/.test(obj.last)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  return obj.last;
}

function parseQueryStrict(rawUrl: string): Record<string, string> {
  const qIdx = rawUrl.indexOf('?');
  if (qIdx === -1) return {};
  const params = new URLSearchParams(rawUrl.slice(qIdx + 1));
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    if (Object.hasOwn(out, k) || FORBIDDEN_JSON_KEYS.has(k)) {
      throw new GatewayFailure('INVALID', null, false);
    }
    out[k] = v;
  }
  return out;
}

function writeJsonResponse(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): void {
  const serialized = JSON.stringify(body);
  const bytes = Buffer.from(serialized, 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(bytes.byteLength),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
    ...extraHeaders,
  });
  res.end(bytes);
}

export function createGatewayHttpServer(options: GatewayHttpServerOptions): GatewayHttpServer {
  const gateway = options.gateway;
  const auth: CallerAuthPort = options.auth ?? createRegistryAuthPort(gateway, options.tokenPepper);
  const cursorKey = Buffer.from(options.cursorKey ?? randomBytes(32));
  if (cursorKey.length !== 32) {
    throw new Error('cursorKey must be 32 bytes');
  }
  const maxBodyBytes = options.maxBodyBytes ?? 65_536;
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const allowOriginHeader = options.allowOriginHeader ?? false;
  const requireIdempotencyKeyHeader = options.requireIdempotencyKeyHeader ?? false;
  const allowedHosts = options.allowedHosts ? new Set(options.allowedHosts) : null;
  let boundPort = 0;
  let closing = false;
  let closed = false;
  const activeRequests = new Set<Promise<void>>();

  function emitHttpEvent(event: string, v: string | null, op: string | null, detail: unknown): void {
    if (!options.onEvent) return;
    options.onEvent({
      atMs: Number(clock()),
      event,
      v,
      op,
      detail: redactSecrets(detail),
    });
  }

  function assertAllowedHost(hostHeader: unknown): void {
    if (typeof hostHeader !== 'string' || hostHeader.length === 0) {
      throw new GatewayFailure('SCOPE', null, false);
    }
    if (allowedHosts && allowedHosts.has(hostHeader)) {
      return;
    }
    if (
      boundPort > 0 &&
      (hostHeader === `127.0.0.1:${boundPort}` ||
        hostHeader === `localhost:${boundPort}` ||
        hostHeader === `[::1]:${boundPort}`)
    ) {
      return;
    }
    throw new GatewayFailure('SCOPE', null, false);
  }

  async function authenticateScope(input: {
    readonly authorization: string | undefined;
    readonly network: string;
    readonly org: string;
    readonly account?: string;
    readonly verb: WalletVerbV2;
  }): Promise<{ readonly caller: AuthenticatedCaller; readonly scope: Scope | null }> {
    const caller = await auth.authenticate({
      authorization: input.authorization,
      network: input.network,
      org: input.org,
      account: input.account,
      verb: `wallet.${input.verb}`,
    });
    if (!caller || !caller.scope) {
      throw new GatewayFailure('AUTH', null, false);
    }
    if (caller.scope.network !== input.network || caller.scope.org !== input.org) {
      throw new GatewayFailure('SCOPE', null, false);
    }
    if (
      input.account !== undefined &&
      caller.scope.account !== undefined &&
      caller.scope.account !== input.account
    ) {
      throw new GatewayFailure('SCOPE', null, false);
    }
    if (caller.verbs !== undefined) {
      const normalized = new Set(caller.verbs.map((v) => (v.startsWith('wallet.') ? v.slice(7) : v)));
      if (!normalized.has(input.verb)) {
        throw new GatewayFailure('SCOPE', null, false);
      }
    }
    if (!UUID_RE.test(caller.scope.principal)) {
      throw new GatewayFailure('AUTH', null, false);
    }
    const scopeOut =
      input.account !== undefined
        ? scopeCodec({
            network: caller.scope.network,
            org: caller.scope.org,
            account: input.account,
            principal: caller.scope.principal,
          })
        : null;
    return { caller, scope: scopeOut };
  }

  async function routeRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (closing || closed) {
      writeJsonResponse(res, 503, new GatewayFailure('UNKNOWN', null, true).toJSON(), { connection: 'close' });
      return;
    }

    assertAllowedHost(req.headers.host);
    checkNoDuplicateHttpHeaders(req);

    const rawUrl = req.url ?? '/';
    const qIdx = rawUrl.indexOf('?');
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    if (rawPath.includes('%') || rawPath.includes('\\') || rawPath.includes('..') || rawPath.includes('//')) {
      throw new GatewayFailure('INVALID', null, false);
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const query = parseQueryStrict(rawUrl);

    if (method === 'GET' && (rawPath === '/health' || rawPath === '/healthz')) {
      if (Object.keys(query).length > 0) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const health = await gateway.healthStatus();
      writeJsonResponse(res, health.ok ? 200 : 503, redactSecrets(health));
      return;
    }

    if (!allowOriginHeader && req.headers.origin !== undefined) {
      throw new GatewayFailure('SCOPE', null, false);
    }

    if (!rawPath.startsWith('/v2/')) {
      throw new GatewayFailure('ABSENT', null, false);
    }

    const segments = rawPath.slice(1).split('/');
    // Expect /v2/{network}/orgs/{org}/vaults...
    if (segments.length < 5 || segments[0] !== 'v2' || segments[2] !== 'orgs' || segments[4] !== 'vaults') {
      throw new GatewayFailure('ABSENT', null, false);
    }

    const network = segments[1];
    const org = segments[3];
    if (!HEX64_RE.test(network) || !UUID_RE.test(org)) {
      throw new GatewayFailure('INVALID', null, false);
    }
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;

    // Collection: GET /v2/{network}/orgs/{org}/vaults
    if (segments.length === 5) {
      if (method !== 'GET') {
        throw new GatewayFailure('ABSENT', null, false);
      }
      for (const k of Object.keys(query)) {
        if (k !== 'after' && k !== 'limit') {
          throw new GatewayFailure('INVALID', null, false);
        }
      }
      const { caller } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        verb: 'select',
      });
      let limit = 50;
      if (query.limit !== undefined) {
        if (!/^[1-9][0-9]{0,2}$/.test(query.limit)) {
          throw new GatewayFailure('INVALID', null, false);
        }
        limit = Number(query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new GatewayFailure('INVALID', null, false);
        }
      }
      const afterAccount =
        query.after !== undefined
          ? decodeVaultCursor(cursorKey, query.after, network, org, caller.scope.account)
          : undefined;

      if (options.vaultDirectory) {
        const dirPage = await options.vaultDirectory.selectVaults({
          network,
          org,
          account: caller.scope.account,
          after: query.after,
          limit,
        });
        writeJsonResponse(res, 200, dirPage);
        return;
      }

      const page = gateway.selectVaults(
        { network, org },
        {
          account: caller.scope.account,
          afterAccount,
          limit,
        }
      );
      const next =
        page.nextAccount !== null
          ? encodeVaultCursor(cursorKey, network, org, caller.scope.account, page.nextAccount)
          : null;
      writeJsonResponse(res, 200, { items: page.items, next });
      return;
    }

    const account = segments[5];
    if (!/^[a-f0-9]{56}$/.test(account)) {
      throw new GatewayFailure('INVALID', null, false);
    }

    if (Object.keys(query).length > 0) {
      throw new GatewayFailure('INVALID', null, false);
    }

    // GET /v2/{network}/orgs/{org}/vaults/{account}/balance
    if (segments.length === 7 && segments[6] === 'balance' && method === 'GET') {
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'balance',
      });
      const snap = await gateway.balanceSnapshot(scope!);
      writeJsonResponse(res, 200, snap);
      return;
    }

    // GET /v2/{network}/orgs/{org}/vaults/{account}/permissions
    if (segments.length === 7 && segments[6] === 'permissions' && method === 'GET') {
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'permissions',
      });
      const perms = await gateway.permissionsSnapshot(scope!);
      writeJsonResponse(res, 200, perms);
      return;
    }

    // POST /v2/{network}/orgs/{org}/vaults/{account}/preview
    if (segments.length === 7 && segments[6] === 'preview' && method === 'POST') {
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'preview',
      });
      const rawBody = await readBoundedJsonBody(req, maxBodyBytes);
      let validIntent: Intent;
      try {
        validIntent = intentCodec(rawBody);
      } catch {
        throw new GatewayFailure('INVALID', null, false);
      }
      const prev = await gateway.previewIntent(scope!, validIntent);
      writeJsonResponse(res, 200, prev);
      return;
    }

    // POST /v2/{network}/orgs/{org}/vaults/{account}/operations
    if (segments.length === 7 && segments[6] === 'operations' && method === 'POST') {
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'pay',
      });
      const rawBody = await readBoundedJsonBody(req, maxBodyBytes);
      if (
        !rawBody ||
        typeof rawBody !== 'object' ||
        Object.getPrototypeOf(rawBody) !== Object.prototype
      ) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const obj = rawBody as Record<string, unknown>;
      if (
        Object.keys(obj).length !== 2 ||
        !Object.hasOwn(obj, 'intent') ||
        !Object.hasOwn(obj, 'digest') ||
        typeof obj.digest !== 'string' ||
        !HEX64_RE.test(obj.digest)
      ) {
        throw new GatewayFailure('INVALID', null, false);
      }
      let validIntent: Intent;
      try {
        validIntent = intentCodec(obj.intent);
      } catch {
        throw new GatewayFailure('INVALID', null, false);
      }
      const idemHeader = req.headers['idempotency-key'];
      if (idemHeader !== undefined) {
        if (typeof idemHeader !== 'string' || !UUID_RE.test(idemHeader) || idemHeader !== validIntent.key) {
          throw new GatewayFailure('INVALID', null, false);
        }
      } else if (requireIdempotencyKeyHeader) {
        throw new GatewayFailure('INVALID', null, false);
      }

      const op = await gateway.execute(scope!, validIntent, obj.digest);
      emitHttpEvent('http.pay', gateway.vaultKey(scope!), op.id, { status: op.status });
      writeJsonResponse(res, op.status === 'confirmed' ? 200 : 202, op);
      return;
    }

    // GET /v2/{network}/orgs/{org}/vaults/{account}/operations/{opId}
    if (segments.length === 8 && segments[6] === 'operations' && method === 'GET') {
      const opId = segments[7];
      if (!UUID_RE.test(opId)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'status',
      });
      const op = await gateway.get(scope!, opId);
      writeJsonResponse(res, 200, op);
      return;
    }

    // GET /v2/{network}/orgs/{org}/vaults/{account}/operations/{opId}/receipt
    if (segments.length === 9 && segments[6] === 'operations' && segments[8] === 'receipt' && method === 'GET') {
      const opId = segments[7];
      if (!UUID_RE.test(opId)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'receipt',
      });
      const rec = await gateway.receipt(scope!, opId);
      writeJsonResponse(res, 200, rec);
      return;
    }

    // GET /v2/{network}/orgs/{org}/vaults/{account}/receipts/{receiptId}
    if (segments.length === 8 && segments[6] === 'receipts' && method === 'GET') {
      const receiptId = segments[7];
      if (!UUID_RE.test(receiptId)) {
        throw new GatewayFailure('INVALID', null, false);
      }
      const { scope } = await authenticateScope({
        authorization: authHeader,
        network,
        org,
        account,
        verb: 'receipt',
      });
      const rec = await gateway.receiptById(scope!, receiptId);
      writeJsonResponse(res, 200, rec);
      return;
    }

    throw new GatewayFailure('ABSENT', null, false);
  }

  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const p = routeRequest(req, res).catch((err) => {
      const failure =
        err instanceof GatewayFailure ? err : new GatewayFailure('UNKNOWN', null, true);
      emitHttpEvent('http.error', null, failure.op, {
        code: failure.code,
        retryable: failure.retryable,
      });
      if (res.headersSent) {
        res.destroy();
        return;
      }
      writeJsonResponse(
        res,
        FAILURE_STATUS[failure.code],
        failure.toJSON(),
        req.complete ? {} : { connection: 'close' }
      );
    });
    activeRequests.add(p);
    void p.finally(() => {
      activeRequests.delete(p);
    });
  });

  server.headersTimeout = options.headersTimeoutMs ?? 5_000;
  server.requestTimeout = options.requestTimeoutMs ?? 15_000;
  server.maxHeadersCount = 64;

  const close = async (): Promise<void> => {
    if (closed) return;
    closing = true;
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    await Promise.allSettled(Array.from(activeRequests));
    closed = true;
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    }
    cursorKey.fill(0);
  };

  return {
    server,

    async listen(port = 0, host = '127.0.0.1'): Promise<GatewayHttpHandle> {
      if (closing || closed) {
        throw new GatewayFailure('UNKNOWN', null, true);
      }
      await new Promise<void>((resolve, reject) => {
        const onErr = (err: Error) => {
          server.removeListener('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          server.removeListener('error', onErr);
          resolve();
        };
        server.once('error', onErr);
        server.once('listening', onListen);
        server.listen(port, host);
      });
      const addr = server.address() as AddressInfo;
      boundPort = addr.port;
      const resolvedHost = addr.address === '::' ? '127.0.0.1' : addr.address;
      return {
        server,
        host: resolvedHost,
        port: addr.port,
        url: `http://${resolvedHost}:${addr.port}`,
        close,
      };
    },

    close,
  };
}

export type GatewayRuntimeV2Options = GatewayV2Deps & {
  readonly http?: Omit<GatewayHttpServerOptions, 'gateway'>;
  readonly port?: number;
  readonly host?: string;
  readonly signerIpc?: SignerIpcHandle;
  readonly custody?: SealedKeyCustody;
};

export type GatewayRuntimeV2 = {
  readonly gateway: GatewayV2;
  readonly http: GatewayHttpHandle;
  close(): Promise<void>;
};

export async function createGatewayRuntimeV2(options: GatewayRuntimeV2Options): Promise<GatewayRuntimeV2> {
  const { http: httpOpts, port = 0, host = '127.0.0.1', signerIpc, custody, ...gatewayDeps } = options;
  const gateway = createGatewayV2(gatewayDeps);
  const httpServer = createGatewayHttpServer({
    gateway,
    ...(httpOpts ?? {}),
  });
  let handle: GatewayHttpHandle;
  try {
    handle = await httpServer.listen(port, host);
  } catch (err) {
    await httpServer.close().catch(() => {});
    await gateway.close().catch(() => {});
    if (signerIpc) await signerIpc.close().catch(() => {});
    custody?.close();
    throw err;
  }

  let runtimeClosed = false;
  return {
    gateway,
    http: handle,
    async close() {
      if (runtimeClosed) return;
      runtimeClosed = true;
      await handle.close();
      await gateway.close();
      if (signerIpc) {
        await signerIpc.close();
      }
      custody?.close();
    },
  };
}
