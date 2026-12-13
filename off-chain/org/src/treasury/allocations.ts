import { randomUUID } from 'node:crypto';
import { action as actionCodec, amount as amountCodec } from '@warppact/contracts-v2';
import type { Action, Draft, Engine, Gateway, Point, Read, Scope, Witness } from '@warppact/contracts-v2';
import {
  OrgError,
  assertAsset,
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertPositiveAmount,
  assertRef,
  assertUuidV4,
  authorizeMember,
  canonicalJson,
  decodeCursor,
  paginateRows,
  parseJsonColumn,
  parseLimit,
  rebuildVaultSnapshot,
  sha256Hex,
  validateTenantScope,
} from '../base/index.ts';
import type {
  Asset,
  DbAdapter,
  DbSession,
  FailureCode,
  PageResult,
  TenantScope,
  VaultSnapshotSummary,
} from '../base/index.ts';

const VALID_FAILURE_CODES = new Set<string>([
  'INVALID',
  'AUTH',
  'SCOPE',
  'ABSENT',
  'CONFLICT',
  'POLICY',
  'STALE',
  'UNKNOWN',
]);

export function mapExternalFailure(err: unknown): OrgError {
  if (err instanceof OrgError) {
    return err;
  }
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    const code = (err as { code: string }).code;
    if (VALID_FAILURE_CODES.has(code)) {
      const msg = err instanceof Error ? err.message : 'External dependency failure';
      const retryable = 'retryable' in err ? Boolean((err as { retryable?: unknown }).retryable) : false;
      return new OrgError(code as FailureCode, msg, { retryable });
    }
  }
  return new OrgError('UNKNOWN', err instanceof Error ? err.message : 'External dependency failure');
}

const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ADDRESS_HEX_RE = /^(?:[a-f0-9]{2}){29,128}$/;
const SYSTEM_OBSERVER_PRINCIPAL = '00000000-0000-4000-8000-000000000000';

export const DEPARTMENT_STATUSES = ['active', 'inactive'] as const;
export type DepartmentStatus = (typeof DEPARTMENT_STATUSES)[number];

export const BUDGET_POOL_PERIODS = ['lifetime', 'daily', 'weekly', 'monthly'] as const;
export type BudgetPoolPeriod = (typeof BUDGET_POOL_PERIODS)[number];

export const BUDGET_POOL_STATUSES = ['active', 'frozen', 'closed'] as const;
export type BudgetPoolStatus = (typeof BUDGET_POOL_STATUSES)[number];

export const ALLOCATION_INTENT_STATUSES = [
  'reserved',
  'proposed',
  'submitted',
  'confirmed',
  'reconciliation-required',
  'failed',
  'cancelled',
] as const;
export type AllocationIntentStatus = (typeof ALLOCATION_INTENT_STATUSES)[number];

export interface AllocateBuilder {
  buildAllocate(
    read: Read,
    action: Extract<Action, { name: 'Allocate' }>,
    childAccount: string,
  ): Promise<Draft>;
}

export type GatewayBalancePort = Pick<Gateway, 'get' | 'receipt'> & {
  availableBalance?(
    s: Scope,
    targetAsset: Asset,
  ): Promise<{ readonly confirmed: string; readonly reserved: string; readonly available: string }>;
};

export type TreasuryExecutionDeps = {
  readonly engine?: Pick<Engine, 'read' | 'submit' | 'observe'>;
  readonly independentObserver?: Pick<Engine, 'read' | 'observe'>;
  readonly gateway?: GatewayBalancePort;
  readonly allocateBuilder?: AllocateBuilder;
  readonly clock?: () => bigint;
  readonly scopePrincipal?: string;
};

export type DepartmentRecord = {
  readonly kind: 'department';
  readonly id: string;
  readonly name: string;
  readonly costCenter: string;
  readonly account: string;
  readonly parentAccount: string | null;
  readonly status: DepartmentStatus;
  readonly version: string;
};

export type BudgetPoolRecord = {
  readonly kind: 'budget_pool';
  readonly id: string;
  readonly account: string;
  readonly departmentId: string | null;
  readonly costCenter: string | null;
  readonly asset: Asset;
  readonly allocatedCap: string;
  readonly period: BudgetPoolPeriod;
  readonly status: BudgetPoolStatus;
  readonly version: string;
};

export type AllocationIntentRecord = {
  readonly kind: 'allocation_intent';
  readonly idempotencyKey: string;
  readonly digest: string;
  readonly account: string;
  readonly child: string;
  readonly targetAddress: string;
  readonly datumHash: string;
  readonly asset: Asset;
  readonly q: string;
  readonly ref: string | null;
  readonly nonce: string | null;
  readonly status: AllocationIntentStatus;
  readonly reserved: boolean;
  readonly tx: string | null;
  readonly outputIndex: string | null;
  readonly block: string | null;
  readonly slot: string | null;
  readonly proposalDigest: string | null;
  readonly departmentId: string | null;
  readonly poolId: string | null;
  readonly createdAtMs: string;
  readonly updatedAtMs: string;
  readonly version: string;
};

export type ConfirmedAllocationRow = {
  readonly id: string;
  readonly account: string;
  readonly child: string;
  readonly tx: string;
  readonly outputIndex: string;
  readonly asset: Asset;
  readonly q: string;
};

export type VaultAvailableBreakdown = {
  readonly account: string;
  readonly asset: Asset;
  readonly confirmedJournalFree: string;
  readonly confirmedLocked: string;
  readonly onChainPrincipal: string | null;
  readonly confirmedEffectiveFree: string;
  readonly activeAllocationReserved: string;
  readonly gatewayReserved: string;
  readonly totalReserved: string;
  readonly availableUnallocated: string;
  readonly confidence: 'confirmed' | 'pending' | 'stale';
  readonly point: Point | null;
  readonly observerMatched: boolean | null;
};

export function assertSafeId(input: unknown, field = 'id'): string {
  if (typeof input !== 'string' || !SAFE_ID_RE.test(input)) {
    throw new OrgError('INVALID', `${field} must be 1..64 safe identifier characters`);
  }
  return input;
}

export function assertNonEmptyLabel(input: unknown, field: string, maxLen = 128): string {
  if (typeof input !== 'string') {
    throw new OrgError('INVALID', `${field} must be a string`);
  }
  const trimmed = input.trim();
  if (trimmed.length < 1 || trimmed.length > maxLen) {
    throw new OrgError('INVALID', `${field} must be 1..${maxLen} characters`);
  }
  return trimmed;
}

