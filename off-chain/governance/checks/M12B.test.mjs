import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { blake2b } from 'blakejs';
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import * as v2 from '@warppact/contracts-v2';

import {
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  createDualObserverProvider,
  slotToTimeMs,
} from '../../engine/src/v2/provider/index.ts';
import {
  buildVaultReferenceScriptUtxo,
  createAssetRegistry,
  createEd25519DigestSigner,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
  enterpriseKeyAddress,
} from '../../engine/src/v2/settlement/index.ts';
import {
  addMember,
  advanceCanonicalBlock,
  createSqlitePgDriver,
  enrollOrg,
  issueHumanToken,
  recordJournalLegs,
  recordPolicySnapshot,
  registerVault,
} from '../../org/src/base/index.ts';
import {
  createLiveTreasuryExecutionDeps,
  createTreasuryGatewayWiring,
  createTreasuryHttpServer,
  createTreasuryService,
} from '../../org/src/treasury/index.ts';
import {
  DEFAULT_RECOVERY_DELAY_MS,
  GovernanceError,
  buildIndependentOwnerExitPlan,
  buildRecoveryCancelPlan,
  buildRecoveryFinishPlan,
  buildRecoveryStartPlan,
  createLiveM09GovernanceBridge,
  evaluateRecoveryTimelock,
  generateOwnerKeyPair,
  signProposalDigest,
} from '../index.ts';

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../..');
const DB_DIR = resolve(ROOT, 'off-chain/org/db');
const ON_CHAIN_DIR = resolve(ROOT, 'on-chain');
const PLUTUS_JSON_PATH = resolve(ON_CHAIN_DIR, 'plutus.json');

if (!existsSync(PLUTUS_JSON_PATH)) {
  execFileSync('aiken', ['build'], { cwd: ON_CHAIN_DIR, timeout: 60_000 });
}

const ADA = { policy: '', name: '' };
const TEST_TIP_SLOT = '141400000';
const TEST_TIP_TIME_MS = BigInt(slotToTimeMs(TEST_TIP_SLOT, PREPROD_ERA_PROFILE));
const TEST_NOW_MS = TEST_TIP_TIME_MS + 5_000n;
const BLK_0 = '00'.repeat(32);
const BLK_A = '12'.repeat(32);
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);
const LOCK_DATUM_HASH = 'dd'.repeat(32);
const TX_FUND = '40'.repeat(32);
const TX_EXEC_1 = '41'.repeat(32);
const TX_EXEC_2 = '42'.repeat(32);

const PEPPER = Buffer.from('51'.repeat(32), 'hex');
const CURSOR_KEY = Buffer.from('62'.repeat(32), 'hex');
const SESSION_KEY = Buffer.from('73'.repeat(32), 'hex');

function makeEphemeralKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const signer = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex');
  const addr = enterpriseKeyAddress(keyHash, 0);
  return { signer, keyHash, address: addr.bech32, addressHex: addr.hex };
}

function makeConwayProtocolParams() {
  return {
    epoch: 327,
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
    costModels: {
      PlutusV1: [...DEFAULT_V1_COST_MODEL_LIST],
      PlutusV2: [...DEFAULT_V2_COST_MODEL_LIST],
      PlutusV3: [...DEFAULT_V3_COST_MODEL_LIST],
    },
  };
}

