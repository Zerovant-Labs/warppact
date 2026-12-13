import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  HUMAN_PAGES,
  OrgError,
  TENANT_SCOPED_TABLES,
  addMember,
  applyPgMigrations,
  assignDepartmentVault,
  assertPgParameterizedSql,
  createOrgHttpServer,
  createOutboxRelayRunner,
  createSqlitePgDriver,
  decodeCursor,
  issueHumanToken,
  issueInternalToken,
  provisionCredential,
  registerAgent,
  registerVault,
  transitionAgentStatus,
  verifyPgMigrationParity,
} from '../../src/base/index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const BASE_SRC_DIR = fileURLToPath(new URL('../../src/base', import.meta.url));
const DB_DIR = fileURLToPath(new URL('..', import.meta.url));

const NET_A = '11'.repeat(32);
const NET_B = '22'.repeat(32);
const ACC_1 = 'aa'.repeat(28);
const ACC_2 = 'bb'.repeat(28);
const ACC_CHILD = 'cc'.repeat(28);
const KEY_1 = '12'.repeat(28);
const KEY_2 = '34'.repeat(28);
const KEY_3 = '56'.repeat(28);
const KEY_OUTSIDER = '78'.repeat(28);
const HASH_1 = 'ab'.repeat(32);
const HASH_2 = 'cd'.repeat(32);
const HASH_3 = 'ef'.repeat(32);
const ADDR_1 = '00'.repeat(29);
const ADDR_2 = '01'.repeat(29);
const BLOCK_0 = '00'.repeat(32);
const BLOCK_1 = '10'.repeat(32);
const BLOCK_2 = '20'.repeat(32);
const BLOCK_3 = '30'.repeat(32);
const TX_1 = '40'.repeat(32);
const TX_2 = '41'.repeat(32);
const TX_3 = '42'.repeat(32);
const TX_4 = '43'.repeat(32);
const REF_1 = `${'55'.repeat(32)}#0`;

const PEPPER = Buffer.from('51'.repeat(32), 'hex');
const CURSOR_KEY = Buffer.from('62'.repeat(32), 'hex');
const SESSION_KEY = Buffer.from('73'.repeat(32), 'hex');
const INTERNAL_KEY = Buffer.from('84'.repeat(32), 'hex');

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

