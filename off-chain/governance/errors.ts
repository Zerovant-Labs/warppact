import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { amount, asset } from '@warppact/contracts-v2';
import type { Failure, State } from '@warppact/contracts-v2';

interface BlakeJs {
  blake2bHex(input: Uint8Array, key?: Uint8Array, outlen?: number): string;
}

const require = createRequire(import.meta.url);
const blakejs = require('blakejs') as BlakeJs;

export type FailureCode = Failure['code'];
export type Asset = State['balances'][number]['asset'];

export const MAX_UINT = 9223372036854775807n;
export const MAX_OWNERS = 5;

export const UUID4_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const HEX56_RE = /^[a-f0-9]{56}$/;
export const HEX64_RE = /^[a-f0-9]{64}$/;
export const SIG64_RE = /^[a-f0-9]{128}$/;
export const EVEN_HEX_RE = /^(?:[a-f0-9]{2})*$/;
export const NONEMPTY_HEX_RE = /^(?:[a-f0-9]{2})+$/;
export const OUTREF_RE = /^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/;
export const ADDRESS_HEX_RE = /^(?:[a-f0-9]{2}){29,128}$/;

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const SENSITIVE_FIELD_KEYS = new Set([
  'secret',
  'secretkey',
  'privatekey',
  'signingkey',
  'skey',
  'xprv',
  'mnemonic',
  'seed',
  'password',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'pepper',
  'sealingkey',
]);

export const FAILURE_HTTP_STATUS: Readonly<Record<FailureCode, number>> = {
  INVALID: 400,
  AUTH: 401,
  SCOPE: 403,
  ABSENT: 404,
  CONFLICT: 409,
  POLICY: 422,
  STALE: 503,
  UNKNOWN: 503,
};

export class GovernanceError extends Error {
  readonly code: FailureCode;
  readonly reason: string;
  readonly op: string | null;
  readonly retryable: boolean;
  readonly status: number;

  constructor(
    code: FailureCode,
    reason: string,
    message?: string,
    op: string | null = null,
    retryable = false,
  ) {
    super(message ?? `${code}: ${reason}`);
    this.name = 'GovernanceError';
    this.code = code;
    this.reason = reason;
    this.op = op;
    this.retryable = retryable;
    this.status = FAILURE_HTTP_STATUS[code];
  }

  toFailure(): Failure {
    return {
      code: this.code,
      op: this.op,
      retryable: this.retryable,
    };
  }
}

export function failGovernance(
  code: FailureCode,
  reason: string,
  message?: string,
  op: string | null = null,
  retryable = false,
): never {
  throw new GovernanceError(code, reason, message, op, retryable);
}

export function isGovernanceError(err: unknown): err is GovernanceError {
  return err instanceof GovernanceError;
}

