import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BATCH_GATE_OWNERS,
  BATCH_GROUP_GATES,
  CHAIN_REPORT_SCHEMA,
  DEFAULT_DEVNET_PORTS,
  DEFAULT_PROBE_ADDRESS,
  acquireExclusiveHostLock,
  buildWslBashCommand,
  computeSeedDigest,
  createDevnetBatchHarness,
  createSeededSnapshotStore,
  findBoundPortsInSsOutput,
  loadRequirementsRegister,
  main,
  parseChainCliArgs,
  redactLogLines,
  redactLogText,
  resolveBackendKind,
  resolveGatePlan,
  startDevnetWithScopedRetry,
  validateGateEvidence,
  verifyDevnetReadiness,
} from './chain.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TEST_ADDR = DEFAULT_PROBE_ADDRESS;
const TX_1 = 'aa'.repeat(32);
const TX_2 = 'bb'.repeat(32);
const BLK_0 = '00'.repeat(32);
const BLK_1 = '12'.repeat(32);
const BLK_2 = '34'.repeat(32);
const BLK_3 = '56'.repeat(32);
const SYNTHETIC_SECRET = 'preprod' + '0123456789abcdef0123';
const SYNTHETIC_BEARER = 'koios' + 'SecretTokenValue98765';

/**
 * @param {unknown} body
 * @param {number} [status]
 */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.failFirstAttempt]
 * @param {number} [opts.networkMagic]
 * @param {boolean} [opts.returnGenesisHash]
 * @param {string} [opts.genesisHash]
 */
