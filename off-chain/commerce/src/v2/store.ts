import { closeSync, lstatSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Operation, Point, Receipt, Scope, Terms } from '../../../../shared/v2/index.ts';
import {
  assertAmount,
  assertHex56,
  assertHex64,
  assertOrigin,
  assertOutRef,
  assertPositiveAmount,
  assertScope,
  assertUuid4,
  fail,
  parseJsonStrict,
  sha256Hex,
} from './errors.ts';
import type { CommerceProfile, CommerceRail, V2Asset } from './mapping.ts';

export type ResourceBlob = {
  readonly mediaType: string;
  readonly bodyBase64: string;
};

export type StoredQuote = {
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly id: string;
  readonly principal: string;
  readonly intentKey: string;
  readonly rail: CommerceRail;
  readonly method: string;
  readonly url: string;
  readonly digest: string;
  readonly terms: Terms;
  readonly expiryMs: string;
  readonly op: string | null;
  readonly createdAtMs: string;
};

export type StoredOrder = {
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly id: string;
  readonly intent: string;
  readonly digest: string;
  readonly rail: CommerceRail;
  readonly profile: CommerceProfile;
  readonly method: string;
  readonly url: string;
  readonly terms: Terms;
  readonly expiryMs: string;
  readonly opId: string;
  readonly receiptId: string;
  readonly merchantHash: string;
  readonly asset: V2Asset;
  readonly q: string;
  readonly fee: string;
  readonly networkFee: string;
  readonly collateralAtRisk: string;
  readonly collateralLoss: string;
  readonly tx: string | null;
  readonly inputRef: string | null;
  readonly bodyHash: string | null;
  readonly proofHash: string | null;
  readonly verified: boolean;
  readonly settlementStarted: boolean;
  readonly confirmed: boolean;
  readonly point: Point | null;
  readonly status: Operation['status'];
  readonly delivery: Operation['delivery'];
  readonly deliveredOnce: boolean;
  readonly resourceHash: string | null;
  readonly resource: ResourceBlob | null;
  readonly firstConfirmedAtMs: string | null;
  readonly updatedAtMs: string;
};

export type StoredOwnerChallenge = {
  readonly nonce: string;
  readonly origin: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly ownerKeyHash: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
  readonly consumedAtMs: string | null;
};

function openHardenedSqlite(dbPath: string): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    const dir = dirname(dbPath);
    const dirStat = lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      fail('UNKNOWN', 'Database directory must be a real directory');
    }
    if (process.platform !== 'win32') {
      if ((dirStat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && dirStat.uid !== process.getuid())) {
        fail('UNKNOWN', 'Database directory permissions are too open');
      }
    }
    try {
      closeSync(openSync(dbPath, 'ax', 0o600));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw err;
      }
    }
    const fileStat = lstatSync(dbPath);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      fail('UNKNOWN', 'Database path must be a regular file');
    }
    if (process.platform !== 'win32') {
      if ((fileStat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && fileStat.uid !== process.getuid())) {
        fail('UNKNOWN', 'Database file permissions are too open');
      }
    }
    db = new DatabaseSync(dbPath);
    db.exec(
      'PRAGMA busy_timeout=100; PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON'
    );
    return db;
  } catch (err) {
    try {
      db?.close();
    } catch {
      // Ignore cleanup close error.
    }
    if (err instanceof Error && err.name === 'CommerceError') {
      throw err;
    }
    fail('UNKNOWN', 'Commerce SQLite store unavailable', null, true);
  }
}

export function validateResourceBlob(blob: ResourceBlob, expectedHash?: string): { blob: ResourceBlob; hash: string } {
  if (blob.mediaType !== 'application/json') {
    fail('INVALID', 'Only application/json resource payloads are supported');
  }
  let rawBytes: Buffer;
  try {
    rawBytes = Buffer.from(blob.bodyBase64, 'base64');
  } catch {
    fail('INVALID', 'Invalid resource base64');
  }
  if (rawBytes.length === 0 || rawBytes.length > 65536 || rawBytes.toString('base64') !== blob.bodyBase64) {
    fail('INVALID', 'Resource payload empty, oversized, or non-canonical base64');
  }
  let utf8: string;
  try {
    utf8 = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
  } catch {
    fail('INVALID', 'Resource payload must be valid UTF-8');
  }
  parseJsonStrict(utf8, 65536, 32);
  const hash = sha256Hex(rawBytes);
  if (expectedHash !== undefined && hash !== expectedHash) {
    fail('INVALID', 'Resource SHA-256 digest mismatch');
  }
  return {
    blob: Object.freeze({ mediaType: blob.mediaType, bodyBase64: blob.bodyBase64 }),
    hash,
  };
}

