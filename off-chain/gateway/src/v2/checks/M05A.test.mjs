import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  encode as encodeWire,
  intent as intentCodec,
  operation as operationCodec,
  receipt as receiptCodec,
} from '../../../../../shared/v2/index.ts';
import {
  FAILURE_STATUS,
  GatewayFailure,
  createGatewayV2,
  createIsolatedSignerAdapter,
  hashIntent,
  redactSecrets,
  sha256Hex,
  unsealSignedRef,
  vaultId,
} from '../index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');
const GATEWAY_V2_PATH = resolve(HERE, '../index.ts');

const NET_A = '16'.repeat(32);
const NET_B = '27'.repeat(32);
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACC_1 = '11'.repeat(28);
const ACC_2 = '22'.repeat(28);
const ACC_3 = '33'.repeat(28);
const ACC_4 = '44'.repeat(28);
const ACC_5 = '55'.repeat(28);
const ACC_6 = '66'.repeat(28);
const ACC_7 = '77'.repeat(28);
const PRIN_1 = '11111111-1111-4111-8111-111111111111';
const PRIN_2 = '22222222-2222-4222-8222-222222222222';
const PRIN_3 = '33333333-3333-4333-8333-333333333333';
const MERCHANT_1 = 'ab'.repeat(32);
const GRANT_ID = 'cd'.repeat(32);
const OWNER_KEY = 'aa'.repeat(28);
const DEL_KEY = 'bb'.repeat(28);
const ADDR_1 = '00'.repeat(29);
const TX_1 = 'de'.repeat(32);
const TX_2 = 'ef'.repeat(32);
const REF_0 = '01'.repeat(32) + '#0';
const REF_1 = '02'.repeat(32) + '#0';
const BLOCK_1 = 'f1'.repeat(32);
const BLOCK_2 = 'f2'.repeat(32);
const BODY_HASH_1 = '99'.repeat(32);
const BODY_HEX_1 = 'a1b2c3d4';
const WITNESS_HEX_1 = 'deadbeefcafe';
const RES_HASH_1 = '77'.repeat(32);
const ADA = { policy: '', name: '' };

const CLEANUP_STACKS = new WeakMap();

function onCleanup(t, fn) {
  let stack = CLEANUP_STACKS.get(t);
  if (!stack) {
    stack = [];
    CLEANUP_STACKS.set(t, stack);
    t.after(async () => {
      while (stack.length > 0) {
        const task = stack.pop();
        await task();
      }
    });
  }
  stack.push(fn);
}

function makeTempDir(t, prefix = 'wp-m05a-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onCleanup(t, () => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeScope(overrides = {}) {
  return {
    network: NET_A,
    org: ORG_A,
    account: ACC_1,
    principal: PRIN_1,
    ...overrides,
  };
}

function makeDirectIntent(overrides = {}) {
  return {
    key: 'aaaaaaaa-1111-4111-8111-111111111111',
    rail: 'direct',
    merchant: MERCHANT_1,
    asset: ADA,
    q: '2000000',
    resource: null,
    quoteId: null,
    ...overrides,
  };
}

function makeX402Intent(overrides = {}) {
  return {
    key: 'bbbbbbbb-2222-4222-8222-222222222222',
    rail: 'x402',
    merchant: MERCHANT_1,
    asset: ADA,
    q: '2000000',
    resource: 'https://merchant.example/report',
    quoteId: 'cccccccc-3333-4333-8333-333333333333',
    ...overrides,
  };
}

function makeGrant(nowMs = 1_700_000_000_000n, overrides = {}) {
  return {
    id: GRANT_ID,
    key: DEL_KEY,
    sessionKey: null,
    start: (nowMs - 60_000n).toString(),
    end: (nowMs + 3_600_000n).toString(),
    active: true,
    rules: [
      {
        asset: ADA,
        single: '5000000',
        total: '25000000',
        count: '10',
        windows: [],
        hours: [],
        approvalAbove: null,
        maxNetworkFee: '1000000',
        maxAttachment: '2000000',
        maxCollateral: '5000000',
      },
    ],
    ...overrides,
  };
}

function makeState(nowMs = 1_700_000_000_000n, principalAmount = '100000000', overrides = {}) {
  return {
    version: '1',
    nonce: '0',
    owners: { threshold: '1', keys: [OWNER_KEY] },
    recovery: null,
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA, principal: principalAmount, accrued: '0' }],
    settings: {
      vaultRules: [],
      merchants: [],
      deniedAddresses: [],
      fee: { bps: '25', destination: ADDR_1, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [OWNER_KEY] },
    },
    grants: [makeGrant(nowMs)],
    counters: [],
    pending: null,
    ...overrides,
  };
}

function makePreview(intent, overrides = {}) {
  const q = BigInt(intent.q);
  const fee = (q * 25n) / 10_000n;
  return {
    ref: REF_0,
    version: '1',
    q: intent.q,
    fee: fee.toString(),
    reserve: '2000000',
    networkFee: '200000',
    attachment: '0',
    collateral: '2000000',
    upper: '1700000120000',
    digest: sha256Hex(encodeWire(intentCodec, intent)),
    ...overrides,
  };
}

