// E07-R release candidate verification and clean-checkout replay checks (G8 / P0-12).
// Purely offline / read-only over repository artifacts, provenance, locks, manifests, and saved evidence.
// Never signs, broadcasts, or triggers live Preprod payments.
// Run from repo root: node --test verification/E07/E07-R.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as preflight from '../../release/frontend.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const G0_SHA = '17559462a85b7fcbdba5f9c8489b6e06626edd64';
const F0_SHA = '7ede4872c89e1e12b5603587e29e62d782718950';
const EXPECTED_MANIFEST_SHA256 = '3284048e4f3b18c55e8119329aa3dfffa909312da05b4c26dfdbb5cee91eb17c';
const EXPECTED_BLUEPRINT_SHA256 = 'ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae';
const DEPLOYED_OWNER_HASH = 'd565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a';
const DEPLOYED_SEED_REF = '41eaf9ff13c48ea87cdd8739a256e6b1b92a68f503f665dab325ae84f04320b8#0';

function sha256File(relPath) {
  return createHash('sha256').update(readFileSync(resolve(ROOT, relPath))).digest('hex');
}

function runNodeScript(args) {
  return execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
}

test('E07-R release candidate replay and provenance', async (t) => {
  await t.test(
    'release_replay: G0/F0 provenance ancestry, clean tracked tree, and ownership/import/artifact gates',
    () => {
      for (const ancestor of [G0_SHA, F0_SHA]) {
        execFileSync('git', ['merge-base', '--is-ancestor', ancestor, 'HEAD'], { cwd: ROOT });
      }
      const isShallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
        cwd: ROOT,
        encoding: 'utf8',
      }).trim();
      if (isShallow === 'false') {
        const roots = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], {
          cwd: ROOT,
          encoding: 'utf8',
        })
          .trim()
          .split(/\r?\n/)
          .filter(Boolean);
        assert.deepEqual(roots, [G0_SHA], 'Repository must descend cleanly from the G0 scaffold root');
      }

      const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      const forbiddenTracked = tracked.filter((p) =>
        /(?:^|\/)(?:\.env\.local|tokens\.json|credentials[^/]*\.json)$|\.(?:skey|vkey|sqlite|secret|pem)$/i.test(
          p,
        ),
      );
      assert.deepEqual(forbiddenTracked, [], 'No private keys, tokens, databases, or .env.local files may be tracked');
      if (tracked.includes('.env')) {
        const trackedEnv = readFileSync(resolve(ROOT, '.env'), 'utf8');
        assert.equal(trackedEnv.includes('BLOCKFROST_PROJECT_ID'), false, 'Tracked devnet .env template must hold no Blockfrost key');
      }

      assert.match(runNodeScript(['tools/ownership/check.mjs', '--inventory']), /Ownership inventory:\s+\d+\s+paths/);
      assert.match(runNodeScript(['tools/ownership/imports.mjs']), /accepted/);
      assert.match(runNodeScript(['tools/ownership/artifacts.mjs', '--check']), /Verified \d+ artifact hashes/);
    },
  );

  await t.test(
    'release_manifest_blueprint_and_licenses: pinned toolchain, Preprod manifest, .env.example, and locks',
    () => {
      const aikenVersion = preflight.ensurePinnedAiken();
      assert.match(aikenVersion, /^aiken v1\.1\.24\+/);

      const blueprint = preflight.validateBlueprintArtifact({ repoRoot: ROOT });
      assert.equal(blueprint.blueprintSha256, EXPECTED_BLUEPRINT_SHA256);

      assert.equal(sha256File('release/preprod/manifest-v1.json'), EXPECTED_MANIFEST_SHA256);
      const manifest = JSON.parse(readFileSync(resolve(ROOT, 'release/preprod/manifest-v1.json'), 'utf8'));
      const verified = preflight.validateExpectedManifest(manifest, {
        expectedBlueprintSha256: EXPECTED_BLUEPRINT_SHA256,
        expectedGenesisHash: preflight.PREPROD_DEFAULTS.shelleyGenesisHash,
        expectedOwnerKeyHash: DEPLOYED_OWNER_HASH,
        expectedSeedRef: DEPLOYED_SEED_REF,
      });
      assert.equal(verified.accountId, `preprod:${manifest.appliedScriptHash}.${manifest.markerAssetName}`);
      assert.equal(verified.creationTxId, manifest.creationTxId);

      const envExample = readFileSync(resolve(ROOT, '.env.example'), 'utf8');
      for (const requiredBlank of [
        'BLOCKFROST_PROJECT_ID=',
        'WP_SMOKE_MODE=',
        'WP_OWNER_DESCRIPTOR=',
        'WP_DELEGATE_KEY_FILE=',
        'WP_AGENT_TOKEN_FILE=',
        'WP_PAIRING_FILE=',
      ]) {
        const line = envExample.split(/\r?\n/).find((l) => l.startsWith(requiredBlank));
        assert.ok(line !== undefined, `.env.example missing ${requiredBlank}`);
        assert.equal(line.slice(requiredBlank.length).trim(), '', `.env.example secret/runtime value must be blank: ${requiredBlank}`);
      }

      const aikenToml = readFileSync(resolve(ROOT, 'on-chain/aiken.toml'), 'utf8');
      assert.match(aikenToml, /license\s*=\s*"Apache-2\.0"/);
      assert.match(aikenToml, /contracts-library-aiken"[\s\S]*version\s*=\s*"v0\.2\.0"/);

      const lock = JSON.parse(readFileSync(resolve(ROOT, 'package-lock.json'), 'utf8'));
      const pkgs = lock.packages ?? {};
      const expectedPins = {
        'node_modules/@contracts-library/meshjs': '0.2.0',
        'node_modules/@meshsdk/core': '2.0.1',
        'node_modules/@meshsdk/transaction': '2.0.1',
        'node_modules/@x402/core': '2.26.0',
        'node_modules/@x402/cardano': '2.26.0',
        'node_modules/@modelcontextprotocol/sdk': '1.26.0',
        'node_modules/@harmoniclabs/cbor': '1.6.0',
        'node_modules/blakejs': '1.2.1',
        'node_modules/dotenv': '16.6.1',
        'node_modules/playwright': '1.58.2',
        'node_modules/typescript': '5.9.3',
        'node_modules/vitest': '2.1.9',
      };
      for (const [pkgPath, expectedVer] of Object.entries(expectedPins)) {
        assert.equal(pkgs[pkgPath]?.version, expectedVer, `Lockfile mismatch for ${pkgPath}`);
      }
    },
  );

  await t.test(
    'fresh_clone_script_and_evidence_integrity: release/fresh-clone-verify.sh contract and canonical release docs',
    () => {
      const replayScriptRel = 'release/fresh-clone-verify.sh';
      const replayScriptPath = resolve(ROOT, replayScriptRel);
      assert.equal(existsSync(replayScriptPath), true, 'Missing release/fresh-clone-verify.sh');
      const replayScript = readFileSync(replayScriptPath, 'utf8');
      assert.equal(replayScript.includes('\r\n'), false, 'release/fresh-clone-verify.sh must use LF line endings');
      assert.match(replayScript, /npm ci --ignore-scripts/);
      assert.match(replayScript, /just build/);
      assert.match(replayScript, /CARDANO_INIT_REQUIRE_DEVNET=1 just test/);
      assert.match(replayScript, /verification\/E07\/E07-R\.test\.mjs/);
      assert.match(replayScript, /unset .*WP_SMOKE_MODE/);
      assert.equal(/WP_SMOKE_MODE=authorized/.test(replayScript), false, 'Fresh-clone verify script must never enable Preprod writes');

      const shCheck = spawnSync('sh', ['-n', replayScriptPath], { encoding: 'utf8' });
      if (!shCheck.error) {
        assert.equal(shCheck.status, 0, `sh -n ${replayScriptRel} failed: ${shCheck.stderr}`);
      }

      const acceptance = readFileSync(resolve(ROOT, 'release/acceptance-record.md'), 'utf8');
      const checklist = readFileSync(resolve(ROOT, 'release/submission-checklist.md'), 'utf8');
      assert.match(acceptance, /## 8\. Release-Candidate Fresh-Clone Verification/);
      assert.match(acceptance, /30 December 2026/);
      assert.match(checklist, /30 December 2026/);
      assert.match(checklist, /## 4\. Upstream Attribution and Verified Licenses/);
      for (const id of [
        'cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245',
        'fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739',
        'fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314',
        'b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6',
        'c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747',
      ]) {
        assert.equal(acceptance.includes(id), true, `acceptance-record.md missing ${id}`);
        assert.equal(checklist.includes(id), true, `submission-checklist.md missing ${id}`);
      }
    },
  );
});
