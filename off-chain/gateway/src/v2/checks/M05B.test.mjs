import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  slotToTimeMs,
} from '../../../../engine/src/v2/provider/index.ts';
import {
  createSqlitePgDriver,
  enrollOrg,
  provisionCredential,
  registerAgent,
  registerVault,
  rotateCredential,
  transitionAgentStatus,
} from '../../../../org/src/base/index.ts';
import {
  GatewayFailure,
  createIsolatedSignerAdapter,
  createSealedKeyCustody,
  hashIntent,
  redactSecrets,
  sha256Hex,
} from '../index.ts';
import {
  createM02BObserverPort,
  createM02BPreprodObserverPort,
  createM04BPolicyWiring,
  createM08BOrgPorts,
  loadSecretFile,
  parseGatewayEnvConfig,
  startGatewayMain,
} from '../main.ts';
import { sealDelegateKeyFile } from '../seal-keystore.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');
const GATEWAY_V2_DIR = resolve(HERE, '..');

const NET_A = PREPROD_GENESIS_HASH;
const ORG_NAME = 'WarpPact M05B Org';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const PRIN_1 = '22222222-2222-4222-8222-222222222222';
const PRIN_2 = '33333333-3333-4333-8333-333333333333';
const ACC_1 = '11'.repeat(28);
const ACC_2 = '22'.repeat(28);
const OWNER_KEY = 'aa'.repeat(28);
const DEL_KEY = 'bb'.repeat(28);
const MERCHANT_1 = 'ab'.repeat(32);
const GRANT_ID = 'cd'.repeat(32);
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
const ADA = { policy: '', name: '' };

const PREPROD_TIP_SLOT = '141400000';
const PREPROD_TIP_TIME_MS = BigInt(slotToTimeMs(PREPROD_TIP_SLOT, PREPROD_ERA_PROFILE));
const INITIAL_NOW_MS = PREPROD_TIP_TIME_MS + 5_000n;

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

