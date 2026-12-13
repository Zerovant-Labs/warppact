import { randomUUID } from 'node:crypto';
import { computeGenesisDigest, type EraParameters, type GenesisParameters, type ProviderAdapter, type ProviderUtxo, type createDualObserverProvider } from '../provider/index.ts';
import type { Action, Scope, State } from '@warppact/contracts-v2';
import {
  ADA_ASSET,
  createAssetRegistry,
  type AssetRegistry,
  type RegisteredAsset,
} from './accounting.ts';
import {
  createSettlementEngine,
  type BuiltSettlementResult,
  type DigestSigner,
  type SettlementEngine,
  type SettlementEngineConfig,
} from './builder.ts';
import {
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveVaultScriptRegistry,
  type CoreCodec,
  type LiveVaultScriptRegistry,
  type PolicyEvaluator,
  type VaultScriptDescriptor,
} from './contracts.ts';

export type LiveSettlementEngineOptions = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly genesisDigest?: string;
  readonly genesis: GenesisParameters;
  readonly era: EraParameters;
  readonly provider: ProviderAdapter;
  readonly dual?: ReturnType<typeof createDualObserverProvider> | null;
  readonly assets?: AssetRegistry;
  readonly registeredAssets?: readonly RegisteredAsset[];
  readonly scripts?: LiveVaultScriptRegistry;
  readonly core?: CoreCodec;
  readonly policy?: PolicyEvaluator;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly delegatePool?: SettlementEngineConfig['delegatePool'];
  readonly evaluator?: SettlementEngineConfig['evaluator'];
  readonly defaultScope?: Scope;
  readonly clock?: () => bigint;
  readonly maxStaleMs?: number;
  readonly minConfirmations?: bigint;
  readonly minFeeRefScriptCostPerByte?: number;
  readonly maxOwnerFee?: bigint;
  readonly maxOwnerCollateral?: bigint;
};

export type LiveSettlementBundle = {
  readonly engine: SettlementEngine;
  readonly core: CoreCodec;
  readonly policy: PolicyEvaluator;
  readonly scripts: LiveVaultScriptRegistry;
  readonly assets: AssetRegistry;
};

export function createLiveSettlementEngine(options: LiveSettlementEngineOptions): LiveSettlementBundle {
  const genesisDigest = options.genesisDigest ?? computeGenesisDigest(options.genesis);
  const core = options.core ?? createLiveCoreCodec();
  const policy = options.policy ?? createLivePolicyEvaluator();
  const scripts = options.scripts ?? createLiveVaultScriptRegistry();
  const assets =
    options.assets ??
    createAssetRegistry(options.registeredAssets ?? [], options.network, options.genesisHash);

  const engine = createSettlementEngine({
    network: options.network,
    genesisHash: options.genesisHash,
    genesisDigest,
    genesis: options.genesis,
    era: options.era,
    provider: options.provider,
    dual: options.dual,
    core,
    policy,
    scripts,
    assets,
    referenceScriptUtxo: options.referenceScriptUtxo,
    delegatePool: options.delegatePool,
    evaluator: options.evaluator,
    defaultScope: options.defaultScope,
    clock: options.clock,
    maxStaleMs: options.maxStaleMs,
    minConfirmations: options.minConfirmations,
    minFeeRefScriptCostPerByte: options.minFeeRefScriptCostPerByte,
    maxOwnerFee: options.maxOwnerFee,
    maxOwnerCollateral: options.maxOwnerCollateral,
  });

  return { engine, core, policy, scripts, assets };
}

export function buildVaultReferenceScriptUtxo(params: {
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly lovelace: string;
  readonly scriptHash: string;
  readonly block?: string | null;
  readonly slot?: string | null;
}): ProviderUtxo {
  return {
    ref: `${params.txHash}#${params.outputIndex}`,
    txHash: params.txHash,
    outputIndex: params.outputIndex,
    address: params.address,
    lovelace: params.lovelace,
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: params.scriptHash,
    block: params.block ?? null,
    slot: params.slot ?? null,
  };
}

