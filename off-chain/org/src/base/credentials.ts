import { randomBytes, randomUUID } from 'node:crypto';
import type { Scope } from '@warppact/contracts-v2';
import {
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertUuidV4,
  canonicalJson,
  hmacSha256Hex,
  timingSafeEqualHex,
  validateGrantRecord,
} from './crypto.ts';
import type { Grant } from './crypto.ts';
import { OrgError } from './errors.ts';
import type { DbAdapter, TenantScope } from './migrations.ts';
import { authorizeMember, validateTenantScope } from './rbac.ts';
import type { RbacPermission } from './rbac.ts';

export const AGENT_STATUSES = [
  'registered',
  'provisioned',
  'active',
  'suspended',
  'revoked',
  'retired',
] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const WALLET_VERBS = [
  'select',
  'balance',
  'permissions',
  'preview',
  'pay',
  'status',
  'receipt',
] as const;

export type WalletVerb = (typeof WALLET_VERBS)[number];

const ALLOWED_TRANSITIONS: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = {
  registered: ['provisioned', 'revoked', 'retired'],
  provisioned: ['active', 'suspended', 'revoked', 'retired'],
  active: ['suspended', 'revoked', 'retired'],
  suspended: ['active', 'revoked', 'retired'],
  revoked: ['retired'],
  retired: [],
};

