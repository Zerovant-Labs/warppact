import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  OrgError,
  addMember,
  applyPgMigrations,
  assignDepartmentVault,
  authenticateCredential,
  authorizeMember,
  claimDueJobs,
  completeJob,
  createOrgRouter,
  createOrganizationPort,
  createSqlitePgDriver,
  decodeCursor,
  encodeCursor,
  enqueueJob,
  enrollOrg,
  issueHumanToken,
  listAgents,
  listProjections,
  listVaults,
  provisionCredential,
  registerAgent,
  registerVault,
  relayOutboxBatch,
  rotateCredential,
  transitionAgentStatus,
  updateAgentMetadata,
  updateMemberStatus,
  updateVaultVersionCas,
  validatePgMigrations,
} from '../../src/base/index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const BASE_SRC_DIR = fileURLToPath(new URL('../../src/base', import.meta.url));
const DB_DIR = fileURLToPath(new URL('..', import.meta.url));

const NET_A = '11'.repeat(32);
const NET_B = '22'.repeat(32);
const ACC_1 = 'aa'.repeat(28);
const ACC_2 = 'bb'.repeat(28);
const ACC_CHILD = 'cc'.repeat(28);
const ACC_OTHER = 'dd'.repeat(28);
const KEY_1 = '12'.repeat(28);
const KEY_2 = '34'.repeat(28);
const HASH_1 = 'ab'.repeat(32);
const HASH_2 = 'cd'.repeat(32);
const HASH_3 = 'ef'.repeat(32);
const BLOCK_1 = '10'.repeat(32);
const BLOCK_2 = '20'.repeat(32);
const TX_1 = '30'.repeat(32);

const PEPPER = Buffer.from('51'.repeat(32), 'hex');
const CURSOR_KEY = Buffer.from('62'.repeat(32), 'hex');
const SESSION_KEY = Buffer.from('73'.repeat(32), 'hex');

function makeClock(initial = 1_700_000_000_000n) {
  let now = initial;
  const fn = () => now;
  fn.advance = (delta) => {
    now += delta;
  };
  return fn;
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
        asset: { policy: '', name: '' },
        single: '5000000',
        total: '25000000',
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

function makeOp(id, status = 'confirmed', tx = TX_1) {
  return {
    id,
    status,
    tx,
    delivery: 'none',
    receiptId: null,
  };
}

test('C-V2-09: strict TypeScript compilation of off-chain/org/src/base passes with zero errors', () => {
  const tsFiles = readdirSync(BASE_SRC_DIR)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => join(BASE_SRC_DIR, name));
  assert(tsFiles.length >= 10, 'Expected all base TS modules');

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
      '--moduleResolution',
      'nodenext',
      '--allowImportingTsExtensions',
      '--skipLibCheck',
      '--types',
      'node',
      ...tsFiles,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );
});

test('C-V2-09: ordered PostgreSQL migrations validate schema, constraints, indexes, FKs, and forced RLS', async () => {
  const report = validatePgMigrations(DB_DIR);
  assert.equal(report.migrations.length, 3);
  assert.deepEqual(
    report.migrations.map((m) => m.name),
    ['001_init.sql', '002_rls.sql', '003_guards.sql'],
  );
  assert.equal(report.serviceRole, 'warppact_service');
  assert(report.rlsTables.includes('org'));
  assert(report.rlsTables.includes('journal'));
  assert(report.rlsTables.includes('job'));
  assert(report.triggers.includes('agent_status_transition_trg'));
  assert(report.triggers.includes('job_replay_guard_trg'));

  // Mock PG transactional migration runner applies in order and detects tampered migrations.
  const executed = [];
  const appliedRows = [];
  const mockPg = {
    async exec(sql, params = []) {
      executed.push(sql);
      if (sql.startsWith('SELECT version, name, sha256 FROM schema_migrations')) {
        return [...appliedRows];
      }
      if (sql.startsWith('INSERT INTO schema_migrations')) {
        appliedRows.push({
          version: params[0],
          name: params[1],
          sha256: params[2],
        });
      }
      return [];
    },
  };
  const ran = await applyPgMigrations(mockPg, DB_DIR);
  assert.equal(ran.length, 3);
  assert.equal(executed[0], 'BEGIN');
  assert.equal(executed[executed.length - 1], 'COMMIT');

  // Re-run detects tampered sha256 and rolls back.
  appliedRows[0].sha256 = '00'.repeat(32);
  await assert.rejects(
    () => applyPgMigrations(mockPg, DB_DIR),
    (err) => err instanceof OrgError && err.code === 'CONFLICT',
  );
  assert.equal(executed[executed.length - 1], 'ROLLBACK');
});

