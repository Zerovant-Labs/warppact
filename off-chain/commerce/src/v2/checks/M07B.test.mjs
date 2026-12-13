import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
import {
  createGatewayRuntimeV2,
} from '../../../../gateway/src/v2/index.ts';
import {
  createM04BPolicyWiring,
} from '../../../../gateway/src/v2/main.ts';
import {
  createCommerceHttpClient,
  createCommerceMerchant,
  createEngineCommerceBridge,
  createFacilitatorHttpClient,
  createFacilitatorHttpServer,
  createMerchantHttpServer,
  createMerchantReceiptSigner,
  createPreprodRegistry,
  createProviderFacilitatorLedger,
  createProviderOutputResolver,
  createSelfHostedFacilitator,
  decodeCardanoAddress,
  facilitatorToPort,
  openFacilitatorStore,
  openMerchantStore,
  openQuoteStore,
  sha256Hex,
  signOwnerChallengeEd25519,
  verifySignedReceipt,
} from '../index.ts';
import { startMerchantMain } from '../merchant-main.ts';

const require = createRequire(import.meta.url);
const { decodeCardanoTransaction } = require('@x402/cardano');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../../../..');
const PLUTUS_JSON_PATH = resolve(ROOT, 'on-chain/plutus.json');
if (!existsSync(PLUTUS_JSON_PATH)) {
  const cargoAiken = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'aiken.exe' : 'aiken');
  const aikenBin = existsSync(cargoAiken) ? cargoAiken : 'aiken';
  execFileSync(aikenBin, ['build'], { cwd: resolve(ROOT, 'on-chain'), timeout: 60_000 });
}

const USDM_POLICY = '22'.repeat(28);
const USDM_NAME = '5553444d';
const USDM_UNIT_NO_DOT = `${USDM_POLICY}${USDM_NAME}`;
const USDM_UNIT_DOTTED = `${USDM_POLICY}.${USDM_NAME}`;
const USDM_ASSET = { policy: USDM_POLICY, name: USDM_NAME };

const TEST_TIP_SLOT = '141400000';
const TEST_TIP_TIME_MS = BigInt(slotToTimeMs(TEST_TIP_SLOT, PREPROD_ERA_PROFILE));
const TEST_NOW_MS = TEST_TIP_TIME_MS;
const BLK_A = '12'.repeat(32);
const BLK_B = '34'.repeat(32);

const ORG_UUID = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL_UUID = '22222222-2222-4222-8222-222222222222';
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);

const RESOURCE_OBJ = { plan: 'warppact-pro', tier: 'v2-live' };
const RESOURCE_BLOB = {
  mediaType: 'application/json',
  bodyBase64: Buffer.from(JSON.stringify(RESOURCE_OBJ), 'utf8').toString('base64'),
};
const RESOURCE_HASH = sha256Hex(Buffer.from(RESOURCE_BLOB.bodyBase64, 'base64'));

function createHarness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-v2-m07b-'));
  const cleanups = [];
  t.after(async () => {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        await cleanups[i]();
      } catch {
        // Ignore teardown errors.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    path: (name) => join(dir, name),
    track: (fn) => cleanups.push(fn),
  };
}

function makeEphemeralKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubHex = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const signer = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  const keyHash = Buffer.from(blake2b(Buffer.from(pubHex, 'hex'), undefined, 28)).toString('hex');
  assert.equal(signer.keyHash, keyHash);
  const addr = enterpriseKeyAddress(keyHash, 0);
  return { signer, privateKey, publicKeyHex: pubHex, keyHash, address: addr.bech32, addressHex: addr.hex };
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

function extractTxOutputsFromCborHex(signedCborHex) {
  const b64 = Buffer.from(signedCborHex, 'hex').toString('base64');
  const decoded = decodeCardanoTransaction(b64);
  const outs = decoded.outputs.map((out, index) => {
    const assets = {};
    for (const [unit, qty] of Object.entries(out.assets)) {
      assets[unit.replace('.', '').toLowerCase()] = qty.toString();
    }
    return {
      index,
      address: out.address,
      lovelace: out.coin.toString(),
      assets,
      inlineDatumHex: out.datum ? out.datum.toLowerCase() : null,
      datumHash: null,
      collateral: false,
    };
  });
  return { txId: decoded.txHash, inputs: decoded.inputs, outs };
}

