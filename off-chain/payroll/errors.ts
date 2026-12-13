import { createHash } from 'node:crypto';
import { amount, asset } from '../../shared/v2/index.ts';
import type { Failure, Lock } from '../../shared/v2/index.ts';

export type FailureCode = Failure['code'];
export type Asset = Lock['asset'];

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

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const UUID4_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const EVEN_HEX_RE = /^(?:[a-f0-9]{2})*$/;
const OUTREF_RE = /^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/;

export class PayrollError extends Error {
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
    this.name = 'PayrollError';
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

export function failPayroll(
  code: FailureCode,
  reason: string,
  message?: string,
  op: string | null = null,
  retryable = false,
): never {
  throw new PayrollError(code, reason, message, op, retryable);
}

export function assertPlainObject(
  value: unknown,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[] = allowedKeys,
  label = 'record',
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    failPayroll('INVALID', 'INVALID_OBJECT', `${label} must be a plain JSON object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    failPayroll('INVALID', 'INVALID_PROTOTYPE', `${label} has invalid prototype`);
  }
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k) || !allowedKeys.includes(k)) {
      failPayroll('INVALID', 'UNKNOWN_FIELD', `Unexpected field ${k} in ${label}`);
    }
  }
  for (const k of requiredKeys) {
    if (!Object.hasOwn(obj, k)) {
      failPayroll('INVALID', 'MISSING_FIELD', `Missing required field ${k} in ${label}`);
    }
  }
  return obj;
}

export function assertAmount(value: unknown, label = 'amount'): string {
  try {
    return amount(value);
  } catch {
    failPayroll('INVALID', 'INVALID_AMOUNT', `${label} must be canonical uint63 string`);
  }
}

export function assertPositiveAmount(value: unknown, label = 'amount'): string {
  const q = assertAmount(value, label);
  if (q === '0') {
    failPayroll('INVALID', 'NON_POSITIVE_AMOUNT', `${label} must be positive`);
  }
  return q;
}

export function assertHex56(value: unknown, label = 'keyHash'): string {
  if (typeof value !== 'string' || !HEX56_RE.test(value)) {
    failPayroll('INVALID', 'INVALID_HEX56', `${label} must be 56 lowercase hex characters`);
  }
  return value;
}

export function assertHex64(value: unknown, label = 'hash'): string {
  if (typeof value !== 'string' || !HEX64_RE.test(value)) {
    failPayroll('INVALID', 'INVALID_HEX64', `${label} must be 64 lowercase hex characters`);
  }
  return value;
}

export function assertEvenHex(value: unknown, maxBytes: number, label = 'hex'): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxBytes * 2 ||
    !EVEN_HEX_RE.test(value)
  ) {
    failPayroll('INVALID', 'INVALID_HEX', `${label} must be bounded lowercase even hex`);
  }
  return value;
}

export function assertUuidV4(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || !UUID4_RE.test(value)) {
    failPayroll('INVALID', 'INVALID_UUID', `${label} must be lowercase UUIDv4`);
  }
  return value;
}

export function assertOutRef(value: unknown, label = 'ref'): string {
  if (typeof value !== 'string' || !OUTREF_RE.test(value)) {
    failPayroll('INVALID', 'INVALID_OUTREF', `${label} must be txhex#index`);
  }
  return value;
}

export function assertAsset(value: unknown): Asset {
  try {
    return asset(value);
  } catch {
    failPayroll('INVALID', 'INVALID_ASSET', 'Invalid canonical asset descriptor');
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    failPayroll('INVALID', 'NUMERIC_LITERAL', 'Numeric literals are forbidden in canonical JSON');
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      failPayroll('INVALID', 'INVALID_OBJECT', 'Non-plain object in canonical JSON');
    }
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (const k of keys) {
      const val = obj[k];
      if (val === undefined) {
        failPayroll('INVALID', 'UNDEFINED_FIELD', `Undefined field ${k} in canonical JSON`);
      }
      parts.push(`${JSON.stringify(k)}:${canonicalJson(val)}`);
    }
    return `{${parts.join(',')}}`;
  }
  failPayroll('INVALID', 'UNSUPPORTED_VALUE', 'Unsupported type in canonical JSON');
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

const BLAKE2B_IV = [
  0x6a09e667f3bcc908n,
  0xbb67ae8584caa73bn,
  0x3c6ef372fe94f82bn,
  0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n,
  0x9b05688c2b3e6c1fn,
  0x1f83d9abfb41bd6bn,
  0x5be0cd19137e2179n,
] as const;

const BLAKE2B_SIGMA: ReadonlyArray<readonly number[]> = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];

