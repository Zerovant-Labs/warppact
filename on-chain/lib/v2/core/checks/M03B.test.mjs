import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  CONWAY_CORE_PROTOCOL_PARAMS,
  DEFAULT_CORE_COST_MODELS,
  DEFAULT_CORE_PROTOCOL_PARAMS,
  MARKER_NAME_HEX,
  applyCoreBlueprintParams,
  buildCancelTx,
  buildConfigureTx,
  buildDeployScriptTx,
  buildRegisterGuardTx,
  loadCoreGuard,
  buildCreateTx,
  buildFinishTx,
  buildFundTx,
  buildPayTx,
  buildRotateTx,
  buildStartTx,
  buildUncheckedSpendTx,
  decodeState,
  deriveKeyHashFromEd25519Seed,
  encodeCoreParameters,
  encodeState,
  expectedVaultValue,
  keyHashToEnterpriseAddress,
  loadCoreBlueprint,
  ownersHash,
  runS1CoreVerification,
  vaultId,
} from '../index.ts';
import { evaluateState } from '../../policy/evaluator.ts';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');
const meshCst = require('@meshsdk/core-cst');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../../../..');
const onChainDir = path.join(repoRoot, 'on-chain');
const coreDir = path.join(repoRoot, 'on-chain/lib/v2/core');
const tscEntry = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

