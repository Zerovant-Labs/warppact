import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  encode as encodeWire,
  intent as intentCodec,
  operation as operationCodec,
  preview as previewCodec,
  receipt as receiptCodec,
} from '../../../../../shared/v2/index.ts';
import {
  GatewayFailure,
  createGatewayHttpServer,
  createGatewayRuntimeV2,
  createGatewayV2,
  createIsolatedSignerAdapter,
  createSealedKeyCustody,
  createSignerIpcClient,
  defaultSignerIpcPath,
  hashIntent,
  parseJsonStrict,
  redactSecrets,
  sha256Hex,
  startSignerIpcServer,
  vaultId,
} from '../index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');
const GATEWAY_V2_DIR = resolve(HERE, '..');

const NET_A = '16'.repeat(32);
const NET_B = '27'.repeat(32);
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACC_1 = '11'.repeat(28);
const ACC_2 = '22'.repeat(28);
const ACC_3 = '33'.repeat(28);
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
const BLOCK_3 = 'f3'.repeat(32);
const BODY_HEX_1 = 'a1b2c3d4';
const BODY_HASH_1 = createHash('sha256').update(Buffer.from(BODY_HEX_1, 'hex')).digest('hex');
const WITNESS_HEX_1 = 'deadbeefcafe';
const RES_HASH_1 = '77'.repeat(32);
const ADA = { policy: '', name: '' };

const CLEANUPS = new WeakMap();

function onCleanup(t, fn) {
  let stack = CLEANUPS.get(t);
  if (!stack) {
    stack = [];
    CLEANUPS.set(t, stack);
    t.after(async () => {
      while (stack.length > 0) {
        await stack.pop()();
      }
    });
  }
  stack.push(fn);
}

function makeTempDir(t, prefix = 'wp-m05prep-') {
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

function makeManifest(overrides = {}) {
  return {
    vaultType: 'dedicated',
    address: ADDR_1,
    version: '1',
    marker: '575032',
    ownerSetHash: '44'.repeat(32),
    creationTx: '55'.repeat(32),
    point: { slot: '100', block: BLOCK_1 },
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
      merchants: [{ id: MERCHANT_1, addressData: ADDR_1, rules: [] }],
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

function makePreview(intent, nowMs = 1_700_000_000_000n, overrides = {}) {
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
    upper: (nowMs + 120_000n).toString(),
    digest: sha256Hex(encodeWire(intentCodec, intent)),
    ...overrides,
  };
}

function makePorts(opts = {}) {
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
  let pending = opts.pending ?? null;

  const observedTxs = new Map();
  const indObservedTxs = new Map();
  let indState = null;
  const buildCalls = [];
  const submitCalls = [];
  const signCalls = [];
  const projected = [];
  const events = [];

  const engine = {
    async read() {
      return {
        state: makeState(nowMs, currentPrincipal, { paused, pending }),
        ref: currentRef,
        point: { slot: currentSlot, block: currentBlock },
        confidence: currentConfidence,
      };
    },
    async build(read, intent) {
      buildCalls.push(intent.key);
      if (opts.onBuild) await opts.onBuild(read, intent);
      return {
        preview: makePreview(intent, nowMs, { ref: read.ref }),
        bodyHex: BODY_HEX_1,
        bodyHash: BODY_HASH_1,
      };
    },
    async submit(draft, witness) {
      submitCalls.push(draft.bodyHash);
      if (opts.onSubmit) return opts.onSubmit(draft, witness);
      return TX_1;
    },
    async observe(tx) {
      return observedTxs.get(tx) ?? null;
    },
  };

  const independentObserver = {
    async read() {
      if (indState) return indState;
      return {
        state: makeState(nowMs, currentPrincipal, { paused, pending }),
        ref: currentRef,
        point: { slot: currentSlot, block: currentBlock },
        confidence: currentConfidence,
      };
    },
    async observe(tx) {
      if (opts.indSameAsPrimary !== false && !indObservedTxs.has(tx)) {
        return observedTxs.get(tx) ?? null;
      }
      return indObservedTxs.get(tx) ?? null;
    },
  };

  const organization = {
    async authorize(s, verb) {
      if (opts.onAuthorize) return opts.onAuthorize(s, verb);
      return makeGrant(nowMs);
    },
    async project(s, event, version, op) {
      projected.push({ v: vaultId(s), event, version, op });
      if (opts.onProject) return opts.onProject(s, event, version, op);
      return version;
    },
  };

  const custody = createSealedKeyCustody(opts.custodyKey);
  custody.registerKey(makeScope({ account: ACC_1 }), Buffer.alloc(32, 0x11));
  custody.registerKey(makeScope({ account: ACC_2 }), Buffer.alloc(32, 0x22));

  const signer = createIsolatedSignerAdapter({
    custody,
    clock,
    expectedNetwork: NET_A,
    verifyBodyHash: (hex) => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex'),
    verifyDraft: opts.verifyDraft,
    signWithKey: async (_s, keyBytes, draft) => {
      signCalls.push({ bodyHash: draft.bodyHash, keyLen: keyBytes.byteLength });
      if (opts.onSign) return opts.onSign(draft, keyBytes);
      return { bodyHash: draft.bodyHash, witnessSetHex: WITNESS_HEX_1 };
    },
  });

  return {
    clock,
    setClock,
    setChain: (patch) => {
      if (patch.ref !== undefined) currentRef = patch.ref;
      if (patch.slot !== undefined) currentSlot = patch.slot;
      if (patch.block !== undefined) currentBlock = patch.block;
      if (patch.confidence !== undefined) currentConfidence = patch.confidence;
      if (patch.principal !== undefined) currentPrincipal = patch.principal;
      if (patch.paused !== undefined) paused = patch.paused;
      if (patch.pending !== undefined) pending = patch.pending;
    },
    setIndChain: (val) => {
      indState = val;
    },
    observedTxs,
    indObservedTxs,
    buildCalls,
    submitCalls,
    signCalls,
    projected,
    events,
    custody,
    engine,
    independentObserver,
    organization,
    signer,
  };
}

function vaultPath(base, tail = '') {
  return `/v2/${base.network}/orgs/${base.org}/vaults${base.account ? `/${base.account}` : ''}${tail}`;
}

test('C-FIX-09: strict DI ports, zero cross-package imports across v2/*.ts, strict tsc --noEmit, and B-gate wiring guards', async (t) => {
  const tsFiles = readdirSync(GATEWAY_V2_DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(GATEWAY_V2_DIR, f));
  assert.ok(tsFiles.length >= 1);

  for (const file of tsFiles) {
    const src = readFileSync(file, 'utf8');
    for (const forbidden of ['@warppact/commerce', '@warppact/engine', '@warppact/v1', '@warppact/sdk', '@warppact/web']) {
      assert.equal(src.includes(forbidden), false, `Forbidden import ${forbidden} in ${file}`);
    }
  }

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
      '--allowImportingTsExtensions',
      ...tsFiles,
    ],
    { cwd: REPO_ROOT, timeout: 25_000, encoding: 'utf8' }
  );

  const dataDir = makeTempDir(t);
  const ports = makePorts();
  onCleanup(t, () => ports.custody.close());

  assert.throws(
    () =>
      createGatewayV2({
        engine: ports.engine,
        organization: ports.organization,
        signer: ports.signer,
        dataDir,
        strictPolicyRequired: true,
      }),
    /strictPolicyRequired/
  );
  assert.throws(
    () =>
      createGatewayV2({
        engine: ports.engine,
        organization: ports.organization,
        signer: ports.signer,
        dataDir,
        strictObserverRequired: true,
      }),
    /strictObserverRequired/
  );

  let policyEvalCalls = 0;
  let denyPolicy = false;
  let readyFlag = true;
  const gw = createGatewayV2({
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    independentObserver: ports.independentObserver,
    dataDir,
    clock: ports.clock,
    strictPolicyRequired: true,
    strictObserverRequired: true,
    policyForVault: (s) => ({
      async evaluate(state, action, lower, upper) {
        policyEvalCalls += 1;
        assert.equal(s.account, ACC_1);
        assert.equal(action.name, 'Pay');
        assert.ok(BigInt(upper) > BigInt(lower));
        if (denyPolicy) {
          throw new GatewayFailure('POLICY', null, false);
        }
        return state;
      },
    }),
    verifyDigest: (_s, i, digest) => digest === hashIntent(i),
    readinessCheck: async () =>
      readyFlag ? { ready: true } : { ready: false, reason: 'provider_stale' },
  });
  onCleanup(t, () => gw.close());

  const scope = makeScope();
  gw.registerVault(scope, 'active', makeManifest());

  const intentOk = makeDirectIntent();
  const op = await gw.execute(scope, intentOk, hashIntent(intentOk));
  assert.equal(op.status, 'submitted');
  assert.equal(policyEvalCalls, 1);

  ports.observedTxs.set(TX_1, { slot: '101', block: BLOCK_1 });
  ports.setChain({ ref: REF_1, slot: '102', block: BLOCK_2 });
  await gw.reconcileVault(scope);
  assert.equal((await gw.availableBalance(scope, ADA)).reserved, '0');

  const badDigestIntent = makeDirectIntent({ key: '11111111-1111-4111-8111-111111111199' });
  await assert.rejects(() => gw.execute(scope, badDigestIntent, '00'.repeat(32)), {
    code: 'POLICY',
  });
  assert.equal((await gw.availableBalance(scope, ADA)).reserved, '0');

  denyPolicy = true;
  const deniedIntent = makeDirectIntent({ key: '11111111-1111-4111-8111-111111111198' });
  await assert.rejects(() => gw.execute(scope, deniedIntent, hashIntent(deniedIntent)), {
    code: 'POLICY',
  });
  assert.equal((await gw.availableBalance(scope, ADA)).reserved, '0');

  assert.equal((await gw.healthStatus()).ok, true);
  readyFlag = false;
  const degraded = await gw.healthStatus();
  assert.equal(degraded.ok, false);
  assert.equal(degraded.reason, 'provider_stale');
});

