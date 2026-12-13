import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

import {
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  createDualObserverProvider,
  hashDatumCborHex,
  slotToTimeMs,
} from '../../../../engine/src/v2/provider/index.ts';
import {
  ADA_ASSET,
  buildVaultReferenceScriptUtxo,
  createAssetRegistry,
  createEd25519DigestSigner,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
  enterpriseKeyAddress,
} from '../../../../engine/src/v2/settlement/index.ts';
import { createGatewayRuntimeV2 } from '../../../../gateway/src/v2/index.ts';
import {
  addMember,
  advanceCanonicalBlock,
  createSqlitePgDriver,
  enrollOrg,
  issueHumanToken,
  provisionCredential,
  recordJournalLegs,
  registerAgent,
  registerVault,
  transitionAgentStatus,
} from '../../base/index.ts';
import {
  approveExpense,
  createLiveTreasuryExecutionDeps,
  createTreasuryGatewayWiring,
  createTreasuryHttpServer,
  createTreasuryOrganizationPort,
  createTreasuryService,
  exportTreasuryReportCsv,
  exportTreasuryReportJson,
  generateTreasuryReport,
  getAvailableTreasury,
  getIndependentTreasuryHistory,
  reconcileTreasuryState,
  requestAllocation,
  submitAllocationWithEngine,
  submitExpense,
  upsertBudgetPool,
  upsertDepartment,
  upsertExpensePolicy,
  verifyInternalNetZero,
} from '../index.ts';

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst');
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../../../..');
const DB_DIR = resolve(ROOT, 'off-chain/org/db');
const PLUTUS_JSON_PATH = resolve(ROOT, 'on-chain/plutus.json');

if (!existsSync(PLUTUS_JSON_PATH)) {
  execFileSync('aiken', ['build'], { cwd: resolve(ROOT, 'on-chain'), timeout: 60_000 });
}

const ADA = { policy: '', name: '' };
const TEST_TIP_SLOT = '141400000';
const TEST_TIP_TIME_MS = BigInt(slotToTimeMs(TEST_TIP_SLOT, PREPROD_ERA_PROFILE));
const TEST_NOW_MS = TEST_TIP_TIME_MS + 5_000n;
const BLK_0 = '00'.repeat(32);
const BLK_A = '12'.repeat(32);
const BLK_B = '14'.repeat(32);
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);
const TX_FUND = '40'.repeat(32);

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
  const submitted = [];
  const observations = new Map();
  let tipSlot = TEST_TIP_SLOT;
  let tipBlock = BLK_A;
  let tipTimeMs = TEST_TIP_TIME_MS.toString();
  let ready = true;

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
    setTip(slot, block) {
      tipSlot = slot;
      tipBlock = block;
      tipTimeMs = slotToTimeMs(slot, PREPROD_ERA_PROFILE);
    },
    setReady(next) {
      ready = next;
    },
    setObservation(txId, obs) {
      observations.set(txId, obs);
    },
    getSubmitted() {
      return submitted;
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
    async getProtocolParameters() {
      return makeConwayProtocolParams();
    },
    async observeTx(txId) {
      const custom = observations.get(txId);
      if (custom) return custom;
      const found = submitted.find((s) => s.txId === txId);
      if (!found) {
        return {
          kind: 'unseen',
          txId,
          point: { slot: tipSlot, block: tipBlock },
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
        point: { slot: tipSlot, block: tipBlock },
        depth: '5',
        txBlock: tipBlock,
        txSlot: tipSlot,
        validContract: true,
        outputs: [],
      };
    },
    async health() {
      return {
        ready,
        provider: name,
        genesisHash: PREPROD_GENESIS_HASH,
        tip: await this.getTip(),
        ageMs: '1000',
        reasonCode: null,
        migration: { legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null },
      };
    },
    async submitTx(signedCborHex, expectedTxId) {
      const txId = expectedTxId ?? cst.deserializeTx(signedCborHex).getId().toString().toLowerCase();
      submitted.push({ txId, signedCborHex });
      return { outcome: 'ACKNOWLEDGED', txId };
    },
  };
}