export function assertAddressHex(input: unknown, field = 'targetAddress'): string {
  if (typeof input !== 'string' || !ADDRESS_HEX_RE.test(input)) {
    throw new OrgError('INVALID', `${field} must be 29..128 bytes lowercase hex`);
  }
  return input;
}

export function sameAsset(a: Asset, b: Asset): boolean {
  return a.policy === b.policy && a.name === b.name;
}

export function assetKey(a: Asset): string {
  return `${a.policy}:${a.name}`;
}

export function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function parseIntString(raw: unknown, field: string): string {
  try {
    return amountCodec(String(raw));
  } catch {
    throw new OrgError('INVALID', `${field} must be a canonical integer string`);
  }
}

export function defaultScopeForAccount(
  tenant: TenantScope,
  account: string,
  principal = SYSTEM_OBSERVER_PRINCIPAL,
): Scope {
  return {
    network: tenant.network,
    org: tenant.org,
    account,
    principal: assertUuidV4(principal, 'principal'),
  };
}

export async function readPageMetadataByPrefix<T extends Record<string, unknown>>(
  tx: DbSession,
  tenant: TenantScope,
  prefix: string,
): Promise<Array<{ readonly id: string; readonly version: bigint; readonly record: T }>> {
  const rows = await tx.query<{
    id: string;
    version: number | string | bigint;
    record: string | T;
  }>(
    `SELECT id, version, record
     FROM page_metadata
     WHERE org_id = $1 AND network = $2 AND page = 'treasury' AND id LIKE $3
     ORDER BY id ASC`,
    [tenant.org, tenant.network, `${prefix}%`],
  );
  return rows.map((r) => ({
    id: r.id,
    version: BigInt(r.version),
    record: parseJsonColumn<T>(r.record),
  }));
}

export async function readOnePageMetadata<T extends Record<string, unknown>>(
  tx: DbSession,
  tenant: TenantScope,
  id: string,
): Promise<{ readonly id: string; readonly version: bigint; readonly record: T } | null> {
  const row = await tx.queryOne<{
    id: string;
    version: number | string | bigint;
    record: string | T;
  }>(
    `SELECT id, version, record
     FROM page_metadata
     WHERE org_id = $1 AND network = $2 AND page = 'treasury' AND id = $3`,
    [tenant.org, tenant.network, id],
  );
  if (!row) return null;
  return {
    id: row.id,
    version: BigInt(row.version),
    record: parseJsonColumn<T>(row.record),
  };
}

export async function writePageMetadataCas(
  tx: DbSession,
  tenant: TenantScope,
  id: string,
  expectedVersion: bigint,
  record: Record<string, unknown>,
): Promise<string> {
  const recordJson = canonicalJson(record);
  if (expectedVersion === 0n) {
    const existing = await tx.queryOne<{ version: number | string | bigint }>(
      `SELECT version FROM page_metadata
       WHERE org_id = $1 AND network = $2 AND page = 'treasury' AND id = $3`,
      [tenant.org, tenant.network, id],
    );
    if (existing) {
      throw new OrgError('CONFLICT', `Treasury record ${id} already exists`);
    }
    await tx.execute(
      `INSERT INTO page_metadata (org_id, network, page, id, version, record)
       VALUES ($1, $2, 'treasury', $3, 1, $4)`,
      [tenant.org, tenant.network, id, recordJson],
    );
    return '1';
  }
  const nextVersion = expectedVersion + 1n;
  const changed = await tx.execute(
    `UPDATE page_metadata
     SET version = $5, record = $6
     WHERE org_id = $1 AND network = $2 AND page = 'treasury' AND id = $3 AND version = $4`,
    [tenant.org, tenant.network, id, expectedVersion, nextVersion, recordJson],
  );
  if (changed !== 1) {
    throw new OrgError('CONFLICT', `Treasury record ${id} CAS conflict`);
  }
  return String(nextVersion);
}

async function bumpTreasurySequence(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
  expectedTreasuryVersion?: string,
): Promise<string> {
  const seqId = `treasury_seq:${account}`;
  const existing = await readOnePageMetadata<{ kind: string; account: string }>(tx, tenant, seqId);
  const currentVersion = existing ? existing.version : 0n;
  if (expectedTreasuryVersion !== undefined && BigInt(expectedTreasuryVersion) !== currentVersion) {
    throw new OrgError('CONFLICT', 'Treasury account sequence CAS mismatch');
  }
  return writePageMetadataCas(tx, tenant, seqId, currentVersion, {
    kind: 'treasury_sequence',
    account,
  });
}

export async function assertVaultInTenant(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
  label = 'Vault',
): Promise<{ readonly account: string; readonly vaultType: string; readonly manifest: Record<string, unknown> }> {
  const row = await tx.queryOne<{
    account: string;
    vault_type: string;
    manifest: string | Record<string, unknown>;
  }>(
    'SELECT account, vault_type, manifest FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
    [tenant.org, tenant.network, account],
  );
  if (!row) {
    throw new OrgError('ABSENT', `${label} not found in tenant`);
  }
  return {
    account: row.account,
    vaultType: row.vault_type,
    manifest: parseJsonColumn<Record<string, unknown>>(row.manifest),
  };
}

export async function readLiveChainState(
  tenant: TenantScope,
  account: string,
  deps: TreasuryExecutionDeps,
): Promise<{
  readonly read: Read | null;
  readonly observerRead: Read | null;
  readonly observerMatched: boolean | null;
}> {
  if (!deps.engine && !deps.independentObserver) {
    return { read: null, observerRead: null, observerMatched: null };
  }
  const s = defaultScopeForAccount(tenant, account, deps.scopePrincipal);
  let primaryRead: Read | null = null;
  let observerRead: Read | null = null;

  if (deps.engine) {
    primaryRead = await deps.engine.read(s);
  }
  if (deps.independentObserver) {
    observerRead = await deps.independentObserver.read(s);
  }

  let observerMatched: boolean | null = null;
  if (primaryRead && observerRead) {
    observerMatched =
      primaryRead.ref === observerRead.ref &&
      primaryRead.state.nonce === observerRead.state.nonce &&
      primaryRead.point.block === observerRead.point.block &&
      primaryRead.confidence === observerRead.confidence;
  }

  return { read: primaryRead, observerRead, observerMatched };
}

function findBalancePrincipal(read: Read | null, asset: Asset): bigint | null {
  if (!read) return null;
  const entry = read.state.balances.find((b) => sameAsset(b.asset, asset));
  return entry ? BigInt(entry.principal) : 0n;
}