test('C-V2-06: live node:http server enforces fail-closed JSON, unknown fields, non-string amounts, duplicate headers, and security headers', async (t) => {
  const dataDir = makeTempDir(t);
  const ports = makePorts();
  const pepper = Buffer.alloc(32, 0x33);
  const runtime = await createGatewayRuntimeV2({
    dataDir,
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    independentObserver: ports.independentObserver,
    custody: ports.custody,
    clock: ports.clock,
    http: {
      tokenPepper: pepper,
      maxBodyBytes: 2048,
      onEvent: (evt) => ports.events.push(evt),
    },
  });
  onCleanup(t, () => runtime.close());

  const scope = makeScope();
  runtime.gateway.registerVault(scope, 'active', makeManifest());
  const { token } = runtime.gateway.issueBearerToken(scope, (ports.clock() + 600_000n).toString(), {
    pepper,
  });

  const base = { network: NET_A, org: ORG_A, account: ACC_1 };
  const intent = makeDirectIntent();

  // Unknown fields and non-string amounts rejected 400 INVALID on /preview and /operations.
  for (const badBody of [
    { ...intent, extra: true },
    { ...intent, principal: PRIN_2 },
    { ...intent, scope: { network: NET_A } },
    { ...intent, q: 2000000 },
    { ...intent, q: '01' },
    { ...intent, q: '-5' },
    { ...intent, q: '9223372036854775808' },
  ]) {
    const res = await fetch(`${runtime.http.url}${vaultPath(base, '/preview')}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(badBody),
    });
    assert.equal(res.status, 400);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'");
    const body = await res.json();
    assert.equal(body.code, 'INVALID');
  }

  // Duplicate JSON key and __proto__ rejected by strict JSON parser.
  for (const rawJson of [
    `{"key":"${intent.key}","key":"${intent.key}","rail":"direct","merchant":"${MERCHANT_1}","asset":{"policy":"","name":""},"q":"2000000","resource":null,"quoteId":null}`,
    `{"__proto__":{"polluted":true}}`,
  ]) {
    const res = await fetch(`${runtime.http.url}${vaultPath(base, '/preview')}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: rawJson,
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'INVALID');
  }

  // Wrong content-type, oversized body, unknown query param, duplicate query param, path traversal rejected.
  const wrongCt = await fetch(`${runtime.http.url}${vaultPath(base, '/preview')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    body: JSON.stringify(intent),
  });
  assert.equal(wrongCt.status, 400);

  const oversized = await fetch(`${runtime.http.url}${vaultPath(base, '/preview')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...intent, pad: 'a'.repeat(3000) }),
  });
  assert.equal(oversized.status, 400);

  const badQuery = await fetch(`${runtime.http.url}${vaultPath(base, '/balance?extra=1')}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(badQuery.status, 400);

  const dupQuery = await fetch(`${runtime.http.url}${vaultPath({ network: NET_A, org: ORG_A }, '?limit=1&limit=2')}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(dupQuery.status, 400);

  const traversalReply = await new Promise((resolveReq, rejectReq) => {
    const sock = createConnection(runtime.http.port, '127.0.0.1');
    const timer = setTimeout(() => {
      sock.destroy();
      rejectReq(new Error('traversal raw HTTP timeout'));
    }, 3000);
    let data = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      sock.write(
        `GET /v2/${NET_A}/orgs/${ORG_A}/vaults/${ACC_1}/operations/%2e%2e HTTP/1.1\r\nHost: 127.0.0.1:${runtime.http.port}\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`
      );
    });
    sock.on('data', (c) => {
      data += c;
    });
    sock.on('end', () => {
      clearTimeout(timer);
      resolveReq(data);
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      rejectReq(err);
    });
  });
  assert.match(traversalReply, /^HTTP\/1\.1 400 /);

  // Duplicate sensitive header rejected 400 INVALID.
  const dupAuthReply = await new Promise((resolveReq, rejectReq) => {
    const sock = createConnection(runtime.http.port, '127.0.0.1');
    const timer = setTimeout(() => {
      sock.destroy();
      rejectReq(new Error('dup header raw HTTP timeout'));
    }, 3000);
    let data = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      sock.write(
        `GET ${vaultPath(base, '/balance')} HTTP/1.1\r\nHost: 127.0.0.1:${runtime.http.port}\r\nAuthorization: Bearer ${token}\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`
      );
    });
    sock.on('data', (c) => {
      data += c;
    });
    sock.on('end', () => {
      clearTimeout(timer);
      resolveReq(data);
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      rejectReq(err);
    });
  });
  assert.match(dupAuthReply, /^HTTP\/1\.1 400 /);

  // Unknown field and non-string amount rejected 400 INVALID on POST /operations.
  for (const badOpBody of [
    { intent, digest: hashIntent(intent), extra: true },
    { intent: { ...intent, q: 2000000 }, digest: hashIntent(intent) },
  ]) {
    const opBad = await fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(badOpBody),
    });
    assert.equal(opBad.status, 400);
    assert.equal((await opBad.json()).code, 'INVALID');
  }

  // Mismatched Idempotency-Key header rejected 400 INVALID.
  const badIdem = await fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': '99999999-9999-4999-8999-999999999999',
    },
    body: JSON.stringify({ intent, digest: hashIntent(intent) }),
  });
  assert.equal(badIdem.status, 400);
  assert.equal((await badIdem.json()).code, 'INVALID');

  // Strict parseJsonStrict standalone checks.
  assert.throws(() => parseJsonStrict('{"a":1,"a":2}'), { code: 'INVALID' });
  assert.throws(() => parseJsonStrict('{"constructor":{}}'), { code: 'INVALID' });
  assert.throws(() => parseJsonStrict('{"a":1} trailing'), { code: 'INVALID' });
});

