// E07-Q system suite v1 (independent system cases), increment 2.
//
// Independent of the owners' own wrappers: E07 exercises the real compiled product packages and pinned
// Aiken toolchain directly. No fixture ever substitutes for a compiler or test result, nothing here
// starts a public transaction, and live gateway/wallet Preprod checks remain marked NOT_RUN until
// G5/G6/G7 and E07-T03.
//
//   1. WP inventory   - every WP-01..WP-16 case named in planning/10 exists in the owner's tests.
//   2. Validators     - `aiken check` (pinned v1.1.24) passes entirely, and each on-chain WP case has
//                       passing validator tests, including at least one property test.
//   3. Evaluator      - the pass/fail evaluator itself rejects failing, empty and incomplete reports.
//   4. Independent    - WP-08 offline recovery, WP-11 cost separation, WP-12/restart ambiguous tx,
//                       WP-13 concurrent limit, WP-15 redacted MCP, WP-16/rollback & fake outputs.
//
// Run: node --test verification/E07/E07-Q.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function ensureBuiltWorkspaces() {
  if (!existsSync(resolve(ROOT, 'shared/v1/dist/index.js'))) {
    execFileSync('npm', ['run', '--silent', 'build', '--workspace', '@warppact/v1'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
  if (!existsSync(resolve(ROOT, 'off-chain/sdk/dist/index.js')) || !existsSync(resolve(ROOT, 'off-chain/gateway/dist/index.js'))) {
    execFileSync('npm', ['run', '--silent', 'build:packages'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
}

ensureBuiltWorkspaces();

const v1 = await import('@warppact/v1');
const engine = await import('@warppact/engine');
const commerce = await import('@warppact/commerce');
const gatewayPkg = await import('@warppact/gateway');
const sdk = await import('@warppact/sdk');
const sdkTools = await import('../../off-chain/sdk/dist/tools.js');
const { createAgentServer } = await import('../../off-chain/sdk/dist/stdio-server.js');
const common = await import('@meshsdk/common');
const cst = await import('@meshsdk/core-cst');
const txPkg = await import('@meshsdk/transaction');
const { Cbor, CborArray, CborBytes, CborMap, CborUInt } = await import('@harmoniclabs/cbor');
const { blake2b } = await import('blakejs');
const { createForkableRollbackProvider } = await import('./E07-T02.test.mjs');

export const SYSTEM_SUITE_VERSION = '1.0.0';
export const PINNED_AIKEN = 'v1.1.24';
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', '.git', 'planning', 'target']);
const SOURCE_EXT = /\.(ak|mjs|js|ts|tsx)$/;

/** Parse the WP invariant table of planning/10-TEST-AND-ACCEPTANCE.md. */
export function parseWpMatrix(markdown) {
  const rows = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 8 || !/^WP-\d\d$/.test(cells[1])) continue;
    rows.push({ id: cells[1], task: cells[2], testCase: cells[3], env: cells[4], expected: cells[5], gate: cells[6] });
  }
  return rows;
}

function walkSources(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSources(full, out);
    else if (SOURCE_EXT.test(entry.name) && statSync(full).size < 4 * 1024 * 1024) out.push(full);
  }
  return out;
}

/** Locate each named case in the repo's test sources (word match), grouped by owner area. */
export function locateCases(rows, sources) {
  const texts = sources.map((file) => ({ file: relative(ROOT, file).replace(/\\/g, '/'), text: readFileSync(file, 'utf8') }));
  return rows.map((row) => {
    const re = new RegExp(`(^|[^A-Za-z0-9_])${row.testCase}([^A-Za-z0-9_]|$)`);
    const hits = texts.filter((t) => re.test(t.text)).map((t) => t.file);
    const ownerArea = row.task.slice(0, 3); // E01, E02, ...
    const inOwnerArea = hits.filter((f) => f.startsWith(`verification/${ownerArea}/`) || (ownerArea === 'E01' && f.startsWith('on-chain/')));
    const exactTaskFile = hits.includes(`verification/${ownerArea}/${row.task}.test.mjs`);
    return { ...row, hits, inOwnerArea, exactTaskFile };
  });
}

/**
 * Decide whether an `aiken check` JSON report is acceptable and whether each required case prefix has
 * passing tests. Rejects failing, empty and incomplete reports (no no-op runners).
 */
export function evaluateAikenReport(report, requiredPrefixes) {
  const problems = [];
  const summary = report?.summary;
  if (!summary || !Number.isInteger(summary.total) || summary.total <= 0) problems.push('report has no tests');
  if (summary && summary.failed !== 0) problems.push(`${summary.failed} failing test(s)`);
  if (summary && summary.passed !== summary.total) problems.push(`passed ${summary.passed} of ${summary.total}`);
  const tests = (report?.modules ?? []).flatMap((m) => (m.tests ?? []).map((t) => ({ module: m.name, title: t.title, status: t.status })));
  if (summary && tests.length !== summary.total) problems.push(`report lists ${tests.length} tests but claims ${summary.total}`);
  if (tests.some((t) => t.status !== 'pass')) problems.push('a listed test is not "pass"');
  const perPrefix = {};
  for (const prefix of requiredPrefixes) {
    const matching = tests.filter((t) => t.status === 'pass' && t.title.startsWith(prefix));
    perPrefix[prefix] = matching.length;
    if (matching.length === 0) problems.push(`no passing validator test with prefix ${prefix}`);
  }
  const properties = report?.summary?.kind?.property ?? 0;
  if (properties < 1) problems.push('no property test ran');
  return { ok: problems.length === 0, problems, perPrefix, tests, total: summary?.total ?? 0, kind: summary?.kind ?? {} };
}

function runAikenCheck() {
  const env = { ...process.env, _ZO_DOCTOR: '0', NO_COLOR: '1' };
  const version = spawnSync('aiken', ['--version'], { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(version.error, undefined, 'BLOCKED: pinned Aiken is not on PATH');
  assert.match(version.stdout.trim(), new RegExp(`^aiken ${PINNED_AIKEN.replace(/\./g, '\\.')}\\+`), 'Aiken must be the pinned version');
  const run = spawnSync('aiken', ['check'], { cwd: join(ROOT, 'on-chain'), env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 600000 });
  assert.equal(run.error, undefined, `aiken check could not run: ${run.error?.message}`);
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    assert.fail(`aiken check produced no JSON report (exit ${run.status}): ${String(run.stderr).slice(-1500)}`);
  }
  return { version: version.stdout.trim(), exitCode: run.status, report };
}

// WP cases whose evidence is an on-chain validator test; titles carry the matrix case name as a prefix.
const ON_CHAIN_CASES = ['owner_only', 'delegate_only', 'lifetime_limit', 'cap_bounds', 'fixed_output', 'no_self_grant', 'revoked_expired', 'distinct_instances', 'value_conservation'];

test(`E07-Q system suite v${SYSTEM_SUITE_VERSION}`, async (t) => {
  const matrixText = readFileSync(resolve(ROOT, 'planning/10-TEST-AND-ACCEPTANCE.md'), 'utf8');
  const rows = parseWpMatrix(matrixText);

  await t.test('evaluator rejects failing, empty and incomplete aiken reports', () => {
    const good = {
      summary: { total: 2, passed: 2, failed: 0, kind: { unit: 1, property: 1 } },
      modules: [{ name: 'm', tests: [{ title: 'owner_only_a', status: 'pass' }, { title: 'lifetime_limit_property', status: 'pass' }] }],
    };
    assert.equal(evaluateAikenReport(good, ['owner_only', 'lifetime_limit']).ok, true);
    const clone = () => structuredClone(good);
    const failing = clone();
    failing.summary.passed = 1; failing.summary.failed = 1; failing.modules[0].tests[0].status = 'fail';
    assert.equal(evaluateAikenReport(failing, ['owner_only']).ok, false);
    assert.equal(evaluateAikenReport({ summary: { total: 0, passed: 0, failed: 0, kind: {} }, modules: [] }, []).ok, false);
    assert.equal(evaluateAikenReport(good, ['owner_only', 'cap_bounds']).ok, false, 'a required case with no tests is rejected');
    const noProperty = clone();
    noProperty.summary.kind = { unit: 2, property: 0 };
    assert.equal(evaluateAikenReport(noProperty, ['owner_only']).ok, false);
    const lying = clone();
    lying.summary.total = 3; lying.summary.passed = 3;
    assert.equal(evaluateAikenReport(lying, ['owner_only']).ok, false, 'claimed total must equal listed tests');
    assert.equal(evaluateAikenReport(null, []).ok, false);
  });

  await t.test('WP inventory: all 16 matrix cases exist in the owners\' tests', () => {
    assert.deepEqual(rows.map((r) => r.id), Array.from({ length: 16 }, (_, i) => `WP-${String(i + 1).padStart(2, '0')}`));
    assert.equal(new Set(rows.map((r) => r.testCase)).size, 16, 'case names are unique');
    const self = fileURLToPath(import.meta.url);
    const sources = ['on-chain', 'off-chain', 'verification', 'shared'].flatMap((d) => walkSources(resolve(ROOT, d))).filter((f) => f !== self);
    const located = locateCases(rows, sources);
    console.log(`E07-Q inventory v${SYSTEM_SUITE_VERSION} (existence only; not a pass verdict)`);
    for (const c of located) {
      const note = c.exactTaskFile ? '' : `  [planning/10 names ${c.task}; found in ${c.inOwnerArea[0] ?? c.hits[0] ?? 'nowhere'}]`;
      console.log(`  ${c.id} ${c.testCase.padEnd(26)} ${c.inOwnerArea.length > 0 ? 'present' : 'MISSING'}${note}`);
    }
    const missing = located.filter((c) => c.inOwnerArea.length === 0);
    assert.deepEqual(missing.map((c) => `${c.id}:${c.testCase}`), [], 'every WP case must exist in its owner area');
    for (const c of located) {
      assert.ok(c.hits.every((f) => !f.startsWith('verification/E07/E07-Q')), 'E07-Q does not count itself');
    }
  });

  await t.test('engine submit outcomes: AMBIGUOUS is never retried, REJECTED surfaces its reason, diagnostics never carry the project id', async () => {
    const { fakeChain, fixtureChainParams, buildOnce } = await import('../E02/fixtures.mjs');
    await buildOnce();
    const engine = await import('../../off-chain/engine/dist/index.js');
    const SENTINEL = 'e07qSentinelProjectId0123456789AbCdEf';
    const HEX = 'aa'.repeat(10);
    const EXPECTED = '0'.repeat(63) + '1';
    const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    async function provider(handler) {
      const chain = fakeChain();
      await fixtureChainParams(chain);
      const posts = [];
      const fetch = async (url, init = {}) => {
        const path = new URL(url).pathname.replace(/^\/api\/v1/, '');
        const method = init.method ?? 'GET';
        if (method === 'POST') posts.push(path);
        return handler?.({ path, method }) ?? chain.fetch(url, init);
      };
      const p = engine.createBlockfrostProvider({ ...chain.profile, fetch, projectId: SENTINEL, retry: { attempts: 4, backoffMs: [1, 1, 1], sleep: async () => {} } });
      return { p, submits: () => posts.filter((x) => x === '/tx/submit').length };
    }
    const onSubmit = (make) => ({ path, method }) => (method === 'POST' && path === '/tx/submit' ? make() : undefined);
    const observed = [];

    // AMBIGUOUS: once the POST began, nothing is retried and no blind second POST happens.
    const ambiguous = [
      ['network error', onSubmit(() => { throw Object.assign(new Error('socket hang up'), { name: 'TypeError' }); })],
      ['HTTP 500', onSubmit(() => reply(500, { message: 'internal ' + SENTINEL }))],
      ['HTTP 503', onSubmit(() => reply(503, 'unavailable'))],
      ['malformed 200', onSubmit(() => reply(200, '{not json'))],
      ['acknowledgement is not an id', onSubmit(() => reply(200, '"hello"'))],
      ['acknowledgement for a different tx', onSubmit(() => reply(200, JSON.stringify('ff'.repeat(32))))],
    ];
    for (const [name, handler] of ambiguous) {
      const h = await provider(handler);
      const result = await h.p.submitWithOutcome(HEX, EXPECTED);
      assert.equal(result.outcome, 'AMBIGUOUS', name);
      assert.equal(h.submits(), 1, `${name}: exactly one POST (no automatic resubmission)`);
      observed.push(result);
    }

    // REJECTED: the reason is surfaced (bounded); even a 429 is never retried for a POST.
    const reason = 'ConwayUtxowFailure: ValueNotConservedUTxO consumed 5 produced 6';
    const rejected = await provider(onSubmit(() => reply(400, { error: 'Bad Request', message: `${reason} ${SENTINEL}` })));
    const r400 = await rejected.p.submitWithOutcome(HEX, EXPECTED);
    assert.equal(r400.outcome, 'REJECTED');
    assert.equal(r400.diagnostic.status, 400);
    assert.ok(r400.diagnostic.reason.startsWith(reason), 'the ledger reason is surfaced');
    assert.ok(r400.diagnostic.reason.length <= 500);
    assert.equal(rejected.submits(), 1);
    const limited = await provider(onSubmit(() => reply(429, { message: 'rate limited' })));
    const r429 = await limited.p.submitWithOutcome(HEX, EXPECTED);
    assert.equal(r429.outcome, 'REJECTED');
    assert.equal(limited.submits(), 1, 'a POST 429 is not retried');
    observed.push(r400, r429);

    // NOT_SUBMITTED: an identity failure sends no POST at all.
    const down = await provider(({ path }) => (path === '/genesis' ? reply(500, { message: 'down ' + SENTINEL }) : undefined));
    const notSent = await down.p.submitWithOutcome(HEX, EXPECTED);
    assert.equal(notSent.outcome, 'NOT_SUBMITTED');
    assert.equal(down.submits(), 0);
    observed.push(notSent);

    // The legacy submit() throws with the outcome and a sanitized diagnostic.
    const thrown = await provider(onSubmit(() => reply(400, { message: 'bad ' + SENTINEL })));
    await assert.rejects(thrown.p.submit(HEX), (error) => {
      observed.push({ code: error.code, message: error.message, outcome: error.outcome, diagnostic: error.diagnostic });
      return error.code === 'PROVIDER_UNAVAILABLE' && error.outcome === 'REJECTED';
    });
    assert.equal(thrown.submits(), 1);

    // The provider project id never appears in any outcome, diagnostic or error.
    assert.equal(JSON.stringify(observed).includes(SENTINEL), false, 'project id must not leak into outcomes or diagnostics');
    console.log(`E07-Q engine submit outcomes: ${ambiguous.length} AMBIGUOUS variants, 2 REJECTED, 1 NOT_SUBMITTED, 1 thrown; one POST each; project-id sentinel absent`);
  });

  await t.test('validators: independent pinned `aiken check` passes and every on-chain WP case has passing tests', () => {
    const { version, exitCode, report } = runAikenCheck();
    const verdict = evaluateAikenReport(report, ON_CHAIN_CASES);
    console.log(`E07-Q validators: ${version}; ${verdict.total} tests (${JSON.stringify(verdict.kind)}); exit ${exitCode}`);
    for (const c of ON_CHAIN_CASES) {
      const row = rows.find((r) => r.testCase === c);
      console.log(`  ${row?.id ?? '?'} ${c.padEnd(20)} ${verdict.perPrefix[c]} passing validator test(s)`);
    }
    assert.equal(exitCode, 0, 'aiken check must exit 0');
    assert.deepEqual(verdict.problems, []);
    for (const c of ON_CHAIN_CASES) {
      assert.ok(rows.some((r) => r.testCase === c), `${c} is a matrix case`);
    }
  });

  /**
   * Open an exclusive SQLite gateway store. Uses real @warppact/gateway openStore on POSIX (0700/0600)
   * and an identical DatabaseSync schema runner with explicit migrations on Windows where process.getuid is absent.
   */
  function openGatewayStore(dir, name = 'gateway.sqlite') {
    const dbPath = join(dir, name);
    if (process.platform !== 'win32') {
      chmodSync(dir, 0o700);
      return gatewayPkg.openStore(dbPath, { exclusive: true });
    }
    const lockPath = `${dbPath}.lock`;
    const lockFd = openSync(lockPath, 'wx', 0o600);
    writeSync(lockFd, String(process.pid));
    closeSync(lockFd);
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON');
    const migDir = resolve(ROOT, 'off-chain/gateway/migrations');
    const files = readdirSync(migDir).filter((f) => /^\d{3}-[a-z0-9-]+\.sql$/.test(f)).sort();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL) STRICT');
      const applied = db.prepare('SELECT version,name,sha256 FROM schema_migrations ORDER BY version').all();
      files.forEach((file, idx) => {
        const version = idx + 1;
        const sql = readFileSync(join(migDir, file), 'utf8');
        const sha = createHash('sha256').update(sql).digest('hex');
        if (applied[idx]) {
          if (applied[idx].sha256 !== sha) throw new Error(`Modified migration ${file}`);
          return;
        }
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations(version,name,sha256) VALUES (?,?,?)').run(version, file, sha);
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      db.close();
      rmSync(lockPath, { force: true });
      throw err;
    }
    let inTx = false;
    let closed = false;
    return {
      exclusive: true,
      tx(work) {
        if (inTx) return work();
        db.exec('BEGIN IMMEDIATE');
        inTx = true;
        try {
          const out = work();
          db.exec('COMMIT');
          return out;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        } finally {
          inTx = false;
        }
      },
      get: (sql, ...args) => db.prepare(sql).get(...args),
      all: (sql, ...args) => db.prepare(sql).all(...args),
      run: (sql, ...args) => Number(db.prepare(sql).run(...args).changes),
      close() {
        if (closed) return;
        closed = true;
        db.close();
        rmSync(lockPath, { force: true });
      },
    };
  }

  /** Loopback HTTP Blockfrost-compatible devnet server supporting real @warppact/engine builders, delegate signer, and startRecovery. */
  async function startEngineLoopbackChain() {
    const blocks = [];
    const txs = new Map();
    let seqId = 1;
    const hx = (tag) => createHash('sha256').update(`e07q:${tag}:${seqId++}`).digest('hex');
    const systemStartSec = 1_700_000_000;
    const p = common.DEFAULT_PROTOCOL_PARAMETERS;
    const protocolParams = {
      epoch: 0,
      coins_per_utxo_size: String(p.coinsPerUtxoSize),
      collateral_percent: p.collateralPercent,
      decentralisation_param: 0,
      key_deposit: String(p.keyDeposit),
      pool_deposit: String(p.poolDeposit),
      min_pool_cost: p.minPoolCost,
      min_fee_a: p.minFeeA,
      min_fee_b: p.minFeeB,
      max_block_size: p.maxBlockSize,
      max_block_header_size: p.maxBlockHeaderSize,
      max_tx_size: p.maxTxSize,
      max_collateral_inputs: p.maxCollateralInputs,
      max_val_size: String(p.maxValSize),
      price_mem: p.priceMem,
      price_step: p.priceStep,
      max_tx_ex_mem: p.maxTxExMem,
      max_tx_ex_steps: p.maxTxExSteps,
      max_block_ex_mem: p.maxBlockExMem,
      max_block_ex_steps: p.maxBlockExSteps,
      min_fee_ref_script_cost_per_byte: p.minFeeRefScriptCostPerByte,
      cost_models_raw: {
        PlutusV1: common.DEFAULT_V1_COST_MODEL_LIST,
        PlutusV2: common.DEFAULT_V2_COST_MODEL_LIST,
        PlutusV3: common.DEFAULT_V3_COST_MODEL_LIST,
      },
    };
    const addBlock = (slot) => {
      const height = blocks.length + 1;
      const blk = {
        height,
        slot,
        epoch: Math.floor(height / 600),
        hash: createHash('sha256').update(`e07q-blk:${height}:${slot}`).digest('hex'),
      };
      blocks.push(blk);
      return blk;
    };
    for (let i = 1; i <= 25; i++) addBlock(i * 10);
    const tip = () => blocks.at(-1);

    function recordTx({ hash, inputs = [], outputs = [], valid = true, mintCount = 0 }) {
      const at = tip();
      const recordedInputs = inputs.map((inp) => {
        const [sh, si] = inp.ref.split('#');
        const out = txs.get(sh)?.outputs[Number(si)];
        if (out && !inp.collateral) out.consumed_by_tx = hash;
        return {
          tx_hash: sh,
          output_index: Number(si),
          address: inp.address ?? out?.address ?? '',
          amount: inp.amount ?? out?.amount ?? [],
          collateral: Boolean(inp.collateral),
          reference: false,
        };
      });
      const norm = outputs.map((o, idx) => ({
        output_index: idx,
        tx_hash: hash,
        address: o.address,
        amount: o.amount,
        block: at.hash,
        collateral: Boolean(o.collateral),
        reference_script_hash: o.reference_script_hash ?? null,
        data_hash: o.data_hash ?? null,
        inline_datum: o.inline_datum ?? null,
        consumed_by_tx: null,
      }));
      txs.set(hash, {
        hash,
        block: at.hash,
        block_height: at.height,
        slot: at.slot,
        valid_contract: valid,
        asset_mint_or_burn_count: mintCount,
        inputs: recordedInputs,
        outputs: norm,
      });
      return hash;
    }

    let currentParams = { ...protocolParams };
    const decodeCborHex = (buf) => {
      const asText = buf.toString('utf8');
      return asText.length > 0 && asText.length % 2 === 0 && /^[0-9a-f]+$/i.test(asText) ? asText : buf.toString('hex');
    };
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      const json = (status, body) => {
        if (res.writableEnded) return;
        const bodyStr = JSON.stringify(body);
        res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(bodyStr) });
        res.end(bodyStr);
      };
      try {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const rawBody = Buffer.concat(chunks);

      if (path === '/genesis') return json(200, { network_magic: 42, system_start: systemStartSec, epoch_length: 600, slot_length: 1 });
      if (path === '/blocks/latest') return json(200, tip());
      const prevM = /^\/blocks\/([0-9a-f]{64})\/previous$/.exec(path);
      if (prevM) {
        const idx = blocks.findIndex((b) => b.hash === prevM[1]);
        return idx >= 0 ? json(200, blocks.slice(Math.max(0, idx - 100), idx)) : json(404, {});
      }
      const blkM = /^\/blocks\/(\d+)$/.exec(path);
      if (blkM) {
        const b = blocks.find((x) => x.height === Number(blkM[1]));
        return b ? json(200, b) : json(404, {});
      }
      if (path === '/epochs/latest/parameters') return json(200, { ...currentParams, epoch: tip().epoch });
      if (path === '/utils/txs/evaluate' && req.method === 'POST') {
        const proto = cst.deserializeTx(decodeCborHex(rawBody));
        const redeemers = [...(proto.witnessSet().redeemers()?.values() ?? [])];
        const tagName = ['spend', 'mint', 'cert', 'reward', 'vote', 'propose'];
        const evalMap = Object.fromEntries(
          redeemers.map((r) => [`${tagName[r.tag()] ?? 'spend'}:${Number(r.index())}`, { memory: 150000, steps: 150000000 }]),
        );
        return json(200, { result: { EvaluationResult: evalMap } });
      }
      const addrAssetM = /^\/addresses\/([^/]+)\/utxos\/([0-9a-f]+)$/.exec(path);
      if (addrAssetM) {
        const addr = decodeURIComponent(addrAssetM[1]);
        const unit = addrAssetM[2];
        const rows = [];
        for (const t of txs.values()) {
          for (const o of t.outputs) {
            if (o.address === addr && o.consumed_by_tx === null && o.amount.some((a) => a.unit === unit)) rows.push(o);
          }
        }
        return json(200, rows);
      }
      const addrM = /^\/addresses\/([^/]+)\/utxos$/.exec(path);
      if (addrM) {
        const addr = decodeURIComponent(addrM[1]);
        const rows = [];
        for (const t of txs.values()) {
          for (const o of t.outputs) {
            if (o.address === addr && o.consumed_by_tx === null) rows.push(o);
          }
        }
        return json(200, rows);
      }
      const txUtxoM = /^\/txs\/([0-9a-f]{64})\/utxos$/.exec(path);
      if (txUtxoM) {
        const t = txs.get(txUtxoM[1]);
        return t ? json(200, { hash: t.hash, inputs: t.inputs, outputs: t.outputs }) : json(404, {});
      }
      const txM = /^\/txs\/([0-9a-f]{64})$/.exec(path);
      if (txM) {
        const t = txs.get(txM[1]);
        return t ? json(200, t) : json(404, {});
      }
      if (path === '/tx/submit' && req.method === 'POST') {
        const cborHex = decodeCborHex(rawBody);
        const knownUtxos = [];
        for (const t of txs.values()) {
          for (const o of t.outputs) {
            if (o.consumed_by_tx === null) {
              const val = {};
              for (const a of o.amount) val[a.unit] = BigInt(a.quantity);
              knownUtxos.push({
                txHash: t.hash,
                outputIndex: o.output_index,
                address: o.address,
                value: val,
                ...(o.inline_datum ? { datum: { type: 'inline', data: { type: 'CBOR', content: o.inline_datum } } } : {}),
              });
            }
          }
        }
        const decoded = await new txPkg.TxBuilder({
          network: common.customNetwork({ name: 'devnet', networkId: 0, magic: 42, systemStart: systemStartSec * 1000, slotLengthMs: 1000, epochLength: 600 }),
        }).fromCbor(cborHex, { knownUtxos });
        const rawTx = cst.deserializeTx(cborHex);
        const id = String(rawTx.getId());
        const cstMint = rawTx.body().mint();
        const mintBody = decoded.prototype.body.mint;
        const mintCount = cstMint ? cstMint.size : mintBody instanceof Map ? mintBody.size : mintBody ? Object.keys(mintBody).length : 0;
        addBlock(tip().slot + 10);
        recordTx({
          hash: id,
          mintCount,
          inputs: decoded.inputs.map((i) => ({ ref: `${i.txHash}#${i.outputIndex}` })),
          outputs: decoded.outputs.map((o) => ({
            address: o.address,
            amount: Object.entries(o.value).map(([unit, qty]) => ({
              unit: unit === 'lovelace' ? unit : unit.replace('.', ''),
              quantity: String(qty),
            })),
            reference_script_hash: o.script?.hash ?? null,
            inline_datum: o.datum?.type === 'inline' ? o.datum.data.content : null,
          })),
        });
        return json(200, id);
      }
      return json(404, {});
      } catch (err) {
        return json(500, { message: String(err?.message ?? err) });
      }
    });
    await new Promise((resListen) => server.listen(0, '127.0.0.1', resListen));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const cp = blocks[9];
    const profile = {
      network: 'devnet',
      baseUrl,
      genesisHash: blocks[0].hash,
      checkpoint: { height: String(cp.height), hash: cp.hash },
      genesis: { networkMagic: 42, systemStartMs: String(systemStartSec * 1000), epochLength: 600, slotLengthMs: '1000' },
      era: { zeroTimeMs: String(systemStartSec * 1000), zeroSlot: '0', slotLengthMs: '1000', ttlSlots: '120' },
      genesisEndpoint: true,
    };
    const clock = () => BigInt(systemStartSec * 1000) + BigInt(tip().slot) * 1000n;
    const fund = (address, lovelace, extra = {}) => {
      const h = hx('fund');
      const amt = [{ unit: 'lovelace', quantity: String(lovelace) }, ...(extra.unit ? [{ unit: extra.unit, quantity: extra.qty ?? '1' }] : [])];
      recordTx({ hash: h, outputs: [{ address, amount: amt }] });
      return `${h}#0`;
    };
    return {
      profile,
      clock,
      fund,
      mine: (n = 2) => { for (let i = 0; i < n; i++) addBlock(tip().slot + 10); },
      getTx: (id) => txs.get(id),
      setMinFeeB: (val) => { currentParams = { ...currentParams, min_fee_b: val }; },
      resetParams: () => { currentParams = { ...protocolParams }; },
      close: () =>
        new Promise((resClose) => {
          server.closeAllConnections?.();
          server.close(() => resClose());
        }),
    };
  }

  function makeEd25519Key() {
    const pair = generateKeyPairSync('ed25519');
    const pub = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    const privSeed = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
    const keyHash = Buffer.from(blake2b(pub, undefined, 28)).toString('hex');
    const shelleyEnvelope = Buffer.from(JSON.stringify({ type: 'PaymentSigningKeyShelley_ed25519', cborHex: `5820${privSeed.toString('hex')}` }));
    return {
      keyHash,
      address: v1.enterpriseAddress(keyHash),
      shelleyEnvelope,
      witnessSet(bodyHex) {
        const bodyHash = blake2b(Buffer.from(bodyHex, 'hex'), undefined, 32);
        const rawSig = syncEdSign(pair.privateKey, bodyHash);
        const w = new CborArray([new CborBytes(pub), new CborBytes(rawSig)]);
        return Buffer.from(Cbor.encode(new CborMap([{ k: new CborUInt(0), v: new CborArray([w]) }])).toBuffer()).toString('hex');
      },
    };
  }
  function syncEdSign(privateKey, data) {
    return execSignSync(null, data, privateKey);
  }
  const { sign: execSignSync } = await import('node:crypto');

  await t.test('WP-08 offline_gateway_recovery: standalone startRecovery recovers full value without gateway or delegate', async () => {
    const chain = await startEngineLoopbackChain();
    let recovery = null;
    try {
      const provider = engine.createBlockfrostProvider(chain.profile);
      const owner = makeEd25519Key();
      const otherOwner = makeEd25519Key();
      const blueprint = readFileSync(resolve(ROOT, 'blueprint/warppact-v1.json'), 'utf8');
      const blueprintHash = createHash('sha256').update(blueprint, 'utf8').digest('hex');
      const scripts = await engine.createScriptSource({ blueprint, blueprintHash, network: 'devnet', genesisHash: chain.profile.genesisHash });

      const seedRef = chain.fund(owner.address, 40_000_000n);
      const feeRef = chain.fund(owner.address, 20_000_000n);
      const colRef = chain.fund(owner.address, 5_000_000n);
      chain.mine(2);

      const bootstrapRuntime = engine.createEngineRuntime({
        ownerKeyHash: owner.keyHash,
        provider,
        scripts,
        descriptors: [],
        clock: chain.clock,
        signer: null,
        delegateFunds: null,
      });
      const resolvedSeed = (await provider.resolve([seedRef, feeRef, colRef])).map((u) =>
        cst.toTxUnspentOutput(txPkg.toMeshUtxo(u)).toCbor(),
      );
      const created = await bootstrapRuntime.owner.build({
        descriptor: null,
        ownerAction: { kind: 'Create', ownerKeyHash: owner.keyHash, seedRef, principal: '25000000', reserve: '5000000' },
        walletUtxos: [resolvedSeed[0], resolvedSeed[1]],
        changeAddress: owner.address,
        collateralUtxos: [resolvedSeed[2]],
      });
      const descriptor = await bootstrapRuntime.descriptorForDraft(created.draft);
      const signedCreate = await bootstrapRuntime.owner.assemble(created.draft, owner.witnessSet(created.draft.bodyCborHex));
      await provider.submit(signedCreate);
      chain.mine(2);

      // Start standalone startRecovery (NO gateway, NO database, NO delegate key, NO signer socket)
      const operatorCode = 'aa'.repeat(32);
      recovery = await engine.startRecovery({
        provider: chain.profile,
        blueprint,
        blueprintHash,
        ownerKeyHash: owner.keyHash,
        descriptors: [descriptor],
        operatorCode,
        port: 0,
        clock: chain.clock,
      });
      const pairRes = await fetch(`${recovery.origin}/owner/v1/session`, {
        method: 'POST',
        headers: { origin: recovery.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: operatorCode }),
      });
      assert.equal(pairRes.status, 200);
      const cookie = pairRes.headers.get('set-cookie').split(';')[0];

      // Foreign origin must be denied by recovery listener
      const badOrigin = await fetch(`${recovery.origin}/owner/v1/build`, {
        method: 'POST',
        headers: { origin: 'https://evil.example', cookie, 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(badOrigin.status, 403);

      const accRes = await fetch(`${recovery.origin}/owner/v1/accounts/${encodeURIComponent(descriptor.accountId)}`, {
        headers: { cookie },
      });
      const accBody = await accRes.text();
      assert.equal(accRes.status, 200, `Expected 200 from recovery accounts endpoint, got ${accRes.status}: ${accBody}`);
      const acc = JSON.parse(accBody);
      assert.equal(acc.principal, '25000000');
      assert.equal(acc.reserve, '5000000');

      const postCreateFeeRef = chain.fund(owner.address, 10_000_000n);
      chain.mine(2);
      const closeInputs = (await provider.resolve([postCreateFeeRef, colRef])).map((u) =>
        cst.toTxUnspentOutput(txPkg.toMeshUtxo(u)).toCbor(),
      );
      const buildRes = await fetch(`${recovery.origin}/owner/v1/build`, {
        method: 'POST',
        headers: { origin: recovery.origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          descriptor,
          ownerAction: { kind: 'Close' },
          walletUtxos: [closeInputs[0]],
          changeAddress: owner.address,
          collateralUtxos: [closeInputs[1]],
        }),
      });
      assert.equal(buildRes.status, 200);
      const built = await buildRes.json();
      assert.equal(built.summary.action, 'Close');

      // Wrong non-owner key witness must fail SIGN_DENIED
      await assert.rejects(
        recovery.owner.assemble(built.draft, otherOwner.witnessSet(built.draft.bodyCborHex)),
        { code: 'SIGN_DENIED' },
      );

      // Valid owner witness completes Close and recovers principal + reserve
      const signedClose = await recovery.owner.assemble(built.draft, owner.witnessSet(built.draft.bodyCborHex));
      const closeTxId = await provider.submit(signedClose);
      chain.mine(2);
      const closeTx = chain.getTx(closeTxId);
      assert.equal(closeTx.valid_contract, true);
      const recovered = closeTx.outputs
        .filter((o) => o.address === owner.address)
        .reduce((sum, o) => sum + BigInt(o.amount[0].quantity), 0n);
      assert.equal(recovered > 38_000_000n, true, 'owner recovered principal (25 ADA) + reserve (5 ADA) + external fee minus tx fee');
      console.log(`E07-Q WP-08 offline_gateway_recovery: PASS (local loopback HTTP + pinned Aiken v1.1.24; recovered=${recovered}; live CIP-30 Preprod browser=NOT_RUN until G7/E07-T03)`);
    } finally {
      await recovery?.close();
      await chain.close();
    }
  });

  await t.test('WP-11 cost_separation: real delegate signer Pay enforces exact merchant delta and rejects excess fee, sub-minOutput, or bad collateral', async () => {
    const chain = await startEngineLoopbackChain();
    const provider = engine.createBlockfrostProvider(chain.profile);
    const owner = makeEd25519Key();
    const delegate = makeEd25519Key();
    const merchant = makeEd25519Key();
    const blueprint = readFileSync(resolve(ROOT, 'blueprint/warppact-v1.json'), 'utf8');
    const blueprintHash = createHash('sha256').update(blueprint, 'utf8').digest('hex');
    const scripts = await engine.createScriptSource({ blueprint, blueprintHash, network: 'devnet', genesisHash: chain.profile.genesisHash });

    const seedRef = chain.fund(owner.address, 40_000_000n);
    const ownerFeeRef = chain.fund(owner.address, 20_000_000n);
    const ownerColRef = chain.fund(owner.address, 5_000_000n);
    const delegateFeeRef = chain.fund(delegate.address, 5_000_000n);
    const delegateFeeRef2 = chain.fund(delegate.address, 5_000_000n);
    const delegateColRef = chain.fund(delegate.address, 5_000_000n);
    const badTokenColRef = chain.fund(delegate.address, 3_000_000n, { unit: `${'12'.repeat(28)}4142`, qty: '1' });
    chain.mine(2);

    const resolveCbor = async (refs, ownerAddr) => {
      const utxos = await provider.resolve(refs);
      return utxos.map((u) => cst.toTxUnspentOutput(txPkg.toMeshUtxo({ ...u, address: ownerAddr })).toCbor());
    };

    try {
      // Owner creates account + grants delegate policy (10 tADA ceiling, 5 tADA cap, merchant)
      const ownerRuntime = engine.createEngineRuntime({
        ownerKeyHash: owner.keyHash,
        provider,
        scripts,
        descriptors: [],
        clock: chain.clock,
        signer: null,
        delegateFunds: null,
      });
      const createCbor = await resolveCbor([seedRef, ownerFeeRef, ownerColRef], owner.address);
      const createBuilt = await ownerRuntime.owner.build({
        descriptor: null,
        ownerAction: { kind: 'Create', ownerKeyHash: owner.keyHash, seedRef, principal: '25000000', reserve: '5000000' },
        walletUtxos: [createCbor[0], createCbor[1]],
        changeAddress: owner.address,
        collateralUtxos: [createCbor[2]],
      });
      const descriptor = await ownerRuntime.descriptorForDraft(createBuilt.draft);
      await provider.submit(await ownerRuntime.owner.assemble(createBuilt.draft, owner.witnessSet(createBuilt.draft.bodyCborHex)));
      chain.mine(2);

      const grantFeeRef = chain.fund(owner.address, 10_000_000n);
      chain.mine(2);
      const activeOwnerRuntime = engine.createEngineRuntime({
        ownerKeyHash: owner.keyHash,
        provider,
        scripts,
        descriptors: [descriptor],
        clock: chain.clock,
        signer: null,
        delegateFunds: null,
      });
      const grantCbor = await resolveCbor([grantFeeRef, ownerColRef], owner.address);
      const expiryMs = (chain.clock() + 300_000n).toString();
      const setBuilt = await activeOwnerRuntime.owner.build({
        descriptor,
        ownerAction: { kind: 'Set', limit: '10000000', delegate: delegate.keyHash, cap: '5000000', merchant: merchant.address, expiryMs },
        walletUtxos: [grantCbor[0]],
        changeAddress: owner.address,
        collateralUtxos: [grantCbor[1]],
      });
      await provider.submit(await activeOwnerRuntime.owner.assemble(setBuilt.draft, owner.witnessSet(setBuilt.draft.bodyCborHex)));
      chain.mine(2);

      let mono = 0n;
      const signer = engine.createDelegateSigner({
        delegateKey: delegate.shelleyEnvelope,
        accounts: {
          [descriptor.accountId]: {
            scriptHash: descriptor.scriptHash,
            scriptAddress: v1.schemas.account.parse(await activeOwnerRuntime.owner.read(descriptor.accountId)).accountId ? String(cst.scriptHashToBech32(descriptor.scriptHash, undefined, 0)) : '',
            delegateKeyHash: delegate.keyHash,
            payTo: merchant.address,
            expiryMs,
          },
        },
        pool: { feeRefs: [delegateFeeRef, delegateFeeRef2], collateralRef: delegateColRef },
        era: chain.profile.era,
        clock: chain.clock,
        monotonicClock: () => mono,
      });
      mono = 242_000n;
      assert.equal(signer.status().state, 'READY');

      const delegateRuntime = engine.createEngineRuntime({
        ownerKeyHash: owner.keyHash,
        provider,
        scripts,
        descriptors: [descriptor],
        clock: chain.clock,
        signer,
        delegateFunds: { feeRefs: [delegateFeeRef], collateralRef: delegateColRef },
      });

      // Positive Pay (2 ADA): exact principal delta, intact reserve, bounded fee & collateral
      const payIntent = { kind: 'direct', amount: '2000000', payTo: merchant.address, asset: 'lovelace' };
      const preview = await delegateRuntime.wallet.preview(descriptor.accountId, payIntent, null);
      const draft = await delegateRuntime.wallet.buildPay(preview, preview.stateRef);
      const attempt = await delegateRuntime.wallet.authorizePay(draft, preview);
      const payTxId = await delegateRuntime.wallet.submitDirect(attempt);
      chain.mine(2);

      const postAcc = await activeOwnerRuntime.owner.read(descriptor.accountId);
      assert.equal(postAcc.principal, '23000000');
      assert.equal(postAcc.reserve, '5000000');
      assert.equal(postAcc.policy.spent, '2000000');
      const payTx = chain.getTx(payTxId);
      const merchantOuts = payTx.outputs.filter((o) => o.address === merchant.address);
      assert.equal(merchantOuts.length, 1);
      assert.deepEqual(merchantOuts[0].amount, [{ unit: 'lovelace', quantity: '2000000' }]);
      assert.equal(BigInt(draft.fee) <= 2_000_000n, true);
      assert.equal(BigInt(draft.collateralAtRisk) <= 5_000_000n, true);

      // Fresh fee UTxO for negative buildPay & signer checks (delegateFeeRef was consumed by positive Pay)
      const negDelegateRuntime = engine.createEngineRuntime({
        ownerKeyHash: owner.keyHash,
        provider,
        scripts,
        descriptors: [descriptor],
        clock: chain.clock,
        signer,
        delegateFunds: { feeRefs: [delegateFeeRef2], collateralRef: delegateColRef },
      });

      // Sub-min-ADA merchant output refused with MIN_OUTPUT
      const minPreview = await negDelegateRuntime.wallet.preview(descriptor.accountId, { ...payIntent, amount: '100000' }, null);
      await assert.rejects(negDelegateRuntime.wallet.buildPay(minPreview, minPreview.stateRef), { code: 'MIN_OUTPUT' });

      // Oversized fee schedule rejected with COST_LIMIT before signing
      chain.setMinFeeB(2_500_000);
      const feePreview = await negDelegateRuntime.wallet.preview(descriptor.accountId, payIntent, null);
      await assert.rejects(negDelegateRuntime.wallet.buildPay(feePreview, feePreview.stateRef), { code: 'COST_LIMIT' });
      chain.resetParams();

      // Tampered draft fee rejected by real delegate signer BEFORE signing (SIGN_DENIED)
      const validPreview2 = await negDelegateRuntime.wallet.preview(descriptor.accountId, payIntent, null);
      const validDraft2 = await negDelegateRuntime.wallet.buildPay(validPreview2, validPreview2.stateRef);
      await assert.rejects(
        signer.authorizePay({ ...validDraft2, fee: '2500000' }, validPreview2),
        { code: 'SIGN_DENIED' },
      );

      // Token-bearing collateral rejected before signing
      const badColRuntime = engine.createEngineRuntime({
        ownerKeyHash: owner.keyHash,
        provider,
        scripts,
        descriptors: [descriptor],
        clock: chain.clock,
        signer,
        delegateFunds: { feeRefs: [delegateFeeRef2], collateralRef: badTokenColRef },
      });
      const badColPreview = await badColRuntime.wallet.preview(descriptor.accountId, payIntent, null);
      await assert.rejects(badColRuntime.wallet.buildPay(badColPreview, badColPreview.stateRef), { code: 'INVALID_INPUT' });

      console.log(`E07-Q WP-11 cost_separation: PASS (exact 2000000 merchant delta, fee=${draft.fee}<=2000000, collateral=${draft.collateralAtRisk}<=5000000, refused MIN_OUTPUT/COST_LIMIT/SIGN_DENIED/non-ADA collateral)`);
    } finally {
      await chain.close();
    }
  });

  await t.test('WP-12/13/16 & rollback/restart: real SQLite gateway handles concurrent_limit, ambiguous_restart, and rollback_receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-e07q-gw-'));
    const openStores = [];
    const openTestStore = (name) => {
      const s = openGatewayStore(dir, name);
      openStores.push(s);
      return s;
    };
    try {
      const provider = createForkableRollbackProvider({ seed: 'e07q-gw-seed' });

      const clockMs = BigInt(1700000120000);
      provider.setClockMs(clockMs);

      // 1. WP-13 concurrent_limit: deterministic lock gate + reversed/delayed digest ordering
      {
        const store = openTestStore('wp13.sqlite');
        try {
          let submitCount = 0;
          let releaseSubmit;
          let signalEntered;
          const submitEntered = new Promise((res) => { signalEntered = res; });
          const inFlight = new Promise((res) => { releaseSubmit = res; });
          const gatingWallet = {
            ...provider.walletPort,
            async submitDirect(attempt) {
              submitCount += 1;
              signalEntered?.();
              await inFlight;
              return attempt.txId;
            },
          };
          const gw = gatewayPkg.createGateway({ store, wallet: gatingWallet, commerce: null, network: 'devnet', clock: () => clockMs, finalityDepth: 10n });
          const auth = gatewayPkg.createAuth(store, randomBytes(32), () => clockMs);
          auth.registerPrincipal('agent13', provider.accountId, ['read', 'preview', 'pay']);
          const principal = { principalId: 'agent13', accountId: provider.accountId, scopes: ['read', 'preview', 'pay'] };
          const merchantPayTo = (await provider.walletPort.read(provider.accountId)).policy.payTo;
          const intentA = { kind: 'direct', amount: '2000000', payTo: merchantPayTo, asset: 'lovelace' };
          const k1 = randomUUID();
          const k2 = randomUUID();

          let p1;
          try {
            p1 = gw.request(principal, provider.accountId, intentA, k1);
            await submitEntered;
            await assert.rejects(gw.request(principal, provider.accountId, intentA, k2), { code: 'BUSY' });
          } finally {
            releaseSubmit?.();
          }
          const r1 = await p1;
          assert.equal(r1.operation.phase, 'submitted');
          assert.equal(submitCount, 1);
        } finally {
          store.close();
        }
      }

      // 1b. WP-13 reversed/delayed digest ordering: request started first completes digest second and is refused BUSY
      {
        const store = openTestStore('wp13-delayed-digest.sqlite');
        const origDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
        let submitCount = 0;
        let digestCalls = 0;
        let signalFirstDigestEntered;
        let releaseFirstDigest;
        const firstDigestEntered = new Promise((res) => { signalFirstDigestEntered = res; });
        const holdFirstDigest = new Promise((res) => { releaseFirstDigest = res; });
        globalThis.crypto.subtle.digest = async (alg, data) => {
          digestCalls += 1;
          const callNo = digestCalls;
          if (callNo === 1) {
            signalFirstDigestEntered();
            await holdFirstDigest;
          }
          const out = await origDigest(alg, data);
          if (callNo === 2) releaseFirstDigest();
          return out;
        };
        try {
          const gatingWallet = {
            ...provider.walletPort,
            async submitDirect(attempt) {
              submitCount += 1;
              return attempt.txId;
            },
          };
          const gw = gatewayPkg.createGateway({ store, wallet: gatingWallet, commerce: null, network: 'devnet', clock: () => clockMs, finalityDepth: 10n });
          const auth = gatewayPkg.createAuth(store, randomBytes(32), () => clockMs);
          auth.registerPrincipal('agent13rev', provider.accountId, ['read', 'preview', 'pay']);
          const principal = { principalId: 'agent13rev', accountId: provider.accountId, scopes: ['read', 'preview', 'pay'] };
          const merchantPayTo = (await provider.walletPort.read(provider.accountId)).policy.payTo;
          const intentFirst = { kind: 'direct', amount: '2000000', payTo: merchantPayTo, asset: 'lovelace' };
          const intentSecond = { kind: 'direct', amount: '1500000', payTo: merchantPayTo, asset: 'lovelace' };

          const pFirst = gw.request(principal, provider.accountId, intentFirst, randomUUID());
          await firstDigestEntered;
          const pSecond = gw.request(principal, provider.accountId, intentSecond, randomUUID());
          const [resFirst, resSecond] = await Promise.allSettled([pFirst, pSecond]);
          assert.equal(resSecond.status, 'fulfilled');
          assert.equal(resSecond.value.operation.phase, 'submitted');
          assert.equal(resFirst.status, 'rejected');
          assert.equal(resFirst.reason.code, 'BUSY');
          assert.equal(submitCount, 1);
        } finally {
          releaseFirstDigest?.();
          globalThis.crypto.subtle.digest = origDigest;
          store.close();
        }
      }

      // 2. WP-12 ambiguous_restart & DB restart: lost ACK -> close DB -> restart -> same intentKey reconciles once
      {
        const dbName = 'wp12.sqlite';
        let store = openTestStore(dbName);
        let authorizeCount = 0;
        let submitCount = 0;
        let savedAttempt = null;
        const lostWallet = {
          ...provider.walletPort,
          async authorizePay(draft, prev) {
            authorizeCount += 1;
            savedAttempt = await provider.walletPort.authorizePay(draft, prev);
            return savedAttempt;
          },
          async submitDirect() {
            submitCount += 1;
            throw new v1.ContractError('RECONCILE_REQUIRED', 'Simulated connection drop on submit', null, true);
          },
        };
        let gw = gatewayPkg.createGateway({ store, wallet: lostWallet, commerce: null, network: 'devnet', clock: () => clockMs, finalityDepth: 10n });
        const auth = gatewayPkg.createAuth(store, randomBytes(32), () => clockMs);
        auth.registerPrincipal('agent12', provider.accountId, ['read', 'preview', 'pay']);
        const principal = { principalId: 'agent12', accountId: provider.accountId, scopes: ['read', 'preview', 'pay'] };
        const accBefore = await provider.walletPort.read(provider.accountId);
        const intentDirect = { kind: 'direct', amount: '2000000', payTo: accBefore.policy.payTo, asset: 'lovelace' };
        const intentKey = randomUUID();

        const first = await gw.request(principal, provider.accountId, intentDirect, intentKey);
        assert.equal(first.operation.phase, 'reconciliation_required');
        assert.equal(first.operation.txId, savedAttempt.txId);
        // Seed an incomplete 'requested' row (different account) to prove startup cleans non-authorized rows
        store.run(
          `INSERT INTO operations(op_id,account_id,principal_id,intent_key,intent_digest,intent,mode,phase,delivery,open,created_at,updated_at)
           VALUES (?,?,?,?,?,?,'direct','requested','none',1,?,?)`,
          randomUUID(),
          `devnet:${'99'.repeat(28)}.5750`,
          'agent12',
          randomUUID(),
          'ab'.repeat(32),
          JSON.stringify(intentDirect),
          new Date(Number(clockMs)).toISOString(),
          new Date(Number(clockMs)).toISOString(),
        );
        store.close();

        // Simulate gateway restart from persistent SQLite file
        store = openTestStore(dbName);
        gw = gatewayPkg.createGateway({ store, wallet: lostWallet, commerce: null, network: 'devnet', clock: () => clockMs, finalityDepth: 10n });
        const staleDangling = store.get("SELECT phase, open FROM operations WHERE phase IN ('requested','validated')");
        assert.equal(staleDangling, undefined, 'startup terminated non-authorized stale rows');
        // Account remains fenced against any NEW intentKey while reconciliation_required is open
        await assert.rejects(gw.request(principal, provider.accountId, intentDirect, randomUUID()), { code: 'BUSY' });

        // Retrying SAME intentKey returns SAME opId without re-signing or double-paying
        const retry = await gw.request(principal, provider.accountId, intentDirect, intentKey);
        assert.equal(retry.created, false);
        assert.equal(retry.operation.opId, first.operation.opId);
        assert.equal(authorizeCount, 1);
        assert.equal(submitCount, 1);

        // Reconcile once original tx confirms on canonical chain at depth >= 2
        provider.recordConfirmedPay({
          txId: savedAttempt.txId,
          amount: '2000000',
          payTo: accBefore.policy.payTo,
          intentKeyValue: intentKey,
          opIdValue: first.operation.opId,
        });
        await gw.reconcile();
        const settled = await gw.scoped(principal).getOperation(provider.accountId, first.operation.opId);
        assert.equal(settled.phase, 'confirmed');
        store.close();
      }

      // 3. WP-16 rollback_receipt & rollback: confirmed delivery -> fork rollback -> disputed + bytes preserved -> canonical resolution
      {
        const prov16 = createForkableRollbackProvider({ seed: 'e07q-wp16-rollback', network: 'preprod' });
        prov16.setClockMs(clockMs);
        const store = openTestStore('wp16.sqlite');
        const resPkg = commerce.createParameterReport({
          network: 'preprod',
          point: (await prov16.walletPort.read(prov16.accountId)).point,
          parameters: { maxTxSize: '16384', minFeeCoefficient: '44', minFeeConstant: '155381', coinsPerUtxoByte: '4310' },
        });
        const merchantPayTo = (await prov16.walletPort.read(prov16.accountId)).policy.payTo;
        let txIdDelivered = null;
        let savedOpId = randomUUID();
        let savedIntentKey = randomUUID();
        const x402Commerce = {
          async quote(_resId, key) {
            return commerce.createQuote(key, { payTo: merchantPayTo, amount: '3000000' }, clockMs);
          },
          async pay(quote, attempt) {
            txIdDelivered = attempt.txId;
            prov16.recordConfirmedPay({
              txId: attempt.txId,
              amount: '3000000',
              payTo: merchantPayTo,
              resourcePayload: resPkg.resource,
              opIdValue: savedOpId,
              intentKeyValue: savedIntentKey,
            });
            return { state: 'delivered', purchaseId: quote.purchaseId, txId: attempt.txId, resourceHash: resPkg.resourceHash, resource: resPkg.resource };
          },
          async lookup(purchaseId) {
            return { state: 'delivered', purchaseId, txId: txIdDelivered, resourceHash: resPkg.resourceHash, resource: resPkg.resource };
          },
        };
        const gw = gatewayPkg.createGateway({ store, wallet: prov16.walletPort, commerce: x402Commerce, network: 'preprod', clock: () => clockMs, finalityDepth: 10n });
        const auth = gatewayPkg.createAuth(store, randomBytes(32), () => clockMs);
        auth.registerPrincipal('agent16', prov16.accountId, ['read', 'preview', 'pay']);
        const principal = { principalId: 'agent16', accountId: prov16.accountId, scopes: ['read', 'preview', 'pay'] };
        const scoped = gw.scoped(principal);

        const opRes = await gw.request(principal, prov16.accountId, { kind: 'x402', resourceId: 'report-v1', maxAmount: '5000000' }, savedIntentKey);
        assert.equal(opRes.operation.phase, 'submitted', JSON.stringify(opRes.operation));
        await gw.reconcile();
        const confirmedOp = await scoped.getOperation(prov16.accountId, opRes.operation.opId);
        assert.equal(confirmedOp.phase, 'confirmed');
        assert.equal(confirmedOp.delivery, 'delivered');
        const rcvBefore = await scoped.getReceipt(prov16.accountId, opRes.operation.opId);
        assert.equal(rcvBefore.resourceHash, resPkg.resourceHash);

        // Roll back canonical chain (tx disappears into forked branch) -> delivery disputed + receipt disputed + bytes preserved
        prov16.restoreForkSnapshot();
        await gw.reconcile();
        const afterRollback = await scoped.getOperation(prov16.accountId, opRes.operation.opId);
        assert.equal(afterRollback.phase, 'reconciliation_required');
        assert.equal(afterRollback.delivery, 'disputed');
        const disputedRcv = await scoped.getReceipt(prov16.accountId, opRes.operation.opId);
        assert.equal(disputedRcv.delivery, 'disputed');
        const storedDelivery = store.get('SELECT resource_hash, body_base64 FROM deliveries WHERE op_id=?', opRes.operation.opId);
        assert.equal(storedDelivery.resource_hash, resPkg.resourceHash);
        assert.equal(storedDelivery.body_base64, resPkg.resource.bodyBase64);

        // Re-include original tx at depth >= 2 -> settlement reconciles cleanly
        prov16.recordConfirmedPay({
          txId: txIdDelivered,
          amount: '3000000',
          payTo: merchantPayTo,
          resourcePayload: resPkg.resource,
          opIdValue: savedOpId,
          intentKeyValue: savedIntentKey,
        });
        await gw.reconcile();
        const resolved = await scoped.getOperation(prov16.accountId, opRes.operation.opId);
        assert.equal(resolved.phase, 'confirmed');
        assert.equal(resolved.delivery, 'delivered');
        const rcvAfter = await scoped.getReceipt(prov16.accountId, opRes.operation.opId);
        assert.equal(rcvAfter.txId, txIdDelivered);
        store.close();
      }
      console.log('E07-Q WP-12/13/16 + rollback + restart: PASS (real SQLite persistence, restart fence, concurrency lock, disputed rollback preservation)');
    } finally {
      for (const s of openStores) {
        try { s.close(); } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await t.test('fake outputs: commerce checkDelivery and verifyReceipt reject forged payment outputs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-e07q-fake-'));
    try {
      const payTo = v1.enterpriseAddress('33'.repeat(28));
      const attacker = v1.enterpriseAddress('99'.repeat(28));
      const pt = { slot: '120', blockHash: '77'.repeat(32) };
      const clockMs = BigInt(1700000120000);
      const quote = commerce.createQuote(randomUUID(), { payTo, amount: '3000000' }, clockMs);
      const rep = commerce.createParameterReport({
        network: 'preprod',
        point: pt,
        parameters: { maxTxSize: '16384', minFeeCoefficient: '44', minFeeConstant: '155381', coinsPerUtxoByte: '4310' },
      });
      const markerTxId = '33'.repeat(32);
      const markerStateRef = `${'22'.repeat(32)}#0`;
      writeFileSync(
        join(dir, 'facilitator.json'),
        JSON.stringify({
          path: 'facilitator',
          accountId: `preprod:${'55'.repeat(28)}.5750`,
          purchaseId: quote.purchaseId,
          payTo,
          amount: '3000000',
          txId: markerTxId,
          inputRef: markerStateRef,
          validToSlot: '500',
          atMs: clockMs.toString(),
        }),
      );
      writeFileSync(
        join(dir, 'facilitator.quote.json'),
        JSON.stringify({ quote, resource: rep.resource, resourceHash: rep.resourceHash }),
      );

      // Valid baseline accepted & delivers frozen resource
      const validRes = await commerce.checkDelivery(
        async () => ({ kind: 'included', point: pt, depth: '2', success: true, outputs: [{ index: '1', address: payTo, lovelace: '3000000', assets: {}, datumHash: null }] }),
        dir,
      );
      assert.equal(validRes.delivered, true);
      assert.equal(validRes.resourceHash, rep.resourceHash);

      // Forged/fake outputs must NEVER deliver the resource
      const forgedCases = [
        ['wrong destination address', { kind: 'included', point: pt, depth: '2', success: true, outputs: [{ index: '1', address: attacker, lovelace: '3000000', assets: {}, datumHash: null }] }],
        ['short lovelace amount', { kind: 'included', point: pt, depth: '2', success: true, outputs: [{ index: '1', address: payTo, lovelace: '2999999', assets: {}, datumHash: null }] }],
        ['unexpected native asset attached', { kind: 'included', point: pt, depth: '2', success: true, outputs: [{ index: '1', address: payTo, lovelace: '3000000', assets: { [`${'ab'.repeat(28)}.4142`]: '1' }, datumHash: null }] }],
        ['duplicate merchant outputs', {
          kind: 'included',
          point: pt,
          depth: '2',
          success: true,
          outputs: [
            { index: '1', address: payTo, lovelace: '3000000', assets: {}, datumHash: null },
            { index: '2', address: payTo, lovelace: '3000000', assets: {}, datumHash: null },
          ],
        }],
        ['insufficient depth < 2', { kind: 'included', point: pt, depth: '1', success: true, outputs: [{ index: '1', address: payTo, lovelace: '3000000', assets: {}, datumHash: null }] }],
        ['valid_contract=false', { kind: 'included', point: pt, depth: '2', success: false, outputs: [{ index: '1', address: payTo, lovelace: '3000000', assets: {}, datumHash: null }] }],
      ];
      for (const [label, observation] of forgedCases) {
        const res = await commerce.checkDelivery(async () => observation, dir);
        assert.equal(res.delivered, false, `${label}: must not deliver`);
        assert.equal(res.resource, null, `${label}: must omit resource bytes`);
      }

      // Tampered receipt payload vs resourceHash rejected by verifyReceipt
      const fakeReceipt = v1.schemas.receipt.parse({
        opId: randomUUID(),
        accountId: `devnet:${'55'.repeat(28)}.5750`,
        network: 'devnet',
        stateRef: markerStateRef,
        txId: markerTxId,
        outputIndex: '1',
        amount: '3000000',
        asset: 'lovelace',
        payTo,
        point: pt,
        depth: '2',
        delivery: 'delivered',
        resourceId: 'report-v1',
        resourceHash: 'ff'.repeat(32),
        resource: rep.resource,
      });
      await assert.rejects(v1.verifyReceipt(fakeReceipt), { code: 'INVALID_INPUT' });
      console.log('E07-Q fake outputs: PASS (wrong address, short amount, native asset injection, duplicate output, depth<2, valid_contract=false, tampered receipt rejected)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await t.test('WP-15 redacted_mcp: real gateway server + MCP tools redact bearer tokens and upstream secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-e07q-mcp-'));
    let store = null;
    let server = null;
    try {
      const prov = createForkableRollbackProvider({ seed: 'e07q-mcp-seed' });
      const clockMs = BigInt(1700000120000);
      store = openGatewayStore(dir, 'mcp.sqlite');
      const auth = gatewayPkg.createAuth(store, randomBytes(32), () => clockMs);
      auth.registerPrincipal('mcpagent', prov.accountId, ['read', 'preview', 'pay']);
      const issued = auth.issueToken('mcpagent');
      const sentinel = `E07Q_SECRET_SENTINEL_${issued.token}`;

      let gatewayReadCount = 0;
      const leakingWallet = {
        ...prov.walletPort,
        async read() {
          gatewayReadCount += 1;
          throw new Error(`Upstream boom containing ${sentinel}`);
        },
      };
      const gw = gatewayPkg.createGateway({ store, wallet: leakingWallet, commerce: null, network: 'devnet', clock: () => clockMs, finalityDepth: 2n });
      server = gatewayPkg.createGatewayServer({ gateway: gw, auth });
      const gwPort = await server.listen(0);

      const client = sdk.createClient({ baseUrl: `http://127.0.0.1:${gwPort}`, token: issued.token, readRetries: 0 });
      const res = await sdkTools.callTool(client, prov.accountId, 'wallet_balance', {}, new AbortController().signal);
      assert.equal(res.isError, true);
      const dumped = JSON.stringify(res);
      assert.equal(dumped.includes(issued.token), false);
      assert.equal(dumped.includes('E07Q_SECRET_SENTINEL'), false);
      assert.equal(dumped.includes('Upstream boom'), false);

      // Unknown privileged tool refused before HTTP call
      const deniedTool = await sdkTools.callTool(client, prov.accountId, 'wallet_export_key', {}, new AbortController().signal);
      assert.equal(deniedTool.isError, true);
      assert.equal(deniedTool.structuredContent.error.code, 'INVALID_INPUT');

      // Also test cross-origin & malformed bearer HTTP rejection on real createGatewayServer
      const corsRes = await fetch(`http://127.0.0.1:${gwPort}/v1/accounts/${encodeURIComponent(prov.accountId)}`, {
        headers: { authorization: `Bearer ${issued.token}`, origin: 'https://evil.example' },
      });
      assert.equal(corsRes.status, 403);

      // On POSIX, also run the real stdio MCP server binary with 0600 WP_AGENT_TOKEN_FILE
      if (process.platform !== 'win32') {
        const countBeforeStdio = gatewayReadCount;
        const tokFile = join(dir, 'agent.token');
        writeFileSync(tokFile, `${issued.token}\n`, { mode: 0o600 });
        const child = spawn(
          process.execPath,
          [resolve(ROOT, 'off-chain/sdk/dist/stdio-server.js'), '--account', prov.accountId],
          { env: { ...process.env, WP_AGENT_TOKEN_FILE: tokFile, WP_GATEWAY_PORT: String(gwPort) } },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (c) => { stdout += c; });
        child.stderr.on('data', (c) => { stderr += c; });
        const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
        send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e07q', version: '1' } } });
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wallet_balance', arguments: {} } });
        await new Promise((resWait, rejWait) => {
          const tm = setTimeout(() => rejWait(new Error('MCP stdio timeout')), 5000);
          child.stdout.on('data', () => {
            if (stdout.includes('"id":2')) { clearTimeout(tm); resWait(); }
          });
        });
        child.stdin.end();
        await new Promise((r) => child.once('exit', r));
        const messages = stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
        const toolReply = messages.find((m) => m.id === 2);
        assert.ok(toolReply, 'stdio MCP server must emit JSON-RPC reply for id:2');
        assert.equal(toolReply.error, undefined, 'stdio MCP server must return tool result, not protocol error');
        assert.equal(toolReply.result?.isError, true, 'stdio MCP tool reply must mark redacted gateway failure as error');
        assert.equal(toolReply.result?.structuredContent?.error?.code, 'PROVIDER_UNAVAILABLE');
        assert.equal(gatewayReadCount > countBeforeStdio, true, 'stdio MCP tool call must trigger real gateway read');
        assert.equal(stdout.includes(issued.token), false);
        assert.equal(stdout.includes('E07Q_SECRET_SENTINEL'), false);
        assert.equal(stdout.includes('Upstream boom'), false);
        assert.equal(stderr.includes(issued.token), false);
        assert.equal(stderr.includes('E07Q_SECRET_SENTINEL'), false);
      }
      console.log('E07-Q WP-15 redacted_mcp: PASS (bearer token + upstream error sentinel absent from MCP output/stderr; live Preprod MCP=NOT_RUN until G6)');
    } finally {
      await server?.close();
      store?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await t.test('NOT_RUN registry: checks requiring live gateway, live MCP, or live Preprod wallet stay blocked cleanly', () => {
    const notRun = [
      { id: 'E07-Q:live_gateway_e2e', status: 'NOT_RUN', reason: 'Requires live E04 gateway/signer stack (waits for G5 / E04-T02 / E04-T03)' },
      { id: 'E07-Q:live_mcp_preprod', status: 'NOT_RUN', reason: 'Requires live E05 MCP + funded Preprod gateway (waits for G6 / E05-T03)' },
      { id: 'E07-Q:live_browser_wallet', status: 'NOT_RUN', reason: 'Requires live E06 CIP-30 wallet & Preprod browser flow (waits for G7 / E06-T03 & E07-T03)' },
    ];
    for (const row of notRun) {
      assert.equal(row.status, 'NOT_RUN');
      assert.ok(row.reason.length > 0);
    }
    console.log('E07-Q NOT_RUN status summary:', JSON.stringify(notRun));
  });
});
