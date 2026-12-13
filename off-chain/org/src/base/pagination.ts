import {
  assertHex32,
  assertKeyHex,
  assertUuidV4,
  canonicalJson,
  hmacSha256Base64Url,
  timingSafeEqualUtf8,
} from './crypto.ts';
import { OrgError } from './errors.ts';

export type CursorScope = {
  readonly collection: string;
  readonly org: string;
  readonly network: string;
  readonly account?: string | null;
};

export type PageResult<T> = {
  readonly items: readonly T[];
  readonly next?: string;
};

const CURSOR_TOKEN_RE = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

export function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return 50;
  }
  const str = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : '';
  if (!/^[1-9][0-9]{0,2}$/.test(str)) {
    throw new OrgError('INVALID', 'limit must be an integer between 1 and 100');
  }
  const n = Number(str);
  if (n < 1 || n > 100) {
    throw new OrgError('INVALID', 'limit must be between 1 and 100');
  }
  return n;
}

function normalizeCursorScope(scope: CursorScope): {
  a: string | null;
  c: string;
  n: string;
  o: string;
} {
  if (!scope.collection || !/^[a-z][a-z0-9_-]{0,63}$/.test(scope.collection)) {
    throw new OrgError('INVALID', 'Invalid cursor collection');
  }
  return {
    a: scope.account ? assertKeyHex(scope.account, 'account') : null,
    c: scope.collection,
    n: assertHex32(scope.network, 'network'),
    o: assertUuidV4(scope.org, 'org'),
  };
}

export function encodeCursor(
  cursorKey: Uint8Array,
  scope: CursorScope,
  lastId: string,
): string {
  if (typeof lastId !== 'string' || lastId.length === 0 || lastId.length > 256) {
    throw new OrgError('INVALID', 'Invalid cursor lastId');
  }
  const norm = normalizeCursorScope(scope);
  const payload = canonicalJson({
    a: norm.a,
    c: norm.c,
    l: lastId,
    n: norm.n,
    o: norm.o,
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = hmacSha256Base64Url(cursorKey, 'cursor-v2', encoded);
  return `${encoded}.${sig}`;
}

export function decodeCursor(
  cursorKey: Uint8Array,
  rawCursor: string,
  expectedScope: CursorScope,
): string {
  const match = CURSOR_TOKEN_RE.exec(rawCursor);
  if (!match) {
    throw new OrgError('INVALID', 'Malformed pagination cursor');
  }
  const [, encoded, sig] = match;
  const expectedSig = hmacSha256Base64Url(cursorKey, 'cursor-v2', encoded);
  if (!timingSafeEqualUtf8(sig, expectedSig)) {
    throw new OrgError('INVALID', 'Invalid pagination cursor signature');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new OrgError('INVALID', 'Corrupted pagination cursor payload');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new OrgError('INVALID', 'Corrupted pagination cursor payload');
  }
  const rec = parsed as Record<string, unknown>;
  const norm = normalizeCursorScope(expectedScope);
  if (
    rec.o !== norm.o ||
    rec.n !== norm.n ||
    rec.a !== norm.a ||
    rec.c !== norm.c
  ) {
    throw new OrgError('SCOPE', 'Pagination cursor does not match target tenant or collection scope');
  }
  if (typeof rec.l !== 'string' || rec.l.length === 0 || rec.l.length > 256) {
    throw new OrgError('INVALID', 'Invalid pagination cursor id');
  }
  return rec.l;
}

export function paginateRows<T>(
  rowsPlusOne: readonly T[],
  limit: number,
  idOf: (row: T) => string,
  cursorKey: Uint8Array,
  scope: CursorScope,
): PageResult<T> {
  if (rowsPlusOne.length > limit) {
    const items = rowsPlusOne.slice(0, limit);
    const lastId = idOf(items[items.length - 1]);
    return {
      items,
      next: encodeCursor(cursorKey, scope, lastId),
    };
  }
  return {
    items: [...rowsPlusOne],
  };
}
