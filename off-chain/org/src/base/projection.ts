import { randomUUID } from 'node:crypto';
import { operation, scope } from '@warppact/contracts-v2';
import type { Operation, Organization, Scope } from '@warppact/contracts-v2';
import {
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertPositiveAmount,
  assertUuidV4,
  canonicalJson,
  sha256Hex,
  validateGrantRecord,
} from './crypto.ts';
import type { Grant } from './crypto.ts';
import {
  assertAgentStatus,
  normalizeWalletVerb,
  parseJsonColumn,
} from './credentials.ts';
import type { AgentStatus, WalletVerb } from './credentials.ts';
import { OrgError } from './errors.ts';
import type { DbAdapter, TenantScope } from './migrations.ts';
import { decodeCursor, paginateRows, parseLimit } from './pagination.ts';
import type { PageResult } from './pagination.ts';
import { authorizeMember, validateTenantScope } from './rbac.ts';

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
