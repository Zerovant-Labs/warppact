// E07-Q system suite v1 (independent system cases), increment 1.
//
// Independent of the owners' own wrappers: E07 reads their tests as a consumer and runs the real pinned
// Aiken toolchain itself. No fixture ever substitutes for a compiler or test result, nothing here starts a
// public transaction, and no verdict here replaces the final public integration verdict of E07-T03.
//
//   1. WP inventory   - every WP-01..WP-16 case named in planning/10 exists in the owner's tests.
//   2. Validators     - `aiken check` (pinned v1.1.24) passes entirely, and each on-chain WP case has
//                       passing validator tests, including at least one property test.
//   3. Evaluator      - the pass/fail evaluator itself rejects failing, empty and incomplete reports.
//
// Run: node --test verification/E07/E07-Q.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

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
});