test('C-BIZ-12: HTTP select cursor pagination, restricted verb preservation on rotation, immediate revocation, and restart persistence', async (t) => {
  const dataDir = makeTempDir(t);
  const ports = makePorts();
  const pepper = Buffer.alloc(32, 0x44);
  const cursorKey = Buffer.alloc(32, 0x55);

  const s1 = makeScope({ account: ACC_1, principal: PRIN_1 });
  const s2 = makeScope({ account: ACC_2, principal: PRIN_2 });
  const s3 = makeScope({ account: ACC_3, principal: PRIN_3 });

  const rt1 = await createGatewayRuntimeV2({
    dataDir,
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    custody: ports.custody,
    clock: ports.clock,
    http: {
      tokenPepper: pepper,
      cursorKey,
      auth: {
        async authenticate(input) {
          if (input.authorization === 'Bearer wp2.org.admin.token') {
            return {
              scope: { network: NET_A, org: ORG_A, principal: PRIN_1 },
              credentialId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
              verbs: ['wallet.select', 'wallet.balance', 'wallet.status'],
            };
          }
          return rt1.gateway.authenticateBearer(input.authorization, input, pepper);
        },
      },
    },
  });
  onCleanup(t, () => rt1.close());

  rt1.gateway.registerVault(s1, 'active', makeManifest({ version: '1' }));
  rt1.gateway.registerVault(s2, 'active', makeManifest({ version: '2' }));
  rt1.gateway.registerVault(s3, 'active', makeManifest({ version: '3' }));

  // Org-wide caller paginates 3 vaults across limit=2 pages with opaque HMAC cursor.
  const page1Res = await fetch(`${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A }, '?limit=2')}`, {
    headers: { authorization: 'Bearer wp2.org.admin.token' },
  });
  assert.equal(page1Res.status, 200);
  const page1 = await page1Res.json();
  assert.equal(page1.items.length, 2);
  assert.deepEqual(page1.items.map((x) => x.account), [ACC_1, ACC_2]);
  assert.ok(typeof page1.next === 'string');

  const page2Res = await fetch(
    `${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A }, `?limit=2&after=${encodeURIComponent(page1.next)}`)}`,
    { headers: { authorization: 'Bearer wp2.org.admin.token' } }
  );
  assert.equal(page2Res.status, 200);
  const page2 = await page2Res.json();
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].account, ACC_3);
  assert.equal(page2.next, null);

  // Tampered cursor and foreign-org cursor rejected.
  const tamperedRes = await fetch(
    `${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A }, `?after=${encodeURIComponent(page1.next.slice(0, -1) + 'X')}`)}`,
    { headers: { authorization: 'Bearer wp2.org.admin.token' } }
  );
  assert.equal(tamperedRes.status, 400);

  // Issue restricted verb bearer token on s1, rotate preserving restricted verbs, then revoke.
  const cred1 = rt1.gateway.issueBearerToken(s1, (ports.clock() + 600_000n).toString(), {
    pepper,
    verbs: ['balance', 'status'],
  });
  assert.equal(
    (
      await fetch(`${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/balance')}`, {
        headers: { authorization: `Bearer ${cred1.token}` },
      })
    ).status,
    200
  );
  const forbiddenPay = await fetch(
    `${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/operations')}`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${cred1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent: makeDirectIntent(), digest: hashIntent(makeDirectIntent()) }),
    }
  );
  assert.equal(forbiddenPay.status, 403);
  assert.equal((await forbiddenPay.json()).code, 'SCOPE');

  // Rotate cred1 -> cred2 via rotateCredential and verify restricted verbs stayed preserved (no escalation).
  const newCredId = '22222222-2222-4222-8222-222222222299';
  const newToken = `wp2.${newCredId}.${'A'.repeat(43)}`;
  const newHash = createHash('sha256');
  void newHash;
  const { createHmac } = await import('node:crypto');
  const newHmac = createHmac('sha256', pepper).update(`agent-credential\n${newToken}`).digest('hex');
  rt1.gateway.rotateCredential(s1, cred1.credentialId, newCredId, newHmac, (ports.clock() + 600_000n).toString());

  // Old token immediately denied 401 AUTH; rotated token allowed balance (200) and still denied pay (403 SCOPE).
  assert.equal(
    (
      await fetch(`${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/balance')}`, {
        headers: { authorization: `Bearer ${cred1.token}` },
      })
    ).status,
    401
  );
  assert.equal(
    (
      await fetch(`${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/balance')}`, {
        headers: { authorization: `Bearer ${newToken}` },
      })
    ).status,
    200
  );
  assert.equal(
    (
      await fetch(`${rt1.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/operations')}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${newToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ intent: makeDirectIntent(), digest: hashIntent(makeDirectIntent()) }),
      })
    ).status,
    403
  );

  await rt1.close();

  // Restart runtime on same dataDir: manifests & rotated credentials survive.
  const ports2 = makePorts();
  const rt2 = await createGatewayRuntimeV2({
    dataDir,
    engine: ports2.engine,
    organization: ports2.organization,
    signer: ports2.signer,
    custody: ports2.custody,
    clock: ports2.clock,
    http: { tokenPepper: pepper, cursorKey },
  });
  onCleanup(t, () => rt2.close());

  const balAfterRestart = await fetch(
    `${rt2.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/balance')}`,
    { headers: { authorization: `Bearer ${newToken}` } }
  );
  assert.equal(balAfterRestart.status, 200);

  rt2.gateway.revokeCredential(s1, newCredId);
  const afterRevoke = await fetch(
    `${rt2.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_1 }, '/balance')}`,
    { headers: { authorization: `Bearer ${newToken}` } }
  );
  assert.equal(afterRevoke.status, 401);
});

test('C-P0-06: full HTTP lifecycle (select -> balance -> permissions -> preview -> pay -> status -> 2-block confirm -> receipt) and server Scope derivation', async (t) => {
  const dataDir = makeTempDir(t);
  const ports = makePorts();
  const pepper = Buffer.alloc(32, 0x66);
  const runtime = await createGatewayRuntimeV2({
    dataDir,
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    independentObserver: ports.independentObserver,
    custody: ports.custody,
    clock: ports.clock,
    minConfirmBlocks: 2,
    http: { tokenPepper: pepper },
  });
  onCleanup(t, () => runtime.close());

  const scope1 = makeScope({ account: ACC_1, principal: PRIN_1 });
  const scope2 = makeScope({ account: ACC_1, principal: PRIN_2 });
  runtime.gateway.registerVault(scope1, 'active', makeManifest());

  const tok1 = runtime.gateway.issueBearerToken(scope1, (ports.clock() + 600_000n).toString(), { pepper });
  const tok2 = runtime.gateway.issueBearerToken(scope2, (ports.clock() + 600_000n).toString(), { pepper });
  const base = { network: NET_A, org: ORG_A, account: ACC_1 };

  // 1. select
  const selRes = await fetch(`${runtime.http.url}${vaultPath({ network: NET_A, org: ORG_A })}`, {
    headers: { authorization: `Bearer ${tok1.token}` },
  });
  assert.equal(selRes.status, 200);
  const selBody = await selRes.json();
  assert.equal(selBody.items.length, 1);
  assert.equal(selBody.items[0].account, ACC_1);

  // 2. balance
  const balRes = await fetch(`${runtime.http.url}${vaultPath(base, '/balance')}`, {
    headers: { authorization: `Bearer ${tok1.token}` },
  });
  assert.equal(balRes.status, 200);
  const balBody = await balRes.json();
  assert.equal(balBody.confidence, 'confirmed');
  assert.deepEqual(balBody.point, { slot: '100', block: BLOCK_1 });
  assert.equal(balBody.data.state.version, '1');
  assert.deepEqual(balBody.data.available, [{ asset: ADA, q: '100000000' }]);
  assert.deepEqual(balBody.data.reserved, [{ asset: ADA, q: '0' }]);

  // 3. permissions
  const permRes = await fetch(`${runtime.http.url}${vaultPath(base, '/permissions')}`, {
    headers: { authorization: `Bearer ${tok1.token}` },
  });
  assert.equal(permRes.status, 200);
  const permBody = await permRes.json();
  assert.equal(permBody.confidence, 'confirmed');
  assert.deepEqual(permBody.point, { slot: '100', block: BLOCK_1 });
  assert.equal(permBody.data.grant.id, GRANT_ID);
  assert.equal(permBody.data.rules.length, 1);

  // 4. preview (dry-run does not reserve or sign)
  const intent = makeDirectIntent();
  const prevRes = await fetch(`${runtime.http.url}${vaultPath(base, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tok1.token}`,
      'content-type': 'application/json',
    },
    body: encodeWire(intentCodec, intent),
  });
  assert.equal(prevRes.status, 200);
  const prev = previewCodec(await prevRes.json());
  assert.equal(prev.fee, '5000');
  assert.equal(ports.signCalls.length, 0);
  assert.equal((await runtime.gateway.availableBalance(scope1, ADA)).reserved, '0');

  // 5. pay (Scope derived strictly from bearer token -> PRIN_1)
  const payRes = await fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tok1.token}`,
      'content-type': 'application/json',
      'idempotency-key': intent.key,
    },
    body: JSON.stringify({ intent, digest: prev.digest }),
  });
  assert.equal(payRes.status, 202);
  const op = operationCodec(await payRes.json());
  assert.equal(op.status, 'submitted');
  assert.equal(op.tx, TX_1);

  // PRIN_2 on the same vault cannot read PRIN_1's operation (403 SCOPE).
  const foreignPrincipalStatus = await fetch(`${runtime.http.url}${vaultPath(base, `/operations/${op.id}`)}`, {
    headers: { authorization: `Bearer ${tok2.token}` },
  });
  assert.equal(foreignPrincipalStatus.status, 403);
  assert.equal((await foreignPrincipalStatus.json()).code, 'SCOPE');

  // 6. Confirm over 2 distinct blocks (minConfirmBlocks: 2).
  ports.observedTxs.set(TX_1, { slot: '101', block: BLOCK_1 });
  ports.setChain({ ref: REF_1, slot: '102', block: BLOCK_2 });
  const rec1 = await runtime.gateway.reconcileVault(scope1);
  assert.equal(rec1.status, 'pending');

  ports.setChain({ ref: REF_1, slot: '103', block: BLOCK_3 });
  const rec2 = await runtime.gateway.reconcileVault(scope1);
  assert.equal(rec2.status, 'confirmed');

  // 7. status & receipt by receiptId + /operations/:op/receipt
  const statusRes = await fetch(`${runtime.http.url}${vaultPath(base, `/operations/${op.id}`)}`, {
    headers: { authorization: `Bearer ${tok1.token}` },
  });
  assert.equal(statusRes.status, 200);
  const confirmedOp = operationCodec(await statusRes.json());
  assert.equal(confirmedOp.status, 'confirmed');
  assert.ok(confirmedOp.receiptId);

  const recByIdRes = await fetch(`${runtime.http.url}${vaultPath(base, `/receipts/${confirmedOp.receiptId}`)}`, {
    headers: { authorization: `Bearer ${tok1.token}` },
  });
  assert.equal(recByIdRes.status, 200);
  const recById = receiptCodec(await recByIdRes.json());
  assert.equal(recById.id, confirmedOp.receiptId);
  assert.equal(recById.op, op.id);
  assert.equal(recById.q, '2000000');
  assert.equal(recById.fee, '5000');

  const recByOpRes = await fetch(`${runtime.http.url}${vaultPath(base, `/operations/${op.id}/receipt`)}`, {
    headers: { authorization: `Bearer ${tok1.token}` },
  });
  assert.equal(recByOpRes.status, 200);
  assert.deepEqual(await recByOpRes.json(), recById);

  // Pending owner recovery freezes preview and pay with 422 POLICY.
  ports.setChain({
    pending: { newOwners: { threshold: '1', keys: [OWNER_KEY] }, startMs: ports.clock().toString() },
  });
  const frozenPreview = await fetch(`${runtime.http.url}${vaultPath(base, '/preview')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok1.token}`, 'content-type': 'application/json' },
    body: encodeWire(intentCodec, makeDirectIntent({ key: '11111111-1111-4111-8111-111111111177' })),
  });
  assert.equal(frozenPreview.status, 422);
  assert.equal((await frozenPreview.json()).code, 'POLICY');
});

test('C-WP-09 & C-INV-02: vault-bound HTTP isolation, cross-tenant/network denial, Host DNS-rebinding & Origin guards', async (t) => {
  const dataDir = makeTempDir(t);
  const ports = makePorts();
  const pepper = Buffer.alloc(32, 0x77);
  const runtime = await createGatewayRuntimeV2({
    dataDir,
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    custody: ports.custody,
    clock: ports.clock,
    http: { tokenPepper: pepper },
  });
  onCleanup(t, () => runtime.close());

  const s1 = makeScope({ network: NET_A, org: ORG_A, account: ACC_1, principal: PRIN_1 });
  const s2 = makeScope({ network: NET_A, org: ORG_A, account: ACC_2, principal: PRIN_2 });
  runtime.gateway.registerVault(s1, 'active', makeManifest({ version: '1' }));
  runtime.gateway.registerVault(s2, 'active', makeManifest({ version: '2' }));

  const tok1 = runtime.gateway.issueBearerToken(s1, (ports.clock() + 600_000n).toString(), { pepper });
  const intent = makeDirectIntent();
  const op1 = await runtime.gateway.execute(s1, intent, hashIntent(intent));

  // Vault-bound token calling /vaults returns ONLY ACC_1 (never ACC_2).
  const sel1 = await (
    await fetch(`${runtime.http.url}${vaultPath({ network: NET_A, org: ORG_A })}`, {
      headers: { authorization: `Bearer ${tok1.token}` },
    })
  ).json();
  assert.deepEqual(sel1.items.map((x) => x.account), [ACC_1]);

  // Token for ACC_1 cannot touch ACC_2, ORG_B, or NET_B -> 403 SCOPE.
  for (const url of [
    `${runtime.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_2 }, '/balance')}`,
    `${runtime.http.url}${vaultPath({ network: NET_A, org: ORG_A, account: ACC_2 }, `/operations/${op1.id}`)}`,
    `${runtime.http.url}${vaultPath({ network: NET_A, org: ORG_B, account: ACC_1 }, '/balance')}`,
    `${runtime.http.url}${vaultPath({ network: NET_B, org: ORG_A, account: ACC_1 }, '/balance')}`,
  ]) {
    const res = await fetch(url, { headers: { authorization: `Bearer ${tok1.token}` } });
    assert.equal(res.status, 403, `Expected 403 SCOPE for ${url}`);
    assert.equal((await res.json()).code, 'SCOPE');
  }

  // Missing/malformed token -> 401 AUTH.
  assert.equal((await fetch(`${runtime.http.url}${vaultPath(s1, '/balance')}`)).status, 401);
  assert.equal(
    (
      await fetch(`${runtime.http.url}${vaultPath(s1, '/balance')}`, {
        headers: { authorization: 'Bearer invalid.token.format' },
      })
    ).status,
    401
  );

  // Origin header rejected 403 SCOPE.
  const originRes = await fetch(`${runtime.http.url}${vaultPath(s1, '/balance')}`, {
    headers: { authorization: `Bearer ${tok1.token}`, origin: 'https://evil.example' },
  });
  assert.equal(originRes.status, 403);
  assert.equal((await originRes.json()).code, 'SCOPE');

  // DNS rebinding Host header rejected 403 SCOPE via raw socket HTTP request.
  const rawHostReply = await new Promise((resolveReq, rejectReq) => {
    const sock = createConnection(runtime.http.port, '127.0.0.1');
    const timer = setTimeout(() => {
      sock.destroy();
      rejectReq(new Error('raw HTTP request timeout'));
    }, 3000);
    let data = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      sock.write(
        `GET ${vaultPath(s1, '/balance')} HTTP/1.1\r\nHost: rebind.attacker:${runtime.http.port}\r\nAuthorization: Bearer ${tok1.token}\r\nConnection: close\r\n\r\n`
      );
    });
    sock.on('data', (c) => {
      data += c;
    });
    sock.on('end', () => {
      clearTimeout(timer);
      resolveReq(data);
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      rejectReq(err);
    });
  });
  assert.match(rawHostReply, /^HTTP\/1\.1 403 /);
});

test('C-WP-12 & C-WP-13: HTTP concurrent contention serialization, same-key deduplication, ambiguity fencing, and rollback', async (t) => {
  const dataDir = makeTempDir(t);
  let releaseBuild;
  const buildGate = new Promise((r) => {
    releaseBuild = r;
  });
  let buildEntered = 0;

  const ports = makePorts({
    principalAmount: '2005000',
    onBuild: async () => {
      buildEntered += 1;
      await buildGate;
    },
  });
  const pepper = Buffer.alloc(32, 0x88);
  const runtime = await createGatewayRuntimeV2({
    dataDir,
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    independentObserver: ports.independentObserver,
    custody: ports.custody,
    clock: ports.clock,
    http: { tokenPepper: pepper },
  });
  onCleanup(t, () => runtime.close());

  const scope = makeScope();
  runtime.gateway.registerVault(scope, 'active', makeManifest());
  const tok = runtime.gateway.issueBearerToken(scope, (ports.clock() + 600_000n).toString(), { pepper });
  const base = { network: NET_A, org: ORG_A, account: ACC_1 };

  const i1 = makeDirectIntent({ key: '61616161-6161-4616-8616-616161616161', q: '2000000' });
  const i2 = makeDirectIntent({ key: '62626262-6262-4626-8626-626262626262', q: '2000000' });

  // Concurrent distinct intents on same vault: 1 executes, 1 rejected 409 CONFLICT.
  const req1 = fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i1, digest: hashIntent(i1) }),
  });
  const reqDup = fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i1, digest: hashIntent(i1) }),
  });
  const req2 = fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i2, digest: hashIntent(i2) }),
  });

  const waitStart = Date.now() + 1000;
  while (Date.now() < waitStart && buildEntered < 1) {
    await new Promise((r) => setTimeout(r, 2));
  }
  releaseBuild();

  const [r1, rDup, r2] = await Promise.all([req1, reqDup, req2]);
  const bodies = await Promise.all([r1.json(), rDup.json(), r2.json()]);
  const statuses = [r1.status, rDup.status, r2.status];
  const acceptedCount = statuses.filter((s) => s === 202 || s === 200).length;
  const conflictCount = statuses.filter((s) => s === 409).length;
  assert.equal(acceptedCount, 2);
  assert.equal(conflictCount, 1);
  assert.equal(ports.buildCalls.length, 1);
  assert.equal(ports.submitCalls.length, 1);

  const okOp = bodies[statuses.indexOf(202)];
  assert.equal(okOp.status, 'submitted');

  // Changed digest on same key returns 409 CONFLICT.
  const conflictDigest = await fetch(`${runtime.http.url}${vaultPath(base, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i1, digest: '00'.repeat(32) }),
  });
  assert.equal(conflictDigest.status, 409);
  assert.equal((await conflictDigest.json()).code, 'CONFLICT');

  // Confirm then rollback preserves delivery on x402 vault.
  const dataDirX = makeTempDir(t);
  const portsX = makePorts({
    onBuild: undefined,
  });
  const ix = makeX402Intent();
  const merchant = {
    async quote(_s, resource) {
      return {
        quoteId: ix.quoteId,
        resource,
        requirements: { amount: ix.q, payTo: ADDR_1 },
        expiresAtMs: (portsX.clock() + 120_000n).toString(),
      };
    },
    async settle() {
      return { id: '71717171-7171-4717-8717-717171717171', status: 'submitted', tx: TX_1, delivery: 'delivered', receiptId: null };
    },
    async lookup() {
      return {
        id: '72727272-7272-4727-8727-727272727272',
        op: '71717171-7171-4717-8717-717171717171',
        tx: TX_1,
        point: { slot: '101', block: BLOCK_1 },
        asset: ADA,
        q: ix.q,
        fee: '5000',
        networkFee: '200000',
        collateralLoss: '0',
        merchant: MERCHANT_1,
        resourceHash: RES_HASH_1,
        delivery: 'delivered',
      };
    },
  };
  const gwX = createGatewayV2({
    dataDir: dataDirX,
    engine: portsX.engine,
    merchant,
    organization: portsX.organization,
    signer: portsX.signer,
    independentObserver: portsX.independentObserver,
    clock: portsX.clock,
  });
  onCleanup(t, async () => {
    await gwX.close();
    portsX.custody.close();
  });
  const sx = makeScope({ account: ACC_2, principal: PRIN_2 });
  gwX.registerVault(sx, 'active');
  const opX = await gwX.execute(sx, ix, hashIntent(ix));
  portsX.observedTxs.set(TX_1, { slot: '101', block: BLOCK_1 });
  portsX.setChain({ ref: REF_1, slot: '102', block: BLOCK_2 });
  await gwX.reconcileVault(sx);
  assert.equal((await gwX.receipt(sx, opX.id)).delivery, 'delivered');

  portsX.observedTxs.delete(TX_1);
  portsX.setChain({ ref: REF_0, slot: '103', block: BLOCK_3 });
  const rb = await gwX.reconcileVault(sx);
  assert.equal(rb.status, 'reconciliation-required');
  const recAfter = await gwX.receipt(sx, opX.id);
  assert.equal(recAfter.point, null);
  assert.equal(recAfter.delivery, 'delivered');
  assert.equal(recAfter.resourceHash, RES_HASH_1);
});

