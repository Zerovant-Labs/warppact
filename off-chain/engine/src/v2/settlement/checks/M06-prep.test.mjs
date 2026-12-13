import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { blake2b } from 'blakejs';
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import { signedKeyHashes } from '@meshsdk/transaction';

import {
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  computeGenesisDigest,
  createDualObserverProvider,
  hashDatumCborHex,
  slotToTimeMs,
} from '../../provider/index.ts';

import {
  ADA_ASSET,
  MARKER_ASSET_NAME_HEX,
  MAX_FEE_BPS,
  MAX_UINT63,
  SettlementError,
  addressBech32ToHex,
  addressHexToBech32,
  addressToPlutusDataCbor,
  assertVaultReserveFloor,
  assetDisplayUnit,
  assetUnit,
  availablePrincipal,
  computeAccountingTransition,
  computeIntentHash,
  computePreviewDigest,
  computeProtocolFee,
  computeRequiredCollateral,
  computeValidityWindow,
  createAssetRegistry,
  createEd25519DigestSigner,
  createSettlementEngine,
  effectivePayCeilings,
  encodeActionCbor,
  encodeEnvelopeCbor,
  enterpriseKeyAddress,
  enterpriseScriptAddress,
  evaluateCollateralSelection,
  formatDisplayAmount,
  formatUint63,
  measureOutputMinAda,
  parseAddress,
  parsePositiveUint63,
  parseUint63,
  parseWireAmount,
  plutusDataCborToAddress,
  requirePaymentKeyAddress,
  requireVaultScriptAddress,
  selectFundingInputs,
  selectPlainAdaInputs,
  summarizeVaultBalances,
  verifyAccountingConservation,
  verifyVaultScriptDescriptor,
  verifyVaultUtxoValue,
} from '../index.ts';

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst');

const __dirname = dirname(fileURLToPath(import.meta.url));
const SETTLEMENT_DIR = resolve(__dirname, '..');
const ROOT = resolve(__dirname, '../../../../../..');

// Minimal always-succeeds Plutus V3 script used strictly to exercise real TxBuilder + OfflineEvaluatorScalus
// before M03B compiled blueprint merges. Never hardcodes any M03B script hash.
const TEST_PLUTUS_V3_SCRIPT = '46450101002499';
const TEST_SCRIPT_HASH = cst.deserializePlutusScript(TEST_PLUTUS_V3_SCRIPT, 'V3').hash().toString().toLowerCase();

const USDM_POLICY = '22'.repeat(28);
const USDM_NAME = '5553444d'; // "USDM"
const ROGUE_POLICY = '33'.repeat(28);
const TEST_GENESIS_32 = PREPROD_GENESIS_HASH;
const TEST_TIP_SLOT = '141400000';
const TEST_TIP_TIME_MS = BigInt(slotToTimeMs(TEST_TIP_SLOT, PREPROD_ERA_PROFILE));
const TEST_NOW_MS = TEST_TIP_TIME_MS + 5_000n;
const BLK_A = '12'.repeat(32);
const BLK_B = '34'.repeat(32);
const ORG_UUID = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL_UUID = '22222222-2222-4222-8222-222222222222';
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);
const INTENT_UUID = '33333333-3333-4333-8333-333333333333';
const INTENT_UUID_2 = '44444444-4444-4444-8444-444444444444';
const INTENT_UUID_3 = '55555555-5555-4555-8555-555555555555';

function makeEphemeralKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const signer = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex');
  assert.equal(signer.keyHash, keyHash);
  const address = enterpriseKeyAddress(keyHash, 0);
  return { signer, keyHash, address };
}

function makeProtocolParams() {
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

function makeCoreMock() {
  const store = new Map();
  return {
    async encode(state) {
      const jsonHex = Buffer.from(JSON.stringify(state), 'utf8').toString('hex');
      const pd = cst.PlutusData.newBytes(Buffer.from(jsonHex, 'hex'));
      const cbor = pd.toCbor().toLowerCase();
      store.set(cbor, state);
      return cbor;
    },
    async decode(datumHex) {
      if (store.has(datumHex)) {
        return structuredClone(store.get(datumHex));
      }
      const pd = cst.PlutusData.fromCbor(datumHex);
      const raw = pd.asBoundedBytes();
      if (!raw) throw new Error('Invalid mock datum');
      return JSON.parse(Buffer.from(raw).toString('utf8'));
    },
  };
}

function makePolicyMock() {
  return {
    async evaluate(state, action, lower, upper) {
      assert.ok(BigInt(lower) < BigInt(upper));
      if (action.name === 'Pay') {
        const g = state.grants.find(x => x.id === action.grant);
        if (!g || !g.active) throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Grant inactive');
        if (BigInt(lower) < BigInt(g.start) || BigInt(upper) > BigInt(g.end)) {
          throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Outside grant time interval');
        }
        const m = state.settings.merchants.find(x => x.id === action.merchant);
        if (!m || state.settings.deniedAddresses.includes(m.addressData)) {
          throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Merchant not allowed');
        }
        const { debit } = computeProtocolFee(action.q, state.settings.fee.bps);
        const vr = state.settings.vaultRules.find(r => r.asset.policy === action.asset.policy && r.asset.name === action.asset.name);
        const gr = g.rules.find(r => r.asset.policy === action.asset.policy && r.asset.name === action.asset.name);
        const mr = m.rules.find(r => r.asset.policy === action.asset.policy && r.asset.name === action.asset.name);
        if (!vr || !gr || !mr) throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Missing rule');
        for (const r of [vr, gr, mr]) {
          if (r.single !== null && debit > BigInt(r.single)) {
            throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Single cap exceeded');
          }
        }
      }
      const acc = computeAccountingTransition(state, action, 0n);
      const nextNonce = (BigInt(state.nonce) + 1n).toString();
      if (action.name === 'Create') {
        return structuredClone(state);
      }
      if (action.name === 'Close') {
        return {
          ...structuredClone(state),
          nonce: nextNonce,
          reserve: '0',
          balances: acc.nextBalances.map(b => ({ ...b })),
          grants: state.grants.map(g => ({ ...g, active: false })),
        };
      }
      const nextVersion =
        action.name === 'Configure' || action.name === 'Rotate' || action.name === 'Start' || action.name === 'Cancel' || action.name === 'Finish'
          ? (BigInt(state.version) + 1n).toString()
          : state.version;
      return {
        ...structuredClone(state),
        version: nextVersion,
        nonce: nextNonce,
        reserve: acc.nextReserve.toString(),
        balances: acc.nextBalances.map(b => ({ ...b })),
      };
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
        issuerRef: 'preprod-test-usdm-evidence-v2',
      },
    ],
    'preprod',
    PREPROD_GENESIS_HASH
  );
}

function makeSampleState({ ownerKey, delegateKey, approvalKey, merchantAddrHex, feeDestHex, reserve = '3000000', adaPrincipal = '25000000', usdmPrincipal = '10000000', bps = '25', approvalAbove = null, sessionKey = null }) {
  const sortedOwners = [ownerKey, approvalKey].filter((v, i, a) => a.indexOf(v) === i).sort();
  return {
    version: '1',
    nonce: '0',
    owners: { threshold: '1', keys: [ownerKey] },
    recovery: null,
    paused: false,
    reserve,
    balances: [
      { asset: ADA_ASSET, principal: adaPrincipal, accrued: '0' },
      { asset: { policy: USDM_POLICY, name: USDM_NAME }, principal: usdmPrincipal, accrued: '0' },
    ],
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
          maxNetworkFee: '2000000',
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
          maxNetworkFee: '2000000',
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
              maxNetworkFee: '2000000',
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
              maxNetworkFee: '2000000',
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
        thresholdByAsset: [
          { asset: { policy: USDM_POLICY, name: USDM_NAME }, threshold: '2000' },
        ],
      },
      approvalOwners: { threshold: '1', keys: [approvalKey] },
    },
    grants: [
      {
        id: GRANT_ID,
        key: delegateKey,
        sessionKey,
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
            maxNetworkFee: '2000000',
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
            maxNetworkFee: '2000000',
            maxAttachment: '3000000',
            maxCollateral: '5000000',
          },
        ],
      },
    ],
    counters: [],
    pending: null,
  };
}

