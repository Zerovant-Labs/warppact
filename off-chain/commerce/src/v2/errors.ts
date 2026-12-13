import { createHash } from 'node:crypto';
import { amount, scope, type Failure, type Scope } from '../../../../shared/v2/index.ts';

export type FailureCode = Failure['code'];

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

export class CommerceError extends Error implements Failure {
  readonly code: FailureCode;
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(code: FailureCode, message: string, op: string | null = null, retryable = false) {
    super(message);
    this.name = 'CommerceError';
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

export function fail(code: FailureCode, message: string, op: string | null = null, retryable = false): never {
  throw new CommerceError(code, message, op, retryable);
}

const UUID4_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const OUTREF_RE = /^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/;
const EVEN_HEX_RE = /^(?:[a-f0-9]{2})+$/;
const HTTPS_RESOURCE_RE = /^https:\/\/[^\s]{1,2048}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function closedObject(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = []
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID', 'Expected plain JSON object');
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    fail('INVALID', 'Unexpected object prototype');
  }
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k)) {
      fail('INVALID', 'Forbidden property name');
    }
    if (!required.includes(k) && !optional.includes(k)) {
      fail('INVALID', `Unexpected field: ${k}`);
    }
  }
  for (const k of required) {
    if (!Object.hasOwn(obj, k)) {
      fail('INVALID', `Missing required field: ${k}`);
    }
  }
  return obj;
}

export function parseJsonStrict(text: string, maxBytes = 131072, maxDepth = 32): unknown {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) {
    fail('INVALID', 'JSON payload exceeds byte limit');
  }
  let idx = 0;
  const skipWs = (): void => {
    while (idx < text.length) {
      const ch = text[idx];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        idx++;
      } else {
        break;
      }
    }
  };
  const readString = (): string => {
    const start = idx++;
    while (idx < text.length) {
      const ch = text[idx++];
      if (ch === '"') {
        try {
          return JSON.parse(text.slice(start, idx)) as string;
        } catch {
          fail('INVALID', 'Malformed JSON string');
        }
      }
      if (ch === '\\') {
        if (idx >= text.length) fail('INVALID', 'Unterminated JSON escape');
        idx++;
      } else if (ch.charCodeAt(0) < 0x20) {
        fail('INVALID', 'Unescaped control character in JSON string');
      }
    }
    fail('INVALID', 'Unterminated JSON string');
  };
  const readValue = (depth: number): unknown => {
    if (depth > maxDepth) {
      fail('INVALID', 'JSON nesting depth exceeds limit');
    }
    skipWs();
    if (idx >= text.length) fail('INVALID', 'Unexpected end of JSON');
    const ch = text[idx];
    if (ch === '"') return readString();
    if (ch === '{' || ch === '[') {
      const isObj = ch === '{';
      const endCh = isObj ? '}' : ']';
      idx++;
      skipWs();
      const outObj: Record<string, unknown> = {};
      const outArr: unknown[] = [];
      const seen = new Set<string>();
      if (text[idx] === endCh) {
        idx++;
        return isObj ? outObj : outArr;
      }
      while (idx < text.length) {
        skipWs();
        let key = '';
        if (isObj) {
          if (text[idx] !== '"') fail('INVALID', 'Expected JSON object key');
          key = readString();
          if (seen.has(key) || FORBIDDEN_KEYS.has(key)) {
            fail('INVALID', 'Duplicate or forbidden JSON key');
          }
          seen.add(key);
          skipWs();
          if (text[idx++] !== ':') fail('INVALID', 'Expected colon after JSON key');
        }
        const parsed = readValue(depth + 1);
        if (isObj) {
          outObj[key] = parsed;
        } else {
          outArr.push(parsed);
        }
        skipWs();
        const sep = text[idx++];
        if (sep === endCh) return isObj ? outObj : outArr;
        if (sep !== ',') fail('INVALID', 'Expected comma or closing delimiter in JSON');
      }
      fail('INVALID', 'Unterminated JSON container');
    }
    const tokenMatch = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
      text.slice(idx)
    );
    if (!tokenMatch) fail('INVALID', 'Malformed JSON value');
    idx += tokenMatch[0].length;
    try {
      return JSON.parse(tokenMatch[0]) as unknown;
    } catch {
      fail('INVALID', 'Malformed JSON literal');
    }
  };
  const result = readValue(0);
  skipWs();
  if (idx !== text.length) fail('INVALID', 'Trailing characters after JSON payload');
  return result;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      fail('INVALID', 'Non-finite number in canonical JSON');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
  }
  fail('INVALID', 'Unsupported type in canonical JSON');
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
  y: bigint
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

