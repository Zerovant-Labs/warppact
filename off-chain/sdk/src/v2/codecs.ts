import * as c from '@warppact/contracts-v2';
import type {
  Action,
  Failure,
  Intent,
  Operation,
  Point,
  Preview,
  Read,
  Receipt,
  Scope,
  State,
} from '@warppact/contracts-v2';

export type Decode<T> = (input: unknown) => T;
type Shape = Record<string, Decode<unknown>>;

export type FailureCode = Failure['code'];
export type Confidence = Read['confidence'];

export const HTTP_STATUS_V2: Record<FailureCode, number> = {
  INVALID: 400,
  AUTH: 401,
  SCOPE: 403,
  ABSENT: 404,
  CONFLICT: 409,
  POLICY: 422,
  STALE: 503,
  UNKNOWN: 503,
};

const MESSAGES_V2: Record<FailureCode, string> = {
  INVALID: 'Request or canonical wire payload failed validation',
  AUTH: 'Valid scoped credential or OAuth token is required',
  SCOPE: 'Caller credential does not permit this org, vault, or verb',
  ABSENT: 'Requested org, vault, operation, or receipt was not found',
  CONFLICT: 'Idempotency key conflicts with another intent or stale version',
  POLICY: 'Vault policy, cap, allowlist, or schedule forbids this action',
  STALE: 'Observed chain state is stale; writes are blocked until caught up',
  UNKNOWN: 'Outcome is unknown; reconcile status before any new intent',
};

export function invalidInput(): never {
  throw new WarpPactV2Error('INVALID', null, false);
}

export class WarpPactV2Error extends Error {
  readonly code: FailureCode;
  readonly op: string | null;
  readonly retryable: boolean;
  readonly intentKey: string | null;

  constructor(
    code: FailureCode,
    op: string | null = null,
    retryable = false,
    intentKey: string | null = null,
  ) {
    super(MESSAGES_V2[code]);
    this.name = 'WarpPactV2Error';
    this.code = code;
    this.op = op;
    this.retryable = retryable;
    this.intentKey = intentKey;
  }

  toFailure(): Failure {
    return { code: this.code, op: this.op, retryable: this.retryable };
  }
}

export function strictRecord<S extends Shape>(shape: S) {
  type Result = { readonly [K in keyof S]: ReturnType<S[K]> };
  return (x: unknown): Result => {
    if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) {
      invalidInput();
    }
    const obj = x as Record<string, unknown>;
    const shapeKeys = Object.keys(shape);
    if (Object.keys(obj).length !== shapeKeys.length) invalidInput();
    const out: Record<string, unknown> = {};
    for (const k of shapeKeys) {
      if (!Object.hasOwn(obj, k)) invalidInput();
      out[k] = shape[k](obj[k]);
    }
    return out as Result;
  };
}

export function strictList<T>(parse: Decode<T>, max: number, min = 0): Decode<readonly T[]> {
  return (x: unknown) => {
    if (!Array.isArray(x) || x.length < min || x.length > max) invalidInput();
    return x.map((item) => parse(item));
  };
}

export function strictMaybe<T>(parse: Decode<T>): Decode<T | null> {
  return (x: unknown) => (x === null ? null : parse(x));
}

export function strictChoice<const T extends string[]>(...values: T): Decode<T[number]> {
  return (x: unknown) => {
    if (typeof x !== 'string' || !values.includes(x)) invalidInput();
    return x;
  };
}

export const strictText =
  (pattern: RegExp): Decode<string> =>
  (x: unknown) => {
    if (typeof x !== 'string' || !pattern.test(x)) invalidInput();
    return x;
  };

export const strictBool: Decode<boolean> = (x: unknown) => {
  if (typeof x !== 'boolean') invalidInput();
  return x;
};

export const hexHash = strictText(/^[a-f0-9]{64}$/);
export const hexKey = strictText(/^[a-f0-9]{56}$/);
export const uuidV4 = strictText(
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
);
export const utxoRef = strictText(/^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/);
export const addressHex = strictText(/^(?:[a-f0-9]{2}){29,128}$/);

export const orgBase = strictRecord({
  network: hexHash,
  org: uuidV4,
});
export type OrgBase = ReturnType<typeof orgBase>;

export const vaultBase = strictRecord({
  network: hexHash,
  org: uuidV4,
  account: hexKey,
});
export type VaultBase = ReturnType<typeof vaultBase>;

export const pointSchema = strictRecord({
  slot: c.amount,
  block: hexHash,
});

export const confidenceSchema = strictChoice('pending', 'confirmed', 'stale');

export const failureSchema = strictRecord({
  code: strictChoice('INVALID', 'AUTH', 'SCOPE', 'ABSENT', 'CONFLICT', 'POLICY', 'STALE', 'UNKNOWN'),
  op: strictMaybe(uuidV4),
  retryable: strictBool,
});

export const assetAmountSchema = strictRecord({
  asset: c.asset,
  q: c.amount,
});
export type AssetAmount = ReturnType<typeof assetAmountSchema>;

export const vaultManifestSchema = strictRecord({
  account: hexKey,
  network: hexHash,
  org: uuidV4,
  vaultType: strictChoice('dedicated', 'shared', 'treasury'),
  address: addressHex,
  version: c.amount,
  marker: strictText(/^575032$/),
  ownerSetHash: hexHash,
  creationTx: hexHash,
  point: pointSchema,
});
export type VaultManifest = ReturnType<typeof vaultManifestSchema>;

export const vaultManifestPageSchema = strictRecord({
  items: strictList(vaultManifestSchema, 100, 0),
  next: strictMaybe(strictText(/^[A-Za-z0-9._~-]{1,512}$/)),
});
export type VaultManifestPage = ReturnType<typeof vaultManifestPageSchema>;

