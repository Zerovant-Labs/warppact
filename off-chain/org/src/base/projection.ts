import { randomUUID } from 'node:crypto';
import { action as actionCodec, operation, scope, state as stateCodec } from '@warppact/contracts-v2';
import type { Action, Operation, Organization, Scope, State } from '@warppact/contracts-v2';
import {
  assertAsset,
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertPositiveAmount,
  assertRef,
  assertUuidV4,
  canonicalJson,
  sha256Hex,
  validateGrantRecord,
} from './crypto.ts';
import type { Asset, Grant } from './crypto.ts';
import {
  assertAgentStatus,
  normalizeWalletVerb,
  parseJsonColumn,
} from './credentials.ts';
import type { AgentStatus, WalletVerb } from './credentials.ts';
import { OrgError } from './errors.ts';
import type { DbAdapter, DbSession, TenantScope } from './migrations.ts';
import { decodeCursor, paginateRows, parseLimit } from './pagination.ts';
import type { PageResult } from './pagination.ts';
import { authorizeMember, validateTenantScope } from './rbac.ts';
import type { RbacPermission } from './rbac.ts';

export type OrgPortOptions = {
  readonly clock?: () => bigint;
  readonly requireProvisionedCredential?: boolean;
};

export type OutboxEvent = {
  readonly scope: Scope;
  readonly event: string;
  readonly version: string;
  readonly op: Operation;
};

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'dead';

export type JobRecord = {
  readonly id: string;
  readonly org: string;
  readonly network: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly due: string;
  readonly attempt: string;
  readonly status: JobStatus;
};

export type VaultItem = {
  readonly id: string;
  readonly account: string;
  readonly type: string;
  readonly manifest: Record<string, unknown>;
  readonly version: string;
};

export type AgentItem = {
  readonly id: string;
  readonly principal: string;
  readonly status: AgentStatus;
  readonly expiry: string;
  readonly keyHash: string;
  readonly grant: Grant;
  readonly verbs: readonly WalletVerb[];
};

export type ProjectionItem = {
  readonly id: string;
  readonly opId: string;
  readonly version: string;
  readonly op: Operation;
};

function parseScope(input: unknown): Scope {
  try {
    return scope(input);
  } catch {
    throw new OrgError('INVALID', 'Invalid V2 Scope');
  }
}

function parseOperation(input: unknown): Operation {
  try {
    return operation(input);
  } catch {
    throw new OrgError('INVALID', 'Invalid V2 Operation');
  }
}

export function createOrganizationPort(
  db: DbAdapter,
  options: OrgPortOptions = {},
): Organization {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const requireCred = options.requireProvisionedCredential ?? true;

  return {
    async authorize(sInput: Scope, verbInput: string): Promise<Grant> {
      const s = parseScope(sInput);
      const verb = normalizeWalletVerb(verbInput);
      const nowMs = clock();

      return db.withTenantTx({ org: s.org, network: s.network }, async (tx) => {
        const agentRow = await tx.queryOne<{
          grant_record: string | Grant;
          status: string;
          expiry: number | string | bigint;
        }>(
          `SELECT grant_record, status, expiry
           FROM agent
           WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4`,
          [s.org, s.network, s.account, s.principal],
        );
        if (!agentRow) {
          throw new OrgError('SCOPE', 'Principal is not authorized for target tenant or vault');
        }
        const status = assertAgentStatus(agentRow.status);
        if (status !== 'active') {
          throw new OrgError('SCOPE', `Agent status ${status} is not active`);
        }
        if (BigInt(agentRow.expiry) <= nowMs) {
          throw new OrgError('SCOPE', 'Agent registration has expired');
        }

        if (requireCred) {
          const activeCred = await tx.queryOne<{ id: string }>(
            `SELECT id FROM credential
             WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4
               AND revoked = FALSE AND expiry > $5
             LIMIT 1`,
            [s.org, s.network, s.account, s.principal, nowMs],
          );
          if (!activeCred) {
            throw new OrgError('SCOPE', 'Agent has no active non-revoked credential');
          }
        }

        const verbRow = await tx.queryOne<{ verb: string }>(
          `SELECT verb FROM agent_verb
           WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 AND verb = $5`,
          [s.org, s.network, s.account, s.principal, verb],
        );
        if (!verbRow) {
          throw new OrgError('SCOPE', `Agent is not granted verb ${verb}`);
        }

        const grant = validateGrantRecord(parseJsonColumn<unknown>(agentRow.grant_record));
        if (!grant.active) {
          throw new OrgError('SCOPE', 'Agent grant is inactive');
        }
        if (nowMs < BigInt(grant.start) || nowMs >= BigInt(grant.end)) {
          throw new OrgError('SCOPE', 'Agent grant is outside active validity window');
        }
        return grant;
      });
    },

    async project(
      sInput: Scope,
      eventInput: string,
      versionInput: string,
      opInput: Operation,
    ): Promise<string> {
      const s = parseScope(sInput);
      const eventId = assertUuidV4(eventInput, 'event');
      const version = assertPositiveAmount(versionInput, 'version');
      const op = parseOperation(opInput);
      const eventDigest = sha256Hex(canonicalJson({ event: eventId, op, version }));
      const versionBig = BigInt(version);

      return db.withTenantTx({ org: s.org, network: s.network }, async (tx) => {
        const vaultRow = await tx.queryOne<{ account: string }>(
          'SELECT account FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
          [s.org, s.network, s.account],
        );
        if (!vaultRow) {
          throw new OrgError('ABSENT', 'Target vault not found in tenant', { op: op.id });
        }

        const priorEvent = await tx.queryOne<{ digest: string }>(
          `SELECT digest FROM inbox
           WHERE org_id = $1 AND network = $2 AND account = $3 AND event_id = $4`,
          [s.org, s.network, s.account, eventId],
        );
        if (priorEvent) {
          if (priorEvent.digest !== eventDigest) {
            throw new OrgError('CONFLICT', 'Duplicate projection event with altered payload', {
              op: op.id,
            });
          }
          return version;
        }

        const maxRow = await tx.queryOne<{ max_ver: number | string | bigint | null }>(
          `SELECT COALESCE(MAX(version), 0) AS max_ver
           FROM projection
           WHERE org_id = $1 AND network = $2 AND account = $3`,
          [s.org, s.network, s.account],
        );
        const currentVersion = maxRow?.max_ver !== null && maxRow?.max_ver !== undefined
          ? BigInt(maxRow.max_ver)
          : 0n;
        const expectedNext = currentVersion + 1n;

        if (versionBig !== expectedNext) {
          throw new OrgError(
            'CONFLICT',
            `Expected next projection version ${String(expectedNext)}, got ${version}`,
            { op: op.id },
          );
        }

        await tx.execute(
          `INSERT INTO inbox (org_id, network, account, event_id, digest)
           VALUES ($1, $2, $3, $4, $5)`,
          [s.org, s.network, s.account, eventId, eventDigest],
        );

        const envelopeJson = canonicalJson({ op });
        await tx.execute(
          `INSERT INTO projection (org_id, network, account, op_id, version, receipt)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (org_id, network, account, op_id)
           DO UPDATE SET version = EXCLUDED.version, receipt = EXCLUDED.receipt`,
          [s.org, s.network, s.account, op.id, versionBig, envelopeJson],
        );

        return version;
      });
    },
  };
}

export async function relayOutboxBatch(
  orgPort: Organization,
  events: readonly OutboxEvent[],
): Promise<Array<{ event: string; acknowledgedVersion: string }>> {
  const acked: Array<{ event: string; acknowledgedVersion: string }> = [];
  for (const item of events) {
    const version = await orgPort.project(item.scope, item.event, item.version, item.op);
    acked.push({ event: item.event, acknowledgedVersion: version });
  }
  return acked;
}

export async function enqueueJob(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
  idFactory: () => string = () => randomUUID(),
): Promise<JobRecord> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(
    input,
    ['id', 'type', 'payload', 'due'],
    ['type', 'payload', 'due'],
    'jobEnqueue',
  );
  const jobId = body.id === undefined ? assertUuidV4(idFactory(), 'id') : assertUuidV4(body.id, 'id');
  if (typeof body.type !== 'string' || body.type.trim().length < 1 || body.type.trim().length > 64) {
    throw new OrgError('INVALID', 'job type must be 1..64 characters');
  }
  const jobType = body.type.trim();
  if (!body.payload || typeof body.payload !== 'object' || Object.getPrototypeOf(body.payload) !== Object.prototype) {
    throw new OrgError('INVALID', 'job payload must be a plain JSON object');
  }
  const payloadJson = canonicalJson(body.payload);
  const due = assertNonNegAmount(body.due, 'due');

  await authorizeMember(db, tenant, actorUserId, 'job:manage');

  return db.withTenantTx(tenant, async (tx) => {
    const existing = await tx.queryOne<{
      job_type: string;
      payload: string | Record<string, unknown>;
      due: number | string | bigint;
      attempt: number | string | bigint;
      status: string;
    }>(
      `SELECT job_type, payload, due, attempt, status
       FROM job WHERE org_id = $1 AND network = $2 AND id = $3`,
      [tenant.org, tenant.network, jobId],
    );
    if (existing) {
      const existingPayload = typeof existing.payload === 'string'
        ? canonicalJson(JSON.parse(existing.payload))
        : canonicalJson(existing.payload);
      if (existing.job_type !== jobType || existingPayload !== payloadJson) {
        throw new OrgError('CONFLICT', 'Duplicate job id with mismatched type or payload');
      }
      if (existing.status === 'completed' || existing.status === 'dead') {
        throw new OrgError('CONFLICT', `Job ${jobId} is already ${existing.status}; replay rejected`);
      }
      return {
        id: jobId,
        org: tenant.org,
        network: tenant.network,
        type: existing.job_type,
        payload: parseJsonColumn<Record<string, unknown>>(existing.payload),
        due: String(existing.due),
        attempt: String(existing.attempt),
        status: existing.status as JobStatus,
      };
    }

    await tx.execute(
      `INSERT INTO job (org_id, network, id, job_type, payload, due, attempt, status)
       VALUES ($1, $2, $3, $4, $5, $6, 0, 'pending')`,
      [tenant.org, tenant.network, jobId, jobType, payloadJson, BigInt(due)],
    );

    return {
      id: jobId,
      org: tenant.org,
      network: tenant.network,
      type: jobType,
      payload: parseJsonColumn<Record<string, unknown>>(payloadJson),
      due,
      attempt: '0',
      status: 'pending',
    };
  });
}

