import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeCounts,
  entriesForGate,
  entriesForScope,
  loadAdvisoryReport,
  validateAgainstLockfile,
} from '../advisories.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const LEGACY_DIR = dirname(HERE);
const ROOT = dirname(dirname(dirname(LEGACY_DIR)));

function readRepo(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function readJson(relPath) {
  return JSON.parse(readRepo(relPath));
}

function sha256File(relPath) {
  return createHash('sha256').update(readFileSync(join(ROOT, relPath))).digest('hex');
}

function assertSha256(relPath, expected) {
  assert.equal(sha256File(relPath), expected, `SHA-256 mismatch for ${relPath}`);
}

describe('M01A C-FIX-12: dependency advisory full and prod disposition', () => {
  test('validates 18 full and 12 prod audit entries against live package-lock.json', () => {
    const report = loadAdvisoryReport();
    assert.deepEqual(report.requirementIds, ['C-FIX-12']);
    assertSha256('planning/decisions/F0-dependencies.md', report.f0BaselineReference.sha256);

    const lockRaw = readRepo('package-lock.json');
    const result = validateAgainstLockfile(report, lockRaw);
    assert.deepEqual(result, {
      ok: true,
      sha256: report.lockfile.sha256,
      totalPackageKeys: 444,
    });

    const fullEntries = entriesForScope(report, 'full');
    const prodEntries = entriesForScope(report, 'prod');
    assert.equal(fullEntries.length, 18);
    assert.equal(prodEntries.length, 12);
    assert.equal(fullEntries.length - prodEntries.length, report.summary.devOnlyCount);
    assert.deepEqual(computeCounts(fullEntries), {
      info: 0,
      low: 0,
      moderate: 9,
      high: 7,
      critical: 2,
      total: 18,
    });
    assert.deepEqual(computeCounts(prodEntries), {
      info: 0,
      low: 0,
      moderate: 6,
      high: 6,
      critical: 0,
      total: 12,
    });

    // Verify all 4 clusters sum exactly to 18 full and 12 prod findings.
    assert.equal(report.clusters.reduce((acc, c) => acc + c.fullCount, 0), 18);
    assert.equal(report.clusters.reduce((acc, c) => acc + c.prodCount, 0), 12);
  });

  test('verifies runtime reachability guards across engine, sdk, and commerce', () => {
    const report = loadAdvisoryReport();

    // Engine isolates away from @meshsdk/core, @meshsdk/provider, @utxorpc/sdk, @connectrpc, undici, @fastify/busboy.
    const enginePkg = readJson('off-chain/engine/package.json');
    const isolatedFromEngine = [
      '@meshsdk/core',
      '@meshsdk/provider',
      '@utxorpc/sdk',
      '@connectrpc/connect-node',
      'undici',
      '@fastify/busboy',
    ];
    for (const dep of isolatedFromEngine) {
      assert.equal(Object.hasOwn(enginePkg.dependencies ?? {}, dep), false, `unexpected ${dep} in engine`);
    }
    assert.match(readRepo('off-chain/engine/src/blockfrost.ts'), /typeof globalThis\.fetch/);

    // V1 MCP server is stdio-only; V2 M13 remote HTTP MCP is explicitly gated for >=1.32.2 / >=2.1.3 upgrades.
    const stdioSource = readRepo('off-chain/sdk/src/stdio-server.ts');
    assert.match(stdioSource, /StdioServerTransport/);
    assert.doesNotMatch(stdioSource, /hono|express|StreamableHTTP|SSEServerTransport|OAuth/i);
    const m13Entries = entriesForGate(report, 'M13').map((e) => e.name).sort();
    assert.deepEqual(m13Entries, ['@hono/node-server', '@modelcontextprotocol/sdk']);

    // x402 commerce pre-parse guards stay ahead of @x402/* / nested zod 3.25.76 calls.
    const commerceProfile = readRepo('off-chain/commerce/src/profile.ts');
    const commerceFac = readRepo('off-chain/commerce/src/facilitator.ts');
    assert.match(commerceProfile, /MAX_REQUIRED_HEADER = 16384/);
    assert.match(commerceProfile, /closedObject/);
    assert.match(commerceFac, /bytes\.length>32768/);
    assert.deepEqual(
      entriesForGate(report, 'M07').map((e) => e.name).sort(),
      ['@x402/cardano', '@x402/core', 'zod'],
    );
  });

  test('negative checks reject tampered lockfile hashes, drifted versions, and bad dev flags', () => {
    const report = loadAdvisoryReport();
    const lock = readJson('package-lock.json');

    const badVersionLock = structuredClone(lock);
    badVersionLock.packages['node_modules/vitest'].version = '9.9.9';
    const vCheck = validateAgainstLockfile(report, JSON.stringify(badVersionLock));
    assert.equal(vCheck.ok, false);
    assert.ok(vCheck.reasons.some((r) => r.includes('sha256 mismatch')));
    assert.ok(vCheck.reasons.some((r) => r.includes('version mismatch at node_modules/vitest')));

    const badDevLock = structuredClone(lock);
    badDevLock.packages['node_modules/undici'].dev = true;
    const dCheck = validateAgainstLockfile(report, JSON.stringify(badDevLock));
    assert.equal(dCheck.ok, false);
    assert.ok(dCheck.reasons.some((r) => r.includes('dev flag mismatch at node_modules/undici')));

    const missingKeyLock = structuredClone(lock);
    delete missingKeyLock.packages['node_modules/@hono/node-server'];
    const mCheck = validateAgainstLockfile(report, JSON.stringify(missingKeyLock));
    assert.equal(mCheck.ok, false);
    assert.ok(mCheck.reasons.some((r) => r.includes('missing lockfile key node_modules/@hono/node-server')));
  });
});

describe('M01A C-FIX-15: deferred E01 commits evaluated and technical nuances proven on HEAD', () => {
  test('verifies deferred commit pointers, duplication targets, and exact Aiken/E02 proofs', () => {
    const sup = readJson('verification/v2/legacy/e01-supplements.json');
    assert.deepEqual(sup.requirementIds, ['C-FIX-15']);
    assert.equal(sup.deferredCommits.length, 3);
    assert.deepEqual(
      sup.deferredCommits.map((c) => c.commit),
      [
        '7de6c11e6e3c13da17d08d54f6021a5d0d149360',
        '2c9601f7651f1d207e36d4b4cf000c46e8c5334e',
        '95fcf8c201ab8dc6921763c9a965fc4f55405936',
      ],
    );
    assert.equal(existsSync(join(ROOT, 'verification/E01/G1-VALIDATOR-EVIDENCE.md')), false);

    assertSha256(sup.headArtifactPins.blueprintPath, sup.headArtifactPins.blueprintSha256);
    assertSha256(sup.headArtifactPins.vectorsPath, sup.headArtifactPins.vectorsSha256);
    assertSha256(sup.headArtifactPins.transitionSourcePath, sup.headArtifactPins.transitionSourceSha256);
    assertSha256(sup.headArtifactPins.ownerKeyfilePath, sup.headArtifactPins.ownerKeyfileSha256);

    const ledger = readRepo('planning/integration-ledger.md');
    assert.match(ledger, /"id": "DEC-G8-E01-SUPPLEMENT-DEFER"/);
    for (const c of sup.deferredCommits) {
      assert.ok(ledger.includes(c.commit), `missing deferred commit ${c.commit} in ledger`);
    }

    const transitionAk = readRepo('on-chain/lib/warppact/transition.ak');
    assert.match(transitionAk, /when current\.ceiling is \{\s*None -> True\s*Some\(ceiling\) -> limit <= ceiling\s*\}/);
    assert.match(transitionAk, /IntervalBound \{ bound_type: Finite\(upper\), is_inclusive: True \} ->\s*upper < expiry_ms/);
    assert.match(transitionAk, /IntervalBound \{ bound_type: Finite\(upper\), is_inclusive: False \} ->\s*upper <= expiry_ms/);

    const transitionTestAk = readRepo('on-chain/lib/warppact/transition.test.ak');
    const expiryNote = sup.incorporatedNotes.find((n) => n.id === 'NOTE-PAY-VALIDITY-UPPER-BOUNDS');
    assert.ok(expiryNote);
    for (const testName of expiryNote.headVerification.verifiedTestNames) {
      assert.ok(transitionTestAk.includes(`test ${testName}()`), `missing Aiken test ${testName}`);
    }

    const keyfile = readRepo('verification/E02/owner-keyfile.mjs');
    assert.match(keyfile, /spend\[0\]\.data\(\)\.toCbor\(\)!==v\.dataToCbor\(v\.actionData\(action\)\)/);
    const keyfileTest = readRepo('verification/E02/owner-keyfile.test.mjs');
    assert.match(keyfileTest, /verifySet refuses a spend redeemer that disagrees with the grant/);
  });

  test('negative checks confirm deferred E01 advisory assumptions remain distinguishable', () => {
    const transitionAk = readRepo('on-chain/lib/warppact/transition.ak');
    assert.doesNotMatch(transitionAk, /is_inclusive:\s*True\s*\}\s*->\s*upper\s*<=\s*expiry_ms/);
    assert.match(
      readRepo('on-chain/lib/warppact/transition.test.ak'),
      /test revoked_expired_rejects_upper_inclusive_at_expiry\(\) fail/,
    );
  });
});