export async function computeVaultAssetAvailabilityInTx(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
  asset: Asset,
  live: {
    readonly read: Read | null;
    readonly observerRead: Read | null;
    readonly observerMatched: boolean | null;
  },
  gatewayReservedBig: bigint,
): Promise<VaultAvailableBreakdown> {
  const jRows = await tx.query<{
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

  let journalFree = 0n;
  let journalLocked = 0n;
  let hasJournalForAsset = false;

  for (const r of jRows) {
    const isCan = r.canonical === true || r.canonical === 1;
    if (!isCan) continue;
    const rowAsset = assertAsset(parseJsonColumn<unknown>(r.asset));
    if (!sameAsset(rowAsset, asset)) continue;
    hasJournalForAsset = true;
    const qBig = BigInt(r.q);
    const isLock = r.category === 'payroll' || r.category === 'campaign' || r.category === 'reserve';
    if (r.direction === 'credit') {
      if (isLock) journalLocked += qBig;
      else journalFree += qBig;
    } else {
      if (isLock) journalLocked = journalLocked >= qBig ? journalLocked - qBig : 0n;
      else journalFree -= qBig;
    }
  }

  const onChainPrincipal = findBalancePrincipal(live.read, asset);
  let effectiveFree: bigint;
  if (onChainPrincipal !== null) {
    effectiveFree = hasJournalForAsset
      ? onChainPrincipal < journalFree
        ? onChainPrincipal
        : journalFree
      : onChainPrincipal;
  } else {
    effectiveFree = journalFree;
  }
  if (effectiveFree < 0n) {
    effectiveFree = 0n;
  }

  const allocItems = await readPageMetadataByPrefix<AllocationIntentRecord>(tx, tenant, 'alloc:');
  let allocReserved = 0n;
  for (const item of allocItems) {
    const rec = item.record;
    if (rec.kind === 'allocation_intent' && rec.account === account && rec.reserved && sameAsset(rec.asset, asset)) {
      allocReserved += BigInt(rec.q);
    }
  }

  const opHoldItems = await readPageMetadataByPrefix<{
    kind: string;
    account: string;
    asset: Asset;
    q: string;
    active: boolean;
  }>(tx, tenant, 'op_hold:');
  let holdReserved = 0n;
  for (const item of opHoldItems) {
    const rec = item.record;
    if (rec.kind === 'op_hold' && rec.account === account && rec.active && sameAsset(rec.asset, asset)) {
      holdReserved += BigInt(rec.q);
    }
  }

  const combinedGatewayReserved = gatewayReservedBig > holdReserved ? gatewayReservedBig : holdReserved;
  const totalReserved = allocReserved + combinedGatewayReserved;
  const available = effectiveFree > totalReserved ? effectiveFree - totalReserved : 0n;

  const confidence: 'confirmed' | 'pending' | 'stale' = live.read ? live.read.confidence : 'confirmed';
  const point = live.read ? live.read.point : null;

  return {
    account,
    asset,
    confirmedJournalFree: String(journalFree),
    confirmedLocked: String(journalLocked),
    onChainPrincipal: onChainPrincipal !== null ? String(onChainPrincipal) : null,
    confirmedEffectiveFree: String(effectiveFree),
    activeAllocationReserved: String(allocReserved),
    gatewayReserved: String(combinedGatewayReserved),
    totalReserved: String(totalReserved),
    availableUnallocated: String(available),
    confidence,
    point,
    observerMatched: live.observerMatched,
  };
}

export async function getAvailableTreasury(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  assetInput: unknown,
  deps: TreasuryExecutionDeps = {},
): Promise<VaultAvailableBreakdown> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const assetVal = assertAsset(assetInput);
  await authorizeMember(db, tenant, actorUserId, 'expense:read', account);

  const live = await readLiveChainState(tenant, account, deps);
  let gatewayReserved = 0n;
  if (deps.gateway?.availableBalance) {
    try {
      const bal = await deps.gateway.availableBalance(
        defaultScopeForAccount(tenant, account, deps.scopePrincipal),
        assetVal,
      );
      gatewayReserved = BigInt(assertNonNegAmount(bal.reserved, 'gateway.reserved'));
    } catch (err) {
      throw mapExternalFailure(err);
    }
  }

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Treasury vault');
    return computeVaultAssetAvailabilityInTx(tx, tenant, account, assetVal, live, gatewayReserved);
  });
}

export async function upsertDepartment(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<DepartmentRecord> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(
    input,
    ['id', 'name', 'costCenter', 'account', 'parentAccount', 'status', 'version'],
    ['id', 'name', 'costCenter', 'account'],
    'department',
  );
  const id = assertSafeId(body.id, 'id');
  const name = assertNonEmptyLabel(body.name, 'name', 128);
  const costCenter = assertNonEmptyLabel(body.costCenter, 'costCenter', 64);
  const account = assertKeyHex(body.account, 'account');
  const parentAccount =
    body.parentAccount === undefined || body.parentAccount === null
      ? null
      : assertKeyHex(body.parentAccount, 'parentAccount');
  if (parentAccount === account) {
    throw new OrgError('INVALID', 'Department parentAccount cannot equal department account');
  }
  const status: DepartmentStatus =
    body.status === undefined
      ? 'active'
      : typeof body.status === 'string' && (DEPARTMENT_STATUSES as readonly string[]).includes(body.status)
        ? (body.status as DepartmentStatus)
        : (() => {
            throw new OrgError('INVALID', 'Invalid department status');
          })();
  const expectedVersion = body.version === undefined ? '0' : assertNonNegAmount(body.version, 'version');

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Department vault');
    if (parentAccount !== null) {
      await assertVaultInTenant(tx, tenant, parentAccount, 'Parent treasury vault');
    }
    const metaId = `dept:${id}`;
    const existing = await readOnePageMetadata<DepartmentRecord>(tx, tenant, metaId);
    const curVer = existing ? existing.version : 0n;
    if (curVer !== BigInt(expectedVersion)) {
      throw new OrgError('CONFLICT', 'Department version compare-and-swap mismatch');
    }
    const nextVersion = String(curVer + 1n);
    const record: DepartmentRecord = {
      kind: 'department',
      id,
      name,
      costCenter,
      account,
      parentAccount,
      status,
      version: nextVersion,
    };
    await writePageMetadataCas(tx, tenant, metaId, curVer, record);
    return record;
  });
}