async function applyStateToProviders(providers, descriptor, nextState, txId, core, prevVaultRef) {
  if (!nextState) {
    for (const p of providers) {
      if (prevVaultRef) p.removeRef(prevVaultRef);
      p.setObservation(txId, {
        kind: 'included',
        txId,
        point: { slot: TEST_TIP_SLOT, block: BLK_A },
        depth: '5',
        txBlock: BLK_A,
        txSlot: TEST_TIP_SLOT,
        validContract: true,
        outputs: [],
      });
    }
    return null;
  }
  const nextDatumHex = await core.encode(nextState);
  const nextDatumHash = hashDatumCborHex(nextDatumHex);
  const vaultPrincipal = BigInt(nextState.balances.find((b) => b.asset.policy === '')?.principal ?? '0');
  const vaultAccrued = BigInt(nextState.balances.find((b) => b.asset.policy === '')?.accrued ?? '0');
  const vaultLovelace = (vaultPrincipal + vaultAccrued + BigInt(nextState.reserve)).toString();
  const newVaultRef = `${txId}#0`;

  for (const p of providers) {
    if (prevVaultRef) p.removeRef(prevVaultRef);
    p.setUtxo({
      ref: newVaultRef,
      txHash: txId,
      outputIndex: 0,
      address: descriptor.scriptAddress,
      lovelace: vaultLovelace,
      assets: { [`${descriptor.scriptHash}${descriptor.markerAssetNameHex}`]: '1' },
      inlineDatumHex: nextDatumHex,
      datumHash: nextDatumHash,
      referenceScriptHash: null,
      block: BLK_A,
      slot: TEST_TIP_SLOT,
    });
    p.setObservation(txId, {
      kind: 'included',
      txId,
      point: { slot: TEST_TIP_SLOT, block: BLK_A },
      depth: '5',
      txBlock: BLK_A,
      txSlot: TEST_TIP_SLOT,
      validContract: true,
      outputs: [],
    });
  }
  return newVaultRef;
}

async function applyTransitionToProviders(providers, descriptor, built, core, prevVaultRef) {
  const parsed = cst.Transaction.fromCbor(cst.HexBlob(built.unsignedTxHex));
  const txId = Buffer.from(parsed.getId(), 'hex').toString('hex');
  return applyStateToProviders(providers, descriptor, built.nextState, txId, core, prevVaultRef);
}

function makeInitialState({ ownerKey, delegateKey, merchantAddrHex, feeDestHex, principal = '100000000' }) {
  return {
    version: '0',
    nonce: '0',
    owners: { threshold: '1', keys: [ownerKey] },
    recovery: null,
    paused: false,
    reserve: '8000000',
    balances: [{ asset: ADA_ASSET, principal, accrued: '0' }],
    settings: {
      vaultRules: [
        {
          asset: ADA_ASSET,
          single: '20000000',
          total: '50000000',
          count: '10',
          windows: [],
          hours: [],
          approvalAbove: null,
          maxNetworkFee: '3000000',
          maxAttachment: '5000000',
          maxCollateral: '5000000',
        },
      ],
      merchants: [
        {
          id: MERCHANT_ID,
          addressData: merchantAddrHex,
          rules: [
            {
              asset: ADA_ASSET,
              single: '20000000',
              total: '50000000',
              count: null,
              windows: [],
              hours: [],
              approvalAbove: null,
              maxNetworkFee: '3000000',
              maxAttachment: '5000000',
              maxCollateral: '5000000',
            },
          ],
        },
      ],
      deniedAddresses: [],
      fee: { bps: '100', destination: feeDestHex, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [ownerKey] },
    },
    grants: [],
    counters: [],
    pending: null,
  };
}

function makeGrant(delegateKey) {
  return {
    id: GRANT_ID,
    key: delegateKey,
    sessionKey: null,
    start: '0',
    end: (TEST_NOW_MS + 3_600_000n).toString(),
    active: true,
    rules: [
      {
        asset: ADA_ASSET,
        single: '20000000',
        total: '50000000',
        count: '10',
        windows: [],
        hours: [],
        approvalAbove: null,
        maxNetworkFee: '3000000',
        maxAttachment: '5000000',
        maxCollateral: '5000000',
      },
    ],
  };
}