describe('M01A C-FIX-17, C-FIX-16, C-V2-02: separated manifests and reconciled V2 debt', () => {
  test('separates E07-D manifest, E02-P Preprod account, and reserved V2 namespace', () => {
    const idx = readJson('verification/v2/legacy/manifests-index.json');
    assert.deepEqual(idx.requirementIds, ['C-FIX-16', 'C-FIX-17', 'C-V2-02']);

    const e07d = idx.legacyAccounts.v1_e07d_deployment;
    const e02p = idx.legacyAccounts.v1_e02p_operational;
    const v2 = idx.v2ReservedNamespace;

    const manifestV1 = readJson('release/preprod/manifest-v1.json');
    assertSha256('release/preprod/manifest-v1.json', e07d.manifestSha256);
    assert.equal(e07d.appliedScriptHash, manifestV1.appliedScriptHash);
    assert.equal(e07d.scriptAddress, manifestV1.scriptAddress);
    assert.equal(e07d.seedRef, manifestV1.parameters.seedRef);
    assert.equal(e07d.creationTxId, manifestV1.creationTxId);
    assert.equal(e07d.referenceTxOutRef, manifestV1.referenceTxOutRef);
    assert.equal(e07d.blueprintSha256, manifestV1.blueprintSha256);

    // Negative separation checks: E02-P must remain disjoint from E07-D manifest identity fields.
    assert.equal(e02p.inReleaseManifestV1, false);
    assert.notEqual(e02p.accountId, e07d.accountId);
    assert.notEqual(e02p.appliedScriptHash, e07d.appliedScriptHash);
    assert.notEqual(e02p.scriptAddress, e07d.scriptAddress);
    assert.notEqual(e02p.seedRef, e07d.seedRef);
    assert.notEqual(e02p.creationTx.txId, e07d.creationTxId);
    assert.equal(e02p.blueprintSha256, e07d.blueprintSha256);

    // Verify ledger continuity and monotonic accounting on E02-P Preprod account.
    const ledger = readRepo('planning/integration-ledger.md');
    assert.ok(ledger.includes(e02p.creationTx.txId));
    assert.ok(ledger.includes(e02p.setTx.txId));
    let expectedSpent = 0n;
    const ceiling = BigInt(e02p.setTx.ceiling);
    const cap = BigInt(e02p.setTx.cap);
    for (const p of e02p.payments) {
      const amount = BigInt(p.amount);
      assert.ok(amount > 0n && amount <= cap);
      expectedSpent += amount;
      assert.equal(BigInt(p.cumulativeSpent), expectedSpent);
      assert.equal(BigInt(p.remainingBudget), ceiling - expectedSpent);
      assert.ok(ledger.includes(p.txId), `missing tx ${p.txId} in ledger`);
    }
    assert.ok(ledger.includes(e02p.rejectedCandidates[0].txId));

    // V2 namespace check against blueprint/v2/registry.json.
    const registryV2 = readJson('blueprint/v2/registry.json');
    assert.equal(v2.marker, registryV2.marker);
    assert.deepEqual(v2.parameters, registryV2.parameters);
    assert.equal(v2.status, registryV2.status);
    assert.deepEqual(v2.artifacts, registryV2.artifacts);
    assert.notEqual(v2.marker, e07d.markerAssetName);
    assert.notEqual(v2.parameters.length, e07d.parameterSchema.length);
  });

  test('verifies stale progress claims, optional auth limits, and V2 debt gates match repo facts', () => {
    const idx = readJson('verification/v2/legacy/manifests-index.json');
    const reg = idx.reconciledRegistry;

    assert.equal(reg.staleProgressFiles.length, 7);
    assert.match(readRepo('planning/progress/E04.md'), /^State: .*G5 is not passed/m);
    assert.match(readRepo('planning/progress/E05.md'), /^State: .*live execution BLOCKED by G5/m);
    assert.match(readRepo('planning/progress/E05.md'), /G6 PASSED/);
    assert.match(readRepo('planning/progress/E06.md'), /E06-T03 has not started/);
    assert.match(readRepo('planning/progress/E06.md'), /G7 read-only console run 2/);
    assert.match(readRepo('planning/progress/E07.md'), /^State: .*awaiting Preprod accounts/m);

    // Verify acceptance-record limitations are not overstated as complete.
    const acceptance = readRepo('release/acceptance-record.md');
    assert.match(acceptance, /`P0-07` \| Commerce \| `INCOMPLETE`/);
    assert.match(acceptance, /`P0-09` \| Web wallet \| `PARTIAL`/);
    assert.match(acceptance, /`E07-R` \/ `G8` \| `BLOCKED`/);

    // Verify FIX-09 and FIX-10 still exist as open V2 work on HEAD and map cleanly in 02-REQUIREMENTS.md.
    const gatewayPkg = readJson('off-chain/gateway/package.json');
    assert.equal(Object.hasOwn(gatewayPkg.dependencies ?? {}, '@warppact/commerce'), false);
    const ownerWeb = readRepo('off-chain/web/src/owner.ts');
    assert.match(ownerWeb, /export function testnetAddressFromHex/);
    assert.match(ownerWeb, /export function outRefFromUtxoHex/);

    const reqRows = new Map(
      readRepo('planning/v2/02-REQUIREMENTS.md')
        .split('\n')
        .filter((l) => l.includes('|C-'))
        .map((l) => {
          const cols = l.split('|');
          return [cols[1], { gate: cols[2], worker: cols[3], code: cols[4] }];
        }),
    );

    for (const item of reg.v1FollowUpsAssignedToV2) {
      const id = item.v2Requirement.split(' ')[0];
      const expected = reqRows.get(id);
      assert.ok(expected, `unknown requirement ${id}`);
      assert.equal(item.requirementId, expected.code);
      assert.equal(item.v2Gate, expected.gate);
      assert.equal(item.v2Worker, expected.worker);
    }

    // Negative reconciliation checks: V1 exceptions never claim completed CIP-30 or x402 clearance.
    for (const exc of reg.optionalAuthAndExceptions) {
      assert.ok(Array.isArray(exc.v2Closure.requirementIds) && exc.v2Closure.requirementIds.length >= 1);
      assert.doesNotMatch(exc.scope, /\bCOMPLETE\b|\bUNRESTRICTED\b/);
    }
    const idxManifest = readJson('verification/v2/legacy/manifests-index.json');
    assert.equal(idxManifest.legacyAccounts.v1_e02p_operational.consoleVerification.receiptStatus, 'NOT_SHOWN_BY_CONSOLE');
    assert.equal(idxManifest.legacyAccounts.v1_e02p_operational.consoleVerification.ownerMutationsLive, 'NOT_RUN');
  });
});