const MASK64 = 0xffffffffffffffffn;

function rotr64(x: bigint, n: bigint): bigint {
  return ((x >> n) | (x << (64n - n))) & MASK64;
}

function blake2bG(
  v: bigint[],
  a: number,
  b: number,
  c: number,
  d: number,
  x: bigint,
  y: bigint,
): void {
  v[a] = (v[a] + v[b] + x) & MASK64;
  v[d] = rotr64(v[d] ^ v[a], 32n);
  v[c] = (v[c] + v[d]) & MASK64;
  v[b] = rotr64(v[b] ^ v[c], 24n);
  v[a] = (v[a] + v[b] + y) & MASK64;
  v[d] = rotr64(v[d] ^ v[a], 16n);
  v[c] = (v[c] + v[d]) & MASK64;
  v[b] = rotr64(v[b] ^ v[c], 63n);
}

/** RFC 7693 unkeyed Blake2b digest for 28-byte (key hash) or 32-byte (datum hash). */
export function blake2bHex(data: Uint8Array, outLen: 28 | 32): string {
  const h: bigint[] = Array.from(BLAKE2B_IV);
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const blockCount = data.length === 0 ? 1 : Math.ceil(data.length / 128);
  const m = new Array<bigint>(16).fill(0n);
  const v = new Array<bigint>(16).fill(0n);

  for (let blk = 0; blk < blockCount; blk += 1) {
    const start = blk * 128;
    const end = Math.min(start + 128, data.length);
    const isLast = blk === blockCount - 1;
    const block = new Uint8Array(128);
    if (end > start) {
      block.set(data.subarray(start, end));
    }
    const dv = new DataView(block.buffer);
    for (let i = 0; i < 16; i += 1) {
      m[i] = dv.getBigUint64(i * 8, true);
    }
    for (let i = 0; i < 8; i += 1) {
      v[i] = h[i];
      v[i + 8] = BLAKE2B_IV[i];
    }
    const t = BigInt(end);
    v[12] ^= t & MASK64;
    v[13] ^= (t >> 64n) & MASK64;
    if (isLast) {
      v[14] ^= MASK64;
    }
    for (let r = 0; r < 12; r += 1) {
      const s = BLAKE2B_SIGMA[r];
      blake2bG(v, 0, 4, 8, 12, m[s[0]], m[s[1]]);
      blake2bG(v, 1, 5, 9, 13, m[s[2]], m[s[3]]);
      blake2bG(v, 2, 6, 10, 14, m[s[4]], m[s[5]]);
      blake2bG(v, 3, 7, 11, 15, m[s[6]], m[s[7]]);
      blake2bG(v, 0, 5, 10, 15, m[s[8]], m[s[9]]);
      blake2bG(v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
      blake2bG(v, 2, 7, 8, 13, m[s[12]], m[s[13]]);
      blake2bG(v, 3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let i = 0; i < 8; i += 1) {
      h[i] = (h[i] ^ v[i] ^ v[i + 8]) & MASK64;
    }
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 8; i += 1) {
    out.writeBigUInt64LE(h[i], i * 8);
  }
  return out.subarray(0, outLen).toString('hex');
}
