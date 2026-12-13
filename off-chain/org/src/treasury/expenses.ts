import { randomUUID } from 'node:crypto';
import type { Receipt } from '@warppact/contracts-v2';
import {
  OrgError,
  assertAsset,
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertPositiveAmount,
  assertUuidV4,
  authorizeMember,
  decodeCursor,
  paginateRows,
  parseJsonColumn,
  parseLimit,
  validateTenantScope,
} from '../base/index.ts';
import type {
  Asset,
  DbAdapter,
  DbSession,
  MemberContext,
  PageResult,
  RbacPermission,
  TenantScope,
} from '../base/index.ts';
import {
  assertNonEmptyLabel,
  assertSafeId,
  assertVaultInTenant,
  compareAscii,
  computePoolCommittedInTx,
  defaultScopeForAccount,
  mapExternalFailure,
  readOnePageMetadata,
  readPageMetadataByPrefix,
  sameAsset,
  writePageMetadataCas,
} from './allocations.ts';
import type {
  BudgetPoolRecord,
  DepartmentRecord,
  TreasuryExecutionDeps,
} from './allocations.ts';

export const EXPENSE_STATUSES = [
  'pending',
  'submitted',
  'approved',
  'reconciled',
  'rejected',
  'disputed',
] as const;

export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export type ExpensePolicyRecord = {
  readonly kind: 'expense_policy';
  readonly id: string;
  readonly account: string;
  readonly departmentId: string | null;
  readonly poolId: string | null;
  readonly asset: Asset;
  readonly allowedCategories: readonly string[];
  readonly deniedCategories: readonly string[];
  readonly maxSingleAmount: string | null;
  readonly approvalAbove: string | null;
  readonly autoApproveWithinPolicy: boolean;
  readonly active: boolean;
  readonly version: string;
};

export type ExpenseDetailRecord = {
  readonly kind: 'expense_detail';
  readonly id: string;
  readonly account: string;
  readonly op: string;
  readonly category: string;
  readonly departmentId: string | null;
  readonly costCenter: string | null;
  readonly poolId: string | null;
  readonly policyId: string | null;
  readonly asset: Asset;
  readonly q: string;
  readonly fee: string;
  readonly networkFee: string;
  readonly collateralLoss: string;
  readonly merchant: string | null;
  readonly tx: string | null;
  readonly receiptId: string | null;
  readonly description: string;
  readonly approvalRequired: boolean;
  readonly approvedBy: string | null;
  readonly rejectedBy: string | null;
  readonly rejectedReason: string | null;
  readonly disputedBy: string | null;
  readonly disputedReason: string | null;
  readonly status: ExpenseStatus;
  readonly createdAtMs: string;
  readonly updatedAtMs: string;
  readonly version: string;
};

export type ExpensePolicyDecision = {
  readonly allowed: boolean;
  readonly approvalRequired: boolean;
  readonly autoApproveEligible: boolean;
  readonly policyId: string | null;
  readonly policyVersion: string | null;
  readonly reasons: readonly string[];
};

const SENSITIVE_DESCRIPTION_RE = /\b(?:wp[12]\.[A-Za-z0-9._-]+|skey[A-Za-z0-9_-]{8,}|xprv[A-Za-z0-9_-]{8,}|Bearer\s+\S+)\b/i;

function assertCategory(input: unknown, field = 'category'): string {
  return assertNonEmptyLabel(input, field, 64);
}

function parseCategoryList(input: unknown, field: string, minLen = 0): readonly string[] {
  if (!Array.isArray(input) || input.length < minLen || input.length > 32) {
    throw new OrgError('INVALID', `${field} must be an array of ${minLen}..32 categories`);
  }
  const seen = new Set<string>();
  for (const item of input) {
    seen.add(assertCategory(item, field));
  }
  return Array.from(seen).sort(compareAscii);
}

function assertSafeDescription(input: unknown): string {
  if (input === undefined || input === null) {
    return '';
  }
  if (typeof input !== 'string') {
    throw new OrgError('INVALID', 'description must be a string');
  }
  const trimmed = input.trim();
  if (trimmed.length > 256) {
    throw new OrgError('INVALID', 'description must be <= 256 characters');
  }
  if (SENSITIVE_DESCRIPTION_RE.test(trimmed)) {
    throw new OrgError('INVALID', 'Secret or credential tokens are forbidden in expense description');
  }
  return trimmed;
}

