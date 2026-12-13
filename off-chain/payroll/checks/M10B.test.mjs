import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
import { createGatewayRuntimeV2 } from '../../gateway/src/v2/index.ts';
import {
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
  upsertBudgetPool,
  upsertDepartment,
} from '../../org/src/treasury/index.ts';
import {
  ADA_ASSET,
  LOCK_NFT_NAME_HEX,
  buildClaimDraft,
  buildCompleteDraft,
  buildContractorConsentMessage,
  buildCreateLockDraft,
  buildReinvestIntentMessage,
  createEd25519KeySigner,
  createPayrollAllocateBuilder,
  createPayrollChainEnv,
  createPayrollLiveTreasuryDeps,
  createPayrollS2DevnetPlan,
  createPayrollTreasuryAdapter,
  deriveCardanoKeyHash,
  derivePayrollScriptInstance,
  encodeClaimActionPlutusDataHex,
  encodeLockPlutusDataHex,
  issueContractorConsentPayload,
  issueReinvestIntentPayload,
  keyHashToEnterpriseAddress,
  loadPayrollBlueprint,
  posixMsToSlot,
  requiredAllocateQuantityForLock,
  signCanonicalEd25519,
  signTxWithEd25519,
  slotToPosixMs,
} from '../index.ts';

const require = createRequire(import.meta.url);
const scalus = require('scalus');
const meshCore = require('@meshsdk/core');
const meshCst = require('@meshsdk/core-cst');

const CHECKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PAYROLL_DIR = path.resolve(CHECKS_DIR, '..');
const REPO_ROOT = path.resolve(PAYROLL_DIR, '../..');
const ON_CHAIN_DIR = path.join(REPO_ROOT, 'on-chain');
const PLUTUS_JSON_PATH = path.join(ON_CHAIN_DIR, 'plutus.json');
const ORG_DB_DIR = path.join(REPO_ROOT, 'off-chain/org/db');

if (!existsSync(PLUTUS_JSON_PATH)) {
  execFileSync('aiken', ['build'], { cwd: ON_CHAIN_DIR, timeout: 60_000 });
}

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

function makeEdKeyPair(networkId = 0) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const pubRaw = spki.subarray(spki.length - 32);
  const publicKeyHex = Buffer.from(pubRaw).toString('hex').toLowerCase();
  const keyHash = deriveCardanoKeyHash(publicKeyHex);
  const { bech32, hex } = keyHashToEnterpriseAddress(keyHash, networkId);
  const signer = createEd25519KeySigner(privateKey, publicKeyHex);
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const digestSigner = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  return {
    publicKey,
    privateKey,
    publicKeyHex,
    keyHash,
    address: bech32,
    addressHex: hex,
    signer,
    digestSigner,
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
      const txId = expectedTxId ?? meshCst.deserializeTx(signedCborHex).getId().toString().toLowerCase();
      submitted.push({ txId, signedCborHex });
      return { outcome: 'ACKNOWLEDGED', txId };
    },
  };
}

function makeInitialState({ ownerKey, merchantAddrHex, feeDestHex, principal = '100000000' }) {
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
          single: '30000000',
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
  const parsed = meshCst.Transaction.fromCbor(meshCst.HexBlob(built.unsignedTxHex));
  const txId = Buffer.from(parsed.getId(), 'hex').toString('hex');
  return applyStateToProviders(providers, descriptor, built.nextState, txId, core, prevVaultRef);
}

