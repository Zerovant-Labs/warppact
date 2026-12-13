import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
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
} from '../../provider/index.ts';

import {
  ADA_ASSET,
  buildVaultReferenceScriptUtxo,
  computeProtocolFee,
  createAssetRegistry,
  createEd25519DigestSigner,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
  enterpriseKeyAddress,
  runSettlementS1Probe,
} from '../index.ts';

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst');
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../../../../..');
const PLUTUS_JSON_PATH = resolve(ROOT, 'on-chain/plutus.json');
if (!existsSync(PLUTUS_JSON_PATH)) {
  execFileSync('aiken', ['build'], { cwd: resolve(ROOT, 'on-chain'), timeout: 60_000 });
}

const USDM_POLICY = '22'.repeat(28);
const USDM_NAME = '5553444d';
const USDM_UNIT = `${USDM_POLICY}${USDM_NAME}`;
const ROGUE_POLICY = '33'.repeat(28);

const TEST_TIP_SLOT = '141400000';
const TEST_TIP_TIME_MS = BigInt(slotToTimeMs(TEST_TIP_SLOT, PREPROD_ERA_PROFILE));
const TEST_NOW_MS = TEST_TIP_TIME_MS + 5_000n;
const BLK_A = '12'.repeat(32);

const ORG_UUID = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL_UUID = '22222222-2222-4222-8222-222222222222';
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);

function makeEphemeralKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const signer = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex');
  assert.equal(signer.keyHash, keyHash);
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