export type QuoteStore = {
  getById(scope: Scope, quoteId: string): StoredQuote | undefined;
  getByVaultQuote(org: string, network: string, account: string, quoteId: string): StoredQuote | undefined;
  getByIntent(scope: Scope, intentKey: string): StoredQuote | undefined;
  issue(entry: {
    scope: Scope;
    intentKey: string;
    rail: CommerceRail;
    method: string;
    url: string;
    digest: string;
    terms: Terms;
    op: string | null;
    createdAtMs: bigint;
  }): StoredQuote;
  attachOperation(scope: Scope, quoteId: string, opId: string): void;
  putReceipt(scope: Scope, receipt: Receipt, quoteId: string): void;
  getReceiptByOp(scope: Scope, opId: string): Receipt | undefined;
  getReceiptByQuote(scope: Scope, quoteId: string): Receipt | undefined;
  listReceiptsByVault(org: string, network: string, account: string, limit?: number): readonly Receipt[];
  close(): void;
};

export function openQuoteStore(dbPath: string): QuoteStore {
  const db = openHardenedSqlite(dbPath);
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS quote (
        org TEXT NOT NULL,
        network TEXT NOT NULL,
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        principal TEXT NOT NULL,
        intent_key TEXT NOT NULL,
        rail TEXT NOT NULL,
        method TEXT NOT NULL,
        url TEXT NOT NULL,
        digest TEXT NOT NULL,
        terms TEXT NOT NULL,
        expiry INTEGER NOT NULL,
        op TEXT,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (org, network, account, id),
        UNIQUE (org, network, account, principal, intent_key)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS quote_immutable_fields
      BEFORE UPDATE OF org, network, account, id, principal, intent_key, rail, method, url, digest, terms, expiry, created_at_ms ON quote
      BEGIN
        SELECT RAISE(ABORT, 'Immutable quote terms');
      END;
      CREATE TABLE IF NOT EXISTS receipt (
        org TEXT NOT NULL,
        network TEXT NOT NULL,
        account TEXT NOT NULL,
        op TEXT NOT NULL,
        quote_id TEXT NOT NULL,
        tx TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (org, network, account, op),
        UNIQUE (org, network, account, quote_id),
        UNIQUE (org, network, account, tx)
      ) STRICT;
      COMMIT;
      PRAGMA wal_checkpoint(TRUNCATE);`);
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors during open.
    }
    try {
      db.close();
    } catch {
      // Ignore close errors.
    }
    fail('UNKNOWN', 'Failed to initialize quote store schema', null, true);
  }

  let closed = false;
  const tx = <T>(work: () => T): T => {
    if (closed) fail('UNKNOWN', 'Quote store is closed');
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = work();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    }
  };

  const toQuote = (row: Record<string, unknown> | undefined): StoredQuote | undefined => {
    if (!row) return undefined;
    return {
      org: String(row.org),
      network: String(row.network),
      account: String(row.account),
      id: String(row.id),
      principal: String(row.principal),
      intentKey: String(row.intent_key),
      rail: String(row.rail) as CommerceRail,
      method: String(row.method),
      url: String(row.url),
      digest: String(row.digest),
      terms: parseJsonStrict(String(row.terms)) as Terms,
      expiryMs: String(row.expiry),
      op: row.op === null ? null : String(row.op),
      createdAtMs: String(row.created_at_ms),
    };
  };

  return {
    getById(s, quoteId) {
      const checked = assertScope(s);
      assertUuid4(quoteId, 'quoteId');
      return toQuote(
        db
          .prepare('SELECT * FROM quote WHERE org=? AND network=? AND account=? AND id=?')
          .get(checked.org, checked.network, checked.account, quoteId) as Record<string, unknown> | undefined
      );
    },
    getByVaultQuote(org, network, account, quoteId) {
      assertUuid4(org, 'org');
      assertHex64(network, 'network');
      assertHex56(account, 'account');
      assertUuid4(quoteId, 'quoteId');
      return toQuote(
        db
          .prepare('SELECT * FROM quote WHERE org=? AND network=? AND account=? AND id=?')
          .get(org, network, account, quoteId) as Record<string, unknown> | undefined
      );
    },
    getByIntent(s, intentKey) {
      const checked = assertScope(s);
      assertUuid4(intentKey, 'intentKey');
      return toQuote(
        db
          .prepare('SELECT * FROM quote WHERE org=? AND network=? AND account=? AND principal=? AND intent_key=?')
          .get(checked.org, checked.network, checked.account, checked.principal, intentKey) as
          | Record<string, unknown>
          | undefined
      );
    },
    issue(entry) {
      const checked = assertScope(entry.scope);
      assertUuid4(entry.intentKey, 'intentKey');
      assertUuid4(entry.terms.quoteId, 'quoteId');
      assertHex64(entry.digest, 'quote.digest');
      const expiryNum = Number(assertPositiveAmount(entry.terms.expiresAtMs, 'terms.expiresAtMs'));
      return tx(() => {
        const existing = toQuote(
          db
            .prepare('SELECT * FROM quote WHERE org=? AND network=? AND account=? AND principal=? AND intent_key=?')
            .get(checked.org, checked.network, checked.account, checked.principal, entry.intentKey) as
            | Record<string, unknown>
            | undefined
        );
        if (existing) {
          if (existing.url !== entry.url || existing.rail !== entry.rail) {
            fail('CONFLICT', 'Intent key already bound to different quote parameters');
          }
          return existing;
        }
        db.prepare(
          'INSERT INTO quote(org,network,account,id,principal,intent_key,rail,method,url,digest,terms,expiry,op,created_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
        ).run(
          checked.org,
          checked.network,
          checked.account,
          entry.terms.quoteId,
          checked.principal,
          entry.intentKey,
          entry.rail,
          entry.method,
          entry.url,
          entry.digest,
          JSON.stringify(entry.terms),
          expiryNum,
          entry.op,
          Number(entry.createdAtMs)
        );
        return toQuote(
          db
            .prepare('SELECT * FROM quote WHERE org=? AND network=? AND account=? AND id=?')
            .get(checked.org, checked.network, checked.account, entry.terms.quoteId) as Record<string, unknown>
        )!;
      });
    },
    attachOperation(s, quoteId, opId) {
      const checked = assertScope(s);
      assertUuid4(quoteId, 'quoteId');
      assertUuid4(opId, 'opId');
      tx(() => {
        const res = db
          .prepare('UPDATE quote SET op=? WHERE org=? AND network=? AND account=? AND id=? AND (op IS NULL OR op=?)')
          .run(opId, checked.org, checked.network, checked.account, quoteId, opId);
        if (res.changes === 0) {
          fail('CONFLICT', 'Quote absent or already bound to another operation');
        }
      });
    },
    putReceipt(s, r, quoteId) {
      const checked = assertScope(s);
      assertUuid4(quoteId, 'quoteId');
      assertUuid4(r.op, 'receipt.op');
      assertHex64(r.tx, 'receipt.tx');
      tx(() => {
        db.prepare(
          `INSERT INTO receipt(org,network,account,op,quote_id,tx,data) VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(org,network,account,op) DO UPDATE SET data=excluded.data WHERE receipt.tx=excluded.tx AND receipt.quote_id=excluded.quote_id`
        ).run(checked.org, checked.network, checked.account, r.op, quoteId, r.tx, JSON.stringify(r));
      });
    },
    getReceiptByOp(s, opId) {
      const checked = assertScope(s);
      assertUuid4(opId, 'opId');
      const row = db
        .prepare('SELECT data FROM receipt WHERE org=? AND network=? AND account=? AND op=?')
        .get(checked.org, checked.network, checked.account, opId) as { data?: string } | undefined;
      return row?.data ? (parseJsonStrict(row.data) as Receipt) : undefined;
    },
    getReceiptByQuote(s, quoteId) {
      const checked = assertScope(s);
      assertUuid4(quoteId, 'quoteId');
      const row = db
        .prepare('SELECT data FROM receipt WHERE org=? AND network=? AND account=? AND quote_id=?')
        .get(checked.org, checked.network, checked.account, quoteId) as { data?: string } | undefined;
      return row?.data ? (parseJsonStrict(row.data) as Receipt) : undefined;
    },
    listReceiptsByVault(org, network, account, limit = 100) {
      assertUuid4(org, 'org');
      assertHex64(network, 'network');
      assertHex56(account, 'account');
      const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
      const rows = db
        .prepare('SELECT data FROM receipt WHERE org=? AND network=? AND account=? ORDER BY rowid DESC LIMIT ?')
        .all(org, network, account, bounded) as Array<{ data: string }>;
      return rows.map((row) => parseJsonStrict(row.data) as Receipt);
    },
    close() {
      if (!closed) {
        closed = true;
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {
          // Ignore checkpoint errors during shutdown.
        }
        db.close();
      }
    },
  };
}

export type MerchantOrderStore = {
  getOrder(quoteId: string): StoredOrder | undefined;
  getOrderByOpId(opId: string): StoredOrder | undefined;
  getOrderByReceiptId(receiptId: string): StoredOrder | undefined;
  getOrderByIntent(scope: Scope, intentKey: string): StoredOrder | undefined;
  listOrdersByVault(org: string, network: string, account: string, limit?: number): readonly StoredOrder[];
  issueOrder(entry: {
    scope: Scope;
    id: string;
    intent: string;
    digest: string;
    rail: CommerceRail;
    profile: CommerceProfile;
    method: string;
    url: string;
    terms: Terms;
    opId: string;
    receiptId: string;
    merchantHash: string;
    asset: V2Asset;
    q: string;
    resource: ResourceBlob | null;
    nowMs: bigint;
  }): StoredOrder;
  claimTransaction(input: {
    id: string;
    tx: string;
    inputRef: string;
    bodyHash: string;
    proofHash: string;
    fee: string;
    networkFee: string;
    collateralAtRisk: string;
    collateralLoss: string;
    nowMs: bigint;
  }): StoredOrder;
  markVerified(id: string, nowMs: bigint): StoredOrder;
  startSettlement(id: string, nowMs: bigint): StoredOrder;
  applyReconciliation(input: {
    id: string;
    status: Operation['status'];
    confirmed: boolean;
    point: Point | null;
    delivery: Operation['delivery'];
    deliveredNow: boolean;
    collateralLoss?: string;
    nowMs: bigint;
  }): StoredOrder;
  issueChallenge(challenge: {
    nonce: string;
    origin: string;
    network: string;
    org: string;
    account: string;
    ownerKeyHash: string;
    issuedAtMs: bigint;
    expiresAtMs: bigint;
  }): StoredOwnerChallenge;
  consumeChallenge(input: {
    nonce: string;
    origin: string;
    network: string;
    org: string;
    account: string;
    nowMs: bigint;
  }): StoredOwnerChallenge;
  close(): void;
};

export function openMerchantStore(dbPath: string): MerchantOrderStore {
  const db = openHardenedSqlite(dbPath);
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS orders (
        org TEXT NOT NULL,
        network TEXT NOT NULL,
        account TEXT NOT NULL,
        id TEXT NOT NULL UNIQUE,
        intent TEXT NOT NULL,
        digest TEXT NOT NULL,
        rail TEXT NOT NULL,
        profile TEXT NOT NULL,
        method TEXT NOT NULL,
        url TEXT NOT NULL,
        terms_json TEXT NOT NULL,
        expiry_ms TEXT NOT NULL,
        op_id TEXT NOT NULL,
        receipt_id TEXT NOT NULL,
        merchant_hash TEXT NOT NULL,
        asset_json TEXT NOT NULL,
        q TEXT NOT NULL,
        fee TEXT NOT NULL DEFAULT '0',
        network_fee TEXT NOT NULL DEFAULT '0',
        collateral_at_risk TEXT NOT NULL DEFAULT '0',
        collateral_loss TEXT NOT NULL DEFAULT '0',
        tx TEXT,
        input_ref TEXT,
        body_hash TEXT,
        proof_hash TEXT,
        verified INTEGER NOT NULL DEFAULT 0,
        settlement_started INTEGER NOT NULL DEFAULT 0,
        confirmed INTEGER NOT NULL DEFAULT 0,
        point_json TEXT,
        status TEXT NOT NULL DEFAULT 'requested',
        delivery TEXT NOT NULL DEFAULT 'none',
        delivered_once INTEGER NOT NULL DEFAULT 0,
        resource_hash TEXT,
        resource_media_type TEXT,
        resource_body_base64 TEXT,
        first_confirmed_at_ms INTEGER,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (org, network, account, id),
        UNIQUE (org, network, account, intent)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS orders_unique_tx
        ON orders(org, network, account, tx) WHERE tx IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS orders_unique_proof_hash
        ON orders(org, network, account, proof_hash) WHERE proof_hash IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS immutable_order_terms
      BEFORE UPDATE OF org, network, account, id, intent, digest, rail, profile, method, url, terms_json, expiry_ms, op_id, receipt_id, merchant_hash, asset_json, q ON orders
      BEGIN
        SELECT RAISE(ABORT, 'Immutable merchant order terms');
      END;
      CREATE TRIGGER IF NOT EXISTS immutable_delivered_bytes
      BEFORE UPDATE ON orders
      WHEN OLD.delivered_once = 1 AND (
        NEW.delivered_once < 1 OR
        NEW.resource_hash IS NOT OLD.resource_hash OR
        NEW.resource_media_type IS NOT OLD.resource_media_type OR
        NEW.resource_body_base64 IS NOT OLD.resource_body_base64
      )
      BEGIN
        SELECT RAISE(ABORT, 'Delivered resource bytes and history are immutable');
      END;
      CREATE TABLE IF NOT EXISTS owner_challenges (
        nonce TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        network TEXT NOT NULL,
        org TEXT NOT NULL,
        account TEXT NOT NULL,
        owner_key_hash TEXT NOT NULL,
        issued_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        consumed_at_ms INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS orders_op_id
        ON orders(op_id);
      CREATE INDEX IF NOT EXISTS orders_receipt_id
        ON orders(receipt_id);
      CREATE INDEX IF NOT EXISTS orders_vault_updated
        ON orders(org, network, account, updated_at_ms DESC);
      COMMIT;
      PRAGMA wal_checkpoint(TRUNCATE);`);
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure.
    }
    try {
      db.close();
    } catch {
      // Ignore close failure.
    }
    fail('UNKNOWN', 'Failed to initialize merchant store schema', null, true);
  }

  let closed = false;
  const tx = <T>(work: () => T): T => {
    if (closed) fail('UNKNOWN', 'Merchant store is closed');
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = work();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    }
  };

  const toOrder = (row: Record<string, unknown> | undefined): StoredOrder | undefined => {
    if (!row) return undefined;
    const resource =
      row.resource_media_type !== null && row.resource_body_base64 !== null
        ? {
            mediaType: String(row.resource_media_type),
            bodyBase64: String(row.resource_body_base64),
          }
        : null;
    if (resource && row.resource_hash !== null) {
      validateResourceBlob(resource, String(row.resource_hash));
    }
    return {
      org: String(row.org),
      network: String(row.network),
      account: String(row.account),
      id: String(row.id),
      intent: String(row.intent),
      digest: String(row.digest),
      rail: String(row.rail) as CommerceRail,
      profile: String(row.profile) as CommerceProfile,
      method: String(row.method),
      url: String(row.url),
      terms: parseJsonStrict(String(row.terms_json)) as Terms,
      expiryMs: String(row.expiry_ms),
      opId: String(row.op_id),
      receiptId: String(row.receipt_id),
      merchantHash: String(row.merchant_hash),
      asset: parseJsonStrict(String(row.asset_json)) as V2Asset,
      q: String(row.q),
      fee: String(row.fee),
      networkFee: String(row.network_fee),
      collateralAtRisk: String(row.collateral_at_risk),
      collateralLoss: String(row.collateral_loss),
      tx: row.tx === null ? null : String(row.tx),
      inputRef: row.input_ref === null ? null : String(row.input_ref),
      bodyHash: row.body_hash === null ? null : String(row.body_hash),
      proofHash: row.proof_hash === null ? null : String(row.proof_hash),
      verified: row.verified === 1,
      settlementStarted: row.settlement_started === 1,
      confirmed: row.confirmed === 1,
      point: row.point_json === null ? null : (parseJsonStrict(String(row.point_json)) as Point),
      status: String(row.status) as Operation['status'],
      delivery: String(row.delivery) as Operation['delivery'],
      deliveredOnce: row.delivered_once === 1,
      resourceHash: row.resource_hash === null ? null : String(row.resource_hash),
      resource,
      firstConfirmedAtMs: row.first_confirmed_at_ms === null ? null : String(row.first_confirmed_at_ms),
      updatedAtMs: String(row.updated_at_ms),
    };
  };

  const requireOrder = (id: string): StoredOrder => {
    assertUuid4(id, 'quoteId');
    const order = toOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(id) as Record<string, unknown> | undefined);
    if (!order) fail('ABSENT', 'Unknown merchant order');
    return order;
  };

  return {
    getOrder(quoteId) {
      assertUuid4(quoteId, 'quoteId');
      return toOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(quoteId) as Record<string, unknown> | undefined);
    },
    getOrderByOpId(opId) {
      assertUuid4(opId, 'opId');
      return toOrder(db.prepare('SELECT * FROM orders WHERE op_id=?').get(opId) as Record<string, unknown> | undefined);
    },
    getOrderByReceiptId(receiptId) {
      assertUuid4(receiptId, 'receiptId');
      return toOrder(db.prepare('SELECT * FROM orders WHERE receipt_id=?').get(receiptId) as Record<string, unknown> | undefined);
    },
    getOrderByIntent(s, intentKey) {
      const checked = assertScope(s);
      assertUuid4(intentKey, 'intentKey');
      return toOrder(
        db
          .prepare('SELECT * FROM orders WHERE org=? AND network=? AND account=? AND intent=?')
          .get(checked.org, checked.network, checked.account, intentKey) as Record<string, unknown> | undefined
      );
    },
    listOrdersByVault(org, network, account, limit = 100) {
      assertUuid4(org, 'org');
      assertHex64(network, 'network');
      assertHex56(account, 'account');
      const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
      const rows = db
        .prepare('SELECT * FROM orders WHERE org=? AND network=? AND account=? ORDER BY updated_at_ms DESC, id DESC LIMIT ?')
        .all(org, network, account, bounded) as Array<Record<string, unknown>>;
      return rows.map((row) => toOrder(row)!);
    },
    issueOrder(entry) {
      const checked = assertScope(entry.scope);
      assertUuid4(entry.id, 'order.id');
      assertUuid4(entry.intent, 'order.intent');
      assertHex64(entry.digest, 'order.digest');
      assertUuid4(entry.opId, 'order.opId');
      assertUuid4(entry.receiptId, 'order.receiptId');
      assertHex64(entry.merchantHash, 'order.merchantHash');
      assertPositiveAmount(entry.q, 'order.q');
      const checkedResource = entry.resource ? validateResourceBlob(entry.resource) : null;
      return tx(() => {
        const prior = toOrder(
          db
            .prepare('SELECT * FROM orders WHERE org=? AND network=? AND account=? AND intent=?')
            .get(checked.org, checked.network, checked.account, entry.intent) as Record<string, unknown> | undefined
        );
        if (prior) {
          if (prior.url !== entry.url || prior.profile !== entry.profile || prior.q !== entry.q) {
            fail('CONFLICT', 'Intent key already bound to different order parameters');
          }
          return prior;
        }
        db.prepare(
          `INSERT INTO orders(
             org,network,account,id,intent,digest,rail,profile,method,url,terms_json,expiry_ms,
             op_id,receipt_id,merchant_hash,asset_json,q,resource_hash,resource_media_type,
             resource_body_base64,updated_at_ms
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(
          checked.org,
          checked.network,
          checked.account,
          entry.id,
          entry.intent,
          entry.digest,
          entry.rail,
          entry.profile,
          entry.method,
          entry.url,
          JSON.stringify(entry.terms),
          entry.terms.expiresAtMs,
          entry.opId,
          entry.receiptId,
          entry.merchantHash,
          JSON.stringify(entry.asset),
          entry.q,
          checkedResource?.hash ?? null,
          checkedResource?.blob.mediaType ?? null,
          checkedResource?.blob.bodyBase64 ?? null,
          Number(entry.nowMs)
        );
        return requireOrder(entry.id);
      });
    },
    claimTransaction(input) {
      assertUuid4(input.id, 'order.id');
      assertHex64(input.tx, 'order.tx');
      assertOutRef(input.inputRef, 'order.inputRef');
      assertHex64(input.bodyHash, 'order.bodyHash');
      assertHex64(input.proofHash, 'order.proofHash');
      assertAmount(input.fee, 'order.fee');
      assertAmount(input.networkFee, 'order.networkFee');
      assertAmount(input.collateralAtRisk, 'order.collateralAtRisk');
      assertAmount(input.collateralLoss, 'order.collateralLoss');
      return tx(() => {
        const order = requireOrder(input.id);
        if (order.tx !== null) {
          if (
            order.tx === input.tx &&
            order.inputRef === input.inputRef &&
            order.bodyHash === input.bodyHash &&
            order.proofHash === input.proofHash
          ) {
            return order;
          }
          fail('CONFLICT', 'Order already claimed with a different transaction or proof', order.opId);
        }
        const collision = db
          .prepare('SELECT id FROM orders WHERE network=? AND (tx=? OR proof_hash=?) AND id!=?')
          .get(order.network, input.tx, input.proofHash, order.id) as { id?: string } | undefined;
        if (collision) {
          fail('CONFLICT', 'Transaction or proof already used by another order in this vault', order.opId);
        }
        db.prepare(
          `UPDATE orders
           SET tx=?, input_ref=?, body_hash=?, proof_hash=?, fee=?, network_fee=?, collateral_at_risk=?, collateral_loss=?,
               status=CASE WHEN status='requested' THEN 'signed' ELSE status END, updated_at_ms=?
           WHERE id=?`
        ).run(
          input.tx,
          input.inputRef,
          input.bodyHash,
          input.proofHash,
          input.fee,
          input.networkFee,
          input.collateralAtRisk,
          input.collateralLoss,
          Number(input.nowMs),
          input.id
        );
        return requireOrder(input.id);
      });
    },
    markVerified(id, nowMs) {
      return tx(() => {
        const order = requireOrder(id);
        if (!order.tx) {
          fail('INVALID', 'Cannot verify order without claimed transaction', order.opId);
        }
        db.prepare(
          `UPDATE orders
           SET verified=1, status=CASE WHEN settlement_started=0 THEN 'validated' ELSE status END, updated_at_ms=?
           WHERE id=?`
        ).run(Number(nowMs), id);
        return requireOrder(id);
      });
    },
    startSettlement(id, nowMs) {
      return tx(() => {
        const order = requireOrder(id);
        if (!order.tx) {
          fail('INVALID', 'Cannot start settlement without claimed transaction', order.opId);
        }
        if (order.rail === 'x402' && !order.verified) {
          fail('POLICY', 'Cannot start x402 settlement without valid facilitator verification', order.opId);
        }
        db.prepare(
          `UPDATE orders
           SET settlement_started=1,
               status=CASE WHEN confirmed=1 THEN status ELSE 'submitted' END,
               delivery=CASE WHEN delivered_once=1 THEN delivery ELSE 'waiting' END,
               updated_at_ms=?
           WHERE id=?`
        ).run(Number(nowMs), id);
        return requireOrder(id);
      });
    },
    applyReconciliation(input) {
      return tx(() => {
        const order = requireOrder(input.id);
        if (input.confirmed && (!input.point || (order.rail === 'x402' && !order.verified))) {
          fail('POLICY', 'Cannot confirm order without chain point and verification', order.opId);
        }
        const nextDeliveredOnce = order.deliveredOnce || input.deliveredNow ? 1 : 0;
        const pointJson = input.confirmed && input.point ? JSON.stringify(input.point) : null;
        const nextCollateral = input.collateralLoss !== undefined ? assertAmount(input.collateralLoss) : order.collateralLoss;
        db.prepare(
          `UPDATE orders
           SET status=?,
               confirmed=?,
               point_json=?,
               delivery=?,
               delivered_once=?,
               collateral_loss=?,
               first_confirmed_at_ms=COALESCE(first_confirmed_at_ms, ?),
               updated_at_ms=?
           WHERE id=?`
        ).run(
          input.status,
          input.confirmed ? 1 : 0,
          pointJson,
          input.delivery,
          nextDeliveredOnce,
          nextCollateral,
          input.confirmed ? Number(input.nowMs) : null,
          Number(input.nowMs),
          input.id
        );
        return requireOrder(input.id);
      });
    },
    issueChallenge(challenge) {
      assertHex64(challenge.nonce, 'challenge.nonce');
      assertOrigin(challenge.origin, true);
      assertHex64(challenge.network, 'challenge.network');
      assertUuid4(challenge.org, 'challenge.org');
      assertHex56(challenge.account, 'challenge.account');
      assertHex56(challenge.ownerKeyHash, 'challenge.ownerKeyHash');
      if (challenge.expiresAtMs <= challenge.issuedAtMs) {
        fail('INVALID', 'Challenge expiry must be in the future');
      }
      return tx(() => {
        db.prepare(
          `INSERT INTO owner_challenges(nonce,origin,network,org,account,owner_key_hash,issued_at_ms,expires_at_ms)
           VALUES(?,?,?,?,?,?,?,?)`
        ).run(
          challenge.nonce,
          challenge.origin,
          challenge.network,
          challenge.org,
          challenge.account,
          challenge.ownerKeyHash,
          Number(challenge.issuedAtMs),
          Number(challenge.expiresAtMs)
        );
        const row = db.prepare('SELECT * FROM owner_challenges WHERE nonce=?').get(challenge.nonce) as Record<
          string,
          unknown
        >;
        return {
          nonce: String(row.nonce),
          origin: String(row.origin),
          network: String(row.network),
          org: String(row.org),
          account: String(row.account),
          ownerKeyHash: String(row.owner_key_hash),
          issuedAtMs: String(row.issued_at_ms),
          expiresAtMs: String(row.expires_at_ms),
          consumedAtMs: null,
        };
      });
    },
    consumeChallenge(input) {
      assertHex64(input.nonce, 'challenge.nonce');
      assertOrigin(input.origin, true);
      assertHex64(input.network, 'challenge.network');
      assertUuid4(input.org, 'challenge.org');
      assertHex56(input.account, 'challenge.account');
      return tx(() => {
        const row = db.prepare('SELECT * FROM owner_challenges WHERE nonce=?').get(input.nonce) as
          | Record<string, unknown>
          | undefined;
        if (!row) {
          fail('AUTH', 'Unknown owner receipt challenge nonce');
        }
        if (row.consumed_at_ms !== null) {
          fail('AUTH', 'Owner receipt challenge nonce already consumed');
        }
        if (
          String(row.origin) !== input.origin ||
          String(row.network) !== input.network ||
          String(row.org) !== input.org ||
          String(row.account) !== input.account
        ) {
          fail('SCOPE', 'Owner receipt challenge binding mismatch');
        }
        if (input.nowMs >= BigInt(Number(row.expires_at_ms))) {
          fail('AUTH', 'Owner receipt challenge has expired');
        }
        const res = db
          .prepare('UPDATE owner_challenges SET consumed_at_ms=? WHERE nonce=? AND consumed_at_ms IS NULL')
          .run(Number(input.nowMs), input.nonce);
        if (res.changes !== 1) {
          fail('AUTH', 'Owner receipt challenge consumption race');
        }
        return {
          nonce: String(row.nonce),
          origin: String(row.origin),
          network: String(row.network),
          org: String(row.org),
          account: String(row.account),
          ownerKeyHash: String(row.owner_key_hash),
          issuedAtMs: String(row.issued_at_ms),
          expiresAtMs: String(row.expires_at_ms),
          consumedAtMs: String(input.nowMs),
        };
      });
    },
    close() {
      if (!closed) {
        closed = true;
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {
          // Ignore checkpoint errors during close.
        }
        db.close();
      }
    },
  };
}

export type FacilitatorClaimStatus = 'claimed' | 'submitted' | 'confirmed' | 'rejected' | 'failed';

export type StoredFacilitatorClaim = {
  readonly network: string;
  readonly txHash: string;
  readonly txSha256: string;
  readonly reqDigest: string;
  readonly payer: string;
  readonly payTo: string;
  readonly asset: string;
  readonly amount: string;
  readonly status: FacilitatorClaimStatus;
  readonly errorReason: string | null;
  readonly createdAtMs: string;
  readonly updatedAtMs: string;
};

export type FacilitatorStore = {
  getClaim(network: string, txHash: string): StoredFacilitatorClaim | undefined;
  claimForSettlement(entry: {
    network: string;
    txHash: string;
    txSha256: string;
    reqDigest: string;
    payer: string;
    payTo: string;
    asset: string;
    amount: string;
    nowMs: bigint;
  }): { readonly kind: 'acquired' | 'already-settled'; readonly claim: StoredFacilitatorClaim };
  markOutcome(input: {
    network: string;
    txHash: string;
    status: Exclude<FacilitatorClaimStatus, 'claimed'>;
    errorReason?: string | null;
    nowMs: bigint;
  }): StoredFacilitatorClaim;
  releaseClaim(network: string, txHash: string): void;
  close(): void;
};

export function openFacilitatorStore(dbPath: string): FacilitatorStore {
  const db = openHardenedSqlite(dbPath);
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS facilitator_claims (
        network TEXT NOT NULL,
        tx_hash TEXT NOT NULL,
        tx_sha256 TEXT NOT NULL,
        req_digest TEXT NOT NULL,
        payer TEXT NOT NULL,
        pay_to TEXT NOT NULL,
        asset TEXT NOT NULL,
        amount TEXT NOT NULL,
        status TEXT NOT NULL,
        error_reason TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (network, tx_hash)
      ) STRICT;
      COMMIT;
      PRAGMA wal_checkpoint(TRUNCATE);`);
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure.
    }
    try {
      db.close();
    } catch {
      // Ignore close failure.
    }
    fail('UNKNOWN', 'Failed to initialize facilitator store schema', null, true);
  }

  let closed = false;
  const tx = <T>(work: () => T): T => {
    if (closed) fail('UNKNOWN', 'Facilitator store is closed');
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = work();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    }
  };

  const toClaim = (row: Record<string, unknown> | undefined): StoredFacilitatorClaim | undefined => {
    if (!row) return undefined;
    return {
      network: String(row.network),
      txHash: String(row.tx_hash),
      txSha256: String(row.tx_sha256),
      reqDigest: String(row.req_digest),
      payer: String(row.payer),
      payTo: String(row.pay_to),
      asset: String(row.asset),
      amount: String(row.amount),
      status: String(row.status) as FacilitatorClaimStatus,
      errorReason: row.error_reason === null ? null : String(row.error_reason),
      createdAtMs: String(row.created_at_ms),
      updatedAtMs: String(row.updated_at_ms),
    };
  };

  return {
    getClaim(network, txHash) {
      assertHex64(txHash, 'txHash');
      return toClaim(
        db.prepare('SELECT * FROM facilitator_claims WHERE network=? AND tx_hash=?').get(network, txHash) as
          | Record<string, unknown>
          | undefined
      );
    },
    claimForSettlement(entry) {
      assertHex64(entry.txHash, 'txHash');
      assertHex64(entry.txSha256, 'txSha256');
      assertHex64(entry.reqDigest, 'reqDigest');
      assertPositiveAmount(entry.amount, 'amount');
      return tx(() => {
        const existing = toClaim(
          db
            .prepare('SELECT * FROM facilitator_claims WHERE network=? AND tx_hash=?')
            .get(entry.network, entry.txHash) as Record<string, unknown> | undefined
        );
        if (existing) {
          if (existing.reqDigest !== entry.reqDigest || existing.txSha256 !== entry.txSha256) {
            fail('CONFLICT', 'Transaction already bound to a different x402 settlement request');
          }
          if (existing.status === 'claimed') {
            fail('CONFLICT', 'Settlement already in progress for this transaction');
          }
          if (existing.status === 'submitted' || existing.status === 'confirmed') {
            return { kind: 'already-settled', claim: existing };
          }
          fail('CONFLICT', 'Transaction settlement previously rejected or failed');
        }
        db.prepare(
          `INSERT INTO facilitator_claims(network,tx_hash,tx_sha256,req_digest,payer,pay_to,asset,amount,status,error_reason,created_at_ms,updated_at_ms)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(
          entry.network,
          entry.txHash,
          entry.txSha256,
          entry.reqDigest,
          entry.payer,
          entry.payTo,
          entry.asset,
          entry.amount,
          'claimed',
          null,
          Number(entry.nowMs),
          Number(entry.nowMs)
        );
        const created = toClaim(
          db
            .prepare('SELECT * FROM facilitator_claims WHERE network=? AND tx_hash=?')
            .get(entry.network, entry.txHash) as Record<string, unknown> | undefined
        )!;
        return { kind: 'acquired', claim: created };
      });
    },
    markOutcome(input) {
      assertHex64(input.txHash, 'txHash');
      return tx(() => {
        const res = db
          .prepare('UPDATE facilitator_claims SET status=?, error_reason=?, updated_at_ms=? WHERE network=? AND tx_hash=?')
          .run(input.status, input.errorReason ?? null, Number(input.nowMs), input.network, input.txHash);
        if (res.changes !== 1) {
          fail('ABSENT', 'Unknown facilitator settlement claim');
        }
        return toClaim(
          db
            .prepare('SELECT * FROM facilitator_claims WHERE network=? AND tx_hash=?')
            .get(input.network, input.txHash) as Record<string, unknown> | undefined
        )!;
      });
    },
    releaseClaim(network, txHash) {
      assertHex64(txHash, 'txHash');
      tx(() => {
        db.prepare("DELETE FROM facilitator_claims WHERE network=? AND tx_hash=? AND status='claimed'").run(
          network,
          txHash
        );
      });
    },
    close() {
      if (!closed) {
        closed = true;
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {
          // Ignore checkpoint errors during close.
        }
        db.close();
      }
    },
  };
}