function setupLiveChainHarness() {
  let nowMs = TEST_NOW_MS;
  const clock = () => nowMs;

  const owner = makeEdKeyPair(0);
  const delegate = makeEdKeyPair(0);
  const merchant = makeEdKeyPair(0);
  const feeDest = makeEdKeyPair(0);

  const primary = makeStatefulLedgerProvider('primary', 'primary', 'primary-1', clock);
  const observer = makeStatefulLedgerProvider('observer', 'observer', 'observer-1', clock);

  const seedUtxo = {
    ref: `${'01'.repeat(32)}#0`,
    txHash: '01'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '100000000',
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
    lovelace: '150000000',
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
    signer: chain.owner.digestSigner,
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
    signer: chain.owner.digestSigner,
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

function makeEmulatorAndEnv(initialUtxos, slot = 1_000_000) {
  const info = scalus.CardanoInfo.preprod();
  const emulator = scalus.Emulator.create(info, { utxos: initialUtxos, slot });
  const env = createPayrollChainEnv({
    networkName: 'preprod',
    slotConfig: {
      zeroTime: info.slotConfig.zeroTime,
      zeroSlot: info.slotConfig.zeroSlot,
      slotLength: info.slotConfig.slotLength,
      startEpoch: info.slotConfig.zeroEpoch,
      epochLength: info.slotConfig.epochLength,
    },
    params: {
      minFeeA: Number(info.protocolParams.txFeePerByte),
      minFeeB: Number(info.protocolParams.txFeeFixed),
      coinsPerUtxoSize: String(info.protocolParams.utxoCostPerByte),
      maxTxSize: Number(info.protocolParams.maxTxSize),
      maxValSize: Number(info.protocolParams.maxValueSize),
      collateralPercent: Number(info.protocolParams.collateralPercentage),
      maxCollateralInputs: Number(info.protocolParams.maxCollateralInputs),
      priceMem: Number(info.protocolParams.priceMemory),
      priceStep: Number(info.protocolParams.priceSteps),
      maxTxExMem: String(info.protocolParams.maxTxExecutionMemory),
      maxTxExSteps: String(info.protocolParams.maxTxExecutionSteps),
    },
    costModels: [
      info.protocolParams.costModels.PlutusV1,
      info.protocolParams.costModels.PlutusV2,
      info.protocolParams.costModels.PlutusV3,
    ],
    evaluator: {
      evaluateTx: async (txHex) => {
        const res = emulator.evaluateTx(scalus.hexToBytes(txHex));
        return res.map((r) => ({
          tag: r.tag.toUpperCase(),
          index: r.index,
          budget: { mem: Number(r.budget.memory), steps: Number(r.budget.steps) },
        }));
      },
    },
  });
  return { info, emulator, env };
}

function scalusUtxoToHex(u) {
  return Buffer.from(u.toCbor()).toString('hex');
}

function findLargestAdaUtxo(emulator, address) {
  const candidates = emulator
    .getUtxos({ address })
    .filter((u) => u.value.assets.length === 0)
    .sort((a, b) => (b.value.coin > a.value.coin ? 1 : -1));
  assert.ok(candidates.length >= 1, `Expected at least 1 ADA-only UTxO at ${address}`);
  return candidates[0];
}

function pickFeeAndCollateral(emulator, address, excludeRefs = new Set()) {
  const adaOnly = emulator
    .getUtxos({ address })
    .filter((u) => u.value.assets.length === 0 && !excludeRefs.has(`${u.txHash}#${u.outputIndex}`))
    .sort((a, b) => (b.value.coin > a.value.coin ? 1 : -1));
  assert.ok(adaOnly.length >= 2, `Expected >= 2 ADA UTxOs for fee+collateral at ${address}`);
  return {
    feeUtxo: adaOnly[0],
    collateralUtxo: adaOnly[1],
  };
}

function signConsentEd25519(lock, ben, stateVersion, nowMs, overrides = {}) {
  const payload = issueContractorConsentPayload({
    lock,
    network: PREPROD_GENESIS_DIGEST,
    stateVersion,
    issuedAtMs: String(nowMs),
    expiresAtMs: String(BigInt(nowMs) + 600_000n),
    ...overrides,
  });
  const encoded = buildContractorConsentMessage(payload);
  const signatureHex = signCanonicalEd25519(encoded.bytes, ben.privateKey);
  return {
    payload,
    proof: {
      scheme: 'ed25519',
      publicKeyHex: ben.publicKeyHex,
      signatureHex,
    },
  };
}

function signReinvestEd25519(lock, ben, q, target, targetKind, nowMs, overrides = {}) {
  const intent = issueReinvestIntentPayload({
    lock,
    network: PREPROD_GENESIS_DIGEST,
    intentId: overrides.intentId ?? randomUUID(),
    claimOpId: overrides.claimOpId ?? randomUUID(),
    q: String(q),
    target,
    targetKind,
    issuedAtMs: String(nowMs),
    expiresAtMs: String(BigInt(nowMs) + 600_000n),
    ...overrides,
  });
  const encoded = buildReinvestIntentMessage(intent);
  const signatureHex = signCanonicalEd25519(encoded.bytes, ben.privateKey);
  return {
    intent,
    proof: {
      scheme: 'ed25519',
      publicKeyHex: ben.publicKeyHex,
      signatureHex,
    },
  };
}

function buildLinearLock({ id, lockerKey, beneficiaryKey, total, startMs, cliffMs, endMs, reserve = '2000000' }) {
  return {
    id,
    lockerOwners: { keys: [lockerKey], threshold: '1' },
    beneficiaryKey,
    asset: ADA_ASSET,
    total: String(total),
    claimed: '0',
    start: String(startMs),
    cliff: String(cliffMs),
    end: String(endMs),
    steps: [],
    reserve: String(reserve),
  };
}

test('C-V2-11 & C-BIZ-04: Live M09B TreasuryService + M06B SettlementEngine Allocate + M02B DualObserver + Plutus V3 Emulator lifecycle', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wp-m10b-live-'));
  const chain = setupLiveChainHarness();
  const db = createSqlitePgDriver({
    path: path.join(dir, 'org.sqlite'),
    migrationsDir: ORG_DB_DIR,
    clock: () => Number(chain.clock()),
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M10B Live Payroll Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const parentAcc = chain.descriptor.scriptHash;
  const childAcc = chain.childDescriptor.scriptHash;
  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org,
    account: parentAcc,
    principal: randomUUID(),
  };

  await createParentVaultOnProviders(chain, scope);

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
      asset: ADA_ASSET,
      leg: 'principal',
      block: BLK_A,
      q: '100000000',
      direction: 'credit',
      category: 'fund',
    },
  ]);

  await upsertDepartment(db, tenant, ownerId, {
    id: 'dept-payroll',
    name: 'Engineering Payroll',
    costCenter: 'CC-PAY',
    account: childAcc,
    parentAccount: parentAcc,
  });
  await upsertBudgetPool(db, tenant, ownerId, {
    id: 'pool-payroll-ada',
    account: parentAcc,
    departmentId: 'dept-payroll',
    asset: ADA_ASSET,
    allocatedCap: '60000000',
  });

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

  // Set up Plutus V3 Emulator for payroll script execution.
  const locker = chain.owner;
  const ben = makeEdKeyPair(0);
  const startSlot = 1_000_000;
  const initUtxos = [
    new scalus.Utxo('31'.repeat(32), 0, locker.address, new scalus.Value(80_000_000n)),
    new scalus.Utxo('32'.repeat(32), 0, locker.address, new scalus.Value(10_000_000n)),
    new scalus.Utxo('35'.repeat(32), 0, locker.address, new scalus.Value(10_000_000n)),
    new scalus.Utxo('33'.repeat(32), 0, ben.address, new scalus.Value(25_000_000n)),
    new scalus.Utxo('34'.repeat(32), 0, ben.address, new scalus.Value(10_000_000n)),
  ];
  const { emulator, env } = makeEmulatorAndEnv(initUtxos, startSlot);
  const blueprint = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const seedUtxo = findLargestAdaUtxo(emulator, locker.address);
  const script = derivePayrollScriptInstance({
    genesis32: PREPROD_GENESIS_HASH,
    seedTxHash: seedUtxo.txHash,
    seedOutputIndex: seedUtxo.outputIndex,
    networkId: 0,
    blueprint,
  });

  const startMs = BigInt(slotToPosixMs(startSlot, env.slotConfig));
  const endMs = startMs + 10_000n * 1000n;
  const lock = buildLinearLock({
    id: 'a1'.repeat(32),
    lockerKey: locker.keyHash,
    beneficiaryKey: ben.keyHash,
    total: 20_000_000n,
    startMs,
    cliffMs: startMs + 2_000n * 1000n,
    endMs,
    reserve: 2_000_000n,
  });

  const lockDatumHex = encodeLockPlutusDataHex(lock);
  const lockRef = `${seedUtxo.txHash}#${seedUtxo.outputIndex}`;
  const signedConsentStale = signConsentEd25519(lock, ben, '1', chain.clock(), { nonce: '09'.repeat(32) });
  const signedConsent = signConsentEd25519(lock, ben, '1', chain.clock(), { nonce: '10'.repeat(32) });

  const payrollBuilder = createPayrollAllocateBuilder({
    resolvePlan: (_action, _child, readLive) => ({
      lock,
      script,
      env,
      changeAddress: locker.address,
      collateralUtxo: scalusUtxoToHex(seedUtxo),
      lockerSignerKeyHashes: [locker.keyHash],
      mode: 'SettlementAllocate',
      consent: {
        network: PREPROD_GENESIS_DIGEST,
        consent: signedConsent.payload,
        proof: signedConsent.proof,
        nowMs: String(chain.clock()),
        expectedStateVersion: readLive.state.version,
      },
      settlementAllocate: {
        engine: chain.settlement.engine,
        scope,
        context: {
          feeUtxos: [chain.ownerFeeUtxo],
          collateralUtxo: chain.ownerCollat,
          changeAddress: chain.owner.address,
          signerKeyHashes: [chain.owner.keyHash],
          referenceScriptUtxo: chain.refScriptUtxo,
          allocateDatumInlineHex: lockDatumHex,
          nowMs: chain.clock(),
        },
      },
    }),
  });

  const treasuryService = createTreasuryService({
    db,
    cursorKey: CURSOR_KEY,
    clock: chain.clock,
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
          signer: chain.delegate.digestSigner,
        });
      },
    },
    dataDir: path.join(dir, 'gw-vaults'),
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

  const adapter = createPayrollTreasuryAdapter({
    db,
    service: treasuryService,
    liveDeps: {
      settlement: chain.settlement,
      observerPort,
      gateway: gwRuntime.gateway,
      payrollAllocateBuilder: payrollBuilder,
      clock: chain.clock,
      scopePrincipal: scope.principal,
    },
  });

  // Negative: observer tip lag / disagreement blocks reserveAuthorizedSchedule with STALE.
  chain.observer.setReady(false);
  chain.observer.setTip('141399000', BLK_0);
  await assert.rejects(
    adapter.reserveAuthorizedSchedule({
      tenant,
      actorUserId: ownerId,
      account: childAcc,
      parentAccount: parentAcc,
      idempotencyKey: randomUUID(),
      lock,
      script,
      consent: {
        network: PREPROD_GENESIS_DIGEST,
        payload: signedConsentStale.payload,
        proof: signedConsentStale.proof,
        nowMs: String(chain.clock()),
        expectedStateVersion: '1',
      },
    }),
    { code: 'STALE' },
  );
  chain.observer.setReady(true);
  chain.observer.setTip(TEST_TIP_SLOT, BLK_A);

  // 1. Reserve 22 ADA (20 principal + 2 reserve) via live M09B TreasuryService.
  const idempotencyKey = randomUUID();
  const reserved = await adapter.reserveAuthorizedSchedule({
    tenant,
    actorUserId: ownerId,
    account: childAcc,
    parentAccount: parentAcc,
    idempotencyKey,
    lock,
    script,
    consent: {
      network: PREPROD_GENESIS_DIGEST,
      payload: signedConsent.payload,
      proof: signedConsent.proof,
      nowMs: String(chain.clock()),
      expectedStateVersion: '1',
    },
    allocation: {
      departmentId: 'dept-payroll',
      poolId: 'pool-payroll-ada',
    },
    nowMs: String(chain.clock()),
  });
  assert.equal(reserved.created, true);
  assert.equal(reserved.schedule.status, 'reserved');
  assert.equal(reserved.availableBefore, '100000000');
  assert.equal(reserved.availableAfter, '78000000');

  // 2. Build live M06B Allocate draft through createPayrollAllocateBuilder -> createSettlementAllocateBuilder.
  const readLive = await chain.settlement.engine.read(scope);
  const allocateDraft = await payrollBuilder.buildAllocate(
    readLive,
    {
      name: 'Allocate',
      targetAddress: script.lockAddressHex,
      datumHash: reserved.allocation.datumHash,
      asset: ADA_ASSET,
      q: requiredAllocateQuantityForLock(lock),
    },
    childAcc,
  );
  const builtSettlement = payrollBuilder.getBuiltSettlementByBodyHash(allocateDraft.bodyHash);
  assert.ok(builtSettlement && builtSettlement.unsignedTxHex.length > 0);
  const ownerWit = await chain.settlement.engine.signDraft(allocateDraft, {
    role: 'owner',
    signer: chain.owner.digestSigner,
  });

  // Negative: mismatched witness bodyHash rejected with CONFLICT.
  await assert.rejects(
    adapter.submitAuthorizedAllocation({
      tenant,
      actorUserId: ownerId,
      lockId: lock.id,
      witness: { bodyHash: 'ff'.repeat(32), witnessSetHex: ownerWit.witnessSetHex },
    }),
    { code: 'CONFLICT' },
  );

  // 3. Submit M06B Allocate via adapter.submitAuthorizedAllocation -> TreasuryService.submitAllocation.
  const submitted = await adapter.submitAuthorizedAllocation({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    witness: ownerWit,
    nowMs: String(chain.clock()),
  });
  assert.equal(submitted.allocation.status, 'submitted');
  assert.equal(submitted.schedule.status, 'submitted');
  assert.ok(submitted.allocation.tx && /^[a-f0-9]{64}$/.test(submitted.allocation.tx));

  // 4. Execute Plutus V3 CreateLock on scalus.Emulator.
  const { collateralUtxo: lockerCollat } = pickFeeAndCollateral(
    emulator,
    locker.address,
    new Set([lockRef]),
  );
  const createDraft = await buildCreateLockDraft({
    script,
    lock,
    fundingUtxos: [scalusUtxoToHex(seedUtxo)],
    collateralUtxo: scalusUtxoToHex(lockerCollat),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    env,
  });
  const signedCreate = await signTxWithEd25519(createDraft.txHex, [locker.signer]);
  const resCreate = emulator.submitTx(scalus.hexToBytes(signedCreate));
  assert.equal(resCreate.isSuccess, true, JSON.stringify(resCreate));
  const createTxId = createDraft.txHash;

  // Advance canonical block in DB and record observation on primary ONLY first -> negative M02B observer mismatch.
  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_B,
    parent: BLK_A,
    slot: String(BigInt(TEST_TIP_SLOT) + 10n),
  });
  chain.primary.setObservation(createTxId, {
    kind: 'included',
    txId: createTxId,
    point: { slot: String(BigInt(TEST_TIP_SLOT) + 10n), block: BLK_B },
    depth: '5',
    txBlock: BLK_B,
    txSlot: String(BigInt(TEST_TIP_SLOT) + 10n),
    validContract: true,
    outputs: [],
  });
  chain.observer.setObservation(createTxId, {
    kind: 'included',
    txId: createTxId,
    point: { slot: String(BigInt(TEST_TIP_SLOT) + 10n), block: BLK_C },
    depth: '5',
    txBlock: BLK_C,
    txSlot: String(BigInt(TEST_TIP_SLOT) + 10n),
    validContract: true,
    outputs: [],
  });
  await assert.rejects(
    adapter.recordFundedLock({
      tenant,
      actorUserId: ownerId,
      lockId: lock.id,
      txHash: createTxId,
      outputIndex: 0,
      block: BLK_B,
    }),
    { code: 'UNKNOWN' },
  );

  // Sync observer and record funded lock -> succeeds!
  chain.observer.setObservation(createTxId, {
    kind: 'included',
    txId: createTxId,
    point: { slot: String(BigInt(TEST_TIP_SLOT) + 10n), block: BLK_B },
    depth: '5',
    txBlock: BLK_B,
    txSlot: String(BigInt(TEST_TIP_SLOT) + 10n),
    validContract: true,
    outputs: [],
  });
  const funded = await adapter.recordFundedLock({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    txHash: createTxId,
    outputIndex: 0,
    block: BLK_B,
    nowMs: String(chain.clock()),
  });
  assert.equal(funded.status, 'active');

  // 5. Partial Claim (10 ADA at day 5) on scalus.Emulator.
  const midSlot = startSlot + 5_000;
  emulator.setSlot(midSlot);
  const lockUtxos1 = emulator.getUtxos({ address: script.lockAddress });
  assert.equal(lockUtxos1.length, 1);
  const benFunds1 = pickFeeAndCollateral(emulator, ben.address);
  const partialClaimDraft = await buildClaimDraft({
    script,
    lock,
    lockUtxo: scalusUtxoToHex(lockUtxos1[0]),
    claimQ: '10000000',
    feeUtxos: [scalusUtxoToHex(benFunds1.feeUtxo)],
    collateralUtxo: scalusUtxoToHex(benFunds1.collateralUtxo),
    validAfterSlot: midSlot,
    validUntilSlot: midSlot + 100,
    changeAddress: ben.address,
    env,
  });
  const signedPartial = await signTxWithEd25519(partialClaimDraft.txHex, [ben.signer]);
  const resPartial = emulator.submitTx(scalus.hexToBytes(signedPartial));
  assert.equal(resPartial.isSuccess, true, JSON.stringify(resPartial));
  const partialTxId = partialClaimDraft.txHash;

  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_C,
    parent: BLK_B,
    slot: String(BigInt(TEST_TIP_SLOT) + 20n),
  });
  const afterPartial = await adapter.recordClaimSettlement({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    action: { name: 'Claim', q: '10000000' },
    inputRef: `${createTxId}#0`,
    txHash: partialTxId,
    nextLockRef: `${partialTxId}#0`,
    block: BLK_C,
    lowerMs: partialClaimDraft.effectiveLowerMs,
  });
  assert.equal(afterPartial.status, 'partially-claimed');
  assert.equal(afterPartial.lock.claimed, '10000000');

  // 6. Final Claim (10 ADA at end) burning -1 LOCK NFT & returning 2 ADA reserve on scalus.Emulator.
  const endSlot = startSlot + 10_050;
  emulator.setSlot(endSlot);
  const lockUtxos2 = emulator.getUtxos({ address: script.lockAddress });
  assert.equal(lockUtxos2.length, 1);
  const benFunds2 = pickFeeAndCollateral(emulator, ben.address);
  const finalClaimDraft = await buildClaimDraft({
    script,
    lock: afterPartial.lock,
    lockUtxo: scalusUtxoToHex(lockUtxos2[0]),
    claimQ: '10000000',
    feeUtxos: [scalusUtxoToHex(benFunds2.feeUtxo)],
    collateralUtxo: scalusUtxoToHex(benFunds2.collateralUtxo),
    validAfterSlot: endSlot,
    validUntilSlot: endSlot + 100,
    changeAddress: ben.address,
    env,
  });
  const signedFinal = await signTxWithEd25519(finalClaimDraft.txHex, [ben.signer]);
  const resFinal = emulator.submitTx(scalus.hexToBytes(signedFinal));
  assert.equal(resFinal.isSuccess, true, JSON.stringify(resFinal));
  const finalTxId = finalClaimDraft.txHash;
  assert.equal(emulator.getUtxos({ address: script.lockAddress }).length, 0);

  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_D,
    parent: BLK_C,
    slot: String(BigInt(TEST_TIP_SLOT) + 30n),
  });
  const completed = await adapter.recordClaimSettlement({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    action: { name: 'Claim', q: '10000000' },
    inputRef: `${partialTxId}#0`,
    txHash: finalTxId,
    nextLockRef: null,
    block: BLK_D,
    lowerMs: finalClaimDraft.effectiveLowerMs,
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.lock.claimed, '20000000');

  // 7. Reconcile via TreasuryService + verify S2 plan contract.
  const synced = await adapter.syncAndReconcileTreasuryService({
    tenant,
    actorUserId: ownerId,
    account: childAcc,
    parentAccount: parentAcc,
    cursorKey: CURSOR_KEY,
  });
  assert.equal(synced.payrollReconciliation.matched, true);
  assert.equal(synced.payrollReconciliation.activeLocksCount, 0);
  assert.equal(synced.payrollReconciliation.completedLocksCount, 1);
  assert.equal(synced.payrollReconciliation.internalNetZero.balanced, true);
  assert.ok(synced.reportCsv.includes('allocate'));
  const parsedReport = JSON.parse(synced.reportJson);
  assert.equal(parsedReport.summary.internalAudit.balanced, true);

  const s2Plan = createPayrollS2DevnetPlan({
    genesis32: PREPROD_GENESIS_HASH,
    lock,
    partialClaimQ: '10000000',
  });
  assert.equal(s2Plan.milestone, 'M10B');
  assert.equal(s2Plan.scenario, 'S2');
  assert.equal(s2Plan.steps.some((s) => s.requiresBurnNft), true);
});

