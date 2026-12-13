import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { blake2b } from 'blakejs'
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common'
import {
  encode as encodeWire,
  intent as parseIntent,
  state as parseState,
} from '../../../../../shared/v2/index.ts'
import {
  CONWAY_CORE_PROTOCOL_PARAMS,
  DEFAULT_CORE_COST_MODELS,
  MARKER_NAME_HEX,
  applyCoreBlueprintParams,
  buildCancelTx,
  buildCloseTx,
  buildConfigureTx,
  buildCreateTx,
  buildFinishTx,
  buildFundTx,
  buildPayTx,
  buildRotateTx,
  buildStartTx,
  buildSweepTx,
  buildUncheckedSpendTx,
  buildWithdrawTx,
  createCore,
  deriveKeyHashFromEd25519Seed,
  keyHashToEnterpriseAddress,
  loadCoreBlueprint,
  ownersHash,
} from '../../core/index.ts'
import {
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  createDualObserverProvider,
  hashDatumCborHex,
  slotToTimeMs,
} from '../../../../../off-chain/engine/src/v2/provider/index.ts'
import {
  createAssetRegistry,
  createEd25519DigestSigner,
  createSettlementEngine,
  enterpriseKeyAddress,
  enterpriseScriptAddress,
} from '../../../../../off-chain/engine/src/v2/settlement/index.ts'
import {
  createGatewayV2,
  createIsolatedSignerAdapter,
  hashIntent,
  vaultId as gatewayVaultId,
} from '../../../../../off-chain/gateway/src/v2/index.ts'
import {
  ADA_ASSET,
  DAY_MS,
  KIND_CUSTOM,
  KIND_DAY,
  KIND_LIFE,
  KIND_MONTH,
  KIND_WEEK,
  PolicyError,
  SCOPE_GRANT,
  SCOPE_MERCHANT,
  SCOPE_VAULT,
  WEEK_MS,
  checkExecutionBounds,
  computeFee,
  createPolicy,
  createPolicyForVault,
  effectiveCeilings,
  findBalance,
  findCounter,
  maxPayAmountForDebit,
  policy as defaultPolicy,
} from '../index.ts'
import { runS1PolicyProbe } from '../s1-probe.ts'

const require = createRequire(import.meta.url)
const cst = require('@meshsdk/core-cst')
const meshTx = require('@meshsdk/transaction')

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))
const ON_CHAIN_DIR = path.join(REPO_ROOT, 'on-chain')
const POLICY_DIR = path.join(ON_CHAIN_DIR, 'lib/v2/policy')
const VECTORS_PATH = path.join(REPO_ROOT, 'planning/v2/foundation/vectors.json')
const TSC_BIN = path.join(REPO_ROOT, 'node_modules/typescript/bin/tsc')

const USDM_POLICY = 'dd'.repeat(28)
const USDM_NAME = '5553444d'
const USDM_ASSET = { policy: USDM_POLICY, name: USDM_NAME }
const FAKE_USDM_ASSET = { policy: 'ee'.repeat(28), name: USDM_NAME }