export async function listDepartments(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string } = {},
): Promise<PageResult<DepartmentRecord>> {
  const tenant = validateTenantScope(tenantInput);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const member =
    accountFilter !== undefined
      ? await authorizeMember(db, tenant, actorUserId, 'expense:read', accountFilter)
      : await authorizeMember(db, tenant, actorUserId, 'vault:read');
  if (accountFilter === undefined && (member.role === 'developer' || member.role === 'operator')) {
    throw new OrgError('SCOPE', `Role ${member.role} cannot read treasury departments`);
  }
  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: 'treasury_departments',
    org: tenant.org,
    network: tenant.network,
    account: accountFilter ?? null,
  };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const items = await db.withTenantTx(tenant, async (tx) => {
    let assigned: Set<string> | null = null;
    if (member.role === 'department_manager') {
      const assigns = await tx.query<{ account: string }>(
        'SELECT account FROM member_assignment WHERE org_id = $1 AND network = $2 AND user_id = $3',
        [tenant.org, tenant.network, actorUserId],
      );
      assigned = new Set(assigns.map((a) => a.account));
      if (accountFilter && !assigned.has(accountFilter)) {
        throw new OrgError('SCOPE', 'Department manager is not assigned to this vault');
      }
    }
    const rows = await readPageMetadataByPrefix<DepartmentRecord>(tx, tenant, 'dept:');
    return rows
      .map((r) => r.record)
      .filter((d) => d.kind === 'department')
      .filter((d) => !accountFilter || d.account === accountFilter)
      .filter((d) => !assigned || assigned.has(d.account))
      .sort((a, b) => compareAscii(a.id, b.id));
  });

  const filtered = afterId ? items.filter((d) => compareAscii(d.id, afterId) > 0) : items;
  return paginateRows(filtered.slice(0, limit + 1), limit, (d) => d.id, cursorKey, scopeDesc);
}

export async function upsertBudgetPool(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<BudgetPoolRecord> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(
    input,
    ['id', 'account', 'departmentId', 'costCenter', 'asset', 'allocatedCap', 'period', 'status', 'version'],
    ['id', 'account', 'asset', 'allocatedCap'],
    'budgetPool',
  );
  const id = assertSafeId(body.id, 'id');
  const account = assertKeyHex(body.account, 'account');
  const departmentId =
    body.departmentId === undefined || body.departmentId === null
      ? null
      : assertSafeId(body.departmentId, 'departmentId');
  const costCenter =
    body.costCenter === undefined || body.costCenter === null
      ? null
      : assertNonEmptyLabel(body.costCenter, 'costCenter', 64);
  const assetVal = assertAsset(body.asset);
  const allocatedCap = assertPositiveAmount(body.allocatedCap, 'allocatedCap');
  const period: BudgetPoolPeriod =
    body.period === undefined
      ? 'lifetime'
      : typeof body.period === 'string' && (BUDGET_POOL_PERIODS as readonly string[]).includes(body.period)
        ? (body.period as BudgetPoolPeriod)
        : (() => {
            throw new OrgError('INVALID', 'Invalid budget pool period');
          })();
  const status: BudgetPoolStatus =
    body.status === undefined
      ? 'active'
      : typeof body.status === 'string' && (BUDGET_POOL_STATUSES as readonly string[]).includes(body.status)
        ? (body.status as BudgetPoolStatus)
        : (() => {
            throw new OrgError('INVALID', 'Invalid budget pool status');
          })();
  const expectedVersion = body.version === undefined ? '0' : assertNonNegAmount(body.version, 'version');

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Budget pool vault');
    let resolvedCostCenter = costCenter;
    if (departmentId !== null) {
      const dept = await readOnePageMetadata<DepartmentRecord>(tx, tenant, `dept:${departmentId}`);
      if (!dept) {
        throw new OrgError('ABSENT', 'Referenced department not found');
      }
      if (dept.record.account !== account && dept.record.parentAccount !== account) {
        throw new OrgError('SCOPE', 'Budget pool vault does not belong to department');
      }
      if (resolvedCostCenter === null) {
        resolvedCostCenter = dept.record.costCenter;
      }
    }
    const metaId = `pool:${id}`;
    const existing = await readOnePageMetadata<BudgetPoolRecord>(tx, tenant, metaId);
    const curVer = existing ? existing.version : 0n;
    if (curVer !== BigInt(expectedVersion)) {
      throw new OrgError('CONFLICT', 'Budget pool version compare-and-swap mismatch');
    }
    const nextVersion = String(curVer + 1n);
    const record: BudgetPoolRecord = {
      kind: 'budget_pool',
      id,
      account,
      departmentId,
      costCenter: resolvedCostCenter,
      asset: assetVal,
      allocatedCap,
      period,
      status,
      version: nextVersion,
    };
    await writePageMetadataCas(tx, tenant, metaId, curVer, record);
    return record;
  });
}

export async function listBudgetPools(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string; departmentId?: string } = {},
): Promise<PageResult<BudgetPoolRecord>> {
  const tenant = validateTenantScope(tenantInput);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const deptFilter = query.departmentId !== undefined ? assertSafeId(query.departmentId, 'departmentId') : undefined;
  const member =
    accountFilter !== undefined
      ? await authorizeMember(db, tenant, actorUserId, 'expense:read', accountFilter)
      : await authorizeMember(db, tenant, actorUserId, 'vault:read');
  if (accountFilter === undefined && (member.role === 'developer' || member.role === 'operator')) {
    throw new OrgError('SCOPE', `Role ${member.role} cannot read treasury budget pools`);
  }
  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: 'treasury_pools',
    org: tenant.org,
    network: tenant.network,
    account: accountFilter ?? null,
  };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const items = await db.withTenantTx(tenant, async (tx) => {
    let assigned: Set<string> | null = null;
    if (member.role === 'department_manager') {
      const assigns = await tx.query<{ account: string }>(
        'SELECT account FROM member_assignment WHERE org_id = $1 AND network = $2 AND user_id = $3',
        [tenant.org, tenant.network, actorUserId],
      );
      assigned = new Set(assigns.map((a) => a.account));
    }
    const rows = await readPageMetadataByPrefix<BudgetPoolRecord>(tx, tenant, 'pool:');
    return rows
      .map((r) => r.record)
      .filter((p) => p.kind === 'budget_pool')
      .filter((p) => !accountFilter || p.account === accountFilter)
      .filter((p) => !deptFilter || p.departmentId === deptFilter)
      .filter((p) => !assigned || assigned.has(p.account))
      .sort((a, b) => compareAscii(a.id, b.id));
  });

  const filtered = afterId ? items.filter((p) => compareAscii(p.id, afterId) > 0) : items;
  return paginateRows(filtered.slice(0, limit + 1), limit, (p) => p.id, cursorKey, scopeDesc);
}