export function evaluateExpensePolicyPure(
  policy: ExpensePolicyRecord,
  candidate: {
    readonly category: string;
    readonly asset: Asset;
    readonly q: string;
    readonly fee?: string;
    readonly poolRemaining?: string | null;
  },
): ExpensePolicyDecision {
  const reasons: string[] = [];
  const qBig = BigInt(assertPositiveAmount(candidate.q, 'q'));
  const feeBig = BigInt(candidate.fee === undefined ? '0' : assertNonNegAmount(candidate.fee, 'fee'));

  if (!policy.active) {
    reasons.push('Expense policy is inactive');
  }
  if (!sameAsset(policy.asset, candidate.asset)) {
    reasons.push('Expense asset does not match policy asset');
  }
  if (policy.deniedCategories.includes(candidate.category)) {
    reasons.push(`Category ${candidate.category} is explicitly denied by policy`);
  }
  if (!policy.allowedCategories.includes('*') && !policy.allowedCategories.includes(candidate.category)) {
    reasons.push(`Category ${candidate.category} is not in policy allowlist`);
  }
  if (policy.maxSingleAmount !== null && qBig > BigInt(policy.maxSingleAmount)) {
    reasons.push(`Expense amount ${candidate.q} exceeds policy single limit ${policy.maxSingleAmount}`);
  }
  if (candidate.poolRemaining !== undefined && candidate.poolRemaining !== null) {
    const remBig = BigInt(assertNonNegAmount(candidate.poolRemaining, 'poolRemaining'));
    if (qBig + feeBig > remBig) {
      reasons.push(`Expense debit ${String(qBig + feeBig)} exceeds budget pool remaining ${candidate.poolRemaining}`);
    }
  }

  const approvalRequired =
    policy.approvalAbove === null ? false : qBig > BigInt(policy.approvalAbove);
  const allowed = reasons.length === 0;
  const autoApproveEligible = allowed && !approvalRequired && policy.autoApproveWithinPolicy;

  return {
    allowed,
    approvalRequired,
    autoApproveEligible,
    policyId: policy.id,
    policyVersion: policy.version,
    reasons,
  };
}

export async function authorizeAnyMemberPermission(
  db: DbAdapter,
  tenant: TenantScope,
  actorUserId: string,
  permissions: readonly RbacPermission[],
  account?: string,
): Promise<MemberContext> {
  let lastErr: unknown = null;
  for (const perm of permissions) {
    try {
      return await authorizeMember(db, tenant, actorUserId, perm, account);
    } catch (err) {
      if (err instanceof OrgError && err.code === 'SCOPE') {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  if (lastErr) throw lastErr;
  throw new OrgError('SCOPE', 'Caller lacks required treasury permission');
}

export async function upsertExpensePolicy(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<ExpensePolicyRecord> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(
    input,
    [
      'id',
      'account',
      'departmentId',
      'poolId',
      'asset',
      'allowedCategories',
      'deniedCategories',
      'maxSingleAmount',
      'approvalAbove',
      'autoApproveWithinPolicy',
      'active',
      'version',
    ],
    ['id', 'account', 'asset', 'allowedCategories'],
    'expensePolicy',
  );
  const id = assertSafeId(body.id, 'id');
  const account = assertKeyHex(body.account, 'account');
  const departmentId =
    body.departmentId === undefined || body.departmentId === null
      ? null
      : assertSafeId(body.departmentId, 'departmentId');
  const poolId =
    body.poolId === undefined || body.poolId === null
      ? null
      : assertSafeId(body.poolId, 'poolId');
  const assetVal = assertAsset(body.asset);
  const allowedCategories = parseCategoryList(body.allowedCategories, 'allowedCategories', 1);
  const deniedCategories =
    body.deniedCategories === undefined
      ? []
      : parseCategoryList(body.deniedCategories, 'deniedCategories', 0);
  const maxSingleAmount =
    body.maxSingleAmount === undefined || body.maxSingleAmount === null
      ? null
      : assertPositiveAmount(body.maxSingleAmount, 'maxSingleAmount');
  const approvalAbove =
    body.approvalAbove === undefined || body.approvalAbove === null
      ? null
      : assertNonNegAmount(body.approvalAbove, 'approvalAbove');
  const autoApproveWithinPolicy =
    body.autoApproveWithinPolicy === undefined
      ? false
      : typeof body.autoApproveWithinPolicy === 'boolean'
        ? body.autoApproveWithinPolicy
        : (() => {
            throw new OrgError('INVALID', 'autoApproveWithinPolicy must be boolean');
          })();
  const active =
    body.active === undefined
      ? true
      : typeof body.active === 'boolean'
        ? body.active
        : (() => {
            throw new OrgError('INVALID', 'active must be boolean');
          })();
  const expectedVersion = body.version === undefined ? '0' : assertNonNegAmount(body.version, 'version');

  await authorizeMember(db, tenant, actorUserId, 'vault:write_metadata');

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Policy vault');
    if (departmentId !== null) {
      const dept = await readOnePageMetadata<DepartmentRecord>(tx, tenant, `dept:${departmentId}`);
      if (!dept) {
        throw new OrgError('ABSENT', 'Referenced department not found');
      }
    }
    if (poolId !== null) {
      const pool = await readOnePageMetadata<BudgetPoolRecord>(tx, tenant, `pool:${poolId}`);
      if (!pool) {
        throw new OrgError('ABSENT', 'Referenced budget pool not found');
      }
      if (pool.record.account !== account) {
        throw new OrgError('SCOPE', 'Budget pool vault does not match policy vault');
      }
      if (!sameAsset(pool.record.asset, assetVal)) {
        throw new OrgError('INVALID', 'Expense policy asset must match budget pool asset');
      }
    }

    const metaId = `exp_policy:${id}`;
    const existing = await readOnePageMetadata<ExpensePolicyRecord>(tx, tenant, metaId);
    const curVer = existing ? existing.version : 0n;
    if (curVer !== BigInt(expectedVersion)) {
      throw new OrgError('CONFLICT', 'Expense policy version compare-and-swap mismatch');
    }
    const nextVersion = String(curVer + 1n);
    const record: ExpensePolicyRecord = {
      kind: 'expense_policy',
      id,
      account,
      departmentId,
      poolId,
      asset: assetVal,
      allowedCategories,
      deniedCategories,
      maxSingleAmount,
      approvalAbove,
      autoApproveWithinPolicy,
      active,
      version: nextVersion,
    };
    await writePageMetadataCas(tx, tenant, metaId, curVer, record);
    return record;
  });
}

export async function listExpensePolicies(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string } = {},
): Promise<PageResult<ExpensePolicyRecord>> {
  const tenant = validateTenantScope(tenantInput);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const member =
    accountFilter !== undefined
      ? await authorizeMember(db, tenant, actorUserId, 'expense:read', accountFilter)
      : await authorizeMember(db, tenant, actorUserId, 'vault:read');
  if (accountFilter === undefined && (member.role === 'developer' || member.role === 'operator')) {
    throw new OrgError('SCOPE', `Role ${member.role} cannot read expense policies`);
  }
  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: 'treasury_expense_policies',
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
    const rows = await readPageMetadataByPrefix<ExpensePolicyRecord>(tx, tenant, 'exp_policy:');
    return rows
      .map((r) => r.record)
      .filter((p) => p.kind === 'expense_policy')
      .filter((p) => !accountFilter || p.account === accountFilter)
      .filter((p) => !assigned || assigned.has(p.account))
      .sort((a, b) => compareAscii(a.id, b.id));
  });

  const filtered = afterId ? items.filter((p) => compareAscii(p.id, afterId) > 0) : items;
  return paginateRows(filtered.slice(0, limit + 1), limit, (p) => p.id, cursorKey, scopeDesc);
}

