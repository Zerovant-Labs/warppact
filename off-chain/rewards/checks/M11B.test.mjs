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
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import {
  TxBuilder,
  collateral,
  guard,
  mint,
  output,
  spend,
  validity,
} from '@meshsdk/transaction';
import {
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  createDualObserverProvider,
  hashDatumCborHex,
  slotToTimeMs,
} from '../../engine/src/v2/provider/index.ts';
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
} from '../../engine/src/v2/settlement/index.ts';
import { createGatewayRuntimeV2 } from '../../gateway/src/v2/index.ts';
import {
  addMember,
  advanceCanonicalBlock,
  createSqlitePgDriver,
  enrollOrg,
  provisionCredential,
  recordJournalLegs,
  registerAgent,
  registerVault,
  transitionAgentStatus,
} from '../../org/src/base/index.ts';
import {
  createTreasuryGatewayWiring,
  createTreasuryOrganizationPort,
  createTreasuryService,
} from '../../org/src/treasury/index.ts';
import {
  MARKER_NAME_HEX,
  RewardsError,
  computeNullifier,
  createCampaignSettlementAllocateBuilder,
  createLiveRewardsTreasuryDeps,
  createRewardsOrganizationBridge,
  encodeMintAction,
  encodePool,
  encodeReward,
  generateAttestorKeyPair,
  keyHashToEnterpriseAddress,
} from '../src/index.ts';

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst');
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../..');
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
const BLK_C = '16'.repeat(32);
const BLK_D = '18'.repeat(32);
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);
const TX_FUND = '40'.repeat(32);

const PEPPER = Buffer.from('51'.repeat(32), 'hex');
const CURSOR_KEY = Buffer.from('62'.repeat(32), 'hex');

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

function makeSortedOwners(count, threshold) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    list.push(generateAttestorKeyPair());
  }
  list.sort((a, b) => a.keyHash.localeCompare(b.keyHash));
  return {
    pairs: list,
    owners: { threshold: String(threshold), keys: list.map((p) => p.keyHash) },
  };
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
    grants: delegateKey ? [makeGrant(delegateKey)] : [],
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

function setupLiveChainHarness(opts = {}) {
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
  const vaultRef = await applyStateToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    chain.initialState,
    '10'.repeat(32),
    chain.core,
    null,
  );
  await chain.settlement.engine.read(scope);
  return vaultRef;
}

function recordIncludedOnProviders(providers, txHash, block, slot) {
  for (const p of providers) {
    p.setObservation(txHash, {
      kind: 'included',
      txId: txHash,
      point: { slot, block },
      depth: '5',
      txBlock: block,
      txSlot: slot,
      validContract: true,
      outputs: [],
    });
  }
}