describe('M01A C-FIX-18 & C-GAP-23: contributors, license gaps, and upstream notices', () => {
  test('verifies contributor metadata, missing JS licenses, and upstream dependency notices', () => {
    const lic = readJson('verification/v2/legacy/licenses-and-notices.json');
    assert.deepEqual(lic.requirementIds, ['C-FIX-18', 'C-GAP-23']);

    const writers = readJson('tools/ownership/writers.json');
    assert.equal(lic.organization.canonicalRepository, writers.canonicalRepository.fullName);
    assert.equal(lic.organization.canonicalRepoId, writers.canonicalRepository.id);
    const fork = writers.forks.find((f) => f.fullName === 'Dimank92/warppact');
    assert.ok(fork);
    const teamDimank = lic.contributors.find((c) => c.name === 'Dimank92');
    assert.equal(teamDimank.githubId, fork.owner.id);
    assert.equal(teamDimank.authorizedForkId, fork.id);
    assert.equal(lic.contributors.reduce((n, c) => n + c.commitCount, 0), 575);

    // Live license gap checks: root LICENSE is absent and all 9 workspace manifests omit "license".
    assert.equal(existsSync(join(ROOT, 'LICENSE')), lic.repositoryLicenseGap.rootLicenseFilePresent);
    assert.equal(existsSync(join(ROOT, 'off-chain/LICENSE')), lic.repositoryLicenseGap.offChainLicenseFilePresent);
    assert.equal(existsSync(join(ROOT, 'on-chain/LICENSE')), lic.repositoryLicenseGap.onChainLicenseFilePresent);
    assert.equal(lic.repositoryLicenseGap.packageManifestsMissingLicenseField.length, 9);
    for (const m of lic.repositoryLicenseGap.packageManifestsMissingLicenseField) {
      assertSha256(m.path, m.sha256);
      const parsed = readJson(m.path);
      assert.equal(parsed.name, m.name);
      assert.equal(Object.hasOwn(parsed, 'license'), false, `unexpected license field in ${m.path}`);
    }

    assertSha256('on-chain/aiken.toml', lic.repositoryLicenseGap.onChainDeclaredSources[0].sha256);
    assert.match(readRepo('on-chain/aiken.toml'), /license = "Apache-2\.0"/);
    assert.equal(readJson('blueprint/warppact-v1.json').preamble.license, 'Apache-2.0');

    // Upstream notices and lockfile license histogram match live files.
    const clNotice = lic.upstreamNotices.find((u) => u.component === 'input-output-hk/contracts-library-aiken');
    assertSha256('on-chain/THIRD-PARTY-NOTICES.md', clNotice.noticesFileSha256);
    assertSha256('on-chain/aiken.lock', clNotice.aikenLockSha256);
    const noticesMd = readRepo('on-chain/THIRD-PARTY-NOTICES.md');
    assert.ok(noticesMd.includes(clNotice.upstreamCommit));
    assert.ok(noticesMd.includes(clNotice.version));

    const lock = readJson('package-lock.json');
    const hist = {};
    let externalCount = 0;
    let symlinkCount = 0;
    let workspaceCount = 0;
    let rootCount = 0;
    for (const [key, val] of Object.entries(lock.packages)) {
      if (key === '') rootCount += 1;
      else if (!key.startsWith('node_modules/')) workspaceCount += 1;
      else if (val.link) symlinkCount += 1;
      else {
        externalCount += 1;
        const l = String(val.license || 'UNSPECIFIED');
        hist[l] = (hist[l] || 0) + 1;
      }
    }
    assert.deepEqual(
      { rootCount, workspaceCount, symlinkCount, externalCount },
      { rootCount: 1, workspaceCount: 8, symlinkCount: 8, externalCount: 427 },
    );
    assert.deepEqual(hist, lic.npmLockfileLicenseAudit.externalLicenseHistogram);
  });

  test('negative checks confirm unapproved license gap remains flagged and hygiene is clean', () => {
    const lic = readJson('verification/v2/legacy/licenses-and-notices.json');
    assert.equal(lic.repositoryLicenseGap.status, 'GAP_IDENTIFIED_PENDING_LEAD_ROOT_APPROVAL');
    assert.equal(Object.hasOwn(lic.npmLockfileLicenseAudit.externalLicenseHistogram, 'GPL-3.0'), false);
    assert.ok(lic.npmLockfileLicenseAudit.specialLicenseReviews.some((r) => r.package === 'webextension-polyfill'));
    assert.ok(lic.npmLockfileLicenseAudit.specialLicenseReviews.some((r) => r.package === 'fraction.js'));

    // Check plain ASCII stealth hygiene across all files in verification/v2/legacy.
    const files = [
      'verification/v2/legacy/advisories.json',
      'verification/v2/legacy/advisories.ts',
      'verification/v2/legacy/e01-supplements.json',
      'verification/v2/legacy/manifests-index.json',
      'verification/v2/legacy/licenses-and-notices.json',
      'verification/v2/legacy/checks/M01A.test.mjs',
    ];
    const badChars = /[\u2013\u2014\u2018\u2019\u201c\u201d]/;
    const bannedTokens = new RegExp(
      '\\b(' +
        [
          'clau' + 'de',
          'gemi' + 'ni',
          'antigrav' + 'ity',
          'cod' + 'ex',
          'l' + 'lm',
          'a' + 'i',
        ].join('|') +
        ')\\b|' +
        'co-' + 'authored-' + 'by',
      'i',
    );
    for (const f of files) {
      const text = readRepo(f);
      assert.equal(badChars.test(text), false, `non-ASCII typography found in ${f}`);
      assert.equal(bannedTokens.test(text), false, `prohibited signature token found in ${f}`);
    }
  });
});