function makeLiveStateProvider() {
  const utxosByRef = new Map();
  const submitted = [];
  const observations = new Map();
  let tipSlot = TEST_TIP_SLOT;
  let tipBlock = BLK_A;
  let defaultDepth = '5';
  let forceNextObserve = null;

  const applyTxToLedger = (signedCborHex, expectedTxId) => {
    const parsed = extractTxOutputsFromCborHex(signedCborHex);
    const txId = expectedTxId ?? parsed.txId;
    for (const ref of parsed.inputs) {
      utxosByRef.delete(ref);
    }
    for (const o of parsed.outs) {
      const ref = `${txId}#${o.index}`;
      utxosByRef.set(ref, {
        ref,
        txHash: txId,
        outputIndex: o.index,
        address: o.address,
        lovelace: o.lovelace,
        assets: o.assets,
        inlineDatumHex: o.inlineDatumHex,
        datumHash: o.datumHash,
        referenceScriptHash: null,
        block: tipBlock,
        slot: tipSlot,
      });
    }
    const obs = {
      kind: 'included',
      txId,
      point: { slot: tipSlot, block: tipBlock },
      depth: defaultDepth,
      txBlock: tipBlock,
      txSlot: tipSlot,
      validContract: true,
      outputs: parsed.outs,
    };
    observations.set(txId, obs);
    submitted.push({ txId, signedCborHex });
    return txId;
  };

  return {
    name: 'm07b-live-provider',
    kind: 'blockfrost',
    role: 'primary',
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    endpointKey: 'local-m07b',
    capabilities: { submit: true, evaluate: false, utxos: true, txObservation: true },
    setUtxo: (u) => utxosByRef.set(u.ref, u),
    removeRef: (ref) => utxosByRef.delete(ref),
    setDepth: (d) => {
      defaultDepth = String(d);
      for (const [k, v] of observations.entries()) {
        observations.set(k, { ...v, depth: String(d) });
      }
    },
    setObservation: (txId, obs) => observations.set(txId, obs),
    setForceObserve: (fn) => {
      forceNextObserve = fn;
    },
    getSubmitted: () => submitted,
    async migrationStatus() {
      return { legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null };
    },
    async verifyIdentity() {
      return {
        provider: 'm07b-live-provider',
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
        provider: 'm07b-live-provider',
        kind: 'blockfrost',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        point: { slot: tipSlot, block: tipBlock },
        height: '5216000',
        epoch: 327,
        blockTimeMs: TEST_TIP_TIME_MS.toString(),
        slotTimeMs: TEST_TIP_TIME_MS.toString(),
        observedAtMs: TEST_NOW_MS.toString(),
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
    async observeTx(txId, inputRef) {
      if (forceNextObserve) {
        return forceNextObserve(txId, inputRef);
      }
      const existing = observations.get(txId);
      if (existing) return existing;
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
    },
    async health() {
      return {
        ready: true,
        provider: 'm07b-live-provider',
        genesisHash: PREPROD_GENESIS_HASH,
        tip: await this.getTip(),
        ageMs: '1000',
        reasonCode: null,
        migration: { legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null },
      };
    },
    async submitTx(signedCborHex, expectedTxId) {
      const txId = applyTxToLedger(signedCborHex, expectedTxId);
      return { outcome: 'ACKNOWLEDGED', txId };
    },
  };
}

function makeAssetRegistry() {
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
        asset: USDM_ASSET,
        decimals: 6,
        issuerRef: 'preprod-usdm-v2',
      },
    ],
    'preprod',
    PREPROD_GENESIS_HASH
  );
}

