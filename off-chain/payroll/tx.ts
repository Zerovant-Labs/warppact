import { readFileSync } from 'node:fs';
import { createHash, sign as ed25519Sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lock as parseLock } from '../../shared/v2/index.ts';
import type { Claim, Draft, Lock } from '../../shared/v2/index.ts';
import {
  encodeClaimActionPlutusDataHex,
  encodeLockPlutusDataHex,
  encodeMintLockActionPlutusDataHex,
  lockDatumHash,
} from './cbor.ts';
import {
  deriveCardanoKeyHash,
  verifyContractorConsentBeforeFunding,
  verifyReinvestIntent,
} from './consent.ts';
import type {
  ContractorConsentPayload,
  CoseVerifier,
  ReinvestIntentPayload,
  SignatureProof,
} from './consent.ts';
import {
  assertAmount,
  assertHex56,
  assertHex64,
  blake2bHex,
  canonicalJson,
  failPayroll,
} from './errors.ts';
import type { Asset } from './errors.ts';
import {
  ADA_ASSET,
  assertWellFormedLock,
  assetEqual,
  evaluatePayrollTransition,
  LOCK_NFT_NAME_HEX,
  MAX_UINT,
} from './vesting.ts';

export const PAYROLL_VALIDATOR_TITLES = [
  'v2/payroll.payroll.mint',
  'v2/payroll.payroll.spend',
  'v2/payroll.payroll.else',
] as const;

export type NetworkKind = 'preprod' | 'devnet' | 'mainnet';

export type SlotConfig = {
  readonly zeroTime: number;
  readonly zeroSlot: number;
  readonly slotLength: number;
  readonly startEpoch?: number;
  readonly epochLength?: number;
};

export type ProtocolParametersLike = {
  readonly minFeeA: number;
  readonly minFeeB: number;
  readonly minPoolCost: string;
  readonly keyDeposit: string;
  readonly poolDeposit: string;
  readonly maxTxSize: number;
  readonly maxValSize: number;
  readonly coinsPerUtxoSize: string;
  readonly collateralPercent: number;
  readonly maxCollateralInputs: number;
  readonly priceMem: number;
  readonly priceStep: number;
  readonly maxTxExMem: string;
  readonly maxTxExSteps: string;
  readonly [key: string]: unknown;
};

export type RedeemerBudgetEval = {
  readonly tag: 'SPEND' | 'MINT' | 'CERT' | 'REWARD' | 'VOTE' | 'PROPOSE';
  readonly index: number;
  readonly budget: { readonly mem: number; readonly steps: number };
};

export type TxEvaluatorPort = {
  evaluateTx(txHex: string): Promise<RedeemerBudgetEval[]>;
};

export type PayrollChainEnv = {
  readonly networkName: NetworkKind;
  readonly networkConfig: unknown;
  readonly slotConfig: SlotConfig;
  readonly params: ProtocolParametersLike;
  readonly costModels: readonly [readonly number[], readonly number[], readonly number[]];
  readonly evaluator: TxEvaluatorPort;
  readonly maxFeeLovelace?: bigint;
};

export type MeshUtxoLike = {
  readonly input: { readonly txHash: string; readonly outputIndex: number };
  readonly output: {
    readonly address: string;
    readonly amount: ReadonlyArray<{ readonly unit: string; readonly quantity: string }>;
    readonly plutusData?: string;
    readonly dataHash?: string;
    readonly scriptRef?: string;
  };
};

export type PlutusValidatorEntry = {
  readonly title: string;
  readonly compiledCode: string;
  readonly hash: string;
  readonly parameters?: ReadonlyArray<{ readonly title: string }>;
};

export type PlutusBlueprintJson = {
  readonly preamble?: {
    readonly plutusVersion?: string;
  };
  readonly validators: ReadonlyArray<PlutusValidatorEntry>;
  readonly definitions?: Readonly<Record<string, unknown>>;
};

export type PayrollBlueprint = {
  readonly compiledCode: string;
  readonly unappliedHash: string;
  readonly blueprintSha256: string;
  readonly plutusVersion: 'V3';
};

export type PayrollScriptInstance = {
  readonly genesis32: string;
  readonly seedTxHash: string;
  readonly seedOutputIndex: number;
  readonly seedRef: string;
  readonly scriptCode: string;
  readonly scriptHash: string;
  readonly policyId: string;
  readonly lockUnit: string;
  readonly lockAddress: string;
  readonly lockAddressHex: string;
  readonly networkId: 0 | 1;
};

export type Ed25519KeySigner = {
  readonly keyHash: string;
  readonly publicKeyHex: string;
  readonly signHashHex: (bodyHashHex: string) => string;
};

export type ConsentVerificationInput = {
  readonly network: string;
  readonly consent: ContractorConsentPayload | unknown;
  readonly proof: SignatureProof | unknown;
  readonly nowMs: string;
  readonly expectedStateVersion?: string;
  readonly usedNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
};

export type ReferenceScriptSpec = {
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly lovelace: string;
  readonly scriptCode: string;
};

export type BuiltPayrollDraft = {
  readonly kind: 'CreateLock' | 'CoreAllocateCreateLock' | 'Claim' | 'FinalClaim' | 'Complete' | 'Reinvest';
  readonly draft: Draft;
  readonly txHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly lock: Lock;
  readonly nextLock: Lock | null;
  readonly lockInputRef: string | null;
  readonly nextLockRef: string | null;
  readonly lockAddress: string;
  readonly lockAddressHex: string;
  readonly scriptHash: string;
  readonly lockUnit: string;
  readonly datumHex: string;
  readonly datumHash: string;
  readonly requiredSigners: readonly string[];
  readonly validAfterSlot: number | null;
  readonly validUntilSlot: number | null;
  readonly effectiveLowerMs: string | null;
};

type CstUtxoCore = {
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly value: Readonly<Record<string, bigint>>;
  readonly datum?:
    | { readonly type: 'inline'; readonly data: { readonly type: 'CBOR'; readonly content: string } }
    | { readonly type: 'hash'; readonly hash: string };
  readonly script?: unknown;
};

type MeshCoreModule = {
  TxBuilder: new (options: {
    network: unknown;
    params?: unknown;
    costModels?: unknown;
    evaluator?: { evaluateTx(txHex: string): Promise<RedeemerBudgetEval[]> };
  }) => {
    network: { name: string; networkId: number };
    timeAt(slot: number): number;
    build(
      parts: unknown[],
      options: {
        payer: { changeAddress: string; utxos: unknown[] };
        canSelect: () => boolean;
        topUpCollateral: boolean;
        collateralReturn: boolean;
        fee?: bigint;
      },
    ): Promise<{ tx: string; txHash: string; fee: bigint }>;
    fromCbor(
      txHex: string,
      options: { knownUtxos: CstUtxoCore[] },
    ): Promise<{ fee: bigint; prototype: unknown }>;
  };
  spend: {
    pubKey(args: { utxo: CstUtxoCore }): unknown;
    plutus(args: {
      utxo: CstUtxoCore;
      script:
        | { code: string; version: 'V3' }
        | { reference: CstUtxoCore };
      redeemer: { data: { type: 'CBOR'; content: string } };
    }): unknown;
  };
  mint: {
    plutus(args: {
      script:
        | { code: string; version: 'V3' }
        | { reference: CstUtxoCore };
      assets: Readonly<Record<string, bigint>>;
      redeemer: { data: { type: 'CBOR'; content: string } };
    }): unknown;
  };
  output(args: {
    address: string;
    value: Readonly<Record<string, bigint>>;
    datum?: { type: 'inline'; data: { type: 'CBOR'; content: string } };
    label?: string;
  }): unknown;
  collateral(args: { utxo: CstUtxoCore }): unknown;
  collateralReturn(args: { address: string }): unknown;
  guard: { pubKey(args: { keyHash: string }): unknown };
  validity(args: { invalidBefore?: number; invalidHereafter?: number }): unknown;
  minCoin(outputPart: unknown, params: unknown): bigint;
  minFee(prototype: unknown, options: { params: unknown; vkeyWitnesses: number; inputs: CstUtxoCore[] }): bigint;
  toUtxo(input: MeshUtxoLike | CstUtxoCore | string): CstUtxoCore;
  addWitnesses(txHex: string, ...witnessSets: string[]): Promise<string>;
  networkConfig(name: 'preprod' | 'preview' | 'mainnet'): unknown;
  customNetwork(options: {
    name: string;
    networkId: number;
    magic?: number;
    systemStart: number | string | Date;
    slotLengthMs: number;
    zeroSlot?: number;
    epochLength?: number;
  }): unknown;
  DEFAULT_PROTOCOL_PARAMETERS: ProtocolParametersLike;
  DEFAULT_V1_COST_MODEL_LIST: readonly number[];
  DEFAULT_V2_COST_MODEL_LIST: readonly number[];
  DEFAULT_V3_COST_MODEL_LIST: readonly number[];
  SLOT_CONFIG_NETWORK: {
    readonly preprod: SlotConfig;
    readonly mainnet: SlotConfig;
  };
};