test('C-BIZ-05: Live M05B Gateway reservation limits + pre-funding consent + separate signed reinvest intent on Emulator', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wp-m10b-gw-'));
  const chain = setupLiveChainHarness();
  const db = createSqlitePgDriver({
    path: path.join(dir, 'org.sqlite'),
    migrationsDir: ORG_DB_DIR,
    clock: () => Number(chain.clock()),
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M10B Gateway Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const account = chain.descriptor.scriptHash;
  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org,
    account,
    principal: randomUUID(),
  };

  await createParentVaultOnProviders(chain, scope);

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
  await provisionCredential(
    db,
    tenant,
    ownerId,
    account,
    scope.principal,
    { expiry: agentExpiry },
    PEPPER,
    { clock: chain.clock },
  );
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
      asset: ADA_ASSET,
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

  const treasuryService = createTreasuryService({
    db,
    cursorKey: CURSOR_KEY,
    clock: chain.clock,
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
          signer: chain.delegate.digestSigner,
        });
      },
    },
    dataDir: path.join(dir, 'gw-vaults'),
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

  // Wire gateway with a hold simulation via gateway port wrapper to verify live M05B gateway reservation deduction.
  let simulatedGatewayReserved = '30000000';
  const gatewayPort = {
    get: (s, tx) => gwRuntime.gateway.get(s, tx),
    receipt: (s, id) => gwRuntime.gateway.receipt(s, id),
    async availableBalance(s, asset) {
      const liveBal = await gwRuntime.gateway.availableBalance(s, asset);
      const reservedSum = BigInt(liveBal.reserved) + BigInt(simulatedGatewayReserved);
      return {
        confirmed: liveBal.confirmed,
        reserved: String(reservedSum),
        available: String(BigInt(liveBal.confirmed) > reservedSum ? BigInt(liveBal.confirmed) - reservedSum : 0n),
      };
    },
  };

  const adapter = createPayrollTreasuryAdapter({
    db,
    service: treasuryService,
    liveDeps: {
      settlement: chain.settlement,
      observerPort,
      gateway: gatewayPort,
      clock: chain.clock,
      scopePrincipal: scope.principal,
    },
  });

  const locker = chain.owner;
  const ben = makeEdKeyPair(0);
  const startSlot = 1_000_000;
  const initUtxos = [
    new scalus.Utxo('41'.repeat(32), 0, locker.address, new scalus.Value(90_000_000n)),
    new scalus.Utxo('42'.repeat(32), 0, locker.address, new scalus.Value(10_000_000n)),
    new scalus.Utxo('45'.repeat(32), 0, locker.address, new scalus.Value(10_000_000n)),
    new scalus.Utxo('43'.repeat(32), 0, ben.address, new scalus.Value(25_000_000n)),
    new scalus.Utxo('44'.repeat(32), 0, ben.address, new scalus.Value(10_000_000n)),
  ];
  const { emulator, env } = makeEmulatorAndEnv(initUtxos, startSlot);
  const blueprint = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const seedUtxo = findLargestAdaUtxo(emulator, locker.address);
  const script = derivePayrollScriptInstance({
    genesis32: PREPROD_GENESIS_HASH,
    seedTxHash: seedUtxo.txHash,
    seedOutputIndex: seedUtxo.outputIndex,
    networkId: 0,
    blueprint,
  });

  const startMs = BigInt(slotToPosixMs(startSlot, env.slotConfig));
  const oversizedLock = buildLinearLock({
    id: 'b1'.repeat(32),
    lockerKey: locker.keyHash,
    beneficiaryKey: ben.keyHash,
    total: 75_000_000n,
    startMs,
    cliffMs: startMs,
    endMs: startMs + 10_000n * 1000n,
    reserve: 2_000_000n,
  });
  const oversizedConsent = signConsentEd25519(oversizedLock, ben, '0', chain.clock(), { nonce: '20'.repeat(32) });

  // Negative: 75 + 2 = 77 ADA exceeds 100 - 30 (gatewayReserved) = 70 ADA available -> POLICY.
  await assert.rejects(
    adapter.reserveAuthorizedSchedule({
      tenant,
      actorUserId: ownerId,
      account,
      idempotencyKey: randomUUID(),
      lock: oversizedLock,
      script,
      consent: {
        network: PREPROD_GENESIS_DIGEST,
        payload: oversizedConsent.payload,
        proof: oversizedConsent.proof,
        nowMs: String(chain.clock()),
        expectedStateVersion: '0',
      },
    }),
    { code: 'POLICY' },
  );

  // Release simulated gateway hold and reserve 20 ADA schedule.
  simulatedGatewayReserved = '0';
  const lock = buildLinearLock({
    id: 'b2'.repeat(32),
    lockerKey: locker.keyHash,
    beneficiaryKey: ben.keyHash,
    total: 20_000_000n,
    startMs,
    cliffMs: startMs,
    endMs: startMs + 10_000n * 1000n,
    reserve: 2_000_000n,
  });
  const consent = signConsentEd25519(lock, ben, '0', chain.clock(), { nonce: '21'.repeat(32) });

  // Negative: stale stateVersion in consent -> CONFLICT.
  await assert.rejects(
    adapter.reserveAuthorizedSchedule({
      tenant,
      actorUserId: ownerId,
      account,
      idempotencyKey: randomUUID(),
      lock,
      script,
      consent: {
        network: PREPROD_GENESIS_DIGEST,
        payload: consent.payload,
        proof: consent.proof,
        nowMs: String(chain.clock()),
        expectedStateVersion: '99',
      },
    }),
    { code: 'CONFLICT' },
  );

  await adapter.reserveAuthorizedSchedule({
    tenant,
    actorUserId: ownerId,
    account,
    idempotencyKey: randomUUID(),
    lock,
    script,
    consent: {
      network: PREPROD_GENESIS_DIGEST,
      payload: consent.payload,
      proof: consent.proof,
      nowMs: String(chain.clock()),
      expectedStateVersion: '0',
    },
    nowMs: String(chain.clock()),
  });

  // Fund and partially claim on Emulator, then verify separate signed ReinvestIntent executes.
  const { collateralUtxo: lockerCollat } = pickFeeAndCollateral(
    emulator,
    locker.address,
    new Set([`${seedUtxo.txHash}#${seedUtxo.outputIndex}`]),
  );
  const createDraft = await buildCreateLockDraft({
    script,
    lock,
    fundingUtxos: [scalusUtxoToHex(seedUtxo)],
    collateralUtxo: scalusUtxoToHex(lockerCollat),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    env,
  });
  const resCreate2 = emulator.submitTx(scalus.hexToBytes(await signTxWithEd25519(createDraft.txHex, [locker.signer])));
  assert.equal(resCreate2.isSuccess, true, JSON.stringify(resCreate2));
  const createTxId = createDraft.txHash;
  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_B,
    parent: BLK_A,
    slot: String(BigInt(TEST_TIP_SLOT) + 10n),
  });
  await adapter.recordFundedLock({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    txHash: createTxId,
    outputIndex: 0,
    block: BLK_B,
  });

  const midSlot = startSlot + 5_000;
  emulator.setSlot(midSlot);
  const lockUtxo = emulator.getUtxos({ address: script.lockAddress })[0];
  const benFunds = pickFeeAndCollateral(emulator, ben.address);
  const claimDraft = await buildClaimDraft({
    script,
    lock,
    lockUtxo: scalusUtxoToHex(lockUtxo),
    claimQ: '10000000',
    feeUtxos: [scalusUtxoToHex(benFunds.feeUtxo)],
    collateralUtxo: scalusUtxoToHex(benFunds.collateralUtxo),
    validAfterSlot: midSlot,
    validUntilSlot: midSlot + 100,
    changeAddress: ben.address,
    env,
  });
  const resClaim2 = emulator.submitTx(scalus.hexToBytes(await signTxWithEd25519(claimDraft.txHex, [ben.signer])));
  assert.equal(resClaim2.isSuccess, true, JSON.stringify(resClaim2));
  const claimTxId = claimDraft.txHash;
  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_C,
    parent: BLK_B,
    slot: String(BigInt(TEST_TIP_SLOT) + 20n),
  });
  await adapter.recordClaimSettlement({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    action: { name: 'Claim', q: '10000000' },
    inputRef: `${createTxId}#0`,
    txHash: claimTxId,
    nextLockRef: `${claimTxId}#0`,
    block: BLK_C,
    lowerMs: claimDraft.effectiveLowerMs,
  });

  // Negative: reinvest using consent nonce is rejected.
  const badReinvest = signReinvestEd25519(lock, ben, '5000000', account, 'vault', chain.clock(), { nonce: '21'.repeat(32) });
  const benSource = findLargestAdaUtxo(emulator, ben.address);
  await assert.rejects(
    adapter.executeReinvestFromClaimed({
      tenant,
      actorUserId: ownerId,
      lockId: lock.id,
      script,
      env,
      network: PREPROD_GENESIS_DIGEST,
      intent: badReinvest.intent,
      proof: badReinvest.proof,
      nowMs: String(chain.clock()),
      sourceUtxos: [scalusUtxoToHex(benSource)],
      targetAddress: chain.descriptor.scriptAddress,
      changeAddress: ben.address,
    }),
    { code: 'POLICY' },
  );

  // Positive: fresh signed ReinvestIntent succeeds on Emulator and records history.
  const goodReinvest = signReinvestEd25519(
    lock,
    ben,
    '5000000',
    chain.descriptor.scriptAddressHex,
    'address',
    chain.clock(),
    { nonce: '22'.repeat(32) },
  );
  const preReinvest = await adapter.executeReinvestFromClaimed({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    script,
    env,
    network: PREPROD_GENESIS_DIGEST,
    intent: goodReinvest.intent,
    proof: goodReinvest.proof,
    nowMs: String(chain.clock()),
    sourceUtxos: [scalusUtxoToHex(benSource)],
    targetAddress: chain.descriptor.scriptAddress,
    changeAddress: ben.address,
  });
  const resReinvest = emulator.submitTx(
    scalus.hexToBytes(await signTxWithEd25519(preReinvest.draft.txHex, [ben.signer])),
  );
  assert.equal(resReinvest.isSuccess, true, JSON.stringify(resReinvest));
  const reinvestTxId = preReinvest.draft.txHash;
  const recorded = await adapter.executeReinvestFromClaimed({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
    script,
    env,
    network: PREPROD_GENESIS_DIGEST,
    intent: goodReinvest.intent,
    proof: goodReinvest.proof,
    nowMs: String(chain.clock()),
    sourceUtxos: [scalusUtxoToHex(benSource)],
    targetAddress: chain.descriptor.scriptAddress,
    changeAddress: ben.address,
    txHash: reinvestTxId,
    block: BLK_C,
  });
  assert.equal(recorded.schedule.reinvestHistory.length, 1);
  assert.equal(recorded.schedule.reinvestHistory[0].tx, reinvestTxId);
});

