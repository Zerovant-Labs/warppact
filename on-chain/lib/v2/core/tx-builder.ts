import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  action as parseAction,
  preview as parsePreview,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, Preview, State } from '@warppact/contracts-v2';
import {
  computeFee,
  evaluateState,
  findBalance,
  findGrant,
  findMerchant,
  findRule,
  hasThreshold,
} from '../policy/evaluator.ts';
import type { Asset, Grant, Owners, Settings } from '../policy/evaluator.ts';
import {
  ACTION_CONSTRUCTORS,
  MARKER_NAME_HEX,
  encodeAction,
  encodeEnvelope,
  encodeState,
  isWellFormedState,
  ownersHash,
  vaultId,
} from './index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PLUTUS_JSON_PATH = path.resolve(__dirname, '../../../plutus.json');
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export type CoreProtocolParams = {
  epoch: number;
  coinsPerUtxoSize: number;
  priceMem: number;
  priceStep: number;
  minFeeA: number;
  minFeeB: number;
  keyDeposit: number;
  maxTxSize: number;
  maxValSize: number;
  poolDeposit: number;
  maxCollateralInputs: number;
  decentralisation: number;
  maxBlockSize: number;
  collateralPercent: number;
  maxBlockHeaderSize: number;
  minPoolCost: string;
  maxTxExMem: string;
  maxTxExSteps: string;
  maxBlockExMem: string;
  maxBlockExSteps: string;
  minFeeRefScriptCostPerByte: number;
};

export type CoreCustomNetworkConfig = {
  readonly name?: string;
  readonly networkId: 0 | 1;
  readonly magic?: number;
  readonly systemStart: string | number | Date;
  readonly slotLengthMs: number;
  readonly epochLength: number;
  readonly zeroSlot?: number;
};

export type CoreNetworkInput = 'preprod' | 'preview' | 'mainnet' | CoreCustomNetworkConfig;

export type CoreUtxo = {
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly value: Record<string, bigint>;
  readonly datum?: unknown;
  readonly script?: unknown;
};

export type CoreUtxoInput = CoreUtxo | Record<string, unknown> | string;

export type CorePayer = {
  readonly changeAddress: string;
  readonly utxos: readonly CoreUtxoInput[];
} | string;

export type CoreTxPart = Record<string, unknown>;

export type CoreBuiltTx = {
  readonly tx: string;
  readonly txHash: string;
  readonly fee: bigint;
  readonly exUnits: { readonly mem: bigint; readonly steps: bigint };
  readonly inputs: readonly CoreUtxo[];
  readonly outputs: readonly CoreUtxo[];
  readonly change: readonly CoreUtxo[];
  readonly collateral?: { readonly total: bigint };
  readonly signedTx: string | undefined;
  readonly partialTx: string;
  readonly missing: ReadonlyArray<{ readonly keyHash: string }>;
  sign(options?: { signers?: readonly unknown[]; partial?: boolean }): Promise<CoreBuiltTx>;
};

interface MeshCommonModule {
  DEFAULT_PROTOCOL_PARAMETERS: CoreProtocolParams;
  DEFAULT_V1_COST_MODEL_LIST: number[];
  DEFAULT_V2_COST_MODEL_LIST: number[];
  DEFAULT_V3_COST_MODEL_LIST: number[];
  customNetwork(params: {
    name?: string;
    networkId?: 0 | 1;
    magic?: number;
    systemStart: string | number | Date;
    slotLengthMs: number;
    epochLength: number;
    zeroSlot?: number;
  }): CoreCustomNetworkConfig;
}

interface MeshCstModule {
  PlutusData: {
    newBytes(bytes: Uint8Array): { toCbor(): string };
    newInteger(value: bigint): { toCbor(): string };
    newConstrPlutusData(constr: unknown): { toCbor(): string };
  };
  Serialization: {
    PlutusList: new () => { add(item: unknown): void };
    ConstrPlutusData: new (tag: bigint, list: unknown) => unknown;
  };
  Cardano: {
    CredentialType: { KeyHash: number; ScriptHash: number };
    EnterpriseAddress: {
      fromCredentials(
        networkId: number,
        credential: { type: number; hash: string },
      ): { toAddress(): { toBech32(): string; toBytes(): string } };
    };
    Address: {
      fromBytes(hex: string): { toBech32(): string };
      fromBech32(bech32: string): { toBytes(): string };
    };
  };
  Crypto: {
    Hash28ByteBase16(hex: string): string;
  };
  blake2b: {
    hash(data: Uint8Array, digestLength: number): string;
  };
  applyParamsToScript(compiledCode: string, params: string[], type: 'CBOR'): string;
  normalizePlutusScript(code: string, format: 'DoubleCBOR' | 'SingleCBOR'): string;
  deserializePlutusScript(code: string, version: 'V3'): { hash(): { toString(): string } };
}

interface MeshTxInstance {
  scriptAddress(script: { code: string; version: 'V3' }): string;
  slotAt(time: number | bigint | Date, round?: 'down' | 'up'): number;
  timeAt(slot: number | bigint): number;
  build(parts: readonly CoreTxPart[], options?: Record<string, unknown>): Promise<CoreBuiltTx>;
}

interface MeshTransactionModule {
  TxBuilder: new (options: {
    network: CoreNetworkInput;
    params?: CoreProtocolParams;
    costModels?: number[][];
    evaluator?: null;
  }) => MeshTxInstance;
  spend: {
    pubKey(params: Record<string, unknown>): CoreTxPart;
    plutus(params: Record<string, unknown>): CoreTxPart;
  };
  mint: {
    plutus(params: Record<string, unknown>): CoreTxPart;
  };
  withdrawal: {
    plutus(params: Record<string, unknown>): CoreTxPart;
  };
  output(params: Record<string, unknown>): CoreTxPart;
  guard: {
    pubKey(params: { keyHash: string }): CoreTxPart;
  };
  certificate: {
    legacyStakeRegistration(params: Record<string, unknown>): CoreTxPart;
  };
  validity(params: Record<string, unknown>): CoreTxPart;
  keySigner(keyHex: string): unknown;
  toUtxo(given: CoreUtxoInput): CoreUtxo;
}

