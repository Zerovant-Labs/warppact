import { createRequire } from 'node:module';
import type { Action, Core, Policy, Scope, State } from '@warppact/contracts-v2';
import { action as parseAction, envelope as parseEnvelope } from '@warppact/contracts-v2';

type Envelope = ReturnType<typeof parseEnvelope>;
import type { TxBuilderOptions } from '@meshsdk/transaction';
import type { EraParameters, ExUnitEvaluation, ProviderAdapter, ProviderProtocolParameters, ProviderUtxo } from '../provider/index.ts';
import { slotToTimeMs } from '../provider/index.ts';
import {
  createCore,
  encodeAction as encodeCoreAction,
  encodeEnvelope as encodeCoreEnvelope,
  ownersHash as coreOwnersHash,
} from '../../../../../on-chain/lib/v2/core/index.ts';
import { applyCoreBlueprintParams, loadCoreGuard } from '../../../../../on-chain/lib/v2/core/tx-builder.ts';
import {
  createPolicy as createPolicyInstance,
  evaluateState as evaluatePolicyState,
  requiresApproval as policyRequiresApproval,
} from '../../../../../on-chain/lib/v2/policy/evaluator.ts';
import {
  MARKER_ASSET_NAME_HEX,
  MAX_PAY_INTERVAL_MS,
  MAX_UINT63,
  parseUint63,
} from './accounting.ts';
import { addressBech32ToHex, addressToPlutusDataCbor, parseAddress, requireVaultScriptAddress } from './address.ts';
import { SettlementError } from './errors.ts';

interface CstPlutusList {
  add(item: CstPlutusData): void;
}

interface CstConstrPlutusData {
  new (alternative: bigint, data: CstPlutusList): unknown;
}

interface CstPlutusData {
  toCbor(): string;
}

interface CstScript {
  hash(): { toString(): string };
}

interface CstModule {
  readonly PlutusList: new () => CstPlutusList;
  readonly ConstrPlutusData: new (alternative: bigint, data: CstPlutusList) => unknown;
  readonly PlutusData: {
    newConstrPlutusData(constr: unknown): CstPlutusData;
    newList(list: CstPlutusList): CstPlutusData;
    newInteger(value: bigint): CstPlutusData;
    newBytes(bytes: Uint8Array): CstPlutusData;
    fromCbor(hex: string): CstPlutusData;
  };
  readonly deserializePlutusScript: (code: string, version: 'V1' | 'V2' | 'V3') => CstScript;
}

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst') as CstModule;

const HASH28_RE = /^[0-9a-f]{56}$/;
const HASH32_RE = /^[0-9a-f]{64}$/;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})*$/;

export const ACTION_CONSTRUCTOR_INDEX: Readonly<Record<Action['name'], number>> = Object.freeze({
  Create: 0,
  Fund: 1,
  Configure: 2,
  Pay: 3,
  Withdraw: 4,
  Sweep: 5,
  Close: 6,
  Rotate: 7,
  Start: 8,
  Cancel: 9,
  Finish: 10,
  Allocate: 11,
});

export type EnvelopeInput = {
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease: string;
  readonly action: Action;
};

/**
 * Dependency-injected Core boundary (M03B wires on-chain/lib/v2/core/index.ts here).
 */
export interface CoreCodec extends Core {
  encodeAction?(act: Action): string | Promise<string>;
  encodeEnvelope?(env: EnvelopeInput): string | Promise<string>;
  ownersHash?(owners: State['owners']): string | Promise<string>;
}

/**
 * Dependency-injected Policy boundary (M04B wires on-chain/lib/v2/policy/evaluator.ts here).
 */
export interface PolicyEvaluator extends Policy {
  evaluateForAccount?(
    account: string,
    state: State,
    act: Action,
    lower: string,
    upper: string
  ): Promise<State> | State;
  requiresApproval?(state: State, act: Action): boolean | null | Promise<boolean | null>;
}

