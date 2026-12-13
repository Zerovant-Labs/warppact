import type { Operation, Receipt } from '@warppact/contracts-v2';
import {
  assertAsset,
  assertKeyHex,
  assertNonNegAmount,
  authorizeMember,
  parseJsonColumn,
  validateTenantScope,
} from '../base/index.ts';
import type {
  Asset,
  DbAdapter,
  TenantScope,
} from '../base/index.ts';
import {
  assertNonEmptyLabel,
  assertSafeId,
  assetKey,
  compareAscii,
  defaultScopeForAccount,
  readPageMetadataByPrefix,
} from './allocations.ts';
import type {
  AllocationIntentRecord,
  DepartmentRecord,
  TreasuryExecutionDeps,
} from './allocations.ts';
import type { ExpenseDetailRecord, ExpenseStatus } from './expenses.ts';
import { verifyInternalNetZeroInTx } from './reconciliation.ts';
import type { InternalNetAuditReport } from './reconciliation.ts';

export const TREASURY_CSV_HEADERS = [
  'account',
  'tx',
  'output_index',
  'block',
  'slot',
  'asset_policy',
  'asset_name',
  'leg',
  'direction',
  'category',
  'q',
  'fee',
  'network_fee',
  'collateral_loss',
  'op_id',
  'receipt_id',
  'merchant',
  'delivery',
  'expense_id',
  'expense_category',
  'expense_status',
  'department_id',
  'cost_center',
  'canonical',
  'provenance_network',
  'provenance_org',
  'provenance_slot',
  'provenance_block',
  'provenance_confidence',
] as const;

export type TreasuryReportRow = {
  readonly id: string;
  readonly account: string;
  readonly tx: string;
  readonly outputIndex: string;
  readonly block: string;
  readonly slot: string;
  readonly asset: Asset;
  readonly leg: string;
  readonly direction: 'credit' | 'debit';
  readonly category: string;
  readonly q: string;
  readonly fee: string;
  readonly networkFee: string;
  readonly collateralLoss: string;
  readonly opId: string | null;
  readonly receiptId: string | null;
  readonly merchant: string | null;
  readonly delivery: Operation['delivery'] | null;
  readonly expenseId: string | null;
  readonly expenseCategory: string | null;
  readonly expenseStatus: ExpenseStatus | null;
  readonly departmentId: string | null;
  readonly costCenter: string | null;
  readonly canonical: boolean;
  readonly provenance: {
    readonly network: string;
    readonly org: string;
    readonly cursorSlot: string | null;
    readonly cursorBlock: string | null;
    readonly confidence: 'confirmed' | 'pending' | 'stale';
  };
};

export type TreasuryAssetReportSummary = {
  readonly asset: Asset;
  readonly funded: string;
  readonly spent: string;
  readonly protocolFees: string;
  readonly sweptFees: string;
  readonly withdrawn: string;
  readonly locked: string;
  readonly internalCredit: string;
  readonly internalDebit: string;
  readonly internalNetDelta: string;
  readonly netCanonicalBalance: string;
  readonly pendingReserved: string;
  readonly disputedAmount: string;
};

export type TreasuryFinancialReport = {
  readonly schemaVersion: '2';
  readonly generatedAtMs: string;
  readonly provenance: {
    readonly network: string;
    readonly org: string;
    readonly cursorSlot: string | null;
    readonly cursorBlock: string | null;
    readonly confidence: 'confirmed' | 'pending' | 'stale';
  };
  readonly summary: {
    readonly byAsset: readonly TreasuryAssetReportSummary[];
    readonly internalAudit: InternalNetAuditReport;
    readonly expenseCounts: Readonly<Record<ExpenseStatus, string>>;
    readonly disputedLedgerRefunded: '0';
    readonly canonicalLegCount: string;
    readonly pendingAllocationCount: string;
  };
  readonly items: readonly TreasuryReportRow[];
  readonly expenses: readonly ExpenseDetailRecord[];
  readonly pendingAllocations: readonly AllocationIntentRecord[];
};

export type TreasuryReportQuery = {
  readonly account?: string;
  readonly departmentId?: string;
  readonly costCenter?: string;
  readonly fromSlot?: string;
  readonly toSlot?: string;
};