export async function computePoolCommittedInTx(
  tx: DbSession,
  tenant: TenantScope,
  poolId: string,
  asset: Asset,
): Promise<bigint> {
  let committed = 0n;
  const allocs = await readPageMetadataByPrefix<AllocationIntentRecord>(tx, tenant, 'alloc:');
  for (const item of allocs) {
    const rec = item.record;
    if (
      rec.kind === 'allocation_intent' &&
      rec.poolId === poolId &&
      sameAsset(rec.asset, asset) &&
      rec.status !== 'failed' &&
      rec.status !== 'cancelled'
    ) {
      committed += BigInt(rec.q);
    }
  }
  const expDetails = await readPageMetadataByPrefix<{
    kind: string;
    poolId: string | null;
    asset: Asset;
    q: string;
    fee: string;
    status: string;
  }>(tx, tenant, 'exp_meta:');
  for (const item of expDetails) {
    const rec = item.record;
    if (
      rec.kind === 'expense_detail' &&
      rec.poolId === poolId &&
      sameAsset(rec.asset, asset) &&
      rec.status !== 'rejected'
    ) {
      committed += BigInt(rec.q) + BigInt(rec.fee);
    }
  }
  return committed;
}

export async function requestAllocation(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  parentAccountInput: string,
  input: unknown,
  deps: TreasuryExecutionDeps = {},
): Promise<{
  readonly created: boolean;
  readonly allocation: AllocationIntentRecord;
  readonly availableBefore: string;
  readonly availableAfter: string;
}> {
  const tenant = validateTenantScope(tenantInput);
  const parentAccount = assertKeyHex(parentAccountInput, 'account');
  const body = assertPlainRecord(
    input,
    [
      'idempotencyKey',
      'child',
      'targetAddress',
      'datumHash',
      'asset',
      'q',
      'ref',
      'nonce',
      'departmentId',
      'poolId',
      'proposalDigest',
      'expectedTreasuryVersion',
    ],
    ['idempotencyKey', 'child', 'asset', 'q'],
    'allocationRequest',
  );
  const idempotencyKey = assertUuidV4(body.idempotencyKey, 'idempotencyKey');
  const child = assertKeyHex(body.child, 'child');
  if (child === parentAccount) {
    throw new OrgError('INVALID', 'Child account must differ from parent treasury account');
  }
  const assetVal = assertAsset(body.asset);
  const q = assertPositiveAmount(body.q, 'q');
  const datumHash = body.datumHash === undefined ? '0'.repeat(64) : assertHex32(body.datumHash, 'datumHash');
  const ref = body.ref === undefined || body.ref === null ? null : assertRef(body.ref, 'ref');
  const nonce = body.nonce === undefined || body.nonce === null ? null : assertNonNegAmount(body.nonce, 'nonce');
  const departmentId =
    body.departmentId === undefined || body.departmentId === null
      ? null
      : assertSafeId(body.departmentId, 'departmentId');
  const poolId =
    body.poolId === undefined || body.poolId === null
      ? null
      : assertSafeId(body.poolId, 'poolId');
  const proposalDigest =
    body.proposalDigest === undefined || body.proposalDigest === null
      ? null
      : assertHex32(body.proposalDigest, 'proposalDigest');
  const expectedTreasuryVersion =
    body.expectedTreasuryVersion === undefined
      ? undefined
      : assertNonNegAmount(body.expectedTreasuryVersion, 'expectedTreasuryVersion');
  const explicitTargetAddress =
    body.targetAddress === undefined ? null : assertAddressHex(body.targetAddress, 'targetAddress');

  await authorizeMember(db, tenant, actorUserId, 'proposal:create');

  const live = await readLiveChainState(tenant, parentAccount, deps);
  if (live.read) {
    if (live.read.confidence === 'stale') {
      throw new OrgError('STALE', 'Primary observer chain state is stale; allocation blocked', { retryable: true });
    }
    if (live.observerRead && (live.observerRead.confidence === 'stale' || live.observerMatched === false)) {
      throw new OrgError('STALE', 'Observer disagreement or stale observer; allocation blocked', { retryable: true });
    }
    if (live.read.state.paused || live.read.state.pending !== null) {
      throw new OrgError('POLICY', 'Parent vault is paused or pending recovery');
    }
  }

  let gatewayReserved = 0n;
  if (deps.gateway?.availableBalance) {
    try {
      const bal = await deps.gateway.availableBalance(
        defaultScopeForAccount(tenant, parentAccount, deps.scopePrincipal),
        assetVal,
      );
      gatewayReserved = BigInt(assertNonNegAmount(bal.reserved, 'gateway.reserved'));
    } catch (err) {
      throw mapExternalFailure(err);
    }
  }

  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, parentAccount, 'Parent treasury vault');
    const childVault = await assertVaultInTenant(tx, tenant, child, 'Child vault');
    const manifestAddr = typeof childVault.manifest.address === 'string' ? childVault.manifest.address : null;
    const targetAddress = explicitTargetAddress ?? (manifestAddr ? assertAddressHex(manifestAddr, 'manifest.address') : `60${child}`);

    const actionCheck = actionCodec({
      name: 'Allocate',
      targetAddress,
      datumHash,
      asset: assetVal,
      q,
    });
    if (actionCheck.name !== 'Allocate') {
      throw new OrgError('INVALID', 'Invalid Allocate action payload');
    }

    const digest = sha256Hex(
      canonicalJson({
        account: parentAccount,
        asset: assetVal,
        child,
        datumHash,
        idempotencyKey,
        nonce,
        poolId,
        q,
        ref,
        targetAddress,
      }),
    );

    const metaId = `alloc:${idempotencyKey}`;
    const existing = await readOnePageMetadata<AllocationIntentRecord>(tx, tenant, metaId);
    if (existing) {
      if (existing.record.digest !== digest) {
        throw new OrgError('CONFLICT', 'Duplicate allocation transfer key with mismatched parameters');
      }
      const avail = await computeVaultAssetAvailabilityInTx(tx, tenant, parentAccount, assetVal, live, gatewayReserved);
      return {
        created: false,
        allocation: existing.record,
        availableBefore: avail.availableUnallocated,
        availableAfter: avail.availableUnallocated,
      };
    }

    if (ref !== null) {
      const allAllocs = await readPageMetadataByPrefix<AllocationIntentRecord>(tx, tenant, 'alloc:');
      const dupRef = allAllocs.find(
        (item) =>
          item.record.account === parentAccount &&
          item.record.ref === ref &&
          item.record.status !== 'failed' &&
          item.record.status !== 'cancelled',
      );
      if (dupRef) {
        throw new OrgError('CONFLICT', `Source UTxO ref ${ref} is already consumed or reserved`);
      }
    }

    if (departmentId !== null) {
      const dept = await readOnePageMetadata<DepartmentRecord>(tx, tenant, `dept:${departmentId}`);
      if (!dept || dept.record.status !== 'active') {
        throw new OrgError('POLICY', 'Target department is absent or inactive');
      }
      if (dept.record.account !== child && dept.record.account !== parentAccount) {
        throw new OrgError('SCOPE', 'Department does not match target child or parent vault');
      }
    }

    if (poolId !== null) {
      const pool = await readOnePageMetadata<BudgetPoolRecord>(tx, tenant, `pool:${poolId}`);
      if (!pool) {
        throw new OrgError('ABSENT', 'Budget pool not found');
      }
      if (pool.record.status !== 'active') {
        throw new OrgError('POLICY', `Budget pool ${poolId} is ${pool.record.status}`);
      }
      if (pool.record.account !== parentAccount && pool.record.account !== child) {
        throw new OrgError('SCOPE', 'Budget pool is scoped to a different vault');
      }
      if (!sameAsset(pool.record.asset, assetVal)) {
        throw new OrgError('POLICY', 'Allocation asset does not match budget pool asset');
      }
      const committed = await computePoolCommittedInTx(tx, tenant, poolId, assetVal);
      if (committed + BigInt(q) > BigInt(pool.record.allocatedCap)) {
        throw new OrgError('POLICY', 'Allocation exceeds budget pool remaining cap');
      }
    }

    const availBefore = await computeVaultAssetAvailabilityInTx(
      tx,
      tenant,
      parentAccount,
      assetVal,
      live,
      gatewayReserved,
    );
    const availBig = BigInt(availBefore.availableUnallocated);
    const qBig = BigInt(q);
    if (qBig > availBig) {
      throw new OrgError(
        'POLICY',
        `Allocation ${q} exceeds available unallocated treasury ${availBefore.availableUnallocated}`,
      );
    }

    await bumpTreasurySequence(tx, tenant, parentAccount, expectedTreasuryVersion);

    const record: AllocationIntentRecord = {
      kind: 'allocation_intent',
      idempotencyKey,
      digest,
      account: parentAccount,
      child,
      targetAddress,
      datumHash,
      asset: assetVal,
      q,
      ref,
      nonce,
      status: proposalDigest ? 'proposed' : 'reserved',
      reserved: true,
      tx: null,
      outputIndex: null,
      block: null,
      slot: null,
      proposalDigest,
      departmentId,
      poolId,
      createdAtMs: nowStr,
      updatedAtMs: nowStr,
      version: '1',
    };

    await writePageMetadataCas(tx, tenant, metaId, 0n, record);

    return {
      created: true,
      allocation: record,
      availableBefore: String(availBig),
      availableAfter: String(availBig - qBig),
    };
  });
}

