import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { OrgError } from './errors.ts';
import {
  DEFAULT_MIGRATIONS_DIR,
  TENANT_SCOPED_TABLES,
  assertPgParameterizedSql,
  loadMigrations,
  validatePgMigrations,
} from './migrations.ts';
import type { DbAdapter, DbRow, DbSession, MigrationFile, TenantScope } from './migrations.ts';

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\r\n]*/g, '');
}

function translatePgInitToSqlite(sql: string): string {
  let out = stripSqlComments(sql);
  // Translate regex checks: col::text ~ 'pattern' or (col->>'k') ~ 'pattern' or col ~ 'pattern'
  out = out.replace(/(\([a-z0-9_]+\s*->>\s*'[^']+'\)|[a-z0-9_]+(?:::[a-z]+)?)\s*~\s*'([^']+)'/gi, (_m, expr, pat) => {
    const cleanExpr = String(expr).replace(/::[a-z]+/gi, '');
    return `pg_regex('${pat.replace(/'/g, "''")}', ${cleanExpr}) = 1`;
  });
  // Translate jsonb helpers
  out = out.replace(/jsonb_typeof\(([^)]+)\)\s*=\s*'object'/gi, "json_valid($1) AND json_type($1) = 'object'");
  out = out.replace(/([a-z0-9_]+)\s*\?\s*'([^']+)'/gi, "json_type($1, '$.$2') IS NOT NULL");
  out = out.replace(/([a-z0-9_]+)\s*->>\s*'([^']+)'/gi, "json_extract($1, '$.$2')");
  out = out.replace(/char_length\(btrim\(([^)]+)\)\)/gi, 'length(trim($1))');
  // Translate PG types to SQLite STRICT types
  out = out.replace(/\bUUID\b/g, 'TEXT');
  out = out.replace(/\bBIGINT\b/g, 'INTEGER');
  out = out.replace(/\bJSONB\b/g, 'TEXT');
  out = out.replace(/\bBOOLEAN\b/g, 'INTEGER');
  out = out.replace(/\bDEFAULT\s+FALSE\b/gi, 'DEFAULT 0');
  out = out.replace(/\bDEFAULT\s+TRUE\b/gi, 'DEFAULT 1');
  out = out.replace(/\bWHERE\s+canonical\s*=\s*TRUE\b/gi, 'WHERE canonical = 1');
  // Append STRICT to CREATE TABLE blocks
  out = out.replace(/(CREATE\s+TABLE\s+[a-z_][a-z0-9_]*\s*\([\s\S]*?\))\s*;/gi, '$1 STRICT;');
  return out;
}