test('C-V2-09: SQL constraints, FKs, unique canonical journal, and version CAS are enforced', async () => {
  const clock = makeClock();
  const db = createSqlitePgDriver({ migrationsDir: DB_DIR, clock: () => Number(clock()) });
  try {
    const ownerId = randomUUID();
    const { org } = await enrollOrg(db, { name: 'Alpha Treasury', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };

    await registerVault(db, tenant, ownerId, {
      account: ACC_1,
      type: 'treasury',
      manifest: { label: 'Main Treasury' },
    });
    await registerVault(db, tenant, ownerId, {
      account: ACC_CHILD,
      type: 'child',
      manifest: { label: 'Child Ops' },
    });

    // Duplicate (network, account) rejected even across a second org.
    const { org: org2 } = await enrollOrg(db, { name: 'Beta Org', network: NET_A }, ownerId);
    await assert.rejects(
      () =>
        registerVault(db, { org: org2, network: NET_A }, ownerId, {
          account: ACC_1,
          type: 'dedicated',
          manifest: { label: 'Steal Vault' },
        }),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Invalid CHECK constraints: negative quantity and bad asset (empty policy with non-empty name).
    await assert.rejects(
      () =>
        db.withTenantTx(tenant, (tx) =>
          tx.execute(
            `INSERT INTO allocation (org_id, network, account, tx, output_index, child, asset, q)
             VALUES ($1, $2, $3, $4, 0, $5, $6, 0)`,
            [org, NET_A, ACC_1, TX_1, ACC_CHILD, '{"name":"","policy":""}'],
          ),
        ),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );

    await assert.rejects(
      () =>
        db.withTenantTx(tenant, (tx) =>
          tx.execute(
            `INSERT INTO allocation (org_id, network, account, tx, output_index, child, asset, q)
             VALUES ($1, $2, $3, $4, 0, $5, $6, 100)`,
            [org, NET_A, ACC_1, TX_1, ACC_CHILD, '{"name":"5553444d","policy":""}'],
          ),
        ),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );

    // FK child to vault rejects unknown child account.
    await assert.rejects(
      () =>
        db.withTenantTx(tenant, (tx) =>
          tx.execute(
            `INSERT INTO allocation (org_id, network, account, tx, output_index, child, asset, q)
             VALUES ($1, $2, $3, $4, 0, $5, $6, 100)`,
            [org, NET_A, ACC_1, TX_1, ACC_OTHER, '{"name":"","policy":""}'],
          ),
        ),
      (err) => err instanceof OrgError && err.code === 'ABSENT',
    );

    // Journal canonical unique key excluding block + orphan rollback.
    await db.withAdminTx(async (tx) => {
      await tx.execute(
        'INSERT INTO block_map (network, block, slot, parent, canonical) VALUES ($1, $2, 100, $3, TRUE)',
        [NET_A, BLOCK_1, HASH_1],
      );
      await tx.execute(
        'INSERT INTO block_map (network, block, slot, parent, canonical) VALUES ($1, $2, 101, $3, TRUE)',
        [NET_A, BLOCK_2, HASH_1],
      );
    });

    await db.withTenantTx(tenant, async (tx) => {
      await tx.execute(
        `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
         VALUES ($1, $2, $3, $4, 0, '{"name":"","policy":""}', 'principal', $5, 2000000, 'debit', 'pay', TRUE)`,
        [org, NET_A, ACC_1, TX_1, BLOCK_1],
      );
    });

    // Second canonical leg with same (V, tx, index, asset, leg) in BLOCK_2 fails unique canonical constraint.
    await assert.rejects(
      () =>
        db.withTenantTx(tenant, (tx) =>
          tx.execute(
            `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
             VALUES ($1, $2, $3, $4, 0, '{"name":"","policy":""}', 'principal', $5, 2000000, 'debit', 'pay', TRUE)`,
            [org, NET_A, ACC_1, TX_1, BLOCK_2],
          ),
        ),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Mark BLOCK_1 leg as orphan (canonical = FALSE), then BLOCK_2 canonical succeeds!
    await db.withTenantTx(tenant, async (tx) => {
      await tx.execute(
        `UPDATE journal SET canonical = FALSE
         WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4 AND block = $5`,
        [org, NET_A, ACC_1, TX_1, BLOCK_1],
      );
      await tx.execute(
        `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
         VALUES ($1, $2, $3, $4, 0, '{"name":"","policy":""}', 'principal', $5, 2000000, 'debit', 'pay', TRUE)`,
        [org, NET_A, ACC_1, TX_1, BLOCK_2],
      );
      const slotRows = await tx.query(
        'SELECT block, slot, canonical FROM journal_with_slot WHERE org_id = $1 AND network = $2 ORDER BY slot ASC',
        [org, NET_A],
      );
      assert.equal(slotRows.length, 2);
      assert.equal(slotRows[0].canonical, 0);
      assert.equal(slotRows[1].canonical, 1);
    });

    // Journal delete and amount mutation are blocked by immutability guards.
    await assert.rejects(
      () =>
        db.withTenantTx(tenant, (tx) =>
          tx.execute('DELETE FROM journal WHERE org_id = $1 AND network = $2', [org, NET_A]),
        ),
      (err) => err instanceof OrgError && err.code === 'UNKNOWN',
    );

    // Vault exact version CAS: succeeds 0 -> 1, fails stale 0 -> 2.
    const casOk = await updateVaultVersionCas(db, tenant, ownerId, ACC_1, '0', '1', { label: 'Main v1' });
    assert.equal(casOk.version, '1');
    await assert.rejects(
      () => updateVaultVersionCas(db, tenant, ownerId, ACC_1, '0', '2'),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
  } finally {
    await db.close();
  }
});

test('C-BIZ-01: RLS runtime tenant isolation blocks cross-org and cross-network reads and writes', async () => {
  const clock = makeClock();
  const db = createSqlitePgDriver({ migrationsDir: DB_DIR, clock: () => Number(clock()) });
  try {
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const { org: orgA } = await enrollOrg(db, { name: 'Tenant A', network: NET_A }, ownerA);
    const { org: orgB } = await enrollOrg(db, { name: 'Tenant B', network: NET_A }, ownerB);
    const { org: orgAOtherNet } = await enrollOrg(db, { name: 'Tenant A NetB', network: NET_B }, ownerA);

    await registerVault(db, { org: orgA, network: NET_A }, ownerA, {
      account: ACC_1,
      type: 'dedicated',
      manifest: { label: 'A Vault' },
    });
    await registerVault(db, { org: orgB, network: NET_A }, ownerB, {
      account: ACC_2,
      type: 'dedicated',
      manifest: { label: 'B Vault' },
    });
    await registerVault(db, { org: orgAOtherNet, network: NET_B }, ownerA, {
      account: ACC_1,
      type: 'dedicated',
      manifest: { label: 'A NetB Vault' },
    });

    // Unscoped read returns 0 rows; unscoped write fails with SCOPE (RLS_TENANT_VIOLATION).
    const unscopedRows = await db.query('SELECT * FROM vault');
    assert.equal(unscopedRows.length, 0);
    await assert.rejects(
      () =>
        db.execute(
          `INSERT INTO vault (org_id, network, account, vault_type, manifest, version)
           VALUES ($1, $2, $3, 'dedicated', '{}', 0)`,
          [orgA, NET_A, ACC_OTHER],
        ),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Tenant B session sees only Tenant B vault, never Tenant A.
    await db.withTenantTx({ org: orgB, network: NET_A }, async (tx) => {
      const visible = await tx.query('SELECT org_id, account FROM vault');
      assert.equal(visible.length, 1);
      assert.equal(visible[0].org_id, orgB);
      assert.equal(visible[0].account, ACC_2);

      // Cross-tenant write attempt inside Tenant B session is rejected by RLS trigger.
      await assert.rejects(
        () =>
          tx.execute(
            `INSERT INTO vault (org_id, network, account, vault_type, manifest, version)
             VALUES ($1, $2, $3, 'dedicated', '{}', 0)`,
            [orgA, NET_A, ACC_OTHER],
          ),
        (err) => err instanceof OrgError && err.code === 'SCOPE',
      );
      await assert.rejects(
        () =>
          tx.execute('UPDATE vault SET version = 9 WHERE org_id = $1 AND network = $2', [orgA, NET_A]),
        (err) => err instanceof OrgError && err.code === 'SCOPE',
      );
    });

    // Same org UUID on NET_A vs NET_B cannot see each other.
    await db.withTenantTx({ org: orgA, network: NET_A }, async (tx) => {
      const rows = await tx.query('SELECT network FROM vault');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].network, NET_A);
    });
  } finally {
    await db.close();
  }
});

test('C-V2-09 & C-BIZ-01: POST /v2/orgs enrollment and 7-role RBAC matrix enforce positive and 403 SCOPE denial', async () => {
  const clock = makeClock();
  const db = createSqlitePgDriver({ migrationsDir: DB_DIR, clock: () => Number(clock()) });
  try {
    const router = createOrgRouter({
      db,
      credentialPepper: PEPPER,
      cursorKey: CURSOR_KEY,
      sessionKey: SESSION_KEY,
      clock,
    });

    const ownerId = randomUUID();
    const treasuryAdminId = randomUUID();
    const financeId = randomUUID();
    const deptMgrId = randomUUID();
    const developerId = randomUUID();
    const operatorId = randomUUID();
    const auditorId = randomUUID();
    const outsiderId = randomUUID();

    const expStr = String(clock() + 3_600_000n);
    const authHeader = (uid) => ({ authorization: `Bearer ${issueHumanToken(SESSION_KEY, uid, expStr)}` });

    // Unauthenticated enrollment fails 401 AUTH.
    const unauthRes = await router.handle({
      method: 'POST',
      path: '/v2/orgs',
      body: { name: 'Acme Corp', network: NET_A },
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.body.code, 'AUTH');

    // Unknown field in enrollment fails 400 INVALID.
    const badBodyRes = await router.handle({
      method: 'POST',
      path: '/v2/orgs',
      headers: authHeader(ownerId),
      body: { name: 'Acme Corp', network: NET_A, extra: true },
    });
    assert.equal(badBodyRes.status, 400);
    assert.equal(badBodyRes.body.code, 'INVALID');

    // Authenticated enrollment succeeds 201 and returns org UUID.
    const enrollRes = await router.handle({
      method: 'POST',
      path: '/v2/orgs',
      headers: authHeader(ownerId),
      body: { name: 'Acme Corp', network: NET_A },
    });
    assert.equal(enrollRes.status, 201);
    const orgId = enrollRes.body.org;
    assert.match(orgId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    const tenant = { org: orgId, network: NET_A };
    const base = `/v2/${NET_A}/orgs/${orgId}`;

    // Owner enrolls all 6 non-owner roles and sets up two vaults, assigning ACC_1 only to deptMgrId.
    await addMember(db, tenant, ownerId, { userId: treasuryAdminId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerId, { userId: financeId, role: 'finance' });
    await addMember(db, tenant, ownerId, { userId: deptMgrId, role: 'department_manager' });
    await addMember(db, tenant, ownerId, { userId: developerId, role: 'developer' });
    await addMember(db, tenant, ownerId, { userId: operatorId, role: 'operator' });
    await addMember(db, tenant, ownerId, { userId: auditorId, role: 'auditor' });

    await registerVault(db, tenant, ownerId, { account: ACC_1, type: 'treasury', manifest: { name: 'Dept 1' } });
    await registerVault(db, tenant, ownerId, { account: ACC_2, type: 'shared', manifest: { name: 'Dept 2' } });
    await assignDepartmentVault(db, tenant, ownerId, deptMgrId, ACC_1);

    // treasury_admin proposes (201), cannot vote (403 SCOPE).
    const propRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/proposals`,
      headers: authHeader(treasuryAdminId),
      body: { digest: HASH_1, action: { name: 'Close' }, expiry: expStr },
    });
    assert.equal(propRes.status, 201);

    const taVoteRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/proposals/${HASH_1}/votes`,
      headers: authHeader(treasuryAdminId),
      body: { key: KEY_1, witness: { bodyHash: HASH_1, witnessSetHex: 'aabbcc' } },
    });
    assert.equal(taVoteRes.status, 403);
    assert.equal(taVoteRes.body.code, 'SCOPE');

    // finance votes (201) and exports (200), cannot propose (403 SCOPE).
    const finVoteRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/proposals/${HASH_1}/votes`,
      headers: authHeader(financeId),
      body: { key: KEY_1, witness: { bodyHash: HASH_1, witnessSetHex: 'aabbcc' } },
    });
    assert.equal(finVoteRes.status, 201);

    const finExportRes = await router.handle({
      method: 'GET',
      path: `${base}/reports/journal`,
      headers: authHeader(financeId),
    });
    assert.equal(finExportRes.status, 200);

    const finPropRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/proposals`,
      headers: authHeader(financeId),
      body: { digest: HASH_2, action: { name: 'Close' }, expiry: expStr },
    });
    assert.equal(finPropRes.status, 403);
    assert.equal(finPropRes.body.code, 'SCOPE');

    // department_manager can create expense on assigned ACC_1 (201), denied on unassigned ACC_2 (403 SCOPE).
    const deptOkRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/expenses`,
      headers: authHeader(deptMgrId),
      body: { op: randomUUID(), category: 'cloud' },
    });
    assert.equal(deptOkRes.status, 201);

    const deptDenyRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_2}/expenses`,
      headers: authHeader(deptMgrId),
      body: { op: randomUUID(), category: 'cloud' },
    });
    assert.equal(deptDenyRes.status, 403);
    assert.equal(deptDenyRes.body.code, 'SCOPE');

    // developer registers/provisions/activates agent, cannot suspend (403 SCOPE) or export (403 SCOPE).
    const principalId = randomUUID();
    const devRegRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/agents`,
      headers: authHeader(developerId),
      body: {
        principal: principalId,
        grant: makeGrant(clock()),
        expiry: expStr,
        keyHash: HASH_1,
      },
    });
    assert.equal(devRegRes.status, 201);

    const devProvRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/agents/${principalId}/provision`,
      headers: authHeader(developerId),
      body: { expiry: expStr },
    });
    assert.equal(devProvRes.status, 200);

    const devActRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/agents/${principalId}/status`,
      headers: authHeader(developerId),
      body: { status: 'active' },
    });
    assert.equal(devActRes.status, 200);

    const devSuspRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/agents/${principalId}/status`,
      headers: authHeader(developerId),
      body: { status: 'suspended' },
    });
    assert.equal(devSuspRes.status, 403);
    assert.equal(devSuspRes.body.code, 'SCOPE');

    // operator reads health (200) and suspends agent (200), cannot rotate credentials (403 SCOPE).
    const opHealthRes = await router.handle({
      method: 'GET',
      path: `${base}/health`,
      headers: authHeader(operatorId),
    });
    assert.equal(opHealthRes.status, 200);

    const opSuspRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/agents/${principalId}/status`,
      headers: authHeader(operatorId),
      body: { status: 'suspended' },
    });
    assert.equal(opSuspRes.status, 200);

    const opRotRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults/${ACC_1}/agents/${principalId}/rotate`,
      headers: authHeader(operatorId),
      body: { expiry: expStr },
    });
    assert.equal(opRotRes.status, 403);
    assert.equal(opRotRes.body.code, 'SCOPE');

    // auditor reads & exports (200), denied all writes (403 SCOPE).
    const audExportRes = await router.handle({
      method: 'GET',
      path: `${base}/reports/journal`,
      headers: authHeader(auditorId),
    });
    assert.equal(audExportRes.status, 200);

    const audWriteRes = await router.handle({
      method: 'POST',
      path: `${base}/vaults`,
      headers: authHeader(auditorId),
      body: { account: ACC_OTHER, type: 'dedicated', manifest: {} },
    });
    assert.equal(audWriteRes.status, 403);
    assert.equal(audWriteRes.body.code, 'SCOPE');

    // Outsider / foreign org owner denied (403 SCOPE).
    const outsiderRes = await router.handle({
      method: 'GET',
      path: `${base}/vaults`,
      headers: authHeader(outsiderId),
    });
    assert.equal(outsiderRes.status, 403);
    assert.equal(outsiderRes.body.code, 'SCOPE');

    // Suspended member loses access immediately.
    await updateMemberStatus(db, tenant, ownerId, auditorId, 'suspended');
    const suspendedAudRes = await router.handle({
      method: 'GET',
      path: `${base}/reports/journal`,
      headers: authHeader(auditorId),
    });
    assert.equal(suspendedAudRes.status, 403);
    assert.equal(suspendedAudRes.body.code, 'SCOPE');
  } finally {
    await db.close();
  }
});

