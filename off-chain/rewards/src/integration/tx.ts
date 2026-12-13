import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import {
  TxBuilder,
  collateral,
  guard,
  keySigner,
  minCoin,
  mint,
  output,
  outputOf,
  signedKeyHashes,
  spend,
  toUtxo,
  validity,
} from '@meshsdk/transaction';
import type {
  BuiltOutput,
  BuiltTx,
  TxBuilderOptions,
  TxPart,
  Utxo,
  UtxoInput,
} from '@meshsdk/transaction';
import {
  amount as parseAmount,
  asset as parseAsset,
  pool as parsePool,
  preview as parsePreview,
} from '@warppact/contracts-v2';
import type { Draft, Pool, Preview, Reward, Witness } from '@warppact/contracts-v2';
import {
  MARKER_NAME_HEX,
  MAX_REWARD_SLOTS,
  decodePool,
  encodeMintAction,
  encodePool,
  encodeReward,
  isWellFormedOwners,
  isWellFormedPool,
  poolIdFromPolicy,
} from '../codec.ts';
import {
  HASH28_RE,
  SIG64_RE,
  deriveAttestorKeyHash,
} from '../crypto.ts';
import { RewardsError } from '../errors.ts';
import { derivePoolState } from '../rewards.ts';

interface MeshPlutusList {
  add(item: MeshPlutusData): void;
}

interface MeshConstrPlutusData {
  toCbor?(): string;
}

interface MeshPlutusData {
  toCbor(): string;
}

interface MeshCstTxWitnessSet {
  toCbor(): string;
}

interface MeshCstTransaction {
  witnessSet(): MeshCstTxWitnessSet;
}

interface MeshCstAddress {
  toBech32(): string;
  getProps(): {
    paymentPart?: { hash?: string; type?: number };
    delegationPart?: { hash?: string; type?: number };
  };
}

interface MeshCstModule {
  readonly ConstrPlutusData: new (alternative: bigint, data: MeshPlutusList) => MeshConstrPlutusData;
  readonly PlutusData: {
    newConstrPlutusData(constr: MeshConstrPlutusData): MeshPlutusData;
    newInteger(value: bigint): MeshPlutusData;
    newBytes(bytes: Uint8Array): MeshPlutusData;
  };
  readonly PlutusList: new () => MeshPlutusList;
  readonly EnterpriseAddress: {
    fromCredentials(
      networkId: number,
      payment: { type: number; hash: string },
    ): { toAddress(): { toBech32(): string } };
  };
  readonly CredentialType: {
    readonly KeyHash: number;
    readonly ScriptHash: number;
  };
  readonly Transaction: {
    fromCbor(cbor: string): MeshCstTransaction;
  };
  readonly TxCBOR: (tx: string) => string;
  readonly applyParamsToScript: (
    rawScript: string,
    params: string[],
    type?: 'Mesh' | 'JSON' | 'CBOR',
  ) => string;
  readonly normalizePlutusScript: (
    scriptHex: string,
    version: 'SingleCBOR' | 'DoubleCBOR',
  ) => string;
  readonly deserializePlutusScript: (
    scriptHex: string,
    version: 'V1' | 'V2' | 'V3',
  ) => { hash(): string };
  readonly scriptHashToBech32: (
    scriptHash: string,
    stakeKeyHash?: string,
    networkId?: number,
  ) => string;
  readonly deserializeAddress: (address: string) => MeshCstAddress;
  readonly deserializeBech32Address: (address: string) => {
    pubKeyHash: string;
    scriptHash: string;
    stakeCredentialHash: string;
  };
}

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst') as MeshCstModule;

export const DEFAULT_PLUTUS_BLUEPRINT_PATH = fileURLToPath(
  new URL('../../../../on-chain/plutus.json', import.meta.url),
);

export const DEFAULT_SLOT_CONFIG_PREPROD = {
  zeroTime: 1655769600000,
  zeroSlot: 86400,
  slotLength: 1000,
} as const;

export const REWARDS_SPEND_TITLE = 'v2/rewards.rewards.spend';
export const REWARDS_MINT_TITLE = 'v2/rewards.rewards.mint';

export type RewardsNetworkInput = TxBuilderOptions['network'];
export type RewardsProtocolParams = NonNullable<TxBuilderOptions['params']>;

export interface RewardsTxOptions {
  readonly network?: RewardsNetworkInput;
  readonly evaluator?: TxBuilderOptions['evaluator'];
  readonly provider?: TxBuilderOptions['provider'];
  readonly submitter?: TxBuilderOptions['submitter'];
  readonly params?: RewardsProtocolParams;
  readonly costModels?: TxBuilderOptions['costModels'];
  readonly blueprintPath?: string;
}

export interface RewardsBlueprint {
  readonly spendTitle: string;
  readonly mintTitle: string;
  readonly plutusVersion: string;
  readonly compiledCode: string;
  readonly hash: string;
  readonly parameters: readonly string[];
}

export interface OutRefInput {
  readonly txHash: string;
  readonly outputIndex: number | bigint | string;
}

export interface CampaignScriptRef {
  readonly policyId: string;
  readonly poolId: string;
  readonly scriptCode: string;
  readonly scriptAddress: string;
  readonly networkId: 0 | 1;
  readonly genesis: string;
  readonly seedRef: {
    readonly txHash: string;
    readonly outputIndex: number;
  };
  readonly attestorVk: string;
  readonly attestorKeyHash: string;
  readonly blueprintHash: string;
}

export interface BuiltRewardsTx {
  readonly action: 'CreatePool' | 'Redeem' | 'Revoke' | 'Close';
  readonly builtTx: BuiltTx;
  readonly bodyHash: string;
  readonly unsignedTxHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly exUnits: { readonly mem: string; readonly steps: string };
  readonly script: CampaignScriptRef;
  readonly pool: Pool | null;
  readonly poolDatumHex: string | null;
  readonly poolOutput: BuiltOutput | null;
  readonly payoutOutput: BuiltOutput | null;
  readonly recoveryOutput: BuiltOutput | null;
  readonly changeOutputs: readonly BuiltOutput[];
  readonly requiredSigners: readonly string[];
  readonly validFromMs: number | null;
  readonly validUntilMs: number | null;
  readonly draft: Draft;
}

export interface SignedRewardsTx {
  readonly signedTxHex: string;
  readonly txHash: string;
  readonly bodyHash: string;
  readonly witnessSetHex: string;
  readonly witness: Witness;
  readonly signedKeyHashes: readonly string[];
}

export interface CreatePoolTxInput {
  readonly blueprint?: RewardsBlueprint;
  readonly txOptions?: RewardsTxOptions;
  readonly genesis: string;
  readonly seedUtxo: UtxoInput;
  readonly owners: Pool['owners'];
  readonly attestorVk: string;
  readonly asset: Pool['asset'];
  readonly remaining: string | number | bigint;
  readonly end: string | number | bigint;
  readonly reserve?: string | number | bigint;
  readonly capacitySlots?: number;
  readonly signerKeyHashes?: readonly string[];
  readonly fundingUtxos?: readonly UtxoInput[];
  readonly collateralUtxo?: UtxoInput;
  readonly changeAddress: string;
}