function makeHarness(t, opts = {}) {
  const dataDir = opts.dataDir ?? makeTempDir(t);
  let nowMs = opts.initialClockMs ?? 1_700_000_000_000n;
  const clock = () => nowMs;
  const setClock = (next) => {
    nowMs = next;
  };

  let currentRef = opts.ref ?? REF_0;
  let currentSlot = opts.slot ?? '100';
  let currentBlock = opts.block ?? BLOCK_1;
  let currentConfidence = opts.confidence ?? 'confirmed';
  let currentPrincipal = opts.principalAmount ?? '100000000';
  let paused = opts.paused ?? false;
  const observedTxs = new Map();
  const buildCounts = [];
  const submitCounts = [];
  const signCounts = [];
  const projectedEvents = [];
  const events = [];

  const engine = opts.engine ?? {
    async read() {
      return {
        state: makeState(nowMs, currentPrincipal, { paused }),
        ref: currentRef,
        point: { slot: currentSlot, block: currentBlock },
        confidence: currentConfidence,
      };
    },
    async build(read, intent) {
      buildCounts.push(intent.key);
      if (opts.onBuild) await opts.onBuild(read, intent);
      const preview = makePreview(intent, {
        ref: read.ref,
        upper: (nowMs + 120_000n).toString(),
        ...(opts.feeOverride !== undefined ? { fee: opts.feeOverride } : {}),
      });
      return { preview, bodyHex: BODY_HEX_1, bodyHash: BODY_HASH_1 };
    },
    async submit(draft, witness) {
      submitCounts.push(draft.bodyHash);
      if (opts.onSubmit) {
        return opts.onSubmit(draft, witness);
      }
      return TX_1;
    },
    async observe(tx) {
      return observedTxs.get(tx) ?? null;
    },
  };

  const organization = opts.organization ?? {
    async authorize(s, verb) {
      if (opts.onAuthorize) return opts.onAuthorize(s, verb);
      return makeGrant(nowMs);
    },
    async project(s, event, version, op) {
      projectedEvents.push({ v: vaultId(s), event, version, op });
      if (opts.onProject) return opts.onProject(s, event, version, op);
      return version;
    },
  };

  const signerMap = opts.signerMap ?? new Map([
    [
      ACC_1,
      async (draft) => {
        signCounts.push(draft.bodyHash);
        if (opts.onSign) return opts.onSign(draft);
        return { bodyHash: draft.bodyHash, witnessSetHex: WITNESS_HEX_1 };
      },
    ],
  ]);

  const signer = opts.signer ?? createIsolatedSignerAdapter({ signers: signerMap, clock });

  const gateway = createGatewayV2({
    engine,
    merchant: opts.merchant === undefined ? null : opts.merchant,
    organization,
    signer,
    policy: opts.policy ?? null,
    independentObserver: opts.independentObserver ?? null,
    dataDir,
    sealingKey: opts.sealingKey,
    clock,
    portTimeoutMs: opts.portTimeoutMs ?? 5000,
    maxActiveVaults: opts.maxActiveVaults ?? 4,
    minConfirmBlocks: opts.minConfirmBlocks ?? 1,
    requireRegisteredVault: opts.requireRegisteredVault ?? true,
    verifyPreviewDigest: opts.verifyPreviewDigest ?? false,
    onEvent: (evt) => events.push(evt),
  });

  if (opts.registerActive !== false) {
    const scope = opts.scope ?? makeScope();
    gateway.registerVault(scope);
    gateway.transitionVault(scope, 'provisioned');
    gateway.transitionVault(scope, 'active');
  }

  onCleanup(t, async () => {
    await gateway.close();
  });

  return {
    dataDir,
    gateway,
    clock,
    setClock,
    setChain: (patch) => {
      if (patch.ref !== undefined) currentRef = patch.ref;
      if (patch.slot !== undefined) currentSlot = patch.slot;
      if (patch.block !== undefined) currentBlock = patch.block;
      if (patch.confidence !== undefined) currentConfidence = patch.confidence;
      if (patch.principal !== undefined) currentPrincipal = patch.principal;
      if (patch.paused !== undefined) paused = patch.paused;
    },
    observedTxs,
    buildCounts,
    submitCounts,
    signCounts,
    projectedEvents,
    events,
  };
}

test('C-FIX-09: gateway uses dependency injection with zero cross-package imports and passes strict tsc build', () => {
  const source = readFileSync(GATEWAY_V2_PATH, 'utf8');
  for (const forbidden of ['@warppact/commerce', '@warppact/engine', '@warppact/v1', '@warppact/sdk', '@warppact/web']) {
    assert.equal(source.includes(forbidden), false, `Forbidden import found: ${forbidden}`);
  }

  const tscEntry = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(
    process.execPath,
    [
      tscEntry,
      '--noEmit',
      '--strict',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      GATEWAY_V2_PATH,
    ],
    { cwd: REPO_ROOT, timeout: 20_000, encoding: 'utf8' }
  );

  // Also prove isolated emit build (like package build) succeeds into a temporary outDir.
  const scratchOut = mkdtempSync(join(tmpdir(), 'wp-m05a-build-'));
  try {
    const tmpTsconfig = join(scratchOut, 'tsconfig.json');
    const tmpRoot = join(REPO_ROOT, 'off-chain', 'gateway', 'src');
    writeFileSync(
      tmpTsconfig,
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          declaration: true,
          noEmitOnError: true,
          types: ['node'],
          typeRoots: [join(REPO_ROOT, 'node_modules', '@types')],
          rootDir: tmpRoot,
          outDir: join(scratchOut, 'dist'),
        },
        files: [GATEWAY_V2_PATH],
      })
    );
    execFileSync(process.execPath, [tscEntry, '-p', tmpTsconfig], {
      cwd: REPO_ROOT,
      timeout: 20_000,
      encoding: 'utf8',
    });
    assert.equal(existsSync(join(scratchOut, 'dist', 'v2', 'index.js')), true);
    assert.equal(existsSync(join(scratchOut, 'dist', 'v2', 'index.d.ts')), true);
  } finally {
    rmSync(scratchOut, { recursive: true, force: true });
  }
});