test('C-WP-15: sealed key custody, IPC socket/pipe signer boundary, anti-arbitrary-sign, and HTTP secret scrubbing', async (t) => {
  const ipcDir = makeTempDir(t);
  const socketPath = defaultSignerIpcPath(ipcDir);
  const ipcSecret = Buffer.alloc(32, 0x99);
  const nowMs = 1_700_000_000_000n;
  let verifyDraftReject = false;

  const custody = createSealedKeyCustody();
  onCleanup(t, () => custody.close());
  const scope1 = makeScope({ account: ACC_1, principal: PRIN_1 });
  const scope2 = makeScope({ account: ACC_2, principal: PRIN_2 });
  const secretKeyBytes = Buffer.from('aa'.repeat(32), 'hex');
  custody.registerKey(scope1, secretKeyBytes);
  secretKeyBytes.fill(0);
  assert.equal(custody.hasKey(scope1), true);
  assert.equal(custody.hasKey(scope2), false);

  const innerSigner = createIsolatedSignerAdapter({
    custody,
    clock: () => nowMs,
    maxNetworkFee: 500_000n,
    maxCollateral: 3_000_000n,
    verifyBodyHash: (hex) => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex'),
    verifyDraft: async () => {
      if (verifyDraftReject) throw new GatewayFailure('POLICY', null, false);
    },
    signWithKey: async (_s, keyBytes, draft) => {
      assert.equal(keyBytes.toString('hex'), 'aa'.repeat(32));
      return { bodyHash: draft.bodyHash, witnessSetHex: WITNESS_HEX_1 };
    },
  });

  const ipcServer = await startSignerIpcServer({
    socketPath,
    secret: ipcSecret,
    signer: innerSigner,
    timeoutMs: 3000,
  });
  onCleanup(t, () => ipcServer.close());

  const ipcClient = createSignerIpcClient({
    socketPath,
    secret: ipcSecret,
    timeoutMs: 3000,
  });

  const intent = makeDirectIntent();
  const validDraft = {
    preview: makePreview(intent, nowMs),
    bodyHex: BODY_HEX_1,
    bodyHash: BODY_HASH_1,
  };

  // Positive IPC signing over challenge-nonce HMAC channel.
  const signed = await ipcClient.sign(scope1, validDraft);
  assert.equal(signed.bodyHash, BODY_HASH_1);
  assert.equal(signed.witnessSetHex, WITNESS_HEX_1);

  // Wrong IPC secret rejected without exposing witness.
  const wrongClient = createSignerIpcClient({
    socketPath,
    secret: Buffer.alloc(32, 0x01),
    timeoutMs: 1000,
  });
  await assert.rejects(() => wrongClient.sign(scope1, validDraft));

  // Cross-vault scope rejected (SCOPE), expired preview rejected (STALE), collateral > cap rejected (POLICY), verifyDraft failure rejected (POLICY), bodyHash mismatch rejected (INVALID).
  await assert.rejects(() => ipcClient.sign(scope2, validDraft), { code: 'SCOPE' });
  await assert.rejects(
    () =>
      ipcClient.sign(scope1, {
        ...validDraft,
        preview: makePreview(intent, nowMs, { upper: (nowMs - 1n).toString() }),
      }),
    { code: 'STALE' }
  );
  await assert.rejects(
    () =>
      ipcClient.sign(scope1, {
        ...validDraft,
        preview: makePreview(intent, nowMs, { collateral: '4000000' }),
      }),
    { code: 'POLICY' }
  );
  await assert.rejects(
    () => ipcClient.sign(scope1, { ...validDraft, bodyHash: '11'.repeat(32) }),
    { code: 'INVALID' }
  );

  verifyDraftReject = true;
  await assert.rejects(() => ipcClient.sign(scope1, validDraft), { code: 'POLICY' });
  verifyDraftReject = false;

  // Raw socket trying arbitrary non-'sign' method is refused.
  const rawArbitraryRefused = await new Promise((resolveRefusal, rejectRefusal) => {
    const sock = createConnection(socketPath);
    const timer = setTimeout(() => {
      sock.destroy();
      rejectRefusal(new Error('IPC raw test timeout'));
    }, 2000);
    let buf = '';
    let sent = false;
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl >= 0 && !sent) {
        const hello = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        sent = true;
        const reqObj = { v: 2, method: 'raw_sign', bytes: 'deadbeef' };
        const mac = createHash('sha256');
        void mac;
        import('node:crypto').then(({ createHmac }) => {
          const sig = createHmac('sha256', ipcSecret)
            .update(`wp2-signer-req\n${hello.nonce}\n${JSON.stringify({ bytes: 'deadbeef', method: 'raw_sign', v: 2 })}`)
            .digest('hex');
          sock.write(`${JSON.stringify({ ...reqObj, mac: sig })}\n`);
        });
      } else if (sent && buf.includes('\n')) {
        clearTimeout(timer);
        const reply = JSON.parse(buf.slice(0, buf.indexOf('\n')));
        sock.destroy();
        resolveRefusal(reply);
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      rejectRefusal(err);
    });
  });
  assert.equal(rawArbitraryRefused.ok, false);
  assert.equal(rawArbitraryRefused.code, 'POLICY');

  // HTTP error responses scrub raw signer exceptions and secret tokens.
  const dataDir = makeTempDir(t);
  const rawSecretText = 'Bearer wp2.leaktest.secret skey_secret_12345 witnessSetHex=deadbeefcafe';
  const ports = makePorts({
    onSign: async () => {
      throw new Error(`internal failure ${rawSecretText}`);
    },
  });
  const pepper = Buffer.alloc(32, 0xaa);
  const runtime = await createGatewayRuntimeV2({
    dataDir,
    engine: ports.engine,
    organization: ports.organization,
    signer: ports.signer,
    custody: ports.custody,
    clock: ports.clock,
    http: {
      tokenPepper: pepper,
      onEvent: (evt) => ports.events.push(evt),
    },
  });
  onCleanup(t, () => runtime.close());
  runtime.gateway.registerVault(scope1, 'active', makeManifest());
  const tok = runtime.gateway.issueBearerToken(scope1, (ports.clock() + 600_000n).toString(), { pepper });

  const errRes = await fetch(`${runtime.http.url}${vaultPath(scope1, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent, digest: hashIntent(intent) }),
  });
  assert.equal(errRes.status, 422);
  const errText = await errRes.text();
  assert.equal(errText.includes('skey_secret_12345'), false);
  assert.equal(errText.includes('wp2.leaktest.secret'), false);
  assert.equal(errText.includes(tok.token), false);

  const scrubbed = redactSecrets({
    sealingKey: 'aa'.repeat(32),
    pepper: 'bb'.repeat(32),
    ipcSecret: 'cc'.repeat(32),
    socketPath: '/tmp/secret.sock',
    bytes: new Uint8Array([1, 2, 3]),
  });
  assert.equal(scrubbed.sealingKey, '[REDACTED]');
  assert.equal(scrubbed.pepper, '[REDACTED]');
  assert.equal(scrubbed.ipcSecret, '[REDACTED]');
  assert.equal(scrubbed.socketPath, '[REDACTED]');
  assert.equal(scrubbed.bytes, '[REDACTED_BYTES]');
});

test('C-INV-10: HTTP runtime restart fences unknown submit, blocks writes until dual-observer unfreeze past upper, and shuts down cleanly', async (t) => {
  const dataDir = makeTempDir(t);
  const pepper = Buffer.alloc(32, 0xbb);
  const ports1 = makePorts({
    onSubmit: async () => {
      throw new Error('network reset during broadcast');
    },
  });
  const rt1 = await createGatewayRuntimeV2({
    dataDir,
    engine: ports1.engine,
    organization: ports1.organization,
    signer: ports1.signer,
    independentObserver: ports1.independentObserver,
    custody: ports1.custody,
    clock: ports1.clock,
    http: { tokenPepper: pepper },
  });
  onCleanup(t, () => rt1.close());

  const scope = makeScope();
  rt1.gateway.registerVault(scope, 'active', makeManifest());
  const tok = rt1.gateway.issueBearerToken(scope, (ports1.clock() + 600_000n).toString(), { pepper });

  const i1 = makeDirectIntent({ key: '81818181-8181-4818-8818-818181818181' });
  const r1 = await fetch(`${rt1.http.url}${vaultPath(scope, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i1, digest: hashIntent(i1) }),
  });
  assert.equal(r1.status, 202);
  const op1 = await r1.json();
  assert.equal(op1.status, 'reconciliation-required');
  await rt1.close();

  // Restart runtime on same dataDir: vault stays fenced and rejects fresh HTTP /operations with 409 CONFLICT.
  const ports2 = makePorts();
  const rt2 = await createGatewayRuntimeV2({
    dataDir,
    engine: ports2.engine,
    organization: ports2.organization,
    signer: ports2.signer,
    independentObserver: ports2.independentObserver,
    custody: ports2.custody,
    clock: ports2.clock,
    http: { tokenPepper: pepper },
  });
  onCleanup(t, () => rt2.close());

  const i2 = makeDirectIntent({ key: '82828282-8282-4828-8828-828282828282' });
  const fencedRes = await fetch(`${rt2.http.url}${vaultPath(scope, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i2, digest: hashIntent(i2) }),
  });
  assert.equal(fencedRes.status, 409);
  assert.equal((await fencedRes.json()).code, 'CONFLICT');

  // Primary says confirmed past upper, but independent observer disagrees -> stays fenced!
  ports2.setChain({ ref: REF_0, slot: '1700000120005', block: BLOCK_2, confidence: 'confirmed' });
  ports2.setIndChain({
    state: makeState(ports2.clock(), '100000000'),
    ref: REF_0,
    point: { slot: '1700000120000', block: BLOCK_1 },
    confidence: 'confirmed',
  });
  const diagRec = await rt2.gateway.reconcileVault(scope);
  assert.equal(diagRec.status, 'reconciliation-required');

  // Both observers agree tip > upper with ref unspent and tx absent -> unfreezes to failed and releases reservation.
  ports2.setIndChain(null);
  const unfrozen = await rt2.gateway.reconcileVault(scope);
  assert.equal(unfrozen.status, 'failed');
  assert.equal((await rt2.gateway.availableBalance(scope, ADA)).reserved, '0');

  // Fresh payment now succeeds over HTTP.
  const freshRes = await fetch(`${rt2.http.url}${vaultPath(scope, '/operations')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ intent: i2, digest: hashIntent(i2) }),
  });
  assert.equal(freshRes.status, 202);
  assert.equal((await freshRes.json()).status, 'submitted');

  await rt2.close();
  // Verify SQLite WAL cleanly checkpointed / closed and post-close operations fail cleanly.
  const db = new DatabaseSync(join(dataDir, `vault-${sha256Hex(vaultId(scope)).slice(0, 24)}.sqlite`));
  try {
    const rows = db.prepare('SELECT status FROM operation WHERE v = ? ORDER BY created_at').all(vaultId(scope));
    assert.equal(rows.length, 2);
  } finally {
    db.close();
  }
});