type MeshCstModule = {
  CborWriter: new () => {
    writeByteString(bytes: Uint8Array): void;
    writeInt(value: number | bigint): void;
    encodeAsHex(): string;
  };
  HexBlob: (hex: string) => string;
  PlutusV3Script: {
    fromCbor(hex: string): { hash(): { toString(): string } };
  };
  applyParamsToScript(compiledCode: string, params: string[], type: 'CBOR'): string;
  scriptHashToBech32(scriptHash: string, stakeKeyHash: string | undefined, networkId: number): string;
  EnterpriseAddress: {
    fromCredentials(
      networkId: number,
      payment: { type: 0 | 1; hash: string },
    ): { toAddress(): { toBech32(): string; toBytes(): string } };
  };
  Address: {
    fromBech32(bech32: string): {
      toBytes(): string;
      getProps(): { networkId: number; paymentPart?: { type: number; hash: string }; delegationPart?: unknown };
    };
    fromBytes(hexBytes: string): {
      toBech32(): string;
      toBytes(): string;
      getProps(): { networkId: number; paymentPart?: { type: number; hash: string }; delegationPart?: unknown };
    };
  };
  deserializeTx(txHex: string): {
    getId(): { toString(): string };
    body(): {
      toCbor(): string;
      inputs(): { values(): Array<{ transactionId(): { toString(): string }; index(): number }> };
      outputs(): Array<{
        address(): { toBech32(): string; toBytes(): string };
      }>;
      fee(): bigint;
      requiredSigners(): unknown;
    };
    witnessSet(): {
      vkeys(): { values(): unknown[] } | undefined;
      setVkeys(vkeys: unknown): void;
    };
  };
  TransactionWitnessSet: new () => {
    setVkeys(vkeys: unknown): void;
    toCbor(): string;
  };
  CborSet: {
    fromCore(items: unknown[], fromCoreFn: unknown): unknown;
  };
  VkeyWitness: {
    fromCore: unknown;
  };
};

const require = createRequire(import.meta.url);
const meshCore = require('@meshsdk/core') as MeshCoreModule;
const meshCst = require('@meshsdk/core-cst') as MeshCstModule;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUTUS_JSON_PATH = path.resolve(MODULE_DIR, '../../on-chain/plutus.json');

const LOWER_HEX_EVEN = /^(?:[0-9a-f]{2})*$/;

function isAda(asset: Asset): boolean {
  return assetEqual(asset, ADA_ASSET);
}

function encodeByteArrayParamCbor(hex: string, field: string): string {
  const clean = hex.toLowerCase();
  if (!LOWER_HEX_EVEN.test(clean) || clean.length === 0) {
    failPayroll('INVALID', 'INVALID_PARAM', `${field} must be non-empty even lowercase hex`);
  }
  const writer = new meshCst.CborWriter();
  writer.writeByteString(Buffer.from(clean, 'hex'));
  return writer.encodeAsHex().toLowerCase();
}

export function encodeOutputReferenceParamCbor(txHashHex: string, outputIndex: number | bigint | string): string {
  const txId = assertHex64(txHashHex, 'seed.txHash');
  const idx = typeof outputIndex === 'bigint'
    ? outputIndex
    : typeof outputIndex === 'number'
      ? (Number.isSafeInteger(outputIndex)
          ? BigInt(outputIndex)
          : failPayroll('INVALID', 'INVALID_PARAM', 'seed.outputIndex must be a safe integer'))
      : BigInt(assertAmount(outputIndex, 'seed.outputIndex'));
  if (idx < 0n || idx > MAX_UINT) {
    failPayroll('INVALID', 'INVALID_PARAM', 'seed.outputIndex out of uint63 range');
  }
  const idxWriter = new meshCst.CborWriter();
  idxWriter.writeInt(idx);
  const idxHex = idxWriter.encodeAsHex().toLowerCase();
  return `d8799f5820${txId}${idxHex}ff`;
}

export function loadPayrollBlueprint(plutusJsonPath: string = DEFAULT_PLUTUS_JSON_PATH): PayrollBlueprint {
  let rawText: string;
  try {
    rawText = readFileSync(plutusJsonPath, 'utf8');
  } catch (error) {
    failPayroll('ABSENT', 'BLUEPRINT_MISSING', `Unable to read blueprint at ${plutusJsonPath}: ${String(error)}`);
  }
  const blueprintSha256 = createHash('sha256').update(rawText, 'utf8').digest('hex');
  let parsed: PlutusBlueprintJson;
  try {
    parsed = JSON.parse(rawText) as PlutusBlueprintJson;
  } catch (error) {
    failPayroll('INVALID', 'INVALID_BLUEPRINT', `Invalid blueprint JSON: ${String(error)}`);
  }
  if (!Array.isArray(parsed.validators)) {
    failPayroll('INVALID', 'INVALID_BLUEPRINT', 'Blueprint missing validators array');
  }
  const entries = PAYROLL_VALIDATOR_TITLES.map((title) => {
    const entry = parsed.validators.find((v) => v.title === title);
    if (!entry) {
      failPayroll('ABSENT', 'VALIDATOR_MISSING', `Blueprint missing required validator ${title}`);
    }
    return entry;
  });
  const hashes = new Set(entries.map((e) => e.hash.toLowerCase()));
  if (hashes.size !== 1) {
    failPayroll('INVALID', 'INVALID_BLUEPRINT', 'v2/payroll mint, spend, and else scripts must share one hash');
  }
  for (const entry of entries) {
    const paramNames = (entry.parameters ?? []).map((p) => p.title);
    if (paramNames.length !== 2 || paramNames[0] !== 'genesis32' || paramNames[1] !== 'seed') {
      failPayroll('INVALID', 'INVALID_BLUEPRINT', `Validator ${entry.title} must accept parameters (genesis32, seed)`);
    }
  }
  return {
    compiledCode: entries[0].compiledCode,
    unappliedHash: entries[0].hash.toLowerCase(),
    blueprintSha256,
    plutusVersion: 'V3',
  };
}

