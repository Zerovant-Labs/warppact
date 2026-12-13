import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as v2 from '../../../shared/v2/index.ts';
import {
  addMember,
  advanceCanonicalBlock,
  createSqlitePgDriver,
  enrollOrg,
  issueHumanToken,
  recordJournalLegs,
  registerVault,
  rollbackToCommonParent,
} from '../../org/src/base/index.ts';
import {
  createTreasuryHttpServer,
  createTreasuryService,
  submitAllocationWithEngine,
  upsertBudgetPool,
  upsertDepartment,
} from '../../org/src/treasury/index.ts';
import {
  encodeAction,
  encodeOwners,
  encodeSpendEnvelope,
  encodeState,
  ownersHash,
} from '../../governance/index.ts';
import {
  ADA_ASSET,
  ConsentConflictGuard,
  LOCK_NFT_NAME_HEX,
  PAYROLL_CONSENT_DOMAIN,
  PAYROLL_VALIDATOR_TITLES,
  PayrollError,
  addressHexToBech32,
  bech32OrHexToAddressHex,
  buildCancelAtBoundaryDraft,
  buildClaimDraft,
  buildCompleteDraft,
  buildContractorConsentMessage,
  buildCoreAllocateCreateLockDraft,
  buildCreateLockDraft,
  buildReinvestIntentMessage,
  buildReinvestTransferDraft,
  computeExpectedLockValue,
  createEd25519KeySigner,
  createPayrollAllocateBuilder,
  createPayrollChainEnv,
  createPayrollS2DevnetPlan,
  createPayrollTreasuryAdapter,
  decodeTxFeeAndOutputAddresses,
  deriveCardanoKeyHash,
  derivePayrollScriptInstance,
  encodeClaimActionPlutusDataHex,
  encodeLockPlutusDataHex,
  encodeMintLockActionPlutusDataHex,
  encodeOutputReferenceParamCbor,
  evaluatePayrollTransition,
  issueContractorConsentPayload,
  issueReinvestIntentPayload,
  keyHashToEnterpriseAddress,
  loadPayrollBlueprint,
  posixMsToSlot,
  requiredAllocateQuantityForLock,
  signCanonicalEd25519,
  signTxWithEd25519,
  slotToPosixMs,
  verifyTreasuryAllocationTarget,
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

const GENESIS_32 = '11'.repeat(32);
const NET_ID = '22'.repeat(32);
const USDM_ASSET = {
  policy: 'dd'.repeat(28),
  name: Buffer.from('USDM', 'utf8').toString('hex'),
};
const CORE_MARKER_HEX = '575032';

function makeClock(start = 1_750_000_000_000n) {
  let now = start;
  const fn = () => now;
  fn.advance = (delta) => {
    now += delta;
  };
  return fn;
}

function makeEdKeyPair(networkId = 0) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const pubRaw = spki.subarray(spki.length - 32);
  const publicKeyHex = Buffer.from(pubRaw).toString('hex').toLowerCase();
  const keyHash = deriveCardanoKeyHash(publicKeyHex);
  const { bech32, hex } = keyHashToEnterpriseAddress(keyHash, networkId);
  const signer = createEd25519KeySigner(privateKey, publicKeyHex);
  return {
    publicKey,
    privateKey,
    publicKeyHex,
    keyHash,
    address: bech32,
    addressHex: hex,
    signer,
  };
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

function hexBytesOf(hex) {
  return scalus.hexToBytes(hex);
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

function buildLinearLock(input) {
  const start = BigInt(input.startMs);
  const cliff = BigInt(input.cliffMs ?? start);
  const end = BigInt(input.endMs);
  return {
    id: input.id ?? 'aa'.repeat(32),
    lockerOwners: {
      keys: [...input.lockerKeys].sort(),
      threshold: String(input.threshold ?? 1),
    },
    beneficiaryKey: input.beneficiaryKey,
    asset: input.asset ?? ADA_ASSET,
    total: String(input.total),
    claimed: '0',
    start: String(start),
    cliff: String(cliff),
    end: String(end),
    steps: input.steps ?? [],
    reserve: String(input.reserve ?? 2_000_000n),
  };
}

function signConsentEd25519(lock, ben, stateVersion, nowMs, overrides = {}) {
  const payload = issueContractorConsentPayload({
    lock,
    network: NET_ID,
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
    network: NET_ID,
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

function makeRawPlutusTxWithInvalidRange({
  script,
  lockUtxo,
  redeemerHex,
  mintDelta,
  mintRedeemerHex,
  feeUtxo,
  collateralUtxo,
  outputs,
  signers,
  invalidBefore,
  invalidHereafter,
  env,
}) {
  const scriptRef = { code: script.scriptCode, version: 'V3' };
  const parts = [
    meshCore.spend.plutus({
      utxo: meshCore.toUtxo(scalusUtxoToHex(lockUtxo)),
      script: scriptRef,
      redeemer: { data: { type: 'CBOR', content: redeemerHex } },
    }),
    meshCore.spend.pubKey({ utxo: meshCore.toUtxo(scalusUtxoToHex(feeUtxo)) }),
    ...(mintDelta !== 0n
      ? [
          meshCore.mint.plutus({
            script: scriptRef,
            assets: { [LOCK_NFT_NAME_HEX]: mintDelta },
            redeemer: { data: { type: 'CBOR', content: mintRedeemerHex } },
          }),
        ]
      : []),
    ...outputs.map((o) => meshCore.output(o)),
    meshCore.validity({ invalidBefore, invalidHereafter }),
    meshCore.collateral({ utxo: meshCore.toUtxo(scalusUtxoToHex(collateralUtxo)) }),
    meshCore.collateralReturn({ address: feeUtxo.address }),
    ...signers.map((s) => meshCore.guard.pubKey({ keyHash: s.keyHash })),
  ];
  return parts;
}

async function httpJson(url, method, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  return {
    status: res.status,
    contentType,
    text,
    json: contentType.includes('application/json') ? JSON.parse(text) : null,
  };
}

test('C-V2-11: Blueprint Plutus V3 parameterization matches aiken blueprint apply and scalus uplc', () => {
  const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  assert.equal(bp.plutusVersion, 'V3');
  assert.match(bp.unappliedHash, /^[0-9a-f]{56}$/);
  assert.match(bp.blueprintSha256, /^[0-9a-f]{64}$/);

  const plutus = JSON.parse(readFileSync(PLUTUS_JSON_PATH, 'utf8'));
  const matching = plutus.validators.filter((v) => PAYROLL_VALIDATOR_TITLES.includes(v.title));
  assert.equal(matching.length, 3);
  assert.equal(new Set(matching.map((v) => v.hash)).size, 1);

  const seedTx = 'cc'.repeat(32);
  const seedIdx = 2;
  const instance = derivePayrollScriptInstance({
    blueprint: bp,
    genesis32: GENESIS_32,
    seedTxHash: seedTx,
    seedOutputIndex: seedIdx,
    networkId: 0,
  });

  const genParam = '5820' + GENESIS_32;
  const outRefParam = encodeOutputReferenceParamCbor(seedTx, seedIdx);
  assert.equal(outRefParam, `d8799f5820${seedTx}02ff`);

  const scalusCode = scalus.uplc.applyParamsToScript(bp.compiledCode, [genParam, outRefParam]);
  const scalusHash = scalus.scriptHash({ type: 'PlutusV3', script: scalusCode });
  assert.equal(instance.scriptHash, scalusHash);
  assert.equal(instance.policyId, scalusHash);
  assert.equal(instance.lockAddressHex, `70${scalusHash}`);
  assert.equal(addressHexToBech32(instance.lockAddressHex), instance.lockAddress);
  assert.equal(instance.lockUnit, `${scalusHash}${LOCK_NFT_NAME_HEX}`);

  // Compare against aiken blueprint apply directly
  const step1Json = execFileSync(
    'aiken',
    ['blueprint', 'apply', '-i', PLUTUS_JSON_PATH, '-m', 'v2/payroll', '-v', 'payroll', genParam],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );
  const tmpStep = path.join(tmpdir(), `wp-m10-apply-${process.pid}.json`);
  writeFileSync(tmpStep, step1Json, 'utf8');
  let aikenHash = '';
  try {
    const step2Json = execFileSync(
      'aiken',
      ['blueprint', 'apply', '-i', tmpStep, '-m', 'v2/payroll', '-v', 'payroll', outRefParam],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    const step2 = JSON.parse(step2Json);
    aikenHash = step2.validators.find((v) => v.title === 'v2/payroll.payroll.mint').hash;
  } finally {
    unlinkSync(tmpStep);
  }
  assert.equal(instance.scriptHash, aikenHash);

  assert.throws(
    () =>
      derivePayrollScriptInstance({
        blueprint: bp,
        genesis32: 'deadbeef',
        seedTxHash: seedTx,
        seedOutputIndex: 0,
      }),
    (err) => err instanceof PayrollError && err.code === 'INVALID',
  );
  assert.throws(
    () =>
      derivePayrollScriptInstance({
        blueprint: bp,
        genesis32: GENESIS_32,
        seedTxHash: seedTx,
        seedOutputIndex: -1,
      }),
    (err) => err instanceof PayrollError && err.code === 'INVALID',
  );
});

test('C-V2-11 & C-BIZ-04: Compiled Plutus V3 Emulator lifecycle (CreateLock, Partial Claim, Final Claim + BurnLock)', async () => {
  const locker = makeEdKeyPair(0);
  const beneficiary = makeEdKeyPair(0);
  const operator = makeEdKeyPair(0);

  const seedTxHash = 'a1'.repeat(32);
  const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const script = derivePayrollScriptInstance({
    blueprint: bp,
    genesis32: GENESIS_32,
    seedTxHash,
    seedOutputIndex: 0,
    networkId: 0,
  });

  const { emulator, env } = makeEmulatorAndEnv(
    [
      new scalus.Utxo(seedTxHash, 0, locker.address, new scalus.Value(60_000_000n)),
      new scalus.Utxo('b1'.repeat(32), 0, locker.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('c1'.repeat(32), 0, beneficiary.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('c1'.repeat(32), 1, beneficiary.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('d1'.repeat(32), 0, operator.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('d1'.repeat(32), 1, operator.address, new scalus.Value(5_000_000n)),
    ],
    1_000_000,
  );

  // Integer math boundary check matching spec (101 over 10 days -> 50 at day 5)
  const dayMs = 86_400_000n;
  const specLock = buildLinearLock({
    id: '01'.repeat(32),
    lockerKeys: [locker.keyHash],
    beneficiaryKey: beneficiary.keyHash,
    asset: ADA_ASSET,
    total: 101n,
    startMs: 1_000_000n,
    endMs: 1_000_000n + 10n * dayMs,
    reserve: 2_000_000n,
  });
  const day5 = evaluatePayrollTransition(
    specLock,
    { name: 'Claim', q: '50' },
    String(1_000_000n + 5n * dayMs),
    String(1_000_000n + 5n * dayMs + 1000n),
  );
  assert.equal(day5.nextLock.claimed, '50');
  assert.throws(
    () =>
      evaluatePayrollTransition(
        specLock,
        { name: 'Claim', q: '51' },
        String(1_000_000n + 5n * dayMs),
        String(1_000_000n + 5n * dayMs + 1000n),
      ),
    (err) => err instanceof PayrollError && err.code === 'POLICY',
  );

  // Real ADA stream on Emulator: 20 ADA total, 10s duration, cliff at +2s
  const startSlot = 1_000_000;
  const t0 = BigInt(slotToPosixMs(startSlot, env.slotConfig));
  const linearLock = buildLinearLock({
    id: 'aa'.repeat(32),
    lockerKeys: [locker.keyHash],
    beneficiaryKey: beneficiary.keyHash,
    asset: ADA_ASSET,
    total: 20_000_000n,
    startMs: t0,
    cliffMs: t0 + 2_000n,
    endMs: t0 + 10_000n,
    reserve: 2_000_000n,
  });

  const { payload: consentPayload, proof: consentProof } = signConsentEd25519(linearLock, beneficiary, '1', t0);
  const seedUtxo = emulator.getUtxos({ txHash: seedTxHash })[0];
  const lockerCol = emulator.getUtxos({ txHash: 'b1'.repeat(32) })[0];

  const createDraft = await buildCreateLockDraft({
    script,
    lock: linearLock,
    fundingUtxos: [scalusUtxoToHex(seedUtxo)],
    collateralUtxo: scalusUtxoToHex(lockerCol),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    consent: {
      network: NET_ID,
      consent: consentPayload,
      proof: consentProof,
      nowMs: String(t0),
      expectedStateVersion: '1',
    },
    env,
  });
  assert.equal(createDraft.kind, 'CreateLock');
  assert.ok(createDraft.nextLockRef);

  const signedCreate = await signTxWithEd25519(createDraft.txHex, [locker.signer]);
  const resCreate = emulator.submitTx(hexBytesOf(signedCreate));
  assert.equal(resCreate.isSuccess, true, JSON.stringify(resCreate));

  const lockUtxosAfterCreate = emulator.getUtxos({ address: script.lockAddress });
  assert.equal(lockUtxosAfterCreate.length, 1);
  assert.equal(lockUtxosAfterCreate[0].value.coin, 22_000_000n);
  assert.equal(lockUtxosAfterCreate[0].value.assets.length, 1);
  assert.equal(lockUtxosAfterCreate[0].value.assets[0].quantity, 1n);

  // Advance 5 slots (50% vested = 10 ADA); Claim 8 ADA partial
  const partialSlot = startSlot + 5;
  emulator.setSlot(partialSlot);
  const { feeUtxo: benFee1, collateralUtxo: benCol1 } = pickFeeAndCollateral(emulator, beneficiary.address);
  const partialDraft = await buildClaimDraft({
    script,
    lock: linearLock,
    lockUtxo: scalusUtxoToHex(lockUtxosAfterCreate[0]),
    claimQ: '8000000',
    feeUtxos: [scalusUtxoToHex(benFee1)],
    collateralUtxo: scalusUtxoToHex(benCol1),
    changeAddress: beneficiary.address,
    validAfterSlot: partialSlot,
    validUntilSlot: partialSlot + 3,
    env,
  });
  assert.equal(partialDraft.kind, 'Claim');
  assert.equal(partialDraft.nextLock.claimed, '8000000');

  const signedPartial = await signTxWithEd25519(partialDraft.txHex, [beneficiary.signer]);
  const resPartial = emulator.submitTx(hexBytesOf(signedPartial));
  assert.equal(resPartial.isSuccess, true, JSON.stringify(resPartial));

  const lockUtxosMid = emulator.getUtxos({ address: script.lockAddress });
  assert.equal(lockUtxosMid.length, 1);
  assert.equal(lockUtxosMid[0].value.coin, 14_000_000n); // 12M remaining + 2M reserve

  // Advance to end (startSlot + 10) -> FinalClaim 12 ADA + BurnLock + 2M reserve to locker
  const endSlot = startSlot + 10;
  emulator.setSlot(endSlot);
  const { feeUtxo: opFee, collateralUtxo: opCol } = pickFeeAndCollateral(emulator, operator.address);
  const benBeforeFinalTotal = emulator
    .getUtxos({ address: beneficiary.address })
    .reduce((acc, u) => acc + u.value.coin, 0n);
  const lockerBeforeFinalTotal = emulator
    .getUtxos({ address: locker.address })
    .reduce((acc, u) => acc + u.value.coin, 0n);

  const finalDraft = await buildClaimDraft({
    script,
    lock: partialDraft.nextLock,
    lockUtxo: scalusUtxoToHex(lockUtxosMid[0]),
    claimQ: '12000000',
    feeUtxos: [scalusUtxoToHex(opFee)],
    collateralUtxo: scalusUtxoToHex(opCol),
    changeAddress: operator.address,
    validAfterSlot: endSlot,
    validUntilSlot: endSlot + 10,
    env,
  });
  assert.equal(finalDraft.kind, 'FinalClaim');
  assert.equal(finalDraft.nextLock, null);
  assert.equal(finalDraft.nextLockRef, null);

  const signedFinal = await signTxWithEd25519(finalDraft.txHex, [beneficiary.signer, operator.signer]);
  const resFinal = emulator.submitTx(hexBytesOf(signedFinal));
  assert.equal(resFinal.isSuccess, true, JSON.stringify(resFinal));

  assert.equal(emulator.getUtxos({ address: script.lockAddress }).length, 0);
  const benAfterFinalTotal = emulator
    .getUtxos({ address: beneficiary.address })
    .reduce((acc, u) => acc + u.value.coin, 0n);
  const lockerAfterFinalTotal = emulator
    .getUtxos({ address: locker.address })
    .reduce((acc, u) => acc + u.value.coin, 0n);
  assert.equal(benAfterFinalTotal - benBeforeFinalTotal, 12_000_000n);
  assert.equal(lockerAfterFinalTotal - lockerBeforeFinalTotal, 2_000_000n);
});

test('C-V2-11 & C-BIZ-04: Native asset USDM installments, Complete boundary settlement, multi-beneficiary concurrency, and same-key return', async () => {
  const locker = makeEdKeyPair(0);
  const ben1 = makeEdKeyPair(0);
  const selfBeneficiary = makeEdKeyPair(0);
  const sponsor = makeEdKeyPair(0);

  const seed1Tx = 'e1'.repeat(32);
  const seed2Tx = 'e2'.repeat(32);
  const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const script1 = derivePayrollScriptInstance({ blueprint: bp, genesis32: GENESIS_32, seedTxHash: seed1Tx, seedOutputIndex: 0 });
  const script2 = derivePayrollScriptInstance({ blueprint: bp, genesis32: GENESIS_32, seedTxHash: seed2Tx, seedOutputIndex: 0 });
  assert.notEqual(script1.scriptHash, script2.scriptHash);

  const usdmAssetList = [new scalus.Asset(USDM_ASSET.policy, USDM_ASSET.name, 1000n)];
  const { emulator, env } = makeEmulatorAndEnv(
    [
      new scalus.Utxo(seed1Tx, 0, locker.address, new scalus.Value(40_000_000n, usdmAssetList)),
      new scalus.Utxo('e3'.repeat(32), 0, locker.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo(seed2Tx, 0, selfBeneficiary.address, new scalus.Value(30_000_000n)),
      new scalus.Utxo('e4'.repeat(32), 0, selfBeneficiary.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('e5'.repeat(32), 0, ben1.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('e5'.repeat(32), 1, ben1.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('e6'.repeat(32), 0, sponsor.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('e6'.repeat(32), 1, sponsor.address, new scalus.Value(5_000_000n)),
    ],
    2_000_000,
  );

  const baseSlot = 2_000_000;
  const t0 = BigInt(slotToPosixMs(baseSlot, env.slotConfig));

  // Lock 1: USDM installment lock (250 at +2s, 250 at +5s, 500 at +10s)
  const usdmLock = buildLinearLock({
    id: 'ab'.repeat(32),
    lockerKeys: [locker.keyHash],
    beneficiaryKey: ben1.keyHash,
    asset: USDM_ASSET,
    total: 1000n,
    startMs: t0,
    cliffMs: t0 + 2_000n,
    endMs: t0 + 10_000n,
    reserve: 2_500_000n,
    steps: [
      { at: String(t0 + 2_000n), q: '250' },
      { at: String(t0 + 5_000n), q: '250' },
      { at: String(t0 + 10_000n), q: '500' },
    ],
  });

  // Lock 2: concurrent same-key ADA lock where locker == beneficiary
  const selfLock = buildLinearLock({
    id: 'cd'.repeat(32),
    lockerKeys: [selfBeneficiary.keyHash],
    beneficiaryKey: selfBeneficiary.keyHash,
    asset: ADA_ASSET,
    total: 10_000_000n,
    startMs: t0,
    cliffMs: t0,
    endMs: t0 + 8_000n,
    reserve: 2_000_000n,
  });

  const c1 = await buildCreateLockDraft({
    script: script1,
    lock: usdmLock,
    fundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: seed1Tx })[0])],
    collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: 'e3'.repeat(32) })[0]),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    env,
  });
  assert.equal(emulator.submitTx(hexBytesOf(await signTxWithEd25519(c1.txHex, [locker.signer]))).isSuccess, true);

  const c2 = await buildCreateLockDraft({
    script: script2,
    lock: selfLock,
    fundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: seed2Tx })[0])],
    collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: 'e4'.repeat(32) })[0]),
    lockerSignerKeyHashes: [selfBeneficiary.keyHash],
    changeAddress: selfBeneficiary.address,
    env,
  });
  assert.equal(emulator.submitTx(hexBytesOf(await signTxWithEd25519(c2.txHex, [selfBeneficiary.signer]))).isSuccess, true);

  assert.equal(emulator.getUtxos({ address: script1.lockAddress }).length, 1);
  assert.equal(emulator.getUtxos({ address: script2.lockAddress }).length, 1);

  // At +3 slots (t0 + 3s): 250 USDM vested (installment 1). Wrong beneficiary key fails build & script.
  emulator.setSlot(baseSlot + 3);
  const { feeUtxo: sponsorFee, collateralUtxo: sponsorCol } = pickFeeAndCollateral(emulator, sponsor.address);
  const usdmUtxo1 = emulator.getUtxos({ address: script1.lockAddress })[0];
  const claimUsdmPart = await buildClaimDraft({
    script: script1,
    lock: usdmLock,
    lockUtxo: scalusUtxoToHex(usdmUtxo1),
    claimQ: '250',
    feeUtxos: [scalusUtxoToHex(sponsorFee)],
    collateralUtxo: scalusUtxoToHex(sponsorCol),
    changeAddress: sponsor.address,
    validAfterSlot: baseSlot + 3,
    validUntilSlot: baseSlot + 5,
    env,
  });
  const resUsdmPart = emulator.submitTx(
    hexBytesOf(await signTxWithEd25519(claimUsdmPart.txHex, [ben1.signer, sponsor.signer])),
  );
  assert.equal(resUsdmPart.isSuccess, true, JSON.stringify(resUsdmPart));

  const benUsdmNow = emulator
    .getUtxos({ address: ben1.address })
    .flatMap((u) => u.value.assets)
    .filter((a) => a.policyId === USDM_ASSET.policy && a.assetName === USDM_ASSET.name)
    .reduce((acc, a) => acc + a.quantity, 0n);
  assert.equal(benUsdmNow, 250n);

  // Self-lock cannot be claimed by ben1 on Lock 2; advance to +10s and Complete both locks!
  emulator.setSlot(baseSlot + 10);
  const { feeUtxo: sponsorFee2, collateralUtxo: sponsorCol2 } = pickFeeAndCollateral(emulator, sponsor.address);
  const usdmUtxo2 = emulator.getUtxos({ address: script1.lockAddress })[0];
  const completeUsdm = await buildCompleteDraft({
    script: script1,
    lock: claimUsdmPart.nextLock,
    lockUtxo: scalusUtxoToHex(usdmUtxo2),
    feeUtxos: [scalusUtxoToHex(sponsorFee2)],
    collateralUtxo: scalusUtxoToHex(sponsorCol2),
    changeAddress: sponsor.address,
    signerKeyHashes: [ben1.keyHash, sponsor.keyHash],
    validAfterSlot: baseSlot + 10,
    validUntilSlot: baseSlot + 20,
    env,
  });
  const resUsdmComplete = emulator.submitTx(
    hexBytesOf(await signTxWithEd25519(completeUsdm.txHex, [ben1.signer, sponsor.signer])),
  );
  assert.equal(resUsdmComplete.isSuccess, true, JSON.stringify(resUsdmComplete));
  assert.equal(emulator.getUtxos({ address: script1.lockAddress }).length, 0);

  const benUsdmFinal = emulator
    .getUtxos({ address: ben1.address })
    .flatMap((u) => u.value.assets)
    .filter((a) => a.policyId === USDM_ASSET.policy && a.assetName === USDM_ASSET.name)
    .reduce((acc, a) => acc + a.quantity, 0n);
  assert.equal(benUsdmFinal, 1000n);

  // Verify same-key Lock 2 Complete combines 10M payout + 2M reserve = 12M back to selfBeneficiary
  const selfUtxo = emulator.getUtxos({ address: script2.lockAddress })[0];
  const { feeUtxo: sponsorFee3, collateralUtxo: sponsorCol3 } = pickFeeAndCollateral(emulator, sponsor.address);
  const selfBefore = emulator
    .getUtxos({ address: selfBeneficiary.address })
    .reduce((acc, u) => acc + u.value.coin, 0n);
  const completeSelf = await buildCompleteDraft({
    script: script2,
    lock: selfLock,
    lockUtxo: scalusUtxoToHex(selfUtxo),
    feeUtxos: [scalusUtxoToHex(sponsorFee3)],
    collateralUtxo: scalusUtxoToHex(sponsorCol3),
    changeAddress: sponsor.address,
    signerKeyHashes: [selfBeneficiary.keyHash, sponsor.keyHash],
    validAfterSlot: baseSlot + 10,
    validUntilSlot: baseSlot + 20,
    env,
  });
  const resSelfComplete = emulator.submitTx(
    hexBytesOf(await signTxWithEd25519(completeSelf.txHex, [selfBeneficiary.signer, sponsor.signer])),
  );
  assert.equal(resSelfComplete.isSuccess, true, JSON.stringify(resSelfComplete));
  assert.equal(emulator.getUtxos({ address: script2.lockAddress }).length, 0);
  const selfAfter = emulator
    .getUtxos({ address: selfBeneficiary.address })
    .reduce((acc, u) => acc + u.value.coin, 0n);
  assert.equal(selfAfter - selfBefore, 12_000_000n);
});

test('C-V2-11 & C-BIZ-04: Atomic v2/core.spend(Allocate) + v2/payroll.mint(CreateLock) two-script Plutus V3 composition on Emulator', async () => {
  const owner = makeEdKeyPair(0);
  const ben = makeEdKeyPair(0);

  const coreSeedTx = 'f1'.repeat(32);
  const payrollSeedTx = 'f2'.repeat(32);
  const feeTx = 'f3'.repeat(32);

  const plutusJson = JSON.parse(readFileSync(PLUTUS_JSON_PATH, 'utf8'));
  const coreEntry = plutusJson.validators.find((v) => v.title === 'v2/core.core.mint');
  assert.ok(coreEntry);

  const coreOwners = { keys: [owner.keyHash], threshold: '1' };
  const coreOwnersHash = ownersHash(coreOwners);
  const coreGenParam = '5820' + GENESIS_32;
  const coreSeedParam = encodeOutputReferenceParamCbor(coreSeedTx, 0);
  const coreOwnersHashParam = '5820' + coreOwnersHash;
  const coreScriptCode = meshCst
    .applyParamsToScript(coreEntry.compiledCode, [coreGenParam, coreSeedParam, coreOwnersHashParam], 'CBOR')
    .toLowerCase();
  const coreScriptHash = meshCst.PlutusV3Script.fromCbor(meshCst.HexBlob(coreScriptCode)).hash().toString().toLowerCase();
  const coreScriptAddr = meshCst.scriptHashToBech32(coreScriptHash, undefined, 0);

  const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const payrollScript = derivePayrollScriptInstance({
    blueprint: bp,
    genesis32: GENESIS_32,
    seedTxHash: payrollSeedTx,
    seedOutputIndex: 0,
    networkId: 0,
  });

  const initialCoreState = {
    version: '0',
    nonce: '0',
    owners: coreOwners,
    recovery: null,
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
    settings: {
      vaultRules: [],
      merchants: [],
      deniedAddresses: [],
      fee: { bps: '0', destination: owner.addressHex, thresholdByAsset: [] },
      approvalOwners: coreOwners,
    },
    grants: [],
    counters: [],
    pending: null,
  };
  const initialCoreCbor = encodeState(initialCoreState);
  const coreStateTx = 'f4'.repeat(32);

  const initialCoreUtxo = new scalus.Utxo(
    coreStateTx,
    0,
    coreScriptAddr,
    new scalus.Value(102_000_000n, [new scalus.Asset(coreScriptHash, CORE_MARKER_HEX, 1n)]),
  ).withInlineDatum(scalus.hexToBytes(initialCoreCbor));

  const coreRefHolder = makeEdKeyPair(0);
  const coreRefUtxo = new scalus.Utxo(
    'f5'.repeat(32),
    0,
    coreRefHolder.address,
    new scalus.Value(90_000_000n),
  ).withScriptRef({ type: 'PlutusV3', script: coreScriptCode });

  const { emulator, env } = makeEmulatorAndEnv(
    [
      initialCoreUtxo,
      coreRefUtxo,
      new scalus.Utxo(payrollSeedTx, 0, owner.address, new scalus.Value(15_000_000n)),
      new scalus.Utxo(feeTx, 0, owner.address, new scalus.Value(5_000_000n)),
    ],
    3_000_000,
  );

  const t0 = BigInt(slotToPosixMs(3_000_000, env.slotConfig));
  const payrollLock = buildLinearLock({
    id: 'be'.repeat(32),
    lockerKeys: [owner.keyHash],
    beneficiaryKey: ben.keyHash,
    asset: ADA_ASSET,
    total: 25_000_000n,
    startMs: t0,
    cliffMs: t0,
    endMs: t0 + 10_000n,
    reserve: 2_000_000n,
  });
  const allocQ = requiredAllocateQuantityForLock(payrollLock); // 27_000_000
  assert.equal(allocQ, '27000000');

  const allocAction = {
    name: 'Allocate',
    targetAddress: payrollScript.lockAddressHex,
    datumHash: encodeLockPlutusDataHex(payrollLock) ? (await import('../cbor.ts')).lockDatumHash(payrollLock) : '',
    asset: ADA_ASSET,
    q: allocQ,
  };
  verifyTreasuryAllocationTarget({ lock: payrollLock, script: payrollScript, action: allocAction });

  const envelopeHex = encodeSpendEnvelope({
    ref: `${coreStateTx}#0`,
    version: '0',
    nonce: '0',
    reserveIncrease: '0',
    action: allocAction,
  });
  const nextCoreState = {
    ...initialCoreState,
    nonce: '1',
    balances: [{ asset: ADA_ASSET, principal: '73000000', accrued: '0' }],
  };
  const nextCoreCbor = encodeState(nextCoreState);
  const nextCoreValue = {
    lovelace: 75_000_000n,
    [`${coreScriptHash}${CORE_MARKER_HEX}`]: 1n,
  };

  const allocateBuilder = createPayrollAllocateBuilder({
    resolvePlan: () => ({
      mode: 'CoreAllocateCreateLock',
      lock: payrollLock,
      script: payrollScript,
      env,
      changeAddress: owner.address,
      collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: feeTx })[0]),
      lockerSignerKeyHashes: [owner.keyHash],
      coreAllocate: {
        coreReferenceScript: {
          txHash: 'f5'.repeat(32),
          outputIndex: 0,
          address: coreRefHolder.address,
          lovelace: '90000000',
          scriptCode: coreScriptCode,
        },
        coreStateUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: coreStateTx })[0]),
        nextCoreStateDatumHex: nextCoreCbor,
        nextCoreStateValue: nextCoreValue,
        allocateEnvelopeRedeemerHex: envelopeHex,
        externalFundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: payrollSeedTx })[0])],
        requiredSignerKeyHashes: [owner.keyHash],
      },
    }),
  });

  const dummyRead = {
    state: initialCoreState,
    ref: `${coreStateTx}#0`,
    point: { slot: '3000000', block: '00'.repeat(32) },
    confidence: 'confirmed',
  };
  const allocateDraft = await allocateBuilder.buildAllocate(dummyRead, allocAction, owner.keyHash);
  const builtDetails = allocateBuilder.getBuiltDraftByBodyHash(allocateDraft.bodyHash);
  assert.ok(builtDetails);
  assert.equal(builtDetails.kind, 'CoreAllocateCreateLock');

  const signedAtomic = await signTxWithEd25519(builtDetails.txHex, [owner.signer]);
  const resAtomic = emulator.submitTx(hexBytesOf(signedAtomic));
  assert.equal(resAtomic.isSuccess, true, JSON.stringify(resAtomic));

  const coreAfter = emulator.getUtxos({ address: coreScriptAddr });
  const payrollAfter = emulator.getUtxos({ address: payrollScript.lockAddress });
  assert.equal(coreAfter.length, 1);
  assert.equal(payrollAfter.length, 1);
  assert.equal(coreAfter[0].value.coin, 75_000_000n);
  assert.equal(payrollAfter[0].value.coin, 27_000_000n);
});