test('C-V2-06 & C-P0-06: direct rail lifecycle, SQLite WAL FULL persistence, bodyHash/signedRef ordering, and outbox relay', async (t) => {
  const sealingKey = Buffer.alloc(32, 7);
  let sawBodyHashBeforeSign = false;
  let sawSignedRefBeforeSubmit = false;
  let gatewayRef = null;
  const scope = makeScope();

  const h = makeHarness(t, {
    sealingKey,
    onSign: async (draft) => {
      const snap = gatewayRef.inspectVault(scope);
      const opRow = snap.operations[0];
      assert.equal(opRow.status, 'constructed');
      assert.equal(opRow.bodyHash, draft.bodyHash);
      assert.equal(opRow.hasSignedRef, false);
      sawBodyHashBeforeSign = true;
      return { bodyHash: draft.bodyHash, witnessSetHex: WITNESS_HEX_1 };
    },
    onSubmit: async () => {
      const snap = gatewayRef.inspectVault(scope);
      const opRow = snap.operations[0];
      assert.equal(opRow.status, 'signed');
      assert.equal(opRow.hasSignedRef, true);
      sawSignedRefBeforeSubmit = true;
      return TX_1;
    },
    onProject: async () => {
      throw new Error('temporary projection outage');
    },
  });
  gatewayRef = h.gateway;

  const intent = makeDirectIntent();
  const digest = hashIntent(intent);
  const op = await h.gateway.execute(scope, intent, digest);
  assert.equal(op.status, 'submitted');
  assert.equal(op.tx, TX_1);
  assert.equal(op.delivery, 'none');
  assert.equal(op.receiptId, null);
  assert.equal(sawBodyHashBeforeSign, true);
  assert.equal(sawSignedRefBeforeSubmit, true);

  // Check SQLite WAL + FULL + unacked outbox + active reservation while submitted.
  const snapPending = h.gateway.inspectVault(scope);
  assert.equal(snapPending.journalMode, 'wal');
  assert.equal(snapPending.synchronous, 2);
  assert.equal(snapPending.reservations.length, 1);
  assert.equal(snapPending.reservations[0].active, 1);
  assert.equal(snapPending.reservations[0].q, '2005000');
  assert.deepEqual(
    snapPending.outbox.map((o) => o.version),
    [1, 2, 3, 4, 5]
  );
  assert.equal(snapPending.outbox.every((o) => o.acked === 0), true);

  // Encrypted signedRef exists on disk and unseals cleanly.
  const dbPath = join(h.dataDir, `vault-${sha256Hex(vaultId(scope)).slice(0, 24)}.sqlite`);
  const rawDb = new DatabaseSync(dbPath);
  let rawRow;
  try {
    rawRow = rawDb.prepare('SELECT body_hash, signed_ref FROM operation WHERE op = ?').get(op.id);
  } finally {
    rawDb.close();
  }
  assert.equal(rawRow.body_hash, BODY_HASH_1);
  const unsealed = unsealSignedRef(sealingKey, rawRow.signed_ref);
  assert.equal(unsealed.bodyHash, BODY_HASH_1);
  assert.equal(unsealed.witnessSetHex, WITNESS_HEX_1);

  // Receipt before confirmation returns CONFLICT.
  await assert.rejects(() => h.gateway.receipt(scope, op.id), {
    name: 'GatewayFailure',
    code: 'CONFLICT',
    op: op.id,
    retryable: true,
  });

  // Confirm on chain and reconcile.
  h.observedTxs.set(TX_1, { slot: '101', block: BLOCK_1 });
  h.setChain({ ref: REF_1, slot: '104', block: BLOCK_2, confidence: 'confirmed' });
  const recRes = await h.gateway.reconcileVault(scope);
  assert.equal(recRes.reconciled, true);
  assert.equal(recRes.status, 'confirmed');

  const finalOp = operationCodec(await h.gateway.get(scope, op.id));
  assert.equal(finalOp.status, 'confirmed');
  assert.ok(finalOp.receiptId);

  const rec = receiptCodec(await h.gateway.receipt(scope, op.id));
  assert.equal(rec.op, op.id);
  assert.equal(rec.tx, TX_1);
  assert.equal(rec.q, '2000000');
  assert.equal(rec.fee, '5000');
  assert.equal(rec.delivery, 'none');

  // Invalid inputs rejected with INVALID.
  await assert.rejects(() => h.gateway.execute(scope, { ...intent, extra: true }, digest), { code: 'INVALID' });
  await assert.rejects(() => h.gateway.execute(scope, intent, 'bad-digest'), { code: 'INVALID' });
  await assert.rejects(() => h.gateway.get(scope, 'not-a-uuid'), { code: 'INVALID' });

  // Relay outbox replays all 6 unacked events cleanly once projection recovers.
  let relayCount = 0;
  const gw2 = createGatewayV2({
    engine: {
      async read() {
        return { state: makeState(), ref: REF_1, point: { slot: '104', block: BLOCK_2 }, confidence: 'confirmed' };
      },
      async build() {
        throw new Error('unused');
      },
      async submit() {
        throw new Error('unused');
      },
      async observe() {
        return null;
      },
    },
    organization: {
      async authorize() {
        return makeGrant();
      },
      async project(_s, _evt, version) {
        relayCount += 1;
        return version;
      },
    },
    signer: createIsolatedSignerAdapter({ signers: new Map() }),
    dataDir: h.dataDir,
  });
  onCleanup(t, () => gw2.close());

  const relayed = await gw2.relayOutbox(scope);
  assert.equal(relayed.relayed, 6);
  assert.equal(relayed.remaining, 0);
  assert.equal(relayCount, 6);
});