export function derivePayrollScriptInstance(input: {
  readonly blueprint?: PayrollBlueprint;
  readonly plutusJsonPath?: string;
  readonly genesis32: string;
  readonly seedTxHash: string;
  readonly seedOutputIndex: number;
  readonly networkId?: 0 | 1;
}): PayrollScriptInstance {
  const bp = input.blueprint ?? loadPayrollBlueprint(input.plutusJsonPath);
  const genesis32 = assertHex64(input.genesis32, 'genesis32');
  const seedTxHash = assertHex64(input.seedTxHash, 'seedTxHash');
  if (!Number.isSafeInteger(input.seedOutputIndex) || input.seedOutputIndex < 0 || input.seedOutputIndex > 99999) {
    failPayroll('INVALID', 'INVALID_PARAM', 'seedOutputIndex must be 0..99999');
  }
  const networkId: 0 | 1 = input.networkId ?? 0;
  const genParam = encodeByteArrayParamCbor(genesis32, 'genesis32');
  const outRefParam = encodeOutputReferenceParamCbor(seedTxHash, input.seedOutputIndex);
  const scriptCode = meshCst.applyParamsToScript(bp.compiledCode, [genParam, outRefParam], 'CBOR').toLowerCase();
  const scriptHash = meshCst.PlutusV3Script.fromCbor(meshCst.HexBlob(scriptCode)).hash().toString().toLowerCase();
  const lockAddress = meshCst.scriptHashToBech32(scriptHash, undefined, networkId);
  const lockAddressHex = bech32OrHexToAddressHex(lockAddress);
  return {
    genesis32,
    seedTxHash,
    seedOutputIndex: input.seedOutputIndex,
    seedRef: `${seedTxHash}#${input.seedOutputIndex}`,
    scriptCode,
    scriptHash,
    policyId: scriptHash,
    lockUnit: `${scriptHash}${LOCK_NFT_NAME_HEX}`,
    lockAddress,
    lockAddressHex,
    networkId,
  };
}

export function keyHashToEnterpriseAddress(
  keyHashHex: string,
  networkId: 0 | 1 = 0,
): { readonly bech32: string; readonly hex: string } {
  const kh = assertHex56(keyHashHex, 'keyHash');
  const addr = meshCst.EnterpriseAddress.fromCredentials(networkId, { type: 0, hash: kh }).toAddress();
  return {
    bech32: addr.toBech32(),
    hex: addr.toBytes().toLowerCase(),
  };
}

export function bech32OrHexToAddressHex(addressOrBech32: string): string {
  if (/^[0-9a-fA-F]+$/.test(addressOrBech32) && addressOrBech32.length >= 58) {
    return meshCst.Address.fromBytes(addressOrBech32.toLowerCase()).toBytes().toLowerCase();
  }
  return meshCst.Address.fromBech32(addressOrBech32).toBytes().toLowerCase();
}

export function addressHexToBech32(addressHex: string): string {
  return meshCst.Address.fromBytes(addressHex.toLowerCase()).toBech32();
}

export function extractAddressPaymentKeyHash(addressOrBech32: string): string | null {
  const addr = /^[0-9a-fA-F]+$/.test(addressOrBech32)
    ? meshCst.Address.fromBytes(addressOrBech32.toLowerCase())
    : meshCst.Address.fromBech32(addressOrBech32);
  const props = addr.getProps();
  if (!props.paymentPart || props.paymentPart.type !== 0) {
    return null;
  }
  return props.paymentPart.hash.toLowerCase();
}

export function slotToPosixMs(slot: number, slotConfig: SlotConfig): number {
  if (!Number.isSafeInteger(slot) || slot < 0) {
    failPayroll('INVALID', 'INVALID_SLOT', 'slot must be a non-negative integer');
  }
  return slotConfig.zeroTime + (slot - slotConfig.zeroSlot) * slotConfig.slotLength;
}

export function posixMsToSlot(
  posixMs: number | bigint,
  slotConfig: SlotConfig,
  rounding: 'floor' | 'ceil' = 'ceil',
): number {
  const ms = typeof posixMs === 'bigint' ? Number(posixMs) : posixMs;
  if (!Number.isFinite(ms) || ms < slotConfig.zeroTime) {
    failPayroll('INVALID', 'INVALID_TIME', 'posixMs must be >= slotConfig.zeroTime');
  }
  const delta = ms - slotConfig.zeroTime;
  const slotsFromZero = rounding === 'ceil'
    ? Math.ceil(delta / slotConfig.slotLength)
    : Math.floor(delta / slotConfig.slotLength);
  return slotConfig.zeroSlot + slotsFromZero;
}

export function createPayrollChainEnv(options: {
  readonly networkName?: NetworkKind;
  readonly slotConfig?: SlotConfig;
  readonly params?: Partial<ProtocolParametersLike>;
  readonly costModels?: readonly [readonly number[], readonly number[], readonly number[]];
  readonly evaluator: TxEvaluatorPort;
  readonly maxFeeLovelace?: bigint;
}): PayrollChainEnv {
  if (!options.evaluator || typeof options.evaluator.evaluateTx !== 'function') {
    failPayroll('INVALID', 'MISSING_EVALUATOR', 'A Plutus script evaluator is required');
  }
  const networkName: NetworkKind = options.networkName ?? 'preprod';
  const slotConfig: SlotConfig = options.slotConfig ?? (
    networkName === 'mainnet'
      ? meshCore.SLOT_CONFIG_NETWORK.mainnet
      : meshCore.SLOT_CONFIG_NETWORK.preprod
  );
  const netCfg = networkName === 'mainnet'
    ? meshCore.networkConfig('mainnet')
    : networkName === 'preprod' && !options.slotConfig
      ? meshCore.networkConfig('preprod')
      : meshCore.customNetwork({
          name: networkName === 'devnet' ? 'devnet' : 'preprod',
          networkId: 0,
          magic: networkName === 'devnet' ? 42 : 1,
          systemStart: slotConfig.zeroTime,
          slotLengthMs: slotConfig.slotLength,
          zeroSlot: slotConfig.zeroSlot,
          epochLength: slotConfig.epochLength ?? 432000,
        });
  const params: ProtocolParametersLike = {
    ...meshCore.DEFAULT_PROTOCOL_PARAMETERS,
    ...(options.params ?? {}),
  };
  const costModels: readonly [readonly number[], readonly number[], readonly number[]] =
    options.costModels ?? [
      meshCore.DEFAULT_V1_COST_MODEL_LIST,
      meshCore.DEFAULT_V2_COST_MODEL_LIST,
      meshCore.DEFAULT_V3_COST_MODEL_LIST,
    ];
  return {
    networkName,
    networkConfig: netCfg,
    slotConfig,
    params,
    costModels,
    evaluator: options.evaluator,
    maxFeeLovelace: options.maxFeeLovelace ?? 5_000_000n,
  };
}

export function createEd25519KeySigner(privateKey: KeyObject, publicKeyHex: string): Ed25519KeySigner {
  const pubClean = publicKeyHex.toLowerCase();
  const keyHash = deriveCardanoKeyHash(pubClean);
  return {
    keyHash,
    publicKeyHex: pubClean,
    signHashHex: (bodyHashHex: string) => {
      const bodyHash = assertHex64(bodyHashHex, 'bodyHashHex');
      return ed25519Sign(null, Buffer.from(bodyHash, 'hex'), privateKey).toString('hex').toLowerCase();
    },
  };
}

export async function signTxWithEd25519(
  txHex: string,
  signers: ReadonlyArray<Ed25519KeySigner>,
): Promise<string> {
  if (!Array.isArray(signers) || signers.length === 0) {
    failPayroll('AUTH', 'SIGNER_REQUIRED', 'At least one signer is required');
  }
  const parsed = meshCst.deserializeTx(txHex);
  const bodyHashHex = parsed.getId().toString().toLowerCase();
  const seen = new Set<string>();
  const vkeys: Array<[string, string]> = [];
  for (const s of signers) {
    if (seen.has(s.keyHash)) continue;
    seen.add(s.keyHash);
    const sigHex = s.signHashHex(bodyHashHex);
    vkeys.push([s.publicKeyHex, sigHex]);
  }
  const witnessSet = new meshCst.TransactionWitnessSet();
  witnessSet.setVkeys(meshCst.CborSet.fromCore(vkeys, meshCst.VkeyWitness.fromCore));
  return await meshCore.addWitnesses(txHex, witnessSet.toCbor());
}