function makeStatefulLedgerProvider(name, role, endpointKey, clockFn) {
  const utxosByRef = new Map();
  let tipSlot = TEST_TIP_SLOT;
  let tipBlock = BLK_A;
  let tipTimeMs = TEST_TIP_TIME_MS.toString();

  return {
    name,
    kind: 'blockfrost',
    role,
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    endpointKey,
    capabilities: {
      submit: true,
      evaluate: false,
      utxos: true,
      txObservation: true,
    },
    setUtxo(u) {
      utxosByRef.set(u.ref, u);
    },
    removeRef(ref) {
      utxosByRef.delete(ref);
    },
    async migrationStatus() {
      return { legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null };
    },
    async verifyIdentity() {
      return {
        provider: name,
        kind: 'blockfrost',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        checkpoint: null,
        verifiedAtMs: clockFn().toString(),
      };
    },
    async getTip() {
      return {
        provider: name,
        kind: 'blockfrost',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        point: { slot: tipSlot, block: tipBlock },
        height: '5216000',
        epoch: 327,
        blockTimeMs: tipTimeMs,
        slotTimeMs: tipTimeMs,
        observedAtMs: clockFn().toString(),
      };
    },
    async getProtocolParameters() {
      return makeConwayProtocolParams();
    },
    async getUtxosAtAddress(address, asset) {
      return [...utxosByRef.values()].filter((u) => {
        if (u.address !== address) return false;
        if (!asset) return true;
        return u.assets[asset] !== undefined;
      });
    },
    async resolveUtxos(refs) {
      const out = [];
      for (const r of refs) {
        const found = utxosByRef.get(r);
        if (found) out.push(found);
      }
      return out;
    },
    async getUtxoByRef(ref) {
      return utxosByRef.get(ref) ?? null;
    },
    async evaluateTx() {
      return [];
    },
    async submitTx(signedTxHex) {
      const tx = cst.Transaction.fromCbor(signedTxHex);
      return tx.getId().toString();
    },
    async observeTx(txId) {
      return {
        kind: 'included',
        txId,
        point: { slot: tipSlot, block: tipBlock },
        depth: '5',
        txBlock: tipBlock,
        txSlot: tipSlot,
        validContract: true,
        outputs: [],
      };
    },
    async probeReadiness() {
      return {
        ok: true,
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        point: { slot: tipSlot, block: tipBlock },
        observedAtMs: clockFn().toString(),
        tipTimeMs,
        lagMs: '0',
      };
    },
  };
}

function buildMultisigState(owners, recoveryOwners, delegateKeyHash, feeDestHex, overrides = {}) {
  const rule = {
    asset: ADA,
    single: '10000000',
    total: '50000000',
    count: '20',
    windows: [],
    hours: [],
    approvalAbove: '5000000',
    maxNetworkFee: '2000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  };
  return v2.state({
    version: '0',
    nonce: '0',
    owners,
    recovery: {
      owners: recoveryOwners,
      delayMs: String(DEFAULT_RECOVERY_DELAY_MS),
    },
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA, principal: '100000000', accrued: '0' }],
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: feeDestHex, rules: [rule] }],
      deniedAddresses: [],
      fee: { bps: '25', destination: feeDestHex, thresholdByAsset: [] },
      approvalOwners: owners,
    },
    grants: [
      {
        id: GRANT_ID,
        key: delegateKeyHash,
        sessionKey: null,
        start: '1000',
        end: String(TEST_NOW_MS + 86_400_000n),
        active: true,
        rules: [rule],
      },
    ],
    counters: [],
    pending: null,
    ...overrides,
  });
}