function buildSqliteRlsSql(rlsTables: readonly string[]): string {
  const parts: string[] = [
    `CREATE TABLE IF NOT EXISTS _rls_session (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      role TEXT NOT NULL,
      org_id TEXT,
      network TEXT,
      bypass INTEGER NOT NULL DEFAULT 0 CHECK (bypass IN (0, 1))
    ) STRICT;`,
    `INSERT OR IGNORE INTO _rls_session (id, role, org_id, network, bypass) VALUES (1, 'warppact_service', NULL, NULL, 0);`,
  ];

  for (const tbl of rlsTables) {
    parts.push(`
      DROP VIEW IF EXISTS rls_${tbl};
      CREATE VIEW rls_${tbl} AS
        SELECT * FROM ${tbl}
        WHERE (SELECT bypass FROM _rls_session WHERE id = 1) = 1
           OR (
             org_id = (SELECT org_id FROM _rls_session WHERE id = 1)
             AND network = (SELECT network FROM _rls_session WHERE id = 1)
           );

      DROP TRIGGER IF EXISTS ${tbl}_rls_insert_trg;
      CREATE TRIGGER ${tbl}_rls_insert_trg
        BEFORE INSERT ON ${tbl}
        FOR EACH ROW
        WHEN (SELECT bypass FROM _rls_session WHERE id = 1) = 0
         AND (
           (SELECT org_id FROM _rls_session WHERE id = 1) IS NULL
           OR (SELECT network FROM _rls_session WHERE id = 1) IS NULL
           OR NEW.org_id <> (SELECT org_id FROM _rls_session WHERE id = 1)
           OR NEW.network <> (SELECT network FROM _rls_session WHERE id = 1)
         )
        BEGIN
          SELECT RAISE(ABORT, 'RLS_TENANT_VIOLATION');
        END;

      DROP TRIGGER IF EXISTS ${tbl}_rls_update_trg;
      CREATE TRIGGER ${tbl}_rls_update_trg
        BEFORE UPDATE ON ${tbl}
        FOR EACH ROW
        WHEN (SELECT bypass FROM _rls_session WHERE id = 1) = 0
         AND (
           (SELECT org_id FROM _rls_session WHERE id = 1) IS NULL
           OR (SELECT network FROM _rls_session WHERE id = 1) IS NULL
           OR OLD.org_id <> (SELECT org_id FROM _rls_session WHERE id = 1)
           OR OLD.network <> (SELECT network FROM _rls_session WHERE id = 1)
           OR NEW.org_id <> (SELECT org_id FROM _rls_session WHERE id = 1)
           OR NEW.network <> (SELECT network FROM _rls_session WHERE id = 1)
         )
        BEGIN
          SELECT RAISE(ABORT, 'RLS_TENANT_VIOLATION');
        END;

      DROP TRIGGER IF EXISTS ${tbl}_rls_delete_trg;
      CREATE TRIGGER ${tbl}_rls_delete_trg
        BEFORE DELETE ON ${tbl}
        FOR EACH ROW
        WHEN (SELECT bypass FROM _rls_session WHERE id = 1) = 0
         AND (
           (SELECT org_id FROM _rls_session WHERE id = 1) IS NULL
           OR (SELECT network FROM _rls_session WHERE id = 1) IS NULL
           OR OLD.org_id <> (SELECT org_id FROM _rls_session WHERE id = 1)
           OR OLD.network <> (SELECT network FROM _rls_session WHERE id = 1)
         )
        BEGIN
          SELECT RAISE(ABORT, 'RLS_TENANT_VIOLATION');
        END;
    `);
  }
  if (rlsTables.includes('journal')) {
    parts.push(`
      DROP VIEW IF EXISTS rls_journal_with_slot;
      CREATE VIEW rls_journal_with_slot AS
        SELECT j.org_id, j.network, j.account, j.tx, j.output_index, j.asset, j.leg,
               j.block, b.slot, j.q, j.direction, j.category, j.canonical
        FROM rls_journal j
        JOIN block_map b
          ON b.network = j.network AND b.block = j.block;
    `);
  }
  return parts.join('\n');
}