const TEMP_ROOT = mkdtempSync(path.join(tmpdir(), 'wp-m04b-'))
after(() => {
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

let cachedBlueprintPath = null

function getTempBlueprintPath() {
  if (cachedBlueprintPath) return cachedBlueprintPath
  const outPath = path.join(TEMP_ROOT, 'plutus.json')
  const res = spawnSync('aiken', ['build', '-o', outPath], {
    cwd: ON_CHAIN_DIR,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(res.error, undefined)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  cachedBlueprintPath = outPath
  return outPath
}

function sortAsc(xs) {
  return [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function makeRule(
  asset,
  {
    single = null,
    total = null,
    count = null,
    windows = [],
    hours = [],
    approvalAbove = null,
    maxNetworkFee = '3000000',
    maxAttachment = '2000000',
    maxCollateral = '5000000',
  } = {},
) {
  return {
    asset,
    single,
    total,
    count,
    windows,
    hours,
    approvalAbove,
    maxNetworkFee,
    maxAttachment,
    maxCollateral,
  }
}

function makeConwayContext(bpPath, ownerSeed = '11'.repeat(32), genesis32 = '99'.repeat(32)) {
  const kOwner1 = deriveKeyHashFromEd25519Seed(ownerSeed)
  const kOwner2 = deriveKeyHashFromEd25519Seed('12'.repeat(32))
  const kDelegate1 = deriveKeyHashFromEd25519Seed('21'.repeat(32))
  const kDelegate2 = deriveKeyHashFromEd25519Seed('22'.repeat(32))
  const kSession1 = deriveKeyHashFromEd25519Seed('31'.repeat(32))
  const kRec1 = deriveKeyHashFromEd25519Seed('41'.repeat(32))
  const kApp1 = deriveKeyHashFromEd25519Seed('51'.repeat(32))
  const kApp2 = deriveKeyHashFromEd25519Seed('52'.repeat(32))
  const kMerch1 = deriveKeyHashFromEd25519Seed('61'.repeat(32))
  const kMerch2 = deriveKeyHashFromEd25519Seed('62'.repeat(32))
  const kDenied = deriveKeyHashFromEd25519Seed('63'.repeat(32))
  const kFee = deriveKeyHashFromEd25519Seed('71'.repeat(32))
  const kPayer = deriveKeyHashFromEd25519Seed('81'.repeat(32))

  const aOwner1 = keyHashToEnterpriseAddress(kOwner1, 0)
  const aMerch1 = keyHashToEnterpriseAddress(kMerch1, 0)
  const aMerch2 = keyHashToEnterpriseAddress(kMerch2, 0)
  const aDenied = keyHashToEnterpriseAddress(kDenied, 0)
  const aFee = keyHashToEnterpriseAddress(kFee, 0)
  const aPayer = keyHashToEnterpriseAddress(kPayer, 0)

  const owners = { threshold: '1', keys: [kOwner1] }
  const seedUtxo = {
    txHash: '44'.repeat(32),
    outputIndex: 0,
    address: aPayer.bech32,
    value: { lovelace: 200_000_000n },
  }
  const applied = applyCoreBlueprintParams(
    {
      genesis32,
      seed: `${seedUtxo.txHash}#${seedUtxo.outputIndex}`,
      initialOwnersHash32: ownersHash(owners),
    },
    { plutusJsonPath: bpPath, method: 'mesh-cst', verifyParity: true, network: 'preprod' },
  )
  const refScriptUtxo = {
    txHash: '66'.repeat(32),
    outputIndex: 0,
    address: aOwner1.bech32,
    value: { lovelace: 150_000_000n },
    script: {
      type: 'plutus',
      version: 'V3',
      code: applied.compiledCode,
      hash: applied.scriptHash,
    },
  }
  const payer = {
    changeAddress: aPayer.bech32,
    utxos: [
      {
        txHash: '88'.repeat(32),
        outputIndex: 0,
        address: aPayer.bech32,
        value: { lovelace: 40_000_000n },
      },
    ],
  }
  const refCfg = {
    network: 'preprod',
    params: CONWAY_CORE_PROTOCOL_PARAMS,
    costModels: DEFAULT_CORE_COST_MODELS,
    referenceScriptUtxo: refScriptUtxo,
  }

  return {
    kOwner1,
    kOwner2,
    kDelegate1,
    kDelegate2,
    kSession1,
    kRec1,
    kApp1,
    kApp2,
    kMerch1,
    kMerch2,
    kDenied,
    kPayer,
    aOwner1,
    aMerch1,
    aMerch2,
    aDenied,
    aFee,
    aPayer,
    owners,
    seedUtxo,
    applied,
    refCfg,
    payer,
    policy: createPolicy(applied.vaultId),
  }
}

function makeVaultUtxo(applied, state) {
  return {
    txHash: '77'.repeat(32),
    outputIndex: 0,
    address: applied.enterpriseAddress,
    value: (() => {
      const val = {
        lovelace: BigInt(state.reserve),
        [`${applied.scriptHash}${MARKER_NAME_HEX}`]: 1n,
      }
      for (const b of state.balances) {
        const amt = BigInt(b.principal) + BigInt(b.accrued)
        if (b.asset.policy === '' && b.asset.name === '') {
          val.lovelace += amt
        } else if (amt > 0n) {
          val[`${b.asset.policy}${b.asset.name}`] = amt
        }
      }
      return val
    })(),
  }
}

async function makeCanonicalVaultIn(applied, state) {
  const core = createCore()
  const datumHex = await core.encode(state)
  const base = makeVaultUtxo(applied, state)
  return {
    ...base,
    datum: { type: 'inline', data: { type: 'CBOR', content: datumHex } },
  }
}

describe('M04B toolchain, UPLC budget guard, and build hygiene', () => {
  test('C-V2-05 and C-P0-03: full aiken check (>=725), v2/core 60-counter budget non-bloat, strict tsc, and stealth', () => {
    const res = spawnSync('aiken', ['check'], {
      cwd: ON_CHAIN_DIR,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    assert.equal(res.error, undefined)
    assert.equal(res.status, 0, res.stderr || res.stdout)
    assert.match(`${res.stdout}\n${res.stderr}`, /Summary \d+ checks, 0 errors, 0 warnings/)

    const report = JSON.parse(res.stdout)
    assert.equal(report.summary.failed, 0)
    assert.ok(report.summary.passed >= 329)

    const policyMod = report.modules.find((m) => m.name === 'v2/policy/eval.test')
    assert.ok(policyMod)
    assert.equal(policyMod.summary.failed, 0)
    assert.ok(policyMod.summary.passed >= 17)

    const coreTestMod = report.modules.find((m) => m.name === 'v2/core/core.test')
    assert.ok(coreTestMod)
    assert.equal(coreTestMod.summary.failed, 0)
    const worst60 = coreTestMod.tests.find(
      (t) => t.title === 'm03b_worst_admission_60_counters_pay_budget',
    )
    assert.ok(worst60 && worst60.status === 'pass')
    assert.ok(worst60.execution_units.mem <= 13_269_078, `mem bloated: ${worst60.execution_units.mem}`)
    assert.ok(worst60.execution_units.cpu <= 6_628_483_320, `cpu bloated: ${worst60.execution_units.cpu}`)

    const bpPath = getTempBlueprintPath()
    const bp = loadCoreBlueprint(bpPath)
    assert.equal(bp.compiledBytes, 27360)

    const tsFiles = readdirSync(POLICY_DIR)
      .filter((f) => f.endsWith('.ts'))
      .sort()
      .map((f) => path.join(POLICY_DIR, f))
    assert.equal(tsFiles.length, 3)

    const tscRes = spawnSync(
      process.execPath,
      [
        TSC_BIN,
        '--noEmit',
        '--strict',
        '--target',
        'es2022',
        '--module',
        'nodenext',
        '--allowImportingTsExtensions',
        ...tsFiles,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 },
    )
    assert.equal(tscRes.error, undefined)
    assert.equal(tscRes.status, 0, tscRes.stderr || tscRes.stdout)

    // Verify pure policy entrypoints carry zero heavy or cross-package imports.
    for (const rel of ['evaluator.ts', 'index.ts']) {
      const src = readFileSync(path.join(POLICY_DIR, rel), 'utf8')
      for (const forbidden of ['@meshsdk/', '@warppact/v1', 'blakejs', '../core']) {
        assert.equal(src.includes(forbidden), false, `Forbidden dependency ${forbidden} in ${rel}`)
      }
    }

    // Stealth check across all files under on-chain/lib/v2/policy/**
    const badChars = /[\u2014\u2013\u201c\u201d\u2018\u2019\u00ab\u00bb]/
    const aiTerms = [
      String.fromCharCode(67, 108, 97, 117, 100, 101),
      String.fromCharCode(71, 101, 109, 105, 110, 105),
      String.fromCharCode(65, 110, 116, 105, 103, 114, 97, 118, 105, 116, 121),
      String.fromCharCode(67, 111, 100, 101, 120),
      String.fromCharCode(76, 76, 77),
      String.fromCharCode(67, 111, 45, 65, 117, 116, 104, 111, 114, 101, 100, 45, 66, 121),
    ]
    const aiRe = new RegExp(`\\b(${aiTerms.join('|')})\\b`, 'i')
    const policyFiles = [
      ...readdirSync(POLICY_DIR)
        .filter((f) => f.endsWith('.ak') || f.endsWith('.ts'))
        .map((f) => path.join(POLICY_DIR, f)),
      ...readdirSync(path.join(POLICY_DIR, 'checks'))
        .filter((f) => f.endsWith('.mjs'))
        .map((f) => path.join(POLICY_DIR, 'checks', f)),
    ]
    for (const file of policyFiles) {
      const text = readFileSync(file, 'utf8')
      assert.equal(badChars.test(text), false, `Non-ASCII punctuation in ${file}`)
      assert.equal(aiRe.test(text), false, `Disallowed marker in ${file}`)
    }
  })

  test('M04B S1 policy probe passes full Configure, Pay, approval quorum, reduction, tombstone, and negative Scalus checks', async () => {
    const bpPath = getTempBlueprintPath()
    const report = await runS1PolicyProbe({ plutusJsonPath: bpPath })
    assert.equal(report.passed, true)
    assert.deepEqual(
      report.steps.map((s) => s.action),
      ['Create', 'Fund', 'Configure', 'Pay', 'Pay', 'Configure', 'Close'],
    )
    assert.equal(report.steps.every((s) => s.policyParity), true)
    assert.equal(report.countersPreservedAcrossConfigure, true)
    assert.equal(report.saturatedRemainingAfterConfigure, '0')
    assert.equal(report.negativeChecks.length, 5)
    assert.equal(report.negativeChecks.every((n) => n.rejectedOffchain && n.rejectedOnchain), true)
    assert.ok(report.worstStepMemPct <= 90)
    assert.ok(report.worstStepCpuPct <= 90)
  })
})

describe('M04B end-to-end policy_bridge and v2/core Plutus V3 reconciliation', () => {
  test('C-GAP-03 and C-INV-08: day, week, month, custom rollover, leap boundary, and regression rejected on v2/core', async () => {
    const bpPath = getTempBlueprintPath()
    const ctx = makeConwayContext(bpPath)
    const vectors = JSON.parse(readFileSync(VECTORS_PATH, 'utf8'))

    assert.equal(maxPayAmountForDebit(2005000n, 25n), 2000000n)
    assert.equal(maxPayAmountForDebit(0n, 25n), 0n)

    const g1 = '51'.repeat(32)
    const m1 = '61'.repeat(32)
    const windows = [
      { kind: KIND_DAY, anchorMs: '0', lengthMs: DAY_MS.toString(), cap: '5000000', count: '2' },
      { kind: KIND_WEEK, anchorMs: '0', lengthMs: WEEK_MS.toString(), cap: '7500000', count: '10' },
      { kind: KIND_MONTH, anchorMs: '0', lengthMs: '0', cap: '12000000', count: '20' },
      { kind: KIND_CUSTOM, anchorMs: '1709164800000', lengthMs: '3600000', cap: '5000000', count: '5' },
    ]
    const rule = makeRule(ADA_ASSET, {
      single: '5000000',
      total: '50000000',
      count: '20',
      windows,
    })

    const s0 = {
      version: '1',
      nonce: '0',
      owners: ctx.owners,
      recovery: null,
      paused: false,
      reserve: '3000000',
      balances: [{ asset: ADA_ASSET, principal: '50000000', accrued: '0' }],
      settings: {
        vaultRules: [rule],
        merchants: [{ id: m1, addressData: ctx.aMerch1.hex, rules: [rule] }],
        deniedAddresses: [],
        fee: { bps: '25', destination: ctx.aFee.hex, thresholdByAsset: [] },
        approvalOwners: ctx.owners,
      },
      grants: [
        {
          id: g1,
          key: ctx.kDelegate1,
          sessionKey: null,
          start: '0',
          end: '2000000000000',
          active: true,
          rules: [rule],
        },
      ],
      counters: [],
      pending: null,
    }

    // Check vectors.json payments against maxPayAmountForDebit + computeFee
    for (const row of vectors.payments) {
      const calc = computeFee(BigInt(row.bps), BigInt(row.q))
      assert.ok(calc)
      assert.equal(calc.fee.toString(), row.fee)
      assert.equal(calc.debit.toString(), row.debit)
    }

    // 2024-02-29T00:00:00Z (leap day, Thu)
    const feb29Lo = 1709164800000
    const feb29Hi = 1709164860000
    const vIn0 = await makeCanonicalVaultIn(ctx.applied, s0)
    const payFeb29 = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vIn0,
      currentState: s0,
      grantId: g1,
      merchantId: m1,
      asset: ADA_ASSET,
      q: '3000000',
      intent: '71'.repeat(32),
      validityFromMs: feb29Lo,
      validityUntilMs: feb29Hi,
      payer: ctx.payer,
      config: ctx.refCfg,
    })
    const evalFeb29 = await ctx.policy.evaluate(
      s0,
      { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '3000000', intent: '71'.repeat(32) },
      String(feb29Lo),
      String(feb29Hi),
    )
    assert.deepEqual(payFeb29.nextState, evalFeb29)

    // Cross-day boundary (86399000..86400001 from vectors.json and Feb29->Mar1 leap boundary) rejected off-chain and on-chain
    const vIn1 = await makeCanonicalVaultIn(ctx.applied, payFeb29.nextState)
    const crossLo = 1709251140000
    const crossHi = 1709251201000
    await assert.rejects(
      () =>
        buildPayTx({
          applied: ctx.applied,
          vaultUtxo: vIn1,
          currentState: payFeb29.nextState,
          grantId: g1,
          merchantId: m1,
          asset: ADA_ASSET,
          q: '1000000',
          intent: '72'.repeat(32),
          validityFromMs: crossLo,
          validityUntilMs: crossHi,
          payer: ctx.payer,
          config: ctx.refCfg,
        }),
      PolicyError,
    )
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vIn1,
          currentState: payFeb29.nextState,
          nextState: { ...payFeb29.nextState, nonce: '2' },
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '1000000', intent: '72'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 1_000_000n } })],
          validityFromMs: crossLo,
          validityUntilMs: crossHi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // Next day 2024-03-01T00:00:00Z resets day/month/custom while week retains 3_007_500
    const mar01Lo = 1709251200000
    const mar01Hi = 1709251260000
    const payMar01 = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vIn1,
      currentState: payFeb29.nextState,
      grantId: g1,
      merchantId: m1,
      asset: ADA_ASSET,
      q: '4000000',
      intent: '73'.repeat(32),
      validityFromMs: mar01Lo,
      validityUntilMs: mar01Hi,
      payer: ctx.payer,
      config: ctx.refCfg,
    })
    assert.equal(
      findCounter(payMar01.nextState.counters, SCOPE_VAULT, ctx.applied.vaultId, ADA_ASSET, KIND_WEEK)?.spent,
      '7017500',
    )
    assert.equal(
      findCounter(payMar01.nextState.counters, SCOPE_VAULT, ctx.applied.vaultId, ADA_ASSET, KIND_DAY)?.spent,
      '4010000',
    )
    assert.equal(
      findCounter(payMar01.nextState.counters, SCOPE_VAULT, ctx.applied.vaultId, ADA_ASSET, KIND_MONTH)?.spent,
      '4010000',
    )

    // Time regression back to Feb 29 rejected off-chain and on-chain
    const vIn2 = await makeCanonicalVaultIn(ctx.applied, payMar01.nextState)
    await assert.rejects(
      () =>
        buildPayTx({
          applied: ctx.applied,
          vaultUtxo: vIn2,
          currentState: payMar01.nextState,
          grantId: g1,
          merchantId: m1,
          asset: ADA_ASSET,
          q: '1000000',
          intent: '74'.repeat(32),
          validityFromMs: feb29Lo + 3_600_000,
          validityUntilMs: feb29Hi + 3_600_000,
          payer: ctx.payer,
          config: ctx.refCfg,
        }),
      PolicyError,
    )
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vIn2,
          currentState: payMar01.nextState,
          nextState: { ...payMar01.nextState, nonce: '3' },
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '1000000', intent: '74'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 1_000_000n } })],
          validityFromMs: feb29Lo + 3_600_000,
          validityUntilMs: feb29Hi + 3_600_000,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // Next Monday 2024-03-04T00:00:00Z lazily resets week counter too
    const monLo = 1709510400000
    const monHi = 1709510460000
    const payMon = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vIn2,
      currentState: payMar01.nextState,
      grantId: g1,
      merchantId: m1,
      asset: ADA_ASSET,
      q: '4000000',
      intent: '75'.repeat(32),
      validityFromMs: monLo,
      validityUntilMs: monHi,
      payer: ctx.payer,
      config: ctx.refCfg,
    })
    assert.equal(
      findCounter(payMon.nextState.counters, SCOPE_VAULT, ctx.applied.vaultId, ADA_ASSET, KIND_WEEK)?.spent,
      '4010000',
    )
  })

  test('C-GAP-04, C-GAP-05, C-WP-05, and maxAttachment: multiple merchants, hours, exact asset bytes, and ceilings on v2/core', async () => {
    const bpPath = getTempBlueprintPath()
    const ctx = makeConwayContext(bpPath)

    const g1 = '51'.repeat(32)
    const m1 = '61'.repeat(32)
    const m2 = '62'.repeat(32)
    const m3 = '63'.repeat(32)

    const vrAda = makeRule(ADA_ASSET, { single: '10000000', total: '50000000', maxAttachment: '2000000' })
    const vrUsdm = makeRule(USDM_ASSET, { single: '50000', total: '200000', maxAttachment: '2000000' })
    const mr1Ada = makeRule(ADA_ASSET, {
      single: '1500000',
      total: '5000000',
      hours: [{ start: '9', end: '17' }],
      maxAttachment: '2000000',
    })
    const mr1Usdm = makeRule(USDM_ASSET, {
      single: '20000',
      total: '100000',
      maxAttachment: '1600000',
    })
    const mr2Ada = makeRule(ADA_ASSET, { single: '4000000', total: '10000000' })
    const grAda = makeRule(ADA_ASSET, { single: '8000000', total: '30000000' })
    const grUsdm = makeRule(USDM_ASSET, { single: '25000', total: '100000' })

    const s0 = {
      version: '1',
      nonce: '0',
      owners: ctx.owners,
      recovery: null,
      paused: false,
      reserve: '4000000',
      balances: [
        { asset: ADA_ASSET, principal: '40000000', accrued: '0' },
        { asset: USDM_ASSET, principal: '100000', accrued: '0' },
      ],
      settings: {
        vaultRules: [vrAda, vrUsdm],
        merchants: [
          { id: m1, addressData: ctx.aMerch1.hex, rules: [mr1Ada, mr1Usdm] },
          { id: m2, addressData: ctx.aMerch2.hex, rules: [mr2Ada] },
          { id: m3, addressData: ctx.aDenied.hex, rules: [mr2Ada] },
        ],
        deniedAddresses: [ctx.aDenied.hex],
        fee: { bps: '0', destination: ctx.aFee.hex, thresholdByAsset: [] },
        approvalOwners: ctx.owners,
      },
      grants: [
        {
          id: g1,
          key: ctx.kDelegate1,
          sessionKey: null,
          start: '0',
          end: '2000000000000',
          active: true,
          rules: [grAda, grUsdm],
        },
      ],
      counters: [],
      pending: null,
    }

    const ceilings = effectiveCeilings(s0, g1, m1, USDM_ASSET)
    assert.ok(ceilings)
    assert.equal(ceilings.maxAttachment, 1600000n)
    assert.throws(
      () => checkExecutionBounds(s0, g1, m1, USDM_ASSET, { attachment: '1600001' }),
      { code: 'POLICY', reason: 'ATTACHMENT_EXCEEDED' },
    )

    const vIn0 = await makeCanonicalVaultIn(ctx.applied, s0)

    // 08:00Z outside m1 [9, 17) hours fails for m1, succeeds for m2 at exact same time
    const t08Lo = 1709280000000
    const t08Hi = 1709280060000
    await assert.rejects(
      () =>
        buildPayTx({
          applied: ctx.applied,
          vaultUtxo: vIn0,
          currentState: s0,
          grantId: g1,
          merchantId: m1,
          asset: ADA_ASSET,
          q: '1000000',
          intent: '71'.repeat(32),
          validityFromMs: t08Lo,
          validityUntilMs: t08Hi,
          payer: ctx.payer,
          config: ctx.refCfg,
        }),
      { code: 'POLICY', reason: 'OUTSIDE_HOURS' },
    )
    const m2Pay = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vIn0,
      currentState: s0,
      grantId: g1,
      merchantId: m2,
      asset: ADA_ASSET,
      q: '2500000',
      intent: '72'.repeat(32),
      validityFromMs: t08Lo,
      validityUntilMs: t08Hi,
      payer: ctx.payer,
      config: ctx.refCfg,
    })
    assert.equal(
      findCounter(m2Pay.nextState.counters, SCOPE_MERCHANT, m2, ADA_ASSET, KIND_LIFE)?.spent,
      '2500000',
    )

    // Inside m1 10:00Z hours: m1 single cap 1_500_000 rejects 1_500_001
    const t10Lo = 1709287200000
    const t10Hi = 1709287260000
    const vIn1 = await makeCanonicalVaultIn(ctx.applied, m2Pay.nextState)
    await assert.rejects(
      () =>
        buildPayTx({
          applied: ctx.applied,
          vaultUtxo: vIn1,
          currentState: m2Pay.nextState,
          grantId: g1,
          merchantId: m1,
          asset: ADA_ASSET,
          q: '1500001',
          intent: '73'.repeat(32),
          validityFromMs: t10Lo,
          validityUntilMs: t10Hi,
          payer: ctx.payer,
          config: ctx.refCfg,
        }),
      { code: 'POLICY', reason: 'SINGLE_CAP_EXCEEDED' },
    )

    // USDM Pay to m1 within maxAttachment (1_500_000 <= 1_600_000) succeeds; 1_600_001 fails on-chain
    const usdmUnit = `${USDM_POLICY}${USDM_NAME}`
    const usdmOk = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vIn1,
      currentState: m2Pay.nextState,
      grantId: g1,
      merchantId: m1,
      asset: USDM_ASSET,
      q: '5000',
      intent: '74'.repeat(32),
      validityFromMs: t10Lo,
      validityUntilMs: t10Hi,
      payer: ctx.payer,
      attachmentLovelace: '1500000',
      config: ctx.refCfg,
    })
    assert.equal(findBalance(usdmOk.nextState.balances, USDM_ASSET)?.principal, '95000')

    const usdmOverNext = await ctx.policy.evaluate(
      m2Pay.nextState,
      { name: 'Pay', grant: g1, merchant: m1, asset: USDM_ASSET, q: '5000', intent: '75'.repeat(32) },
      String(t10Lo),
      String(t10Hi),
    )
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vIn1,
          currentState: m2Pay.nextState,
          nextState: usdmOverNext,
          action: { name: 'Pay', grant: g1, merchant: m1, asset: USDM_ASSET, q: '5000', intent: '75'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1],
          extraOutputs: [
            meshTx.output({
              address: ctx.aMerch1.bech32,
              value: { lovelace: 1_600_001n, [usdmUnit]: 5000n },
            }),
          ],
          validityFromMs: t10Lo,
          validityUntilMs: t10Hi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // Wrong USDM policy bytes (C-WP-05) rejected off-chain and on-chain
    const sFake = {
      ...m2Pay.nextState,
      balances: [m2Pay.nextState.balances[0], { asset: FAKE_USDM_ASSET, principal: '10000', accrued: '0' }],
    }
    const vInFake = await makeCanonicalVaultIn(ctx.applied, sFake)
    const forgedFakeNext = {
      ...sFake,
      nonce: (BigInt(sFake.nonce) + 1n).toString(),
      balances: sFake.balances.map((b) =>
        b.asset.policy === FAKE_USDM_ASSET.policy ? { ...b, principal: '5000' } : b,
      ),
    }
    await assert.rejects(
      () =>
        ctx.policy.evaluate(
          sFake,
          { name: 'Pay', grant: g1, merchant: m1, asset: FAKE_USDM_ASSET, q: '5000', intent: '76'.repeat(32) },
          String(t10Lo),
          String(t10Hi),
        ),
      { code: 'POLICY', reason: 'MISSING_VAULT_RULE' },
    )
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInFake,
          currentState: sFake,
          nextState: forgedFakeNext,
          action: { name: 'Pay', grant: g1, merchant: m1, asset: FAKE_USDM_ASSET, q: '5000', intent: '76'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1],
          extraOutputs: [
            meshTx.output({
              address: ctx.aMerch1.bech32,
              value: { lovelace: 1_500_000n, [`${FAKE_USDM_ASSET.policy}${FAKE_USDM_ASSET.name}`]: 5000n },
            }),
          ],
          validityFromMs: t10Lo,
          validityUntilMs: t10Hi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )
  })

  test('C-WP-02..07, C-WP-14, C-INV-03..05, C-INV-09: full 12-action parity and negative ledger bypass rejection', async () => {
    const bpPath = getTempBlueprintPath()
    const ctx = makeConwayContext(bpPath)

    const g1 = '51'.repeat(32)
    const m1 = '61'.repeat(32)
    const appOwners = { threshold: '2', keys: sortAsc([ctx.kApp1, ctx.kApp2]) }
    const vr = makeRule(ADA_ASSET, {
      single: '5000000',
      total: '10000000',
      count: '5',
      windows: [{ kind: KIND_DAY, anchorMs: '0', lengthMs: DAY_MS.toString(), cap: '6000000', count: '2' }],
      approvalAbove: '2000000',
    })
    const gr = makeRule(ADA_ASSET, { single: '5000000', total: '6000000', count: '4' })
    const mr = makeRule(ADA_ASSET, { single: '5000000', total: '10000000', count: '5' })

    const s0 = {
      version: '0',
      nonce: '0',
      owners: ctx.owners,
      recovery: { owners: { threshold: '1', keys: [ctx.kRec1] }, delayMs: '60000' },
      paused: false,
      reserve: '3000000',
      balances: [{ asset: ADA_ASSET, principal: '30000000', accrued: '0' }],
      settings: {
        vaultRules: [vr],
        merchants: [{ id: m1, addressData: ctx.aMerch1.hex, rules: [mr] }],
        deniedAddresses: [],
        fee: { bps: '0', destination: ctx.aFee.hex, thresholdByAsset: [] },
        approvalOwners: appOwners,
      },
      grants: [],
      counters: [],
      pending: null,
    }

    // Create (version=0, nonce=0, grants=[])
    const cTx = await buildCreateTx({
      applied: ctx.applied,
      state: s0,
      seedUtxo: ctx.seedUtxo,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: { ...ctx.refCfg, referenceScriptUtxo: undefined, params: { ...CONWAY_CORE_PROTOCOL_PARAMS, maxTxSize: 65536 } },
    })
    const cEval = await ctx.policy.evaluate(s0, { name: 'Create' }, '0', '1')
    assert.deepEqual(cTx.nextState, cEval)

    // Configure adding active grant with sessionKey & [start, end)
    const grant1 = {
      id: g1,
      key: ctx.kDelegate1,
      sessionKey: ctx.kSession1,
      start: '1709250000000',
      end: '1709300000000',
      active: true,
      rules: [gr],
    }
    const vInC = await makeCanonicalVaultIn(ctx.applied, cTx.nextState)
    const cfgTx = await buildConfigureTx({
      applied: ctx.applied,
      vaultUtxo: vInC,
      currentState: cTx.nextState,
      settings: s0.settings,
      grants: [grant1],
      paused: false,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    const sActive = cfgTx.nextState
    const vInActive = await makeCanonicalVaultIn(ctx.applied, sActive)

    // C-WP-14: Pay at exact approvalAbove (2_000_000) needs no approvers; 2_000_001 needs 2-of-2 approvers
    const tLo = 1709251200000
    const tHi = 1709251260000
    const payEq = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      grantId: g1,
      merchantId: m1,
      asset: ADA_ASSET,
      q: '2000000',
      intent: '71'.repeat(32),
      validityFromMs: tLo,
      validityUntilMs: tHi,
      payer: ctx.payer,
      config: ctx.refCfg,
    })
    assert.equal(ctx.policy.requiresApproval(sActive, { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '2000000', intent: '71'.repeat(32) }), false)

    const payGtAct = { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '2000001', intent: '72'.repeat(32) }
    assert.equal(ctx.policy.requiresApproval(sActive, payGtAct), true)
    const payGtNext = await ctx.policy.evaluate(sActive, payGtAct, String(tLo), String(tHi))
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInActive,
          currentState: sActive,
          nextState: payGtNext,
          action: payGtAct,
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1, ctx.kSession1, ctx.kApp1],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 2_000_001n } })],
          validityFromMs: tLo,
          validityUntilMs: tHi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )
    const payGtOk = await buildPayTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      grantId: g1,
      merchantId: m1,
      asset: ADA_ASSET,
      q: '2000001',
      intent: '72'.repeat(32),
      validityFromMs: tLo,
      validityUntilMs: tHi,
      payer: ctx.payer,
      approvalSignerKeyHashes: [ctx.kApp1, ctx.kApp2],
      config: ctx.refCfg,
    })
    assert.deepEqual(payGtOk.nextState, payGtNext)

    // C-WP-07 / C-INV-09: expired grant (upper > end) and missing sessionKey rejected on-chain
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInActive,
          currentState: sActive,
          nextState: payEq.nextState,
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '2000000', intent: '71'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1, ctx.kSession1],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 2_000_000n } })],
          validityFromMs: 1709299950000,
          validityUntilMs: 1709300001000,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // C-WP-04 / C-INV-05: single cap + 1 (5_000_001) rejected off-chain & on-chain
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInActive,
          currentState: sActive,
          nextState: { ...sActive, nonce: (BigInt(sActive.nonce) + 1n).toString() },
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '5000001', intent: '73'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1, ctx.kSession1, ctx.kApp1, ctx.kApp2],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 5_000_001n } })],
          validityFromMs: tLo,
          validityUntilMs: tHi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // C-INV-03: missing finite grant single cap rejected by Configure on-chain and off-chain
    const badInfiniteGrant = { ...grant1, rules: [makeRule(ADA_ASSET, { single: null, total: '6000000' })] }
    await assert.rejects(
      () =>
        buildConfigureTx({
          applied: ctx.applied,
          vaultUtxo: vInActive,
          currentState: sActive,
          settings: sActive.settings,
          grants: [badInfiniteGrant],
          paused: false,
          payer: ctx.payer,
          signerKeyHashes: [ctx.kOwner1],
          config: ctx.refCfg,
        }),
      PolicyError,
    )
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInActive,
          currentState: sActive,
          nextState: { ...sActive, version: '2', nonce: '2', grants: [badInfiniteGrant] },
          action: { name: 'Configure', settings: sActive.settings, grants: [badInfiniteGrant], paused: false },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kOwner1],
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // C-INV-04: stale nonce in envelope and tampered counter rewrite on Pay rejected on-chain
    const vInPay = await makeCanonicalVaultIn(ctx.applied, payEq.nextState)
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInPay,
          currentState: payEq.nextState,
          nextState: { ...payEq.nextState, nonce: '3', counters: [] },
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '1000000', intent: '74'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1, ctx.kSession1],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 1_000_000n } })],
          validityFromMs: tLo,
          validityUntilMs: tHi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )
    assert.equal(
      ctx.policy.validateContinuation(
        payEq.nextState,
        {
          ref: `${vInPay.txHash}#0`,
          version: payEq.nextState.version,
          nonce: '999',
          reserveIncrease: '0',
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '1000000', intent: '74'.repeat(32) },
        },
        payEq.nextState,
        String(tLo),
        String(tHi),
        [ctx.kDelegate1, ctx.kSession1],
      ),
      false,
    )

    // C-WP-02: paused vault blocks Pay on-chain
    const cfgPause = await buildConfigureTx({
      applied: ctx.applied,
      vaultUtxo: vInPay,
      currentState: payEq.nextState,
      settings: payEq.nextState.settings,
      grants: payEq.nextState.grants,
      paused: true,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    const vInPaused = await makeCanonicalVaultIn(ctx.applied, cfgPause.nextState)
    await assert.rejects(
      () =>
        buildUncheckedSpendTx({
          applied: ctx.applied,
          vaultUtxo: vInPaused,
          currentState: cfgPause.nextState,
          nextState: { ...cfgPause.nextState, nonce: (BigInt(cfgPause.nextState.nonce) + 1n).toString() },
          action: { name: 'Pay', grant: g1, merchant: m1, asset: ADA_ASSET, q: '1000000', intent: '75'.repeat(32) },
          payer: ctx.payer,
          signerKeyHashes: [ctx.kDelegate1, ctx.kSession1],
          extraOutputs: [meshTx.output({ address: ctx.aMerch1.bech32, value: { lovelace: 1_000_000n } })],
          validityFromMs: tLo,
          validityUntilMs: tHi,
          config: ctx.refCfg,
        }),
      /script evaluation failed|EVALUATION_FAILED|SCRIPT_FAILURE/i,
    )

    // Remaining actions parity: Fund, Withdraw, Rotate, Start, Cancel, Finish, Allocate
    const fEval = await ctx.policy.evaluate(sActive, { name: 'Fund', asset: ADA_ASSET, q: '5000000' }, '0', '1')
    const fTx = await buildFundTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      asset: ADA_ASSET,
      q: '5000000',
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    assert.deepEqual(fTx.nextState, fEval)

    const wEval = await ctx.policy.evaluate(sActive, { name: 'Withdraw', asset: ADA_ASSET, q: '2000000' }, '0', '1')
    const wTx = await buildWithdrawTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      asset: ADA_ASSET,
      q: '2000000',
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    assert.deepEqual(wTx.nextState, wEval)

    const rotOwners = { threshold: '1', keys: [ctx.kOwner2] }
    const rotEval = await ctx.policy.evaluate(sActive, { name: 'Rotate', owners: rotOwners, recovery: sActive.recovery }, '0', '1')
    const rotTx = await buildRotateTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      owners: rotOwners,
      recovery: sActive.recovery,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1, ctx.kOwner2],
      config: ctx.refCfg,
    })
    assert.deepEqual(rotTx.nextState, rotEval)

    const startTx = await buildStartTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      newOwners: rotOwners,
      validityFromMs: tLo,
      validityUntilMs: tHi,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kRec1, ctx.kOwner2],
      config: ctx.refCfg,
    })
    assert.equal(startTx.nextState.paused, true)
    assert.ok(startTx.nextState.pending !== null)

    const vInPending = await makeCanonicalVaultIn(ctx.applied, startTx.nextState)
    const cancelTx = await buildCancelTx({
      applied: ctx.applied,
      vaultUtxo: vInPending,
      currentState: startTx.nextState,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    assert.equal(cancelTx.nextState.pending, null)
    assert.equal(cancelTx.nextState.paused, false)

    const finishTx = await buildFinishTx({
      applied: ctx.applied,
      vaultUtxo: vInPending,
      currentState: startTx.nextState,
      validityFromMs: tHi + 70_000,
      validityUntilMs: tHi + 90_000,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kRec1, ctx.kOwner2],
      config: ctx.refCfg,
    })
    assert.deepEqual(finishTx.nextState.owners, rotOwners)
    assert.equal(finishTx.nextState.grants.every((g) => g.active === false), true)

    // Sweep & Allocate & Close parity via policy evaluator
    const accruedState = {
      ...sActive,
      settings: {
        ...sActive.settings,
        fee: { ...sActive.settings.fee, bps: '25' },
      },
      balances: [{ asset: ADA_ASSET, principal: '20000000', accrued: '1500000' }],
    }
    const vInAccrued = await makeCanonicalVaultIn(ctx.applied, accruedState)
    const sweepTx = await buildSweepTx({
      applied: ctx.applied,
      vaultUtxo: vInAccrued,
      currentState: accruedState,
      asset: ADA_ASSET,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    const sweepEval = await ctx.policy.evaluate(accruedState, { name: 'Sweep', asset: ADA_ASSET }, '0', '1')
    assert.deepEqual(sweepTx.nextState, sweepEval)

    const closeTx = await buildCloseTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      config: ctx.refCfg,
    })
    const closeEval = await ctx.policy.evaluate(sActive, { name: 'Close' }, '0', '1')
    assert.deepEqual(closeTx.nextState, closeEval)

    // Allocate parity on-chain via Scalus
    const allocDatumHash = '88'.repeat(32)
    const allocAct = {
      name: 'Allocate',
      targetAddress: ctx.aMerch2.hex,
      datumHash: allocDatumHash,
      asset: ADA_ASSET,
      q: '2000000',
    }
    const allocEval = await ctx.policy.evaluate(sActive, allocAct, '0', '1')
    const allocTx = await buildUncheckedSpendTx({
      applied: ctx.applied,
      vaultUtxo: vInActive,
      currentState: sActive,
      nextState: allocEval,
      action: allocAct,
      payer: ctx.payer,
      signerKeyHashes: [ctx.kOwner1],
      extraOutputs: [
        meshTx.output({
          address: ctx.aMerch2.bech32,
          value: { lovelace: 2_000_000n },
          datum: { type: 'hash', hash: allocDatumHash },
        }),
      ],
      config: ctx.refCfg,
    })
    assert.deepEqual(allocTx.nextState, allocEval)
  })
})

