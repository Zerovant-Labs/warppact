import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { amount, asset } from '@warppact/contracts-v2';
import type { Organization } from '@warppact/contracts-v2';
import { OrgError } from './errors.ts';

export type Grant = Awaited<ReturnType<Organization['authorize']>>;
export type Asset = ReturnType<typeof asset>;

const UUID_V4_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX32_RE = /^[a-f0-9]{64}$/;
const KEY_HEX_RE = /^[a-f0-9]{56}$/;
const REF_RE = /^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/;

function sortValue(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v.map(sortValue);
  }
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      throw new OrgError('INVALID', 'Invalid non-plain object in canonical JSON');
    }
    const rec = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      const val = rec[k];
      if (val === undefined) {
        throw new OrgError('INVALID', `Undefined value for key ${k}`);
      }
      out[k] = sortValue(val);
    }
    return out;
  }
  if (typeof v === 'number') {
    throw new OrgError('INVALID', 'Numeric literals are forbidden in canonical V2 records');
  }
  return v;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function deriveHmacKeys(secret: string | Uint8Array): {
  readonly credentialPepper: Uint8Array;
  readonly cursorKey: Uint8Array;
  readonly sessionKey: Uint8Array;
  readonly internalKey: Uint8Array;
} {
  const material = typeof secret === 'string' ? Buffer.from(secret, 'utf8') : Buffer.from(secret);
  const derive = (label: string) =>
    new Uint8Array(createHash('sha256').update(material).update(':').update(label).digest());
  return {
    credentialPepper: derive('credential-pepper-v2'),
    cursorKey: derive('cursor-key-v2'),
    sessionKey: derive('session-key-v2'),
    internalKey: derive('internal-key-v2'),
  };
}

export function hmacSha256Hex(key: Uint8Array, domain: string, value: string): string {
  return createHmac('sha256', key).update(`${domain}\n${value}`).digest('hex');
}

export function hmacSha256Base64Url(key: Uint8Array, domain: string, value: string): string {
  return createHmac('sha256', key).update(`${domain}\n${value}`).digest('base64url');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]+$/.test(a) || !/^[a-f0-9]+$/.test(b) || a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function timingSafeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function assertPlainRecord(
  input: unknown,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[] = allowedKeys,
  label = 'record',
): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new OrgError('INVALID', `${label} must be a plain JSON object`);
  }
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.includes(key)) {
      throw new OrgError('INVALID', `Unknown field ${key} in ${label}`);
    }
  }
  for (const req of requiredKeys) {
    if (!Object.hasOwn(obj, req)) {
      throw new OrgError('INVALID', `Missing field ${req} in ${label}`);
    }
  }
  return obj;
}

export function assertUuidV4(input: unknown, field = 'id'): string {
  if (typeof input !== 'string' || !UUID_V4_RE.test(input)) {
    throw new OrgError('INVALID', `${field} must be a lowercase UUIDv4`);
  }
  return input;
}

export function assertHex32(input: unknown, field = 'digest'): string {
  if (typeof input !== 'string' || !HEX32_RE.test(input)) {
    throw new OrgError('INVALID', `${field} must be 64 lowercase hex characters`);
  }
  return input;
}

export function assertKeyHex(input: unknown, field = 'key'): string {
  if (typeof input !== 'string' || !KEY_HEX_RE.test(input)) {
    throw new OrgError('INVALID', `${field} must be 56 lowercase hex characters`);
  }
  return input;
}

export function assertRef(input: unknown, field = 'ref'): string {
  if (typeof input !== 'string' || !REF_RE.test(input)) {
    throw new OrgError('INVALID', `${field} must match txhex#index`);
  }
  return input;
}

export function assertNonNegAmount(input: unknown, field = 'amount'): string {
  try {
    return amount(input);
  } catch {
    throw new OrgError('INVALID', `${field} must be a canonical non-negative integer string`);
  }
}

export function assertPositiveAmount(input: unknown, field = 'amount'): string {
  const q = assertNonNegAmount(input, field);
  if (q === '0') {
    throw new OrgError('INVALID', `${field} must be positive`);
  }
  return q;
}