/**
 * `v2/guard`, the withdrawal script shared by all vaults. Create and Configure
 * run it next to the vault script; no other action does.
 */
export type SettingsGuardScript = {
  readonly scriptHash: string;
  readonly code: string;
  readonly version: 'V3';
  readonly referenceScriptUtxo?: ProviderUtxo;
};

export type VaultScriptDescriptor = {
  readonly account: string;
  readonly scriptHash: string;
  readonly scriptAddress: string;
  readonly scriptAddressHex: string;
  readonly markerAssetNameHex: string;
  readonly code: string;
  readonly version: 'V3';
  readonly genesis32: string;
  readonly seedRef: string;
  readonly initialOwnersHash32: string;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly settingsGuard?: SettingsGuardScript;
};

export interface LiveVaultScriptRegistry extends VaultScriptRegistry {
  register(descriptor: VaultScriptDescriptor): void;
  setReferenceScriptUtxo(account: string, referenceScriptUtxo: ProviderUtxo): void;
  setGuardReferenceScriptUtxo(referenceScriptUtxo: ProviderUtxo): void;
  deriveDescriptor(params: {
    readonly genesis32: string;
    readonly seedRef: string;
    readonly initialOwners: State['owners'];
    readonly network: 'preprod' | 'devnet';
    readonly referenceScriptUtxo?: ProviderUtxo;
  }): VaultScriptDescriptor;
}

export function createLiveCoreCodec(): CoreCodec {
  const instance = createCore();
  return {
    encode: (state: State) => instance.encode(state),
    decode: (datumHex: string) => instance.decode(datumHex),
    encodeAction: (act: Action) => encodeCoreAction(act),
    encodeEnvelope: (env: EnvelopeInput) => encodeCoreEnvelope(env),
    ownersHash: (owners: State['owners']) => coreOwnersHash(owners),
  };
}

export function createLivePolicyEvaluator(accountOrVaultId?: string): PolicyEvaluator {
  const base = createPolicyInstance(accountOrVaultId);
  return {
    evaluate: (state: State, act: Action, lower: string, upper: string) =>
      base.evaluate(state, act, lower, upper),
    evaluateForAccount: (account: string, state: State, act: Action, lower: string, upper: string) =>
      evaluatePolicyState(state, act, lower, upper, account),
    requiresApproval: (state: State, act: Action) => policyRequiresApproval(state, act),
  };
}