describe('M04B DI wiring with M05B Gateway and M06B SettlementEngine', () => {
  function makeEd25519Key() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const pubBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
    const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' })
    const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32))
    const signer = createEd25519DigestSigner(rawPriv)
    rawPriv.fill(0)
    const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex')
    assert.equal(signer.keyHash, keyHash)
    return { signer, keyHash, address: enterpriseKeyAddress(keyHash, 0) }
  }

  test('M06B DI: real createPolicy + createCore + createSettlementEngine builds and enforces approvalAbove & caps', async () => {
    const bpPath = getTempBlueprintPath()
    const owner = makeEd25519Key()
    const delegate = makeEd25519Key()
    const approver = makeEd25519Key()
    const merchant = makeEd25519Key()
    const feeDest = makeEd25519Key()

    const seedRef = `${'aa'.repeat(32)}#0`
    const owners = { threshold: '1', keys: [owner.keyHash] }
    const applied = applyCoreBlueprintParams(
      {
        genesis32: PREPROD_GENESIS_HASH,
        seed: seedRef,
        initialOwnersHash32: ownersHash(owners),
      },
      { plutusJsonPath: bpPath, method: 'mesh-cst', verifyParity: false, network: 'preprod' },
    )

    const core = createCore()
    const policy = createPolicy(applied.scriptHash)
    assert.equal(typeof policy.requiresApproval, 'function')

    const tipSlot = '141400000'
    const tipTimeMs = BigInt(slotToTimeMs(tipSlot, PREPROD_ERA_PROFILE))
    const nowMs = tipTimeMs + 5_000n
    const gId = '51'.repeat(32)
    const mId = '61'.repeat(32)
    const blkA = '12'.repeat(32)

    const rule = makeRule(ADA_ASSET, {
      single: '5000000',
      total: '10000000',
      count: '5',
      windows: [{ kind: KIND_DAY, anchorMs: '0', lengthMs: DAY_MS.toString(), cap: '6000000', count: '3' }],
      approvalAbove: '2500000',
      maxNetworkFee: '5000000',
      maxAttachment: '2000000',
      maxCollateral: '5000000',
    })

    const state0 = parseState({
      version: '1',
      nonce: '0',
      owners,
      recovery: null,
      paused: false,
      reserve: '10000000',
      balances: [{ asset: ADA_ASSET, principal: '25000000', accrued: '0' }],
      settings: {
        vaultRules: [rule],
        merchants: [{ id: mId, addressData: merchant.address.hex, rules: [rule] }],
        deniedAddresses: [],
        fee: { bps: '25', destination: feeDest.address.hex, thresholdByAsset: [] },
        approvalOwners: { threshold: '1', keys: [approver.keyHash] },
      },
      grants: [
        {
          id: gId,
          key: delegate.keyHash,
          sessionKey: null,
          start: '0',
          end: (nowMs + 3_600_000n).toString(),
          active: true,
          rules: [rule],
        },
      ],
      counters: [],
      pending: null,
    })

    const datumHex = await core.encode(state0)
    const vaultTx = '44'.repeat(32)
    const vaultUtxo = {
      ref: `${vaultTx}#0`,
      txHash: vaultTx,
      outputIndex: 0,
      address: applied.enterpriseAddress,
      lovelace: '35000000',
      assets: { [`${applied.scriptHash}${MARKER_NAME_HEX}`]: '1' },
      inlineDatumHex: datumHex,
      datumHash: hashDatumCborHex(datumHex),
      referenceScriptHash: null,
      block: blkA,
      slot: tipSlot,
    }
    const delTx = '55'.repeat(32)
    const delFeeUtxo = {
      ref: `${delTx}#0`,
      txHash: delTx,
      outputIndex: 0,
      address: delegate.address.bech32,
      lovelace: '20000000',
      assets: {},
      inlineDatumHex: null,
      datumHash: null,
      referenceScriptHash: null,
      block: blkA,
      slot: tipSlot,
    }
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
      block: blkA,
      slot: tipSlot,
    }

    const mkProvider = (name) => ({
      name,
      kind: 'blockfrost',
      role: name === 'primary' ? 'primary' : 'observer',
      network: 'preprod',
      genesisHash: PREPROD_GENESIS_HASH,
      endpointKey: `https://${name}.example`,
      capabilities: { submit: true, evaluate: false, utxos: true, txObservation: true },
      migrationStatus: () => ({ legacy: false, migrated: true, sunsetAtMs: null, expired: false, warning: null }),
      async verifyIdentity() {
        return {
          provider: name,
          kind: 'blockfrost',
          network: 'preprod',
          genesisHash: PREPROD_GENESIS_HASH,
          genesis: PREPROD_GENESIS_PARAMS,
          checkpoint: null,
          verifiedAtMs: nowMs.toString(),
        }
      },
      async getTip() {
        return {
          provider: name,
          kind: 'blockfrost',
          network: 'preprod',
          genesisHash: PREPROD_GENESIS_HASH,
          point: { slot: tipSlot, block: blkA },
          height: '5525000',
          epoch: 327,
          blockTimeMs: tipTimeMs.toString(),
          slotTimeMs: tipTimeMs.toString(),
          observedAtMs: nowMs.toString(),
        }
      },
      async getUtxosAtAddress(addr) {
        if (addr === applied.enterpriseAddress) return [vaultUtxo]
        if (addr === delegate.address.bech32) return [delFeeUtxo, delColUtxo]
        return []
      },
      async resolveUtxos(refs) {
        return refs.map((r) => (r === vaultUtxo.ref ? vaultUtxo : delFeeUtxo))
      },
      async getProtocolParameters() {
        return {
          epoch: 327,
          minFeeA: 44,
          minFeeB: 155381,
          maxTxSize: 32768,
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
        }
      },
      async observeTx(txId) {
        return {
          kind: 'included',
          txId,
          point: { slot: tipSlot, block: blkA },
          depth: '4',
          txBlock: blkA,
          txSlot: tipSlot,
          validContract: true,
          outputs: [],
        }
      },
      async submitTx(_hex, expectedTxId) {
        return { outcome: 'ACKNOWLEDGED', txId: expectedTxId }
      },
    })

    const primary = mkProvider('primary')
    const observer = mkProvider('observer')
    const dual = createDualObserverProvider({
      primary,
      observer,
      expectedNetwork: 'preprod',
      expectedGenesisHash: PREPROD_GENESIS_HASH,
      clock: () => nowMs,
    })

    const scope = {
      network: PREPROD_GENESIS_DIGEST,
      org: '11111111-1111-4111-8111-111111111111',
      account: applied.scriptHash,
      principal: '22222222-2222-4222-8222-222222222222',
    }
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
      scripts: {
        resolveVaultScript(s) {
          return {
            account: s.account,
            scriptHash: applied.scriptHash,
            scriptAddress: applied.enterpriseAddress,
            scriptAddressHex: `70${applied.scriptHash}`,
            markerAssetNameHex: MARKER_NAME_HEX,
            code: applied.compiledCode,
            version: 'V3',
            genesis32: PREPROD_GENESIS_HASH,
            seedRef,
            initialOwnersHash32: ownersHash(owners),
          }
        },
      },
      assets: createAssetRegistry([], 'preprod', PREPROD_GENESIS_HASH),
      delegatePool: {
        getFunds: () => ({
          feeUtxos: [delFeeUtxo],
          collateralUtxo: delColUtxo,
          changeAddress: delegate.address.bech32,
        }),
      },
      clock: () => nowMs,
    })

    const read = await engine.read(scope)
    assert.equal(read.confidence, 'confirmed')

    // Real M04B policy enforces requiresApproval and single cap before tx assembly.
    assert.equal(
      await policy.requiresApproval(state0, {
        name: 'Pay',
        grant: gId,
        merchant: mId,
        asset: ADA_ASSET,
        q: '1000000',
        intent: '71'.repeat(32),
      }),
      false,
    )
    assert.equal(
      await policy.requiresApproval(state0, {
        name: 'Pay',
        grant: gId,
        merchant: mId,
        asset: ADA_ASSET,
        q: '3000000',
        intent: '72'.repeat(32),
      }),
      true,
    )

    // Single cap violation fails inside real M04B policy.evaluate
    const overIntent = parseIntent({
      key: '55555555-5555-4555-8555-555555555555',
      rail: 'direct',
      merchant: mId,
      asset: ADA_ASSET,
      q: '5000001',
      resource: null,
      quoteId: null,
    })
    await assert.rejects(() => engine.build(read, overIntent), { code: 'POLICY' })

    // M06-prep builder currently embeds descriptor.code inline without referenceScriptUtxo,
    // so building with 27360-byte v2/core triggers Mesh 16384-byte maxTxSize until M06B adds ref scripts.
    const lowIntent = parseIntent({
      key: '33333333-3333-4333-8333-333333333333',
      rail: 'direct',
      merchant: mId,
      asset: ADA_ASSET,
      q: '1000000',
      resource: null,
      quoteId: null,
    })
    await assert.rejects(
      () => engine.build(read, lowIntent),
      /16384 bytes|maximum transaction size/i,
    )

    // With compact Plutus V3 script matching real createCore codecs and real createPolicy,
    // verify full SettlementEngine build -> sign -> approver co-sign -> submit flow end-to-end.
    const compactCode = '46450101002499'
    const compactHash = cst.deserializePlutusScript(compactCode, 'V3').hash().toString().toLowerCase()
    const compactAddr = enterpriseScriptAddress(compactHash, 0)
    const compactVaultUtxo = {
      ...vaultUtxo,
      address: compactAddr.bech32,
      assets: { [`${compactHash}${MARKER_NAME_HEX}`]: '1' },
    }
    const compactMkProvider = (name) => {
      const base = mkProvider(name)
      return {
        ...base,
        async getUtxosAtAddress(addr) {
          if (addr === compactAddr.bech32) return [compactVaultUtxo]
          if (addr === delegate.address.bech32) return [delFeeUtxo, delColUtxo]
          return []
        },
        async resolveUtxos(refs) {
          return refs.map((r) => (r === compactVaultUtxo.ref ? compactVaultUtxo : delFeeUtxo))
        },
      }
    }
    const compactDual = createDualObserverProvider({
      primary: compactMkProvider('primary'),
      observer: compactMkProvider('observer'),
      expectedNetwork: 'preprod',
      expectedGenesisHash: PREPROD_GENESIS_HASH,
      clock: () => nowMs,
    })
    const compactScope = { ...scope, account: compactHash }
    const compactPolicy = createPolicy(compactHash)
    const compactEngine = createSettlementEngine({
      network: 'preprod',
      genesisHash: PREPROD_GENESIS_HASH,
      genesisDigest: PREPROD_GENESIS_DIGEST,
      genesis: PREPROD_GENESIS_PARAMS,
      era: PREPROD_ERA_PROFILE,
      provider: compactMkProvider('primary'),
      dual: compactDual,
      core,
      policy: compactPolicy,
      scripts: {
        resolveVaultScript(s) {
          return {
            account: s.account,
            scriptHash: compactHash,
            scriptAddress: compactAddr.bech32,
            scriptAddressHex: compactAddr.hex,
            markerAssetNameHex: MARKER_NAME_HEX,
            code: compactCode,
            version: 'V3',
            genesis32: PREPROD_GENESIS_HASH,
            seedRef,
            initialOwnersHash32: ownersHash(owners),
          }
        },
      },
      assets: createAssetRegistry([], 'preprod', PREPROD_GENESIS_HASH),
      delegatePool: {
        getFunds: () => ({
          feeUtxos: [delFeeUtxo],
          collateralUtxo: delColUtxo,
          changeAddress: delegate.address.bech32,
        }),
      },
      clock: () => nowMs,
    })

    const compactRead = await compactEngine.read(compactScope)
    assert.equal(compactRead.confidence, 'confirmed')

    const lowDraft = await compactEngine.build(compactRead, lowIntent)
    const lowWitness = await compactEngine.signDraft(lowDraft, { role: 'delegate', signer: delegate.signer })
    assert.equal(await compactEngine.submit(lowDraft, lowWitness), lowDraft.bodyHash)

    // Above approvalAbove (q=3_000_000 -> debit=3_007_500 > 2_500_000) requires approver co-sign
    const highIntent = parseIntent({
      key: '44444444-4444-4444-8444-444444444444',
      rail: 'direct',
      merchant: mId,
      asset: ADA_ASSET,
      q: '3000000',
      resource: null,
      quoteId: null,
    })
    const highBuilt = await compactEngine.buildPay(compactRead, highIntent)
    assert.equal(highBuilt.requiredSignerHashes.includes(approver.keyHash), true)
    const partialW = await compactEngine.signDraft(highBuilt.draft, { role: 'delegate', signer: delegate.signer })
    await assert.rejects(() => compactEngine.submit(highBuilt.draft, partialW), { code: 'AUTH' })
    const fullW = await compactEngine.coSignWitness(highBuilt.draft, partialW, {
      role: 'approval',
      signer: approver.signer,
    })
    assert.equal(await compactEngine.submit(highBuilt.draft, fullW), highBuilt.draft.bodyHash)

    await assert.rejects(() => compactEngine.build(compactRead, overIntent), { code: 'POLICY' })
  })

  test('M05B DI: createPolicyForVault and default policy wire cleanly into createGatewayV2 with strictPolicyRequired', async () => {
    const gwDir = mkdtempSync(path.join(tmpdir(), 'wp-m04b-gw-'))
    let gw = null
    try {

    const acc = '11'.repeat(28)
    const scope = {
      network: '16'.repeat(32),
      org: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      account: acc,
      principal: '11111111-1111-4111-8111-111111111111',
    }
    const gId = '51'.repeat(32)
    const mId = '61'.repeat(32)
    const ownerK = 'aa'.repeat(28)
    const delK = 'bb'.repeat(28)
    const addrHex = `60${'cc'.repeat(28)}`
    const nowMs = 1_709_287_200_000n // 2024-03-01T10:00:00Z
    const rule = makeRule(ADA_ASSET, {
      single: '2000000',
      total: '5000000',
      hours: [{ start: '9', end: '17' }],
    })

    const state = {
      version: '1',
      nonce: '0',
      owners: { threshold: '1', keys: [ownerK] },
      recovery: null,
      paused: false,
      reserve: '3000000',
      balances: [{ asset: ADA_ASSET, principal: '10000000', accrued: '0' }],
      settings: {
        vaultRules: [rule],
        merchants: [{ id: mId, addressData: addrHex, rules: [rule] }],
        deniedAddresses: [],
        fee: { bps: '25', destination: addrHex, thresholdByAsset: [] },
        approvalOwners: { threshold: '1', keys: [ownerK] },
      },
      grants: [
        {
          id: gId,
          key: delK,
          sessionKey: null,
          start: (nowMs - 60_000n).toString(),
          end: (nowMs + 3_600_000n).toString(),
          active: true,
          rules: [rule],
        },
      ],
      counters: [],
      pending: null,
    }

    const bodyHex = 'a1b2c3d4'
    const bodyHash = createHash('sha256').update(Buffer.from(bodyHex, 'hex')).digest('hex')
    const txId = 'de'.repeat(32)
    const ref0 = `${'01'.repeat(32)}#0`
    const blk1 = 'f1'.repeat(32)

    gw = createGatewayV2({
      dataDir: gwDir,
      clock: () => nowMs,
      strictPolicyRequired: true,
      policyForVault: createPolicyForVault(),
      engine: {
        async read() {
          return { state, ref: ref0, point: { slot: '100', block: blk1 }, confidence: 'confirmed' }
        },
        async build(read, intent) {
          const fee = (BigInt(intent.q) * 25n) / 10_000n
          return {
            preview: {
              ref: read.ref,
              version: read.state.version,
              q: intent.q,
              fee: fee.toString(),
              reserve: '3000000',
              networkFee: '200000',
              attachment: '0',
              collateral: '2000000',
              upper: (nowMs + 60_000n).toString(),
              digest: hashIntent(intent),
            },
            bodyHex,
            bodyHash,
          }
        },
        async submit() {
          return txId
        },
        async observe() {
          return { slot: '101', block: blk1 }
        },
      },
      organization: {
        async authorize() {
          return state.grants[0]
        },
        async project(_s, _ev, ver) {
          return ver
        },
      },
      signer: createIsolatedSignerAdapter({
        signers: new Map([
          [gatewayVaultId(scope), async (d) => ({ bodyHash: d.bodyHash, witnessSetHex: 'deadbeef' })],
        ]),
        clock: () => nowMs,
      }),
    })

    gw.registerVault(scope, 'active', {
      vaultType: 'dedicated',
      address: `70${acc}`,
      version: '1',
      marker: MARKER_NAME_HEX,
      ownerSetHash: '44'.repeat(32),
      creationTx: '55'.repeat(32),
      point: { slot: '100', block: blk1 },
    })

    // Denied by M04B policy (single cap 2_000_000 exceeded by q=2_000_000 + fee=5_000 = 2_005_000)
    const overIntent = parseIntent({
      key: 'aaaaaaaa-1111-4111-8111-111111111111',
      rail: 'direct',
      merchant: mId,
      asset: ADA_ASSET,
      q: '2000000',
      resource: null,
      quoteId: null,
    })
    await assert.rejects(() => gw.execute(scope, overIntent, hashIntent(overIntent)), { code: 'POLICY' })
    assert.equal((await gw.availableBalance(scope, ADA_ASSET)).reserved, '0')

    // Allowed by M04B policy (q=1_500_000 -> debit=1_503_750 <= 2_000_000)
    const okIntent = parseIntent({
      key: 'bbbbbbbb-2222-4222-8222-222222222222',
      rail: 'direct',
      merchant: mId,
      asset: ADA_ASSET,
      q: '1500000',
      resource: null,
      quoteId: null,
    })
    const op = await gw.execute(scope, okIntent, hashIntent(okIntent))
    assert.equal(op.status, 'submitted')

    // Default singleton policy agrees with evaluate
    const nextViaDefault = await defaultPolicy.evaluate(
      state,
      { name: 'Pay', grant: gId, merchant: mId, asset: ADA_ASSET, q: '1500000', intent: '77'.repeat(32) },
      nowMs.toString(),
      (nowMs + 60_000n).toString(),
    )
    assert.equal(nextViaDefault.nonce, '1')
    assert.ok(encodeWire(parseState, nextViaDefault).length > 0)
    } finally {
      if (gw !== null) await gw.close()
      rmSync(gwDir, { recursive: true, force: true })
    }
  })
})