function createMockYaciHarness(opts = {}) {
  const pidAlive = new Set();
  /** @type {Map<number, (info: {code: number | null, signal: string | null}) => void>} */
  const exitResolvers = new Map();
  /** @type {Array<{pid: number, signal: string}>} */
  const kills = [];
  let spawnCount = 0;
  let adminPoll = 0;
  let nowMs = 1_700_000_020_000;
  let blockHeight = 0;
  let portsInUse = false;
  let topupCount = 0;
  const genesisHash = opts.genesisHash ?? 'dd'.repeat(32);

  const hashForHeight = (/** @type {number} */ h) => {
    if (h === 0) return BLK_0;
    if (h === 1) return BLK_2;
    if (h >= 3) return BLK_3;
    return BLK_1;
  };

  /** @type {typeof globalThis.fetch} */
  const fetchMock = async (url, init = {}) => {
    const u = new URL(String(url));
    if (opts.failFirstAttempt && spawnCount === 1) {
      return jsonResponse({}, 503);
    }
    if (u.pathname === '/api/v1/genesis') {
      return jsonResponse({
        network_magic: opts.networkMagic ?? 42,
        system_start: 1700000000,
        epoch_length: 600,
        slot_length: 1,
        ...(opts.returnGenesisHash ? { genesis_hash: genesisHash } : {}),
      });
    }
    if (u.pathname === '/api/v1/blocks/0') {
      return jsonResponse({ hash: BLK_0, height: 0, slot: 0, epoch: 0 });
    }
    if (u.pathname === '/api/v1/blocks/latest') {
      const h = blockHeight;
      return jsonResponse({
        hash: hashForHeight(h),
        height: h,
        slot: h,
        epoch: 0,
        time: Math.floor(nowMs / 1000),
      });
    }
    const blkMatch = /^\/api\/v1\/blocks\/([0-9]+)$/.exec(u.pathname);
    if (blkMatch) {
      const h = Number(blkMatch[1]);
      return jsonResponse({ hash: hashForHeight(h), height: h, slot: h, epoch: 0 });
    }
    if (u.pathname === '/local-cluster/api/admin/devnet/tip') {
      adminPoll++;
      if (adminPoll >= 2 && blockHeight < 3) {
        blockHeight = 3;
      } else if (blockHeight >= 3) {
        blockHeight++;
      }
      return jsonResponse({ tips: [{ nodeName: 'node-1', blockNumber: blockHeight }] });
    }
    if (u.pathname === '/local-cluster/api/addresses/topup' && init.method === 'POST') {
      topupCount++;
      blockHeight = Math.max(blockHeight, 4);
      return jsonResponse({ ok: true });
    }
    if (u.pathname.startsWith('/api/v1/addresses/') && u.pathname.endsWith('/utxos')) {
      return jsonResponse([
        {
          tx_hash: TX_1,
          output_index: 0,
          address: TEST_ADDR,
          amount: [{ unit: 'lovelace', quantity: '2000000' }],
        },
      ]);
    }
    if (u.pathname === `/api/v1/txs/${TX_1}/utxos`) {
      return jsonResponse({ hash: TX_1, outputs: [{ output_index: 0, consumed_by_tx: null }] });
    }
    if (u.pathname === `/api/v1/txs/${TX_2}/redeemers`) {
      return jsonResponse([
        {
          purpose: 'spend',
          tx_index: 0,
          unit_mem: 145000,
          unit_steps: 42500000,
          fee: 185000,
        },
      ]);
    }
    return jsonResponse({}, 404);
  };

  /** @param {string} logFilePath */
  const createDeps = logFilePath => {
    const commandExists = (/** @type {string} */ cmd) => cmd === 'yaci-devkit';
    const checkPorts = async () => {
      if (portsInUse) {
        throw new Error('Port 8080 occupied');
      }
    };
    const isPidAlive = (/** @type {number} */ pid) => pidAlive.has(pid);
    const killProcess = (/** @type {number} */ pid, /** @type {NodeJS.Signals} */ signal) => {
      kills.push({ pid, signal });
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        pidAlive.delete(pid);
        portsInUse = false;
        const resolveExit = exitResolvers.get(pid);
        if (resolveExit) {
          exitResolvers.delete(pid);
          resolveExit({ code: 0, signal });
        }
      }
    };
    const spawnProcess = () => {
      spawnCount++;
      adminPoll = 0;
      blockHeight = 0;
      portsInUse = true;
      const pid = 9100 + spawnCount;
      pidAlive.add(pid);
      writeFileSync(
        logFilePath,
        `yaci starting Bearer ${SYNTHETIC_BEARER}\nproject_id=${SYNTHETIC_SECRET} ready\n`,
        'utf8'
      );
      const exited = new Promise(resolveExit => {
        exitResolvers.set(pid, resolveExit);
      });
      return { pid, exited };
    };
    const ensureStoppedAndVerifyPorts = async () => {
      for (const p of [...pidAlive]) {
        pidAlive.delete(p);
        const resolveExit = exitResolvers.get(p);
        if (resolveExit) {
          exitResolvers.delete(p);
          resolveExit({ code: 0, signal: 'SIGTERM' });
        }
      }
      portsInUse = false;
    };

    return {
      platform: 'win32',
      commandExists,
      checkPorts,
      isPidAlive,
      killProcess,
      spawnProcess,
      backend: {
        commandExists,
        checkPorts,
        spawnProcess,
        killProcess,
        ensureStoppedAndVerifyPorts,
      },
      fetch: fetchMock,
      clock: () => (nowMs += 10),
      sleep: async () => {},
      skipSignalHandlers: true,
    };
  };

  return {
    createDeps,
    getSpawnCount: () => spawnCount,
    getTopupCount: () => topupCount,
    getKills: () => kills,
    setPortsInUse: (/** @type {boolean} */ v) => {
      portsInUse = v;
    },
  };
}