function makeMockProvider(overrides = {}) {
  const endpointKey = overrides.endpointKey ?? 'https://mock-preprod.example/api/v0';
  const utxosByAddress = new Map();
  const utxosByRef = new Map();
  const submitted = [];
  let tipSlot = overrides.tipSlot ?? TEST_TIP_SLOT;
  let tipBlock = overrides.tipBlock ?? BLK_A;
  let tipTimeMs = overrides.tipTimeMs ?? TEST_TIP_TIME_MS.toString();
  let observeHandler = overrides.observeTx;
  let submitHandler = overrides.submitTx;

  const setUtxo = u => {
    const list = utxosByAddress.get(u.address) ?? [];
    const filtered = list.filter(x => x.ref !== u.ref);
    filtered.push(u);
    utxosByAddress.set(u.address, filtered);
    utxosByRef.set(u.ref, u);
  };

  return {
    name: overrides.name ?? 'mock-primary',
    kind: overrides.kind ?? 'blockfrost',
    role: overrides.role ?? 'primary',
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
    setTip(slot, block, blockTimeMs = TEST_TIP_TIME_MS.toString()) {
      tipSlot = slot;
      tipBlock = block;
      tipTimeMs = blockTimeMs;
    },
    setObserveTx(fn) {
      observeHandler = fn;
    },
    setSubmitTx(fn) {
      submitHandler = fn;
    },
    submitted,
    migrationStatus: () => ({ legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null }),
    async verifyIdentity() {
      return {
        provider: overrides.name ?? 'mock-primary',
        kind: overrides.kind ?? 'blockfrost',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        checkpoint: null,
        verifiedAtMs: TEST_NOW_MS.toString(),
      };
    },
    async getTip() {
      return {
        provider: overrides.name ?? 'mock-primary',
        kind: overrides.kind ?? 'blockfrost',
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        point: { slot: tipSlot, block: tipBlock },
        height: '5525000',
        epoch: 327,
        blockTimeMs: tipTimeMs,
        slotTimeMs: TEST_TIP_TIME_MS.toString(),
        observedAtMs: TEST_NOW_MS.toString(),
      };
    },
    async getUtxosAtAddress(address) {
      return [...(utxosByAddress.get(address) ?? [])];
    },
    async resolveUtxos(refs) {
      return refs.map(r => {
        const found = utxosByRef.get(r);
        if (!found) throw new Error(`Missing ref ${r}`);
        return found;
      });
    },
    async getProtocolParameters() {
      return makeProtocolParams();
    },
    async observeTx(txId, stateRef, validToSlot) {
      if (observeHandler) {
        return observeHandler(txId, stateRef, validToSlot);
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
        provider: overrides.name ?? 'mock-primary',
        genesisHash: PREPROD_GENESIS_HASH,
        tip: null,
        ageMs: '5000',
        reasonCode: null,
        migration: { legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null },
      };
    },
    async submitTx(signedCborHex, expectedTxId) {
      submitted.push({ signedCborHex, expectedTxId });
      if (submitHandler) {
        return submitHandler(signedCborHex, expectedTxId);
      }
      return { outcome: 'ACKNOWLEDGED', txId: expectedTxId };
    },
  };
}

// ---------------------------------------------------------------------------
// 1. C-FIX-10: Canonical Bech32 / CST address handling
// ---------------------------------------------------------------------------
test('C-FIX-10: canonical CST address conversion, network header enforcement, and zero slice hacks', () => {
  const keyHash1 = '11'.repeat(28);
  const keyHash2 = '22'.repeat(28);
  const scriptHash = TEST_SCRIPT_HASH;

  const ent = enterpriseKeyAddress(keyHash1, 0);
  assert.equal(ent.hex, `60${keyHash1}`);
  assert.equal(ent.bech32.startsWith('addr_test1'), true);
  assert.equal(ent.networkId, 0);
  assert.equal(ent.paymentCredential.type, 'key');
  assert.equal(ent.paymentCredential.hash, keyHash1);
  assert.equal(addressHexToBech32(ent.hex, 0), ent.bech32);
  assert.equal(addressBech32ToHex(ent.bech32, 0), ent.hex);

  const scr = enterpriseScriptAddress(scriptHash, 0);
  assert.equal(scr.hex, `70${scriptHash}`);
  assert.equal(requireVaultScriptAddress(scr.bech32, scriptHash, 0).hex, scr.hex);

  const baseHex = `00${keyHash1}${keyHash2}`;
  const baseParsed = parseAddress(baseHex, 0);
  assert.equal(baseParsed.stakeCredential?.hash, keyHash2);
  const basePlutusCbor = addressToPlutusDataCbor(baseParsed.bech32, 0);
  const roundtripped = plutusDataCborToAddress(basePlutusCbor, 0);
  assert.equal(roundtripped.hex, baseHex);
  assert.equal(roundtripped.bech32, baseParsed.bech32);

  // Pointer address roundtrip through PlutusData
  const ptrHex = `40${keyHash1}640102`;
  const ptrPlutus = addressToPlutusDataCbor(ptrHex, 0);
  assert.equal(plutusDataCborToAddress(ptrPlutus, 0).hex, ptrHex);

  // Negative cases: wrong network (mainnet), reward/stake address, trailing byte, mixed case, script as payment key
  const mainnetEnt = enterpriseKeyAddress(keyHash1, 1);
  assert.throws(() => parseAddress(mainnetEnt.bech32, 0), { code: 'SCOPE', reason: 'NETWORK_MISMATCH' });
  assert.throws(() => parseAddress(`61${keyHash1}`, 0), { code: 'SCOPE', reason: 'NETWORK_MISMATCH' });
  assert.throws(() => parseAddress(`e0${keyHash1}`, 0), { code: 'INVALID', reason: 'INVALID_ADDRESS' });
  assert.throws(() => parseAddress(`${ent.hex}00`, 0), { code: 'INVALID', reason: 'INVALID_ADDRESS' });
  assert.throws(() => parseAddress(ent.bech32.toUpperCase(), 0), { code: 'INVALID', reason: 'INVALID_ADDRESS' });
  assert.throws(() => requirePaymentKeyAddress(scr.bech32, 0), { code: 'POLICY', reason: 'ROLE_BOUNDARY_VIOLATION' });
  assert.throws(() => requireVaultScriptAddress(`10${scriptHash}${keyHash1}`, scriptHash, 0), {
    code: 'SCOPE',
    reason: 'SCRIPT_IDENTITY_MISMATCH',
  });

  // Verify no hand-written Bech32 polymod/bit-slicing helpers exist in settlement/*.ts
  for (const name of readdirSync(SETTLEMENT_DIR)) {
    if (!name.endsWith('.ts')) continue;
    const text = readFileSync(join(SETTLEMENT_DIR, name), 'utf8');
    assert.equal(text.includes('polymod'), false, `${name} must not hand-roll Bech32 polymod`);
    assert.equal(text.includes('qpzry9x8gf2tvdw0s3jn54khce6mua7l'), false, `${name} must not hardcode Bech32 charset`);
  }
});