export function computeExpectedLockValue(
  lockInput: Lock,
  scriptHash: string,
): Record<string, bigint> {
  const lock = assertWellFormedLock(parseLock(lockInput));
  const remaining = BigInt(lock.total) - BigInt(lock.claimed);
  const reserve = BigInt(lock.reserve);
  const nftUnit = `${scriptHash.toLowerCase()}${LOCK_NFT_NAME_HEX}`;
  if (isAda(lock.asset)) {
    return {
      lovelace: reserve + remaining,
      [nftUnit]: 1n,
    };
  }
  const assetUnit = `${lock.asset.policy}${lock.asset.name}`;
  const value: Record<string, bigint> = {
    lovelace: reserve,
    [nftUnit]: 1n,
  };
  if (remaining > 0n) {
    value[assetUnit] = remaining;
  }
  return value;
}

export function requiredAllocateQuantityForLock(lockInput: Lock): string {
  const lock = assertWellFormedLock(parseLock(lockInput));
  const total = BigInt(lock.total);
  const reserve = BigInt(lock.reserve);
  return isAda(lock.asset) ? String(total + reserve) : String(total);
}

function normalizeToCstUtxo(u: MeshUtxoLike | CstUtxoCore | string): CstUtxoCore {
  return meshCore.toUtxo(u);
}

function utxoRef(u: CstUtxoCore): string {
  return `${u.txHash.toLowerCase()}#${u.outputIndex}`;
}

function assertUtxosAdaOnly(utxos: ReadonlyArray<CstUtxoCore>, label: string): void {
  for (const u of utxos) {
    const keys = Object.keys(u.value);
    if (keys.some((k) => k !== 'lovelace')) {
      failPayroll('POLICY', 'NON_ADA_EXTERNAL_INPUT', `${label} external UTxO ${utxoRef(u)} must be ADA-only`);
    }
    if (u.script) {
      failPayroll('POLICY', 'FOREIGN_SCRIPT_INPUT', `${label} external UTxO ${utxoRef(u)} cannot be a script input`);
    }
  }
}

function checkLockerQuorum(
  lockerOwners: Lock['lockerOwners'],
  signers: ReadonlyArray<string>,
): void {
  const allowed = new Set(lockerOwners.keys.map((k) => k.toLowerCase()));
  const matched = new Set<string>();
  for (const s of signers) {
    const kh = assertHex56(s, 'signerKeyHash');
    if (allowed.has(kh)) {
      matched.add(kh);
    }
  }
  if (matched.size < Number(lockerOwners.threshold)) {
    failPayroll(
      'AUTH',
      'LOCKER_QUORUM_NOT_MET',
      `Locker quorum requires ${lockerOwners.threshold} distinct keys, got ${matched.size}`,
    );
  }
}

function equalAssets(actual: Readonly<Record<string, bigint>>, expected: Readonly<Record<string, bigint>>): boolean {
  const aKeys = Object.keys(actual).filter((k) => actual[k] !== 0n).sort();
  const eKeys = Object.keys(expected).filter((k) => expected[k] !== 0n).sort();
  if (aKeys.length !== eKeys.length) return false;
  return aKeys.every((k, idx) => k === eKeys[idx] && actual[k] === expected[k]);
}

function assertAuthenticLockUtxo(
  lockUtxo: CstUtxoCore,
  script: PayrollScriptInstance,
  expectedLock: Lock,
): void {
  if (bech32OrHexToAddressHex(lockUtxo.address) !== script.lockAddressHex) {
    failPayroll('SCOPE', 'WRONG_LOCK_ADDRESS', 'Lock UTxO address does not match payroll script address');
  }
  if (lockUtxo.script) {
    failPayroll('INVALID', 'UNEXPECTED_REF_SCRIPT', 'Lock UTxO must not carry a reference script');
  }
  if (!lockUtxo.datum || lockUtxo.datum.type !== 'inline') {
    failPayroll('INVALID', 'MISSING_INLINE_DATUM', 'Lock UTxO must carry inline Lock datum');
  }
  const expectedDatumHex = encodeLockPlutusDataHex(expectedLock);
  if (lockUtxo.datum.data.content.toLowerCase() !== expectedDatumHex) {
    failPayroll('CONFLICT', 'STALE_LOCK_DATUM', 'On-chain Lock inline datum does not match expected Lock state');
  }
  const expectedVal = computeExpectedLockValue(expectedLock, script.scriptHash);
  if (!equalAssets(lockUtxo.value, expectedVal)) {
    failPayroll('CONFLICT', 'LOCK_VALUE_MISMATCH', 'On-chain Lock UTxO value does not match expected reserve and balance');
  }
}

function findMatchingOutputIndex(
  txHex: string,
  targetAddressHex: string,
): number | null {
  const parsed = meshCst.deserializeTx(txHex);
  const outputs = parsed.body().outputs();
  for (let i = 0; i < outputs.length; i += 1) {
    if (outputs[i].address().toBytes().toLowerCase() === targetAddressHex) {
      return i;
    }
  }
  return null;
}

function envCheck(env: PayrollChainEnv): PayrollChainEnv {
  if (!env || !env.evaluator || !env.params) {
    failPayroll('INVALID', 'MISSING_ENV', 'Valid PayrollChainEnv is required');
  }
  return env;
}

async function convergeAndBuild(
  env: PayrollChainEnv,
  parts: unknown[],
  changeAddress: string,
  knownUtxos: CstUtxoCore[],
  vkeyWitnessCount: number,
  extraInfo: {
    readonly kind: BuiltPayrollDraft['kind'];
    readonly lock: Lock;
    readonly nextLock: Lock | null;
    readonly lockInputRef: string | null;
    readonly script: PayrollScriptInstance;
    readonly datumHex: string;
    readonly requiredSigners: readonly string[];
    readonly validAfterSlot: number | null;
    readonly validUntilSlot: number | null;
    readonly effectiveLowerMs: string | null;
  },
): Promise<BuiltPayrollDraft> {
  const builder = new meshCore.TxBuilder({
    network: env.networkConfig,
    params: env.params,
    costModels: env.costModels,
    evaluator: { evaluateTx: (txHex) => env.evaluator.evaluateTx(txHex) },
  });

  let fee: bigint | undefined;
  let built: { tx: string; txHash: string; fee: bigint } | null = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      built = await builder.build(parts, {
        payer: { changeAddress, utxos: [] },
        canSelect: () => false,
        topUpCollateral: false,
        collateralReturn: true,
        ...(fee === undefined ? {} : { fee }),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      failPayroll('POLICY', 'TX_BUILD_REJECTED', `Transaction assembly failed: ${msg}`);
    }
    const parsed = await new meshCore.TxBuilder({ network: env.networkConfig }).fromCbor(built.tx, {
      knownUtxos,
    });
    const required = meshCore.minFee(parsed.prototype, {
      params: env.params,
      vkeyWitnesses: vkeyWitnessCount,
      inputs: knownUtxos,
    });
    if (env.maxFeeLovelace !== undefined && required > env.maxFeeLovelace) {
      failPayroll('POLICY', 'FEE_EXCEEDS_MAX', `Required fee ${required} exceeds max ${env.maxFeeLovelace}`);
    }
    if (parsed.fee >= required) {
      break;
    }
    fee = required;
  }

  if (!built) {
    failPayroll('UNKNOWN', 'TX_BUILD_FAILED', 'Transaction build loop produced no output');
  }

  const txHash = built.txHash.toLowerCase();
  const bodyHex = meshCst.deserializeTx(built.tx).body().toCbor().toLowerCase();
  const bodyHash = blake2bHex(Uint8Array.from(Buffer.from(bodyHex, 'hex')), 32);
  const scriptOutIdx = extraInfo.kind === 'FinalClaim' || extraInfo.kind === 'Complete' || extraInfo.kind === 'Reinvest'
    ? null
    : findMatchingOutputIndex(built.tx, extraInfo.script.lockAddressHex);
  const nextLockRef = scriptOutIdx !== null ? `${txHash}#${scriptOutIdx}` : null;
  const datumHash = lockDatumHash(extraInfo.nextLock ?? extraInfo.lock);
  const remaining = BigInt(extraInfo.lock.total) - BigInt(extraInfo.lock.claimed);
  const qPreview = remaining > 0n ? String(remaining) : extraInfo.lock.total;
  const digestText = canonicalJson({
    kind: extraInfo.kind,
    lockId: extraInfo.lock.id,
    txHash,
    datumHash,
  });
  const digest = createHash('sha256').update(digestText, 'utf8').digest('hex');
  const draft: Draft = {
    preview: {
      ref: extraInfo.lockInputRef ?? extraInfo.script.seedRef,
      version: '0',
      q: qPreview,
      fee: '0',
      reserve: extraInfo.lock.reserve,
      networkFee: String(built.fee),
      attachment: '0',
      collateral: '0',
      upper: extraInfo.effectiveLowerMs ?? extraInfo.lock.end,
      digest,
    },
    bodyHex,
    bodyHash,
  };

  return {
    kind: extraInfo.kind,
    draft,
    txHex: built.tx,
    txHash,
    fee: String(built.fee),
    lock: extraInfo.lock,
    nextLock: extraInfo.nextLock,
    lockInputRef: extraInfo.lockInputRef,
    nextLockRef,
    lockAddress: extraInfo.script.lockAddress,
    lockAddressHex: extraInfo.script.lockAddressHex,
    scriptHash: extraInfo.script.scriptHash,
    lockUnit: extraInfo.script.lockUnit,
    datumHex: extraInfo.datumHex,
    datumHash,
    requiredSigners: [...extraInfo.requiredSigners],
    validAfterSlot: extraInfo.validAfterSlot,
    validUntilSlot: extraInfo.validUntilSlot,
    effectiveLowerMs: extraInfo.effectiveLowerMs,
  };
}