const CRED_TOKEN_RE = /^Bearer (wp2\.([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.[A-Za-z0-9_-]{43})$/;

export function normalizeWalletVerb(verb: unknown): WalletVerb {
  if (typeof verb !== 'string' || verb.length === 0) {
    throw new OrgError('INVALID', 'verb must be a non-empty string');
  }
  const normalized = verb.startsWith('wallet.') ? verb.slice('wallet.'.length) : verb;
  if (!(WALLET_VERBS as readonly string[]).includes(normalized)) {
    throw new OrgError('SCOPE', `Verb ${verb} is not permitted for wallet agents`);
  }
  return normalized as WalletVerb;
}

export function assertAgentStatus(input: unknown): AgentStatus {
  if (typeof input !== 'string' || !(AGENT_STATUSES as readonly string[]).includes(input)) {
    throw new OrgError('INVALID', 'Invalid agent status');
  }
  return input as AgentStatus;
}

function parseVerbs(input: unknown): readonly WalletVerb[] {
  if (input === undefined) {
    return WALLET_VERBS;
  }
  if (!Array.isArray(input) || input.length === 0 || input.length > WALLET_VERBS.length) {
    throw new OrgError('INVALID', 'verbs must be a non-empty array of wallet verbs');
  }
  const seen = new Set<WalletVerb>();
  for (const item of input) {
    const v = normalizeWalletVerb(item);
    seen.add(v);
  }
  return Array.from(seen);
}

export function parseJsonColumn<T>(raw: unknown): T {
  if (typeof raw === 'string') {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

export async function registerAgent(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  input: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{
  org: string;
  network: string;
  account: string;
  principal: string;
  status: AgentStatus;
  expiry: string;
  verbs: readonly WalletVerb[];
}> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const body = assertPlainRecord(
    input,
    ['principal', 'grant', 'expiry', 'keyHash', 'verbs'],
    ['principal', 'grant', 'expiry', 'keyHash'],
    'agentRegistration',
  );
  const principal = assertUuidV4(body.principal, 'principal');
  const grant = validateGrantRecord(body.grant);
  const expiry = assertNonNegAmount(body.expiry, 'expiry');
  const keyHash = assertHex32(body.keyHash, 'keyHash');
  const verbs = parseVerbs(body.verbs);
  const nowMs = clock();
  if (BigInt(expiry) <= nowMs) {
    throw new OrgError('INVALID', 'Agent expiry must be in the future');
  }

  await authorizeMember(db, tenant, actorUserId, 'agent:register');

  await db.withTenantTx(tenant, async (tx) => {
    const vaultRow = await tx.queryOne<{ account: string }>(
      'SELECT account FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    if (!vaultRow) {
      throw new OrgError('ABSENT', 'Vault not found in tenant');
    }
    const existing = await tx.queryOne<{ principal_id: string }>(
      'SELECT principal_id FROM agent WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4',
      [tenant.org, tenant.network, account, principal],
    );
    if (existing) {
      throw new OrgError('CONFLICT', 'Agent principal already registered on this vault');
    }
    await tx.execute(
      `INSERT INTO agent (org_id, network, account, principal_id, grant_record, status, expiry, key_hash)
       VALUES ($1, $2, $3, $4, $5, 'registered', $6, $7)`,
      [tenant.org, tenant.network, account, principal, canonicalJson(grant), BigInt(expiry), keyHash],
    );
    for (const verb of verbs) {
      await tx.execute(
        'INSERT INTO agent_verb (org_id, network, account, principal_id, verb) VALUES ($1, $2, $3, $4, $5)',
        [tenant.org, tenant.network, account, principal, verb],
      );
    }
  });

  return {
    org: tenant.org,
    network: tenant.network,
    account,
    principal,
    status: 'registered',
    expiry,
    verbs,
  };
}

export async function updateAgentMetadata(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  principalInput: string,
  input: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{ principal: string; status: AgentStatus; expiry: string; verbs: readonly WalletVerb[] }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const principal = assertUuidV4(principalInput, 'principal');
  const body = assertPlainRecord(
    input,
    ['grant', 'expiry', 'keyHash', 'verbs'],
    [],
    'agentMetadataUpdate',
  );
  if (Object.keys(body).length === 0) {
    throw new OrgError('INVALID', 'At least one metadata field must be supplied');
  }

  const nextGrant = body.grant !== undefined ? validateGrantRecord(body.grant) : undefined;
  const nextExpiry = body.expiry !== undefined ? assertNonNegAmount(body.expiry, 'expiry') : undefined;
  const nextKeyHash = body.keyHash !== undefined ? assertHex32(body.keyHash, 'keyHash') : undefined;
  const nextVerbs = body.verbs !== undefined ? parseVerbs(body.verbs) : undefined;
  if (nextExpiry !== undefined && BigInt(nextExpiry) <= clock()) {
    throw new OrgError('INVALID', 'Agent expiry must be in the future');
  }

  await authorizeMember(db, tenant, actorUserId, 'agent:metadata');

  return db.withTenantTx(tenant, async (tx) => {
    const row = await tx.queryOne<{
      grant_record: string | Grant;
      status: string;
      expiry: number | string | bigint;
      key_hash: string;
    }>(
      'SELECT grant_record, status, expiry, key_hash FROM agent WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4',
      [tenant.org, tenant.network, account, principal],
    );
    if (!row) {
      throw new OrgError('ABSENT', 'Agent not found');
    }
    const status = assertAgentStatus(row.status);
    if (status === 'revoked' || status === 'retired') {
      throw new OrgError('CONFLICT', `Cannot update metadata for ${status} agent`);
    }

    const grantJson = nextGrant
      ? canonicalJson(nextGrant)
      : typeof row.grant_record === 'string'
        ? row.grant_record
        : canonicalJson(row.grant_record);
    const expiryVal = nextExpiry ?? String(row.expiry);
    const keyHashVal = nextKeyHash ?? row.key_hash;

    await tx.execute(
      `UPDATE agent SET grant_record = $5, expiry = $6, key_hash = $7
       WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4`,
      [tenant.org, tenant.network, account, principal, grantJson, BigInt(expiryVal), keyHashVal],
    );

    if (nextVerbs) {
      await tx.execute(
        'DELETE FROM agent_verb WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4',
        [tenant.org, tenant.network, account, principal],
      );
      for (const verb of nextVerbs) {
        await tx.execute(
          'INSERT INTO agent_verb (org_id, network, account, principal_id, verb) VALUES ($1, $2, $3, $4, $5)',
          [tenant.org, tenant.network, account, principal, verb],
        );
      }
    }

    const finalVerbRows = await tx.query<{ verb: string }>(
      'SELECT verb FROM agent_verb WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 ORDER BY verb ASC',
      [tenant.org, tenant.network, account, principal],
    );

    return {
      principal,
      status,
      expiry: expiryVal,
      verbs: finalVerbRows.map((r) => r.verb as WalletVerb),
    };
  });
}

export async function provisionCredential(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  principalInput: string,
  input: unknown,
  pepper: Uint8Array,
  options: { clock?: () => bigint; idFactory?: () => string } = {},
): Promise<{ credentialId: string; token: string; expiry: string; status: AgentStatus }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const principal = assertUuidV4(principalInput, 'principal');
  const body = assertPlainRecord(input, ['expiry'], ['expiry'], 'provisionCredential');
  const expiry = assertNonNegAmount(body.expiry, 'expiry');
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const nowMs = clock();
  if (BigInt(expiry) <= nowMs) {
    throw new OrgError('INVALID', 'Credential expiry must be in the future');
  }

  await authorizeMember(db, tenant, actorUserId, 'agent:provision');

  const credId = assertUuidV4((options.idFactory ?? (() => randomUUID()))(), 'credentialId');
  const token = `wp2.${credId}.${randomBytes(32).toString('base64url')}`;
  const tokenHash = hmacSha256Hex(pepper, 'agent-credential', token);

  await db.withTenantTx(tenant, async (tx) => {
    const agentRow = await tx.queryOne<{ status: string }>(
      'SELECT status FROM agent WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4',
      [tenant.org, tenant.network, account, principal],
    );
    if (!agentRow) {
      throw new OrgError('ABSENT', 'Agent not found');
    }
    if (agentRow.status !== 'registered') {
      throw new OrgError('CONFLICT', `Agent in status ${agentRow.status} cannot be newly provisioned; use rotation`);
    }
    await tx.execute(
      `UPDATE agent SET status = 'provisioned'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 AND status = 'registered'`,
      [tenant.org, tenant.network, account, principal],
    );
    await tx.execute(
      `INSERT INTO credential (org_id, network, account, principal_id, id, hash, expiry, revoked)
       VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE)`,
      [tenant.org, tenant.network, account, principal, credId, tokenHash, BigInt(expiry)],
    );
  });

  return {
    credentialId: credId,
    token,
    expiry,
    status: 'provisioned',
  };
}

function permissionForStatusTransition(from: AgentStatus, to: AgentStatus): RbacPermission {
  if (to === 'active') {
    return from === 'suspended' ? 'agent:resume' : 'agent:activate';
  }
  if (to === 'suspended') return 'agent:suspend';
  if (to === 'revoked') return 'agent:revoke';
  if (to === 'retired') return 'agent:retire';
  throw new OrgError('CONFLICT', `Transition to ${to} is not permitted via status endpoint`);
}

export async function transitionAgentStatus(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  principalInput: string,
  nextStatusInput: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{ principal: string; previousStatus: AgentStatus; status: AgentStatus }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const principal = assertUuidV4(principalInput, 'principal');
  const nextStatus = assertAgentStatus(nextStatusInput);
  const nowMs = clock();

  // Verify tenant membership before inspecting agent existence to prevent cross-tenant probing.
  await authorizeMember(db, tenant, actorUserId, 'agent:read');

  const currentRow = await db.withTenantTx(tenant, async (tx) =>
    tx.queryOne<{ status: string }>(
      'SELECT status FROM agent WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4',
      [tenant.org, tenant.network, account, principal],
    ),
  );
  if (!currentRow) {
    throw new OrgError('ABSENT', 'Agent not found');
  }
  const currentStatus = assertAgentStatus(currentRow.status);
  if (currentStatus === nextStatus) {
    // Check mutation permission even on same-state attempt so unauthorized roles get 403 SCOPE.
    const checkPerm: RbacPermission = nextStatus === 'suspended' ? 'agent:suspend'
      : nextStatus === 'revoked' ? 'agent:revoke'
      : nextStatus === 'retired' ? 'agent:retire'
      : 'agent:activate';
    await authorizeMember(db, tenant, actorUserId, checkPerm);
    throw new OrgError('CONFLICT', `Agent is already in status ${nextStatus}`);
  }
  if (!ALLOWED_TRANSITIONS[currentStatus].includes(nextStatus)) {
    throw new OrgError('CONFLICT', `Illegal agent transition ${currentStatus} -> ${nextStatus}`);
  }

  const requiredPerm = permissionForStatusTransition(currentStatus, nextStatus);
  await authorizeMember(db, tenant, actorUserId, requiredPerm);

  await db.withTenantTx(tenant, async (tx) => {
    const changed = await tx.execute(
      `UPDATE agent SET status = $6
       WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 AND status = $5`,
      [tenant.org, tenant.network, account, principal, currentStatus, nextStatus],
    );
    if (changed !== 1) {
      throw new OrgError('CONFLICT', 'Concurrent agent status transition conflict');
    }
    if (nextStatus === 'revoked' || nextStatus === 'retired') {
      await tx.execute(
        `UPDATE credential
         SET revoked = TRUE,
             expiry = CASE WHEN expiry > $5 THEN $5 ELSE expiry END
         WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 AND revoked = FALSE`,
        [tenant.org, tenant.network, account, principal, nowMs],
      );
    }
  });

  return {
    principal,
    previousStatus: currentStatus,
    status: nextStatus,
  };
}

export async function rotateCredential(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  principalInput: string,
  input: unknown,
  pepper: Uint8Array,
  options: { clock?: () => bigint; idFactory?: () => string } = {},
): Promise<{
  previousCredentialIds: readonly string[];
  credentialId: string;
  token: string;
  expiry: string;
}> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const principal = assertUuidV4(principalInput, 'principal');
  const body = assertPlainRecord(
    input,
    ['expiry', 'oldCredentialId', 'newKeyHash'],
    ['expiry'],
    'rotateCredential',
  );
  const newExpiry = assertNonNegAmount(body.expiry, 'expiry');
  const oldCredentialId = body.oldCredentialId !== undefined ? assertUuidV4(body.oldCredentialId, 'oldCredentialId') : null;
  const newKeyHash = body.newKeyHash !== undefined ? assertHex32(body.newKeyHash, 'newKeyHash') : null;
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const nowMs = clock();
  if (BigInt(newExpiry) <= nowMs) {
    throw new OrgError('INVALID', 'Rotated credential expiry must be in the future');
  }

  await authorizeMember(db, tenant, actorUserId, 'agent:rotate');

  const newCredId = assertUuidV4((options.idFactory ?? (() => randomUUID()))(), 'credentialId');
  const newToken = `wp2.${newCredId}.${randomBytes(32).toString('base64url')}`;
  const newTokenHash = hmacSha256Hex(pepper, 'agent-credential', newToken);

  const previousCredentialIds = await db.withTenantTx(tenant, async (tx) => {
    const agentRow = await tx.queryOne<{ status: string }>(
      'SELECT status FROM agent WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4',
      [tenant.org, tenant.network, account, principal],
    );
    if (!agentRow) {
      throw new OrgError('ABSENT', 'Agent not found');
    }
    const status = assertAgentStatus(agentRow.status);
    if (status !== 'provisioned' && status !== 'active') {
      throw new OrgError('CONFLICT', `Cannot rotate credentials while agent is ${status}`);
    }

    const activeCreds = await tx.query<{ id: string }>(
      `SELECT id FROM credential
       WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 AND revoked = FALSE`,
      [tenant.org, tenant.network, account, principal],
    );
    if (activeCreds.length === 0) {
      throw new OrgError('CONFLICT', 'No active credential available to rotate');
    }
    if (oldCredentialId && !activeCreds.some((c) => c.id === oldCredentialId)) {
      throw new OrgError('CONFLICT', 'Specified oldCredentialId is missing or already revoked');
    }

    const expiredIds = activeCreds.map((c) => c.id);
    // Atomically expire and revoke all prior active credentials before issuing the replacement.
    await tx.execute(
      `UPDATE credential
       SET expiry = CASE WHEN expiry > $5 THEN $5 ELSE expiry END,
           revoked = TRUE
       WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 AND revoked = FALSE`,
      [tenant.org, tenant.network, account, principal, nowMs],
    );
    await tx.execute(
      `INSERT INTO credential (org_id, network, account, principal_id, id, hash, expiry, revoked)
       VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE)`,
      [tenant.org, tenant.network, account, principal, newCredId, newTokenHash, BigInt(newExpiry)],
    );
    if (newKeyHash !== null) {
      await tx.execute(
        `UPDATE agent SET key_hash = $5
         WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4`,
        [tenant.org, tenant.network, account, principal, newKeyHash],
      );
    }
    return expiredIds;
  });

  return {
    previousCredentialIds,
    credentialId: newCredId,
    token: newToken,
    expiry: newExpiry,
  };
}

export async function authenticateCredential(
  db: DbAdapter,
  tenantInput: TenantScope,
  accountInput: string,
  principalInput: string,
  authorizationHeader: unknown,
  pepper: Uint8Array,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{
  credentialId: string;
  status: AgentStatus;
  grant: Grant;
  verbs: readonly WalletVerb[];
}> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const principal = assertUuidV4(principalInput, 'principal');

  const match = typeof authorizationHeader === 'string' ? CRED_TOKEN_RE.exec(authorizationHeader) : null;
  if (!match) {
    throw new OrgError('AUTH', 'Valid agent bearer credential required');
  }
  const fullToken = match[1];
  const credId = match[2];
  const presentedHash = hmacSha256Hex(pepper, 'agent-credential', fullToken);
  const nowMs = clock();

  return db.withTenantTx(tenant, async (tx) => {
    const row = await tx.queryOne<{
      hash: string;
      cred_expiry: number | string | bigint;
      revoked: number | boolean;
      agent_status: string;
      agent_expiry: number | string | bigint;
      grant_record: string | Grant;
    }>(
      `SELECT c.hash, c.expiry AS cred_expiry, c.revoked,
              a.status AS agent_status, a.expiry AS agent_expiry, a.grant_record
       FROM credential c
       JOIN agent a
         ON a.org_id = c.org_id
        AND a.network = c.network
        AND a.account = c.account
        AND a.principal_id = c.principal_id
       WHERE c.org_id = $1 AND c.network = $2 AND c.account = $3 AND c.principal_id = $4 AND c.id = $5`,
      [tenant.org, tenant.network, account, principal, credId],
    );

    const zeroHex = '0'.repeat(64);
    const hashOk = timingSafeEqualHex(presentedHash, row ? row.hash : zeroHex);
    const revoked = row ? row.revoked === true || row.revoked === 1 : true;
    const credValid = row !== null && hashOk && !revoked && BigInt(row.cred_expiry) > nowMs;
    if (!credValid) {
      throw new OrgError('AUTH', 'Credential is invalid, expired, or revoked');
    }

    const status = assertAgentStatus(row.agent_status);
    if (status !== 'active') {
      throw new OrgError('SCOPE', `Agent status ${status} is not active`);
    }
    if (BigInt(row.agent_expiry) <= nowMs) {
      throw new OrgError('SCOPE', 'Agent registration has expired');
    }

    const grant = validateGrantRecord(parseJsonColumn<unknown>(row.grant_record));
    const verbRows = await tx.query<{ verb: string }>(
      'SELECT verb FROM agent_verb WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 ORDER BY verb ASC',
      [tenant.org, tenant.network, account, principal],
    );

    return {
      credentialId: credId,
      status,
      grant,
      verbs: verbRows.map((r) => r.verb as WalletVerb),
    };
  });
}

export async function deriveAgentScope(
  db: DbAdapter,
  tenantInput: TenantScope,
  accountInput: string,
  authorizationHeader: unknown,
  pepper: Uint8Array,
  clock: () => bigint = () => BigInt(Date.now()),
): Promise<{
  scope: Scope;
  credentialId: string;
  status: AgentStatus;
  grant: Grant;
  verbs: readonly WalletVerb[];
}> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');

  const match = typeof authorizationHeader === 'string' ? CRED_TOKEN_RE.exec(authorizationHeader) : null;
  if (!match) {
    throw new OrgError('AUTH', 'Valid agent bearer credential required');
  }
  const fullToken = match[1];
  const credId = match[2];
  const presentedHash = hmacSha256Hex(pepper, 'agent-credential', fullToken);
  const nowMs = clock();

  return db.withTenantTx(tenant, async (tx) => {
    const row = await tx.queryOne<{
      account: string;
      principal_id: string;
      hash: string;
      cred_expiry: number | string | bigint;
      revoked: number | boolean;
      agent_status: string;
      agent_expiry: number | string | bigint;
      grant_record: string | Grant;
    }>(
      `SELECT c.account, c.principal_id, c.hash, c.expiry AS cred_expiry, c.revoked,
              a.status AS agent_status, a.expiry AS agent_expiry, a.grant_record
       FROM credential c
       JOIN agent a
         ON a.org_id = c.org_id
        AND a.network = c.network
        AND a.account = c.account
        AND a.principal_id = c.principal_id
       WHERE c.org_id = $1 AND c.network = $2 AND c.id = $3`,
      [tenant.org, tenant.network, credId],
    );

    const zeroHex = '0'.repeat(64);
    const hashOk = timingSafeEqualHex(presentedHash, row ? row.hash : zeroHex);
    const revoked = row ? row.revoked === true || row.revoked === 1 : true;
    const credValid = row !== null && hashOk && !revoked && BigInt(row.cred_expiry) > nowMs;
    if (!credValid) {
      throw new OrgError('AUTH', 'Credential is invalid, expired, or revoked');
    }

    if (row.account !== account) {
      throw new OrgError('SCOPE', 'Agent credential is not scoped to target vault');
    }

    const status = assertAgentStatus(row.agent_status);
    if (status !== 'active') {
      throw new OrgError('SCOPE', `Agent status ${status} is not active`);
    }
    if (BigInt(row.agent_expiry) <= nowMs) {
      throw new OrgError('SCOPE', 'Agent registration has expired');
    }

    const grant = validateGrantRecord(parseJsonColumn<unknown>(row.grant_record));
    const verbRows = await tx.query<{ verb: string }>(
      'SELECT verb FROM agent_verb WHERE org_id = $1 AND network = $2 AND account = $3 AND principal_id = $4 ORDER BY verb ASC',
      [tenant.org, tenant.network, row.account, row.principal_id],
    );

    return {
      scope: {
        network: tenant.network,
        org: tenant.org,
        account: row.account,
        principal: row.principal_id,
      },
      credentialId: credId,
      status,
      grant,
      verbs: verbRows.map((r) => r.verb as WalletVerb),
    };
  });
}