export async function claimDueJobs(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  nowMsInput: string,
  limitInput?: unknown,
): Promise<JobRecord[]> {
  const tenant = validateTenantScope(tenantInput);
  const nowMs = assertNonNegAmount(nowMsInput, 'nowMs');
  const limit = parseLimit(limitInput);

  await authorizeMember(db, tenant, actorUserId, 'job:manage');

  return db.withTenantTx(tenant, async (tx) => {
    const dueRows = await tx.query<{
      id: string;
      job_type: string;
      payload: string | Record<string, unknown>;
      due: number | string | bigint;
      attempt: number | string | bigint;
      status: string;
    }>(
      `SELECT id, job_type, payload, due, attempt, status
       FROM job
       WHERE org_id = $1 AND network = $2 AND status = 'pending' AND due <= $3
       ORDER BY due ASC, id ASC
       LIMIT $4`,
      [tenant.org, tenant.network, BigInt(nowMs), limit],
    );

    const claimed: JobRecord[] = [];
    for (const row of dueRows) {
      const nextAttempt = BigInt(row.attempt) + 1n;
      const changed = await tx.execute(
        `UPDATE job
         SET status = 'running', attempt = $5
         WHERE org_id = $1 AND network = $2 AND id = $3 AND status = 'pending' AND attempt = $4`,
        [tenant.org, tenant.network, row.id, BigInt(row.attempt), nextAttempt],
      );
      if (changed === 1) {
        claimed.push({
          id: row.id,
          org: tenant.org,
          network: tenant.network,
          type: row.job_type,
          payload: parseJsonColumn<Record<string, unknown>>(row.payload),
          due: String(row.due),
          attempt: String(nextAttempt),
          status: 'running',
        });
      }
    }
    return claimed;
  });
}

export async function completeJob(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  jobIdInput: string,
  expectedAttemptInput: string,
): Promise<JobRecord> {
  const tenant = validateTenantScope(tenantInput);
  const jobId = assertUuidV4(jobIdInput, 'jobId');
  const expectedAttempt = assertPositiveAmount(expectedAttemptInput, 'attempt');

  await authorizeMember(db, tenant, actorUserId, 'job:manage');

  return db.withTenantTx(tenant, async (tx) => {
    const row = await tx.queryOne<{
      job_type: string;
      payload: string | Record<string, unknown>;
      due: number | string | bigint;
      attempt: number | string | bigint;
      status: string;
    }>(
      `SELECT job_type, payload, due, attempt, status
       FROM job WHERE org_id = $1 AND network = $2 AND id = $3`,
      [tenant.org, tenant.network, jobId],
    );
    if (!row) {
      throw new OrgError('ABSENT', 'Job not found');
    }
    if (row.status !== 'running' || BigInt(row.attempt) !== BigInt(expectedAttempt)) {
      throw new OrgError('CONFLICT', `Cannot complete job in status ${row.status} (replay or stale attempt)`);
    }
    const changed = await tx.execute(
      `UPDATE job
       SET status = 'completed'
       WHERE org_id = $1 AND network = $2 AND id = $3 AND status = 'running' AND attempt = $4`,
      [tenant.org, tenant.network, jobId, BigInt(expectedAttempt)],
    );
    if (changed !== 1) {
      throw new OrgError('CONFLICT', 'Job completion compare-and-swap conflict');
    }
    return {
      id: jobId,
      org: tenant.org,
      network: tenant.network,
      type: row.job_type,
      payload: parseJsonColumn<Record<string, unknown>>(row.payload),
      due: String(row.due),
      attempt: String(row.attempt),
      status: 'completed',
    };
  });
}

export async function listVaults(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown } = {},
): Promise<PageResult<VaultItem>> {
  const tenant = validateTenantScope(tenantInput);
  await authorizeMember(db, tenant, actorUserId, 'vault:read');
  const limit = parseLimit(query.limit);
  const scopeDesc = { collection: 'vaults', org: tenant.org, network: tenant.network };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const rows = await db.withTenantTx(tenant, async (tx) => {
    if (afterId) {
      return tx.query<{
        account: string;
        vault_type: string;
        manifest: string | Record<string, unknown>;
        version: number | string | bigint;
      }>(
        `SELECT account, vault_type, manifest, version
         FROM vault
         WHERE org_id = $1 AND network = $2 AND account > $3
         ORDER BY account ASC
         LIMIT $4`,
        [tenant.org, tenant.network, afterId, limit + 1],
      );
    }
    return tx.query<{
      account: string;
      vault_type: string;
      manifest: string | Record<string, unknown>;
      version: number | string | bigint;
    }>(
      `SELECT account, vault_type, manifest, version
       FROM vault
       WHERE org_id = $1 AND network = $2
       ORDER BY account ASC
       LIMIT $3`,
      [tenant.org, tenant.network, limit + 1],
    );
  });

  const mapped: VaultItem[] = rows.map((r) => ({
    id: r.account,
    account: r.account,
    type: r.vault_type,
    manifest: parseJsonColumn<Record<string, unknown>>(r.manifest),
    version: String(r.version),
  }));

  return paginateRows(mapped, limit, (r) => r.id, cursorKey, scopeDesc);
}

export async function listAgents(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown } = {},
): Promise<PageResult<AgentItem>> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  await authorizeMember(db, tenant, actorUserId, 'agent:read');
  const limit = parseLimit(query.limit);
  const scopeDesc = { collection: 'agents', org: tenant.org, network: tenant.network, account };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const items = await db.withTenantTx(tenant, async (tx) => {
    const rows = afterId
      ? await tx.query<{
          principal_id: string;
          grant_record: string | Grant;
          status: string;
          expiry: number | string | bigint;
          key_hash: string;
        }>(
          `SELECT principal_id, grant_record, status, expiry, key_hash
           FROM agent
           WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id > $4
           ORDER BY principal_id ASC
           LIMIT $5`,
          [tenant.org, tenant.network, account, afterId, limit + 1],
        )
      : await tx.query<{
          principal_id: string;
          grant_record: string | Grant;
          status: string;
          expiry: number | string | bigint;
          key_hash: string;
        }>(
          `SELECT principal_id, grant_record, status, expiry, key_hash
           FROM agent
           WHERE org_id = $1 AND network = $2 AND account = $3
           ORDER BY principal_id ASC
           LIMIT $4`,
          [tenant.org, tenant.network, account, limit + 1],
        );

    const out: AgentItem[] = [];
    for (const r of rows) {
      const verbRows = await tx.query<{ verb: string }>(
        `SELECT verb FROM agent_verb
         WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4
         ORDER BY verb ASC`,
        [tenant.org, tenant.network, account, r.principal_id],
      );
      out.push({
        id: r.principal_id,
        principal: r.principal_id,
        status: assertAgentStatus(r.status),
        expiry: String(r.expiry),
        keyHash: r.key_hash,
        grant: validateGrantRecord(parseJsonColumn<unknown>(r.grant_record)),
        verbs: verbRows.map((v) => v.verb as WalletVerb),
      });
    }
    return out;
  });

  return paginateRows(items, limit, (r) => r.id, cursorKey, scopeDesc);
}

export async function listProjections(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown } = {},
): Promise<PageResult<ProjectionItem>> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  await authorizeMember(db, tenant, actorUserId, 'report:read');
  const limit = parseLimit(query.limit);
  const scopeDesc = { collection: 'projections', org: tenant.org, network: tenant.network, account };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const rows = await db.withTenantTx(tenant, async (tx) => {
    if (afterId) {
      return tx.query<{
        op_id: string;
        version: number | string | bigint;
        receipt: string | { op: Operation };
      }>(
        `SELECT op_id, version, receipt
         FROM projection
         WHERE org_id = $1 AND network = $2 AND account = $3 AND op_id > $4
         ORDER BY op_id ASC
         LIMIT $5`,
        [tenant.org, tenant.network, account, afterId, limit + 1],
      );
    }
    return tx.query<{
      op_id: string;
      version: number | string | bigint;
      receipt: string | { op: Operation };
    }>(
      `SELECT op_id, version, receipt
       FROM projection
       WHERE org_id = $1 AND network = $2 AND account = $3
       ORDER BY op_id ASC
       LIMIT $4`,
      [tenant.org, tenant.network, account, limit + 1],
    );
  });

  const mapped: ProjectionItem[] = rows.map((r) => {
    const rec = parseJsonColumn<{ op: Operation }>(r.receipt);
    return {
      id: r.op_id,
      opId: r.op_id,
      version: String(r.version),
      op: parseOperation(rec.op),
    };
  });

  return paginateRows(mapped, limit, (r) => r.id, cursorKey, scopeDesc);
}

export const HUMAN_PAGES = [
  'members',
  'vaults',
  'agents',
  'merchants',
  'overview',
  'treasury',
  'policies',
  'analytics',
  'reports',
  'security',
  'settings',
] as const;

export type HumanPage = (typeof HUMAN_PAGES)[number];

export type PageMetadataItem = {
  readonly id: string;
  readonly page: HumanPage;
  readonly version: string;
  readonly record: Record<string, unknown>;
};

export type JournalRow = {
  readonly id: string;
  readonly account: string;
  readonly tx: string;
  readonly outputIndex: string;
  readonly asset: Asset;
  readonly leg: string;
  readonly block: string;
  readonly slot: string | null;
  readonly q: string;
  readonly direction: 'credit' | 'debit';
  readonly category: string;
  readonly canonical: boolean;
};

export type VaultSnapshotAsset = {
  readonly asset: Asset;
  readonly free: string;
  readonly locked: string;
  readonly fees: string;
  readonly funded: string;
  readonly spent: string;
};

export type VaultSnapshotSummary = {
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly canonicalLegs: string;
  readonly orphanLegs: string;
  readonly assets: readonly VaultSnapshotAsset[];
  readonly rolledBackOperations: readonly string[];
};

export type RollbackReport = {
  readonly network: string;
  readonly commonSlot: string;
  readonly commonBlock: string;
  readonly orphanedBlocks: number;
  readonly orphanedJournalLegs: number;
  readonly snapshots: readonly VaultSnapshotSummary[];
};

export type OutboxRelayRunnerOptions = {
  readonly project: (s: Scope, event: string, version: string, op: Operation) => Promise<string>;
  readonly readOutbox: () => Promise<readonly OutboxEvent[]>;
  readonly ackOutbox: (eventId: string, acknowledgedVersion: string) => Promise<void>;
};

export type OutboxRelayReport = {
  readonly acked: readonly { readonly event: string; readonly acknowledgedVersion: string }[];
  readonly haltedVaults: readonly { readonly account: string; readonly event: string; readonly version: string; readonly reason: string }[];
};