async function createLiveGovernanceFixture(t) {
  let now = TEST_NOW_MS;
  const clock = () => now;
  const setClock = (next) => {
    now = next;
  };

  const k1 = generateOwnerKeyPair();
  const k2 = generateOwnerKeyPair();
  const k3 = generateOwnerKeyPair();
  const r1 = generateOwnerKeyPair();
  const r2 = generateOwnerKeyPair();
  const r3 = generateOwnerKeyPair();

  const sortedOwnerKeys = [k1.keyHash, k2.keyHash, k3.keyHash].sort();
  const sortedRecoveryKeys = [r1.keyHash, r2.keyHash, r3.keyHash].sort();
  const owners = { threshold: '2', keys: sortedOwnerKeys };
  const recoveryOwners = { threshold: '2', keys: sortedRecoveryKeys };
  const kpByHash = new Map([
    [k1.keyHash, k1],
    [k2.keyHash, k2],
    [k3.keyHash, k3],
    [r1.keyHash, r1],
    [r2.keyHash, r2],
    [r3.keyHash, r3],
  ]);

  const ownerSigner = makeEphemeralKey();
  const delegateSigner = makeEphemeralKey();
  const primary = makeStatefulLedgerProvider('primary', 'primary', 'https://primary.local', clock);
  const observer = makeStatefulLedgerProvider('observer', 'observer', 'https://observer.local', clock);

  const seedRef = `${'01'.repeat(32)}#0`;
  const ownerFeeUtxo = {
    ref: `${'02'.repeat(32)}#0`,
    txHash: '02'.repeat(32),
    outputIndex: 0,
    address: ownerSigner.address,
    lovelace: '50000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownerCollat = {
    ref: `${'03'.repeat(32)}#0`,
    txHash: '03'.repeat(32),
    outputIndex: 0,
    address: ownerSigner.address,
    lovelace: '10000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const delegateFeeUtxo = {
    ref: `${'04'.repeat(32)}#0`,
    txHash: '04'.repeat(32),
    outputIndex: 0,
    address: delegateSigner.address,
    lovelace: '30000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const delegateCollat = {
    ref: `${'05'.repeat(32)}#0`,
    txHash: '05'.repeat(32),
    outputIndex: 0,
    address: delegateSigner.address,
    lovelace: '10000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };

  const registry = createAssetRegistry([], 'preprod', PREPROD_GENESIS_HASH);
  const scripts = createLiveVaultScriptRegistry();
  const core = createLiveCoreCodec();
  const policy = createLivePolicyEvaluator();
  const descriptor = scripts.deriveDescriptor({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef,
    initialOwners: owners,
    network: 'preprod',
  });
  const refScriptUtxo = buildVaultReferenceScriptUtxo({
    txHash: '06'.repeat(32),
    outputIndex: 0,
    address: ownerSigner.address,
    lovelace: '150000000',
    scriptHash: descriptor.scriptHash,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  });
  scripts.setReferenceScriptUtxo(descriptor.account, refScriptUtxo);

  const initialState = buildMultisigState(owners, recoveryOwners, delegateSigner.keyHash, ownerSigner.addressHex);
  const initialDatumHex = await core.encode(initialState);
  const vaultRef = `${'09'.repeat(32)}#0`;
  const markerUnit = `${descriptor.scriptHash}575032`;
  const vaultUtxo = {
    ref: vaultRef,
    txHash: '09'.repeat(32),
    outputIndex: 0,
    address: descriptor.scriptAddress,
    lovelace: '102000000',
    assets: { [markerUnit]: '1' },
    inlineDatumHex: initialDatumHex,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };

  for (const p of [primary, observer]) {
    p.setUtxo(ownerFeeUtxo);
    p.setUtxo(ownerCollat);
    p.setUtxo(delegateFeeUtxo);
    p.setUtxo(delegateCollat);
    p.setUtxo(vaultUtxo);
  }

  const dual = createDualObserverProvider({
    primary,
    observer,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock,
  });

  const settlement = createLiveSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: { ...PREPROD_ERA_PROFILE, ttlSlots: '60' },
    provider: primary,
    dual,
    assets: registry,
    scripts,
    core,
    policy,
    referenceScriptUtxo: refScriptUtxo,
    delegatePool: {
      async getFunds() {
        return {
          feeUtxos: [delegateFeeUtxo],
          collateralUtxo: delegateCollat,
          changeAddress: delegateSigner.address,
          signerKeyHashes: [delegateSigner.keyHash],
        };
      },
    },
    clock,
  });

  const dir = mkdtempSync(join(tmpdir(), 'wp2-m12b-'));
  const db = await createSqlitePgDriver({ filename: join(dir, 'org.sqlite'), migrationsDir: DB_DIR });
  const ownerUserId = randomUUID();
  const principal = randomUUID();
  const { org } = await enrollOrg(
    db,
    { name: 'M12B Governance Org', network: PREPROD_GENESIS_DIGEST },
    ownerUserId,
  );
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const scope = { org, network: PREPROD_GENESIS_DIGEST, account: descriptor.account, principal };

  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_0,
    parent: 'ff'.repeat(32),
    slot: '141399900',
  });
  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_A,
    parent: BLK_0,
    slot: TEST_TIP_SLOT,
  });
  await registerVault(db, tenant, ownerUserId, {
    account: descriptor.account,
    type: 'treasury',
    manifest: {
      network: PREPROD_GENESIS_DIGEST,
      genesis: PREPROD_GENESIS_HASH,
      account: descriptor.account,
      policy: descriptor.account,
      owners,
    },
  });
  await recordPolicySnapshot(db, tenant, ownerUserId, descriptor.account, {
    version: '0',
    state: initialState,
    point: { slot: TEST_TIP_SLOT, block: BLK_A },
  });
  await recordJournalLegs(db, tenant, ownerUserId, [
    {
      account: descriptor.account,
      tx: TX_FUND,
      outputIndex: '0',
      asset: ADA,
      leg: 'principal',
      block: BLK_A,
      q: '100000000',
      direction: 'credit',
      category: 'fund',
    },
  ]);

  const { observerPort } = createTreasuryGatewayWiring({
    org: { db, pepper: PEPPER, cursorKey: CURSOR_KEY, clock },
    observer: {
      primary,
      observer,
      expectedNetwork: 'preprod',
      expectedGenesisHash: PREPROD_GENESIS_HASH,
      clock,
      readState: (s) => settlement.engine.read(s),
    },
  });

  const { deps } = createLiveTreasuryExecutionDeps({
    settlement,
    observerPort,
    clock,
    scopePrincipal: principal,
  });
  const treasuryService = createTreasuryService({
    db,
    cursorKey: CURSOR_KEY,
    clock,
    executionDeps: deps,
  });
  const httpServer = createTreasuryHttpServer({
    db,
    sessionKey: SESSION_KEY,
    cursorKey: CURSOR_KEY,
    clock,
    executionDeps: deps,
  });
  const handle = await httpServer.listen(0, '127.0.0.1');

  const bridge = createLiveM09GovernanceBridge({
    scope,
    genesis: PREPROD_GENESIS_HASH,
    db,
    treasury: treasuryService,
    engine: settlement.engine,
    actorUserId: ownerUserId,
    scopePrincipal: principal,
    clock,
    resolvePoint: () => ({ slot: TEST_TIP_SLOT, block: BLK_A }),
    reconcileOnExecute: true,
  });

  t.after(async () => {
    await handle.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function syncLedgerState(nextRef, nextState) {
    const nextDatumHex = await core.encode(nextState);
    const nextUtxo = {
      ...vaultUtxo,
      ref: nextRef,
      txHash: nextRef.split('#')[0],
      outputIndex: Number(nextRef.split('#')[1]),
      inlineDatumHex: nextDatumHex,
    };
    for (const p of [primary, observer]) {
      p.removeRef(vaultUtxo.ref);
      p.setUtxo(nextUtxo);
    }
  }

  return {
    clock,
    setClock,
    db,
    tenant,
    scope,
    ownerUserId,
    descriptor,
    settlement,
    treasuryService,
    handle,
    bridge,
    initialState,
    vaultRef,
    sortedOwnerKeys,
    sortedRecoveryKeys,
    kpByHash,
    syncLedgerState,
    ownerSigner,
  };
}

async function httpJson(url, method, token, body) {
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text.length > 0 ? JSON.parse(text) : null };
}