test('chain runner passes syntax, strict tsc checkJs, LF encoding, stealth hygiene, and devnet/v2 wrapper exports', () => {
  const tscPath = resolve(ROOT, 'node_modules/typescript/bin/tsc');
  assert.equal(existsSync(tscPath), true);
  const tscOut = execFileSync(
    process.execPath,
    [
      tscPath,
      '--noEmit',
      '--strict',
      '--allowJs',
      '--checkJs',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      '--types',
      'node',
      resolve(ROOT, 'tools/v2/chain.mjs'),
      resolve(ROOT, 'tools/v2/chain.test.mjs'),
      resolve(ROOT, 'devnet/v2/index.ts'),
      resolve(ROOT, 'shared/v2/index.ts'),
    ],
    { cwd: ROOT, encoding: 'utf8', timeout: 30_000 }
  );
  assert.equal(tscOut.trim(), '');

  const badChars = /[\u2013\u2014\u2018\u2019\u201c\u201d\u00ab\u00bb]/;
  const sigPattern = new RegExp(
    '\\b(' +
      ['clau' + 'de', 'gemi' + 'ni', 'antigrav' + 'ity', 'cod' + 'ex', 'chat' + 'gpt', 'open' + 'ai', 'anthro' + 'pic', 'l' + 'lm'].join('|') +
      ')\\b|co-' + 'authored-' + 'by',
    'i'
  );
  for (const rel of ['tools/v2/chain.mjs', 'tools/v2/chain.test.mjs']) {
    const text = readFileSync(resolve(ROOT, rel), 'utf8');
    assert.equal(text.includes('\r'), false, `${rel} must use LF line endings`);
    assert.equal(badChars.test(text), false, `${rel} contains non-ASCII dash or curly quote`);
    assert.equal(sigPattern.test(text), false, `${rel} contains prohibited signature token`);
  }

  assert.equal(typeof acquireExclusiveHostLock, 'function');
  assert.equal(typeof startDevnetWithScopedRetry, 'function');
  assert.equal(typeof verifyDevnetReadiness, 'function');
  assert.equal(typeof createSeededSnapshotStore, 'function');
  assert.equal(typeof createDevnetBatchHarness, 'function');
  assert.equal(typeof validateGateEvidence, 'function');
  assert.equal(typeof computeSeedDigest, 'function');
  assert.deepEqual(BATCH_GROUP_GATES.S1, ['M03', 'M04', 'M05', 'M06', 'M07']);
  assert.deepEqual(BATCH_GROUP_GATES.S2, ['M09', 'M10', 'M11', 'M12']);
  assert.equal(BATCH_GATE_OWNERS.M03, 'W01');
  assert.equal(BATCH_GATE_OWNERS.M12, 'W08');
});