function makeStatefulLedgerProvider(name, role, endpointKey) {
  const utxosByRef = new Map();
  const submitted = [];
  const tipSlot = TEST_TIP_SLOT;
  const tipBlock = BLK_A;
  const tipTimeMs = TEST_TIP_TIME_MS.toString();

  const setUtxo = u => {
    utxosByRef.set(u.ref, u);
  };
  const removeRef = ref => {
    utxosByRef.delete(ref);
  };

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
    setUtxo,
    removeRef,
    getSubmitted: () => submitted,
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
        verifiedAtMs: TEST_NOW_MS.toString(),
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
        observedAtMs: TEST_NOW_MS.toString(),
      };
    },
    async getUtxosAtAddress(address, asset) {
      return [...utxosByRef.values()].filter(u => {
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
      const found = submitted.find(s => s.txId === txId);
      if (!found) {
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
        ready: true,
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

function makeRegistry() {
  return createAssetRegistry(
    [
      {
        ticker: 'ADA',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        asset: ADA_ASSET,
        decimals: 6,
        issuerRef: 'cardano-preprod-ada',
      },
      {
        ticker: 'USDM',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        asset: { policy: USDM_POLICY, name: USDM_NAME },
        decimals: 6,
        issuerRef: 'preprod-usdm-v2',
      },
    ],
    'preprod',
    PREPROD_GENESIS_HASH
  );
}

function makeInitialState({
  ownerKey,
  delegateKey,
  approvalKey,
  merchantAddrHex,
  feeDestHex,
  reserve = '8000000',
  adaPrincipal = '25000000',
  bps = '25',
  approvalAbove = '3000000',
}) {
  return {
    version: '0',
    nonce: '0',
    owners: { threshold: '1', keys: [ownerKey] },
    recovery: null,
    paused: false,
    reserve,
    balances: [{ asset: ADA_ASSET, principal: adaPrincipal, accrued: '0' }],
    settings: {
      vaultRules: [
        {
          asset: ADA_ASSET,
          single: '10000000',
          total: '20000000',
          count: '10',
          windows: [],
          hours: [],
          approvalAbove,
          maxNetworkFee: '3000000',
          maxAttachment: '2000000',
          maxCollateral: '5000000',
        },
        {
          asset: { policy: USDM_POLICY, name: USDM_NAME },
          single: '5000000',
          total: '10000000',
          count: '10',
          windows: [],
          hours: [],
          approvalAbove,
          maxNetworkFee: '3000000',
          maxAttachment: '3000000',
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
              single: '10000000',
              total: '20000000',
              count: null,
              windows: [],
              hours: [],
              approvalAbove: null,
              maxNetworkFee: '3000000',
              maxAttachment: '2000000',
              maxCollateral: '5000000',
            },
            {
              asset: { policy: USDM_POLICY, name: USDM_NAME },
              single: '5000000',
              total: '10000000',
              count: null,
              windows: [],
              hours: [],
              approvalAbove: null,
              maxNetworkFee: '3000000',
              maxAttachment: '3000000',
              maxCollateral: '5000000',
            },
          ],
        },
      ],
      deniedAddresses: [],
      fee: {
        bps,
        destination: feeDestHex,
        thresholdByAsset: [{ asset: { policy: USDM_POLICY, name: USDM_NAME }, threshold: '2000' }],
      },
      approvalOwners: { threshold: '1', keys: [approvalKey] },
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
        single: '10000000',
        total: '20000000',
        count: null,
        windows: [],
        hours: [],
        approvalAbove: null,
        maxNetworkFee: '3000000',
        maxAttachment: '2000000',
        maxCollateral: '5000000',
      },
      {
        asset: { policy: USDM_POLICY, name: USDM_NAME },
        single: '5000000',
        total: '10000000',
        count: null,
        windows: [],
        hours: [],
        approvalAbove: null,
        maxNetworkFee: '3000000',
        maxAttachment: '3000000',
        maxCollateral: '5000000',
      },
    ],
  };
}

function makePlainUtxo(txHash, outputIndex, address, lovelace, assets = {}) {
  return {
    ref: `${txHash}#${outputIndex}`,
    txHash,
    outputIndex,
    address,
    lovelace,
    assets,
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
}

async function applyTransitionToProviders(providers, descriptor, built, coreCodec, currentVaultRef) {
  if (currentVaultRef) {
    for (const p of providers) p.removeRef(currentVaultRef);
  }
  if (built.nextState === null) {
    return null;
  }
  const datumHex = await coreCodec.encode(built.nextState);
  let lovelace = BigInt(built.nextState.reserve);
  const assets = { [`${descriptor.scriptHash}${descriptor.markerAssetNameHex}`]: '1' };
  for (const b of built.nextState.balances) {
    const sum = BigInt(b.principal) + BigInt(b.accrued);
    if (b.asset.policy === '' && b.asset.name === '') {
      lovelace += sum;
    } else if (sum > 0n) {
      assets[`${b.asset.policy}${b.asset.name}`] = sum.toString();
    }
  }
  const nextRef = `${built.draft.bodyHash}#0`;
  const nextUtxo = {
    ref: nextRef,
    txHash: built.draft.bodyHash,
    outputIndex: 0,
    address: descriptor.scriptAddress,
    lovelace: lovelace.toString(),
    assets,
    inlineDatumHex: datumHex,
    datumHash: hashDatumCborHex(datumHex),
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  for (const p of providers) p.setUtxo(nextUtxo);
  return nextRef;
}

test('M06B live M03B+M04B+M02B wiring: referenceScriptUtxo under Conway 16384 maxTxSize, ADA+USDM S1 probe, and Close min-UTxO handling', async () => {
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const approval = makeEphemeralKey();
  const merchant = makeEphemeralKey();
  const feeDest = makeEphemeralKey();

  const primary = makeStatefulLedgerProvider('live-primary', 'primary', 'https://mock-primary.example/v0');
  const observer = makeStatefulLedgerProvider('live-observer', 'observer', 'https://mock-observer.example/v1');
  const dual = createDualObserverProvider({
    primary,
    observer,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    maxStaleMs: 120_000,
    minConfirmations: 3n,
  });

  const seedUtxo = makePlainUtxo('01'.repeat(32), 0, owner.address, '50000000');
  const ownerFeeUtxo = makePlainUtxo('02'.repeat(32), 0, owner.address, '40000000', { [USDM_UNIT]: '12000000' });
  const ownerCollat = makePlainUtxo('03'.repeat(32), 0, owner.address, '5000000');
  const delegateFeeUtxo = makePlainUtxo('04'.repeat(32), 0, delegate.address, '15000000');
  const delegateCollat = makePlainUtxo('05'.repeat(32), 0, delegate.address, '5000000');

  for (const p of [primary, observer]) {
    p.setUtxo(seedUtxo);
    p.setUtxo(ownerFeeUtxo);
    p.setUtxo(ownerCollat);
    p.setUtxo(delegateFeeUtxo);
    p.setUtxo(delegateCollat);
  }

  const registry = makeRegistry();
  const scripts = createLiveVaultScriptRegistry({ method: 'mesh-cst', verifyParity: false });
  const descriptor = scripts.deriveDescriptor({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: seedUtxo.ref,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  assert.ok(descriptor.code.length / 2 < 16384, 'Compiled v2/core must fit a Conway deployment transaction');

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
  assert.throws(() => scripts.setGuardReferenceScriptUtxo(refScriptUtxo), {
    code: 'POLICY',
    reason: 'SCRIPT_IDENTITY_MISMATCH',
  });
  const guardRefUtxo = buildVaultReferenceScriptUtxo({
    txHash: '07'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '60000000',
    scriptHash: descriptor.settingsGuard.scriptHash,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  });
  scripts.setGuardReferenceScriptUtxo(guardRefUtxo);

  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org: ORG_UUID,
    account: descriptor.scriptHash,
    principal: PRINCIPAL_UUID,
  };

  const bundle = createLiveSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: { ...PREPROD_ERA_PROFILE, ttlSlots: '60' },
    provider: primary,
    dual,
    assets: registry,
    scripts,
    referenceScriptUtxo: refScriptUtxo,
    clock: () => TEST_NOW_MS,
  });

  const initialState = makeInitialState({
    ownerKey: owner.keyHash,
    delegateKey: delegate.keyHash,
    approvalKey: approval.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: feeDest.addressHex,
  });

  // Negative: wrong referenceScriptHash rejected
  await assert.rejects(
    bundle.engine.buildAction({
      scope,
      read: null,
      action: { name: 'Create' },
      feeUtxos: [ownerFeeUtxo],
      collateralUtxo: ownerCollat,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      seedUtxo,
      initialState,
      referenceScriptUtxo: { ...refScriptUtxo, referenceScriptHash: 'ff'.repeat(28) },
    }),
    { code: 'POLICY', reason: 'SCRIPT_IDENTITY_MISMATCH' }
  );

  // Negative: null referenceScriptHash rejected
  await assert.rejects(
    bundle.engine.buildAction({
      scope,
      read: null,
      action: { name: 'Create' },
      feeUtxos: [ownerFeeUtxo],
      collateralUtxo: ownerCollat,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      seedUtxo,
      initialState,
      referenceScriptUtxo: { ...refScriptUtxo, referenceScriptHash: null },
    }),
    { code: 'POLICY', reason: 'SCRIPT_IDENTITY_MISMATCH' }
  );

  // Negative: referenceScriptUtxo cannot be used as collateralUtxo
  await assert.rejects(
    bundle.engine.buildAction({
      scope,
      read: null,
      action: { name: 'Create' },
      feeUtxos: [ownerFeeUtxo],
      collateralUtxo: refScriptUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      seedUtxo,
      initialState,
    }),
    { code: 'POLICY', reason: 'COLLATERAL_SEPARATION_FAILED' }
  );

  // Full S1 probe using real M03B + M04B + M02B + Scalus OfflineEvaluator + referenceScriptUtxo
  let activeVaultRef = null;
  let stepCounter = 10;
  const s1Result = await runSettlementS1Probe({
    engine: bundle.engine,
    scope,
    descriptor,
    initialState,
    seedUtxo,
    ownerSigner: owner.signer,
    ownerAddress: owner.address,
    ownerFeeUtxos: () => [
      makePlainUtxo(`${stepCounter}`.padStart(64, 'a'), 0, owner.address, '40000000'),
      makePlainUtxo(`${stepCounter}`.padStart(64, 'c'), 1, owner.address, '10000000', { [USDM_UNIT]: '12000000' }),
    ],
    ownerCollateralUtxo: () => ownerCollat,
    delegateSigner: delegate.signer,
    delegateAddress: delegate.address,
    delegateFeeUtxos: () => [makePlainUtxo(`${stepCounter}`.padStart(64, 'b'), 0, delegate.address, '15000000')],
    delegateCollateralUtxo: () => delegateCollat,
    configureAction: {
      name: 'Configure',
      settings: initialState.settings,
      grants: [makeGrant(delegate.keyHash)],
      paused: false,
    },
    fundUsdmAction: { name: 'Fund', asset: { policy: USDM_POLICY, name: USDM_NAME }, q: '10000000' },
    payAdaIntent: {
      org: ORG_UUID,
      principal: PRINCIPAL_UUID,
      merchant: MERCHANT_ID,
      q: '1000000', // fee = 2500 lovelace (< 849070 min-UTxO on Close!)
    },
    payUsdmIntent: {
      org: ORG_UUID,
      principal: PRINCIPAL_UUID,
      merchant: MERCHANT_ID,
      asset: { policy: USDM_POLICY, name: USDM_NAME },
      q: '1000000', // fee = 2500 USDM (>= 2000 threshold for Sweep)
    },
    sweepAsset: { policy: USDM_POLICY, name: USDM_NAME },
    onConfirmedStep: async (_summary, built) => {
      stepCounter += 1;
      activeVaultRef = await applyTransitionToProviders([primary, observer], descriptor, built, bundle.core, activeVaultRef);
    },
  });

  assert.equal(s1Result.passed, true);
  assert.deepEqual(
    s1Result.steps.map(s => s.action),
    ['Create', 'Configure', 'Fund', 'Pay', 'Pay', 'Sweep', 'Close']
  );
  for (const step of s1Result.steps) {
    assert.ok(step.txBytes <= 16384, `${step.action} txBytes ${step.txBytes} exceeded Conway 16384 limit`);
  }
  // Verify Close topped up fee output (< 849070 lovelace) to min-UTxO cleanly
  const closeStep = s1Result.steps[s1Result.steps.length - 1];
  assert.equal(closeStep.action, 'Close');
  assert.ok(BigInt(closeStep.attachment) > 0n, 'Close with 2500 lovelace accrued fee must record min-UTxO top-up attachment');
});

test('M06B live coSignWitness approvalAbove, Close with fee.destination === firstOwner, and rogue asset rejection', async () => {
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const approval = makeEphemeralKey();
  const merchant = makeEphemeralKey();

  const primary = makeStatefulLedgerProvider('cosign-primary', 'primary', 'https://mock-cosign.example/v0');
  const observer = makeStatefulLedgerProvider('cosign-observer', 'observer', 'https://mock-cosign.example/v1');
  const dual = createDualObserverProvider({
    primary,
    observer,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    maxStaleMs: 120_000,
    minConfirmations: 3n,
  });

  const seedUtxo = makePlainUtxo('11'.repeat(32), 0, owner.address, '50000000');
  const ownerFeeUtxo = makePlainUtxo('12'.repeat(32), 0, owner.address, '40000000');
  const ownerCollat = makePlainUtxo('13'.repeat(32), 0, owner.address, '5000000');
  const delegateFeeUtxo = makePlainUtxo('14'.repeat(32), 0, delegate.address, '15000000');
  const delegateCollat = makePlainUtxo('15'.repeat(32), 0, delegate.address, '5000000');
  for (const p of [primary, observer]) {
    p.setUtxo(seedUtxo);
    p.setUtxo(ownerFeeUtxo);
    p.setUtxo(ownerCollat);
    p.setUtxo(delegateFeeUtxo);
    p.setUtxo(delegateCollat);
  }

  const registry = makeRegistry();
  const core = createLiveCoreCodec();
  const policy = createLivePolicyEvaluator();
  const scripts = createLiveVaultScriptRegistry({ method: 'mesh-cst', verifyParity: false });
  const descriptor = scripts.deriveDescriptor({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: seedUtxo.ref,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  const refScriptUtxo = buildVaultReferenceScriptUtxo({
    txHash: '16'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '150000000',
    scriptHash: descriptor.scriptHash,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  });
  scripts.setReferenceScriptUtxo(descriptor.account, refScriptUtxo);
  const guardRefUtxo = buildVaultReferenceScriptUtxo({
    txHash: '07'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '60000000',
    scriptHash: descriptor.settingsGuard.scriptHash,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  });
  scripts.setGuardReferenceScriptUtxo(guardRefUtxo);

  const { engine } = createLiveSettlementEngine({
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
    clock: () => TEST_NOW_MS,
  });

  // fee.destination === owner.addressHex so Close merges owner + fee with 0 attachment
  const initialState = makeInitialState({
    ownerKey: owner.keyHash,
    delegateKey: delegate.keyHash,
    approvalKey: approval.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: owner.addressHex,
    approvalAbove: '3000000',
  });
  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org: ORG_UUID,
    account: descriptor.scriptHash,
    principal: PRINCIPAL_UUID,
  };

  const createBuilt = await engine.buildAction({
    scope,
    read: null,
    action: { name: 'Create' },
    feeUtxos: [ownerFeeUtxo],
    collateralUtxo: ownerCollat,
    changeAddress: owner.address,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
    seedUtxo,
    initialState,
  });
  const createWit = await engine.signDraft(createBuilt.draft, { role: 'owner', signer: owner.signer });
  await engine.submit(createBuilt.draft, createWit);
  let vaultRef = await applyTransitionToProviders([primary, observer], descriptor, createBuilt, core, null);

  // Configure grant
  const readCfg = await engine.read(scope);
  const cfgBuilt = await engine.buildAction({
    scope,
    read: readCfg,
    action: {
      name: 'Configure',
      settings: initialState.settings,
      grants: [makeGrant(delegate.keyHash)],
      paused: false,
    },
    feeUtxos: [ownerFeeUtxo],
    collateralUtxo: ownerCollat,
    changeAddress: owner.address,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  const cfgWit = await engine.signDraft(cfgBuilt.draft, { role: 'owner', signer: owner.signer });
  await engine.submit(cfgBuilt.draft, cfgWit);
  vaultRef = await applyTransitionToProviders([primary, observer], descriptor, cfgBuilt, core, vaultRef);

  // Pay 4 ADA > approvalAbove (3 ADA) -> requires delegate + approval co-signature
  const read1 = await engine.read(scope);
  const payBuilt = await engine.buildPay(
    read1,
    {
      key: randomUUID(),
      rail: 'direct',
      merchant: MERCHANT_ID,
      asset: ADA_ASSET,
      q: '4000000',
      resource: null,
      quoteId: null,
    },
    {
      delegateFunds: {
        feeUtxos: [delegateFeeUtxo],
        collateralUtxo: delegateCollat,
        changeAddress: delegate.address,
      },
    }
  );
  assert.equal(payBuilt.requiredSignerHashes.includes(delegate.keyHash), true);
  assert.equal(payBuilt.requiredSignerHashes.includes(approval.keyHash), true);

  const delWit = await engine.signDraft(payBuilt.draft, { role: 'delegate', signer: delegate.signer });
  // Submitting with only delegate witness fails
  await assert.rejects(engine.submit(payBuilt.draft, delWit), { code: 'AUTH', reason: 'SIGN_VERIFICATION_FAILED' });

  const coWit = await engine.coSignWitness(payBuilt.draft, delWit, { role: 'approval', signer: approval.signer });
  const payTxId = await engine.submit(payBuilt.draft, coWit);
  assert.equal(payTxId, payBuilt.draft.bodyHash);
  vaultRef = await applyTransitionToProviders([primary, observer], descriptor, payBuilt, core, vaultRef);

  const { fee } = computeProtocolFee('4000000', initialState.settings.fee.bps);
  assert.equal(fee, 10000n); // < 849070 min-UTxO

  // Negative C-GAP-01 / C-INV-06: rogue same-ticker policy rejected before policy/build
  const read2 = await engine.read(scope);
  await assert.rejects(
    engine.buildPay(read2, {
      key: randomUUID(),
      rail: 'direct',
      merchant: MERCHANT_ID,
      asset: { policy: ROGUE_POLICY, name: USDM_NAME },
      q: '100000',
      resource: null,
      quoteId: null,
    }),
    { code: 'POLICY', reason: 'SAME_TICKER_WRONG_BYTES' }
  );

  // Close with fee.destination === firstOwner: merges owner + fee with 0 attachment!
  const closeBuilt = await engine.buildAction({
    scope,
    read: read2,
    action: { name: 'Close' },
    feeUtxos: [makePlainUtxo('19'.repeat(32), 0, owner.address, '20000000')],
    collateralUtxo: ownerCollat,
    changeAddress: owner.address,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  assert.equal(closeBuilt.draft.preview.attachment, '0');
  assert.equal(closeBuilt.payouts.length, 1);
  assert.equal(closeBuilt.payouts[0].addressHex, owner.addressHex);
  const closeWit = await engine.signDraft(closeBuilt.draft, { role: 'owner', signer: owner.signer });
  const closeTxId = await engine.submit(closeBuilt.draft, closeWit);
  assert.equal(closeTxId, closeBuilt.draft.bodyHash);
});