export function assertPlainObject(
  value: unknown,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[] = allowedKeys,
  label = 'record',
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    failGovernance('INVALID', 'INVALID_OBJECT', `${label} must be a plain JSON object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    failGovernance('INVALID', 'INVALID_PROTOTYPE', `${label} has invalid prototype`);
  }
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k) || !allowedKeys.includes(k)) {
      failGovernance('INVALID', 'UNKNOWN_FIELD', `Unexpected field ${k} in ${label}`);
    }
  }
  for (const k of requiredKeys) {
    if (!Object.hasOwn(obj, k)) {
      failGovernance('INVALID', 'MISSING_FIELD', `Missing required field ${k} in ${label}`);
    }
  }
  return obj;
}

export function assertAmount(value: unknown, label = 'amount'): string {
  try {
    return amount(value);
  } catch {
    failGovernance('INVALID', 'INVALID_AMOUNT', `${label} must be canonical uint63 string`);
  }
}

export function assertPositiveAmount(value: unknown, label = 'amount'): string {
  const q = assertAmount(value, label);
  if (q === '0') {
    failGovernance('INVALID', 'NON_POSITIVE_AMOUNT', `${label} must be positive`);
  }
  return q;
}

export function assertHex56(value: unknown, label = 'keyHash'): string {
  if (typeof value !== 'string' || !HEX56_RE.test(value)) {
    failGovernance('INVALID', 'INVALID_HEX56', `${label} must be 56 lowercase hex characters`);
  }
  return value;
}

export function assertHex64(value: unknown, label = 'hash'): string {
  if (typeof value !== 'string' || !HEX64_RE.test(value)) {
    failGovernance('INVALID', 'INVALID_HEX64', `${label} must be 64 lowercase hex characters`);
  }
  return value;
}

export function assertEvenHex(value: unknown, maxBytes: number, label = 'hex'): string {
  if (typeof value !== 'string' || !EVEN_HEX_RE.test(value) || value.length > maxBytes * 2) {
    failGovernance('INVALID', 'INVALID_HEX', `${label} must be lowercase even hex up to ${maxBytes} bytes`);
  }
  return value;
}

export function assertNonEmptyEvenHex(value: unknown, maxBytes: number, label = 'hex'): string {
  if (typeof value !== 'string' || !NONEMPTY_HEX_RE.test(value) || value.length > maxBytes * 2) {
    failGovernance('INVALID', 'INVALID_HEX', `${label} must be non-empty lowercase even hex up to ${maxBytes} bytes`);
  }
  return value;
}

export function assertOutRef(value: unknown, label = 'ref'): string {
  if (typeof value !== 'string' || !OUTREF_RE.test(value)) {
    failGovernance('INVALID', 'INVALID_REF', `${label} must match txhex#index`);
  }
  return value;
}

export function assertAddressHex(value: unknown, label = 'address'): string {
  if (typeof value !== 'string' || !ADDRESS_HEX_RE.test(value)) {
    failGovernance('INVALID', 'INVALID_ADDRESS', `${label} must be 29..128 bytes lowercase hex`);
  }
  return value;
}

export function assertUuidV4(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || !UUID4_RE.test(value)) {
    failGovernance('INVALID', 'INVALID_UUID', `${label} must be a lowercase UUIDv4`);
  }
  return value;
}

export function assertAsset(value: unknown): Asset {
  try {
    return asset(value);
  } catch {
    failGovernance('INVALID', 'INVALID_ASSET', 'Invalid asset specification');
  }
}

export function assertNoSecretFields(value: unknown, depth = 0): void {
  if (depth > 12) {
    failGovernance('INVALID', 'NESTING_EXCEEDED', 'Object nesting exceeds maximum depth');
  }
  if (value === null || value === undefined || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (
      /^Bearer\s+/i.test(value) ||
      /\bwp[12]\.[A-Za-z0-9._-]+/.test(value) ||
      /\bskey[A-Za-z0-9_-]{8,}/i.test(value)
    ) {
      failGovernance('INVALID', 'SECRET_LEAK', 'Secret material is forbidden in governance payloads');
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoSecretFields(item, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const normalized = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (SENSITIVE_FIELD_KEYS.has(normalized)) {
        failGovernance('INVALID', 'SECRET_FIELD', `Forbidden secret field ${k}`);
      }
      assertNoSecretFields(v, depth + 1);
    }
  }
}

function sortCanonicalValue(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v.map(sortCanonicalValue);
  }
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      failGovernance('INVALID', 'NON_PLAIN_OBJECT', 'Non-plain object in canonical JSON');
    }
    const rec = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      const val = rec[k];
      if (val === undefined) {
        failGovernance('INVALID', 'UNDEFINED_FIELD', `Undefined field ${k} in canonical JSON`);
      }
      out[k] = sortCanonicalValue(val);
    }
    return out;
  }
  if (typeof v === 'number') {
    failGovernance('INVALID', 'NUMERIC_LITERAL', 'Numeric literals are forbidden in canonical V2 records');
  }
  return v;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortCanonicalValue(value));
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function blake2b224Hex(bytes: Uint8Array): string {
  return blakejs.blake2bHex(bytes, undefined, 28).toLowerCase();
}

export function blake2b256Hex(bytes: Uint8Array): string {
  return blakejs.blake2bHex(bytes, undefined, 32).toLowerCase();
}
