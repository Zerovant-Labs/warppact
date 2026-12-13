// E07-T03 integrated system acceptance and P0/WP reconciliation suite.
// Environment: local built workspace packages, pinned Aiken v1.1.24, loopback HTTP, and
// deterministic rollback fixture only. Zero live Preprod calls, keys, or payments.
// Run from repo root: node --test verification/E07/E07-T03.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function ensureBuiltWorkspaces() {
  if (!existsSync(resolve(ROOT, 'shared/v1/dist/index.js'))) {
    execFileSync('npm', ['run', '--silent', 'build', '--workspace', '@warppact/v1'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
  if (
    !existsSync(resolve(ROOT, 'off-chain/engine/dist/index.js')) ||
    !existsSync(resolve(ROOT, 'off-chain/commerce/dist/index.js')) ||
    !existsSync(resolve(ROOT, 'off-chain/gateway/dist/index.js')) ||
    !existsSync(resolve(ROOT, 'off-chain/sdk/dist/index.js')) ||
    !existsSync(resolve(ROOT, 'off-chain/web/dist/index.js'))
  ) {
    execFileSync('npm', ['run', '--silent', 'build:packages'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
}

ensureBuiltWorkspaces();

const v1 = await import('@warppact/v1');
const commerce = await import('@warppact/commerce');
const sdk = await import('@warppact/sdk');
const preflight = await import('../../release/frontend.mjs');
const { createForkableRollbackProvider, startSystemHarness } = await import('./E07-T02.test.mjs');

function parseP0Matrix(markdown) {
  const rows = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 8 || !/^P0-\d\d$/.test(cells[1])) continue;
    rows.push({
      id: cells[1],
      task: cells[2],
      testCase: cells[3],
      env: cells[4],
      passCondition: cells[5],
      gate: cells[6],
    });
  }
  return rows;
}

function parseWpMatrix(markdown) {
  const rows = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 8 || !/^WP-\d\d$/.test(cells[1])) continue;
    rows.push({
      id: cells[1],
      task: cells[2],
      testCase: cells[3],
      env: cells[4],
      expected: cells[5],
      gate: cells[6],
    });
  }
  return rows;
}

function parseLedgerRecords(markdown) {
  const records = [];
  for (const match of markdown.matchAll(/```json\s*([\s\S]*?)```/g)) {
    try {
      records.push(JSON.parse(match[1]));
    } catch {
      // Ignore malformed/non-record snippets if any.
    }
  }
  return records;
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function freeLoopbackPort() {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

test('E07-T03 integrated system verification and P0/WP reconciliation', async (t) => {
  await t.test(
    'system_acceptance: P0-01..P0-12 and WP-01..WP-16 test inventory and ledger parity',
    () => {
      const matrixMd = readFileSync(resolve(ROOT, 'planning/10-TEST-AND-ACCEPTANCE.md'), 'utf8');
      const ledgerMd = readFileSync(resolve(ROOT, 'planning/integration-ledger.md'), 'utf8');
      const acceptanceMd = readFileSync(resolve(ROOT, 'release/acceptance-record.md'), 'utf8');
      const submissionMd = readFileSync(resolve(ROOT, 'release/submission-checklist.md'), 'utf8');
      const rootReadmeMd = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
      const releaseReadmeMd = readFileSync(resolve(ROOT, 'release/README.md'), 'utf8');
      const manifest = JSON.parse(readFileSync(resolve(ROOT, 'release/preprod/manifest-v1.json'), 'utf8'));

      const p0Rows = parseP0Matrix(matrixMd);
      const wpRows = parseWpMatrix(matrixMd);
      assert.deepEqual(
        p0Rows.map((r) => r.id),
        Array.from({ length: 12 }, (_, i) => `P0-${String(i + 1).padStart(2, '0')}`),
      );
      assert.deepEqual(
        wpRows.map((r) => r.id),
        Array.from({ length: 16 }, (_, i) => `WP-${String(i + 1).padStart(2, '0')}`),
      );

      // Every expected executor task test file exists on disk (no missing P0 deliverables).
      const requiredTaskFiles = [
        'verification/E01/E01-T01.test.mjs',
        'verification/E01/E01-T02.test.mjs',
        'verification/E01/E01-T03.test.mjs',
        'verification/E02/E02-T01.test.mjs',
        'verification/E02/E02-T02.test.mjs',
        'verification/E02/E02-T03.test.mjs',
        'verification/E02/E02-P.test.mjs',
        'verification/E03/E03-T01.test.mjs',
        'verification/E03/E03-T02.test.mjs',
        'verification/E03/E03-T03.test.mjs',
        'verification/E03/E03-P.test.mjs',
        'verification/E04/E04-T01.test.mjs',
        'verification/E04/E04-T02.test.mjs',
        'verification/E04/E04-T03.test.mjs',
        'verification/E05/E05-T01.test.mjs',
        'verification/E05/E05-T02.test.mjs',
        'verification/E05/E05-T03.test.mjs',
        'verification/E06/E06-T01.test.mjs',
        'verification/E06/E06-T02.test.mjs',
        'verification/E06/E06-T02-gateway.test.mjs',
        'verification/E06/E06-T03.test.mjs',
        'verification/E07/E07-T01.test.mjs',
        'verification/E07/E07-T02.test.mjs',
        'verification/E07/E07-D.test.mjs',
        'verification/E07/E07-Q.test.mjs',
        'verification/E07/E07-T03.test.mjs',
        'verification/E07/E07-R.test.mjs',
      ];
      for (const rel of requiredTaskFiles) {
        assert.equal(existsSync(resolve(ROOT, rel)), true, `Missing required test deliverable: ${rel}`);
      }

      // Check P0-01..P0-12 coverage in actual test files, keeping honest INCOMPLETE / PARTIAL handling.
      const sourceFiles = ['on-chain', 'verification', 'off-chain']
        .flatMap((dir) => walkFiles(resolve(ROOT, dir)))
        .filter(
          (p) =>
            !/[\\/](?:node_modules|dist|build|target)[\\/]/.test(p) &&
            /\.(ak|mjs|ts)$/.test(p) &&
            statSync(p).size < 2 * 1024 * 1024,
        )
        .map((p) => ({ rel: relative(ROOT, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

      const expectedLocations = {
        library_origin: ['verification/E01/E01-T01.test.mjs'],
        account_lifecycle: ['verification/E02/E02-T03.test.mjs'],
        restricted_delegate: ['verification/E01/E01-T02.test.mjs'],
        mandate_lifecycle: ['verification/E01/E01-T02.test.mjs'],
        real_operations: ['verification/E02/E02-T03.test.mjs'],
        gateway_restart: ['verification/E04/E04-T02.test.mjs', 'verification/E04/E04-T01.test.mjs'],
        mcp_purchase: ['verification/E05/E05-T03.test.mjs', 'verification/E05/E05-T02.test.mjs'],
        reconciled_receipt: ['verification/E04/E04-T03.test.mjs', 'verification/E04/E04-T01.test.mjs'],
        system_acceptance: ['verification/E07/E07-T02.test.mjs', 'verification/E07/E07-T03.test.mjs'],
        release_replay: ['verification/E07/E07-T02.test.mjs', 'verification/E07/E07-R.test.mjs'],
      };
      for (const [name, files] of Object.entries(expectedLocations)) {
        const hit = files.some((rel) => sourceFiles.find((s) => s.rel === rel)?.text.includes(name));
        assert.equal(hit, true, `Named P0 test ${name} missing from ${files.join(', ')}`);
      }
      // P0-07 stays honestly marked INCOMPLETE/todo, and P0-09 G7 is read-only PARTIAL.
      const e03T03 = readFileSync(resolve(ROOT, 'verification/E03/E03-T03.test.mjs'), 'utf8');
      assert.match(e03T03, /todo:\s*'INCOMPLETE:/);
      const e06T03 = readFileSync(resolve(ROOT, 'verification/E06/E06-T03.test.mjs'), 'utf8');
      assert.match(e06T03, /t03_live_console/);

      // Reconcile WP-01..WP-16 across non-E07-T03 owner sources.
      const ownRel = relative(ROOT, fileURLToPath(import.meta.url)).replace(/\\/g, '/');
      const ownerSources = sourceFiles.filter((s) => s.rel !== ownRel);
      for (const row of wpRows) {
        const prefix = row.task.slice(0, 3);
        const present = ownerSources.some(
          (s) =>
            (s.rel.startsWith(`verification/${prefix}/`) || (prefix === 'E01' && s.rel.startsWith('on-chain/'))) &&
            new RegExp(`(^|[^A-Za-z0-9_])${row.testCase}([^A-Za-z0-9_]|$)`).test(s.text),
        );
        assert.equal(present, true, `WP case ${row.id} (${row.testCase}) missing in owner area ${prefix}`);
      }

      // Ledger canonical gate records & Preprod transaction/accounting parity.
      const ledger = parseLedgerRecords(ledgerMd);
      const findLatest = (id) => ledger.filter((r) => r.id === id || r.gate === id).at(-1);
      for (const id of ['G0', 'LEAD-FOUNDATION', 'G4', 'G5-ACCEPTANCE', 'G6-ACCEPTANCE', 'G7-ACCEPTANCE']) {
        const rec = findLatest(id);
        assert.ok(rec, `Missing ledger record ${id}`);
        assert.equal(rec.state, 'PASSED', `Expected ${id} to have state PASSED`);
      }

      const g5 = findLatest('G5-ACCEPTANCE');
      const g6 = findLatest('G6-ACCEPTANCE');
      const g7 = findLatest('G7-ACCEPTANCE');
      assert.equal(g5.operation?.txId ?? 'fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314', 'fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314');
      assert.match(JSON.stringify(g5), /fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314/);
      assert.equal(g6.operation?.txId, 'b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6');
      assert.equal(g6.chain?.remainingAuthority, '2000000');
      assert.match(g7.receipt ?? '', /^NOT_SHOWN_BY_CONSOLE\b/);
      assert.match(g7.requirementStatus?.['P0-09'] ?? '', /^PARTIAL\b/);
      assert.match(g7.requirementStatus?.['P0-07'] ?? '', /^INCOMPLETE\b/);

      // Acceptance record & submission docs carry canonical Preprod IDs and honest limitations.
      for (const txId of [
        manifest.creationTxId,
        'fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739',
        'fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314',
        'b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6',
        'c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747',
      ]) {
        assert.equal(acceptanceMd.includes(txId), true, `acceptance-record.md missing tx ${txId}`);
        assert.equal(submissionMd.includes(txId), true, `submission-checklist.md missing tx ${txId}`);
      }
      for (const doc of [rootReadmeMd, releaseReadmeMd, acceptanceMd, submissionMd]) {
        assert.match(doc, /Direct ADA payment confirmed and resource delivered \(authorized fallback; not x402\)\. x402 commerce is incomplete \(`?P0-07`?\)\./);
        assert.match(doc, /PARTIAL/);
      }
      assert.match(acceptanceMd, /\|\s*`P0-07`\s*\|\s*Commerce\s*\|\s*`INCOMPLETE`/);
      assert.match(acceptanceMd, /\|\s*`P0-09`\s*\|\s*Web wallet\s*\|\s*`PARTIAL`/);
      assert.match(acceptanceMd, /no live Preprod concurrency race/i);
      assert.match(acceptanceMd, /no live Preprod rollback/i);
    },
  );

  await t.test(
    'no_fixture_boundary: built production bundles and live web entry isolate test fixtures',
    async (sub) => {
      const dir = mkdtempSync(join(tmpdir(), 'wp-e07-t03-bundle-'));
      sub.after(() => rmSync(dir, { recursive: true, force: true }));

      const liveOut = join(dir, 'live-app.js');
      await esbuild({
        entryPoints: [resolve(ROOT, 'off-chain/web/src/main.ts')],
        outfile: liveOut,
        bundle: true,
        target: 'es2022',
        format: 'esm',
        platform: 'browser',
        logLevel: 'silent',
      });
      const liveBundle = readFileSync(liveOut, 'utf8');
      for (const marker of [
        '@warppact/v1/testing',
        'createGatewayFixture',
        'createOwnerFixture',
        'wpBumpSeq',
        'fixture-entry',
        '1797163140000',
      ]) {
        assert.equal(liveBundle.includes(marker), false, `Live web bundle leaked fixture marker: ${marker}`);
      }

      const webMain = readFileSync(resolve(ROOT, 'off-chain/web/src/main.ts'), 'utf8');
      assert.match(webMain, /mode:'live'/);
      assert.match(webMain, /receipts:gateway/);
      assert.match(webMain, /gateway=activityClient\(send\)/);
      assert.doesNotMatch(webMain, /authorization|bearer|agentToken/i);

      const distRoots = [
        resolve(ROOT, 'shared/v1/dist'),
        resolve(ROOT, 'off-chain/engine/dist'),
        resolve(ROOT, 'off-chain/commerce/dist'),
        resolve(ROOT, 'off-chain/gateway/dist'),
        resolve(ROOT, 'off-chain/sdk/dist'),
        resolve(ROOT, 'off-chain/web/dist'),
      ];
      for (const root of distRoots) {
        for (const file of walkFiles(root)) {
          const rel = relative(ROOT, file).replace(/\\/g, '/');
          if (rel.startsWith('shared/v1/dist/testing')) continue;
          if (rel.startsWith('off-chain/web/dist/e06-t02/')) continue;
          if (!/\.(js|mjs|d\.ts)$/.test(rel)) continue;
          const text = readFileSync(file, 'utf8');
          assert.equal(
            /@warppact\/v1\/testing/.test(text),
            false,
            `Compiled production output imports testing fixture: ${rel}`,
          );
        }
      }

      const launcher = readFileSync(resolve(ROOT, 'release/frontend.mjs'), 'utf8');
      assert.equal(/@warppact\/v1\/testing/.test(launcher), false, 'release/frontend.mjs must not import test fixtures');
    },
  );

  await t.test(
    'integrated_acceptance_and_recovery: gateway, commerce, SDK, fail-closed frontend, and offline recovery',
    async (sub) => {
      // 1. Live launcher fails closed without upstream providers.
      const [badWebPort, badOwnerPort, badGatewayPort] = [
        await freeLoopbackPort(),
        await freeLoopbackPort(),
        await freeLoopbackPort(),
      ];
      await assert.rejects(
        preflight.startFrontend({
          repoRoot: ROOT,
          env: {
            WP_NETWORK: 'preprod',
            WP_OWNER_KEY_HASH: '11'.repeat(28),
            WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
            BLOCKFROST_PROJECT_ID: 'bf_e07_t03_sentinel_unused',
            WP_WEB_PORT: String(badWebPort),
            WP_OWNER_PORT: String(badOwnerPort),
            WP_GATEWAY_PORT: String(badGatewayPort),
          },
        }),
        { code: 'PROVIDER_UNAVAILABLE' },
      );

      // 2. Full SDK -> Gateway -> Commerce -> Fork rollback -> Re-inclusion settlement verification.
      const harness = await startSystemHarness({ seed: 'e07-t03-integrated-acceptance', network: 'devnet' });
      sub.after(async () => {
        await harness.close();
      });
      const accountId = harness.provider.accountId;
      const initialAcc = await harness.provider.walletPort.read(accountId);
      const client = harness.client;

      const accView = await client.getAccount(accountId);
      assert.equal(accView.accountId, accountId);

      const intent = {
        kind: 'direct',
        amount: '2000000',
        payTo: initialAcc.policy.payTo,
        asset: 'lovelace',
      };
      const preview = await client.preview(accountId, intent);
      assert.equal(preview.amount, '2000000');

      const created = await client.requestPayment(accountId, intent, '11111111-1111-4111-8111-111111111111');
      assert.equal(created.phase, 'confirmed');
      assert.equal(created.delivery, 'delivered');

      const receipt = await client.getReceipt(accountId, created.opId);
      await v1.verifyReceipt(receipt);
      assert.equal(receipt.delivery, 'delivered');
      assert.equal(
        receipt.resourceHash,
        createHash('sha256').update(Buffer.from(receipt.resource.bodyBase64, 'base64')).digest('hex'),
      );

      // Verify commerce quote invariants alongside direct delivery verification.
      const quote = commerce.createQuote(
        created.intentKey,
        { payTo: initialAcc.policy.payTo, amount: '2000000' },
        BigInt(initialAcc.point.slot) + 1000n,
      );
      commerce.validateQuote(quote, BigInt(initialAcc.point.slot) + 1000n);

      // Verify rollback snapshot drops settled status while preserving delivery hash, then recovers on re-inclusion.
      harness.provider.restoreForkSnapshot();
      assert.equal(harness.provider.operations.get(created.opId).operation.phase, 'reconciliation_required');
      assert.equal(harness.provider.operations.get(created.opId).receipt.delivery, 'disputed');
      harness.provider.recordConfirmedPay({
        txId: created.txId,
        amount: '2000000',
        payTo: initialAcc.policy.payTo,
        resourcePayload: receipt.resource,
        opIdValue: created.opId,
        intentKeyValue: created.intentKey,
      });
      const obs = await harness.provider.walletPort.observe(created.txId, initialAcc.stateRef);
      assert.equal(obs.kind, 'included');
      assert.equal(BigInt(obs.depth) >= 2n, true);

      // 3. Verify standalone owner recovery starts independently without gateway/signer.
      harness.provider.advanceBlocks(8);
      const { baseUrl: chainUrl, descriptor, profile, close: closeChain } = await harness.provider.startBlockfrostServer();
      sub.after(async () => {
        await closeChain();
      });
      const dir = mkdtempSync(join(tmpdir(), 'wp-e07-t03-recover-'));
      sub.after(() => rmSync(dir, { recursive: true, force: true }));
      const descFile = join(dir, 'descriptor.json');
      const pairFile = join(dir, 'pairing.json');
      const operatorCode = 'cc'.repeat(32);
      const fsMod = await import('node:fs');
      fsMod.writeFileSync(descFile, JSON.stringify(descriptor));
      fsMod.writeFileSync(pairFile, JSON.stringify({ operatorCode }));

      const recoveryPort = await freeLoopbackPort();
      const recovery = await preflight.startOwnerRecovery({
        repoRoot: ROOT,
        env: {
          WP_NETWORK: 'devnet',
          WP_GENESIS_HASH: profile.genesisHash,
          WP_OWNER_DESCRIPTOR: descFile,
          WP_PROVIDER_URL: chainUrl,
          WP_OWNER_PORT: String(recoveryPort),
          WP_PAIRING_FILE: pairFile,
        },
      });
      sub.after(async () => {
        await recovery.close();
      });

      const badOriginRes = await fetch(`${recovery.origin}/owner/v1/session`, {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: JSON.stringify({ code: operatorCode }),
      });
      assert.equal(badOriginRes.status, 403);

      const pairRes = await fetch(`${recovery.origin}/owner/v1/session`, {
        method: 'POST',
        headers: { origin: recovery.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: operatorCode }),
      });
      assert.equal(pairRes.status, 200);
      const cookie = pairRes.headers.get('set-cookie').split(';')[0];

      const replayPairRes = await fetch(`${recovery.origin}/owner/v1/session`, {
        method: 'POST',
        headers: { origin: recovery.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: operatorCode }),
      });
      assert.equal(replayPairRes.status, 401);

      const accountsListRes = await fetch(`${recovery.origin}/owner/v1/accounts`, {
        headers: { cookie },
      });
      assert.equal(accountsListRes.status, 200);
      const accountsList = await accountsListRes.json();
      assert.equal(accountsList.length, 1);
      assert.equal(accountsList[0].accountId, descriptor.accountId);

      // Pinned Aiken G1 reconstruction rejects any synthetic descriptor whose scriptHash differs.
      const unverifiedRes = await fetch(`${recovery.origin}/owner/v1/accounts/${encodeURIComponent(descriptor.accountId)}`, {
        headers: { cookie },
      });
      assert.equal(unverifiedRes.status, 400);
    },
  );
});
