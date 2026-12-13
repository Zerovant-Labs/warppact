import { randomUUID } from 'node:crypto';
import {
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertUuidV4,
  canonicalJson,
} from './crypto.ts';
import { OrgError } from './errors.ts';
import type { DbAdapter, TenantScope } from './migrations.ts';

export const ORG_ROLES = [
  'owner',
  'treasury_admin',
  'finance',
  'department_manager',
  'developer',
  'operator',
  'auditor',
] as const;

export type OrgRole = (typeof ORG_ROLES)[number];

export const MEMBER_STATUSES = ['invited', 'active', 'suspended', 'revoked'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const VAULT_TYPES = ['dedicated', 'default', 'shared', 'treasury', 'child'] as const;
export type VaultType = (typeof VAULT_TYPES)[number];

export type RbacPermission =
  | 'org:read'
  | 'org:manage_members'
  | 'vault:read'
  | 'vault:write_metadata'
  | 'proposal:read'
  | 'proposal:create'
  | 'proposal:vote'
  | 'expense:read'
  | 'expense:manage_assigned'
  | 'agent:read'
  | 'agent:register'
  | 'agent:metadata'
  | 'agent:provision'
  | 'agent:rotate'
  | 'agent:activate'
  | 'agent:suspend'
  | 'agent:resume'
  | 'agent:revoke'
  | 'agent:retire'
  | 'developer:tools'
  | 'health:read'
  | 'report:read'
  | 'report:export'
  | 'job:read'
  | 'job:manage';

const ALL_PERMISSIONS: readonly RbacPermission[] = [
  'org:read',
  'org:manage_members',
  'vault:read',
  'vault:write_metadata',
  'proposal:read',
  'proposal:create',
  'proposal:vote',
  'expense:read',
  'expense:manage_assigned',
  'agent:read',
  'agent:register',
  'agent:metadata',
  'agent:provision',
  'agent:rotate',
  'agent:activate',
  'agent:suspend',
  'agent:resume',
  'agent:revoke',
  'agent:retire',
  'developer:tools',
  'health:read',
  'report:read',
  'report:export',
  'job:read',
  'job:manage',
];

export const ROLE_MATRIX: Readonly<Record<OrgRole, ReadonlySet<RbacPermission>>> = {
  owner: new Set(ALL_PERMISSIONS),
  treasury_admin: new Set([
    'org:read',
    'vault:read',
    'vault:write_metadata',
    'proposal:read',
    'proposal:create',
    'expense:read',
    'agent:read',
    'report:read',
  ]),
  finance: new Set([
    'org:read',
    'vault:read',
    'proposal:read',
    'proposal:vote',
    'expense:read',
    'report:read',
    'report:export',
  ]),
  department_manager: new Set([
    'org:read',
    'vault:read',
    'expense:read',
    'expense:manage_assigned',
  ]),
  developer: new Set([
    'org:read',
    'vault:read',
    'agent:read',
    'agent:register',
    'agent:metadata',
    'agent:provision',
    'agent:rotate',
    'agent:activate',
    'developer:tools',
  ]),
  operator: new Set([
    'org:read',
    'vault:read',
    'proposal:read',
    'agent:read',
    'agent:suspend',
    'agent:resume',
    'agent:revoke',
    'health:read',
    'job:read',
    'job:manage',
  ]),
  auditor: new Set([
    'org:read',
    'vault:read',
    'proposal:read',
    'expense:read',
    'agent:read',
    'health:read',
    'report:read',
    'report:export',
    'job:read',
  ]),
};

export type MemberContext = {
  readonly org: string;
  readonly network: string;
  readonly userId: string;
  readonly role: OrgRole;
  readonly status: MemberStatus;
};

export function assertOrgRole(input: unknown): OrgRole {
  if (typeof input !== 'string' || !(ORG_ROLES as readonly string[]).includes(input)) {
    throw new OrgError('INVALID', 'Invalid organization role');
  }
  return input as OrgRole;
}

export function assertMemberStatus(input: unknown): MemberStatus {
  if (typeof input !== 'string' || !(MEMBER_STATUSES as readonly string[]).includes(input)) {
    throw new OrgError('INVALID', 'Invalid member status');
  }
  return input as MemberStatus;
}

export function assertVaultType(input: unknown): VaultType {
  if (typeof input !== 'string' || !(VAULT_TYPES as readonly string[]).includes(input)) {
    throw new OrgError('INVALID', 'Invalid vault type');
  }
  return input as VaultType;
}

export function validateTenantScope(tenant: unknown): TenantScope {
  const obj = assertPlainRecord(tenant, ['org', 'network'], ['org', 'network'], 'tenant');
  return {
    org: assertUuidV4(obj.org, 'org'),
    network: assertHex32(obj.network, 'network'),
  };
}

export async function enrollOrg(
  db: DbAdapter,
  input: unknown,
  callerUserId: string | null | undefined,
  idFactory: () => string = () => randomUUID(),
): Promise<{ org: string; network: string; name: string; owner: string }> {
  if (callerUserId === null || callerUserId === undefined) {
    throw new OrgError('AUTH', 'Authenticated caller required for organization enrollment');
  }
  const userId = assertUuidV4(callerUserId, 'userId');
  const body = assertPlainRecord(input, ['name', 'network'], ['name', 'network'], 'orgEnrollment');
  const network = assertHex32(body.network, 'network');
  if (typeof body.name !== 'string') {
    throw new OrgError('INVALID', 'name must be a string');
  }
  const name = body.name.trim();
  if (name.length < 1 || name.length > 128) {
    throw new OrgError('INVALID', 'name must be 1..128 characters');
  }

  const orgId = assertUuidV4(idFactory(), 'org');
  await db.withTenantTx({ org: orgId, network }, async (tx) => {
    await tx.execute('INSERT INTO org (org_id, network, name) VALUES ($1, $2, $3)', [orgId, network, name]);
    await tx.execute(
      "INSERT INTO member (org_id, network, user_id, role, status) VALUES ($1, $2, $3, 'owner', 'active')",
      [orgId, network, userId],
    );
  });

  return { org: orgId, network, name, owner: userId };
}

export async function authorizeMember(
  db: DbAdapter,
  tenantInput: TenantScope,
  callerUserId: string | null | undefined,
  permission: RbacPermission,
  account?: string,
): Promise<MemberContext> {
  if (callerUserId === null || callerUserId === undefined) {
    throw new OrgError('AUTH', 'Authentication required');
  }
  const tenant = validateTenantScope(tenantInput);
  const userId = assertUuidV4(callerUserId, 'userId');
  const checkedAccount = account !== undefined ? assertKeyHex(account, 'account') : undefined;

  return db.withTenantTx(tenant, async (tx) => {
    const row = await tx.queryOne<{ role: string; status: string }>(
      'SELECT role, status FROM member WHERE org_id = $1 AND network = $2 AND user_id = $3',
      [tenant.org, tenant.network, userId],
    );
    if (!row) {
      throw new OrgError('SCOPE', 'Caller has no membership in target tenant scope');
    }
    const role = assertOrgRole(row.role);
    const status = assertMemberStatus(row.status);
    if (status !== 'active') {
      throw new OrgError('SCOPE', `Membership status ${status} is not active`);
    }
    if (!ROLE_MATRIX[role].has(permission)) {
      throw new OrgError('SCOPE', `Role ${role} is not authorized for ${permission}`);
    }
    if (
      role === 'department_manager' &&
      (permission === 'expense:manage_assigned' || permission === 'expense:read')
    ) {
      if (!checkedAccount) {
        throw new OrgError('SCOPE', 'Department manager requires explicit assigned vault scope');
      }
      const assignment = await tx.queryOne<{ account: string }>(
        'SELECT account FROM member_assignment WHERE org_id = $1 AND network = $2 AND user_id = $3 AND account = $4',
        [tenant.org, tenant.network, userId, checkedAccount],
      );
      if (!assignment) {
        throw new OrgError('SCOPE', 'Department manager is not assigned to this vault');
      }
    }
    return {
      org: tenant.org,
      network: tenant.network,
      userId,
      role,
      status,
    };
  });
}

export async function addMember(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<{ org: string; network: string; userId: string; role: OrgRole; status: MemberStatus }> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(input, ['userId', 'role', 'status'], ['userId', 'role'], 'member');
  const targetUserId = assertUuidV4(body.userId, 'userId');
  const role = assertOrgRole(body.role);
  const status = body.status === undefined ? 'active' : assertMemberStatus(body.status);

  await authorizeMember(db, tenant, actorUserId, 'org:manage_members');

  await db.withTenantTx(tenant, async (tx) => {
    const existing = await tx.queryOne<{ user_id: string }>(
      'SELECT user_id FROM member WHERE org_id = $1 AND network = $2 AND user_id = $3',
      [tenant.org, tenant.network, targetUserId],
    );
    if (existing) {
      throw new OrgError('CONFLICT', 'Member already exists in organization');
    }
    await tx.execute(
      'INSERT INTO member (org_id, network, user_id, role, status) VALUES ($1, $2, $3, $4, $5)',
      [tenant.org, tenant.network, targetUserId, role, status],
    );
  });

  return { org: tenant.org, network: tenant.network, userId: targetUserId, role, status };
}

export async function updateMemberStatus(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  targetUserIdInput: string,
  nextStatusInput: unknown,
): Promise<{ org: string; network: string; userId: string; status: MemberStatus }> {
  const tenant = validateTenantScope(tenantInput);
  const targetUserId = assertUuidV4(targetUserIdInput, 'targetUserId');
  const nextStatus = assertMemberStatus(nextStatusInput);

  await authorizeMember(db, tenant, actorUserId, 'org:manage_members');

  await db.withTenantTx(tenant, async (tx) => {
    const target = await tx.queryOne<{ role: string; status: string }>(
      'SELECT role, status FROM member WHERE org_id = $1 AND network = $2 AND user_id = $3',
      [tenant.org, tenant.network, targetUserId],
    );
    if (!target) {
      throw new OrgError('ABSENT', 'Member not found');
    }
    if (target.role === 'owner' && nextStatus !== 'active') {
      const owners = await tx.query<{ user_id: string }>(
        "SELECT user_id FROM member WHERE org_id = $1 AND network = $2 AND role = 'owner' AND status = 'active'",
        [tenant.org, tenant.network],
      );
      if (owners.length <= 1) {
        throw new OrgError('CONFLICT', 'Cannot deactivate the sole active owner');
      }
    }
    await tx.execute(
      'UPDATE member SET status = $4 WHERE org_id = $1 AND network = $2 AND user_id = $3',
      [tenant.org, tenant.network, targetUserId, nextStatus],
    );
  });

  return { org: tenant.org, network: tenant.network, userId: targetUserId, status: nextStatus };
}

export async function assignDepartmentVault(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  targetUserIdInput: string,
  accountInput: string,
): Promise<{ org: string; network: string; userId: string; account: string }> {
  const tenant = validateTenantScope(tenantInput);
  const targetUserId = assertUuidV4(targetUserIdInput, 'userId');
  const account = assertKeyHex(accountInput, 'account');

  await authorizeMember(db, tenant, actorUserId, 'org:manage_members');

  await db.withTenantTx(tenant, async (tx) => {
    const memberRow = await tx.queryOne<{ role: string }>(
      'SELECT role FROM member WHERE org_id = $1 AND network = $2 AND user_id = $3',
      [tenant.org, tenant.network, targetUserId],
    );
    if (!memberRow) {
      throw new OrgError('ABSENT', 'Member not found');
    }
    if (memberRow.role !== 'department_manager') {
      throw new OrgError('CONFLICT', 'Only department_manager members require vault assignments');
    }
    const vaultRow = await tx.queryOne<{ account: string }>(
      'SELECT account FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    if (!vaultRow) {
      throw new OrgError('ABSENT', 'Vault not found in organization');
    }
    await tx.execute(
      'INSERT INTO member_assignment (org_id, network, user_id, account) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [tenant.org, tenant.network, targetUserId, account],
    );
  });

  return { org: tenant.org, network: tenant.network, userId: targetUserId, account };
}

export async function registerVault(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<{ org: string; network: string; account: string; type: VaultType; version: string }> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(input, ['account', 'type', 'manifest', 'version'], ['account', 'type', 'manifest'], 'vault');
  const account = assertKeyHex(body.account, 'account');
  const vaultType = assertVaultType(body.type);
  const version = body.version === undefined ? '0' : assertNonNegAmount(body.version, 'version');
  if (!body.manifest || typeof body.manifest !== 'object' || Object.getPrototypeOf(body.manifest) !== Object.prototype) {
    throw new OrgError('INVALID', 'manifest must be a plain JSON object');
  }
  const manifestJson = canonicalJson(body.manifest);

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  await db.withTenantTx(tenant, async (tx) => {
    const dup = await tx.queryOne<{ account: string }>(
      'SELECT account FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    if (dup) {
      throw new OrgError('CONFLICT', 'Vault already registered');
    }
    await tx.execute(
      'INSERT INTO vault (org_id, network, account, vault_type, manifest, version) VALUES ($1, $2, $3, $4, $5, $6)',
      [tenant.org, tenant.network, account, vaultType, manifestJson, BigInt(version)],
    );
  });

  return { org: tenant.org, network: tenant.network, account, type: vaultType, version };
}

export async function updateVaultVersionCas(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  expectedVersionInput: string,
  nextVersionInput: string,
  manifestPatch?: Record<string, unknown>,
): Promise<{ account: string; version: string }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const expectedVersion = assertNonNegAmount(expectedVersionInput, 'expectedVersion');
  const nextVersion = assertNonNegAmount(nextVersionInput, 'nextVersion');
  if (BigInt(nextVersion) < BigInt(expectedVersion)) {
    throw new OrgError('CONFLICT', 'Vault version cannot regress');
  }

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  await db.withTenantTx(tenant, async (tx) => {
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
    const manifestJson = manifestPatch
      ? canonicalJson(manifestPatch)
      : typeof existing.manifest === 'string'
        ? existing.manifest
        : canonicalJson(existing.manifest);
    const changed = await tx.execute(
      'UPDATE vault SET version = $5, manifest = $6 WHERE org_id = $1 AND network = $2 AND account = $3 AND version = $4',
      [tenant.org, tenant.network, account, BigInt(expectedVersion), BigInt(nextVersion), manifestJson],
    );
    if (changed !== 1) {
      throw new OrgError('CONFLICT', 'Vault version compare-and-swap failed');
    }
    if (BigInt(nextVersion) > BigInt(expectedVersion)) {
      await tx.execute(
        `UPDATE proposal SET status = 'invalidated'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND status IN ('open', 'approved')`,
        [tenant.org, tenant.network, account],
      );
    }
  });

  return { account, version: nextVersion };
}
