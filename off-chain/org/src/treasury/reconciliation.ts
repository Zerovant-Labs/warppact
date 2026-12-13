import type { Operation, Point, Receipt } from '@warppact/contracts-v2';
import {
  OrgError,
  assertAsset,
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  authorizeMember,
  canonicalJson,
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
  PageResult,
  TenantScope,
} from '../base/index.ts';
import {
  assertVaultInTenant,
  assetKey,
  compareAscii,
  computeVaultAssetAvailabilityInTx,
  defaultScopeForAccount,
  readLiveChainState,
  readPageMetadataByPrefix,
  sameAsset,
  writePageMetadataCas,
} from './allocations.ts';
import type {
  AllocationIntentRecord,
  TreasuryExecutionDeps,
} from './allocations.ts';
import { authorizeAnyMemberPermission } from './expenses.ts';
import type { ExpenseDetailRecord, ExpenseStatus } from './expenses.ts';

export type AssetAccountingSummary = {
  readonly asset: Asset;
  readonly confirmedFree: string;
  readonly confirmedLocked: string;
  readonly confirmedFunded: string;
  readonly confirmedSpent: string;
  readonly confirmedFees: string;
  readonly confirmedSwept: string;
  readonly confirmedAllocatedOut: string;
  readonly confirmedAllocatedIn: string;
  readonly onChainPrincipal: string | null;
  readonly pendingAllocationReserved: string;
  readonly pendingOperationReserved: string;
  readonly availableUnallocated: string;
};

export type VaultTreasuryAccounting = {
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly confidence: 'confirmed' | 'pending' | 'stale';
  readonly point: Point | null;
  readonly observerMatched: boolean | null;
  readonly discrepancies: readonly string[];
  readonly canonicalLegs: string;
  readonly orphanLegs: string;
  readonly assets: readonly AssetAccountingSummary[];
  readonly pendingOperations: readonly {
    readonly opId: string;
    readonly status: Operation['status'];
    readonly delivery: Operation['delivery'];
    readonly tx: string | null;
  }[];
  readonly reconciledOperations: readonly {
    readonly opId: string;
    readonly tx: string | null;
    readonly receiptId: string | null;
    readonly delivery: Operation['delivery'];
  }[];
  readonly rolledBackOperations: readonly string[];
  readonly expenseTotals: {
    readonly pending: string;
    readonly submitted: string;
    readonly approved: string;
    readonly reconciled: string;
    readonly rejected: string;
    readonly disputed: string;
    readonly disputedAmount: string;
    readonly disputedLedgerRefunded: '0';
  };
};

export type InternalNetAuditReport = {
  readonly org: string;
  readonly network: string;
  readonly balanced: boolean;
  readonly internalCredit: string;
  readonly internalDebit: string;
  readonly internalNetDelta: string;
  readonly byAsset: readonly {
    readonly asset: Asset;
    readonly internalCredit: string;
    readonly internalDebit: string;
    readonly internalNetDelta: string;
    readonly balanced: boolean;
  }[];
  readonly unbalancedGroups: readonly {
    readonly tx: string;
    readonly outputIndex: string;
    readonly asset: Asset;
    readonly credit: string;
    readonly debit: string;
    readonly delta: string;
  }[];
  readonly unmatchedAllocations: readonly {
    readonly account: string;
    readonly child: string;
    readonly tx: string;
    readonly outputIndex: string;
    readonly q: string;
  }[];
};

export type ReconcileTreasuryReport = {
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly confirmedAllocations: number;
  readonly failedAllocations: number;
  readonly reconciledExpenses: number;
  readonly rolledBackExpenses: number;
  readonly rolledBackOperations: readonly string[];
  readonly internalAudit: InternalNetAuditReport;
};

export type IndependentHistoryItem = {
  readonly id: string;
  readonly account: string;
  readonly tx: string;
  readonly outputIndex: string;
  readonly asset: Asset;
  readonly leg: string;
  readonly block: string;
  readonly slot: string;
  readonly q: string;
  readonly direction: 'credit' | 'debit';
  readonly category: string;
  readonly canonical: boolean;
  readonly runningFreeBalance: string | null;
  readonly source: 'canonical_journal' | 'orphaned_journal';
  readonly verifiedByObserver: boolean | null;
  readonly provenance: {
    readonly network: string;
    readonly org: string;
    readonly cursorSlot: string | null;
    readonly cursorBlock: string | null;
  };
};

export type IndependentHistoryPage = PageResult<IndependentHistoryItem> & {
  readonly cursor: Point | null;
  readonly observerVerifiedCount: number;
  readonly observerMismatches: readonly {
    readonly tx: string;
    readonly expectedBlock: string;
    readonly observedBlock: string | null;
    readonly reason: string;
  }[];
};