export async function buildCreateLockDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly fundingUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly lockerSignerKeyHashes: ReadonlyArray<string>;
  readonly changeAddress: string;
  readonly consent?: ConsentVerificationInput;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> {
  const lock = assertWellFormedLock(parseLock(input.lock));
  if (BigInt(lock.claimed) !== 0n) {
    failPayroll('INVALID', 'NONZERO_INITIAL_CLAIMED', 'CreateLock requires claimed == 0');
  }
  if (input.consent) {
    await verifyContractorConsentBeforeFunding({
      lock,
      network: input.consent.network,
      consent: input.consent.consent,
      proof: input.consent.proof,
      nowMs: input.consent.nowMs,
      expectedStateVersion: input.consent.expectedStateVersion,
      usedNonces: input.consent.usedNonces,
      verifyCose: input.consent.verifyCose,
    });
  }

  checkLockerQuorum(lock.lockerOwners, input.lockerSignerKeyHashes);

  const funding = input.fundingUtxos.map(normalizeToCstUtxo);
  if (funding.length === 0 || funding.length > 64) {
    failPayroll('INVALID', 'INVALID_FUNDING_INPUTS', 'CreateLock requires 1..64 funding UTxOs');
  }
  const hasSeed = funding.some((u) => utxoRef(u) === input.script.seedRef);
  if (!hasSeed) {
    failPayroll('INVALID', 'MISSING_SEED_UTXO', `CreateLock must consume seed UTxO ${input.script.seedRef}`);
  }
  const col = normalizeToCstUtxo(input.collateralUtxo);
  const fundingRefs = new Set(funding.map(utxoRef));
  if (fundingRefs.size !== funding.length || fundingRefs.has(utxoRef(col))) {
    failPayroll('CONFLICT', 'DUPLICATE_INPUT_OR_COLLATERAL', 'Collateral must be separate from spending inputs');
  }

  const datumHex = encodeLockPlutusDataHex(lock);
  const lockValue = computeExpectedLockValue(lock, input.script.scriptHash);
  const lockOutPart = meshCore.output({
    address: input.script.lockAddress,
    value: lockValue,
    datum: { type: 'inline', data: { type: 'CBOR', content: datumHex } },
    label: 'payroll-lock',
  });
  const minRequiredAda = meshCore.minCoin(lockOutPart, input.env.params);
  if (lockValue.lovelace < minRequiredAda) {
    failPayroll(
      'POLICY',
      'RESERVE_BELOW_MIN_ADA',
      `Lock output lovelace ${lockValue.lovelace} is below min-UTxO ${minRequiredAda}`,
    );
  }

  const uniqueSigners = Array.from(new Set(input.lockerSignerKeyHashes.map((k) => assertHex56(k, 'signer'))));
  const scriptRef = { code: input.script.scriptCode, version: 'V3' as const };
  const parts: unknown[] = [
    ...funding.map((utxo) => meshCore.spend.pubKey({ utxo })),
    meshCore.mint.plutus({
      script: scriptRef,
      assets: { [LOCK_NFT_NAME_HEX]: 1n },
      redeemer: { data: { type: 'CBOR', content: encodeMintLockActionPlutusDataHex('CreateLock') } },
    }),
    lockOutPart,
    meshCore.collateral({ utxo: col }),
    meshCore.collateralReturn({ address: input.changeAddress }),
    ...uniqueSigners.map((keyHash) => meshCore.guard.pubKey({ keyHash })),
  ];

  return await convergeAndBuild(envCheck(input.env), parts, input.changeAddress, [...funding, col], uniqueSigners.length, {
    kind: 'CreateLock',
    lock,
    nextLock: lock,
    lockInputRef: null,
    script: input.script,
    datumHex,
    requiredSigners: uniqueSigners,
    validAfterSlot: null,
    validUntilSlot: null,
    effectiveLowerMs: null,
  });
}

