import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  OrgError,
  addMember,
  advanceCanonicalBlock,
  assertPgParameterizedSql,
  assignDepartmentVault,
  createSqlitePgDriver,
  enrollOrg,
  issueHumanToken,
  provisionCredential,
  recordJournalLegs,
  registerAgent,
  registerVault,
  rollbackToCommonParent,
  transitionAgentStatus,
} from '../../base/index.ts';
import {
  approveExpense,
  cancelAllocation,
  confirmAllocation,
  createTreasuryHttpServer,
  createTreasuryService,
  disputeExpense,
  evaluateExpensePolicy,
  exportTreasuryReportCsv,
  exportTreasuryReportJson,
  generateTreasuryReport,
  getAvailableTreasury,
  getIndependentTreasuryHistory,
  getVaultTreasuryAccounting,
  reconcileExpense,
  reconcileTreasuryState,
  rejectExpense,
  requestAllocation,
  submitAllocationWithEngine,
  submitExpense,
  upsertBudgetPool,
  upsertDepartment,
  upsertExpensePolicy,
  verifyInternalNetZero,
} from '../index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const TREASURY_SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const DB_DIR = fileURLToPath(new URL('../../../db', import.meta.url));

const NET_A = '11'.repeat(32);
const NET_B = '22'.repeat(32);
const ACC_PARENT = 'aa'.repeat(28);
const ACC_CHILD_1 = 'bb'.repeat(28);
const ACC_CHILD_2 = 'cc'.repeat(28);
const ACC_FOREIGN = 'dd'.repeat(28);
const KEY_1 = '12'.repeat(28);
const KEY_2 = '34'.repeat(28);
const HASH_1 = 'ab'.repeat(32);
const HASH_2 = 'cd'.repeat(32);
const MERCHANT_1 = 'ef'.repeat(32);
const BLOCK_0 = '00'.repeat(32);
const BLOCK_1 = '10'.repeat(32);
const BLOCK_2 = '20'.repeat(32);
const BLOCK_3 = '30'.repeat(32);
const TX_FUND = '40'.repeat(32);
const TX_PAYROLL = '41'.repeat(32);
const TX_ALLOC_1 = '42'.repeat(32);
const TX_ALLOC_2 = '43'.repeat(32);
const TX_PAY_1 = '44'.repeat(32);
const TX_PAY_2 = '45'.repeat(32);
const REF_1 = `${'55'.repeat(32)}#0`;
const REF_2 = `${'55'.repeat(32)}#1`;
const REF_3 = `${'55'.repeat(32)}#2`;
const REF_4 = `${'55'.repeat(32)}#3`;
const ADDR_CHILD_1 = `60${ACC_CHILD_1}`;
const ADDR_CHILD_2 = `60${ACC_CHILD_2}`;
const ADDR_FEE_DEST = `60${'99'.repeat(28)}`;

const PEPPER = Buffer.from('51'.repeat(32), 'hex');
const CURSOR_KEY = Buffer.from('62'.repeat(32), 'hex');
const SESSION_KEY = Buffer.from('73'.repeat(32), 'hex');
const INTERNAL_KEY = Buffer.from('84'.repeat(32), 'hex');
const ADA = { policy: '', name: '' };
const USDM = { policy: '55'.repeat(28), name: '5553444d' };

function makeClock(initial = 1_700_000_000_000n) {
  let now = initial;
  const fn = () => now;
  fn.advance = (delta) => {
    now += delta;
  };
  return fn;
}

function makeVaultState(principal, nonce = '0', overrides = {}) {
  return {
    version: '0',
    nonce,
    owners: { threshold: '1', keys: [KEY_1] },
    recovery: null,
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA, principal: String(principal), accrued: '0' }],
    settings: {
      vaultRules: [],
      merchants: [],
      deniedAddresses: [],
      fee: { bps: '25', destination: ADDR_FEE_DEST, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [KEY_1] },
    },
    grants: [],
    counters: [],
    pending: null,
    ...overrides,
  };
}

function makeGrant(nowMs) {
  return {
    id: HASH_1,
    key: KEY_1,
    sessionKey: KEY_2,
    start: String(nowMs - 10_000n),
    end: String(nowMs + 3_600_000n),
    active: true,
    rules: [
      {
        asset: ADA,
        single: '10000000',
        total: '50000000',
        count: '10',
        windows: [],
        hours: [],
        approvalAbove: null,
        maxNetworkFee: '500000',
        maxAttachment: '2000000',
        maxCollateral: '5000000',
      },
    ],
  };
}

async function httpJson(url, method, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  return {
    status: res.status,
    contentType,
    text,
    json: contentType.includes('application/json') ? JSON.parse(text) : null,
  };
}