async function resolvePolicyAndPoolInTx(
  tx: DbSession,
  tenant: TenantScope,
  params: {
    readonly account: string;
    readonly departmentId: string | null;
    readonly poolId: string | null;
    readonly policyId: string | null;
    readonly asset: Asset;
    readonly category: string;
    readonly q: string;
    readonly fee: string;
  },
): Promise<{
  readonly decision: ExpensePolicyDecision;
  readonly resolvedPoolId: string | null;
  readonly resolvedCostCenter: string | null;
}> {
  let costCenter: string | null = null;
  if (params.departmentId !== null) {
    const dept = await readOnePageMetadata<DepartmentRecord>(tx, tenant, `dept:${params.departmentId}`);
    if (!dept) {
      throw new OrgError('ABSENT', 'Referenced department not found');
    }
    if (dept.record.status !== 'active') {
      return {
        decision: {
          allowed: false,
          approvalRequired: true,
          autoApproveEligible: false,
          policyId: params.policyId,
          policyVersion: null,
          reasons: [`Department ${params.departmentId} is inactive`],
        },
        resolvedPoolId: params.poolId,
        resolvedCostCenter: dept.record.costCenter,
      };
    }
    if (dept.record.account !== params.account) {
      throw new OrgError('SCOPE', 'Department is assigned to a different vault');
    }
    costCenter = dept.record.costCenter;
  }

  let matchedPolicy: ExpensePolicyRecord | null = null;
  if (params.policyId !== null) {
    const pRow = await readOnePageMetadata<ExpensePolicyRecord>(tx, tenant, `exp_policy:${params.policyId}`);
    if (!pRow) {
      throw new OrgError('ABSENT', 'Referenced expense policy not found');
    }
    if (pRow.record.account !== params.account) {
      throw new OrgError('SCOPE', 'Expense policy belongs to a different vault');
    }
    matchedPolicy = pRow.record;
  } else {
    const allPolicies = await readPageMetadataByPrefix<ExpensePolicyRecord>(tx, tenant, 'exp_policy:');
    const candidates = allPolicies
      .map((r) => r.record)
      .filter(
        (p) =>
          p.kind === 'expense_policy' &&
          p.active &&
          p.account === params.account &&
          sameAsset(p.asset, params.asset) &&
          (p.departmentId === null || p.departmentId === params.departmentId),
      )
      .sort((a, b) => compareAscii(a.id, b.id));
    if (candidates.length > 0) {
      const deptSpecific = candidates.find((c) => c.departmentId === params.departmentId);
      matchedPolicy = deptSpecific ?? candidates[0];
    }
  }

  const resolvedPoolId = params.poolId ?? matchedPolicy?.poolId ?? null;
  let poolRemaining: string | null = null;
  if (resolvedPoolId !== null) {
    const poolRow = await readOnePageMetadata<BudgetPoolRecord>(tx, tenant, `pool:${resolvedPoolId}`);
    if (!poolRow) {
      throw new OrgError('ABSENT', 'Referenced budget pool not found');
    }
    const pool = poolRow.record;
    if (pool.account !== params.account) {
      throw new OrgError('SCOPE', 'Budget pool belongs to a different vault');
    }
    if (!sameAsset(pool.asset, params.asset)) {
      return {
        decision: {
          allowed: false,
          approvalRequired: true,
          autoApproveEligible: false,
          policyId: matchedPolicy?.id ?? null,
          policyVersion: matchedPolicy?.version ?? null,
          reasons: ['Expense asset does not match budget pool asset'],
        },
        resolvedPoolId,
        resolvedCostCenter: costCenter ?? pool.costCenter,
      };
    }
    if (pool.status !== 'active') {
      return {
        decision: {
          allowed: false,
          approvalRequired: true,
          autoApproveEligible: false,
          policyId: matchedPolicy?.id ?? null,
          policyVersion: matchedPolicy?.version ?? null,
          reasons: [`Budget pool ${resolvedPoolId} is ${pool.status}`],
        },
        resolvedPoolId,
        resolvedCostCenter: costCenter ?? pool.costCenter,
      };
    }
    const committed = await computePoolCommittedInTx(tx, tenant, resolvedPoolId, params.asset);
    const cap = BigInt(pool.allocatedCap);
    poolRemaining = String(cap > committed ? cap - committed : 0n);
    if (costCenter === null) {
      costCenter = pool.costCenter;
    }
  }

  if (matchedPolicy) {
    const decision = evaluateExpensePolicyPure(matchedPolicy, {
      category: params.category,
      asset: params.asset,
      q: params.q,
      fee: params.fee,
      poolRemaining,
    });
    return { decision, resolvedPoolId, resolvedCostCenter: costCenter };
  }

  if (poolRemaining !== null && BigInt(params.q) + BigInt(params.fee) > BigInt(poolRemaining)) {
    return {
      decision: {
        allowed: false,
        approvalRequired: true,
        autoApproveEligible: false,
        policyId: null,
        policyVersion: null,
        reasons: [`Expense exceeds budget pool remaining ${poolRemaining}`],
      },
      resolvedPoolId,
      resolvedCostCenter: costCenter,
    };
  }

  return {
    decision: {
      allowed: true,
      approvalRequired: true,
      autoApproveEligible: false,
      policyId: null,
      policyVersion: null,
      reasons: [],
    },
    resolvedPoolId,
    resolvedCostCenter: costCenter,
  };
}