const require = createRequire(import.meta.url);
const meshCommon = require('@meshsdk/common') as MeshCommonModule;
const meshCst = require('@meshsdk/core-cst') as MeshCstModule;
const meshTx = require('@meshsdk/transaction') as MeshTransactionModule;

export const DEFAULT_CORE_PROTOCOL_PARAMS: CoreProtocolParams = {
  ...meshCommon.DEFAULT_PROTOCOL_PARAMETERS,
  maxTxSize: 65536,
  minFeeRefScriptCostPerByte: 15,
};

export const CONWAY_CORE_PROTOCOL_PARAMS: CoreProtocolParams = {
  ...meshCommon.DEFAULT_PROTOCOL_PARAMETERS,
  maxTxSize: 16384,
  minFeeRefScriptCostPerByte: 15,
};

export const DEFAULT_CORE_COST_MODELS: number[][] = [
  meshCommon.DEFAULT_V1_COST_MODEL_LIST,
  meshCommon.DEFAULT_V2_COST_MODEL_LIST,
  meshCommon.DEFAULT_V3_COST_MODEL_LIST,
];

export function customNetwork(params: {
  name?: string;
  networkId?: 0 | 1;
  magic?: number;
  systemStart: string | number | Date;
  slotLengthMs: number;
  epochLength: number;
  zeroSlot?: number;
}): CoreCustomNetworkConfig {
  return meshCommon.customNetwork(params);
}

export type CoreParams = {
  genesis32: string;
  seed: string;
  initialOwnersHash32: string;
};

export type CoreBlueprintInfo = {
  plutusJsonPath: string;
  validator: {
    title: string;
    hash: string;
    compiledCode: string;
    parameters: Array<{ title: string; schema: unknown }>;
  };
  allTitles: string[];
  compiledBytes: number;
};

/**
 * The parameterless `v2/guard` withdrawal script. Create and Configure run it
 * next to the vault script to check the settings and grants of the new state.
 * Its stake credential must be registered once per network.
 */
export type CoreGuardScript = {
  compiledCode: string;
  scriptHash: string;
  scriptBytes: number;
};

export type AppliedCoreValidator = {
  params: CoreParams;
  parameterCbor: {
    genesis32: string;
    seed: string;
    initialOwnersHash32: string;
  };
  compiledCode: string;
  scriptHash: string;
  policyId: string;
  vaultId: string;
  enterpriseAddress: string;
  scriptBytes: number;
  guard: CoreGuardScript;
  method: 'aiken-cli' | 'mesh-cst';
};

export type CoreTxConfig = {
  network?: CoreNetworkInput;
  params?: CoreProtocolParams;
  costModels?: number[][];
  referenceScriptUtxo?: CoreUtxoInput;
  guardReferenceScriptUtxo?: CoreUtxoInput;
  after?: CoreBuiltTx | readonly CoreBuiltTx[];
  knownUtxos?: readonly CoreUtxoInput[];
  evaluate?: boolean;
};

export type CoreBuiltTransaction = {
  actionName: Action['name'];
  built: CoreBuiltTx;
  txHex: string;
  txHash: string;
  fee: string;
  txBytes: number;
  scriptHash: string;
  vaultAddress: string;
  envelopeHex: string | null;
  actionHex: string;
  nextState: State | null;
  nextDatumHex: string | null;
  nextDatumBytes: number;
  exUnits: {
    mem: string;
    steps: string;
  };
  preview: Preview | null;
  signWithKeys: (privateKeysHex: readonly string[], partial?: boolean) => Promise<string>;
};

function assertHexBytes(hex: string, bytes: number, label: string): string {
  const norm = hex.toLowerCase();
  if (!/^[a-f0-9]+$/.test(norm) || norm.length !== bytes * 2) {
    throw new Error(`${label} must be ${bytes * 2} lowercase hex characters`);
  }
  return norm;
}

function assertAddressHex(hex: string): string {
  const norm = hex.toLowerCase();
  if (!/^(?:[a-f0-9]{2}){29,128}$/.test(norm)) {
    throw new Error('Address hex must be 29..128 bytes');
  }
  return norm;
}

function parseOutRef(ref: string): { txHash: string; index: number } {
  const m = /^([a-f0-9]{64})#(0|[1-9][0-9]{0,4})$/.exec(ref.toLowerCase());
  if (!m) {
    throw new Error(`Invalid output reference: ${ref}`);
  }
  return { txHash: m[1], index: Number(m[2]) };
}

function networkIdFor(network?: CoreNetworkInput): 0 | 1 {
  if (network === 'mainnet') return 1;
  if (network && typeof network === 'object' && network.networkId === 1) {
    return 1;
  }
  return 0;
}

export function deriveKeyHashFromEd25519Seed(seedHex: string): string {
  const normSeed = assertHexBytes(seedHex, 32, 'seedHex');
  const pkcs8 = Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(normSeed, 'hex')]);
  const priv = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' });
  const pub32 = Buffer.from(spki).subarray(-32);
  if (pub32.length !== 32) {
    throw new Error('Failed to extract 32-byte Ed25519 public key');
  }
  return String(meshCst.blake2b.hash(pub32, 28));
}

export function keyHashToEnterpriseAddress(
  keyHashHex: string,
  networkId: 0 | 1 = 0,
): { bech32: string; hex: string } {
  const normKey = assertHexBytes(keyHashHex, 28, 'keyHashHex');
  const addr = meshCst.Cardano.EnterpriseAddress.fromCredentials(networkId, {
    type: meshCst.Cardano.CredentialType.KeyHash,
    hash: meshCst.Crypto.Hash28ByteBase16(normKey),
  }).toAddress();
  return {
    bech32: addr.toBech32(),
    hex: String(addr.toBytes()),
  };
}