function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export async function generateTreasuryReport(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  query: TreasuryReportQuery = {},
  deps: TreasuryExecutionDeps = {},
): Promise<TreasuryFinancialReport> {
  const tenant = validateTenantScope(tenantInput);
  await authorizeMember(db, tenant, actorUserId, 'report:export');

  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const deptFilter = query.departmentId !== undefined ? assertSafeId(query.departmentId, 'departmentId') : undefined;
  const costCenterFilter =
    query.costCenter !== undefined ? assertNonEmptyLabel(query.costCenter, 'costCenter', 64) : undefined;
  const fromSlot = query.fromSlot !== undefined ? BigInt(assertNonNegAmount(query.fromSlot, 'fromSlot')) : null;
  const toSlot = query.toSlot !== undefined ? BigInt(assertNonNegAmount(query.toSlot, 'toSlot')) : null;

  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const generatedAtMs = String(clock());

  const snapshot = await db.withTenantTx(tenant, async (tx) => {
    const cursorRow = await tx.queryOne<{ slot: number | string | bigint; block: string }>(
      'SELECT slot, block FROM cursor WHERE network = $1',
      [tenant.network],
    );
    const cursorSlot = cursorRow ? String(cursorRow.slot) : null;
    const cursorBlock = cursorRow ? cursorRow.block : null;

    const deptMeta = await readPageMetadataByPrefix<DepartmentRecord>(tx, tenant, 'dept:');
    const deptByAccount = new Map<string, DepartmentRecord>();
    for (const d of deptMeta) {
      if (d.record.kind === 'department') {
        deptByAccount.set(d.record.account, d.record);
      }
    }

    const expRows = await tx.query<{ account: string; id: string; op_id: string; category: string; status: string }>(
      'SELECT account, id, op_id, category, status FROM expense WHERE org_id = $1 AND network = $2 ORDER BY id ASC',
      [tenant.org, tenant.network],
    );
    const expMetaRows = await readPageMetadataByPrefix<ExpenseDetailRecord>(tx, tenant, 'exp_meta:');
    const expMetaById = new Map(expMetaRows.map((m) => [m.record.id, m.record]));

    const projRows = await tx.query<{ account: string; op_id: string; receipt: string | Record<string, unknown> }>(
      'SELECT account, op_id, receipt FROM projection WHERE org_id = $1 AND network = $2 ORDER BY version ASC',
      [tenant.org, tenant.network],
    );
    const projByOp = new Map<string, { account: string; op: Operation }>();
    const projByTx = new Map<string, { account: string; op: Operation }>();
    for (const pr of projRows) {
      const parsed = parseJsonColumn<{ op?: Operation }>(pr.receipt);
      if (parsed.op) {
        projByOp.set(pr.op_id, { account: pr.account, op: parsed.op });
        if (parsed.op.tx) {
          projByTx.set(`${pr.account}:${parsed.op.tx}`, { account: pr.account, op: parsed.op });
        }
      }
    }

    const allocIntents = await readPageMetadataByPrefix<AllocationIntentRecord>(tx, tenant, 'alloc:');
    const journalRows = await tx.query<{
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
       ORDER BY slot ASC, block ASC, tx ASC, output_index ASC, leg ASC`,
      [tenant.org, tenant.network],
    );

    const internalAudit = await verifyInternalNetZeroInTx(tx, tenant);
    return {
      cursorSlot,
      cursorBlock,
      deptByAccount,
      expRows,
      expMetaById,
      projByOp,
      projByTx,
      allocIntents,
      journalRows,
      internalAudit,
    };
  });

  // Optionally enrich confirmed operations with Gateway receipts if gateway is wired.
  const gatewayReceipts = new Map<string, Receipt>();
  if (deps.gateway) {
    for (const [opId, info] of snapshot.projByOp.entries()) {
      if (info.op.status === 'confirmed' || info.op.receiptId) {
        try {
          const r = await deps.gateway.receipt(
            defaultScopeForAccount(tenant, info.account, deps.scopePrincipal),
            opId,
          );
          gatewayReceipts.set(opId, r);
        } catch {
          // Receipt lookup optional for journal-only rows.
        }
      }
    }
  }

  const expenses: ExpenseDetailRecord[] = [];
  const expenseByAccountTx = new Map<string, ExpenseDetailRecord>();
  const expenseByOp = new Map<string, ExpenseDetailRecord>();
  const expCounts: Record<ExpenseStatus, number> = {
    pending: 0,
    submitted: 0,
    approved: 0,
    reconciled: 0,
    rejected: 0,
    disputed: 0,
  };
  const disputedByAsset = new Map<string, bigint>();

  for (const er of snapshot.expRows) {
    const meta = snapshot.expMetaById.get(er.id);
    const dept = snapshot.deptByAccount.get(er.account);
    const status = er.status as ExpenseStatus;
    const proj = snapshot.projByOp.get(er.op_id);
    const gwRec = gatewayReceipts.get(er.op_id);
    const resolvedDept = meta?.departmentId ?? dept?.id ?? null;
    const resolvedCostCenter = meta?.costCenter ?? dept?.costCenter ?? null;

    if (accountFilter && er.account !== accountFilter) continue;
    if (deptFilter && resolvedDept !== deptFilter) continue;
    if (costCenterFilter && resolvedCostCenter !== costCenterFilter) continue;

    const record: ExpenseDetailRecord = meta
      ? {
          ...meta,
          status,
          departmentId: resolvedDept,
          costCenter: resolvedCostCenter,
          tx: meta.tx ?? gwRec?.tx ?? proj?.op.tx ?? null,
          receiptId: meta.receiptId ?? gwRec?.id ?? proj?.op.receiptId ?? null,
          fee: gwRec?.fee ?? meta.fee,
          networkFee: gwRec?.networkFee ?? meta.networkFee,
          collateralLoss: gwRec?.collateralLoss ?? meta.collateralLoss,
          merchant: gwRec?.merchant ?? meta.merchant,
        }
      : {
          kind: 'expense_detail',
          id: er.id,
          account: er.account,
          op: er.op_id,
          category: er.category,
          departmentId: resolvedDept,
          costCenter: resolvedCostCenter,
          poolId: null,
          policyId: null,
          asset: gwRec?.asset ?? { policy: '', name: '' },
          q: gwRec?.q ?? '0',
          fee: gwRec?.fee ?? '0',
          networkFee: gwRec?.networkFee ?? '0',
          collateralLoss: gwRec?.collateralLoss ?? '0',
          merchant: gwRec?.merchant ?? null,
          tx: gwRec?.tx ?? proj?.op.tx ?? null,
          receiptId: gwRec?.id ?? proj?.op.receiptId ?? null,
          description: '',
          approvalRequired: true,
          approvedBy: null,
          rejectedBy: null,
          rejectedReason: null,
          disputedBy: null,
          disputedReason: null,
          status,
          createdAtMs: '0',
          updatedAtMs: '0',
          version: '0',
        };

    expenses.push(record);
    expCounts[status] += 1;
    expenseByOp.set(er.op_id, record);
    if (record.tx) {
      expenseByAccountTx.set(`${er.account}:${record.tx}`, record);
    }
    if (status === 'disputed' && record.q !== '0') {
      const aKey = assetKey(record.asset);
      disputedByAsset.set(aKey, (disputedByAsset.get(aKey) ?? 0n) + BigInt(record.q));
    }
  }

  const pendingAllocations: AllocationIntentRecord[] = [];
  const pendingByAsset = new Map<string, bigint>();
  for (const item of snapshot.allocIntents) {
    const rec = item.record;
    if (rec.kind !== 'allocation_intent' || !rec.reserved) continue;
    const dept = snapshot.deptByAccount.get(rec.child) ?? snapshot.deptByAccount.get(rec.account);
    if (accountFilter && rec.account !== accountFilter && rec.child !== accountFilter) continue;
    if (deptFilter && rec.departmentId !== deptFilter && dept?.id !== deptFilter) continue;
    if (costCenterFilter && dept?.costCenter !== costCenterFilter) continue;
    pendingAllocations.push(rec);
    const aKey = assetKey(rec.asset);
    pendingByAsset.set(aKey, (pendingByAsset.get(aKey) ?? 0n) + BigInt(rec.q));
  }

  const hasPendingProj = Array.from(snapshot.projByOp.values()).some(
    (p) =>
      (!accountFilter || p.account === accountFilter) &&
      p.op.status !== 'confirmed' &&
      p.op.status !== 'rejected' &&
      p.op.status !== 'failed',
  );
  const reportConfidence: 'confirmed' | 'pending' | 'stale' =
    hasPendingProj || pendingAllocations.length > 0 ? 'pending' : 'confirmed';

  // Aggregate fee legs by (account, tx, asset) so principal 'pay' rows carry their exact fee leg if no receipt is attached.
  const feeLegByTxAsset = new Map<string, bigint>();
  for (const r of snapshot.journalRows) {
    if (r.category === 'fee' && r.direction === 'debit') {
      const aVal = assertAsset(parseJsonColumn<unknown>(r.asset));
      const key = `${r.account}:${r.tx}:${assetKey(aVal)}`;
      feeLegByTxAsset.set(key, (feeLegByTxAsset.get(key) ?? 0n) + BigInt(r.q));
    }
  }

  const items: TreasuryReportRow[] = [];
  const assetAccMap = new Map<
    string,
    {
      asset: Asset;
      funded: bigint;
      spent: bigint;
      protocolFees: bigint;
      sweptFees: bigint;
      withdrawn: bigint;
      locked: bigint;
      internalCredit: bigint;
      internalDebit: bigint;
      netBalance: bigint;
    }
  >();

  for (const r of snapshot.journalRows) {
    const slotBig = BigInt(r.slot);
    if (fromSlot !== null && slotBig < fromSlot) continue;
    if (toSlot !== null && slotBig > toSlot) continue;
    if (accountFilter && r.account !== accountFilter) continue;

    const dept = snapshot.deptByAccount.get(r.account);
    const projEntry = snapshot.projByTx.get(`${r.account}:${r.tx}`);
    const expEntry =
      expenseByAccountTx.get(`${r.account}:${r.tx}`) ??
      (projEntry ? expenseByOp.get(projEntry.op.id) : undefined);

    const rowDeptId = expEntry?.departmentId ?? dept?.id ?? null;
    const rowCostCenter = expEntry?.costCenter ?? dept?.costCenter ?? null;
    if (deptFilter && rowDeptId !== deptFilter) continue;
    if (costCenterFilter && rowCostCenter !== costCenterFilter) continue;

    const assetVal = assertAsset(parseJsonColumn<unknown>(r.asset));
    const aKey = assetKey(assetVal);
    const qBig = BigInt(r.q);
    const dir = r.direction === 'credit' ? 'credit' : 'debit';

    const acc = assetAccMap.get(aKey) ?? {
      asset: assetVal,
      funded: 0n,
      spent: 0n,
      protocolFees: 0n,
      sweptFees: 0n,
      withdrawn: 0n,
      locked: 0n,
      internalCredit: 0n,
      internalDebit: 0n,
      netBalance: 0n,
    };

    const isLock = r.category === 'payroll' || r.category === 'campaign' || r.category === 'reserve';
    if (dir === 'credit') {
      acc.netBalance += qBig;
      if (isLock) acc.locked += qBig;
      if (r.category === 'fund') acc.funded += qBig;
      if (r.category === 'internal') acc.internalCredit += qBig;
    } else {
      acc.netBalance -= qBig;
      if (isLock) acc.locked = acc.locked >= qBig ? acc.locked - qBig : 0n;
      if (r.category === 'pay') acc.spent += qBig;
      if (r.category === 'fee') acc.protocolFees += qBig;
      if (r.category === 'sweep') acc.sweptFees += qBig;
      if (r.category === 'withdraw' || r.category === 'close') acc.withdrawn += qBig;
      if (r.category === 'internal') acc.internalDebit += qBig;
    }
    assetAccMap.set(aKey, acc);

    const opId = expEntry?.op ?? projEntry?.op.id ?? null;
    const gwRec = opId ? gatewayReceipts.get(opId) : undefined;
    const legFee = feeLegByTxAsset.get(`${r.account}:${r.tx}:${aKey}`);
    const rowFee =
      r.category === 'pay'
        ? (gwRec?.fee ?? expEntry?.fee ?? (legFee !== undefined ? String(legFee) : '0'))
        : r.category === 'fee'
          ? String(qBig)
          : '0';

    const idxStr = String(r.output_index);
    const id = `${String(r.slot).padStart(16, '0')}:${r.block}:${r.tx}:${idxStr.padStart(5, '0')}:${r.leg}:${aKey}`;
    items.push({
      id,
      account: r.account,
      tx: r.tx,
      outputIndex: idxStr,
      block: r.block,
      slot: String(r.slot),
      asset: assetVal,
      leg: r.leg,
      direction: dir,
      category: r.category,
      q: String(qBig),
      fee: rowFee,
      networkFee: gwRec?.networkFee ?? expEntry?.networkFee ?? '0',
      collateralLoss: gwRec?.collateralLoss ?? expEntry?.collateralLoss ?? '0',
      opId,
      receiptId: gwRec?.id ?? expEntry?.receiptId ?? projEntry?.op.receiptId ?? null,
      merchant: gwRec?.merchant ?? expEntry?.merchant ?? null,
      delivery: gwRec?.delivery ?? projEntry?.op.delivery ?? null,
      expenseId: expEntry?.id ?? null,
      expenseCategory: expEntry?.category ?? null,
      expenseStatus: expEntry?.status ?? null,
      departmentId: rowDeptId,
      costCenter: rowCostCenter,
      canonical: r.canonical === true || r.canonical === 1,
      provenance: {
        network: tenant.network,
        org: tenant.org,
        cursorSlot: snapshot.cursorSlot,
        cursorBlock: snapshot.cursorBlock,
        confidence: reportConfidence,
      },
    });
  }

  for (const aKey of pendingByAsset.keys()) {
    if (!assetAccMap.has(aKey)) {
      const [policy, name] = aKey.split(':');
      assetAccMap.set(aKey, {
        asset: { policy, name },
        funded: 0n,
        spent: 0n,
        protocolFees: 0n,
        sweptFees: 0n,
        withdrawn: 0n,
        locked: 0n,
        internalCredit: 0n,
        internalDebit: 0n,
        netBalance: 0n,
      });
    }
  }

  const byAsset: TreasuryAssetReportSummary[] = Array.from(assetAccMap.entries())
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map(([aKey, acc]) => ({
      asset: acc.asset,
      funded: String(acc.funded),
      spent: String(acc.spent),
      protocolFees: String(acc.protocolFees),
      sweptFees: String(acc.sweptFees),
      withdrawn: String(acc.withdrawn),
      locked: String(acc.locked),
      internalCredit: String(acc.internalCredit),
      internalDebit: String(acc.internalDebit),
      internalNetDelta: String(acc.internalCredit - acc.internalDebit),
      netCanonicalBalance: String(acc.netBalance),
      pendingReserved: String(pendingByAsset.get(aKey) ?? 0n),
      disputedAmount: String(disputedByAsset.get(aKey) ?? 0n),
    }));

  const expenseCounts: Record<ExpenseStatus, string> = {
    pending: String(expCounts.pending),
    submitted: String(expCounts.submitted),
    approved: String(expCounts.approved),
    reconciled: String(expCounts.reconciled),
    rejected: String(expCounts.rejected),
    disputed: String(expCounts.disputed),
  };

  return {
    schemaVersion: '2',
    generatedAtMs,
    provenance: {
      network: tenant.network,
      org: tenant.org,
      cursorSlot: snapshot.cursorSlot,
      cursorBlock: snapshot.cursorBlock,
      confidence: reportConfidence,
    },
    summary: {
      byAsset,
      internalAudit: snapshot.internalAudit,
      expenseCounts,
      disputedLedgerRefunded: '0',
      canonicalLegCount: String(items.length),
      pendingAllocationCount: String(pendingAllocations.length),
    },
    items,
    expenses,
    pendingAllocations,
  };
}

export function exportTreasuryReportCsv(report: TreasuryFinancialReport): string {
  const lines: string[] = [TREASURY_CSV_HEADERS.join(',')];
  for (const row of report.items) {
    const cells = [
      row.account,
      row.tx,
      row.outputIndex,
      row.block,
      row.slot,
      row.asset.policy,
      row.asset.name,
      row.leg,
      row.direction,
      row.category,
      row.q,
      row.fee,
      row.networkFee,
      row.collateralLoss,
      row.opId ?? '',
      row.receiptId ?? '',
      row.merchant ?? '',
      row.delivery ?? '',
      row.expenseId ?? '',
      row.expenseCategory ?? '',
      row.expenseStatus ?? '',
      row.departmentId ?? '',
      row.costCenter ?? '',
      row.canonical ? 'true' : 'false',
      row.provenance.network,
      row.provenance.org,
      row.provenance.cursorSlot ?? '',
      row.provenance.cursorBlock ?? '',
      row.provenance.confidence,
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

export function exportTreasuryReportJson(report: TreasuryFinancialReport): string {
  return JSON.stringify(report, null, 2);
}