test('C-BIZ-12: registry lifecycle transitions, atomic credential rotation, restart persistence, and 4-vault FIFO queue', async (t) => {
  const dataDir = makeTempDir(t);
  let nowMs = 1_700_000_000_000n;
  const clock = () => nowMs;

  const vaultPrincipals = [
    PRIN_1,
    PRIN_2,
    PRIN_3,
    '44444444-4444-4444-8444-444444444444',
    '55555555-5555-4555-8555-555555555555',
    '66666666-6666-4666-8666-666666666666',
    '77777777-7777-4777-8777-777777777777',
  ];
  const vaultScopes = [ACC_1, ACC_2, ACC_3, ACC_4, ACC_5, ACC_6, ACC_7].map((account, idx) =>
    makeScope({ account, principal: vaultPrincipals[idx] })
  );

  let activeInBuild = 0;
  let maxObservedActive = 0;
  const startOrder = [];
  const releaseGate = new Map();

  const makePorts = () => ({
    engine: {
      async read(s) {
        return {
          state: makeState(nowMs, '100000000'),
          ref: `${s.account.slice(0, 64).padEnd(64, '0')}#0`,
          point: { slot: '100', block: BLOCK_1 },
          confidence: 'confirmed',
        };
      },
      async build(read, intent) {
        const key = read.ref;
        activeInBuild += 1;
        maxObservedActive = Math.max(maxObservedActive, activeInBuild);
        startOrder.push(key);
        const gate = releaseGate.get(intent.key);
        if (gate) {
          await gate;
        }
        activeInBuild -= 1;
        return {
          preview: makePreview(intent, { ref: read.ref }),
          bodyHex: BODY_HEX_1,
          bodyHash: BODY_HASH_1,
        };
      },
      async submit() {
        return TX_1;
      },
      async observe() {
        return { slot: '101', block: BLOCK_1 };
      },
    },
    organization: {
      async authorize() {
        return makeGrant(nowMs);
      },
      async project(_s, _e, version) {
        return version;
      },
    },
    signer: createIsolatedSignerAdapter({
      signers: new Map(
        vaultScopes.map((s) => [
          vaultId(s),
          async (draft) => ({ bodyHash: draft.bodyHash, witnessSetHex: WITNESS_HEX_1 }),
        ])
      ),
      clock,
    }),
  });

  const gw1 = createGatewayV2({
    ...makePorts(),
    dataDir,
    clock,
  });
  onCleanup(t, () => gw1.close());

  const s1 = vaultScopes[0];
  gw1.registerVault(s1);
  assert.throws(() => gw1.transitionVault(s1, 'active'), { code: 'POLICY' });
  gw1.transitionVault(s1, 'provisioned');

  // Cannot execute while provisioned (must be active).
  const blockedIntent = makeDirectIntent();
  await assert.rejects(() => gw1.execute(s1, blockedIntent, hashIntent(blockedIntent)), { code: 'POLICY' });

  gw1.transitionVault(s1, 'active');
  const cred1 = '11111111-1111-4111-8111-111111111112';
  const cred2 = '22222222-2222-4222-8222-222222222223';
  const hash1 = sha256Hex('secret-one');
  const hash2 = sha256Hex('secret-two');

  gw1.provisionCredential(s1, cred1, hash1, (nowMs + 600_000n).toString());
  assert.equal(gw1.verifyCredential(s1, cred1, hash1), true);

  // Atomic credential rotation retires cred1 and activates cred2.
  const rot = gw1.rotateCredential(s1, cred1, cred2, hash2, (nowMs + 600_000n).toString());
  assert.equal(rot.expired.status, 'retired');
  assert.equal(rot.active.status, 'active');
  assert.equal(gw1.verifyCredential(s1, cred1, hash1), false);
  assert.equal(gw1.verifyCredential(s1, cred2, hash2), true);

  // Register remaining 6 vaults and activate all 7.
  for (const sc of vaultScopes.slice(1)) {
    gw1.registerVault(sc);
    gw1.transitionVault(sc, 'provisioned');
    gw1.transitionVault(sc, 'active');
  }

  // Launch 7 simultaneous independent vault operations; 4 run concurrently, 3 queue FIFO.
  const resolvers = [];
  const intents = vaultScopes.map((sc, idx) => {
    const key = `0000000${idx + 1}-0000-4000-8000-000000000000`;
    releaseGate.set(
      key,
      new Promise((resolve) => {
        resolvers.push(resolve);
      })
    );
    return makeDirectIntent({ key });
  });

  const pendingOps = vaultScopes.map((sc, idx) => gw1.execute(sc, intents[idx], hashIntent(intents[idx])));
  for (const p of pendingOps) p.catch(() => {});

  let completed;
  try {
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      const st = gw1.routerStats();
      if (activeInBuild === 4 && st.activeCount === 4 && st.queuedCount === 3) break;
      await new Promise((r) => setTimeout(r, 2));
    }

    const stats = gw1.routerStats();
    assert.equal(stats.maxActive, 4);
    assert.equal(stats.activeCount, 4);
    assert.equal(stats.queuedCount, 3);
    assert.equal(maxObservedActive, 4);
    assert.deepEqual(
      stats.queueOrder,
      vaultScopes.slice(4).map((sc) => vaultId(sc))
    );

    // Release first 4, then release queued 3.
    for (const r of resolvers) r();
    completed = await Promise.all(pendingOps);
  } finally {
    for (const r of resolvers) r();
    await Promise.allSettled(pendingOps);
  }
  assert.equal(completed.length, 7);
  assert.equal(completed.every((o) => o.status === 'submitted'), true);
  assert.equal(maxObservedActive, 4);
  assert.deepEqual(
    startOrder.slice(4),
    vaultScopes.slice(4).map((sc) => `${sc.account.slice(0, 64).padEnd(64, '0')}#0`)
  );

  // Suspend s1: execute fails with POLICY, get succeeds.
  gw1.transitionVault(s1, 'suspended');
  const postSuspendIntent = makeDirectIntent({ key: '99999999-9999-4999-8999-999999999999' });
  await assert.rejects(() => gw1.execute(s1, postSuspendIntent, hashIntent(postSuspendIntent)), {
    code: 'POLICY',
  });
  const gotWhileSuspended = await gw1.get(s1, completed[0].id);
  assert.equal(gotWhileSuspended.id, completed[0].id);

  // Close and restart on same dataDir: registry lifecycle, rotated creds, and ops persist.
  await gw1.close();
  releaseGate.clear();

  const gw2 = createGatewayV2({
    ...makePorts(),
    dataDir,
    clock,
  });
  onCleanup(t, () => gw2.close());

  assert.equal(gw2.getVault(s1)?.status, 'suspended');
  assert.equal(gw2.verifyCredential(s1, cred2, hash2), true);
  assert.equal(gw2.verifyCredential(s1, cred1, hash1), false);
  assert.equal(gw2.listCredentials(s1).length, 2);

  // Revoke credential -> immediate AUTH denial even after vault reactivated.
  gw2.transitionVault(s1, 'active');
  assert.equal(gw2.revokeCredential(s1, cred2), 1);
  await assert.rejects(() => gw2.get(s1, completed[0].id), { code: 'AUTH' });

  // Revoke & retire vault s1 (retired is terminal).
  gw2.transitionVault(s1, 'revoked');
  gw2.transitionVault(s1, 'retired');
  assert.throws(() => gw2.transitionVault(s1, 'active'), { code: 'POLICY' });
});