export async function evaluateExpensePolicy(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  input: unknown,
): Promise<ExpensePolicyDecision> {
  const tenant = validateTenantScope(tenantInput);
  const body = assertPlainRecord(
    input,
    ['account', 'departmentId', 'poolId', 'policyId', 'asset', 'category', 'q', 'fee'],
    ['account', 'asset', 'category', 'q'],
    'expensePolicyEvaluation',
  );
  const account = assertKeyHex(body.account, 'account');
  const departmentId =
    body.departmentId === undefined || body.departmentId === null
      ? null
      : assertSafeId(body.departmentId, 'departmentId');
  const poolId =
    body.poolId === undefined || body.poolId === null
      ? null
      : assertSafeId(body.poolId, 'poolId');
  const policyId =
    body.policyId === undefined || body.policyId === null
      ? null
      : assertSafeId(body.policyId, 'policyId');
  const assetVal = assertAsset(body.asset);
  const category = assertCategory(body.category);
  const q = assertPositiveAmount(body.q, 'q');
  const fee = body.fee === undefined ? '0' : assertNonNegAmount(body.fee, 'fee');

  await authorizeMember(db, tenant, actorUserId, 'expense:read', account);

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account);
    const { decision } = await resolvePolicyAndPoolInTx(tx, tenant, {
      account,
      departmentId,
      poolId,
      policyId,
      asset: assetVal,
      category,
      q,
      fee,
    });
    return decision;
  });
}