test('CLI parsing, requirements register cross-check, WSL helpers, and secret redaction hold', async () => {
  /** @type {string[]} */
  const outLines = [];
  /** @type {string[]} */
  const errLines = [];
  const helpCode = await main(['--help'], {}, {
    writeOut: t => outLines.push(t),
    writeErr: t => errLines.push(t),
    skipSignalHandlers: true,
  });
  assert.equal(helpCode, 0);
  assert.match(outLines.join('\n'), /S1: M03 \(W01\), M04 \(W02\)/);
  assert.match(outLines.join('\n'), /--smoke/);

  assert.throws(() => parseChainCliArgs(['S3', 'M03']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseChainCliArgs(['S1']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseChainCliArgs(['S1', 'M03', '--wsl', '--native']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseChainCliArgs(['S1', 'M03', '--retain', '--no-retain']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseChainCliArgs(['S1', 'M03', '--unknown-flag']), { code: 'INVALID_CONFIG' });
  assert.throws(() => parseChainCliArgs(['S1', 'M03', '--genesis-hash', 'xyz']), { code: 'INVALID_CONFIG' });

  const register = loadRequirementsRegister(ROOT);
  const s1Plan = resolveGatePlan('S1', 'ALL', register);
  assert.deepEqual(s1Plan.gates, ['M03', 'M04', 'M05', 'M06', 'M07']);
  assert.deepEqual(s1Plan.caseIdsByGate.M03, ['C-GAP-07', 'C-V2-04', 'C-INV-01']);
  assert.deepEqual(s1Plan.caseIdsByGate.M06, ['C-GAP-01', 'C-GAP-06', 'C-V2-07', 'C-WP-10', 'C-WP-11', 'C-INV-07']);
  assert.deepEqual(s1Plan.bootstrapCaseIds, ['C-FIX-11']);

  const s2Plan = resolveGatePlan('S2', 'ALL', register);
  assert.deepEqual(s2Plan.gates, ['M09', 'M10', 'M11', 'M12']);
  assert.deepEqual(s2Plan.caseIdsByGate.M12, ['C-V2-13', 'C-BIZ-07', 'C-INV-13']);
  assert.throws(() => resolveGatePlan('S1', 'M09', register), { code: 'INVALID_CONFIG' });

  const parsedWin = parseChainCliArgs(['S1', 'M03', '--wsl']);
  assert.equal(resolveBackendKind(parsedWin, 'win32'), 'wsl');
  assert.equal(resolveBackendKind(parsedWin, 'linux'), 'wsl');
  const parsedNative = parseChainCliArgs(['S1', 'M03', '--native']);
  assert.equal(resolveBackendKind(parsedNative, 'linux'), 'native');
  assert.throws(() => resolveBackendKind(parsedNative, 'win32'), { code: 'INVALID_CONFIG' });

  const wslCmd = buildWslBashCommand('yaci-devkit up --enable-yaci-store');
  assert.match(wslCmd, /^export PATH="\/opt\/wp-tools\/node-v22\.22\.0-linux-x64\/bin:/);
  assert.match(wslCmd, /yaci-devkit up --enable-yaci-store$/);

  const ssOut = [
    'tcp   LISTEN 0 128 127.0.0.1:8080 0.0.0.0:*',
    'tcp   LISTEN 0 128 [::]:1337 [::]:*',
    'tcp   LISTEN 0 128 127.0.0.1:53 0.0.0.0:*',
  ].join('\n');
  assert.deepEqual(findBoundPortsInSsOutput(ssOut, DEFAULT_DEVNET_PORTS), [8080, 1337]);

  const syntheticCardanoKey = 'ed25519e_sk1' + 'mqgzsggq4y8z3s9ap0zta7y4xfcfm2pxf5ya3hwacvmlwd82t3d';
  const scrubbed = redactLogText(
    `\x1b[1;36mPayment Key\x1b[0m : ${syntheticCardanoKey} Bearer ${SYNTHETIC_BEARER} project_id=${SYNTHETIC_SECRET} https://alice:pass12345@node.invalid/api`,
    [SYNTHETIC_SECRET, SYNTHETIC_BEARER]
  );
  assert.equal(scrubbed.includes(SYNTHETIC_SECRET), false);
  assert.equal(scrubbed.includes(SYNTHETIC_BEARER), false);
  assert.equal(scrubbed.includes('pass12345'), false);
  assert.equal(scrubbed.includes('ed25519e_sk'), false);
  assert.equal(scrubbed.includes('\x1b['), false);

  const lines = redactLogLines(['line1', `token=${SYNTHETIC_BEARER}`], [SYNTHETIC_BEARER]);
  assert.equal(lines.length, 2);
  assert.equal(lines.join('\n').includes(SYNTHETIC_BEARER), false);
});

test('dry-run validates S1 and S2 plans, computes seed digest, and writes zero repo clutter', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-chain-dry-'));
  try {
    const outFile = join(workDir, 'dry-run-report.json');
    /** @type {string[]} */
    const stdoutBuf = [];
    const code = await main(
      ['S1', 'ALL', '--dry-run', '--runtime-dir', workDir, '--out', outFile],
      {},
      {
        platform: 'linux',
        commandExists: () => true,
        writeOut: t => stdoutBuf.push(t),
        writeErr: t => stdoutBuf.push(t),
        skipSignalHandlers: true,
      }
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(stdoutBuf.join('\n'));
    assert.equal(parsed.schemaVersion, CHAIN_REPORT_SCHEMA);
    assert.equal(parsed.mode, 'dry-run');
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.gates, ['M03', 'M04', 'M05', 'M06', 'M07']);
    assert.equal(parsed.runtime.backend, 'native');
    assert.equal(parsed.runtime.yaciBinaryAvailable, true);
    assert.match(parsed.seedDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), parsed);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('batched S1 and S2 execution targets 2 total starts, saves pre/post UTxOs, txIds, executionUnits, chainPoints, and redacted logs', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-chain-batch-'));
  try {
    const harness = createMockYaciHarness({ returnGenesisHash: true });
    const register = loadRequirementsRegister(ROOT);

    /** @param {'S1' | 'S2'} group */
    const makeGateRunners = group => {
      /** @type {Record<string, (ctx: unknown) => Promise<unknown>>} */
      const runners = {};
      for (const gate of BATCH_GROUP_GATES[group]) {
        const plan = resolveGatePlan(group, gate, register);
        runners[gate] = async (/** @type {any} */ ctx) => {
          const tip = ctx.handle.readiness.readyTip;
          return {
            evidence: {
              group,
              gate,
              owner: BATCH_GATE_OWNERS[gate],
              caseIds: plan.caseIdsByGate[gate],
              txIds: [TX_2],
              consumedRefs: [`${TX_1}#0`],
              beforeUtxos: [{ ref: `${TX_1}#0`, address: TEST_ADDR, lovelace: '50000000' }],
              afterUtxos: [{ ref: `${TX_2}#0`, address: TEST_ADDR, lovelace: '47500000' }],
              units: { lovelace: '47500000' },
              point: { slot: tip.slot, block: tip.block },
              witnessed: true,
            },
          };
        };
      }
      return runners;
    };

    const s1Out = join(workDir, 's1-report.json');
    /** @type {string[]} */
    const s1Stdout = [];
    const s1Code = await main(
      ['S1', 'ALL', '--runtime-dir', join(workDir, 'rt1'), '--out', s1Out],
      { BLOCKFROST_PROJECT_ID: SYNTHETIC_SECRET },
      {
        ...harness.createDeps(join(workDir, 'rt1', 'yaci-devnet.log')),
        gateRunners: makeGateRunners('S1'),
        writeOut: t => s1Stdout.push(t),
        writeErr: t => s1Stdout.push(t),
      }
    );
    assert.equal(s1Code, 0);
    const s1Report = JSON.parse(s1Stdout.join('\n'));
    assert.equal(s1Report.lifecycle.startsUsed, 1);
    assert.equal(s1Report.lifecycle.reusesUsed, 4);
    assert.equal(s1Report.lifecycle.teardownCompleted, true);
    assert.equal(s1Report.lifecycle.portsConfirmedFree, true);
    assert.equal(s1Report.bookings.length, 5);
    assert.equal(s1Report.summary.preUtxos.length, 5);
    assert.equal(s1Report.summary.postUtxos.length, 5);
    assert.deepEqual(s1Report.summary.txIds, [TX_2]);
    assert.equal(s1Report.summary.executionUnits.length, 5);
    assert.equal(s1Report.summary.executionUnits[0].unitMem, '145000');
    assert.equal(s1Report.summary.chainPoints.length, 5);
    assert.equal(s1Report.logs.join('\n').includes(SYNTHETIC_SECRET), false);
    assert.equal(s1Report.logs.join('\n').includes(SYNTHETIC_BEARER), false);
    assert.equal(existsSync(join(workDir, 'rt1', 'yaci-host.lock')), false);

    const s2Out = join(workDir, 's2-report.json');
    /** @type {string[]} */
    const s2Stdout = [];
    const s2Code = await main(
      ['S2', 'ALL', '--runtime-dir', join(workDir, 'rt2'), '--out', s2Out],
      { BLOCKFROST_PROJECT_ID: SYNTHETIC_SECRET },
      {
        ...harness.createDeps(join(workDir, 'rt2', 'yaci-devnet.log')),
        gateRunners: makeGateRunners('S2'),
        writeOut: t => s2Stdout.push(t),
        writeErr: t => s2Stdout.push(t),
      }
    );
    assert.equal(s2Code, 0);
    const s2Report = JSON.parse(s2Stdout.join('\n'));
    assert.equal(s2Report.lifecycle.startsUsed, 1);
    assert.equal(s2Report.lifecycle.reusesUsed, 3);
    assert.equal(s2Report.lifecycle.teardownCompleted, true);
    assert.equal(harness.getSpawnCount(), 2);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('retain-between-bookings reuses healthy devnet across CLI invocations and teardown cleans up', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-chain-retain-'));
  try {
    const rtDir = join(workDir, 'rt');
    const harness = createMockYaciHarness({ returnGenesisHash: false });
    const register = loadRequirementsRegister(ROOT);
    const m03Plan = resolveGatePlan('S1', 'M03', register);
    const m04Plan = resolveGatePlan('S1', 'M04', register);

    /** @param {string} gate @param {readonly string[]} caseIds */
    const mkRunner = (gate, caseIds) => async (/** @type {any} */ ctx) => ({
      evidence: {
        group: 'S1',
        gate,
        owner: BATCH_GATE_OWNERS[gate],
        caseIds,
        txIds: [TX_2],
        consumedRefs: [`${TX_1}#0`],
        beforeUtxos: [{ ref: `${TX_1}#0`, address: TEST_ADDR, lovelace: '10000000' }],
        afterUtxos: [{ ref: `${TX_2}#0`, address: TEST_ADDR, lovelace: '8000000' }],
        units: { lovelace: '8000000' },
        point: { slot: ctx.handle.readiness.readyTip.slot, block: ctx.handle.readiness.readyTip.block },
        witnessed: true,
      },
    });

    /** @type {string[]} */
    const out1 = [];
    const code1 = await main(
      ['S1', 'M03', '--retain', '--runtime-dir', rtDir],
      {},
      {
        ...harness.createDeps(join(rtDir, 'yaci-devnet.log')),
        gateRunners: { M03: mkRunner('M03', m03Plan.caseIdsByGate.M03) },
        writeOut: t => out1.push(t),
        writeErr: t => out1.push(t),
      }
    );
    assert.equal(code1, 0);
    const rep1 = JSON.parse(out1.join('\n'));
    assert.equal(rep1.lifecycle.startsUsed, 1);
    assert.equal(rep1.lifecycle.retainedHealthy, true);
    assert.equal(rep1.lifecycle.teardownCompleted, false);
    assert.equal(existsSync(join(rtDir, 'yaci-seeded-snapshot.json')), true);
    assert.equal(existsSync(join(rtDir, 'yaci-host.lock')), false);

    // Second booking reuses retained devnet without respawning, then tears down cleanly.
    /** @type {string[]} */
    const out2 = [];
    const code2 = await main(
      ['S1', 'M04', '--runtime-dir', rtDir],
      {},
      {
        ...harness.createDeps(join(rtDir, 'yaci-devnet.log')),
        gateRunners: { M04: mkRunner('M04', m04Plan.caseIdsByGate.M04) },
        writeOut: t => out2.push(t),
        writeErr: t => out2.push(t),
      }
    );
    assert.equal(code2, 0);
    const rep2 = JSON.parse(out2.join('\n'));
    assert.equal(rep2.lifecycle.startsUsed, 0);
    assert.equal(rep2.lifecycle.reusesUsed, 1);
    assert.equal(rep2.lifecycle.teardownCompleted, true);
    assert.equal(rep2.lifecycle.portsConfirmedFree, true);
    assert.equal(harness.getSpawnCount(), 1);
    assert.equal(existsSync(join(rtDir, 'yaci-seeded-snapshot.json')), false);

    // Explicit --teardown verifies clean stop and port release even if stale files exist.
    writeFileSync(join(rtDir, 'yaci-wrapper.pid'), '999999', 'utf8');
    /** @type {string[]} */
    const tdOut = [];
    const tdCode = await main(
      ['--teardown', '--runtime-dir', rtDir],
      {},
      {
        ...harness.createDeps(join(rtDir, 'yaci-devnet.log')),
        writeOut: t => tdOut.push(t),
        writeErr: t => tdOut.push(t),
      }
    );
    assert.equal(tdCode, 0);
    const tdRep = JSON.parse(tdOut.join('\n'));
    assert.equal(tdRep.mode, 'teardown');
    assert.equal(tdRep.lifecycle.portsConfirmedFree, true);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('smoke test mode verifies genesis, advancing tip, faucet funded input, redacted logs, and port cleanup; failure paths fail closed', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-chain-smoke-'));
  try {
    const rtDir = join(workDir, 'rt-smoke');
    const retryHarness = createMockYaciHarness({ failFirstAttempt: true });
    /** @type {string[]} */
    const smokeOut = [];
    const smokeCode = await main(
      ['--smoke', '--runtime-dir', rtDir, '--startup-timeout-ms', '150', '--poll-interval-ms', '1'],
      { BLOCKFROST_PROJECT_ID: SYNTHETIC_SECRET, WP_KOIOS_BEARER_TOKEN: SYNTHETIC_BEARER },
      {
        ...retryHarness.createDeps(join(rtDir, 'yaci-devnet.log')),
        writeOut: t => smokeOut.push(t),
        writeErr: t => smokeOut.push(t),
      }
    );
    assert.equal(smokeCode, 0);
    const smokeRep = JSON.parse(smokeOut.join('\n'));
    assert.equal(smokeRep.mode, 'smoke');
    assert.equal(smokeRep.readiness.genesisVerified, true);
    assert.equal(smokeRep.lifecycle.attempts[0].code, 'STARTUP_TIMEOUT');
    assert.equal(smokeRep.lifecycle.attempts[0].cleanedUp, true);
    assert.equal(smokeRep.lifecycle.attempts[1].outcome, 'ready');
    assert.equal(smokeRep.lifecycle.portsConfirmedFree, true);
    assert.deepEqual(smokeRep.fundedRefs, [`${TX_1}#0`]);
    assert.equal(retryHarness.getSpawnCount(), 2);
    assert.equal(smokeRep.logs.join('\n').includes(SYNTHETIC_SECRET), false);
    assert.equal(smokeRep.logs.join('\n').includes(SYNTHETIC_BEARER), false);
    assert.equal(existsSync(join(rtDir, 'yaci-host.lock')), false);

    // Genesis mismatch fails without retry.
    const badGenHarness = createMockYaciHarness({ networkMagic: 999 });
    /** @type {string[]} */
    const genErr = [];
    const genCode = await main(
      ['--smoke', '--runtime-dir', join(workDir, 'rt-gen')],
      {},
      {
        ...badGenHarness.createDeps(join(workDir, 'rt-gen', 'yaci-devnet.log')),
        writeOut: t => genErr.push(t),
        writeErr: t => genErr.push(t),
      }
    );
    assert.equal(genCode, 1);
    const genRep = JSON.parse(genErr.join('\n'));
    assert.equal(genRep.error.code, 'GENESIS_MISMATCH');
    assert.equal(badGenHarness.getSpawnCount(), 1);

    // Runner failure while --retain is active must still tear down and fail closed.
    const failHarness = createMockYaciHarness({});
    /** @type {string[]} */
    const failErr = [];
    const failCode = await main(
      ['S1', 'M03', '--retain', '--runtime-dir', join(workDir, 'rt-fail')],
      {},
      {
        ...failHarness.createDeps(join(workDir, 'rt-fail', 'yaci-devnet.log')),
        gateRunners: {
          M03: async () => {
            throw new Error('simulated M03 assertion failure');
          },
        },
        writeOut: t => failErr.push(t),
        writeErr: t => failErr.push(t),
      }
    );
    assert.equal(failCode, 1);
    assert.equal(existsSync(join(workDir, 'rt-fail', 'yaci-host.lock')), false);

    // Missing runner fails before spawning devnet.
    const noRunnerHarness = createMockYaciHarness({});
    /** @type {string[]} */
    const missErr = [];
    const missCode = await main(
      ['S1', 'M03', '--runtime-dir', join(workDir, 'rt-miss')],
      {},
      {
        ...noRunnerHarness.createDeps(join(workDir, 'rt-miss', 'yaci-devnet.log')),
        writeOut: t => missErr.push(t),
        writeErr: t => missErr.push(t),
      }
    );
    assert.equal(missCode, 1);
    assert.equal(noRunnerHarness.getSpawnCount(), 0);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('file-based --runner discovery, LOCK_HELD contention, invalid gate evidence rejection, and TEARDOWN_FAILED enforcement', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-chain-edge-'));
  try {
    const rtDir = join(workDir, 'rt-edge');
    const runnerPath = join(workDir, 'm03-runner.mjs');
    const register = loadRequirementsRegister(ROOT);
    const m03Plan = resolveGatePlan('S1', 'M03', register);

    writeFileSync(
      runnerPath,
      [
        'export async function runGate(ctx) {',
        '  const tip = ctx.handle.readiness.readyTip;',
        '  return {',
        '    evidence: {',
        '      group: ctx.group,',
        '      gate: ctx.gate,',
        '      owner: ctx.owner,',
        '      caseIds: ctx.caseIds,',
        `      txIds: ['${TX_2}'],`,
        `      consumedRefs: ['${TX_1}#0'],`,
        `      beforeUtxos: [{ ref: '${TX_1}#0', address: ctx.handle.readiness ? '${TEST_ADDR}' : '', lovelace: '5000000' }],`,
        `      afterUtxos: [{ ref: '${TX_2}#0', address: '${TEST_ADDR}', lovelace: '3500000' }],`,
        `      units: { lovelace: '3500000' },`,
        '      point: { slot: tip.slot, block: tip.block },',
        '      witnessed: true,',
        '    },',
        '  };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );

    const h1 = createMockYaciHarness({ returnGenesisHash: true });
    /** @type {string[]} */
    const runnerOut = [];
    const runnerCode = await main(
      ['S1', 'M03', '--runner', runnerPath, '--runtime-dir', rtDir],
      {},
      {
        ...h1.createDeps(join(rtDir, 'yaci-devnet.log')),
        writeOut: t => runnerOut.push(t),
        writeErr: t => runnerOut.push(t),
      }
    );
    assert.equal(runnerCode, 0);
    const rep = JSON.parse(runnerOut.join('\n'));
    assert.equal(rep.bookings[0].runnerSource, runnerPath);
    assert.deepEqual(rep.bookings[0].caseIds, m03Plan.caseIdsByGate.M03);

    // LOCK_HELD refuses concurrent booking cleanly without spawning devnet.
    const lockHandle = await acquireExclusiveHostLock({
      lockFilePath: join(rtDir, 'yaci-host.lock'),
      bookingId: 'active-holder',
      ports: DEFAULT_DEVNET_PORTS,
      pid: process.pid,
      isPidAlive: p => p === process.pid,
      checkPorts: async () => {},
    });
    try {
      const hLock = createMockYaciHarness({});
      /** @type {string[]} */
      const lockErr = [];
      const lockCode = await main(
        ['S1', 'M03', '--runner', runnerPath, '--runtime-dir', rtDir],
        {},
        {
          ...hLock.createDeps(join(rtDir, 'yaci-devnet.log')),
          isPidAlive: p => p === process.pid,
          writeOut: t => lockErr.push(t),
          writeErr: t => lockErr.push(t),
        }
      );
      assert.equal(lockCode, 1);
      const lockRep = JSON.parse(lockErr.join('\n'));
      assert.equal(lockRep.error.code, 'LOCK_HELD');
      assert.equal(hLock.getSpawnCount(), 0);
    } finally {
      lockHandle.release();
    }

    // Invalid evidence (witnessed: false) is rejected and devnet is torn down.
    const hBad = createMockYaciHarness({});
    /** @type {string[]} */
    const badErr = [];
    const badCode = await main(
      ['S1', 'M03', '--runtime-dir', join(workDir, 'rt-bad-ev')],
      {},
      {
        ...hBad.createDeps(join(workDir, 'rt-bad-ev', 'yaci-devnet.log')),
        gateRunners: {
          M03: async (/** @type {any} */ ctx) => ({
            group: 'S1',
            gate: 'M03',
            owner: 'W01',
            caseIds: m03Plan.caseIdsByGate.M03,
            txIds: [TX_2],
            consumedRefs: [`${TX_1}#0`],
            beforeUtxos: [{ ref: `${TX_1}#0`, address: TEST_ADDR, lovelace: '5000000' }],
            afterUtxos: [{ ref: `${TX_2}#0`, address: TEST_ADDR, lovelace: '3500000' }],
            units: { lovelace: '3500000' },
            point: { slot: ctx.handle.readiness.readyTip.slot, block: ctx.handle.readiness.readyTip.block },
            witnessed: false,
          }),
        },
        writeOut: t => badErr.push(t),
        writeErr: t => badErr.push(t),
      }
    );
    assert.equal(badCode, 1);
    assert.equal(existsSync(join(workDir, 'rt-bad-ev', 'yaci-host.lock')), false);

    // TEARDOWN_FAILED surfaces when ports stay occupied after teardown.
    const hPort = createMockYaciHarness({});
    const depsPort = hPort.createDeps(join(workDir, 'rt-td-fail', 'yaci-devnet.log'));
    depsPort.backend.ensureStoppedAndVerifyPorts = async () => {
      throw new Error('Port 8080 still occupied');
    };
    /** @type {string[]} */
    const tdFailErr = [];
    const tdFailCode = await main(
      ['--teardown', '--runtime-dir', join(workDir, 'rt-td-fail')],
      {},
      {
        ...depsPort,
        writeOut: t => tdFailErr.push(t),
        writeErr: t => tdFailErr.push(t),
      }
    );
    assert.equal(tdFailCode, 1);
    const tdFailRep = JSON.parse(tdFailErr.join('\n'));
    assert.match(tdFailRep.error.message, /Port 8080 still occupied/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