function isUnresolvedStatus(status: Operation['status']): boolean {
  return (
    status === 'requested' ||
    status === 'validated' ||
    status === 'constructed' ||
    status === 'signed' ||
    status === 'submitted' ||
    status === 'pending' ||
    status === 'reconciliation-required'
  );
}

export async function verifyInternalNetZeroInTx(
  tx: DbSession,
  tenant: TenantScope,
): Promise<InternalNetAuditReport> {
  const internalRows = await tx.query<{
    account: string;
    tx: string;
    output_index: number | string;
    asset: string | Asset;
    leg: string;
    q: number | string | bigint;
    direction: string;
    canonical: number | boolean;
  }>(
    `SELECT account, tx, output_index, asset, leg, q, direction, canonical
     FROM journal
     WHERE org_id = $1 AND network = $2 AND category = 'internal' AND canonical = TRUE
     ORDER BY tx ASC, output_index ASC, leg ASC`,
    [tenant.org, tenant.network],
  );

  let totalCredit = 0n;
  let totalDebit = 0n;
  const byAsset = new Map<string, { asset: Asset; credit: bigint; debit: bigint }>();
  const byGroup = new Map<string, { tx: string; outputIndex: string; asset: Asset; credit: bigint; debit: bigint }>();
  const journalMatchKeys = new Set<string>();

  for (const r of internalRows) {
    const aVal = assertAsset(parseJsonColumn<unknown>(r.asset));
    const aKey = assetKey(aVal);
    const qBig = BigInt(r.q);
    const idxStr = String(r.output_index);

    const aEntry = byAsset.get(aKey) ?? { asset: aVal, credit: 0n, debit: 0n };
    const gKey = `${r.tx}:${idxStr}:${aKey}`;
    const gEntry = byGroup.get(gKey) ?? { tx: r.tx, outputIndex: idxStr, asset: aVal, credit: 0n, debit: 0n };

    if (r.direction === 'credit') {
      totalCredit += qBig;
      aEntry.credit += qBig;
      gEntry.credit += qBig;
    } else {
      totalDebit += qBig;
      aEntry.debit += qBig;
      gEntry.debit += qBig;
    }

    byAsset.set(aKey, aEntry);
    byGroup.set(gKey, gEntry);
    journalMatchKeys.add(`${r.account}:${r.tx}:${idxStr}:${aKey}:${r.direction}:${String(qBig)}`);
  }

  const unbalancedGroups: Array<{
    tx: string;
    outputIndex: string;
    asset: Asset;
    credit: string;
    debit: string;
    delta: string;
  }> = [];
  for (const g of byGroup.values()) {
    if (g.credit !== g.debit) {
      unbalancedGroups.push({
        tx: g.tx,
        outputIndex: g.outputIndex,
        asset: g.asset,
        credit: String(g.credit),
        debit: String(g.debit),
        delta: String(g.credit - g.debit),
      });
    }
  }

  const allocRows = await tx.query<{
    account: string;
    child: string;
    tx: string;
    output_index: number | string;
    asset: string | Asset;
    q: number | string | bigint;
  }>(
    `SELECT account, child, tx, output_index, asset, q
     FROM allocation
     WHERE org_id = $1 AND network = $2
     ORDER BY tx ASC, output_index ASC`,
    [tenant.org, tenant.network],
  );

  const unmatchedAllocations: Array<{
    account: string;
    child: string;
    tx: string;
    outputIndex: string;
    q: string;
  }> = [];
  for (const a of allocRows) {
    const aVal = assertAsset(parseJsonColumn<unknown>(a.asset));
    const aKey = assetKey(aVal);
    const idxStr = String(a.output_index);
    const qStr = String(a.q);
    const hasOut = journalMatchKeys.has(`${a.account}:${a.tx}:${idxStr}:${aKey}:debit:${qStr}`);
    const hasIn = journalMatchKeys.has(`${a.child}:${a.tx}:${idxStr}:${aKey}:credit:${qStr}`);
    if (!hasOut || !hasIn) {
      unmatchedAllocations.push({
        account: a.account,
        child: a.child,
        tx: a.tx,
        outputIndex: idxStr,
        q: qStr,
      });
    }
  }

  const netDelta = totalCredit - totalDebit;
  const assetList = Array.from(byAsset.entries())
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map(([, v]) => ({
      asset: v.asset,
      internalCredit: String(v.credit),
      internalDebit: String(v.debit),
      internalNetDelta: String(v.credit - v.debit),
      balanced: v.credit === v.debit,
    }));

  return {
    org: tenant.org,
    network: tenant.network,
    balanced: netDelta === 0n && unbalancedGroups.length === 0 && unmatchedAllocations.length === 0,
    internalCredit: String(totalCredit),
    internalDebit: String(totalDebit),
    internalNetDelta: String(netDelta),
    byAsset: assetList,
    unbalancedGroups,
    unmatchedAllocations,
  };
}