test('C-INV-11: Zero early cancellation bypass across M09B TreasuryService + M06B + Plutus V3 Emulator', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wp-m10b-inv11-'));
  const chain = setupLiveChainHarness();
  const db = createSqlitePgDriver({
    path: path.join(dir, 'org.sqlite'),
    migrationsDir: ORG_DB_DIR,
    clock: () => Number(chain.clock()),
  });

  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const ownerId = randomUUID();
  const { org } = await enrollOrg(db, { name: 'M10B Inv11 Org', network: PREPROD_GENESIS_DIGEST }, ownerId);
  const tenant = { org, network: PREPROD_GENESIS_DIGEST };
  const parentAcc = chain.descriptor.scriptHash;
  const childAcc = chain.childDescriptor.scriptHash;
  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org,
    account: parentAcc,
    principal: randomUUID(),
  };

  await createParentVaultOnProviders(chain, scope);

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
      asset: ADA_ASSET,
      leg: 'principal',
      block: BLK_A,
      q: '100000000',
      direction: 'credit',
      category: 'fund',
    },
  ]);

  const treasuryService = createTreasuryService({
    db,
    cursorKey: CURSOR_KEY,
    clock: chain.clock,
  });
  const adapter = createPayrollTreasuryAdapter({
    db,
    service: treasuryService,
    liveDeps: {
      settlement: chain.settlement,
      clock: chain.clock,
      scopePrincipal: scope.principal,
    },
  });

  const locker = chain.owner;
  const ben = makeEdKeyPair(0);
  const startSlot = 1_000_000;
  const initUtxos = [
    new scalus.Utxo('51'.repeat(32), 0, locker.address, new scalus.Value(80_000_000n)),
    new scalus.Utxo('52'.repeat(32), 0, locker.address, new scalus.Value(10_000_000n)),
    new scalus.Utxo('55'.repeat(32), 0, locker.address, new scalus.Value(10_000_000n)),
    new scalus.Utxo('53'.repeat(32), 0, ben.address, new scalus.Value(25_000_000n)),
    new scalus.Utxo('54'.repeat(32), 0, ben.address, new scalus.Value(10_000_000n)),
  ];
  const { emulator, env } = makeEmulatorAndEnv(initUtxos, startSlot);
  const blueprint = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const seedUtxo = findLargestAdaUtxo(emulator, locker.address);
  const script = derivePayrollScriptInstance({
    genesis32: PREPROD_GENESIS_HASH,
    seedTxHash: seedUtxo.txHash,
    seedOutputIndex: seedUtxo.outputIndex,
    networkId: 0,
    blueprint,
  });

  const startMs = BigInt(slotToPosixMs(startSlot, env.slotConfig));
  const endMs = startMs + 10_000n * 1000n;
  const lock = buildLinearLock({
    id: 'c1'.repeat(32),
    lockerKey: locker.keyHash,
    beneficiaryKey: ben.keyHash,
    total: 15_000_000n,
    startMs,
    cliffMs: startMs + 2_000n * 1000n,
    endMs,
    reserve: 2_000_000n,
  });
  const consent = signConsentEd25519(lock, ben, '0', chain.clock(), { nonce: '30'.repeat(32) });

  // Unfunded reservation can be cancelled cleanly before funding.
  await adapter.reserveAuthorizedSchedule({
    tenant,
    actorUserId: ownerId,
    account: childAcc,
    parentAccount: parentAcc,
    idempotencyKey: randomUUID(),
    lock,
    script,
    consent: {
      network: PREPROD_GENESIS_DIGEST,
      payload: consent.payload,
      proof: consent.proof,
      nowMs: String(chain.clock()),
      expectedStateVersion: '0',
    },
  });
  const cancelledUnfunded = await adapter.cancelUnfundedReservation({
    tenant,
    actorUserId: ownerId,
    lockId: lock.id,
  });
  assert.equal(cancelledUnfunded.status, 'cancelled-unfunded');

  // Re-reserve with new lockId and fund on Emulator.
  const lock2 = { ...lock, id: 'c2'.repeat(32) };
  const consent2 = signConsentEd25519(lock2, ben, '0', chain.clock(), { nonce: '31'.repeat(32) });
  await adapter.reserveAuthorizedSchedule({
    tenant,
    actorUserId: ownerId,
    account: childAcc,
    parentAccount: parentAcc,
    idempotencyKey: randomUUID(),
    lock: lock2,
    script,
    consent: {
      network: PREPROD_GENESIS_DIGEST,
      payload: consent2.payload,
      proof: consent2.proof,
      nowMs: String(chain.clock()),
      expectedStateVersion: '0',
    },
  });

  const { collateralUtxo: lockerCollat } = pickFeeAndCollateral(
    emulator,
    locker.address,
    new Set([`${seedUtxo.txHash}#${seedUtxo.outputIndex}`]),
  );
  const createDraft = await buildCreateLockDraft({
    script,
    lock: lock2,
    fundingUtxos: [scalusUtxoToHex(seedUtxo)],
    collateralUtxo: scalusUtxoToHex(lockerCollat),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    env,
  });
  const resCreate2 = emulator.submitTx(scalus.hexToBytes(await signTxWithEd25519(createDraft.txHex, [locker.signer])));
  assert.equal(resCreate2.isSuccess, true, JSON.stringify(resCreate2));
  const createTxId = createDraft.txHash;

  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_B,
    parent: BLK_A,
    slot: String(BigInt(TEST_TIP_SLOT) + 10n),
  });
  chain.primary.setObservation(createTxId, {
    kind: 'included',
    txId: createTxId,
    point: { slot: String(BigInt(TEST_TIP_SLOT) + 10n), block: BLK_B },
    depth: '5',
    txBlock: BLK_B,
    txSlot: String(BigInt(TEST_TIP_SLOT) + 10n),
    validContract: true,
    outputs: [],
  });
  chain.observer.setObservation(createTxId, {
    kind: 'included',
    txId: createTxId,
    point: { slot: String(BigInt(TEST_TIP_SLOT) + 10n), block: BLK_B },
    depth: '5',
    txBlock: BLK_B,
    txSlot: String(BigInt(TEST_TIP_SLOT) + 10n),
    validContract: true,
    outputs: [],
  });
  await adapter.recordFundedLock({
    tenant,
    actorUserId: ownerId,
    lockId: lock2.id,
    txHash: createTxId,
    outputIndex: 0,
    block: BLK_B,
  });

  // Negative: once funded, cancelUnfundedReservation and early Complete are both forbidden.
  await assert.rejects(
    adapter.cancelUnfundedReservation({ tenant, actorUserId: ownerId, lockId: lock2.id }),
    { code: 'POLICY' },
  );
  await assert.rejects(
    adapter.recordClaimSettlement({
      tenant,
      actorUserId: ownerId,
      lockId: lock2.id,
      action: { name: 'Complete' },
      inputRef: `${createTxId}#0`,
      txHash: '77'.repeat(32),
      nextLockRef: null,
      block: BLK_B,
      lowerMs: String(endMs - 1000n),
    }),
    { code: 'POLICY' },
  );

  // Negative: Plutus V3 script rejects Complete before endMs.
  const midSlot = startSlot + 5_000;
  emulator.setSlot(midSlot);
  const lockUtxo = emulator.getUtxos({ address: script.lockAddress })[0];
  const benFundsEarly = pickFeeAndCollateral(emulator, ben.address);
  await assert.rejects(
    buildCompleteDraft({
      script,
      lock: lock2,
      lockUtxo: scalusUtxoToHex(lockUtxo),
      feeUtxos: [scalusUtxoToHex(benFundsEarly.feeUtxo)],
      collateralUtxo: scalusUtxoToHex(benFundsEarly.collateralUtxo),
      signerKeyHashes: [ben.keyHash],
      validAfterSlot: midSlot,
      validUntilSlot: midSlot + 100,
      changeAddress: ben.address,
      env,
    }),
    { code: 'POLICY' },
  );

  // Positive: at endMs, Complete succeeds on Emulator (burning -1 LOCK NFT) and reconciles cleanly.
  const endSlot = startSlot + 10_050;
  emulator.setSlot(endSlot);
  const benFundsEnd = pickFeeAndCollateral(emulator, ben.address);
  const completeDraft = await buildCompleteDraft({
    script,
    lock: lock2,
    lockUtxo: scalusUtxoToHex(lockUtxo),
    feeUtxos: [scalusUtxoToHex(benFundsEnd.feeUtxo)],
    collateralUtxo: scalusUtxoToHex(benFundsEnd.collateralUtxo),
    signerKeyHashes: [ben.keyHash],
    validAfterSlot: endSlot,
    validUntilSlot: endSlot + 100,
    changeAddress: ben.address,
    env,
  });
  const resComplete = emulator.submitTx(
    scalus.hexToBytes(await signTxWithEd25519(completeDraft.txHex, [ben.signer])),
  );
  assert.equal(resComplete.isSuccess, true, JSON.stringify(resComplete));
  const completeTxId = completeDraft.txHash;
  assert.equal(emulator.getUtxos({ address: script.lockAddress }).length, 0);

  await advanceCanonicalBlock(db, {
    network: PREPROD_GENESIS_DIGEST,
    block: BLK_C,
    parent: BLK_B,
    slot: String(BigInt(TEST_TIP_SLOT) + 20n),
  });
  const completed = await adapter.recordClaimSettlement({
    tenant,
    actorUserId: ownerId,
    lockId: lock2.id,
    action: { name: 'Complete' },
    inputRef: `${createTxId}#0`,
    txHash: completeTxId,
    nextLockRef: null,
    block: BLK_C,
    lowerMs: completeDraft.effectiveLowerMs,
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.lock.claimed, '15000000');

  const rec = await adapter.reconcileWithTreasury({
    tenant,
    actorUserId: ownerId,
    account: childAcc,
    parentAccount: parentAcc,
  });
  assert.equal(rec.matched, true);
  assert.equal(rec.activeLocksCount, 0);
  assert.equal(rec.completedLocksCount, 1);
});