/** RFC 7693 unkeyed Blake2b digest for 28-byte (key hash) or 32-byte (tx/body hash) output. */
export function blake2bHex(data: Uint8Array, outLen: 28 | 32): string {
  const h: bigint[] = Array.from(BLAKE2B_IV);
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const blockCount = data.length === 0 ? 1 : Math.ceil(data.length / 128);
  const m = new Array<bigint>(16).fill(0n);
  const v = new Array<bigint>(16).fill(0n);

  for (let blk = 0; blk < blockCount; blk++) {
    const start = blk * 128;
    const end = Math.min(start + 128, data.length);
    const isLast = blk === blockCount - 1;
    const block = new Uint8Array(128);
    if (end > start) {
      block.set(data.subarray(start, end));
    }
    const dv = new DataView(block.buffer);
    for (let i = 0; i < 16; i++) {
      m[i] = dv.getBigUint64(i * 8, true);
    }
    for (let i = 0; i < 8; i++) {
      v[i] = h[i];
      v[i + 8] = BLAKE2B_IV[i];
    }
    const t = BigInt(end);
    v[12] ^= t & MASK64;
    v[13] ^= (t >> 64n) & MASK64;
    if (isLast) {
      v[14] ^= MASK64;
    }
    for (let r = 0; r < 12; r++) {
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
    for (let i = 0; i < 8; i++) {
      h[i] = (h[i] ^ v[i] ^ v[i + 8]) & MASK64;
    }
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 8; i++) {
    out.writeBigUInt64LE(h[i], i * 8);
  }
  return out.subarray(0, outLen).toString('hex');
}

export function assertUuid4(value: unknown, label = 'UUID'): string {
  if (typeof value !== 'string' || !UUID4_RE.test(value)) {
    fail('INVALID', `Expected canonical UUIDv4 for ${label}`);
  }
  return value;
}

export function assertHex64(value: unknown, label = 'hash'): string {
  if (typeof value !== 'string' || !HEX64_RE.test(value)) {
    fail('INVALID', `Expected 64-char lowercase hex for ${label}`);
  }
  return value;
}

export function assertHex56(value: unknown, label = 'key hash'): string {
  if (typeof value !== 'string' || !HEX56_RE.test(value)) {
    fail('INVALID', `Expected 56-char lowercase hex for ${label}`);
  }
  return value;
}

export function assertOutRef(value: unknown, label = 'outref'): string {
  if (typeof value !== 'string' || !OUTREF_RE.test(value)) {
    fail('INVALID', `Expected tx#index outref for ${label}`);
  }
  return value;
}

export function assertEvenHex(value: unknown, maxBytes: number, label = 'hex'): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxBytes * 2 || !EVEN_HEX_RE.test(value)) {
    fail('INVALID', `Expected bounded lowercase hex for ${label}`);
  }
  return value;
}

export function assertAmount(value: unknown, label = 'amount'): string {
  try {
    return amount(value);
  } catch {
    fail('INVALID', `Expected canonical non-negative integer string for ${label}`);
  }
}

export function assertPositiveAmount(value: unknown, label = 'amount'): string {
  const q = assertAmount(value, label);
  if (q === '0') {
    fail('INVALID', `Expected positive integer string for ${label}`);
  }
  return q;
}

export function assertScope(value: unknown): Scope {
  try {
    return scope(value);
  } catch {
    fail('INVALID', 'Invalid V2 Scope');
  }
}

export function assertResourceUrl(value: unknown, allowLoopbackHttp = false): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    fail('INVALID', 'Invalid resource URL');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('INVALID', 'Malformed resource URL');
  }
  if (url.username || url.password || url.hash) {
    fail('INVALID', 'Resource URL must not contain credentials or fragments');
  }
  if (url.protocol === 'https:') {
    if (!HTTPS_RESOURCE_RE.test(value)) {
      fail('INVALID', 'Resource URL failed strict HTTPS pattern');
    }
    return url.href;
  }
  if (allowLoopbackHttp && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port) {
    return url.href;
  }
  fail('POLICY', 'Resource URL must use HTTPS');
}

export function assertOrigin(value: unknown, allowLoopbackHttp = false): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    fail('INVALID', 'Invalid origin');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail('INVALID', 'Malformed origin');
  }
  if (url.origin !== value || url.username || url.password) {
    fail('INVALID', 'Origin must be exact scheme://host[:port]');
  }
  if (url.protocol === 'https:') {
    return url.origin;
  }
  if (allowLoopbackHttp && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port) {
    return url.origin;
  }
  fail('SCOPE', 'Origin must use HTTPS');
}