function runAiken(args) {
  const res = spawnSync('aiken', args, {
    cwd: onChainDir,
    encoding: 'utf8',
    timeout: 90_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `aiken ${args.join(' ')} failed: ${res.stderr}`);
  return res;
}

function buildAdmissionFixtures() {
  const k1 = deriveKeyHashFromEd25519Seed('11'.repeat(32));
  const k2 = deriveKeyHashFromEd25519Seed('22'.repeat(32));
  const k3 = deriveKeyHashFromEd25519Seed('33'.repeat(32));
  const k4 = deriveKeyHashFromEd25519Seed('44'.repeat(32));
  const k5 = deriveKeyHashFromEd25519Seed('55'.repeat(32));
  const deniedKh = 'de'.repeat(28);

  const a1 = keyHashToEnterpriseAddress(k1, 0);
  const a2 = keyHashToEnterpriseAddress(k2, 0);
  const a3 = keyHashToEnterpriseAddress(k3, 0);
  const a4 = keyHashToEnterpriseAddress(k4, 0);
  const deniedAddr = keyHashToEnterpriseAddress(deniedKh, 0);

  const genesis32 = '99'.repeat(32);
  const seedUtxo = {
    txHash: '44'.repeat(32),
    outputIndex: 0,
    address: a1.bech32,
    value: { lovelace: 200_000_000n },
  };
  const owners = { threshold: '1', keys: [k1] };
  const applied = applyCoreBlueprintParams(
    {
      genesis32,
      seed: `${seedUtxo.txHash}#${seedUtxo.outputIndex}`,
      initialOwnersHash32: ownersHash(owners),
    },
    { method: 'mesh-cst', verifyParity: true, network: 'preprod' },
  );

  const fp = 'bb'.repeat(28);
  const adaAsset = { policy: '', name: '' };
  const usdmAsset = { policy: fp, name: '5553444d' };
  const windows = [
    { kind: '1', anchorMs: '0', lengthMs: '86400000', cap: '5000000', count: '5' },
    { kind: '2', anchorMs: '0', lengthMs: '604800000', cap: '20000000', count: '20' },
    { kind: '3', anchorMs: '0', lengthMs: '2592000000', cap: '50000000', count: '50' },
    { kind: '4', anchorMs: '1700000000000', lengthMs: '380000000', cap: '15000000', count: '15' },
  ];
  const hours = [
    { start: '0', end: '6' },
    { start: '8', end: '12' },
    { start: '13', end: '18' },
    { start: '19', end: '24' },
  ];
  const mkRule = (asset) => ({
    asset,
    single: '4000000',
    total: '80000000',
    count: '80',
    windows,
    hours,
    approvalAbove: '3000000',
    maxNetworkFee: '3000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  });
  const rules = [mkRule(adaAsset), mkRule(usdmAsset)];
  const g1 = '51'.repeat(32);
  const g2 = '52'.repeat(32);
  const m1 = '61'.repeat(32);
  const m2 = '62'.repeat(32);
  const m3 = '63'.repeat(32);
  const mkSc = (scope, id, asset) => [
    { scope, id, asset, kind: '0', index: '0', spent: '1000', count: '1' },
    { scope, id, asset, kind: '1', index: '19783', spent: '1000', count: '1' },
    { scope, id, asset, kind: '2', index: '2826', spent: '1000', count: '1' },
    { scope, id, asset, kind: '3', index: '24290', spent: '1000', count: '1' },
    { scope, id, asset, kind: '4', index: '24', spent: '1000', count: '1' },
  ];
  const cs60 = [
    ...mkSc('0', applied.vaultId, adaAsset),
    ...mkSc('0', applied.vaultId, usdmAsset),
    ...mkSc('1', g1, adaAsset),
    ...mkSc('1', g1, usdmAsset),
    ...mkSc('1', g2, adaAsset),
    ...mkSc('1', g2, usdmAsset),
    ...mkSc('2', m1, adaAsset),
    ...mkSc('2', m1, usdmAsset),
    ...mkSc('2', m2, adaAsset),
    ...mkSc('2', m2, usdmAsset),
    ...mkSc('2', m3, adaAsset),
    ...mkSc('2', m3, usdmAsset),
  ];

  const baseState = {
    version: '1',
    nonce: '10',
    owners,
    recovery: null,
    paused: false,
    reserve: '3000000',
    balances: [
      { asset: adaAsset, principal: '100000000', accrued: '5000' },
      { asset: usdmAsset, principal: '50000000', accrued: '1000' },
    ],
    settings: {
      vaultRules: rules,
      merchants: [
        { id: m1, addressData: a2.hex, rules },
        { id: m2, addressData: a3.hex, rules },
        { id: m3, addressData: deniedAddr.hex, rules },
      ],
      deniedAddresses: [deniedAddr.hex],
      fee: { bps: '25', destination: a1.hex, thresholdByAsset: [] },
      approvalOwners: owners,
    },
    grants: [
      { id: g1, key: k2, sessionKey: k3, start: '1700000000000', end: '1800000000000', active: true, rules },
      { id: g2, key: k4, sessionKey: null, start: '1700000000000', end: '1800000000000', active: true, rules },
    ],
    counters: cs60,
    pending: null,
  };

  return {
    k1, k2, k3, k4, k5,
    a1, a2, a3, a4, deniedAddr,
    seedUtxo, applied, adaAsset, usdmAsset,
    g1, g2, m1, m2, m3, cs60, baseState,
  };
}

function guardRefUtxo(fx) {
  const { compiledCode, scriptHash } = fx.applied.guard;
  return {
    txHash: '67'.repeat(32),
    outputIndex: 0,
    address: fx.a1.bech32,
    value: { lovelace: 60_000_000n },
    script: { type: 'plutus', version: 'V3', code: compiledCode, hash: scriptHash },
  };
}

test('C-V2-04: vault, guard and governance scripts each fit in one signed Conway deployment transaction', async () => {
  const fx = buildAdmissionFixtures();
  const payer = {
    changeAddress: fx.a4.bech32,
    utxos: [{ txHash: '88'.repeat(32), outputIndex: 0, address: fx.a4.bech32, value: { lovelace: 200_000_000n } }],
  };
  const config = { network: 'preprod', params: CONWAY_CORE_PROTOCOL_PARAMS };
  const cbor = encodeCoreParameters({
    genesis32: '99'.repeat(32),
    seed: `${'44'.repeat(32)}#0`,
    initialOwnersHash32: 'aa'.repeat(32),
  });
  const blueprint = JSON.parse(fs.readFileSync(path.join(onChainDir, 'plutus.json'), 'utf8'));
  const governanceCode = meshCst.normalizePlutusScript(
    meshCst.applyParamsToScript(
      blueprint.validators.find((v) => v.title === 'v2/governance.governance.spend').compiledCode,
      [cbor.genesis32, cbor.seed, cbor.initialOwnersHash32],
      'CBOR',
    ),
    'DoubleCBOR',
  );
  const governance = {
    compiledCode: governanceCode,
    scriptHash: meshCst.deserializePlutusScript(governanceCode, 'V3').hash().toString(),
  };
  for (const script of [fx.applied, fx.applied.guard, governance]) {
    const built = await buildDeployScriptTx({
      compiledCode: script.compiledCode,
      holderAddress: fx.a1.bech32,
      payer,
      config,
    });
    const signed = await built.sign({ signers: [meshTx.keySigner('44'.repeat(32))] });
    const bytes = signed.signedTx.length / 2;
    assert.ok(bytes <= 16384, `deployment transaction takes ${bytes} bytes`);
    assert.equal(built.outputs[0].script.hash, script.scriptHash);
  }
  const registration = await buildRegisterGuardTx({ guard: fx.applied.guard, payer, config });
  assert.ok(registration.tx.length / 2 < 1000);
});

test('C-V2-04: full Aiken check, blueprint constructors 0..11, parameter parity, and strict tsc pass', () => {
  const fullRes = runAiken(['check']);
  const fullReport = JSON.parse(fullRes.stdout);
  assert.ok(fullReport.summary.total >= 247);
  assert.equal(fullReport.summary.passed, fullReport.summary.total);
  assert.equal(fullReport.summary.failed, 0);
  assert.match(fullRes.stderr, /Summary\s+\d+\s+checks,\s*0 errors,\s*0 warnings/);

  const coreRes = runAiken(['check', '-m', 'v2/core']);
  const report = JSON.parse(coreRes.stdout);
  assert.equal(report.summary.failed, 0);
  const coreMod = report.modules.find((m) => m.name === 'v2/core');
  const testMod = report.modules.find((m) => m.name === 'v2/core/core.test');
  assert.ok(coreMod && coreMod.summary.passed >= 9);
  assert.ok(testMod && testMod.summary.passed >= 31);
  assert.ok(coreMod.tests.some((t) => t.title === 'm03b_core_spend_worst_admission_ok' && t.status === 'pass'));
  assert.ok(coreMod.tests.some((t) => t.title === 'm03b_core_spend_worst_admission_datum_size_ok' && t.status === 'pass'));

  const bp = loadCoreBlueprint();
  assert.deepEqual(bp.allTitles, ['v2/core.core.mint', 'v2/core.core.spend', 'v2/core.core.else']);
  const measured = JSON.parse(fs.readFileSync(path.join(coreDir, 'measurements.json'), 'utf8'));
  assert.equal(bp.compiledBytes, measured.compiledScript.unparameterizedBytes);
  assert.equal(bp.validator.hash, measured.compiledScript.unparameterizedHash);
  const guardHashSource = fs.readFileSync(path.join(coreDir, 'guard_hash.ak'), 'utf8');
  assert.match(
    guardHashSource,
    new RegExp(`#"${loadCoreGuard().scriptHash}"`),
    'guard_hash.ak does not match the compiled v2/guard script',
  );
  assert.equal(MARKER_NAME_HEX, '575032');
  const registry = JSON.parse(
    fs.readFileSync(path.join(coreDir, '../../../../blueprint/v2/registry.json'), 'utf8'),
  );
  const compiled = JSON.parse(fs.readFileSync(bp.plutusJsonPath, 'utf8')).validators;
  for (const entry of registry.artifacts) {
    const validator = compiled.find((v) => v.title === entry.titles[0]);
    assert.equal(validator?.hash, entry.hash, `registry.json is out of date for ${entry.name}`);
    assert.equal(validator.compiledCode.length / 2, entry.sizeBytes);
  }

  const rawBp = JSON.parse(fs.readFileSync(bp.plutusJsonPath, 'utf8'));
  const actionSchema = rawBp.definitions['v2/core/types/Action'];
  assert.equal(actionSchema.anyOf.length, 12);
  assert.deepEqual(
    actionSchema.anyOf.map((x) => x.index),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );

  const p1 = applyCoreBlueprintParams(
    { genesis32: '99'.repeat(32), seed: `${'44'.repeat(32)}#0`, initialOwnersHash32: 'aa'.repeat(32) },
    { method: 'aiken-cli', verifyParity: true, network: 'preprod' },
  );
  const p2 = applyCoreBlueprintParams(
    { genesis32: '99'.repeat(32), seed: `${'44'.repeat(32)}#1`, initialOwnersHash32: 'aa'.repeat(32) },
    { method: 'mesh-cst', verifyParity: true, network: 'preprod' },
  );
  assert.notEqual(p1.scriptHash, p2.scriptHash);
  assert.equal(p1.vaultId, vaultId(p1.scriptHash));

  assert.throws(
    () => encodeCoreParameters({ genesis32: 'bad', seed: `${'44'.repeat(32)}#0`, initialOwnersHash32: 'aa'.repeat(32) }),
    /64 lowercase hex/,
  );
  assert.throws(
    () => encodeCoreParameters({ genesis32: '99'.repeat(32), seed: 'not-a-ref', initialOwnersHash32: 'aa'.repeat(32) }),
    /Invalid output reference/,
  );

  execFileSync(
    process.execPath,
    [
      tscEntry,
      '--noEmit',
      '--strict',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      path.join(coreDir, 'index.ts'),
      path.join(coreDir, 'tx-builder.ts'),
      path.join(coreDir, 's1-harness.ts'),
    ],
    { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 },
  );
});

test('C-GAP-07: worst-case admission datum <= 8192 bytes, Ref-Script Pay budget <= 90%, and negative policy checks reject', async () => {
  const fx = buildAdmissionFixtures();
  const measurements = JSON.parse(fs.readFileSync(path.join(coreDir, 'measurements.json'), 'utf8'));
  assert.ok(measurements.compiledScript.parameterizedSampleBytes < 16384);

  for (const [count, expectedBytes] of [
    [0, 3279],
    [15, 4231],
    [30, 5347],
    [60, 7414],
  ]) {
    const st = { ...fx.baseState, counters: fx.cs60.slice(0, count) };
    const hex = await encodeState(st);
    const bytes = hex.length / 2;
    assert.ok(bytes <= 8192, `datum(${count}) exceeded 8192: ${bytes}`);
    assert.equal(bytes, expectedBytes);
    const decoded = await decodeState(hex);
    assert.equal(decoded.counters.length, count);
  }

  const preDatum = await encodeState(fx.baseState);
  const vaultIn = {
    txHash: '77'.repeat(32),
    outputIndex: 0,
    address: fx.applied.enterpriseAddress,
    value: expectedVaultValue(fx.applied.scriptHash, fx.baseState),
    datum: { type: 'inline', data: { type: 'CBOR', content: preDatum } },
  };
  const refScriptUtxo = {
    txHash: '66'.repeat(32),
    outputIndex: 0,
    address: fx.a1.bech32,
    value: { lovelace: 150_000_000n },
    script: { type: 'plutus', version: 'V3', code: fx.applied.compiledCode, hash: fx.applied.scriptHash },
  };
  const payer = {
    changeAddress: fx.a4.bech32,
    utxos: [{ txHash: '88'.repeat(32), outputIndex: 0, address: fx.a4.bech32, value: { lovelace: 20_000_000n } }],
  };
  const refCfg = {
    network: 'preprod',
    params: CONWAY_CORE_PROTOCOL_PARAMS,
    costModels: DEFAULT_CORE_COST_MODELS,
    referenceScriptUtxo: refScriptUtxo,
    guardReferenceScriptUtxo: guardRefUtxo(fx),
  };

  // Positive 60-counter worst-case Ref-Script Pay under Conway maxTxSize = 16384
  const payOk = await buildPayTx({
    applied: fx.applied,
    vaultUtxo: vaultIn,
    currentState: fx.baseState,
    grantId: fx.g1,
    merchantId: fx.m1,
    asset: fx.adaAsset,
    q: '2000000',
    intent: '71'.repeat(32),
    validityFromMs: 1709251200000,
    validityUntilMs: 1709251260000,
    payer,
    config: refCfg,
  });
  assert.ok(payOk.txBytes <= 16384);
  const memPct = (Number(payOk.exUnits.mem) / 14_000_000) * 100;
  const cpuPct = (Number(payOk.exUnits.steps) / 10_000_000_000) * 100;
  assert.ok(memPct <= 90, `memPct ${memPct} > 90`);
  assert.ok(cpuPct <= 90, `cpuPct ${cpuPct} > 90`);
  assert.ok(payOk.preview && payOk.preview.fee === '5000');

  // Negative 1: UTC hour restriction outside [0..6, 8..12, 13..18, 19..24] -> 07:00Z rejected off-chain & on-chain
  await assert.rejects(
    () =>
      buildPayTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        grantId: fx.g1,
        merchantId: fx.m1,
        asset: fx.adaAsset,
        q: '1000000',
        intent: '72'.repeat(32),
        validityFromMs: 1709276400000,
        validityUntilMs: 1709276460000,
        payer,
        config: refCfg,
      }),
    /outside|hour|PolicyError/i,
  );
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: payOk.nextState,
        action: { name: 'Pay', grant: fx.g1, merchant: fx.m1, asset: fx.adaAsset, q: '2000000', intent: '72'.repeat(32) },
        payer,
        signerKeyHashes: [fx.k2, fx.k3],
        extraOutputs: [meshTx.output({ address: fx.a2.bech32, value: { lovelace: 2_000_000n } })],
        validityFromMs: 1709276400000,
        validityUntilMs: 1709276460000,
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Negative 2: Missing session key on-chain fails Scalus
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: payOk.nextState,
        action: { name: 'Pay', grant: fx.g1, merchant: fx.m1, asset: fx.adaAsset, q: '2000000', intent: '71'.repeat(32) },
        payer,
        signerKeyHashes: [fx.k2],
        extraOutputs: [meshTx.output({ address: fx.a2.bech32, value: { lovelace: 2_000_000n } })],
        validityFromMs: 1709251200000,
        validityUntilMs: 1709251260000,
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Negative 3: Denied merchant address rejected off-chain & on-chain
  await assert.rejects(
    () =>
      buildPayTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        grantId: fx.g1,
        merchantId: fx.m3,
        asset: fx.adaAsset,
        q: '1000000',
        intent: '73'.repeat(32),
        validityFromMs: 1709251200000,
        validityUntilMs: 1709251260000,
        payer,
        config: refCfg,
      }),
    /denied|PolicyError/i,
  );
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: payOk.nextState,
        action: { name: 'Pay', grant: fx.g1, merchant: fx.m3, asset: fx.adaAsset, q: '2000000', intent: '73'.repeat(32) },
        payer,
        signerKeyHashes: [fx.k2, fx.k3],
        extraOutputs: [meshTx.output({ address: fx.deniedAddr.bech32, value: { lovelace: 2_000_000n } })],
        validityFromMs: 1709251200000,
        validityUntilMs: 1709251260000,
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Negative 4: Foreign-asset attachment exceeding maxAttachment (2_000_000) rejected on-chain
  const simUsdmNext = evaluateState(
    fx.baseState,
    { name: 'Pay', grant: fx.g1, merchant: fx.m1, asset: fx.usdmAsset, q: '5000', intent: '74'.repeat(32) },
    '1709251200000',
    '1709251260000',
    fx.applied.vaultId,
  );
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: simUsdmNext,
        action: { name: 'Pay', grant: fx.g1, merchant: fx.m1, asset: fx.usdmAsset, q: '5000', intent: '74'.repeat(32) },
        payer,
        signerKeyHashes: [fx.k2, fx.k3],
        extraOutputs: [
          meshTx.output({
            address: fx.a2.bech32,
            value: { lovelace: 2_500_000n, [`${fx.usdmAsset.policy}${fx.usdmAsset.name}`]: 5000n },
          }),
        ],
        validityFromMs: 1709251200000,
        validityUntilMs: 1709251260000,
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Negative 5: Expired grant (upper > grant.end) rejected off-chain
  await assert.rejects(
    () =>
      buildPayTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        grantId: fx.g1,
        merchantId: fx.m1,
        asset: fx.adaAsset,
        q: '1000000',
        intent: '75'.repeat(32),
        validityFromMs: 1800000001000,
        validityUntilMs: 1800000060000,
        payer,
        config: refCfg,
      }),
    /expired|window|grant|PolicyError/i,
  );
});

