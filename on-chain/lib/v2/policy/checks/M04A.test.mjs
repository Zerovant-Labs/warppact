import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  action as parseAction,
  decode,
  encode,
  state as parseState,
} from '../../../../../shared/v2/index.ts'
import {
  ADA_ASSET,
  DAY_MS,
  KIND_CUSTOM,
  KIND_DAY,
  KIND_LIFE,
  KIND_MONTH,
  KIND_WEEK,
  MAX_UINT,
  PolicyError,
  SCOPE_GRANT,
  SCOPE_MERCHANT,
  SCOPE_VAULT,
  WEEK_MS,
  availableFor,
  computeFee,
  createPolicy,
  evaluate,
  findBalance,
  findCounter,
  requiresApproval,
  validateContinuation,
  vaultIdFromPolicy,
  verifyAuthority,
  windowPeriodIndex,
} from '../evaluator.ts'

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))
const ON_CHAIN_DIR = path.join(REPO_ROOT, 'on-chain')
const VECTORS_PATH = path.join(REPO_ROOT, 'planning/v2/foundation/vectors.json')
const TSC_BIN = path.join(REPO_ROOT, 'node_modules/typescript/bin/tsc')
const EVALUATOR_REL = 'on-chain/lib/v2/policy/evaluator.ts'

const P_VAULT = 'aa'.repeat(28)
const V_ID = vaultIdFromPolicy(P_VAULT)
const USDM_ASSET = { policy: 'dd'.repeat(28), name: '5553444d' }
const FAKE_USDM_ASSET = { policy: 'ee'.repeat(28), name: '5553444d' }

const K_OWNER1 = '11'.repeat(27) + '01'
const K_OWNER2 = '11'.repeat(27) + '02'
const K_OWNER3 = '11'.repeat(27) + '03'
const K_DELEGATE1 = '22'.repeat(27) + '01'
const K_DELEGATE2 = '22'.repeat(27) + '02'
const K_SESSION1 = '33'.repeat(27) + '01'
const K_REC1 = '44'.repeat(27) + '01'
const K_APP1 = '55'.repeat(27) + '01'
const K_APP2 = '55'.repeat(27) + '02'

const G_ID1 = '66'.repeat(31) + '01'
const G_ID2 = '66'.repeat(31) + '02'
const M_ID1 = '77'.repeat(31) + '01'
const M_ID2 = '77'.repeat(31) + '02'
const M_ID3 = '77'.repeat(31) + '03'
const M_ADDR1 = '60' + '33'.repeat(27) + '01'
const M_ADDR2 = '60' + '33'.repeat(27) + '02'
const M_ADDR3 = '60' + '33'.repeat(27) + '03'
const FEE_DEST = '60' + '99'.repeat(28)
const DENIED_ADDR = '60' + '88'.repeat(28)
const INTENT1 = '99'.repeat(31) + '01'
const DATUM_HASH1 = '88'.repeat(31) + '01'
const DUMMY_REF = 'ab'.repeat(32) + '#0'

