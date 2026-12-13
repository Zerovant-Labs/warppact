import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const HEX_56_RE = /^[0-9a-f]{56}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$/;

const EXPECTED_V1_MANIFEST_SHA256 =
  '3284048e4f3b18c55e8119329aa3dfffa909312da05b4c26dfdbb5cee91eb17c';
const EXPECTED_V1_BLUEPRINT_SHA256 =
  'ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae';
const PREPROD_GENESIS_HASH =
  '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86';

function readText(relPath) {
  return readFileSync(resolve(ROOT, relPath), 'utf8');
}

function readJson(relPath) {
  return JSON.parse(readText(relPath));
}

function sha256File(relPath) {
  return createHash('sha256').update(readFileSync(resolve(ROOT, relPath))).digest('hex');
}

function collectFiles(relDir) {
  const abs = resolve(ROOT, relDir);
  if (!existsSync(abs)) return [];
  const results = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      results.push(...collectFiles(childRel));
    } else {
      results.push(childRel);
    }
  }
  return results;
}

test('C-FIX-19 & C-V2-15: blueprint/v2/registry.json sizes <= 16384 B, script hashes, and 575032 marker match plutus.json', () => {
  const registry = readJson('blueprint/v2/registry.json');
  const plutus = readJson('on-chain/plutus.json');

  assert.equal(registry.version, '2');
  assert.equal(registry.status, 'COMPILED');
  assert.equal(registry.marker, '575032');
  assert.deepEqual(registry.parameters, ['genesis32', 'seed', 'initialOwnersHash32']);
  assert.ok(Array.isArray(registry.artifacts) && registry.artifacts.length === 5);

  const byTitle = new Map(plutus.validators.map((v) => [v.title, v]));
  const expectedNames = ['v2/core', 'v2/governance', 'v2/guard', 'v2/payroll', 'v2/rewards'];
  assert.deepEqual(
    registry.artifacts.map((a) => a.name).sort(),
    expectedNames,
  );

  for (const artifact of registry.artifacts) {
    assert.match(artifact.hash, HEX_56_RE, `Invalid 56-hex hash for ${artifact.name}`);
    assert.ok(
      Number.isInteger(artifact.sizeBytes) && artifact.sizeBytes > 0 && artifact.sizeBytes <= 16384,
      `${artifact.name} exceeds 16384 byte limit: ${artifact.sizeBytes}`,
    );
    assert.ok(Array.isArray(artifact.titles) && artifact.titles.length >= 1);
    for (const title of artifact.titles) {
      const compiled = byTitle.get(title);
      assert.ok(compiled, `Missing plutus.json validator ${title}`);
      assert.equal(compiled.hash, artifact.hash, `Hash mismatch for ${title}`);
      assert.equal(
        Buffer.from(compiled.compiledCode, 'hex').length,
        artifact.sizeBytes,
        `Byte length mismatch for ${title}`,
      );
    }
  }
});

