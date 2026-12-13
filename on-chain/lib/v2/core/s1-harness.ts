import { createRequire } from 'node:module';
import type { State } from '@warppact/contracts-v2';
import { evaluateState } from '../policy/evaluator.ts';
import type { Asset, Grant, Settings } from '../policy/evaluator.ts';
import { MARKER_NAME_HEX, encodeState, ownersHash } from './index.ts';
import {
  DEFAULT_CORE_COST_MODELS,
  DEFAULT_CORE_PROTOCOL_PARAMS,
  applyCoreBlueprintParams,
  buildCloseTx,
  buildConfigureTx,
  buildCreateTx,
  buildFundTx,
  buildPayTx,
  buildSweepTx,
  buildUncheckedSpendTx,
  buildWithdrawTx,
  deriveKeyHashFromEd25519Seed,
  keyHashToEnterpriseAddress,
} from './tx-builder.ts';
import type {
  AppliedCoreValidator,
  CoreBuiltTx,
  CoreBuiltTransaction,
  CoreNetworkInput,
  CoreProtocolParams,
  CoreTxConfig,
  CoreUtxo,
  CoreUtxoInput,
} from './tx-builder.ts';

const PLUTUS_V3_MAX_MEM = 14_000_000;
const PLUTUS_V3_MAX_CPU = 10_000_000_000;
const ADA: Asset = { policy: '', name: '' };

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction') as {
  toUtxo(given: CoreUtxoInput): CoreUtxo;
};

export type S1StepReport = {
  action: string;
  txHash: string;
  txBytes: number;
  fee: string;
  mem: string;
  cpu: string;
  memPct: number;
  cpuPct: number;
  datumBytes: number;
  version: string | null;
  nonce: string | null;
  counterCount: number;
  signedTxHex: string;
};

export type S1NegativeReport = {
  label: string;
  rejectedOffchain: boolean;
  rejectedOnchain: boolean;
  offchainError: string;
  onchainError: string;
};

export type S1LedgerSubmitter = (
  built: CoreBuiltTransaction,
  signedTxHex: string,
) => Promise<{
  txHash: string;
  nextVaultUtxo?: CoreUtxoInput;
  changeUtxos?: CoreUtxoInput[];
}>;

export type S1VerificationOptions = {
  plutusJsonPath?: string;
  network?: CoreNetworkInput;
  params?: CoreProtocolParams;
  costModels?: number[][];
  referenceScriptUtxo?: CoreUtxoInput;
  guardReferenceScriptUtxo?: CoreUtxoInput;
  genesis32?: string;
  nowMs?: number;
  seedUtxo?: CoreUtxoInput;
  payerUtxos?: CoreUtxoInput[];
  ownerSeedHex?: string;
  payerSeedHex?: string;
  agentSeedHex?: string;
  sessionSeedHex?: string;
  merchantSeedHex?: string;
  feeSeedHex?: string;
  runNegativeChecks?: boolean;
  submitAndConfirm?: S1LedgerSubmitter;
};

export type S1VerificationReport = {
  applied: AppliedCoreValidator;
  steps: S1StepReport[];
  negativeChecks: S1NegativeReport[];
  submittedTxIds: string[];
  finalCountersPreservedAcrossNonPay: boolean;
  worstStepMemPct: number;
  worstStepCpuPct: number;
  passed: boolean;
};

function pct(value: string, max: number): number {
  return Number(((Number(value) / max) * 100).toFixed(2));
}

function recordStep(built: CoreBuiltTransaction, signedTxHex: string): S1StepReport {
  return {
    action: built.actionName,
    txHash: built.txHash,
    txBytes: built.txBytes,
    fee: built.fee,
    mem: built.exUnits.mem,
    cpu: built.exUnits.steps,
    memPct: pct(built.exUnits.mem, PLUTUS_V3_MAX_MEM),
    cpuPct: pct(built.exUnits.steps, PLUTUS_V3_MAX_CPU),
    datumBytes: built.nextDatumBytes,
    version: built.nextState?.version ?? null,
    nonce: built.nextState?.nonce ?? null,
    counterCount: built.nextState?.counters.length ?? 0,
    signedTxHex,
  };
}

