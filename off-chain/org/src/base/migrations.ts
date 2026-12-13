import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from './crypto.ts';
import { OrgError } from './errors.ts';

export type TenantScope = {
  readonly org: string;
  readonly network: string;
};

export type DbRow = Record<string, unknown>;

export interface DbSession {
  query<R extends DbRow = DbRow>(sql: string, params?: readonly unknown[]): Promise<R[]>;
  queryOne<R extends DbRow = DbRow>(sql: string, params?: readonly unknown[]): Promise<R | null>;
  execute(sql: string, params?: readonly unknown[]): Promise<number>;
}

export interface DbAdapter extends DbSession {
  withTenantTx<T>(tenant: TenantScope, work: (tx: DbSession) => Promise<T>): Promise<T>;
  withAdminTx<T>(work: (tx: DbSession) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export type MigrationFile = {
  readonly version: number;
  readonly name: string;
  readonly path: string;
  readonly sql: string;
  readonly sha256: string;
};

export type MigrationValidationReport = {
  readonly migrations: readonly MigrationFile[];
  readonly tables: readonly string[];
  readonly rlsTables: readonly string[];
  readonly indexes: readonly string[];
  readonly triggers: readonly string[];
  readonly serviceRole: string;
};

export const TENANT_SCOPED_TABLES: readonly string[] = [
  'org',
  'member',
  'vault',
  'member_assignment',
  'agent',
  'agent_verb',
  'credential',
  'policy',
  'proposal',
  'vote',
  'allocation',
  'expense',
  'payroll',
  'campaign',
  'claim',
  'merchant',
  'journal',
  'projection',
  'inbox',
  'job',
];

export const ALL_REQUIRED_TABLES: readonly string[] = [
  ...TENANT_SCOPED_TABLES,
  'cursor',
  'block_map',
];

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../db', import.meta.url));

const MIGRATION_FILE_RE = /^(\d{3})_[a-z0-9_]+\.sql$/;

export function loadMigrations(directory: string = DEFAULT_MIGRATIONS_DIR): MigrationFile[] {
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((d) => d.isFile() && MIGRATION_FILE_RE.test(d.name))
    .map((d) => d.name)
    .sort();

  if (entries.length === 0) {
    throw new OrgError('ABSENT', `No SQL migrations found in ${directory}`);
  }

  return entries.map((name, idx) => {
    const version = Number(name.slice(0, 3));
    if (version !== idx + 1) {
      throw new OrgError('INVALID', `Migration numbering gap at ${name}; expected ${String(idx + 1).padStart(3, '0')}`);
    }
    const path = join(directory, name);
    const sql = readFileSync(path, 'utf8');
    return {
      version,
      name,
      path,
      sql,
      sha256: sha256Hex(sql),
    };
  });
}

export function validatePgMigrations(directory: string = DEFAULT_MIGRATIONS_DIR): MigrationValidationReport {
  const migrations = loadMigrations(directory);
  const fullSql = migrations.map((m) => m.sql).join('\n');

  const tables: string[] = [];
  for (const m of fullSql.matchAll(/CREATE\s+TABLE\s+([a-z_][a-z0-9_]*)\s*\(/gi)) {
    tables.push(m[1].toLowerCase());
  }

  for (const required of ALL_REQUIRED_TABLES) {
    if (!tables.includes(required)) {
      throw new OrgError('INVALID', `Missing required table ${required} in migrations`);
    }
  }

  const indexes: string[] = [];
  for (const m of fullSql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+([a-z_][a-z0-9_]*)\s+ON/gi)) {
    indexes.push(m[1].toLowerCase());
  }

  const requiredIndexes = [
    'journal_canonical_key_uidx',
    'journal_vault_block_idx',
    'block_map_network_slot_idx',
    'projection_vault_version_uidx',
    'job_status_due_idx',
  ];
  for (const idx of requiredIndexes) {
    if (!indexes.includes(idx)) {
      throw new OrgError('INVALID', `Missing required index ${idx}`);
    }
  }

  if (!/UNIQUE\s*\(\s*network\s*,\s*account\s*\)/i.test(fullSql)) {
    throw new OrgError('INVALID', 'Missing UNIQUE (network, account) constraint on vault');
  }
  if (!/FOREIGN\s+KEY\s*\(\s*org_id\s*,\s*network\s*,\s*child\s*\)\s*REFERENCES\s+vault\s*\(\s*org_id\s*,\s*network\s*,\s*account\s*\)/i.test(fullSql)) {
    throw new OrgError('INVALID', 'Missing allocation child FK to vault');
  }
  if (!/FOREIGN\s+KEY\s*\(\s*org_id\s*,\s*network\s*,\s*account\s*,\s*digest\s*\)\s*REFERENCES\s+proposal/i.test(fullSql)) {
    throw new OrgError('INVALID', 'Missing vote FK to proposal');
  }
  if (!/FOREIGN\s+KEY\s*\(\s*org_id\s*,\s*network\s*,\s*account\s*,\s*id\s*\)\s*REFERENCES\s+campaign/i.test(fullSql)) {
    throw new OrgError('INVALID', 'Missing claim FK to campaign');
  }

  if (!/CREATE\s+ROLE\s+warppact_service\s+NOLOGIN\s+NOBYPASSRLS/i.test(fullSql)) {
    throw new OrgError('INVALID', 'Missing non-owner NOBYPASSRLS service role warppact_service');
  }

  const rlsTables: string[] = [];
  for (const tbl of TENANT_SCOPED_TABLES) {
    const enableRe = new RegExp(`ALTER\\s+TABLE\\s+${tbl}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i');
    const forceRe = new RegExp(`ALTER\\s+TABLE\\s+${tbl}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i');
    const policyRe = new RegExp(
      `CREATE\\s+POLICY\\s+${tbl}_tenant_isolation\\s+ON\\s+${tbl}[\\s\\S]*?current_setting\\('app\\.org_id',[\\s\\S]*?current_setting\\('app\\.network',`,
      'i',
    );
    if (!enableRe.test(fullSql) || !forceRe.test(fullSql) || !policyRe.test(fullSql)) {
      throw new OrgError('INVALID', `Missing forced tenant RLS policy on table ${tbl}`);
    }
    rlsTables.push(tbl);
  }

  const triggers: string[] = [];
  for (const m of fullSql.matchAll(/CREATE\s+TRIGGER\s+([a-z_][a-z0-9_]*)\b/gi)) {
    triggers.push(m[1].toLowerCase());
  }

  return {
    migrations,
    tables,
    rlsTables,
    indexes,
    triggers,
    serviceRole: 'warppact_service',
  };
}

export async function applyPgMigrations(
  pg: { exec(sql: string, params?: readonly unknown[]): Promise<DbRow[]> },
  directory: string = DEFAULT_MIGRATIONS_DIR,
): Promise<readonly MigrationFile[]> {
  const migrations = loadMigrations(directory);
  await pg.exec('BEGIN');
  try {
    await pg.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at_ms BIGINT NOT NULL)',
    );
    const applied = await pg.exec('SELECT version, name, sha256 FROM schema_migrations ORDER BY version ASC');
    if (applied.length > migrations.length) {
      throw new OrgError('CONFLICT', 'Target database schema is newer than migration directory');
    }
    for (let i = 0; i < migrations.length; i += 1) {
      const m = migrations[i];
      const prior = applied[i];
      if (prior) {
        if (Number(prior.version) !== m.version || prior.name !== m.name || prior.sha256 !== m.sha256) {
          throw new OrgError('CONFLICT', `Applied migration ${m.name} was modified`);
        }
        continue;
      }
      await pg.exec(m.sql);
      await pg.exec(
        'INSERT INTO schema_migrations (version, name, sha256, applied_at_ms) VALUES ($1, $2, $3, $4)',
        [m.version, m.name, m.sha256, Date.now()],
      );
    }
    await pg.exec('COMMIT');
    return migrations;
  } catch (err) {
    await pg.exec('ROLLBACK');
    throw err;
  }
}