export function createLiveVaultScriptRegistry(options?: {
  readonly plutusJsonPath?: string;
  readonly method?: 'mesh-cst' | 'aiken-cli';
  readonly verifyParity?: boolean;
  readonly initialDescriptors?: readonly VaultScriptDescriptor[];
}): LiveVaultScriptRegistry {
  const byAccount = new Map<string, VaultScriptDescriptor>();
  let guardReferenceScriptUtxo: ProviderUtxo | undefined;

  const withGuardReference = (descriptor: VaultScriptDescriptor): VaultScriptDescriptor =>
    descriptor.settingsGuard && guardReferenceScriptUtxo
      ? {
          ...descriptor,
          settingsGuard: { ...descriptor.settingsGuard, referenceScriptUtxo: guardReferenceScriptUtxo },
        }
      : descriptor;

  const deriveDescriptor = (params: {
    readonly genesis32: string;
    readonly seedRef: string;
    readonly initialOwners: State['owners'];
    readonly network: 'preprod' | 'devnet';
    readonly referenceScriptUtxo?: ProviderUtxo;
  }): VaultScriptDescriptor => {
    const initialOwnersHash32 = coreOwnersHash(params.initialOwners);
    const applied = applyCoreBlueprintParams(
      {
        genesis32: params.genesis32,
        seed: params.seedRef,
        initialOwnersHash32,
      },
      {
        plutusJsonPath: options?.plutusJsonPath,
        method: options?.method ?? 'mesh-cst',
        verifyParity: options?.verifyParity ?? false,
        network: params.network === 'preprod' ? 'preprod' : 'preview',
      }
    );
    const descriptor: VaultScriptDescriptor = {
      account: applied.scriptHash,
      scriptHash: applied.scriptHash,
      scriptAddress: applied.enterpriseAddress,
      scriptAddressHex: addressBech32ToHex(applied.enterpriseAddress),
      markerAssetNameHex: MARKER_ASSET_NAME_HEX,
      code: applied.compiledCode,
      version: 'V3',
      genesis32: params.genesis32,
      seedRef: params.seedRef,
      initialOwnersHash32,
      ...(params.referenceScriptUtxo ? { referenceScriptUtxo: params.referenceScriptUtxo } : {}),
      settingsGuard: {
        scriptHash: applied.guard.scriptHash,
        code: applied.guard.compiledCode,
        version: 'V3',
      },
    };
    byAccount.set(descriptor.account, descriptor);
    return withGuardReference(descriptor);
  };

  const register = (descriptor: VaultScriptDescriptor): void => {
    const verified = verifyVaultScriptDescriptor(descriptor, descriptor.account, descriptor.genesis32);
    byAccount.set(verified.account, verified);
  };

  if (options?.initialDescriptors) {
    for (const d of options.initialDescriptors) {
      register(d);
    }
  }

  return {
    deriveDescriptor,
    register,
    setReferenceScriptUtxo(account: string, referenceScriptUtxo: ProviderUtxo): void {
      const existing = byAccount.get(account);
      if (!existing) {
        throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `No descriptor registered for ${account}`);
      }
      if (referenceScriptUtxo.referenceScriptHash !== existing.scriptHash) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          'Reference script UTxO hash does not match vault scriptHash'
        );
      }
      byAccount.set(account, { ...existing, referenceScriptUtxo });
    },
    setGuardReferenceScriptUtxo(referenceScriptUtxo: ProviderUtxo): void {
      if (referenceScriptUtxo.referenceScriptHash !== loadCoreGuard(options?.plutusJsonPath).scriptHash) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          'Reference script UTxO hash does not match the v2/guard script'
        );
      }
      guardReferenceScriptUtxo = referenceScriptUtxo;
    },
    resolveVaultScript(scope: Scope): VaultScriptDescriptor {
      const found = byAccount.get(scope.account);
      if (!found) {
        throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Vault script descriptor not registered for ${scope.account}`);
      }
      return withGuardReference(found);
    },
    resolveCreateScript(params): VaultScriptDescriptor {
      return deriveDescriptor(params);
    },
  };
}

export interface VaultScriptRegistry {
  resolveVaultScript(scope: Scope): Promise<VaultScriptDescriptor> | VaultScriptDescriptor;
  resolveCreateScript?(params: {
    readonly genesis32: string;
    readonly seedRef: string;
    readonly initialOwners: State['owners'];
    readonly network: 'preprod' | 'devnet';
  }): Promise<VaultScriptDescriptor> | VaultScriptDescriptor;
}

export type MeshProtocolParams = NonNullable<TxBuilderOptions['params']>;
export type MeshEvaluator = NonNullable<TxBuilderOptions['evaluator']>;

function pdConstr(tag: number, fields: CstPlutusData[]): CstPlutusData {
  const list = new cst.PlutusList();
  for (const field of fields) {
    list.add(field);
  }
  return cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(BigInt(tag), list));
}

function pdList(items: CstPlutusData[]): CstPlutusData {
  const list = new cst.PlutusList();
  for (const item of items) {
    list.add(item);
  }
  return cst.PlutusData.newList(list);
}

function pdInt(value: string | bigint): CstPlutusData {
  const n = parseUint63(value, 'plutusInt');
  return cst.PlutusData.newInteger(n);
}

function pdBytes(hex: string): CstPlutusData {
  if (!EVEN_HEX_RE.test(hex)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Expected even lowercase hex byte string');
  }
  return cst.PlutusData.newBytes(Buffer.from(hex, 'hex'));
}

function pdBool(value: boolean): CstPlutusData {
  return pdConstr(value ? 1 : 0, []);
}

function pdOption<T>(value: T | null, encodeItem: (item: T) => CstPlutusData): CstPlutusData {
  return value === null ? pdConstr(1, []) : pdConstr(0, [encodeItem(value)]);
}

function pdAddress(address: string): CstPlutusData {
  const cborHex = addressToPlutusDataCbor(address, 0);
  return cst.PlutusData.fromCbor(cborHex);
}

function pdAsset(asset: State['balances'][number]['asset']): CstPlutusData {
  return pdConstr(0, [pdBytes(asset.policy), pdBytes(asset.name)]);
}

function pdOwners(owners: State['owners']): CstPlutusData {
  return pdConstr(0, [pdInt(owners.threshold), pdList(owners.keys.map(pdBytes))]);
}

function pdRecovery(recovery: NonNullable<State['recovery']>): CstPlutusData {
  return pdConstr(0, [pdOwners(recovery.owners), pdInt(recovery.delayMs)]);
}

function pdWindow(w: State['settings']['vaultRules'][number]['windows'][number]): CstPlutusData {
  return pdConstr(0, [
    pdInt(w.kind),
    pdInt(w.anchorMs),
    pdInt(w.lengthMs),
    pdOption(w.cap, pdInt),
    pdOption(w.count, pdInt),
  ]);
}

function pdHourSpan(h: State['settings']['vaultRules'][number]['hours'][number]): CstPlutusData {
  return pdConstr(0, [pdInt(h.start), pdInt(h.end)]);
}

function pdRule(r: State['settings']['vaultRules'][number]): CstPlutusData {
  return pdConstr(0, [
    pdAsset(r.asset),
    pdOption(r.single, pdInt),
    pdOption(r.total, pdInt),
    pdOption(r.count, pdInt),
    pdList(r.windows.map(pdWindow)),
    pdList(r.hours.map(pdHourSpan)),
    pdOption(r.approvalAbove, pdInt),
    pdInt(r.maxNetworkFee),
    pdInt(r.maxAttachment),
    pdInt(r.maxCollateral),
  ]);
}

function pdSettings(s: State['settings']): CstPlutusData {
  return pdConstr(0, [
    pdList(s.vaultRules.map(pdRule)),
    pdList(
      s.merchants.map(m => pdConstr(0, [pdBytes(m.id), pdAddress(m.addressData), pdList(m.rules.map(pdRule))]))
    ),
    pdList(s.deniedAddresses.map(pdAddress)),
    pdConstr(0, [
      pdInt(s.fee.bps),
      pdAddress(s.fee.destination),
      pdList(s.fee.thresholdByAsset.map(t => pdConstr(0, [pdAsset(t.asset), pdInt(t.threshold)]))),
    ]),
    pdOwners(s.approvalOwners),
  ]);
}

function pdGrant(g: State['grants'][number]): CstPlutusData {
  return pdConstr(0, [
    pdBytes(g.id),
    pdBytes(g.key),
    pdOption(g.sessionKey, pdBytes),
    pdInt(g.start),
    pdInt(g.end),
    pdBool(g.active),
    pdList(g.rules.map(pdRule)),
  ]);
}

function encodeActionFallback(input: Action): CstPlutusData {
  const act = parseAction(input);
  switch (act.name) {
    case 'Create':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Create, []);
    case 'Fund':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Fund, [pdAsset(act.asset), pdInt(act.q)]);
    case 'Configure':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Configure, [
        pdSettings(act.settings),
        pdList(act.grants.map(pdGrant)),
        pdBool(act.paused),
      ]);
    case 'Pay':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Pay, [
        pdBytes(act.grant),
        pdBytes(act.merchant),
        pdAsset(act.asset),
        pdInt(act.q),
        pdBytes(act.intent),
      ]);
    case 'Withdraw':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Withdraw, [pdAsset(act.asset), pdInt(act.q)]);
    case 'Sweep':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Sweep, [pdAsset(act.asset)]);
    case 'Close':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Close, []);
    case 'Rotate':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Rotate, [
        pdOwners(act.owners),
        pdOption(act.recovery, pdRecovery),
      ]);
    case 'Start':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Start, [pdOwners(act.newOwners)]);
    case 'Cancel':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Cancel, []);
    case 'Finish':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Finish, []);
    case 'Allocate':
      return pdConstr(ACTION_CONSTRUCTOR_INDEX.Allocate, [
        pdAddress(act.targetAddress),
        pdBytes(act.datumHash),
        pdAsset(act.asset),
        pdInt(act.q),
      ]);
  }
}

export async function encodeActionCbor(core: CoreCodec, action: Action): Promise<string> {
  if (typeof core.encodeAction === 'function') {
    return (await core.encodeAction(action)).toLowerCase();
  }
  return encodeActionFallback(action).toCbor().toLowerCase();
}

export async function encodeEnvelopeCbor(core: CoreCodec, env: EnvelopeInput): Promise<string> {
  const checked: Envelope = parseEnvelope(env);
  if (typeof core.encodeEnvelope === 'function') {
    return (await core.encodeEnvelope(checked)).toLowerCase();
  }
  const [txId, idx] = checked.ref.split('#');
  const outRef = pdConstr(0, [pdBytes(txId), pdInt(idx)]);
  return pdConstr(0, [
    outRef,
    pdInt(checked.version),
    pdInt(checked.nonce),
    pdInt(checked.reserveIncrease),
    encodeActionFallback(checked.action),
  ])
    .toCbor()
    .toLowerCase();
}

export function verifyVaultScriptDescriptor(
  desc: VaultScriptDescriptor,
  expectedAccount: string,
  expectedGenesis32: string
): VaultScriptDescriptor {
  if (!HASH28_RE.test(expectedAccount) || !HASH28_RE.test(desc.scriptHash)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Invalid 28-byte vault script hash');
  }
  if (desc.account !== expectedAccount || desc.scriptHash !== expectedAccount) {
    throw new SettlementError(
      'SCOPE',
      'SCRIPT_IDENTITY_MISMATCH',
      'Resolved script descriptor account does not match scope account'
    );
  }
  if (!HASH32_RE.test(expectedGenesis32) || desc.genesis32 !== expectedGenesis32) {
    throw new SettlementError(
      'SCOPE',
      'GENESIS_MISMATCH',
      'Resolved script descriptor genesis32 does not match runtime genesis'
    );
  }
  if (desc.version !== 'V3' || desc.markerAssetNameHex !== MARKER_ASSET_NAME_HEX) {
    throw new SettlementError(
      'INVALID',
      'SCRIPT_IDENTITY_MISMATCH',
      'Vault script must be Plutus V3 with WP2 marker (575032)'
    );
  }
  if (typeof desc.code !== 'string' || !EVEN_HEX_RE.test(desc.code) || desc.code.length === 0) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Missing compiled Plutus V3 script bytes');
  }
  let computedHash: string;
  try {
    computedHash = cst.deserializePlutusScript(desc.code, 'V3').hash().toString().toLowerCase();
  } catch {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Invalid Plutus V3 script CBOR');
  }
  if (computedHash !== desc.scriptHash) {
    throw new SettlementError(
      'SCOPE',
      'SCRIPT_IDENTITY_MISMATCH',
      `Compiled script hash ${computedHash} differs from expected ${desc.scriptHash}`
    );
  }
  const canonicalAddr = requireVaultScriptAddress(desc.scriptAddress, desc.scriptHash, 0);
  if (canonicalAddr.hex !== desc.scriptAddressHex.toLowerCase()) {
    throw new SettlementError(
      'SCOPE',
      'SCRIPT_IDENTITY_MISMATCH',
      'Script descriptor address hex does not match derived enterprise script address'
    );
  }
  return {
    ...desc,
    scriptAddress: canonicalAddr.bech32,
    scriptAddressHex: canonicalAddr.hex,
  };
}

export function toMeshProtocolParams(
  params: ProviderProtocolParameters,
  minFeeRefScriptCostPerByte = 15
): { readonly params: MeshProtocolParams; readonly costModels: number[][] } {
  const maxValSize = Number(params.maxValSize);
  const coinsPerUtxoSize = Number(params.coinsPerUtxoSize);
  const maxTxExMemBig = parseUint63(params.maxTxExMem, 'maxTxExMem');
  const maxTxExStepsBig = parseUint63(params.maxTxExSteps, 'maxTxExSteps');
  if (
    !Number.isSafeInteger(params.minFeeA) ||
    params.minFeeA < 0 ||
    !Number.isSafeInteger(params.minFeeB) ||
    params.minFeeB < 0 ||
    !Number.isSafeInteger(params.maxTxSize) ||
    params.maxTxSize <= 0 ||
    !Number.isSafeInteger(maxValSize) ||
    maxValSize <= 0 ||
    !Number.isSafeInteger(coinsPerUtxoSize) ||
    coinsPerUtxoSize <= 0 ||
    !Number.isSafeInteger(params.collateralPercent) ||
    params.collateralPercent <= 0 ||
    !Number.isSafeInteger(params.maxCollateralInputs) ||
    params.maxCollateralInputs <= 0 ||
    !Number.isFinite(params.priceMem) ||
    params.priceMem < 0 ||
    !Number.isFinite(params.priceStep) ||
    params.priceStep < 0 ||
    maxTxExMemBig <= 0n ||
    maxTxExStepsBig <= 0n
  ) {
    throw new SettlementError('INVALID', 'PROVIDER_UNAVAILABLE', 'Invalid protocol parameters from provider');
  }
  const v1 = Array.isArray(params.costModels.PlutusV1) ? [...params.costModels.PlutusV1] : [];
  const v2 = Array.isArray(params.costModels.PlutusV2) ? [...params.costModels.PlutusV2] : [];
  const v3 = Array.isArray(params.costModels.PlutusV3) ? [...params.costModels.PlutusV3] : [];
  if (v3.length === 0) {
    throw new SettlementError('INVALID', 'PROVIDER_UNAVAILABLE', 'PlutusV3 cost model is required');
  }
  return {
    params: {
      epoch: params.epoch,
      minFeeA: params.minFeeA,
      minFeeB: params.minFeeB,
      maxTxSize: params.maxTxSize,
      maxValSize,
      coinsPerUtxoSize,
      collateralPercent: params.collateralPercent,
      maxCollateralInputs: params.maxCollateralInputs,
      priceMem: params.priceMem,
      priceStep: params.priceStep,
      maxTxExMem: maxTxExMemBig.toString(),
      maxTxExSteps: maxTxExStepsBig.toString(),
      maxBlockSize: 90_112,
      maxBlockHeaderSize: 1_100,
      decentralisation: 0,
      minPoolCost: '340000000',
      maxBlockExMem: '62000000',
      maxBlockExSteps: '20000000000',
      minFeeRefScriptCostPerByte,
      keyDeposit: 2_000_000,
      poolDeposit: 500_000_000,
    },
    costModels: [v1, v2, v3],
  };
}

export function toMeshNetworkInput(
  network: 'preprod' | 'devnet',
  era: EraParameters,
  epochLength: number,
  networkMagic: number
): TxBuilderOptions['network'] {
  if (network === 'preprod') {
    return 'preprod';
  }
  return {
    name: 'devnet',
    networkId: 0,
    magic: networkMagic,
    slotConfig: {
      zeroTime: Number(era.zeroTimeMs),
      zeroSlot: Number(era.zeroSlot),
      slotLength: Number(era.slotLengthMs),
      startEpoch: 0,
      epochLength,
    },
  };
}

export function createSettlementEvaluator(
  provider: Pick<ProviderAdapter, 'evaluateTx'> | null,
  explicitEvaluator?: TxBuilderOptions['evaluator']
): TxBuilderOptions['evaluator'] {
  if (explicitEvaluator !== undefined) {
    return explicitEvaluator;
  }
  if (!provider || typeof provider.evaluateTx !== 'function') {
    return undefined;
  }
  return {
    evaluateTx: async (txCborHex: string) => {
      const units: readonly ExUnitEvaluation[] = await provider.evaluateTx!(txCborHex);
      return units.map(u => ({
        tag: u.tag,
        index: u.index,
        budget: { mem: u.mem, steps: u.steps },
      }));
    },
  };
}

export type ValidityBounds = {
  readonly fromSlot: bigint;
  readonly untilSlot: bigint;
  readonly lowerMs: bigint;
  readonly upperMs: bigint;
};

export function computeValidityWindow(options: {
  readonly era: EraParameters;
  readonly tipSlot: bigint;
  readonly nowMs: bigint;
  readonly expiryMs: bigint | null;
  readonly maxIntervalMs?: bigint;
}): ValidityBounds {
  const zeroTime = parseUint63(options.era.zeroTimeMs, 'era.zeroTimeMs');
  const zeroSlot = parseUint63(options.era.zeroSlot, 'era.zeroSlot');
  const slotLen = parseUint63(options.era.slotLengthMs, 'era.slotLengthMs');
  const ttlSlots = parseUint63(options.era.ttlSlots, 'era.ttlSlots');
  const maxInterval = options.maxIntervalMs ?? MAX_PAY_INTERVAL_MS;
  if (slotLen <= 0n || ttlSlots <= 0n || ttlSlots * slotLen > maxInterval || options.nowMs < zeroTime) {
    throw new SettlementError('INVALID', 'STALE_STATE', 'Invalid era timing profile or clock precedes genesis');
  }
  const clockSlot = zeroSlot + (options.nowMs - zeroTime) / slotLen;
  if (options.tipSlot > clockSlot + 1n || clockSlot > options.tipSlot + ttlSlots) {
    throw new SettlementError('STALE', 'STALE_STATE', 'Local clock and chain tip diverge beyond ttl bounds', true);
  }
  const fromSlot = options.tipSlot > clockSlot ? options.tipSlot : clockSlot;
  let untilSlot = fromSlot + ttlSlots;
  if (options.expiryMs !== null) {
    if (options.expiryMs <= zeroTime) {
      throw new SettlementError('STALE', 'STALE_STATE', 'Mandate expiry precedes era start');
    }
    const maxSlotBeforeExpiry = zeroSlot + (options.expiryMs - zeroTime) / slotLen;
    if (maxSlotBeforeExpiry < untilSlot) {
      untilSlot = maxSlotBeforeExpiry;
    }
  }
  if (untilSlot <= fromSlot) {
    throw new SettlementError('STALE', 'STALE_STATE', 'No bounded validity window remains before expiry');
  }
  const lowerMs = BigInt(slotToTimeMs(fromSlot.toString(), options.era));
  const upperMs = BigInt(slotToTimeMs(untilSlot.toString(), options.era));
  if (upperMs <= lowerMs || upperMs - lowerMs > maxInterval || upperMs > MAX_UINT63) {
    throw new SettlementError('STALE', 'STALE_STATE', 'Computed validity interval exceeds 120s limit');
  }
  return { fromSlot, untilSlot, lowerMs, upperMs };
}