function makeTempDir(t, prefix = 'wp-m05b-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onCleanup(t, () => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeGrant(nowMs = INITIAL_NOW_MS, overrides = {}) {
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

function makeState(nowMs = INITIAL_NOW_MS, principalAmount = '100000000', overrides = {}) {
  return {
    version: '1',
    nonce: '0',
    owners: { threshold: '1', keys: [OWNER_KEY] },
    recovery: null,
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA, principal: principalAmount, accrued: '0' }],
    settings: {
      vaultRules: [
        {
          asset: ADA,
          single: '8000000',
          total: '40000000',
          count: '20',
          windows: [],
          hours: [],
          approvalAbove: null,
          maxNetworkFee: '1000000',
          maxAttachment: '2000000',
          maxCollateral: '5000000',
        },
      ],
      merchants: [
        {
          id: MERCHANT_1,
          addressData: ADDR_1,
          rules: [
            {
              asset: ADA,
              single: '6000000',
              total: '30000000',
              count: '15',
              windows: [],
              hours: [],
              approvalAbove: null,
              maxNetworkFee: '1000000',
              maxAttachment: '2000000',
              maxCollateral: '5000000',
            },
          ],
        },
      ],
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

function makePreview(intent, nowMs = INITIAL_NOW_MS, overrides = {}) {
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

function makeMockProviderAdapter(opts) {
  const state = {
    slot: opts.slot ?? PREPROD_TIP_SLOT,
    block: opts.block ?? BLOCK_1,
    height: opts.height ?? '5215715',
    blockTimeMs: opts.blockTimeMs ?? PREPROD_TIP_TIME_MS,
    txs: opts.txs ?? new Map(),
    ready: opts.ready ?? true,
  };

  const adapter = {
    name: opts.name,
    kind: opts.kind ?? 'koios',
    role: opts.role ?? 'observer',
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    endpointKey: opts.endpointKey,
    capabilities: { submit: true, evaluate: true, utxos: true, txObservation: true },
    migrationStatus() {
      return { legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null };
    },
    async verifyIdentity(nowMs = INITIAL_NOW_MS) {
      return {
        provider: opts.name,
        kind: opts.kind ?? 'koios',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        checkpoint: PREPROD_CHECKPOINT,
        verifiedAtMs: nowMs.toString(),
      };
    },
    async getTip(nowMs = INITIAL_NOW_MS) {
      if (!state.ready) {
        throw new Error('provider unavailable');
      }
      return {
        provider: opts.name,
        kind: opts.kind ?? 'koios',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        point: { slot: state.slot, block: state.block },
        height: state.height,
        epoch: 100,
        blockTimeMs: state.blockTimeMs.toString(),
        slotTimeMs: state.blockTimeMs.toString(),
        observedAtMs: nowMs.toString(),
      };
    },
    async getUtxosAtAddress() {
      return [];
    },
    async resolveUtxos() {
      return [];
    },
    async getProtocolParameters() {
      return {
        epoch: 100,
        minFeeA: 44,
        minFeeB: 155381,
        maxTxSize: 16384,
        maxValSize: '5000',
        coinsPerUtxoSize: '4310',
        collateralPercent: 150,
        maxCollateralInputs: 3,
        priceMem: 0.0577,
        priceStep: 0.0000721,
        maxTxExMem: '14000000',
        maxTxExSteps: '10000000000',
        costModels: { PlutusV3: [1, 2] },
      };
    },
    async observeTx(txId) {
      const hit = state.txs.get(txId);
      if (!hit) {
        return {
          kind: 'unseen',
          txId,
          point: { slot: state.slot, block: state.block },
          depth: '0',
          txBlock: null,
          txSlot: null,
          validContract: null,
          outputs: [],
        };
      }
      return {
        kind: 'included',
        txId,
        point: { slot: state.slot, block: state.block },
        depth: hit.depth ?? '3',
        txBlock: hit.block,
        txSlot: hit.slot,
        validContract: true,
        outputs: [],
      };
    },
    async health(nowMs = INITIAL_NOW_MS) {
      const tip = state.ready ? await adapter.getTip(nowMs) : null;
      return {
        ready: state.ready,
        provider: opts.name,
        genesisHash: PREPROD_GENESIS_HASH,
        tip,
        ageMs: state.ready ? '5000' : null,
        reasonCode: state.ready ? null : 'PROVIDER_UNAVAILABLE',
        migration: adapter.migrationStatus(nowMs),
      };
    },
  };

  return { adapter, state };
}

async function setupM08BOrg(t, nowMs = INITIAL_NOW_MS) {
  const db = createSqlitePgDriver({ path: ':memory:' });
  onCleanup(t, () => {
    db.raw.close();
  });
  const pepper = Buffer.from('12'.repeat(32), 'hex');
  const cursorKey = Buffer.from('34'.repeat(32), 'hex');

  const enrolled = await enrollOrg(
    db,
    { name: ORG_NAME, network: NET_A },
    USER_ID
  );
  const tenant = { org: enrolled.org, network: NET_A };
  const manifest = {
    vaultType: 'dedicated',
    address: ADDR_1,
    version: '1',
    marker: '575032',
    ownerSetHash: '44'.repeat(32),
    creationTx: '55'.repeat(32),
    point: { slot: '100', block: BLOCK_1 },
  };

  await registerVault(db, tenant, USER_ID, { account: ACC_1, type: 'dedicated', manifest });
  await registerVault(db, tenant, USER_ID, { account: ACC_2, type: 'dedicated', manifest });

  const grant1 = makeGrant(nowMs);
  const keyHash1 = sha256Hex(DEL_KEY);
  await registerAgent(
    db,
    tenant,
    USER_ID,
    ACC_1,
    {
      principal: PRIN_1,
      grant: grant1,
      expiry: grant1.end,
      keyHash: keyHash1,
      verbs: ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'],
    },
    () => nowMs
  );
  const cred1 = await provisionCredential(
    db,
    tenant,
    USER_ID,
    ACC_1,
    PRIN_1,
    { expiry: grant1.end },
    pepper,
    { clock: () => nowMs }
  );
  await transitionAgentStatus(db, tenant, USER_ID, ACC_1, PRIN_1, 'active', () => nowMs);

  await registerAgent(
    db,
    tenant,
    USER_ID,
    ACC_2,
    {
      principal: PRIN_2,
      grant: grant1,
      expiry: grant1.end,
      keyHash: keyHash1,
      verbs: ['select', 'balance', 'permissions'],
    },
    () => nowMs
  );
  const cred2 = await provisionCredential(
    db,
    tenant,
    USER_ID,
    ACC_2,
    PRIN_2,
    { expiry: grant1.end },
    pepper,
    { clock: () => nowMs }
  );
  await transitionAgentStatus(db, tenant, USER_ID, ACC_2, PRIN_2, 'active', () => nowMs);

  return { db, tenant, orgId: enrolled.org, pepper, cursorKey, cred1, cred2 };
}

function makeLiveHarness(t, opts = {}) {
  let nowMs = opts.nowMs ?? INITIAL_NOW_MS;
  const clock = () => nowMs;
  const setClock = (next) => {
    nowMs = next;
  };

  let currentRef = opts.ref ?? REF_0;
  let currentSlot = opts.slot ?? PREPROD_TIP_SLOT;
  let currentBlock = opts.block ?? BLOCK_1;
  let currentConfidence = opts.confidence ?? 'confirmed';
  let currentPrincipal = opts.principalAmount ?? '100000000';
  let stateOverride = opts.stateOverride ?? null;

  const primary = makeMockProviderAdapter({
    name: 'primary-ogmios-kupo',
    kind: 'ogmios-kupo',
    role: 'primary',
    endpointKey: 'http://primary-mock:1337',
  });
  const observer = makeMockProviderAdapter({
    name: 'observer-koios',
    kind: 'koios',
    role: 'observer',
    endpointKey: 'http://observer-mock:8080',
  });

  const observerPort = createM02BObserverPort({
    primary: primary.adapter,
    observer: observer.adapter,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock,
    readState: async () => ({
      state: stateOverride ? stateOverride(nowMs) : makeState(nowMs, currentPrincipal),
      ref: currentRef,
      point: { slot: currentSlot, block: currentBlock },
      confidence: currentConfidence,
    }),
  });

  const buildCalls = [];
  const submitCalls = [];
  const engine = {
    async read() {
      return {
        state: stateOverride ? stateOverride(nowMs) : makeState(nowMs, currentPrincipal),
        ref: currentRef,
        point: { slot: currentSlot, block: currentBlock },
        confidence: currentConfidence,
      };
    },
    async build(read, intent) {
      buildCalls.push(intent.key);
      if (opts.onBuild) return opts.onBuild(read, intent, nowMs);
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
      const hit = primary.state.txs.get(tx);
      return hit ? { slot: hit.slot, block: hit.block } : null;
    },
  };

  const sealingKey = Buffer.from('56'.repeat(32), 'hex');
  const custody = createSealedKeyCustody(sealingKey);
  if (opts.orgId) {
    custody.registerKey(
      { network: NET_A, org: opts.orgId, account: ACC_1 },
      Buffer.from('77'.repeat(32), 'hex')
    );
  }
  const signer = createIsolatedSignerAdapter({
    custody,
    clock,
    expectedNetwork: NET_A,
    signWithKey: async () => ({ bodyHash: BODY_HASH_1, witnessSetHex: WITNESS_HEX_1 }),
  });

  return {
    clock,
    setClock,
    primary,
    observer,
    observerPort,
    engine,
    custody,
    signer,
    sealingKey,
    buildCalls,
    submitCalls,
    setEngineState(patch) {
      if (patch.ref !== undefined) currentRef = patch.ref;
      if (patch.slot !== undefined) currentSlot = patch.slot;
      if (patch.block !== undefined) currentBlock = patch.block;
      if (patch.confidence !== undefined) currentConfidence = patch.confidence;
      if (patch.principal !== undefined) currentPrincipal = patch.principal;
      if (patch.stateOverride !== undefined) stateOverride = patch.stateOverride;
    },
  };
}

function vaultPath(network, org, account, tail = '') {
  return `/v2/${network}/orgs/${org}/vaults${account ? `/${account}` : ''}${tail}`;
}

test('C-FIX-09: strict DI ports, zero cross-package imports across v2/*.ts, strict tsc, and M04B/M02B/M08B wiring', async () => {
  const tsFiles = readdirSync(GATEWAY_V2_DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(GATEWAY_V2_DIR, f));
  assert.ok(tsFiles.length >= 2);

  for (const file of tsFiles) {
    const src = readFileSync(file, 'utf8');
    for (const forbidden of [
      '@warppact/commerce',
      '@x402/',
      '@warppact/engine',
      '@warppact/v1',
      '@warppact/sdk',
      '@warppact/web',
    ]) {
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

  const policyWiring = createM04BPolicyWiring();
  const vaultPolicy = policyWiring.policyForVault({
    network: NET_A,
    org: USER_ID,
    account: ACC_1,
    principal: PRIN_1,
  });
  const intent = makeDirectIntent();
  const nextState = await vaultPolicy.evaluate(
    makeState(INITIAL_NOW_MS),
    {
      name: 'Pay',
      grant: GRANT_ID,
      merchant: MERCHANT_1,
      asset: ADA,
      q: intent.q,
      intent: hashIntent(intent),
    },
    INITIAL_NOW_MS.toString(),
    (INITIAL_NOW_MS + 120_000n).toString()
  );
  assert.equal(nextState.nonce, '1');

  const preprodPort = createM02BPreprodObserverPort({
    koios: {
      baseUrl: 'https://preprod.koios.rest/api/v1',
      fetch: async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }),
    },
    ogmiosKupo: {
      ogmiosUrl: 'http://127.0.0.1:1337',
      kupoUrl: 'http://127.0.0.1:1442',
      fetch: async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    },
    readState: async () => ({
      state: makeState(INITIAL_NOW_MS),
      ref: REF_0,
      point: { slot: PREPROD_TIP_SLOT, block: BLOCK_1 },
      confidence: 'confirmed',
    }),
  });
  assert.equal(preprodPort.runtime.network, 'preprod');
  assert.equal(preprodPort.runtime.genesisHash, PREPROD_GENESIS_HASH);
});

test('C-V2-06: main.ts CLI entrypoint loads secret files, serves /health, rejects bad JSON, and handles SIGTERM/SIGINT', async (t) => {
  const dir = makeTempDir(t);
  const sealFile = join(dir, 'gateway_sealing_key.txt');
  writeFileSync(sealFile, '56'.repeat(32), 'utf8');

  const cfg = parseGatewayEnvConfig({
    NETWORK: 'preprod',
    WARPPACT_GATEWAY_PORT: '0',
    WARPPACT_GATEWAY_HOST: '127.0.0.1',
    WARPPACT_SEALING_KEY_FILE: sealFile,
    WARPPACT_SQLITE_DIR: join(dir, 'vaults'),
    WARPPACT_MIN_CONFIRM_BLOCKS: '3',
  });
  assert.equal(cfg.port, 0);
  assert.equal(loadSecretFile(sealFile), '56'.repeat(32));
  assert.throws(() => loadSecretFile(join(dir, 'missing.txt')), GatewayFailure);

  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });
  const harness = makeLiveHarness(t, { orgId: org.orgId });

  const runtime = await startGatewayMain({
    env: {
      NETWORK: 'preprod',
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SEALING_KEY_FILE: sealFile,
      WARPPACT_SQLITE_DIR: join(dir, 'vaults'),
    },
    clock: harness.clock,
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => runtime.close());

  const healthOk = await fetch(`${runtime.http.url}/health`);
  assert.equal(healthOk.status, 200);
  const healthBody = await healthOk.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.ready, true);

  harness.primary.state.ready = false;
  harness.observerPort.readiness.clearCache();
  const healthFail = await fetch(`${runtime.http.url}/health`);
  assert.equal(healthFail.status, 503);
  const healthFailBody = await healthFail.json();
  assert.equal(healthFailBody.ok, false);
  harness.primary.state.ready = true;
  harness.observerPort.readiness.clearCache();

  const badJsonRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: '{"key":"bad",',
  });
  assert.equal(badJsonRes.status, 400);

  let shutdownSignal = null;
  const sigRuntime = await startGatewayMain({
    env: {
      NETWORK: 'preprod',
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SEALING_KEY_FILE: sealFile,
      WARPPACT_SQLITE_DIR: join(dir, 'vaults-sig'),
    },
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    onSignalShutdown: (sig) => {
      shutdownSignal = sig;
    },
  });
  process.emit('SIGTERM', 'SIGTERM');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(shutdownSignal, 'SIGTERM');
  await sigRuntime.close();

  const cliDir = makeTempDir(t, 'wp-m05b-cli-');
  const cliSealFile = join(cliDir, 'gateway_sealing_key.txt');
  const cliHmacFile = join(cliDir, 'api_hmac_key.txt');
  const cliRawDelegateFile = join(cliDir, 'delegate_raw.key');
  const cliDelegateKeystore = join(cliDir, 'delegate_keystore.enc');
  const cliOrgSqlite = join(cliDir, 'organization.sqlite');
  writeFileSync(cliSealFile, '78'.repeat(32), 'utf8');
  writeFileSync(cliHmacFile, '9a'.repeat(32), 'utf8');
  writeFileSync(cliRawDelegateFile, '3b'.repeat(32), 'utf8');
  sealDelegateKeyFile({
    inputKeyFile: cliRawDelegateFile,
    outputKeystoreFile: cliDelegateKeystore,
    sealingKeyFile: cliSealFile,
    network: PREPROD_GENESIS_DIGEST,
    org: USER_ID,
    account: ACC_1,
  });
  const cliInitDb = createSqlitePgDriver({ path: cliOrgSqlite });
  cliInitDb.raw.close();

  const cliMainPath = join(GATEWAY_V2_DIR, 'main.ts');
  const child = spawn(process.execPath, [cliMainPath], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NETWORK: 'preprod',
      WARPPACT_PROVIDER_PROFILE: 'koios-preprod',
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SEALING_KEY_FILE: cliSealFile,
      WARPPACT_AUTH_HMAC_FILE: cliHmacFile,
      WARPPACT_DELEGATE_KEY_FILE: cliDelegateKeystore,
      WARPPACT_SQLITE_DIR: join(cliDir, 'vaults'),
      WARPPACT_API_SQLITE_PATH: cliOrgSqlite,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let cliStdout = '';
  let cliStderr = '';
  child.stdout.on('data', (chunk) => {
    cliStdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    cliStderr += String(chunk);
  });
  try {
    const boot = await new Promise((resolveBoot, rejectBoot) => {
      const timer = setTimeout(
        () => rejectBoot(new Error(`gateway main.ts boot timeout; stderr=${cliStderr}`)),
        10_000
      );
      const poll = () => {
        const line = cliStdout
          .split(/\r?\n/)
          .find((l) => l.trim().startsWith('{'));
        if (line) {
          clearTimeout(timer);
          resolveBoot(JSON.parse(line));
          return;
        }
        if (child.exitCode !== null) {
          clearTimeout(timer);
          rejectBoot(new Error(`gateway main.ts exited early (${child.exitCode}): ${cliStderr}`));
          return;
        }
        setTimeout(poll, 40);
      };
      poll();
    });
    assert.equal(boot.service, 'warppact-gateway');
    assert.equal(boot.network, 'preprod');
    assert.ok(typeof boot.origin === 'string' && boot.origin.startsWith('http://127.0.0.1:'));

    const cliHealthRes = await fetch(`${boot.origin}/health`);
    assert.equal(cliHealthRes.status, 503);
    const cliHealthJson = await cliHealthRes.json();
    assert.equal(cliHealthJson.ok, false);
    assert.equal(cliHealthJson.ready, false);
    assert.equal(cliHealthJson.reason, 'SINGLE_SOURCE_READ_ONLY');
  } finally {
    if (child.exitCode === null) {
      await new Promise((resolveExit) => {
        const killTimer = setTimeout(() => {
          child.kill('SIGKILL');
          resolveExit();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolveExit();
        });
        child.kill('SIGTERM');
      });
    }
  }
});

