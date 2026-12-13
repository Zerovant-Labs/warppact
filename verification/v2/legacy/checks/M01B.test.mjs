import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  runAllLegacyVerifications,
  verifyAdvisoryReachability,
  verifyContributorsLicensesAndNotices,
  verifyE01NuanceReconciliation,
  verifyManifestSeparation,
  verifyReconciledRegistryAndDebt,
  verifyStealthAndSecretHygiene,
  verifyV1SubmittedMainAnchor,
  extractImportSpecifiers,
} from '../index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const LEGACY_DIR = dirname(HERE);
const ROOT = dirname(dirname(dirname(LEGACY_DIR)));

const REPO_FIXTURE_PATHS = [
  'package.json',
  'package-lock.json',
  'shared/v1/package.json',
  'shared/v2/package.json',
  'blueprint/warppact-v1.json',
  'blueprint/vectors-v1.json',
  'blueprint/v2/registry.json',
  'release/acceptance-record.md',
  'release/preprod/manifest-v1.json',
  'tools/ownership/writers.json',
  'planning/integration-ledger.md',
  'planning/decisions/F0-dependencies.md',
  'planning/progress',
  'planning/v2/01-SOURCE-VERIFICATION.md',
  'planning/v2/02-REQUIREMENTS.md',
  'planning/v2/integration-ledger.md',
  'planning/v2/decisions/M00-approval.md',
  'planning/v2/foundation/ownership.json',
  'planning/v2/execution',
  'on-chain/aiken.toml',
  'on-chain/aiken.lock',
  'on-chain/THIRD-PARTY-NOTICES.md',
  'on-chain/validators',
  'on-chain/lib',
  'off-chain/package.json',
  'off-chain/Justfile',
  'off-chain/engine/package.json',
  'off-chain/engine/src',
  'off-chain/commerce/package.json',
  'off-chain/commerce/src',
  'off-chain/sdk/package.json',
  'off-chain/sdk/src',
  'off-chain/gateway/package.json',
  'off-chain/gateway/src',
  'off-chain/org/src/base',
  'off-chain/web/package.json',
  'off-chain/web/src/owner.ts',
  'verification/E02/owner-keyfile.mjs',
  'verification/v2/legacy',
];

function copyFixtureTree(destRoot) {
  for (const rel of REPO_FIXTURE_PATHS) {
    const src = join(ROOT, rel);
    if (!existsSync(src)) continue;
    const dst = join(destRoot, rel);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, {
      recursive: true,
      filter: (p) => {
        const base = p.split(/[\\/]/).pop();
        return base !== 'node_modules' && base !== 'dist' && base !== 'build' && base !== '.git';
      },
    });
  }
}

function withTempFixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m01b-'));
  try {
    copyFixtureTree(dir);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('M01B toolchain and M01A regression gate', () => {
  test('strict TypeScript compiler accepts advisories.ts and index.ts with zero errors', () => {
    const tscPath = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    assert.equal(existsSync(tscPath), true, 'missing local typescript binary');
    const out = execFileSync(
      process.execPath,
      [
        tscPath,
        '--noEmit',
        '--strict',
        '--target',
        'es2022',
        '--module',
        'nodenext',
        '--allowImportingTsExtensions',
        join(LEGACY_DIR, 'advisories.ts'),
        join(LEGACY_DIR, 'index.ts'),
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(out.trim(), '');
  });

  test('M01A.test.mjs suite passes with 9 passed and zero skipped/todo', () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const tap = execFileSync(
      process.execPath,
      ['--test', '--test-reporter=tap', join(LEGACY_DIR, 'checks', 'M01A.test.mjs')],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 },
    );
    assert.match(tap, /^# pass 9$/m);
    assert.match(tap, /^# fail 0$/m);
    assert.match(tap, /^# skipped 0$/m);
    assert.match(tap, /^# todo 0$/m);
  });
});

describe('M01B C-FIX-12: V1 and Wave 1 V2 dependency advisory reachability', () => {
  test('verifies 18 full / 12 prod advisories and runtime reachability across V1 and Wave 1 V2 packages', () => {
    const res = verifyAdvisoryReachability(ROOT);
    assert.equal(res.ok, true, res.ok ? '' : res.reasons.join('\n'));
    assert.deepEqual(res.details.full, {
      info: 0,
      low: 0,
      moderate: 9,
      high: 7,
      critical: 2,
      total: 18,
    });
    assert.deepEqual(res.details.prod, {
      info: 0,
      low: 0,
      moderate: 6,
      high: 6,
      critical: 0,
      total: 12,
    });

    const v2 = res.details.v2Checked;
    assert.equal(v2['off-chain/commerce/src/v2'].filesScanned, 8);
    assert.equal(v2['off-chain/sdk/src/v2'].filesScanned, 8);
    assert.equal(v2['off-chain/gateway/src/v2'].filesScanned, 1);
    assert.equal(v2['off-chain/org/src/base'].filesScanned, 10);
    assert.deepEqual(v2['off-chain/gateway/src/v2'].externalImports, ['@warppact/contracts-v2']);
    assert.deepEqual(v2['off-chain/org/src/base'].externalImports, ['@warppact/contracts-v2']);
    assert.deepEqual(res.details.m07Gated, ['@x402/cardano', '@x402/core', 'zod']);
    assert.deepEqual(res.details.m13Gated, ['@hono/node-server', '@modelcontextprotocol/sdk']);
  });

  test('negative checks reject forbidden runtime imports, unmitigated x402 inputs, and dev server flags', () => {
    const commentSample = '// import from "undici"\n/* require("@hono/node-server") */\nimport { x } from "./local.ts";';
    assert.deepEqual(extractImportSpecifiers(commentSample), ['./local.ts']);

    withTempFixture((dir) => {
      const gwFile = join(dir, 'off-chain/gateway/src/v2/index.ts');
      writeFileSync(gwFile, `import 'undici';\n${readFileSync(gwFile, 'utf8')}`);
      const res = verifyAdvisoryReachability(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('imports forbidden package undici')));
    });

    withTempFixture((dir) => {
      const remoteMcp = join(dir, 'off-chain/sdk/src/v2/remote-mcp.ts');
      writeFileSync(remoteMcp, `import '@hono/node-server';\n${readFileSync(remoteMcp, 'utf8')}`);
      const res = verifyAdvisoryReachability(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('imports forbidden package @hono/node-server')));
    });

    withTempFixture((dir) => {
      const codecFile = join(dir, 'off-chain/commerce/src/v2/codec.ts');
      const patched = readFileSync(codecFile, 'utf8').replace('MAX_REQUIRED_HEADER = 16384', 'MAX_REQUIRED_HEADER = 0');
      writeFileSync(codecFile, patched);
      const res = verifyAdvisoryReachability(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('missing required mitigation/isolation pattern: MAX_REQUIRED_HEADER = 16384')));
    });

    withTempFixture((dir) => {
      const offPkg = join(dir, 'off-chain/package.json');
      writeFileSync(offPkg, readFileSync(offPkg, 'utf8').replace('vitest run', 'vitest --ui run'));
      const res = verifyAdvisoryReachability(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('prohibited dev server invocation')));
    });
  });
});

describe('M01B C-FIX-15: deferred E01 notes reconciled against V1 account.ak and V2 core.ak + policy/eval.ak', () => {
  test('verifies deferred git objects, V1 predicates, and V2 core/policy resolutions on HEAD', () => {
    const res = verifyE01NuanceReconciliation(ROOT, { verifyGit: true });
    assert.equal(res.ok, true, res.ok ? '' : res.reasons.join('\n'));
    assert.deepEqual(res.details.resolvedNuances, [
      'NOTE-SET-CEILING-BOUNDS',
      'NOTE-VERIFYSET-REDEEMER-EXACTNESS',
      'NOTE-PAY-VALIDITY-UPPER-BOUNDS',
    ]);
  });

  test('negative checks fail when V2 ceiling, SpendEnvelope, or bounded interval protections are removed', () => {
    withTempFixture((dir) => {
      const evalAk = join(dir, 'on-chain/lib/v2/policy/eval.ak');
      writeFileSync(evalAk, readFileSync(evalAk, 'utf8').replace('r.single != None && r.total != None', 'True'));
      const res = verifyE01NuanceReconciliation(dir, { verifyGit: false });
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('NOTE-SET-CEILING-BOUNDS')));
    });

    withTempFixture((dir) => {
      const transAk = join(dir, 'on-chain/lib/v2/core/transition.ak');
      writeFileSync(transAk, readFileSync(transAk, 'utf8').replace('hi - lo <= 120000', 'True'));
      const res = verifyE01NuanceReconciliation(dir, { verifyGit: false });
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('NOTE-PAY-VALIDITY-UPPER-BOUNDS')));
    });

    withTempFixture((dir) => {
      const deferredDoc = join(dir, 'verification/E01/G1-VALIDATOR-EVIDENCE.md');
      mkdirSync(dirname(deferredDoc), { recursive: true });
      writeFileSync(deferredDoc, '# restored unexpectedly\n');
      const res = verifyE01NuanceReconciliation(dir, { verifyGit: false });
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('unexpectedly exists on HEAD')));
    });
  });
});