export async function buildCoreAllocateCreateLockDraft(input: {
  readonly coreScriptCode?: string;
  readonly coreReferenceScript?: ReferenceScriptSpec;
  readonly payrollReferenceScript?: ReferenceScriptSpec;
  readonly coreStateUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly nextCoreStateDatumHex: string;
  readonly nextCoreStateValue: Readonly<Record<string, bigint>>;
  readonly allocateEnvelopeRedeemerHex: string;
  readonly payrollScript: PayrollScriptInstance;
  readonly lock: Lock;
  readonly externalFundingUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly requiredSignerKeyHashes: ReadonlyArray<string>;
  readonly changeAddress: string;
  readonly consent?: ConsentVerificationInput;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> {
  const lock = assertWellFormedLock(parseLock(input.lock));
  if (BigInt(lock.claimed) !== 0n) {
    failPayroll('INVALID', 'NONZERO_INITIAL_CLAIMED', 'Core Allocate CreateLock requires claimed == 0');
  }
  if (!input.coreReferenceScript && !input.coreScriptCode) {
    failPayroll('INVALID', 'MISSING_CORE_SCRIPT', 'Core Allocate CreateLock requires coreReferenceScript or coreScriptCode');
  }
  if (input.consent) {
    await verifyContractorConsentBeforeFunding({
      lock,
      network: input.consent.network,
      consent: input.consent.consent,
      proof: input.consent.proof,
      nowMs: input.consent.nowMs,
      expectedStateVersion: input.consent.expectedStateVersion,
      usedNonces: input.consent.usedNonces,
      verifyCose: input.consent.verifyCose,
    });
  }

  const coreState = normalizeToCstUtxo(input.coreStateUtxo);
  const ext = input.externalFundingUtxos.map(normalizeToCstUtxo);
  const col = normalizeToCstUtxo(input.collateralUtxo);
  const allSpend = [coreState, ...ext];
  const hasSeed = allSpend.some((u) => utxoRef(u) === input.payrollScript.seedRef);
  if (!hasSeed) {
    failPayroll('INVALID', 'MISSING_SEED_UTXO', `Core Allocate CreateLock must consume seed UTxO ${input.payrollScript.seedRef}`);
  }
  const refs = new Set(allSpend.map(utxoRef));
  if (refs.size !== allSpend.length || refs.has(utxoRef(col))) {
    failPayroll('CONFLICT', 'DUPLICATE_INPUT_OR_COLLATERAL', 'Duplicate spending or collateral input');
  }

  const coreRefCst = input.coreReferenceScript
    ? meshCore.toUtxo({
        txHash: assertHex64(input.coreReferenceScript.txHash, 'coreRef.txHash'),
        outputIndex: input.coreReferenceScript.outputIndex,
        address: input.coreReferenceScript.address,
        value: { lovelace: BigInt(assertAmount(input.coreReferenceScript.lovelace, 'coreRef.lovelace')) },
        script: { type: 'plutus', version: 'V3', code: input.coreReferenceScript.scriptCode },
      } as unknown as CstUtxoCore)
    : null;
  if (coreRefCst && refs.has(utxoRef(coreRefCst))) {
    failPayroll('CONFLICT', 'REF_SCRIPT_CONFLICT', 'Core reference script UTxO cannot also be spent');
  }
  const payrollRefCst = input.payrollReferenceScript
    ? meshCore.toUtxo({
        txHash: assertHex64(input.payrollReferenceScript.txHash, 'payrollRef.txHash'),
        outputIndex: input.payrollReferenceScript.outputIndex,
        address: input.payrollReferenceScript.address,
        value: { lovelace: BigInt(assertAmount(input.payrollReferenceScript.lovelace, 'payrollRef.lovelace')) },
        script: { type: 'plutus', version: 'V3', code: input.payrollReferenceScript.scriptCode },
      } as unknown as CstUtxoCore)
    : null;
  if (payrollRefCst && refs.has(utxoRef(payrollRefCst))) {
    failPayroll('CONFLICT', 'REF_SCRIPT_CONFLICT', 'Payroll reference script UTxO cannot also be spent');
  }

  const uniqueSigners = Array.from(new Set(input.requiredSignerKeyHashes.map((k) => assertHex56(k, 'signer'))));
  checkLockerQuorum(lock.lockerOwners, uniqueSigners);

  const lockDatumHex = encodeLockPlutusDataHex(lock);
  const lockValue = computeExpectedLockValue(lock, input.payrollScript.scriptHash);
  const lockOutPart = meshCore.output({
    address: input.payrollScript.lockAddress,
    value: lockValue,
    datum: { type: 'inline', data: { type: 'CBOR', content: lockDatumHex } },
    label: 'payroll-lock',
  });
  const coreOutPart = meshCore.output({
    address: coreState.address,
    value: input.nextCoreStateValue,
    datum: { type: 'inline', data: { type: 'CBOR', content: input.nextCoreStateDatumHex } },
    label: 'core-state',
  });

  const minLockAda = meshCore.minCoin(lockOutPart, input.env.params);
  if (lockValue.lovelace < minLockAda) {
    failPayroll('POLICY', 'RESERVE_BELOW_MIN_ADA', `Lock lovelace ${lockValue.lovelace} < minCoin ${minLockAda}`);
  }

  const coreScriptSource = coreRefCst
    ? { reference: coreRefCst }
    : { code: input.coreScriptCode as string, version: 'V3' as const };
  const payrollScriptSource = payrollRefCst
    ? { reference: payrollRefCst }
    : { code: input.payrollScript.scriptCode, version: 'V3' as const };

  const parts: unknown[] = [
    meshCore.spend.plutus({
      utxo: coreState,
      script: coreScriptSource,
      redeemer: { data: { type: 'CBOR', content: input.allocateEnvelopeRedeemerHex } },
    }),
    ...ext.map((utxo) => meshCore.spend.pubKey({ utxo })),
    meshCore.mint.plutus({
      script: payrollScriptSource,
      assets: { [LOCK_NFT_NAME_HEX]: 1n },
      redeemer: { data: { type: 'CBOR', content: encodeMintLockActionPlutusDataHex('CreateLock') } },
    }),
    coreOutPart,
    lockOutPart,
    meshCore.collateral({ utxo: col }),
    meshCore.collateralReturn({ address: input.changeAddress }),
    ...uniqueSigners.map((keyHash) => meshCore.guard.pubKey({ keyHash })),
  ];

  const known = [...allSpend, col, ...(coreRefCst ? [coreRefCst] : []), ...(payrollRefCst ? [payrollRefCst] : [])];
  return await convergeAndBuild(envCheck(input.env), parts, input.changeAddress, known, uniqueSigners.length, {
    kind: 'CoreAllocateCreateLock',
    lock,
    nextLock: lock,
    lockInputRef: utxoRef(coreState),
    script: input.payrollScript,
    datumHex: lockDatumHex,
    requiredSigners: uniqueSigners,
    validAfterSlot: null,
    validUntilSlot: null,
    effectiveLowerMs: null,
  });
}

function buildBeneficiaryAndReserveOutputs(input: {
  readonly lock: Lock;
  readonly remClaim: bigint;
  readonly isFinal: boolean;
  readonly benHasExt: boolean;
  readonly networkId: 0 | 1;
  readonly params: ProtocolParametersLike;
}): unknown[] {
  const benAddr = keyHashToEnterpriseAddress(input.lock.beneficiaryKey, input.networkId).bech32;
  const firstLockerKey = input.lock.lockerOwners.keys[0];
  const lockerAddr = keyHashToEnterpriseAddress(firstLockerKey, input.networkId).bech32;
  const sameKey = firstLockerKey === input.lock.beneficiaryKey;
  const adaOnly = isAda(input.lock.asset);
  const reserve = BigInt(input.lock.reserve);
  const outputs: unknown[] = [];

  if (!input.isFinal) {
    if (adaOnly) {
      const part = meshCore.output({ address: benAddr, value: { lovelace: input.remClaim }, label: 'beneficiary' });
      const minBen = meshCore.minCoin(part, input.params);
      if (!input.benHasExt && input.remClaim < minBen) {
        failPayroll('POLICY', 'PAYOUT_BELOW_MIN_ADA', `ADA claim ${input.remClaim} is below min-UTxO ${minBen}`);
      }
      outputs.push(part);
    } else {
      const unit = `${input.lock.asset.policy}${input.lock.asset.name}`;
      const probe = meshCore.output({ address: benAddr, value: { lovelace: 2_000_000n, [unit]: input.remClaim }, label: 'beneficiary' });
      const minBen = meshCore.minCoin(probe, input.params);
      outputs.push(meshCore.output({ address: benAddr, value: { lovelace: minBen, [unit]: input.remClaim }, label: 'beneficiary' }));
    }
    return outputs;
  }

  if (sameKey) {
    if (adaOnly) {
      const totalOut = input.remClaim + reserve;
      const part = meshCore.output({ address: benAddr, value: { lovelace: totalOut }, label: 'beneficiary-and-reserve' });
      const minOut = meshCore.minCoin(part, input.params);
      if (!input.benHasExt && totalOut < minOut) {
        failPayroll('POLICY', 'PAYOUT_BELOW_MIN_ADA', `Combined final payout ${totalOut} < min-UTxO ${minOut}`);
      }
      outputs.push(part);
    } else {
      const unit = `${input.lock.asset.policy}${input.lock.asset.name}`;
      const val: Record<string, bigint> = { lovelace: reserve };
      if (input.remClaim > 0n) val[unit] = input.remClaim;
      const part = meshCore.output({ address: benAddr, value: val, label: 'beneficiary-and-reserve' });
      const minOut = meshCore.minCoin(part, input.params);
      if (!input.benHasExt && reserve < minOut) {
        failPayroll('POLICY', 'RESERVE_BELOW_MIN_ADA', `Reserve ${reserve} < min-UTxO ${minOut} on same-key token close`);
      }
      outputs.push(part);
    }
    return outputs;
  }

  const lockerPart = meshCore.output({ address: lockerAddr, value: { lovelace: reserve }, label: 'locker-reserve' });
  const minLocker = meshCore.minCoin(lockerPart, input.params);
  if (reserve < minLocker) {
    failPayroll('POLICY', 'RESERVE_BELOW_MIN_ADA', `Reserve ${reserve} < min-UTxO ${minLocker}`);
  }

  if (input.remClaim > 0n) {
    if (adaOnly) {
      const benPart = meshCore.output({ address: benAddr, value: { lovelace: input.remClaim }, label: 'beneficiary' });
      const minBen = meshCore.minCoin(benPart, input.params);
      if (!input.benHasExt && input.remClaim < minBen) {
        failPayroll('POLICY', 'PAYOUT_BELOW_MIN_ADA', `Final ADA payout ${input.remClaim} < min-UTxO ${minBen}`);
      }
      outputs.push(benPart);
    } else {
      const unit = `${input.lock.asset.policy}${input.lock.asset.name}`;
      const probe = meshCore.output({ address: benAddr, value: { lovelace: 2_000_000n, [unit]: input.remClaim }, label: 'beneficiary' });
      const minBen = meshCore.minCoin(probe, input.params);
      outputs.push(meshCore.output({ address: benAddr, value: { lovelace: minBen, [unit]: input.remClaim }, label: 'beneficiary' }));
    }
  }
  outputs.push(lockerPart);
  return outputs;
}

export async function buildClaimDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly lockUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly claimQ: string;
  readonly feeUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly changeAddress: string;
  readonly validAfterSlot: number;
  readonly validUntilSlot: number;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> {
  const lock = assertWellFormedLock(parseLock(input.lock));
  if (!Number.isSafeInteger(input.validAfterSlot) || !Number.isSafeInteger(input.validUntilSlot) || input.validUntilSlot <= input.validAfterSlot) {
    failPayroll('INVALID', 'INVALID_VALIDITY_RANGE', 'validUntilSlot must exceed validAfterSlot');
  }
  const effectiveLowerMs = slotToPosixMs(input.validAfterSlot, input.env.slotConfig);
  const effectiveUpperMs = slotToPosixMs(input.validUntilSlot, input.env.slotConfig);
  const claimAction: Claim = { name: 'Claim', q: input.claimQ };
  const transition = evaluatePayrollTransition(
    lock,
    claimAction,
    String(effectiveLowerMs),
    String(effectiveUpperMs),
  );
  const nextLock = transition.nextLock;
  const remClaim = BigInt(input.claimQ);
  const isFinal = transition.isFinal;

  const lockCst = normalizeToCstUtxo(input.lockUtxo);
  assertAuthenticLockUtxo(lockCst, input.script, lock);

  const fees = input.feeUtxos.map(normalizeToCstUtxo);
  if (fees.length === 0 || fees.length > 64) {
    failPayroll('INVALID', 'INVALID_FEE_INPUTS', 'Claim requires 1..64 ADA-only fee UTxOs');
  }
  assertUtxosAdaOnly(fees, 'Claim');

  const col = normalizeToCstUtxo(input.collateralUtxo);
  assertUtxosAdaOnly([col], 'Claim collateral');
  const refs = new Set([utxoRef(lockCst), ...fees.map(utxoRef)]);
  if (refs.size !== fees.length + 1 || refs.has(utxoRef(col))) {
    failPayroll('CONFLICT', 'DUPLICATE_INPUT_OR_COLLATERAL', 'Inputs and collateral must be distinct');
  }

  const extKeyHashes = fees
    .map((u) => extractAddressPaymentKeyHash(u.address))
    .filter((kh): kh is string => kh !== null);
  const benHasExt = extKeyHashes.includes(lock.beneficiaryKey);

  const scriptRef = { code: input.script.scriptCode, version: 'V3' as const };
  const parts: unknown[] = [
    meshCore.spend.plutus({
      utxo: lockCst,
      script: scriptRef,
      redeemer: { data: { type: 'CBOR', content: encodeClaimActionPlutusDataHex(claimAction) } },
    }),
    ...fees.map((utxo) => meshCore.spend.pubKey({ utxo })),
  ];

  const payoutOutputs = buildBeneficiaryAndReserveOutputs({
    lock,
    remClaim,
    isFinal,
    benHasExt,
    networkId: input.script.networkId,
    params: input.env.params,
  });

  if (isFinal) {
    parts.push(
      meshCore.mint.plutus({
        script: scriptRef,
        assets: { [LOCK_NFT_NAME_HEX]: -1n },
        redeemer: { data: { type: 'CBOR', content: encodeMintLockActionPlutusDataHex('BurnLock') } },
      }),
    );
  } else {
    const nextDatumHex = encodeLockPlutusDataHex(nextLock);
    const contPart = meshCore.output({
      address: input.script.lockAddress,
      value: computeExpectedLockValue(nextLock, input.script.scriptHash),
      datum: { type: 'inline', data: { type: 'CBOR', content: nextDatumHex } },
      label: 'payroll-continuation',
    });
    parts.push(contPart);
  }

  parts.push(
    ...payoutOutputs,
    meshCore.validity({ invalidBefore: input.validAfterSlot, invalidHereafter: input.validUntilSlot }),
    meshCore.collateral({ utxo: col }),
    meshCore.collateralReturn({ address: input.changeAddress }),
    meshCore.guard.pubKey({ keyHash: lock.beneficiaryKey }),
  );

  return await convergeAndBuild(
    envCheck(input.env),
    parts,
    input.changeAddress,
    [lockCst, ...fees, col],
    1,
    {
      kind: isFinal ? 'FinalClaim' : 'Claim',
      lock,
      nextLock: isFinal ? null : nextLock,
      lockInputRef: utxoRef(lockCst),
      script: input.script,
      datumHex: isFinal ? encodeLockPlutusDataHex(lock) : encodeLockPlutusDataHex(nextLock),
      requiredSigners: [lock.beneficiaryKey],
      validAfterSlot: input.validAfterSlot,
      validUntilSlot: input.validUntilSlot,
      effectiveLowerMs: String(effectiveLowerMs),
    },
  );
}

export async function buildCompleteDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly lockUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly feeUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly changeAddress: string;
  readonly signerKeyHashes: ReadonlyArray<string>;
  readonly validAfterSlot: number;
  readonly validUntilSlot: number;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> {
  const lock = assertWellFormedLock(parseLock(input.lock));
  if (!Number.isSafeInteger(input.validAfterSlot) || !Number.isSafeInteger(input.validUntilSlot) || input.validUntilSlot <= input.validAfterSlot) {
    failPayroll('INVALID', 'INVALID_VALIDITY_RANGE', 'validUntilSlot must exceed validAfterSlot');
  }
  const effectiveLowerMs = slotToPosixMs(input.validAfterSlot, input.env.slotConfig);
  const effectiveUpperMs = slotToPosixMs(input.validUntilSlot, input.env.slotConfig);
  if (BigInt(effectiveLowerMs) < BigInt(lock.end)) {
    failPayroll(
      'POLICY',
      'EARLY_CANCELLATION_FORBIDDEN',
      `Cannot complete or cancel payroll lock at ${effectiveLowerMs} before end boundary ${lock.end}`,
    );
  }
  evaluatePayrollTransition(
    lock,
    { name: 'Complete' },
    String(effectiveLowerMs),
    String(effectiveUpperMs),
  );

  const remClaim = BigInt(lock.total) - BigInt(lock.claimed);
  const uniqueSigners = Array.from(new Set(input.signerKeyHashes.map((k) => assertHex56(k, 'signer'))));
  if (remClaim > 0n) {
    if (!uniqueSigners.includes(lock.beneficiaryKey)) {
      failPayroll(
        'AUTH',
        'BENEFICIARY_SIGNATURE_REQUIRED',
        'Complete with unpaid vested balance requires beneficiary signature',
      );
    }
  } else {
    const benSigned = uniqueSigners.includes(lock.beneficiaryKey);
    if (!benSigned) {
      checkLockerQuorum(lock.lockerOwners, uniqueSigners);
    }
  }

  const lockCst = normalizeToCstUtxo(input.lockUtxo);
  assertAuthenticLockUtxo(lockCst, input.script, lock);
  const fees = input.feeUtxos.map(normalizeToCstUtxo);
  if (fees.length === 0 || fees.length > 64) {
    failPayroll('INVALID', 'INVALID_FEE_INPUTS', 'Complete requires 1..64 ADA-only fee UTxOs');
  }
  assertUtxosAdaOnly(fees, 'Complete');
  const col = normalizeToCstUtxo(input.collateralUtxo);
  assertUtxosAdaOnly([col], 'Complete collateral');

  const refs = new Set([utxoRef(lockCst), ...fees.map(utxoRef)]);
  if (refs.size !== fees.length + 1 || refs.has(utxoRef(col))) {
    failPayroll('CONFLICT', 'DUPLICATE_INPUT_OR_COLLATERAL', 'Inputs and collateral must be distinct');
  }

  const extKeyHashes = fees
    .map((u) => extractAddressPaymentKeyHash(u.address))
    .filter((kh): kh is string => kh !== null);
  const benHasExt = extKeyHashes.includes(lock.beneficiaryKey);
  const payoutOutputs = buildBeneficiaryAndReserveOutputs({
    lock,
    remClaim,
    isFinal: true,
    benHasExt,
    networkId: input.script.networkId,
    params: input.env.params,
  });

  const scriptRef = { code: input.script.scriptCode, version: 'V3' as const };
  const parts: unknown[] = [
    meshCore.spend.plutus({
      utxo: lockCst,
      script: scriptRef,
      redeemer: { data: { type: 'CBOR', content: encodeClaimActionPlutusDataHex({ name: 'Complete' }) } },
    }),
    ...fees.map((utxo) => meshCore.spend.pubKey({ utxo })),
    meshCore.mint.plutus({
      script: scriptRef,
      assets: { [LOCK_NFT_NAME_HEX]: -1n },
      redeemer: { data: { type: 'CBOR', content: encodeMintLockActionPlutusDataHex('BurnLock') } },
    }),
    ...payoutOutputs,
    meshCore.validity({ invalidBefore: input.validAfterSlot, invalidHereafter: input.validUntilSlot }),
    meshCore.collateral({ utxo: col }),
    meshCore.collateralReturn({ address: input.changeAddress }),
    ...uniqueSigners.map((keyHash) => meshCore.guard.pubKey({ keyHash })),
  ];

  return await convergeAndBuild(
    envCheck(input.env),
    parts,
    input.changeAddress,
    [lockCst, ...fees, col],
    uniqueSigners.length,
    {
      kind: 'Complete',
      lock,
      nextLock: null,
      lockInputRef: utxoRef(lockCst),
      script: input.script,
      datumHex: encodeLockPlutusDataHex(lock),
      requiredSigners: uniqueSigners,
      validAfterSlot: input.validAfterSlot,
      validUntilSlot: input.validUntilSlot,
      effectiveLowerMs: String(effectiveLowerMs),
    },
  );
}

export async function buildCancelAtBoundaryDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly lockUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly feeUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly changeAddress: string;
  readonly signerKeyHashes: ReadonlyArray<string>;
  readonly validAfterSlot: number;
  readonly validUntilSlot: number;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> {
  return await buildCompleteDraft(input);
}

export async function buildReinvestTransferDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly network: string;
  readonly claimedQ: string;
  readonly intent: ReinvestIntentPayload | unknown;
  readonly proof: SignatureProof | unknown;
  readonly nowMs: string;
  readonly sourceUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly targetAddress: string;
  readonly targetAsset?: Asset;
  readonly targetQuantity?: string;
  readonly changeAddress: string;
  readonly usedIntentIds?: Set<string>;
  readonly forbiddenNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> {
  const lock = assertWellFormedLock(parseLock(input.lock));
  const verified = await verifyReinvestIntent({
    lock,
    network: input.network,
    claimedQ: input.claimedQ,
    intent: input.intent,
    proof: input.proof,
    nowMs: input.nowMs,
    usedIntentIds: input.usedIntentIds,
    forbiddenNonces: input.forbiddenNonces,
    verifyCose: input.verifyCose,
  });

  const targetAddrHex = bech32OrHexToAddressHex(input.targetAddress);
  const expectedTargetHex = verified.targetKind === 'address'
    ? bech32OrHexToAddressHex(verified.target)
    : verified.targetKind === 'vault'
      ? keyHashToEnterpriseAddress(verified.target, input.script.networkId).hex
      : targetAddrHex;
  if (targetAddrHex !== expectedTargetHex) {
    failPayroll('SCOPE', 'REINVEST_TARGET_MISMATCH', 'Target address does not match verified reinvest intent target');
  }

  const sendAsset = input.targetAsset ?? lock.asset;
  if (!assetEqual(sendAsset, lock.asset)) {
    failPayroll('INVALID', 'REINVEST_ASSET_MISMATCH', 'Target asset does not match lock asset');
  }
  const sendQty = BigInt(assertAmount(input.targetQuantity ?? verified.q, 'reinvest.quantity'));
  if (sendQty !== BigInt(verified.q)) {
    failPayroll('INVALID', 'REINVEST_AMOUNT_MISMATCH', 'Reinvest transfer quantity must equal signed intent q');
  }
  if (sendQty > BigInt(lock.claimed)) {
    failPayroll(
      'POLICY',
      'REINVEST_EXCEEDS_CLAIMED',
      `Reinvest amount ${sendQty} exceeds claimed proceeds ${lock.claimed}`,
    );
  }

  const inputs = input.sourceUtxos.map(normalizeToCstUtxo);
  if (inputs.length === 0 || inputs.length > 64) {
    failPayroll('INVALID', 'INVALID_SOURCE_INPUTS', 'Reinvest transfer requires 1..64 source UTxOs');
  }

  const value: Record<string, bigint> = isAda(sendAsset)
    ? { lovelace: sendQty }
    : {
        lovelace: 0n,
        [`${sendAsset.policy}${sendAsset.name}`]: sendQty,
      };
  if (!isAda(sendAsset)) {
    const probe = meshCore.output({
      address: input.targetAddress,
      value: { ...value, lovelace: 2_000_000n },
      label: 'reinvest-target',
    });
    value.lovelace = meshCore.minCoin(probe, input.env.params);
  }

  const parts: unknown[] = [
    ...inputs.map((utxo) => meshCore.spend.pubKey({ utxo })),
    meshCore.output({
      address: input.targetAddress,
      value,
      label: 'reinvest-target',
    }),
    meshCore.guard.pubKey({ keyHash: lock.beneficiaryKey }),
  ];

  const built = await convergeAndBuild(envCheck(input.env), parts, input.changeAddress, inputs, 1, {
    kind: 'Reinvest',
    lock,
    nextLock: null,
    lockInputRef: null,
    script: input.script,
    datumHex: encodeLockPlutusDataHex(lock),
    requiredSigners: [lock.beneficiaryKey],
    validAfterSlot: null,
    validUntilSlot: null,
    effectiveLowerMs: null,
  });

  if (input.usedIntentIds) {
    input.usedIntentIds.add(verified.intentId);
  }
  return built;
}

export function decodeTxFeeAndOutputAddresses(txHex: string): {
  readonly txHash: string;
  readonly fee: string;
  readonly inputs: ReadonlyArray<string>;
  readonly outputAddressesHex: ReadonlyArray<string>;
} {
  const parsed = meshCst.deserializeTx(txHex);
  const body = parsed.body();
  return {
    txHash: parsed.getId().toString().toLowerCase(),
    fee: String(body.fee()),
    inputs: body.inputs().values().map((i) => `${i.transactionId().toString().toLowerCase()}#${i.index()}`),
    outputAddressesHex: body.outputs().map((o) => o.address().toBytes().toLowerCase()),
  };
}