export type S1SettlementStepSummary = {
  readonly action: Action['name'];
  readonly txId: string;
  readonly txBytes: number;
  readonly networkFee: string;
  readonly attachment: string;
  readonly collateral: string;
};

export type S1SettlementProbeOptions = {
  readonly engine: SettlementEngine;
  readonly scope: Scope;
  readonly descriptor: VaultScriptDescriptor;
  readonly initialState: State;
  readonly seedUtxo: ProviderUtxo;
  readonly ownerSigner: DigestSigner;
  readonly ownerAddress: string;
  readonly ownerFeeUtxos: () => Promise<readonly ProviderUtxo[]> | readonly ProviderUtxo[];
  readonly ownerCollateralUtxo: () => Promise<ProviderUtxo> | ProviderUtxo;
  readonly delegateSigner: DigestSigner;
  readonly delegateAddress: string;
  readonly delegateFeeUtxos: () => Promise<readonly ProviderUtxo[]> | readonly ProviderUtxo[];
  readonly delegateCollateralUtxo: () => Promise<ProviderUtxo> | ProviderUtxo;
  readonly configureAction?: Action;
  readonly fundUsdmAction?: Action;
  readonly payAdaIntent: {
    readonly org: string;
    readonly principal: string;
    readonly merchant: string;
    readonly q: string;
  };
  readonly payUsdmIntent?: {
    readonly org: string;
    readonly principal: string;
    readonly merchant: string;
    readonly asset: { readonly policy: string; readonly name: string };
    readonly q: string;
  };
  readonly sweepAsset?: { readonly policy: string; readonly name: string };
  readonly onConfirmedStep?: (step: S1SettlementStepSummary, built: BuiltSettlementResult) => Promise<void> | void;
};

export type S1SettlementProbeResult = {
  readonly descriptor: VaultScriptDescriptor;
  readonly steps: readonly S1SettlementStepSummary[];
  readonly txIds: readonly string[];
  readonly passed: boolean;
};