export function scriptHashToEnterpriseAddress(
  scriptHashHex: string,
  networkId: 0 | 1 = 0,
): { bech32: string; hex: string } {
  const normHash = assertHexBytes(scriptHashHex, 28, 'scriptHashHex');
  const addr = meshCst.Cardano.EnterpriseAddress.fromCredentials(networkId, {
    type: meshCst.Cardano.CredentialType.ScriptHash,
    hash: meshCst.Crypto.Hash28ByteBase16(normHash),
  }).toAddress();
  return {
    bech32: addr.toBech32(),
    hex: String(addr.toBytes()),
  };
}

export function addressHexToBech32(addressHex: string, _networkId: 0 | 1 = 0): string {
  const norm = assertAddressHex(addressHex);
  const addr = meshCst.Cardano.Address.fromBytes(norm);
  return addr.toBech32();
}

export function addressBech32ToHex(addressBech32: string): string {
  const addr = meshCst.Cardano.Address.fromBech32(addressBech32);
  return String(addr.toBytes());
}

export function loadCoreBlueprint(plutusJsonPath: string = DEFAULT_PLUTUS_JSON_PATH): CoreBlueprintInfo {
  const raw = fs.readFileSync(plutusJsonPath, 'utf8');
  const bp = JSON.parse(raw) as {
    validators?: Array<{
      title: string;
      hash: string;
      compiledCode: string;
      parameters?: Array<{ title: string; schema: unknown }>;
    }>;
  };
  const validators = Array.isArray(bp.validators) ? bp.validators : [];
  const coreValidators = validators.filter((v) => v.title.startsWith('v2/core.core.'));
  if (coreValidators.length !== 3) {
    throw new Error(`Expected 3 v2/core.core validators in ${plutusJsonPath}, found ${coreValidators.length}`);
  }
  const spendV = coreValidators.find((v) => v.title === 'v2/core.core.spend');
  if (!spendV) {
    throw new Error('Missing v2/core.core.spend in blueprint');
  }
  for (const v of coreValidators) {
    if (v.hash !== spendV.hash || v.compiledCode !== spendV.compiledCode) {
      throw new Error(`Validator hash or compiledCode mismatch across ${v.title}`);
    }
  }
  const paramTitles = (spendV.parameters ?? []).map((p) => p.title);
  if (
    paramTitles.length !== 3 ||
    paramTitles[0] !== 'genesis32' ||
    paramTitles[1] !== 'seed' ||
    paramTitles[2] !== 'initial_owners_hash32'
  ) {
    throw new Error(`Unexpected v2/core parameters: ${paramTitles.join(',')}`);
  }
  return {
    plutusJsonPath,
    validator: {
      title: spendV.title,
      hash: spendV.hash,
      compiledCode: spendV.compiledCode,
      parameters: spendV.parameters ?? [],
    },
    allTitles: coreValidators.map((v) => v.title),
    compiledBytes: spendV.compiledCode.length / 2,
  };
}

export function loadCoreGuard(plutusJsonPath: string = DEFAULT_PLUTUS_JSON_PATH): CoreGuardScript {
  const bp = JSON.parse(fs.readFileSync(plutusJsonPath, 'utf8')) as {
    validators?: Array<{ title: string; hash: string; compiledCode: string }>;
  };
  const entry = (bp.validators ?? []).find((v) => v.title === 'v2/guard.guard.withdraw');
  if (!entry) {
    throw new Error(`Missing v2/guard.guard.withdraw in ${plutusJsonPath}`);
  }
  const compiledCode = meshCst.normalizePlutusScript(entry.compiledCode, 'DoubleCBOR');
  const scriptHash = meshCst.deserializePlutusScript(compiledCode, 'V3').hash().toString();
  if (scriptHash !== entry.hash) {
    throw new Error(`Guard hash mismatch: ${entry.hash} vs ${scriptHash}`);
  }
  return { compiledCode, scriptHash, scriptBytes: compiledCode.length / 2 };
}

/** Plutus Data CBOR of the guard redeemer: the vault script hash. */
export function encodeGuardRedeemer(vaultScriptHash: string): string {
  const h = assertHexBytes(vaultScriptHash, 28, 'vaultScriptHash');
  return String(meshCst.PlutusData.newBytes(Buffer.from(h, 'hex')).toCbor());
}

export function encodeCoreParameters(params: CoreParams): {
  genesis32: string;
  seed: string;
  initialOwnersHash32: string;
} {
  const g = assertHexBytes(params.genesis32, 32, 'genesis32');
  const oh = assertHexBytes(params.initialOwnersHash32, 32, 'initialOwnersHash32');
  const { txHash, index } = parseOutRef(params.seed);

  const bs = (hex: string) => meshCst.PlutusData.newBytes(Buffer.from(hex, 'hex'));
  const fields = new meshCst.Serialization.PlutusList();
  fields.add(bs(txHash));
  fields.add(meshCst.PlutusData.newInteger(BigInt(index)));
  const seedCbor = String(
    meshCst.PlutusData.newConstrPlutusData(new meshCst.Serialization.ConstrPlutusData(0n, fields)).toCbor(),
  );

  return {
    genesis32: String(bs(g).toCbor()),
    seed: seedCbor,
    initialOwnersHash32: String(bs(oh).toCbor()),
  };
}