function buildSqliteGuardsSql(): string {
  return `
    DROP TRIGGER IF EXISTS agent_status_transition_trg;
    CREATE TRIGGER agent_status_transition_trg
      BEFORE UPDATE ON agent
      FOR EACH ROW
      WHEN OLD.status <> NEW.status AND NOT (
        (OLD.status = 'registered' AND NEW.status IN ('provisioned', 'revoked', 'retired')) OR
        (OLD.status = 'provisioned' AND NEW.status IN ('active', 'suspended', 'revoked', 'retired')) OR
        (OLD.status = 'active' AND NEW.status IN ('suspended', 'revoked', 'retired')) OR
        (OLD.status = 'suspended' AND NEW.status IN ('active', 'revoked', 'retired')) OR
        (OLD.status = 'revoked' AND NEW.status = 'retired')
      )
      BEGIN
        SELECT RAISE(ABORT, 'ILLEGAL_AGENT_STATE_TRANSITION');
      END;

    DROP TRIGGER IF EXISTS credential_revocation_immutable_trg;
    CREATE TRIGGER credential_revocation_immutable_trg
      BEFORE UPDATE ON credential
      FOR EACH ROW
      WHEN OLD.revoked = 1 AND NEW.revoked = 0
      BEGIN
        SELECT RAISE(ABORT, 'REVOKED_CREDENTIAL_IMMUTABLE');
      END;

    DROP TRIGGER IF EXISTS vault_version_monotonic_trg;
    CREATE TRIGGER vault_version_monotonic_trg
      BEFORE UPDATE ON vault
      FOR EACH ROW
      WHEN NEW.version < OLD.version
      BEGIN
        SELECT RAISE(ABORT, 'VAULT_VERSION_REGRESSION');
      END;

    DROP TRIGGER IF EXISTS projection_version_monotonic_trg;
    CREATE TRIGGER projection_version_monotonic_trg
      BEFORE UPDATE ON projection
      FOR EACH ROW
      WHEN NEW.version <= OLD.version
      BEGIN
        SELECT RAISE(ABORT, 'PROJECTION_VERSION_REGRESSION');
      END;

    DROP TRIGGER IF EXISTS journal_immutable_update_trg;
    CREATE TRIGGER journal_immutable_update_trg
      BEFORE UPDATE ON journal
      FOR EACH ROW
      WHEN NEW.org_id <> OLD.org_id
        OR NEW.network <> OLD.network
        OR NEW.account <> OLD.account
        OR NEW.tx <> OLD.tx
        OR NEW.output_index <> OLD.output_index
        OR NEW.asset <> OLD.asset
        OR NEW.leg <> OLD.leg
        OR NEW.block <> OLD.block
        OR NEW.q <> OLD.q
        OR NEW.direction <> OLD.direction
        OR NEW.category <> OLD.category
        OR (OLD.canonical = 0 AND NEW.canonical = 1)
      BEGIN
        SELECT RAISE(ABORT, 'JOURNAL_IMMUTABLE');
      END;

    DROP TRIGGER IF EXISTS journal_no_delete_trg;
    CREATE TRIGGER journal_no_delete_trg
      BEFORE DELETE ON journal
      FOR EACH ROW
      BEGIN
        SELECT RAISE(ABORT, 'JOURNAL_APPEND_ONLY');
      END;

    DROP TRIGGER IF EXISTS job_replay_guard_trg;
    CREATE TRIGGER job_replay_guard_trg
      BEFORE UPDATE ON job
      FOR EACH ROW
      WHEN NEW.attempt < OLD.attempt
        OR (OLD.status IN ('completed', 'dead') AND NEW.status IN ('pending', 'running'))
      BEGIN
        SELECT RAISE(ABORT, 'JOB_REPLAY_DENIED');
      END;

    DROP TRIGGER IF EXISTS page_metadata_version_monotonic_trg;
    CREATE TRIGGER page_metadata_version_monotonic_trg
      BEFORE UPDATE ON page_metadata
      FOR EACH ROW
      WHEN NEW.version <= OLD.version
      BEGIN
        SELECT RAISE(ABORT, 'PAGE_METADATA_VERSION_REGRESSION');
      END;
  `;
}

const RLS_TABLE_SET = new Set(TENANT_SCOPED_TABLES);
const RLS_VIEW_SET = new Set(['journal_with_slot']);
const SQL_KEYWORDS_AFTER_TABLE = new Set([
  'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL',
  'ON', 'USING', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'UNION',
  'INTERSECT', 'EXCEPT', 'SET', 'VALUES', 'RETURNING',
]);

function rewriteQueryForSqlite(sql: string, applyRlsViews: boolean): string {
  let out = sql
    .replace(/\$([1-9]\d*)/g, '?$1')
    .replace(/::(uuid|text|bigint|integer|jsonb|boolean)/gi, '')
    .replace(/\bCOALESCE\(/gi, 'COALESCE(')
    .replace(/\bTRUE\b/g, '1')
    .replace(/\bFALSE\b/g, '0');

  const isReadQuery = /^\s*(?:SELECT|WITH)\b/i.test(sql) && !/\b(?:INSERT|UPDATE|DELETE)\b/i.test(sql);
  if (applyRlsViews && isReadQuery) {
    out = out.replace(
      /\b(FROM|JOIN)\s+([a-z_][a-z0-9_]*)(?:\s+(AS\s+)?([a-z_][a-z0-9_]*))?/gi,
      (match, kw: string, tbl: string, asKw: string | undefined, nextTok: string | undefined) => {
        const lower = tbl.toLowerCase();
        if (!RLS_TABLE_SET.has(lower) && !RLS_VIEW_SET.has(lower)) {
          return match;
        }
        if (nextTok && !asKw && SQL_KEYWORDS_AFTER_TABLE.has(nextTok.toUpperCase())) {
          return `${kw} rls_${lower} AS ${lower} ${nextTok}`;
        }
        if (nextTok) {
          return `${kw} rls_${lower} ${asKw ?? ''}${nextTok}`;
        }
        return `${kw} rls_${lower} AS ${lower}`;
      },
    );
  }
  return out;
}

function toSqlParams(params: readonly unknown[]): SQLInputValue[] {
  return params.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' || v instanceof Uint8Array) {
      return v;
    }
    throw new OrgError('INVALID', 'Unsupported SQL parameter type');
  });
}