export function assertAsset(input: unknown): Asset {
  try {
    return asset(input);
  } catch {
    throw new OrgError('INVALID', 'Invalid asset specification');
  }
}

function assertMaybeAmount(input: unknown, field: string): string | null {
  return input === null ? null : assertNonNegAmount(input, field);
}

function assertWindow(input: unknown): Grant['rules'][number]['windows'][number] {
  const obj = assertPlainRecord(input, ['kind', 'anchorMs', 'lengthMs', 'cap', 'count'], undefined, 'window');
  if (obj.kind !== '1' && obj.kind !== '2' && obj.kind !== '3' && obj.kind !== '4') {
    throw new OrgError('INVALID', 'Invalid window kind');
  }
  return {
    kind: obj.kind,
    anchorMs: assertNonNegAmount(obj.anchorMs, 'anchorMs'),
    lengthMs: assertNonNegAmount(obj.lengthMs, 'lengthMs'),
    cap: assertMaybeAmount(obj.cap, 'cap'),
    count: assertMaybeAmount(obj.count, 'count'),
  };
}

function assertHourSpan(input: unknown): Grant['rules'][number]['hours'][number] {
  const obj = assertPlainRecord(input, ['start', 'end'], undefined, 'hourSpan');
  return {
    start: assertNonNegAmount(obj.start, 'start'),
    end: assertNonNegAmount(obj.end, 'end'),
  };
}

function assertRule(input: unknown): Grant['rules'][number] {
  const obj = assertPlainRecord(
    input,
    ['asset', 'single', 'total', 'count', 'windows', 'hours', 'approvalAbove', 'maxNetworkFee', 'maxAttachment', 'maxCollateral'],
    undefined,
    'rule',
  );
  if (!Array.isArray(obj.windows) || obj.windows.length > 4) {
    throw new OrgError('INVALID', 'rule.windows must have 0..4 entries');
  }
  if (!Array.isArray(obj.hours) || obj.hours.length > 4) {
    throw new OrgError('INVALID', 'rule.hours must have 0..4 entries');
  }
  return {
    asset: assertAsset(obj.asset),
    single: assertMaybeAmount(obj.single, 'single'),
    total: assertMaybeAmount(obj.total, 'total'),
    count: assertMaybeAmount(obj.count, 'count'),
    windows: obj.windows.map(assertWindow),
    hours: obj.hours.map(assertHourSpan),
    approvalAbove: assertMaybeAmount(obj.approvalAbove, 'approvalAbove'),
    maxNetworkFee: assertNonNegAmount(obj.maxNetworkFee, 'maxNetworkFee'),
    maxAttachment: assertNonNegAmount(obj.maxAttachment, 'maxAttachment'),
    maxCollateral: assertNonNegAmount(obj.maxCollateral, 'maxCollateral'),
  };
}

export function validateGrantRecord(input: unknown): Grant {
  const obj = assertPlainRecord(
    input,
    ['id', 'key', 'sessionKey', 'start', 'end', 'active', 'rules'],
    undefined,
    'grant',
  );
  if (typeof obj.active !== 'boolean') {
    throw new OrgError('INVALID', 'grant.active must be boolean');
  }
  if (!Array.isArray(obj.rules) || obj.rules.length > 2) {
    throw new OrgError('INVALID', 'grant.rules must have 0..2 entries');
  }
  const sessionKey = obj.sessionKey === null ? null : assertKeyHex(obj.sessionKey, 'sessionKey');
  const start = assertNonNegAmount(obj.start, 'start');
  const end = assertNonNegAmount(obj.end, 'end');
  if (BigInt(end) < BigInt(start)) {
    throw new OrgError('INVALID', 'grant.end must be >= grant.start');
  }
  return {
    id: assertHex32(obj.id, 'grant.id'),
    key: assertKeyHex(obj.key, 'grant.key'),
    sessionKey,
    start,
    end,
    active: obj.active,
    rules: obj.rules.map(assertRule),
  };
}