export function applyCoreBlueprintParams(
  params: CoreParams,
  options?: {
    plutusJsonPath?: string;
    method?: 'aiken-cli' | 'mesh-cst';
    verifyParity?: boolean;
    network?: CoreNetworkInput;
  },
): AppliedCoreValidator {
  const bp = loadCoreBlueprint(options?.plutusJsonPath);
  const paramCbor = encodeCoreParameters(params);
  const method = options?.method ?? 'aiken-cli';
  const verifyParity = options?.verifyParity ?? true;

  const applyWithMesh = (): { compiledCode: string; scriptHash: string } => {
    const rawApplied = meshCst.applyParamsToScript(
      bp.validator.compiledCode,
      [paramCbor.genesis32, paramCbor.seed, paramCbor.initialOwnersHash32],
      'CBOR',
    );
    const compiledCode = meshCst.normalizePlutusScript(rawApplied, 'DoubleCBOR');
    const scriptHash = meshCst.deserializePlutusScript(compiledCode, 'V3').hash().toString();
    return { compiledCode, scriptHash };
  };

  let compiledCode: string;
  let scriptHash: string;

  if (method === 'aiken-cli') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-core-bp-'));
    try {
      const bp0 = path.join(tmpDir, 'bp0.json');
      const bp1 = path.join(tmpDir, 'bp1.json');
      const bp2 = path.join(tmpDir, 'bp2.json');
      const bp3 = path.join(tmpDir, 'bp3.json');
      fs.copyFileSync(bp.plutusJsonPath, bp0);

      execFileSync(
        'aiken',
        ['blueprint', 'apply', '-i', bp0, '-o', bp1, '-m', 'v2/core', '-v', 'core', paramCbor.genesis32],
        { stdio: 'pipe', timeout: 15000 },
      );
      execFileSync(
        'aiken',
        ['blueprint', 'apply', '-i', bp1, '-o', bp2, '-m', 'v2/core', '-v', 'core', paramCbor.seed],
        { stdio: 'pipe', timeout: 15000 },
      );
      execFileSync(
        'aiken',
        ['blueprint', 'apply', '-i', bp2, '-o', bp3, '-m', 'v2/core', '-v', 'core', paramCbor.initialOwnersHash32],
        { stdio: 'pipe', timeout: 15000 },
      );

      const appliedBp = JSON.parse(fs.readFileSync(bp3, 'utf8')) as {
        validators?: Array<{ title: string; hash: string; compiledCode: string }>;
      };
      const appliedSpend = (appliedBp.validators ?? []).find((v) => v.title === 'v2/core.core.spend');
      if (!appliedSpend) {
        throw new Error('aiken blueprint apply output missing v2/core.core.spend');
      }
      compiledCode = meshCst.normalizePlutusScript(appliedSpend.compiledCode, 'DoubleCBOR');
      scriptHash = meshCst.deserializePlutusScript(compiledCode, 'V3').hash().toString();
      if (scriptHash !== appliedSpend.hash) {
        throw new Error(`Aiken hash mismatch: ${appliedSpend.hash} vs ${scriptHash}`);
      }
      if (verifyParity) {
        const meshRes = applyWithMesh();
        if (meshRes.scriptHash !== scriptHash) {
          throw new Error(`Parity mismatch between aiken-cli (${scriptHash}) and mesh-cst (${meshRes.scriptHash})`);
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } else {
    const meshRes = applyWithMesh();
    compiledCode = meshRes.compiledCode;
    scriptHash = meshRes.scriptHash;
    if (verifyParity && scriptHash.length !== 56) {
      throw new Error('Invalid derived Plutus V3 script hash');
    }
  }

  const netId = networkIdFor(options?.network);
  const { bech32 } = scriptHashToEnterpriseAddress(scriptHash, netId);

  return {
    params,
    parameterCbor: paramCbor,
    compiledCode,
    scriptHash,
    policyId: scriptHash,
    vaultId: vaultId(scriptHash),
    enterpriseAddress: bech32,
    scriptBytes: compiledCode.length / 2,
    guard: loadCoreGuard(bp.plutusJsonPath),
    method,
  };
}

function assetUnit(asset: Asset): string {
  if (asset.policy === '' && asset.name === '') return 'lovelace';
  return `${asset.policy}${asset.name}`;
}

function isAdaAsset(asset: Asset): boolean {
  return asset.policy === '' && asset.name === '';
}

export function expectedVaultValue(scriptHash: string, state: State): Record<string, bigint> {
  const out: Record<string, bigint> = {
    lovelace: BigInt(state.reserve),
    [`${scriptHash}${MARKER_NAME_HEX}`]: 1n,
  };
  for (const b of state.balances) {
    const total = BigInt(b.principal) + BigInt(b.accrued);
    if (isAdaAsset(b.asset)) {
      out.lovelace += total;
    } else if (total > 0n) {
      const unit = assetUnit(b.asset);
      out[unit] = (out[unit] ?? 0n) + total;
    }
  }
  return out;
}

function createTxBuilder(config?: CoreTxConfig): MeshTxInstance {
  const network = config?.network ?? 'preprod';
  const params = config?.params ?? DEFAULT_CORE_PROTOCOL_PARAMS;
  const costModels = config?.costModels ?? DEFAULT_CORE_COST_MODELS;
  return new meshTx.TxBuilder({
    network,
    params,
    costModels,
    ...(config?.evaluate === false ? { evaluator: null } : {}),
  });
}

function scriptSourceFor(applied: AppliedCoreValidator, config?: CoreTxConfig): Record<string, unknown> {
  if (config?.referenceScriptUtxo) {
    return {
      reference: config.referenceScriptUtxo,
      scriptHash: applied.scriptHash,
      version: 'V3',
    };
  }
  return {
    code: applied.compiledCode,
    version: 'V3',
  };
}

/** The zero withdrawal that makes `v2/guard` check the next state of `applied`. */
function guardWithdrawal(applied: AppliedCoreValidator, config?: CoreTxConfig): CoreTxPart {
  return meshTx.withdrawal.plutus({
    script: config?.guardReferenceScriptUtxo
      ? {
          reference: config.guardReferenceScriptUtxo,
          scriptHash: applied.guard.scriptHash,
          version: 'V3',
        }
      : { code: applied.guard.compiledCode, version: 'V3' },
    amount: 0n,
    redeemer: { data: { type: 'CBOR', content: encodeGuardRedeemer(applied.scriptHash) } },
  });
}

function buildOptionsFor(payer: CorePayer, config?: CoreTxConfig): Record<string, unknown> {
  const opts: Record<string, unknown> = { payer };
  if (config?.after) {
    opts.after = config.after;
  }
  if (config?.knownUtxos && config.knownUtxos.length > 0) {
    opts.knownUtxos = [...config.knownUtxos];
  }
  return opts;
}

function makeSignerHelper(built: CoreBuiltTx): CoreBuiltTransaction['signWithKeys'] {
  return async (privateKeysHex: readonly string[], partial = false): Promise<string> => {
    const signers = privateKeysHex.map((k) => meshTx.keySigner(k));
    await built.sign({ signers, partial });
    const hex = partial ? built.partialTx : built.signedTx;
    if (!hex) {
      throw new Error(`Transaction still missing signatures: ${built.missing.map((m) => m.keyHash).join(',')}`);
    }
    return hex;
  };
}

function makePreview(input: {
  ref: string;
  version: string;
  q: string;
  fee: string;
  reserve: string;
  networkFee: string;
  attachment: string;
  collateral: string;
  upper: string;
  digestSeedHex: string;
}): Preview {
  const digest = createHash('sha256').update(Buffer.from(input.digestSeedHex, 'hex')).digest('hex');
  return parsePreview({
    ref: input.ref,
    version: input.version,
    q: input.q,
    fee: input.fee,
    reserve: input.reserve,
    networkFee: input.networkFee,
    attachment: input.attachment,
    collateral: input.collateral,
    upper: input.upper,
    digest,
  });
}

function addUniqueGuards(parts: CoreTxPart[], keyHashes: readonly string[]): void {
  const seen = new Set<string>();
  for (const kh of keyHashes) {
    const norm = assertHexBytes(kh, 28, 'signerKeyHash');
    if (!seen.has(norm)) {
      seen.add(norm);
      parts.push(meshTx.guard.pubKey({ keyHash: norm }));
    }
  }
}

/** Publish one compiled script in an output other transactions can reference. */
export async function buildDeployScriptTx(args: {
  compiledCode: string;
  holderAddress: string;
  payer: CorePayer;
  config?: CoreTxConfig;
}): Promise<CoreBuiltTx> {
  const builder = createTxBuilder({ params: CONWAY_CORE_PROTOCOL_PARAMS, ...args.config });
  return builder.build(
    [
      meshTx.output({
        address: args.holderAddress,
        value: {},
        scriptRef: { code: args.compiledCode, version: 'V3' },
        label: 'script',
      }),
    ],
    buildOptionsFor(args.payer, args.config),
  );
}

/**
 * Register the stake credential of `v2/guard`. Needed once per network: the
 * ledger rejects a withdrawal from an unregistered credential.
 */
export async function buildRegisterGuardTx(args: {
  guard: CoreGuardScript;
  payer: CorePayer;
  config?: CoreTxConfig;
}): Promise<CoreBuiltTx> {
  const builder = createTxBuilder({ params: CONWAY_CORE_PROTOCOL_PARAMS, ...args.config });
  return builder.build(
    [
      meshTx.certificate.legacyStakeRegistration({
        stake: { type: 'SCRIPT', value: args.guard.scriptHash },
      }),
    ],
    buildOptionsFor(args.payer, args.config),
  );
}

export async function buildCreateTx(args: {
  applied: AppliedCoreValidator;
  state: State;
  seedUtxo: CoreUtxoInput;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const validState = parseState(args.state);
  if (!isWellFormedState(validState)) {
    throw new Error('Initial VaultState failed structural invariant checks');
  }
  if (ownersHash(validState.owners) !== args.applied.params.initialOwnersHash32) {
    throw new Error('Initial state ownersHash does not match validator initialOwnersHash32 parameter');
  }
  const checkedState = evaluateState(
    validState,
    { name: 'Create' },
    '0',
    '1',
    args.applied.vaultId,
  );
  const seed = meshTx.toUtxo(args.seedUtxo);
  const seedRef = `${seed.txHash}#${seed.outputIndex}`;
  if (seedRef !== args.applied.params.seed.toLowerCase()) {
    throw new Error(`Seed UTxO ${seedRef} does not match parameterized seed ${args.applied.params.seed}`);
  }

  const datumHex = await encodeState(checkedState);
  const actionHex = encodeAction({ name: 'Create' });
  const builder = createTxBuilder(args.config);
  const vaultAddr = builder.scriptAddress({ code: args.applied.compiledCode, version: 'V3' });
  const scriptSrc = scriptSourceFor(args.applied, args.config);

  const parts: CoreTxPart[] = [
    meshTx.spend.pubKey({ utxo: args.seedUtxo }),
    meshTx.mint.plutus({
      script: scriptSrc,
      redeemer: { data: { type: 'CBOR', content: actionHex } },
      assets: { [MARKER_NAME_HEX]: 1n },
    }),
    meshTx.output({
      address: vaultAddr,
      value: expectedVaultValue(args.applied.scriptHash, checkedState),
      datum: { type: 'inline', data: { type: 'CBOR', content: datumHex } },
      label: 'vault',
    }),
    guardWithdrawal(args.applied, args.config),
  ];
  addUniqueGuards(parts, args.signerKeyHashes ?? [validState.owners.keys[0]]);

  const built = await builder.build(parts, buildOptionsFor(args.payer, args.config));
  return {
    actionName: 'Create',
    built,
    txHex: built.tx,
    txHash: built.txHash,
    fee: built.fee.toString(),
    txBytes: built.tx.length / 2,
    scriptHash: args.applied.scriptHash,
    vaultAddress: vaultAddr,
    envelopeHex: null,
    actionHex,
    nextState: checkedState,
    nextDatumHex: datumHex,
    nextDatumBytes: datumHex.length / 2,
    exUnits: { mem: built.exUnits.mem.toString(), steps: built.exUnits.steps.toString() },
    preview: null,
    signWithKeys: makeSignerHelper(built),
  };
}

async function buildSpendStateTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  nextState: State;
  action: Action;
  reserveIncrease?: string;
  payer: CorePayer;
  signerKeyHashes: readonly string[];
  extraOutputs?: CoreTxPart[];
  validityFromMs?: number | bigint;
  validityUntilMs?: number | bigint;
  previewInput?: { q: string; fee: string; attachment: string; upper: string };
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const utxo = meshTx.toUtxo(args.vaultUtxo);
  const ref = `${utxo.txHash}#${utxo.outputIndex}`;
  const reserveIncrease = args.reserveIncrease ?? '0';
  const actionHex = encodeAction(args.action);
  const envelopeHex = encodeEnvelope({
    ref,
    version: args.currentState.version,
    nonce: args.currentState.nonce,
    reserveIncrease,
    action: args.action,
  });
  const nextDatumHex = await encodeState(args.nextState);
  const builder = createTxBuilder(args.config);
  const vaultAddr = builder.scriptAddress({ code: args.applied.compiledCode, version: 'V3' });
  const scriptSrc = scriptSourceFor(args.applied, args.config);

  const parts: CoreTxPart[] = [
    meshTx.spend.plutus({
      utxo: args.vaultUtxo,
      script: scriptSrc,
      redeemer: { data: { type: 'CBOR', content: envelopeHex } },
      datum: 'inline',
    }),
    meshTx.output({
      address: vaultAddr,
      value: expectedVaultValue(args.applied.scriptHash, args.nextState),
      datum: { type: 'inline', data: { type: 'CBOR', content: nextDatumHex } },
      label: 'vault',
    }),
    ...(args.extraOutputs ?? []),
    ...(args.action.name === 'Configure' ? [guardWithdrawal(args.applied, args.config)] : []),
  ];
  addUniqueGuards(parts, args.signerKeyHashes);
  if (args.validityFromMs !== undefined || args.validityUntilMs !== undefined) {
    parts.push(
      meshTx.validity({
        ...(args.validityFromMs !== undefined ? { from: args.validityFromMs } : {}),
        ...(args.validityUntilMs !== undefined ? { until: args.validityUntilMs } : {}),
      }),
    );
  }

  const built = await builder.build(parts, buildOptionsFor(args.payer, args.config));
  const preview = args.previewInput
    ? makePreview({
        ref,
        version: args.currentState.version,
        q: args.previewInput.q,
        fee: args.previewInput.fee,
        reserve: args.nextState.reserve,
        networkFee: built.fee.toString(),
        attachment: args.previewInput.attachment,
        collateral: (built.collateral?.total ?? 0n).toString(),
        upper: args.previewInput.upper,
        digestSeedHex: `${envelopeHex}${nextDatumHex}`,
      })
    : null;

  return {
    actionName: args.action.name,
    built,
    txHex: built.tx,
    txHash: built.txHash,
    fee: built.fee.toString(),
    txBytes: built.tx.length / 2,
    scriptHash: args.applied.scriptHash,
    vaultAddress: vaultAddr,
    envelopeHex,
    actionHex,
    nextState: args.nextState,
    nextDatumHex,
    nextDatumBytes: nextDatumHex.length / 2,
    exUnits: { mem: built.exUnits.mem.toString(), steps: built.exUnits.steps.toString() },
    preview,
    signWithKeys: makeSignerHelper(built),
  };
}

export async function buildFundTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  asset: Asset;
  q: string;
  reserveIncrease?: string;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const reserveIncrease = args.reserveIncrease ?? '0';
  const act = parseAction({ name: 'Fund', asset: args.asset, q: args.q });
  if (reserveIncrease !== '0' && !isAdaAsset(args.asset)) {
    throw new Error('reserveIncrease must be 0 when funding non-ADA asset');
  }
  const evaluated = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const nextReserve = BigInt(evaluated.reserve) + BigInt(reserveIncrease);
  const nextState: State = {
    ...evaluated,
    reserve: nextReserve.toString(),
  };
  const signerKeys =
    args.signerKeyHashes ?? args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold));

  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    reserveIncrease,
    payer: args.payer,
    signerKeyHashes: signerKeys,
    config: args.config,
  });
}