function makeRule(
  asset,
  {
    single = null,
    total = null,
    count = null,
    windows = [],
    hours = [],
    approvalAbove = null,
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
    maxNetworkFee: '2000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  }
}

function makeBaseState(overrides = {}) {
  const vr = makeRule(ADA_ASSET, {
    single: '10000000',
    total: '50000000',
    count: '20',
  })
  const gr = makeRule(ADA_ASSET, {
    single: '5000000',
    total: '25000000',
    count: '10',
  })
  const mr = makeRule(ADA_ASSET, {
    single: '5000000',
    total: '20000000',
    count: '10',
  })
  return {
    version: '1',
    nonce: '0',
    owners: { threshold: '1', keys: [K_OWNER1, K_OWNER2] },
    recovery: {
      owners: { threshold: '1', keys: [K_REC1] },
      delayMs: '604800000',
    },
    paused: false,
    reserve: '5000000',
    balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
    settings: {
      vaultRules: [vr],
      merchants: [
        { id: M_ID1, addressData: M_ADDR1, rules: [mr] },
        { id: M_ID2, addressData: M_ADDR2, rules: [mr] },
        { id: M_ID3, addressData: M_ADDR3, rules: [mr] },
      ],
      deniedAddresses: [DENIED_ADDR],
      fee: {
        bps: '25',
        destination: FEE_DEST,
        thresholdByAsset: [{ asset: ADA_ASSET, threshold: '10000' }],
      },
      approvalOwners: { threshold: '2', keys: [K_APP1, K_APP2] },
    },
    grants: [
      {
        id: G_ID1,
        key: K_DELEGATE1,
        sessionKey: null,
        start: '0',
        end: '2000000000000',
        active: true,
        rules: [gr],
      },
    ],
    counters: [],
    pending: null,
    ...overrides,
  }
}

function payAction(q, overrides = {}) {
  return {
    name: 'Pay',
    grant: G_ID1,
    merchant: M_ID1,
    asset: ADA_ASSET,
    q: String(q),
    intent: INTENT1,
    ...overrides,
  }
}

async function assertDeniedAndUnchanged(policy, state, action, lower, upper, expectedCode = 'POLICY') {
  const beforeWire = encode(parseState, state)
  await assert.rejects(
    () => policy.evaluate(state, action, String(lower), String(upper)),
    err => {
      assert(err instanceof PolicyError)
      assert.equal(err.code, expectedCode)
      assert.equal(err.retryable, false)
      return true
    },
  )
  assert.equal(encode(parseState, state), beforeWire)
}

describe('M04A toolchain and foundation parity', () => {
  test('aiken check passes all policy and repository tests with zero warnings', () => {
    const res = spawnSync('aiken', ['check'], {
      cwd: ON_CHAIN_DIR,
      encoding: 'utf8',
      timeout: 120000,
    })
    assert.equal(res.error, undefined)
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const combined = `${res.stdout}\n${res.stderr}`
    assert.match(combined, /Summary \d+ checks, 0 errors, 0 warnings/)
    const jsonMatch = res.stdout.match(/\{[\s\S]*\}/)
    assert(jsonMatch, 'Expected JSON summary from aiken check')
    const report = JSON.parse(jsonMatch[0])
    assert.equal(report.summary.failed, 0)
    assert(report.summary.passed > 0)
    const policyMod = report.modules.find(m => m.name === 'v2/policy/eval.test')
    assert(policyMod, 'Expected v2/policy/eval.test module')
    assert.equal(policyMod.summary.failed, 0)
    assert(policyMod.summary.passed >= 10)
  })

  test('tsc strict check passes on evaluator.ts', () => {
    const res = spawnSync(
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
        EVALUATOR_REL,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 },
    )
    assert.equal(res.error, undefined)
    assert.equal(res.status, 0, res.stderr || res.stdout)
  })

  test('vectors.json payments and day boundaries match TS evaluator', async () => {
    const vectors = JSON.parse(readFileSync(VECTORS_PATH, 'utf8'))
    const policy = createPolicy(P_VAULT)

    for (const row of vectors.payments) {
      const s = makeBaseState({
        balances: [{ asset: ADA_ASSET, principal: row.available, accrued: '0' }],
      })
      const feeCalc = computeFee(BigInt(row.bps), BigInt(row.q))
      assert(feeCalc !== null)
      assert.equal(feeCalc.fee.toString(), row.fee)
      assert.equal(feeCalc.debit.toString(), row.debit)

      if (row.expected === 'allow') {
        const next = await policy.evaluate(s, payAction(row.q), '1000', '2000')
        const bal = findBalance(next.balances, ADA_ASSET)
        assert(bal)
        assert.equal(
          bal.principal,
          (BigInt(row.available) - BigInt(row.debit)).toString(),
        )
        assert.equal(bal.accrued, row.fee)
      } else {
        await assertDeniedAndUnchanged(policy, s, payAction(row.q), '1000', '2000')
      }
    }

    const dayWin = {
      kind: KIND_DAY,
      anchorMs: '0',
      lengthMs: DAY_MS.toString(),
      cap: '1000000',
      count: null,
    }
    for (const row of vectors.day) {
      const idx = windowPeriodIndex(dayWin, BigInt(row.lower), BigInt(row.upper))
      assert.equal(idx !== null, row.expected === 'allow')
    }
    assert.equal(vectors.abi.length, 12)
  })
})