test('C-WP-09 & C-INV-02: rejects foreign tenant, foreign vault, foreign principal, and isolates balances', async (t) => {
  const s1 = makeScope({ network: NET_A, org: ORG_A, account: ACC_1, principal: PRIN_1 });
  const s2 = makeScope({ network: NET_A, org: ORG_A, account: ACC_2, principal: PRIN_2 });

  const h = makeHarness(t, {
    scope: s1,
    signerMap: new Map([
      [vaultId(s1), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })],
      [vaultId(s2), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })],
    ]),
  });
  h.gateway.registerVault(s2);
  h.gateway.transitionVault(s2, 'provisioned');
  h.gateway.transitionVault(s2, 'active');

  h.gateway.provisionCredential(s1, '11111111-1111-4111-8111-111111111115', sha256Hex('k1'), '1800000000000');
  h.gateway.provisionCredential(s2, '22222222-2222-4222-8222-222222222225', sha256Hex('k2'), '1800000000000');

  const intent = makeDirectIntent();
  const op1 = await h.gateway.execute(s1, intent, hashIntent(intent));

  // Foreign tenant (ORG_B) on ACC_1 rejected with SCOPE across execute/get/receipt.
  const foreignTenant = makeScope({ network: NET_A, org: ORG_B, account: ACC_1, principal: PRIN_3 });
  await assert.rejects(() => h.gateway.execute(foreignTenant, intent, hashIntent(intent)), { code: 'SCOPE' });
  await assert.rejects(() => h.gateway.get(foreignTenant, op1.id), { code: 'SCOPE' });
  await assert.rejects(() => h.gateway.receipt(foreignTenant, op1.id), { code: 'SCOPE' });

  // Foreign network (NET_B) on ACC_1 rejected with SCOPE.
  const foreignNet = makeScope({ network: NET_B, org: ORG_A, account: ACC_1, principal: PRIN_3 });
  await assert.rejects(() => h.gateway.execute(foreignNet, intent, hashIntent(intent)), { code: 'SCOPE' });

  // Principal bound to V1 trying to access V2 rejected with SCOPE.
  const crossPrincipal = makeScope({ network: NET_A, org: ORG_A, account: ACC_2, principal: PRIN_1 });
  await assert.rejects(() => h.gateway.execute(crossPrincipal, intent, hashIntent(intent)), { code: 'SCOPE' });

  // Different principal on V1 trying to read op1 rejected with SCOPE.
  const otherPrincipalOnV1 = makeScope({ network: NET_A, org: ORG_A, account: ACC_1, principal: PRIN_3 });
  await assert.rejects(() => h.gateway.get(otherPrincipalOnV1, op1.id), { code: 'SCOPE' });

  // Valid principal on V2 cannot observe op1 from V1 (ABSENT in V2's isolated SQLite DB).
  await assert.rejects(() => h.gateway.get(s2, op1.id), { code: 'ABSENT' });

  // Unregistered vault rejected with ABSENT.
  const unknownVault = makeScope({ network: NET_A, org: ORG_A, account: ACC_3, principal: PRIN_3 });
  await assert.rejects(() => h.gateway.execute(unknownVault, intent, hashIntent(intent)), { code: 'ABSENT' });

  // Reservation on V1 does not affect V2 available balance.
  const bal1 = await h.gateway.availableBalance(s1, ADA);
  const bal2 = await h.gateway.availableBalance(s2, ADA);
  assert.equal(bal1.reserved, '2005000');
  assert.equal(bal1.available, '97995000');
  assert.equal(bal2.reserved, '0');
  assert.equal(bal2.available, '100000000');

  // Isolated signer rejects cross-vault scope.
  const isoSigner = createIsolatedSignerAdapter({
    signers: new Map([[vaultId(s1), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })]]),
    clock: h.clock,
  });
  await assert.rejects(
    () =>
      isoSigner.sign(s2, {
        preview: makePreview(intent),
        bodyHex: BODY_HEX_1,
        bodyHash: BODY_HASH_1,
      }),
    { code: 'SCOPE' }
  );
});