export async function buildConfigureTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  settings: Settings;
  grants: readonly Grant[];
  paused: boolean;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({
    name: 'Configure',
    settings: args.settings,
    grants: [...args.grants],
    paused: args.paused,
  });
  const nextState = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const signerKeys =
    args.signerKeyHashes ?? args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold));

  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: signerKeys,
    config: args.config,
  });
}

export async function buildPayTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  grantId: string;
  merchantId: string;
  asset: Asset;
  q: string;
  intent: string;
  validityFromMs: number | bigint;
  validityUntilMs: number | bigint;
  payer: CorePayer;
  attachmentLovelace?: string;
  approvalSignerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const fromStr = BigInt(args.validityFromMs).toString();
  const untilStr = BigInt(args.validityUntilMs).toString();
  const act = parseAction({
    name: 'Pay',
    grant: args.grantId,
    merchant: args.merchantId,
    asset: args.asset,
    q: args.q,
    intent: args.intent,
  });

  const nextState = evaluateState(
    args.currentState,
    act,
    fromStr,
    untilStr,
    args.applied.vaultId,
  );

  const grant = findGrant(args.currentState.grants, args.grantId);
  const merchant = findMerchant(args.currentState.settings.merchants, args.merchantId);
  if (!grant || !merchant) {
    throw new Error('Missing grant or merchant after policy evaluation');
  }
  const feeInfo = computeFee(BigInt(args.currentState.settings.fee.bps), BigInt(args.q));
  if (!feeInfo) {
    throw new Error('Invalid fee computation');
  }

  const netId = networkIdFor(args.config?.network);
  const merchantBech32 = addressHexToBech32(merchant.addressData, netId);

  const vr = findRule(args.currentState.settings.vaultRules, args.asset);
  const gr = findRule(grant.rules, args.asset);
  const mr = findRule(merchant.rules, args.asset);
  if (!vr || !gr || !mr) {
    throw new Error('Missing asset rule across vault, grant, or merchant');
  }

  const signerKeys = [grant.key];
  if (grant.sessionKey) {
    signerKeys.push(grant.sessionKey);
  }
  const appAbove = [vr.approvalAbove, gr.approvalAbove, mr.approvalAbove]
    .filter((v): v is string => v !== null)
    .map((v) => BigInt(v))
    .reduce<bigint | null>((acc, v) => (acc === null || v < acc ? v : acc), null);
  if (appAbove !== null && feeInfo.debit > appAbove) {
    const appKeys =
      args.approvalSignerKeyHashes ??
      args.currentState.settings.approvalOwners.keys.slice(
        0,
        Number(args.currentState.settings.approvalOwners.threshold),
      );
    if (!hasThreshold(args.currentState.settings.approvalOwners, appKeys)) {
      throw new Error('Approval threshold not satisfied for high-value Pay');
    }
    signerKeys.push(...appKeys);
  }

  let payoutPart: CoreTxPart;
  let attachment = '0';
  if (isAdaAsset(args.asset)) {
    payoutPart = meshTx.output({
      address: merchantBech32,
      value: { lovelace: BigInt(args.q) },
      label: 'merchant',
    });
  } else {
    const unit = assetUnit(args.asset);
    const att = args.attachmentLovelace ? BigInt(args.attachmentLovelace) : undefined;
    attachment = (att ?? 0n).toString();
    payoutPart = meshTx.output({
      address: merchantBech32,
      value: att !== undefined ? { lovelace: att, [unit]: BigInt(args.q) } : { [unit]: BigInt(args.q) },
      label: 'merchant',
    });
  }

  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: signerKeys,
    extraOutputs: [payoutPart],
    validityFromMs: args.validityFromMs,
    validityUntilMs: args.validityUntilMs,
    previewInput: {
      q: args.q,
      fee: feeInfo.fee.toString(),
      attachment,
      upper: untilStr,
    },
    config: args.config,
  });
}