test('C-V2-09: strict TypeScript compilation covers server.ts and all base modules', () => {
  const tsFiles = readdirSync(BASE_SRC_DIR)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => join(BASE_SRC_DIR, name));
  assert(tsFiles.some((p) => p.endsWith('server.ts')), 'server.ts must exist under off-chain/org/src/base');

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

test('C-V2-09 & C-BIZ-01: PostgreSQL-dialect SQL parity, forced RLS on all 21 tenant tables, and view security invoker', async () => {
  const parity = verifyPgMigrationParity(DB_DIR);
  assert.equal(parity.nonOwnerRoleVerified, true);
  assert.deepEqual(parity.securityInvokerViews, ['journal_with_slot']);
  assert.equal(parity.sqliteTriggerParityCount, 8);
  assert.deepEqual(parity.tenantTablesVerified, [...TENANT_SCOPED_TABLES]);
  assert(parity.tenantTablesVerified.includes('page_metadata'));

  assertPgParameterizedSql('SELECT * FROM vault WHERE org_id = $1 AND network = $2', ['o', 'n']);
  assert.throws(
    () => assertPgParameterizedSql('SELECT * FROM vault WHERE org_id = ?', ['o']),
    (err) => err instanceof OrgError && err.code === 'INVALID',
  );
  assert.throws(
    () => assertPgParameterizedSql('SELECT * FROM vault WHERE org_id = $1 AND network = $3', ['o', 'n']),
    (err) => err instanceof OrgError && err.code === 'INVALID',
  );

  // Verify applyPgMigrations executes PG migrations transactionally with version checks.
  const ops = [];
  const applied = [];
  const mockPg = {
    async exec(sql, params = []) {
      ops.push(sql);
      if (sql.startsWith('SELECT version, name, sha256 FROM schema_migrations')) return [...applied];
      if (sql.startsWith('INSERT INTO schema_migrations')) {
        applied.push({ version: params[0], name: params[1], sha256: params[2] });
      }
      return [];
    },
  };
  const ran = await applyPgMigrations(mockPg, DB_DIR);
  assert.equal(ran.length, 3);
  assert.equal(ops[0], 'BEGIN');
  assert.equal(ops[ops.length - 1], 'COMMIT');

  // Verify SQLite driver matches PG security_invoker on journal_with_slot and WAL FULL mode on disk.
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m08b-parity-'));
  const capturedSql = [];
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'org.sqlite'),
    migrationsDir: DB_DIR,
    onSql: (sql, params) => capturedSql.push({ sql, params }),
  });
  try {
    const mode = db.raw.prepare('PRAGMA journal_mode').get();
    const sync = db.raw.prepare('PRAGMA synchronous').get();
    assert.equal(String(mode.journal_mode).toLowerCase(), 'wal');
    assert.equal(Number(sync.synchronous), 2);

    const ownerId = randomUUID();
    const { org: orgA } = await db.withAdminTx(async (tx) => {
      const id = randomUUID();
      await tx.execute('INSERT INTO org (org_id, network, name) VALUES ($1, $2, $3)', [id, NET_A, 'Parity A']);
      await tx.execute("INSERT INTO member (org_id, network, user_id, role, status) VALUES ($1, $2, $3, 'owner', 'active')", [
        id,
        NET_A,
        ownerId,
      ]);
      await tx.execute("INSERT INTO vault (org_id, network, account, vault_type, manifest, version) VALUES ($1, $2, $3, 'treasury', '{}', 0)", [
        id,
        NET_A,
        ACC_1,
      ]);
      await tx.execute('INSERT INTO block_map (network, block, slot, parent, canonical) VALUES ($1, $2, 10, $3, TRUE)', [
        NET_A,
        BLOCK_1,
        BLOCK_0,
      ]);
      await tx.execute(
        `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
         VALUES ($1, $2, $3, $4, 0, '{"name":"","policy":""}', 'principal', $5, 5000000, 'credit', 'fund', TRUE)`,
        [id, NET_A, ACC_1, TX_1, BLOCK_1],
      );
      return { org: id };
    });

    // Unscoped read of journal_with_slot must return 0 rows (matching PG security_invoker = true).
    const unscopedViewRows = await db.query('SELECT * FROM journal_with_slot');
    assert.equal(unscopedViewRows.length, 0);

    // Tenant B session cannot read Org A rows through journal_with_slot.
    const orgB = randomUUID();
    await db.withTenantTx({ org: orgB, network: NET_A }, async (tx) => {
      const crossViewRows = await tx.query('SELECT * FROM journal_with_slot');
      assert.equal(crossViewRows.length, 0);
    });

    // Tenant A session sees its own row through journal_with_slot.
    await db.withTenantTx({ org: orgA, network: NET_A }, async (tx) => {
      const ownRows = await tx.query('SELECT org_id, slot, q FROM journal_with_slot');
      assert.equal(ownRows.length, 1);
      assert.equal(String(ownRows[0].slot), '10');
    });

    // Guard trigger blocks page_metadata version regression.
    await db.withTenantTx({ org: orgA, network: NET_A }, async (tx) => {
      await tx.execute(
        "INSERT INTO page_metadata (org_id, network, page, id, version, record) VALUES ($1, $2, 'settings', 'tier', 2, '{\"tier\":\"team-29\"}')",
        [orgA, NET_A],
      );
      await assert.rejects(
        () =>
          tx.execute(
            "UPDATE page_metadata SET version = 2 WHERE org_id = $1 AND network = $2 AND page = 'settings' AND id = 'tier'",
            [orgA, NET_A],
          ),
        (err) => err instanceof OrgError && err.code === 'CONFLICT',
      );
    });

    assert(capturedSql.length >= 6);
    for (const q of capturedSql) {
      assertPgParameterizedSql(q.sql, q.params);
    }
  } finally {
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-V2-09 & C-BIZ-01: live HTTP server enforces enrollment, all 11 org pages, RBAC, CAS, pagination, and Scope derivation', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m08b-http-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'org-http.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });
  const httpServer = createOrgHttpServer({
    db,
    credentialPepper: PEPPER,
    cursorKey: CURSOR_KEY,
    sessionKey: SESSION_KEY,
    internalKey: INTERNAL_KEY,
    clock,
    maxBodyBytes: 16_384,
  });
  let srv;
  try {
    srv = await httpServer.listen(0, '127.0.0.1');
    const ownerId = randomUUID();
    const treasuryAdminId = randomUUID();
    const financeId = randomUUID();
    const deptMgrId = randomUUID();
    const developerId = randomUUID();
    const operatorId = randomUUID();
    const auditorId = randomUUID();
    const outsiderId = randomUUID();

    const expStr = String(clock() + 3_600_000n);
    const ownerTok = issueHumanToken(SESSION_KEY, ownerId, expStr);
    const taTok = issueHumanToken(SESSION_KEY, treasuryAdminId, expStr);
    const finTok = issueHumanToken(SESSION_KEY, financeId, expStr);
    const deptTok = issueHumanToken(SESSION_KEY, deptMgrId, expStr);
    const devTok = issueHumanToken(SESSION_KEY, developerId, expStr);
    const opTok = issueHumanToken(SESSION_KEY, operatorId, expStr);
    const audTok = issueHumanToken(SESSION_KEY, auditorId, expStr);
    const outTok = issueHumanToken(SESSION_KEY, outsiderId, expStr);

    // Health check & malformed input rejections.
    const healthz = await httpJson(`${srv.url}/healthz`, 'GET');
    assert.equal(healthz.status, 200);
    assert.equal(healthz.json.ok, true);

    const badJson = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, '{not-json');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.code, 'INVALID');

    const tooBig = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, {
      name: 'x'.repeat(20_000),
      network: NET_A,
    });
    assert.equal(tooBig.status, 400);
    assert.equal(tooBig.json.code, 'INVALID');

    // Unauthenticated & expired token enrollment fail 401 AUTH.
    const unauth = await httpJson(`${srv.url}/v2/orgs`, 'POST', undefined, { name: 'Acme', network: NET_A });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.code, 'AUTH');

    const expiredTok = issueHumanToken(SESSION_KEY, ownerId, String(clock() - 1n));
    const expRes = await httpJson(`${srv.url}/v2/orgs`, 'POST', expiredTok, { name: 'Acme', network: NET_A });
    assert.equal(expRes.status, 401);
    assert.equal(expRes.json.code, 'AUTH');

    // Unknown field on POST /v2/orgs -> 400 INVALID.
    const unkEnroll = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, {
      name: 'Acme',
      network: NET_A,
      owner: outsiderId,
    });
    assert.equal(unkEnroll.status, 400);
    assert.equal(unkEnroll.json.code, 'INVALID');

    // Enroll Org A and Org B via live HTTP.
    const enrollA = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, { name: 'Acme Treasury', network: NET_A });
    assert.equal(enrollA.status, 201);
    const orgA = enrollA.json.org;
    assert.match(orgA, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);

    const enrollB = await httpJson(`${srv.url}/v2/orgs`, 'POST', outTok, { name: 'Foreign Org', network: NET_A });
    assert.equal(enrollB.status, 201);
    const orgB = enrollB.json.org;

    const baseA = `${srv.url}/v2/${NET_A}/orgs/${orgA}`;
    const baseB = `${srv.url}/v2/${NET_A}/orgs/${orgB}`;

    // Populate all 7 roles + two vaults + department assignment.
    await addMember(db, { org: orgA, network: NET_A }, ownerId, { userId: treasuryAdminId, role: 'treasury_admin' });
    await addMember(db, { org: orgA, network: NET_A }, ownerId, { userId: financeId, role: 'finance' });
    await addMember(db, { org: orgA, network: NET_A }, ownerId, { userId: deptMgrId, role: 'department_manager' });
    await addMember(db, { org: orgA, network: NET_A }, ownerId, { userId: developerId, role: 'developer' });
    await addMember(db, { org: orgA, network: NET_A }, ownerId, { userId: operatorId, role: 'operator' });
    await addMember(db, { org: orgA, network: NET_A }, ownerId, { userId: auditorId, role: 'auditor' });
    await registerVault(db, { org: orgA, network: NET_A }, ownerId, {
      account: ACC_1,
      type: 'treasury',
      manifest: { label: 'Main Treasury' },
    });
    await registerVault(db, { org: orgA, network: NET_A }, ownerId, {
      account: ACC_CHILD,
      type: 'child',
      manifest: { label: 'Dept 1 Child' },
    });
    await registerVault(db, { org: orgA, network: NET_A }, ownerId, {
      account: ACC_2,
      type: 'shared',
      manifest: { label: 'Dept 2 Shared' },
    });
    await assignDepartmentVault(db, { org: orgA, network: NET_A }, ownerId, deptMgrId, ACC_1);

    // Seed blocks and journal legs for overview, analytics, and reports.
    await db.withAdminTx(async (tx) => {
      await tx.execute('INSERT INTO block_map (network, block, slot, parent, canonical) VALUES ($1, $2, 100, $3, TRUE)', [
        NET_A,
        BLOCK_1,
        BLOCK_0,
      ]);
    });
    await db.withTenantTx({ org: orgA, network: NET_A }, async (tx) => {
      await tx.execute(
        `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
         VALUES
           ($1, $2, $3, $5, 0, '{"name":"","policy":""}', 'principal', $8, 100000000, 'credit', 'fund', TRUE),
           ($1, $2, $3, $6, 0, '{"name":"","policy":""}', 'internal_out', $8, 10000000, 'debit', 'internal', TRUE),
           ($1, $2, $4, $6, 0, '{"name":"","policy":""}', 'internal_in', $8, 10000000, 'credit', 'internal', TRUE),
           ($1, $2, $3, $7, 0, '{"name":"","policy":""}', 'payroll_lock', $8, 20000000, 'credit', 'payroll', TRUE)`,
        [orgA, NET_A, ACC_1, ACC_CHILD, TX_1, TX_2, TX_3, BLOCK_1],
      );
      await tx.execute(
        `INSERT INTO allocation (org_id, network, account, tx, output_index, child, asset, q)
         VALUES ($1, $2, $3, $4, 0, $5, '{"name":"","policy":""}', 10000000)`,
        [orgA, NET_A, ACC_1, TX_2, ACC_CHILD],
      );
      await tx.execute(
        `INSERT INTO expense (org_id, network, account, id, op_id, category, status)
         VALUES ($1, $2, $3, $4, $5, 'compute', 'disputed')`,
        [orgA, NET_A, ACC_1, randomUUID(), randomUUID()],
      );
      await tx.execute(
        `INSERT INTO expense (org_id, network, account, id, op_id, category, status)
         VALUES ($1, $2, $3, $4, $5, 'storage', 'approved')`,
        [orgA, NET_A, ACC_2, randomUUID(), randomUUID()],
      );
    });

    // Verify all 11 organization pages support GET/POST with CAS, unknown-field rejection, and RBAC matrix.
    for (const page of HUMAN_PAGES) {
      const getOk = await httpJson(`${baseA}/${page}`, 'GET', ownerTok);
      assert.equal(getOk.status, 200, `Expected 200 on GET /${page}`);
      assert(Array.isArray(getOk.json.items), `Expected items array on GET /${page}`);

      // Auditor must be denied writes on every single page (403 SCOPE).
      const audPost = await httpJson(`${baseA}/${page}`, 'POST', audTok, {
        id: page === 'merchants' ? HASH_1 : `meta-${page}`,
        version: '0',
        record: page === 'merchants' ? { address: ADDR_1, label: 'Aud Merch' } : { label: 'auditor' },
      });
      assert.equal(audPost.status, 403, `Auditor write must fail 403 on POST /${page}`);
      assert.equal(audPost.json.code, 'SCOPE');

      // Unknown field on POST /{page} -> 400 INVALID.
      const badPost = await httpJson(`${baseA}/${page}`, 'POST', ownerTok, {
        id: `bad-${page}`,
        version: '0',
        record: { label: 'x' },
        extraField: true,
      });
      assert.equal(badPost.status, 400);
      assert.equal(badPost.json.code, 'INVALID');

      // Numeric literal inside record -> 400 INVALID.
      const numPost = await httpJson(`${baseA}/${page}`, 'POST', ownerTok, {
        id: page === 'merchants' ? HASH_1 : `num-${page}`,
        version: '0',
        record: page === 'merchants' ? { address: ADDR_1, label: 'M', max: 5 } : { count: 5 },
      });
      assert.equal(numPost.status, 400);
      assert.equal(numPost.json.code, 'INVALID');

      // Secret key inside record -> 400 INVALID.
      const secPost = await httpJson(`${baseA}/${page}`, 'POST', ownerTok, {
        id: page === 'merchants' ? HASH_1 : `sec-${page}`,
        version: '0',
        record: page === 'merchants' ? { address: ADDR_1, label: 'M', privateKey: 'skey123' } : { mnemonic: 'word' },
      });
      assert.equal(secPost.status, 400);
      assert.equal(secPost.json.code, 'INVALID');

      // Owner create version '0' -> '1', update '1' -> '2', stale '1' -> 409 CONFLICT.
      const recId = page === 'merchants' ? HASH_2 : `item-${page}`;
      const recBody1 = page === 'merchants' ? { address: ADDR_1, label: 'Merchant One' } : { label: `${page}-v1`, seq: '1' };
      const recBody2 = page === 'merchants' ? { address: ADDR_2, label: 'Merchant Two' } : { label: `${page}-v2`, seq: '2' };

      const createRes = await httpJson(`${baseA}/${page}`, 'POST', ownerTok, {
        id: recId,
        version: '0',
        record: recBody1,
      });
      assert.equal(createRes.status, 201, `Create failed on POST /${page}: ${createRes.text}`);
      assert.equal(createRes.json.version, '1');

      const updateRes = await httpJson(`${baseA}/${page}`, 'POST', ownerTok, {
        id: recId,
        version: '1',
        record: recBody2,
      });
      assert.equal(updateRes.status, 200);
      assert.equal(updateRes.json.version, '2');

      const staleRes = await httpJson(`${baseA}/${page}`, 'POST', ownerTok, {
        id: recId,
        version: '1',
        record: recBody1,
      });
      assert.equal(staleRes.status, 409);
      assert.equal(staleRes.json.code, 'CONFLICT');
    }

    // Verify specific page projections and RBAC boundary rules:
    // 1. treasury scopes department_manager strictly to assigned ACC_1 (never ACC_2).
    const deptTreasury = await httpJson(`${baseA}/treasury`, 'GET', deptTok);
    assert.equal(deptTreasury.status, 200);
    for (const item of deptTreasury.json.items) {
      if (item.account) assert.equal(item.account, ACC_1);
    }
    const deptUnassigned = await httpJson(`${baseA}/treasury?account=${ACC_2}`, 'GET', deptTok);
    assert.equal(deptUnassigned.status, 403);
    assert.equal(deptUnassigned.json.code, 'SCOPE');

    // department_manager can write treasury metadata only for assigned ACC_1, denied on ACC_2.
    const deptMetaOk = await httpJson(`${baseA}/treasury`, 'POST', deptTok, {
      id: 'dept1-budget',
      version: '0',
      record: { account: ACC_1, label: 'Dept 1 Ops' },
    });
    assert.equal(deptMetaOk.status, 201);
    const deptMetaDeny = await httpJson(`${baseA}/treasury`, 'POST', deptTok, {
      id: 'dept2-budget',
      version: '0',
      record: { account: ACC_2, label: 'Dept 2 Ops' },
    });
    assert.equal(deptMetaDeny.status, 403);

    // operator can write security metadata (201), developer denied (403); developer can write agents metadata (201), operator denied (403); treasury_admin denied settings write (403).
    const opSecOk = await httpJson(`${baseA}/security`, 'POST', opTok, {
      id: 'alert-rule-1',
      version: '0',
      record: { mode: 'strict' },
    });
    assert.equal(opSecOk.status, 201);
    const devSecDeny = await httpJson(`${baseA}/security`, 'POST', devTok, {
      id: 'alert-rule-2',
      version: '0',
      record: { mode: 'strict' },
    });
    assert.equal(devSecDeny.status, 403);
    const devAgentMetaOk = await httpJson(`${baseA}/agents`, 'POST', devTok, {
      id: 'agent-note-1',
      version: '0',
      record: { note: 'mcp stdio runner' },
    });
    assert.equal(devAgentMetaOk.status, 201);
    const opAgentMetaDeny = await httpJson(`${baseA}/agents`, 'POST', opTok, {
      id: 'agent-note-2',
      version: '0',
      record: { note: 'blocked' },
    });
    assert.equal(opAgentMetaDeny.status, 403);
    const taSettingsDeny = await httpJson(`${baseA}/settings`, 'POST', taTok, {
      id: 'billing-tier',
      version: '0',
      record: { tier: 'org-79' },
    });
    assert.equal(taSettingsDeny.status, 403);

    // 2. analytics shows internal pair netted to 0 and payroll excluded from overview free balance.
    const analyticsRes = await httpJson(`${baseA}/analytics`, 'GET', finTok);
    assert.equal(analyticsRes.status, 200);
    const adaSummary = analyticsRes.json.items.find((x) => x.id === 'asset::');
    assert(adaSummary);
    assert.equal(adaSummary.internalNetDelta, '0');

    const overviewRes = await httpJson(`${baseA}/overview`, 'GET', ownerTok);
    assert.equal(overviewRes.status, 200);
    const v1Overview = overviewRes.json.items.find((x) => x.id === ACC_1);
    assert(v1Overview);
    assert.equal(v1Overview.confirmed.assets[0].free, '90000000');
    assert.equal(v1Overview.confirmed.assets[0].locked, '20000000');

    // 3. reports exports JSON and CSV for finance/auditor, denies treasury_admin/developer/operator.
    const taReport = await httpJson(`${baseA}/reports`, 'GET', taTok);
    assert.equal(taReport.status, 403);
    assert.equal(taReport.json.code, 'SCOPE');
    const devReport = await httpJson(`${baseA}/reports`, 'GET', devTok);
    assert.equal(devReport.status, 403);
    const audCsv = await httpJson(`${baseA}/reports?format=csv`, 'GET', audTok);
    assert.equal(audCsv.status, 200);
    assert(audCsv.contentType.startsWith('text/csv'));
    assert(audCsv.text.includes('account,tx,outputIndex,policy,assetName'));
    assert(audCsv.text.includes(TX_1));

    // 4. Duplicate & unknown query params fail 400 INVALID.
    const dupQuery = await httpJson(`${baseA}/vaults?limit=1&limit=2`, 'GET', ownerTok);
    assert.equal(dupQuery.status, 400);
    assert.equal(dupQuery.json.code, 'INVALID');
    const unkQuery = await httpJson(`${baseA}/vaults?bogus=1`, 'GET', ownerTok);
    assert.equal(unkQuery.status, 400);
    assert.equal(unkQuery.json.code, 'INVALID');

    // 5. Signed opaque cursor pagination across live HTTP + cross-org cursor rejection.
    const vPage1 = await httpJson(`${baseA}/vaults?limit=2`, 'GET', ownerTok);
    assert.equal(vPage1.status, 200);
    assert.equal(vPage1.json.items.length, 2);
    assert.equal(typeof vPage1.json.next, 'string');
    const vPage2 = await httpJson(`${baseA}/vaults?limit=2&after=${encodeURIComponent(vPage1.json.next)}`, 'GET', ownerTok);
    assert.equal(vPage2.status, 200);
    assert.equal(vPage2.json.items.length, 2);
    const crossOrgCursor = await httpJson(
      `${baseB}/vaults?limit=2&after=${encodeURIComponent(vPage1.json.next)}`,
      'GET',
      outTok,
    );
    assert.equal(crossOrgCursor.status, 403);
    assert.equal(crossOrgCursor.json.code, 'SCOPE');
    assert.throws(
      () => decodeCursor(CURSOR_KEY, vPage1.json.next, { collection: 'agents', org: orgA, network: NET_A }),
      (err) => err instanceof OrgError && err.code === 'SCOPE',
    );

    // 6. Authenticated Scope(network, org, account, principal) derivation + credential rotation via HTTP.
    const principal = randomUUID();
    await registerAgent(
      db,
      { org: orgA, network: NET_A },
      developerId,
      ACC_1,
      {
        principal,
        grant: makeGrant(clock()),
        expiry: expStr,
        keyHash: HASH_1,
        verbs: ['select', 'balance', 'pay'],
      },
      clock,
    );
    const prov = await provisionCredential(
      db,
      { org: orgA, network: NET_A },
      developerId,
      ACC_1,
      principal,
      { expiry: expStr },
      PEPPER,
      { clock },
    );
    await transitionAgentStatus(db, { org: orgA, network: NET_A }, developerId, ACC_1, principal, 'active', clock);

    // Agent derives full Scope strictly from Bearer wp2 token without client-supplied principal.
    const authOk = await httpJson(`${baseA}/vaults/${ACC_1}/authorize`, 'POST', prov.token, { verb: 'wallet.pay' });
    assert.equal(authOk.status, 200);
    assert.deepEqual(authOk.json.scope, {
      network: NET_A,
      org: orgA,
      account: ACC_1,
      principal,
    });

    // Forged principal field in /authorize rejected 400 INVALID.
    const authForged = await httpJson(`${baseA}/vaults/${ACC_1}/authorize`, 'POST', prov.token, {
      verb: 'pay',
      principal: randomUUID(),
    });
    assert.equal(authForged.status, 400);
    assert.equal(authForged.json.code, 'INVALID');

    // Wrong vault account with valid token rejected 403 SCOPE.
    const authWrongVault = await httpJson(`${baseA}/vaults/${ACC_2}/authorize`, 'POST', prov.token, { verb: 'pay' });
    assert.equal(authWrongVault.status, 403);
    assert.equal(authWrongVault.json.code, 'SCOPE');

    // Ungranted verb rejected 403 SCOPE.
    const authBadVerb = await httpJson(`${baseA}/vaults/${ACC_1}/authorize`, 'POST', prov.token, { verb: 'preview' });
    assert.equal(authBadVerb.status, 403);
    assert.equal(authBadVerb.json.code, 'SCOPE');

    // Operator denied credential rotation (403 SCOPE); developer rotates atomically at /credentials/rotate (200).
    const opRot = await httpJson(`${baseA}/vaults/${ACC_1}/credentials/rotate`, 'POST', opTok, {
      principal,
      expiry: String(clock() + 7_200_000n),
    });
    assert.equal(opRot.status, 403);
    assert.equal(opRot.json.code, 'SCOPE');

    const devRot = await httpJson(`${baseA}/vaults/${ACC_1}/credentials/rotate`, 'POST', devTok, {
      principal,
      expiry: String(clock() + 7_200_000n),
      oldCredentialId: prov.credentialId,
      newKeyHash: HASH_2,
    });
    assert.equal(devRot.status, 200);
    assert.deepEqual(devRot.json.previousCredentialIds, [prov.credentialId]);
    assert.notEqual(devRot.json.token, prov.token);

    // Old credential immediately fails 401 AUTH; rotated credential succeeds 200.
    const oldTokenAuth = await httpJson(`${baseA}/vaults/${ACC_1}/authorize`, 'POST', prov.token, { verb: 'pay' });
    assert.equal(oldTokenAuth.status, 401);
    assert.equal(oldTokenAuth.json.code, 'AUTH');
    assert(!oldTokenAuth.text.includes(prov.token));

    const newTokenAuth = await httpJson(`${baseA}/vaults/${ACC_1}/authorize`, 'POST', devRot.json.token, {
      verb: 'balance',
    });
    assert.equal(newTokenAuth.status, 200);
    assert.equal(newTokenAuth.json.credentialId, devRot.json.credentialId);

    // Concurrent multi-tenant HTTP reads/writes execute cleanly on SQLite WAL+FULL without lock/scope failure.
    const [concA, concB] = await Promise.all([
      httpJson(`${baseA}/settings`, 'POST', ownerTok, { id: 'conc-a', version: '0', record: { tier: 'org-79' } }),
      httpJson(`${baseB}/settings`, 'POST', outTok, { id: 'conc-b', version: '0', record: { tier: 'team-29' } }),
    ]);
    assert.equal(concA.status, 201);
    assert.equal(concB.status, 201);
  } finally {
    if (srv) await srv.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-V2-09 & C-BIZ-01: live HTTP proposals, distinct threshold witness voting, expiry, and rotation invalidation', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m08b-gov-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'org-gov.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });
  const httpServer = createOrgHttpServer({
    db,
    credentialPepper: PEPPER,
    cursorKey: CURSOR_KEY,
    sessionKey: SESSION_KEY,
    internalKey: INTERNAL_KEY,
    clock,
  });
  let srv;
  try {
    srv = await httpServer.listen(0, '127.0.0.1');
    const ownerId = randomUUID();
    const taId = randomUUID();
    const finId = randomUUID();
    const expStr = String(clock() + 3_600_000n);
    const ownerTok = issueHumanToken(SESSION_KEY, ownerId, expStr);
    const taTok = issueHumanToken(SESSION_KEY, taId, expStr);
    const finTok = issueHumanToken(SESSION_KEY, finId, expStr);

    const enroll = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, { name: 'Gov Org', network: NET_A });
    const org = enroll.json.org;
    const tenant = { org, network: NET_A };
    await addMember(db, tenant, ownerId, { userId: taId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerId, { userId: finId, role: 'finance' });
    await registerVault(db, tenant, ownerId, {
      account: ACC_1,
      type: 'treasury',
      manifest: {
        label: '2-of-3 Gov Vault',
        owners: { threshold: '2', keys: [KEY_1, KEY_2, KEY_3] },
      },
    });
    const base = `${srv.url}/v2/${NET_A}/orgs/${org}/vaults/${ACC_1}`;

    // Invalid action or unknown fields fail 400 INVALID.
    const badAct = await httpJson(`${base}/proposals`, 'POST', taTok, {
      action: { name: 'BogusAction' },
      ref: REF_1,
      version: '0',
      expiry: expStr,
    });
    assert.equal(badAct.status, 400);
    assert.equal(badAct.json.code, 'INVALID');

    // Create proposal without pre-supplied digest -> server computes deterministic digest & unsignedBody.
    const p1 = await httpJson(`${base}/proposals`, 'POST', taTok, {
      action: { name: 'Withdraw', asset: { policy: '', name: '' }, q: '5000000' },
      ref: REF_1,
      version: '0',
      nonce: '0',
      expiry: expStr,
    });
    assert.equal(p1.status, 201);
    assert.match(p1.json.digest, /^[a-f0-9]{64}$/);
    assert.equal(p1.json.status, 'open');
    assert.equal(p1.json.threshold, '2');
    assert.match(p1.json.unsignedBody, /^[a-f0-9]+$/);

    // Non-owner voter key rejected 403 SCOPE.
    const nonOwnerVote = await httpJson(`${base}/proposals/${p1.json.digest}/votes`, 'POST', finTok, {
      key: KEY_OUTSIDER,
      witness: { bodyHash: p1.json.digest, witnessSetHex: 'aabbcc' },
    });
    assert.equal(nonOwnerVote.status, 403);
    assert.equal(nonOwnerVote.json.code, 'SCOPE');

    // Mismatched witness.bodyHash rejected 400 INVALID.
    const badWitness = await httpJson(`${base}/proposals/${p1.json.digest}/votes`, 'POST', finTok, {
      key: KEY_1,
      witness: { bodyHash: HASH_3, witnessSetHex: 'aabbcc' },
    });
    assert.equal(badWitness.status, 400);
    assert.equal(badWitness.json.code, 'INVALID');

    // Vote 1 by KEY_1 leaves proposal 'open' (1/2).
    const v1 = await httpJson(`${base}/proposals/${p1.json.digest}/votes`, 'POST', finTok, {
      key: KEY_1,
      witness: { bodyHash: p1.json.digest, witnessSetHex: 'aabbcc' },
    });
    assert.equal(v1.status, 201);
    assert.equal(v1.json.status, 'open');
    assert.equal(v1.json.votes, '1');

    // Duplicate vote from KEY_1 rejected 409 CONFLICT.
    const dupV1 = await httpJson(`${base}/proposals/${p1.json.digest}/votes`, 'POST', finTok, {
      key: KEY_1,
      witness: { bodyHash: p1.json.digest, witnessSetHex: 'aabbcc' },
    });
    assert.equal(dupV1.status, 409);
    assert.equal(dupV1.json.code, 'CONFLICT');

    // Cannot execute unapproved proposal (409 CONFLICT).
    const prematureExec = await httpJson(`${base}/proposals/${p1.json.digest}/execute`, 'POST', ownerTok, {});
    assert.equal(prematureExec.status, 409);
    assert.equal(prematureExec.json.code, 'CONFLICT');

    // Vote 2 by KEY_2 reaches threshold 2 and transitions proposal to 'approved'.
    const v2 = await httpJson(`${base}/proposals/${p1.json.digest}/votes`, 'POST', finTok, {
      key: KEY_2,
      witness: { bodyHash: p1.json.digest, witnessSetHex: 'ddeeff' },
    });
    assert.equal(v2.status, 201);
    assert.equal(v2.json.status, 'approved');
    assert.equal(v2.json.votes, '2');

    // Third vote after approval fails 409 CONFLICT.
    const v3 = await httpJson(`${base}/proposals/${p1.json.digest}/votes`, 'POST', finTok, {
      key: KEY_3,
      witness: { bodyHash: p1.json.digest, witnessSetHex: '112233' },
    });
    assert.equal(v3.status, 409);
    assert.equal(v3.json.code, 'CONFLICT');

    // Execute approved Withdraw proposal -> 'executed'.
    const exec1 = await httpJson(`${base}/proposals/${p1.json.digest}/execute`, 'POST', ownerTok);
    assert.equal(exec1.status, 200);
    assert.equal(exec1.json.status, 'executed');

    // Create two new proposals: one will be invalidated by rotation, another will expire.
    const pOpen = await httpJson(`${base}/proposals`, 'POST', taTok, {
      action: { name: 'Close' },
      ref: REF_1,
      version: '0',
      nonce: '1',
      expiry: String(clock() + 3_600_000n),
    });
    assert.equal(pOpen.status, 201);

    // Owner rotation via POST /rotate atomically invalidates pOpen.
    const rotRes = await httpJson(`${base}/rotate`, 'POST', ownerTok, {
      expectedVersion: '0',
      owners: { threshold: '2', keys: [KEY_2, KEY_3, KEY_OUTSIDER] },
    });
    assert.equal(rotRes.status, 200);
    assert.equal(rotRes.json.version, '1');
    assert.equal(rotRes.json.invalidatedProposals, 1);

    const voteInvalidated = await httpJson(`${base}/proposals/${pOpen.json.digest}/votes`, 'POST', finTok, {
      key: KEY_2,
      witness: { bodyHash: pOpen.json.digest, witnessSetHex: 'aa11' },
    });
    assert.equal(voteInvalidated.status, 409);
    assert.equal(voteInvalidated.json.code, 'CONFLICT');

    // Create short-lived proposal at version '1', advance clock past expiry, confirm vote marks 'expired'.
    const shortExp = String(clock() + 5_000n);
    const pShort = await httpJson(`${base}/proposals`, 'POST', taTok, {
      action: { name: 'Sweep', asset: { policy: '', name: '' } },
      ref: REF_1,
      version: '1',
      nonce: '2',
      expiry: shortExp,
    });
    assert.equal(pShort.status, 201);

    clock.advance(10_000n);
    const voteExpired = await httpJson(`${base}/proposals/${pShort.json.digest}/votes`, 'POST', finTok, {
      key: KEY_2,
      witness: { bodyHash: pShort.json.digest, witnessSetHex: 'bb22' },
    });
    assert.equal(voteExpired.status, 409);
    assert.equal(voteExpired.json.code, 'CONFLICT');

    const listed = await httpJson(`${base}/proposals?limit=10`, 'GET', finTok);
    assert.equal(listed.status, 200);
    const byDigest = new Map(listed.json.items.map((x) => [x.digest, x]));
    assert.equal(byDigest.get(p1.json.digest).status, 'executed');
    assert.equal(byDigest.get(pOpen.json.digest).status, 'invalidated');
    assert.equal(byDigest.get(pShort.json.digest).status, 'expired');

    // Executing an approved Rotate proposal also atomically invalidates other open proposals.
    const pRotate = await httpJson(`${base}/proposals`, 'POST', taTok, {
      action: { name: 'Rotate', owners: { threshold: '1', keys: [KEY_3] }, recovery: null },
      ref: REF_1,
      version: '1',
      nonce: '3',
      expiry: String(clock() + 3_600_000n),
    });
    assert.equal(pRotate.status, 201);
    const pConcurrent = await httpJson(`${base}/proposals`, 'POST', taTok, {
      action: { name: 'Close' },
      ref: REF_1,
      version: '1',
      nonce: '4',
      expiry: String(clock() + 3_600_000n),
    });
    assert.equal(pConcurrent.status, 201);

    await httpJson(`${base}/proposals/${pRotate.json.digest}/votes`, 'POST', finTok, {
      key: KEY_2,
      witness: { bodyHash: pRotate.json.digest, witnessSetHex: '1111' },
    });
    await httpJson(`${base}/proposals/${pRotate.json.digest}/votes`, 'POST', finTok, {
      key: KEY_3,
      witness: { bodyHash: pRotate.json.digest, witnessSetHex: '2222' },
    });
    const execRotate = await httpJson(`${base}/proposals/${pRotate.json.digest}/execute`, 'POST', ownerTok);
    assert.equal(execRotate.status, 200);
    assert.equal(execRotate.json.status, 'executed');
    assert.equal(execRotate.json.invalidatedProposals, 1);

    const voteAfterRotExec = await httpJson(`${base}/proposals/${pConcurrent.json.digest}/votes`, 'POST', finTok, {
      key: KEY_3,
      witness: { bodyHash: pConcurrent.json.digest, witnessSetHex: '3333' },
    });
    assert.equal(voteAfterRotExec.status, 409);
    assert.equal(voteAfterRotExec.json.code, 'CONFLICT');
  } finally {
    if (srv) await srv.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-V2-09 & C-BIZ-01: POST /internal/project, outbox relay gap replay, rollback orphan marking, and snapshot rebuild', async () => {
  const clock = makeClock();
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m08b-relay-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'org-relay.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
  });
  const httpServer = createOrgHttpServer({
    db,
    credentialPepper: PEPPER,
    cursorKey: CURSOR_KEY,
    sessionKey: SESSION_KEY,
    internalKey: INTERNAL_KEY,
    clock,
  });
  let srv;
  try {
    srv = await httpServer.listen(0, '127.0.0.1');
    const ownerId = randomUUID();
    const auditorId = randomUUID();
    const expStr = String(clock() + 3_600_000n);
    const ownerTok = issueHumanToken(SESSION_KEY, ownerId, expStr);
    const audTok = issueHumanToken(SESSION_KEY, auditorId, expStr);
    const internalTok = issueInternalToken(INTERNAL_KEY, 'gateway-relay-1', expStr, { network: NET_A });

    const enroll = await httpJson(`${srv.url}/v2/orgs`, 'POST', ownerTok, { name: 'Relay Live Org', network: NET_A });
    const org = enroll.json.org;
    const tenant = { org, network: NET_A };
    await addMember(db, tenant, ownerId, { userId: auditorId, role: 'auditor' });
    await registerVault(db, tenant, ownerId, { account: ACC_1, type: 'treasury', manifest: {} });
    await registerVault(db, tenant, ownerId, { account: ACC_2, type: 'dedicated', manifest: {} });

    const principal = randomUUID();
    await registerAgent(
      db,
      tenant,
      ownerId,
      ACC_1,
      { principal, grant: makeGrant(clock()), expiry: expStr, keyHash: HASH_1 },
      clock,
    );
    const prov = await provisionCredential(db, tenant, ownerId, ACC_1, principal, { expiry: expStr }, PEPPER, { clock });
    await transitionAgentStatus(db, tenant, ownerId, ACC_1, principal, 'active', clock);

    const scope1 = { network: NET_A, org, account: ACC_1, principal };
    const scope2 = { network: NET_A, org, account: ACC_2, principal };
    const ev1 = randomUUID();
    const ev2 = randomUUID();
    const ev3 = randomUUID();
    const ev4 = randomUUID();
    const op1 = makeOp(randomUUID(), 'requested', null);
    const op2 = makeOp(randomUUID(), 'pending', TX_1);
    const op3 = makeOp(randomUUID(), 'confirmed', TX_1);
    const op4 = makeOp(randomUUID(), 'confirmed', TX_2);

    // Auth checks on /internal/project: unauth -> 401, agent token -> 403, auditor -> 403, mismatched scoped wps2 -> 403.
    const unauthProj = await httpJson(`${srv.url}/internal/project`, 'POST', undefined, {
      scope: scope1,
      event: ev1,
      version: '1',
      op: op1,
    });
    assert.equal(unauthProj.status, 401);

    const agentProj = await httpJson(`${srv.url}/internal/project`, 'POST', prov.token, {
      scope: scope1,
      event: ev1,
      version: '1',
      op: op1,
    });
    assert.equal(agentProj.status, 403);
    assert.equal(agentProj.json.code, 'SCOPE');

    const audProj = await httpJson(`${srv.url}/internal/project`, 'POST', audTok, {
      scope: scope1,
      event: ev1,
      version: '1',
      op: op1,
    });
    assert.equal(audProj.status, 403);
    assert.equal(audProj.json.code, 'SCOPE');

    const wrongAcctTok = issueInternalToken(INTERNAL_KEY, 'relay-wrong', expStr, { org, network: NET_A, account: ACC_2 });
    const scopedFail = await httpJson(`${srv.url}/internal/project`, 'POST', wrongAcctTok, {
      scope: scope1,
      event: ev1,
      version: '1',
      op: op1,
    });
    assert.equal(scopedFail.status, 403);
    assert.equal(scopedFail.json.code, 'SCOPE');

    // Outbox relay runner via live HTTP POST /internal/project:
    // Queue ev1 (v1), ev3 (v3 - gap!), and scope2 ev4 (v1 on ACC_2).
    const outbox = [
      { scope: scope1, event: ev1, version: '1', op: op1, acked: false },
      { scope: scope1, event: ev3, version: '3', op: op3, acked: false },
      { scope: scope2, event: ev4, version: '1', op: op4, acked: false },
    ];
    const runner = createOutboxRelayRunner({
      project: async (s, event, version, op) => {
        const res = await httpJson(`${srv.url}/internal/project`, 'POST', internalTok, {
          scope: s,
          event,
          version,
          op,
        });
        if (res.status !== 200) {
          throw new OrgError(res.json.code, res.text);
        }
        return res.json.acknowledgedVersion;
      },
      readOutbox: async () => outbox.filter((r) => !r.acked),
      ackOutbox: async (eventId) => {
        const row = outbox.find((r) => r.event === eventId);
        if (row) row.acked = true;
      },
    });

    const pass1 = await runner.runOnce();
    // ev1 (ACC_1 v1) and ev4 (ACC_2 v1) succeed and ack; ev3 (ACC_1 v3) halts due to gap at v2 and stays unacked!
    assert.equal(pass1.acked.length, 2);
    assert.equal(pass1.haltedVaults.length, 1);
    assert.equal(pass1.haltedVaults[0].account, ACC_1);
    assert.equal(outbox.find((r) => r.event === ev1).acked, true);
    assert.equal(outbox.find((r) => r.event === ev3).acked, false);
    assert.equal(outbox.find((r) => r.event === ev4).acked, true);

    // Fill missing v2 and re-run relay -> both v2 and v3 commit & ack in order.
    outbox.push({ scope: scope1, event: ev2, version: '2', op: op2, acked: false });
    const pass2 = await runner.runOnce();
    assert.equal(pass2.acked.length, 2);
    assert.equal(pass2.haltedVaults.length, 0);
    assert.equal(outbox.every((r) => r.acked), true);

    // Idempotent duplicate replay via HTTP /internal/project returns 200; altered payload returns 409 CONFLICT.
    const dupSame = await httpJson(`${srv.url}/internal/project`, 'POST', internalTok, {
      scope: scope1,
      event: ev1,
      version: '1',
      op: op1,
    });
    assert.equal(dupSame.status, 200);
    assert.equal(dupSame.json.acknowledgedVersion, '1');

    // Duplicate altered payload rejects 409 CONFLICT; batch relay endpoint projects multiple sequential events cleanly.
    const dupAltered = await httpJson(`${srv.url}/internal/project`, 'POST', internalTok, {
      scope: scope1,
      event: ev1,
      version: '1',
      op: op3,
    });
    assert.equal(dupAltered.status, 409);
    assert.equal(dupAltered.json.code, 'CONFLICT');

    const batchRes = await httpJson(`${srv.url}/internal/project/batch`, 'POST', internalTok, {
      events: [
        { scope: scope2, event: randomUUID(), version: '2', op: makeOp(randomUUID(), 'confirmed', TX_3) },
        { scope: scope2, event: randomUUID(), version: '3', op: makeOp(randomUUID(), 'confirmed', TX_4) },
      ],
    });
    assert.equal(batchRes.status, 200);
    assert.deepEqual(
      batchRes.json.acknowledged.map((a) => a.acknowledgedVersion),
      ['2', '3'],
    );

    // Advance blocks BLOCK_1 (slot 100) -> BLOCK_2 (slot 101) and record journal legs on both.
    const blk1 = await httpJson(`${srv.url}/internal/blocks`, 'POST', internalTok, {
      network: NET_A,
      slot: '100',
      block: BLOCK_1,
      parent: BLOCK_0,
    });
    assert.equal(blk1.status, 200);
    const blk2 = await httpJson(`${srv.url}/internal/blocks`, 'POST', internalTok, {
      network: NET_A,
      slot: '101',
      block: BLOCK_2,
      parent: BLOCK_1,
    });
    assert.equal(blk2.status, 200);

    const legsRes = await httpJson(`${srv.url}/v2/${NET_A}/orgs/${org}/vaults/${ACC_1}/journal`, 'POST', ownerTok, {
      legs: [
        {
          account: ACC_1,
          tx: TX_1,
          outputIndex: '0',
          asset: { policy: '', name: '' },
          leg: 'principal',
          block: BLOCK_1,
          q: '50000000',
          direction: 'credit',
          category: 'fund',
        },
        {
          account: ACC_1,
          tx: TX_2,
          outputIndex: '0',
          asset: { policy: '', name: '' },
          leg: 'principal',
          block: BLOCK_2,
          q: '5000000',
          direction: 'debit',
          category: 'pay',
        },
        {
          account: ACC_1,
          tx: TX_2,
          outputIndex: '0',
          asset: { policy: '', name: '' },
          leg: 'fee',
          block: BLOCK_2,
          q: '50000',
          direction: 'debit',
          category: 'fee',
        },
      ],
    });
    assert.equal(legsRes.status, 201);

    // Human token denied on /internal/rollback (403 SCOPE).
    const humanRb = await httpJson(`${srv.url}/internal/rollback`, 'POST', ownerTok, {
      network: NET_A,
      commonSlot: '100',
      commonBlock: BLOCK_1,
    });
    assert.equal(humanRb.status, 403);
    assert.equal(humanRb.json.code, 'SCOPE');

    // Internal rollback to common parent BLOCK_1 (slot 100) orphans BLOCK_2 and its journal legs, and rebuilds snapshot.
    const rbRes = await httpJson(`${srv.url}/internal/rollback`, 'POST', internalTok, {
      network: NET_A,
      commonSlot: '100',
      commonBlock: BLOCK_1,
    });
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.json.orphanedBlocks, 1);
    assert.equal(rbRes.json.orphanedJournalLegs, 2);
    assert.equal(rbRes.json.snapshots.length, 1);
    assert.equal(rbRes.json.snapshots[0].canonicalLegs, '1');
    assert.equal(rbRes.json.snapshots[0].orphanLegs, '2');
    assert.equal(rbRes.json.snapshots[0].assets[0].free, '50000000');

    // After rollback, canonical re-insertion of TX_2 in new fork block BLOCK_3 (slot 101) succeeds while preserving orphaned BLOCK_2 legs!
    const blk3 = await httpJson(`${srv.url}/internal/blocks`, 'POST', internalTok, {
      network: NET_A,
      slot: '101',
      block: BLOCK_3,
      parent: BLOCK_1,
    });
    assert.equal(blk3.status, 200);

    const forkLegs = await httpJson(`${srv.url}/v2/${NET_A}/orgs/${org}/vaults/${ACC_1}/journal`, 'POST', ownerTok, {
      legs: [
        {
          account: ACC_1,
          tx: TX_2,
          outputIndex: '0',
          asset: { policy: '', name: '' },
          leg: 'principal',
          block: BLOCK_3,
          q: '5000000',
          direction: 'debit',
          category: 'pay',
        },
      ],
    });
    assert.equal(forkLegs.status, 201);

    // Overview & reports show only canonical ledger balances (50M - 5M = 45M) and canonical journal rows.
    const ovAfter = await httpJson(`${srv.url}/v2/${NET_A}/orgs/${org}/overview?account=${ACC_1}`, 'GET', ownerTok);
    assert.equal(ovAfter.status, 200);
    const vSnap = ovAfter.json.items.find((x) => x.id === ACC_1);
    assert.equal(vSnap.confirmed.assets[0].free, '45000000');
    assert.equal(vSnap.confirmed.orphanLegs, '2');
    assert.equal(vSnap.confirmed.canonicalLegs, '2');

    // Cursor was reset to BLOCK_1 then advanced to BLOCK_3; verify TX_4 in BLOCK_3 works cleanly.
    const reportsAfter = await httpJson(`${srv.url}/v2/${NET_A}/orgs/${org}/reports`, 'GET', audTok);
    assert.equal(reportsAfter.status, 200);
    const blocksInReport = new Set(reportsAfter.json.items.map((r) => r.block).filter(Boolean));
    assert(blocksInReport.has(BLOCK_1));
    assert(blocksInReport.has(BLOCK_3));
    assert(!blocksInReport.has(BLOCK_2));
  } finally {
    if (srv) await srv.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