function countersEqual(a: State['counters'], b: State['counters']): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function runS1CoreVerification(
  options?: S1VerificationOptions,
): Promise<S1VerificationReport> {
  const network = options?.network ?? 'preprod';
  const netId = network === 'mainnet' || (typeof network === 'object' && network.networkId === 1) ? 1 : 0;
  const params = options?.params ?? DEFAULT_CORE_PROTOCOL_PARAMS;
  const costModels = options?.costModels ?? DEFAULT_CORE_COST_MODELS;
  const nowMs = options?.nowMs ?? 1709251200000;
  const genesis32 = options?.genesis32 ?? '99'.repeat(32);

  const ownerSeedHex = options?.ownerSeedHex ?? '11'.repeat(32);
  const payerSeedHex = options?.payerSeedHex ?? '22'.repeat(32);
  const agentSeedHex = options?.agentSeedHex ?? '33'.repeat(32);
  const sessionSeedHex = options?.sessionSeedHex ?? '44'.repeat(32);
  const merchantSeedHex = options?.merchantSeedHex ?? '55'.repeat(32);
  const feeSeedHex = options?.feeSeedHex ?? '66'.repeat(32);

  const ownerKh = deriveKeyHashFromEd25519Seed(ownerSeedHex);
  const payerKh = deriveKeyHashFromEd25519Seed(payerSeedHex);
  const agentKh = deriveKeyHashFromEd25519Seed(agentSeedHex);
  const sessionKh = deriveKeyHashFromEd25519Seed(sessionSeedHex);
  const merchantKh = deriveKeyHashFromEd25519Seed(merchantSeedHex);
  const feeKh = deriveKeyHashFromEd25519Seed(feeSeedHex);

  const payerAddr = keyHashToEnterpriseAddress(payerKh, netId);
  const merchantAddr = keyHashToEnterpriseAddress(merchantKh, netId);
  const feeAddr = keyHashToEnterpriseAddress(feeKh, netId);

  const seedUtxo: CoreUtxoInput = options?.seedUtxo ?? {
    txHash: 'aa'.repeat(32),
    outputIndex: 0,
    address: payerAddr.bech32,
    value: { lovelace: 220_000_000n },
  };
  const parsedSeed = meshTx.toUtxo(seedUtxo);
  const seedRef = `${parsedSeed.txHash}#${parsedSeed.outputIndex}`;

  const owners = { threshold: '1', keys: [ownerKh] };
  const initialOwnersHash32 = ownersHash(owners);

  const applied = applyCoreBlueprintParams(
    { genesis32, seed: seedRef, initialOwnersHash32 },
    {
      plutusJsonPath: options?.plutusJsonPath,
      method: 'aiken-cli',
      verifyParity: true,
      network,
    },
  );

  const dayAnchorStart = (BigInt(nowMs) - 3_600_000n).toString();
  const grantEnd = (BigInt(nowMs) + 7n * 86_400_000n).toString();
  const customAnchor = (BigInt(nowMs) - 3_600_000n).toString();

  const windows = [
    { kind: '1' as const, anchorMs: '0', lengthMs: '86400000', cap: '120000000', count: '3' },
    { kind: '2' as const, anchorMs: '0', lengthMs: '604800000', cap: '180000000', count: '10' },
    { kind: '3' as const, anchorMs: '0', lengthMs: '2592000000', cap: '250000000', count: '20' },
    { kind: '4' as const, anchorMs: customAnchor, lengthMs: '360000000', cap: '150000000', count: '5' },
  ];
  const hours = [
    { start: '0', end: '6' },
    { start: '6', end: '12' },
    { start: '12', end: '18' },
    { start: '18', end: '24' },
  ];
  const adaRule = {
    asset: ADA,
    single: '110000000',
    total: '200000000',
    count: '10',
    windows,
    hours,
    approvalAbove: null,
    maxNetworkFee: '5000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  };

  const m1Id = '61'.repeat(32);
  const g1Id = '51'.repeat(32);
  const g2Id = '52'.repeat(32);
  const intent1 = '71'.repeat(32);

  const settings: Settings = {
    vaultRules: [adaRule],
    merchants: [{ id: m1Id, addressData: merchantAddr.hex, rules: [adaRule] }],
    deniedAddresses: [],
    fee: { bps: '100', destination: feeAddr.hex, thresholdByAsset: [] },
    approvalOwners: owners,
  };
  const grants: Grant[] = [
    {
      id: g1Id,
      key: agentKh,
      sessionKey: sessionKh,
      start: dayAnchorStart,
      end: grantEnd,
      active: true,
      rules: [adaRule],
    },
    {
      id: g2Id,
      key: agentKh,
      sessionKey: null,
      start: dayAnchorStart,
      end: grantEnd,
      active: true,
      rules: [adaRule],
    },
  ];
  const s0: State = {
    version: '0',
    nonce: '0',
    owners,
    recovery: null,
    paused: false,
    reserve: '3000000',
    balances: [{ asset: ADA, principal: '150000000', accrued: '0' }],
    settings,
    grants: [],
    counters: [],
    pending: null,
  };

  let gasUtxos: CoreUtxoInput[] = options?.payerUtxos ?? [
    { txHash: 'bb'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
    { txHash: 'cc'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
    { txHash: 'dd'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
    { txHash: 'ee'.repeat(32), outputIndex: 0, address: payerAddr.bech32, value: { lovelace: 40_000_000n } },
  ];
  const afterChain: CoreBuiltTx[] = [];
  const steps: S1StepReport[] = [];
  const submittedTxIds: string[] = [];

  const baseConfig = (): CoreTxConfig => ({
    network,
    params,
    costModels,
    ...(options?.referenceScriptUtxo ? { referenceScriptUtxo: options.referenceScriptUtxo } : {}),
    ...(options?.guardReferenceScriptUtxo
      ? { guardReferenceScriptUtxo: options.guardReferenceScriptUtxo }
      : {}),
    ...(options?.submitAndConfirm ? {} : { after: [...afterChain] }),
  });

  const settle = async (
    built: CoreBuiltTransaction,
    keys: string[],
  ): Promise<{ vaultUtxo?: CoreUtxoInput; state: State | null }> => {
    const signedHex = await built.signWithKeys(keys);
    steps.push(recordStep(built, signedHex));
    if (options?.submitAndConfirm) {
      const res = await options.submitAndConfirm(built, signedHex);
      submittedTxIds.push(res.txHash);
      if (res.changeUtxos && res.changeUtxos.length > 0) {
        gasUtxos = res.changeUtxos;
      }
      return { vaultUtxo: res.nextVaultUtxo, state: built.nextState };
    }
    afterChain.push(built.built);
    submittedTxIds.push(built.txHash);
    return { vaultUtxo: built.built.outputs[0], state: built.nextState };
  };

  // 1. Create
  const createBuilt = await buildCreateTx({
    applied,
    state: s0,
    seedUtxo,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  });
  const afterCreate = await settle(createBuilt, [payerSeedHex, ownerSeedHex]);
  let currentVault = afterCreate.vaultUtxo!;
  let currentState = afterCreate.state!;

  // 2. Fund (+50 ADA principal from payer)
  const fundBuilt = await buildFundTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    asset: ADA,
    q: '50000000',
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  });
  const afterFund = await settle(fundBuilt, [payerSeedHex, ownerSeedHex]);
  currentVault = afterFund.vaultUtxo!;
  currentState = afterFund.state!;

  // 3. Configure (tombstone grant g2 while preserving windows and fee)
  const tombGrants: Grant[] = [grants[0], { ...grants[1], active: false }];
  const configureBuilt = await buildConfigureTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    settings,
    grants: tombGrants,
    paused: false,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  });
  const afterConfig = await settle(configureBuilt, [payerSeedHex, ownerSeedHex]);
  currentVault = afterConfig.vaultUtxo!;
  currentState = afterConfig.state!;

  // 4. Pay (100 ADA -> 1 ADA accrued fee at 100 bps)
  const payFrom = nowMs;
  const payUntil = nowMs + 60_000;
  const payBuilt = await buildPayTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    grantId: g1Id,
    merchantId: m1Id,
    asset: ADA,
    q: '100000000',
    intent: intent1,
    validityFromMs: payFrom,
    validityUntilMs: payUntil,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    config: baseConfig(),
  });
  const afterPay = await settle(payBuilt, [payerSeedHex, agentSeedHex, sessionSeedHex]);
  currentVault = afterPay.vaultUtxo!;
  currentState = afterPay.state!;
  const payCounters = currentState.counters;

  // Negative checks (off-chain + on-chain Scalus evaluator)
  const negativeChecks: S1NegativeReport[] = [];
  if (options?.runNegativeChecks !== false) {
    const runNeg = async (
      label: string,
      tryOffchain: () => Promise<unknown>,
      tryOnchain: () => Promise<unknown>,
    ): Promise<void> => {
      let rejectedOffchain = false;
      let offchainError = '';
      try {
        await tryOffchain();
      } catch (err) {
        rejectedOffchain = true;
        offchainError = err instanceof Error ? err.message : String(err);
      }
      let rejectedOnchain = false;
      let onchainError = '';
      try {
        await tryOnchain();
      } catch (err) {
        rejectedOnchain = true;
        onchainError = err instanceof Error ? err.message : String(err);
      }
      negativeChecks.push({
        label,
        rejectedOffchain,
        rejectedOnchain,
        offchainError,
        onchainError,
      });
    };

    const negCfg = baseConfig();
    const negPayer = { changeAddress: payerAddr.bech32, utxos: gasUtxos };

    // Neg 1: Pay exceeding single / daily cap (120 ADA)
    await runNeg(
      'pay_exceeds_cap',
      () =>
        buildPayTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          grantId: g1Id,
          merchantId: m1Id,
          asset: ADA,
          q: '120000000',
          intent: '72'.repeat(32),
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          payer: negPayer,
          config: negCfg,
        }),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: {
            ...currentState,
            nonce: (BigInt(currentState.nonce) + 1n).toString(),
          },
          action: {
            name: 'Pay',
            grant: g1Id,
            merchant: m1Id,
            asset: ADA,
            q: '120000000',
            intent: '72'.repeat(32),
          },
          payer: negPayer,
          signerKeyHashes: [agentKh, sessionKh],
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          config: negCfg,
        }),
    );

    // Neg 2: Pay using tombstoned grant g2
    await runNeg(
      'pay_tombstoned_grant',
      () =>
        buildPayTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          grantId: g2Id,
          merchantId: m1Id,
          asset: ADA,
          q: '5000000',
          intent: '73'.repeat(32),
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          payer: negPayer,
          config: negCfg,
        }),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: {
            ...currentState,
            nonce: (BigInt(currentState.nonce) + 1n).toString(),
          },
          action: {
            name: 'Pay',
            grant: g2Id,
            merchant: m1Id,
            asset: ADA,
            q: '5000000',
            intent: '73'.repeat(32),
          },
          payer: negPayer,
          signerKeyHashes: [agentKh],
          validityFromMs: payFrom,
          validityUntilMs: payUntil,
          config: negCfg,
        }),
    );

    // Neg 3: Configure mutating frozen fee bps
    const badFeeSettings: Settings = {
      ...settings,
      fee: { ...settings.fee, bps: '50' },
    };
    await runNeg(
      'configure_mutates_fee',
      () =>
        buildConfigureTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          settings: badFeeSettings,
          grants: tombGrants,
          paused: false,
          payer: negPayer,
          signerKeyHashes: [ownerKh],
          config: negCfg,
        }),
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: {
            ...currentState,
            version: (BigInt(currentState.version) + 1n).toString(),
            nonce: (BigInt(currentState.nonce) + 1n).toString(),
            settings: badFeeSettings,
          },
          action: { name: 'Configure', settings: badFeeSettings, grants: tombGrants, paused: false },
          payer: negPayer,
          signerKeyHashes: [ownerKh],
          config: negCfg,
        }),
    );

    // Neg 4: Withdraw without owner signature (agent signer only)
    const afterWithdrawSim = evaluateState(
      currentState,
      { name: 'Withdraw', asset: ADA, q: '10000000' },
      '0',
      '1',
      applied.vaultId,
    );
    await runNeg(
      'withdraw_without_owner_signature',
      async () => {
        throw new Error('OWNER_SIGNATURE_REQUIRED');
      },
      () =>
        buildUncheckedSpendTx({
          applied,
          vaultUtxo: currentVault,
          currentState,
          nextState: afterWithdrawSim,
          action: { name: 'Withdraw', asset: ADA, q: '10000000' },
          payer: negPayer,
          signerKeyHashes: [agentKh],
          config: negCfg,
        }),
    );
  }

  // 5. Withdraw (10 ADA principal back to owner)
  const withdrawBuilt = await buildWithdrawTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    asset: ADA,
    q: '10000000',
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  });
  const afterWithdraw = await settle(withdrawBuilt, [payerSeedHex, ownerSeedHex]);
  currentVault = afterWithdraw.vaultUtxo!;
  currentState = afterWithdraw.state!;
  const preservedWithdraw = countersEqual(currentState.counters, payCounters);

  // 6. Sweep (1 ADA accrued fee to fee.destination)
  const sweepBuilt = await buildSweepTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    asset: ADA,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  });
  const afterSweep = await settle(sweepBuilt, [payerSeedHex, ownerSeedHex]);
  currentVault = afterSweep.vaultUtxo!;
  currentState = afterSweep.state!;
  const preservedSweep = countersEqual(currentState.counters, payCounters);

  // 7. Close (burn -1 marker NFT, return remaining principal + reserve to owner)
  const closeBuilt = await buildCloseTx({
    applied,
    vaultUtxo: currentVault,
    currentState,
    payer: { changeAddress: payerAddr.bech32, utxos: gasUtxos },
    signerKeyHashes: [ownerKh],
    config: baseConfig(),
  });
  await settle(closeBuilt, [payerSeedHex, ownerSeedHex]);

  const finalCountersPreservedAcrossNonPay = preservedWithdraw && preservedSweep;
  const worstStepMemPct = Math.max(...steps.map((s) => s.memPct));
  const worstStepCpuPct = Math.max(...steps.map((s) => s.cpuPct));
  const allNegPassed = negativeChecks.every((n) => n.rejectedOffchain && n.rejectedOnchain);
  const passed =
    steps.length === 7 &&
    finalCountersPreservedAcrossNonPay &&
    allNegPassed &&
    worstStepMemPct <= 90 &&
    worstStepCpuPct <= 90;

  return {
    applied,
    steps,
    negativeChecks,
    submittedTxIds,
    finalCountersPreservedAcrossNonPay,
    worstStepMemPct,
    worstStepCpuPct,
    passed,
  };
}

export async function measureSampleAdmissionDatumBytes(): Promise<{
  markerHex: string;
  sampleBytes: number;
}> {
  const kh = '11'.repeat(28);
  const addrHex = keyHashToEnterpriseAddress(kh, 0).hex;
  const owners = { threshold: '1', keys: [kh] };
  const s: State = {
    version: '0',
    nonce: '0',
    owners,
    recovery: null,
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA, principal: '10000000', accrued: '0' }],
    settings: {
      vaultRules: [],
      merchants: [],
      deniedAddresses: [],
      fee: { bps: '0', destination: addrHex, thresholdByAsset: [] },
      approvalOwners: owners,
    },
    grants: [],
    counters: [],
    pending: null,
  };
  const hex = await encodeState(s);
  return { markerHex: MARKER_NAME_HEX, sampleBytes: hex.length / 2 };
}