export async function buildWithdrawTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  asset: Asset;
  q: string;
  payer: CorePayer;
  attachmentLovelace?: string;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Withdraw', asset: args.asset, q: args.q });
  const nextState = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const netId = networkIdFor(args.config?.network);
  const firstOwnerBech32 = keyHashToEnterpriseAddress(args.currentState.owners.keys[0], netId).bech32;
  const signerKeys =
    args.signerKeyHashes ?? args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold));

  const payoutPart = isAdaAsset(args.asset)
    ? meshTx.output({ address: firstOwnerBech32, value: { lovelace: BigInt(args.q) }, label: 'withdraw' })
    : meshTx.output({
        address: firstOwnerBech32,
        value: args.attachmentLovelace
          ? { lovelace: BigInt(args.attachmentLovelace), [assetUnit(args.asset)]: BigInt(args.q) }
          : { [assetUnit(args.asset)]: BigInt(args.q) },
        label: 'withdraw',
      });

  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: signerKeys,
    extraOutputs: [payoutPart],
    config: args.config,
  });
}

export async function buildSweepTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  asset: Asset;
  payer: CorePayer;
  attachmentLovelace?: string;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Sweep', asset: args.asset });
  const bal = findBalance(args.currentState.balances, args.asset);
  if (!bal) {
    throw new Error('Asset balance missing in currentState');
  }
  const swept = BigInt(bal.accrued);
  const nextState = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const netId = networkIdFor(args.config?.network);
  const feeDestBech32 = addressHexToBech32(args.currentState.settings.fee.destination, netId);
  const signerKeys =
    args.signerKeyHashes ?? args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold));

  const payoutPart = isAdaAsset(args.asset)
    ? meshTx.output({ address: feeDestBech32, value: { lovelace: swept }, label: 'sweep' })
    : meshTx.output({
        address: feeDestBech32,
        value: args.attachmentLovelace
          ? { lovelace: BigInt(args.attachmentLovelace), [assetUnit(args.asset)]: swept }
          : { [assetUnit(args.asset)]: swept },
        label: 'sweep',
      });

  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: signerKeys,
    extraOutputs: [payoutPart],
    config: args.config,
  });
}