function mapSqliteFailure(err: unknown): never {
  if (err instanceof OrgError) throw err;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('RLS_TENANT_VIOLATION')) {
    throw new OrgError('SCOPE', 'Row-level security tenant policy rejected access');
  }
  if (
    msg.includes('ILLEGAL_AGENT_STATE_TRANSITION') ||
    msg.includes('REVOKED_CREDENTIAL_IMMUTABLE') ||
    msg.includes('VAULT_VERSION_REGRESSION') ||
    msg.includes('PROJECTION_VERSION_REGRESSION') ||
    msg.includes('PAGE_METADATA_VERSION_REGRESSION') ||
    msg.includes('JOB_REPLAY_DENIED') ||
    msg.includes('JOB_ATTEMPT_REGRESSION') ||
    msg.includes('UNIQUE constraint failed')
  ) {
    throw new OrgError('CONFLICT', msg);
  }
  if (msg.includes('CHECK constraint failed') || msg.includes('NOT NULL constraint failed')) {
    throw new OrgError('INVALID', msg);
  }
  if (msg.includes('FOREIGN KEY constraint failed')) {
    throw new OrgError('ABSENT', msg);
  }
  throw new OrgError('UNKNOWN', msg);
}

export type LocalDriverOptions = {
  readonly path?: string;
  readonly migrationsDir?: string;
  readonly clock?: () => number;
  readonly onSql?: (sql: string, params: readonly unknown[]) => void;
};

type TxContext =
  | { readonly kind: 'tenant'; readonly tenant: TenantScope }
  | { readonly kind: 'admin' };

