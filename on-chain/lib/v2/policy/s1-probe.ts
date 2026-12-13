import { createRequire } from 'node:module'
import type { State } from '../../../../shared/v2/index.ts'
import {
  CONWAY_CORE_PROTOCOL_PARAMS,
  DEFAULT_CORE_COST_MODELS,
  DEFAULT_CORE_PROTOCOL_PARAMS,
  applyCoreBlueprintParams,
  buildCloseTx,
  buildConfigureTx,
  buildCreateTx,
  buildFundTx,
  buildPayTx,
  buildUncheckedSpendTx,
  deriveKeyHashFromEd25519Seed,
  keyHashToEnterpriseAddress,
  ownersHash,
} from '../core/index.ts'
import type {
  AppliedCoreValidator,
  CoreBuiltTx,
  CoreBuiltTransaction,
  CoreNetworkInput,
  CoreProtocolParams,
  CoreTxConfig,
  CoreUtxoInput,
  S1LedgerSubmitter,
} from '../core/index.ts'
import {
  ADA_ASSET,
  DAY_MS,
  KIND_CUSTOM,
  KIND_DAY,
  KIND_LIFE,
  KIND_MONTH,
  KIND_WEEK,
  SCOPE_GRANT,
  SCOPE_MERCHANT,
  SCOPE_VAULT,
  WEEK_MS,
  createPolicy,
  findCounter,
} from './evaluator.ts'
import type { Asset, Grant, Rule, Settings } from './evaluator.ts'

const PLUTUS_V3_MAX_MEM = 14_000_000
const PLUTUS_V3_MAX_CPU = 10_000_000_000

const require = createRequire(import.meta.url)
const meshTx = require('@meshsdk/transaction') as {
  toUtxo(given: CoreUtxoInput): { txHash: string; outputIndex: number }
  output(params: Record<string, unknown>): Record<string, unknown>
}

export type S1PolicyStepReport = {
  readonly action: string
  readonly txHash: string
  readonly txBytes: number
  readonly mem: string
  readonly cpu: string
  readonly memPct: number
  readonly cpuPct: number
  readonly version: string | null
  readonly nonce: string | null
  readonly counterCount: number
  readonly policyParity: boolean
}

export type S1PolicyNegativeReport = {
  readonly label: string
  readonly rejectedOffchain: boolean
  readonly rejectedOnchain: boolean
  readonly offchainError: string
  readonly onchainError: string
}

export type S1PolicyProbeOptions = {
  readonly plutusJsonPath?: string
  readonly network?: CoreNetworkInput
  readonly params?: CoreProtocolParams
  readonly costModels?: number[][]
  readonly referenceScriptUtxo?: CoreUtxoInput
  readonly genesis32?: string
  readonly nowMs?: number
  readonly seedUtxo?: CoreUtxoInput
  readonly payerUtxos?: CoreUtxoInput[]
  readonly runNegativeChecks?: boolean
  readonly submitAndConfirm?: S1LedgerSubmitter
}

export type S1PolicyProbeReport = {
  readonly applied: AppliedCoreValidator
  readonly steps: readonly S1PolicyStepReport[]
  readonly negativeChecks: readonly S1PolicyNegativeReport[]
  readonly submittedTxIds: readonly string[]
  readonly countersPreservedAcrossConfigure: boolean
  readonly saturatedRemainingAfterConfigure: string
  readonly worstStepMemPct: number
  readonly worstStepCpuPct: number
  readonly passed: boolean
}