test('C-V2-13: live M09B treasury, M08B org HTTP server, M06B settlement engine, and v2/governance Plutus V3 checks', async (t) => {
  const fix = await createLiveGovernanceFixture(t);
  const expStr = (fix.clock() + 3_600_000n).toString();
  const ownerToken = issueHumanToken(SESSION_KEY, fix.ownerUserId, expStr);

  // 1. Open Allocate proposal through live M09B/M08B/M06B bridge.
  const allocateAction = {
    name: 'Allocate',
    targetAddress: `70${'cc'.repeat(28)}`,
    datumHash: LOCK_DATUM_HASH,
    asset: ADA,
    q: '10000000',
  };
  const opened = await fix.bridge.openProposal({
    expiry: String(fix.clock() + 1_000_000n),
    action: allocateAction,
    nowMs: String(fix.clock()),
  });
  assert.equal(opened.status, 'open');
  assert.equal(opened.requiredThreshold, '2');

  // Verify proposal is visible through live M08B HTTP endpoint.
  const listRes = await httpJson(
    `${fix.handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fix.tenant.org}/vaults/${fix.descriptor.account}/proposals`,
    'GET',
    ownerToken,
  );
  assert.equal(listRes.status, 200);
  const listed = listRes.body.items.find((p) => p.digest === opened.digest);
  assert.ok(listed);
  assert.equal(listed.status, 'open');

  // 2. Cast 2-of-3 Ed25519 votes through live M08B projection.
  const kA = fix.sortedOwnerKeys[0];
  const kB = fix.sortedOwnerKeys[1];
  const v1 = await fix.bridge.castVote({
    proposal: opened,
    key: kA,
    witness: signProposalDigest(opened.digest, fix.kpByHash.get(kA).privateKeyHex),
    nowMs: String(fix.clock()),
  });
  assert.equal(v1.result.status, 'open');
  assert.equal(v1.result.votes, '1');

  const v2Res = await fix.bridge.castVote({
    proposal: v1.proposal,
    key: kB,
    witness: signProposalDigest(opened.digest, fix.kpByHash.get(kB).privateKeyHex),
    nowMs: String(fix.clock()),
  });
  assert.equal(v2Res.result.status, 'approved');
  assert.equal(v2Res.result.votes, '2');

  // 3. Execute approved proposal against live M06B + M08B + M09B.
  const nextRef = `${TX_EXEC_1}#0`;
  const execRes = await fix.bridge.executePreparedProposal({
    proposal: v2Res.proposal,
    validityLowerMs: String(fix.clock()),
    validityUpperMs: String(fix.clock() + 60_000n),
    txHash: TX_EXEC_1,
    nextRef,
    nowMs: String(fix.clock()),
  });
  assert.equal(execRes.bundle.nextState.nonce, '1');
  assert.equal(execRes.bundle.nextState.balances[0].principal, '90000000');

  const afterList = await httpJson(
    `${fix.handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fix.tenant.org}/vaults/${fix.descriptor.account}/proposals`,
    'GET',
    ownerToken,
  );
  assert.equal(afterList.status, 200);
  assert.equal(afterList.body.items.find((p) => p.digest === opened.digest).status, 'executed');

  // 4. Verify live M08B HTTP cancel endpoint works cleanly.
  const httpPropRes = await httpJson(
    `${fix.handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fix.tenant.org}/vaults/${fix.descriptor.account}/proposals`,
    'POST',
    ownerToken,
    {
      action: { name: 'Withdraw', asset: ADA, q: '1000000' },
      ref: fix.vaultRef,
      version: '0',
      nonce: '1',
      expiry: String(fix.clock() + 1_000_000n),
    },
  );
  assert.equal(httpPropRes.status, 201);
  const cancelRes = await httpJson(
    `${fix.handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fix.tenant.org}/vaults/${fix.descriptor.account}/proposals/${httpPropRes.body.digest}/cancel`,
    'POST',
    ownerToken,
  );
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.status, 'cancelled');
});