export interface RedeemTxInput {
  readonly txOptions?: RewardsTxOptions;
  readonly script: CampaignScriptRef;
  readonly currentPool: Pool;
  readonly poolUtxo: UtxoInput;
  readonly attestation: {
    readonly event: string;
    readonly key: string;
    readonly q: string | number | bigint;
    readonly expiry: string | number | bigint;
    readonly signature: string;
  };
  readonly payoutAddress?: string;
  readonly payoutLovelace?: string | number | bigint;
  readonly feeUtxos: readonly UtxoInput[];
  readonly feeSignerKeyHashes?: readonly string[];
  readonly collateralUtxo: UtxoInput;
  readonly changeAddress: string;
  readonly nowMs?: number | bigint;
  readonly validFromMs?: number | bigint;
  readonly validUntilMs?: number | bigint;
}

export interface RevokeTxInput {
  readonly txOptions?: RewardsTxOptions;
  readonly script: CampaignScriptRef;
  readonly currentPool: Pool;
  readonly poolUtxo: UtxoInput;
  readonly hash: string;
  readonly signerKeyHashes?: readonly string[];
  readonly feeUtxos: readonly UtxoInput[];
  readonly feeSignerKeyHashes?: readonly string[];
  readonly collateralUtxo: UtxoInput;
  readonly changeAddress: string;
  readonly nowMs?: number | bigint;
}

export interface ClosePoolTxInput {
  readonly txOptions?: RewardsTxOptions;
  readonly script: CampaignScriptRef;
  readonly currentPool: Pool;
  readonly poolUtxo: UtxoInput;
  readonly signerKeyHashes?: readonly string[];
  readonly feeUtxos: readonly UtxoInput[];
  readonly feeSignerKeyHashes?: readonly string[];
  readonly collateralUtxo: UtxoInput;
  readonly changeAddress: string;
  readonly ownerRecoveryAddress?: string;
  readonly nowMs?: number | bigint;
  readonly validFromMs?: number | bigint;
  readonly validUntilMs?: number | bigint;
}

export interface RewardsChainSubmitter {
  buildCreatePool(input: CreatePoolTxInput): Promise<BuiltRewardsTx>;
  buildRedeem(input: RedeemTxInput): Promise<BuiltRewardsTx>;
  buildRevoke(input: RevokeTxInput): Promise<BuiltRewardsTx>;
  buildClosePool(input: ClosePoolTxInput): Promise<BuiltRewardsTx>;
  submitSignedTx(signedTxHex: string): Promise<string>;
}

const HASH28_UPPER_RE = /^[0-9a-f]{56}$/i;
const HASH32_UPPER_RE = /^[0-9a-f]{64}$/i;

function normHex28(val: string, field: string): string {
  if (typeof val !== 'string' || !HASH28_UPPER_RE.test(val)) {
    throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} must be 28-byte hex`);
  }
  return val.toLowerCase();
}

function normHex32(val: string, field: string): string {
  if (typeof val !== 'string' || !HASH32_UPPER_RE.test(val)) {
    throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} must be 32-byte hex`);
  }
  return val.toLowerCase();
}

function toAmountString(val: string | number | bigint, field: string): string {
  if (typeof val === 'bigint') {
    if (val < 0n) {
      throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} must be non-negative`);
    }
    try {
      return parseAmount(val.toString(10));
    } catch {
      throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} exceeds uint63 bounds`);
    }
  }
  if (typeof val === 'number') {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} must be a safe non-negative integer`);
    }
    try {
      return parseAmount(String(val));
    } catch {
      throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} exceeds uint63 bounds`);
    }
  }
  try {
    return parseAmount(val);
  } catch {
    throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} must be canonical uint63 decimal string`);
  }
}

function toOutputIndex(val: number | bigint | string): number {
  const n = typeof val === 'bigint' ? Number(val) : typeof val === 'string' ? Number(val) : val;
  if (!Number.isSafeInteger(n) || n < 0 || n > 99999) {
    throw new RewardsError('INVALID', 'BAD_OUTPUT_INDEX', 'outputIndex must be integer 0..99999');
  }
  return n;
}

function toSafeNumberMs(val: number | bigint, field: string): number {
  const n = typeof val === 'bigint' ? Number(val) : val;
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, `${field} must be a safe non-negative ms integer`);
  }
  return n;
}

function isAdaAsset(asset: Pool['asset']): boolean {
  return asset.policy === '' && asset.name === '';
}

function meshUnitForAsset(asset: Pool['asset']): string {
  return isAdaAsset(asset) ? 'lovelace' : `${asset.policy}${asset.name}`;
}

function normalizeUtxo(input: UtxoInput, role: string): Utxo {
  try {
    return toUtxo(input);
  } catch (err) {
    throw new RewardsError(
      'INVALID',
      `BAD_${role.toUpperCase()}_UTXO`,
      `Invalid ${role} UTxO: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function utxoKey(u: Utxo): string {
  return `${u.txHash.toLowerCase()}#${u.outputIndex}`;
}

function extractInlineDatumHex(utxo: Utxo): string | null {
  if (
    utxo.datum &&
    utxo.datum.type === 'inline' &&
    typeof utxo.datum.data?.content === 'string' &&
    utxo.datum.data.content.length > 0
  ) {
    return utxo.datum.data.content.toLowerCase();
  }
  return null;
}

function assetAmountOnUtxo(utxo: Utxo, unit: string): bigint {
  return utxo.value[unit] ?? 0n;
}

function verifyUtxoIsAdaOnly(utxo: Utxo, role: string): void {
  for (const [unit, qty] of Object.entries(utxo.value)) {
    if (unit !== 'lovelace' && qty > 0n) {
      throw new RewardsError(
        'POLICY',
        'NON_ADA_EXTERNAL_INPUT',
        `${role} UTxO ${utxoKey(utxo)} contains non-ADA asset ${unit}`,
      );
    }
  }
}

function resolveSlotConfig(network: RewardsNetworkInput): { zeroTime: number; zeroSlot: number; slotLength: number } {
  if (typeof network === 'object' && network !== null && 'slotConfig' in network) {
    const sc = (network as { slotConfig?: { zeroTime?: number; zeroSlot?: number; slotLength?: number } }).slotConfig;
    if (
      sc &&
      typeof sc.zeroTime === 'number' &&
      typeof sc.zeroSlot === 'number' &&
      typeof sc.slotLength === 'number' &&
      sc.slotLength > 0
    ) {
      return { zeroTime: sc.zeroTime, zeroSlot: sc.zeroSlot, slotLength: sc.slotLength };
    }
  }
  return DEFAULT_SLOT_CONFIG_PREPROD;
}

function floorSlotMs(ms: number, slotConfig: { zeroTime: number; slotLength: number }): number {
  const offset = ms - slotConfig.zeroTime;
  const k = Math.floor(offset / slotConfig.slotLength);
  return slotConfig.zeroTime + k * slotConfig.slotLength;
}

function ceilSlotMs(ms: number, slotConfig: { zeroTime: number; slotLength: number }): number {
  const offset = ms - slotConfig.zeroTime;
  const k = Math.ceil(offset / slotConfig.slotLength);
  return slotConfig.zeroTime + k * slotConfig.slotLength;
}

function defaultCostModels(): number[][] {
  return [
    [...DEFAULT_V1_COST_MODEL_LIST],
    [...DEFAULT_V2_COST_MODEL_LIST],
    [...DEFAULT_V3_COST_MODEL_LIST],
  ];
}