export async function submitExpense(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  input: unknown,
  deps: TreasuryExecutionDeps = {},
): Promise<{
  readonly created: boolean;
  readonly expense: ExpenseDetailRecord;
  readonly policyDecision: ExpensePolicyDecision;
}> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const body = assertPlainRecord(
    input,
    [
      'id',
      'op',
      'category',
      'departmentId',
      'costCenter',
      'poolId',
      'policyId',
      'asset',
      'q',
      'fee',
      'networkFee',
      'collateralLoss',
      'merchant',
      'description',
      'initialStatus',
    ],
    ['op', 'category', 'asset', 'q'],
    'expenseSubmit',
  );
  const id = body.id === undefined ? randomUUID() : assertUuidV4(body.id, 'id');
  const op = assertUuidV4(body.op, 'op');
  const category = assertCategory(body.category);
  const departmentId =
    body.departmentId === undefined || body.departmentId === null
      ? null
      : assertSafeId(body.departmentId, 'departmentId');
  const explicitCostCenter =
    body.costCenter === undefined || body.costCenter === null
      ? null
      : assertNonEmptyLabel(body.costCenter, 'costCenter', 64);
  const poolId =
    body.poolId === undefined || body.poolId === null
      ? null
      : assertSafeId(body.poolId, 'poolId');
  const policyId =
    body.policyId === undefined || body.policyId === null
      ? null
      : assertSafeId(body.policyId, 'policyId');
  const assetVal = assertAsset(body.asset);
  const q = assertPositiveAmount(body.q, 'q');
  const fee = body.fee === undefined ? '0' : assertNonNegAmount(body.fee, 'fee');
  const networkFee = body.networkFee === undefined ? '0' : assertNonNegAmount(body.networkFee, 'networkFee');
  const collateralLoss =
    body.collateralLoss === undefined ? '0' : assertNonNegAmount(body.collateralLoss, 'collateralLoss');
  const merchant =
    body.merchant === undefined || body.merchant === null ? null : assertHex32(body.merchant, 'merchant');
  const description = assertSafeDescription(body.description);
  const initialStatus =
    body.initialStatus === undefined
      ? 'submitted'
      : body.initialStatus === 'pending' || body.initialStatus === 'submitted'
        ? body.initialStatus
        : (() => {
            throw new OrgError('INVALID', 'initialStatus must be pending or submitted');
          })();

  await authorizeMember(db, tenant, actorUserId, 'expense:manage_assigned', account);

  let gatewayTx: string | null = null;
  let gatewayReceiptId: string | null = null;
  if (deps.gateway) {
    const scopeVal = defaultScopeForAccount(tenant, account, deps.scopePrincipal);
    let opView;
    try {
      opView = await deps.gateway.get(scopeVal, op);
    } catch (err) {
      throw mapExternalFailure(err);
    }
    if (opView.status === 'rejected' || opView.status === 'failed') {
      throw new OrgError('POLICY', `Gateway operation ${op} terminated with ${opView.status}`);
    }
    gatewayTx = opView.tx;
    gatewayReceiptId = opView.receiptId;
  }

  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Expense vault');

    const existingRow = await tx.queryOne<{
      id: string;
      op_id: string;
      category: string;
      status: string;
    }>(
      'SELECT id, op_id, category, status FROM expense WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
      [tenant.org, tenant.network, account, id],
    );
    const existingMeta = await readOnePageMetadata<ExpenseDetailRecord>(tx, tenant, `exp_meta:${id}`);

    if (existingRow) {
      if (
        existingRow.op_id !== op ||
        existingRow.category !== category ||
        (existingMeta && (existingMeta.record.q !== q || !sameAsset(existingMeta.record.asset, assetVal)))
      ) {
        throw new OrgError('CONFLICT', 'Duplicate expense id with mismatched payload');
      }
      if (existingMeta) {
        return {
          created: false,
          expense: existingMeta.record,
          policyDecision: {
            allowed: true,
            approvalRequired: existingMeta.record.approvalRequired,
            autoApproveEligible: !existingMeta.record.approvalRequired,
            policyId: existingMeta.record.policyId,
            policyVersion: null,
            reasons: [],
          },
        };
      }
    }

    const dupOp = await tx.queryOne<{ id: string }>(
      `SELECT id FROM expense
       WHERE org_id = $1 AND network = $2 AND account = $3 AND op_id = $4 AND id <> $5`,
      [tenant.org, tenant.network, account, op, id],
    );
    if (dupOp) {
      throw new OrgError('CONFLICT', `Operation ${op} is already bound to expense ${dupOp.id}`);
    }

    const { decision, resolvedPoolId, resolvedCostCenter } = await resolvePolicyAndPoolInTx(tx, tenant, {
      account,
      departmentId,
      poolId,
      policyId,
      asset: assetVal,
      category,
      q,
      fee,
    });
    if (!decision.allowed) {
      throw new OrgError('POLICY', decision.reasons.join('; '));
    }

    const finalStatus: ExpenseStatus =
      initialStatus === 'submitted' && decision.autoApproveEligible ? 'approved' : initialStatus;

    await tx.execute(
      `INSERT INTO expense (org_id, network, account, id, op_id, category, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tenant.org, tenant.network, account, id, op, category, finalStatus],
    );

    const detail: ExpenseDetailRecord = {
      kind: 'expense_detail',
      id,
      account,
      op,
      category,
      departmentId,
      costCenter: explicitCostCenter ?? resolvedCostCenter,
      poolId: resolvedPoolId,
      policyId: decision.policyId,
      asset: assetVal,
      q,
      fee,
      networkFee,
      collateralLoss,
      merchant,
      tx: gatewayTx,
      receiptId: gatewayReceiptId,
      description,
      approvalRequired: decision.approvalRequired,
      approvedBy: finalStatus === 'approved' ? actorUserId : null,
      rejectedBy: null,
      rejectedReason: null,
      disputedBy: null,
      disputedReason: null,
      status: finalStatus,
      createdAtMs: nowStr,
      updatedAtMs: nowStr,
      version: '1',
    };

    await writePageMetadataCas(tx, tenant, `exp_meta:${id}`, 0n, detail);
    return {
      created: true,
      expense: detail,
      policyDecision: decision,
    };
  });
}

async function loadExpenseInTx(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
  expenseId: string,
): Promise<{
  readonly row: { id: string; op_id: string; category: string; status: ExpenseStatus };
  readonly meta: { readonly version: bigint; readonly record: ExpenseDetailRecord } | null;
}> {
  const row = await tx.queryOne<{
    id: string;
    op_id: string;
    category: string;
    status: string;
  }>(
    'SELECT id, op_id, category, status FROM expense WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
    [tenant.org, tenant.network, account, expenseId],
  );
  if (!row) {
    throw new OrgError('ABSENT', 'Expense not found');
  }
  const meta = await readOnePageMetadata<ExpenseDetailRecord>(tx, tenant, `exp_meta:${expenseId}`);
  return {
    row: {
      id: row.id,
      op_id: row.op_id,
      category: row.category,
      status: row.status as ExpenseStatus,
    },
    meta: meta ? { version: meta.version, record: meta.record } : null,
  };
}

function defaultDetailFromRow(
  row: { id: string; op_id: string; category: string; status: ExpenseStatus },
  account: string,
  nowStr: string,
): ExpenseDetailRecord {
  return {
    kind: 'expense_detail',
    id: row.id,
    account,
    op: row.op_id,
    category: row.category,
    departmentId: null,
    costCenter: null,
    poolId: null,
    policyId: null,
    asset: { policy: '', name: '' },
    q: '1',
    fee: '0',
    networkFee: '0',
    collateralLoss: '0',
    merchant: null,
    tx: null,
    receiptId: null,
    description: '',
    approvalRequired: true,
    approvedBy: null,
    rejectedBy: null,
    rejectedReason: null,
    disputedBy: null,
    disputedReason: null,
    status: row.status,
    createdAtMs: nowStr,
    updatedAtMs: nowStr,
    version: '0',
  };
}

export async function approveExpense(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  expenseIdInput: string,
  deps: { readonly clock?: () => bigint } = {},
): Promise<ExpenseDetailRecord> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const expenseId = assertUuidV4(expenseIdInput, 'expenseId');
  await authorizeMember(db, tenant, actorUserId, 'proposal:vote');
  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());

  return db.withTenantTx(tenant, async (tx) => {
    const { row, meta } = await loadExpenseInTx(tx, tenant, account, expenseId);
    if (row.status !== 'pending' && row.status !== 'submitted') {
      throw new OrgError('CONFLICT', `Cannot approve expense in status ${row.status}`);
    }
    await tx.execute(
      `UPDATE expense SET status = 'approved'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
      [tenant.org, tenant.network, account, expenseId],
    );
    const base = meta ? meta.record : defaultDetailFromRow(row, account, nowStr);
    const curVer = meta ? meta.version : 0n;
    const updated: ExpenseDetailRecord = {
      ...base,
      status: 'approved',
      approvedBy: actorUserId,
      updatedAtMs: nowStr,
      version: String(curVer + 1n),
    };
    await writePageMetadataCas(tx, tenant, `exp_meta:${expenseId}`, curVer, updated);
    return updated;
  });
}