describe('M01B C-FIX-16, C-FIX-17, C-V2-02: V1 main anchor, manifest separation, and V2 debt', () => {
  test('verifies V1 submitted main anchor 78c204ce (PR #87) and 2d7cf99f develop ancestry', () => {
    const res = verifyV1SubmittedMainAnchor(ROOT, {
      verifyGit: true,
      baseCommit: process.env.BASE,
    });
    assert.equal(res.ok, true, res.ok ? '' : res.reasons.join('\n'));
    assert.equal(res.details.mainReleaseCommit, '78c204ce7cb679c16e2fcbf78b260cc6dc554024');
    assert.equal(res.details.developReleaseCommit, '2d7cf99f87367ba044761a038c53afd94f2a313b');
    assert.equal(res.details.releaseTree, '7f63ab25e6b6cec59b0e747db23ba40377311319');
  });

  test('verifies strict separation of E07-D, E02-P, and V2 manifests/namespaces', () => {
    const res = verifyManifestSeparation(ROOT);
    assert.equal(res.ok, true, res.ok ? '' : res.reasons.join('\n'));
    assert.equal(res.details.v2Marker, '575032');
    assert.deepEqual(res.details.v2Parameters, ['genesis32', 'seed', 'initialOwnersHash32']);
  });

  test('verifies all stale progress headers, optional auth records, 45 FIX/GAP/V2-02 rows, and Wave 1 debt hooks', () => {
    const res = verifyReconciledRegistryAndDebt(ROOT);
    assert.equal(res.ok, true, res.ok ? '' : res.reasons.join('\n'));
    assert.equal(res.details.debtCasesMapped, 45);
    assert.equal(res.details.followUpsAssigned, 10);
    assert.equal(res.details.wave1HooksVerified, 4);
  });

  test('negative checks catch manifest collision, gateway commerce coupling, and altered acceptance verdicts', () => {
    withTempFixture((dir) => {
      const rogueManifest = join(dir, 'release/v2/manifest-v1.json');
      mkdirSync(dirname(rogueManifest), { recursive: true });
      writeFileSync(rogueManifest, '{}');
      const res = verifyManifestSeparation(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('must never appear inside release/v2')));
    });

    withTempFixture((dir) => {
      const regPath = join(dir, 'blueprint/v2/registry.json');
      writeFileSync(regPath, readFileSync(regPath, 'utf8').replace('"575032"', '"5750"'));
      const res = verifyManifestSeparation(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('distinct from V1 marker 5750')));
    });

    withTempFixture((dir) => {
      const gwPkgPath = join(dir, 'off-chain/gateway/package.json');
      const gwPkg = JSON.parse(readFileSync(gwPkgPath, 'utf8'));
      gwPkg.dependencies['@warppact/commerce'] = '0.1.0';
      writeFileSync(gwPkgPath, JSON.stringify(gwPkg, null, 2));
      const res = verifyReconciledRegistryAndDebt(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('must not declare @warppact/commerce')));
    });

    withTempFixture((dir) => {
      const accPath = join(dir, 'release/acceptance-record.md');
      writeFileSync(accPath, readFileSync(accPath, 'utf8').replace('`P0-07` | Commerce | `INCOMPLETE`', '`P0-07` | Commerce | `COMPLETE`'));
      const res = verifyReconciledRegistryAndDebt(dir);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('acceptance-record.md missing status marker')));
    });
  });
});