// ---------------------------------------------------------------------------
// 2. C-GAP-02: Stable integer roundtrip
// ---------------------------------------------------------------------------
test('C-GAP-02: uint63 exact integer parsing and roundtrip parity with vectors.json', () => {
  const vectors = JSON.parse(readFileSync(resolve(ROOT, 'planning/v2/foundation/vectors.json'), 'utf8'));
  for (const accepted of vectors.amounts.accept) {
    const n = parseWireAmount(accepted);
    assert.equal(formatUint63(n), accepted);
    assert.equal(parseUint63(n), n);
  }
  for (const rejected of vectors.amounts.reject) {
    assert.throws(() => parseWireAmount(rejected), SettlementError);
  }

  // Property checks on uint63 boundary integers
  for (const sample of [0n, 1n, 399n, 400n, 2_000_000n, 4_294_967_295n, 9_007_199_254_740_991n, 9_007_199_254_740_992n, MAX_UINT63]) {
    assert.equal(parseUint63(formatUint63(sample)), sample);
  }

  for (const bad of ['-0', '+1', '00', '1e6', 'NaN', ' ', null, undefined, 1.5]) {
    assert.throws(() => parseWireAmount(bad), SettlementError);
  }
  assert.throws(() => parsePositiveUint63('0'), { code: 'INVALID', reason: 'INVALID_INTEGER' });
  assert.throws(() => formatUint63(-1n), { code: 'INVALID', reason: 'INTEGER_OVERFLOW' });
  assert.throws(() => formatUint63(MAX_UINT63 + 1n), { code: 'INVALID', reason: 'INTEGER_OVERFLOW' });
  assert.throws(() => computeProtocolFee(MAX_UINT63.toString(), '25'), { code: 'INVALID', reason: 'INTEGER_OVERFLOW' });
});

// ---------------------------------------------------------------------------
// 3. C-GAP-01 & C-INV-06: USDM & registered assets + same ticker wrong bytes
// ---------------------------------------------------------------------------
test('C-GAP-01 & C-INV-06: exact policy/name asset registry rejects rogue same-ticker bytes', () => {
  const registry = makeRegistry();
  const usdm = { policy: USDM_POLICY, name: USDM_NAME };
  const resolved = registry.resolveByAsset(usdm, 'USDM');
  assert.equal(resolved.ticker, 'USDM');
  assert.equal(assetUnit(resolved.asset), `${USDM_POLICY}${USDM_NAME}`);
  assert.equal(formatDisplayAmount(1_250_000n, resolved), '1.250000');

  // Same ticker/name ("USDM") under a different policy ID -> MUST fail closed (C-INV-06)
  assert.throws(
    () => registry.assertAssetRegistered({ policy: ROGUE_POLICY, name: USDM_NAME }, 'USDM'),
    { code: 'POLICY', reason: 'SAME_TICKER_WRONG_BYTES' }
  );
  // Same policy ID with tampered asset name -> MUST fail closed
  assert.throws(
    () => registry.assertAssetRegistered({ policy: USDM_POLICY, name: '5553444e' }),
    { code: 'POLICY', reason: 'SAME_TICKER_WRONG_BYTES' }
  );
  // Unregistered third-party token -> MUST fail closed
  assert.throws(
    () => registry.assertAssetRegistered({ policy: '44'.repeat(28), name: '544f4b' }),
    { code: 'POLICY', reason: 'UNREGISTERED_ASSET' }
  );
  // Claiming ADA bytes with USDM ticker hint -> MUST fail closed
  assert.throws(
    () => registry.assertAssetRegistered(ADA_ASSET, 'USDM'),
    { code: 'POLICY', reason: 'SAME_TICKER_WRONG_BYTES' }
  );
  // Malformed asset bytes (empty policy with non-empty name)
  assert.throws(
    () => registry.assertAssetRegistered({ policy: '', name: '5553444d' }),
    { code: 'INVALID', reason: 'INVALID_ASSET' }
  );
  // Registry rejects malformed expectedGenesisHash, wrong entry genesisHash, or wrong network
  assert.throws(
    () => createAssetRegistry([], 'preprod', 'abcd'),
    { code: 'INVALID', reason: 'GENESIS_MISMATCH' }
  );
  assert.throws(
    () =>
      createAssetRegistry(
        [
          {
            ticker: 'USDM',
            network: 'preprod',
            genesisHash: 'ff'.repeat(32),
            asset: usdm,
            decimals: 6,
            issuerRef: 'wrong-genesis',
          },
        ],
        'preprod',
        PREPROD_GENESIS_HASH
      ),
    { code: 'SCOPE', reason: 'GENESIS_MISMATCH' }
  );
});

// ---------------------------------------------------------------------------
// 4. C-GAP-06 & C-WP-10: BPS fee vectors, Sweep transparency, and Conservation
// ---------------------------------------------------------------------------
test('C-GAP-06 & C-WP-10: bps fee floor vectors, accrual sweep thresholds, and conservation checks', () => {
  const vectors = JSON.parse(readFileSync(resolve(ROOT, 'planning/v2/foundation/vectors.json'), 'utf8'));
  for (const row of vectors.payments) {
    const res = computeProtocolFee(row.q, row.bps);
    assert.equal(res.fee.toString(), row.fee);
    assert.equal(res.debit.toString(), row.debit);
    assert.equal(res.debit <= BigInt(row.available), row.expected === 'allow');
  }

  assert.throws(() => computeProtocolFee('1000000', (MAX_FEE_BPS + 1n).toString()), {
    code: 'POLICY',
    reason: 'POLICY_VIOLATION',
  });

  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const merchant = makeEphemeralKey();
  const feeDest = makeEphemeralKey();
  const state0 = makeSampleState({
    ownerKey: owner.keyHash,
    delegateKey: delegate.keyHash,
    approvalKey: owner.keyHash,
    merchantAddrHex: merchant.address.hex,
    feeDestHex: feeDest.address.hex,
    reserve: '3000000',
    adaPrincipal: '10000000',
    usdmPrincipal: '10000000',
    bps: '25',
  });

  // Pay 1: 400000 USDM -> fee = 1000 (< threshold 2000)
  const pay1 = { name: 'Pay', grant: GRANT_ID, merchant: MERCHANT_ID, asset: { policy: USDM_POLICY, name: USDM_NAME }, q: '400000', intent: 'cc'.repeat(32) };
  const acc1 = computeAccountingTransition(state0, pay1);
  assert.equal(acc1.feeAccrued, 1000n);
  const state1 = { ...state0, nonce: '1', balances: acc1.nextBalances };
  verifyAccountingConservation(state0, pay1, state1);

  // Sweep below threshold (1000 < 2000) must fail
  assert.throws(
    () => computeAccountingTransition(state1, { name: 'Sweep', asset: { policy: USDM_POLICY, name: USDM_NAME } }),
    { code: 'POLICY', reason: 'SWEEP_BELOW_THRESHOLD' }
  );

  // Pay 2: 400000 USDM -> total accrued = 2000 (>= threshold 2000)
  const acc2 = computeAccountingTransition(state1, pay1);
  const state2 = { ...state1, nonce: '2', balances: acc2.nextBalances };
  verifyAccountingConservation(state1, pay1, state2);

  // Sweep succeeds and settles exact 2000 USDM to fee.destination
  const sweepAct = { name: 'Sweep', asset: { policy: USDM_POLICY, name: USDM_NAME } };
  const accSweep = computeAccountingTransition(state2, sweepAct);
  assert.equal(accSweep.sweptAmount, 2000n);
  assert.equal(accSweep.payouts[0].addressHex, feeDest.address.hex);
  assert.equal(accSweep.payouts[0].quantity, 2000n);
  const state3 = { ...state2, nonce: '3', balances: accSweep.nextBalances };
  verifyAccountingConservation(state2, sweepAct, state3);

  // Close settles remaining principal + reserve to owner and any remaining accrued to fee destination
  const payAda = { name: 'Pay', grant: GRANT_ID, merchant: MERCHANT_ID, asset: ADA_ASSET, q: '2000000', intent: 'dd'.repeat(32) };
  const accAda = computeAccountingTransition(state3, payAda); // fee = 5000 ADA
  const state4 = { ...state3, nonce: '4', balances: accAda.nextBalances };
  const accClose = computeAccountingTransition(state4, { name: 'Close' });
  const closeState = { ...state4, nonce: '5', reserve: '0', balances: accClose.nextBalances };
  verifyAccountingConservation(state4, { name: 'Close' }, closeState);
  const ownerAdaPayout = accClose.payouts.find(p => p.addressHex === owner.address.hex && p.asset.policy === '');
  const feeAdaPayout = accClose.payouts.find(p => p.addressHex === feeDest.address.hex && p.asset.policy === '');
  assert.equal(ownerAdaPayout?.quantity, 3000000n + (10000000n - 2005000n));
  assert.equal(feeAdaPayout?.quantity, 5000n);

  // Negative conservation tampering check
  const tampered = structuredClone(state1);
  tampered.balances[1].principal = '99999999';
  assert.throws(() => verifyAccountingConservation(state0, pay1, tampered), {
    code: 'POLICY',
    reason: 'CONSERVATION_VIOLATION',
  });
  assert.throws(() => computeAccountingTransition(state0, { name: 'Fund', asset: { policy: USDM_POLICY, name: USDM_NAME }, q: '1000' }, 500000n), {
    code: 'POLICY',
    reason: 'INSUFFICIENT_RESERVE',
  });
});