export async function verifyInternalNetZero(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
): Promise<InternalNetAuditReport> {
  const tenant = validateTenantScope(tenantInput);
  await authorizeMember(db, tenant, actorUserId, 'report:read');
  return db.withTenantTx(tenant, (tx) => verifyInternalNetZeroInTx(tx, tenant));
}

export async function getVaultTreasuryAccounting(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  deps: TreasuryExecutionDeps = {},
): Promise<VaultTreasuryAccounting> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  await authorizeMember(db, tenant, actorUserId, 'expense:read', account);

  const live = await readLiveChainState(tenant, account, deps);
  const discrepancies: string[] = [];
  if (live.observerMatched === false) {
    discrepancies.push('Observer read disagreement detected');
  }
  if (live.read?.confidence === 'stale') {
    discrepancies.push('Primary chain readback is stale');
  }

  const gatewayReservedByAsset = new Map<string, bigint>();
  if (deps.gateway?.availableBalance && live.read) {
    const scopeVal = defaultScopeForAccount(tenant, account, deps.scopePrincipal);
    for (const b of live.read.state.balances) {
      try {
        const res = await deps.gateway.availableBalance(scopeVal, b.asset);
        gatewayReservedByAsset.set(assetKey(b.asset), BigInt(assertNonNegAmount(res.reserved, 'gateway.reserved')));
      } catch {
        // Skip gateway balance lookup failure during readback.
      }
    }
  }

  return db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Treasury vault');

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

    let canonicalLegs = 0;
    let orphanLegs = 0;
    const assetsMap = new Map<
      string,
      {
        asset: Asset;
        free: bigint;
        locked: bigint;
        funded: bigint;
        spent: bigint;
        fees: bigint;
        swept: bigint;
        allocOut: bigint;
        allocIn: bigint;
      }
    >();

    for (const r of jRows) {
      const isCan = r.canonical === true || r.canonical === 1;
      if (!isCan) {
        orphanLegs += 1;
        continue;
      }
      canonicalLegs += 1;
      const aVal = assertAsset(parseJsonColumn<unknown>(r.asset));
      const aKey = assetKey(aVal);
      const entry = assetsMap.get(aKey) ?? {
        asset: aVal,
        free: 0n,
        locked: 0n,
        funded: 0n,
        spent: 0n,
        fees: 0n,
        swept: 0n,
        allocOut: 0n,
        allocIn: 0n,
      };
      const qBig = BigInt(r.q);
      const isLock = r.category === 'payroll' || r.category === 'campaign' || r.category === 'reserve';

      if (r.direction === 'credit') {
        if (isLock) entry.locked += qBig;
        else entry.free += qBig;
        if (r.category === 'fund') entry.funded += qBig;
        if (r.category === 'internal' || r.category === 'allocate') entry.allocIn += qBig;
      } else {
        if (isLock) entry.locked = entry.locked >= qBig ? entry.locked - qBig : 0n;
        else entry.free -= qBig;
        if (r.category === 'pay') entry.spent += qBig;
        if (r.category === 'fee') entry.fees += qBig;
        if (r.category === 'sweep') entry.swept += qBig;
        if (r.category === 'internal' || r.category === 'allocate') entry.allocOut += qBig;
      }
      assetsMap.set(aKey, entry);
    }

    if (live.read) {
      for (const b of live.read.state.balances) {
        const k = assetKey(b.asset);
        if (!assetsMap.has(k)) {
          assetsMap.set(k, {
            asset: b.asset,
            free: 0n,
            locked: 0n,
            funded: 0n,
            spent: 0n,
            fees: 0n,
            swept: 0n,
            allocOut: 0n,
            allocIn: 0n,
          });
        }
      }
    }

    const assetSummaries: AssetAccountingSummary[] = [];
    for (const [k, entry] of Array.from(assetsMap.entries()).sort((a, b) => compareAscii(a[0], b[0]))) {
      const avail = await computeVaultAssetAvailabilityInTx(
        tx,
        tenant,
        account,
        entry.asset,
        live,
        gatewayReservedByAsset.get(k) ?? 0n,
      );
      if (
        live.read?.confidence === 'confirmed' &&
        avail.onChainPrincipal !== null &&
        canonicalLegs > 0 &&
        avail.onChainPrincipal !== avail.confirmedJournalFree
      ) {
        discrepancies.push(
          `Asset ${k} journal free ${avail.confirmedJournalFree} differs from on-chain principal ${avail.onChainPrincipal}`,
        );
      }
      assetSummaries.push({
        asset: entry.asset,
        confirmedFree: String(entry.free),
        confirmedLocked: String(entry.locked),
        confirmedFunded: String(entry.funded),
        confirmedSpent: String(entry.spent),
        confirmedFees: String(entry.fees),
        confirmedSwept: String(entry.swept),
        confirmedAllocatedOut: String(entry.allocOut),
        confirmedAllocatedIn: String(entry.allocIn),
        onChainPrincipal: avail.onChainPrincipal,
        pendingAllocationReserved: avail.activeAllocationReserved,
        pendingOperationReserved: avail.gatewayReserved,
        availableUnallocated: avail.availableUnallocated,
      });
    }

    const projRows = await tx.query<{ op_id: string; receipt: string | Record<string, unknown> }>(
      `SELECT op_id, receipt FROM projection
       WHERE org_id = $1 AND network = $2 AND account = $3
       ORDER BY version ASC`,
      [tenant.org, tenant.network, account],
    );

    const pendingOperations: Array<{
      opId: string;
      status: Operation['status'];
      delivery: Operation['delivery'];
      tx: string | null;
    }> = [];
    const reconciledOperations: Array<{
      opId: string;
      tx: string | null;
      receiptId: string | null;
      delivery: Operation['delivery'];
    }> = [];
    const rolledBackOperations: string[] = [];

    for (const pr of projRows) {
      const parsed = parseJsonColumn<{ op?: Operation; point?: Point }>(pr.receipt);
      const opVal = parsed.op;
      if (!opVal) continue;

      const blkHash = parsed.point?.block;
      if (blkHash && /^[a-f0-9]{64}$/.test(blkHash)) {
        const bm = await tx.queryOne<{ canonical: number | boolean }>(
          'SELECT canonical FROM block_map WHERE network = $1 AND block = $2',
          [tenant.network, blkHash],
        );
        if (bm && !(bm.canonical === true || bm.canonical === 1)) {
          rolledBackOperations.push(pr.op_id);
        }
      }

      if (isUnresolvedStatus(opVal.status)) {
        pendingOperations.push({
          opId: opVal.id,
          status: opVal.status,
          delivery: opVal.delivery,
          tx: opVal.tx,
        });
      } else if (opVal.status === 'confirmed') {
        reconciledOperations.push({
          opId: opVal.id,
          tx: opVal.tx,
          receiptId: opVal.receiptId,
          delivery: opVal.delivery,
        });
      }
    }

    const expRows = await tx.query<{ id: string; status: string }>(
      'SELECT id, status FROM expense WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, account],
    );
    const expMetaRows = await readPageMetadataByPrefix<ExpenseDetailRecord>(tx, tenant, 'exp_meta:');
    const expMetaById = new Map(expMetaRows.map((m) => [m.record.id, m.record]));

    const counts: Record<ExpenseStatus, number> = {
      pending: 0,
      submitted: 0,
      approved: 0,
      reconciled: 0,
      rejected: 0,
      disputed: 0,
    };
    let disputedAmount = 0n;
    for (const er of expRows) {
      const st = er.status as ExpenseStatus;
      counts[st] += 1;
      if (st === 'disputed') {
        const detail = expMetaById.get(er.id);
        if (detail) {
          disputedAmount += BigInt(detail.q);
        }
      }
    }

    const confidence: 'confirmed' | 'pending' | 'stale' =
      live.observerMatched === false
        ? 'stale'
        : live.read
          ? live.read.confidence
          : pendingOperations.length > 0
            ? 'pending'
            : 'confirmed';

    return {
      org: tenant.org,
      network: tenant.network,
      account,
      confidence,
      point: live.read ? live.read.point : null,
      observerMatched: live.observerMatched,
      discrepancies,
      canonicalLegs: String(canonicalLegs),
      orphanLegs: String(orphanLegs),
      assets: assetSummaries,
      pendingOperations,
      reconciledOperations,
      rolledBackOperations,
      expenseTotals: {
        pending: String(counts.pending),
        submitted: String(counts.submitted),
        approved: String(counts.approved),
        reconciled: String(counts.reconciled),
        rejected: String(counts.rejected),
        disputed: String(counts.disputed),
        disputedAmount: String(disputedAmount),
        disputedLedgerRefunded: '0',
      },
    };
  });
}