describe('M04A requirement coverage C-GAP, C-V2, C-P0, C-WP, C-INV', () => {
  test('C-GAP-03 and C-INV-08: day, week, month, custom resets, leap boundaries, and regression rejection', async () => {
    const policy = createPolicy(P_VAULT)
    const windows = [
      { kind: KIND_DAY, anchorMs: '0', lengthMs: DAY_MS.toString(), cap: '5000000', count: '1' },
      { kind: KIND_WEEK, anchorMs: '0', lengthMs: WEEK_MS.toString(), cap: '8000000', count: null },
      { kind: KIND_MONTH, anchorMs: '0', lengthMs: '0', cap: '12000000', count: null },
      { kind: KIND_CUSTOM, anchorMs: '1709164800000', lengthMs: '3600000', cap: '5000000', count: null },
    ]
    const base = makeBaseState()
    const s0 = makeBaseState({
      settings: {
        ...base.settings,
        vaultRules: [
          makeRule(ADA_ASSET, { single: '10000000', total: '50000000', windows }),
        ],
      },
    })

    // 2024-02-29T00:00:00Z (Thu in leap month Feb 2024)
    const t0Lo = 1709164800000n
    const t0Hi = 1709164860000n
    const s1 = await policy.evaluate(s0, payAction(3000000), t0Lo.toString(), t0Hi.toString())
    assert.equal(s1.nonce, '1')

    // Same day blocked by day count == 1
    await assertDeniedAndUnchanged(policy, s1, payAction(1000), t0Lo + 60000n, t0Hi + 60000n)

    // Cross custom hour boundary (1709168399000..1709168401000) rejected (INV-08)
    await assertDeniedAndUnchanged(policy, s1, payAction(1000), 1709168399000n, 1709168401000n)

    // Before anchorMs rejected
    await assertDeniedAndUnchanged(policy, s0, payAction(1000), 1709164799000n, 1709164800000n)

    // Next day 2024-03-01T00:00:00Z: day, month, custom lazily reset while week stays active
    const s2 = await policy.evaluate(s1, payAction(4000000), '1709251200000', '1709251260000')
    const wkAfterS2 = findCounter(s2.counters, SCOPE_VAULT, V_ID, ADA_ASSET, KIND_WEEK)
    assert.equal(wkAfterS2?.spent, '7017500')
    assert.equal(wkAfterS2?.count, '2')

    // Time regression back to Feb 29 rejected
    await assertDeniedAndUnchanged(policy, s2, payAction(1000), t0Lo + 3600000n, t0Hi + 3600000n)

    // Next Monday 2024-03-04T00:00:00Z: week lazily resets
    const s3 = await policy.evaluate(s2, payAction(4000000), '1709510400000', '1709510460000')
    const wkAfterS3 = findCounter(s3.counters, SCOPE_VAULT, V_ID, ADA_ASSET, KIND_WEEK)
    assert.equal(wkAfterS3?.spent, '4010000')
    assert.equal(wkAfterS3?.count, '1')

    // Absent-cap period still tracks counters (month and custom had count: null, week had count: null)
    const moWin = { kind: KIND_MONTH, anchorMs: '0', lengthMs: '0', cap: null, count: null }
    assert.equal(windowPeriodIndex(moWin, 1709164740000n, 1709164860000n), 2024n * 12n + 1n)
    assert.equal(windowPeriodIndex(moWin, 1709251140000n, 1709251201000n), null)
    assert.equal(windowPeriodIndex(moWin, 1740787140000n, 1740787201000n), null)
    assert.equal(windowPeriodIndex(moWin, 4107542340000n, 4107542401000n), null)
    assert.equal(windowPeriodIndex(moWin, 951782340000n, 951782460000n), 2000n * 12n + 1n)
    const wkWin = { kind: KIND_WEEK, anchorMs: '0', lengthMs: WEEK_MS.toString(), cap: null, count: null }
    assert.equal(windowPeriodIndex(wkWin, 345599000n, 345600000n), 0n)
    assert.equal(windowPeriodIndex(wkWin, 345599000n, 345600001n), null)
  })

  test('C-GAP-04 and C-GAP-05: multiple named merchants and merchant-specific limits', async () => {
    const policy = createPolicy(P_VAULT)
    const mr1 = makeRule(ADA_ASSET, {
      single: '1000000',
      total: '3000000',
      count: '2',
      hours: [{ start: '9', end: '17' }],
    })
    const mr2 = makeRule(ADA_ASSET, { single: '4000000', total: '10000000', count: '5' })
    const mr3 = makeRule(ADA_ASSET, { single: '2000000', total: '6000000', count: '3' })
    const base = makeBaseState()
    const s0 = makeBaseState({
      settings: {
        ...base.settings,
        merchants: [
          { id: M_ID1, addressData: M_ADDR1, rules: [mr1] },
          { id: M_ID2, addressData: M_ADDR2, rules: [mr2] },
          { id: M_ID3, addressData: M_ADDR3, rules: [mr3] },
        ],
      },
    })

    // Outside m1 UTC hours (08:00Z) denied for m1, allowed for m2
    await assertDeniedAndUnchanged(policy, s0, payAction(500000, { merchant: M_ID1 }), 28800000n, 28860000n)
    const s1 = await policy.evaluate(s0, payAction(2000000, { merchant: M_ID2 }), '28800000', '28860000')

    // Inside m1 hours (09:00Z): m1 single 1_000_000 rejects q=1_000_000 (debit 1_002_500)
    await assertDeniedAndUnchanged(policy, s1, payAction(1000000, { merchant: M_ID1 }), 32400000n, 32460000n)

    const s2 = await policy.evaluate(s1, payAction(500000, { merchant: M_ID1 }), '32400000', '32460000')
    const s3 = await policy.evaluate(s2, payAction(1000000, { merchant: M_ID3 }), '32500000', '32560000')

    // Unknown merchant ID rejected
    await assertDeniedAndUnchanged(policy, s3, payAction(1000, { merchant: 'ff'.repeat(32) }), 32600000n, 32660000n)

    assert.equal(findCounter(s3.counters, SCOPE_MERCHANT, M_ID1, ADA_ASSET, KIND_LIFE)?.spent, '501250')
    assert.equal(findCounter(s3.counters, SCOPE_MERCHANT, M_ID2, ADA_ASSET, KIND_LIFE)?.spent, '2005000')
    assert.equal(findCounter(s3.counters, SCOPE_MERCHANT, M_ID3, ADA_ASSET, KIND_LIFE)?.spent, '1002500')
  })

  test('C-V2-05 and C-P0-03: full Policy lifecycle, UTC hour spans, bps accrual, sweep, allocate, recovery, close', async () => {
    const base = makeBaseState()
    const vr = makeRule(ADA_ASSET, {
      single: '10000000',
      total: '50000000',
      hours: [{ start: '9', end: '17' }],
    })
    const sInit = makeBaseState({
      version: '0',
      nonce: '0',
      settings: { ...base.settings, vaultRules: [vr] },
    })

    // Standalone Policy.evaluate compatibility check (no explicit vaultId)
    const sCreated = await evaluate(sInit, { name: 'Create' }, '1000', '2000')
    assert.equal(encode(parseState, sCreated), encode(parseState, sInit))

    // Fund adds principal
    const sFunded = await evaluate(
      sCreated,
      { name: 'Fund', asset: ADA_ASSET, q: '10000000' },
      '32400000',
      '32460000',
    )
    assert.equal(findBalance(sFunded.balances, ADA_ASSET)?.principal, '110000000')

    // 16:59:00Z..17:00:00Z allowed (upper-1 is 16), 16:59:00Z..17:00:01Z denied, >120s denied
    const sPaid1 = await evaluate(sFunded, payAction(4000000), '61140000', '61200000')
    assert.equal(findBalance(sPaid1.balances, ADA_ASSET)?.accrued, '10000')
    await assertDeniedAndUnchanged(createPolicy(), sPaid1, payAction(100000), 61140000n, 61200001n)
    await assertDeniedAndUnchanged(createPolicy(), sPaid1, payAction(100000), 32400000n, 32520001n)

    // Sweep succeeds at exact threshold 10000, fails below threshold
    const sSwept = await evaluate(sPaid1, { name: 'Sweep', asset: ADA_ASSET }, '32400000', '32460000')
    assert.equal(findBalance(sSwept.balances, ADA_ASSET)?.accrued, '0')
    await assertDeniedAndUnchanged(createPolicy(), sSwept, { name: 'Sweep', asset: ADA_ASSET }, 32400000n, 32460000n)

    // Withdraw and Allocate debit principal without fee
    const sWd = await evaluate(sSwept, { name: 'Withdraw', asset: ADA_ASSET, q: '5000000' }, '32400000', '32460000')
    const sAlloc = await evaluate(
      sWd,
      { name: 'Allocate', targetAddress: M_ADDR1, datumHash: DATUM_HASH1, asset: ADA_ASSET, q: '1000000' },
      '32400000',
      '32460000',
    )
    assert.equal(findBalance(sAlloc.balances, ADA_ASSET)?.principal, (110000000n - 4010000n - 5000000n - 1000000n).toString())

    // Rotate owners
    const sRot = await evaluate(
      sAlloc,
      { name: 'Rotate', owners: { threshold: '1', keys: [K_OWNER2] }, recovery: sAlloc.recovery },
      '32400000',
      '32460000',
    )
    assert.equal(sRot.version, '1')

    // Start recovery -> pauses vault, blocks Pay; Cancel unpauses
    const newOwners = { threshold: '1', keys: [K_OWNER3] }
    const sPend = await evaluate(sRot, { name: 'Start', newOwners }, '1000', '2000')
    assert.equal(sPend.paused, true)
    await assertDeniedAndUnchanged(createPolicy(), sPend, payAction(1000), 32400000n, 32460000n)
    await assertDeniedAndUnchanged(createPolicy(), sPend, { name: 'Finish' }, 604801999n, 604802999n)

    const sFin = await evaluate(sPend, { name: 'Finish' }, '604802000', '604803000')
    assert.deepEqual(sFin.owners, newOwners)
    assert(sFin.grants.every(g => g.active === false))

    const sCan = await evaluate(sPend, { name: 'Cancel' }, '5000', '6000')
    assert.equal(sCan.pending, null)
    assert.equal(sCan.paused, false)

    // Close zeroes reserve, balances, and deactivates grants
    const sClosed = await evaluate(sCan, { name: 'Close' }, '7000', '8000')
    assert.equal(sClosed.reserve, '0')
    assert.equal(findBalance(sClosed.balances, ADA_ASSET)?.principal, '0')
    assert(sClosed.grants.every(g => g.active === false))

    // Canonical wire roundtrip
    const roundtrip = decode(parseState, encode(parseState, sPaid1))
    assert.deepEqual(roundtrip, sPaid1)
  })

  test('C-WP-02, C-WP-03, C-WP-04, C-INV-05: grant bounds, zero forbids, exact cap and cap+1 denied', async () => {
    const policy = createPolicy(P_VAULT)
    const base = makeBaseState()
    const s0 = makeBaseState({
      settings: {
        ...base.settings,
        fee: { bps: '0', destination: FEE_DEST, thresholdByAsset: [] },
      },
    })

    // C-WP-04: single cap 5_000_000 exact succeeds, +1 denied
    const sSingle = await policy.evaluate(s0, payAction(5000000), '1000', '2000')
    assert.equal(sSingle.nonce, '1')
    await assertDeniedAndUnchanged(policy, s0, payAction(5000001), 1000n, 2000n)

    // C-WP-03 / C-INV-05: lifetime total 25_000_000 at 24_000_000 spent -> 1_000_000 ok, 1_000_001 denied
    const sNearTotal = makeBaseState({
      ...s0,
      counters: [
        { scope: SCOPE_GRANT, id: G_ID1, asset: ADA_ASSET, kind: KIND_LIFE, index: '0', spent: '24000000', count: '5' },
      ],
    })
    assert.equal(availableFor(V_ID, sNearTotal, G_ID1, M_ID1, ADA_ASSET, '1000', '2000'), 1000000n)
    await policy.evaluate(sNearTotal, payAction(1000000), '1000', '2000')
    await assertDeniedAndUnchanged(policy, sNearTotal, payAction(1000001), 1000n, 2000n)

    // C-INV-05: period cap and count plus-one denial + zero cap forbids
    const sDayWin = makeBaseState({
      ...s0,
      settings: {
        ...s0.settings,
        vaultRules: [
          makeRule(ADA_ASSET, {
            single: '10000000',
            total: '50000000',
            windows: [{ kind: KIND_DAY, anchorMs: '0', lengthMs: DAY_MS.toString(), cap: '2000', count: '2' }],
          }),
        ],
      },
    })
    const sD1 = await policy.evaluate(sDayWin, payAction(1000), '1000', '2000')
    await assertDeniedAndUnchanged(policy, sD1, payAction(1001), 3000n, 4000n)
    const sD2 = await policy.evaluate(sD1, payAction(1000), '3000', '4000')
    assert.equal(availableFor(V_ID, sD2, G_ID1, M_ID1, ADA_ASSET, '5000', '6000'), 0n)
    await assertDeniedAndUnchanged(policy, sD2, payAction(1), 5000n, 6000n)

    const sZeroForbids = makeBaseState({
      ...s0,
      grants: [
        {
          ...s0.grants[0],
          rules: [makeRule(ADA_ASSET, { single: '0', total: '25000000' })],
        },
      ],
    })
    await assertDeniedAndUnchanged(policy, sZeroForbids, payAction(1), 1000n, 2000n)

    // C-WP-02: paused vault blocks Pay
    await assertDeniedAndUnchanged(policy, makeBaseState({ paused: true }), payAction(1000), 1000n, 2000n)
  })

  test('C-WP-05: exact asset policy/name bytes and denied address overrides allowlist', async () => {
    const policy = createPolicy(P_VAULT)
    const base = makeBaseState()

    // Denied address blocks even allowlisted merchant M_ID1
    const sDenied = makeBaseState({
      settings: { ...base.settings, deniedAddresses: [M_ADDR1] },
    })
    await assertDeniedAndUnchanged(policy, sDenied, payAction(10000), 1000n, 2000n)

    // Same asset name bytes under wrong policy rejected; exact USDM policy accepted
    const vrUsdm = makeRule(USDM_ASSET, { single: '1000', total: '5000' })
    const adaRule = makeRule(ADA_ASSET, { single: '5000000', total: '20000000' })
    const sUsdm = makeBaseState({
      balances: [
        { asset: ADA_ASSET, principal: '100000000', accrued: '0' },
        { asset: USDM_ASSET, principal: '10000', accrued: '0' },
      ],
      settings: {
        ...base.settings,
        vaultRules: [vrUsdm, ...base.settings.vaultRules],
        merchants: [{ id: M_ID1, addressData: M_ADDR1, rules: [adaRule, vrUsdm] }],
      },
      grants: [{ ...base.grants[0], rules: [adaRule, vrUsdm] }],
    })

    await assertDeniedAndUnchanged(policy, sUsdm, payAction(500, { asset: FAKE_USDM_ASSET }), 1000n, 2000n)
    const okUsdm = await policy.evaluate(sUsdm, payAction(500, { asset: USDM_ASSET }), '1000', '2000')
    assert.equal(findBalance(okUsdm.balances, USDM_ASSET)?.principal, '9499')
  })

  test('C-WP-06: no delegate self-increase, frozen config, counter preservation, tombstone, and saturation', async () => {
    const policy = createPolicy(P_VAULT)
    const s0 = makeBaseState()
    const s1 = await policy.evaluate(s0, payAction(4000000), '1000', '2000')

    // Delegate cannot authorize Configure or Rotate or Withdraw
    const cfgAct = parseAction({ name: 'Configure', settings: s1.settings, grants: s1.grants, paused: true })
    assert.equal(verifyAuthority(s1, cfgAct, [K_DELEGATE1]), false)
    assert.equal(verifyAuthority(s1, { name: 'Withdraw', asset: ADA_ASSET, q: '1000' }, [K_DELEGATE1]), false)
    assert.equal(verifyAuthority(s1, cfgAct, [K_OWNER1]), true)

    // Reduce grant total below spent (4_010_000 spent vs 1_000_000 total) and rotate grant key:
    // counters preserved, availableFor saturates at 0, Pay fails
    const rotatedGrant = {
      ...s1.grants[0],
      key: K_DELEGATE2,
      rules: [makeRule(ADA_ASSET, { single: '5000000', total: '1000000', count: '10' })],
    }
    const s2 = await policy.evaluate(
      s1,
      { name: 'Configure', settings: s1.settings, grants: [rotatedGrant], paused: false },
      '3000',
      '4000',
    )
    assert.equal(s2.version, '2')
    assert.deepEqual(s2.counters, s1.counters)
    assert.equal(availableFor(V_ID, s2, G_ID1, M_ID1, ADA_ASSET, '5000', '6000'), 0n)
    await assertDeniedAndUnchanged(policy, s2, payAction(1), 5000n, 6000n)

    // Revoke grant -> tombstoned: cannot reactivate or drop/reuse slot, cannot mutate fee or merchant address
    const revokedGrant = { ...rotatedGrant, active: false }
    const s3 = await policy.evaluate(
      s2,
      { name: 'Configure', settings: s2.settings, grants: [revokedGrant], paused: false },
      '5000',
      '6000',
    )
    await assertDeniedAndUnchanged(
      policy,
      s3,
      { name: 'Configure', settings: s3.settings, grants: [rotatedGrant], paused: false },
      6000n,
      7000n,
    )
    await assertDeniedAndUnchanged(
      policy,
      s3,
      { name: 'Configure', settings: s3.settings, grants: [{ ...rotatedGrant, id: G_ID2 }], paused: false },
      6000n,
      7000n,
    )
    await assertDeniedAndUnchanged(
      policy,
      s3,
      {
        name: 'Configure',
        settings: { ...s3.settings, fee: { ...s3.settings.fee, bps: '0' } },
        grants: [revokedGrant],
        paused: false,
      },
      6000n,
      7000n,
    )
    await assertDeniedAndUnchanged(
      policy,
      s3,
      {
        name: 'Configure',
        settings: {
          ...s3.settings,
          merchants: [
            { ...s3.settings.merchants[0], addressData: M_ADDR2 },
            s3.settings.merchants[1],
            s3.settings.merchants[2],
          ],
        },
        grants: [revokedGrant],
        paused: false,
      },
      6000n,
      7000n,
    )
  })

  test('C-WP-07 and C-INV-09: grant expiry, revocation, and session co-signature enforcement', async () => {
    const policy = createPolicy(P_VAULT)
    const base = makeBaseState()
    const sessionGrant = {
      id: G_ID1,
      key: K_DELEGATE1,
      sessionKey: K_SESSION1,
      start: '10000',
      end: '50000',
      active: true,
      rules: [makeRule(ADA_ASSET, { single: '5000000', total: '25000000' })],
    }
    const s = makeBaseState({ grants: [sessionGrant] })

    // Exact [10000, 50000) accepted; 1ms past end or 1ms before start rejected
    await policy.evaluate(s, payAction(1000), '10000', '50000')
    await assertDeniedAndUnchanged(policy, s, payAction(1000), 10000n, 50001n)
    await assertDeniedAndUnchanged(policy, s, payAction(1000), 9999n, 20000n)

    // Session key required alongside delegate key
    const act = payAction(1000)
    assert.equal(verifyAuthority(s, act, [K_DELEGATE1, K_SESSION1]), true)
    assert.equal(verifyAuthority(s, act, [K_DELEGATE1]), false)
    assert.equal(verifyAuthority(s, act, [K_SESSION1]), false)

    // Revoked grant rejected by both evaluate and verifyAuthority
    const sRevoked = await policy.evaluate(
      s,
      { name: 'Configure', settings: base.settings, grants: [{ ...sessionGrant, active: false }], paused: false },
      '10000',
      '20000',
    )
    assert.equal(verifyAuthority(sRevoked, act, [K_DELEGATE1, K_SESSION1]), false)
    await assertDeniedAndUnchanged(policy, sRevoked, act, 10000n, 20000n)
  })

  test('C-INV-03: reject missing policy scopes, missing finite grant bounds, and malformed inputs', async () => {
    const policy = createPolicy(P_VAULT)
    const base = makeBaseState()

    await assertDeniedAndUnchanged(
      policy,
      makeBaseState({ settings: { ...base.settings, vaultRules: [] } }),
      payAction(1000),
      1000n,
      2000n,
    )
    await assertDeniedAndUnchanged(policy, makeBaseState({ grants: [] }), payAction(1000), 1000n, 2000n)
    await assertDeniedAndUnchanged(
      policy,
      makeBaseState({
        grants: [{ ...base.grants[0], rules: [makeRule(ADA_ASSET, { single: null, total: '25000000' })] }],
      }),
      payAction(1000),
      1000n,
      2000n,
    )
    await assertDeniedAndUnchanged(
      policy,
      makeBaseState({
        grants: [{ ...base.grants[0], rules: [makeRule(ADA_ASSET, { single: '5000000', total: null })] }],
      }),
      payAction(1000),
      1000n,
      2000n,
    )
    await assertDeniedAndUnchanged(
      policy,
      makeBaseState({ settings: { ...base.settings, merchants: [] } }),
      payAction(1000),
      1000n,
      2000n,
    )
    await assertDeniedAndUnchanged(
      policy,
      makeBaseState({
        balances: [{ asset: USDM_ASSET, principal: '100000', accrued: '0' }],
      }),
      payAction(1000),
      1000n,
      2000n,
    )

    // Malformed uint64 / non-canonical inputs fail with INVALID
    await assertDeniedAndUnchanged(policy, base, payAction(1000), 2000n, 2000n, 'INVALID')
    await assertDeniedAndUnchanged(
      policy,
      base,
      { name: 'Fund', asset: ADA_ASSET, q: '1' },
      '0',
      (MAX_UINT + 1n).toString(),
      'INVALID',
    )
  })

  test('C-INV-04 and C-WP-14: independent validator denial, approval quorum, stale nonce, and counter rewrite rejection', async () => {
    const policy = createPolicy(P_VAULT)
    const base = makeBaseState()
    const s0 = makeBaseState({
      settings: {
        ...base.settings,
        vaultRules: [
          makeRule(ADA_ASSET, { single: '10000000', total: '50000000', approvalAbove: '1000000' }),
        ],
      },
    })

    const actHigh = payAction(2000000)
    assert.equal(requiresApproval(s0, actHigh), true)
    const s1 = await policy.evaluate(s0, actHigh, '1000', '2000')
    const env = {
      ref: DUMMY_REF,
      version: s0.version,
      nonce: s0.nonce,
      reserveIncrease: '0',
      action: actHigh,
    }

    // WP-14 / approval threshold: delegate alone and duplicate key cannot satisfy 2-of-2 approvalOwners
    assert.equal(validateContinuation(V_ID, s0, env, s1, '1000', '2000', [K_DELEGATE1]), false)
    assert.equal(validateContinuation(V_ID, s0, env, s1, '1000', '2000', [K_DELEGATE1, K_APP1]), false)
    assert.equal(validateContinuation(V_ID, s0, env, s1, '1000', '2000', [K_DELEGATE1, K_APP1, K_APP1]), false)
    assert.equal(validateContinuation(V_ID, s0, env, s1, '1000', '2000', [K_DELEGATE1, K_APP1, K_APP2]), true)

    // INV-04: stale nonce, stale version, tampered counter rewrite, invalid reserve delta, foreign vault counter
    assert.equal(
      validateContinuation(V_ID, s0, { ...env, nonce: '99' }, s1, '1000', '2000', [K_DELEGATE1, K_APP1, K_APP2]),
      false,
    )
    assert.equal(
      validateContinuation(V_ID, s0, { ...env, version: '99' }, s1, '1000', '2000', [K_DELEGATE1, K_APP1, K_APP2]),
      false,
    )
    assert.equal(
      validateContinuation(V_ID, s0, env, { ...s1, counters: [] }, '1000', '2000', [K_DELEGATE1, K_APP1, K_APP2]),
      false,
    )
    assert.equal(
      validateContinuation(V_ID, s0, { ...env, reserveIncrease: '100' }, s1, '1000', '2000', [K_DELEGATE1, K_APP1, K_APP2]),
      false,
    )

    // Bound policy rejects state carrying foreign vault counter ID
    const foreignPolicy = createPolicy('bb'.repeat(28))
    await assertDeniedAndUnchanged(foreignPolicy, s1, payAction(1000), 3000n, 4000n, 'INVALID')
  })
})