export async function rejectExpense(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  expenseIdInput: string,
  input: unknown = {},
  deps: { readonly clock?: () => bigint } = {},
): Promise<ExpenseDetailRecord> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const expenseId = assertUuidV4(expenseIdInput, 'expenseId');
  const body = assertPlainRecord(input, ['reason'], [], 'expenseReject');
  const reason =
    body.reason === undefined || body.reason === null
      ? 'Rejected by finance reviewer'
      : assertNonEmptyLabel(body.reason, 'reason', 256);

  await authorizeMember(db, tenant, actorUserId, 'proposal:vote');
  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());

  return db.withTenantTx(tenant, async (tx) => {
    const { row, meta } = await loadExpenseInTx(tx, tenant, account, expenseId);
    if (row.status !== 'pending' && row.status !== 'submitted') {
      throw new OrgError('CONFLICT', `Cannot reject expense in status ${row.status}`);
    }
    await tx.execute(
      `UPDATE expense SET status = 'rejected'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
      [tenant.org, tenant.network, account, expenseId],
    );
    const base = meta ? meta.record : defaultDetailFromRow(row, account, nowStr);
    const curVer = meta ? meta.version : 0n;
    const updated: ExpenseDetailRecord = {
      ...base,
      status: 'rejected',
      rejectedBy: actorUserId,
      rejectedReason: reason,
      updatedAtMs: nowStr,
      version: String(curVer + 1n),
    };
    await writePageMetadataCas(tx, tenant, `exp_meta:${expenseId}`, curVer, updated);
    return updated;
  });
}

// Disputed delivery never refunds confirmed ledger state (C-BIZ-03).
export async function disputeExpense(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  expenseIdInput: string,
  input: unknown = {},
  deps: { readonly clock?: () => bigint } = {},
): Promise<{ readonly expense: ExpenseDetailRecord; readonly ledgerRefunded: '0' }> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const expenseId = assertUuidV4(expenseIdInput, 'expenseId');
  const body = assertPlainRecord(input, ['reason'], [], 'expenseDispute');
  const reason =
    body.reason === undefined || body.reason === null
      ? 'Delivery disputed'
      : assertNonEmptyLabel(body.reason, 'reason', 256);

  await authorizeAnyMemberPermission(
    db,
    tenant,
    actorUserId,
    ['proposal:vote', 'expense:manage_assigned'],
    account,
  );
  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());

  const updated = await db.withTenantTx(tenant, async (tx) => {
    const { row, meta } = await loadExpenseInTx(tx, tenant, account, expenseId);
    if (row.status === 'rejected') {
      throw new OrgError('CONFLICT', 'Cannot dispute a rejected expense');
    }
    if (row.status === 'disputed') {
      return meta ? meta.record : defaultDetailFromRow(row, account, nowStr);
    }
    await tx.execute(
      `UPDATE expense SET status = 'disputed'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
      [tenant.org, tenant.network, account, expenseId],
    );
    const base = meta ? meta.record : defaultDetailFromRow(row, account, nowStr);
    const curVer = meta ? meta.version : 0n;
    const nextRecord: ExpenseDetailRecord = {
      ...base,
      status: 'disputed',
      disputedBy: actorUserId,
      disputedReason: reason,
      updatedAtMs: nowStr,
      version: String(curVer + 1n),
    };
    await writePageMetadataCas(tx, tenant, `exp_meta:${expenseId}`, curVer, nextRecord);
    return nextRecord;
  });

  return { expense: updated, ledgerRefunded: '0' };
}