export async function submitAllocationWithEngine(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  parentAccountInput: string,
  idempotencyKeyInput: string,
  witnessInput: Witness,
  deps: TreasuryExecutionDeps,
): Promise<AllocationIntentRecord> {
  const tenant = validateTenantScope(tenantInput);
  const parentAccount = assertKeyHex(parentAccountInput, 'account');
  const idempotencyKey = assertUuidV4(idempotencyKeyInput, 'idempotencyKey');
  const witnessRec = assertPlainRecord(witnessInput, ['bodyHash', 'witnessSetHex'], undefined, 'witness');
  const witness: Witness = {
    bodyHash: assertHex32(witnessRec.bodyHash, 'witness.bodyHash'),
    witnessSetHex:
      typeof witnessRec.witnessSetHex === 'string' && /^(?:[a-f0-9]{2})+$/.test(witnessRec.witnessSetHex)
        ? witnessRec.witnessSetHex
        : (() => {
            throw new OrgError('INVALID', 'witness.witnessSetHex must be non-empty even hex');
          })(),
  };

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');
  if (!deps.engine || !deps.allocateBuilder) {
    throw new OrgError('UNKNOWN', 'Engine and AllocateBuilder adapters are required to submit Allocate transactions');
  }

  const existing = await db.withTenantTx(tenant, async (tx) => {
    const row = await readOnePageMetadata<AllocationIntentRecord>(tx, tenant, `alloc:${idempotencyKey}`);
    if (!row) {
      throw new OrgError('ABSENT', 'Allocation reservation not found');
    }
    if (row.record.account !== parentAccount) {
      throw new OrgError('SCOPE', 'Allocation belongs to another parent account');
    }
    return row;
  });

  if (existing.record.status === 'confirmed' || existing.record.status === 'submitted') {
    return existing.record;
  }
  if (existing.record.status !== 'reserved' && existing.record.status !== 'proposed') {
    throw new OrgError('CONFLICT', `Cannot submit allocation in status ${existing.record.status}`);
  }

  let read;
  let draft;
  try {
    read = await deps.engine.read(defaultScopeForAccount(tenant, parentAccount, deps.scopePrincipal));
  } catch (err) {
    throw mapExternalFailure(err);
  }
  if (read.confidence === 'stale') {
    throw new OrgError('STALE', 'Engine read is stale; cannot submit Allocate', { retryable: true });
  }
  try {
    draft = await deps.allocateBuilder.buildAllocate(
      read,
      {
        name: 'Allocate',
        targetAddress: existing.record.targetAddress,
        datumHash: existing.record.datumHash,
        asset: existing.record.asset,
        q: existing.record.q,
      },
      existing.record.child,
    );
  } catch (err) {
    throw mapExternalFailure(err);
  }
  if (draft.bodyHash !== witness.bodyHash) {
    throw new OrgError('CONFLICT', 'Witness bodyHash does not match constructed Allocate draft');
  }

  const clock = deps.clock ?? (() => BigInt(Date.now()));
  let txHash: string | null = null;
  let nextStatus: AllocationIntentStatus = 'submitted';
  try {
    txHash = assertHex32(await deps.engine.submit(draft, witness), 'tx');
  } catch {
    nextStatus = 'reconciliation-required';
  }

  return db.withTenantTx(tenant, async (txSession) => {
    const fresh = await readOnePageMetadata<AllocationIntentRecord>(txSession, tenant, `alloc:${idempotencyKey}`);
    if (!fresh) {
      throw new OrgError('ABSENT', 'Allocation reservation vanished');
    }
    const nextVersion = String(fresh.version + 1n);
    const updated: AllocationIntentRecord = {
      ...fresh.record,
      ref: fresh.record.ref ?? draft.preview.ref,
      status: nextStatus,
      reserved: true,
      tx: txHash,
      updatedAtMs: String(clock()),
      version: nextVersion,
    };
    await writePageMetadataCas(txSession, tenant, `alloc:${idempotencyKey}`, fresh.version, updated);
    return updated;
  });
}