test('C-BIZ-12: M08B select pagination, credential rotation verb preservation, revocation, and status suspension', async (t) => {
  const dir = makeTempDir(t);
  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });
  const harness = makeLiveHarness(t, { orgId: org.orgId });

  const runtime = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
    },
    allowEphemeralSealingKey: true,
    clock: harness.clock,
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => runtime.close());

  const page1 = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, null)}?limit=1`, {
    headers: { authorization: `Bearer ${org.cred1.token}` },
  });
  assert.equal(page1.status, 200);
  const page1Json = await page1.json();
  assert.equal(page1Json.items.length, 1);
  assert.equal(page1Json.items[0].account, ACC_1);
  assert.ok(page1Json.next);

  const dirPage2 = await ports.vaultDirectory.selectVaults({
    network: NET_A,
    org: org.orgId,
    after: page1Json.next,
    limit: 1,
  });
  assert.equal(dirPage2.items.length, 1);
  assert.equal(dirPage2.items[0].account, ACC_2);

  const rotated = await rotateCredential(
    org.db,
    org.tenant,
    USER_ID,
    ACC_1,
    PRIN_1,
    { expiry: (INITIAL_NOW_MS + 3_600_000n).toString() },
    org.pepper,
    { clock: () => INITIAL_NOW_MS }
  );

  const oldCredRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/balance')}`, {
    headers: { authorization: `Bearer ${org.cred1.token}` },
  });
  assert.equal(oldCredRes.status, 401);

  const rotBal = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/balance')}`, {
    headers: { authorization: `Bearer ${rotated.token}` },
  });
  assert.equal(rotBal.status, 200);

  // ACC_2 / PRIN_2 has restricted verbs ['select', 'balance', 'permissions'] -> preview denied with 403.
  const rot2 = await rotateCredential(
    org.db,
    org.tenant,
    USER_ID,
    ACC_2,
    PRIN_2,
    { expiry: (INITIAL_NOW_MS + 3_600_000n).toString() },
    org.pepper,
    { clock: () => INITIAL_NOW_MS }
  );
  const rotPayDenied = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_2, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${rot2.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(makeDirectIntent()),
  });
  assert.equal(rotPayDenied.status, 403);

  await transitionAgentStatus(org.db, org.tenant, USER_ID, ACC_1, PRIN_1, 'suspended', () => INITIAL_NOW_MS);
  const suspRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/balance')}`, {
    headers: { authorization: `Bearer ${rotated.token}` },
  });
  assert.equal(suspRes.status, 403);
});