export async function reconcileExpense(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  expenseIdInput: string,
  input: unknown = {},
  deps: TreasuryExecutionDeps = {},
): Promise<ExpenseDetailRecord> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  const expenseId = assertUuidV4(expenseIdInput, 'expenseId');
  const body = assertPlainRecord(
    input,
    ['tx', 'receiptId', 'fee', 'networkFee', 'collateralLoss', 'merchant'],
    [],
    'expenseReconcile',
  );
  const explicitTx = body.tx === undefined || body.tx === null ? null : assertHex32(body.tx, 'tx');
  const explicitReceiptId =
    body.receiptId === undefined || body.receiptId === null ? null : assertUuidV4(body.receiptId, 'receiptId');
  const explicitFee = body.fee === undefined ? null : assertNonNegAmount(body.fee, 'fee');
  const explicitNetworkFee = body.networkFee === undefined ? null : assertNonNegAmount(body.networkFee, 'networkFee');
  const explicitCollateralLoss =
    body.collateralLoss === undefined ? null : assertNonNegAmount(body.collateralLoss, 'collateralLoss');
  const explicitMerchant =
    body.merchant === undefined || body.merchant === null ? null : assertHex32(body.merchant, 'merchant');

  await authorizeAnyMemberPermission(db, tenant, actorUserId, ['proposal:vote', 'job:manage']);
  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());

  let gatewayReceipt: Receipt | null = null;
  if (deps.gateway) {
    const existingRow = await db.withTenantTx(tenant, (tx) =>
      tx.queryOne<{ op_id: string }>(
        'SELECT op_id FROM expense WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
        [tenant.org, tenant.network, account, expenseId],
      ),
    );
    if (existingRow) {
      try {
        gatewayReceipt = await deps.gateway.receipt(
          defaultScopeForAccount(tenant, account, deps.scopePrincipal),
          existingRow.op_id,
        );
      } catch {
        gatewayReceipt = null;
      }
    }
  }

  return db.withTenantTx(tenant, async (tx) => {
    const { row, meta } = await loadExpenseInTx(tx, tenant, account, expenseId);
    if (row.status !== 'approved' && row.status !== 'reconciled') {
      throw new OrgError('CONFLICT', `Cannot reconcile expense in status ${row.status}`);
    }

    const projRow = await tx.queryOne<{ receipt: string | { op: { status: string; tx: string | null; receiptId: string | null } } }>(
      `SELECT receipt FROM projection
       WHERE org_id = $1 AND network = $2 AND account = $3 AND op_id = $4`,
      [tenant.org, tenant.network, account, row.op_id],
    );
    const projOp = projRow ? parseJsonColumn<{ op: { status: string; tx: string | null; receiptId: string | null } }>(projRow.receipt).op : null;

    const resolvedTx = explicitTx ?? gatewayReceipt?.tx ?? projOp?.tx ?? meta?.record.tx ?? null;
    if (!resolvedTx) {
      throw new OrgError('CONFLICT', 'Cannot reconcile expense without confirmed transaction hash');
    }

    const canonicalJournalLeg = await tx.queryOne<{ tx: string }>(
      `SELECT tx FROM journal
       WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND canonical = TRUE
       LIMIT 1`,
      [tenant.org, tenant.network, account, resolvedTx],
    );
    const projConfirmed = projOp?.status === 'confirmed';
    if (!canonicalJournalLeg && !projConfirmed && !gatewayReceipt) {
      throw new OrgError('CONFLICT', 'Linked operation is not confirmed in canonical ledger or projection');
    }

    await tx.execute(
      `UPDATE expense SET status = 'reconciled'
       WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
      [tenant.org, tenant.network, account, expenseId],
    );

    const base = meta ? meta.record : defaultDetailFromRow(row, account, nowStr);
    const curVer = meta ? meta.version : 0n;
    const updated: ExpenseDetailRecord = {
      ...base,
      tx: resolvedTx,
      receiptId: explicitReceiptId ?? gatewayReceipt?.id ?? projOp?.receiptId ?? base.receiptId,
      fee: explicitFee ?? gatewayReceipt?.fee ?? base.fee,
      networkFee: explicitNetworkFee ?? gatewayReceipt?.networkFee ?? base.networkFee,
      collateralLoss: explicitCollateralLoss ?? gatewayReceipt?.collateralLoss ?? base.collateralLoss,
      merchant: explicitMerchant ?? gatewayReceipt?.merchant ?? base.merchant,
      status: 'reconciled',
      updatedAtMs: nowStr,
      version: String(curVer + 1n),
    };
    await writePageMetadataCas(tx, tenant, `exp_meta:${expenseId}`, curVer, updated);
    return updated;
  });
}

export async function listExpenses(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: { after?: string; limit?: unknown; account?: string; status?: string } = {},
): Promise<PageResult<ExpenseDetailRecord>> {
  const tenant = validateTenantScope(tenantInput);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const member =
    accountFilter !== undefined
      ? await authorizeMember(db, tenant, actorUserId, 'expense:read', accountFilter)
      : await authorizeMember(db, tenant, actorUserId, 'vault:read');
  if (accountFilter === undefined && (member.role === 'developer' || member.role === 'operator')) {
    throw new OrgError('SCOPE', `Role ${member.role} cannot read treasury expenses`);
  }
  const statusFilter = query.status;
  if (statusFilter !== undefined && !(EXPENSE_STATUSES as readonly string[]).includes(statusFilter)) {
    throw new OrgError('INVALID', 'Invalid expense status filter');
  }

  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: 'treasury_expenses',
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

    const rows = await tx.query<{
      account: string;
      id: string;
      op_id: string;
      category: string;
      status: string;
    }>(
      `SELECT account, id, op_id, category, status
       FROM expense
       WHERE org_id = $1 AND network = $2
       ORDER BY id ASC`,
      [tenant.org, tenant.network],
    );
    const metaRows = await readPageMetadataByPrefix<ExpenseDetailRecord>(tx, tenant, 'exp_meta:');
    const metaById = new Map(metaRows.map((m) => [m.record.id, m.record]));

    const out: ExpenseDetailRecord[] = [];
    for (const r of rows) {
      if (accountFilter && r.account !== accountFilter) continue;
      if (assigned && !assigned.has(r.account)) continue;
      const status = r.status as ExpenseStatus;
      if (statusFilter && status !== statusFilter) continue;
      const meta = metaById.get(r.id);
      if (meta) {
        out.push({ ...meta, status });
      } else {
        out.push(
          defaultDetailFromRow(
            { id: r.id, op_id: r.op_id, category: r.category, status },
            r.account,
            '0',
          ),
        );
      }
    }
    return out;
  });

  const filtered = afterId ? items.filter((e) => compareAscii(e.id, afterId) > 0) : items;
  return paginateRows(filtered.slice(0, limit + 1), limit, (e) => e.id, cursorKey, scopeDesc);
}