test('C-P0-01: S1 deterministic 7-tx lifecycle and Rotate/Start/Cancel/Finish builders pass Scalus', async () => {
  const rep = await runS1CoreVerification();
  assert.equal(rep.passed, true);
  assert.deepEqual(
    rep.steps.map((s) => s.action),
    ['Create', 'Fund', 'Configure', 'Pay', 'Withdraw', 'Sweep', 'Close'],
  );
  assert.equal(rep.submittedTxIds.length, 7);
  assert.equal(rep.finalCountersPreservedAcrossNonPay, true);
  assert.ok(rep.worstStepMemPct <= 90);
  assert.ok(rep.worstStepCpuPct <= 90);
  for (const s of rep.steps) {
    assert.ok(s.signedTxHex.length > 200);
  }
  assert.equal(rep.negativeChecks.length, 4);
  for (const n of rep.negativeChecks) {
    assert.equal(n.rejectedOffchain, true);
    assert.equal(n.rejectedOnchain, true);
  }

  // Test Rotate -> Start -> Cancel and Start -> Finish via Scalus
  const k1Seed = '11'.repeat(32);
  const k2Seed = '22'.repeat(32);
  const k1 = deriveKeyHashFromEd25519Seed(k1Seed);
  const k2 = deriveKeyHashFromEd25519Seed(k2Seed);
  const a1 = keyHashToEnterpriseAddress(k1, 0);
  const owners1 = { threshold: '1', keys: [k1] };
  const owners2 = { threshold: '1', keys: [k2] };
  const seedUtxo = { txHash: '10'.repeat(32), outputIndex: 0, address: a1.bech32, value: { lovelace: 100_000_000n } };
  const gasUtxos = [{ txHash: '20'.repeat(32), outputIndex: 0, address: a1.bech32, value: { lovelace: 50_000_000n } }];
  const applied = applyCoreBlueprintParams(
    { genesis32: '99'.repeat(32), seed: `${seedUtxo.txHash}#0`, initialOwnersHash32: ownersHash(owners1) },
    { method: 'mesh-cst', verifyParity: false, network: 'preprod' },
  );
  const sCreate = {
    version: '0',
    nonce: '0',
    owners: owners1,
    recovery: { owners: owners1, delayMs: '60000' },
    paused: false,
    reserve: '2000000',
    balances: [{ asset: { policy: '', name: '' }, principal: '20000000', accrued: '0' }],
    settings: {
      vaultRules: [],
      merchants: [],
      deniedAddresses: [],
      fee: { bps: '0', destination: a1.hex, thresholdByAsset: [] },
      approvalOwners: owners1,
    },
    grants: [],
    counters: [],
    pending: null,
  };
  const payer = { changeAddress: a1.bech32, utxos: gasUtxos };
  const cBuilt = await buildCreateTx({ applied, state: sCreate, seedUtxo, payer });
  const rBuilt = await buildRotateTx({
    applied,
    vaultUtxo: cBuilt.built.outputs[0],
    currentState: cBuilt.nextState,
    owners: owners1,
    recovery: { owners: owners2, delayMs: '60000' },
    payer,
    signerKeyHashes: [k1],
    config: { after: cBuilt.built },
  });
  const startBuilt = await buildStartTx({
    applied,
    vaultUtxo: rBuilt.built.outputs[0],
    currentState: rBuilt.nextState,
    newOwners: owners2,
    validityFromMs: 1709251200000,
    validityUntilMs: 1709251260000,
    payer,
    signerKeyHashes: [k2],
    config: { after: [cBuilt.built, rBuilt.built] },
  });
  assert.equal(startBuilt.nextState.paused, true);
  assert.ok(startBuilt.nextState.pending !== null);

  // Negative: Finish before delay_ms elapsed rejected
  await assert.rejects(
    () =>
      buildFinishTx({
        applied,
        vaultUtxo: startBuilt.built.outputs[0],
        currentState: startBuilt.nextState,
        validityFromMs: 1709251270000,
        validityUntilMs: 1709251280000,
        payer,
        signerKeyHashes: [k2],
        config: { after: [cBuilt.built, rBuilt.built, startBuilt.built] },
      }),
    (err) => err && (err.code === 'RECOVERY_DELAY_ACTIVE' || /delay/i.test(String(err.message))),
  );

  // Positive Cancel
  const cancelBuilt = await buildCancelTx({
    applied,
    vaultUtxo: startBuilt.built.outputs[0],
    currentState: startBuilt.nextState,
    payer,
    signerKeyHashes: [k1],
    config: { after: [cBuilt.built, rBuilt.built, startBuilt.built] },
  });
  assert.equal(cancelBuilt.nextState.paused, false);
  assert.equal(cancelBuilt.nextState.pending, null);

  // Positive Finish after delay_ms elapsed (from Start)
  const finishBuilt = await buildFinishTx({
    applied,
    vaultUtxo: startBuilt.built.outputs[0],
    currentState: startBuilt.nextState,
    validityFromMs: 1709251350000,
    validityUntilMs: 1709251380000,
    payer,
    signerKeyHashes: [k2],
    config: { after: [cBuilt.built, rBuilt.built, startBuilt.built] },
  });
  assert.deepEqual(finishBuilt.nextState.owners, owners2);
  assert.equal(finishBuilt.nextState.paused, false);

  // Negative Create checks
  await assert.rejects(
    () =>
      buildCreateTx({
        applied,
        state: sCreate,
        seedUtxo: { ...seedUtxo, outputIndex: 1 },
        payer,
      }),
    /does not match parameterized seed/,
  );
  await assert.rejects(
    () =>
      buildFundTx({
        applied,
        vaultUtxo: cBuilt.built.outputs[0],
        currentState: cBuilt.nextState,
        asset: { policy: 'bb'.repeat(28), name: '5553444d' },
        q: '1000',
        reserveIncrease: '100',
        payer,
        config: { after: cBuilt.built },
      }),
    /reserveIncrease must be 0/,
  );
});