const SENSITIVE_META_KEYS = new Set([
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

const ADDRESS_HEX_RE = /^(?:[a-f0-9]{2}){29,128}$/;
const PAGE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const JOURNAL_CATEGORIES = new Set([
  'fund',
  'pay',
  'fee',
  'withdraw',
  'sweep',
  'close',
  'allocate',
  'internal',
  'payroll',
  'campaign',
  'claim',
  'expense',
  'reserve',
]);

export function assertHumanPage(page: unknown): HumanPage {
  if (typeof page !== 'string' || !(HUMAN_PAGES as readonly string[]).includes(page)) {
    throw new OrgError('ABSENT', 'Unknown organization page');
  }
  return page as HumanPage;
}

function assertNoSecretFields(value: unknown, depth = 0): void {
  if (depth > 12) {
    throw new OrgError('INVALID', 'Metadata nesting exceeds maximum depth');
  }
  if (value === null || value === undefined || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (/^Bearer\s+/i.test(value) || /\bwp[12]\.[A-Za-z0-9._-]+/.test(value) || /\bskey[A-Za-z0-9_-]{8,}/i.test(value)) {
      throw new OrgError('INVALID', 'Secret material is forbidden in metadata');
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
      if (SENSITIVE_META_KEYS.has(normalized)) {
        throw new OrgError('INVALID', `Forbidden secret field ${k} in metadata`);
      }
      assertNoSecretFields(v, depth + 1);
    }
  }
}

function compareAsciiId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pageReadPermission(page: HumanPage): RbacPermission {
  switch (page) {
    case 'members':
    case 'settings':
      return 'org:read';
    case 'vaults':
    case 'merchants':
    case 'overview':
    case 'policies':
      return 'vault:read';
    case 'agents':
      return 'agent:read';
    case 'treasury':
      return 'expense:read';
    case 'analytics':
      return 'report:read';
    case 'reports':
      return 'report:export';
    case 'security':
      return 'health:read';
  }
}

function pageWritePermission(page: HumanPage): RbacPermission {
  switch (page) {
    case 'members':
    case 'reports':
    case 'settings':
      return 'org:manage_members';
    case 'agents':
      return 'agent:metadata';
    case 'security':
      return 'job:manage';
    case 'vaults':
    case 'merchants':
    case 'overview':
    case 'treasury':
    case 'policies':
    case 'analytics':
      return 'vault:write_metadata';
  }
}

function parseOwnersShape(raw: unknown): { readonly threshold: string; readonly keys: readonly string[] } | null {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.threshold !== 'string' || !Array.isArray(rec.keys) || rec.keys.length === 0) {
    return null;
  }
  try {
    const threshold = assertPositiveAmount(rec.threshold, 'threshold');
    const keys = rec.keys.map((k) => assertKeyHex(k, 'ownerKey'));
    if (BigInt(threshold) > BigInt(keys.length)) {
      return null;
    }
    return { threshold, keys };
  } catch {
    return null;
  }
}

async function resolveVaultOwners(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
): Promise<{ readonly threshold: string; readonly keys: readonly string[] } | null> {
  const polRow = await tx.queryOne<{ state: string | State }>(
    `SELECT state FROM policy
     WHERE org_id = $1 AND network = $2 AND account = $3
     ORDER BY version DESC LIMIT 1`,
    [tenant.org, tenant.network, account],
  );
  if (polRow) {
    const parsedState = parseJsonColumn<State>(polRow.state);
    const fromPolicy = parseOwnersShape(parsedState?.owners);
    if (fromPolicy) return fromPolicy;
  }
  const vaultRow = await tx.queryOne<{ manifest: string | Record<string, unknown> }>(
    'SELECT manifest FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
    [tenant.org, tenant.network, account],
  );
  if (vaultRow) {
    const manifest = parseJsonColumn<Record<string, unknown>>(vaultRow.manifest);
    const fromManifest = parseOwnersShape(manifest?.owners);
    if (fromManifest) return fromManifest;
  }
  return null;
}

export async function registerMerchant(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<{ id: string; address: string; label: string; version: string }> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(input, ['id', 'address', 'label'], ['id', 'address', 'label'], 'merchant');
  const id = assertHex32(body.id, 'id');
  if (typeof body.address !== 'string' || !ADDRESS_HEX_RE.test(body.address)) {
    throw new OrgError('INVALID', 'address must be 29..128 bytes lowercase hex');
  }
  if (typeof body.label !== 'string' || body.label.trim().length < 1 || body.label.trim().length > 128) {
    throw new OrgError('INVALID', 'label must be 1..128 characters');
  }
  const label = body.label.trim();

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  await db.withTenantTx(tenant, async (tx) => {
    const existing = await tx.queryOne<{ id: string }>(
      'SELECT id FROM merchant WHERE org_id = $1 AND network = $2 AND id = $3',
      [tenant.org, tenant.network, id],
    );
    if (existing) {
      throw new OrgError('CONFLICT', 'Merchant already exists');
    }
    await tx.execute(
      'INSERT INTO merchant (org_id, network, id, address, label) VALUES ($1, $2, $3, $4, $5)',
      [tenant.org, tenant.network, id, body.address, label],
    );
    const recordJson = canonicalJson({ address: body.address, label });
    await tx.execute(
      `INSERT INTO page_metadata (org_id, network, page, id, version, record)
       VALUES ($1, $2, 'merchants', $3, 1, $4)
       ON CONFLICT (org_id, network, page, id) DO NOTHING`,
      [tenant.org, tenant.network, id, recordJson],
    );
  });

  return { id, address: body.address, label, version: '1' };
}

export async function upsertOrgPageMetadata(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  pageInput: string,
  input: unknown,
): Promise<{ created: boolean; page: HumanPage; id: string; version: string; record: Record<string, unknown> }> {
  const tenant = validateTenantScope(tenantInput);
  const page = assertHumanPage(pageInput);
  const body = assertPlainRecord(input, ['id', 'version', 'record'], ['id', 'version', 'record'], 'pageMetadata');
  if (typeof body.id !== 'string' || !PAGE_ID_RE.test(body.id)) {
    throw new OrgError('INVALID', 'id must match 1..128 safe identifier characters');
  }
  const id = body.id;
  const expectedVersion = assertNonNegAmount(body.version, 'version');
  if (!body.record || typeof body.record !== 'object' || Object.getPrototypeOf(body.record) !== Object.prototype) {
    throw new OrgError('INVALID', 'record must be a plain JSON object');
  }
  assertNoSecretFields(body.record);
  const recordJson = canonicalJson(body.record);
  const parsedRecord = JSON.parse(recordJson) as Record<string, unknown>;

  if (page === 'treasury') {
    const acct = typeof parsedRecord.account === 'string' && /^[a-f0-9]{56}$/.test(parsedRecord.account)
      ? parsedRecord.account
      : undefined;
    try {
      await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');
    } catch (err) {
      if (err instanceof OrgError && err.code === 'SCOPE' && acct) {
        await authorizeMember(db, tenant, actorUserId, 'expense:manage_assigned', acct);
      } else {
        throw err;
      }
    }
  } else {
    await authorizeMember(db, tenant, actorUserId, pageWritePermission(page));
  }

  if (page === 'merchants' && (Object.hasOwn(parsedRecord, 'address') || Object.hasOwn(parsedRecord, 'label'))) {
    const merchantId = assertHex32(id, 'id');
    const addr = parsedRecord.address;
    const lbl = parsedRecord.label;
    if (typeof addr !== 'string' || !ADDRESS_HEX_RE.test(addr)) {
      throw new OrgError('INVALID', 'merchant record.address must be 29..128 bytes lowercase hex');
    }
    if (typeof lbl !== 'string' || lbl.trim().length < 1 || lbl.trim().length > 128) {
      throw new OrgError('INVALID', 'merchant record.label must be 1..128 characters');
    }
    const trimmedLabel = lbl.trim();
    return db.withTenantTx(tenant, async (tx) => {
      const existingMeta = await tx.queryOne<{ version: number | string | bigint }>(
        `SELECT version FROM page_metadata
         WHERE org_id = $1 AND network = $2 AND page = 'merchants' AND id = $3`,
        [tenant.org, tenant.network, merchantId],
      );
      const existingMerchant = await tx.queryOne<{ id: string }>(
        'SELECT id FROM merchant WHERE org_id = $1 AND network = $2 AND id = $3',
        [tenant.org, tenant.network, merchantId],
      );
      if (!existingMeta && !existingMerchant) {
        if (expectedVersion !== '0') {
          throw new OrgError('CONFLICT', 'Initial merchant metadata version must be 0');
        }
        await tx.execute(
          'INSERT INTO merchant (org_id, network, id, address, label) VALUES ($1, $2, $3, $4, $5)',
          [tenant.org, tenant.network, merchantId, addr, trimmedLabel],
        );
        await tx.execute(
          `INSERT INTO page_metadata (org_id, network, page, id, version, record)
           VALUES ($1, $2, 'merchants', $3, 1, $4)`,
          [tenant.org, tenant.network, merchantId, recordJson],
        );
        return { created: true, page, id: merchantId, version: '1', record: parsedRecord };
      }
      const curVersion = existingMeta ? BigInt(existingMeta.version) : 1n;
      if (curVersion !== BigInt(expectedVersion)) {
        throw new OrgError('CONFLICT', 'Merchant metadata version compare-and-swap mismatch');
      }
      const nextVersion = curVersion + 1n;
      await tx.execute(
        `UPDATE merchant SET address = $4, label = $5
         WHERE org_id = $1 AND network = $2 AND id = $3`,
        [tenant.org, tenant.network, merchantId, addr, trimmedLabel],
      );
      if (existingMeta) {
        const changed = await tx.execute(
          `UPDATE page_metadata SET version = $5, record = $6
           WHERE org_id = $1 AND network = $2 AND page = 'merchants' AND id = $3 AND version = $4`,
          [tenant.org, tenant.network, merchantId, curVersion, nextVersion, recordJson],
        );
        if (changed !== 1) {
          throw new OrgError('CONFLICT', 'Merchant metadata compare-and-swap conflict');
        }
      } else {
        await tx.execute(
          `INSERT INTO page_metadata (org_id, network, page, id, version, record)
           VALUES ($1, $2, 'merchants', $3, $4, $5)`,
          [tenant.org, tenant.network, merchantId, nextVersion, recordJson],
        );
      }
      return { created: false, page, id: merchantId, version: String(nextVersion), record: parsedRecord };
    });
  }

  return db.withTenantTx(tenant, async (tx) => {
    if (page === 'vaults' && /^[a-f0-9]{56}$/.test(id)) {
      const existingVault = await tx.queryOne<{ version: number | string | bigint }>(
        'SELECT version FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
        [tenant.org, tenant.network, id],
      );
      if (existingVault) {
        if (BigInt(existingVault.version) !== BigInt(expectedVersion)) {
          throw new OrgError('CONFLICT', 'Vault version compare-and-swap mismatch');
        }
        const nextVersion = BigInt(expectedVersion) + 1n;
        const changed = await tx.execute(
          `UPDATE vault SET version = $5, manifest = $6
           WHERE org_id = $1 AND network = $2 AND account = $3 AND version = $4`,
          [tenant.org, tenant.network, id, BigInt(expectedVersion), nextVersion, recordJson],
        );
        if (changed !== 1) {
          throw new OrgError('CONFLICT', 'Vault version compare-and-swap failed');
        }
        await tx.execute(
          `UPDATE proposal SET status = 'invalidated'
           WHERE org_id = $1 AND network = $2 AND account = $3 AND status IN ('open', 'approved')`,
          [tenant.org, tenant.network, id],
        );
        return { created: false, page, id, version: String(nextVersion), record: parsedRecord };
      }
    }

    const existing = await tx.queryOne<{ version: number | string | bigint }>(
      `SELECT version FROM page_metadata
       WHERE org_id = $1 AND network = $2 AND page = $3 AND id = $4`,
      [tenant.org, tenant.network, page, id],
    );
    if (!existing) {
      if (expectedVersion !== '0') {
        throw new OrgError('CONFLICT', 'Initial metadata version must be 0');
      }
      await tx.execute(
        `INSERT INTO page_metadata (org_id, network, page, id, version, record)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [tenant.org, tenant.network, page, id, recordJson],
      );
      return { created: true, page, id, version: '1', record: parsedRecord };
    }
    const curVer = BigInt(existing.version);
    if (curVer !== BigInt(expectedVersion)) {
      throw new OrgError('CONFLICT', 'Metadata version compare-and-swap mismatch');
    }
    const nextVer = curVer + 1n;
    const changed = await tx.execute(
      `UPDATE page_metadata SET version = $6, record = $7
       WHERE org_id = $1 AND network = $2 AND page = $3 AND id = $4 AND version = $5`,
      [tenant.org, tenant.network, page, id, curVer, nextVer, recordJson],
    );
    if (changed !== 1) {
      throw new OrgError('CONFLICT', 'Metadata compare-and-swap failed');
    }
    return { created: false, page, id, version: String(nextVer), record: parsedRecord };
  });
}

async function fetchJournalRows(
  tx: DbSession,
  tenant: TenantScope,
  accountFilter?: string,
): Promise<JournalRow[]> {
  const rows = accountFilter
    ? await tx.query<{
        account: string;
        tx: string;
        output_index: number | string;
        asset: string | Asset;
        leg: string;
        block: string;
        slot: number | string | bigint;
        q: number | string | bigint;
        direction: string;
        category: string;
        canonical: number | boolean;
      }>(
        `SELECT account, tx, output_index, asset, leg, block, slot, q, direction, category, canonical
         FROM journal_with_slot
         WHERE org_id = $1 AND network = $2 AND account = $3 AND canonical = TRUE
         ORDER BY block ASC, tx ASC, output_index ASC, leg ASC`,
        [tenant.org, tenant.network, accountFilter],
      )
    : await tx.query<{
        account: string;
        tx: string;
        output_index: number | string;
        asset: string | Asset;
        leg: string;
        block: string;
        slot: number | string | bigint;
        q: number | string | bigint;
        direction: string;
        category: string;
        canonical: number | boolean;
      }>(
        `SELECT account, tx, output_index, asset, leg, block, slot, q, direction, category, canonical
         FROM journal_with_slot
         WHERE org_id = $1 AND network = $2 AND canonical = TRUE
         ORDER BY block ASC, tx ASC, output_index ASC, leg ASC`,
        [tenant.org, tenant.network],
      );

  return rows.map((r) => {
    const assetVal = assertAsset(parseJsonColumn<unknown>(r.asset));
    const idxStr = String(r.output_index);
    const id = `${r.block}:${r.tx}:${idxStr.padStart(5, '0')}:${r.leg}:${assetVal.policy}:${assetVal.name}`;
    return {
      id,
      account: r.account,
      tx: r.tx,
      outputIndex: idxStr,
      asset: assetVal,
      leg: r.leg,
      block: r.block,
      slot: r.slot !== null && r.slot !== undefined ? String(r.slot) : null,
      q: String(r.q),
      direction: r.direction === 'credit' ? 'credit' : 'debit',
      category: r.category,
      canonical: r.canonical === true || r.canonical === 1,
    };
  });
}

export function exportJournalCsv(rows: readonly JournalRow[]): string {
  const header = 'account,tx,outputIndex,policy,assetName,leg,block,slot,q,direction,category,canonical';
  const lines = rows.map((r) =>
    [
      r.account,
      r.tx,
      r.outputIndex,
      r.asset.policy,
      r.asset.name,
      r.leg,
      r.block,
      r.slot ?? '',
      r.q,
      r.direction,
      r.category,
      r.canonical ? 'true' : 'false',
    ].join(','),
  );
  return [header, ...lines].join('\n');
}

export async function listJournalReport(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string } = {},
): Promise<PageResult<JournalRow>> {
  const tenant = validateTenantScope(tenantInput);
  await authorizeMember(db, tenant, actorUserId, 'report:export');
  const limit = parseLimit(query.limit);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const scopeDesc = {
    collection: 'reports',
    org: tenant.org,
    network: tenant.network,
    account: accountFilter ?? null,
  };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const rows = await db.withTenantTx(tenant, (tx) => fetchJournalRows(tx, tenant, accountFilter));
  rows.sort((a, b) => compareAsciiId(a.id, b.id));
  const filtered = afterId ? rows.filter((r) => compareAsciiId(r.id, afterId) > 0) : rows;
  return paginateRows(filtered.slice(0, limit + 1), limit, (r) => r.id, cursorKey, scopeDesc);
}

export async function listOrgPage(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  pageInput: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string } = {},
): Promise<PageResult<Record<string, unknown>>> {
  const tenant = validateTenantScope(tenantInput);
  const page = assertHumanPage(pageInput);
  if (page === 'vaults' && query.account === undefined) {
    const metaCheck = await db.withTenantTx(tenant, async (tx) =>
      tx.queryOne<{ id: string }>(
        "SELECT id FROM page_metadata WHERE org_id = $1 AND network = $2 AND page = 'vaults' LIMIT 1",
        [tenant.org, tenant.network],
      ),
    );
    if (!metaCheck) {
      return listVaults(db, tenant, actorUserId, cursorKey, query);
    }
  }

  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  let memberCtx;
  if (page === 'treasury') {
    if (accountFilter !== undefined) {
      memberCtx = await authorizeMember(db, tenant, actorUserId, 'expense:read', accountFilter);
    } else {
      memberCtx = await authorizeMember(db, tenant, actorUserId, 'vault:read');
      if (memberCtx.role === 'developer' || memberCtx.role === 'operator') {
        throw new OrgError('SCOPE', `Role ${memberCtx.role} is not authorized for expense:read`);
      }
    }
  } else {
    memberCtx = await authorizeMember(db, tenant, actorUserId, pageReadPermission(page));
  }
  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: page,
    org: tenant.org,
    network: tenant.network,
    account: accountFilter ?? null,
  };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const items = await db.withTenantTx(tenant, async (tx): Promise<Record<string, unknown>[]> => {
    const metaRows = await tx.query<{
      id: string;
      version: number | string | bigint;
      record: string | Record<string, unknown>;
    }>(
      `SELECT id, version, record FROM page_metadata
       WHERE org_id = $1 AND network = $2 AND page = $3
       ORDER BY id ASC`,
      [tenant.org, tenant.network, page],
    );
    const metaItems = metaRows.map((m) => ({
      id: m.id,
      page,
      version: String(m.version),
      record: parseJsonColumn<Record<string, unknown>>(m.record),
    }));

    if (page === 'members') {
      const mRows = await tx.query<{ user_id: string; role: string; status: string }>(
        'SELECT user_id, role, status FROM member WHERE org_id = $1 AND network = $2 ORDER BY user_id ASC',
        [tenant.org, tenant.network],
      );
      const assignRows = await tx.query<{ user_id: string; account: string }>(
        'SELECT user_id, account FROM member_assignment WHERE org_id = $1 AND network = $2 ORDER BY account ASC',
        [tenant.org, tenant.network],
      );
      const byUser = new Map<string, string[]>();
      for (const a of assignRows) {
        const arr = byUser.get(a.user_id) ?? [];
        arr.push(a.account);
        byUser.set(a.user_id, arr);
      }
      const list: Record<string, unknown>[] = mRows.map((m) => ({
        id: m.user_id,
        userId: m.user_id,
        role: m.role,
        status: m.status,
        accounts: byUser.get(m.user_id) ?? [],
      }));
      const seen = new Set(list.map((x) => String(x.id)));
      for (const mi of metaItems) {
        if (!seen.has(mi.id)) list.push(mi);
      }
      return list;
    }

    if (page === 'vaults') {
      const vRows = accountFilter
        ? await tx.query<{
            account: string;
            vault_type: string;
            manifest: string | Record<string, unknown>;
            version: number | string | bigint;
          }>(
            'SELECT account, vault_type, manifest, version FROM vault WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY account ASC',
            [tenant.org, tenant.network, accountFilter],
          )
        : await tx.query<{
            account: string;
            vault_type: string;
            manifest: string | Record<string, unknown>;
            version: number | string | bigint;
          }>(
            'SELECT account, vault_type, manifest, version FROM vault WHERE org_id = $1 AND network = $2 ORDER BY account ASC',
            [tenant.org, tenant.network],
          );
      const list: Record<string, unknown>[] = vRows.map((r) => ({
        id: r.account,
        account: r.account,
        type: r.vault_type,
        manifest: parseJsonColumn<Record<string, unknown>>(r.manifest),
        version: String(r.version),
      }));
      const seen = new Set(list.map((x) => String(x.id)));
      for (const mi of metaItems) {
        if (!seen.has(mi.id) && (!accountFilter || mi.id === accountFilter)) list.push(mi);
      }
      return list;
    }

    if (page === 'agents') {
      const aRows = accountFilter
        ? await tx.query<{
            account: string;
            principal_id: string;
            grant_record: string | Grant;
            status: string;
            expiry: number | string | bigint;
            key_hash: string;
          }>(
            `SELECT account, principal_id, grant_record, status, expiry, key_hash
             FROM agent WHERE org_id = $1 AND network = $2 AND account = $3
             ORDER BY account ASC, principal_id ASC`,
            [tenant.org, tenant.network, accountFilter],
          )
        : await tx.query<{
            account: string;
            principal_id: string;
            grant_record: string | Grant;
            status: string;
            expiry: number | string | bigint;
            key_hash: string;
          }>(
            `SELECT account, principal_id, grant_record, status, expiry, key_hash
             FROM agent WHERE org_id = $1 AND network = $2
             ORDER BY account ASC, principal_id ASC`,
            [tenant.org, tenant.network],
          );
      const list: Record<string, unknown>[] = [];
      for (const r of aRows) {
        const vRows = await tx.query<{ verb: string }>(
          `SELECT verb FROM agent_verb
           WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4
           ORDER BY verb ASC`,
          [tenant.org, tenant.network, r.account, r.principal_id],
        );
        list.push({
          id: `${r.account}:${r.principal_id}`,
          account: r.account,
          principal: r.principal_id,
          status: assertAgentStatus(r.status),
          expiry: String(r.expiry),
          keyHash: r.key_hash,
          grant: validateGrantRecord(parseJsonColumn<unknown>(r.grant_record)),
          verbs: vRows.map((v) => v.verb),
        });
      }
      const seen = new Set(list.map((x) => String(x.id)));
      for (const mi of metaItems) {
        if (!seen.has(mi.id)) list.push(mi);
      }
      return list;
    }

    if (page === 'merchants') {
      const mRows = await tx.query<{ id: string; address: string; label: string }>(
        'SELECT id, address, label FROM merchant WHERE org_id = $1 AND network = $2 ORDER BY id ASC',
        [tenant.org, tenant.network],
      );
      const metaById = new Map(metaItems.map((m) => [m.id, m]));
      const list: Record<string, unknown>[] = mRows.map((r) => {
        const meta = metaById.get(r.id);
        return {
          id: r.id,
          address: r.address,
          label: r.label,
          version: meta ? meta.version : '1',
          ...(meta ? { record: meta.record } : {}),
        };
      });
      const seen = new Set(list.map((x) => String(x.id)));
      for (const mi of metaItems) {
        if (!seen.has(mi.id)) list.push(mi);
      }
      return list;
    }

    if (page === 'overview') {
      const vRows = accountFilter
        ? await tx.query<{ account: string; vault_type: string; version: number | string | bigint }>(
            'SELECT account, vault_type, version FROM vault WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY account ASC',
            [tenant.org, tenant.network, accountFilter],
          )
        : await tx.query<{ account: string; vault_type: string; version: number | string | bigint }>(
            'SELECT account, vault_type, version FROM vault WHERE org_id = $1 AND network = $2 ORDER BY account ASC',
            [tenant.org, tenant.network],
          );
      const list: Record<string, unknown>[] = [];
      for (const v of vRows) {
        const snap = await computeVaultSnapshotFromSession(tx, tenant, v.account);
        const projRows = await tx.query<{ receipt: string | { op: Operation } }>(
          'SELECT receipt FROM projection WHERE org_id = $1 AND network = $2 AND account = $3',
          [tenant.org, tenant.network, v.account],
        );
        let pendingCount = 0;
        let confirmedCount = 0;
        for (const pr of projRows) {
          const opVal = parseJsonColumn<{ op: Operation }>(pr.receipt).op;
          if (opVal.status === 'confirmed') confirmedCount += 1;
          else if (opVal.status !== 'rejected' && opVal.status !== 'failed') pendingCount += 1;
        }
        list.push({
          id: v.account,
          account: v.account,
          type: v.vault_type,
          version: String(v.version),
          confirmed: snap,
          pendingOperations: String(pendingCount),
          confirmedOperations: String(confirmedCount),
        });
      }
      const seen = new Set(list.map((x) => String(x.id)));
      for (const mi of metaItems) {
        if (!seen.has(mi.id)) list.push(mi);
      }
      return list;
    }

    if (page === 'treasury') {
      let allowedAccounts: Set<string> | null = null;
      if (memberCtx.role === 'department_manager') {
        const assigns = await tx.query<{ account: string }>(
          'SELECT account FROM member_assignment WHERE org_id = $1 AND network = $2 AND user_id = $3',
          [tenant.org, tenant.network, actorUserId],
        );
        if (assigns.length === 0) {
          throw new OrgError('SCOPE', 'Department manager has no assigned vaults');
        }
        allowedAccounts = new Set(assigns.map((a) => a.account));
        if (accountFilter && !allowedAccounts.has(accountFilter)) {
          throw new OrgError('SCOPE', 'Department manager is not assigned to this vault');
        }
      }
      const allocs = await tx.query<{
        account: string;
        tx: string;
        output_index: number | string;
        child: string;
        asset: string | Asset;
        q: number | string | bigint;
      }>(
        'SELECT account, tx, output_index, child, asset, q FROM allocation WHERE org_id = $1 AND network = $2 ORDER BY tx ASC, output_index ASC',
        [tenant.org, tenant.network],
      );
      const exps = await tx.query<{
        account: string;
        id: string;
        op_id: string;
        category: string;
        status: string;
      }>(
        'SELECT account, id, op_id, category, status FROM expense WHERE org_id = $1 AND network = $2 ORDER BY id ASC',
        [tenant.org, tenant.network],
      );
      const list: Record<string, unknown>[] = [];
      for (const a of allocs) {
        if (accountFilter && a.account !== accountFilter) continue;
        if (allowedAccounts && !allowedAccounts.has(a.account) && !allowedAccounts.has(a.child)) continue;
        list.push({
          id: `alloc:${a.tx}:${String(a.output_index).padStart(5, '0')}`,
          kind: 'allocation',
          account: a.account,
          child: a.child,
          tx: a.tx,
          outputIndex: String(a.output_index),
          asset: assertAsset(parseJsonColumn<unknown>(a.asset)),
          q: String(a.q),
        });
      }
      for (const e of exps) {
        if (accountFilter && e.account !== accountFilter) continue;
        if (allowedAccounts && !allowedAccounts.has(e.account)) continue;
        list.push({
          id: `exp:${e.id}`,
          kind: 'expense',
          expenseId: e.id,
          account: e.account,
          op: e.op_id,
          category: e.category,
          status: e.status,
        });
      }
      for (const mi of metaItems) {
        const recAcct = typeof mi.record.account === 'string' ? mi.record.account : null;
        if (accountFilter && recAcct && recAcct !== accountFilter) continue;
        if (allowedAccounts && (!recAcct || !allowedAccounts.has(recAcct))) continue;
        list.push(mi);
      }
      return list;
    }

    if (page === 'policies') {
      const pRows = accountFilter
        ? await tx.query<{ account: string; version: number | string | bigint; state: string | State; point: string | Record<string, unknown> }>(
            `SELECT account, version, state, point FROM policy
             WHERE org_id = $1 AND network = $2 AND account = $3
             ORDER BY account ASC, version ASC`,
            [tenant.org, tenant.network, accountFilter],
          )
        : await tx.query<{ account: string; version: number | string | bigint; state: string | State; point: string | Record<string, unknown> }>(
            `SELECT account, version, state, point FROM policy
             WHERE org_id = $1 AND network = $2
             ORDER BY account ASC, version ASC`,
            [tenant.org, tenant.network],
          );
      const list: Record<string, unknown>[] = pRows.map((p) => ({
        id: `pol:${p.account}:${String(p.version).padStart(12, '0')}`,
        account: p.account,
        version: String(p.version),
        state: parseJsonColumn<State>(p.state),
        point: parseJsonColumn<Record<string, unknown>>(p.point),
      }));
      for (const mi of metaItems) {
        list.push(mi);
      }
      return list;
    }

    if (page === 'analytics') {
      const jRows = await fetchJournalRows(tx, tenant, accountFilter);
      const byAsset = new Map<string, { asset: Asset; net: bigint; funded: bigint; spent: bigint; fees: bigint; internalCredit: bigint; internalDebit: bigint }>();
      for (const r of jRows) {
        const aKey = `${r.asset.policy}:${r.asset.name}`;
        const acc = byAsset.get(aKey) ?? {
          asset: r.asset,
          net: 0n,
          funded: 0n,
          spent: 0n,
          fees: 0n,
          internalCredit: 0n,
          internalDebit: 0n,
        };
        const qBig = BigInt(r.q);
        if (r.direction === 'credit') acc.net += qBig;
        else acc.net -= qBig;
        if (r.category === 'fund' && r.direction === 'credit') acc.funded += qBig;
        if (r.category === 'pay' && r.direction === 'debit') acc.spent += qBig;
        if (r.category === 'fee' && r.direction === 'debit') acc.fees += qBig;
        if (r.category === 'internal') {
          if (r.direction === 'credit') acc.internalCredit += qBig;
          else acc.internalDebit += qBig;
        }
        byAsset.set(aKey, acc);
      }
      const list: Record<string, unknown>[] = Array.from(byAsset.entries()).map(([k, v]) => ({
        id: `asset:${k}`,
        asset: v.asset,
        netBalance: String(v.net),
        totalFunded: String(v.funded),
        totalSpent: String(v.spent),
        totalFees: String(v.fees),
        internalNetDelta: String(v.internalCredit - v.internalDebit),
      }));
      for (const mi of metaItems) {
        list.push(mi);
      }
      return list;
    }

    if (page === 'reports') {
      const jRows = await fetchJournalRows(tx, tenant, accountFilter);
      const list: Record<string, unknown>[] = jRows.map((r) => ({ ...r }));
      for (const mi of metaItems) {
        list.push(mi);
      }
      return list;
    }

    if (page === 'security') {
      const jobs = await tx.query<{
        id: string;
        job_type: string;
        due: number | string | bigint;
        attempt: number | string | bigint;
        status: string;
      }>(
        'SELECT id, job_type, due, attempt, status FROM job WHERE org_id = $1 AND network = $2 ORDER BY id ASC',
        [tenant.org, tenant.network],
      );
      const props = await tx.query<{ account: string; digest: string; status: string; expiry: number | string | bigint }>(
        'SELECT account, digest, status, expiry FROM proposal WHERE org_id = $1 AND network = $2 ORDER BY digest ASC',
        [tenant.org, tenant.network],
      );
      const list: Record<string, unknown>[] = [
        ...jobs.map((j) => ({
          id: `job:${j.id}`,
          kind: 'job',
          jobId: j.id,
          type: j.job_type,
          due: String(j.due),
          attempt: String(j.attempt),
          status: j.status,
        })),
        ...props.map((p) => ({
          id: `proposal:${p.account}:${p.digest}`,
          kind: 'proposal',
          account: p.account,
          digest: p.digest,
          status: p.status,
          expiry: String(p.expiry),
        })),
        ...metaItems,
      ];
      return list;
    }

    // settings
    const orgRow = await tx.queryOne<{ name: string }>(
      'SELECT name FROM org WHERE org_id = $1 AND network = $2',
      [tenant.org, tenant.network],
    );
    const memberCnt = await tx.queryOne<{ cnt: number | string | bigint }>(
      'SELECT COUNT(*) AS cnt FROM member WHERE org_id = $1 AND network = $2',
      [tenant.org, tenant.network],
    );
    const list: Record<string, unknown>[] = [
      {
        id: `org:${tenant.org}`,
        org: tenant.org,
        network: tenant.network,
        name: orgRow?.name ?? '',
        memberCount: String(memberCnt?.cnt ?? 0),
      },
      ...metaItems,
    ];
    return list;
  });

  items.sort((a, b) => compareAsciiId(String(a.id), String(b.id)));
  const filtered = afterId ? items.filter((item) => compareAsciiId(String(item.id), afterId) > 0) : items;
  return paginateRows(filtered.slice(0, limit + 1), limit, (r) => String(r.id), cursorKey, scopeDesc);
}

function validateV2Action(rawAction: unknown): Action {
  try {
    return actionCodec(rawAction);
  } catch {
    throw new OrgError('INVALID', 'Invalid V2 action payload');
  }
}

export async function createProposal(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  input: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{
  digest: string;
  status: 'open';
  action: Action;
  expiry: string;
  unsignedBody: string;
  threshold: string;
}> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const hasDigest = Boolean(input && typeof input === 'object' && Object.hasOwn(input, 'digest'));
  const body = hasDigest
    ? assertPlainRecord(
        input,
        ['digest', 'action', 'expiry', 'ref', 'version', 'nonce', 'threshold', 'eligibleKeys'],
        ['digest', 'action', 'expiry'],
        'proposal',
      )
    : assertPlainRecord(
        input,
        ['action', 'ref', 'version', 'expiry', 'nonce', 'threshold', 'eligibleKeys'],
        ['action', 'ref', 'version', 'expiry'],
        'proposal',
      );

  const checkedAction = validateV2Action(body.action);
  const expiry = assertNonNegAmount(body.expiry, 'expiry');
  if (BigInt(expiry) <= clock()) {
    throw new OrgError('INVALID', 'Proposal expiry must be in the future');
  }
  const ref = body.ref !== undefined ? assertRef(body.ref, 'ref') : null;
  const reqVersion = body.version !== undefined ? assertNonNegAmount(body.version, 'version') : null;
  const nonce = body.nonce !== undefined ? assertNonNegAmount(body.nonce, 'nonce') : '0';

  let reqThreshold: string | null = null;
  if (body.threshold !== undefined) {
    reqThreshold = assertPositiveAmount(body.threshold, 'threshold');
    if (BigInt(reqThreshold) > 5n) {
      throw new OrgError('INVALID', 'Proposal threshold cannot exceed 5');
    }
  }
  let reqKeys: readonly string[] | null = null;
  if (body.eligibleKeys !== undefined) {
    if (!Array.isArray(body.eligibleKeys) || body.eligibleKeys.length === 0 || body.eligibleKeys.length > 5) {
      throw new OrgError('INVALID', 'eligibleKeys must have 1..5 owner keys');
    }
    const dedup = new Set(body.eligibleKeys.map((k) => assertKeyHex(k, 'eligibleKey')));
    reqKeys = Array.from(dedup);
    if (reqThreshold !== null && BigInt(reqThreshold) > BigInt(reqKeys.length)) {
      throw new OrgError('INVALID', 'threshold cannot exceed eligibleKeys length');
    }
  }

  const canonicalObj: Record<string, unknown> = {
    account,
    action: checkedAction,
    expiry,
    network: tenant.network,
    nonce,
    org: tenant.org,
    ...(ref !== null ? { ref } : {}),
    ...(reqVersion !== null ? { version: reqVersion } : {}),
  };
  const canonicalText = canonicalJson(canonicalObj);
  const unsignedBody = Buffer.from(canonicalText, 'utf8').toString('hex');
  const digest = hasDigest ? assertHex32(body.digest, 'digest') : sha256Hex(canonicalText);

  await authorizeMember(db, tenant, actorUserId, 'proposal:create');

  const resolvedThreshold = await db.withTenantTx(tenant, async (tx) => {
    const vaultRow = await tx.queryOne<{ account: string; version: number | string | bigint }>(
      'SELECT account, version FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    if (!vaultRow) {
      throw new OrgError('ABSENT', 'Vault not found');
    }
    const latestPolicy = await tx.queryOne<{ version: number | string | bigint }>(
      'SELECT version FROM policy WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY version DESC LIMIT 1',
      [tenant.org, tenant.network, account],
    );
    if (reqVersion !== null) {
      if (latestPolicy && BigInt(latestPolicy.version) !== BigInt(reqVersion)) {
        throw new OrgError('CONFLICT', 'Proposal policy version mismatch');
      }
      if (!latestPolicy && BigInt(vaultRow.version) > BigInt(reqVersion)) {
        throw new OrgError('CONFLICT', 'Proposal version is behind current vault version');
      }
    }

    const authOwners = await resolveVaultOwners(tx, tenant, account);
    const effectiveThreshold = authOwners ? authOwners.threshold : (reqThreshold ?? '1');
    const effectiveKeys = authOwners ? authOwners.keys : reqKeys;

    await tx.execute(
      `INSERT INTO proposal (org_id, network, account, digest, action, expiry, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
      [tenant.org, tenant.network, account, digest, canonicalJson(checkedAction), BigInt(expiry)],
    );

    const govMeta = canonicalJson({
      eligibleKeys: effectiveKeys,
      nonce,
      ref,
      threshold: effectiveThreshold,
      unsignedBody,
      version: reqVersion ?? String(vaultRow.version),
    });
    await tx.execute(
      `INSERT INTO page_metadata (org_id, network, page, id, version, record)
       VALUES ($1, $2, 'governance', $3, 1, $4)
       ON CONFLICT (org_id, network, page, id)
       DO UPDATE SET version = page_metadata.version + 1, record = EXCLUDED.record`,
      [tenant.org, tenant.network, `${account}:${digest}`, govMeta],
    );

    return effectiveThreshold;
  });

  return {
    digest,
    status: 'open',
    action: checkedAction,
    expiry,
    unsignedBody,
    threshold: resolvedThreshold,
  };
}

export async function castProposalVote(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  digestInput: string,
  input: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{ digest: string; key: string; votes: string; threshold: string; status: 'open' | 'approved' }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const digest = assertHex32(digestInput, 'digest');
  const body = assertPlainRecord(input, ['key', 'witness'], ['key', 'witness'], 'vote');
  const key = assertKeyHex(body.key, 'key');
  const witness = assertPlainRecord(body.witness, ['bodyHash', 'witnessSetHex'], ['bodyHash', 'witnessSetHex'], 'witness');
  const bodyHash = assertHex32(witness.bodyHash, 'witness.bodyHash');
  if (bodyHash !== digest) {
    throw new OrgError('INVALID', 'witness.bodyHash must match proposal digest');
  }
  if (typeof witness.witnessSetHex !== 'string' || !/^(?:[a-f0-9]{2})+$/.test(witness.witnessSetHex)) {
    throw new OrgError('INVALID', 'witness.witnessSetHex must be even-length lowercase hex');
  }

  await authorizeMember(db, tenant, actorUserId, 'proposal:vote');
  const nowMs = clock();

  const txResult = await db.withTenantTx(tenant, async (tx) => {
    const prop = await tx.queryOne<{ status: string; expiry: number | string | bigint }>(
      'SELECT status, expiry FROM proposal WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4',
      [tenant.org, tenant.network, account, digest],
    );
    if (!prop) {
      return { kind: 'absent' as const };
    }
    if (prop.status === 'open' && BigInt(prop.expiry) <= nowMs) {
      await tx.execute(
        `UPDATE proposal SET status = 'expired'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 AND status = 'open'`,
        [tenant.org, tenant.network, account, digest],
      );
      return { kind: 'expired' as const };
    }

    const vaultRow = await tx.queryOne<{ version: number | string | bigint }>(
      'SELECT version FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    const govMetaRow = await tx.queryOne<{ record: string | Record<string, unknown> }>(
      `SELECT record FROM page_metadata
       WHERE org_id = $1 AND network = $2 AND page = 'governance' AND id = $3`,
      [tenant.org, tenant.network, `${account}:${digest}`],
    );
    const govMeta = govMetaRow ? parseJsonColumn<Record<string, unknown>>(govMetaRow.record) : null;

    if (
      prop.status === 'open' &&
      vaultRow &&
      govMeta &&
      typeof govMeta.version === 'string' &&
      BigInt(vaultRow.version) > BigInt(govMeta.version)
    ) {
      await tx.execute(
        `UPDATE proposal SET status = 'invalidated'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 AND status IN ('open', 'approved')`,
        [tenant.org, tenant.network, account, digest],
      );
      return { kind: 'invalidated' as const };
    }

    if (prop.status !== 'open') {
      return { kind: 'not_open' as const, status: prop.status };
    }

    const authOwners = await resolveVaultOwners(tx, tenant, account);
    const metaKeys = Array.isArray(govMeta?.eligibleKeys) ? (govMeta.eligibleKeys as string[]) : null;
    const metaThreshold = typeof govMeta?.threshold === 'string' ? govMeta.threshold : '1';
    const eligibleKeys = authOwners ? authOwners.keys : metaKeys;
    const threshold = authOwners ? authOwners.threshold : metaThreshold;

    if (eligibleKeys !== null && !eligibleKeys.includes(key)) {
      throw new OrgError('SCOPE', 'Voter key is not in authorized vault owners');
    }

    const dupVote = await tx.queryOne<{ voter_key: string }>(
      `SELECT voter_key FROM vote
       WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 AND voter_key = $5`,
      [tenant.org, tenant.network, account, digest, key],
    );
    if (dupVote) {
      throw new OrgError('CONFLICT', 'Duplicate vote from key is rejected');
    }

    await tx.execute(
      `INSERT INTO vote (org_id, network, account, digest, voter_key, witness)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenant.org, tenant.network, account, digest, key, canonicalJson(witness)],
    );

    const cntRow = await tx.queryOne<{ cnt: number | string | bigint }>(
      'SELECT COUNT(*) AS cnt FROM vote WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4',
      [tenant.org, tenant.network, account, digest],
    );
    const voteCount = BigInt(cntRow?.cnt ?? 1);
    const thresholdBig = BigInt(threshold);
    const nextStatus: 'open' | 'approved' = voteCount >= thresholdBig ? 'approved' : 'open';

    if (nextStatus === 'approved') {
      await tx.execute(
        `UPDATE proposal SET status = 'approved'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 AND status = 'open'`,
        [tenant.org, tenant.network, account, digest],
      );
    }

    return {
      kind: 'ok' as const,
      digest,
      key,
      votes: String(voteCount),
      threshold: String(thresholdBig),
      status: nextStatus,
    };
  });

  if (txResult.kind === 'absent') {
    throw new OrgError('ABSENT', 'Proposal not found');
  }
  if (txResult.kind === 'expired') {
    throw new OrgError('CONFLICT', 'Proposal has expired');
  }
  if (txResult.kind === 'invalidated') {
    throw new OrgError('CONFLICT', 'Proposal invalidated by vault rotation or version update');
  }
  if (txResult.kind === 'not_open') {
    throw new OrgError('CONFLICT', `Proposal is ${txResult.status}`);
  }
  return {
    digest: txResult.digest,
    key: txResult.key,
    votes: txResult.votes,
    threshold: txResult.threshold,
    status: txResult.status,
  };
}

export async function listProposals(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown } = {},
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<PageResult<Record<string, unknown>>> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  await authorizeMember(db, tenant, actorUserId, 'proposal:read');
  const limit = parseLimit(query.limit);
  const scopeDesc = { collection: 'proposals', org: tenant.org, network: tenant.network, account };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;
  const nowMs = clock();

  const items = await db.withTenantTx(tenant, async (tx) => {
    await tx.execute(
      `UPDATE proposal SET status = 'expired'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND status = 'open' AND expiry <= $4`,
      [tenant.org, tenant.network, account, nowMs],
    );
    const rows = afterId
      ? await tx.query<{ digest: string; action: string | Action; expiry: number | string | bigint; status: string }>(
          `SELECT digest, action, expiry, status FROM proposal
           WHERE org_id = $1 AND network = $2 AND account = $3 AND digest > $4
           ORDER BY digest ASC LIMIT $5`,
          [tenant.org, tenant.network, account, afterId, limit + 1],
        )
      : await tx.query<{ digest: string; action: string | Action; expiry: number | string | bigint; status: string }>(
          `SELECT digest, action, expiry, status FROM proposal
           WHERE org_id = $1 AND network = $2 AND account = $3
           ORDER BY digest ASC LIMIT $4`,
          [tenant.org, tenant.network, account, limit + 1],
        );

    const out: Record<string, unknown>[] = [];
    for (const r of rows) {
      const voteRows = await tx.query<{ voter_key: string }>(
        'SELECT voter_key FROM vote WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 ORDER BY voter_key ASC',
        [tenant.org, tenant.network, account, r.digest],
      );
      out.push({
        id: r.digest,
        digest: r.digest,
        action: parseJsonColumn<Action>(r.action),
        expiry: String(r.expiry),
        status: r.status,
        votes: voteRows.map((v) => v.voter_key),
      });
    }
    return out;
  });

  return paginateRows(items, limit, (r) => String(r.id), cursorKey, scopeDesc);
}

export async function executeProposal(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  digestInput: string,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{ digest: string; status: 'executed'; invalidatedProposals: number }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const digest = assertHex32(digestInput, 'digest');
  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');
  const nowMs = clock();

  const res = await db.withTenantTx(tenant, async (tx) => {
    const prop = await tx.queryOne<{ status: string; expiry: number | string | bigint; action: string | Action }>(
      'SELECT status, expiry, action FROM proposal WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4',
      [tenant.org, tenant.network, account, digest],
    );
    if (!prop) {
      return { kind: 'absent' as const };
    }
    if ((prop.status === 'open' || prop.status === 'approved') && BigInt(prop.expiry) <= nowMs) {
      await tx.execute(
        `UPDATE proposal SET status = 'expired'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4`,
        [tenant.org, tenant.network, account, digest],
      );
      return { kind: 'expired' as const };
    }
    if (prop.status !== 'approved') {
      return { kind: 'not_approved' as const, status: prop.status };
    }
    const parsedAction = parseJsonColumn<Action>(prop.action);
    const changed = await tx.execute(
      `UPDATE proposal SET status = 'executed'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4 AND status = 'approved'`,
      [tenant.org, tenant.network, account, digest],
    );
    if (changed !== 1) {
      return { kind: 'not_approved' as const, status: prop.status };
    }

    let invalidated = 0;
    if (parsedAction.name === 'Rotate' || parsedAction.name === 'Finish' || parsedAction.name === 'Configure') {
      invalidated = await tx.execute(
        `UPDATE proposal SET status = 'invalidated'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND digest <> $4 AND status IN ('open', 'approved')`,
        [tenant.org, tenant.network, account, digest],
      );
      const vaultRow = await tx.queryOne<{ version: number | string | bigint; manifest: string | Record<string, unknown> }>(
        'SELECT version, manifest FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
        [tenant.org, tenant.network, account],
      );
      if (vaultRow) {
        const nextVer = BigInt(vaultRow.version) + 1n;
        const manifestObj = parseJsonColumn<Record<string, unknown>>(vaultRow.manifest);
        const nextManifest = parsedAction.name === 'Rotate'
          ? { ...manifestObj, owners: parsedAction.owners }
          : manifestObj;
        await tx.execute(
          'UPDATE vault SET version = $4, manifest = $5 WHERE org_id = $1 AND network = $2 AND account = $3',
          [tenant.org, tenant.network, account, nextVer, canonicalJson(nextManifest)],
        );
      }
    }

    return { kind: 'ok' as const, invalidated };
  });

  if (res.kind === 'absent') {
    throw new OrgError('ABSENT', 'Proposal not found');
  }
  if (res.kind === 'expired') {
    throw new OrgError('CONFLICT', 'Proposal has expired');
  }
  if (res.kind === 'not_approved') {
    throw new OrgError('CONFLICT', `Proposal status ${res.status} is not approved`);
  }
  return { digest, status: 'executed', invalidatedProposals: res.invalidated };
}

export async function cancelProposal(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  digestInput: string,
): Promise<{ digest: string; status: 'cancelled' }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const digest = assertHex32(digestInput, 'digest');
  await authorizeMember(db, tenant, actorUserId, 'proposal:create');

  await db.withTenantTx(tenant, async (tx) => {
    const prop = await tx.queryOne<{ status: string }>(
      'SELECT status FROM proposal WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4',
      [tenant.org, tenant.network, account, digest],
    );
    if (!prop) {
      throw new OrgError('ABSENT', 'Proposal not found');
    }
    if (prop.status !== 'open' && prop.status !== 'approved') {
      throw new OrgError('CONFLICT', `Cannot cancel proposal in status ${prop.status}`);
    }
    await tx.execute(
      `UPDATE proposal SET status = 'cancelled'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4`,
      [tenant.org, tenant.network, account, digest],
    );
  });

  return { digest, status: 'cancelled' };
}

export async function rotateVaultOwners(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  input: unknown,
): Promise<{ account: string; version: string; invalidatedProposals: number }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const body = assertPlainRecord(
    input,
    ['expectedVersion', 'owners', 'nextVersion'],
    ['expectedVersion', 'owners'],
    'vaultOwnerRotate',
  );
  const expectedVersion = assertNonNegAmount(body.expectedVersion, 'expectedVersion');
  const owners = parseOwnersShape(body.owners);
  if (!owners) {
    throw new OrgError('INVALID', 'owners must contain valid threshold and 1..5 keys');
  }
  const nextVersion = body.nextVersion !== undefined
    ? assertNonNegAmount(body.nextVersion, 'nextVersion')
    : String(BigInt(expectedVersion) + 1n);
  if (BigInt(nextVersion) <= BigInt(expectedVersion)) {
    throw new OrgError('CONFLICT', 'nextVersion must advance vault version');
  }

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  return db.withTenantTx(tenant, async (tx) => {
    const existing = await tx.queryOne<{ version: number | string | bigint; manifest: string | Record<string, unknown> }>(
      'SELECT version, manifest FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    if (!existing) {
      throw new OrgError('ABSENT', 'Vault not found');
    }
    if (BigInt(existing.version) !== BigInt(expectedVersion)) {
      throw new OrgError('CONFLICT', 'Vault version compare-and-swap mismatch');
    }
    const manifestObj = parseJsonColumn<Record<string, unknown>>(existing.manifest);
    const updatedManifest = canonicalJson({ ...manifestObj, owners });
    const changed = await tx.execute(
      `UPDATE vault SET version = $5, manifest = $6
       WHERE org_id = $1 AND network = $2 AND account = $3 AND version = $4`,
      [tenant.org, tenant.network, account, BigInt(expectedVersion), BigInt(nextVersion), updatedManifest],
    );
    if (changed !== 1) {
      throw new OrgError('CONFLICT', 'Vault version compare-and-swap conflict');
    }
    const invalidatedProposals = await tx.execute(
      `UPDATE proposal SET status = 'invalidated'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND status IN ('open', 'approved')`,
      [tenant.org, tenant.network, account],
    );
    return { account, version: nextVersion, invalidatedProposals };
  });
}

export async function recordPolicySnapshot(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  input: unknown,
): Promise<{ account: string; version: string; invalidatedProposals: number }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const body = assertPlainRecord(input, ['version', 'state', 'point'], ['version', 'state', 'point'], 'policySnapshot');
  const version = assertNonNegAmount(body.version, 'version');
  let validState: State;
  try {
    validState = stateCodec(body.state);
  } catch {
    throw new OrgError('INVALID', 'Invalid V2 State');
  }
  const pointRec = assertPlainRecord(body.point, ['slot', 'block'], ['slot', 'block'], 'point');
  const slot = assertNonNegAmount(pointRec.slot, 'point.slot');
  const block = assertHex32(pointRec.block, 'point.block');
  const pointJson = canonicalJson({ block, slot });

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  return db.withTenantTx(tenant, async (tx) => {
    const vaultRow = await tx.queryOne<{ version: number | string | bigint }>(
      'SELECT version FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    if (!vaultRow) {
      throw new OrgError('ABSENT', 'Vault not found');
    }
    await tx.execute(
      `INSERT INTO policy (org_id, network, account, version, state, point)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenant.org, tenant.network, account, BigInt(version), canonicalJson(validState), pointJson],
    );
    const invalidatedProposals = await tx.execute(
      `UPDATE proposal SET status = 'invalidated'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND status IN ('open', 'approved')`,
      [tenant.org, tenant.network, account],
    );
    return { account, version, invalidatedProposals };
  });
}

export async function advanceCanonicalBlock(
  db: DbAdapter,
  input: unknown,
): Promise<{ network: string; slot: string; block: string; parent: string }> {
  const body = assertPlainRecord(input, ['network', 'slot', 'block', 'parent'], ['network', 'slot', 'block', 'parent'], 'cursorBlock');
  const network = assertHex32(body.network, 'network');
  const slot = assertNonNegAmount(body.slot, 'slot');
  const block = assertHex32(body.block, 'block');
  const parent = assertHex32(body.parent, 'parent');
  const slotBig = BigInt(slot);

  await db.withAdminTx(async (tx) => {
    const cur = await tx.queryOne<{ slot: number | string | bigint; block: string; parent: string }>(
      'SELECT slot, block, parent FROM cursor WHERE network = $1',
      [network],
    );
    if (cur) {
      if (cur.block === block) {
        if (BigInt(cur.slot) !== slotBig || cur.parent !== parent) {
          throw new OrgError('CONFLICT', 'Conflicting cursor attributes for existing tip block');
        }
        return;
      }
      if (cur.block !== parent) {
        throw new OrgError('CONFLICT', 'Block parent does not match canonical cursor tip; rollback required');
      }
      if (slotBig <= BigInt(cur.slot)) {
        throw new OrgError('CONFLICT', 'Canonical block slot cannot regress');
      }
    }

    const existingBlock = await tx.queryOne<{ slot: number | string | bigint; parent: string }>(
      'SELECT slot, parent FROM block_map WHERE network = $1 AND block = $2',
      [network, block],
    );
    if (existingBlock) {
      if (BigInt(existingBlock.slot) !== slotBig || existingBlock.parent !== parent) {
        throw new OrgError('CONFLICT', 'Block map conflict for block hash');
      }
      await tx.execute(
        'UPDATE block_map SET canonical = TRUE WHERE network = $1 AND block = $2',
        [network, block],
      );
    } else {
      await tx.execute(
        'INSERT INTO block_map (network, block, slot, parent, canonical) VALUES ($1, $2, $3, $4, TRUE)',
        [network, block, slotBig, parent],
      );
    }

    await tx.execute(
      `INSERT INTO cursor (network, slot, block, parent)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (network)
       DO UPDATE SET slot = EXCLUDED.slot, block = EXCLUDED.block, parent = EXCLUDED.parent`,
      [network, slotBig, block, parent],
    );
  });

  return { network, slot, block, parent };
}

export async function recordJournalLegs(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  legsInput: unknown,
): Promise<{ inserted: number }> {
  const tenant = validateTenantScope(tenantInput);
  if (!Array.isArray(legsInput) || legsInput.length === 0 || legsInput.length > 200) {
    throw new OrgError('INVALID', 'legs must be an array of 1..200 journal entries');
  }
  const validated = legsInput.map((item) => {
    const rec = assertPlainRecord(
      item,
      ['account', 'tx', 'outputIndex', 'asset', 'leg', 'block', 'q', 'direction', 'category'],
      ['account', 'tx', 'outputIndex', 'asset', 'leg', 'block', 'q', 'direction', 'category'],
      'journalLeg',
    );
    const account = assertKeyHex(rec.account, 'account');
    const txHash = assertHex32(rec.tx, 'tx');
    const outputIndex = assertNonNegAmount(rec.outputIndex, 'outputIndex');
    if (BigInt(outputIndex) > 99999n) {
      throw new OrgError('INVALID', 'outputIndex exceeds 99999');
    }
    const assetVal = assertAsset(rec.asset);
    if (typeof rec.leg !== 'string' || rec.leg.trim().length < 1 || rec.leg.trim().length > 64) {
      throw new OrgError('INVALID', 'leg must be 1..64 characters');
    }
    const block = assertHex32(rec.block, 'block');
    const q = assertNonNegAmount(rec.q, 'q');
    if (rec.direction !== 'credit' && rec.direction !== 'debit') {
      throw new OrgError('INVALID', 'direction must be credit or debit');
    }
    if (typeof rec.category !== 'string' || !JOURNAL_CATEGORIES.has(rec.category)) {
      throw new OrgError('INVALID', 'Invalid journal category');
    }
    return {
      account,
      tx: txHash,
      outputIndex: Number(outputIndex),
      assetJson: canonicalJson(assetVal),
      leg: rec.leg.trim(),
      block,
      q: BigInt(q),
      direction: rec.direction,
      category: rec.category,
    };
  });

  await authorizeMember(db, tenant, actorUserId, 'job:manage');

  await db.withTenantTx(tenant, async (tx) => {
    for (const leg of validated) {
      const blk = await tx.queryOne<{ canonical: number | boolean }>(
        'SELECT canonical FROM block_map WHERE network = $1 AND block = $2',
        [tenant.network, leg.block],
      );
      if (!blk || !(blk.canonical === true || blk.canonical === 1)) {
        throw new OrgError('CONFLICT', `Block ${leg.block} is absent or non-canonical`);
      }
      await tx.execute(
        `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)`,
        [
          tenant.org,
          tenant.network,
          leg.account,
          leg.tx,
          leg.outputIndex,
          leg.assetJson,
          leg.leg,
          leg.block,
          leg.q,
          leg.direction,
          leg.category,
        ],
      );
    }
  });

  return { inserted: validated.length };
}

async function computeVaultSnapshotFromSession(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
): Promise<VaultSnapshotSummary> {
  const rows = await tx.query<{
    asset: string | Asset;
    q: number | string | bigint;
    direction: string;
    category: string;
    canonical: number | boolean;
  }>(
    `SELECT asset, q, direction, category, canonical
     FROM journal
     WHERE org_id = $1 AND network = $2 AND account = $3`,
    [tenant.org, tenant.network, account],
  );

  let canonicalLegs = 0;
  let orphanLegs = 0;
  const byAsset = new Map<
    string,
    { asset: Asset; free: bigint; locked: bigint; fees: bigint; funded: bigint; spent: bigint }
  >();

  for (const r of rows) {
    const isCan = r.canonical === true || r.canonical === 1;
    if (!isCan) {
      orphanLegs += 1;
      continue;
    }
    canonicalLegs += 1;
    const assetVal = assertAsset(parseJsonColumn<unknown>(r.asset));
    const key = `${assetVal.policy}:${assetVal.name}`;
    const entry = byAsset.get(key) ?? {
      asset: assetVal,
      free: 0n,
      locked: 0n,
      fees: 0n,
      funded: 0n,
      spent: 0n,
    };
    const qBig = BigInt(r.q);
    const isLock = r.category === 'payroll' || r.category === 'campaign' || r.category === 'reserve';

    if (r.direction === 'credit') {
      if (isLock) {
        entry.locked += qBig;
      } else {
        entry.free += qBig;
      }
      if (r.category === 'fund') entry.funded += qBig;
    } else {
      if (isLock) {
        entry.locked = entry.locked >= qBig ? entry.locked - qBig : 0n;
      } else {
        entry.free -= qBig;
      }
      if (r.category === 'pay') entry.spent += qBig;
      if (r.category === 'fee') entry.fees += qBig;
    }
    byAsset.set(key, entry);
  }

  const projRows = await tx.query<{ op_id: string; receipt: string | Record<string, unknown> }>(
    'SELECT op_id, receipt FROM projection WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY version ASC',
    [tenant.org, tenant.network, account],
  );
  const rolledBackOperations: string[] = [];
  for (const pr of projRows) {
    const parsed = parseJsonColumn<Record<string, unknown>>(pr.receipt);
    const pt = parsed.point && typeof parsed.point === 'object' ? (parsed.point as Record<string, unknown>) : null;
    const blkHash = pt && typeof pt.block === 'string' ? pt.block : null;
    if (blkHash && /^[a-f0-9]{64}$/.test(blkHash)) {
      const bm = await tx.queryOne<{ canonical: number | boolean }>(
        'SELECT canonical FROM block_map WHERE network = $1 AND block = $2',
        [tenant.network, blkHash],
      );
      if (bm && !(bm.canonical === true || bm.canonical === 1)) {
        rolledBackOperations.push(pr.op_id);
      }
    }
  }

  const assets: VaultSnapshotAsset[] = Array.from(byAsset.entries())
    .sort((a, b) => compareAsciiId(a[0], b[0]))
    .map(([, v]) => ({
      asset: v.asset,
      free: String(v.free),
      locked: String(v.locked),
      fees: String(v.fees),
      funded: String(v.funded),
      spent: String(v.spent),
    }));

  return {
    org: tenant.org,
    network: tenant.network,
    account,
    canonicalLegs: String(canonicalLegs),
    orphanLegs: String(orphanLegs),
    assets,
    rolledBackOperations,
  };
}

export async function rebuildVaultSnapshot(
  db: DbAdapter,
  tenantInput: TenantScope,
  accountInput: string,
): Promise<VaultSnapshotSummary> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  return db.withTenantTx(tenant, (tx) => computeVaultSnapshotFromSession(tx, tenant, account));
}

export async function rollbackToCommonParent(
  db: DbAdapter,
  input: unknown,
): Promise<RollbackReport> {
  const body = assertPlainRecord(input, ['network', 'commonSlot', 'commonBlock'], ['network', 'commonSlot', 'commonBlock'], 'rollback');
  const network = assertHex32(body.network, 'network');
  const commonSlot = assertNonNegAmount(body.commonSlot, 'commonSlot');
  const commonBlock = assertHex32(body.commonBlock, 'commonBlock');
  const commonSlotBig = BigInt(commonSlot);

  return db.withAdminTx(async (tx) => {
    const parentRow = await tx.queryOne<{ slot: number | string | bigint; block: string; parent: string }>(
      'SELECT slot, block, parent FROM block_map WHERE network = $1 AND block = $2',
      [network, commonBlock],
    );
    if (!parentRow || BigInt(parentRow.slot) !== commonSlotBig) {
      throw new OrgError('ABSENT', 'Common parent block not found at specified slot');
    }

    await tx.execute(
      'UPDATE block_map SET canonical = TRUE WHERE network = $1 AND block = $2',
      [network, commonBlock],
    );

    const orphanedBlocks = await tx.execute(
      `UPDATE block_map
       SET canonical = FALSE
       WHERE network = $1
         AND canonical = TRUE
         AND (slot > $2 OR (slot = $2 AND block <> $3))`,
      [network, commonSlotBig, commonBlock],
    );

    const affectedVaults = await tx.query<{ org_id: string; account: string }>(
      `SELECT DISTINCT j.org_id, j.account
       FROM journal j
       JOIN block_map b ON b.network = j.network AND b.block = j.block
       WHERE j.network = $1 AND b.canonical = FALSE`,
      [network],
    );

    const orphanedJournalLegs = await tx.execute(
      `UPDATE journal
       SET canonical = FALSE
       WHERE network = $1
         AND canonical = TRUE
         AND block IN (
           SELECT block FROM block_map WHERE network = $1 AND canonical = FALSE
         )`,
      [network],
    );

    await tx.execute(
      `INSERT INTO cursor (network, slot, block, parent)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (network)
       DO UPDATE SET slot = EXCLUDED.slot, block = EXCLUDED.block, parent = EXCLUDED.parent`,
      [network, commonSlotBig, commonBlock, parentRow.parent],
    );

    const snapshots: VaultSnapshotSummary[] = [];
    for (const v of affectedVaults) {
      const tenant = { org: v.org_id, network };
      const snap = await computeVaultSnapshotFromSession(tx, tenant, v.account);
      snapshots.push(snap);
      const snapJson = canonicalJson(snap);
      await tx.execute(
        `INSERT INTO page_metadata (org_id, network, page, id, version, record)
         VALUES ($1, $2, 'overview', $3, 1, $4)
         ON CONFLICT (org_id, network, page, id)
         DO UPDATE SET version = page_metadata.version + 1, record = EXCLUDED.record`,
        [v.org_id, network, `snapshot:${v.account}`, snapJson],
      );
    }

    return {
      network,
      commonSlot,
      commonBlock,
      orphanedBlocks,
      orphanedJournalLegs,
      snapshots,
    };
  });
}

export function createOutboxRelayRunner(options: OutboxRelayRunnerOptions) {
  return {
    async runOnce(): Promise<OutboxRelayReport> {
      const pending = [...(await options.readOutbox())];
      pending.sort((a, b) => {
        const keyA = `${a.scope.network}:${a.scope.org}:${a.scope.account}`;
        const keyB = `${b.scope.network}:${b.scope.org}:${b.scope.account}`;
        if (keyA !== keyB) return compareAsciiId(keyA, keyB);
        const vA = BigInt(a.version);
        const vB = BigInt(b.version);
        return vA < vB ? -1 : vA > vB ? 1 : 0;
      });

      const acked: Array<{ event: string; acknowledgedVersion: string }> = [];
      const haltedVaults: Array<{ account: string; event: string; version: string; reason: string }> = [];
      const haltedSet = new Set<string>();

      for (const row of pending) {
        const vaultKey = `${row.scope.network}:${row.scope.org}:${row.scope.account}`;
        if (haltedSet.has(vaultKey)) {
          continue;
        }
        try {
          const ackedVer = await options.project(row.scope, row.event, row.version, row.op);
          if (BigInt(ackedVer) >= BigInt(row.version)) {
            await options.ackOutbox(row.event, ackedVer);
            acked.push({ event: row.event, acknowledgedVersion: ackedVer });
          } else {
            haltedSet.add(vaultKey);
            haltedVaults.push({
              account: row.scope.account,
              event: row.event,
              version: row.version,
              reason: `Acknowledged version ${ackedVer} < expected ${row.version}`,
            });
          }
        } catch (err) {
          haltedSet.add(vaultKey);
          haltedVaults.push({
            account: row.scope.account,
            event: row.event,
            version: row.version,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return { acked, haltedVaults };
    },
  };
}

export async function listVaultExpenses(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown } = {},
): Promise<PageResult<{ readonly id: string; readonly op: string; readonly category: string; readonly status: string }>> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  await authorizeMember(db, tenant, actorUserId, 'expense:read', account);
  const limit = parseLimit(query.limit);
  const scopeDesc = { collection: 'expenses', org: tenant.org, network: tenant.network, account };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const rows = await db.withTenantTx(tenant, async (tx) => {
    if (afterId) {
      return tx.query<{ id: string; op_id: string; category: string; status: string }>(
        `SELECT id, op_id, category, status FROM expense
         WHERE org_id = $1 AND network = $2 AND account = $3 AND id > $4
         ORDER BY id ASC LIMIT $5`,
        [tenant.org, tenant.network, account, afterId, limit + 1],
      );
    }
    return tx.query<{ id: string; op_id: string; category: string; status: string }>(
      `SELECT id, op_id, category, status FROM expense
       WHERE org_id = $1 AND network = $2 AND account = $3
       ORDER BY id ASC LIMIT $4`,
      [tenant.org, tenant.network, account, limit + 1],
    );
  });

  const mapped = rows.map((r) => ({
    id: r.id,
    op: r.op_id,
    category: r.category,
    status: r.status,
  }));
  return paginateRows(mapped, limit, (r) => r.id, cursorKey, scopeDesc);
}