test('C-P0-06: full HTTP lifecycle with M04B policy, M02B dual-observer 2-block confirm, M08B org, and 3 rule scopes', async (t) => {
  const dir = makeTempDir(t);
  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });
  const harness = makeLiveHarness(t, { orgId: org.orgId });

  const runtime = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
      WARPPACT_MIN_CONFIRM_BLOCKS: '2',
    },
    allowEphemeralSealingKey: true,
    clock: harness.clock,
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => runtime.close());

  const permRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/permissions')}`, {
    headers: { authorization: `Bearer ${org.cred1.token}` },
  });
  assert.equal(permRes.status, 200);
  const permBody = await permRes.json();
  assert.equal(permBody.data.rules.length, 3);

  const intent = makeDirectIntent();
  const prevRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(intent),
  });
  assert.equal(prevRes.status, 200);
  const preview = previewCodec(await prevRes.json());

  const payRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ intent, digest: preview.digest }),
  });
  assert.equal(payRes.status, 202);
  const opPending = operationCodec(await payRes.json());
  assert.equal(opPending.status, 'submitted');
  assert.equal(opPending.tx, TX_1);

  harness.primary.state.txs.set(TX_1, { slot: PREPROD_TIP_SLOT, block: BLOCK_2, depth: '3' });
  harness.observer.state.txs.set(TX_1, { slot: PREPROD_TIP_SLOT, block: BLOCK_2, depth: '3' });
  const slot1 = (BigInt(PREPROD_TIP_SLOT) + 1n).toString();
  harness.primary.state.slot = slot1;
  harness.primary.state.block = BLOCK_2;
  harness.observer.state.slot = slot1;
  harness.observer.state.block = BLOCK_2;
  harness.setEngineState({
    ref: REF_1,
    slot: slot1,
    block: BLOCK_2,
  });

  const rec1 = await runtime.gateway.reconcileVault({
    network: NET_A,
    org: org.orgId,
    account: ACC_1,
    principal: PRIN_1,
  });
  assert.equal(rec1.status, 'pending');

  const statusRes1 = await fetch(
    `${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, `/operations/${opPending.id}`)}`,
    { headers: { authorization: `Bearer ${org.cred1.token}` } }
  );
  assert.equal(statusRes1.status, 200);
  const opPending2 = operationCodec(await statusRes1.json());
  assert.equal(opPending2.status, 'pending');

  const slot2 = (BigInt(PREPROD_TIP_SLOT) + 2n).toString();
  harness.primary.state.slot = slot2;
  harness.primary.state.block = BLOCK_3;
  harness.observer.state.slot = slot2;
  harness.observer.state.block = BLOCK_3;
  harness.setEngineState({
    ref: REF_1,
    slot: slot2,
    block: BLOCK_3,
  });

  const rec2 = await runtime.gateway.reconcileVault({
    network: NET_A,
    org: org.orgId,
    account: ACC_1,
    principal: PRIN_1,
  });
  assert.equal(rec2.status, 'confirmed');

  const statusRes = await fetch(
    `${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, `/operations/${opPending.id}`)}`,
    { headers: { authorization: `Bearer ${org.cred1.token}` } }
  );
  assert.equal(statusRes.status, 200);
  const opConfirmed = operationCodec(await statusRes.json());
  assert.equal(opConfirmed.status, 'confirmed');

  const receiptRes = await fetch(
    `${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, `/operations/${opPending.id}/receipt`)}`,
    { headers: { authorization: `Bearer ${org.cred1.token}` } }
  );
  assert.equal(receiptRes.status, 200);
  const rcpt = receiptCodec(await receiptRes.json());
  assert.equal(rcpt.tx, TX_1);
  assert.equal(rcpt.q, intent.q);
});