test('C-V2-10: strict TypeScript compilation and PostgreSQL parameterized SQL parity for treasury modules', async () => {
  const tsFiles = readdirSync(TREASURY_SRC_DIR)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => join(TREASURY_SRC_DIR, name));
  assert.equal(tsFiles.length, 6);

  const tscBin = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(
    process.execPath,
    [
      tscBin,
      '--noEmit',
      '--strict',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      ...tsFiles,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );

  const capturedSql = [];
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m09-sql-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'org.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
    onSql: (sql, params) => capturedSql.push({ sql, params }),
  });

  try {
    const mode = db.raw.prepare('PRAGMA journal_mode').get();
    const sync = db.raw.prepare('PRAGMA synchronous').get();
    assert.equal(String(mode.journal_mode).toLowerCase(), 'wal');
    assert.equal(Number(sync.synchronous), 2);

    const ownerId = randomUUID();
    const { org } = await enrollOrg(db, { name: 'SQL Parity Org', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };
    await registerVault(db, tenant, ownerId, { account: ACC_PARENT, type: 'treasury', manifest: {} });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_1, type: 'child', manifest: {} });
    await upsertDepartment(db, tenant, ownerId, {
      id: 'eng',
      name: 'Engineering',
      costCenter: 'CC-ENG',
      account: ACC_CHILD_1,
      parentAccount: ACC_PARENT,
    });
    await upsertBudgetPool(db, tenant, ownerId, {
      id: 'eng-ada',
      account: ACC_PARENT,
      departmentId: 'eng',
      asset: ADA,
      allocatedCap: '50000000',
    });

    assert(capturedSql.length >= 10);
    for (const q of capturedSql) {
      assertPgParameterizedSql(q.sql, q.params);
    }
  } finally {
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-INV-14 & C-BIZ-03: parent-to-child conservation, idempotency, concurrency, and Engine allocation hooks', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m09-alloc-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'alloc.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });

  try {
    const ownerId = randomUUID();
    const taId = randomUUID();
    const finId = randomUUID();
    const deptId = randomUUID();

    const { org } = await enrollOrg(db, { name: 'Treasury Alloc Org', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };
    const { org: foreignOrg } = await enrollOrg(db, { name: 'Foreign Org', network: NET_A }, ownerId);

    await addMember(db, tenant, ownerId, { userId: taId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerId, { userId: finId, role: 'finance' });
    await addMember(db, tenant, ownerId, { userId: deptId, role: 'department_manager' });

    await registerVault(db, tenant, ownerId, { account: ACC_PARENT, type: 'treasury', manifest: { label: 'Main' } });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_1, type: 'child', manifest: { label: 'Eng' } });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_2, type: 'child', manifest: { label: 'Ops' } });
    await registerVault(db, { org: foreignOrg, network: NET_A }, ownerId, {
      account: ACC_FOREIGN,
      type: 'child',
      manifest: { label: 'Other Tenant' },
    });
    await assignDepartmentVault(db, tenant, ownerId, deptId, ACC_CHILD_1);

    await advanceCanonicalBlock(db, { network: NET_A, slot: '10', block: BLOCK_1, parent: BLOCK_0 });
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_PARENT,
        tx: TX_FUND,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '100000000',
        direction: 'credit',
        category: 'fund',
      },
      {
        account: ACC_PARENT,
        tx: TX_PAYROLL,
        outputIndex: '0',
        asset: ADA,
        leg: 'payroll_out',
        block: BLOCK_1,
        q: '20000000',
        direction: 'debit',
        category: 'allocate',
      },
      {
        account: ACC_PARENT,
        tx: TX_PAYROLL,
        outputIndex: '0',
        asset: ADA,
        leg: 'payroll_lock',
        block: BLOCK_1,
        q: '20000000',
        direction: 'credit',
        category: 'payroll',
      },
    ]);

    // Mock Engine + Gateway hooks: 80M on-chain principal, 10M gateway active reservation => 70M available.
    let engineConfidence = 'confirmed';
    let submitShouldFail = false;
    const observedBlocks = new Map();
    const deps = {
      clock,
      engine: {
        async read(s) {
          assert.equal(s.account, ACC_PARENT);
          return {
            state: makeVaultState('80000000', '1'),
            ref: REF_1,
            point: { slot: '10', block: BLOCK_1 },
            confidence: engineConfidence,
          };
        },
        async build() {
          throw new Error('unused');
        },
        async submit(draft, witness) {
          assert.equal(draft.bodyHash, witness.bodyHash);
          if (submitShouldFail) throw new Error('network_timeout');
          return TX_ALLOC_2;
        },
        async observe(txHash) {
          const blk = observedBlocks.get(txHash);
          return blk ? { slot: '11', block: blk } : null;
        },
      },
      gateway: {
        async get() {
          throw new OrgError('ABSENT', 'unused');
        },
        async receipt() {
          throw new OrgError('ABSENT', 'unused');
        },
        async availableBalance() {
          return { confirmed: '80000000', reserved: '10000000', available: '70000000' };
        },
      },
      allocateBuilder: {
        async buildAllocate(read, act, child) {
          assert.equal(act.name, 'Allocate');
          assert.equal(child, ACC_CHILD_2);
          return {
            preview: {
              ref: read.ref,
              version: read.state.version,
              q: act.q,
              fee: '0',
              reserve: read.state.reserve,
              networkFee: '200000',
              attachment: '0',
              collateral: '0',
              upper: String(clock() + 60_000n),
              digest: HASH_1,
            },
            bodyHex: 'aabbccdd',
            bodyHash: HASH_1,
          };
        },
      },
    };

    const avail0 = await getAvailableTreasury(db, tenant, ownerId, ACC_PARENT, ADA, deps);
    assert.equal(avail0.confirmedJournalFree, '80000000');
    assert.equal(avail0.confirmedLocked, '20000000');
    assert.equal(avail0.gatewayReserved, '10000000');
    assert.equal(avail0.availableUnallocated, '70000000');

    // RBAC: finance and department_manager cannot create parent allocations (403 SCOPE).
    const k1 = randomUUID();
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          finId,
          ACC_PARENT,
          { idempotencyKey: k1, child: ACC_CHILD_1, asset: ADA, q: '10000000', ref: REF_1 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          deptId,
          ACC_PARENT,
          { idempotencyKey: k1, child: ACC_CHILD_1, asset: ADA, q: '10000000', ref: REF_1 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Self allocation & foreign tenant child rejected.
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          taId,
          ACC_PARENT,
          { idempotencyKey: k1, child: ACC_PARENT, asset: ADA, q: '10000000', ref: REF_1 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          taId,
          ACC_PARENT,
          { idempotencyKey: k1, child: ACC_FOREIGN, asset: ADA, q: '10000000', ref: REF_1 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'ABSENT',
    );

    // Stale chain state blocks allocation (503 STALE).
    engineConfidence = 'stale';
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          taId,
          ACC_PARENT,
          { idempotencyKey: k1, child: ACC_CHILD_1, asset: ADA, q: '10000000', ref: REF_1 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'STALE',
    );
    engineConfidence = 'confirmed';

    // Allocate 40M to ACC_CHILD_1 -> available drops 70M -> 30M.
    const alloc1 = await requestAllocation(
      db,
      tenant,
      taId,
      ACC_PARENT,
      {
        idempotencyKey: k1,
        child: ACC_CHILD_1,
        targetAddress: ADDR_CHILD_1,
        asset: ADA,
        q: '40000000',
        ref: REF_1,
      },
      deps,
    );
    assert.equal(alloc1.created, true);
    assert.equal(alloc1.availableBefore, '70000000');
    assert.equal(alloc1.availableAfter, '30000000');

    // Identical idempotent replay returns stored reservation without double-reserving.
    const replaySame = await requestAllocation(
      db,
      tenant,
      taId,
      ACC_PARENT,
      {
        idempotencyKey: k1,
        child: ACC_CHILD_1,
        targetAddress: ADDR_CHILD_1,
        asset: ADA,
        q: '40000000',
        ref: REF_1,
      },
      deps,
    );
    assert.equal(replaySame.created, false);
    assert.equal(replaySame.availableAfter, '30000000');

    // Altered payload for same idempotencyKey -> 409 CONFLICT.
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          taId,
          ACC_PARENT,
          {
            idempotencyKey: k1,
            child: ACC_CHILD_1,
            targetAddress: ADDR_CHILD_1,
            asset: ADA,
            q: '40000001',
            ref: REF_1,
          },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Reusing consumed source UTxO ref REF_1 with fresh key -> 409 CONFLICT (C-INV-14).
    const kBadRef = randomUUID();
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          taId,
          ACC_PARENT,
          { idempotencyKey: kBadRef, child: ACC_CHILD_2, asset: ADA, q: '10000000', ref: REF_1 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Requesting remaining + 1 (30_000_001) fails 422 POLICY.
    await assert.rejects(
      () =>
        requestAllocation(
          db,
          tenant,
          taId,
          ACC_PARENT,
          { idempotencyKey: randomUUID(), child: ACC_CHILD_2, asset: ADA, q: '30000001', ref: REF_2 },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'POLICY',
    );

    // Two concurrent allocations of 20M each against 30M available: strictly 1 succeeds, 1 fails POLICY!
    const kConcA = randomUUID();
    const kConcB = randomUUID();
    const concRes = await Promise.allSettled([
      requestAllocation(
        db,
        tenant,
        taId,
        ACC_PARENT,
        { idempotencyKey: kConcA, child: ACC_CHILD_2, targetAddress: ADDR_CHILD_2, asset: ADA, q: '20000000', ref: REF_2 },
        deps,
      ),
      requestAllocation(
        db,
        tenant,
        taId,
        ACC_PARENT,
        { idempotencyKey: kConcB, child: ACC_CHILD_2, targetAddress: ADDR_CHILD_2, asset: ADA, q: '20000000', ref: REF_3 },
        deps,
      ),
    ]);
    const okConc = concRes.filter((r) => r.status === 'fulfilled');
    const errConc = concRes.filter((r) => r.status === 'rejected');
    assert.equal(okConc.length, 1);
    assert.equal(errConc.length, 1);
    assert.equal(errConc[0].reason.code, 'POLICY');

    const winningKey = okConc[0].value.allocation.idempotencyKey;
    const availMid = await getAvailableTreasury(db, tenant, ownerId, ACC_PARENT, ADA, deps);
    assert.equal(availMid.activeAllocationReserved, '60000000');
    assert.equal(availMid.availableUnallocated, '10000000');

    // Submit winningKey via Engine + AllocateBuilder when submit fails ambiguously -> fenced in reconciliation-required.
    submitShouldFail = true;
    const fenced = await submitAllocationWithEngine(
      db,
      tenant,
      ownerId,
      ACC_PARENT,
      winningKey,
      { bodyHash: HASH_1, witnessSetHex: 'aabbcc' },
      deps,
    );
    assert.equal(fenced.status, 'reconciliation-required');
    assert.equal(fenced.reserved, true);

    // Confirm k1 on canonical BLOCK_2 -> records allocation + balanced internal journal legs, drops parent free 80M -> 40M.
    await advanceCanonicalBlock(db, { network: NET_A, slot: '11', block: BLOCK_2, parent: BLOCK_1 });
    observedBlocks.set(TX_ALLOC_1, BLOCK_2);
    const conf1 = await confirmAllocation(
      db,
      tenant,
      ownerId,
      ACC_PARENT,
      {
        idempotencyKey: k1,
        child: ACC_CHILD_1,
        tx: TX_ALLOC_1,
        outputIndex: '0',
        block: BLOCK_2,
        asset: ADA,
        q: '40000000',
      },
      deps,
    );
    assert.equal(conf1.intent?.status, 'confirmed');
    assert.equal(conf1.intent?.reserved, false);
    assert.equal(conf1.parentSnapshot.assets[0].free, '40000000');
    assert.equal(conf1.childSnapshot.assets[0].free, '40000000');

    // Duplicate confirmation with different txHash for same k1 -> 409 CONFLICT (C-INV-14).
    await assert.rejects(
      () =>
        confirmAllocation(
          db,
          tenant,
          ownerId,
          ACC_PARENT,
          {
            idempotencyKey: k1,
            child: ACC_CHILD_1,
            tx: TX_ALLOC_2,
            outputIndex: '0',
            block: BLOCK_2,
            asset: ADA,
            q: '40000000',
          },
          deps,
        ),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Cancel non-submitted reservation frees budget; cannot cancel already confirmed k1.
    const kTemp = randomUUID();
    await requestAllocation(
      db,
      tenant,
      taId,
      ACC_PARENT,
      { idempotencyKey: kTemp, child: ACC_CHILD_2, asset: ADA, q: '5000000', ref: REF_4 },
      deps,
    );
    const cancelled = await cancelAllocation(db, tenant, taId, ACC_PARENT, kTemp, { clock });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.reserved, false);
    await assert.rejects(
      () => cancelAllocation(db, tenant, taId, ACC_PARENT, k1, { clock }),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
  } finally {
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-V2-10, C-BIZ-02 & C-BIZ-03: departments, budget pools, expense policy, RBAC approvals, and disputes never refund ledger', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m09-exp-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'exp.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });

  try {
    const ownerId = randomUUID();
    const taId = randomUUID();
    const finId = randomUUID();
    const deptMgrId = randomUUID();
    const audId = randomUUID();

    const { org } = await enrollOrg(db, { name: 'Expense Corp', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };
    await addMember(db, tenant, ownerId, { userId: taId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerId, { userId: finId, role: 'finance' });
    await addMember(db, tenant, ownerId, { userId: deptMgrId, role: 'department_manager' });
    await addMember(db, tenant, ownerId, { userId: audId, role: 'auditor' });

    await registerVault(db, tenant, ownerId, { account: ACC_PARENT, type: 'treasury', manifest: {} });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_1, type: 'child', manifest: {} });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_2, type: 'child', manifest: {} });
    await assignDepartmentVault(db, tenant, ownerId, deptMgrId, ACC_CHILD_1);

    await advanceCanonicalBlock(db, { network: NET_A, slot: '100', block: BLOCK_1, parent: BLOCK_0 });
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_PARENT,
        tx: TX_FUND,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '100000000',
        direction: 'credit',
        category: 'fund',
      },
    ]);
    await confirmAllocation(db, tenant, ownerId, ACC_PARENT, {
      child: ACC_CHILD_1,
      tx: TX_ALLOC_1,
      outputIndex: '0',
      block: BLOCK_1,
      asset: ADA,
      q: '40000000',
    });

    await upsertDepartment(db, tenant, taId, {
      id: 'eng',
      name: 'Engineering Compute',
      costCenter: 'CC-ENG-01',
      account: ACC_CHILD_1,
      parentAccount: ACC_PARENT,
    });
    await upsertBudgetPool(db, tenant, taId, {
      id: 'eng-q4',
      account: ACC_CHILD_1,
      departmentId: 'eng',
      asset: ADA,
      allocatedCap: '15000000',
      period: 'monthly',
    });
    await upsertExpensePolicy(db, tenant, taId, {
      id: 'eng-policy',
      account: ACC_CHILD_1,
      departmentId: 'eng',
      poolId: 'eng-q4',
      asset: ADA,
      allowedCategories: ['compute', 'storage'],
      deniedCategories: ['gambling'],
      maxSingleAmount: '10000000',
      approvalAbove: '5000000',
      autoApproveWithinPolicy: true,
      active: true,
    });

    // Policy evaluation boundary tests: exact max passes, max + 1 fails, denied category fails.
    const evalMax = await evaluateExpensePolicy(db, tenant, deptMgrId, {
      account: ACC_CHILD_1,
      departmentId: 'eng',
      asset: ADA,
      category: 'compute',
      q: '10000000',
    });
    assert.equal(evalMax.allowed, true);
    assert.equal(evalMax.approvalRequired, true);

    const evalOver = await evaluateExpensePolicy(db, tenant, deptMgrId, {
      account: ACC_CHILD_1,
      departmentId: 'eng',
      asset: ADA,
      category: 'compute',
      q: '10000001',
    });
    assert.equal(evalOver.allowed, false);

    // Denied on unassigned ACC_CHILD_2 for department_manager (403 SCOPE).
    await assert.rejects(
      () =>
        submitExpense(db, tenant, deptMgrId, ACC_CHILD_2, {
          op: randomUUID(),
          category: 'compute',
          asset: ADA,
          q: '1000000',
        }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Denied category & over-cap rejected 422 POLICY on submission.
    await assert.rejects(
      () =>
        submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
          op: randomUUID(),
          category: 'gambling',
          departmentId: 'eng',
          asset: ADA,
          q: '1000000',
        }),
      (err) => err instanceof OrgError && err.code === 'POLICY',
    );

    // Secret in description rejected 400 INVALID.
    await assert.rejects(
      () =>
        submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
          op: randomUUID(),
          category: 'compute',
          departmentId: 'eng',
          asset: ADA,
          q: '1000000',
          description: 'paid using wp2.secret.token',
        }),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );

    // Submit 4M expense (<= 5M approvalAbove) -> auto-approved.
    const opAuto = randomUUID();
    const expAuto = await submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
      op: opAuto,
      category: 'storage',
      departmentId: 'eng',
      asset: ADA,
      q: '4000000',
      description: 'Monthly archive',
    });
    assert.equal(expAuto.expense.status, 'approved');
    assert.equal(expAuto.policyDecision.approvalRequired, false);

    // Submit 8M expense (> 5M approvalAbove) -> stays 'submitted' pending finance approval.
    const opManual = randomUUID();
    const expManual = await submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
      op: opManual,
      category: 'compute',
      departmentId: 'eng',
      asset: ADA,
      q: '8000000',
      fee: '20000',
      merchant: MERCHANT_1,
      description: 'GPU cluster run',
    });
    assert.equal(expManual.expense.status, 'submitted');
    assert.equal(expManual.policyDecision.approvalRequired, true);

    // Remaining pool is 15M - 4M - 8.02M = 2.98M; submitting 3M must fail 422 POLICY!
    await assert.rejects(
      () =>
        submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
          op: randomUUID(),
          category: 'compute',
          departmentId: 'eng',
          asset: ADA,
          q: '3000000',
        }),
      (err) => err instanceof OrgError && err.code === 'POLICY',
    );

    // Separation of duties: department_manager & treasury_admin & auditor cannot approve (403 SCOPE).
    await assert.rejects(
      () => approveExpense(db, tenant, deptMgrId, ACC_CHILD_1, expManual.expense.id, { clock }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
    await assert.rejects(
      () => approveExpense(db, tenant, taId, ACC_CHILD_1, expManual.expense.id, { clock }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
    await assert.rejects(
      () => approveExpense(db, tenant, audId, ACC_CHILD_1, expManual.expense.id, { clock }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Finance approves 8M expense -> 'approved'.
    const approved = await approveExpense(db, tenant, finId, ACC_CHILD_1, expManual.expense.id, { clock });
    assert.equal(approved.status, 'approved');

    // Record settled canonical payment + protocol fee journal legs for 8M expense and reconcile.
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_CHILD_1,
        tx: TX_PAY_1,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '8000000',
        direction: 'debit',
        category: 'pay',
      },
      {
        account: ACC_CHILD_1,
        tx: TX_PAY_1,
        outputIndex: '0',
        asset: ADA,
        leg: 'fee',
        block: BLOCK_1,
        q: '20000',
        direction: 'debit',
        category: 'fee',
      },
    ]);

    const recId = randomUUID();
    const reconciled = await reconcileExpense(
      db,
      tenant,
      finId,
      ACC_CHILD_1,
      expManual.expense.id,
      {
        tx: TX_PAY_1,
        receiptId: recId,
        fee: '20000',
        networkFee: '180000',
        collateralLoss: '0',
        merchant: MERCHANT_1,
      },
      { clock },
    );
    assert.equal(reconciled.status, 'reconciled');

    const acctBeforeDispute = await getVaultTreasuryAccounting(db, tenant, finId, ACC_CHILD_1);
    assert.equal(acctBeforeDispute.assets[0].confirmedFree, '31980000');

    // C-BIZ-03: Dispute delivery on settled expense NEVER refunds ledger!
    const disputed = await disputeExpense(
      db,
      tenant,
      deptMgrId,
      ACC_CHILD_1,
      expManual.expense.id,
      { reason: 'Merchant returned corrupt dataset' },
      { clock },
    );
    assert.equal(disputed.expense.status, 'disputed');
    assert.equal(disputed.ledgerRefunded, '0');

    const acctAfterDispute = await getVaultTreasuryAccounting(db, tenant, finId, ACC_CHILD_1);
    assert.equal(acctAfterDispute.assets[0].confirmedFree, '31980000');
    assert.equal(acctAfterDispute.assets[0].confirmedSpent, '8000000');
    assert.equal(acctAfterDispute.assets[0].confirmedFees, '20000');
    assert.equal(acctAfterDispute.expenseTotals.disputed, '1');
    assert.equal(acctAfterDispute.expenseTotals.disputedAmount, '8000000');
    assert.equal(acctAfterDispute.expenseTotals.disputedLedgerRefunded, '0');

    // Rejecting a pending expense frees soft budget pool space.
    const expRej = await submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
      op: randomUUID(),
      category: 'storage',
      departmentId: 'eng',
      asset: ADA,
      q: '2000000',
      initialStatus: 'pending',
    });
    assert.equal(expRej.expense.status, 'pending');
    const rejected = await rejectExpense(db, tenant, finId, ACC_CHILD_1, expRej.expense.id, { reason: 'Duplicate invoice' }, { clock });
    assert.equal(rejected.status, 'rejected');

    // Pool capacity freed by rejection allows a new 2M expense inside remaining 2.98M cap.
    const expAfterReject = await submitExpense(db, tenant, deptMgrId, ACC_CHILD_1, {
      op: randomUUID(),
      category: 'storage',
      departmentId: 'eng',
      asset: ADA,
      q: '2000000',
    });
    assert.equal(expAfterReject.expense.status, 'approved');
  } finally {
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-P0-10 & C-V2-10: Organization port, pending vs reconciled Gateway/Engine sync, and fork rollback', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m09-reconcile-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'reconcile.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });

  try {
    const ownerId = randomUUID();
    const finId = randomUUID();
    const { org } = await enrollOrg(db, { name: 'Reconcile Org', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };
    await addMember(db, tenant, ownerId, { userId: finId, role: 'finance' });
    await registerVault(db, tenant, ownerId, { account: ACC_PARENT, type: 'treasury', manifest: {} });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_1, type: 'child', manifest: {} });

    const principal = randomUUID();
    const expStr = String(clock() + 3_600_000n);
    await registerAgent(
      db,
      tenant,
      ownerId,
      ACC_PARENT,
      { principal, grant: makeGrant(clock()), expiry: expStr, keyHash: HASH_1, verbs: ['select', 'balance', 'pay'] },
      clock,
    );
    await provisionCredential(db, tenant, ownerId, ACC_PARENT, principal, { expiry: expStr }, PEPPER, { clock });
    await transitionAgentStatus(db, tenant, ownerId, ACC_PARENT, principal, 'active', clock);

    await advanceCanonicalBlock(db, { network: NET_A, slot: '200', block: BLOCK_1, parent: BLOCK_0 });
    await advanceCanonicalBlock(db, { network: NET_A, slot: '201', block: BLOCK_2, parent: BLOCK_1 });
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_PARENT,
        tx: TX_FUND,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '50000000',
        direction: 'credit',
        category: 'fund',
      },
      {
        account: ACC_PARENT,
        tx: TX_PAY_2,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_2,
        q: '5000000',
        direction: 'debit',
        category: 'pay',
      },
    ]);

    const opPendingId = randomUUID();
    const opConfirmId = randomUUID();
    const receiptConfirmId = randomUUID();
    const opStore = new Map();
    const receiptStore = new Map();

    opStore.set(opPendingId, {
      id: opPendingId,
      status: 'pending',
      tx: TX_PAY_1,
      delivery: 'waiting',
      receiptId: null,
    });
    opStore.set(opConfirmId, {
      id: opConfirmId,
      status: 'confirmed',
      tx: TX_PAY_2,
      delivery: 'delivered',
      receiptId: receiptConfirmId,
    });
    receiptStore.set(opConfirmId, {
      id: receiptConfirmId,
      op: opConfirmId,
      tx: TX_PAY_2,
      point: { slot: '201', block: BLOCK_2 },
      asset: ADA,
      q: '5000000',
      fee: '12500',
      networkFee: '175000',
      collateralLoss: '0',
      merchant: MERCHANT_1,
      resourceHash: HASH_2,
      delivery: 'delivered',
    });

    let obs2Ref = REF_1;
    const service = createTreasuryService({
      db,
      cursorKey: CURSOR_KEY,
      clock,
      executionDeps: {
        clock,
        engine: {
          async read() {
            return {
              state: makeVaultState('45000000', '2'),
              ref: REF_1,
              point: { slot: '201', block: BLOCK_2 },
              confidence: 'confirmed',
            };
          },
          async build() {
            throw new Error('unused');
          },
          async submit() {
            throw new Error('unused');
          },
          async observe(txHash) {
            if (txHash === TX_PAY_2) return { slot: '201', block: BLOCK_2 };
            return null;
          },
        },
        independentObserver: {
          async read() {
            return {
              state: makeVaultState('45000000', '2'),
              ref: obs2Ref,
              point: { slot: '201', block: BLOCK_2 },
              confidence: 'confirmed',
            };
          },
          async observe(txHash) {
            if (txHash === TX_PAY_2) return { slot: '201', block: BLOCK_2 };
            return null;
          },
        },
        gateway: {
          async get(_s, id) {
            const v = opStore.get(id);
            if (!v) throw new OrgError('ABSENT', 'op missing');
            return v;
          },
          async receipt(_s, id) {
            const r = receiptStore.get(id);
            if (!r) throw new OrgError('CONFLICT', 'receipt unavailable');
            return r;
          },
          async availableBalance() {
            return { confirmed: '45000000', reserved: '3000000', available: '42000000' };
          },
        },
      },
    });

    const scope = { network: NET_A, org, account: ACC_PARENT, principal };
    const grant = await service.authorize(scope, 'wallet.pay');
    assert.equal(grant.id, HASH_1);

    // Vault freeze blocks pay authorization (422 POLICY).
    await service.setVaultFreeze(tenant, ACC_PARENT, true);
    await assert.rejects(
      () => service.authorize(scope, 'pay'),
      (err) => err instanceof OrgError && err.code === 'POLICY',
    );
    await service.setVaultFreeze(tenant, ACC_PARENT, false);

    // Project pending op v1 and confirmed op v2 via Organization.project.
    const ack1 = await service.project(scope, randomUUID(), '1', opStore.get(opPendingId));
    assert.equal(ack1, '1');

    const expConf = await service.submitExpense(tenant, ownerId, ACC_PARENT, {
      op: opConfirmId,
      category: 'api',
      asset: ADA,
      q: '5000000',
    });
    await service.approveExpense(tenant, finId, ACC_PARENT, expConf.expense.id);

    const ack2 = await service.project(scope, randomUUID(), '2', opStore.get(opConfirmId));
    assert.equal(ack2, '2');

    const recon1 = await service.reconcileTreasury(tenant, finId, ACC_PARENT);
    assert.equal(recon1.internalAudit.balanced, true);

    const acct = await service.getVaultAccounting(tenant, finId, ACC_PARENT);
    assert.equal(acct.pendingOperations.length, 1);
    assert.equal(acct.pendingOperations[0].opId, opPendingId);
    assert.equal(acct.reconciledOperations.length, 1);
    assert.equal(acct.reconciledOperations[0].receiptId, receiptConfirmId);
    assert.equal(acct.assets[0].confirmedFree, '45000000');
    assert.equal(acct.assets[0].pendingOperationReserved, '3000000');
    assert.equal(acct.assets[0].availableUnallocated, '42000000');
    assert.equal(acct.expenseTotals.reconciled, '1');

    // Observer disagreement quarantines accounting confidence to stale.
    obs2Ref = REF_2;
    const acctDisagree = await service.getVaultAccounting(tenant, finId, ACC_PARENT);
    assert.equal(acctDisagree.observerMatched, false);
    assert.equal(acctDisagree.confidence, 'stale');
    obs2Ref = REF_1;

    // Fork rollback of BLOCK_2 orphans TX_PAY_2 leg and reverts reconciled expense back to approved.
    await rollbackToCommonParent(db, { network: NET_A, commonSlot: '200', commonBlock: BLOCK_1 });
    const reconAfterRb = await service.reconcileTreasury(tenant, finId, ACC_PARENT);
    assert.equal(reconAfterRb.rolledBackExpenses, 1);
    const acctAfterRb = await service.getVaultAccounting(tenant, finId, ACC_PARENT);
    assert.equal(acctAfterRb.assets[0].confirmedFree, '50000000');
    assert.equal(acctAfterRb.expenseTotals.approved, '1');
    assert.equal(acctAfterRb.expenseTotals.reconciled, '0');
  } finally {
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-GAP-13 & C-BIZ-02: independent history, internal net-zero audit, formula-safe CSV/JSON reports, and live HTTP server', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m09-http-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'http.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });

  let tamperObserver = false;
  const httpServer = createTreasuryHttpServer({
    db,
    credentialPepper: PEPPER,
    cursorKey: CURSOR_KEY,
    sessionKey: SESSION_KEY,
    internalKey: INTERNAL_KEY,
    clock,
    executionDeps: {
      clock,
      engine: {
        async read() {
          return {
            state: makeVaultState('70000000', '1'),
            ref: REF_1,
            point: { slot: '301', block: BLOCK_2 },
            confidence: 'confirmed',
          };
        },
        async build() {
          throw new Error('unused');
        },
        async submit() {
          throw new Error('unused');
        },
        async observe(txHash) {
          if (txHash === TX_FUND || txHash === TX_ALLOC_1) return { slot: '300', block: BLOCK_1 };
          if (txHash === TX_PAY_1) return { slot: '301', block: tamperObserver ? BLOCK_3 : BLOCK_2 };
          return null;
        },
      },
      independentObserver: {
        async read() {
          return {
            state: makeVaultState('70000000', '1'),
            ref: REF_1,
            point: { slot: '301', block: BLOCK_2 },
            confidence: 'confirmed',
          };
        },
        async observe(txHash) {
          if (txHash === TX_FUND || txHash === TX_ALLOC_1) return { slot: '300', block: BLOCK_1 };
          if (txHash === TX_PAY_1) return { slot: '301', block: BLOCK_2 };
          return null;
        },
      },
    },
  });

  let srv;
  try {
    srv = await httpServer.listen(0, '127.0.0.1');
    const ownerId = randomUUID();
    const taId = randomUUID();
    const finId = randomUUID();
    const deptId = randomUUID();
    const audId = randomUUID();

    const expStr = String(clock() + 3_600_000n);
    const ownerTok = issueHumanToken(SESSION_KEY, ownerId, expStr);
    const taTok = issueHumanToken(SESSION_KEY, taId, expStr);
    const finTok = issueHumanToken(SESSION_KEY, finId, expStr);
    const deptTok = issueHumanToken(SESSION_KEY, deptId, expStr);
    const audTok = issueHumanToken(SESSION_KEY, audId, expStr);

    const enroll = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, { name: 'Live Treasury Org', network: NET_A });
    assert.equal(enroll.status, 201);
    const org = enroll.json.org;
    const tenant = { org, network: NET_A };
    const base = `${srv.url}/v2/${NET_A}/orgs/${org}`;

    await addMember(db, tenant, ownerId, { userId: taId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerId, { userId: finId, role: 'finance' });
    await addMember(db, tenant, ownerId, { userId: deptId, role: 'department_manager' });
    await addMember(db, tenant, ownerId, { userId: audId, role: 'auditor' });
    await registerVault(db, tenant, ownerId, { account: ACC_PARENT, type: 'treasury', manifest: {} });
    await registerVault(db, tenant, ownerId, { account: ACC_CHILD_1, type: 'child', manifest: {} });
    await assignDepartmentVault(db, tenant, ownerId, deptId, ACC_CHILD_1);

    await advanceCanonicalBlock(db, { network: NET_A, slot: '300', block: BLOCK_1, parent: BLOCK_0 });
    await advanceCanonicalBlock(db, { network: NET_A, slot: '301', block: BLOCK_2, parent: BLOCK_1 });
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_PARENT,
        tx: TX_FUND,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '100000000',
        direction: 'credit',
        category: 'fund',
      },
      {
        account: ACC_PARENT,
        tx: TX_FUND,
        outputIndex: '1',
        asset: USDM,
        leg: 'principal',
        block: BLOCK_1,
        q: '50000000',
        direction: 'credit',
        category: 'fund',
      },
    ]);

    // Create department + pool + policy + allocate + confirm over live HTTP.
    const dRes = await httpJson(`${base}/treasury/departments`, 'POST', taTok, {
      id: 'research',
      name: 'Research Team',
      costCenter: '=CMD("calc")',
      account: ACC_CHILD_1,
      parentAccount: ACC_PARENT,
    });
    assert.equal(dRes.status, 201);

    const pRes = await httpJson(`${base}/treasury/pools`, 'POST', taTok, {
      id: 'res-ada',
      account: ACC_PARENT,
      departmentId: 'research',
      asset: ADA,
      allocatedCap: '40000000',
    });
    assert.equal(pRes.status, 201);

    const allocKey = randomUUID();
    const aRes = await httpJson(`${base}/vaults/${ACC_PARENT}/treasury/allocations`, 'POST', taTok, {
      idempotencyKey: allocKey,
      child: ACC_CHILD_1,
      asset: ADA,
      q: '30000000',
      ref: REF_1,
      departmentId: 'research',
      poolId: 'res-ada',
    });
    assert.equal(aRes.status, 201);

    const cRes = await httpJson(`${base}/vaults/${ACC_PARENT}/treasury/allocations/confirm`, 'POST', ownerTok, {
      idempotencyKey: allocKey,
      child: ACC_CHILD_1,
      tx: TX_ALLOC_1,
      outputIndex: '0',
      block: BLOCK_1,
      asset: ADA,
      q: '30000000',
    });
    assert.equal(cRes.status, 200);

    // Submit & approve & reconcile an expense on child vault + record payment leg.
    const expOp = randomUUID();
    const subExp = await httpJson(`${base}/vaults/${ACC_CHILD_1}/treasury/expenses`, 'POST', deptTok, {
      op: expOp,
      category: '+compute-tier',
      departmentId: 'research',
      asset: ADA,
      q: '5000000',
      fee: '12500',
      networkFee: '170000',
      merchant: MERCHANT_1,
      description: 'Batch compute cluster',
    });
    assert.equal(subExp.status, 201);

    const appExp = await httpJson(
      `${base}/vaults/${ACC_CHILD_1}/treasury/expenses/${subExp.json.expense.id}/approve`,
      'POST',
      finTok,
    );
    assert.equal(appExp.status, 200);

    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_CHILD_1,
        tx: TX_PAY_1,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_2,
        q: '5000000',
        direction: 'debit',
        category: 'pay',
      },
      {
        account: ACC_CHILD_1,
        tx: TX_PAY_1,
        outputIndex: '0',
        asset: ADA,
        leg: 'fee',
        block: BLOCK_2,
        q: '12500',
        direction: 'debit',
        category: 'fee',
      },
    ]);

    const recExp = await httpJson(
      `${base}/vaults/${ACC_CHILD_1}/treasury/expenses/${subExp.json.expense.id}/reconcile`,
      'POST',
      finTok,
      { tx: TX_PAY_1, receiptId: randomUUID(), fee: '12500', networkFee: '170000', merchant: MERCHANT_1 },
    );
    assert.equal(recExp.status, 200);

    // Internal audit reports exact net-zero (internalCredit === internalDebit === 30M, delta === '0').
    const auditRes = await httpJson(`${base}/treasury/internal-audit`, 'GET', audTok);
    assert.equal(auditRes.status, 200);
    assert.equal(auditRes.json.balanced, true);
    assert.equal(auditRes.json.internalCredit, '30000000');
    assert.equal(auditRes.json.internalDebit, '30000000');
    assert.equal(auditRes.json.internalNetDelta, '0');

    // Independent history (C-GAP-13): paginated canonical journal without agent token, verified against observers.
    const hist1 = await httpJson(`${base}/treasury/history?limit=2`, 'GET', audTok);
    assert.equal(hist1.status, 200);
    assert.equal(hist1.json.items.length, 2);
    assert.equal(hist1.json.observerMismatches.length, 0);
    assert.equal(hist1.json.cursor.block, BLOCK_2);
    assert(typeof hist1.json.next === 'string');

    const hist2 = await httpJson(
      `${base}/treasury/history?limit=10&after=${encodeURIComponent(hist1.json.next)}`,
      'GET',
      audTok,
    );
    assert.equal(hist2.status, 200);
    assert(hist2.json.items.length >= 3);
    assert(hist2.json.items.every((item) => item.verifiedByObserver === true));

    // Observer disagreement detected explicitly in independent history.
    tamperObserver = true;
    const histTampered = await httpJson(`${base}/treasury/history?account=${ACC_CHILD_1}`, 'GET', deptTok);
    assert.equal(histTampered.status, 200);
    assert.equal(histTampered.json.observerMismatches.length, 1);
    assert.equal(histTampered.json.observerMismatches[0].tx, TX_PAY_1);
    tamperObserver = false;

    // RBAC on reports: treasury_admin and department_manager denied (403 SCOPE).
    const taRep = await httpJson(`${base}/treasury/reports`, 'GET', taTok);
    assert.equal(taRep.status, 403);
    const deptRep = await httpJson(`${base}/treasury/reports`, 'GET', deptTok);
    assert.equal(deptRep.status, 403);

    // Finance & auditor JSON + CSV exports succeed with internalNetDelta === '0' and formula-safe CSV escaping.
    const repJson = await httpJson(`${base}/treasury/reports?format=json`, 'GET', finTok);
    assert.equal(repJson.status, 200);
    assert.equal(repJson.json.summary.internalAudit.balanced, true);
    assert.equal(repJson.json.summary.internalAudit.internalNetDelta, '0');
    const adaSum = repJson.json.summary.byAsset.find((a) => a.asset.policy === '');
    assert.equal(adaSum.funded, '100000000');
    assert.equal(adaSum.spent, '5000000');
    assert.equal(adaSum.protocolFees, '12500');
    assert.equal(adaSum.internalNetDelta, '0');
    assert.equal(adaSum.netCanonicalBalance, '94987500');

    const repCsv = await httpJson(`${base}/treasury/reports?format=csv`, 'GET', audTok);
    assert.equal(repCsv.status, 200);
    assert(repCsv.contentType.startsWith('text/csv'));
    assert(repCsv.text.includes('op_id,receipt_id,merchant,delivery'));
    assert(repCsv.text.includes(`"'=CMD(""calc"")"`));
    assert(repCsv.text.includes("'+compute-tier"));
    assert(!repCsv.text.includes('secret'));

    // Direct helper exportTreasuryReportCsv / exportTreasuryReportJson parity check.
    const directReport = await generateTreasuryReport(db, tenant, audId);
    assert.equal(exportTreasuryReportCsv(directReport), repCsv.text);
    const parsedDirect = JSON.parse(exportTreasuryReportJson(directReport));
    assert.equal(parsedDirect.summary.internalAudit.internalNetDelta, '0');

    // Existing M08B routes remain functional alongside treasury routes.
    const healthz = await httpJson(`${srv.url}/healthz`, 'GET');
    assert.equal(healthz.status, 200);
    const m08TreasuryPage = await httpJson(`${base}/treasury`, 'GET', deptTok);
    assert.equal(m08TreasuryPage.status, 200);

    // Unpaired internal debit leg breaks internal net-zero audit and is detected explicitly.
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: ACC_PARENT,
        tx: TX_PAY_2,
        outputIndex: '0',
        asset: ADA,
        leg: 'orphan_internal',
        block: BLOCK_2,
        q: '1000000',
        direction: 'debit',
        category: 'internal',
      },
    ]);
    const brokenAudit = await verifyInternalNetZero(db, tenant, audId);
    assert.equal(brokenAudit.balanced, false);
    assert.equal(brokenAudit.internalNetDelta, '-1000000');
    assert.equal(brokenAudit.unbalancedGroups.length, 1);
  } finally {
    if (srv) await srv.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-V2-10, C-INV-14 & C-P0-10: live Engine submit->reconcile promotion, Gateway expense gating, and HTTP pagination/tenant isolation', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m09-hooks-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'hooks.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });

  const observed = new Map();
  const gatewayOps = new Map();
  const httpServer = createTreasuryHttpServer({
    db,
    credentialPepper: PEPPER,
    cursorKey: CURSOR_KEY,
    sessionKey: SESSION_KEY,
    internalKey: INTERNAL_KEY,
    clock,
    executionDeps: {
      clock,
      engine: {
        async read() {
          return {
            state: makeVaultState('60000000', '3'),
            ref: REF_1,
            point: { slot: '400', block: BLOCK_1 },
            confidence: 'confirmed',
          };
        },
        async build() {
          throw new Error('unused');
        },
        async submit(draft, witness) {
          assert.equal(draft.bodyHash, witness.bodyHash);
          return TX_ALLOC_2;
        },
        async observe(txHash) {
          return observed.get(txHash) ?? null;
        },
      },
      gateway: {
        async get(_s, opId) {
          const op = gatewayOps.get(opId);
          if (!op) throw new OrgError('ABSENT', 'unknown op');
          return op;
        },
        async receipt() {
          throw new OrgError('CONFLICT', 'not confirmed');
        },
        async availableBalance() {
          return { confirmed: '60000000', reserved: '0', available: '60000000' };
        },
      },
      allocateBuilder: {
        async buildAllocate(read, act) {
          return {
            preview: {
              ref: read.ref,
              version: read.state.version,
              q: act.q,
              fee: '0',
              reserve: read.state.reserve,
              networkFee: '180000',
              attachment: '0',
              collateral: '0',
              upper: String(clock() + 60_000n),
              digest: HASH_2,
            },
            bodyHex: '11223344',
            bodyHash: HASH_2,
          };
        },
      },
    },
  });

  let srv;
  try {
    srv = await httpServer.listen(0, '127.0.0.1');
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const deptMgr = randomUUID();
    const expStr = String(clock() + 3_600_000n);
    const tokA = issueHumanToken(SESSION_KEY, ownerA, expStr);
    const tokB = issueHumanToken(SESSION_KEY, ownerB, expStr);
    const deptTok = issueHumanToken(SESSION_KEY, deptMgr, expStr);

    const orgARes = await httpJson(`${srv.url}/v2/orgs`, 'POST', tokA, { name: 'Hooks Org A', network: NET_A });
    const orgBRes = await httpJson(`${srv.url}/v2/orgs`, 'POST', tokB, { name: 'Hooks Org B', network: NET_A });
    const orgA = orgARes.json.org;
    const orgB = orgBRes.json.org;
    const tenantA = { org: orgA, network: NET_A };
    const baseA = `${srv.url}/v2/${NET_A}/orgs/${orgA}`;
    const baseB = `${srv.url}/v2/${NET_A}/orgs/${orgB}`;

    await addMember(db, tenantA, ownerA, { userId: deptMgr, role: 'department_manager' });
    await registerVault(db, tenantA, ownerA, { account: ACC_PARENT, type: 'treasury', manifest: {} });
    await registerVault(db, tenantA, ownerA, { account: ACC_CHILD_1, type: 'child', manifest: {} });
    await registerVault(db, tenantA, ownerA, { account: ACC_CHILD_2, type: 'child', manifest: {} });
    await assignDepartmentVault(db, tenantA, ownerA, deptMgr, ACC_CHILD_1);

    await advanceCanonicalBlock(db, { network: NET_A, slot: '400', block: BLOCK_1, parent: BLOCK_0 });
    await advanceCanonicalBlock(db, { network: NET_A, slot: '401', block: BLOCK_2, parent: BLOCK_1 });
    await recordJournalLegs(db, tenantA, ownerA, [
      {
        account: ACC_PARENT,
        tx: TX_FUND,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '60000000',
        direction: 'credit',
        category: 'fund',
      },
    ]);

    // Reserve allocation over HTTP, submit via Engine+AllocateBuilder HTTP route, observe BLOCK_2, reconcile to confirmed!
    const kSubmit = randomUUID();
    const resAlloc = await httpJson(`${baseA}/vaults/${ACC_PARENT}/treasury/allocations`, 'POST', tokA, {
      idempotencyKey: kSubmit,
      child: ACC_CHILD_1,
      asset: ADA,
      q: '15000000',
      ref: REF_1,
    });
    assert.equal(resAlloc.status, 201);

    const subAlloc = await httpJson(
      `${baseA}/vaults/${ACC_PARENT}/treasury/allocations/${kSubmit}/submit`,
      'POST',
      tokA,
      { witness: { bodyHash: HASH_2, witnessSetHex: 'aabb' } },
    );
    assert.equal(subAlloc.status, 200);
    assert.equal(subAlloc.json.status, 'submitted');
    assert.equal(subAlloc.json.tx, TX_ALLOC_2);

    observed.set(TX_ALLOC_2, { slot: '401', block: BLOCK_2 });
    const recRes = await httpJson(`${baseA}/vaults/${ACC_PARENT}/treasury/reconcile`, 'POST', tokA);
    assert.equal(recRes.status, 200);
    assert.equal(recRes.json.confirmedAllocations, 1);
    assert.equal(recRes.json.internalAudit.balanced, true);
    assert.equal(recRes.json.internalAudit.internalNetDelta, '0');

    // Gateway expense gating: absent or rejected Gateway op blocks expense submission; pending op allowed.
    const badOp = randomUUID();
    const missingOpExp = await httpJson(`${baseA}/vaults/${ACC_CHILD_1}/treasury/expenses`, 'POST', deptTok, {
      op: badOp,
      category: 'compute',
      asset: ADA,
      q: '1000000',
    });
    assert.equal(missingOpExp.status, 404);
    assert.equal(missingOpExp.json.code, 'ABSENT');

    gatewayOps.set(badOp, { id: badOp, status: 'rejected', tx: null, delivery: 'none', receiptId: null });
    const rejectedOpExp = await httpJson(`${baseA}/vaults/${ACC_CHILD_1}/treasury/expenses`, 'POST', deptTok, {
      op: badOp,
      category: 'compute',
      asset: ADA,
      q: '1000000',
    });
    assert.equal(rejectedOpExp.status, 422);
    assert.equal(rejectedOpExp.json.code, 'POLICY');

    const goodOp1 = randomUUID();
    const goodOp2 = randomUUID();
    gatewayOps.set(goodOp1, { id: goodOp1, status: 'pending', tx: TX_PAY_1, delivery: 'waiting', receiptId: null });
    gatewayOps.set(goodOp2, { id: goodOp2, status: 'pending', tx: TX_PAY_2, delivery: 'waiting', receiptId: null });

    const exp1 = await httpJson(`${baseA}/vaults/${ACC_CHILD_1}/treasury/expenses`, 'POST', deptTok, {
      op: goodOp1,
      category: 'compute',
      asset: ADA,
      q: '1000000',
    });
    const exp2 = await httpJson(`${baseA}/vaults/${ACC_CHILD_1}/treasury/expenses`, 'POST', deptTok, {
      op: goodOp2,
      category: 'storage',
      asset: ADA,
      q: '2000000',
    });
    assert.equal(exp1.status, 201);
    assert.equal(exp2.status, 201);

    // Cursor pagination & department_manager scoping across HTTP list endpoints + cross-tenant isolation.
    const expPage1 = await httpJson(`${baseA}/treasury/expenses?limit=1`, 'GET', deptTok);
    assert.equal(expPage1.status, 200);
    assert.equal(expPage1.json.items.length, 1);
    assert(typeof expPage1.json.next === 'string');

    const expPage2 = await httpJson(
      `${baseA}/treasury/expenses?limit=1&after=${encodeURIComponent(expPage1.json.next)}`,
      'GET',
      deptTok,
    );
    assert.equal(expPage2.status, 200);
    assert.equal(expPage2.json.items.length, 1);

    const crossCursor = await httpJson(
      `${baseB}/treasury/expenses?limit=1&after=${encodeURIComponent(expPage1.json.next)}`,
      'GET',
      tokB,
    );
    assert.equal(crossCursor.status, 403);
    assert.equal(crossCursor.json.code, 'SCOPE');

    const crossTenantHist = await httpJson(`${baseA}/treasury/history`, 'GET', tokB);
    assert.equal(crossTenantHist.status, 403);
    assert.equal(crossTenantHist.json.code, 'SCOPE');
  } finally {
    if (srv) await srv.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