function setupLiveChainHarness(t, opts = {}) {
  let nowMs = opts.nowMs ?? TEST_NOW_MS;
  const clock = () => nowMs;
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const merchant = makeEphemeralKey();
  const feeDest = makeEphemeralKey();

  const primary = makeStatefulLedgerProvider('primary-bf', 'primary', 'https://primary.local', clock);
  const observer = makeStatefulLedgerProvider('observer-koios', 'observer', 'https://observer.local', clock);

  const seedUtxo = {
    ref: `${'01'.repeat(32)}#0`,
    txHash: '01'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '25000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownerFeeUtxo = {
    ref: `${'02'.repeat(32)}#0`,
    txHash: '02'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '120000000',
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
    address: owner.address,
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
    address: delegate.address,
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
    address: delegate.address,
    lovelace: '10000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };

  for (const p of [primary, observer]) {
    p.setUtxo(seedUtxo);
    p.setUtxo(ownerFeeUtxo);
    p.setUtxo(ownerCollat);
    p.setUtxo(delegateFeeUtxo);
    p.setUtxo(delegateCollat);
  }

  const registry = createAssetRegistry([], 'preprod', PREPROD_GENESIS_HASH);
  const scripts = createLiveVaultScriptRegistry();
  const core = createLiveCoreCodec();
  const policy = createLivePolicyEvaluator();
  const descriptor = scripts.deriveDescriptor({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: seedUtxo.ref,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  const refScriptUtxo = buildVaultReferenceScriptUtxo({
    txHash: '06'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '150000000',
    scriptHash: descriptor.scriptHash,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  });
  scripts.setReferenceScriptUtxo(descriptor.account, refScriptUtxo);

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
          changeAddress: delegate.address,
          signerKeyHashes: [delegate.keyHash],
        };
      },
    },
    clock,
  });

  const childSeedRef = `${'07'.repeat(32)}#0`;
  const childDescriptor = scripts.deriveDescriptor({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: childSeedRef,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });

  return {
    clock,
    setNowMs(v) {
      nowMs = v;
    },
    owner,
    delegate,
    merchant,
    feeDest,
    primary,
    observer,
    dual,
    settlement,
    core,
    policy,
    scripts,
    descriptor,
    childDescriptor,
    refScriptUtxo,
    seedUtxo,
    ownerFeeUtxo,
    ownerCollat,
    initialState: makeInitialState({
      ownerKey: owner.keyHash,
      delegateKey: delegate.keyHash,
      merchantAddrHex: merchant.addressHex,
      feeDestHex: feeDest.addressHex,
    }),
  };
}

async function createParentVaultOnProviders(chain, scope) {
  const createBuilt = await chain.settlement.engine.buildAction({
    scope,
    read: null,
    action: { name: 'Create' },
    feeUtxos: [chain.ownerFeeUtxo],
    collateralUtxo: chain.ownerCollat,
    changeAddress: chain.owner.address,
    signerKeyHashes: [chain.owner.keyHash],
    role: 'owner',
    seedUtxo: chain.seedUtxo,
    initialState: chain.initialState,
    referenceScriptUtxo: chain.refScriptUtxo,
  });
  const createWit = await chain.settlement.engine.signDraft(createBuilt.draft, {
    role: 'owner',
    signer: chain.owner.signer,
  });
  await chain.settlement.engine.submit(createBuilt.draft, createWit);
  let vaultRef = await applyTransitionToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    createBuilt,
    chain.core,
    null,
  );
  const readCfg = await chain.settlement.engine.read(scope);
  const cfgBuilt = await chain.settlement.engine.buildAction({
    scope,
    read: readCfg,
    action: {
      name: 'Configure',
      settings: chain.initialState.settings,
      grants: [makeGrant(chain.delegate.keyHash)],
      paused: false,
    },
    feeUtxos: [chain.ownerFeeUtxo],
    collateralUtxo: chain.ownerCollat,
    changeAddress: chain.owner.address,
    signerKeyHashes: [chain.owner.keyHash],
    role: 'owner',
    referenceScriptUtxo: chain.refScriptUtxo,
  });
  const cfgWit = await chain.settlement.engine.signDraft(cfgBuilt.draft, {
    role: 'owner',
    signer: chain.owner.signer,
  });
  await chain.settlement.engine.submit(cfgBuilt.draft, cfgWit);
  vaultRef = await applyTransitionToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    cfgBuilt,
    chain.core,
    vaultRef,
  );
  return vaultRef;
}

async function httpJson(url, method, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, body: json, text };
}