export const balanceDataSchema = strictRecord({
  state: c.state,
  available: strictList(assetAmountSchema, 4, 1),
  reserved: strictList(assetAmountSchema, 4, 1),
});

export const balanceSnapshotSchema = strictRecord({
  data: balanceDataSchema,
  point: pointSchema,
  confidence: confidenceSchema,
});
export type BalanceSnapshot = ReturnType<typeof balanceSnapshotSchema>;

const windowRuleSchema = strictRecord({
  kind: strictChoice('1', '2', '3', '4'),
  anchorMs: c.amount,
  lengthMs: c.amount,
  cap: strictMaybe(c.amount),
  count: strictMaybe(c.amount),
});

const ruleSchema = strictRecord({
  asset: c.asset,
  single: strictMaybe(c.amount),
  total: strictMaybe(c.amount),
  count: strictMaybe(c.amount),
  windows: strictList(windowRuleSchema, 4),
  hours: strictList(strictRecord({ start: c.amount, end: c.amount }), 4),
  approvalAbove: strictMaybe(c.amount),
  maxNetworkFee: c.amount,
  maxAttachment: c.amount,
  maxCollateral: c.amount,
});

const grantSchema = strictRecord({
  id: hexHash,
  key: hexKey,
  sessionKey: strictMaybe(hexKey),
  start: c.amount,
  end: c.amount,
  active: strictBool,
  rules: strictList(ruleSchema, 2),
});

export const permissionsDataSchema = strictRecord({
  grant: strictMaybe(grantSchema),
  rules: strictList(ruleSchema, 4),
});

export const permissionsSnapshotSchema = strictRecord({
  data: permissionsDataSchema,
  point: pointSchema,
  confidence: confidenceSchema,
});
export type PermissionsSnapshot = ReturnType<typeof permissionsSnapshotSchema>;

export const payRequestSchema = strictRecord({
  intent: c.intent,
  digest: hexHash,
});

export const enrollmentRequestSchema = strictRecord({
  name: strictText(/^[A-Za-z0-9 _.-]{2,80}$/),
  network: hexHash,
});

export const enrollmentResponseSchema = strictRecord({
  org: uuidV4,
});

export const deploymentManifestSchema = strictRecord({
  sha: strictText(/^[a-f0-9]{40}$/),
  genesis: hexHash,
  toolchain: strictText(/^[A-Za-z0-9._:/-]{2,120}$/),
  lockDigest: hexHash,
  imageDigests: strictList(
    strictText(/^(?:[a-z0-9._-]+(?::[0-9]+)?\/)*[a-z0-9._-]+(?::[A-Za-z0-9._-]+)?@sha256:[a-f0-9]{64}$/),
    20,
    1,
  ),
  blueprintDigest: hexHash,
  scriptHashes: strictList(hexKey, 16, 1),
  addresses: strictList(addressHex, 16, 1),
  policyIds: strictList(hexKey, 16, 1),
  providerProfiles: strictList(strictText(/^[a-z0-9._-]{2,64}$/), 8, 1),
  evidenceRoot: strictText(/^[A-Za-z0-9._/-]{2,128}$/),
});
export type DeploymentManifestV2 = ReturnType<typeof deploymentManifestSchema>;

export const accountManifestSchema = strictRecord({
  version: c.amount,
  network: hexHash,
  group: strictChoice('dedicated', 'shared', 'treasury'),
  seed: utxoRef,
  marker: strictText(/^575032$/),
  address: addressHex,
  creationTx: hexHash,
  ownerSetHash: hexHash,
  artifactDigest: hexHash,
  point: pointSchema,
});
export type AccountManifestV2 = ReturnType<typeof accountManifestSchema>;

/** RFC 8785 deterministic canonical JSON stringification (no numeric literals on wire). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalidInput();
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
  invalidInput();
}

export async function sha256Hex(bytesOrText: Uint8Array | string): Promise<string> {
  const input =
    typeof bytesOrText === 'string'
      ? new TextEncoder().encode(bytesOrText)
      : bytesOrText;
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function intentDigestV2(base: VaultBase, rawIntent: Intent): Promise<string> {
  const checkedBase = vaultBase(base);
  const checkedIntent = c.intent(rawIntent);
  const payload = canonicalJson({
    account: checkedBase.account,
    intent: checkedIntent,
    network: checkedBase.network,
    org: checkedBase.org,
  });
  return sha256Hex(payload);
}

export function encodeWire<T>(parse: Decode<T>, value: unknown): string {
  return c.encode(parse, value);
}

export function decodeWire<T>(parse: Decode<T>, wire: string): T {
  return c.decode(parse, wire);
}

export function buildVaultBasePath(base: OrgBase | VaultBase): string {
  if ('account' in base && base.account !== undefined) {
    const b = vaultBase(base);
    return `/v2/${b.network}/orgs/${b.org}/vaults/${b.account}`;
  }
  const o = orgBase(base);
  return `/v2/${o.network}/orgs/${o.org}/vaults`;
}

export function decodeScopeStrict(input: unknown): Scope {
  return c.scope(input);
}

export function decodeStateStrict(input: unknown): State {
  return c.state(input);
}

export function decodeIntentStrict(input: unknown): Intent {
  return c.intent(input);
}

export function decodePreviewStrict(input: unknown): Preview {
  return c.preview(input);
}

export function decodeOperationStrict(input: unknown): Operation {
  return c.operation(input);
}

export function decodeReceiptStrict(input: unknown): Receipt {
  return c.receipt(input);
}

export function decodeActionStrict(input: unknown): Action {
  return c.action(input);
}

export function decodePointStrict(input: unknown): Point {
  return pointSchema(input);
}

export { c as contractsV2 };