test('C-WP-12: vectors.json retry invariants (same key same digest, changed digest conflict, unknown submit, rollback preserves delivery)', async (t) => {
  const scope = makeScope();
  const intentX = makeX402Intent();
  const digestX = hashIntent(intentX);
  let deliveryState = 'delivered';

  const merchant = {
    async quote(_s, resource, _key) {
      return {
        quoteId: intentX.quoteId,
        resource,
        requirements: { amount: intentX.q, payTo: ADDR_1 },
        expiresAtMs: '1700000120000',
      };
    },
    async settle(id, draft) {
      assert.equal(id, intentX.quoteId);
      assert.equal(draft.bodyHash, BODY_HASH_1);
      return {
        id: 'dddddddd-4444-4444-8444-444444444444',
        status: 'submitted',
        tx: TX_1,
        delivery: 'delivered',
        receiptId: null,
      };
    },
    async lookup(id) {
      assert.equal(id, intentX.quoteId);
      return {
        id: 'eeeeeeee-5555-4555-8555-555555555555',
        op: 'dddddddd-4444-4444-8444-444444444444',
        tx: TX_1,
        point: { slot: '101', block: BLOCK_1 },
        asset: ADA,
        q: intentX.q,
        fee: '5000',
        networkFee: '200000',
        collateralLoss: '0',
        merchant: MERCHANT_1,
        resourceHash: RES_HASH_1,
        delivery: deliveryState,
      };
    },
  };

  const h = makeHarness(t, { scope, merchant });

  // 1. Execute x402 payment and test same key + same digest replay.
  const op1 = await h.gateway.execute(scope, intentX, digestX);
  assert.equal(op1.status, 'submitted');
  assert.equal(op1.delivery, 'delivered');
  const buildBeforeReplay = h.buildCounts.length;

  const replay = await h.gateway.execute(scope, intentX, digestX);
  assert.deepEqual(replay, op1);
  assert.equal(h.buildCounts.length, buildBeforeReplay);

  // 2. Same key + changed digest OR changed intent returns 409 CONFLICT.
  await assert.rejects(() => h.gateway.execute(scope, intentX, '00'.repeat(32)), {
    code: 'CONFLICT',
    op: op1.id,
  });
  await assert.rejects(
    () => h.gateway.execute(scope, { ...intentX, q: '2000001' }, digestX),
    { code: 'CONFLICT', op: op1.id }
  );

  // Confirm on chain -> receipt has delivery='delivered' and resourceHash.
  h.observedTxs.set(TX_1, { slot: '101', block: BLOCK_1 });
  h.setChain({ ref: REF_1, slot: '104', block: BLOCK_2, confidence: 'confirmed' });
  await h.gateway.reconcileVault(scope);
  const confirmedRec = await h.gateway.receipt(scope, op1.id);
  assert.equal(confirmedRec.delivery, 'delivered');
  assert.equal(confirmedRec.resourceHash, RES_HASH_1);
  assert.deepEqual(confirmedRec.point, { slot: '101', block: BLOCK_1 });

  // 3. Rollback removes confirmation only and preserves delivery.
  h.observedTxs.delete(TX_1);
  h.setChain({ ref: REF_0, slot: '105', block: 'f3'.repeat(32), confidence: 'confirmed' });
  const rb = await h.gateway.reconcileVault(scope);
  assert.equal(rb.status, 'reconciliation-required');

  const opAfterRb = await h.gateway.get(scope, op1.id);
  assert.equal(opAfterRb.status, 'reconciliation-required');
  assert.equal(opAfterRb.delivery, 'delivered');
  const recAfterRb = await h.gateway.receipt(scope, op1.id);
  assert.equal(recAfterRb.point, null);
  assert.equal(recAfterRb.delivery, 'delivered');
  assert.equal(recAfterRb.resourceHash, RES_HASH_1);

  // Reservation reactivated and blocks new spend while reconciliation-required.
  const balAfterRb = await h.gateway.availableBalance(scope, ADA);
  assert.equal(balAfterRb.reserved, '2005000');
  const blockedNewIntent = makeDirectIntent({ key: 'ffffffff-6666-4666-8666-666666666666' });
  await assert.rejects(
    () => h.gateway.execute(scope, blockedNewIntent, hashIntent(blockedNewIntent)),
    { code: 'CONFLICT', op: op1.id, retryable: false }
  );

  // 4. Separate vault tests unknown submission retaining reservation.
  const s2 = makeScope({ account: ACC_2, principal: PRIN_2 });
  const h2 = makeHarness(t, {
    scope: s2,
    signerMap: new Map([[vaultId(s2), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })]]),
    onSubmit: async () => {
      throw new Error('socket hang up');
    },
  });
  const dIntent = makeDirectIntent({ key: '12121212-1212-4121-8121-121212121212' });
  const opUnknown = await h2.gateway.execute(s2, dIntent, hashIntent(dIntent));
  assert.equal(opUnknown.status, 'reconciliation-required');
  assert.equal((await h2.gateway.availableBalance(s2, ADA)).reserved, '2005000');
  const dIntent2 = makeDirectIntent({ key: '13131313-1313-4131-8131-131313131313' });
  await assert.rejects(() => h2.gateway.execute(s2, dIntent2, hashIntent(dIntent2)), {
    code: 'CONFLICT',
    op: opUnknown.id,
  });
});

test('C-WP-13: concurrent same-vault requests cannot double-spend and payment bounds match vectors.json', async (t) => {
  const scope = makeScope();
  let releaseBuild;
  const buildBarrier = new Promise((r) => {
    releaseBuild = r;
  });

  const h = makeHarness(t, {
    scope,
    principalAmount: '2005000',
    onBuild: async () => {
      await buildBarrier;
    },
  });

  const i1 = makeDirectIntent({ key: '21212121-2121-4212-8212-212121212121', q: '2000000' });
  const i2 = makeDirectIntent({ key: '23232323-2323-4232-8232-232323232323', q: '2000000' });

  const p1 = h.gateway.execute(scope, i1, hashIntent(i1));
  const p2 = h.gateway.execute(scope, i2, hashIntent(i2));
  releaseBuild();

  const settled = await Promise.allSettled([p1, p2]);
  const fulfilled = settled.filter((r) => r.status === 'fulfilled');
  const rejected = settled.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'CONFLICT');

  // Confirm first spend, leaving 0 available; verify boundary deny at q=2000001 on fresh vault with 2005000.
  const s2 = makeScope({ account: ACC_2, principal: PRIN_2 });
  const h2 = makeHarness(t, {
    scope: s2,
    principalAmount: '2005000',
    signerMap: new Map([[vaultId(s2), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })]]),
  });

  // 2000001 + 5000 = 2005001 > 2005000 -> POLICY denied and reservation released.
  const overIntent = makeDirectIntent({ key: '24242424-2424-4242-8242-242424242424', q: '2000001' });
  await assert.rejects(() => h2.gateway.execute(s2, overIntent, hashIntent(overIntent)), { code: 'POLICY' });
  assert.equal((await h2.gateway.availableBalance(s2, ADA)).reserved, '0');

  // Exact boundary 2000000 + 5000 = 2005000 <= 2005000 -> allowed.
  const exactIntent = makeDirectIntent({ key: '25252525-2525-4252-8252-252525252525', q: '2000000' });
  const okOp = await h2.gateway.execute(s2, exactIntent, hashIntent(exactIntent));
  assert.equal(okOp.status, 'submitted');
});