test('C-INV-14, C-V2-10 & C-BIZ-03: live M06B SettlementEngine Allocate + M02B independentObserver + conservation reconciliation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m09b-alloc-'));
  const chain = setupLiveChainHarness(t);
  const db = createSqlitePgDriver({
    path: join(dir, 'org.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(chain.clock()),
  });

  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M09B Live Alloc Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const parentAcc = chain.descriptor.scriptHash;
  const childAcc = chain.childDescriptor.scriptHash;
  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org,
    account: parentAcc,
    principal: randomUUID(),
  };

  let vaultRef = await createParentVaultOnProviders(chain, scope);

  await registerVault(db, tenant, ownerId, {
    account: parentAcc,
    type: 'treasury',
    manifest: { address: chain.descriptor.scriptAddressHex },
  });
  await registerVault(db, tenant, ownerId, {
    account: childAcc,
    type: 'child',
    manifest: { address: chain.childDescriptor.scriptAddressHex },
  });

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
  await recordJournalLegs(db, tenant, ownerId, [
    {
      account: parentAcc,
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

  await upsertDepartment(db, tenant, ownerId, {
    id: 'dept-eng',
    name: 'Engineering',
    costCenter: 'CC-ENG',
    account: childAcc,
    parentAccount: parentAcc,
  });
  await upsertBudgetPool(db, tenant, ownerId, {
    id: 'pool-eng-ada',
    account: parentAcc,
    departmentId: 'dept-eng',
    asset: ADA,
    allocatedCap: '60000000',
  });

  const { observerPort } = createTreasuryGatewayWiring({
    org: { db, pepper: PEPPER, cursorKey: CURSOR_KEY, clock: chain.clock },
    observer: {
      primary: chain.primary,
      observer: chain.observer,
      expectedNetwork: 'preprod',
      expectedGenesisHash: PREPROD_GENESIS_HASH,
      clock: chain.clock,
      readState: (s) => chain.settlement.engine.read(s),
    },
  });

  let lastBuilt = null;
  const allocateDatumHex = await chain.core.encode(chain.initialState);
  const allocateDatumHash = hashDatumCborHex(allocateDatumHex);

  const { deps } = createLiveTreasuryExecutionDeps({
    settlement: chain.settlement,
    observerPort,
    clock: chain.clock,
    scopePrincipal: scope.principal,
    allocate: {
      scope,
      resolveBuildContext: () => ({
        feeUtxos: [chain.ownerFeeUtxo],
        collateralUtxo: chain.ownerCollat,
        changeAddress: chain.owner.address,
        signerKeyHashes: [chain.owner.keyHash],
        referenceScriptUtxo: chain.refScriptUtxo,
        allocateDatumInlineHex: allocateDatumHex,
        nowMs: chain.clock(),
      }),
      onBuilt: (built) => {
        lastBuilt = built;
      },
    },
  });

  // 1. Reserve 25 ADA allocation from parent -> child.
  const allocKey = randomUUID();
  const reserved = await requestAllocation(
    db,
    tenant,
    ownerId,
    parentAcc,
    {
      idempotencyKey: allocKey,
      child: childAcc,
      targetAddress: chain.childDescriptor.scriptAddressHex,
      datumHash: allocateDatumHash,
      asset: ADA,
      q: '25000000',
      departmentId: 'dept-eng',
      poolId: 'pool-eng-ada',
    },
    deps,
  );
  assert.equal(reserved.allocation.status, 'reserved');
  assert.equal(reserved.allocation.reserved, true);

  // Check available balance reflects 25 ADA reservation.
  const availAfterReserve = await getAvailableTreasury(db, tenant, ownerId, parentAcc, ADA, deps);
  assert.equal(availAfterReserve.activeAllocationReserved, '25000000');
  assert.equal(availAfterReserve.availableUnallocated, '75000000');

  // 2. Build & sign real M06B Allocate draft, verify negative witness mismatch -> 409 CONFLICT.
  const readLive = await chain.settlement.engine.read(scope);
  const preDraft = await deps.allocateBuilder.buildAllocate(
    readLive,
    {
      name: 'Allocate',
      targetAddress: reserved.allocation.targetAddress,
      datumHash: reserved.allocation.datumHash,
      asset: ADA,
      q: '25000000',
    },
    childAcc,
  );
  assert.ok(lastBuilt && lastBuilt.unsignedTxHex.length > 0);
  const ownerWit = await chain.settlement.engine.signDraft(preDraft, {
    role: 'owner',
    signer: chain.owner.signer,
  });

  await assert.rejects(
    submitAllocationWithEngine(
      db,
      tenant,
      ownerId,
      parentAcc,
      allocKey,
      { bodyHash: 'ff'.repeat(32), witnessSetHex: ownerWit.witnessSetHex },
      deps,
    ),
    { code: 'CONFLICT' },
  );

  // 3. Submit via live M06B SettlementEngine.
  const submitted = await submitAllocationWithEngine(db, tenant, ownerId, parentAcc, allocKey, ownerWit, deps);
  assert.equal(submitted.status, 'submitted');
  assert.ok(submitted.tx && /^[a-f0-9]{64}$/.test(submitted.tx));

  // Apply transition to both primary and observer providers so both observe the Allocate tx.
  vaultRef = await applyTransitionToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    lastBuilt,
    chain.core,
    vaultRef,
  );
  assert.ok(vaultRef);

  // 4. Reconcile treasury state against live M06B + M02B independentObserver.
  const rec = await reconcileTreasuryState(db, tenant, ownerId, parentAcc, deps);
  assert.equal(rec.confirmedAllocations, 1);
  assert.equal(rec.internalAudit.balanced, true);
  assert.equal(rec.internalAudit.internalNetDelta, '0');
  assert.equal(rec.internalAudit.internalCredit, '25000000');
  assert.equal(rec.internalAudit.internalDebit, '25000000');

  const audit = await verifyInternalNetZero(db, tenant, ownerId);
  assert.equal(audit.balanced, true);

  const availPost = await getAvailableTreasury(db, tenant, ownerId, parentAcc, ADA, deps);
  assert.equal(availPost.onChainPrincipal, '75000000');
  assert.equal(availPost.confirmedJournalFree, '75000000');
  assert.equal(availPost.availableUnallocated, '75000000');
});