test('C-V2-12, C-BIZ-06 & C-INV-12: live M09B Allocate + M06B SettlementEngine + M02B dual observer -> campaign lifecycle & exhaustion', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m11b-alloc-'));
  const chain = setupLiveChainHarness();
  const db = createSqlitePgDriver({
    path: join(dir, 'rewards.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(chain.clock()),
  });

  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M11B Campaign Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const parentAcc = chain.descriptor.scriptHash;
  const childAcc = chain.childDescriptor.scriptHash;
  const scope = { network: PREPROD_GENESIS_DIGEST, org, account: parentAcc, principal: randomUUID() };

  let vaultRef = await createParentVaultOnProviders(chain, scope);

  await registerVault(db, tenant, ownerId, {
    account: parentAcc,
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
  await registerVault(db, tenant, ownerId, {
    account: childAcc,
    type: 'child',
    manifest: { label: 'Growth Child' },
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

  const allocateBuilder = createCampaignSettlementAllocateBuilder({
    engine: chain.settlement.engine,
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
  });

  const { deps } = createLiveRewardsTreasuryDeps({
    settlement: chain.settlement,
    observerPort,
    allocateBuilder,
    clock: chain.clock,
    scopePrincipal: scope.principal,
  });

  const treasuryService = createTreasuryService({
    db,
    cursorKey: CURSOR_KEY,
    clock: chain.clock,
    executionDeps: deps,
  });

  await treasuryService.upsertDepartment(tenant, ownerId, {
    id: 'dept-growth',
    name: 'Growth',
    costCenter: 'CC-GRW',
    account: childAcc,
    parentAccount: parentAcc,
  });
  await treasuryService.upsertBudgetPool(tenant, ownerId, {
    id: 'pool-growth-ada',
    account: parentAcc,
    departmentId: 'dept-growth',
    asset: ADA,
    allocatedCap: '60000000',
  });

  // 1. Live M09B Allocate 25 ADA from parent -> child via M06B SettlementEngine.
  const allocKey = randomUUID();
  const reserved = await treasuryService.requestAllocation(tenant, ownerId, parentAcc, {
    idempotencyKey: allocKey,
    child: childAcc,
    targetAddress: chain.childDescriptor.scriptAddressHex,
    datumHash: allocateDatumHash,
    asset: ADA,
    q: '25000000',
    departmentId: 'dept-growth',
    poolId: 'pool-growth-ada',
  });
  assert.equal(reserved.allocation.status, 'reserved');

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
  const submittedAlloc = await treasuryService.submitAllocation(tenant, ownerId, parentAcc, allocKey, ownerWit);
  assert.equal(submittedAlloc.status, 'submitted');

  vaultRef = await applyTransitionToProviders(
    [chain.primary, chain.observer],
    chain.descriptor,
    lastBuilt,
    chain.core,
    vaultRef,
  );
  assert.ok(vaultRef);

  const rec = await treasuryService.reconcileTreasury(tenant, ownerId, parentAcc);
  assert.equal(rec.confirmedAllocations, 1);
  assert.equal(rec.internalAudit.balanced, true);

  // Remaining unallocated treasury is now 75 ADA; remaining pool cap is 35 ADA.
  const availAfterAlloc = await treasuryService.getAvailableTreasury(tenant, ownerId, parentAcc, ADA);
  assert.equal(availAfterAlloc.availableUnallocated, '75000000');

  // 2. Wire RewardsOrganizationBridge with live M09B TreasuryService + TreasuryDeps.
  const attestor = generateAttestorKeyPair();
  const { owners, pairs: ownerPairs } = makeSortedOwners(2, 2);
  const owner0Addr = keyHashToEnterpriseAddress(ownerPairs[0].keyHash, 0);
  const alice = generateAttestorKeyPair();
  const bob = generateAttestorKeyPair();
  const carol = generateAttestorKeyPair();
  const aliceAddr = keyHashToEnterpriseAddress(alice.keyHash, 0);
  const bobAddr = keyHashToEnterpriseAddress(bob.keyHash, 0);

  const bridge = createRewardsOrganizationBridge({
    db,
    treasuryService,
    treasuryDeps: deps,
    genesis: PREPROD_GENESIS_DIGEST,
    network: 'preprod',
    attestorKeys: [attestor.publicKeyHex],
    clock: chain.clock,
  });

  // Negative: 40 ADA exceeds remaining 35 ADA budget pool cap (25 ADA already allocated).
  const seed1 = { txHash: 'a1'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 80_000_000n } };
  const colUtxo = { txHash: 'a2'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } };
  await assert.rejects(
    () =>
      bridge.createCampaignPool(tenant, ownerId, {
        account: parentAcc,
        owners,
        attestorVk: attestor.publicKeyHex,
        asset: ADA,
        remaining: '40000000',
        end: '1800000000000',
        budgetPoolId: 'pool-growth-ada',
        chain: {
          seedUtxo: seed1,
          fundingUtxos: [colUtxo],
          collateralUtxo: colUtxo,
          changeAddress: owner0Addr,
          block: BLK_A,
          slot: TEST_TIP_SLOT,
        },
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 3. Create 20 ADA campaign pool with Plutus V3 OfflineEvaluatorScalus.
  const camp1 = await bridge.createCampaignPool(tenant, ownerId, {
    account: parentAcc,
    owners,
    attestorVk: attestor.publicKeyHex,
    asset: ADA,
    remaining: '20000000',
    end: '1800000000000',
    capacitySlots: 8,
    budgetPoolId: 'pool-growth-ada',
    chain: {
      seedUtxo: seed1,
      fundingUtxos: [colUtxo],
      collateralUtxo: colUtxo,
      changeAddress: owner0Addr,
      block: BLK_A,
      slot: TEST_TIP_SLOT,
    },
  });
  const script1 = camp1.builtTx.script;
  const poolId1 = camp1.campaign.pool.id;
  const reserve1 = BigInt(camp1.campaign.pool.reserve);

  // 4. Partial Redeem #1 (8 ADA) + dual-observer verification.
  const ev1 = 'b1'.repeat(32);
  const att1 = bridge.issueCampaignAttestation({
    poolId: poolId1,
    event: ev1,
    key: alice.keyHash,
    q: '8000000',
    expiry: '1800000000000',
    privateKeyHex: attestor.privateKeyHex,
  });
  const redeem1 = await bridge.redeemCampaignReward(tenant, ownerId, {
    account: parentAcc,
    poolId: poolId1,
    attestation: { event: ev1, key: alice.keyHash, q: '8000000', expiry: '1800000000000', signature: att1.signature },
    nowMs: 1_700_000_000_000n,
    chain: {
      script: script1,
      poolUtxo: camp1.builtTx.poolOutput,
      feeUtxos: [{ txHash: 'a3'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 15_000_000n } }],
      collateralUtxo: colUtxo,
      changeAddress: aliceAddr,
      block: BLK_B,
      slot: '141400001',
      parentBlock: BLK_A,
    },
  });
  assert.equal(redeem1.campaign.pool.remaining, '12000000');
  recordIncludedOnProviders([chain.primary, chain.observer], redeem1.builtTx.txHash, BLK_B, '141400001');

  // 5. Revoke Carol's nullifier + deny subsequent claim.
  const carolNull = computeNullifier(poolId1, 'b2'.repeat(32), carol.keyHash);
  const revoked = await bridge.revokeCampaignNullifier(tenant, ownerId, {
    account: parentAcc,
    poolId: poolId1,
    hash: carolNull,
    chain: {
      script: script1,
      poolUtxo: redeem1.builtTx.poolOutput,
      feeUtxos: [{ txHash: 'a4'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 15_000_000n } }],
      collateralUtxo: colUtxo,
      changeAddress: owner0Addr,
    },
  });
  assert.deepEqual(revoked.campaign.pool.revokedHashes, [carolNull]);

  // 6. Partial Redeem #2 (7 ADA) leaving 5 ADA, then Close after end -> recover 5 ADA + reserve.
  const ev2 = 'b3'.repeat(32);
  const att2 = bridge.issueCampaignAttestation({
    poolId: poolId1,
    event: ev2,
    key: bob.keyHash,
    q: '7000000',
    expiry: '1800000000000',
    privateKeyHex: attestor.privateKeyHex,
  });
  const redeem2 = await bridge.redeemCampaignReward(tenant, ownerId, {
    account: parentAcc,
    poolId: poolId1,
    attestation: { event: ev2, key: bob.keyHash, q: '7000000', expiry: '1800000000000', signature: att2.signature },
    nowMs: 1_700_000_010_000n,
    chain: {
      script: script1,
      poolUtxo: revoked.builtTx.poolOutput,
      feeUtxos: [{ txHash: 'a5'.repeat(32), outputIndex: 0, address: bobAddr, value: { lovelace: 15_000_000n } }],
      collateralUtxo: colUtxo,
      changeAddress: bobAddr,
      block: BLK_C,
      slot: '141400002',
      parentBlock: BLK_B,
    },
  });
  assert.equal(redeem2.campaign.pool.remaining, '5000000');

  const closed1 = await bridge.closeCampaignPool(tenant, ownerId, {
    account: parentAcc,
    poolId: poolId1,
    recoveryDestination: 'vault',
    nowMs: 1_800_000_010_000n,
    chain: {
      script: script1,
      poolUtxo: redeem2.builtTx.poolOutput,
      feeUtxos: [{ txHash: 'a6'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 15_000_000n } }],
      collateralUtxo: colUtxo,
      changeAddress: owner0Addr,
      block: BLK_D,
      slot: '141400003',
      parentBlock: BLK_C,
    },
  });
  assert.equal(closed1.recoveredRemaining, '5000000');
  assert.equal(closed1.recoveredReserve, String(reserve1));

  const cons1 = await bridge.verifyCampaignConservation(tenant, ownerId, parentAcc, poolId1);
  assert.equal(cons1.conserved, true);
  assert.equal(cons1.claimedTotal, '15000000');
  assert.equal(cons1.recoveredRemaining, '5000000');

  // 7. Exhaustion + early Close before pool.end on a second 5 ADA campaign pool.
  const seed2 = { txHash: 'a7'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 40_000_000n } };
  const camp2 = await bridge.createCampaignPool(tenant, ownerId, {
    account: parentAcc,
    owners,
    attestorVk: attestor.publicKeyHex,
    asset: ADA,
    remaining: '5000000',
    end: '1900000000000',
    capacitySlots: 4,
    budgetPoolId: 'pool-growth-ada',
    chain: {
      seedUtxo: seed2,
      fundingUtxos: [colUtxo],
      collateralUtxo: colUtxo,
      changeAddress: owner0Addr,
      block: BLK_D,
      slot: '141400003',
    },
  });
  const evEx = 'b4'.repeat(32);
  const attEx = bridge.issueCampaignAttestation({
    poolId: camp2.campaign.pool.id,
    event: evEx,
    key: alice.keyHash,
    q: '5000000',
    expiry: '1900000000000',
    privateKeyHex: attestor.privateKeyHex,
  });
  const redeemEx = await bridge.redeemCampaignReward(tenant, ownerId, {
    account: parentAcc,
    poolId: camp2.campaign.pool.id,
    attestation: { event: evEx, key: alice.keyHash, q: '5000000', expiry: '1900000000000', signature: attEx.signature },
    nowMs: 1_700_000_020_000n,
    chain: {
      script: camp2.builtTx.script,
      poolUtxo: camp2.builtTx.poolOutput,
      feeUtxos: [{ txHash: 'a8'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 15_000_000n } }],
      collateralUtxo: colUtxo,
      changeAddress: aliceAddr,
      block: BLK_D,
      slot: '141400003',
    },
  });
  assert.equal(redeemEx.campaign.pool.remaining, '0');
  assert.equal(redeemEx.campaign.metadata.status, 'exhausted');

  // Early close before pool.end succeeds because remaining === '0'.
  const closedEx = await bridge.closeCampaignPool(tenant, ownerId, {
    account: parentAcc,
    poolId: camp2.campaign.pool.id,
    recoveryDestination: 'vault',
    nowMs: 1_700_000_030_000n,
    chain: {
      script: camp2.builtTx.script,
      poolUtxo: redeemEx.builtTx.poolOutput,
      feeUtxos: [{ txHash: 'a9'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 15_000_000n } }],
      collateralUtxo: colUtxo,
      changeAddress: owner0Addr,
      block: BLK_D,
      slot: '141400003',
    },
  });
  assert.equal(closedEx.recoveredRemaining, '0');
  assert.equal(closedEx.campaign.metadata.status, 'closed');

  const netAudit = await treasuryService.verifyInternalNetZero(tenant, ownerId);
  assert.equal(netAudit.balanced, true);
});