test('C-FIX-19 & C-INV-17: immutable V1 manifests and artifact digests remain intact while V2 manifest pins locks and digests', () => {
  assert.equal(sha256File('release/preprod/manifest-v1.json'), EXPECTED_V1_MANIFEST_SHA256);
  assert.equal(sha256File('blueprint/warppact-v1.json'), EXPECTED_V1_BLUEPRINT_SHA256);
  assert.match(readText('blueprint/warppact-v1.sha256'), new RegExp(`^${EXPECTED_V1_BLUEPRINT_SHA256}\\s+warppact-v1\\.json`));

  const artifactsRes = spawnSync(process.execPath, ['tools/ownership/artifacts.mjs', '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(artifactsRes.status, 0, artifactsRes.stdout + artifactsRes.stderr);
  assert.match(artifactsRes.stdout, /Verified \d+ artifact hashes/);

  const v2Manifest = readJson('release/v2/preprod-manifest-v2.json');
  assert.equal(v2Manifest.version, '2.0.0');
  assert.equal(v2Manifest.network, 'preprod');
  assert.equal(v2Manifest.genesis, PREPROD_GENESIS_HASH);
  assert.equal(v2Manifest.markerAssetNameHex, '575032');
  assert.equal(v2Manifest.toolchain?.node, '22.22.0');
  assert.equal(v2Manifest.toolchain?.aiken, '1.1.24');
  assert.equal(v2Manifest.lockDigest, sha256File('package-lock.json'));
  assert.equal(v2Manifest.blueprintRegistryDigest, sha256File('blueprint/v2/registry.json'));
  assert.ok(Array.isArray(v2Manifest.imageDigests) && v2Manifest.imageDigests.length >= 3);
  for (const digestRef of v2Manifest.imageDigests) {
    assert.match(digestRef, /@sha256:[0-9a-f]{64}$/, `Unpinned container image: ${digestRef}`);
  }
});

test('C-FIX-20 & C-P0-12: release/v2/preprod-evidence-v2.json validates schema, 64-hex Preprod tx hashes, and honest gaps', () => {
  const evidence = readJson('release/v2/preprod-evidence-v2.json');
  assert.equal(evidence.version, '2.0.0');
  assert.equal(evidence.network, 'preprod');
  assert.equal(evidence.genesisHash, PREPROD_GENESIS_HASH);
  assert.match(evidence.genesisDigest, HEX_64_RE);
  assert.equal(evidence.providerProfile, 'blockfrost-koios');

  assert.match(evidence.vaultAccount?.scriptHash ?? '', HEX_56_RE);
  assert.match(evidence.vaultAccount?.seedRef ?? '', OUTREF_RE);
  assert.match(evidence.vaultAccount?.guardRef ?? '', OUTREF_RE);
  assert.match(evidence.vaultAccount?.guardScriptHash ?? '', HEX_56_RE);
  assert.match(evidence.vaultAccount?.coreRef ?? '', OUTREF_RE);
  assert.match(evidence.vaultAccount?.initialOwnersHash32 ?? '', HEX_64_RE);

  assert.match(evidence.payroll?.scriptHash ?? '', HEX_56_RE);
  assert.match(evidence.payroll?.seedRef ?? '', OUTREF_RE);
  assert.match(evidence.payroll?.lockRef ?? '', OUTREF_RE);

  const requiredTxEntries = [
    'publishGuard',
    'publishCore',
    'create',
    'fund100tAda',
    'configure',
    'gatewayPay2tAda',
    'revoke',
    'withdraw50tAdaGatewayOff',
    'closeGatewayOff',
    'payrollCreateLock',
    'payrollClaim3tAda',
  ];
  for (const key of requiredTxEntries) {
    const entry = evidence.transactions?.[key];
    assert.ok(entry && typeof entry === 'object', `Missing Preprod tx entry ${key}`);
    assert.match(entry.txHash ?? '', HEX_64_RE, `Invalid Preprod txHash for ${key}`);
  }
  assert.equal(evidence.transactions?.gatewayPay2tAda?.overCapRefusedStatus, 422);
  assert.equal(evidence.transactions?.gatewayPay2tAda?.idempotentReplayOk, true);
  assert.equal(evidence.transactions?.revoke?.postRevokeRefusal, 'POLICY_VIOLATION');

  assert.ok(Array.isArray(evidence.honestRemainingGaps) && evidence.honestRemainingGaps.length >= 3);
  const gapSummary = evidence.honestRemainingGaps.join('\n');
  assert.match(gapSummary, /USDM/i);
  assert.match(gapSummary, /x402/i);
  assert.match(gapSummary, /rewards|governance/i);

  const limitations = readText('release/v2/known-limitations.md');
  assert.match(limitations, /NOT_RUN/);
  assert.match(limitations, /INCOMPLETE/);
  const opReport = readText('release/v2/operator-validation-report.md');
  assert.match(opReport, /EXTERNAL_INTERVIEWS_NOT_RUN/);
  assert.match(opReport, /No Current Traction Claimed/);
});

test('C-P0-11 & C-FIX-07: node tools/v2/check.mjs M00B, import boundaries, and verification evidence reports pass', () => {
  const m00b = spawnSync(process.execPath, ['tools/v2/check.mjs', 'M00B'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(m00b.status, 0, m00b.stdout + m00b.stderr);
  assert.match(m00b.stdout, /M00 local schema, fixture, register and ownership checks passed/);

  const importsRes = spawnSync(process.execPath, ['tools/ownership/imports.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(importsRes.status, 0, importsRes.stdout + importsRes.stderr);
  assert.match(importsRes.stdout, /Import boundaries: \d+ source files accepted/);

  const smoke = readJson('verification/v2/devnet/smoke-report.json');
  assert.equal(smoke.ok, true);
  assert.equal(smoke.mode, 'smoke');
  assert.equal(smoke.readiness?.genesisVerified, true);
  assert.equal(smoke.readiness?.faucetReady, true);

  for (const [relReport, expectedGroup, expectedGates] of [
    ['verification/v2/devnet/s1-report.json', 'S1', ['M03', 'M04', 'M05', 'M06', 'M07']],
    ['verification/v2/devnet/s2-report.json', 'S2', ['M09', 'M10', 'M11', 'M12']],
  ]) {
    const report = readJson(relReport);
    assert.equal(report.ok, true, `${relReport} ok must be true`);
    assert.equal(report.group, expectedGroup);
    assert.deepEqual(report.gates, expectedGates);
    assert.equal(report.lifecycle?.teardownCompleted, true);
    assert.equal(report.lifecycle?.portsConfirmedFree, true);
    assert.equal(report.bookings?.length, expectedGates.length);
    for (const booking of report.bookings) {
      assert.equal(booking.evidence?.witnessed, true, `${booking.bookingId} must be witnessed`);
      assert.ok(Array.isArray(booking.txIds) && booking.txIds.length >= 2, `${booking.bookingId} needs txIds`);
      for (const txId of booking.txIds) {
        assert.match(txId, HEX_64_RE, `Invalid devnet txId in ${booking.bookingId}: ${txId}`);
      }
    }
  }

  const compose = readJson('verification/v2/deployment/compose-health.json');
  assert.equal(compose.composeFile, 'deploy/v2/compose.yaml');
  assert.equal(compose.checks?.composeConfigQuiet?.status, 'PASS');
  assert.match(String(compose.status ?? ''), /^(?:PASS|BLOCKED)/);
});

test('C-GAP-24 & security hygiene: zero tracked secrets and zero AI/typography markers in release/v2 and verification/v2/final', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);

  const forbiddenTracked = tracked.filter(
    (p) =>
      p === 'deploy/v2/.env' ||
      p.startsWith('deploy/v2/secrets/') ||
      p === 'off-chain/.env.local' ||
      /(?:^|\/)(?:\.env\.local|tokens\.json|credentials[^/]*\.json)$|\.(?:skey|vkey|sqlite|secret|pem)$/i.test(p),
  );
  assert.deepEqual(forbiddenTracked, [], `Forbidden secret paths tracked: ${forbiddenTracked.join(', ')}`);

  const forbiddenCharsRe = /[\u2013\u2014\u2018\u2019\u201c\u201d]/;
  const aiWords = [
    ['clau', 'de'].join(''),
    ['anthro', 'pic'].join(''),
    ['chat', 'gpt'].join(''),
    ['gpt', '-4'].join(''),
    ['open', 'ai'].join(''),
    ['llm', '-generated'].join(''),
    ['as an ', 'ai'].join(''),
  ];
  const aiMarkersRe = new RegExp(`\\b(?:${aiWords.join('|')})\\b`, 'i');

  const docAndTestFiles = [
    ...collectFiles('release/v2'),
    ...collectFiles('verification/v2/final'),
    ...collectFiles('verification/v2/devnet'),
  ].filter((p) => /\.(?:md|json|mjs|ts|txt)$/i.test(p));

  for (const rel of docAndTestFiles) {
    const content = readText(rel);
    assert.equal(
      forbiddenCharsRe.test(content),
      false,
      `Forbidden dash or curly quote in ${rel}`,
    );
    assert.equal(
      aiMarkersRe.test(content),
      false,
      `Forbidden AI marker in ${rel}`,
    );
  }

  assert.match(readText('LICENSE'), /Apache License/i);
  for (const pkgPath of [
    'package.json',
    'shared/v1/package.json',
    'shared/v2/package.json',
    'off-chain/package.json',
    'off-chain/engine/package.json',
    'off-chain/commerce/package.json',
    'off-chain/gateway/package.json',
    'off-chain/sdk/package.json',
    'off-chain/web/package.json',
  ]) {
    const pkg = readJson(pkgPath);
    assert.equal(pkg.license, 'Apache-2.0', `Missing Apache-2.0 license in ${pkgPath}`);
  }
});