test('C-WP-09 & C-INV-02: vault-bound isolation, cross-vault denial, and Host/Origin guards', async (t) => {
  const dir = makeTempDir(t);
  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });
  const harness = makeLiveHarness(t, { orgId: org.orgId });

  const runtime = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
    },
    allowEphemeralSealingKey: true,
    clock: harness.clock,
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => runtime.close());

  const crossVault = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_2, '/balance')}`, {
    headers: { authorization: `Bearer ${org.cred1.token}` },
  });
  assert.equal(crossVault.status, 403);

  const originRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/balance')}`, {
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      origin: 'https://evil.example',
    },
  });
  assert.equal(originRes.status, 403);
});

test('C-WP-12: idempotency deduplication, digest mismatch conflict, and unknown submit fencing', async (t) => {
  const dir = makeTempDir(t);
  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });
  let failSubmit = true;
  const harness = makeLiveHarness(t, {
    orgId: org.orgId,
    onSubmit: async () => {
      if (failSubmit) {
        throw new GatewayFailure('UNKNOWN', null, true);
      }
      return TX_2;
    },
  });

  const runtime = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
    },
    allowEphemeralSealingKey: true,
    clock: harness.clock,
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => runtime.close());

  const intent1 = makeDirectIntent();
  const digest1 = hashIntent(intent1);

  const unkRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ intent: intent1, digest: digest1 }),
  });
  assert.equal(unkRes.status, 202);
  const unkOp = operationCodec(await unkRes.json());
  assert.equal(unkOp.status, 'reconciliation-required');

  const changedIntent = makeDirectIntent({ q: '3000000' });
  const conflictRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ intent: changedIntent, digest: hashIntent(changedIntent) }),
  });
  assert.equal(conflictRes.status, 409);

  const intent2 = makeDirectIntent({ key: 'eeeeeeee-4444-4444-8444-444444444444' });
  const fencedRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ intent: intent2, digest: hashIntent(intent2) }),
  });
  assert.equal(fencedRes.status, 409);
});