test('C-BIZ-07: threshold, unique execution, owner rotation invalidation, and delayed recovery lifecycle', async (t) => {
  const fix = await createLiveGovernanceFixture(t);
  const expStr = (fix.clock() + 3_600_000n).toString();
  const ownerToken = issueHumanToken(SESSION_KEY, fix.ownerUserId, expStr);

  // Open two competing proposals at version 0, nonce 0.
  const rNew1 = generateOwnerKeyPair();
  const rNew2 = generateOwnerKeyPair();
  const rotatedOwners = { threshold: '2', keys: [rNew1.keyHash, rNew2.keyHash].sort() };

  const rotateProp = await fix.bridge.openProposal({
    expiry: String(fix.clock() + 1_000_000n),
    action: {
      name: 'Rotate',
      owners: rotatedOwners,
      recovery: fix.initialState.recovery,
    },
    nowMs: String(fix.clock()),
  });

  const staleProp = await fix.bridge.openProposal({
    expiry: String(fix.clock() + 1_000_000n),
    action: { name: 'Withdraw', asset: ADA, q: '5000000' },
    nowMs: String(fix.clock()),
  });

  const kA = fix.sortedOwnerKeys[0];
  const kB = fix.sortedOwnerKeys[1];
  const rv1 = await fix.bridge.castVote({
    proposal: rotateProp,
    key: kA,
    witness: signProposalDigest(rotateProp.digest, fix.kpByHash.get(kA).privateKeyHex),
    nowMs: String(fix.clock()),
  });
  const rv2 = await fix.bridge.castVote({
    proposal: rv1.proposal,
    key: kB,
    witness: signProposalDigest(rotateProp.digest, fix.kpByHash.get(kB).privateKeyHex),
    nowMs: String(fix.clock()),
  });

  const nextRef = `${TX_EXEC_2}#0`;
  const rotateExec = await fix.bridge.executePreparedProposal({
    proposal: rv2.proposal,
    validityLowerMs: String(fix.clock()),
    validityUpperMs: String(fix.clock() + 60_000n),
    txHash: TX_EXEC_2,
    nextRef,
    nowMs: String(fix.clock()),
  });
  assert.equal(rotateExec.bundle.nextState.version, '1');
  assert.deepEqual(rotateExec.bundle.nextState.owners, rotatedOwners);
  await fix.syncLedgerState(nextRef, rotateExec.bundle.nextState);

  // Unique execution: re-executing rotateProp fails closed.
  await assert.rejects(
    () =>
      fix.bridge.executePreparedProposal({
        proposal: rv2.proposal,
        validityLowerMs: String(fix.clock()),
        validityUpperMs: String(fix.clock() + 60_000n),
        txHash: TX_EXEC_2,
        nextRef,
        nowMs: String(fix.clock()),
      }),
    (err) => err instanceof GovernanceError || err?.code === 'CONFLICT',
  );

  // Stale proposal from version 0 is invalidated in M08B DB and cannot execute.
  const listRes = await httpJson(
    `${fix.handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fix.tenant.org}/vaults/${fix.descriptor.account}/proposals`,
    'GET',
    ownerToken,
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.items.find((p) => p.digest === staleProp.digest).status, 'invalidated');

  // CAS conflict on rotateVaultOwners with stale expectedVersion fails closed.
  await assert.rejects(
    () =>
      fix.bridge.rotateVaultOwners({
        expectedVersion: '0',
        owners: rotatedOwners,
      }),
    (err) => err?.code === 'CONFLICT',
  );

  // Delayed recovery Start -> timelock wait -> Cancel -> Finish -> Independent exit.
  const newRecOwners = { threshold: '1', keys: [rNew1.keyHash] };
  const startPlan = buildRecoveryStartPlan({
    genesis: PREPROD_GENESIS_HASH,
    ref: nextRef,
    state: rotateExec.bundle.nextState,
    newOwners: newRecOwners,
    recoverySigners: [fix.sortedRecoveryKeys[0], fix.sortedRecoveryKeys[1]],
    incomingSigners: [rNew1.keyHash],
    validityLowerMs: String(fix.clock()),
    validityUpperMs: String(fix.clock() + 60_000n),
    expiryMs: String(fix.clock() + 300_000n),
  });
  assert.equal(startPlan.nextState.paused, true);
  assert.ok(startPlan.nextState.pending);

  const pendingEval = evaluateRecoveryTimelock(startPlan.nextState, String(fix.clock() + 60_000n));
  assert.equal(pendingEval.status, 'pending_waiting');

  const finishRef = `${'43'.repeat(32)}#0`;
  const readyAt = BigInt(startPlan.nextState.pending.startMs) + BigInt(startPlan.nextState.recovery.delayMs);
  const finishPlan = buildRecoveryFinishPlan({
    genesis: PREPROD_GENESIS_HASH,
    ref: finishRef,
    state: startPlan.nextState,
    recoverySigners: [fix.sortedRecoveryKeys[0], fix.sortedRecoveryKeys[1]],
    incomingSigners: [rNew1.keyHash],
    validityLowerMs: String(readyAt + 1n),
    validityUpperMs: String(readyAt + 60_000n),
    expiryMs: String(readyAt + 300_000n),
  });
  assert.deepEqual(finishPlan.nextState.owners, newRecOwners);
  assert.equal(finishPlan.nextState.pending, null);
  assert.equal(finishPlan.nextState.grants[0].active, false);

  const cancelPlan = buildRecoveryCancelPlan({
    genesis: PREPROD_GENESIS_HASH,
    ref: finishRef,
    state: startPlan.nextState,
    ownerSigners: rotatedOwners.keys,
    validityLowerMs: String(fix.clock() + 10_000n),
    validityUpperMs: String(fix.clock() + 60_000n),
    expiryMs: String(fix.clock() + 300_000n),
  });
  assert.equal(cancelPlan.nextState.pending, null);

  const exitPlan = buildIndependentOwnerExitPlan({
    genesis: PREPROD_GENESIS_HASH,
    ref: `${'44'.repeat(32)}#0`,
    state: finishPlan.nextState,
    mode: 'close',
    ownerSigners: [rNew1.keyHash],
    validityLowerMs: String(readyAt + 100_000n),
    validityUpperMs: String(readyAt + 160_000n),
    expiryMs: String(readyAt + 300_000n),
  });
  assert.equal(exitPlan.gatewayRequired, false);
  assert.equal(exitPlan.burnMarker, true);
  assert.equal(exitPlan.nextState, null);
  assert.equal(exitPlan.payouts[0].ownerPrincipalReturned, '100000000');
});