function createBuilder(txOptions?: RewardsTxOptions): {
  builder: TxBuilder;
  network: RewardsNetworkInput;
  params: RewardsProtocolParams;
} {
  const network = txOptions?.network ?? 'preprod';
  const hasProvider = txOptions?.provider !== undefined;
  const params = txOptions?.params ?? DEFAULT_PROTOCOL_PARAMETERS;
  const options: TxBuilderOptions = {
    network,
    ...(txOptions?.provider !== undefined ? { provider: txOptions.provider } : {}),
    ...(txOptions?.submitter !== undefined ? { submitter: txOptions.submitter } : {}),
    ...(txOptions?.evaluator !== undefined ? { evaluator: txOptions.evaluator } : {}),
    ...(txOptions?.params !== undefined || !hasProvider ? { params } : {}),
    ...(txOptions?.costModels !== undefined
      ? { costModels: txOptions.costModels }
      : hasProvider
        ? {}
        : { costModels: defaultCostModels() }),
  };
  return { builder: new TxBuilder(options), network, params };
}

function selectOwnerSigners(owners: Pool['owners'], requested?: readonly string[]): string[] {
  const threshold = Number(owners.threshold);
  const chosen = requested ? requested.map((k) => normHex28(k, 'signerKeyHash')) : owners.keys.slice(0, threshold);
  const uniq = new Set<string>();
  for (const key of chosen) {
    if (!owners.keys.includes(key)) {
      throw new RewardsError('AUTH', 'NON_OWNER_SIGNER', `Signer ${key} is not a pool owner`);
    }
    uniq.add(key);
  }
  if (uniq.size < threshold) {
    throw new RewardsError(
      'AUTH',
      'INSUFFICIENT_OWNERS',
      `Pool requires ${owners.threshold} distinct owner signatures, got ${uniq.size}`,
    );
  }
  return Array.from(uniq);
}

function verifyPoolUtxoMatchesState(script: CampaignScriptRef, pool: Pool, poolUtxo: Utxo): string {
  if (poolUtxo.address !== script.scriptAddress) {
    throw new RewardsError('INVALID', 'POOL_UTXO_ADDRESS', 'poolUtxo address does not match scriptAddress');
  }
  const wp2Unit = `${script.policyId}${MARKER_NAME_HEX}`;
  if (assetAmountOnUtxo(poolUtxo, wp2Unit) !== 1n) {
    throw new RewardsError('POLICY', 'MISSING_MARKER_TOKEN', 'poolUtxo must hold exactly 1 WP2 marker token');
  }
  const encodedPool = encodePool(pool);
  const inlineHex = extractInlineDatumHex(poolUtxo);
  if (inlineHex !== null) {
    const decoded = decodePool(inlineHex);
    if (encodePool(decoded) !== encodedPool) {
      throw new RewardsError('CONFLICT', 'POOL_UTXO_DATUM_MISMATCH', 'poolUtxo inline datum differs from currentPool');
    }
  }
  const expectedLovelace = isAdaAsset(pool.asset)
    ? BigInt(pool.reserve) + BigInt(pool.remaining)
    : BigInt(pool.reserve);
  if (assetAmountOnUtxo(poolUtxo, 'lovelace') !== expectedLovelace) {
    throw new RewardsError('CONFLICT', 'POOL_UTXO_LOVELACE', 'poolUtxo lovelace differs from pool accounting');
  }
  if (!isAdaAsset(pool.asset) && assetAmountOnUtxo(poolUtxo, meshUnitForAsset(pool.asset)) !== BigInt(pool.remaining)) {
    throw new RewardsError('CONFLICT', 'POOL_UTXO_ASSET', 'poolUtxo asset balance differs from pool.remaining');
  }
  return encodedPool;
}

function buildDraft(
  anchorUtxo: Utxo,
  builtTx: BuiltTx,
  qStr: string,
  reserveStr: string,
  validUntilMs: number | null,
): Draft {
  const ref = `${anchorUtxo.txHash.toLowerCase()}#${anchorUtxo.outputIndex}`;
  const positiveQ = BigInt(qStr) > 0n ? qStr : '1';
  const preview: Preview = parsePreview({
    ref,
    version: '0',
    q: positiveQ,
    fee: '0',
    reserve: reserveStr,
    networkFee: String(builtTx.fee),
    attachment: '0',
    collateral: '0',
    upper: String(validUntilMs ?? 0),
    digest: builtTx.txHash.toLowerCase(),
  });
  return {
    preview,
    bodyHex: builtTx.tx,
    bodyHash: builtTx.txHash,
  };
}

function summarizeExUnits(builtTx: BuiltTx): { mem: string; steps: string } {
  let mem = 0n;
  let steps = 0n;
  for (const r of builtTx.redeemers) {
    mem += BigInt(r.exUnits.mem);
    steps += BigInt(r.exUnits.steps);
  }
  return { mem: String(mem), steps: String(steps) };
}

function wrapBuildFailure(err: unknown, fallbackReason: string): never {
  if (err instanceof RewardsError) throw err;
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes('script') || lower.includes('evaluat') || lower.includes('min_coin') || lower.includes('output_below_min_coin')) {
    throw new RewardsError('POLICY', fallbackReason, msg);
  }
  throw new RewardsError('INVALID', fallbackReason, msg);
}

export function resolveNetworkId(network: RewardsNetworkInput = 'preprod'): 0 | 1 {
  return network === 'mainnet' ? 1 : 0;
}

export function keyHashToEnterpriseAddress(keyHash: string, networkId: 0 | 1 = 0): string {
  const clean = normHex28(keyHash, 'keyHash');
  return cst.EnterpriseAddress.fromCredentials(networkId, {
    type: cst.CredentialType.KeyHash,
    hash: clean,
  })
    .toAddress()
    .toBech32();
}

export function resolvePaymentKeyHash(address: string): string {
  try {
    const info = cst.deserializeBech32Address(address);
    if (info.pubKeyHash && HASH28_RE.test(info.pubKeyHash)) {
      return info.pubKeyHash.toLowerCase();
    }
    const parsed = cst.deserializeAddress(address).getProps();
    if (parsed.paymentPart?.hash && HASH28_RE.test(parsed.paymentPart.hash)) {
      return parsed.paymentPart.hash.toLowerCase();
    }
  } catch {
    // Fall through to typed error.
  }
  throw new RewardsError('INVALID', 'BAD_ADDRESS', `Cannot resolve key hash from address ${address}`);
}