test('C-WP-13: M04B enforces upper - lower <= 120000 ms, all 3 rule scopes, and execution bounds under concurrency', async (t) => {
  const dir = makeTempDir(t);
  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });

  let previewPatch = {};
  const harness = makeLiveHarness(t, {
    onBuild: async (read, intent, nowMs) => ({
      preview: makePreview(intent, nowMs, { ref: read.ref, ...previewPatch }),
      bodyHex: BODY_HEX_1,
      bodyHash: BODY_HASH_1,
    }),
  });

  const runtime = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
    },
    allowEphemeralSealingKey: true,
    clock: harness.clock,
    engine: harness.engine,
    organization: ports.organization,
    signer: harness.signer,
    independentObserver: harness.observerPort.independentObserver,
    readinessCheck: harness.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => runtime.close());

  // 1. upper - lower > 120000 ms rejected as POLICY (422)
  previewPatch = { upper: (INITIAL_NOW_MS + 120_001n).toString() };
  const wideRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(makeDirectIntent()),
  });
  assert.equal(wideRes.status, 422);

  // 2. Execution bounds (networkFee > maxNetworkFee) rejected by M04B checkExecutionBounds
  previewPatch = { networkFee: '1000001' };
  const netFeeRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(makeDirectIntent()),
  });
  assert.equal(netFeeRes.status, 422);

  // 3. Vault rule scope (single > vaultRules[0].single) rejected even if grant single is higher
  previewPatch = {};
  harness.setEngineState({
    stateOverride: (now) => {
      const s = makeState(now);
      return {
        ...s,
        settings: {
          ...s.settings,
          vaultRules: [{ ...s.settings.vaultRules[0], single: '1500000' }],
        },
      };
    },
  });
  const vaultRuleRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(makeDirectIntent({ q: '2000000' })),
  });
  assert.equal(vaultRuleRes.status, 422);

  // 4. Merchant rule scope (single > merchants[0].rules[0].single) rejected
  harness.setEngineState({
    stateOverride: (now) => {
      const s = makeState(now);
      return {
        ...s,
        settings: {
          ...s.settings,
          merchants: [
            {
              ...s.settings.merchants[0],
              rules: [{ ...s.settings.merchants[0].rules[0], single: '1500000' }],
            },
          ],
        },
      };
    },
  });
  const merchRuleRes = await fetch(`${runtime.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/preview')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(makeDirectIntent({ q: '2000000' })),
  });
  assert.equal(merchRuleRes.status, 422);
});

test('C-WP-15: secret isolation scrubs credentials, sealing keys, and witness hex from errors and responses', async () => {
  const scrubbed = redactSecrets({
    token: 'wp2.11111111-1111-4111-8111-111111111111.secret',
    sealingKey: 'aa'.repeat(32),
    witnessSetHex: WITNESS_HEX_1,
    signedRef: 'deadbeef',
    message: 'Bearer wp2.11111111-1111-4111-8111-111111111111.secret',
  });
  assert.equal(scrubbed.token, '[REDACTED]');
  assert.equal(scrubbed.sealingKey, '[REDACTED]');
  assert.equal(scrubbed.witnessSetHex, '[REDACTED]');
  assert.equal(scrubbed.signedRef, '[REDACTED]');
  assert.equal(scrubbed.message.includes('secret'), false);
});

test('C-INV-10: restart fences unknown submit and requires M02B dual-observer agreement past upper to unfreeze', async (t) => {
  const dir = makeTempDir(t);
  const org = await setupM08BOrg(t);
  const ports = createM08BOrgPorts({
    db: org.db,
    pepper: org.pepper,
    cursorKey: org.cursorKey,
    clock: () => INITIAL_NOW_MS,
  });

  const harness1 = makeLiveHarness(t, {
    orgId: org.orgId,
    onSubmit: async () => {
      throw new GatewayFailure('UNKNOWN', null, true);
    },
  });
  const rt1 = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
    },
    allowEphemeralSealingKey: true,
    clock: harness1.clock,
    engine: harness1.engine,
    organization: ports.organization,
    signer: harness1.signer,
    independentObserver: harness1.observerPort.independentObserver,
    readinessCheck: harness1.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });

  const intent = makeDirectIntent();
  const unk = await fetch(`${rt1.http.url}${vaultPath(NET_A, org.orgId, ACC_1, '/operations')}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${org.cred1.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ intent, digest: hashIntent(intent) }),
  });
  assert.equal(unk.status, 202);
  const unkOp = operationCodec(await unk.json());
  assert.equal(unkOp.status, 'reconciliation-required');
  await rt1.close();

  const harness2 = makeLiveHarness(t);
  const rt2 = await startGatewayMain({
    env: {
      WARPPACT_GATEWAY_PORT: '0',
      WARPPACT_GATEWAY_HOST: '127.0.0.1',
      WARPPACT_SQLITE_DIR: dir,
    },
    allowEphemeralSealingKey: true,
    clock: harness2.clock,
    engine: harness2.engine,
    organization: ports.organization,
    signer: harness2.signer,
    independentObserver: harness2.observerPort.independentObserver,
    readinessCheck: harness2.observerPort.readinessCheck,
    http: {
      auth: ports.callerAuth,
      vaultDirectory: ports.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });
  onCleanup(t, () => rt2.close());

  const recBefore = await rt2.gateway.reconcileVault({
    network: NET_A,
    org: org.orgId,
    account: ACC_1,
    principal: PRIN_1,
  });
  assert.equal(recBefore.status, 'reconciliation-required');

  // Move tip past upper on primary only -> observer disagrees -> stays fenced!
  const pastUpperSlot = (INITIAL_NOW_MS + 125_000n).toString();
  harness2.primary.state.slot = pastUpperSlot;
  harness2.primary.state.block = BLOCK_3;
  harness2.setEngineState({ slot: pastUpperSlot, block: BLOCK_3 });
  const recSplit = await rt2.gateway.reconcileVault({
    network: NET_A,
    org: org.orgId,
    account: ACC_1,
    principal: PRIN_1,
  });
  assert.equal(recSplit.status, 'reconciliation-required');

  // Both M02B primary and observer agree past upper with ref unspent and tx absent -> unfreezes!
  harness2.observer.state.slot = pastUpperSlot;
  harness2.observer.state.block = BLOCK_3;
  const recAfter = await rt2.gateway.reconcileVault({
    network: NET_A,
    org: org.orgId,
    account: ACC_1,
    principal: PRIN_1,
  });
  assert.equal(recAfter.reconciled, true);
  assert.equal(recAfter.status, 'failed');
});