test('C-WP-01 & C-INV-01: authority, Configure freeze/tombstone, Withdraw recipient, and marker/counter invariants hold', async () => {
  const fx = buildAdmissionFixtures();
  const preDatum = await encodeState(fx.baseState);
  const vaultIn = {
    txHash: '77'.repeat(32),
    outputIndex: 0,
    address: fx.applied.enterpriseAddress,
    value: expectedVaultValue(fx.applied.scriptHash, fx.baseState),
    datum: { type: 'inline', data: { type: 'CBOR', content: preDatum } },
  };
  const refScriptUtxo = {
    txHash: '66'.repeat(32),
    outputIndex: 0,
    address: fx.a1.bech32,
    value: { lovelace: 150_000_000n },
    script: { type: 'plutus', version: 'V3', code: fx.applied.compiledCode, hash: fx.applied.scriptHash },
  };
  const payer = {
    changeAddress: fx.a4.bech32,
    utxos: [{ txHash: '88'.repeat(32), outputIndex: 0, address: fx.a4.bech32, value: { lovelace: 20_000_000n } }],
  };
  const refCfg = {
    network: 'preprod',
    params: CONWAY_CORE_PROTOCOL_PARAMS,
    costModels: DEFAULT_CORE_COST_MODELS,
    referenceScriptUtxo: refScriptUtxo,
    guardReferenceScriptUtxo: guardRefUtxo(fx),
  };

  // Positive Configure: tombstone grant g2 preserving counters
  const tombGrants = [fx.baseState.grants[0], { ...fx.baseState.grants[1], active: false }];
  const cfgOk = await buildConfigureTx({
    applied: fx.applied,
    vaultUtxo: vaultIn,
    currentState: fx.baseState,
    settings: fx.baseState.settings,
    grants: tombGrants,
    paused: false,
    payer,
    signerKeyHashes: [fx.k1],
    config: refCfg,
  });
  assert.equal(cfgOk.nextState.counters.length, 60);
  assert.ok(cfgOk.txBytes <= 16384);
  assert.ok(Number(cfgOk.exUnits.mem) <= 0.95 * Number(CONWAY_CORE_PROTOCOL_PARAMS.maxTxExMem), `Configure mem ${cfgOk.exUnits.mem}`);
  assert.deepEqual(cfgOk.nextState.counters, fx.baseState.counters);

  // Negative Configure: dropping a grant instead of tombstoning fails off-chain & on-chain
  await assert.rejects(
    () =>
      buildConfigureTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        settings: fx.baseState.settings,
        grants: [fx.baseState.grants[0]],
        paused: false,
        payer,
        signerKeyHashes: [fx.k1],
        config: refCfg,
      }),
    (err) => err && (err.code === 'CONFIGURE_VIOLATION' || /configure|grant/i.test(String(err.message))),
  );
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: {
          ...fx.baseState,
          version: '2',
          nonce: '11',
          grants: [fx.baseState.grants[0]],
        },
        action: {
          name: 'Configure',
          settings: fx.baseState.settings,
          grants: [fx.baseState.grants[0]],
          paused: false,
        },
        payer,
        signerKeyHashes: [fx.k1],
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Negative Withdraw to non-first-owner address rejected on-chain (WP-01)
  const wSim = evaluateState(
    fx.baseState,
    { name: 'Withdraw', asset: fx.adaAsset, q: '5000000' },
    '0',
    '1',
    fx.applied.vaultId,
  );
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: wSim,
        action: { name: 'Withdraw', asset: fx.adaAsset, q: '5000000' },
        payer,
        signerKeyHashes: [fx.k1],
        extraOutputs: [meshTx.output({ address: fx.a2.bech32, value: { lovelace: 5_000_000n } })],
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Negative INV-01: counter mutation on Fund rejected on-chain in Scalus
  const fundSim = evaluateState(
    fx.baseState,
    { name: 'Fund', asset: fx.adaAsset, q: '5000000' },
    '0',
    '1',
    fx.applied.vaultId,
  );
  await assert.rejects(
    () =>
      buildUncheckedSpendTx({
        applied: fx.applied,
        vaultUtxo: vaultIn,
        currentState: fx.baseState,
        nextState: { ...fundSim, counters: [] },
        action: { name: 'Fund', asset: fx.adaAsset, q: '5000000' },
        payer,
        signerKeyHashes: [fx.k1],
        config: refCfg,
      }),
    /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
  );

  // Reference script mode passes Conway maxTxSize (16384) across all 7 S1 steps
  const s1RefApplied = applyCoreBlueprintParams(
    { genesis32: '99'.repeat(32), seed: `${'aa'.repeat(32)}#0`, initialOwnersHash32: ownersHash({ threshold: '1', keys: [fx.k1] }) },
    { method: 'mesh-cst', verifyParity: false, network: 'preprod' },
  );
  const s1Ref = await runS1CoreVerification({
    params: CONWAY_CORE_PROTOCOL_PARAMS,
    costModels: DEFAULT_CORE_COST_MODELS,
    runNegativeChecks: false,
    referenceScriptUtxo: {
      txHash: '90'.repeat(32),
      outputIndex: 0,
      address: fx.a1.bech32,
      value: { lovelace: 150_000_000n },
      script: { type: 'plutus', version: 'V3', code: s1RefApplied.compiledCode, hash: s1RefApplied.scriptHash },
    },
    guardReferenceScriptUtxo: guardRefUtxo(fx),
  });
  assert.equal(s1Ref.steps.length, 7);
  for (const s of s1Ref.steps) {
    assert.ok(s.txBytes <= 16384, `${s.action} exceeded 16384: ${s.txBytes}`);
  }
});