export async function confirmAllocation(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  parentAccountInput: string,
  input: unknown,
  deps: TreasuryExecutionDeps = {},
): Promise<{
  readonly allocation: ConfirmedAllocationRow;
  readonly intent: AllocationIntentRecord | null;
  readonly parentSnapshot: VaultSnapshotSummary;
  readonly childSnapshot: VaultSnapshotSummary;
}> {
  const tenant = validateTenantScope(tenantInput);
  const parentAccount = assertKeyHex(parentAccountInput, 'account');
  const body = assertPlainRecord(
    input,
    ['idempotencyKey', 'child', 'tx', 'outputIndex', 'block', 'slot', 'asset', 'q'],
    ['child', 'tx', 'outputIndex', 'block', 'asset', 'q'],
    'allocationConfirm',
  );
  const idempotencyKey =
    body.idempotencyKey === undefined || body.idempotencyKey === null
      ? null
      : assertUuidV4(body.idempotencyKey, 'idempotencyKey');
  const child = assertKeyHex(body.child, 'child');
  if (child === parentAccount) {
    throw new OrgError('INVALID', 'Child account must differ from parent account');
  }
  const txHash = assertHex32(body.tx, 'tx');
  const outputIndex = assertNonNegAmount(body.outputIndex, 'outputIndex');
  if (BigInt(outputIndex) > 99999n) {
    throw new OrgError('INVALID', 'outputIndex exceeds 99999');
  }
  const block = assertHex32(body.block, 'block');
  const explicitSlot = body.slot === undefined || body.slot === null ? null : assertNonNegAmount(body.slot, 'slot');
  const assetVal = assertAsset(body.asset);
  const q = assertPositiveAmount(body.q, 'q');

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  if (deps.engine) {
    const observed = await deps.engine.observe(txHash);
    if (!observed || observed.block !== block) {
      throw new OrgError('CONFLICT', 'Transaction not observed at target canonical block');
    }
    if (deps.independentObserver) {
      const obs2 = await deps.independentObserver.observe(txHash);
      if (!obs2 || obs2.block !== observed.block) {
        throw new OrgError('STALE', 'Independent observer disagrees on allocation inclusion', { retryable: true });
      }
    }
  }

  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());
  const assetJson = canonicalJson(assetVal);

  const txResult = await db.withTenantTx(tenant, async (txSession) => {
    await assertVaultInTenant(txSession, tenant, parentAccount, 'Parent vault');
    await assertVaultInTenant(txSession, tenant, child, 'Child vault');

    const blockRow = await txSession.queryOne<{ slot: number | string | bigint; canonical: number | boolean }>(
      'SELECT slot, canonical FROM block_map WHERE network = $1 AND block = $2',
      [tenant.network, block],
    );
    if (!blockRow || !(blockRow.canonical === true || blockRow.canonical === 1)) {
      throw new OrgError('CONFLICT', `Block ${block} is absent or non-canonical`);
    }
    const blockSlot = explicitSlot ?? String(blockRow.slot);

    const existingAlloc = await txSession.queryOne<{
      child: string;
      asset: string | Asset;
      q: number | string | bigint;
    }>(
      `SELECT child, asset, q FROM allocation
       WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND output_index = $5`,
      [tenant.org, tenant.network, parentAccount, txHash, Number(outputIndex)],
    );

    if (existingAlloc) {
      const exAsset = assertAsset(parseJsonColumn<unknown>(existingAlloc.asset));
      if (existingAlloc.child !== child || !sameAsset(exAsset, assetVal) || String(existingAlloc.q) !== q) {
        throw new OrgError('CONFLICT', 'Conflicting allocation already recorded for tx#outputIndex');
      }
    }

    let updatedIntent: AllocationIntentRecord | null = null;
    if (idempotencyKey !== null) {
      const meta = await readOnePageMetadata<AllocationIntentRecord>(txSession, tenant, `alloc:${idempotencyKey}`);
      if (!meta) {
        throw new OrgError('ABSENT', 'Allocation reservation not found for idempotencyKey');
      }
      const rec = meta.record;
      if (rec.account !== parentAccount || rec.child !== child || !sameAsset(rec.asset, assetVal) || rec.q !== q) {
        throw new OrgError('CONFLICT', 'Allocation confirmation does not match reserved intent');
      }
      if (rec.status === 'cancelled' || rec.status === 'failed') {
        throw new OrgError('CONFLICT', `Allocation intent is already ${rec.status}`);
      }
      if (
        rec.status === 'confirmed' &&
        (rec.tx !== txHash || rec.outputIndex !== outputIndex)
      ) {
        throw new OrgError('CONFLICT', 'Duplicate treasury transfer for already confirmed idempotencyKey');
      }
      if (rec.status !== 'confirmed') {
        const nextVer = String(meta.version + 1n);
        updatedIntent = {
          ...rec,
          status: 'confirmed',
          reserved: false,
          tx: txHash,
          outputIndex,
          block,
          slot: blockSlot,
          updatedAtMs: nowStr,
          version: nextVer,
        };
        await writePageMetadataCas(txSession, tenant, `alloc:${idempotencyKey}`, meta.version, updatedIntent);
      } else {
        updatedIntent = rec;
      }
    } else if (!existingAlloc) {
      const avail = await computeVaultAssetAvailabilityInTx(
        txSession,
        tenant,
        parentAccount,
        assetVal,
        { read: null, observerRead: null, observerMatched: null },
        0n,
      );
      if (BigInt(q) > BigInt(avail.availableUnallocated)) {
        throw new OrgError(
          'POLICY',
          `Confirmed allocation ${q} exceeds available unallocated treasury ${avail.availableUnallocated}`,
        );
      }
    }

    if (!existingAlloc) {
      await txSession.execute(
        `INSERT INTO allocation (org_id, network, account, tx, output_index, child, asset, q)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tenant.org, tenant.network, parentAccount, txHash, Number(outputIndex), child, assetJson, BigInt(q)],
      );
    }

    const legPairs: Array<{ account: string; leg: string; direction: 'debit' | 'credit' }> = [
      { account: parentAccount, leg: 'internal_out', direction: 'debit' },
      { account: child, leg: 'internal_in', direction: 'credit' },
    ];
    for (const pair of legPairs) {
      const existingLeg = await txSession.queryOne<{
        block: string;
        q: number | string | bigint;
        direction: string;
        category: string;
      }>(
        `SELECT block, q, direction, category
         FROM journal
         WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4
           AND output_index = $5 AND asset = $6 AND leg = $7 AND canonical = TRUE`,
        [tenant.org, tenant.network, pair.account, txHash, Number(outputIndex), assetJson, pair.leg],
      );
      if (existingLeg) {
        if (
          existingLeg.block !== block ||
          String(existingLeg.q) !== q ||
          existingLeg.direction !== pair.direction ||
          existingLeg.category !== 'internal'
        ) {
          throw new OrgError('CONFLICT', `Conflicting canonical journal leg ${pair.leg} for allocation tx`);
        }
      } else {
        await txSession.execute(
          `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'internal', TRUE)`,
          [
            tenant.org,
            tenant.network,
            pair.account,
            txHash,
            Number(outputIndex),
            assetJson,
            pair.leg,
            block,
            BigInt(q),
            pair.direction,
          ],
        );
      }
    }

    return {
      allocation: {
        id: `alloc:${txHash}:${outputIndex.padStart(5, '0')}`,
        account: parentAccount,
        child,
        tx: txHash,
        outputIndex,
        asset: assetVal,
        q,
      },
      intent: updatedIntent,
    };
  });

  const parentSnapshot = await rebuildVaultSnapshot(db, tenant, parentAccount);
  const childSnapshot = await rebuildVaultSnapshot(db, tenant, child);

  return {
    allocation: txResult.allocation,
    intent: txResult.intent,
    parentSnapshot,
    childSnapshot,
  };
}

export async function cancelAllocation(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  parentAccountInput: string,
  idempotencyKeyInput: string,
  deps: { readonly clock?: () => bigint } = {},
): Promise<AllocationIntentRecord> {
  const tenant = validateTenantScope(tenantInput);
  const parentAccount = assertKeyHex(parentAccountInput, 'account');
  const idempotencyKey = assertUuidV4(idempotencyKeyInput, 'idempotencyKey');
  await authorizeMember(db, tenant, actorUserId, 'proposal:create');
  const clock = deps.clock ?? (() => BigInt(Date.now()));

  return db.withTenantTx(tenant, async (tx) => {
    const meta = await readOnePageMetadata<AllocationIntentRecord>(tx, tenant, `alloc:${idempotencyKey}`);
    if (!meta) {
      throw new OrgError('ABSENT', 'Allocation reservation not found');
    }
    const rec = meta.record;
    if (rec.account !== parentAccount) {
      throw new OrgError('SCOPE', 'Allocation belongs to a different vault');
    }
    if (rec.status !== 'reserved' && rec.status !== 'proposed') {
      throw new OrgError('CONFLICT', `Cannot cancel allocation in status ${rec.status}`);
    }
    const nextVersion = String(meta.version + 1n);
    const updated: AllocationIntentRecord = {
      ...rec,
      status: 'cancelled',
      reserved: false,
      updatedAtMs: String(clock()),
      version: nextVersion,
    };
    await writePageMetadataCas(tx, tenant, `alloc:${idempotencyKey}`, meta.version, updated);
    return updated;
  });
}

export async function listAllocations(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string; status?: string } = {},
): Promise<PageResult<Record<string, unknown>>> {
  const tenant = validateTenantScope(tenantInput);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const member =
    accountFilter !== undefined
      ? await authorizeMember(db, tenant, actorUserId, 'expense:read', accountFilter)
      : await authorizeMember(db, tenant, actorUserId, 'vault:read');
  if (accountFilter === undefined && (member.role === 'developer' || member.role === 'operator')) {
    throw new OrgError('SCOPE', `Role ${member.role} cannot read treasury allocations`);
  }
  const statusFilter = query.status;
  if (
    statusFilter !== undefined &&
    !(ALLOCATION_INTENT_STATUSES as readonly string[]).includes(statusFilter)
  ) {
    throw new OrgError('INVALID', 'Invalid allocation status filter');
  }

  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: 'treasury_allocations',
    org: tenant.org,
    network: tenant.network,
    account: accountFilter ?? null,
  };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const items = await db.withTenantTx(tenant, async (tx) => {
    let assigned: Set<string> | null = null;
    if (member.role === 'department_manager') {
      const assigns = await tx.query<{ account: string }>(
        'SELECT account FROM member_assignment WHERE org_id = $1 AND network = $2 AND user_id = $3',
        [tenant.org, tenant.network, actorUserId],
      );
      assigned = new Set(assigns.map((a) => a.account));
    }

    const intents = await readPageMetadataByPrefix<AllocationIntentRecord>(tx, tenant, 'alloc:');
    const confirmedRows = await tx.query<{
      account: string;
      tx: string;
      output_index: number | string;
      child: string;
      asset: string | Asset;
      q: number | string | bigint;
    }>(
      `SELECT account, tx, output_index, child, asset, q
       FROM allocation
       WHERE org_id = $1 AND network = $2
       ORDER BY tx ASC, output_index ASC`,
      [tenant.org, tenant.network],
    );

    const out: Record<string, unknown>[] = [];
    const seenConfirmed = new Set<string>();

    for (const item of intents) {
      const r = item.record;
      if (r.kind !== 'allocation_intent') continue;
      if (accountFilter && r.account !== accountFilter && r.child !== accountFilter) continue;
      if (assigned && !assigned.has(r.account) && !assigned.has(r.child)) continue;
      if (statusFilter && r.status !== statusFilter) continue;
      if (r.tx && r.outputIndex !== null && r.status === 'confirmed') {
        seenConfirmed.add(`${r.account}:${r.tx}:${r.outputIndex}`);
      }
      out.push({
        id: `intent:${r.idempotencyKey}`,
        recordType: 'intent',
        ...r,
      });
    }

    if (!statusFilter || statusFilter === 'confirmed') {
      for (const c of confirmedRows) {
        const idxStr = String(c.output_index);
        if (seenConfirmed.has(`${c.account}:${c.tx}:${idxStr}`)) continue;
        if (accountFilter && c.account !== accountFilter && c.child !== accountFilter) continue;
        if (assigned && !assigned.has(c.account) && !assigned.has(c.child)) continue;
        out.push({
          id: `ledger:${c.tx}:${idxStr.padStart(5, '0')}`,
          recordType: 'confirmed_ledger',
          account: c.account,
          child: c.child,
          tx: c.tx,
          outputIndex: idxStr,
          asset: assertAsset(parseJsonColumn<unknown>(c.asset)),
          q: String(c.q),
          status: 'confirmed',
        });
      }
    }

    out.sort((a, b) => compareAscii(String(a.id), String(b.id)));
    return out;
  });

  const filtered = afterId ? items.filter((r) => compareAscii(String(r.id), afterId) > 0) : items;
  return paginateRows(filtered.slice(0, limit + 1), limit, (r) => String(r.id), cursorKey, scopeDesc);
}