test('C-WP-15: secret isolation scrubs tokens, keys, witnessSetHex, signedRef, and raw error details', async (t) => {
  const scope = makeScope();
  const sampleBearer = ['Bearer', 'wp2.test00000000.placeholder0000'].join(' ');
  const sampleMaterial = ['skey', '0000', '0000', '0000'].join('_');
  const h = makeHarness(t, {
    scope,
    onSign: async () => {
      throw new Error(`signer crashed with ${sampleBearer} and ${sampleMaterial} and witnessSetHex=${WITNESS_HEX_1}`);
    },
  });

  const intent = makeDirectIntent({ key: '31313131-3131-4313-8313-313131313131' });
  let caught;
  try {
    await h.gateway.execute(scope, intent, hashIntent(intent));
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof GatewayFailure);
  assert.equal(caught.code, 'POLICY');
  assert.equal(FAILURE_STATUS[caught.code], 422);
  assert.equal(caught.message.includes(sampleBearer), false);
  assert.equal(caught.message.includes(sampleMaterial), false);
  assert.equal(caught.message.includes(WITNESS_HEX_1), false);

  const eventDump = JSON.stringify(h.events);
  assert.equal(eventDump.includes(sampleBearer), false);
  assert.equal(eventDump.includes(sampleMaterial), false);
  assert.equal(eventDump.includes(WITNESS_HEX_1), false);
  assert.equal(eventDump.includes(BODY_HEX_1), false);

  const scrubbed = redactSecrets({
    token: 'wp2.raw.token',
    witnessSetHex: WITNESS_HEX_1,
    bodyHex: BODY_HEX_1,
    signedRef: 'enc:v2:11:22:33',
    nested: { privateKey: '01'.repeat(32), note: `got ${sampleBearer} and ${sampleMaterial}` },
  });
  assert.equal(scrubbed.token, '[REDACTED]');
  assert.equal(scrubbed.witnessSetHex, '[REDACTED]');
  assert.equal(scrubbed.bodyHex, '[REDACTED]');
  assert.equal(scrubbed.signedRef, '[REDACTED]');
  assert.equal(scrubbed.nested.privateKey, '[REDACTED]');
  assert.equal(scrubbed.nested.note, 'got Bearer [REDACTED] and [REDACTED_KEY]');
});

test('C-INV-10: crash/restart fences signed or submitted ops retaining reservation until canonical inclusion or tip past upper', async (t) => {
  const dataDir = makeTempDir(t);
  const scope = makeScope();
  const sUnsigned = makeScope({ account: ACC_2, principal: PRIN_2 });

  const h1 = makeHarness(t, { dataDir, scope });
  h1.gateway.registerVault(sUnsigned);
  h1.gateway.transitionVault(sUnsigned, 'provisioned');
  h1.gateway.transitionVault(sUnsigned, 'active');

  const intentSigned = makeDirectIntent({ key: '41414141-4141-4414-8414-414141414141' });
  const opSigned = await h1.gateway.execute(scope, intentSigned, hashIntent(intentSigned));
  assert.equal(opSigned.status, 'submitted');

  // Seed a pre-sign crashed operation in sUnsigned (constructed without signed_ref).
  const dbUnsignedPath = join(dataDir, `vault-${sha256Hex(vaultId(sUnsigned)).slice(0, 24)}.sqlite`);
  const preCrashOpId = '42424242-4242-4424-8424-424242424242';
  const preCrashIntent = makeDirectIntent({ key: '43434343-4343-4434-8434-434343434343' });
  await h1.gateway.close();

  const rawUnsigned = new DatabaseSync(dbUnsignedPath);
  try {
    rawUnsigned
      .prepare(
        `INSERT INTO operation(
          v, op, principal, intent, intent_json, intent_hash, digest, status, delivery, resolved,
          merchant, rail, asset_policy, asset_name, q, fee, network_fee, version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'constructed', 'none', 0, ?, 'direct', '', '', ?, '5000', '200000', 3, 1700000000000, 1700000000000)`
      )
      .run(
        vaultId(sUnsigned),
        preCrashOpId,
        sUnsigned.principal,
        preCrashIntent.key,
        encodeWire(intentCodec, preCrashIntent),
        hashIntent(preCrashIntent),
        hashIntent(preCrashIntent),
        MERCHANT_1,
        preCrashIntent.q
      );
    rawUnsigned
      .prepare('INSERT INTO reservation(v, op, asset, q, active) VALUES (?, ?, ?, ?, 1)')
      .run(vaultId(sUnsigned), preCrashOpId, ':', '2005000');
  } finally {
    rawUnsigned.close();
  }

  // Restart gateway on same dataDir: unsigned constructed op fails cleanly, signed/submitted op fences!
  let chainState = {
    ref: REF_0,
    slot: '100',
    block: BLOCK_1,
    confidence: 'confirmed',
  };
  let observedTx = null;
  let indObservedTx = null;
  let indChainState = {
    ref: REF_0,
    slot: '100',
    block: BLOCK_1,
    confidence: 'confirmed',
  };

  const gwRestarted = createGatewayV2({
    engine: {
      async read() {
        return {
          state: makeState(1_700_000_000_000n, '100000000'),
          ref: chainState.ref,
          point: { slot: chainState.slot, block: chainState.block },
          confidence: chainState.confidence,
        };
      },
      async build(read, intent) {
        return { preview: makePreview(intent, { ref: read.ref }), bodyHex: BODY_HEX_1, bodyHash: BODY_HASH_1 };
      },
      async submit() {
        return TX_2;
      },
      async observe(tx) {
        return tx === TX_1 ? observedTx : null;
      },
    },
    independentObserver: {
      async read() {
        return {
          state: makeState(1_700_000_000_000n, '100000000'),
          ref: indChainState.ref,
          point: { slot: indChainState.slot, block: indChainState.block },
          confidence: indChainState.confidence,
        };
      },
      async observe(tx) {
        return tx === TX_1 ? indObservedTx : null;
      },
    },
    organization: {
      async authorize() {
        return makeGrant(1_700_000_000_000n);
      },
      async project(_s, _e, version) {
        return version;
      },
    },
    signer: createIsolatedSignerAdapter({
      signers: new Map([
        [vaultId(scope), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })],
        [vaultId(sUnsigned), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })],
      ]),
      clock: () => 1_700_000_000_000n,
    }),
    dataDir,
    clock: () => 1_700_000_000_000n,
  });
  onCleanup(t, () => gwRestarted.close());

  // Unsigned op on sUnsigned failed cleanly and released reservation.
  const unsignedAfterRestart = await gwRestarted.get(sUnsigned, preCrashOpId);
  assert.equal(unsignedAfterRestart.status, 'failed');
  assert.equal((await gwRestarted.availableBalance(sUnsigned, ADA)).reserved, '0');

  // Signed/submitted op on scope moved to reconciliation-required retaining reservation & fencing vault.
  const fencedAfterRestart = await gwRestarted.get(scope, opSigned.id);
  assert.equal(fencedAfterRestart.status, 'reconciliation-required');
  assert.equal((await gwRestarted.availableBalance(scope, ADA)).reserved, '2005000');

  const blockedFresh = makeDirectIntent({ key: '44444444-4444-4444-8444-444444444444' });
  await assert.rejects(() => gwRestarted.execute(scope, blockedFresh, hashIntent(blockedFresh)), {
    code: 'CONFLICT',
    op: opSigned.id,
  });

  // Observer disagreement keeps vault fenced.
  observedTx = { slot: '101', block: BLOCK_1 };
  indObservedTx = null;
  const diag = await gwRestarted.reconcileVault(scope);
  assert.equal(diag.status, 'reconciliation-required');

  // Absence + stable tip past upper (1700000120000) with ref unspent unfreezes and fails cleanly.
  observedTx = null;
  indObservedTx = null;
  chainState = { ref: REF_0, slot: '1700000120001', block: BLOCK_2, confidence: 'confirmed' };
  indChainState = { ref: REF_0, slot: '1700000120001', block: BLOCK_2, confidence: 'confirmed' };

  const unfrozen = await gwRestarted.reconcileVault(scope);
  assert.equal(unfrozen.status, 'failed');
  assert.equal((await gwRestarted.availableBalance(scope, ADA)).reserved, '0');

  // Vault can now accept fresh payment.
  const freshOp = await gwRestarted.execute(scope, blockedFresh, hashIntent(blockedFresh));
  assert.equal(freshOp.status, 'submitted');
  assert.equal(freshOp.tx, TX_2);
});