test('C-INV-13: duplicate votes fail, recovery waits, M09B reconciliation passes, and Aiken v2/governance checks green', async (t) => {
  const fix = await createLiveGovernanceFixture(t);

  const prop = await fix.bridge.openProposal({
    expiry: String(fix.clock() + 1_000_000n),
    action: { name: 'Withdraw', asset: ADA, q: '2000000' },
    nowMs: String(fix.clock()),
  });

  const kA = fix.sortedOwnerKeys[0];
  const wA = signProposalDigest(prop.digest, fix.kpByHash.get(kA).privateKeyHex);
  const v1 = await fix.bridge.castVote({
    proposal: prop,
    key: kA,
    witness: wA,
    nowMs: String(fix.clock()),
  });

  // Duplicate vote fails closed.
  await assert.rejects(
    () =>
      fix.bridge.castVote({
        proposal: v1.proposal,
        key: kA,
        witness: wA,
        nowMs: String(fix.clock()),
      }),
    (err) => err instanceof GovernanceError && err.code === 'CONFLICT' && err.reason === 'DUPLICATE_VOTE',
  );

  // Unauthorized voter fails closed.
  const outsider = generateOwnerKeyPair();
  await assert.rejects(
    () =>
      fix.bridge.castVote({
        proposal: v1.proposal,
        key: outsider.keyHash,
        witness: signProposalDigest(prop.digest, outsider.privateKeyHex),
        nowMs: String(fix.clock()),
      }),
    (err) => err instanceof GovernanceError && err.code === 'SCOPE',
  );

  // Below-threshold execution fails closed.
  await assert.rejects(
    () =>
      fix.bridge.executePreparedProposal({
        proposal: v1.proposal,
        validityLowerMs: String(fix.clock()),
        validityUpperMs: String(fix.clock() + 60_000n),
        txHash: TX_EXEC_1,
        nextRef: `${TX_EXEC_1}#0`,
        nowMs: String(fix.clock()),
      }),
    (err) => err instanceof GovernanceError && err.code === 'CONFLICT',
  );

  // Recovery Finish before timelock expires fails closed.
  const startPlan = buildRecoveryStartPlan({
    genesis: PREPROD_GENESIS_HASH,
    ref: fix.vaultRef,
    state: fix.initialState,
    newOwners: { threshold: '1', keys: [fix.sortedRecoveryKeys[0]] },
    recoverySigners: [fix.sortedRecoveryKeys[0], fix.sortedRecoveryKeys[1]],
    incomingSigners: [fix.sortedRecoveryKeys[0]],
    validityLowerMs: String(fix.clock()),
    validityUpperMs: String(fix.clock() + 60_000n),
    expiryMs: String(fix.clock() + 300_000n),
  });
  assert.throws(
    () =>
      buildRecoveryFinishPlan({
        genesis: PREPROD_GENESIS_HASH,
        ref: `${'45'.repeat(32)}#0`,
        state: startPlan.nextState,
        recoverySigners: [fix.sortedRecoveryKeys[0], fix.sortedRecoveryKeys[1]],
        incomingSigners: [fix.sortedRecoveryKeys[0]],
        validityLowerMs: String(fix.clock() + 120_000n),
        validityUpperMs: String(fix.clock() + 180_000n),
        expiryMs: String(fix.clock() + 300_000n),
      }),
    (err) => err instanceof GovernanceError && err.code === 'POLICY' && err.reason === 'TIMELOCK_NOT_ELAPSED',
  );

  // Live M09B treasury reconciliation and net-zero invariants pass.
  const recon = await fix.treasuryService.reconcileTreasury(fix.tenant, fix.ownerUserId, fix.descriptor.account);
  assert.equal(recon.account, fix.descriptor.account);
  assert.equal(recon.internalAudit.balanced, true);
  const netZero = await fix.treasuryService.verifyInternalNetZero(fix.tenant, fix.ownerUserId);
  assert.equal(netZero.balanced, true);

  // On-chain v2/governance Aiken checks pass (18+ checks, 0 errors, 0 warnings).
  const aikenRes = spawnSync('aiken', ['check', '-m', 'v2/governance'], {
    cwd: ON_CHAIN_DIR,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(aikenRes.status, 0);
  const report = JSON.parse(aikenRes.stdout);
  assert.ok(report.summary.total >= 18);
  assert.equal(report.summary.failed, 0);
  assert.match(aikenRes.stderr, /0 errors,\s*0 warnings/);
});