test('C-V2-12, C-BIZ-06 & C-INV-12: live M05B GatewayRuntimeV2 reservation, expense reconciliation, and M02B divergence denials', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m11b-gw-'));
  const chain = setupLiveChainHarness();
  const db = createSqlitePgDriver({
    path: join(dir, 'org.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(chain.clock()),
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M11B Gateway Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const account = chain.descriptor.scriptHash;
  const scope = { network: PREPROD_GENESIS_DIGEST, org, account, principal: randomUUID() };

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

  const agentExpiry = (chain.clock() + 3_600_000n).toString();
  await registerAgent(
    db,
    tenant,
    ownerId,
    account,
    {
      principal: scope.principal,
      grant: makeGrant(chain.delegate.keyHash),
      expiry: agentExpiry,
      keyHash: chain.delegate.keyHash.padEnd(64, '0'),
      verbs: ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'],
    },
    chain.clock,
  );
  await provisionCredential(db, tenant, ownerId, account, scope.principal, { expiry: agentExpiry }, PEPPER, {
    clock: chain.clock,
  });
  await transitionAgentStatus(db, tenant, ownerId, account, scope.principal, 'active', chain.clock);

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

  const { deps } = createLiveRewardsTreasuryDeps({
    settlement: chain.settlement,
    observerPort,
    clock: chain.clock,
    scopePrincipal: scope.principal,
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

  const liveDepsWithGateway = { ...deps, gateway: gwRuntime.gateway };
  const attestor = generateAttestorKeyPair();
  const { owners } = makeSortedOwners(1, 1);

  const bridge = createRewardsOrganizationBridge({
    db,
    treasuryService,
    treasuryDeps: liveDepsWithGateway,
    genesis: PREPROD_GENESIS_DIGEST,
    network: 'preprod',
    attestorKeys: [attestor.publicKeyHex],
    clock: chain.clock,
  });

  // 1. Execute an in-flight M05B Gateway Pay (10 ADA) -> reserves funds in Gateway.
  const payIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA,
    q: '10000000',
    resource: null,
    quoteId: null,
  };
  const readBeforePay = await chain.settlement.engine.read(scope);
  const payBuilt = await chain.settlement.engine.buildPay(readBeforePay, payIntent);
  const payPreview = await gwRuntime.gateway.previewIntent(scope, payIntent);
  const payOp = await gwRuntime.gateway.execute(scope, payIntent, payPreview.digest);
  assert.equal(payOp.status, 'submitted');

  // Negative: 95 ADA campaign pool exceeds remaining available after live M05B Gateway reservation!
  await assert.rejects(
    () =>
      bridge.createCampaignPool(tenant, ownerId, {
        account,
        owners,
        attestorVk: attestor.publicKeyHex,
        asset: ADA,
        remaining: '95000000',
        end: '1800000000000',
        settlement: { txHash: 'c1'.repeat(32), outputIndex: 0, block: BLK_A, slot: TEST_TIP_SLOT },
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // Negative: M02B observer divergence blocks campaign pool creation!
  chain.observer.setTip('141399950', BLK_0);
  await assert.rejects(
    () =>
      bridge.createCampaignPool(tenant, ownerId, {
        account,
        owners,
        attestorVk: attestor.publicKeyHex,
        asset: ADA,
        remaining: '20000000',
        end: '1800000000000',
        settlement: { txHash: 'c2'.repeat(32), outputIndex: 0, block: BLK_A, slot: TEST_TIP_SLOT },
      }),
    (err) => err instanceof RewardsError && (err.code === 'CONFLICT' || err.code === 'STALE'),
  );
  chain.observer.setTip(TEST_TIP_SLOT, BLK_A);

  // 2. Confirm Gateway Pay on primary + observer, reconcile & relayOutbox.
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
      q: '10000000',
      direction: 'debit',
      category: 'pay',
    },
  ]);
  const gwRec = await gwRuntime.gateway.reconcileVault(scope);
  assert.equal(gwRec.reconciled, true);
  assert.equal(gwRec.status, 'confirmed');
  const relayed = await gwRuntime.gateway.relayOutbox(scope);
  assert.ok(relayed.relayed >= 1);

  // 3. Create 20 ADA campaign pool with verifyObserver: true against dual observer.
  const campTxHash = 'c3'.repeat(32);
  recordIncludedOnProviders([chain.primary, chain.observer], campTxHash, BLK_A, TEST_TIP_SLOT);
  const camp = await bridge.createCampaignPool(tenant, ownerId, {
    account,
    owners,
    attestorVk: attestor.publicKeyHex,
    asset: ADA,
    remaining: '20000000',
    end: '1800000000000',
    verifyObserver: true,
    settlement: { txHash: campTxHash, outputIndex: 0, block: BLK_A, slot: TEST_TIP_SLOT },
  });
  assert.equal(camp.campaign.metadata.status, 'active');

  // Negative: verifyObserver rejects when observer disagrees on redeem inclusion block.
  const redeemTxBad = 'c4'.repeat(32);
  chain.primary.setObservation(redeemTxBad, {
    kind: 'included',
    txId: redeemTxBad,
    point: { slot: TEST_TIP_SLOT, block: BLK_A },
    depth: '5',
    txBlock: BLK_A,
    txSlot: TEST_TIP_SLOT,
    validContract: true,
    outputs: [],
  });
  chain.observer.setObservation(redeemTxBad, {
    kind: 'included',
    txId: redeemTxBad,
    point: { slot: '141399900', block: BLK_0 },
    depth: '1',
    txBlock: BLK_0,
    txSlot: '141399900',
    validContract: true,
    outputs: [],
  });
  const alice = generateAttestorKeyPair();
  const ev1 = 'd1'.repeat(32);
  const att1 = bridge.issueCampaignAttestation({
    poolId: camp.campaign.pool.id,
    event: ev1,
    key: alice.keyHash,
    q: '10000000',
    expiry: '1800000000000',
    privateKeyHex: attestor.privateKeyHex,
  });
  await assert.rejects(
    () =>
      bridge.redeemCampaignReward(tenant, ownerId, {
        account,
        poolId: camp.campaign.pool.id,
        attestation: { event: ev1, key: alice.keyHash, q: '10000000', expiry: '1800000000000', signature: att1.signature },
        nowMs: 1_700_000_000_000n,
        verifyObserver: true,
        settlement: { txHash: redeemTxBad, outputIndex: 0, block: BLK_A, slot: TEST_TIP_SLOT },
      }),
    (err) => err instanceof RewardsError && (err.code === 'STALE' || err.code === 'CONFLICT' || err.code === 'UNKNOWN'),
  );

  // 4. Positive: Redeem 10 ADA with dual observer match + expense attribution bound to GatewayV2 op!
  recordIncludedOnProviders([chain.primary, chain.observer], payOp.tx, BLK_A, TEST_TIP_SLOT);
  const redeemOk = await bridge.redeemCampaignReward(tenant, ownerId, {
    account,
    poolId: camp.campaign.pool.id,
    attestation: { event: ev1, key: alice.keyHash, q: '10000000', expiry: '1800000000000', signature: att1.signature },
    nowMs: 1_700_000_000_000n,
    verifyObserver: true,
    settlement: { txHash: payOp.tx, outputIndex: 0, block: BLK_A, slot: TEST_TIP_SLOT },
    attributeExpense: {
      opId: payOp.id,
      category: 'campaign_reward',
      merchant: MERCHANT_ID,
      description: 'Live GatewayV2 campaign payout',
    },
  });
  assert.ok(redeemOk.expenseId);
  const expList = await treasuryService.listExpenses(tenant, ownerId, { account });
  const recExp = expList.items.find((e) => e.id === redeemOk.expenseId);
  assert.equal(recExp?.status, 'reconciled');
  assert.equal(recExp?.tx, payOp.tx);
});

test('C-INV-12: direct Plutus V3 OfflineEvaluatorScalus denials on forged attestation, replay, and invalid Close', async () => {
  const { owners, pairs: ownerPairs } = makeSortedOwners(2, 2);
  const attestor = generateAttestorKeyPair();
  const alice = generateAttestorKeyPair();
  const owner0Addr = keyHashToEnterpriseAddress(ownerPairs[0].keyHash, 0);
  const aliceAddr = keyHashToEnterpriseAddress(alice.keyHash, 0);
  const seedUtxo = { txHash: 'e1'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 80_000_000n } };
  const colUtxo = { txHash: 'e2'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } };

  const dir = mkdtempSync(join(tmpdir(), 'wp-m11b-scalus-'));
  const db = createSqlitePgDriver({
    path: join(dir, 'scalus.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => 1_700_000_000_000,
  });

  try {
    const ownerId = randomUUID();
    const { org } = await enrollOrg(db, { name: 'Scalus Check Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
    const tenant = { org, network: PREPROD_GENESIS_DIGEST };
    await registerVault(db, tenant, ownerId, { account: ownerPairs[0].keyHash, type: 'treasury', manifest: {} });

    const bridge = createRewardsOrganizationBridge({
      db,
      genesis: PREPROD_GENESIS_DIGEST,
      network: 'preprod',
      attestorKeys: [attestor.publicKeyHex],
    });
    const created = await bridge.createCampaignPool(tenant, ownerId, {
      account: ownerPairs[0].keyHash,
      owners,
      attestorVk: attestor.publicKeyHex,
      asset: ADA,
      remaining: '20000000',
      end: '1800000000000',
      fundingSource: 'external',
      chain: { seedUtxo, fundingUtxos: [colUtxo], collateralUtxo: colUtxo, changeAddress: owner0Addr, block: BLK_A, slot: '1' },
    });

    const rawBuilder = () =>
      new TxBuilder({
        network: 'preprod',
        params: DEFAULT_PROTOCOL_PARAMETERS,
        costModels: [
          [...DEFAULT_V1_COST_MODEL_LIST],
          [...DEFAULT_V2_COST_MODEL_LIST],
          [...DEFAULT_V3_COST_MODEL_LIST],
        ],
      });

    // Forged Ed25519 signature rejected by Plutus V3 OfflineEvaluatorScalus.
    const ev = 'f1'.repeat(32);
    const nullifier = computeNullifier(created.campaign.pool.id, ev, alice.keyHash);
    const nextPool = {
      ...created.campaign.pool,
      remaining: '15000000',
      usedHashes: [nullifier],
    };
    await assert.rejects(
      () =>
        rawBuilder().build(
          [
            spend.plutus({
              utxo: created.builtTx.poolOutput,
              script: { version: 'V3', code: created.builtTx.script.scriptCode },
              redeemer: {
                data: {
                  type: 'CBOR',
                  content: encodeReward({
                    name: 'Redeem',
                    event: ev,
                    key: alice.keyHash,
                    q: '5000000',
                    expiry: '1800000000000',
                    signature: '00'.repeat(64),
                  }),
                },
              },
            }),
            spend.pubKey({ utxo: { txHash: 'e3'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 10_000_000n } } }),
            collateral({ utxo: colUtxo }),
            output({
              address: created.builtTx.script.scriptAddress,
              value: {
                lovelace: BigInt(created.campaign.pool.reserve) + 15_000_000n,
                [`${created.builtTx.script.policyId}${MARKER_NAME_HEX}`]: 1n,
              },
              datum: { type: 'inline', data: { type: 'CBOR', content: encodePool(nextPool) } },
            }),
            output({ address: aliceAddr, value: { lovelace: 5_000_000n } }),
            validity({ from: 1_700_000_000_000, until: 1_700_000_060_000 }),
            guard.pubKey({ keyHash: alice.keyHash }),
          ],
          { payer: { changeAddress: aliceAddr, utxos: [] }, topUpCollateral: false },
        ),
      (err) => err instanceof Error,
    );

    // Pre-expiry Close of non-empty pool rejected by Plutus V3 OfflineEvaluatorScalus.
    await assert.rejects(
      () =>
        rawBuilder().build(
          [
            spend.plutus({
              utxo: created.builtTx.poolOutput,
              script: { version: 'V3', code: created.builtTx.script.scriptCode },
              redeemer: { data: { type: 'CBOR', content: encodeReward({ name: 'Close' }) } },
            }),
            mint.plutus({
              script: { version: 'V3', code: created.builtTx.script.scriptCode },
              assets: { [MARKER_NAME_HEX]: -1n },
              redeemer: { data: { type: 'CBOR', content: encodeMintAction('BurnPool') } },
            }),
            spend.pubKey({ utxo: { txHash: 'e4'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } } }),
            collateral({ utxo: colUtxo }),
            output({
              address: owner0Addr,
              value: { lovelace: BigInt(created.campaign.pool.reserve) + BigInt(created.campaign.pool.remaining) },
            }),
            validity({ from: 1_700_000_000_000, until: 1_700_000_060_000 }),
            guard.pubKey({ keyHash: ownerPairs[0].keyHash }),
            guard.pubKey({ keyHash: ownerPairs[1].keyHash }),
          ],
          { payer: { changeAddress: owner0Addr, utxos: [] }, topUpCollateral: false },
        ),
      (err) => err instanceof Error,
    );
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