export function createSqlitePgDriver(options: LocalDriverOptions = {}): DbAdapter & {
  readonly migrations: readonly MigrationFile[];
  readonly raw: DatabaseSync;
} {
  const dir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const clock = options.clock ?? (() => Date.now());
  const report = validatePgMigrations(dir);
  const migrations = loadMigrations(dir);
  const dbPath = options.path ?? ':memory:';
  const isFileBacked = dbPath !== ':memory:' && !dbPath.startsWith('file::memory:');
  const db = new DatabaseSync(dbPath);

  db.function('pg_regex', { deterministic: true }, (pattern, value) => {
    if (value === null || value === undefined) return 0;
    return new RegExp(String(pattern)).test(String(value)) ? 1 : 0;
  });

  if (isFileBacked) {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA recursive_triggers = OFF;');

  // Execute migrations transactionally with SHA-256 verification.
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at_ms INTEGER NOT NULL) STRICT;',
    );
    const applied = db
      .prepare('SELECT version, name, sha256 FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number; name: string; sha256: string }>;
    if (applied.length > migrations.length) {
      throw new OrgError('CONFLICT', 'Target database schema is newer than migration directory');
    }
    for (let i = 0; i < migrations.length; i += 1) {
      const m = migrations[i];
      const prior = applied[i];
      if (prior) {
        if (prior.version !== m.version || prior.name !== m.name || prior.sha256 !== m.sha256) {
          throw new OrgError('CONFLICT', `Applied migration ${m.name} was modified`);
        }
        continue;
      }
      if (m.name.includes('init')) {
        db.exec(translatePgInitToSqlite(m.sql));
      } else if (m.name.includes('rls')) {
        db.exec(buildSqliteRlsSql(report.rlsTables));
      } else if (m.name.includes('guards')) {
        db.exec(buildSqliteGuardsSql());
      } else {
        db.exec(translatePgInitToSqlite(m.sql));
      }
      db.prepare('INSERT INTO schema_migrations (version, name, sha256, applied_at_ms) VALUES (?, ?, ?, ?)').run(
        m.version,
        m.name,
        m.sha256,
        clock(),
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    db.close();
    throw err;
  }

  const txAls = new AsyncLocalStorage<TxContext>();
  let txQueue: Promise<void> = Promise.resolve();
  let closed = false;

  const runExclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    const prev = txQueue;
    let release!: () => void;
    txQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await work();
    } finally {
      release();
    }
  };

  const makeSession = (applyRlsViews: boolean): DbSession => ({
    async query<R extends DbRow = DbRow>(sql: string, params: readonly unknown[] = []): Promise<R[]> {
      try {
        assertPgParameterizedSql(sql, params);
        options.onSql?.(sql, params);
        const rewritten = rewriteQueryForSqlite(sql, applyRlsViews);
        const rows = db.prepare(rewritten).all(...toSqlParams(params)) as R[];
        return rows.map((r) => ({ ...r }));
      } catch (err) {
        mapSqliteFailure(err);
      }
    },
    async queryOne<R extends DbRow = DbRow>(sql: string, params: readonly unknown[] = []): Promise<R | null> {
      const rows = await this.query<R>(sql, params);
      return rows.length > 0 ? rows[0] : null;
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<number> {
      try {
        assertPgParameterizedSql(sql, params);
        options.onSql?.(sql, params);
        const rewritten = rewriteQueryForSqlite(sql, false);
        const info = db.prepare(rewritten).run(...toSqlParams(params));
        return Number(info.changes);
      } catch (err) {
        mapSqliteFailure(err);
      }
    },
  });

  const defaultSession = makeSession(true);

  return {
    migrations,
    raw: db,
    query: defaultSession.query.bind(defaultSession),
    queryOne: defaultSession.queryOne.bind(defaultSession),
    execute: defaultSession.execute.bind(defaultSession),
    async withTenantTx<T>(tenant: TenantScope, work: (tx: DbSession) => Promise<T>): Promise<T> {
      const active = txAls.getStore();
      if (active) {
        if (active.kind === 'tenant' && (active.tenant.org !== tenant.org || active.tenant.network !== tenant.network)) {
          throw new OrgError('SCOPE', 'Cannot switch tenant scope inside active transaction');
        }
        return work(makeSession(active.kind === 'tenant'));
      }
      return runExclusive(async () => {
        if (closed) {
          throw new OrgError('UNKNOWN', 'Database adapter is closed');
        }
        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare("UPDATE _rls_session SET role = 'warppact_service', org_id = ?, network = ?, bypass = 0 WHERE id = 1").run(
            tenant.org,
            tenant.network,
          );
          const res = await txAls.run({ kind: 'tenant', tenant }, () => work(makeSession(true)));
          db.prepare("UPDATE _rls_session SET role = 'warppact_service', org_id = NULL, network = NULL, bypass = 0 WHERE id = 1").run();
          db.exec('COMMIT;');
          return res;
        } catch (err) {
          try {
            db.prepare("UPDATE _rls_session SET role = 'warppact_service', org_id = NULL, network = NULL, bypass = 0 WHERE id = 1").run();
          } catch {
            // Ignore cleanup failure during rollback.
          }
          db.exec('ROLLBACK;');
          mapSqliteFailure(err);
        }
      });
    },
    async withAdminTx<T>(work: (tx: DbSession) => Promise<T>): Promise<T> {
      const active = txAls.getStore();
      if (active) {
        if (active.kind !== 'admin') {
          throw new OrgError('SCOPE', 'Cannot escalate to admin scope inside tenant transaction');
        }
        return work(makeSession(false));
      }
      return runExclusive(async () => {
        if (closed) {
          throw new OrgError('UNKNOWN', 'Database adapter is closed');
        }
        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare("UPDATE _rls_session SET role = 'warppact_admin', org_id = NULL, network = NULL, bypass = 1 WHERE id = 1").run();
          const res = await txAls.run({ kind: 'admin' }, () => work(makeSession(false)));
          db.prepare("UPDATE _rls_session SET role = 'warppact_service', org_id = NULL, network = NULL, bypass = 0 WHERE id = 1").run();
          db.exec('COMMIT;');
          return res;
        } catch (err) {
          try {
            db.prepare("UPDATE _rls_session SET role = 'warppact_service', org_id = NULL, network = NULL, bypass = 0 WHERE id = 1").run();
          } catch {
            // Ignore cleanup failure during rollback.
          }
          db.exec('ROLLBACK;');
          mapSqliteFailure(err);
        }
      });
    },
    async close(): Promise<void> {
      if (closed) return;
      await runExclusive(async () => {
        if (closed) return;
        closed = true;
        if (isFileBacked) {
          try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // Ignore checkpoint error during close.
          }
        }
        db.close();
      });
    },
  };
}