export async function buildCloseTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Close' });
  const nextState = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const utxo = meshTx.toUtxo(args.vaultUtxo);
  const ref = `${utxo.txHash}#${utxo.outputIndex}`;
  const actionHex = encodeAction(act);
  const envelopeHex = encodeEnvelope({
    ref,
    version: args.currentState.version,
    nonce: args.currentState.nonce,
    reserveIncrease: '0',
    action: act,
  });

  const netId = networkIdFor(args.config?.network);
  const firstOwnerBech32 = keyHashToEnterpriseAddress(args.currentState.owners.keys[0], netId).bech32;
  const feeDestBech32 = addressHexToBech32(args.currentState.settings.fee.destination, netId);

  const ownerVal: Record<string, bigint> = {
    lovelace: BigInt(args.currentState.reserve),
  };
  const feeVal: Record<string, bigint> = {};
  let hasFeeOut = false;

  for (const b of args.currentState.balances) {
    const p = BigInt(b.principal);
    const a = BigInt(b.accrued);
    const unit = assetUnit(b.asset);
    if (firstOwnerBech32 === feeDestBech32) {
      const sum = p + a;
      if (sum > 0n) {
        ownerVal[unit] = (ownerVal[unit] ?? 0n) + sum;
      }
    } else {
      if (p > 0n) {
        ownerVal[unit] = (ownerVal[unit] ?? 0n) + p;
      }
      if (a > 0n) {
        hasFeeOut = true;
        feeVal[unit] = (feeVal[unit] ?? 0n) + a;
      }
    }
  }

  const builder = createTxBuilder(args.config);
  const vaultAddr = builder.scriptAddress({ code: args.applied.compiledCode, version: 'V3' });
  const scriptSrc = scriptSourceFor(args.applied, args.config);
  const signerKeys =
    args.signerKeyHashes ?? args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold));

  const parts: CoreTxPart[] = [
    meshTx.spend.plutus({
      utxo: args.vaultUtxo,
      script: scriptSrc,
      redeemer: { data: { type: 'CBOR', content: envelopeHex } },
      datum: 'inline',
    }),
    meshTx.mint.plutus({
      script: scriptSrc,
      redeemer: { data: { type: 'CBOR', content: actionHex } },
      assets: { [MARKER_NAME_HEX]: -1n },
    }),
    meshTx.output({
      address: firstOwnerBech32,
      value: ownerVal,
      label: 'owner-close',
    }),
  ];
  if (hasFeeOut) {
    parts.push(meshTx.output({ address: feeDestBech32, value: feeVal, label: 'fee-close' }));
  }
  addUniqueGuards(parts, signerKeys);

  const built = await builder.build(parts, buildOptionsFor(args.payer, args.config));
  return {
    actionName: 'Close',
    built,
    txHex: built.tx,
    txHash: built.txHash,
    fee: built.fee.toString(),
    txBytes: built.tx.length / 2,
    scriptHash: args.applied.scriptHash,
    vaultAddress: vaultAddr,
    envelopeHex,
    actionHex,
    nextState,
    nextDatumHex: null,
    nextDatumBytes: 0,
    exUnits: { mem: built.exUnits.mem.toString(), steps: built.exUnits.steps.toString() },
    preview: null,
    signWithKeys: makeSignerHelper(built),
  };
}