test('C-V2-09: credential lifecycle state machine and atomic credential rotation', async () => {
  const clock = makeClock();
  const db = createSqlitePgDriver({ migrationsDir: DB_DIR, clock: () => Number(clock()) });
  try {
    const ownerId = randomUUID();
    const devId = randomUUID();
    const opId = randomUUID();
    const { org } = await enrollOrg(db, { name: 'Lifecycle Org', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };
    await addMember(db, tenant, ownerId, { userId: devId, role: 'developer' });
    await addMember(db, tenant, ownerId, { userId: opId, role: 'operator' });
    await registerVault(db, tenant, ownerId, { account: ACC_1, type: 'dedicated', manifest: {} });

    const principal = randomUUID();
    const exp = String(clock() + 3_600_000n);
    const reg = await registerAgent(
      db,
      tenant,
      devId,
      ACC_1,
      { principal, grant: makeGrant(clock()), expiry: exp, keyHash: HASH_1 },
      clock,
    );
    assert.equal(reg.status, 'registered');

    // Cannot skip provisioned -> active.
    await assert.rejects(
      () => transitionAgentStatus(db, tenant, devId, ACC_1, principal, 'active', clock),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    const prov = await provisionCredential(
      db,
      tenant,
      devId,
      ACC_1,
      principal,
      { expiry: exp },
      PEPPER,
      { clock },
    );
    assert.equal(prov.status, 'provisioned');

    // Provisioned agent cannot authenticate into active execution yet (403 SCOPE).
    await assert.rejects(
      () => authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${prov.token}`, PEPPER, clock),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Activate: provisioned -> active.
    const act = await transitionAgentStatus(db, tenant, devId, ACC_1, principal, 'active', clock);
    assert.equal(act.status, 'active');

    const auth1 = await authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${prov.token}`, PEPPER, clock);
    assert.equal(auth1.credentialId, prov.credentialId);

    // Atomic rotation expires token1 and issues token2.
    const rot = await rotateCredential(
      db,
      tenant,
      devId,
      ACC_1,
      principal,
      { expiry: String(clock() + 7_200_000n), oldCredentialId: prov.credentialId, newKeyHash: HASH_2 },
      PEPPER,
      { clock },
    );
    assert.deepEqual(rot.previousCredentialIds, [prov.credentialId]);
    assert.notEqual(rot.credentialId, prov.credentialId);

    // Old credential immediately fails 401 AUTH; new credential succeeds.
    await assert.rejects(
      () => authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${prov.token}`, PEPPER, clock),
      (err) => err instanceof OrgError && err.code === 'AUTH',
    );
    const auth2 = await authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${rot.token}`, PEPPER, clock);
    assert.equal(auth2.credentialId, rot.credentialId);

    // Failed rotation (wrong oldCredentialId) rolls back and keeps token2 active.
    await assert.rejects(
      () =>
        rotateCredential(
          db,
          tenant,
          devId,
          ACC_1,
          principal,
          { expiry: String(clock() + 7_200_000n), oldCredentialId: randomUUID() },
          PEPPER,
          { clock },
        ),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
    const stillValid = await authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${rot.token}`, PEPPER, clock);
    assert.equal(stillValid.credentialId, rot.credentialId);

    // Suspend <-> active roundtrip.
    const susp = await transitionAgentStatus(db, tenant, opId, ACC_1, principal, 'suspended', clock);
    assert.equal(susp.status, 'suspended');
    await assert.rejects(
      () => authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${rot.token}`, PEPPER, clock),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
    const resumed = await transitionAgentStatus(db, tenant, opId, ACC_1, principal, 'active', clock);
    assert.equal(resumed.status, 'active');

    // Revoke -> retired terminal state; credentials revoked atomically; metadata update blocked.
    const rev = await transitionAgentStatus(db, tenant, opId, ACC_1, principal, 'revoked', clock);
    assert.equal(rev.status, 'revoked');
    await assert.rejects(
      () => authenticateCredential(db, tenant, ACC_1, principal, `Bearer ${rot.token}`, PEPPER, clock),
      (err) => err instanceof OrgError && err.code === 'AUTH',
    );
    await assert.rejects(
      () => transitionAgentStatus(db, tenant, ownerId, ACC_1, principal, 'active', clock),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
    await assert.rejects(
      () => updateAgentMetadata(db, tenant, devId, ACC_1, principal, { keyHash: HASH_3 }, clock),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    const retired = await transitionAgentStatus(db, tenant, ownerId, ACC_1, principal, 'retired', clock);
    assert.equal(retired.status, 'retired');
    await assert.rejects(
      () => transitionAgentStatus(db, tenant, ownerId, ACC_1, principal, 'revoked', clock),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
  } finally {
    await db.close();
  }
});

test('C-V2-09 & C-BIZ-01: Organization port authorize/project, inbox deduplication, gap replay, and job replay denial', async () => {
  const clock = makeClock();
  const db = createSqlitePgDriver({ migrationsDir: DB_DIR, clock: () => Number(clock()) });
  try {
    const ownerId = randomUUID();
    const opUserId = randomUUID();
    const { org } = await enrollOrg(db, { name: 'Relay Org', network: NET_A }, ownerId);
    const { org: foreignOrg } = await enrollOrg(db, { name: 'Foreign Org', network: NET_A }, ownerId);
    const tenant = { org, network: NET_A };
    await addMember(db, tenant, ownerId, { userId: opUserId, role: 'operator' });
    await registerVault(db, tenant, ownerId, { account: ACC_1, type: 'treasury', manifest: {} });

    const principal = randomUUID();
    const exp = String(clock() + 3_600_000n);
    await registerAgent(
      db,
      tenant,
      ownerId,
      ACC_1,
      {
        principal,
        grant: makeGrant(clock()),
        expiry: exp,
        keyHash: HASH_1,
        verbs: ['select', 'balance', 'pay'],
      },
      clock,
    );
    await provisionCredential(db, tenant, ownerId, ACC_1, principal, { expiry: exp }, PEPPER, { clock });
    await transitionAgentStatus(db, tenant, ownerId, ACC_1, principal, 'active', clock);

    const orgPort = createOrganizationPort(db, { clock });
    const agentScope = { network: NET_A, org, account: ACC_1, principal };

    // Authorize permitted verbs (direct and wallet.*).
    const g1 = await orgPort.authorize(agentScope, 'pay');
    assert.equal(g1.id, HASH_1);
    const g2 = await orgPort.authorize(agentScope, 'wallet.balance');
    assert.equal(g2.key, KEY_1);

    // Deny ungranted verb, owner-only verb, and foreign tenant scope.
    await assert.rejects(
      () => orgPort.authorize(agentScope, 'preview'),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
    await assert.rejects(
      () => orgPort.authorize(agentScope, 'withdraw'),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
    await assert.rejects(
      () => orgPort.authorize({ network: NET_A, org: foreignOrg, account: ACC_1, principal }, 'pay'),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Projection inbox relay: strict next version ordering and event deduplication.
    const op1Id = randomUUID();
    const op2Id = randomUUID();
    const ev1 = randomUUID();
    const ev2 = randomUUID();
    const ev3 = randomUUID();
    const ev4 = randomUUID();

    // Gap at start ('2' before '1') rejected without committing inbox.
    await assert.rejects(
      () => orgPort.project(agentScope, ev1, '2', makeOp(op1Id, 'requested', null)),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Sequential projection 1, 2 works; duplicate ev1 returns '1' idempotently.
    assert.equal(await orgPort.project(agentScope, ev1, '1', makeOp(op1Id, 'requested', null)), '1');
    assert.equal(await orgPort.project(agentScope, ev1, '1', makeOp(op1Id, 'requested', null)), '1');

    // Duplicate event id with tampered payload throws CONFLICT.
    await assert.rejects(
      () => orgPort.project(agentScope, ev1, '1', makeOp(op1Id, 'confirmed', TX_1)),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Gap at version 3 (skipping 2) rejected, then batch replay 2..3 succeeds.
    await assert.rejects(
      () => orgPort.project(agentScope, ev3, '3', makeOp(op1Id, 'confirmed', TX_1)),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
    const acked = await relayOutboxBatch(orgPort, [
      { scope: agentScope, event: ev2, version: '2', op: makeOp(op2Id, 'pending', TX_1) },
      { scope: agentScope, event: ev3, version: '3', op: makeOp(op1Id, 'confirmed', TX_1) },
    ]);
    assert.deepEqual(
      acked.map((a) => a.acknowledgedVersion),
      ['2', '3'],
    );

    // Stale version '2' with a fresh event id rejected.
    await assert.rejects(
      () => orgPort.project(agentScope, ev4, '2', makeOp(op2Id, 'confirmed', TX_1)),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Job queue replay denial (C-BIZ-01).
    const jobId = randomUUID();
    const job = await enqueueJob(db, tenant, opUserId, {
      id: jobId,
      type: 'reconcile_projection',
      payload: { account: ACC_1 },
      due: String(clock()),
    });
    assert.equal(job.status, 'pending');

    // Duplicate enqueue with altered payload rejected.
    await assert.rejects(
      () =>
        enqueueJob(db, tenant, opUserId, {
          id: jobId,
          type: 'reconcile_projection',
          payload: { account: ACC_2 },
          due: String(clock()),
        }),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    const claimed = await claimDueJobs(db, tenant, opUserId, String(clock() + 100n), 10);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].attempt, '1');

    // Stale attempt completion rejected.
    await assert.rejects(
      () => completeJob(db, tenant, opUserId, jobId, '2'),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    const completed = await completeJob(db, tenant, opUserId, jobId, '1');
    assert.equal(completed.status, 'completed');

    // Job replay (re-completing or re-enqueuing completed job) rejected with CONFLICT.
    await assert.rejects(
      () => completeJob(db, tenant, opUserId, jobId, '1'),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );
    await assert.rejects(
      () =>
        enqueueJob(db, tenant, opUserId, {
          id: jobId,
          type: 'reconcile_projection',
          payload: { account: ACC_1 },
          due: String(clock()),
        }),
      (err) => err instanceof OrgError && err.code === 'CONFLICT',
    );

    // Expired agent / credential rejected by authorize.
    clock.advance(4_000_000n);
    await assert.rejects(
      () => orgPort.authorize(agentScope, 'pay'),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );
  } finally {
    await db.close();
  }
});

test('C-V2-09: signed opaque cursor pagination orders ascending ids and rejects tampering or scope mismatch', async () => {
  const clock = makeClock();
  const db = createSqlitePgDriver({ migrationsDir: DB_DIR, clock: () => Number(clock()) });
  try {
    const ownerId = randomUUID();
    const { org: orgA } = await enrollOrg(db, { name: 'Paginate A', network: NET_A }, ownerId);
    const { org: orgB } = await enrollOrg(db, { name: 'Paginate B', network: NET_A }, ownerId);
    const tenantA = { org: orgA, network: NET_A };
    const tenantB = { org: orgB, network: NET_A };

    const accounts = ['01', '02', '03', '04', '05'].map((p) => p.repeat(28));
    for (const acc of accounts) {
      await registerVault(db, tenantA, ownerId, { account: acc, type: 'dedicated', manifest: { acc } });
    }

    const p1 = await listVaults(db, tenantA, ownerId, CURSOR_KEY, { limit: '2' });
    assert.deepEqual(
      p1.items.map((x) => x.account),
      accounts.slice(0, 2),
    );
    assert.equal(typeof p1.next, 'string');

    const p2 = await listVaults(db, tenantA, ownerId, CURSOR_KEY, { after: p1.next, limit: '2' });
    assert.deepEqual(
      p2.items.map((x) => x.account),
      accounts.slice(2, 4),
    );
    assert.equal(typeof p2.next, 'string');

    const p3 = await listVaults(db, tenantA, ownerId, CURSOR_KEY, { after: p2.next, limit: '2' });
    assert.deepEqual(
      p3.items.map((x) => x.account),
      accounts.slice(4, 5),
    );
    assert.equal(p3.next, undefined);

    // Tampered cursor rejected with 400 INVALID.
    const tampered = p1.next.slice(0, -1) + (p1.next.endsWith('A') ? 'B' : 'A');
    await assert.rejects(
      () => listVaults(db, tenantA, ownerId, CURSOR_KEY, { after: tampered, limit: '2' }),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );

    // Cursor from Org A replayed against Org B rejected with 403 SCOPE.
    await assert.rejects(
      () => listVaults(db, tenantB, ownerId, CURSOR_KEY, { after: p1.next, limit: '2' }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Cursor from collection 'vaults' replayed on 'agents' rejected with 403 SCOPE.
    assert.throws(
      () =>
        decodeCursor(CURSOR_KEY, encodeCursor(CURSOR_KEY, { collection: 'vaults', org: orgA, network: NET_A }, accounts[0]), {
          collection: 'agents',
          org: orgA,
          network: NET_A,
          account: accounts[0],
        }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // Out-of-bounds limit rejected with 400 INVALID.
    await assert.rejects(
      () => listVaults(db, tenantA, ownerId, CURSOR_KEY, { limit: '101' }),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );
    await assert.rejects(
      () => listAgents(db, tenantA, ownerId, accounts[0], CURSOR_KEY, { limit: '0' }),
      (err) => err instanceof OrgError && err.code === 'INVALID',
    );

    // Projections pagination returns ascending op ids.
    const orgPort = createOrganizationPort(db, { clock, requireProvisionedCredential: false });
    const pUid = randomUUID();
    await registerAgent(db, tenantA, ownerId, accounts[0], {
      principal: pUid,
      grant: makeGrant(clock()),
      expiry: String(clock() + 100_000n),
      keyHash: HASH_1,
    }, clock);
    const ops = [randomUUID(), randomUUID(), randomUUID()].sort();
    for (let i = 0; i < ops.length; i += 1) {
      await orgPort.project(
        { network: NET_A, org: orgA, account: accounts[0], principal: pUid },
        randomUUID(),
        String(i + 1),
        makeOp(ops[i], 'confirmed', TX_1),
      );
    }
    const projPage1 = await listProjections(db, tenantA, ownerId, accounts[0], CURSOR_KEY, { limit: '2' });
    assert.deepEqual(
      projPage1.items.map((x) => x.opId),
      ops.slice(0, 2),
    );
    const projPage2 = await listProjections(db, tenantA, ownerId, accounts[0], CURSOR_KEY, {
      after: projPage1.next,
      limit: '2',
    });
    assert.deepEqual(
      projPage2.items.map((x) => x.opId),
      ops.slice(2, 3),
    );
    assert.equal(projPage2.next, undefined);
  } finally {
    await db.close();
  }
});