describe('M01B C-FIX-18 & C-GAP-23: contributors, license status, upstream notices, and hygiene', () => {
  test('verifies contributors, post-main attribution, Apache-2.0 gaps, V2 composition notices, and 427 npm licenses', () => {
    const res = verifyContributorsLicensesAndNotices(ROOT, { verifyGit: true });
    assert.equal(res.ok, true, res.ok ? '' : res.reasons.join('\n'));
    assert.equal(res.details.externalLockPackages, 427);
    assert.equal(res.details.recommendedApprovedLicense, 'Apache-2.0');
    assert.equal(res.details.rootLicenseStatus, 'PENDING_LEAD_ROOT_COMMIT');
  });

  test('verifies full end-to-end M01B summary and stealth/secret hygiene across all verification/v2/legacy files', () => {
    const summary = runAllLegacyVerifications(ROOT, {
      verifyGit: true,
      baseCommit: process.env.BASE,
    });
    assert.equal(summary.ok, true, JSON.stringify(summary, null, 2));
    for (const cid of ['C-FIX-12', 'C-FIX-15', 'C-FIX-16', 'C-FIX-17', 'C-FIX-18', 'C-GAP-23', 'C-V2-02']) {
      assert.equal(summary.cases[cid].ok, true, `${cid} failed`);
    }
    assert.equal(summary.hygiene.ok, true);
  });

  test('negative checks reject GPL-3.0 dependencies, unapproved manifest license drift, and secret/typography triggers', () => {
    withTempFixture((dir) => {
      const lockPath = join(dir, 'package-lock.json');
      const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
      lock.packages['node_modules/vitest'].license = 'GPL-3.0';
      writeFileSync(lockPath, JSON.stringify(lock));
      const res = verifyContributorsLicensesAndNotices(dir, { verifyGit: false });
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('GPL-3.0')));
    });

    withTempFixture((dir) => {
      const rootPkgPath = join(dir, 'package.json');
      const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
      rootPkg.license = 'MIT';
      writeFileSync(rootPkgPath, JSON.stringify(rootPkg));
      const res = verifyContributorsLicensesAndNotices(dir, { verifyGit: false });
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('package manifest digest mismatch')));
    });

    withTempFixture((dir) => {
      const badFile = join(dir, 'verification/v2/legacy/reconciliation.json');
      const sampleIdent = ['sample', 'Api', 'Key'].join('');
      const sampleVal = ['aB3dE5fG7hJ9kL1m', 'N3pQ5rS7tU9vW1xY'].join('');
      writeFileSync(badFile, `"note": "bad \u2014 dash", "${sampleIdent}": "${sampleVal}"`);
      const res = verifyStealthAndSecretHygiene(dir, ['verification/v2/legacy/reconciliation.json'], ['verification/v2/legacy/reconciliation.json']);
      assert.equal(res.ok, false);
      assert.ok(res.reasons.some((r) => r.includes('non-ASCII dash')));
      assert.ok(res.reasons.some((r) => r.includes('potential generic-api-key trigger')));
    });
  });
});