export async function reconcileTreasuryState(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  accountInput: string,
  deps: TreasuryExecutionDeps = {},
): Promise<ReconcileTreasuryReport> {
  const tenant = validateTenantScope(tenantInput);
  const account = assertKeyHex(accountInput, 'account');
  await authorizeAnyMemberPermission(db, tenant, actorUserId, ['proposal:vote', 'job:manage']);

  const clock = deps.clock ?? (() => BigInt(Date.now()));
  const nowStr = String(clock());
  const scopeVal = defaultScopeForAccount(tenant, account, deps.scopePrincipal);
  const live = await readLiveChainState(tenant, account, deps);

  // Pre-collect external gateway & engine observations before opening DB transaction.
  const preReadSnapshot = await db.withTenantTx(tenant, async (tx) => {
    await assertVaultInTenant(tx, tenant, account, 'Treasury vault');
    const intents = await readPageMetadataByPrefix<AllocationIntentRecord>(tx, tenant, 'alloc:');
    const expenses = await tx.query<{ id: string; op_id: string; status: string }>(
      'SELECT id, op_id, status FROM expense WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY id ASC',
      [tenant.org, tenant.network, account],
    );
    const projections = await tx.query<{ op_id: string; receipt: string | Record<string, unknown> }>(
      'SELECT op_id, receipt FROM projection WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY version ASC',
      [tenant.org, tenant.network, account],
    );
    return { intents, expenses, projections };
  });

  const observedTxPoints = new Map<string, Point | null>();
  const observerDisagreements = new Set<string>();

  const observeTxPair = async (txHash: string): Promise<void> => {
    if (observedTxPoints.has(txHash) || !deps.engine) return;
    const p1 = await deps.engine.observe(txHash);
    if (deps.independentObserver) {
      const p2 = await deps.independentObserver.observe(txHash);
      if ((p1 === null) !== (p2 === null) || (p1 && p2 && p1.block !== p2.block)) {
        observerDisagreements.add(txHash);
      }
    }
    observedTxPoints.set(txHash, p1);
  };

  for (const item of preReadSnapshot.intents) {
    const r = item.record;
    if (
      r.kind === 'allocation_intent' &&
      r.account === account &&
      r.tx &&
      (r.status === 'submitted' || r.status === 'reconciliation-required')
    ) {
      await observeTxPair(r.tx);
    }
  }

  const gatewayOps = new Map<string, Operation>();
  const gatewayReceipts = new Map<string, Receipt>();
  if (deps.gateway) {
    for (const exp of preReadSnapshot.expenses) {
      try {
        const opView = await deps.gateway.get(scopeVal, exp.op_id);
        gatewayOps.set(exp.op_id, opView);
        if (opView.tx) await observeTxPair(opView.tx);
        if (opView.status === 'confirmed' || opView.receiptId) {
          try {
            const rec = await deps.gateway.receipt(scopeVal, exp.op_id);
            gatewayReceipts.set(exp.op_id, rec);
          } catch {
            // Receipt unavailable yet.
          }
        }
      } catch {
        // Gateway absent or error for this op.
      }
    }
  }

  return db.withTenantTx(tenant, async (txSession) => {
    let confirmedAllocations = 0;
    let failedAllocations = 0;
    let reconciledExpenses = 0;
    let rolledBackExpenses = 0;
    const rolledBackOperations: string[] = [];

    // 1. Reconcile pending submitted/fenced allocations.
    const currentIntents = await readPageMetadataByPrefix<AllocationIntentRecord>(txSession, tenant, 'alloc:');
    for (const item of currentIntents) {
      const rec = item.record;
      if (rec.kind !== 'allocation_intent' || rec.account !== account) continue;
      if (rec.status !== 'submitted' && rec.status !== 'reconciliation-required') continue;

      if (rec.tx && !observerDisagreements.has(rec.tx)) {
        const pt = observedTxPoints.get(rec.tx);
        if (pt) {
          const blkRow = await txSession.queryOne<{ canonical: number | boolean; slot: number | string | bigint }>(
            'SELECT canonical, slot FROM block_map WHERE network = $1 AND block = $2',
            [tenant.network, pt.block],
          );
          if (blkRow && (blkRow.canonical === true || blkRow.canonical === 1)) {
            const outIdx = rec.outputIndex ?? '0';
            const assetJson = canonicalJson(rec.asset);
            const existingAlloc = await txSession.queryOne<{ child: string }>(
              `SELECT child FROM allocation
               WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND output_index = $5`,
              [tenant.org, tenant.network, account, rec.tx, Number(outIdx)],
            );
            if (!existingAlloc) {
              await txSession.execute(
                `INSERT INTO allocation (org_id, network, account, tx, output_index, child, asset, q)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [tenant.org, tenant.network, account, rec.tx, Number(outIdx), rec.child, assetJson, BigInt(rec.q)],
              );
              await txSession.execute(
                `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
                 VALUES ($1, $2, $3, $4, $5, $6, 'internal_out', $7, $8, 'debit', 'internal', TRUE)`,
                [tenant.org, tenant.network, account, rec.tx, Number(outIdx), assetJson, pt.block, BigInt(rec.q)],
              );
              await txSession.execute(
                `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
                 VALUES ($1, $2, $3, $4, $5, $6, 'internal_in', $7, $8, 'credit', 'internal', TRUE)`,
                [tenant.org, tenant.network, rec.child, rec.tx, Number(outIdx), assetJson, pt.block, BigInt(rec.q)],
              );
            }
            const nextVer = String(item.version + 1n);
            await writePageMetadataCas(txSession, tenant, item.id, item.version, {
              ...rec,
              status: 'confirmed',
              reserved: false,
              outputIndex: outIdx,
              block: pt.block,
              slot: String(blkRow.slot),
              updatedAtMs: nowStr,
              version: nextVer,
            });
            confirmedAllocations += 1;
            continue;
          }
        }
      }

      if (
        live.read &&
        live.read.confidence === 'confirmed' &&
        rec.ref !== null &&
        live.read.ref === rec.ref &&
        (!rec.tx || observedTxPoints.get(rec.tx) === null) &&
        (!live.observerRead || (live.observerRead.confidence === 'confirmed' && live.observerRead.ref === rec.ref)) &&
        live.observerMatched !== false
      ) {
        const nextVer = String(item.version + 1n);
        await writePageMetadataCas(txSession, tenant, item.id, item.version, {
          ...rec,
          status: 'failed',
          reserved: false,
          updatedAtMs: nowStr,
          version: nextVer,
        });
        failedAllocations += 1;
      }
    }

    // 2. Detect rolled back operations and reconcile approved expenses.
    const projRows = await txSession.query<{ op_id: string; receipt: string | Record<string, unknown> }>(
      'SELECT op_id, receipt FROM projection WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY version ASC',
      [tenant.org, tenant.network, account],
    );
    const projByOp = new Map<string, { op?: Operation; point?: Point }>();
    const orphanedOps = new Set<string>();
    for (const pr of projRows) {
      const parsed = parseJsonColumn<{ op?: Operation; point?: Point }>(pr.receipt);
      projByOp.set(pr.op_id, parsed);
      const blk = parsed.point?.block;
      if (blk && /^[a-f0-9]{64}$/.test(blk)) {
        const bm = await txSession.queryOne<{ canonical: number | boolean }>(
          'SELECT canonical FROM block_map WHERE network = $1 AND block = $2',
          [tenant.network, blk],
        );
        if (bm && !(bm.canonical === true || bm.canonical === 1)) {
          orphanedOps.add(pr.op_id);
          rolledBackOperations.push(pr.op_id);
        }
      }
    }

    const expRows = await txSession.query<{ id: string; op_id: string; category: string; status: string }>(
      'SELECT id, op_id, category, status FROM expense WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY id ASC',
      [tenant.org, tenant.network, account],
    );
    const metaRows = await readPageMetadataByPrefix<ExpenseDetailRecord>(txSession, tenant, 'exp_meta:');
    const metaById = new Map(metaRows.map((m) => [m.record.id, m]));

    for (const er of expRows) {
      const st = er.status as ExpenseStatus;
      const metaWrap = metaById.get(er.id);
      const proj = projByOp.get(er.op_id);
      const gwOp = gatewayOps.get(er.op_id);
      const gwRec = gatewayReceipts.get(er.op_id);

      // If expense was reconciled against a tx whose block was later orphaned, revert expense to approved.
      if (st === 'reconciled') {
        const txToCheck = metaWrap?.record.tx ?? proj?.op?.tx ?? null;
        let txOrphaned = orphanedOps.has(er.op_id);
        if (!txOrphaned && txToCheck) {
          const canLeg = await txSession.queryOne<{ tx: string }>(
            `SELECT tx FROM journal
             WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND canonical = TRUE
             LIMIT 1`,
            [tenant.org, tenant.network, account, txToCheck],
          );
          const orphLeg = await txSession.queryOne<{ tx: string }>(
            `SELECT tx FROM journal
             WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND canonical = FALSE
             LIMIT 1`,
            [tenant.org, tenant.network, account, txToCheck],
          );
          if (!canLeg && orphLeg) {
            txOrphaned = true;
          }
        }
        if (txOrphaned) {
          await txSession.execute(
            `UPDATE expense SET status = 'approved'
             WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
            [tenant.org, tenant.network, account, er.id],
          );
          if (metaWrap) {
            await writePageMetadataCas(txSession, tenant, metaWrap.id, metaWrap.version, {
              ...metaWrap.record,
              status: 'approved',
              updatedAtMs: nowStr,
              version: String(metaWrap.version + 1n),
            });
          }
          rolledBackExpenses += 1;
          continue;
        }
      }

      if (st === 'disputed' || st === 'rejected' || st !== 'approved') {
        continue;
      }

      const resolvedTx = gwRec?.tx ?? gwOp?.tx ?? proj?.op?.tx ?? metaWrap?.record.tx ?? null;
      if (!resolvedTx || observerDisagreements.has(resolvedTx)) {
        continue;
      }
      const hasCanonicalJournal = await txSession.queryOne<{ tx: string }>(
        `SELECT tx FROM journal
         WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND canonical = TRUE
         LIMIT 1`,
        [tenant.org, tenant.network, account, resolvedTx],
      );
      const isConfirmed = Boolean(hasCanonicalJournal) || proj?.op?.status === 'confirmed' || Boolean(gwRec);
      if (!isConfirmed) continue;

      await txSession.execute(
        `UPDATE expense SET status = 'reconciled'
         WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
        [tenant.org, tenant.network, account, er.id],
      );
      if (metaWrap) {
        const nextVer = String(metaWrap.version + 1n);
        await writePageMetadataCas(txSession, tenant, metaWrap.id, metaWrap.version, {
          ...metaWrap.record,
          tx: resolvedTx,
          receiptId: gwRec?.id ?? gwOp?.receiptId ?? proj?.op?.receiptId ?? metaWrap.record.receiptId,
          fee: gwRec?.fee ?? metaWrap.record.fee,
          networkFee: gwRec?.networkFee ?? metaWrap.record.networkFee,
          collateralLoss: gwRec?.collateralLoss ?? metaWrap.record.collateralLoss,
          merchant: gwRec?.merchant ?? metaWrap.record.merchant,
          status: 'reconciled',
          updatedAtMs: nowStr,
          version: nextVer,
        });
      }
      reconciledExpenses += 1;
    }

    const internalAudit = await verifyInternalNetZeroInTx(txSession, tenant);
    return {
      org: tenant.org,
      network: tenant.network,
      account,
      confirmedAllocations,
      failedAllocations,
      reconciledExpenses,
      rolledBackExpenses,
      rolledBackOperations,
      internalAudit,
    };
  });
}

// Independent canonical ledger history (GAP-13): reads canonical journal + block_map + cursor
// directly without relying on mutable gateway status or agent credentials.
export async function getIndependentTreasuryHistory(
  db: DbAdapter,
  tenantInput: TenantScope,
  actorUserId: string,
  cursorKey: Uint8Array,
  query: {
    after?: string;
    limit?: unknown;
    account?: string;
    assetPolicy?: string;
    assetName?: string;
    fromSlot?: string;
    toSlot?: string;
    includeOrphaned?: string | boolean;
  } = {},
  deps: TreasuryExecutionDeps = {},
): Promise<IndependentHistoryPage> {
  const tenant = validateTenantScope(tenantInput);
  const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
  const member =
    accountFilter !== undefined
      ? await authorizeAnyMemberPermission(db, tenant, actorUserId, ['report:read', 'expense:read'], accountFilter)
      : await authorizeMember(db, tenant, actorUserId, 'report:read');
  if (accountFilter === undefined && (member.role === 'developer' || member.role === 'operator')) {
    throw new OrgError('SCOPE', `Role ${member.role} cannot read treasury history`);
  }

  const fromSlot = query.fromSlot !== undefined ? BigInt(assertNonNegAmount(query.fromSlot, 'fromSlot')) : null;
  const toSlot = query.toSlot !== undefined ? BigInt(assertNonNegAmount(query.toSlot, 'toSlot')) : null;
  const includeOrphaned = query.includeOrphaned === true || query.includeOrphaned === 'true';
  let assetFilter: Asset | null = null;
  if (query.assetPolicy !== undefined || query.assetName !== undefined) {
    assetFilter = assertAsset({
      policy: query.assetPolicy ?? '',
      name: query.assetName ?? '',
    });
  }

  const limit = parseLimit(query.limit);
  const scopeDesc = {
    collection: 'treasury_independent_history',
    org: tenant.org,
    network: tenant.network,
    account: accountFilter ?? null,
  };
  const afterId = query.after ? decodeCursor(cursorKey, query.after, scopeDesc) : null;

  const rawData = await db.withTenantTx(tenant, async (tx) => {
    const cursorRow = await tx.queryOne<{ slot: number | string | bigint; block: string }>(
      'SELECT slot, block FROM cursor WHERE network = $1',
      [tenant.network],
    );
    const cursorPoint: Point | null = cursorRow
      ? { slot: String(cursorRow.slot), block: cursorRow.block }
      : null;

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
           WHERE org_id = $1 AND network = $2 AND account = $3
           ORDER BY slot ASC, block ASC, tx ASC, output_index ASC, leg ASC`,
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
           WHERE org_id = $1 AND network = $2
           ORDER BY slot ASC, block ASC, tx ASC, output_index ASC, leg ASC`,
          [tenant.org, tenant.network],
        );

    return { cursorPoint, rows };
  });

  // Optionally verify unique canonical tx hashes against live Engine / independentObserver.
  const observerResults = new Map<string, { verified: boolean; observedBlock: string | null; reason?: string }>();
  if (deps.engine || deps.independentObserver) {
    const uniqueCanonicalTxs = new Map<string, string>();
    for (const r of rawData.rows) {
      const isCan = r.canonical === true || r.canonical === 1;
      if (isCan && !uniqueCanonicalTxs.has(r.tx)) {
        uniqueCanonicalTxs.set(r.tx, r.block);
      }
    }
    for (const [txHash, expectedBlock] of uniqueCanonicalTxs.entries()) {
      let p1: Point | null | undefined;
      let p2: Point | null | undefined;
      let obsErr: string | null = null;
      try {
        p1 = deps.engine ? await deps.engine.observe(txHash) : undefined;
      } catch (err) {
        p1 = null;
        obsErr = err instanceof Error ? err.message : 'Primary observer failed';
      }
      try {
        p2 = deps.independentObserver ? await deps.independentObserver.observe(txHash) : undefined;
      } catch (err) {
        p2 = null;
        obsErr = obsErr ?? (err instanceof Error ? err.message : 'Independent observer failed');
      }
      if (p1 !== undefined && p2 !== undefined) {
        const agreed =
          obsErr === null &&
          p1 !== null &&
          p2 !== null &&
          p1.block === expectedBlock &&
          p2.block === expectedBlock;
        observerResults.set(txHash, {
          verified: agreed,
          observedBlock: p1 ? p1.block : p2 ? p2.block : null,
          ...(agreed
            ? {}
            : { reason: obsErr ?? 'Primary and independent observers disagree or diverge from journal block' }),
        });
      } else {
        const pt = p1 !== undefined ? p1 : p2 ?? null;
        const ok = obsErr === null && pt !== null && pt.block === expectedBlock;
        observerResults.set(txHash, {
          verified: ok,
          observedBlock: pt ? pt.block : null,
          ...(ok
            ? {}
            : { reason: obsErr ?? (pt ? 'Observed block differs from canonical journal block' : 'Tx absent on observer') }),
        });
      }
    }
  }

  const runningByAccountAsset = new Map<string, bigint>();
  const built: IndependentHistoryItem[] = [];
  const observerMismatches: Array<{
    tx: string;
    expectedBlock: string;
    observedBlock: string | null;
    reason: string;
  }> = [];
  const seenMismatches = new Set<string>();
  let observerVerifiedCount = 0;

  for (const r of rawData.rows) {
    const isCan = r.canonical === true || r.canonical === 1;
    const assetVal = assertAsset(parseJsonColumn<unknown>(r.asset));
    const slotBig = BigInt(r.slot);

    let runningFreeBalance: string | null = null;
    if (isCan) {
      const isLock = r.category === 'payroll' || r.category === 'campaign' || r.category === 'reserve';
      const balKey = `${r.account}:${assetKey(assetVal)}`;
      const cur = runningByAccountAsset.get(balKey) ?? 0n;
      const next = isLock ? cur : r.direction === 'credit' ? cur + BigInt(r.q) : cur - BigInt(r.q);
      runningByAccountAsset.set(balKey, next);
      if (!isLock) {
        runningFreeBalance = String(next);
      }
    }

    if (!includeOrphaned && !isCan) continue;
    if (assetFilter && !sameAsset(assetVal, assetFilter)) continue;
    if (fromSlot !== null && slotBig < fromSlot) continue;
    if (toSlot !== null && slotBig > toSlot) continue;

    const obs = isCan ? observerResults.get(r.tx) : undefined;
    if (obs) {
      if (obs.verified) {
        observerVerifiedCount += 1;
      } else if (!seenMismatches.has(r.tx)) {
        seenMismatches.add(r.tx);
        observerMismatches.push({
          tx: r.tx,
          expectedBlock: r.block,
          observedBlock: obs.observedBlock,
          reason: obs.reason ?? 'Observer verification failed',
        });
      }
    }

    const idxStr = String(r.output_index);
    const id = `${String(r.slot).padStart(16, '0')}:${r.block}:${r.tx}:${idxStr.padStart(5, '0')}:${r.leg}:${assetVal.policy}:${assetVal.name}`;
    built.push({
      id,
      account: r.account,
      tx: r.tx,
      outputIndex: idxStr,
      asset: assetVal,
      leg: r.leg,
      block: r.block,
      slot: String(r.slot),
      q: String(r.q),
      direction: r.direction === 'credit' ? 'credit' : 'debit',
      category: r.category,
      canonical: isCan,
      runningFreeBalance,
      source: isCan ? 'canonical_journal' : 'orphaned_journal',
      verifiedByObserver: obs ? obs.verified : null,
      provenance: {
        network: tenant.network,
        org: tenant.org,
        cursorSlot: rawData.cursorPoint ? rawData.cursorPoint.slot : null,
        cursorBlock: rawData.cursorPoint ? rawData.cursorPoint.block : null,
      },
    });
  }

  built.sort((a, b) => compareAscii(a.id, b.id));
  const filtered = afterId ? built.filter((item) => compareAscii(item.id, afterId) > 0) : built;
  const page = paginateRows(filtered.slice(0, limit + 1), limit, (item) => item.id, cursorKey, scopeDesc);

  return {
    ...page,
    cursor: rawData.cursorPoint,
    observerVerifiedCount,
    observerMismatches,
  };
}