export async function buildRotateTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  owners: Owners;
  recovery: State['recovery'];
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Rotate', owners: args.owners, recovery: args.recovery });
  const nextState = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const defaultKeys = [
    ...args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold)),
    ...args.owners.keys.slice(0, Number(args.owners.threshold)),
    ...(args.currentState.recovery ? args.currentState.recovery.owners.keys.slice(0, Number(args.currentState.recovery.owners.threshold)) : []),
  ];
  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: args.signerKeyHashes ?? defaultKeys,
    config: args.config,
  });
}

export async function buildStartTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  newOwners: Owners;
  validityFromMs: number | bigint;
  validityUntilMs: number | bigint;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Start', newOwners: args.newOwners });
  const builder = createTxBuilder(args.config);
  const upperSlot = builder.slotAt(args.validityUntilMs, 'down');
  const exactUpperMs = BigInt(builder.timeAt(upperSlot)).toString();
  const nextState = evaluateState(
    args.currentState,
    act,
    BigInt(args.validityFromMs).toString(),
    exactUpperMs,
    args.applied.vaultId,
  );
  const recKeys = args.currentState.recovery
    ? args.currentState.recovery.owners.keys.slice(0, Number(args.currentState.recovery.owners.threshold))
    : [];
  const defaultKeys = [...recKeys, ...args.newOwners.keys.slice(0, Number(args.newOwners.threshold))];
  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: args.signerKeyHashes ?? defaultKeys,
    validityFromMs: args.validityFromMs,
    validityUntilMs: args.validityUntilMs,
    config: args.config,
  });
}

export async function buildCancelTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Cancel' });
  const nextState = evaluateState(args.currentState, act, '0', '1', args.applied.vaultId);
  const signerKeys =
    args.signerKeyHashes ?? args.currentState.owners.keys.slice(0, Number(args.currentState.owners.threshold));
  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: signerKeys,
    config: args.config,
  });
}

export async function buildFinishTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  validityFromMs: number | bigint;
  validityUntilMs: number | bigint;
  payer: CorePayer;
  signerKeyHashes?: readonly string[];
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  const act = parseAction({ name: 'Finish' });
  const builder = createTxBuilder(args.config);
  const lowerSlot = builder.slotAt(args.validityFromMs, 'up');
  const exactLowerMs = BigInt(builder.timeAt(lowerSlot)).toString();
  const nextState = evaluateState(
    args.currentState,
    act,
    exactLowerMs,
    BigInt(args.validityUntilMs).toString(),
    args.applied.vaultId,
  );
  const recKeys = args.currentState.recovery
    ? args.currentState.recovery.owners.keys.slice(0, Number(args.currentState.recovery.owners.threshold))
    : [];
  const newKeys = args.currentState.pending
    ? args.currentState.pending.newOwners.keys.slice(0, Number(args.currentState.pending.newOwners.threshold))
    : [];
  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState,
    action: act,
    payer: args.payer,
    signerKeyHashes: args.signerKeyHashes ?? [...recKeys, ...newKeys],
    validityFromMs: args.validityFromMs,
    validityUntilMs: args.validityUntilMs,
    config: args.config,
  });
}

export async function buildUncheckedSpendTx(args: {
  applied: AppliedCoreValidator;
  vaultUtxo: CoreUtxoInput;
  currentState: State;
  nextState: State;
  action: Action;
  reserveIncrease?: string;
  payer: CorePayer;
  signerKeyHashes: readonly string[];
  extraOutputs?: CoreTxPart[];
  validityFromMs?: number | bigint;
  validityUntilMs?: number | bigint;
  config?: CoreTxConfig;
}): Promise<CoreBuiltTransaction> {
  return buildSpendStateTx({
    applied: args.applied,
    vaultUtxo: args.vaultUtxo,
    currentState: args.currentState,
    nextState: args.nextState,
    action: args.action,
    reserveIncrease: args.reserveIncrease,
    payer: args.payer,
    signerKeyHashes: args.signerKeyHashes,
    extraOutputs: args.extraOutputs,
    validityFromMs: args.validityFromMs,
    validityUntilMs: args.validityUntilMs,
    config: args.config,
  });
}

export { ACTION_CONSTRUCTORS };