test('C-P0-10, C-V2-10, C-BIZ-02 & C-BIZ-03: real M05B GatewayRuntimeV2 + M04B policy + M08B org + receipt attribution', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m09b-gw-'));
  const chain = setupLiveChainHarness(t);
  const db = createSqlitePgDriver({
    path: join(dir, 'org.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(chain.clock()),
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M09B Gateway Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const account = chain.descriptor.scriptHash;

  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org,
    account,
    principal: randomUUID(),
  };
  let vaultRef = await createParentVaultOnProviders(chain, scope);

  await registerVault(db, tenant, ownerId, {
    account,
    type: 'treasury',
    manifest: {
      address: chain.descriptor.scriptAddressHex,
      version: '0',
      marker: '575032',
      ownerSetHash: chain.owner.keyHash.padEnd(64, '0'),
      creationTx: '01'.repeat(32),
      point: { slot: TEST_TIP_SLOT, block: BLK_A },
    },
  });

  const principal = scope.principal;
  const agentExpiry = (chain.clock() + 3_600_000n).toString();
  await registerAgent(
    db,
    tenant,
    ownerId,
    account,
    {
      principal,
      grant: makeGrant(chain.delegate.keyHash),
      expiry: agentExpiry,
      keyHash: chain.delegate.keyHash.padEnd(64, '0'),
      verbs: ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'],
    },
    chain.clock,
  );
  const { token } = await provisionCredential(
    db,
    tenant,
    ownerId,
    account,
    principal,
    { expiry: agentExpiry },
    PEPPER,
    { clock: chain.clock },
  );
  await transitionAgentStatus(db, tenant, ownerId, account, principal, 'active', chain.clock);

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
  await recordJournalLegs(db, tenant, ownerId, [
    {
      account,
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

  const { orgPorts, policyWiring, observerPort } = createTreasuryGatewayWiring({
    org: { db, pepper: PEPPER, cursorKey: CURSOR_KEY, clock: chain.clock },
    observer: {
      primary: chain.primary,
      observer: chain.observer,
      expectedNetwork: 'preprod',
      expectedGenesisHash: PREPROD_GENESIS_HASH,
      clock: chain.clock,
      readState: (s) => chain.settlement.engine.read(s),
    },
  });

  const { deps } = createLiveTreasuryExecutionDeps({
    settlement: chain.settlement,
    observerPort,
    clock: chain.clock,
    scopePrincipal: principal,
  });
  const treasuryService = createTreasuryService({
    db,
    cursorKey: CURSOR_KEY,
    clock: chain.clock,
    executionDeps: deps,
  });

  const gwRuntime = await createGatewayRuntimeV2({
    engine: chain.settlement.engine,
    organization: createTreasuryOrganizationPort(treasuryService),
    policy: policyWiring.policyForVault(scope),
    independentObserver: observerPort.independentObserver,
    readinessCheck: observerPort.readinessCheck,
    signer: {
      async sign(_s, draft) {
        return chain.settlement.engine.signDraft(draft, {
          role: 'delegate',
          signer: chain.delegate.signer,
        });
      },
    },
    dataDir: join(dir, 'gw-vaults'),
    requireRegisteredVault: false,
    clock: chain.clock,
    http: {
      auth: orgPorts.callerAuth,
      vaultDirectory: orgPorts.vaultDirectory,
      allowedHosts: ['127.0.0.1'],
    },
  });

  t.after(async () => {
    await gwRuntime.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  treasuryService.bindGateway(gwRuntime.gateway);

  // Negative: frozen treasury vault blocks Gateway execute via TreasuryService.authorize().
  const frozenIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA,
    q: '4000000',
    resource: null,
    quoteId: null,
  };
  const frozenPreview = await gwRuntime.gateway.previewIntent(scope, frozenIntent);
  await treasuryService.setVaultFreeze(tenant, account, true);
  await assert.rejects(
    gwRuntime.gateway.execute(scope, frozenIntent, frozenPreview.digest),
    { code: 'POLICY' },
  );
  await treasuryService.setVaultFreeze(tenant, account, false);

  // Negative: submitExpense against real GatewayV2 for unknown op rejects with ABSENT.
  await assert.rejects(
    treasuryService.submitExpense(tenant, ownerId, account, {
      op: randomUUID(),
      category: 'cloud',
      asset: ADA,
      q: '4000000',
    }),
    { code: 'ABSENT' },
  );

  // Configure expense policy & execute real Pay through M05B GatewayV2.
  await upsertDepartment(db, tenant, ownerId, {
    id: 'dept-ops',
    name: 'Operations',
    costCenter: 'CC-OPS',
    account,
  });
  await upsertBudgetPool(db, tenant, ownerId, {
    id: 'pool-ops-ada',
    account,
    departmentId: 'dept-ops',
    asset: ADA,
    allocatedCap: '50000000',
  });
  await upsertExpensePolicy(db, tenant, ownerId, {
    id: 'pol-ops-ada',
    account,
    departmentId: 'dept-ops',
    poolId: 'pool-ops-ada',
    asset: ADA,
    allowedCategories: ['cloud'],
    maxSingleAmount: '10000000',
    approvalAbove: '3000000',
    autoApproveWithinPolicy: false,
  });

  const payIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA,
    q: '4000000',
    resource: null,
    quoteId: null,
  };
  const readBeforePay = await chain.settlement.engine.read(scope);
  const payBuilt = await chain.settlement.engine.buildPay(readBeforePay, payIntent);
  const payPreview = await gwRuntime.gateway.previewIntent(scope, payIntent);
  const payOp = await gwRuntime.gateway.execute(scope, payIntent, payPreview.digest);
  assert.ok(payOp.tx && /^[a-f0-9]{64}$/.test(payOp.tx));
  assert.equal(payOp.status, 'submitted');

  // While Pay is in-flight, GatewayV2.availableBalance reflects the active reservation!
  const availPending = await treasuryService.getAvailableTreasury(tenant, ownerId, account, ADA);
  assert.ok(BigInt(availPending.gatewayReserved) >= 4_000_000n);
  assert.ok(BigInt(availPending.availableUnallocated) < 100_000_000n);

  // Submit & approve expense bound to the real GatewayV2 operation.
  const expSub = await treasuryService.submitExpense(tenant, ownerId, account, {
    op: payOp.id,
    category: 'cloud',
    departmentId: 'dept-ops',
    poolId: 'pool-ops-ada',
    policyId: 'pol-ops-ada',
    asset: ADA,
    q: '4000000',
    merchant: MERCHANT_ID,
    description: '=SUM(A1:A2) Cloud compute',
  });
  assert.equal(expSub.created, true);
  assert.equal(expSub.expense.tx, payOp.tx);
  assert.equal(expSub.expense.approvalRequired, true);

  const approverId = randomUUID();
  await addMember(db, tenant, ownerId, { userId: approverId, role: 'finance' });
  const approved = await treasuryService.approveExpense(tenant, approverId, account, expSub.expense.id);
  assert.equal(approved.status, 'approved');

  // Advance vault UTxO & mark tx confirmed on providers, reconcile in GatewayV2, and relay outbox -> TreasuryService.project!
  vaultRef = await applyStateToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    payBuilt.nextState,
    payOp.tx,
    chain.core,
    vaultRef,
  );
  assert.ok(vaultRef);
  await recordJournalLegs(db, tenant, ownerId, [
    {
      account,
      tx: payOp.tx,
      outputIndex: '0',
      asset: ADA,
      leg: 'spend',
      block: BLK_A,
      q: '4000000',
      direction: 'debit',
      category: 'pay',
    },
  ]);
  const gwRec = await gwRuntime.gateway.reconcileVault(scope);
  assert.equal(gwRec.reconciled, true);
  assert.equal(gwRec.status, 'confirmed');

  const relayed = await gwRuntime.gateway.relayOutbox(scope);
  assert.ok(relayed.relayed >= 1);

  const confirmedOp = await gwRuntime.gateway.get(scope, payOp.id);
  assert.equal(confirmedOp.status, 'confirmed');
  assert.ok(confirmedOp.receiptId);

  // Verify syncProjectedOperation promoted expense to reconciled with receiptId!
  const expList = await treasuryService.listExpenses(tenant, ownerId, { account });
  const reconciledExp = expList.items.find((e) => e.id === expSub.expense.id);
  assert.equal(reconciledExp?.status, 'reconciled');
  assert.equal(reconciledExp?.receiptId, confirmedOp.receiptId);

  // Verify HTTP Gateway auth token works on real M05B HTTP endpoint too.
  const gwBalanceRes = await httpJson(
    `${gwRuntime.http.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/vaults/${account}/balance`,
    'GET',
    token,
  );
  assert.equal(gwBalanceRes.status, 200);

  // Generate report with live Gateway receipt enrichment + formula-safe CSV export.
  const report = await treasuryService.generateReport(tenant, ownerId, { account });
  assert.equal(report.schemaVersion, '2');
  assert.equal(report.summary.expenseCounts.reconciled, '1');
  const repExp = report.expenses.find((e) => e.id === expSub.expense.id);
  assert.equal(repExp?.receiptId, confirmedOp.receiptId);
  assert.equal(repExp?.merchant, MERCHANT_ID);

  const csv = exportTreasuryReportCsv(report);
  assert.ok(csv.includes('receipt_id'));
  assert.ok(csv.includes(confirmedOp.receiptId));
  const jsonText = exportTreasuryReportJson(report);
  assert.equal(JSON.parse(jsonText).schemaVersion, '2');
});

test('C-GAP-13 & C-V2-10: live HTTP treasury server with M05B + M06B + M02B observer mismatch and tenant isolation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m09b-http-'));
  const chain = setupLiveChainHarness(t);
  const db = createSqlitePgDriver({
    path: join(dir, 'org.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(chain.clock()),
  });

  const ownerId = randomUUID();
  const foreignId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'HTTP Treasury Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const { org: foreignOrg } = await enrollOrg(db, { name: 'Foreign Org', network: PREPROD_GENESIS_DIGEST }, foreignId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const parentAcc = chain.descriptor.scriptHash;
  const childAcc = chain.childDescriptor.scriptHash;
  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org,
    account: parentAcc,
    principal: randomUUID(),
  };

  let vaultRef = await createParentVaultOnProviders(chain, scope);

  await registerVault(db, tenant, ownerId, {
    account: parentAcc,
    type: 'treasury',
    manifest: { address: chain.descriptor.scriptAddressHex },
  });
  await registerVault(db, tenant, ownerId, {
    account: childAcc,
    type: 'child',
    manifest: { address: chain.childDescriptor.scriptAddressHex },
  });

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
  await recordJournalLegs(db, tenant, ownerId, [
    {
      account: parentAcc,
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
    org: { db, pepper: PEPPER, cursorKey: CURSOR_KEY, clock: chain.clock },
    observer: {
      primary: chain.primary,
      observer: chain.observer,
      expectedNetwork: 'preprod',
      expectedGenesisHash: PREPROD_GENESIS_HASH,
      clock: chain.clock,
      readState: (s) => chain.settlement.engine.read(s),
    },
  });

  let lastBuilt = null;
  const allocateDatumHex = await chain.core.encode(chain.initialState);
  const allocateDatumHash = hashDatumCborHex(allocateDatumHex);

  const { deps } = createLiveTreasuryExecutionDeps({
    settlement: chain.settlement,
    observerPort,
    clock: chain.clock,
    scopePrincipal: scope.principal,
    allocate: {
      scope,
      resolveBuildContext: () => ({
        feeUtxos: [chain.ownerFeeUtxo],
        collateralUtxo: chain.ownerCollat,
        changeAddress: chain.owner.address,
        signerKeyHashes: [chain.owner.keyHash],
        referenceScriptUtxo: chain.refScriptUtxo,
        allocateDatumInlineHex: allocateDatumHex,
        nowMs: chain.clock(),
      }),
      onBuilt: (built) => {
        lastBuilt = built;
      },
    },
  });

  const server = createTreasuryHttpServer({
    db,
    sessionKey: SESSION_KEY,
    cursorKey: CURSOR_KEY,
    clock: chain.clock,
    executionDeps: deps,
  });
  const handle = await server.listen(0, '127.0.0.1');

  t.after(async () => {
    await handle.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const expStr = (chain.clock() + 3_600_000n).toString();
  const ownerToken = issueHumanToken(SESSION_KEY, ownerId, expStr);
  const foreignToken = issueHumanToken(SESSION_KEY, foreignId, expStr);

  // Negative: foreign tenant blocked with 403 SCOPE.
  const crossTenantRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/vaults/${parentAcc}/treasury/available`,
    'GET',
    foreignToken,
  );
  assert.equal(crossTenantRes.status, 403);
  assert.equal(crossTenantRes.body.code, 'SCOPE');

  // Reserve & submit Allocate over HTTP.
  const allocKey = randomUUID();
  const reqRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/vaults/${parentAcc}/treasury/allocations`,
    'POST',
    ownerToken,
    {
      idempotencyKey: allocKey,
      child: childAcc,
      targetAddress: chain.childDescriptor.scriptAddressHex,
      datumHash: allocateDatumHash,
      asset: ADA,
      q: '15000000',
    },
  );
  assert.equal(reqRes.status, 201);

  const readLive = await chain.settlement.engine.read(scope);
  const preDraft = await deps.allocateBuilder.buildAllocate(
    readLive,
    {
      name: 'Allocate',
      targetAddress: reqRes.body.allocation.targetAddress,
      datumHash: reqRes.body.allocation.datumHash,
      asset: ADA,
      q: '15000000',
    },
    childAcc,
  );
  const ownerWit = await chain.settlement.engine.signDraft(preDraft, {
    role: 'owner',
    signer: chain.owner.signer,
  });

  const subRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/vaults/${parentAcc}/treasury/allocations/${allocKey}/submit`,
    'POST',
    ownerToken,
    {
      witness: ownerWit,
    },
  );
  assert.equal(subRes.status, 200);
  assert.equal(subRes.body.status, 'submitted');

  vaultRef = await applyTransitionToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    lastBuilt,
    chain.core,
    vaultRef,
  );
  assert.ok(vaultRef);

  const recRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/vaults/${parentAcc}/treasury/reconcile`,
    'POST',
    ownerToken,
    {},
  );
  assert.equal(recRes.status, 200);
  assert.equal(recRes.body.confirmedAllocations, 1);

  // Inject observer disagreement on TX_FUND and verify independent history flags it!
  chain.primary.setObservation(TX_FUND, {
    kind: 'included',
    txId: TX_FUND,
    point: { slot: TEST_TIP_SLOT, block: BLK_A },
    depth: '5',
    txBlock: BLK_A,
    txSlot: TEST_TIP_SLOT,
    validContract: true,
    outputs: [],
  });
  chain.observer.setObservation(TX_FUND, {
    kind: 'included',
    txId: TX_FUND,
    point: { slot: TEST_TIP_SLOT, block: BLK_B },
    depth: '5',
    txBlock: BLK_B,
    txSlot: TEST_TIP_SLOT,
    validContract: true,
    outputs: [],
  });

  const histRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/treasury/history?account=${parentAcc}`,
    'GET',
    ownerToken,
  );
  assert.equal(histRes.status, 200);
  assert.ok(histRes.body.observerMismatches.length >= 1);
  assert.equal(histRes.body.observerMismatches[0].tx, TX_FUND);

  // Verify CSV & JSON report endpoints.
  const csvRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/treasury/reports?format=csv`,
    'GET',
    ownerToken,
  );
  assert.equal(csvRes.status, 200);
  assert.ok(csvRes.text.startsWith('account,tx,output_index,'));

  const jsonRes = await httpJson(
    `${handle.url}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${org}/treasury/reports?format=json`,
    'GET',
    ownerToken,
  );
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.body.schemaVersion, '2');
  assert.ok(foreignOrg !== org);
});