function sortKeys(keys: readonly string[]): string[] {
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function pct(value: string, max: number): number {
  return Number(((Number(value) / max) * 100).toFixed(2))
}

export function buildS1PolicyRule(
  asset: Asset,
  overrides: Partial<Rule> = {},
): Rule {
  return {
    asset,
    single: '5000000',
    total: '8000000',
    count: '10',
    windows: [],
    hours: [],
    approvalAbove: '3000000',
    maxNetworkFee: '5000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
    ...overrides,
  }
}

export async function runS1PolicyProbe(
  options: S1PolicyProbeOptions = {},
): Promise<S1PolicyProbeReport> {
  const network = options.network ?? 'preprod'
  const netId =
    network === 'mainnet' || (typeof network === 'object' && network.networkId === 1) ? 1 : 0
  const params =
    options.params ??
    (options.referenceScriptUtxo ? CONWAY_CORE_PROTOCOL_PARAMS : DEFAULT_CORE_PROTOCOL_PARAMS)
  const costModels = options.costModels ?? DEFAULT_CORE_COST_MODELS
  // 2024-03-01T10:00:00Z falls inside UTC hour span [8, 18)
  const nowMs = options.nowMs ?? 1709287200000
  const genesis32 = options.genesis32 ?? '99'.repeat(32)

  const ownerSeedHex = '11'.repeat(32)
  const payerSeedHex = '22'.repeat(32)
  const agentSeedHex = '33'.repeat(32)
  const sessionSeedHex = '44'.repeat(32)
  const merchant1SeedHex = '55'.repeat(32)
  const merchant2SeedHex = '56'.repeat(32)
  const deniedSeedHex = '57'.repeat(32)
  const approver1SeedHex = '77'.repeat(32)
  const approver2SeedHex = '78'.repeat(32)

  const ownerKh = deriveKeyHashFromEd25519Seed(ownerSeedHex)
  const payerKh = deriveKeyHashFromEd25519Seed(payerSeedHex)
  const agentKh = deriveKeyHashFromEd25519Seed(agentSeedHex)
  const sessionKh = deriveKeyHashFromEd25519Seed(sessionSeedHex)
  const merchant1Kh = deriveKeyHashFromEd25519Seed(merchant1SeedHex)
  const merchant2Kh = deriveKeyHashFromEd25519Seed(merchant2SeedHex)
  const deniedKh = deriveKeyHashFromEd25519Seed(deniedSeedHex)
  // Accrued fees < minAda merge into owner-close on Close when fee.destination equals first owner.
  const feeKh = ownerKh
  const app1Kh = deriveKeyHashFromEd25519Seed(approver1SeedHex)
  const app2Kh = deriveKeyHashFromEd25519Seed(approver2SeedHex)

  const payerAddr = keyHashToEnterpriseAddress(payerKh, netId)
  const merchant1Addr = keyHashToEnterpriseAddress(merchant1Kh, netId)
  const merchant2Addr = keyHashToEnterpriseAddress(merchant2Kh, netId)
  const deniedAddr = keyHashToEnterpriseAddress(deniedKh, netId)
  const feeAddr = keyHashToEnterpriseAddress(feeKh, netId)

  const seedUtxo: CoreUtxoInput = options.seedUtxo ?? {
    txHash: 'aa'.repeat(32),
    outputIndex: 0,
    address: payerAddr.bech32,
    value: { lovelace: 220_000_000n },
  }
  const parsedSeed = meshTx.toUtxo(seedUtxo)
  const seedRef = `${parsedSeed.txHash}#${parsedSeed.outputIndex}`

  const owners = { threshold: '1', keys: [ownerKh] }
  const approvalOwners = { threshold: '2', keys: sortKeys([app1Kh, app2Kh]) }
  const initialOwnersHash32 = ownersHash(owners)

  const applied = applyCoreBlueprintParams(
    { genesis32, seed: seedRef, initialOwnersHash32 },
    {
      plutusJsonPath: options.plutusJsonPath,
      method: 'mesh-cst',
      verifyParity: true,
      network,
    },
  )
  const policy = createPolicy(applied.vaultId)

  const customAnchor = (BigInt(nowMs) - 3_600_000n).toString()
  const grantStart = (BigInt(nowMs) - 3_600_000n).toString()
  const grantEnd = (BigInt(nowMs) + 7n * DAY_MS).toString()

  const windows = [
    { kind: KIND_DAY, anchorMs: '0', lengthMs: DAY_MS.toString(), cap: '12000000', count: '4' },
    { kind: KIND_WEEK, anchorMs: '0', lengthMs: WEEK_MS.toString(), cap: '20000000', count: '10' },
    { kind: KIND_MONTH, anchorMs: '0', lengthMs: '0', cap: '30000000', count: '20' },
    { kind: KIND_CUSTOM, anchorMs: customAnchor, lengthMs: '360000000', cap: '12000000', count: '6' },
  ]
  const hours = [
    { start: '8', end: '12' },
    { start: '13', end: '18' },
  ]

  const adaVaultRule = buildS1PolicyRule(ADA_ASSET, {
    single: '5000000',
    total: '20000000',
    count: '10',
    windows,
    hours,
    approvalAbove: '3000000',
  })
  const adaGrant1Rule = buildS1PolicyRule(ADA_ASSET, {
    single: '5000000',
    total: '15000000',
    count: '8',
    windows,
    hours,
    approvalAbove: '3000000',
  })
  const adaGrant2Rule = buildS1PolicyRule(ADA_ASSET, {
    single: '2000000',
    total: '4000000',
    count: '4',
    windows,
    hours,
    approvalAbove: null,
  })
  const adaMerchant1Rule = buildS1PolicyRule(ADA_ASSET, {
    single: '4000000',
    total: '15000000',
    count: '6',
    windows,
    hours,
    approvalAbove: null,
  })
  const adaMerchant2Rule = buildS1PolicyRule(ADA_ASSET, {
    single: '4500000',
    total: '15000000',
    count: '6',
    windows,
    hours,
    approvalAbove: null,
  })

  const g1Id = '51'.repeat(32)
  const g2Id = '52'.repeat(32)
  const m1Id = '61'.repeat(32)
  const m2Id = '62'.repeat(32)
  const m3Id = '63'.repeat(32)

  const settings: Settings = {
    vaultRules: [adaVaultRule],
    merchants: [
      { id: m1Id, addressData: merchant1Addr.hex, rules: [adaMerchant1Rule] },
      { id: m2Id, addressData: merchant2Addr.hex, rules: [adaMerchant2Rule] },
      { id: m3Id, addressData: deniedAddr.hex, rules: [adaMerchant1Rule] },
    ],
    deniedAddresses: [deniedAddr.hex],
    fee: { bps: '25', destination: feeAddr.hex, thresholdByAsset: [] },
    approvalOwners,
  }
  const grants: Grant[] = [
    {
      id: g1Id,
      key: agentKh,
      sessionKey: sessionKh,
      start: grantStart,
      end: grantEnd,
      active: true,
      rules: [adaGrant1Rule],
    },
    {
      id: g2Id,
      key: agentKh,
      sessionKey: null,
      start: grantStart,
      end: grantEnd,
      active: true,
      rules: [adaGrant2Rule],
    },
  ]

  const s0: State = {
    version: '0',
    nonce: '0',
    owners,
    recovery: null,
    paused: false,
    reserve: '3000000',
    balances: [{ asset: ADA_ASSET, principal: '40000000', accrued: '0' }],
    settings,
    grants: [],
    counters: [],
    pending: null,
  }

  let gasUtxos: CoreUtxoInput[] = options.payerUtxos ?? [
    { txHash: 'bb'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
    { txHash: 'cc'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
    { txHash: 'dd'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
    { txHash: 'ee'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
  ]
  const afterChain: CoreBuiltTx[] = []
  const steps: S1PolicyStepReport[] = []
  const submittedTxIds: string[] = []

  const baseConfig = (): CoreTxConfig => ({
    network,
    params,
    costModels,
    ...(options.referenceScriptUtxo ? { referenceScriptUtxo: options.referenceScriptUtxo } : {}),
    ...(options.submitAndConfirm ? {} : { after: [...afterChain] }),
  })

  const settle = async (
    built: CoreBuiltTransaction,
    keys: string[],
    policyParity: boolean,
  ): Promise<{ vaultUtxo: CoreUtxoInput; state: State | null }> => {
    await built.signWithKeys(keys)
    steps.push({
      action: built.actionName,
      txHash: built.txHash,
      txBytes: built.txBytes,
      mem: built.exUnits.mem,
      cpu: built.exUnits.steps,
      memPct: pct(built.exUnits.mem, PLUTUS_V3_MAX_MEM),
      cpuPct: pct(built.exUnits.steps, PLUTUS_V3_MAX_CPU),
      version: built.nextState?.version ?? null,
      nonce: built.nextState?.nonce ?? null,
      counterCount: built.nextState?.counters.length ?? 0,
      policyParity,
    })
    if (options.submitAndConfirm) {
      const signedHex = built.built.signedTx!
      const res = await options.submitAndConfirm(built, signedHex)
      submittedTxIds.push(res.txHash)
      if (res.changeUtxos && res.changeUtxos.length > 0) {
        gasUtxos = res.changeUtxos
      }
      return { vaultUtxo: res.nextVaultUtxo ?? built.built.outputs[0], state: built.nextState }
    }
    afterChain.push(built.built)
    submittedTxIds.push(built.txHash)
    return { vaultUtxo: built.built.outputs[0], state: built.nextState }
  }

  // 1. Create
  const createBuilt = await buildCreateTx({
    applied,
    state: s0,
    seedUtxo,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  })
  const evalCreated = await policy.evaluate(s0, { name: 'Create' }, '0', '1')
  const afterCreate = await settle(
    createBuilt,
    [payerSeedHex, ownerSeedHex],
    JSON.stringify(evalCreated) === JSON.stringify(createBuilt.nextState),
  )
  let currentVault = afterCreate.vaultUtxo
  let currentState = afterCreate.state!

  // 2. Fund (+20 ADA)
  const fundBuilt = await buildFundTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    asset: ADA_ASSET,
    q: '20000000',
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  })
  const evalFunded = await policy.evaluate(
    currentState,
    { name: 'Fund', asset: ADA_ASSET, q: '20000000' },
    '0',
    '1',
  )
  const afterFund = await settle(
    fundBuilt,
    [payerSeedHex, ownerSeedHex],
    JSON.stringify(evalFunded) === JSON.stringify(fundBuilt.nextState),
  )
  currentVault = afterFund.vaultUtxo
  currentState = afterFund.state!

  // 3. Configure (activate g1 with sessionKey and g2)
  const cfg1Built = await buildConfigureTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    settings,
    grants,
    paused: false,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  })
  const evalCfg1 = await policy.evaluate(
    currentState,
    { name: 'Configure', settings, grants, paused: false },
    '0',
    '1',
  )
  const afterCfg1 = await settle(
    cfg1Built,
    [payerSeedHex, ownerSeedHex],
    JSON.stringify(evalCfg1) === JSON.stringify(cfg1Built.nextState),
  )
  currentVault = afterCfg1.vaultUtxo
  currentState = afterCfg1.state!

  // 4. Pay #1 (g1 -> m1, q=2_000_000, debit=2_005_000 <= approvalAbove=3_000_000)
  const payFrom = nowMs
  const payUntil = nowMs + 60_000
  const pay1Act = {
    name: 'Pay' as const,
    grant: g1Id,
    merchant: m1Id,
    asset: ADA_ASSET,
    q: '2000000',
    intent: '71'.repeat(32),
  }
  const pay1Built = await buildPayTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    grantId: g1Id,
    merchantId: m1Id,
    asset: ADA_ASSET,
    q: '2000000',
    intent: pay1Act.intent,
    validityFromMs: payFrom,
    validityUntilMs: payUntil,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    config: baseConfig(),
  })
  const evalPay1 = await policy.evaluate(currentState, pay1Act, String(payFrom), String(payUntil))
  const pay1Parity =
    policy.requiresApproval(currentState, pay1Act) === false &&
    JSON.stringify(evalPay1) === JSON.stringify(pay1Built.nextState)
  const afterPay1 = await settle(
    pay1Built,
    [payerSeedHex, agentSeedHex, sessionSeedHex],
    pay1Parity,
  )
  currentVault = afterPay1.vaultUtxo
  currentState = afterPay1.state!

  // 5. Pay #2 (g1 -> m2, q=3_500_000, debit=3_508_750 > approvalAbove=3_000_000, 2-of-2 approval)
  const pay2Act = {
    name: 'Pay' as const,
    grant: g1Id,
    merchant: m2Id,
    asset: ADA_ASSET,
    q: '3500000',
    intent: '72'.repeat(32),
  }
  const pay2Built = await buildPayTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    grantId: g1Id,
    merchantId: m2Id,
    asset: ADA_ASSET,
    q: '3500000',
    intent: pay2Act.intent,
    validityFromMs: payFrom,
    validityUntilMs: payUntil,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    approvalSignerKeyHashes: [app1Kh, app2Kh],
    config: baseConfig(),
  })
  const evalPay2 = await policy.evaluate(currentState, pay2Act, String(payFrom), String(payUntil))
  const pay2Parity =
    policy.requiresApproval(currentState, pay2Act) === true &&
    JSON.stringify(evalPay2) === JSON.stringify(pay2Built.nextState)
  const afterPay2 = await settle(
    pay2Built,
    [payerSeedHex, agentSeedHex, sessionSeedHex, approver1SeedHex, approver2SeedHex],
    pay2Parity,
  )
  currentVault = afterPay2.vaultUtxo
  currentState = afterPay2.state!
  const preConfigureCounters = currentState.counters

  const negativeChecks: S1PolicyNegativeReport[] = []
  const runNeg = async (
    label: string,
    tryOffchain: () => Promise<unknown>,
    tryOnchain: () => Promise<unknown>,
  ): Promise<void> => {
    let rejectedOffchain = false
    let offchainError = ''
    try {
      await tryOffchain()
    } catch (err) {
      rejectedOffchain = true
      offchainError = err instanceof Error ? err.message : String(err)
    }
    let rejectedOnchain = false
    let onchainError = ''
    try {
      await tryOnchain()
    } catch (err) {
      rejectedOnchain = true
      onchainError = err instanceof Error ? err.message : String(err)
    }
    negativeChecks.push({
      label,
      rejectedOffchain,
      rejectedOnchain,
      offchainError,
      onchainError,
    })
  }

  if (options.runNegativeChecks !== false) {
    const negCfg = baseConfig()
    const negPayer = { changeAddress: payerAddr.bech32, utxos: gasUtxos }
    const deniedPayout = meshTx.output({ address: deniedAddr.bech32, value: { lovelace: 1_000_000n } })

    // 1. Pay to denied merchant address m3 (within remaining g1 budget)
    await runNeg(
      'pay_denied_merchant',
      () =>
        policy.evaluate(
          currentState,
          { name: 'Pay', grant: g1Id, merchant: m3Id, asset: ADA_ASSET, q: '1000000', intent: '75'.repeat(32) },
          String(payFrom),
          String(payUntil),
        ),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: { ...currentState, nonce: (BigInt(currentState.nonce) + 1n).toString() },
          action: { name: 'Pay', grant: g1Id, merchant: m3Id, asset: ADA_ASSET, q: '1000000', intent: '75'.repeat(32) },
          payer: negPayer,
          signerKeyHashes: [agentKh, sessionKh],
          extraOutputs: [deniedPayout],
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          config: negCfg,
        }),
    )

    // 2. Missing approval quorum on > approvalAbove Pay (exact valid nextState, only 1 of 2 approvers)
    const highPayAct = {
      name: 'Pay' as const,
      grant: g1Id,
      merchant: m2Id,
      asset: ADA_ASSET,
      q: '3500000',
      intent: '76'.repeat(32),
    }
    const highPayNext = await policy.evaluate(currentState, highPayAct, String(payFrom), String(payUntil))
    await runNeg(
      'pay_missing_approval_quorum',
      async () => {
        if (!policy.verifyAuthority(currentState, highPayAct, [agentKh, sessionKh, app1Kh])) {
          throw new Error('APPROVAL_QUORUM_REQUIRED')
        }
      },
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: highPayNext,
          action: highPayAct,
          payer: negPayer,
          signerKeyHashes: [agentKh, sessionKh, app1Kh],
          extraOutputs: [meshTx.output({ address: merchant2Addr.bech32, value: { lovelace: 3_500_000n } })],
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          config: negCfg,
        }),
    )
  }

  // 6. Configure #2 (tombstone g2, shrink g1 total below 5_513_750 spent to 5_000_000)
  const shrunkGrants: Grant[] = [
    {
      ...grants[0],
      rules: [
        buildS1PolicyRule(ADA_ASSET, {
          single: '5000000',
          total: '5000000',
          count: '8',
          windows,
          hours,
          approvalAbove: '3000000',
        }),
      ],
    },
    { ...grants[1], active: false },
  ]
  const cfg2Built = await buildConfigureTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    settings,
    grants: shrunkGrants,
    paused: false,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  })
  const evalCfg2 = await policy.evaluate(
    currentState,
    { name: 'Configure', settings, grants: shrunkGrants, paused: false },
    '0',
    '1',
  )
  const afterCfg2 = await settle(
    cfg2Built,
    [payerSeedHex, ownerSeedHex],
    JSON.stringify(evalCfg2) === JSON.stringify(cfg2Built.nextState),
  )
  currentVault = afterCfg2.vaultUtxo
  currentState = afterCfg2.state!

  const countersPreservedAcrossConfigure =
    JSON.stringify(currentState.counters) === JSON.stringify(preConfigureCounters)
  const availAfterShrink =
    policy.availableFor(currentState, g1Id, m1Id, ADA_ASSET, String(payFrom), String(payUntil)) ?? -1n

  if (options.runNegativeChecks !== false) {
    const negCfg = baseConfig()
    const negPayer = { changeAddress: payerAddr.bech32, utxos: gasUtxos }
    const m1Payout = meshTx.output({ address: merchant1Addr.bech32, value: { lovelace: 1_000_000n } })

    // 3. Spend after grant reduction saturated remaining capacity at 0
    await runNeg(
      'pay_after_reduction_saturated',
      () =>
        policy.evaluate(
          currentState,
          { name: 'Pay', grant: g1Id, merchant: m1Id, asset: ADA_ASSET, q: '1000000', intent: '73'.repeat(32) },
          String(payFrom),
          String(payUntil),
        ),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: { ...currentState, nonce: (BigInt(currentState.nonce) + 1n).toString() },
          action: { name: 'Pay', grant: g1Id, merchant: m1Id, asset: ADA_ASSET, q: '1000000', intent: '73'.repeat(32) },
          payer: negPayer,
          signerKeyHashes: [agentKh, sessionKh],
          extraOutputs: [m1Payout],
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          config: negCfg,
        }),
    )

    // 4. Use tombstoned grant g2
    await runNeg(
      'pay_tombstoned_grant',
      () =>
        policy.evaluate(
          currentState,
          { name: 'Pay', grant: g2Id, merchant: m1Id, asset: ADA_ASSET, q: '1000000', intent: '74'.repeat(32) },
          String(payFrom),
          String(payUntil),
        ),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: { ...currentState, nonce: (BigInt(currentState.nonce) + 1n).toString() },
          action: { name: 'Pay', grant: g2Id, merchant: m1Id, asset: ADA_ASSET, q: '1000000', intent: '74'.repeat(32) },
          payer: negPayer,
          signerKeyHashes: [agentKh],
          extraOutputs: [m1Payout],
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          config: negCfg,
        }),
    )

    // 5. Reactivate tombstoned grant g2 via Configure
    const reactivatedGrants: Grant[] = [shrunkGrants[0], { ...grants[1], active: true }]
    await runNeg(
      'configure_reactivate_tombstone',
      () =>
        policy.evaluate(
          currentState,
          { name: 'Configure', settings, grants: reactivatedGrants, paused: false },
          '0',
          '1',
        ),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: {
            ...currentState,
            version: (BigInt(currentState.version) + 1n).toString(),
            nonce: (BigInt(currentState.nonce) + 1n).toString(),
            grants: reactivatedGrants,
          },
          action: { name: 'Configure', settings, grants: reactivatedGrants, paused: false },
          payer: negPayer,
          signerKeyHashes: [ownerKh],
          config: negCfg,
        }),
    )
  }

  // 7. Close cleanly at end of standalone probe
  const closeBuilt = await buildCloseTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  })
  const evalClosed = await policy.evaluate(currentState, { name: 'Close' }, '0', '1')
  const closeParity = JSON.stringify(evalClosed) === JSON.stringify(closeBuilt.nextState)
  await settle(closeBuilt, [payerSeedHex, ownerSeedHex], closeParity)

  const g1Life = findCounter(currentState.counters, SCOPE_GRANT, g1Id, ADA_ASSET, KIND_LIFE)
  const vLife = findCounter(currentState.counters, SCOPE_VAULT, applied.vaultId, ADA_ASSET, KIND_LIFE)
  const m1Life = findCounter(currentState.counters, SCOPE_MERCHANT, m1Id, ADA_ASSET, KIND_LIFE)
  const m2Life = findCounter(currentState.counters, SCOPE_MERCHANT, m2Id, ADA_ASSET, KIND_LIFE)
  const countersValid =
    vLife?.spent === '5513750' &&
    vLife?.count === '2' &&
    g1Life?.spent === '5513750' &&
    g1Life?.count === '2' &&
    m1Life?.spent === '2005000' &&
    m2Life?.spent === '3508750' &&
    currentState.counters.length === 20

  const worstStepMemPct = Math.max(...steps.map(s => s.memPct))
  const worstStepCpuPct = Math.max(...steps.map(s => s.cpuPct))
  const allStepsParity = steps.every(s => s.policyParity)
  const allNegPassed = negativeChecks.every(n => n.rejectedOffchain && n.rejectedOnchain)

  const passed =
    steps.length === 7 &&
    allStepsParity &&
    countersPreservedAcrossConfigure &&
    availAfterShrink === 0n &&
    countersValid &&
    allNegPassed &&
    worstStepMemPct <= 90 &&
    worstStepCpuPct <= 90

  return {
    applied,
    steps,
    negativeChecks,
    submittedTxIds,
    countersPreservedAcrossConfigure,
    saturatedRemainingAfterConfigure: availAfterShrink.toString(),
    worstStepMemPct,
    worstStepCpuPct,
    passed,
  }
}