function makeInitialState({ ownerKeyHash, delegateKeyHash, merchantAddrHex, feeDestHex }) {
  return {
    version: '0',
    nonce: '0',
    owners: { threshold: '1', keys: [ownerKeyHash] },
    recovery: null,
    paused: false,
    reserve: '8000000',
    balances: [{ asset: ADA_ASSET, principal: '25000000', accrued: '0' }],
    settings: {
      vaultRules: [
        {
          asset: ADA_ASSET,
          single: '10000000',
          total: '20000000',
          count: '10',
          windows: [],
          hours: [],
          approvalAbove: '50000000',
          maxNetworkFee: '3000000',
          maxAttachment: '2000000',
          maxCollateral: '5000000',
        },
        {
          asset: USDM_ASSET,
          single: '10000000',
          total: '20000000',
          count: '10',
          windows: [],
          hours: [],
          approvalAbove: '50000000',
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
              asset: USDM_ASSET,
              single: '10000000',
              total: '20000000',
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
        bps: '25',
        destination: feeDestHex,
        thresholdByAsset: [{ asset: USDM_ASSET, threshold: '2000' }],
      },
      approvalOwners: { threshold: '1', keys: [ownerKeyHash] },
    },
    grants: [],
    counters: [],
    pending: null,
  };
}

function makeGrant(delegateKeyHash) {
  return {
    id: GRANT_ID,
    key: delegateKeyHash,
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
        asset: USDM_ASSET,
        single: '10000000',
        total: '20000000',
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

function makeSimpleOrg(allowedScope) {
  return {
    async authorize(s) {
      if (s.org !== allowedScope.org || s.network !== allowedScope.network) {
        throw new Error('SCOPE');
      }
      return {
        id: GRANT_ID,
        active: true,
        start: '0',
        end: String(TEST_NOW_MS + 3_600_000n),
      };
    },
    async project() {
      return { projected: true };
    },
  };
}

async function listenLoopback(server, h) {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });
  h.track(async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return `http://127.0.0.1:${addr.port}`;
}

async function setupLiveVaultEnv(h) {
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const merchantKey = makeEphemeralKey();
  const feeKey = makeEphemeralKey();
  const provider = makeLiveStateProvider();

  const seedRef = `${'01'.repeat(32)}#0`;
  const scripts = createLiveVaultScriptRegistry({ plutusJsonPath: PLUTUS_JSON_PATH, method: 'mesh-cst' });
  const descriptor = scripts.deriveDescriptor({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  const refScriptUtxo = buildVaultReferenceScriptUtxo({
    txHash: '09'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '15000000',
    scriptHash: descriptor.scriptHash,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  });
  scripts.setReferenceScriptUtxo(descriptor.account, refScriptUtxo);
  provider.setUtxo(refScriptUtxo);

  const seedUtxo = {
    ref: seedRef,
    txHash: '01'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '50000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownerUsdmUtxo = {
    ref: `${'05'.repeat(32)}#0`,
    txHash: '05'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '5000000',
    assets: { [USDM_UNIT_NO_DOT]: '25000000' },
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownerCollateral = {
    ref: `${'02'.repeat(32)}#0`,
    txHash: '02'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const delegateFeeUtxo = {
    ref: `${'03'.repeat(32)}#0`,
    txHash: '03'.repeat(32),
    outputIndex: 0,
    address: delegate.address,
    lovelace: '40000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const delegateCollateral = {
    ref: `${'04'.repeat(32)}#0`,
    txHash: '04'.repeat(32),
    outputIndex: 0,
    address: delegate.address,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  provider.setUtxo(seedUtxo);
  provider.setUtxo(ownerUsdmUtxo);
  provider.setUtxo(ownerCollateral);
  provider.setUtxo(delegateFeeUtxo);
  provider.setUtxo(delegateCollateral);

  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org: ORG_UUID,
    account: descriptor.account,
    principal: PRINCIPAL_UUID,
  };

  const bundle = createLiveSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    provider,
    scripts,
    core: createLiveCoreCodec(),
    policy: createLivePolicyEvaluator(descriptor.account),
    assets: makeAssetRegistry(),
    referenceScriptUtxo: refScriptUtxo,
    clock: () => TEST_NOW_MS,
    minConfirmations: 3n,
    delegatePool: {
      async getFunds() {
        const feeUtxos = await provider.getUtxosAtAddress(delegate.address);
        const col = feeUtxos.find((u) => u.ref === delegateCollateral.ref) ?? feeUtxos[0];
        const spendable = feeUtxos.filter((u) => u.ref !== col.ref);
        return {
          feeUtxos: spendable.length > 0 ? spendable : feeUtxos,
          collateralUtxo: col,
          changeAddress: delegate.address,
        };
      },
    },
  });

  const initialState = makeInitialState({
    ownerKeyHash: owner.keyHash,
    delegateKeyHash: delegate.keyHash,
    merchantAddrHex: merchantKey.addressHex,
    feeDestHex: feeKey.addressHex,
  });

  // Create the vault on-chain via M06B SettlementEngine.
  const createBuilt = await bundle.engine.buildAction({
    scope,
    read: null,
    action: { name: 'Create' },
    feeUtxos: [seedUtxo],
    collateralUtxo: ownerCollateral,
    changeAddress: owner.address,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
    seedUtxo,
    initialState,
  });
  const createWit = await bundle.engine.signDraft(createBuilt.draft, {
    role: 'owner',
    signer: owner.signer,
  });
  await bundle.engine.submit(createBuilt.draft, createWit);

  // Configure delegate grant on-chain.
  const readAfterCreate = await bundle.engine.read(scope);
  const cfgBuilt = await bundle.engine.buildAction({
    scope,
    read: readAfterCreate,
    action: {
      name: 'Configure',
      settings: initialState.settings,
      grants: [makeGrant(delegate.keyHash)],
      paused: false,
    },
    feeUtxos: (await provider.getUtxosAtAddress(owner.address)).filter(
      (u) => u.ref !== ownerCollateral.ref && u.ref !== refScriptUtxo.ref && Object.keys(u.assets).length === 0
    ),
    collateralUtxo: ownerCollateral,
    changeAddress: owner.address,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  const cfgWit = await bundle.engine.signDraft(cfgBuilt.draft, {
    role: 'owner',
    signer: owner.signer,
  });
  await bundle.engine.submit(cfgBuilt.draft, cfgWit);

  // Fund USDM into the vault so both ADA and USDM payments work from live script UTxO.
  const readAfterCfg = await bundle.engine.read(scope);
  const ownerPlainAda = (await provider.getUtxosAtAddress(owner.address)).filter(
    (u) => u.ref !== ownerCollateral.ref && u.ref !== refScriptUtxo.ref && Object.keys(u.assets).length === 0
  );
  const fundBuilt = await bundle.engine.buildAction({
    scope,
    read: readAfterCfg,
    action: { name: 'Fund', asset: USDM_ASSET, q: '15000000' },
    feeUtxos: [...ownerPlainAda, ownerUsdmUtxo],
    collateralUtxo: ownerCollateral,
    changeAddress: owner.address,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  const fundWit = await bundle.engine.signDraft(fundBuilt.draft, {
    role: 'owner',
    signer: owner.signer,
  });
  await bundle.engine.submit(fundBuilt.draft, fundWit);

  return {
    owner,
    delegate,
    merchantKey,
    feeKey,
    provider,
    descriptor,
    refScriptUtxo,
    scope,
    bundle,
    merchantHash: sha256Hex(decodeCardanoAddress(merchantKey.address, 'addr_test1').bytes),
  };
}

test('C-FIX-01 & C-P0-07: live M06B v2/core script-payer x402 (ADA + USDM) through ProviderFacilitatorLedger + SelfHostedFacilitator', async (t) => {
  const h = createHarness(t);
  const env = await setupLiveVaultEnv(h);
  const registry = createPreprodRegistry(PREPROD_GENESIS_DIGEST, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT_DOTTED, approved: true },
  ]);

  const fStore = openFacilitatorStore(h.path('fac-m07b.sqlite'));
  h.track(() => fStore.close());

  const ledger = createProviderFacilitatorLedger({
    provider: env.provider,
    referenceScriptUtxo: env.refScriptUtxo,
  });
  const selfHosted = createSelfHostedFacilitator({
    registry,
    genesisHash: PREPROD_GENESIS_DIGEST,
    ledger,
    store: fStore,
    allowScriptPayer: true,
    allowLoopbackHttp: true,
    nowMs: () => TEST_NOW_MS,
  });
  const facServer = createFacilitatorHttpServer(selfHosted, { allowLoopbackHttp: true });
  const facOrigin = await listenLoopback(facServer, h);
  const facClient = createFacilitatorHttpClient({
    profile: 'x402-self-hosted',
    endpoint: facOrigin,
    expectedX402Network: 'cardano:preprod',
    fullLedgerValidationHook: true,
    allowLoopbackHttp: true,
  });

  const sup = await facClient.supported();
  assert.equal(sup.hostedInteroperability, 'supported');
  assert.equal(sup.fullLedgerValidationHook, 'present');

  const mStore = openMerchantStore(h.path('m-m07b-s1.sqlite'));
  h.track(() => mStore.close());
  const qStore = openQuoteStore(h.path('q-m07b-s1.sqlite'));
  h.track(() => qStore.close());

  const bridge = createEngineCommerceBridge({
    engine: env.bundle.engine,
    provider: env.provider,
    resolveOutputs: createProviderOutputResolver(env.provider),
    minConfirmations: 3n,
  });

  const accessToken = 'agent-m07b-live-token-0123456789abcdef';
  const holder = { merchant: null };
  const proxy = new Proxy({}, { get: (_t, prop) => holder.merchant[prop] });
  const mServer = createMerchantHttpServer(proxy, {
    resourcePath: '/ada-item',
    resourcePaths: ['/usdm-item'],
    accessToken,
    allowLoopbackHttp: true,
  });
  const mOrigin = await listenLoopback(mServer, h);
  const adaUrl = `${mOrigin}/ada-item`;
  const usdmUrl = `${mOrigin}/usdm-item`;

  holder.merchant = createCommerceMerchant({
    profile: 'x402-self-hosted',
    merchantStore: mStore,
    quoteStore: qStore,
    registry,
    facilitator: facClient,
    fullLedgerValidationHook: true,
    observe: bridge.observe,
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
    catalog: [
      {
        url: adaUrl,
        payTo: env.merchantKey.address,
        merchantHash: env.merchantHash,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
      {
        url: usdmUrl,
        payTo: env.merchantKey.address,
        merchantHash: env.merchantHash,
        asset: USDM_ASSET,
        amount: '3000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: PREPROD_GENESIS_DIGEST,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
  });

  // 1. Live M06B script-payer ADA x402 purchase.
  const adaTerms = await client.requestQuote(env.scope, adaUrl, randomUUID(), {
    payTo: env.merchantKey.address,
    amount: '2000000',
    asset: 'lovelace',
  });
  const read1 = await env.bundle.engine.read(env.scope);
  const builtAda = await env.bundle.engine.buildPay(read1, {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    resource: null,
    quoteId: null,
  });
  const witAda = await env.bundle.engine.signDraft(builtAda.draft, {
    role: 'delegate',
    signer: env.delegate.signer,
  });
  const signedAdaB64 = Buffer.from(
    await env.bundle.engine.assembleSignedTransaction(builtAda.draft, witAda),
    'hex'
  ).toString('base64');

  const facCheck = await selfHosted.verify({
    x402Version: 2,
    paymentPayload: {
      x402Version: 2,
      accepted: adaTerms.requirements,
      payload: { transaction: signedAdaB64, nonce: builtAda.draft.preview.ref },
    },
    paymentRequirements: adaTerms.requirements,
  });
  assert.equal(facCheck.isValid, true, JSON.stringify(facCheck));

  const deliveredAda = await client.payHttp402(
    adaTerms,
    signedAdaB64,
    builtAda.draft.preview.ref,
    builtAda.draft.bodyHash
  );
  assert.equal(deliveredAda.status, 'delivered', JSON.stringify(deliveredAda));
  assert.equal(deliveredAda.resourceHash, RESOURCE_HASH);

  // 2. Live M06B script-payer USDM x402 purchase.
  const usdmTerms = await client.requestQuote(env.scope, usdmUrl, randomUUID(), {
    payTo: env.merchantKey.address,
    amount: '3000000',
    asset: USDM_UNIT_DOTTED,
  });
  const read2 = await env.bundle.engine.read(env.scope);
  const builtUsdm = await env.bundle.engine.buildPay(read2, {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: USDM_ASSET,
    q: '3000000',
    resource: null,
    quoteId: null,
  });
  const witUsdm = await env.bundle.engine.signDraft(builtUsdm.draft, {
    role: 'delegate',
    signer: env.delegate.signer,
  });
  const signedUsdmB64 = Buffer.from(
    await env.bundle.engine.assembleSignedTransaction(builtUsdm.draft, witUsdm),
    'hex'
  ).toString('base64');

  const deliveredUsdm = await client.payHttp402(
    usdmTerms,
    signedUsdmB64,
    builtUsdm.draft.preview.ref,
    builtUsdm.draft.bodyHash
  );
  assert.equal(deliveredUsdm.status, 'delivered');
  assert.equal(deliveredUsdm.resourceHash, RESOURCE_HASH);

  // 3. Negative: removing referenceScriptUtxo from ledger causes facilitator verify to reject script-payer tx.
  const read3 = await env.bundle.engine.read(env.scope);
  const badTerms = await client.requestQuote(env.scope, adaUrl, randomUUID());
  const builtBad = await env.bundle.engine.buildPay(read3, {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    resource: null,
    quoteId: null,
  });
  const witBad = await env.bundle.engine.signDraft(builtBad.draft, {
    role: 'delegate',
    signer: env.delegate.signer,
  });
  const signedBadB64 = Buffer.from(
    await env.bundle.engine.assembleSignedTransaction(builtBad.draft, witBad),
    'hex'
  ).toString('base64');

  env.provider.removeRef(env.refScriptUtxo.ref);
  const rejectedRef = await client.payHttp402(
    badTerms,
    signedBadB64,
    builtBad.draft.preview.ref,
    builtBad.draft.bodyHash
  );
  assert.equal(rejectedRef.status, 'rejected');
});

test('C-GAP-08, C-FIX-06 & C-GAP-14: live M05B Gateway DI (deps.merchant) + M06B + owner receipt signing & origin isolation', async (t) => {
  const h = createHarness(t);
  const env = await setupLiveVaultEnv(h);
  const registry = createPreprodRegistry(PREPROD_GENESIS_DIGEST);
  const policyWiring = createM04BPolicyWiring();

  const fStore = openFacilitatorStore(h.path('fac-gw.sqlite'));
  h.track(() => fStore.close());
  const selfHosted = createSelfHostedFacilitator({
    registry,
    genesisHash: PREPROD_GENESIS_DIGEST,
    ledger: createProviderFacilitatorLedger({
      provider: env.provider,
      referenceScriptUtxo: env.refScriptUtxo,
    }),
    store: fStore,
    allowScriptPayer: true,
    allowLoopbackHttp: true,
    nowMs: () => TEST_NOW_MS,
  });
  const facServer = createFacilitatorHttpServer(selfHosted, { allowLoopbackHttp: true });
  const facOrigin = await listenLoopback(facServer, h);
  const facClient = createFacilitatorHttpClient({
    profile: 'x402-self-hosted',
    endpoint: facOrigin,
    expectedX402Network: 'cardano:preprod',
    fullLedgerValidationHook: true,
    allowLoopbackHttp: true,
  });

  const mStore = openMerchantStore(h.path('m-gw.sqlite'));
  h.track(() => mStore.close());
  const qStore = openQuoteStore(h.path('q-gw.sqlite'));
  h.track(() => qStore.close());

  const bridge = createEngineCommerceBridge({
    engine: env.bundle.engine,
    provider: env.provider,
    resolveOutputs: createProviderOutputResolver(env.provider),
    minConfirmations: 3n,
  });

  const merchantKeypair = makeEphemeralKey();
  const merchantSigner = createMerchantReceiptSigner(merchantKeypair.privateKey, merchantKeypair.publicKeyHex);
  const webConsoleOrigin = 'http://127.0.0.1:4173';
  const agentToken = 'agent-gw-m07b-token-0123456789abcdef';

  const holder = { merchant: null };
  const proxy = new Proxy({}, { get: (_t, prop) => holder.merchant[prop] });
  const mServer = createMerchantHttpServer(proxy, {
    resourcePath: '/gw-item',
    allowedOwnerOrigins: [webConsoleOrigin],
    accessToken: agentToken,
    allowLoopbackHttp: true,
  });
  const mOrigin = await listenLoopback(mServer, h);
  const gwItemUrl = 'https://merchant.local/gw-item';

  // resolveVaultOwners reads authoritative owners from M06B vault state.
  let cachedOwners = (await env.bundle.engine.read(env.scope)).state.owners.keys;
  const commerceMerchant = createCommerceMerchant({
    profile: 'x402-self-hosted',
    merchantStore: mStore,
    quoteStore: qStore,
    registry,
    facilitator: facClient,
    fullLedgerValidationHook: true,
    observe: bridge.observe,
    merchantSigner,
    resolveVaultOwners: (org, net, acc) =>
      org === ORG_UUID && net === PREPROD_GENESIS_DIGEST && acc === env.descriptor.account ? cachedOwners : [],
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
    catalog: [
      {
        url: gwItemUrl,
        payTo: env.merchantKey.address,
        merchantHash: env.merchantHash,
        asset: ADA_ASSET,
        amount: '2500000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });
  holder.merchant = commerceMerchant;

  // Boot live M05B GatewayRuntimeV2 with deps.merchant = commerceMerchant via DI.
  const gwRuntime = await createGatewayRuntimeV2({
    engine: env.bundle.engine,
    merchant: commerceMerchant,
    organization: makeSimpleOrg(env.scope),
    signer: {
      async sign(_s, draft) {
        return env.bundle.engine.signDraft(draft, { role: 'delegate', signer: env.delegate.signer });
      },
    },
    policy: policyWiring.policy,
    policyForVault: policyWiring.policyForVault,
    dataDir: h.path('gw-data'),
    sealingKey: randomBytes(32),
    clock: () => TEST_NOW_MS,
    minConfirmBlocks: 3,
    requireRegisteredVault: true,
    requireRegisteredCredential: true,
    strictPolicyRequired: true,
    strictObserverRequired: false,
  });
  h.track(() => gwRuntime.close());

  gwRuntime.gateway.registerVault(
    { network: env.scope.network, org: env.scope.org, account: env.scope.account },
    'active'
  );
  const issued = gwRuntime.gateway.issueBearerToken(
    env.scope,
    String(TEST_NOW_MS + 3_600_000n)
  );

  // Request quote first, then execute preview + operations through Gateway HTTP server.
  const client = createCommerceHttpClient({
    registry,
    genesisHash: PREPROD_GENESIS_DIGEST,
    accessToken: agentToken,
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
  });
  const intentKey = randomUUID();
  const terms = await commerceMerchant.quote(env.scope, gwItemUrl, intentKey);
  const gwIntent = {
    key: intentKey,
    rail: 'x402',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2500000',
    resource: gwItemUrl,
    quoteId: terms.quoteId,
  };
  const vaultBase = `${gwRuntime.http.url}/v2/${env.scope.network}/orgs/${env.scope.org}/vaults/${env.scope.account}`;

  const prevRes = await fetch(`${vaultBase}/preview`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${issued.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(gwIntent),
  });
  assert.equal(prevRes.status, 200);
  const prevJson = await prevRes.json();

  const payHttpRes = await fetch(`${vaultBase}/operations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${issued.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      intent: gwIntent,
      digest: prevJson.digest,
    }),
  });
  assert.equal(payHttpRes.status, 202);
  const gwOp = await payHttpRes.json();
  assert.equal(gwOp.status, 'submitted');
  assert.ok(typeof gwOp.tx === 'string' && gwOp.tx.length === 64);

  const reconciled = await commerceMerchant.reconcile(terms.quoteId);
  assert.equal(reconciled.status, 'confirmed');
  assert.equal(reconciled.delivery, 'delivered');

  // Owner receipt challenge, list, lookup, and Ed25519 signed receipt download from webConsoleOrigin.
  const listed = await client.listOwnerReceiptsHttp({
    origin: mOrigin,
    callerOrigin: webConsoleOrigin,
    scope: env.scope,
    ownerKeyHash: env.owner.keyHash,
    expectedMerchantPublicKeyHex: merchantKeypair.publicKeyHex,
    signChallenge: async (messageHex, nonce) => ({
      scheme: 'ed25519',
      nonce,
      publicKeyHex: env.owner.publicKeyHex,
      signatureHex: signOwnerChallengeEd25519(messageHex, env.owner.privateKey),
    }),
  });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].receipt.tx, gwOp.tx);
  assert.equal(listed[0].confirmed, true);

  const downloaded = await client.downloadOwnerReceiptHttp({
    origin: mOrigin,
    callerOrigin: webConsoleOrigin,
    scope: env.scope,
    ownerKeyHash: env.owner.keyHash,
    quoteId: terms.quoteId,
    expectedMerchantPublicKeyHex: merchantKeypair.publicKeyHex,
    signChallenge: async (messageHex, nonce) => ({
      scheme: 'ed25519',
      nonce,
      publicKeyHex: env.owner.publicKeyHex,
      signatureHex: signOwnerChallengeEd25519(messageHex, env.owner.privateKey),
    }),
  });
  assert.equal(verifySignedReceipt(downloaded.artifact, merchantKeypair.publicKeyHex).valid, true);
  assert.equal(downloaded.artifact.payload.receipt.resourceHash, RESOURCE_HASH);

  // Negative: agent bearer token refused on owner receipt challenge.
  await assert.rejects(
    client.fetchOwnerReceiptHttp({
      origin: mOrigin,
      callerOrigin: webConsoleOrigin,
      scope: env.scope,
      ownerKeyHash: env.owner.keyHash,
      quoteId: terms.quoteId,
      extraHeaders: { Authorization: `Bearer ${agentToken}` },
      signChallenge: async (messageHex, nonce) => ({
        scheme: 'ed25519',
        nonce,
        publicKeyHex: env.owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(messageHex, env.owner.privateKey),
      }),
    }),
    { code: 'AUTH' }
  );

  // Negative: unapproved browser Origin refused on owner endpoint.
  await assert.rejects(
    client.fetchOwnerReceiptHttp({
      origin: mOrigin,
      callerOrigin: 'https://evil.example',
      scope: env.scope,
      ownerKeyHash: env.owner.keyHash,
      quoteId: terms.quoteId,
      signChallenge: async (messageHex, nonce) => ({
        scheme: 'ed25519',
        nonce,
        publicKeyHex: env.owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(messageHex, env.owner.privateKey),
      }),
    }),
    { code: 'SCOPE' }
  );

  // Negative: removed owner is denied.
  cachedOwners = [];
  await assert.rejects(
    client.fetchOwnerReceiptHttp({
      origin: mOrigin,
      callerOrigin: webConsoleOrigin,
      scope: env.scope,
      ownerKeyHash: env.owner.keyHash,
      quoteId: terms.quoteId,
      signChallenge: async (messageHex, nonce) => ({
        scheme: 'ed25519',
        nonce,
        publicKeyHex: env.owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(messageHex, env.owner.privateKey),
      }),
    }),
    { code: 'SCOPE' }
  );
});

test('C-BIZ-11, C-WP-16 & C-INV-15: direct M06B ADA/USDM + merchant-operated + confirmation withholding & rollback', async (t) => {
  const h = createHarness(t);
  const env = await setupLiveVaultEnv(h);
  const registry = createPreprodRegistry(PREPROD_GENESIS_DIGEST, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT_DOTTED, approved: true },
  ]);

  const bridge = createEngineCommerceBridge({
    engine: env.bundle.engine,
    provider: env.provider,
    resolveOutputs: createProviderOutputResolver(env.provider),
    minConfirmations: 3n,
  });

  // 1. Direct rail ADA + USDM via live M06B SettlementEngine & bridge.
  const directStore = openMerchantStore(h.path('m-direct.sqlite'));
  h.track(() => directStore.close());
  const directMerchant = createCommerceMerchant({
    profile: 'direct',
    merchantStore: directStore,
    registry,
    directSubmitter: bridge.directSubmitter,
    observe: bridge.observe,
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
  });

  const readAda = await env.bundle.engine.read(env.scope);
  const adaIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    resource: null,
    quoteId: null,
  };
  const builtDirectAda = await env.bundle.engine.buildPay(readAda, adaIntent);
  const witDirectAda = await env.bundle.engine.signDraft(builtDirectAda.draft, {
    role: 'delegate',
    signer: env.delegate.signer,
  });

  // Depth=2 < 3 -> pending, not confirmed.
  env.provider.setDepth('2');
  const pendingDirect = await directMerchant.settleDirect(
    env.scope,
    adaIntent,
    builtDirectAda.draft,
    witDirectAda,
    env.merchantKey.address
  );
  assert.equal(pendingDirect.status, 'pending');

  // Depth=3 -> confirmed.
  env.provider.setDepth('3');
  const confirmedDirect = await directMerchant.settleDirect(
    env.scope,
    adaIntent,
    builtDirectAda.draft,
    witDirectAda,
    env.merchantKey.address
  );
  assert.equal(confirmedDirect.status, 'confirmed');
  assert.equal(confirmedDirect.tx, builtDirectAda.draft.bodyHash);

  // Direct USDM.
  const readUsdm = await env.bundle.engine.read(env.scope);
  const usdmIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: USDM_ASSET,
    q: '2500000',
    resource: null,
    quoteId: null,
  };
  const builtDirectUsdm = await env.bundle.engine.buildPay(readUsdm, usdmIntent);
  const witDirectUsdm = await env.bundle.engine.signDraft(builtDirectUsdm.draft, {
    role: 'delegate',
    signer: env.delegate.signer,
  });
  const confirmedUsdm = await directMerchant.settleDirect(
    env.scope,
    usdmIntent,
    builtDirectUsdm.draft,
    witDirectUsdm,
    env.merchantKey.address
  );
  assert.equal(confirmedUsdm.status, 'confirmed');

  // 2. Merchant-operated profile + rollback handling (C-WP-16, C-INV-15).
  const moStore = openMerchantStore(h.path('m-mo.sqlite'));
  h.track(() => moStore.close());
  const fStore = openFacilitatorStore(h.path('fac-mo.sqlite'));
  h.track(() => fStore.close());

  const holder = { merchant: null };
  const proxy = new Proxy({}, { get: (_t, prop) => holder.merchant[prop] });
  const moServer = createMerchantHttpServer(proxy, {
    resourcePath: '/mo-item',
    allowLoopbackHttp: true,
  });
  const moOrigin = await listenLoopback(moServer, h);
  const moUrl = `${moOrigin}/mo-item`;

  const merchantKeypair = makeEphemeralKey();
  const merchantSigner = createMerchantReceiptSigner(merchantKeypair.privateKey, merchantKeypair.publicKeyHex);

  holder.merchant = createCommerceMerchant({
    profile: 'merchant-operated',
    merchantStore: moStore,
    registry,
    observe: bridge.observe,
    merchantSigner,
    resolveVaultOwners: () => [env.owner.keyHash],
    merchantOrderPort: {
      async submitOrder(id, tx, signedTxBase64) {
        const res = await env.provider.submitTx(Buffer.from(signedTxBase64, 'base64').toString('hex'), tx);
        return { id, tx: res.txId ?? tx, status: 'submitted' };
      },
      async readOrder(id) {
        const ord = moStore.getOrder(id);
        return { id, tx: ord?.tx ?? null, status: ord?.status ?? 'unknown' };
      },
    },
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
    catalog: [
      {
        url: moUrl,
        payTo: env.merchantKey.address,
        merchantHash: env.merchantHash,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const moTerms = await holder.merchant.quote(env.scope, moUrl, randomUUID());
  const readMo = await env.bundle.engine.read(env.scope);
  const builtMo = await env.bundle.engine.buildPay(readMo, {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    resource: null,
    quoteId: null,
  });
  const witMo = await env.bundle.engine.signDraft(builtMo.draft, {
    role: 'delegate',
    signer: env.delegate.signer,
  });
  const signedMoB64 = Buffer.from(
    await env.bundle.engine.assembleSignedTransaction(builtMo.draft, witMo),
    'hex'
  ).toString('base64');

  const client = createCommerceHttpClient({
    registry,
    genesisHash: PREPROD_GENESIS_DIGEST,
    allowLoopbackHttp: true,
    clock: () => TEST_NOW_MS,
  });
  const moBody = await client.submitMerchantOrderHttp(moOrigin, moTerms.quoteId, builtMo.draft.bodyHash, signedMoB64);
  assert.equal(moBody.operation.status, 'confirmed');
  assert.equal(moBody.operation.delivery, 'delivered');

  // Simulate rollback (block hash changes to BLK_B -> rolledBack -> reconciliation-required, bytes withheld).
  const prevObs = await env.provider.observeTx(builtMo.draft.bodyHash);
  env.provider.setObservation(builtMo.draft.bodyHash, {
    ...prevObs,
    point: { slot: TEST_TIP_SLOT, block: BLK_B },
    txBlock: BLK_B,
  });
  const rolledBack = await holder.merchant.reconcile(moTerms.quoteId);
  assert.equal(rolledBack.status, 'reconciliation-required');
  assert.equal(rolledBack.confirmed, false);
  assert.equal(rolledBack.delivery, 'disputed');
  assert.equal(rolledBack.deliveredOnce, true);
  assert.equal(holder.merchant.getDeliveredResource(moTerms.quoteId).resource, null);

  // Re-confirm on canonical BLK_B -> restored delivered.
  const reconfirmed = await holder.merchant.reconcile(moTerms.quoteId);
  assert.equal(reconfirmed.status, 'confirmed');
  assert.equal(reconfirmed.delivery, 'delivered');
  assert.deepEqual(holder.merchant.getDeliveredResource(moTerms.quoteId).resource, RESOURCE_BLOB);
});

test('C-V2-08: merchant-main.ts CLI entrypoint requires valid catalog, honest x402 availability, live quote, and real COSE auth', async (t) => {
  const h = createHarness(t);
  const secretPath = h.path('merchant_hmac_key.txt');
  writeFileSync(secretPath, 'ab'.repeat(32), { mode: 0o600 });

  const payToActor = makeEphemeralKey();
  const ownerActor = makeEphemeralKey();
  const wrongOwnerActor = makeEphemeralKey();
  const catalogPath = h.path('merchant-catalog.json');
  writeFileSync(
    catalogPath,
    JSON.stringify([
      {
        path: '/paid/resource',
        payTo: payToActor.address,
        asset: ADA_ASSET,
        amount: '2000000',
        maxTimeoutSeconds: 120,
        l1Confirmations: 1,
        resource: {
          mediaType: 'application/json',
          bodyJson: { service: 'warppact-live-catalog-test', ok: true },
        },
      },
    ]),
  );

  const vaultAccount = 'aa'.repeat(28);
  const ownersPath = h.path('vault-owners.json');
  writeFileSync(ownersPath, JSON.stringify({ [vaultAccount]: [ownerActor.keyHash] }));

  // Negative: missing WARPPACT_CATALOG_FILE fails closed with INVALID.
  await assert.rejects(
    startMerchantMain({
      env: {
        NETWORK: 'preprod',
        WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
        WARPPACT_MERCHANT_PORT: '0',
        WARPPACT_MERCHANT_DATA_DIR: h.path('merchant-data-no-cat'),
        WARPPACT_MERCHANT_HMAC_FILE: secretPath,
        WARPPACT_ALLOW_LOOPBACK_HTTP: 'true',
      },
    }),
    { code: 'INVALID' },
  );

  // Negative: malformed WARPPACT_CATALOG_FILE fails closed with INVALID.
  const badCatalogPath = h.path('bad-catalog.json');
  writeFileSync(badCatalogPath, '{not-json');
  await assert.rejects(
    startMerchantMain({
      env: {
        NETWORK: 'preprod',
        WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
        WARPPACT_MERCHANT_PORT: '0',
        WARPPACT_MERCHANT_DATA_DIR: h.path('merchant-data-bad-cat'),
        WARPPACT_MERCHANT_HMAC_FILE: secretPath,
        WARPPACT_CATALOG_FILE: badCatalogPath,
        WARPPACT_ALLOW_LOOPBACK_HTTP: 'true',
      },
    }),
    { code: 'INVALID' },
  );

  // Without facilitator configured, /health reports x402Available: false and quotes refuse cleanly.
  const dataDir = h.path('merchant-data');
  const runtime = await startMerchantMain({
    env: {
      NETWORK: 'preprod',
      WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
      WARPPACT_MERCHANT_PORT: '0',
      WARPPACT_MERCHANT_HOST: '127.0.0.1',
      WARPPACT_MERCHANT_DATA_DIR: dataDir,
      WARPPACT_MERCHANT_HMAC_FILE: secretPath,
      WARPPACT_CATALOG_FILE: catalogPath,
      WARPPACT_ALLOW_LOOPBACK_HTTP: 'true',
    },
  });
  h.track(() => runtime.close());

  const healthRes = await fetch(`${runtime.origin}/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.profile, 'x402-self-hosted');
  assert.equal(healthJson.x402Available, false);
  assert.match(healthJson.x402Reason ?? '', /unavailable|WARPPACT_FACILITATOR_URL/i);

  const scopeVal = {
    network: PREPROD_GENESIS_HASH,
    org: '22222222-2222-4222-8222-222222222222',
    account: vaultAccount,
    principal: '77777777-7777-4777-8777-777777777777',
  };
  const x402UnavailableRes = await fetch(`${runtime.origin}/paid/resource`, {
    method: 'GET',
    headers: {
      'idempotency-key': randomUUID(),
      'x-warppact-scope': JSON.stringify(scopeVal),
    },
  });
  assert.equal(x402UnavailableRes.status, 503);

  // Negative: missing secret file fails closed with AUTH.
  await assert.rejects(
    startMerchantMain({
      env: {
        NETWORK: 'preprod',
        WARPPACT_MERCHANT_PORT: '0',
        WARPPACT_MERCHANT_DATA_DIR: h.path('merchant-data-fail'),
        WARPPACT_CATALOG_FILE: catalogPath,
      },
    }),
    { code: 'AUTH' },
  );

  // Spawn real merchant-main.ts subprocess matching deploy/v2/compose.yaml with ZERO injected JS objects.
  const subDataDir = h.path('merchant-sub-data');
  const child = spawn(
    process.execPath,
    [resolve(ROOT, 'off-chain/commerce/src/v2/merchant-main.ts')],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        NETWORK: 'preprod',
        WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
        WARPPACT_MERCHANT_PORT: '18084',
        WARPPACT_MERCHANT_HOST: '127.0.0.1',
        WARPPACT_MERCHANT_PROFILE: 'merchant-operated',
        WARPPACT_MERCHANT_DATA_DIR: subDataDir,
        WARPPACT_MERCHANT_HMAC_FILE: secretPath,
        WARPPACT_CATALOG_FILE: catalogPath,
        WARPPACT_VAULT_OWNERS_FILE: ownersPath,
        WARPPACT_ALLOW_LOOPBACK_HTTP: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  h.track(() => {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGKILL');
    }
  });

  // Poll /health until ready (bounded 10s).
  let booted = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch('http://127.0.0.1:18084/health');
      if (r.status === 200) {
        const j = await r.json();
        assert.equal(j.ok, true);
        assert.equal(j.profile, 'merchant-operated');
        assert.equal(j.x402Available, false);
        booted = true;
        break;
      }
    } catch {
      // Wait for listen.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(booted, true, 'merchant-main.ts should respond 200 on /health');

  // Verify live quote loaded from WARPPACT_CATALOG_FILE works without injected catalog!
  const quoteRes = await fetch('http://127.0.0.1:18084/paid/resource', {
    method: 'GET',
    headers: {
      'idempotency-key': randomUUID(),
      'x-warppact-scope': JSON.stringify(scopeVal),
    },
  });
  assert.equal(quoteRes.status, 402);
  const quoteBody = await quoteRes.json();
  assert.equal(quoteBody.quote.requirements.amount, '2000000');
  assert.equal(quoteBody.quote.requirements.payTo, payToActor.address);

  // Verify real CIP-30 COSE signature check + vault owner resolution on spawned subprocess.
  const cst = require('@meshsdk/core-cst');
  await cst.Crypto.ready?.();
  const pkcs8Owner = ownerActor.privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawSeedOwner = Buffer.from(pkcs8Owner.subarray(pkcs8Owner.length - 32)).toString('hex');
  const cstSk = cst.Ed25519PrivateKey.fromNormalHex(rawSeedOwner);
  const cstAddr = cst.Cardano.Address.fromBech32(ownerActor.address);

  const chRes = await fetch('http://127.0.0.1:18084/owner/receipts/challenge', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: scopeVal, ownerKeyHash: ownerActor.keyHash }),
  });
  assert.equal(chRes.status, 200);
  const chData = await chRes.json();
  const coseSig = cst.signData(chData.messageHex, { address: cstAddr, key: cstSk });

  const listRes = await fetch('http://127.0.0.1:18084/owner/receipts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      scope: scopeVal,
      proof: {
        scheme: 'cip30-cose',
        nonce: chData.nonce,
        coseKeyHex: coseSig.key,
        coseSign1Hex: coseSig.signature,
      },
    }),
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.deepEqual(listJson.receipts, []);

  // Negative: unauthorized key hash is rejected by owner resolver.
  const badOwnerCh = await fetch('http://127.0.0.1:18084/owner/receipts/challenge', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: scopeVal, ownerKeyHash: wrongOwnerActor.keyHash }),
  });
  assert.equal(badOwnerCh.status, 403);

  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  child.kill('SIGTERM');
  const exitResult = await Promise.race([
    exitPromise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('SIGTERM shutdown timed out')), 5000)),
  ]);
  assert.equal(exitResult.code === 0 || exitResult.signal === 'SIGTERM', true);
});