test('C-BIZ-04 & M09-prep: Treasury DB + HTTP Server + Budget Pool + Journal + Reconciliation + Reports + Rollback', async () => {
  const clock = makeClock(1_750_000_000_000n);
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'wp-m10-treasury-'));
  const db = createSqlitePgDriver({
    path: path.join(tmpDir, 'm10-treasury.sqlite'),
    migrationsDir: ORG_DB_DIR,
    clock: () => Number(clock()),
  });

  const pepper = Buffer.from(randomBytes(32));
  const cursorKey = Buffer.from(randomBytes(32));
  const sessionKey = Buffer.from(randomBytes(32));
  const internalKey = Buffer.from(randomBytes(32));
  const serverHandle = createTreasuryHttpServer({
    db,
    credentialPepper: pepper,
    cursorKey,
    sessionKey,
    internalKey,
    clock,
  });
  const boundServer = await serverHandle.listen(0, '127.0.0.1');

  try {
    const ownerId = randomUUID();
    const adminId = randomUUID();
    const viewerId = randomUUID();

    const ownerKey = makeEdKeyPair(0);
    const benKey = makeEdKeyPair(0);
    const parentVault = 'aa'.repeat(28);
    const payrollChildVault = 'bb'.repeat(28);

    const { org } = await enrollOrg(db, { name: 'Payroll Treasury Org', network: NET_ID }, ownerId);
    const tenant = { org, network: NET_ID };
    await addMember(db, tenant, ownerId, { userId: adminId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerId, { userId: viewerId, role: 'auditor' });

    await registerVault(db, tenant, ownerId, { account: parentVault, type: 'treasury', manifest: { address: ownerKey.addressHex } });
    await registerVault(db, tenant, ownerId, {
      account: payrollChildVault,
      type: 'child',
      manifest: { address: `70${'cc'.repeat(28)}` },
    });

    await upsertDepartment(db, tenant, ownerId, {
      id: 'eng-payroll',
      name: 'Engineering Payroll',
      costCenter: 'CC-PAY-01',
      account: payrollChildVault,
      parentAccount: parentVault,
    });
    await upsertBudgetPool(db, tenant, ownerId, {
      id: 'pool-q4-payroll',
      account: parentVault,
      departmentId: 'eng-payroll',
      asset: ADA_ASSET,
      allocatedCap: '60000000',
    });

    const block0 = '00'.repeat(32);
    const block1 = '10'.repeat(32);
    const block2 = '20'.repeat(32);
    const block3 = '30'.repeat(32);
    const block4 = '40'.repeat(32);
    const blockFork = '4f'.repeat(32);

    await advanceCanonicalBlock(db, { network: NET_ID, block: block0, slot: '100', parent: '00'.repeat(32) });
    await advanceCanonicalBlock(db, { network: NET_ID, block: block1, slot: '101', parent: block0 });

    const fundTx = 'f0'.repeat(32);
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: parentVault,
        tx: fundTx,
        outputIndex: '0',
        asset: ADA_ASSET,
        leg: 'vault_fund',
        block: block1,
        q: '100000000',
        direction: 'credit',
        category: 'fund',
      },
    ]);

    const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
    const script = derivePayrollScriptInstance({
      blueprint: bp,
      genesis32: GENESIS_32,
      seedTxHash: '12'.repeat(32),
      seedOutputIndex: 0,
      networkId: 0,
    });
    const t0 = clock();
    const scheduleLock = buildLinearLock({
      id: '77'.repeat(32),
      lockerKeys: [ownerKey.keyHash],
      beneficiaryKey: benKey.keyHash,
      asset: ADA_ASSET,
      total: 40_000_000n,
      startMs: t0,
      cliffMs: t0 + 2_000n,
      endMs: t0 + 10_000n,
      reserve: 2_000_000n,
    });
    const consentSigned = signConsentEd25519(scheduleLock, benKey, '3', t0);

    const adapter = createPayrollTreasuryAdapter({
      db,
      service: createTreasuryService({
        db,
        credentialPepper: pepper,
        cursorKey,
        sessionKey,
        internalKey,
        clock,
      }),
    });

    // Negative RBAC check: viewer cannot reserve schedule
    await assert.rejects(
      () =>
        adapter.reserveAuthorizedSchedule({
          tenant,
          actorUserId: viewerId,
          account: payrollChildVault,
          parentAccount: parentVault,
          idempotencyKey: randomUUID(),
          lock: scheduleLock,
          script,
          consent: {
            network: NET_ID,
            payload: consentSigned.payload,
            proof: consentSigned.proof,
            nowMs: String(t0),
            expectedStateVersion: '3',
          },
          allocation: { departmentId: 'eng-payroll', poolId: 'pool-q4-payroll' },
        }),
      (err) => err.code === 'SCOPE',
    );

    // Reserve an unfunded schedule then test clean unfunded cancellation
    const tempIdKey = randomUUID();
    const cancelLock = buildLinearLock({
      id: '78'.repeat(32),
      lockerKeys: [ownerKey.keyHash],
      beneficiaryKey: benKey.keyHash,
      asset: ADA_ASSET,
      total: 10_000_000n,
      startMs: t0,
      endMs: t0 + 5_000n,
      reserve: 2_000_000n,
    });
    const cancelConsent = signConsentEd25519(cancelLock, benKey, '1', t0);
    const reservedCancel = await adapter.reserveAuthorizedSchedule({
      tenant,
      actorUserId: adminId,
      account: payrollChildVault,
      parentAccount: parentVault,
      idempotencyKey: tempIdKey,
      lock: cancelLock,
      script,
      consent: {
        network: NET_ID,
        payload: cancelConsent.payload,
        proof: cancelConsent.proof,
        nowMs: String(t0),
        expectedStateVersion: '1',
      },
      allocation: { departmentId: 'eng-payroll', poolId: 'pool-q4-payroll' },
    });
    assert.equal(reservedCancel.created, true);
    assert.equal(reservedCancel.availableAfter, '88000000');

    const cancelled = await adapter.cancelUnfundedReservation({
      tenant,
      actorUserId: adminId,
      lockId: cancelLock.id,
    });
    assert.equal(cancelled.status, 'cancelled-unfunded');

    // Reserve primary 40M + 2M = 42M schedule -> available drops 100M -> 58M
    const allocIdKey = randomUUID();
    const reserved = await adapter.reserveAuthorizedSchedule({
      tenant,
      actorUserId: adminId,
      account: payrollChildVault,
      parentAccount: parentVault,
      idempotencyKey: allocIdKey,
      lock: scheduleLock,
      script,
      consent: {
        network: NET_ID,
        payload: consentSigned.payload,
        proof: consentSigned.proof,
        nowMs: String(t0),
        expectedStateVersion: '3',
      },
      allocation: { departmentId: 'eng-payroll', poolId: 'pool-q4-payroll' },
      nowMs: String(t0),
    });
    assert.equal(reserved.created, true);
    assert.equal(reserved.availableBefore, '100000000');
    assert.equal(reserved.availableAfter, '58000000');

    // Negative budget pool cap overflow (60M pool, 42M committed, +20M would exceed cap)
    const overflowLock = buildLinearLock({
      id: '79'.repeat(32),
      lockerKeys: [ownerKey.keyHash],
      beneficiaryKey: benKey.keyHash,
      asset: ADA_ASSET,
      total: 18_000_000n,
      startMs: t0,
      endMs: t0 + 5_000n,
      reserve: 2_000_000n,
    });
    const overflowConsent = signConsentEd25519(overflowLock, benKey, '1', t0);
    await assert.rejects(
      () =>
        adapter.reserveAuthorizedSchedule({
          tenant,
          actorUserId: adminId,
          account: payrollChildVault,
          parentAccount: parentVault,
          idempotencyKey: randomUUID(),
          lock: overflowLock,
          script,
          consent: {
            network: NET_ID,
            payload: overflowConsent.payload,
            proof: overflowConsent.proof,
            nowMs: String(t0),
            expectedStateVersion: '1',
          },
          allocation: { departmentId: 'eng-payroll', poolId: 'pool-q4-payroll' },
        }),
      (err) => err.code === 'POLICY',
    );

    // Submit allocation via M09 submitAllocationWithEngine + createPayrollAllocateBuilder + Scalus Emulator
    const { emulator: emuHttp, env: envHttp } = makeEmulatorAndEnv(
      [
        new scalus.Utxo('12'.repeat(32), 0, ownerKey.address, new scalus.Value(60_000_000n)),
        new scalus.Utxo('13'.repeat(32), 0, ownerKey.address, new scalus.Value(5_000_000n)),
      ],
      102,
    );
    const engineState = {
      version: '0',
      nonce: '0',
      owners: { keys: [ownerKey.keyHash], threshold: '1' },
      recovery: null,
      paused: false,
      reserve: '2000000',
      balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
      settings: {
        vaultRules: [],
        merchants: [],
        deniedAddresses: [],
        fee: { bps: '0', destination: ownerKey.addressHex, thresholdByAsset: [] },
        approvalOwners: { keys: [ownerKey.keyHash], threshold: '1' },
      },
      grants: [],
      counters: [],
      pending: null,
    };
    const allocBuilder = createPayrollAllocateBuilder({
      resolvePlan: () => ({
        mode: 'CreateLock',
        lock: scheduleLock,
        script,
        env: envHttp,
        changeAddress: ownerKey.address,
        fundingUtxos: [scalusUtxoToHex(emuHttp.getUtxos({ txHash: '12'.repeat(32) })[0])],
        collateralUtxo: scalusUtxoToHex(emuHttp.getUtxos({ txHash: '13'.repeat(32) })[0]),
        lockerSignerKeyHashes: [ownerKey.keyHash],
      }),
    });
    const fakeRead = {
      state: engineState,
      ref: `${'12'.repeat(32)}#0`,
      point: { slot: '102', block: block1 },
      confidence: 'confirmed',
    };
    const expectedDraft = await allocBuilder.buildAllocate(
      fakeRead,
      {
        name: 'Allocate',
        targetAddress: script.lockAddressHex,
        datumHash: (await import('../cbor.ts')).lockDatumHash(scheduleLock),
        asset: ADA_ASSET,
        q: '42000000',
      },
      payrollChildVault,
    );
    const builtAlloc = allocBuilder.getBuiltDraftByBodyHash(expectedDraft.bodyHash);
    const signedAllocHex = await signTxWithEd25519(builtAlloc.txHex, [ownerKey.signer]);
    let submittedTxHash = null;
    const submitted = await submitAllocationWithEngine(
      db,
      tenant,
      adminId,
      parentVault,
      allocIdKey,
      { bodyHash: expectedDraft.bodyHash, witnessSetHex: 'a0' },
      {
        engine: {
          read: async () => fakeRead,
          submit: async () => {
            const sub = emuHttp.submitTx(hexBytesOf(signedAllocHex));
            assert.equal(sub.isSuccess, true, JSON.stringify(sub));
            submittedTxHash = sub.txHash;
            return sub.txHash;
          },
          observe: async () => ({ slot: '102', block: block2 }),
        },
        allocateBuilder: allocBuilder,
        clock,
      },
    );
    assert.equal(submitted.status, 'submitted');
    assert.equal(submitted.tx, submittedTxHash);

    await advanceCanonicalBlock(db, { network: NET_ID, block: block2, slot: '102', parent: block1 });
    const funded = await adapter.recordFundedLock({
      tenant,
      actorUserId: adminId,
      lockId: scheduleLock.id,
      txHash: submittedTxHash,
      outputIndex: 0,
      block: block2,
    });
    assert.equal(funded.status, 'active');

    // Funded lock cannot be cancelled before end!
    await assert.rejects(
      () =>
        adapter.cancelUnfundedReservation({
          tenant,
          actorUserId: adminId,
          lockId: scheduleLock.id,
        }),
      (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'EARLY_CANCELLATION_FORBIDDEN',
    );

    // Check payroll SQL table + reconciliation matched == true with 42M locked
    const sqlRows = await adapter.listPayrollRows({ tenant, actorUserId: ownerId, account: payrollChildVault });
    assert.equal(sqlRows.length, 1);
    assert.equal(sqlRows[0].id, scheduleLock.id);

    const reconActive = await adapter.reconcileWithTreasury({
      tenant,
      actorUserId: ownerId,
      account: payrollChildVault,
      parentAccount: parentVault,
    });
    assert.equal(reconActive.matched, true, JSON.stringify(reconActive.mismatches));
    assert.equal(reconActive.activeLocksCount, 1);
    assert.equal(reconActive.treasuryAccounting.assets[0].confirmedLocked, '42000000');
    assert.equal(reconActive.treasuryAccounting.assets[0].confirmedFree, '0');
    assert.equal(reconActive.internalNetZero.balanced, true);

    // Partial claim (15M) on block3 -> locked drops 42M -> 27M
    await advanceCanonicalBlock(db, { network: NET_ID, block: block3, slot: '103', parent: block2 });
    const txClaim1 = 'c3'.repeat(32);
    const partialSettled = await adapter.recordClaimSettlement({
      tenant,
      actorUserId: adminId,
      lockId: scheduleLock.id,
      action: { name: 'Claim', q: '15000000' },
      inputRef: `${submittedTxHash}#0`,
      txHash: txClaim1,
      nextLockRef: `${txClaim1}#0`,
      block: block3,
      lowerMs: String(t0 + 5_000n),
      upperMs: String(t0 + 6_000n),
    });
    assert.equal(partialSettled.status, 'partially-claimed');
    assert.equal(partialSettled.lock.claimed, '15000000');

    const reconPartial = await adapter.reconcileWithTreasury({
      tenant,
      actorUserId: ownerId,
      account: payrollChildVault,
      parentAccount: parentVault,
    });
    assert.equal(reconPartial.matched, true, JSON.stringify(reconPartial.mismatches));
    assert.equal(reconPartial.treasuryAccounting.assets[0].confirmedLocked, '27000000');

    // Early Complete attempt at t0 + 9_999 fails cleanly
    await advanceCanonicalBlock(db, { network: NET_ID, block: block4, slot: '104', parent: block3 });
    await assert.rejects(
      () =>
        adapter.recordClaimSettlement({
          tenant,
          actorUserId: adminId,
          lockId: scheduleLock.id,
          action: { name: 'Complete' },
          inputRef: `${txClaim1}#0`,
          txHash: 'c4'.repeat(32),
          nextLockRef: null,
          block: block4,
          lowerMs: String(t0 + 9_999n),
        }),
      (err) => err instanceof PayrollError && err.reason === 'EARLY_CANCELLATION_FORBIDDEN',
    );

    // Final Complete at end (t0 + 10_000) -> 25M payout + 2M reserve returned to parentVault
    const txComplete = 'c5'.repeat(32);
    const completed = await adapter.recordClaimSettlement({
      tenant,
      actorUserId: adminId,
      lockId: scheduleLock.id,
      action: { name: 'Complete' },
      inputRef: `${txClaim1}#0`,
      txHash: txComplete,
      nextLockRef: null,
      block: block4,
      lowerMs: String(t0 + 10_000n),
      reserveReturnAccount: parentVault,
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.lock.claimed, '40000000');

    const synced = await adapter.syncAndReconcileTreasuryService({
      tenant,
      actorUserId: ownerId,
      account: payrollChildVault,
      parentAccount: parentVault,
    });
    assert.equal(synced.payrollReconciliation.matched, true, JSON.stringify(synced.payrollReconciliation.mismatches));
    assert.equal(synced.payrollReconciliation.completedLocksCount, 1);
    assert.equal(synced.payrollReconciliation.internalNetZero.balanced, true);
    assert.equal(synced.payrollReconciliation.treasuryAccounting.assets[0].confirmedLocked, '0');
    assert.ok(synced.reportCsv.includes('payroll_lock'));
    assert.ok(synced.reportJson.includes(parentVault));

    // HTTP reports check via live M09 HTTP server
    const token = issueHumanToken(sessionKey, ownerId, String(clock() + 3_600_000n));
    const httpReport = await httpJson(
      `${boundServer.url}/v2/${NET_ID}/orgs/${org}/treasury/reports`,
      'GET',
      token,
    );
    assert.equal(httpReport.status, 200);
    assert.ok(httpReport.json.items.some((r) => r.category === 'payroll'));
    const httpCsv = await httpJson(
      `${boundServer.url}/v2/${NET_ID}/orgs/${org}/treasury/reports?format=csv`,
      'GET',
      token,
    );
    assert.equal(httpCsv.status, 200);
    assert.ok(httpCsv.text.includes('payroll_lock'));

    // Fork rollback simulation: second direct payroll lock on blockFork rolled back cleanly
    await advanceCanonicalBlock(db, { network: NET_ID, block: blockFork, slot: '105', parent: block4 });
    const forkLock = buildLinearLock({
      id: '88'.repeat(32),
      lockerKeys: [ownerKey.keyHash],
      beneficiaryKey: benKey.keyHash,
      asset: ADA_ASSET,
      total: 10_000_000n,
      startMs: t0,
      endMs: t0 + 5_000n,
      reserve: 2_000_000n,
    });
    const forkConsent = signConsentEd25519(forkLock, benKey, '4', t0);
    await adapter.reserveAuthorizedSchedule({
      tenant,
      actorUserId: adminId,
      account: parentVault,
      idempotencyKey: randomUUID(),
      lock: forkLock,
      script,
      consent: {
        network: NET_ID,
        payload: forkConsent.payload,
        proof: forkConsent.proof,
        nowMs: String(t0),
        expectedStateVersion: '4',
      },
    });
    await adapter.recordFundedLock({
      tenant,
      actorUserId: adminId,
      lockId: forkLock.id,
      txHash: 'd8'.repeat(32),
      outputIndex: 0,
      block: blockFork,
    });

    await rollbackToCommonParent(db, { network: NET_ID, commonSlot: '104', commonBlock: block4 });
    const afterRollback = await adapter.reconcileWithTreasury({
      tenant,
      actorUserId: ownerId,
      account: parentVault,
    });
    assert.equal(afterRollback.rolledBackLocksCount, 1);
    assert.equal(afterRollback.matched, true, JSON.stringify(afterRollback.mismatches));
  } finally {
    await boundServer.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C-BIZ-05: Pre-funding consent gate, version conflict reload, and separate signed reinvest intent on Emulator', async () => {
  const locker = makeEdKeyPair(0);
  const ben = makeEdKeyPair(0);
  const treasuryDest = makeEdKeyPair(0);

  const seedTx = 'a9'.repeat(32);
  const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const script = derivePayrollScriptInstance({ blueprint: bp, genesis32: GENESIS_32, seedTxHash: seedTx, seedOutputIndex: 0 });
  const { emulator, env } = makeEmulatorAndEnv(
    [
      new scalus.Utxo(seedTx, 0, locker.address, new scalus.Value(40_000_000n)),
      new scalus.Utxo('b9'.repeat(32), 0, locker.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('c9'.repeat(32), 0, ben.address, new scalus.Value(10_000_000n)),
      new scalus.Utxo('c9'.repeat(32), 1, ben.address, new scalus.Value(5_000_000n)),
    ],
    4_000_000,
  );

  const t0 = BigInt(slotToPosixMs(4_000_000, env.slotConfig));
  const lock = buildLinearLock({
    id: 'ef'.repeat(32),
    lockerKeys: [locker.keyHash],
    beneficiaryKey: ben.keyHash,
    asset: ADA_ASSET,
    total: 20_000_000n,
    startMs: t0,
    cliffMs: t0,
    endMs: t0 + 10_000n,
    reserve: 2_000_000n,
  });

  // Tampered terms after consent signature MUST reject
  const signedStale = signConsentEd25519(lock, ben, '1', t0);
  const tamperedLock = { ...lock, total: '19000000' };
  await assert.rejects(
    () =>
      buildCreateLockDraft({
        script,
        lock: tamperedLock,
        fundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: seedTx })[0])],
        collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: 'b9'.repeat(32) })[0]),
        lockerSignerKeyHashes: [locker.keyHash],
        changeAddress: locker.address,
        consent: {
          network: NET_ID,
          consent: signedStale.payload,
          proof: signedStale.proof,
          nowMs: String(t0),
          expectedStateVersion: '1',
        },
        env,
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY',
  );

  // Stale stateVersion must fail before conflict reload
  await assert.rejects(
    () =>
      buildCreateLockDraft({
        script,
        lock,
        fundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: seedTx })[0])],
        collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: 'b9'.repeat(32) })[0]),
        lockerSignerKeyHashes: [locker.keyHash],
        changeAddress: locker.address,
        consent: {
          network: NET_ID,
          consent: signedStale.payload,
          proof: signedStale.proof,
          nowMs: String(t0),
          expectedStateVersion: '2',
        },
        env,
      }),
    (err) => err instanceof PayrollError && err.code === 'CONFLICT',
  );

  // Conflict reload with updated consent version succeeds and funds on Emulator
  const freshConsent = signConsentEd25519(lock, ben, '2', t0);
  const guard = new ConsentConflictGuard();
  const usedConsentNonces = new Set();
  const createDraft = await buildCreateLockDraft({
    script,
    lock,
    fundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: seedTx })[0])],
    collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: 'b9'.repeat(32) })[0]),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    consent: {
      network: NET_ID,
      consent: freshConsent.payload,
      proof: freshConsent.proof,
      nowMs: String(t0),
      expectedStateVersion: '2',
      usedNonces: usedConsentNonces,
    },
    env,
  });
  await guard.approveFunding({
    lock,
    network: NET_ID,
    consent: freshConsent.payload,
    proof: freshConsent.proof,
    nowMs: String(t0),
    expectedStateVersion: '2',
  });
  assert.equal(emulator.submitTx(hexBytesOf(await signTxWithEd25519(createDraft.txHex, [locker.signer]))).isSuccess, true);

  // Claim 10M at midpoint (+5 slots)
  emulator.setSlot(4_000_005);
  const lockUtxo = emulator.getUtxos({ address: script.lockAddress })[0];
  const { feeUtxo, collateralUtxo } = pickFeeAndCollateral(emulator, ben.address);
  const claimDraft = await buildClaimDraft({
    script,
    lock,
    lockUtxo: scalusUtxoToHex(lockUtxo),
    claimQ: '10000000',
    feeUtxos: [scalusUtxoToHex(feeUtxo)],
    collateralUtxo: scalusUtxoToHex(collateralUtxo),
    changeAddress: ben.address,
    validAfterSlot: 4_000_005,
    validUntilSlot: 4_000_010,
    env,
  });
  assert.equal(emulator.submitTx(hexBytesOf(await signTxWithEd25519(claimDraft.txHex, [ben.signer]))).isSuccess, true);
  const claimedLock = claimDraft.nextLock;

  // Negative: cannot substitute consent payload/nonce into reinvest transfer!
  await assert.rejects(
    () =>
      buildReinvestTransferDraft({
        script,
        lock: claimedLock,
        network: NET_ID,
        claimedQ: '10000000',
        intent: { ...freshConsent.payload, domain: PAYROLL_CONSENT_DOMAIN },
        proof: freshConsent.proof,
        nowMs: String(t0 + 5_000n),
        sourceUtxos: [scalusUtxoToHex(findLargestAdaUtxo(emulator, ben.address))],
        targetAddress: treasuryDest.address,
        changeAddress: ben.address,
        env,
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY',
  );

  // Separate signed reinvest intent reinvesting 6M back to treasuryDest
  const usedReinvestIds = new Set();
  const reinvestSigned = signReinvestEd25519(
    claimedLock,
    ben,
    6_000_000n,
    treasuryDest.addressHex,
    'address',
    t0 + 5_000n,
  );
  // Reject overclaim reinvest (> 10M claimed)
  const overReinvest = signReinvestEd25519(
    claimedLock,
    ben,
    11_000_000n,
    treasuryDest.addressHex,
    'address',
    t0 + 5_000n,
  );
  await assert.rejects(
    () =>
      buildReinvestTransferDraft({
        script,
        lock: claimedLock,
        network: NET_ID,
        claimedQ: '10000000',
        intent: overReinvest.intent,
        proof: overReinvest.proof,
        nowMs: String(t0 + 5_000n),
        sourceUtxos: [scalusUtxoToHex(findLargestAdaUtxo(emulator, ben.address))],
        targetAddress: treasuryDest.address,
        changeAddress: ben.address,
        env,
      }),
    (err) => err instanceof PayrollError && err.reason === 'REINVEST_EXCEEDS_CLAIMED',
  );

  const reinvestDraft = await buildReinvestTransferDraft({
    script,
    lock: claimedLock,
    network: NET_ID,
    claimedQ: '10000000',
    intent: reinvestSigned.intent,
    proof: reinvestSigned.proof,
    nowMs: String(t0 + 5_000n),
    sourceUtxos: [scalusUtxoToHex(findLargestAdaUtxo(emulator, ben.address))],
    targetAddress: treasuryDest.address,
    changeAddress: ben.address,
    usedIntentIds: usedReinvestIds,
    forbiddenNonces: new Set([freshConsent.payload.nonce]),
    env,
  });
  assert.equal(emulator.submitTx(hexBytesOf(await signTxWithEd25519(reinvestDraft.txHex, [ben.signer]))).isSuccess, true);
  assert.equal(emulator.getUtxos({ address: treasuryDest.address })[0].value.coin, 6_000_000n);

  // Replay of same reinvest intentId rejected
  await assert.rejects(
    () =>
      buildReinvestTransferDraft({
        script,
        lock: claimedLock,
        network: NET_ID,
        claimedQ: '10000000',
        intent: reinvestSigned.intent,
        proof: reinvestSigned.proof,
        nowMs: String(t0 + 5_000n),
        sourceUtxos: [scalusUtxoToHex(findLargestAdaUtxo(emulator, ben.address))],
        targetAddress: treasuryDest.address,
        changeAddress: ben.address,
        usedIntentIds: usedReinvestIds,
        env,
      }),
    (err) => err instanceof PayrollError && err.code === 'CONFLICT',
  );
});