export function loadRewardsBlueprint(plutusJsonPath = DEFAULT_PLUTUS_BLUEPRINT_PATH): RewardsBlueprint {
  let rawText: string;
  try {
    rawText = readFileSync(plutusJsonPath, 'utf8');
  } catch (err) {
    throw new RewardsError(
      'ABSENT',
      'MISSING_BLUEPRINT',
      `Failed to read blueprint at ${plutusJsonPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let parsed: {
    preamble?: { plutusVersion?: string };
    validators?: Array<{
      title?: string;
      compiledCode?: string;
      hash?: string;
      parameters?: Array<{ title?: string }>;
    }>;
  };
  try {
    parsed = JSON.parse(rawText) as typeof parsed;
  } catch (err) {
    throw new RewardsError(
      'INVALID',
      'MALFORMED_BLUEPRINT',
      `Blueprint is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const validators = Array.isArray(parsed.validators) ? parsed.validators : [];
  const spend = validators.find((v) => v.title === REWARDS_SPEND_TITLE);
  const mintEntry = validators.find((v) => v.title === REWARDS_MINT_TITLE);
  if (!spend || !mintEntry || typeof spend.compiledCode !== 'string' || typeof spend.hash !== 'string') {
    throw new RewardsError('INVALID', 'MISSING_REWARDS_VALIDATOR', 'Blueprint lacks v2/rewards validators');
  }
  if (spend.compiledCode !== mintEntry.compiledCode || spend.hash !== mintEntry.hash) {
    throw new RewardsError('INVALID', 'BLUEPRINT_HASH_MISMATCH', 'Spend and mint blueprint entries differ');
  }
  const paramTitles = (spend.parameters ?? []).map((p) => String(p.title ?? ''));
  if (
    paramTitles.length !== 3 ||
    paramTitles[0] !== 'genesis32' ||
    paramTitles[1] !== 'seed' ||
    paramTitles[2] !== 'attestor_vk'
  ) {
    throw new RewardsError(
      'INVALID',
      'BLUEPRINT_PARAMS_MISMATCH',
      `Unexpected validator parameters: ${paramTitles.join(',')}`,
    );
  }
  return {
    spendTitle: REWARDS_SPEND_TITLE,
    mintTitle: REWARDS_MINT_TITLE,
    plutusVersion: parsed.preamble?.plutusVersion ?? 'v3',
    compiledCode: spend.compiledCode,
    hash: spend.hash,
    parameters: paramTitles,
  };
}

export function encodeOutputReferenceDataHex(txHash: string, outputIndex: number | bigint | string): string {
  const hash = normHex32(txHash, 'txHash');
  const idx = toOutputIndex(outputIndex);
  const list = new cst.PlutusList();
  list.add(cst.PlutusData.newBytes(Uint8Array.from(Buffer.from(hash, 'hex'))));
  list.add(cst.PlutusData.newInteger(BigInt(idx)));
  return cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(0n, list)).toCbor().toLowerCase();
}

export function deriveCampaignScript(input: {
  readonly blueprint?: RewardsBlueprint;
  readonly plutusJsonPath?: string;
  readonly genesis: string;
  readonly seedRef: OutRefInput;
  readonly attestorVk: string;
  readonly network?: RewardsNetworkInput;
}): CampaignScriptRef {
  const blueprint = input.blueprint ?? loadRewardsBlueprint(input.plutusJsonPath);
  const genesis = normHex32(input.genesis, 'genesis');
  const seedTxHash = normHex32(input.seedRef.txHash, 'seedRef.txHash');
  const seedIdx = toOutputIndex(input.seedRef.outputIndex);
  const attestorVk = normHex32(input.attestorVk, 'attestorVk');
  const networkId = resolveNetworkId(input.network);

  const pGenesis = cst.PlutusData.newBytes(Uint8Array.from(Buffer.from(genesis, 'hex'))).toCbor();
  const pSeed = encodeOutputReferenceDataHex(seedTxHash, seedIdx);
  const pVk = cst.PlutusData.newBytes(Uint8Array.from(Buffer.from(attestorVk, 'hex'))).toCbor();

  const applied = cst.applyParamsToScript(blueprint.compiledCode, [pGenesis, pSeed, pVk], 'CBOR');
  const scriptCode = cst.normalizePlutusScript(applied, 'DoubleCBOR');
  const policyId = cst.deserializePlutusScript(scriptCode, 'V3').hash().toLowerCase();
  const poolId = poolIdFromPolicy(policyId);
  const scriptAddress = cst.scriptHashToBech32(policyId, undefined, networkId);

  return {
    policyId,
    poolId,
    scriptCode,
    scriptAddress,
    networkId,
    genesis,
    seedRef: { txHash: seedTxHash, outputIndex: seedIdx },
    attestorVk,
    attestorKeyHash: deriveAttestorKeyHash(attestorVk),
    blueprintHash: blueprint.hash,
  };
}

export function computeMinPoolReserve(options: {
  readonly pool?: Pool;
  readonly owners?: Pool['owners'];
  readonly asset?: Pool['asset'];
  readonly remaining?: string | number | bigint;
  readonly end?: string | number | bigint;
  readonly reserveEstimate?: string | number | bigint;
  readonly targetSlots?: number;
  readonly params?: RewardsProtocolParams;
}): string {
  const params = options.params ?? DEFAULT_PROTOCOL_PARAMETERS;
  const targetSlots = options.targetSlots ?? 8;
  if (!Number.isSafeInteger(targetSlots) || targetSlots < 0 || targetSlots > MAX_REWARD_SLOTS) {
    throw new RewardsError('INVALID', 'BAD_TARGET_SLOTS', `targetSlots must be 0..${MAX_REWARD_SLOTS}`);
  }

  let samplePool: Pool;
  if (options.pool) {
    samplePool = options.pool;
  } else {
    const owners = options.owners;
    if (!owners || !isWellFormedOwners(owners)) {
      throw new RewardsError('INVALID', 'BAD_OWNERS', 'Valid owners required to size pool reserve');
    }
    let asset: Pool['asset'];
    try {
      asset = parseAsset(options.asset ?? { policy: '', name: '' });
    } catch {
      throw new RewardsError('INVALID', 'BAD_ASSET', 'Invalid pool asset');
    }
    const remaining = toAmountString(options.remaining ?? '1000000', 'remaining');
    const end = toAmountString(options.end ?? '2000000000000', 'end');
    const reserveEstimate = toAmountString(options.reserveEstimate ?? '10000000', 'reserveEstimate');
    const dummyHashes: string[] = [];
    for (let i = 0; i < targetSlots; i += 1) {
      const byte = i.toString(16).padStart(2, '0');
      dummyHashes.push(`${byte}${'ab'.repeat(31)}`);
    }
    samplePool = {
      id: 'aa'.repeat(32),
      owners,
      attestorKey: 'bb'.repeat(28),
      asset,
      remaining,
      end,
      usedHashes: dummyHashes,
      revokedHashes: [],
      reserve: reserveEstimate,
    };
  }

  const dummyPolicy = samplePool.id.slice(0, 56);
  const dummyAddr = cst.scriptHashToBech32(dummyPolicy, undefined, 0);
  const datumHex = encodePool(samplePool);
  const value: Record<string, bigint> = {
    lovelace: BigInt(samplePool.reserve),
    [`${dummyPolicy}${MARKER_NAME_HEX}`]: 1n,
  };
  if (!isAdaAsset(samplePool.asset) && BigInt(samplePool.remaining) > 0n) {
    value[meshUnitForAsset(samplePool.asset)] = BigInt(samplePool.remaining);
  }

  const required = minCoin(
    output({
      address: dummyAddr,
      value,
      datum: { type: 'inline', data: { type: 'CBOR', content: datumHex } },
    }),
    params,
  );
  return String(required);
}

export function computeMinPayoutLovelace(options: {
  readonly asset: Pool['asset'];
  readonly q: string | number | bigint;
  readonly payoutAddress?: string;
  readonly params?: RewardsProtocolParams;
}): string {
  let asset: Pool['asset'];
  try {
    asset = parseAsset(options.asset);
  } catch {
    throw new RewardsError('INVALID', 'BAD_ASSET', 'Invalid payout asset');
  }
  const q = toAmountString(options.q, 'q');
  if (isAdaAsset(asset)) {
    return q;
  }
  const addr = options.payoutAddress ?? keyHashToEnterpriseAddress('11'.repeat(28), 0);
  const required = minCoin(
    output({
      address: addr,
      value: {
        lovelace: 1_000_000n,
        [meshUnitForAsset(asset)]: BigInt(q),
      },
    }),
    options.params ?? DEFAULT_PROTOCOL_PARAMETERS,
  );
  return String(required);
}

export async function buildCreatePoolTx(input: CreatePoolTxInput): Promise<BuiltRewardsTx> {
  if (!isWellFormedOwners(input.owners)) {
    throw new RewardsError('INVALID', 'BAD_OWNERS', 'Invalid pool owners');
  }
  let asset: Pool['asset'];
  try {
    asset = parseAsset(input.asset);
  } catch {
    throw new RewardsError('INVALID', 'BAD_ASSET', 'Invalid campaign asset');
  }
  const remaining = toAmountString(input.remaining, 'remaining');
  if (BigInt(remaining) <= 0n) {
    throw new RewardsError('POLICY', 'NON_POSITIVE_REMAINING', 'CreatePool remaining must be positive');
  }
  const end = toAmountString(input.end, 'end');
  const seedUtxo = normalizeUtxo(input.seedUtxo, 'seed');
  const fundingUtxos = (input.fundingUtxos ?? []).map((u) => normalizeUtxo(u, 'funding'));
  const { builder, network, params } = createBuilder(input.txOptions);

  const script = deriveCampaignScript({
    ...(input.blueprint ? { blueprint: input.blueprint } : {}),
    ...(input.txOptions?.blueprintPath ? { plutusJsonPath: input.txOptions.blueprintPath } : {}),
    genesis: input.genesis,
    seedRef: { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex },
    attestorVk: input.attestorVk,
    network,
  });

  const initialTemplate: Pool = parsePool({
    id: script.poolId,
    owners: input.owners,
    attestorKey: script.attestorKeyHash,
    asset,
    remaining,
    end,
    usedHashes: [],
    revokedHashes: [],
    reserve: '5000000',
  });
  const initialMinReserve = BigInt(computeMinPoolReserve({ pool: initialTemplate, params }));
  const computedTargetReserve = BigInt(
    computeMinPoolReserve({
      owners: input.owners,
      asset,
      remaining,
      end,
      reserveEstimate: initialTemplate.reserve,
      targetSlots: input.capacitySlots ?? 8,
      params,
    }),
  );

  const reserve = input.reserve !== undefined ? toAmountString(input.reserve, 'reserve') : String(computedTargetReserve);
  if (BigInt(reserve) < initialMinReserve) {
    throw new RewardsError(
      'POLICY',
      'RESERVE_BELOW_MIN_COIN',
      `Pool reserve ${reserve} is below required minCoin ${initialMinReserve}`,
    );
  }

  const initialPool: Pool = parsePool({
    ...initialTemplate,
    reserve,
  });
  if (!isWellFormedPool(initialPool)) {
    throw new RewardsError('INVALID', 'MALFORMED_POOL', 'Initial pool failed structural check');
  }

  const ownerSigners = selectOwnerSigners(initialPool.owners, input.signerKeyHashes);
  const datumHex = encodePool(initialPool);
  const mintRedeemerHex = encodeMintAction('CreatePool');
  const wp2Unit = `${script.policyId}${MARKER_NAME_HEX}`;

  const poolLovelace = isAdaAsset(asset)
    ? BigInt(initialPool.reserve) + BigInt(initialPool.remaining)
    : BigInt(initialPool.reserve);
  const poolValue: Record<string, bigint> = {
    lovelace: poolLovelace,
    [wp2Unit]: 1n,
  };
  if (!isAdaAsset(asset)) {
    poolValue[meshUnitForAsset(asset)] = BigInt(initialPool.remaining);
  }

  const seenInputs = new Set<string>([utxoKey(seedUtxo)]);
  const extraInputs: Utxo[] = [];
  for (const u of fundingUtxos) {
    const k = utxoKey(u);
    if (!seenInputs.has(k)) {
      seenInputs.add(k);
      extraInputs.push(u);
    }
  }
  const allInputs = [seedUtxo, ...extraInputs];
  const explicitCollateral = input.collateralUtxo
    ? normalizeUtxo(input.collateralUtxo, 'collateral')
    : extraInputs.find((u) => {
        try {
          verifyUtxoIsAdaOnly(u, 'collateral');
          return assetAmountOnUtxo(u, 'lovelace') >= 5_000_000n;
        } catch {
          return false;
        }
      });
  if (!explicitCollateral) {
    throw new RewardsError('INVALID', 'MISSING_COLLATERAL', 'collateralUtxo required for Plutus CreatePool tx');
  }
  verifyUtxoIsAdaOnly(explicitCollateral, 'collateral');

  const parts: TxPart[] = [
    ...allInputs.map((u) => spend.pubKey({ utxo: u })),
    collateral({ utxo: explicitCollateral }),
    mint.plutus({
      script: { version: 'V3', code: script.scriptCode },
      assets: { [MARKER_NAME_HEX]: 1n },
      redeemer: { data: { type: 'CBOR', content: mintRedeemerHex } },
    }),
    output({
      address: script.scriptAddress,
      value: poolValue,
      datum: { type: 'inline', data: { type: 'CBOR', content: datumHex } },
      label: 'pool',
    }),
    ...ownerSigners.map((keyHash) => guard.pubKey({ keyHash })),
  ];

  try {
    const builtTx = await builder.build(parts, {
      payer: { changeAddress: input.changeAddress, utxos: [] },
      topUpCollateral: false,
    });
    const poolOutput = outputOf(builtTx, 'pool') ?? null;
    return {
      action: 'CreatePool',
      builtTx,
      bodyHash: builtTx.txHash,
      unsignedTxHex: builtTx.tx,
      txHash: builtTx.txHash,
      fee: String(builtTx.fee),
      exUnits: summarizeExUnits(builtTx),
      script,
      pool: initialPool,
      poolDatumHex: datumHex,
      poolOutput,
      payoutOutput: null,
      recoveryOutput: null,
      changeOutputs: [...builtTx.change],
      requiredSigners: builtTx.signers.keyHashes,
      validFromMs: null,
      validUntilMs: null,
      draft: buildDraft(seedUtxo, builtTx, initialPool.remaining, initialPool.reserve, null),
    };
  } catch (err) {
    wrapBuildFailure(err, 'CREATE_POOL_BUILD_FAILED');
  }
}

export async function buildRedeemTx(input: RedeemTxInput): Promise<BuiltRewardsTx> {
  const { builder, network, params } = createBuilder(input.txOptions);
  const slotConfig = resolveSlotConfig(network);
  const event = normHex32(input.attestation.event, 'attestation.event');
  const key = normHex28(input.attestation.key, 'attestation.key');
  const q = toAmountString(input.attestation.q, 'attestation.q');
  const expiry = toAmountString(input.attestation.expiry, 'attestation.expiry');
  if (typeof input.attestation.signature !== 'string' || !SIG64_RE.test(input.attestation.signature)) {
    throw new RewardsError('INVALID', 'BAD_SIGNATURE', 'attestation.signature must be 64-byte hex');
  }
  const signature = input.attestation.signature.toLowerCase();

  const poolUtxo = normalizeUtxo(input.poolUtxo, 'pool');
  const feeUtxos = input.feeUtxos.map((u) => normalizeUtxo(u, 'fee'));
  const collateralUtxo = normalizeUtxo(input.collateralUtxo, 'collateral');

  verifyPoolUtxoMatchesState(input.script, input.currentPool, poolUtxo);

  const poolEndBig = BigInt(input.currentPool.end);
  const expiryBig = BigInt(expiry);
  const limitBig = poolEndBig <= expiryBig ? poolEndBig : expiryBig;

  let validUntilMs: number;
  if (input.validUntilMs !== undefined) {
    validUntilMs = toSafeNumberMs(input.validUntilMs, 'validUntilMs');
  } else {
    const rawLimit = toSafeNumberMs(limitBig, 'validityLimit');
    validUntilMs = floorSlotMs(rawLimit, slotConfig);
  }
  let validFromMs: number;
  if (input.validFromMs !== undefined) {
    validFromMs = toSafeNumberMs(input.validFromMs, 'validFromMs');
  } else if (input.nowMs !== undefined) {
    validFromMs = floorSlotMs(toSafeNumberMs(input.nowMs, 'nowMs'), slotConfig);
  } else {
    validFromMs = validUntilMs - Math.max(60_000, slotConfig.slotLength);
  }

  if (validFromMs >= validUntilMs) {
    throw new RewardsError('POLICY', 'INVALID_REDEEM_WINDOW', 'validFromMs must be strictly before validUntilMs');
  }
  if (BigInt(validUntilMs) > limitBig) {
    throw new RewardsError('POLICY', 'EXPIRED_OR_INVALID_WINDOW', 'validUntilMs exceeds min(pool.end, attestation.expiry)');
  }

  const redeemAction: Reward = {
    name: 'Redeem',
    event,
    key,
    q,
    expiry,
    signature,
  };
  const derived = derivePoolState(
    input.currentPool,
    redeemAction,
    String(validFromMs),
    String(validUntilMs),
    {
      genesis: input.script.genesis,
      attestorKeys: new Map([[input.script.attestorKeyHash, input.script.attestorVk]]),
    },
  );
  if (!derived) {
    throw new RewardsError('INVALID', 'UNEXPECTED_NULL_POOL', 'Redeem transition produced null pool');
  }
  const nextPool: Pool = derived;

  const payoutAddress = input.payoutAddress ?? keyHashToEnterpriseAddress(key, input.script.networkId);
  const resolvedPayoutKey = resolvePaymentKeyHash(payoutAddress);
  if (resolvedPayoutKey !== key) {
    throw new RewardsError('AUTH', 'PAYOUT_KEY_MISMATCH', 'payoutAddress payment key hash does not match beneficiary');
  }

  if (feeUtxos.length === 0) {
    throw new RewardsError('INVALID', 'MISSING_FEE_UTXOS', 'Redeem requires at least one ADA-only fee UTxO');
  }
  for (const u of feeUtxos) {
    verifyUtxoIsAdaOnly(u, 'fee');
  }
  verifyUtxoIsAdaOnly(collateralUtxo, 'collateral');
  if (!feeUtxos.some((u) => u.address === input.changeAddress)) {
    throw new RewardsError(
      'POLICY',
      'CHANGE_ADDRESS_NOT_EXTERNAL',
      'changeAddress must match an external fee UTxO address under rewards.ak',
    );
  }

  const nextDatumHex = encodePool(nextPool);
  const nextMinCoin = BigInt(computeMinPoolReserve({ pool: nextPool, params }));
  if (BigInt(nextPool.reserve) < nextMinCoin) {
    throw new RewardsError(
      'POLICY',
      'RESERVE_BELOW_MIN_COIN',
      `Pool reserve ${nextPool.reserve} cannot cover continuation minCoin ${nextMinCoin}`,
    );
  }

  const wp2Unit = `${input.script.policyId}${MARKER_NAME_HEX}`;
  const nextPoolLovelace = isAdaAsset(nextPool.asset)
    ? BigInt(nextPool.reserve) + BigInt(nextPool.remaining)
    : BigInt(nextPool.reserve);
  const nextPoolValue: Record<string, bigint> = {
    lovelace: nextPoolLovelace,
    [wp2Unit]: 1n,
  };
  if (!isAdaAsset(nextPool.asset) && BigInt(nextPool.remaining) > 0n) {
    nextPoolValue[meshUnitForAsset(nextPool.asset)] = BigInt(nextPool.remaining);
  }

  const payoutValue: Record<string, bigint> = isAdaAsset(nextPool.asset)
    ? { lovelace: BigInt(q) }
    : {
        lovelace: BigInt(
          input.payoutLovelace !== undefined
            ? toAmountString(input.payoutLovelace, 'payoutLovelace')
            : computeMinPayoutLovelace({ asset: nextPool.asset, q, payoutAddress, params }),
        ),
        [meshUnitForAsset(nextPool.asset)]: BigInt(q),
      };

  const redeemRedeemerHex = encodeReward(redeemAction);
  const extraGuards = new Set<string>([key]);
  for (const k of input.feeSignerKeyHashes ?? []) {
    extraGuards.add(normHex28(k, 'feeSignerKeyHash'));
  }

  const parts: TxPart[] = [
    spend.plutus({
      utxo: poolUtxo,
      script: { version: 'V3', code: input.script.scriptCode },
      redeemer: { data: { type: 'CBOR', content: redeemRedeemerHex } },
    }),
    ...feeUtxos.map((u) => spend.pubKey({ utxo: u })),
    collateral({ utxo: collateralUtxo }),
    output({
      address: input.script.scriptAddress,
      value: nextPoolValue,
      datum: { type: 'inline', data: { type: 'CBOR', content: nextDatumHex } },
      label: 'pool',
    }),
    output({
      address: payoutAddress,
      value: payoutValue,
      label: 'payout',
    }),
    validity({ from: validFromMs, until: validUntilMs }),
    ...Array.from(extraGuards).map((keyHash) => guard.pubKey({ keyHash })),
  ];

  try {
    const builtTx = await builder.build(parts, {
      payer: { changeAddress: input.changeAddress, utxos: [] },
      topUpCollateral: false,
    });
    return {
      action: 'Redeem',
      builtTx,
      bodyHash: builtTx.txHash,
      unsignedTxHex: builtTx.tx,
      txHash: builtTx.txHash,
      fee: String(builtTx.fee),
      exUnits: summarizeExUnits(builtTx),
      script: input.script,
      pool: nextPool,
      poolDatumHex: nextDatumHex,
      poolOutput: outputOf(builtTx, 'pool') ?? null,
      payoutOutput: outputOf(builtTx, 'payout') ?? null,
      recoveryOutput: null,
      changeOutputs: [...builtTx.change],
      requiredSigners: builtTx.signers.keyHashes,
      validFromMs,
      validUntilMs,
      draft: buildDraft(poolUtxo, builtTx, q, nextPool.reserve, validUntilMs),
    };
  } catch (err) {
    wrapBuildFailure(err, 'REDEEM_BUILD_FAILED');
  }
}

export async function buildRevokeTx(input: RevokeTxInput): Promise<BuiltRewardsTx> {
  const { builder, params } = createBuilder(input.txOptions);
  const hash = normHex32(input.hash, 'hash');
  const poolUtxo = normalizeUtxo(input.poolUtxo, 'pool');
  const feeUtxos = input.feeUtxos.map((u) => normalizeUtxo(u, 'fee'));
  const collateralUtxo = normalizeUtxo(input.collateralUtxo, 'collateral');

  verifyPoolUtxoMatchesState(input.script, input.currentPool, poolUtxo);

  const ownerSigners = selectOwnerSigners(input.currentPool.owners, input.signerKeyHashes);
  const revokeAction: Reward = { name: 'Revoke', hash };
  const nowStr = String(input.nowMs ?? 0n);
  const upperStr = String((input.nowMs !== undefined ? BigInt(input.nowMs) : 0n) + 1000n);
  const derived = derivePoolState(
    input.currentPool,
    revokeAction,
    nowStr,
    upperStr,
    {
      genesis: input.script.genesis,
      attestorKeys: new Map([[input.script.attestorKeyHash, input.script.attestorVk]]),
    },
  );
  if (!derived) {
    throw new RewardsError('INVALID', 'UNEXPECTED_NULL_POOL', 'Revoke transition produced null pool');
  }
  const nextPool: Pool = derived;

  if (feeUtxos.length === 0) {
    throw new RewardsError('INVALID', 'MISSING_FEE_UTXOS', 'Revoke requires at least one ADA-only fee UTxO');
  }
  for (const u of feeUtxos) {
    verifyUtxoIsAdaOnly(u, 'fee');
  }
  verifyUtxoIsAdaOnly(collateralUtxo, 'collateral');
  if (!feeUtxos.some((u) => u.address === input.changeAddress)) {
    throw new RewardsError(
      'POLICY',
      'CHANGE_ADDRESS_NOT_EXTERNAL',
      'changeAddress must match an external fee UTxO address under rewards.ak',
    );
  }

  const nextDatumHex = encodePool(nextPool);
  const nextMinCoin = BigInt(computeMinPoolReserve({ pool: nextPool, params }));
  if (BigInt(nextPool.reserve) < nextMinCoin) {
    throw new RewardsError(
      'POLICY',
      'RESERVE_BELOW_MIN_COIN',
      `Pool reserve ${nextPool.reserve} cannot cover continuation minCoin ${nextMinCoin}`,
    );
  }

  const wp2Unit = `${input.script.policyId}${MARKER_NAME_HEX}`;
  const nextPoolLovelace = isAdaAsset(nextPool.asset)
    ? BigInt(nextPool.reserve) + BigInt(nextPool.remaining)
    : BigInt(nextPool.reserve);
  const nextPoolValue: Record<string, bigint> = {
    lovelace: nextPoolLovelace,
    [wp2Unit]: 1n,
  };
  if (!isAdaAsset(nextPool.asset) && BigInt(nextPool.remaining) > 0n) {
    nextPoolValue[meshUnitForAsset(nextPool.asset)] = BigInt(nextPool.remaining);
  }

  const revokeRedeemerHex = encodeReward(revokeAction);
  const guardKeys = new Set<string>(ownerSigners);
  for (const k of input.feeSignerKeyHashes ?? []) {
    guardKeys.add(normHex28(k, 'feeSignerKeyHash'));
  }

  const parts: TxPart[] = [
    spend.plutus({
      utxo: poolUtxo,
      script: { version: 'V3', code: input.script.scriptCode },
      redeemer: { data: { type: 'CBOR', content: revokeRedeemerHex } },
    }),
    ...feeUtxos.map((u) => spend.pubKey({ utxo: u })),
    collateral({ utxo: collateralUtxo }),
    output({
      address: input.script.scriptAddress,
      value: nextPoolValue,
      datum: { type: 'inline', data: { type: 'CBOR', content: nextDatumHex } },
      label: 'pool',
    }),
    ...Array.from(guardKeys).map((keyHash) => guard.pubKey({ keyHash })),
  ];

  try {
    const builtTx = await builder.build(parts, {
      payer: { changeAddress: input.changeAddress, utxos: [] },
      topUpCollateral: false,
    });
    return {
      action: 'Revoke',
      builtTx,
      bodyHash: builtTx.txHash,
      unsignedTxHex: builtTx.tx,
      txHash: builtTx.txHash,
      fee: String(builtTx.fee),
      exUnits: summarizeExUnits(builtTx),
      script: input.script,
      pool: nextPool,
      poolDatumHex: nextDatumHex,
      poolOutput: outputOf(builtTx, 'pool') ?? null,
      payoutOutput: null,
      recoveryOutput: null,
      changeOutputs: [...builtTx.change],
      requiredSigners: builtTx.signers.keyHashes,
      validFromMs: null,
      validUntilMs: null,
      draft: buildDraft(poolUtxo, builtTx, '1', nextPool.reserve, null),
    };
  } catch (err) {
    wrapBuildFailure(err, 'REVOKE_BUILD_FAILED');
  }
}

export async function buildClosePoolTx(input: ClosePoolTxInput): Promise<BuiltRewardsTx> {
  const { builder, network, params } = createBuilder(input.txOptions);
  const slotConfig = resolveSlotConfig(network);
  const poolUtxo = normalizeUtxo(input.poolUtxo, 'pool');
  const feeUtxos = input.feeUtxos.map((u) => normalizeUtxo(u, 'fee'));
  const collateralUtxo = normalizeUtxo(input.collateralUtxo, 'collateral');

  verifyPoolUtxoMatchesState(input.script, input.currentPool, poolUtxo);

  const ownerSigners = selectOwnerSigners(input.currentPool.owners, input.signerKeyHashes);
  const remainingBig = BigInt(input.currentPool.remaining);
  const poolEndBig = BigInt(input.currentPool.end);

  let validFromMs: number | null = null;
  let validUntilMs: number | null = null;
  let lowerStr: string;
  let upperStr: string;

  if (remainingBig > 0n) {
    const rawFrom =
      input.validFromMs !== undefined
        ? toSafeNumberMs(input.validFromMs, 'validFromMs')
        : input.nowMs !== undefined
          ? toSafeNumberMs(input.nowMs, 'nowMs')
          : ceilSlotMs(toSafeNumberMs(poolEndBig, 'pool.end'), slotConfig);
    validFromMs = rawFrom;
    const effectiveLowerBig = BigInt(ceilSlotMs(rawFrom, slotConfig));
    lowerStr = String(effectiveLowerBig);
    if (input.validUntilMs !== undefined) {
      validUntilMs = toSafeNumberMs(input.validUntilMs, 'validUntilMs');
      upperStr = String(validUntilMs);
    } else {
      upperStr = String(effectiveLowerBig + 60_000n);
    }
  } else {
    const baseMs = BigInt(input.nowMs ?? 0n);
    lowerStr = String(baseMs);
    upperStr = String(baseMs + 60_000n);
  }

  derivePoolState(
    input.currentPool,
    { name: 'Close' },
    lowerStr,
    upperStr,
    {
      genesis: input.script.genesis,
      attestorKeys: new Map([[input.script.attestorKeyHash, input.script.attestorVk]]),
    },
  );

  if (feeUtxos.length === 0) {
    throw new RewardsError('INVALID', 'MISSING_FEE_UTXOS', 'Close requires at least one ADA-only fee UTxO');
  }
  for (const u of feeUtxos) {
    verifyUtxoIsAdaOnly(u, 'fee');
  }
  verifyUtxoIsAdaOnly(collateralUtxo, 'collateral');

  const firstOwnerAddress =
    input.ownerRecoveryAddress ??
    keyHashToEnterpriseAddress(input.currentPool.owners.keys[0]!, input.script.networkId);
  if (resolvePaymentKeyHash(firstOwnerAddress) !== input.currentPool.owners.keys[0]) {
    throw new RewardsError(
      'AUTH',
      'RECOVERY_OWNER_MISMATCH',
      'ownerRecoveryAddress must match owners.keys[0] under rewards.ak',
    );
  }

  const recoveryMinLovelace = isAdaAsset(input.currentPool.asset)
    ? BigInt(input.currentPool.reserve) + remainingBig
    : (() => {
        const expectedLov = BigInt(input.currentPool.reserve);
        if (remainingBig === 0n) return expectedLov;
        const mc = BigInt(
          computeMinPayoutLovelace({
            asset: input.currentPool.asset,
            q: input.currentPool.remaining,
            payoutAddress: firstOwnerAddress,
            params,
          }),
        );
        return expectedLov >= mc ? expectedLov : mc;
      })();

  const recoveryValue: Record<string, bigint> = {
    lovelace: recoveryMinLovelace,
  };
  if (!isAdaAsset(input.currentPool.asset) && remainingBig > 0n) {
    recoveryValue[meshUnitForAsset(input.currentPool.asset)] = remainingBig;
  }

  const closeRedeemerHex = encodeReward({ name: 'Close' });
  const burnRedeemerHex = encodeMintAction('BurnPool');
  const guardKeys = new Set<string>(ownerSigners);
  for (const k of input.feeSignerKeyHashes ?? []) {
    guardKeys.add(normHex28(k, 'feeSignerKeyHash'));
  }

  const parts: TxPart[] = [
    spend.plutus({
      utxo: poolUtxo,
      script: { version: 'V3', code: input.script.scriptCode },
      redeemer: { data: { type: 'CBOR', content: closeRedeemerHex } },
    }),
    mint.plutus({
      script: { version: 'V3', code: input.script.scriptCode },
      assets: { [MARKER_NAME_HEX]: -1n },
      redeemer: { data: { type: 'CBOR', content: burnRedeemerHex } },
    }),
    ...feeUtxos.map((u) => spend.pubKey({ utxo: u })),
    collateral({ utxo: collateralUtxo }),
    output({
      address: firstOwnerAddress,
      value: recoveryValue,
      label: 'recovery',
    }),
    ...Array.from(guardKeys).map((keyHash) => guard.pubKey({ keyHash })),
  ];

  if (validFromMs !== null) {
    parts.push(
      validity(
        validUntilMs !== null ? { from: validFromMs, until: validUntilMs } : { from: validFromMs },
      ),
    );
  }

  try {
    const builtTx = await builder.build(parts, {
      payer: { changeAddress: input.changeAddress, utxos: [] },
      topUpCollateral: false,
    });
    const recoveredQ = remainingBig > 0n ? input.currentPool.remaining : input.currentPool.reserve;
    return {
      action: 'Close',
      builtTx,
      bodyHash: builtTx.txHash,
      unsignedTxHex: builtTx.tx,
      txHash: builtTx.txHash,
      fee: String(builtTx.fee),
      exUnits: summarizeExUnits(builtTx),
      script: input.script,
      pool: null,
      poolDatumHex: null,
      poolOutput: null,
      payoutOutput: null,
      recoveryOutput: outputOf(builtTx, 'recovery') ?? null,
      changeOutputs: [...builtTx.change],
      requiredSigners: builtTx.signers.keyHashes,
      validFromMs,
      validUntilMs,
      draft: buildDraft(poolUtxo, builtTx, recoveredQ, input.currentPool.reserve, validUntilMs),
    };
  } catch (err) {
    wrapBuildFailure(err, 'CLOSE_POOL_BUILD_FAILED');
  }
}

export async function signBuiltRewardsTx(
  builtTx: BuiltTx,
  privateKeysHex: readonly string[],
): Promise<SignedRewardsTx> {
  if (!Array.isArray(privateKeysHex) || privateKeysHex.length === 0) {
    throw new RewardsError('INVALID', 'NO_SIGNER_KEYS', 'At least one signing key is required');
  }
  const signers = privateKeysHex.map((sk) => keySigner(sk));
  try {
    await builtTx.sign({ signers, partial: false });
  } catch (err) {
    throw new RewardsError(
      'AUTH',
      'SIGNING_FAILED',
      err instanceof Error ? err.message : String(err),
    );
  }
  const signedTxHex = builtTx.signedTx;
  if (!signedTxHex) {
    throw new RewardsError('AUTH', 'INCOMPLETE_SIGNATURES', 'Transaction still misses required signatures');
  }
  const txObj = cst.Transaction.fromCbor(cst.TxCBOR(signedTxHex));
  const witnessSetHex = txObj.witnessSet().toCbor().toLowerCase();
  const verifiedKeys = await signedKeyHashes(signedTxHex);
  return {
    signedTxHex,
    txHash: builtTx.txHash,
    bodyHash: builtTx.txHash,
    witnessSetHex,
    witness: {
      bodyHash: builtTx.txHash,
      witnessSetHex,
    },
    signedKeyHashes: verifiedKeys,
  };
}

export async function addWitnessesToRewardsTx(
  builtTx: BuiltTx,
  ...witnessesOrTxs: string[]
): Promise<SignedRewardsTx> {
  try {
    await builtTx.addWitnesses(...witnessesOrTxs);
  } catch (err) {
    throw new RewardsError(
      'AUTH',
      'WITNESS_REJECTED',
      err instanceof Error ? err.message : String(err),
    );
  }
  const signedTxHex = builtTx.signedTx;
  if (!signedTxHex) {
    throw new RewardsError(
      'AUTH',
      'MISSING_WITNESSES',
      `Missing signatures for: ${builtTx.missing.map((m) => m.keyHash).join(',')}`,
    );
  }
  const txObj = cst.Transaction.fromCbor(cst.TxCBOR(signedTxHex));
  const witnessSetHex = txObj.witnessSet().toCbor().toLowerCase();
  const verifiedKeys = await signedKeyHashes(signedTxHex);
  return {
    signedTxHex,
    txHash: builtTx.txHash,
    bodyHash: builtTx.txHash,
    witnessSetHex,
    witness: {
      bodyHash: builtTx.txHash,
      witnessSetHex,
    },
    signedKeyHashes: verifiedKeys,
  };
}

export function createRewardsChainSubmitter(txOptions: RewardsTxOptions): RewardsChainSubmitter {
  return {
    buildCreatePool(input: CreatePoolTxInput): Promise<BuiltRewardsTx> {
      return buildCreatePoolTx({
        ...input,
        txOptions: { ...txOptions, ...input.txOptions },
      });
    },
    buildRedeem(input: RedeemTxInput): Promise<BuiltRewardsTx> {
      return buildRedeemTx({
        ...input,
        txOptions: { ...txOptions, ...input.txOptions },
      });
    },
    buildRevoke(input: RevokeTxInput): Promise<BuiltRewardsTx> {
      return buildRevokeTx({
        ...input,
        txOptions: { ...txOptions, ...input.txOptions },
      });
    },
    buildClosePool(input: ClosePoolTxInput): Promise<BuiltRewardsTx> {
      return buildClosePoolTx({
        ...input,
        txOptions: { ...txOptions, ...input.txOptions },
      });
    },
    async submitSignedTx(signedTxHex: string): Promise<string> {
      if (txOptions.submitter) {
        return txOptions.submitter.submitTx(signedTxHex);
      }
      if (txOptions.provider?.submitTx) {
        return txOptions.provider.submitTx(signedTxHex);
      }
      throw new RewardsError(
        'POLICY',
        'NO_CHAIN_SUBMITTER',
        'RewardsChainSubmitter requires a provider or submitter for live submission',
      );
    },
  };
}