export async function runSettlementS1Probe(options: S1SettlementProbeOptions): Promise<S1SettlementProbeResult> {
  const steps: S1SettlementStepSummary[] = [];
  const txIds: string[] = [];

  const executeBuilt = async (
    built: BuiltSettlementResult,
    role: 'owner' | 'delegate',
    signer: DigestSigner
  ): Promise<string> => {
    const witness = await options.engine.signDraft(built.draft, { role, signer });
    const txId = await options.engine.submit(built.draft, witness);
    const obs = await options.engine.observeDetailed(txId);
    if (obs.status === 'failed' || obs.status === 'reconciliation-required') {
      throw new Error(`S1 step ${built.action.name} failed observation: ${obs.status} (${obs.reason ?? 'unknown'})`);
    }
    const summary: S1SettlementStepSummary = {
      action: built.action.name,
      txId,
      txBytes: built.unsignedTxHex.length / 2,
      networkFee: built.draft.preview.networkFee,
      attachment: built.draft.preview.attachment,
      collateral: built.draft.preview.collateral,
    };
    steps.push(summary);
    txIds.push(txId);
    if (options.onConfirmedStep) {
      await options.onConfirmedStep(summary, built);
    }
    return txId;
  };

  // 1. Create
  const createBuilt = await options.engine.buildAction({
    scope: options.scope,
    read: null,
    action: { name: 'Create' },
    feeUtxos: await options.ownerFeeUtxos(),
    collateralUtxo: await options.ownerCollateralUtxo(),
    changeAddress: options.ownerAddress,
    signerKeyHashes: [options.ownerSigner.keyHash],
    role: 'owner',
    seedUtxo: options.seedUtxo,
    initialState: options.initialState,
  });
  await executeBuilt(createBuilt, 'owner', options.ownerSigner);

  // 1b. Configure (grants / settings)
  if (options.configureAction) {
    const readCfg = await options.engine.read(options.scope);
    const cfgBuilt = await options.engine.buildAction({
      scope: options.scope,
      read: readCfg,
      action: options.configureAction,
      feeUtxos: await options.ownerFeeUtxos(),
      collateralUtxo: await options.ownerCollateralUtxo(),
      changeAddress: options.ownerAddress,
      signerKeyHashes: [options.ownerSigner.keyHash],
      role: 'owner',
    });
    await executeBuilt(cfgBuilt, 'owner', options.ownerSigner);
  }

  // 2. Fund (optional USDM token funding with token change)
  if (options.fundUsdmAction) {
    const readFund = await options.engine.read(options.scope);
    const fundBuilt = await options.engine.buildAction({
      scope: options.scope,
      read: readFund,
      action: options.fundUsdmAction,
      feeUtxos: await options.ownerFeeUtxos(),
      collateralUtxo: await options.ownerCollateralUtxo(),
      changeAddress: options.ownerAddress,
      signerKeyHashes: [options.ownerSigner.keyHash],
      role: 'owner',
    });
    await executeBuilt(fundBuilt, 'owner', options.ownerSigner);
  }

  // 3. Pay ADA
  const readPayAda = await options.engine.read(options.scope);
  const payAdaBuilt = await options.engine.buildPay(
    readPayAda,
    {
      key: randomUUID(),
      rail: 'direct',
      merchant: options.payAdaIntent.merchant,
      asset: ADA_ASSET,
      q: options.payAdaIntent.q,
      resource: null,
      quoteId: null,
    },
    {
      delegateFunds: {
        feeUtxos: await options.delegateFeeUtxos(),
        collateralUtxo: await options.delegateCollateralUtxo(),
        changeAddress: options.delegateAddress,
      },
    }
  );
  await executeBuilt(payAdaBuilt, 'delegate', options.delegateSigner);

  // 4. Pay USDM (if configured)
  if (options.payUsdmIntent) {
    const readPayUsdm = await options.engine.read(options.scope);
    const payUsdmBuilt = await options.engine.buildPay(
      readPayUsdm,
      {
        key: randomUUID(),
        rail: 'direct',
        merchant: options.payUsdmIntent.merchant,
        asset: options.payUsdmIntent.asset,
        q: options.payUsdmIntent.q,
        resource: null,
        quoteId: null,
      },
      {
        delegateFunds: {
          feeUtxos: await options.delegateFeeUtxos(),
          collateralUtxo: await options.delegateCollateralUtxo(),
          changeAddress: options.delegateAddress,
        },
      }
    );
    await executeBuilt(payUsdmBuilt, 'delegate', options.delegateSigner);
  }

  // 5. Sweep (if configured)
  if (options.sweepAsset) {
    const readSweep = await options.engine.read(options.scope);
    const sweepBuilt = await options.engine.buildAction({
      scope: options.scope,
      read: readSweep,
      action: { name: 'Sweep', asset: options.sweepAsset },
      feeUtxos: await options.ownerFeeUtxos(),
      collateralUtxo: await options.ownerCollateralUtxo(),
      changeAddress: options.ownerAddress,
      signerKeyHashes: [options.ownerSigner.keyHash],
      role: 'owner',
    });
    await executeBuilt(sweepBuilt, 'owner', options.ownerSigner);
  }

  // 6. Close (handles accrued < min-UTxO cleanly)
  const readClose = await options.engine.read(options.scope);
  const closeBuilt = await options.engine.buildAction({
    scope: options.scope,
    read: readClose,
    action: { name: 'Close' },
    feeUtxos: await options.ownerFeeUtxos(),
    collateralUtxo: await options.ownerCollateralUtxo(),
    changeAddress: options.ownerAddress,
    signerKeyHashes: [options.ownerSigner.keyHash],
    role: 'owner',
  });
  await executeBuilt(closeBuilt, 'owner', options.ownerSigner);

  return {
    descriptor: options.descriptor,
    steps,
    txIds,
    passed: steps.length >= 3,
  };
}