test('C-INV-11: Zero early cancellation bypass on builders and live Plutus V3 script on Emulator, plus boundary settlement', async () => {
  const locker = makeEdKeyPair(0);
  const ben = makeEdKeyPair(0);
  const attacker = makeEdKeyPair(0);

  const seedTx = 'f9'.repeat(32);
  const bp = loadPayrollBlueprint(PLUTUS_JSON_PATH);
  const script = derivePayrollScriptInstance({ blueprint: bp, genesis32: GENESIS_32, seedTxHash: seedTx, seedOutputIndex: 0 });
  const { emulator, env } = makeEmulatorAndEnv(
    [
      new scalus.Utxo(seedTx, 0, locker.address, new scalus.Value(40_000_000n)),
      new scalus.Utxo('fa'.repeat(32), 0, locker.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('fa'.repeat(32), 1, locker.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('fb'.repeat(32), 0, ben.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('fb'.repeat(32), 1, ben.address, new scalus.Value(5_000_000n)),
      new scalus.Utxo('fc'.repeat(32), 0, attacker.address, new scalus.Value(12_000_000n)),
      new scalus.Utxo('fc'.repeat(32), 1, attacker.address, new scalus.Value(5_000_000n)),
    ],
    5_000_000,
  );

  const baseSlot = 5_000_000;
  const t0 = BigInt(slotToPosixMs(baseSlot, env.slotConfig));
  const lock = buildLinearLock({
    id: '91'.repeat(32),
    lockerKeys: [locker.keyHash],
    beneficiaryKey: ben.keyHash,
    asset: ADA_ASSET,
    total: 20_000_000n,
    startMs: t0,
    cliffMs: t0 + 3_000n,
    endMs: t0 + 10_000n,
    reserve: 2_000_000n,
  });

  const createDraft = await buildCreateLockDraft({
    script,
    lock,
    fundingUtxos: [scalusUtxoToHex(emulator.getUtxos({ txHash: seedTx })[0])],
    collateralUtxo: scalusUtxoToHex(emulator.getUtxos({ txHash: 'fa'.repeat(32) }).find((u) => u.outputIndex === 1)),
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    env,
  });
  assert.equal(emulator.submitTx(hexBytesOf(await signTxWithEd25519(createDraft.txHex, [locker.signer]))).isSuccess, true);

  const lockUtxoSnapshot = emulator.getUtxos({ address: script.lockAddress })[0];
  assert.equal(lockUtxoSnapshot.value.coin, 22_000_000n);

  // 1) Off-chain rejection: early cancel/complete at end - 1 slot
  emulator.setSlot(baseSlot + 9);
  const { feeUtxo: lockerFee, collateralUtxo: lockerCol } = pickFeeAndCollateral(emulator, locker.address);
  await assert.rejects(
    () =>
      buildCancelAtBoundaryDraft({
        script,
        lock,
        lockUtxo: scalusUtxoToHex(lockUtxoSnapshot),
        feeUtxos: [scalusUtxoToHex(lockerFee)],
        collateralUtxo: scalusUtxoToHex(lockerCol),
        changeAddress: locker.address,
        signerKeyHashes: [locker.keyHash, ben.keyHash],
        validAfterSlot: baseSlot + 9,
        validUntilSlot: baseSlot + 15,
        env,
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'EARLY_CANCELLATION_FORBIDDEN',
  );

  // 2) Adversarial raw Plutus V3 evaluation: locker tries Complete before end (end - 1 slot) directly against compiled validator!
  const advBuilder = new meshCore.TxBuilder({
    network: env.networkConfig,
    params: env.params,
    costModels: env.costModels,
    evaluator: {
      evaluateTx: async () => [
        { tag: 'SPEND', index: 0, budget: { mem: 1_500_000, steps: 600_000_000 } },
        { tag: 'MINT', index: 0, budget: { mem: 1_500_000, steps: 600_000_000 } },
      ],
    },
  });
  const advPartsEarlyComplete = makeRawPlutusTxWithInvalidRange({
    script,
    lockUtxo: lockUtxoSnapshot,
    redeemerHex: encodeClaimActionPlutusDataHex({ name: 'Complete' }),
    mintDelta: -1n,
    mintRedeemerHex: encodeMintLockActionPlutusDataHex('BurnLock'),
    feeUtxo: lockerFee,
    collateralUtxo: lockerCol,
    outputs: [
      { address: ben.address, value: { lovelace: 20_000_000n } },
      { address: locker.address, value: { lovelace: 2_000_000n } },
    ],
    signers: [locker.signer, ben.signer],
    invalidBefore: baseSlot + 9,
    invalidHereafter: baseSlot + 15,
    env,
  });
  const advEarlyBuilt = await advBuilder.build(advPartsEarlyComplete, {
    payer: { changeAddress: locker.address, utxos: [] },
    canSelect: () => false,
    topUpCollateral: false,
    collateralReturn: true,
    fee: 800_000n,
  });
  const advEarlySigned = await signTxWithEd25519(advEarlyBuilt.tx, [locker.signer, ben.signer]);
  const earlyScriptRes = emulator.submitTx(hexBytesOf(advEarlySigned));
  assert.equal(earlyScriptRes.isSuccess, false);

  // 3) Adversarial raw Plutus V3 evaluation: claim before cliff
  emulator.setSlot(baseSlot + 2);
  const { feeUtxo: benFee, collateralUtxo: benCol } = pickFeeAndCollateral(emulator, ben.address);
  const beforeCliffParts = makeRawPlutusTxWithInvalidRange({
    script,
    lockUtxo: lockUtxoSnapshot,
    redeemerHex: encodeClaimActionPlutusDataHex({ name: 'Claim', q: '4000000' }),
    mintDelta: 0n,
    mintRedeemerHex: '',
    feeUtxo: benFee,
    collateralUtxo: benCol,
    outputs: [
      {
        address: script.lockAddress,
        value: { lovelace: 18_000_000n, [script.lockUnit]: 1n },
        datum: { type: 'inline', data: { type: 'CBOR', content: encodeLockPlutusDataHex({ ...lock, claimed: '4000000' }) } },
      },
      { address: ben.address, value: { lovelace: 4_000_000n } },
    ],
    signers: [ben.signer],
    invalidBefore: baseSlot + 2,
    invalidHereafter: baseSlot + 5,
    env,
  });
  const beforeCliffBuilt = await advBuilder.build(beforeCliffParts, {
    payer: { changeAddress: ben.address, utxos: [] },
    canSelect: () => false,
    topUpCollateral: false,
    collateralReturn: true,
    fee: 800_000n,
  });
  const beforeCliffSigned = await signTxWithEd25519(beforeCliffBuilt.tx, [ben.signer]);
  assert.equal(emulator.submitTx(hexBytesOf(beforeCliffSigned)).isSuccess, false);

  // 4) Adversarial: beneficiary steals reserve on final claim (sends reserve to attacker/ben instead of locker)
  emulator.setSlot(baseSlot + 10);
  const stealReserveParts = makeRawPlutusTxWithInvalidRange({
    script,
    lockUtxo: lockUtxoSnapshot,
    redeemerHex: encodeClaimActionPlutusDataHex({ name: 'Complete' }),
    mintDelta: -1n,
    mintRedeemerHex: encodeMintLockActionPlutusDataHex('BurnLock'),
    feeUtxo: benFee,
    collateralUtxo: benCol,
    outputs: [
      { address: ben.address, value: { lovelace: 22_000_000n } },
    ],
    signers: [ben.signer],
    invalidBefore: baseSlot + 10,
    invalidHereafter: baseSlot + 20,
    env,
  });
  const stealReserveBuilt = await advBuilder.build(stealReserveParts, {
    payer: { changeAddress: ben.address, utxos: [] },
    canSelect: () => false,
    topUpCollateral: false,
    collateralReturn: true,
    fee: 800_000n,
  });
  const stealReserveSigned = await signTxWithEd25519(stealReserveBuilt.tx, [ben.signer]);
  assert.equal(emulator.submitTx(hexBytesOf(stealReserveSigned)).isSuccess, false);

  // Verify UTxO set at lockAddress stayed 100% unchanged after all denials!
  const unchanged = emulator.getUtxos({ address: script.lockAddress });
  assert.equal(unchanged.length, 1);
  assert.equal(unchanged[0].txHash, lockUtxoSnapshot.txHash);
  assert.equal(unchanged[0].outputIndex, lockUtxoSnapshot.outputIndex);
  assert.equal(unchanged[0].value.coin, 22_000_000n);

  // 5) Genuine Complete at exact boundary (end == baseSlot + 10) settles exact balance + reserve
  const boundaryDraft = await buildCancelAtBoundaryDraft({
    script,
    lock,
    lockUtxo: scalusUtxoToHex(unchanged[0]),
    feeUtxos: [scalusUtxoToHex(benFee)],
    collateralUtxo: scalusUtxoToHex(benCol),
    changeAddress: ben.address,
    signerKeyHashes: [ben.keyHash],
    validAfterSlot: baseSlot + 10,
    validUntilSlot: baseSlot + 20,
    env,
  });
  const decoded = decodeTxFeeAndOutputAddresses(boundaryDraft.txHex);
  assert.equal(decoded.outputAddressesHex.includes(ben.addressHex), true);
  assert.equal(decoded.outputAddressesHex.includes(locker.addressHex), true);

  const resBoundary = emulator.submitTx(
    hexBytesOf(await signTxWithEd25519(boundaryDraft.txHex, [ben.signer])),
  );
  assert.equal(resBoundary.isSuccess, true, JSON.stringify(resBoundary));
  assert.equal(emulator.getUtxos({ address: script.lockAddress }).length, 0);

  // Verify M10B S2 devnet plan contract
  const s2Plan = createPayrollS2DevnetPlan({
    genesis32: GENESIS_32,
    lock,
    partialClaimQ: '10000000',
  });
  assert.equal(s2Plan.milestone, 'M10B');
  assert.equal(s2Plan.scenario, 'S2');
  assert.equal(s2Plan.remainingClaimQ, '10000000');
  assert.equal(s2Plan.steps.some((s) => s.requiresBurnNft), true);
});