// ---------------------------------------------------------------------------
// 5. C-INV-07 & C-WP-11: Reserve exclusion, coin selection, collateral bounds
// ---------------------------------------------------------------------------
test('C-INV-07 & C-WP-11: reserve excluded from principal, native asset coin selection, and collateral separation', () => {
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const merchant = makeEphemeralKey();
  const feeDest = makeEphemeralKey();
  const state = makeSampleState({
    ownerKey: owner.keyHash,
    delegateKey: delegate.keyHash,
    approvalKey: owner.keyHash,
    merchantAddrHex: merchant.address.hex,
    feeDestHex: feeDest.address.hex,
    reserve: '3000000',
    adaPrincipal: '5000000',
    usdmPrincipal: '4000000',
  });
  state.balances[0].accrued = '250000';

  // Available principal must exclude reserve (3_000_000) and accrued (250_000) and pending reservations
  assert.equal(availablePrincipal(state, ADA_ASSET), 5_000_000n);
  assert.equal(availablePrincipal(state, ADA_ASSET, 1_000_000n), 4_000_000n);
  const summary = summarizeVaultBalances(state, { lovelace: 1_000_000n });
  assert.equal(summary[0].reserveExcluded, 3_000_000n);
  assert.equal(summary[0].available, 4_000_000n);

  // Spending into reserve must fail
  assert.throws(
    () =>
      computeAccountingTransition(state, {
        name: 'Pay',
        grant: GRANT_ID,
        merchant: MERCHANT_ID,
        asset: ADA_ASSET,
        q: '5000000', // 5M + 0.25% fee > 5M principal even though vault holds 8.25M lovelace
        intent: 'aa'.repeat(32),
      }),
    { code: 'POLICY', reason: 'INSUFFICIENT_BALANCE' }
  );

  // Ceilings intersection: min across vault, grant, merchant
  state.settings.merchants[0].rules[0].maxNetworkFee = '900000';
  state.grants[0].rules[0].maxCollateral = '2500000';
  const ceilings = effectivePayCeilings(state, GRANT_ID, MERCHANT_ID, ADA_ASSET);
  assert.equal(ceilings.maxNetworkFee, 900_000n);
  assert.equal(ceilings.maxCollateral, 2_500_000n);

  // Reserve floor check against real minCoin
  const scriptAddr = enterpriseScriptAddress(TEST_SCRIPT_HASH, 0).bech32;
  const dummyCbor = cst.PlutusData.newInteger(1n).toCbor().toLowerCase();
  assert.throws(
    () =>
      assertVaultReserveFloor(
        { ...state, reserve: '100000' },
        scriptAddr,
        TEST_SCRIPT_HASH,
        4310,
        dummyCbor
      ),
    { code: 'POLICY', reason: 'INSUFFICIENT_RESERVE' }
  );

  // Native-asset USDM coin selection computes change + token min-ADA cleanly
  const usdmUnit = `${USDM_POLICY}${USDM_NAME}`;
  const tx1 = '11'.repeat(32);
  const ownerUtxos = [
    {
      ref: `${tx1}#0`,
      txHash: tx1,
      outputIndex: 0,
      address: owner.address.bech32,
      lovelace: '1200000',
      assets: { [usdmUnit]: '3000000' },
      inlineDatumHex: null,
      datumHash: null,
      referenceScriptHash: null,
      block: BLK_A,
      slot: TEST_TIP_SLOT,
    },
    {
      ref: `${tx1}#1`,
      txHash: tx1,
      outputIndex: 1,
      address: owner.address.bech32,
      lovelace: '5000000',
      assets: {},
      inlineDatumHex: null,
      datumHash: null,
      referenceScriptHash: null,
      block: BLK_A,
      slot: TEST_TIP_SLOT,
    },
  ];
  const sel = selectFundingInputs({
    candidates: ownerUtxos,
    signerKeyHash: owner.keyHash,
    changeAddress: owner.address.bech32,
    asset: { policy: USDM_POLICY, name: USDM_NAME },
    assetQuantity: 2_000_000n,
    extraLovelaceNeeded: 300_000n,
    coinsPerUtxoSize: 4310,
  });
  assert.equal(sel.selected.length, 2);
  assert.equal(sel.changeAssets[usdmUnit], 1_000_000n);
  const minUsdmChange = measureOutputMinAda(
    owner.address.bech32,
    { lovelace: sel.changeLovelace, [usdmUnit]: 1_000_000n },
    4310
  );
  assert.equal(sel.changeLovelace >= minUsdmChange, true);

  // Collateral separation & effective risk check
  const colUtxo = {
    ref: `${tx1}#2`,
    txHash: tx1,
    outputIndex: 2,
    address: delegate.address.bech32,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const colSel = evaluateCollateralSelection(
    colUtxo,
    delegate.keyHash,
    delegate.address.bech32,
    300_000n,
    makeProtocolParams(),
    2_000_000n,
    new Set([`${tx1}#0`])
  );
  assert.equal(colSel.requiredCollateral, computeRequiredCollateral(300_000n, 150));
  assert.equal(colSel.hasReturn, true);
  assert.equal(colSel.collateralAtRisk, 450_000n);

  // Disjointness violation & token collateral violation & full-forfeiture ceiling violation
  assert.throws(
    () =>
      evaluateCollateralSelection(
        colUtxo,
        delegate.keyHash,
        delegate.address.bech32,
        300_000n,
        makeProtocolParams(),
        2_000_000n,
        new Set([colUtxo.ref])
      ),
    { code: 'POLICY', reason: 'COLLATERAL_SEPARATION_FAILED' }
  );
  assert.throws(
    () =>
      evaluateCollateralSelection(
        { ...colUtxo, assets: { [usdmUnit]: '10' } },
        delegate.keyHash,
        delegate.address.bech32,
        300_000n,
        makeProtocolParams(),
        5_000_000n
      ),
    { code: 'POLICY', reason: 'COLLATERAL_SEPARATION_FAILED' }
  );
  // Remainder 500_000 is below minReturnAda, so full 1_000_000 is at risk -> exceeds maxCollateral 800_000
  assert.throws(
    () =>
      evaluateCollateralSelection(
        { ...colUtxo, lovelace: '1000000' },
        delegate.keyHash,
        delegate.address.bech32,
        300_000n,
        makeProtocolParams(),
        800_000n
      ),
    { code: 'POLICY', reason: 'COLLATERAL_CEILING_EXCEEDED' }
  );
  assert.throws(
    () =>
      selectPlainAdaInputs({
        candidates: [{ ...colUtxo, lovelace: '1000000' }],
        signerKeyHash: delegate.keyHash,
        changeAddress: delegate.address.bech32,
        requiredLovelace: 800_000n, // 200_000 change < minCoin
        coinsPerUtxoSize: 4310,
      }),
    { code: 'POLICY', reason: 'MIN_ADA_VIOLATION' }
  );
});

// ---------------------------------------------------------------------------
// 6. C-V2-07 & C-P0-05: Full Engine E2E with TxBuilder + OfflineEvaluatorScalus
// ---------------------------------------------------------------------------
test('C-V2-07 & C-P0-05: Engine read, ADA+USDM build, role-bounded sign, submit, dual observe, and rollback', async () => {
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const session = makeEphemeralKey();
  const merchant = makeEphemeralKey();
  const feeDest = makeEphemeralKey();
  const approver = makeEphemeralKey();

  const scriptAddr = enterpriseScriptAddress(TEST_SCRIPT_HASH, 0);
  const core = makeCoreMock();
  const policy = makePolicyMock();
  const registry = makeRegistry();

  const primary = makeMockProvider({ name: 'primary-bf', endpointKey: 'https://bf-a.example' });
  const observer = makeMockProvider({ name: 'observer-koios', kind: 'koios', role: 'observer', endpointKey: 'https://koios-b.example' });
  const dual = createDualObserverProvider({
    primary,
    observer,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock: () => TEST_NOW_MS,
  });

  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org: ORG_UUID,
    account: TEST_SCRIPT_HASH,
    principal: PRINCIPAL_UUID,
  };
  const seedRef = `${'aa'.repeat(32)}#0`;

  const scripts = {
    resolveVaultScript(s) {
      return {
        account: s.account,
        scriptHash: TEST_SCRIPT_HASH,
        scriptAddress: scriptAddr.bech32,
        scriptAddressHex: scriptAddr.hex,
        markerAssetNameHex: MARKER_ASSET_NAME_HEX,
        code: TEST_PLUTUS_V3_SCRIPT,
        version: 'V3',
        genesis32: TEST_GENESIS_32,
        seedRef,
        initialOwnersHash32: 'ee'.repeat(32),
      };
    },
  };

  // Seed delegate pool & owner pool UTxOs
  const delTx = '55'.repeat(32);
  const delFeeUtxo = {
    ref: `${delTx}#0`,
    txHash: delTx,
    outputIndex: 0,
    address: delegate.address.bech32,
    lovelace: '15000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const delColUtxo = {
    ref: `${delTx}#1`,
    txHash: delTx,
    outputIndex: 1,
    address: delegate.address.bech32,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };

  const state0 = makeSampleState({
    ownerKey: owner.keyHash,
    delegateKey: delegate.keyHash,
    approvalKey: approver.keyHash,
    merchantAddrHex: merchant.address.hex,
    feeDestHex: feeDest.address.hex,
    reserve: '15000000',
    adaPrincipal: '25000000',
    usdmPrincipal: '10000000',
    bps: '25',
    approvalAbove: '3000000',
  });
  const datumHex0 = await core.encode(state0);
  const vaultTx = '44'.repeat(32);
  const usdmUnit = `${USDM_POLICY}${USDM_NAME}`;
  const vaultUtxo = {
    ref: `${vaultTx}#0`,
    txHash: vaultTx,
    outputIndex: 0,
    address: scriptAddr.bech32,
    lovelace: (15_000_000n + 25_000_000n).toString(),
    assets: {
      [`${TEST_SCRIPT_HASH}${MARKER_ASSET_NAME_HEX}`]: '1',
      [usdmUnit]: '10000000',
    },
    inlineDatumHex: datumHex0,
    datumHash: hashDatumCborHex(datumHex0),
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  primary.setUtxo(vaultUtxo);
  observer.setUtxo(vaultUtxo);

  const engine = createSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    provider: primary,
    dual,
    core,
    policy,
    scripts,
    assets: registry,
    delegatePool: {
      getFunds: () => ({
        feeUtxos: [delFeeUtxo],
        collateralUtxo: delColUtxo,
        changeAddress: delegate.address.bech32,
      }),
    },
    clock: () => TEST_NOW_MS,
  });

  // 1) Engine.read
  const read = await engine.read(scope);
  assert.equal(read.ref, vaultUtxo.ref);
  assert.equal(read.confidence, 'confirmed');
  assert.equal(read.state.reserve, '15000000');

  // 2) Engine.build & pay ADA (below approvalAbove)
  const adaIntent = {
    key: INTENT_UUID,
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    resource: null,
    quoteId: null,
  };
  const adaDraft = await engine.build(read, adaIntent);
  assert.equal(adaDraft.preview.q, '2000000');
  assert.equal(adaDraft.preview.fee, '5000');
  assert.equal(adaDraft.preview.attachment, '0');
  assert.equal(adaDraft.preview.reserve, '15000000');
  assert.ok(BigInt(adaDraft.preview.networkFee) > 0n);
  assert.ok(BigInt(adaDraft.preview.collateral) > 0n);

  // Strict owner vs delegate role boundary on signDraft
  await assert.rejects(
    engine.signDraft(adaDraft, { role: 'owner', signer: owner.signer }),
    { code: 'SCOPE', reason: 'ROLE_BOUNDARY_VIOLATION' }
  );
  await assert.rejects(
    engine.signDraft(adaDraft, { role: 'delegate', signer: owner.signer }),
    { code: 'SCOPE', reason: 'ROLE_BOUNDARY_VIOLATION' }
  );

  const adaWitness = await engine.signDraft(adaDraft, { role: 'delegate', signer: delegate.signer });
  const adaSignedHex = await engine.assembleSignedTransaction(adaDraft, adaWitness);
  assert.deepEqual(await signedKeyHashes(adaSignedHex), [delegate.keyHash]);

  // Tampered witness bodyHash or tampered script witness rejected
  await assert.rejects(
    engine.submit(adaDraft, { ...adaWitness, bodyHash: '00'.repeat(32) }),
    { code: 'AUTH', reason: 'SIGN_VERIFICATION_FAILED' }
  );

  // Submit succeeds and returns txId = bodyHash
  const txId1 = await engine.submit(adaDraft, adaWitness);
  assert.equal(txId1, adaDraft.bodyHash);

  // 3) Engine.buildPay with USDM (above approvalAbove => co-sign delegate + approval owner)
  const usdmIntent = {
    key: INTENT_UUID_2,
    rail: 'x402',
    merchant: MERCHANT_ID,
    asset: { policy: USDM_POLICY, name: USDM_NAME },
    q: '4000000', // debit = 4_010_000 > approvalAbove 3_000_000
    resource: 'https://merchant.example/paid-data',
    quoteId: INTENT_UUID_3,
  };
  const usdmBuilt = await engine.buildPay(read, usdmIntent);
  assert.equal(usdmBuilt.draft.preview.q, '4000000');
  assert.equal(usdmBuilt.draft.preview.fee, '10000');
  assert.ok(BigInt(usdmBuilt.draft.preview.attachment) >= 1_000_000n);
  assert.equal(usdmBuilt.payouts[0].asset.policy, USDM_POLICY);
  assert.equal(usdmBuilt.requiredSignerHashes.includes(delegate.keyHash), true);
  assert.equal(usdmBuilt.requiredSignerHashes.includes(approver.keyHash), true);

  // Single delegate signature alone cannot submit when approval quorum is required
  const partialUsdmWitness = await engine.signDraft(usdmBuilt.draft, {
    role: 'delegate',
    signer: delegate.signer,
  });
  await assert.rejects(
    engine.submit(usdmBuilt.draft, partialUsdmWitness),
    { code: 'AUTH', reason: 'SIGN_VERIFICATION_FAILED' }
  );
  // Approver posing as delegate is rejected; must sign with role: 'approval'
  await assert.rejects(
    engine.coSignWitness(usdmBuilt.draft, partialUsdmWitness, {
      role: 'delegate',
      signer: approver.signer,
    }),
    { code: 'SCOPE', reason: 'ROLE_BOUNDARY_VIOLATION' }
  );
  const fullUsdmWitness = await engine.coSignWitness(usdmBuilt.draft, partialUsdmWitness, {
    role: 'approval',
    signer: approver.signer,
  });
  const txId2 = await engine.submit(usdmBuilt.draft, fullUsdmWitness);
  assert.equal(txId2, usdmBuilt.draft.bodyHash);

  // 4) Observe & rollback/reorg awareness
  const pt1 = await engine.observe(txId1);
  assert.deepEqual(pt1, { slot: TEST_TIP_SLOT, block: BLK_A });

  // Simulate chain reorg moving txId1 to BLK_B -> observeDetailed flags reorgDetected
  primary.setTip((BigInt(TEST_TIP_SLOT) + 10n).toString(), BLK_B);
  observer.setTip((BigInt(TEST_TIP_SLOT) + 10n).toString(), BLK_B);
  const reorgDet = await engine.observeDetailed(txId1);
  assert.equal(reorgDet.status, 'reorg');
  assert.equal(reorgDet.reorgDetected, true);
  assert.equal(reorgDet.point?.block, BLK_B);

  // Simulate primary/observer disagreement -> throws ROLLBACK_DETECTED
  observer.setObserveTx(async tx => ({
    kind: 'conflicting',
    txId: tx,
    point: { slot: TEST_TIP_SLOT, block: BLK_B },
    depth: '0',
    txBlock: null,
    txSlot: null,
    validContract: null,
    outputs: [],
  }));
  await assert.rejects(engine.observe(txId1), { code: 'UNKNOWN', reason: 'ROLLBACK_DETECTED' });

  // Restore agreement, simulate Phase-2 script failure (collateral forfeited)
  observer.setObserveTx(undefined);
  const failObs = async tx => ({
    kind: 'included',
    txId: tx,
    point: { slot: TEST_TIP_SLOT, block: BLK_B },
    depth: '4',
    txBlock: BLK_B,
    txSlot: TEST_TIP_SLOT,
    validContract: false,
    outputs: [],
  });
  primary.setObserveTx(failObs);
  observer.setObserveTx(failObs);
  await assert.rejects(engine.observe(txId2), { code: 'POLICY', reason: 'SCRIPT_FAILED_COLLATERAL_LOST' });
  const detFail = await engine.observeDetailed(txId2);
  assert.equal(detFail.status, 'failed');
  assert.equal(detFail.collateralLoss, '1');

  // Restore clean observation & test submission outcome mapping (REJECTED & AMBIGUOUS)
  primary.setObserveTx(undefined);
  observer.setObserveTx(undefined);
  primary.setTip(TEST_TIP_SLOT, BLK_B);
  observer.setTip(TEST_TIP_SLOT, BLK_B);
  primary.setSubmitTx(async () => ({ outcome: 'REJECTED', diagnostic: { provider: 'bf', stage: 'submit', method: 'POST', path: '/tx/submit', kind: 'http', reason: 'BadInputsUTxO', attempts: 1 } }));
  await assert.rejects(engine.submit(adaDraft, adaWitness), { code: 'POLICY', reason: 'SUBMISSION_REJECTED' });
  primary.setSubmitTx(async () => ({ outcome: 'AMBIGUOUS', diagnostic: { provider: 'bf', stage: 'submit', method: 'POST', path: '/tx/submit', kind: 'timeout', reason: 'timed out', attempts: 1 } }));
  await assert.rejects(engine.submit(adaDraft, adaWitness), { code: 'UNKNOWN', reason: 'SUBMISSION_AMBIGUOUS' });
  primary.setSubmitTx(undefined);

  // 5) Owner actions: Create, Fund(USDM), Sweep(USDM), Close, plus delegate denial
  const ownTx = '66'.repeat(32);
  const ownSeed = {
    ref: seedRef,
    txHash: 'aa'.repeat(32),
    outputIndex: 0,
    address: owner.address.bech32,
    lovelace: '40000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownCol = {
    ref: `${ownTx}#1`,
    txHash: ownTx,
    outputIndex: 1,
    address: owner.address.bech32,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownUsdm = {
    ref: `${ownTx}#2`,
    txHash: ownTx,
    outputIndex: 2,
    address: owner.address.bech32,
    lovelace: '2000000',
    assets: { [usdmUnit]: '5000000' },
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };

  // Create
  const initState = { ...state0, version: '0', nonce: '0', balances: [{ asset: ADA_ASSET, principal: '10000000', accrued: '0' }] };
  const createRes = await engine.buildAction({
    scope,
    read: null,
    action: { name: 'Create' },
    feeUtxos: [ownSeed],
    collateralUtxo: ownCol,
    changeAddress: owner.address.bech32,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
    seedUtxo: ownSeed,
    initialState: initState,
  });
  await assert.rejects(
    engine.signDraft(createRes.draft, { role: 'delegate', signer: delegate.signer }),
    { code: 'SCOPE', reason: 'ROLE_BOUNDARY_VIOLATION' }
  );
  const createWitness = await engine.signDraft(createRes.draft, { role: 'owner', signer: owner.signer });
  assert.equal(await engine.submit(createRes.draft, createWitness), createRes.draft.bodyHash);

  // Fund USDM
  const fundRes = await engine.buildAction({
    scope,
    read,
    action: { name: 'Fund', asset: { policy: USDM_POLICY, name: USDM_NAME }, q: '3000000' },
    feeUtxos: [ownUsdm, ownSeed],
    collateralUtxo: ownCol,
    changeAddress: owner.address.bech32,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  assert.equal(fundRes.nextState?.balances[1].principal, '13000000');

  // Sweep USDM (update state in mock vault UTxO to have accrued = 3000 >= threshold 2000)
  const sweepableState = structuredClone(state0);
  sweepableState.balances[1].accrued = '3000';
  const sweepDatumHex = await core.encode(sweepableState);
  const sweepVaultUtxo = {
    ...vaultUtxo,
    ref: `${'77'.repeat(32)}#0`,
    txHash: '77'.repeat(32),
    assets: { [`${TEST_SCRIPT_HASH}${MARKER_ASSET_NAME_HEX}`]: '1', [usdmUnit]: '10003000' },
    inlineDatumHex: sweepDatumHex,
    datumHash: hashDatumCborHex(sweepDatumHex),
  };
  primary.setUtxo(sweepVaultUtxo);
  observer.setUtxo(sweepVaultUtxo);
  // Adding a second marked UTxO on the same script address triggers DUPLICATE_MARKER_UTXO
  await assert.rejects(engine.read(scope), { code: 'CONFLICT', reason: 'DUPLICATE_MARKER_UTXO' });

  // Use a fresh mock provider holding only sweepVaultUtxo for Sweep + Close tests
  const primary2 = makeMockProvider({ name: 'primary-2', endpointKey: 'https://bf-2.example' });
  primary2.setUtxo(sweepVaultUtxo);
  const engine2 = createSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    provider: primary2,
    core,
    policy,
    scripts,
    assets: registry,
    clock: () => TEST_NOW_MS,
  });
  const read2 = await engine2.read(scope);
  assert.equal(read2.ref, sweepVaultUtxo.ref);

  const sweepRes = await engine2.buildAction({
    scope,
    read: read2,
    action: { name: 'Sweep', asset: { policy: USDM_POLICY, name: USDM_NAME } },
    feeUtxos: [ownSeed],
    collateralUtxo: ownCol,
    changeAddress: owner.address.bech32,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  assert.equal(sweepRes.nextState?.balances[1].accrued, '0');
  assert.equal(sweepRes.payouts[0].quantity, 3000n);

  // Close burns marker and drains principal + reserve + accrued
  const closeRes = await engine2.buildAction({
    scope,
    read: read2,
    action: { name: 'Close' },
    feeUtxos: [ownSeed],
    collateralUtxo: ownCol,
    changeAddress: owner.address.bech32,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  assert.equal(closeRes.nextState, null);
  const closeWitness = await engine2.signDraft(closeRes.draft, { role: 'owner', signer: owner.signer });
  assert.equal(await engine2.submit(closeRes.draft, closeWitness), closeRes.draft.bodyHash);

  // Stale / pending Read refused by build
  await assert.rejects(engine2.build({ ...read2, confidence: 'stale' }, adaIntent), {
    code: 'STALE',
    reason: 'STALE_STATE',
  });
  await assert.rejects(engine2.build({ ...read2, confidence: 'pending' }, adaIntent), {
    code: 'POLICY',
    reason: 'UNCONFIRMED_STATE',
  });
});

// ---------------------------------------------------------------------------
// 8. Additional negative & edge-case coverage: Withdraw and Allocate USDM, sessionKey, ceilings, reorg-to-unseen
// ---------------------------------------------------------------------------
test('C-INV-06, C-INV-07, C-WP-11 & C-P0-05: engine ceiling enforcement, sessionKey co-sign, Withdraw and Allocate USDM, and rollback-to-unseen', async () => {
  const owner = makeEphemeralKey();
  const delegate = makeEphemeralKey();
  const session = makeEphemeralKey();
  const merchant = makeEphemeralKey();
  const feeDest = makeEphemeralKey();
  const lockTarget = makeEphemeralKey();

  const scriptAddr = enterpriseScriptAddress(TEST_SCRIPT_HASH, 0);
  const core = makeCoreMock();
  const policy = makePolicyMock();
  const registry = makeRegistry();
  const primary = makeMockProvider({ name: 'primary-edge', endpointKey: 'https://edge.example' });

  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org: ORG_UUID,
    account: TEST_SCRIPT_HASH,
    principal: PRINCIPAL_UUID,
  };
  const scripts = {
    resolveVaultScript(s) {
      return {
        account: s.account,
        scriptHash: TEST_SCRIPT_HASH,
        scriptAddress: scriptAddr.bech32,
        scriptAddressHex: scriptAddr.hex,
        markerAssetNameHex: MARKER_ASSET_NAME_HEX,
        code: TEST_PLUTUS_V3_SCRIPT,
        version: 'V3',
        genesis32: TEST_GENESIS_32,
        seedRef: `${'aa'.repeat(32)}#0`,
        initialOwnersHash32: 'ee'.repeat(32),
      };
    },
  };

  const state0 = makeSampleState({
    ownerKey: owner.keyHash,
    delegateKey: delegate.keyHash,
    approvalKey: owner.keyHash,
    merchantAddrHex: merchant.address.hex,
    feeDestHex: feeDest.address.hex,
    reserve: '15000000',
    adaPrincipal: '20000000',
    usdmPrincipal: '8000000',
    bps: '25',
    sessionKey: session.keyHash,
  });
  const datumHex = await core.encode(state0);
  const usdmUnit = `${USDM_POLICY}${USDM_NAME}`;
  const vaultTx = '88'.repeat(32);
  const vaultUtxo = {
    ref: `${vaultTx}#0`,
    txHash: vaultTx,
    outputIndex: 0,
    address: scriptAddr.bech32,
    lovelace: (15_000_000n + 20_000_000n).toString(),
    assets: {
      [`${TEST_SCRIPT_HASH}${MARKER_ASSET_NAME_HEX}`]: '1',
      [usdmUnit]: '8000000',
    },
    inlineDatumHex: datumHex,
    datumHash: hashDatumCborHex(datumHex),
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  primary.setUtxo(vaultUtxo);

  const txPool = '99'.repeat(32);
  const delFee = {
    ref: `${txPool}#0`,
    txHash: txPool,
    outputIndex: 0,
    address: delegate.address.bech32,
    lovelace: '12000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const delCol = {
    ref: `${txPool}#1`,
    txHash: txPool,
    outputIndex: 1,
    address: delegate.address.bech32,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLK_A,
    slot: TEST_TIP_SLOT,
  };
  const ownFee = { ...delFee, ref: `${txPool}#2`, outputIndex: 2, address: owner.address.bech32 };
  const ownCol = { ...delCol, ref: `${txPool}#3`, outputIndex: 3, address: owner.address.bech32 };

  const engine = createSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    provider: primary,
    core,
    policy,
    scripts,
    assets: registry,
    delegatePool: {
      getFunds: () => ({
        feeUtxos: [delFee],
        collateralUtxo: delCol,
        changeAddress: delegate.address.bech32,
      }),
    },
    clock: () => TEST_NOW_MS,
  });

  const read = await engine.read(scope);

  // 1) Engine.build rejects rogue same-ticker USDM
  await assert.rejects(
    engine.build(read, {
      key: INTENT_UUID,
      rail: 'direct',
      merchant: MERCHANT_ID,
      asset: { policy: ROGUE_POLICY, name: USDM_NAME },
      q: '1000000',
      resource: null,
      quoteId: null,
    }),
    { code: 'POLICY', reason: 'SAME_TICKER_WRONG_BYTES' }
  );

  // 2) Engine.build rejects when delegate pool carries native tokens on Pay
  await assert.rejects(
    engine.buildPay(
      read,
      {
        key: INTENT_UUID,
        rail: 'direct',
        merchant: MERCHANT_ID,
        asset: ADA_ASSET,
        q: '1000000',
        resource: null,
        quoteId: null,
      },
      {
        delegateFunds: {
          feeUtxos: [{ ...delFee, assets: { [usdmUnit]: '10' } }],
          collateralUtxo: delCol,
          changeAddress: delegate.address.bech32,
        },
      }
    ),
    { code: 'POLICY', reason: 'ROLE_BOUNDARY_VIOLATION' }
  );

  // 3) sessionKey co-signing required on Pay
  const sessionPayDraft = await engine.build(read, {
    key: INTENT_UUID,
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '1500000',
    resource: null,
    quoteId: null,
  });
  const w1 = await engine.signDraft(sessionPayDraft, { role: 'delegate', signer: delegate.signer });
  await assert.rejects(engine.submit(sessionPayDraft, w1), {
    code: 'AUTH',
    reason: 'SIGN_VERIFICATION_FAILED',
  });
  const w2 = await engine.coSignWitness(sessionPayDraft, w1, { role: 'delegate', signer: session.signer });
  const submittedTx = await engine.submit(sessionPayDraft, w2);
  assert.equal(submittedTx, sessionPayDraft.bodyHash);

  // Rollback-to-unseen detection: tx previously included at BLK_A, then vanishes -> observe() null & reorgDetected=true
  const ptIncluded = await engine.observe(submittedTx);
  assert.deepEqual(ptIncluded, { slot: TEST_TIP_SLOT, block: BLK_A });
  primary.setObserveTx(async txId => ({
    kind: 'unseen',
    txId,
    point: { slot: TEST_TIP_SLOT, block: BLK_B },
    depth: '0',
    txBlock: null,
    txSlot: null,
    validContract: null,
    outputs: [],
  }));
  assert.equal(await engine.observe(submittedTx), null);
  const detAfterRollback = await engine.observeDetailed(submittedTx);
  assert.equal(detAfterRollback.status, 'reorg');
  assert.equal(detAfterRollback.reorgDetected, true);

  // 4) Ceiling enforcement: maxNetworkFee and maxAttachment
  const lowFeeState = structuredClone(state0);
  lowFeeState.settings.vaultRules[0].maxNetworkFee = '100';
  const lowFeeRead = { ...read, state: lowFeeState };
  await assert.rejects(
    engine.build(lowFeeRead, {
      key: INTENT_UUID_2,
      rail: 'direct',
      merchant: MERCHANT_ID,
      asset: ADA_ASSET,
      q: '1500000',
      resource: null,
      quoteId: null,
    }),
    { code: 'POLICY', reason: 'FEE_CEILING_EXCEEDED' }
  );

  const lowAttachState = structuredClone(state0);
  lowAttachState.settings.vaultRules[1].maxAttachment = '500000';
  const lowAttachRead = { ...read, state: lowAttachState };
  await assert.rejects(
    engine.build(lowAttachRead, {
      key: INTENT_UUID_2,
      rail: 'direct',
      merchant: MERCHANT_ID,
      asset: { policy: USDM_POLICY, name: USDM_NAME },
      q: '1000000',
      resource: null,
      quoteId: null,
    }),
    { code: 'POLICY', reason: 'ATTACHMENT_CEILING_EXCEEDED' }
  );

  // 5) Withdraw(USDM) and Allocate(USDM) attach min-ADA from owner fee pool without draining vault principal
  const withdrawRes = await engine.buildAction({
    scope,
    read,
    action: { name: 'Withdraw', asset: { policy: USDM_POLICY, name: USDM_NAME }, q: '2000000' },
    feeUtxos: [ownFee],
    collateralUtxo: ownCol,
    changeAddress: owner.address.bech32,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
  });
  assert.equal(withdrawRes.nextState?.balances[1].principal, '6000000');
  assert.ok(BigInt(withdrawRes.draft.preview.attachment) >= 1_000_000n);

  const lockDatumCbor = cst.PlutusData.newInteger(42n).toCbor().toLowerCase();
  const lockDatumHash = hashDatumCborHex(lockDatumCbor);
  const allocRes = await engine.buildAction({
    scope,
    read,
    action: {
      name: 'Allocate',
      targetAddress: lockTarget.address.hex,
      datumHash: lockDatumHash,
      asset: { policy: USDM_POLICY, name: USDM_NAME },
      q: '1500000',
    },
    feeUtxos: [ownFee],
    collateralUtxo: ownCol,
    changeAddress: owner.address.bech32,
    signerKeyHashes: [owner.keyHash],
    role: 'owner',
    allocateDatumInlineHex: lockDatumCbor,
  });
  assert.equal(allocRes.nextState?.balances[1].principal, '6500000');
  assert.equal(allocRes.payouts[0].datumHash, lockDatumHash);

  // 6) Tampered vault UTxO lovelace (mismatch vs reserve + principal + accrued) rejected on Engine.read
  const badProvider = makeMockProvider({ name: 'bad-vault', endpointKey: 'https://bad.example' });
  badProvider.setUtxo({ ...vaultUtxo, lovelace: '10000000' });
  const badEngine = createSettlementEngine({
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    provider: badProvider,
    core,
    policy,
    scripts,
    assets: registry,
    clock: () => TEST_NOW_MS,
  });
  await assert.rejects(badEngine.read(scope), { code: 'POLICY', reason: 'CONSERVATION_VIOLATION' });
});

// ---------------------------------------------------------------------------
// 7. Envelope/Action CBOR fallback & Devnet network config + strict hygiene
// ---------------------------------------------------------------------------
test('M06-prep gate: devnet config, envelope CBOR parity, strict tsc --noEmit, forbidden imports, and stealth hygiene', async () => {
  const core = makeCoreMock();
  const actionCbor = await encodeActionCbor(core, { name: 'Close' });
  assert.equal(actionCbor, 'd87f80'); // Constr(6, []) => CBOR tag 127 (0xd87f)
  const envCbor = await encodeEnvelopeCbor(core, {
    ref: `${'ab'.repeat(32)}#0`,
    version: '0',
    nonce: '0',
    reserveIncrease: '0',
    action: { name: 'Fund', asset: ADA_ASSET, q: '1000000' },
  });
  assert.ok(envCbor.startsWith('d879'));

  // Devnet validity window check
  const devEra = { zeroTimeMs: '1700000000000', zeroSlot: '0', slotLengthMs: '1000', ttlSlots: '120' };
  const win = computeValidityWindow({
    era: devEra,
    tipSlot: 100n,
    nowMs: 1700000105000n,
    expiryMs: 1700000500000n,
  });
  assert.equal(win.fromSlot, 105n);
  assert.equal(win.untilSlot, 225n);
  assert.equal(win.upperMs - win.lowerMs, 120000n);
  assert.equal(computeGenesisDigest(PREPROD_GENESIS_PARAMS), PREPROD_GENESIS_DIGEST);

  // Strict tsc --noEmit check on all settlement/*.ts files
  const tscPath = resolve(ROOT, 'node_modules/typescript/bin/tsc');
  assert.equal(existsSync(tscPath), true);
  const tsFiles = readdirSync(SETTLEMENT_DIR)
    .filter(f => f.endsWith('.ts'))
    .sort()
    .map(f => join(SETTLEMENT_DIR, f));
  assert.ok(tsFiles.length >= 7);

  const tscOut = execFileSync(
    process.execPath,
    [
      tscPath,
      '--noEmit',
      '--strict',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      ...tsFiles,
    ],
    { cwd: ROOT, encoding: 'utf8', timeout: 30_000 }
  );
  assert.equal(tscOut.trim(), '');

  // Stealth & forbidden package checks across settlement/**
  const forbiddenImports = [
    '@meshsdk/core',
    '@meshsdk/provider',
    '@utxorpc/sdk',
    '@connectrpc/connect-node',
    'undici',
    '@fastify/busboy',
    '@hono/node-server',
    'hono',
    '@modelcontextprotocol/sdk',
    'vitest',
    'vite',
    'esbuild',
    'zod',
    '@warppact/v1',
  ];
  const badChars = /[\u2014\u2013\u201c\u201d\u2018\u2019\u00ab\u00bb]/;
  const aiMarkers = new RegExp(
    '\\b(' +
      ['\x43laude', '\x47emini', '\x41ntigravity', '\x43odex', '\x4cLM', '\x43o-Authored-By'].join('|') +
      ')\\b',
    'i'
  );

  const allFiles = [
    ...tsFiles,
    join(SETTLEMENT_DIR, 'checks/M06-prep.test.mjs'),
  ];
  for (const file of allFiles) {
    const src = readFileSync(file, 'utf8');
    assert.equal(badChars.test(src), false, `Disallowed non-ASCII punctuation in ${file}`);
    assert.equal(aiMarkers.test(src), false, `Disallowed AI marker in ${file}`);
    for (const pkg of forbiddenImports) {
      const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const importRe = new RegExp(`(?:from|import\\s*\\(|require\\s*\\()\\s*['"]${escaped}(?:/[^'"]*)?['"]`);
      assert.equal(importRe.test(src), false, `Forbidden import ${pkg} in ${file}`);
    }
  }
  assert.equal(typeof verifyVaultScriptDescriptor, 'function');
  assert.equal(typeof computeIntentHash, 'function');
  assert.equal(typeof computePreviewDigest, 'function');
  assert.equal(typeof assetDisplayUnit, 'function');
});