test('C-V2-06 & C-BIZ-12: close drains active work, rejects queued FIFO work cleanly, and closes SQLite WAL handles on restart', async (t) => {
  const dataDir = makeTempDir(t);
  const s1 = makeScope({ account: ACC_1, principal: PRIN_1 });
  const s2 = makeScope({ account: ACC_2, principal: PRIN_2 });

  let releaseBuild;
  const buildGate = new Promise((resolve) => {
    releaseBuild = resolve;
  });
  let enteredBuild = false;

  const h = makeHarness(t, {
    dataDir,
    scope: s1,
    maxActiveVaults: 1,
    portTimeoutMs: 5000,
    signerMap: new Map([
      [vaultId(s1), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })],
      [vaultId(s2), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: WITNESS_HEX_1 })],
    ]),
    onBuild: async (_read, intent) => {
      if (intent.key === '51515151-5151-4515-8515-515151515151') {
        enteredBuild = true;
        await buildGate;
      }
    },
  });
  h.gateway.registerVault(s2);
  h.gateway.transitionVault(s2, 'provisioned');
  h.gateway.transitionVault(s2, 'active');

  const activeIntent = makeDirectIntent({ key: '51515151-5151-4515-8515-515151515151' });
  const queuedIntent = makeDirectIntent({ key: '52525252-5252-4525-8525-525252525252' });

  const pActive = h.gateway.execute(s1, activeIntent, hashIntent(activeIntent));
  const pQueued = h.gateway.execute(s2, queuedIntent, hashIntent(queuedIntent));
  pActive.catch(() => {});
  pQueued.catch(() => {});

  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && !(enteredBuild && h.gateway.routerStats().queuedCount === 1)) {
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.equal(enteredBuild, true);
  assert.equal(h.gateway.routerStats().queuedCount, 1);

  const closing = Promise.all([h.gateway.close(), h.gateway.close()]);
  const queuedOutcome = await pQueued.then(
    () => ({ ok: true }),
    (err) => ({ ok: false, err })
  );
  assert.equal(queuedOutcome.ok, false);
  assert.equal(queuedOutcome.err instanceof GatewayFailure, true);
  assert.equal(queuedOutcome.err.code, 'UNKNOWN');

  releaseBuild();
  const activeOp = await pActive;
  assert.equal(activeOp.status, 'submitted');
  await closing;

  await assert.rejects(() => h.gateway.execute(s1, makeDirectIntent({ key: '53535353-5353-4535-8535-535353535353' }), '11'.repeat(32)), {
    code: 'UNKNOWN',
  });
  assert.throws(() => h.gateway.getVault(s1), { code: 'UNKNOWN' });

  // Reopen on same dataDir (where s1 and s2 already have vault DBs + rows) and close cleanly.
  const gwReopened = createGatewayV2({
    engine: {
      async read() {
        return { state: makeState(), ref: REF_0, point: { slot: '100', block: BLOCK_1 }, confidence: 'confirmed' };
      },
      async build() {
        throw new Error('unused');
      },
      async submit() {
        throw new Error('unused');
      },
      async observe() {
        return null;
      },
    },
    organization: {
      async authorize() {
        return makeGrant();
      },
      async project(_s, _e, version) {
        return version;
      },
    },
    signer: createIsolatedSignerAdapter({ signers: new Map(), clock: h.clock }),
    dataDir,
    clock: h.clock,
  });
  onCleanup(t, () => gwReopened.close());
  assert.equal((await gwReopened.get(s1, activeOp.id)).status, 'reconciliation-required');
  assert.equal((await gwReopened.get(s2, (gwReopened.inspectVault(s2)).operations[0].op)).status, 'failed');
  await gwReopened.close();
});
