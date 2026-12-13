import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { createRequire } from 'node:module';
import { blake2b } from 'blakejs';
import {
  TxBuilder,
  addWitnesses,
  collateral,
  collateralReturn,
  guard,
  minCoin,
  minFee,
  mint,
  output,
  signedKeyHashes,
  spend,
  validity,
  withdrawal,
  type BuiltTx,
  type TxBuilderOptions,
  type TxPart,
  type Utxo,
} from '@meshsdk/transaction';
import {
  encode as canonicalJson,
  intent as parseIntent,
  preview as parsePreview,
  scope as parseScope,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, Draft, Engine, Intent, Point, Preview, Read, Scope, State, Witness } from '@warppact/contracts-v2';
import {
  DEFAULT_MAX_STALE_MS,
  DEFAULT_MIN_CONFIRMATIONS,
  hashDatumCborHex,
  type EraParameters,
  type GenesisParameters,
  type ProviderAdapter,
  type ProviderProtocolParameters,
  type ProviderUtxo,
  type TxObservation,
  type createDualObserverProvider,
} from '../provider/index.ts';
import {
  ADA_ASSET,
  MARKER_ASSET_NAME_HEX,
  MAX_PAY_INTERVAL_MS,
  MAX_UINT63,
  assertVaultReserveFloor,
  assetEqual,
  assetUnit,
  computeAccountingTransition,
  computeProtocolFee,
  effectivePayCeilings,
  expectedVaultAssets,
  formatUint63,
  isAdaAsset,
  measureOutputMinAda,
  parsePositiveUint63,
  parseUint63,
  verifyAccountingConservation,
  verifyVaultUtxoValue,
  type AssetRegistry,
  type DirectPayout,
} from './accounting.ts';
import {
  enterpriseKeyAddress,
  expectedNetworkIdFor,
  parseAddress,
  requirePaymentKeyAddress,
  requireVaultScriptAddress,
  scriptRewardAddress,
} from './address.ts';
import {
  evaluateCollateralSelection,
  selectFundingInputs,
  selectPlainAdaInputs,
  toSettlementMeshUtxo,
  validateExternalPlainInputs,
} from './coin-select.ts';
import {
  computeValidityWindow,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createSettlementEvaluator,
  encodeActionCbor,
  encodeEnvelopeCbor,
  toMeshNetworkInput,
  toMeshProtocolParams,
  verifyVaultScriptDescriptor,
  type CoreCodec,
  type PolicyEvaluator,
  type VaultScriptDescriptor,
  type VaultScriptRegistry,
} from './contracts.ts';
import { encodeGuardRedeemer } from '../../../../../on-chain/lib/v2/core/tx-builder.ts';
import { SettlementError, toSettlementError } from './errors.ts';

interface CstReadItems {
  readonly top: { readonly items: Uint8Array[] };
  readonly entries: Array<{ readonly key: bigint; readonly value: Uint8Array }>;
}

interface CstTxBody {
  requiredSigners(): { values(): Array<{ value(): { toString(): string } }> } | undefined;
  networkId(): number | undefined;
}

interface CstTx {
  isValid(): boolean;
  body(): CstTxBody;
  witnessSet(): {
    vkeys(): { values(): Array<unknown> } | undefined;
    bootstraps(): { values(): Array<unknown> } | undefined;
    plutusV3Scripts(): { values(): Array<{ hash(): { toString(): string } }> } | undefined;
  };
}

interface CstModule {
  readonly VkeyWitness: {
    fromCore(pair: [string, string]): unknown;
  };
  readonly vkeyWitnessSetFor: (txHex: string, witnesses: readonly unknown[]) => string;
  readonly readTransactionItems: (txHex: string) => CstReadItems;
  readonly deserializeTx: (txHex: string) => CstTx;
}

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst') as CstModule;

const HEX_64_RE = /^[0-9a-f]{64}$/;
const HEX_56_RE = /^[0-9a-f]{56}$/;
const HEX_128_RE = /^[0-9a-f]{128}$/;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})+$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$/;
const MAX_CACHE_ENTRIES = 128;
const MAX_TX_BYTES = 32_768;

const ALLOWED_TX_BODY_KEYS = new Set([
  'inputs',
  'outputs',
  'fee',
  'ttl',
  'validity_start_interval',
  'mint',
  'required_signers',
  'script_data_hash',
  'collateral',
  'collateral_return',
  'total_collateral',
  'network_id',
  'reference_inputs',
]);

export type DelegatePoolSupply = {
  readonly feeUtxos: readonly ProviderUtxo[];
  readonly collateralUtxo: ProviderUtxo;
  readonly changeAddress: string;
};

export interface DelegateFundingProvider {
  getFunds(context: {
    readonly scope: Scope | null;
    readonly state: State;
    readonly grantId: string;
    readonly delegateKeyHash: string;
  }): Promise<DelegatePoolSupply> | DelegatePoolSupply;
  release?(refs: readonly string[]): void;
}

export type SignerRole = 'owner' | 'delegate' | 'recovery' | 'approval';

export type DigestSigner = {
  readonly keyHash: string;
  readonly publicKeyHex: string;
  signDigest(bodyHash: string): Promise<string> | string;
};

export type SettlementEngineConfig = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly genesisDigest: string;
  readonly genesis: GenesisParameters;
  readonly era: EraParameters;
  readonly provider: ProviderAdapter;
  readonly dual?: ReturnType<typeof createDualObserverProvider> | null;
  readonly core?: CoreCodec;
  readonly policy?: PolicyEvaluator;
  readonly scripts: VaultScriptRegistry;
  readonly assets: AssetRegistry;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly delegatePool?: DelegateFundingProvider;
  readonly evaluator?: TxBuilderOptions['evaluator'];
  readonly defaultScope?: Scope;
  readonly clock?: () => bigint;
  readonly maxStaleMs?: number;
  readonly minConfirmations?: bigint;
  readonly minFeeRefScriptCostPerByte?: number;
  readonly maxOwnerFee?: bigint;
  readonly maxOwnerCollateral?: bigint;
};

export type BuildPayOptions = {
  readonly grantId?: string;
  readonly intentHash?: string;
  readonly nowMs?: bigint;
  readonly delegateFunds?: DelegatePoolSupply;
  readonly approvalSignerKeyHashes?: readonly string[];
  readonly forceApproval?: boolean;
  readonly referenceScriptUtxo?: ProviderUtxo;
};

export type BuildActionOptions = {
  readonly scope: Scope;
  readonly read: Read | null;
  readonly action: Action;
  readonly reserveIncrease?: bigint;
  readonly feeUtxos: readonly ProviderUtxo[];
  readonly collateralUtxo: ProviderUtxo;
  readonly changeAddress: string;
  readonly signerKeyHashes: readonly string[];
  readonly role: SignerRole;
  readonly seedUtxo?: ProviderUtxo;
  readonly initialState?: State;
  readonly allocateDatumInlineHex?: string;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly nowMs?: bigint;
  readonly maxNetworkFee?: bigint;
  readonly maxCollateral?: bigint;
  readonly maxAttachment?: bigint;
};

export type BuiltSettlementResult = {
  readonly draft: Draft;
  readonly unsignedTxHex: string;
  readonly nextState: State | null;
  readonly action: Action;
  readonly role: SignerRole;
  readonly requiredSignerHashes: readonly string[];
  readonly validToSlot: string;
  readonly upperMs: string;
  readonly changeAddress: string;
  readonly payouts: readonly DirectPayout[];
};

export type DetailedObservation = {
  readonly txId: string;
  readonly status: 'confirmed' | 'pending' | 'reorg' | 'failed' | 'unseen' | 'reconciliation-required';
  readonly point: Point | null;
  readonly depth: string;
  readonly validContract: boolean | null;
  readonly collateralLoss: string;
  readonly agreed: boolean;
  readonly reorgDetected: boolean;
  readonly reason: string | null;
};

type CachedVaultContext = {
  readonly scope: Scope;
  readonly descriptor: VaultScriptDescriptor;
  readonly utxo: ProviderUtxo;
};

type BuiltRecord = {
  readonly draft: Draft;
  readonly unsignedTxHex: string;
  readonly unsignedWitnessSetHex: string;
  readonly nonKeyWitnessEntries: ReadonlyArray<readonly [string, string]>;
  readonly actionName: Action['name'];
  readonly role: SignerRole;
  readonly requiredSignerHashes: readonly string[];
  readonly approvalSignerHashes: readonly string[];
  readonly ref: string;
  readonly validToSlot: string;
  readonly upperMs: bigint;
  readonly maxTxSize: number;
  readonly knownUtxos: readonly Utxo[];
};

function blake2bHex(bytes: Uint8Array, size: 28 | 32): string {
  return Buffer.from(blake2b(bytes, undefined, size)).toString('hex');
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function computePreviewDigest(fields: {
  readonly ref: string;
  readonly version: string;
  readonly merchant: string;
  readonly asset: State['balances'][number]['asset'];
  readonly q: string;
  readonly fee: string;
  readonly reserve: string;
  readonly networkFee: string;
  readonly attachment: string;
  readonly collateral: string;
  readonly upper: string;
}): string {
  const payload = JSON.stringify({
    asset: { name: fields.asset.name, policy: fields.asset.policy },
    attachment: fields.attachment,
    collateral: fields.collateral,
    fee: fields.fee,
    merchant: fields.merchant,
    networkFee: fields.networkFee,
    q: fields.q,
    ref: fields.ref,
    reserve: fields.reserve,
    upper: fields.upper,
    version: fields.version,
  });
  return sha256Hex(payload);
}

export function computeIntentHash(intent: Intent): string {
  return sha256Hex(canonicalJson(parseIntent, intent));
}

export function createEd25519DigestSigner(privateKeyInput: Uint8Array | string): DigestSigner {
  let keyObj: ReturnType<typeof createPrivateKey>;
  if (typeof privateKeyInput === 'string') {
    const clean = privateKeyInput.trim().toLowerCase();
    const rawHex = clean.startsWith('5820') && clean.length === 68 ? clean.slice(4) : clean;
    if (!HEX_64_RE.test(rawHex)) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Expected 32-byte Ed25519 private key hex');
    }
    const pkcs8 = Buffer.from(`302e020100300506032b657004220420${rawHex}`, 'hex');
    keyObj = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    pkcs8.fill(0);
  } else if (privateKeyInput instanceof Uint8Array && privateKeyInput.length === 32) {
    const pkcs8 = Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.from(privateKeyInput),
    ]);
    keyObj = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    pkcs8.fill(0);
  } else {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Unsupported Ed25519 private key format');
  }
  const jwk = createPublicKey(keyObj).export({ format: 'jwk' });
  if (typeof jwk.x !== 'string') {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Failed to derive Ed25519 public key');
  }
  const pubBytes = Buffer.from(jwk.x, 'base64url');
  const publicKeyHex = pubBytes.toString('hex');
  const keyHash = blake2bHex(pubBytes, 28);
  return {
    keyHash,
    publicKeyHex,
    signDigest(bodyHash: string): string {
      if (!HEX_64_RE.test(bodyHash)) {
        throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'bodyHash must be 32-byte lowercase hex');
      }
      return cryptoSign(null, Buffer.from(bodyHash, 'hex'), keyObj).toString('hex');
    },
  };
}

function verifyEd25519Signature(publicKeyHex: string, signatureHex: string, bodyHashHex: string): string {
  if (!HEX_64_RE.test(publicKeyHex) || !HEX_128_RE.test(signatureHex) || !HEX_64_RE.test(bodyHashHex)) {
    throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Malformed Ed25519 key or signature');
  }
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKeyHex, 'hex')]);
  const pubKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  const ok = cryptoVerify(null, Buffer.from(bodyHashHex, 'hex'), pubKey, Buffer.from(signatureHex, 'hex'));
  if (!ok) {
    throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Ed25519 signature failed verification');
  }
  return blake2bHex(Buffer.from(publicKeyHex, 'hex'), 28);
}

function setCacheBounded<K, V>(map: Map<K, V>, key: K, val: V, limit = MAX_CACHE_ENTRIES): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, val);
}

function readTxParts(txCborHex: string): {
  readonly bodyHex: string;
  readonly bodyHash: string;
  readonly witnessSetHex: string;
  readonly nonKeyEntries: Array<readonly [string, string]>;
  readonly items: CstReadItems;
  readonly decoded: CstTx;
} {
  let items: CstReadItems;
  let decoded: CstTx;
  try {
    items = cst.readTransactionItems(txCborHex);
    decoded = cst.deserializeTx(txCborHex);
  } catch {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Malformed transaction CBOR');
  }
  if (
    items.top.items.length !== 4 ||
    Buffer.from(items.top.items[2]).toString('hex') !== 'f5' ||
    Buffer.from(items.top.items[3]).toString('hex') !== 'f6' ||
    !decoded.isValid()
  ) {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Transaction must be valid with empty aux data');
  }
  const seenKeys = new Set<bigint>();
  for (const e of items.entries) {
    if (seenKeys.has(e.key)) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Duplicate key in transaction witness set');
    }
    seenKeys.add(e.key);
  }
  const bodyHex = Buffer.from(items.top.items[0]).toString('hex');
  const bodyHash = blake2bHex(items.top.items[0], 32);
  const witnessSetHex = Buffer.from(items.top.items[1]).toString('hex');
  const nonKeyEntries = items.entries
    .filter(e => e.key !== 0n && e.key !== 2n)
    .map(e => [e.key.toString(), Buffer.from(e.value).toString('hex')] as const);
  return { bodyHex, bodyHash, witnessSetHex, nonKeyEntries, items, decoded };
}

function sameAssetRecord(a: Record<string, bigint>, b: Record<string, bigint>): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((k, idx) => k === kb[idx] && a[k] === b[k]);
}

function utxoAssetRecord(u: Utxo): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const [k, v] of Object.entries(u.value)) {
    if (v > 0n) {
      out[k] = v;
    }
  }
  return out;
}

function buildPayoutValue(
  payout: DirectPayout,
  coinsPerUtxoSize: bigint | number,
  allowFeeMinAdaTopUp = false
): { readonly value: Record<string, bigint>; readonly attachment: bigint } {
  const addrBech32 = parseAddress(payout.addressBech32, 0).bech32;
  if (isAdaAsset(payout.asset)) {
    const minAda = measureOutputMinAda(addrBech32, { lovelace: payout.quantity }, coinsPerUtxoSize, {
      datumHash: payout.datumHash ?? null,
    });
    if (payout.quantity < minAda) {
      if (allowFeeMinAdaTopUp && payout.kind === 'fee') {
        return {
          value: { lovelace: minAda },
          attachment: minAda - payout.quantity,
        };
      }
      throw new SettlementError(
        'POLICY',
        'MIN_ADA_VIOLATION',
        `ADA payout ${payout.quantity} is below output minimum ADA ${minAda}`
      );
    }
    return { value: { lovelace: payout.quantity }, attachment: 0n };
  }
  const unit = assetUnit(payout.asset);
  const attachment = measureOutputMinAda(addrBech32, { lovelace: 0n, [unit]: payout.quantity }, coinsPerUtxoSize, {
    datumHash: payout.datumHash ?? null,
  });
  return {
    value: { lovelace: attachment, [unit]: payout.quantity },
    attachment,
  };
}

export interface SettlementEngine extends Engine {
  readVault(scope: Scope): Promise<{ readonly read: Read; readonly utxo: ProviderUtxo; readonly descriptor: VaultScriptDescriptor }>;
  buildPay(read: Read, intent: Intent, options?: BuildPayOptions): Promise<BuiltSettlementResult>;
  buildAction(options: BuildActionOptions): Promise<BuiltSettlementResult>;
  signDraft(
    draft: Draft,
    options: { readonly role: SignerRole; readonly signer: DigestSigner }
  ): Promise<Witness>;
  coSignWitness(
    draft: Draft,
    existingWitness: Witness,
    options: { readonly role: SignerRole; readonly signer: DigestSigner }
  ): Promise<Witness>;
  assembleSignedTransaction(draft: Draft, witness: Witness): Promise<string>;
  observeDetailed(tx: string): Promise<DetailedObservation>;
  releaseDraft?(draft: Draft): void;
}

function compactAssetMap(raw: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  let hasDot = false;
  for (const k of Object.keys(raw)) {
    if (k.includes('.')) {
      hasDot = true;
      break;
    }
  }
  if (!hasDot) return raw;
  const out: Record<string, string> = {};
  for (const k of Object.keys(raw)) {
    const compact = k.includes('.') ? k.replace('.', '') : k;
    out[compact] = raw[k];
  }
  return out;
}

function normalizeProviderUtxoAssets(utxo: ProviderUtxo): ProviderUtxo {
  const compact = compactAssetMap(utxo.assets);
  return compact === utxo.assets ? utxo : { ...utxo, assets: compact };
}

function wrapSettlementProvider(provider: ProviderAdapter): ProviderAdapter {
  return {
    ...provider,
    async getUtxosAtAddress(address: string, asset?: string) {
      const list = await provider.getUtxosAtAddress(address, asset);
      return list.map(normalizeProviderUtxoAssets);
    },
    async resolveUtxos(refs: readonly string[]) {
      const list = await provider.resolveUtxos(refs);
      return list.map(normalizeProviderUtxoAssets);
    },
    async observeTx(txId: string, stateRef?: string, validToSlot?: string | null) {
      const obs = await provider.observeTx(txId, stateRef, validToSlot);
      if (obs.kind !== 'included') return obs;
      return {
        ...obs,
        outputs: obs.outputs.map((out) => {
          const compact = compactAssetMap(out.assets);
          return compact === out.assets ? out : { ...out, assets: compact };
        }),
      };
    },
  };
}

function wrapSettlementDual(
  dual: ReturnType<typeof createDualObserverProvider>
): ReturnType<typeof createDualObserverProvider> {
  return {
    ...dual,
    async getVerifiedUtxos(address, asset, opts) {
      const res = await dual.getVerifiedUtxos(address, asset, opts);
      return {
        ...res,
        utxos: res.utxos.map(normalizeProviderUtxoAssets),
      };
    },
    async resolveVerifiedUtxos(refs, opts) {
      const list = await dual.resolveVerifiedUtxos(refs, opts);
      return list.map(normalizeProviderUtxoAssets);
    },
    async observeConfirmedTx(txId, stateRef, validToSlot, nowMs) {
      const res = await dual.observeConfirmedTx(txId, stateRef, validToSlot, nowMs);
      if (res.observer.outputs.length === 0) return res;
      return {
        ...res,
        observer: {
          ...res.observer,
          outputs: res.observer.outputs.map((out) => {
            const compact = compactAssetMap(out.assets);
            return compact === out.assets ? out : { ...out, assets: compact };
          }),
        },
      };
    },
  };
}

export function createSettlementEngine(rawConfig: SettlementEngineConfig): SettlementEngine {
  const config: SettlementEngineConfig = {
    ...rawConfig,
    provider: wrapSettlementProvider(rawConfig.provider),
    dual: rawConfig.dual ? wrapSettlementDual(rawConfig.dual) : rawConfig.dual,
    referenceScriptUtxo: rawConfig.referenceScriptUtxo
      ? normalizeProviderUtxoAssets(rawConfig.referenceScriptUtxo)
      : rawConfig.referenceScriptUtxo,
  };
  expectedNetworkIdFor(config.network);
  if (!HEX_64_RE.test(config.genesisHash) || !HEX_64_RE.test(config.genesisDigest)) {
    throw new SettlementError('INVALID', 'GENESIS_MISMATCH', 'Invalid genesisHash or genesisDigest in settlement config');
  }
  if (config.provider.network !== config.network) {
    throw new SettlementError('SCOPE', 'NETWORK_MISMATCH', 'Provider network differs from settlement network');
  }
  if (config.provider.genesisHash !== config.genesisHash) {
    throw new SettlementError('SCOPE', 'GENESIS_MISMATCH', 'Provider genesisHash differs from settlement genesisHash');
  }
  if (config.assets.network !== config.network || config.assets.genesisHash !== config.genesisHash) {
    throw new SettlementError('SCOPE', 'GENESIS_MISMATCH', 'Asset registry genesis differs from settlement config');
  }

  const coreCodec = config.core ?? createLiveCoreCodec();
  const policyEvaluator = config.policy ?? createLivePolicyEvaluator();
  const clock = config.clock ?? (() => BigInt(Date.now()));
  const maxStaleMs = BigInt(config.maxStaleMs ?? DEFAULT_MAX_STALE_MS);
  const minConfirmations = config.minConfirmations ?? DEFAULT_MIN_CONFIRMATIONS;
  const minFeeRefScriptCostPerByte = config.minFeeRefScriptCostPerByte ?? 15;
  const maxOwnerFee = config.maxOwnerFee ?? 2_000_000n;
  const maxOwnerCollateral = config.maxOwnerCollateral ?? 5_000_000n;
  const meshNetwork = toMeshNetworkInput(
    config.network,
    config.era,
    config.genesis.epochLength,
    config.genesis.networkMagic
  );

  const readCache = new Map<string, CachedVaultContext>();
  const scopeByAccount = new Map<string, Scope>();
  const builtByBodyHash = new Map<string, BuiltRecord>();
  const trackedByTxId = new Map<string, { readonly ref: string; readonly validToSlot: string }>();
  const lastSeenByTxId = new Map<string, { readonly block: string | null; readonly slot: string | null; readonly rolledBack: boolean }>();
  const reservedDelegateRefsByDraft = new WeakMap<Draft, readonly string[]>();

  function releaseDraft(draft: Draft): void {
    const refs = reservedDelegateRefsByDraft.get(draft);
    if (!refs || refs.length === 0) return;
    reservedDelegateRefsByDraft.delete(draft);
    config.delegatePool?.release?.(refs);
  }

  async function evalPolicy(
    account: string,
    state: State,
    act: Action,
    lower: string,
    upper: string
  ): Promise<State> {
    const raw =
      typeof policyEvaluator.evaluateForAccount === 'function'
        ? await policyEvaluator.evaluateForAccount(account, state, act, lower, upper)
        : await policyEvaluator.evaluate(state, act, lower, upper);
    return parseState(raw);
  }

  async function resolveDescriptor(scope: Scope): Promise<VaultScriptDescriptor> {
    const raw = await config.scripts.resolveVaultScript(scope);
    return verifyVaultScriptDescriptor(raw, scope.account, config.genesisHash);
  }

  async function readVaultInternal(scopeInput: Scope): Promise<{
    readonly read: Read;
    readonly utxo: ProviderUtxo;
    readonly descriptor: VaultScriptDescriptor;
  }> {
    let validScope: Scope;
    try {
      validScope = parseScope(scopeInput);
    } catch {
      throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Malformed Scope payload');
    }
    if (validScope.network !== config.genesisDigest) {
      throw new SettlementError(
        'SCOPE',
        'NETWORK_MISMATCH',
        `Scope network digest ${validScope.network} differs from ${config.genesisDigest}`
      );
    }

    try {
      const descriptor = await resolveDescriptor(validScope);
      const markerUnit = `${descriptor.scriptHash}${descriptor.markerAssetNameHex}`;
      const nowMs = clock();

      let point: Point;
      let utxos: readonly ProviderUtxo[];
      let agreed = true;
      let stale = false;

      if (config.dual) {
        const res = await config.dual.getVerifiedUtxos(descriptor.scriptAddress, markerUnit, {
          strictWrite: false,
          nowMs,
        });
        point = res.point;
        utxos = res.utxos;
        agreed = res.agreed;
        stale = res.confidence === 'stale';
      } else {
        const tip = await config.provider.getTip(nowMs);
        if (tip.genesisHash !== config.genesisHash) {
          throw new SettlementError('SCOPE', 'GENESIS_MISMATCH', 'Provider tip genesisHash mismatch');
        }
        const tipAge = nowMs - BigInt(tip.blockTimeMs);
        if (tipAge > maxStaleMs) {
          stale = true;
        }
        point = tip.point;
        utxos = await config.provider.getUtxosAtAddress(descriptor.scriptAddress, markerUnit);
      }

      const marked = utxos.filter(u => {
        const q = u.assets[markerUnit];
        return q === '1';
      });
      if (marked.length === 0) {
        throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `No authentic vault UTxO found for ${validScope.account}`);
      }
      if (marked.length > 1) {
        throw new SettlementError('CONFLICT', 'DUPLICATE_MARKER_UTXO', 'Multiple vault UTxOs carry the singleton marker');
      }
      const vaultUtxo = marked[0];
      requireVaultScriptAddress(vaultUtxo.address, descriptor.scriptHash, 0);
      if (vaultUtxo.referenceScriptHash !== null) {
        throw new SettlementError('POLICY', 'SCRIPT_IDENTITY_MISMATCH', 'Vault UTxO cannot carry a reference script');
      }
      if (!vaultUtxo.inlineDatumHex) {
        throw new SettlementError('POLICY', 'SCRIPT_IDENTITY_MISMATCH', 'Vault UTxO requires an inline datum');
      }
      if (vaultUtxo.datumHash !== null && vaultUtxo.datumHash !== hashDatumCborHex(vaultUtxo.inlineDatumHex)) {
        throw new SettlementError('POLICY', 'SCRIPT_IDENTITY_MISMATCH', 'Vault inline datum hash mismatch');
      }

      const decoded = parseState(await coreCodec.decode(vaultUtxo.inlineDatumHex));
      verifyVaultUtxoValue(vaultUtxo, descriptor.scriptHash, decoded, descriptor.markerAssetNameHex);

      let confidence: Read['confidence'];
      if (!agreed || stale) {
        confidence = 'stale';
      } else if (vaultUtxo.block === null) {
        confidence = 'pending';
      } else {
        confidence = vaultUtxo.slot !== null ? 'confirmed' : 'pending';
        try {
          if (config.dual) {
            const txRes = await config.dual.observeConfirmedTx(vaultUtxo.txHash, undefined, null, nowMs);
            if (txRes.status === 'reconciliation-required') {
              confidence = 'stale';
            } else if (txRes.status === 'confirmed' && BigInt(txRes.depth) >= minConfirmations) {
              confidence = 'confirmed';
            } else {
              confidence = 'pending';
            }
          } else if (config.provider.capabilities.txObservation) {
            const txObs = await config.provider.observeTx(vaultUtxo.txHash, undefined, null);
            if (txObs.kind === 'conflicting') {
              confidence = 'stale';
            } else if (txObs.kind === 'included' && BigInt(txObs.depth) >= minConfirmations) {
              confidence = 'confirmed';
            } else {
              confidence = 'pending';
            }
          }
        } catch {
          // Keep block/slot derived state if optional tx depth observation is unavailable on fixture adapter.
        }
      }

      const read: Read = {
        state: decoded,
        ref: vaultUtxo.ref,
        point,
        confidence,
      };
      setCacheBounded(readCache, vaultUtxo.ref, { scope: validScope, descriptor, utxo: vaultUtxo });
      setCacheBounded(scopeByAccount, validScope.account, validScope);
      return { read, utxo: vaultUtxo, descriptor };
    } catch (err) {
      throw toSettlementError(err, 'UNKNOWN', 'PROVIDER_UNAVAILABLE');
    }
  }

  async function getBuildContext(nowMs: bigint): Promise<{
    readonly tipSlot: bigint;
    readonly rawParams: ProviderProtocolParameters;
    readonly meshParams: ReturnType<typeof toMeshProtocolParams>['params'];
    readonly costModels: number[][];
  }> {
    if (config.dual) {
      const agreement = await config.dual.assertWriteSafe(nowMs);
      const rawParams = await config.dual.getProtocolParameters(nowMs);
      const { params, costModels } = toMeshProtocolParams(rawParams, minFeeRefScriptCostPerByte);
      return {
        tipSlot: parseUint63(agreement.canonicalPoint.slot, 'tip.slot'),
        rawParams,
        meshParams: params,
        costModels,
      };
    }
    const tip = await config.provider.getTip(nowMs);
    if (tip.genesisHash !== config.genesisHash) {
      throw new SettlementError('SCOPE', 'GENESIS_MISMATCH', 'Provider tip genesisHash mismatch');
    }
    if (nowMs - BigInt(tip.blockTimeMs) > maxStaleMs) {
      throw new SettlementError('STALE', 'STALE_STATE', 'Provider chain tip is stale', true);
    }
    const rawParams = await config.provider.getProtocolParameters();
    const { params, costModels } = toMeshProtocolParams(rawParams, minFeeRefScriptCostPerByte);
    return {
      tipSlot: parseUint63(tip.point.slot, 'tip.slot'),
      rawParams,
      meshParams: params,
      costModels,
    };
  }

  function computeChainAnchoredValidity(
    tipSlot: bigint,
    nowMs: bigint,
    expiryMs: bigint | null
  ): ReturnType<typeof computeValidityWindow> {
    // Validate wall-clock drift against tipSlot first, then anchor invalidBefore at <= tipSlot to prevent OutsideValidityIntervalUTxO when local clock leads latest block slot.
    computeValidityWindow({
      era: config.era,
      tipSlot,
      nowMs,
      expiryMs,
      maxIntervalMs: MAX_PAY_INTERVAL_MS,
    });
    const zeroTime = parseUint63(config.era.zeroTimeMs, 'era.zeroTimeMs');
    const zeroSlot = parseUint63(config.era.zeroSlot, 'era.zeroSlot');
    const slotLen = parseUint63(config.era.slotLengthMs, 'era.slotLengthMs');
    const tipMs = zeroTime + (tipSlot - zeroSlot) * slotLen;
    const anchoredNowMs = nowMs > tipMs ? tipMs : nowMs;
    return computeValidityWindow({
      era: config.era,
      tipSlot,
      nowMs: anchoredNowMs,
      expiryMs,
      maxIntervalMs: MAX_PAY_INTERVAL_MS,
    });
  }

  async function resolveContextForRead(read: Read, explicitScope?: Scope): Promise<CachedVaultContext> {
    if (explicitScope) {
      const descriptor = await resolveDescriptor(explicitScope);
      const cached = readCache.get(read.ref);
      if (cached && cached.descriptor.scriptHash === descriptor.scriptHash) {
        return cached;
      }
      const resolved = config.dual
        ? await config.dual.resolveVerifiedUtxos([read.ref], { strictWrite: true, nowMs: clock() })
        : await config.provider.resolveUtxos([read.ref]);
      if (resolved.length !== 1 || resolved[0].ref !== read.ref) {
        throw new SettlementError('STALE', 'STALE_STATE', 'Vault UTxO could not be resolved on chain', true);
      }
      return { scope: explicitScope, descriptor, utxo: resolved[0] };
    }
    const cached = readCache.get(read.ref);
    if (cached) {
      return cached;
    }
    const candidateScope =
      config.defaultScope ?? (scopeByAccount.size === 1 ? scopeByAccount.values().next().value : undefined);
    if (!candidateScope) {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'No cached Scope found for Read; call engine.read(scope) first');
    }
    return resolveContextForRead(read, candidateScope);
  }

  async function runMeshBuildAndVerify(params: {
    readonly scope: Scope;
    readonly descriptor: VaultScriptDescriptor;
    readonly action: Action;
    readonly role: SignerRole;
    readonly vaultInput: ProviderUtxo | null;
    readonly prevState: State | null;
    readonly nextState: State | null;
    readonly reserveIncrease: bigint;
    readonly feeCandidates: readonly ProviderUtxo[];
    readonly collateralInput: ProviderUtxo;
    readonly changeAddress: string;
    readonly signerKeyHashes: readonly string[];
    readonly approvalSignerHashes: readonly string[];
    readonly requiredSignerKeyForFees: string;
    readonly validityBounds: ReturnType<typeof computeValidityWindow>;
    readonly payouts: readonly DirectPayout[];
    readonly maxNetworkFee: bigint;
    readonly maxAttachment: bigint;
    readonly maxCollateral: bigint;
    readonly seedUtxo?: ProviderUtxo;
    readonly allocateDatumInlineHex?: string;
    readonly referenceScriptUtxo?: ProviderUtxo;
  }): Promise<{
    readonly built: BuiltTx;
    readonly bodyHex: string;
    readonly bodyHash: string;
    readonly witnessSetHex: string;
    readonly nonKeyEntries: Array<readonly [string, string]>;
    readonly attachment: bigint;
    readonly collateralAtRisk: bigint;
    readonly nextDatumHex: string | null;
    readonly knownUtxos: readonly Utxo[];
    readonly maxTxSize: number;
  }> {
    const nowMs = clock();
    const { rawParams, meshParams, costModels } = await getBuildContext(nowMs);
    const coinsPerUtxoSize = BigInt(rawParams.coinsPerUtxoSize);

    // 1. Validate payout outputs and measure native-asset attachment lovelace.
    const allowFeeMinAdaTopUp = params.action.name === 'Close' || params.action.name === 'Sweep';
    let totalAttachment = 0n;
    const payoutDefs: Array<{
      readonly addressBech32: string;
      readonly value: Record<string, bigint>;
      readonly datumHash?: string;
    }> = [];
    for (const p of params.payouts) {
      const builtPayout = buildPayoutValue(p, coinsPerUtxoSize, allowFeeMinAdaTopUp);
      totalAttachment += builtPayout.attachment;
      if (totalAttachment > params.maxAttachment) {
        throw new SettlementError(
          'POLICY',
          'ATTACHMENT_CEILING_EXCEEDED',
          `Token attachment ${totalAttachment} exceeds maxAttachment ${params.maxAttachment}`
        );
      }
      payoutDefs.push({
        addressBech32: parseAddress(p.addressBech32, 0).bech32,
        value: builtPayout.value,
        datumHash: p.datumHash,
      });
    }

    // 2. Encode successor datum and check reserve floor when continuing.
    let nextDatumHex: string | null = null;
    let nextVaultValue: { lovelace: bigint; [unit: string]: bigint } | null = null;
    if (params.nextState !== null) {
      nextDatumHex = (await coreCodec.encode(params.nextState)).toLowerCase();
      assertVaultReserveFloor(
        params.nextState,
        params.descriptor.scriptAddress,
        params.descriptor.scriptHash,
        coinsPerUtxoSize,
        nextDatumHex,
        params.descriptor.markerAssetNameHex
      );
      const expectedNext = expectedVaultAssets(
        params.descriptor.scriptHash,
        params.nextState,
        params.descriptor.markerAssetNameHex
      );
      nextVaultValue = { lovelace: expectedNext.lovelace, ...expectedNext.assets };
    }

    // 3. Validate collateral disjointness and signer ownership.
    const collateralExcluded = new Set<string>();
    if (params.vaultInput) collateralExcluded.add(params.vaultInput.ref);
    if (params.seedUtxo) collateralExcluded.add(params.seedUtxo.ref);
    if (params.referenceScriptUtxo) {
      if (params.referenceScriptUtxo.referenceScriptHash !== params.descriptor.scriptHash) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          'Reference script UTxO hash does not match vault scriptHash'
        );
      }
      collateralExcluded.add(params.referenceScriptUtxo.ref);
    }
    // Create and Configure also run the shared v2/guard script.
    const settingsGuard =
      params.action.name === 'Create' || params.action.name === 'Configure'
        ? params.descriptor.settingsGuard
        : undefined;
    const guardRefUtxo = settingsGuard?.referenceScriptUtxo;
    if (settingsGuard && guardRefUtxo) {
      if (guardRefUtxo.referenceScriptHash !== settingsGuard.scriptHash) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          'Guard reference script UTxO hash does not match the guard scriptHash'
        );
      }
      collateralExcluded.add(guardRefUtxo.ref);
    }

    const feeCandidatesNormalized = params.feeCandidates.map(normalizeProviderUtxoAssets);
    const collateralNormalized = normalizeProviderUtxoAssets(params.collateralInput);
    const seedNormalized = params.seedUtxo ? normalizeProviderUtxoAssets(params.seedUtxo) : undefined;
    const refScriptNormalized = params.referenceScriptUtxo
      ? normalizeProviderUtxoAssets(params.referenceScriptUtxo)
      : undefined;

    // Pre-check collateral with conservative fee floor (actual collateral check runs again post-build).
    const initialCollateral = evaluateCollateralSelection(
      collateralNormalized,
      params.requiredSignerKeyForFees,
      params.changeAddress,
      BigInt(rawParams.minFeeB),
      rawParams,
      params.maxCollateral,
      collateralExcluded
    );
    const excluded = new Set<string>();
    if (params.vaultInput) excluded.add(params.vaultInput.ref);
    if (refScriptNormalized) excluded.add(refScriptNormalized.ref);
    if (guardRefUtxo) excluded.add(guardRefUtxo.ref);
    excluded.add(collateralNormalized.ref);

    // 4. Select external inputs according to action type.
    const exBudgetFeeEstimate = BigInt(
      Math.ceil(Number(rawParams.maxTxExMem) * rawParams.priceMem + Number(rawParams.maxTxExSteps) * rawParams.priceStep)
    );
    const worstCasePreEvalFee = BigInt(rawParams.minFeeB) + BigInt(rawParams.minFeeA) * 2048n + exBudgetFeeEstimate;
    const initialFeeEstimate =
      worstCasePreEvalFee <= params.maxNetworkFee ? worstCasePreEvalFee : params.maxNetworkFee;
    const isCreate = params.action.name === 'Create';
    const isFund = params.action.name === 'Fund';
    let externalSelection;
    let initialFeeOverride: bigint | undefined;

    const selectForFee = (feeEst: bigint) => {
      if (isCreate) {
        if (!seedNormalized || !params.nextState) {
          throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Create requires seedUtxo and initial state');
        }
        validateExternalPlainInputs([seedNormalized], params.requiredSignerKeyForFees, excluded);
        const expectedNext = expectedVaultAssets(
          params.descriptor.scriptHash,
          params.nextState,
          params.descriptor.markerAssetNameHex
        );
        const nonAdaBalances = params.nextState.balances.filter(b => !isAdaAsset(b.asset));
        if (nonAdaBalances.length > 1) {
          throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Create supports at most one initial native asset');
        }
        const createExtraAda = expectedNext.lovelace + feeEst + totalAttachment;
        const candidates = feeCandidatesNormalized.some(u => u.ref === seedNormalized.ref)
          ? feeCandidatesNormalized
          : [seedNormalized, ...feeCandidatesNormalized];
        let sel =
          nonAdaBalances.length === 1
            ? selectFundingInputs({
                candidates,
                signerKeyHash: params.requiredSignerKeyForFees,
                changeAddress: params.changeAddress,
                asset: nonAdaBalances[0].asset,
                assetQuantity: parsePositiveUint63(nonAdaBalances[0].principal, 'create.asset.principal'),
                extraLovelaceNeeded: createExtraAda,
                coinsPerUtxoSize,
                excludedRefs: excluded,
              })
            : selectPlainAdaInputs({
                candidates,
                signerKeyHash: params.requiredSignerKeyForFees,
                changeAddress: params.changeAddress,
                requiredLovelace: createExtraAda,
                coinsPerUtxoSize,
                excludedRefs: excluded,
              });
        if (!sel.selected.some(u => u.ref === seedNormalized.ref)) {
          sel = {
            ...sel,
            selected: [seedNormalized, ...sel.selected],
            meshUtxos: [toSettlementMeshUtxo(seedNormalized), ...sel.meshUtxos],
          };
        }
        return sel;
      }
      if (isFund) {
        const fundExtraAda = params.reserveIncrease + feeEst + totalAttachment;
        return selectFundingInputs({
          candidates: feeCandidatesNormalized,
          signerKeyHash: params.requiredSignerKeyForFees,
          changeAddress: params.changeAddress,
          asset: params.action.asset,
          assetQuantity: parsePositiveUint63(params.action.q, 'Fund.q'),
          extraLovelaceNeeded: fundExtraAda,
          coinsPerUtxoSize,
          excludedRefs: excluded,
        });
      }
      if (params.action.name === 'Pay') {
        validateExternalPlainInputs(feeCandidatesNormalized, params.requiredSignerKeyForFees, excluded);
      }
      return selectPlainAdaInputs({
        candidates: feeCandidatesNormalized,
        signerKeyHash: params.requiredSignerKeyForFees,
        changeAddress: params.changeAddress,
        requiredLovelace: feeEst + totalAttachment,
        coinsPerUtxoSize,
        excludedRefs: excluded,
      });
    };

    const leanFee = BigInt(rawParams.minFeeB) + 250_000n;
    try {
      externalSelection = selectForFee(initialFeeEstimate);
    } catch (err) {
      if (
        err instanceof SettlementError &&
        (err.reason === 'COIN_SELECTION_FAILED' || err.reason === 'MIN_ADA_VIOLATION') &&
        leanFee < initialFeeEstimate
      ) {
        externalSelection = selectForFee(leanFee);
        initialFeeOverride = leanFee;
      } else {
        throw err;
      }
    }

    // 5. Assemble Mesh TxParts.
    const parts: TxPart[] = [];
    const knownUtxos: Utxo[] = [...externalSelection.meshUtxos, initialCollateral.meshUtxo];
    let refMeshUtxo: Utxo | undefined;
    if (refScriptNormalized) {
      const baseRef = toSettlementMeshUtxo(refScriptNormalized);
      refMeshUtxo = {
        ...baseRef,
        script: {
          type: 'plutus',
          version: 'V3',
          code: params.descriptor.code,
          hash: params.descriptor.scriptHash,
        },
      };
      knownUtxos.push(refMeshUtxo);
    }
    const scriptSource = refMeshUtxo
      ? {
          reference: refMeshUtxo,
          scriptHash: params.descriptor.scriptHash,
          version: 'V3' as const,
        }
      : { code: params.descriptor.code, version: 'V3' as const };

    if (params.vaultInput !== null) {
      if (!params.prevState) {
        throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Previous state required for spend');
      }
      const vaultMesh = toSettlementMeshUtxo(params.vaultInput);
      const envelopeCbor = await encodeEnvelopeCbor(coreCodec, {
        ref: params.vaultInput.ref,
        version: params.prevState.version,
        nonce: params.prevState.nonce,
        reserveIncrease: params.reserveIncrease.toString(),
        action: params.action,
      });
      parts.push(
        spend.plutus({
          utxo: vaultMesh,
          script: scriptSource,
          redeemer: { data: { type: 'CBOR', content: envelopeCbor } },
        })
      );
      knownUtxos.push(vaultMesh);
    }

    for (const extMesh of externalSelection.meshUtxos) {
      parts.push(spend.pubKey({ utxo: extMesh }));
    }

    if (params.action.name === 'Create' || params.action.name === 'Close') {
      const mintQty = params.action.name === 'Create' ? 1n : -1n;
      const mintRedeemer = await encodeActionCbor(coreCodec, params.action);
      parts.push(
        mint.plutus({
          script: scriptSource,
          assets: { [params.descriptor.markerAssetNameHex]: mintQty },
          redeemer: { data: { type: 'CBOR', content: mintRedeemer } },
        })
      );
    }

    if (settingsGuard) {
      let guardMesh: Utxo | undefined;
      if (guardRefUtxo) {
        guardMesh = {
          ...toSettlementMeshUtxo(guardRefUtxo),
          script: {
            type: 'plutus',
            version: 'V3',
            code: settingsGuard.code,
            hash: settingsGuard.scriptHash,
          },
        };
        knownUtxos.push(guardMesh);
      }
      parts.push(
        withdrawal.plutus({
          script: guardMesh
            ? { reference: guardMesh, scriptHash: settingsGuard.scriptHash, version: 'V3' }
            : { code: settingsGuard.code, version: 'V3' },
          amount: 0n,
          redeemer: { data: { type: 'CBOR', content: encodeGuardRedeemer(params.descriptor.scriptHash) } },
        })
      );
    }

    if (nextVaultValue !== null && nextDatumHex !== null) {
      parts.push(
        output({
          address: params.descriptor.scriptAddress,
          value: nextVaultValue,
          datum: { type: 'inline', data: { type: 'CBOR', content: nextDatumHex } },
          label: 'vault',
        })
      );
    }

    for (const p of payoutDefs) {
      parts.push(
        output({
          address: p.addressBech32,
          value: p.value as { lovelace: bigint; [unit: string]: bigint },
          ...(p.datumHash
            ? params.allocateDatumInlineHex
              ? { datum: { type: 'inline' as const, data: { type: 'CBOR' as const, content: params.allocateDatumInlineHex } } }
              : { datum: { type: 'hash' as const, hash: p.datumHash } }
            : {}),
          label: 'payout',
        })
      );
    }

    parts.push(collateral({ utxo: initialCollateral.meshUtxo }));
    if (initialCollateral.hasReturn) {
      parts.push(collateralReturn({ address: params.changeAddress }));
    }
    for (const sk of params.signerKeyHashes) {
      parts.push(guard.pubKey({ keyHash: sk }));
    }
    parts.push(
      validity({
        invalidBefore: Number(params.validityBounds.fromSlot),
        invalidHereafter: Number(params.validityBounds.untilSlot),
      })
    );

    const evaluator = createSettlementEvaluator(config.provider, config.evaluator);
    const builder = new TxBuilder({
      network: meshNetwork,
      params: meshParams,
      costModels,
      evaluator,
    });

    if (
      BigInt(builder.timeAt(Number(params.validityBounds.fromSlot))) !== params.validityBounds.lowerMs ||
      BigInt(builder.timeAt(Number(params.validityBounds.untilSlot))) !== params.validityBounds.upperMs
    ) {
      throw new SettlementError('INVALID', 'STALE_STATE', 'Builder slot clock disagrees with configured era profile');
    }

    let built!: BuiltTx;
    try {
      const preEvalCeiling = worstCasePreEvalFee + 600_000n;
      const shouldSeedMaxFee =
        initialFeeOverride === undefined &&
        params.action.name === 'Pay' &&
        params.maxNetworkFee >= BigInt(rawParams.minFeeB) &&
        params.maxNetworkFee <= preEvalCeiling;
      let feeOverride: bigint | undefined = shouldSeedMaxFee ? params.maxNetworkFee : initialFeeOverride;
      let tightenedFromMaxFee = false;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        built = await builder.build(parts, {
          payer: { changeAddress: params.changeAddress, utxos: [] },
          canSelect: () => false,
          topUpCollateral: false,
          collateralReturn: initialCollateral.hasReturn,
          ...(feeOverride === undefined ? {} : { fee: feeOverride }),
        });
        const parsedCheck = await new TxBuilder({
          network: meshNetwork,
          params: meshParams,
          costModels,
        }).fromCbor(built.tx, {
          knownUtxos: [...knownUtxos],
        });
        const requiredFee = minFee(parsedCheck.prototype, {
          params: meshParams,
          vkeyWitnesses: params.signerKeyHashes.length,
          inputs: [...knownUtxos],
        });
        if (requiredFee > params.maxNetworkFee) {
          throw new SettlementError(
            'POLICY',
            'FEE_CEILING_EXCEEDED',
            `Required network fee ${requiredFee} exceeds ceiling ${params.maxNetworkFee}`
          );
        }
        if (shouldSeedMaxFee && !tightenedFromMaxFee && parsedCheck.fee > requiredFee + 1_000n) {
          tightenedFromMaxFee = true;
          const nextTightFee = requiredFee + 500n;
          feeOverride = nextTightFee <= params.maxNetworkFee ? nextTightFee : params.maxNetworkFee;
          continue;
        }
        if (parsedCheck.fee >= requiredFee) {
          break;
        }
        feeOverride = requiredFee;
      }
    } catch (err) {
      if (err instanceof SettlementError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (params.action.name === 'Pay' && /below the transaction's minimum fee/i.test(msg) && params.maxNetworkFee < worstCasePreEvalFee + 600_000n) {
        throw new SettlementError('POLICY', 'FEE_CEILING_EXCEEDED', msg);
      }
      const code = err && typeof err === 'object' && 'code' in err ? String((err as Record<string, unknown>).code) : '';
      if (code === 'TX_TOO_LARGE') {
        throw new SettlementError('POLICY', 'TX_SIZE_EXCEEDED', 'Transaction exceeds protocol maxTxSize');
      }
      if (code === 'EX_UNITS_TOO_LARGE' || code === 'EVALUATION_FAILED') {
        const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
        throw new SettlementError('POLICY', 'EX_UNITS_EXCEEDED', `Script execution units exceed limits or evaluation failed${detail}`);
      }
      if (code === 'INSUFFICIENT_FUNDS' || code === 'INSUFFICIENT_COLLATERAL') {
        throw new SettlementError('POLICY', 'COIN_SELECTION_FAILED', 'Insufficient external funds or collateral for build');
      }
      throw toSettlementError(err, 'POLICY', 'POLICY_VIOLATION');
    }

    // 6. Independent post-build verification of body, outputs, fee, collateral, exUnits, and size.
    const verified = await new TxBuilder({
      network: meshNetwork,
      params: meshParams,
      costModels,
    }).fromCbor(built.tx, {
      knownUtxos: [...knownUtxos],
    });
    const rawBody = verified.prototype.body as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(rawBody)) {
      if (v !== undefined && v !== null && !ALLOWED_TX_BODY_KEYS.has(k) && !(settingsGuard && k === 'withdrawals')) {
        throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', `Unexpected transaction body field ${k}`);
      }
    }
    if (settingsGuard) {
      const withdrawals = Object.entries((rawBody.withdrawals ?? {}) as Record<string, unknown>);
      if (
        withdrawals.length !== 1 ||
        String(withdrawals[0][1]) !== '0' ||
        withdrawals[0][0] !== scriptRewardAddress(settingsGuard.scriptHash, 0)
      ) {
        throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Built withdrawals differ from the zero guard withdrawal');
      }
    }
    const expectedReferences = [params.referenceScriptUtxo?.ref, guardRefUtxo?.ref].filter(
      (ref): ref is string => ref !== undefined
    );
    const actualReferences = verified.referenceInputs.map(i => `${i.txHash}#${i.outputIndex}`);
    if (expectedReferences.length === 0 && actualReferences.length !== 0) {
      throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Unexpected reference inputs in built transaction');
    }
    if (
      actualReferences.length !== expectedReferences.length ||
      expectedReferences.some(ref => !actualReferences.includes(ref))
    ) {
      throw new SettlementError(
        'POLICY',
        'SCRIPT_IDENTITY_MISMATCH',
        'Built transaction reference inputs do not match expected reference script UTxOs'
      );
    }

    const expectedSignersSorted = [...params.signerKeyHashes].sort();
    const actualSignersSorted = [...verified.signers.keyHashes].sort();
    if (
      expectedSignersSorted.length !== actualSignersSorted.length ||
      expectedSignersSorted.some((k, idx) => k !== actualSignersSorted[idx])
    ) {
      throw new SettlementError('POLICY', 'ROLE_BOUNDARY_VIOLATION', 'Built signers differ from expected role signers');
    }

    if (verified.fee > params.maxNetworkFee) {
      throw new SettlementError(
        'POLICY',
        'FEE_CEILING_EXCEEDED',
        `Network fee ${verified.fee} exceeds ceiling ${params.maxNetworkFee}`
      );
    }
    const minRequiredFee = minFee(verified.prototype, {
      params: meshParams,
      vkeyWitnesses: params.signerKeyHashes.length,
      inputs: [...knownUtxos],
    });
    if (verified.fee < minRequiredFee) {
      throw new SettlementError('POLICY', 'FEE_CEILING_EXCEEDED', 'Built fee is below signed minimum fee');
    }
    if (
      verified.exUnits.mem <= 0n ||
      verified.exUnits.steps <= 0n ||
      verified.exUnits.mem > BigInt(meshParams.maxTxExMem) ||
      verified.exUnits.steps > BigInt(meshParams.maxTxExSteps)
    ) {
      throw new SettlementError('POLICY', 'EX_UNITS_EXCEEDED', 'Execution units out of protocol bounds');
    }
    const signedSizeEstimate = built.tx.length / 2 + params.signerKeyHashes.length * 106;
    if (signedSizeEstimate > meshParams.maxTxSize) {
      throw new SettlementError('POLICY', 'TX_SIZE_EXCEEDED', 'Estimated signed transaction exceeds maxTxSize');
    }

    const collat = verified.collateral;
    if (!collat || collat.inputs.length !== 1 || collat.inputs[0].txHash + '#' + collat.inputs[0].outputIndex !== params.collateralInput.ref) {
      throw new SettlementError('POLICY', 'COLLATERAL_SEPARATION_FAILED', 'Collateral verification failed');
    }
    const collateralAtRisk = collat.total > 0n ? collat.total : BigInt(params.collateralInput.lovelace);
    if (collateralAtRisk > params.maxCollateral) {
      throw new SettlementError(
        'POLICY',
        'COLLATERAL_CEILING_EXCEEDED',
        `Collateral at risk ${collateralAtRisk} exceeds maxCollateral ${params.maxCollateral}`
      );
    }
    if (collat.return) {
      if (
        collat.return.address !== params.changeAddress ||
        collat.return.datum !== undefined ||
        collat.return.script !== undefined ||
        Object.keys(collat.return.value).some(u => u !== 'lovelace')
      ) {
        throw new SettlementError('POLICY', 'COLLATERAL_SEPARATION_FAILED', 'Invalid collateral return output');
      }
      const minRet = minCoin(
        output({ address: collat.return.address, value: { lovelace: collat.return.value.lovelace } }),
        { coinsPerUtxoSize: Number(coinsPerUtxoSize) }
      );
      if (collat.return.value.lovelace < minRet) {
        throw new SettlementError('POLICY', 'MIN_ADA_VIOLATION', 'Collateral return below minCoin');
      }
    }

    // Verify expected outputs & change hygiene.
    let expectedOutputCount = (nextVaultValue !== null ? 1 : 0) + payoutDefs.length;
    if (verified.outputs.length < expectedOutputCount || verified.outputs.length > expectedOutputCount + 1) {
      throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Unexpected output count in built transaction');
    }
    let outIdx = 0;
    if (nextVaultValue !== null) {
      const vOut = verified.outputs[outIdx++];
      if (
        vOut.address !== params.descriptor.scriptAddress ||
        vOut.script !== undefined ||
        vOut.datum?.type !== 'inline' ||
        vOut.datum.data.content.toLowerCase() !== nextDatumHex ||
        !sameAssetRecord(utxoAssetRecord(vOut), nextVaultValue)
      ) {
        throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Vault continuation output mismatch');
      }
    }
    for (const p of payoutDefs) {
      const pOut = verified.outputs[outIdx++];
      if (
        pOut.address !== p.addressBech32 ||
        pOut.script !== undefined ||
        !sameAssetRecord(utxoAssetRecord(pOut), p.value)
      ) {
        throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Payout output value or address mismatch');
      }
    }
    for (const cOut of verified.outputs.slice(outIdx)) {
      if (cOut.address !== params.changeAddress || cOut.datum !== undefined || cOut.script !== undefined) {
        throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Unexpected change address or datum');
      }
      if (params.action.name === 'Pay' && Object.keys(cOut.value).some(u => u !== 'lovelace')) {
        throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Pay change output cannot contain native assets');
      }
    }
    for (const out of verified.outputs) {
      const minOut = minCoin(
        output({
          address: out.address,
          value: out.value,
          ...(out.datum ? { datum: out.datum } : {}),
        }),
        { coinsPerUtxoSize: Number(coinsPerUtxoSize) }
      );
      if (out.value.lovelace < minOut) {
        throw new SettlementError('POLICY', 'MIN_ADA_VIOLATION', 'Built output violates minimum ADA');
      }
    }

    const partsInfo = readTxParts(built.tx);
    const scripts = partsInfo.decoded.witnessSet().plutusV3Scripts()?.values() ?? [];
    const expectedScripts = [
      ...(params.referenceScriptUtxo ? [] : [params.descriptor.scriptHash]),
      ...(settingsGuard && !guardRefUtxo ? [settingsGuard.scriptHash] : []),
    ].sort();
    const actualScripts = scripts.map(script => script.hash().toString().toLowerCase()).sort();
    if (
      actualScripts.length !== expectedScripts.length ||
      actualScripts.some((hash, idx) => hash !== expectedScripts[idx])
    ) {
      throw new SettlementError(
        'POLICY',
        'SCRIPT_IDENTITY_MISMATCH',
        'Built transaction embeds Plutus V3 scripts other than the expected ones'
      );
    }

    return {
      built,
      bodyHex: partsInfo.bodyHex,
      bodyHash: partsInfo.bodyHash,
      witnessSetHex: partsInfo.witnessSetHex,
      nonKeyEntries: partsInfo.nonKeyEntries,
      attachment: totalAttachment,
      collateralAtRisk,
      nextDatumHex,
      knownUtxos,
      maxTxSize: meshParams.maxTxSize,
    };
  }

  function recordBuiltTx(rec: BuiltRecord): void {
    setCacheBounded(builtByBodyHash, rec.draft.bodyHash, rec);
    setCacheBounded(trackedByTxId, rec.draft.bodyHash, { ref: rec.ref, validToSlot: rec.validToSlot });
  }

  async function buildPay(readInput: Read, intentInput: Intent, options: BuildPayOptions = {}): Promise<BuiltSettlementResult> {
    let validIntent: Intent;
    let checkedReadState: State;
    try {
      validIntent = parseIntent(intentInput);
      checkedReadState = parseState(readInput.state);
    } catch {
      throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Malformed Read.state or Intent');
    }
    if (!OUTREF_RE.test(readInput.ref)) {
      throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Malformed Read.ref');
    }
    if (readInput.confidence === 'stale') {
      throw new SettlementError('STALE', 'STALE_STATE', 'Refusing build on stale Read', true);
    }
    if (readInput.confidence !== 'confirmed') {
      throw new SettlementError('POLICY', 'UNCONFIRMED_STATE', 'Confirmed Read is required before building Pay');
    }
    if (checkedReadState.paused || checkedReadState.pending !== null) {
      throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Vault is paused or has pending recovery');
    }

    // Enforce exact byte asset registration (C-GAP-01, C-INV-06).
    config.assets.assertAssetRegistered(validIntent.asset);

    const ctx = await resolveContextForRead(readInput);
    const nowMs = options.nowMs ?? clock();
    const { tipSlot } = await getBuildContext(nowMs);

    const matchingGrants = options.grantId
      ? checkedReadState.grants.filter(g => g.id === options.grantId)
      : checkedReadState.grants.filter(g => g.active && BigInt(g.end) > nowMs);
    if (matchingGrants.length !== 1) {
      throw new SettlementError(
        'POLICY',
        'POLICY_VIOLATION',
        matchingGrants.length === 0 ? 'No active matching grant found' : 'Ambiguous active grants; specify grantId'
      );
    }
    const grant = matchingGrants[0];
    if (!grant.active) {
      throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Grant is inactive');
    }

    const validityBounds = computeChainAnchoredValidity(tipSlot, nowMs, parseUint63(grant.end, 'grant.end'));

    const ceilings = effectivePayCeilings(checkedReadState, grant.id, validIntent.merchant, validIntent.asset);
    const intentHash = options.intentHash ?? computeIntentHash(validIntent);
    const payAction: Action = {
      name: 'Pay',
      grant: grant.id,
      merchant: validIntent.merchant,
      asset: validIntent.asset,
      q: validIntent.q,
      intent: intentHash,
    };

    const nextState = await evalPolicy(
      ctx.descriptor.scriptHash,
      checkedReadState,
      payAction,
      validityBounds.lowerMs.toString(),
      validityBounds.upperMs.toString()
    );
    const accounting = verifyAccountingConservation(checkedReadState, payAction, nextState, 0n);
    const { fee, debit } = computeProtocolFee(validIntent.q, checkedReadState.settings.fee.bps);

    const needApproval =
      options.forceApproval === true ||
      (typeof policyEvaluator.requiresApproval === 'function'
        ? await policyEvaluator.requiresApproval(checkedReadState, payAction)
        : ceilings.approvalAbove !== null && debit > ceilings.approvalAbove);

    const requiredSigners = new Set<string>([grant.key]);
    if (grant.sessionKey !== null) {
      requiredSigners.add(grant.sessionKey);
    }
    const approvalSignerHashes: string[] = [];
    if (needApproval) {
      const th = Number(checkedReadState.settings.approvalOwners.threshold);
      const provided = options.approvalSignerKeyHashes ?? checkedReadState.settings.approvalOwners.keys.slice(0, th);
      const validApprovers = provided.filter(k => checkedReadState.settings.approvalOwners.keys.includes(k));
      if (new Set(validApprovers).size < th) {
        throw new SettlementError('POLICY', 'ROLE_BOUNDARY_VIOLATION', 'Insufficient approval quorum signers');
      }
      for (const k of validApprovers) {
        requiredSigners.add(k);
        approvalSignerHashes.push(k);
      }
    }

    const usedDelegatePool = !options.delegateFunds && Boolean(config.delegatePool);
    const funds =
      options.delegateFunds ??
      (config.delegatePool
        ? await config.delegatePool.getFunds({
            scope: ctx.scope,
            state: checkedReadState,
            grantId: grant.id,
            delegateKeyHash: grant.key,
          })
        : null);
    if (!funds) {
      throw new SettlementError('POLICY', 'COIN_SELECTION_FAILED', 'Delegate operating funds and collateral are required');
    }
    const poolRefs = usedDelegatePool
      ? [funds.collateralUtxo.ref, ...funds.feeUtxos.map(u => u.ref)]
      : [];
    let draft: Draft;
    try {
      if (requirePaymentKeyAddress(funds.changeAddress, 0) !== grant.key) {
        throw new SettlementError(
          'POLICY',
          'ROLE_BOUNDARY_VIOLATION',
          'Delegate change address must be controlled by grant key'
        );
      }
      const merchant = checkedReadState.settings.merchants.find(m => m.id === validIntent.merchant);
      if (merchant && parseAddress(merchant.addressData, 0).hex === parseAddress(funds.changeAddress, 0).hex) {
        throw new SettlementError('POLICY', 'ROLE_BOUNDARY_VIOLATION', 'Merchant cannot share delegate fee address');
      }

      const built = await runMeshBuildAndVerify({
        scope: ctx.scope,
        descriptor: ctx.descriptor,
        action: payAction,
        role: 'delegate',
        vaultInput: ctx.utxo,
        prevState: checkedReadState,
        nextState,
        reserveIncrease: 0n,
        feeCandidates: funds.feeUtxos,
        collateralInput: funds.collateralUtxo,
        changeAddress: funds.changeAddress,
        signerKeyHashes: [...requiredSigners],
        approvalSignerHashes,
        requiredSignerKeyForFees: grant.key,
        validityBounds,
        payouts: accounting.payouts,
        maxNetworkFee: ceilings.maxNetworkFee,
        maxAttachment: ceilings.maxAttachment,
        maxCollateral: ceilings.maxCollateral,
        referenceScriptUtxo:
          options.referenceScriptUtxo ?? ctx.descriptor.referenceScriptUtxo ?? config.referenceScriptUtxo,
      });

      const digest = computePreviewDigest({
        ref: readInput.ref,
        version: checkedReadState.version,
        merchant: validIntent.merchant,
        asset: validIntent.asset,
        q: validIntent.q,
        fee: formatUint63(fee, 'preview.fee'),
        reserve: nextState.reserve,
        networkFee: formatUint63(built.built.fee, 'preview.networkFee'),
        attachment: formatUint63(built.attachment, 'preview.attachment'),
        collateral: formatUint63(built.collateralAtRisk, 'preview.collateral'),
        upper: validityBounds.upperMs.toString(),
      });

      const preview: Preview = parsePreview({
        ref: readInput.ref,
        version: checkedReadState.version,
        q: validIntent.q,
        fee: formatUint63(fee, 'preview.fee'),
        reserve: nextState.reserve,
        networkFee: formatUint63(built.built.fee, 'preview.networkFee'),
        attachment: formatUint63(built.attachment, 'preview.attachment'),
        collateral: formatUint63(built.collateralAtRisk, 'preview.collateral'),
        upper: validityBounds.upperMs.toString(),
        digest,
      });
      draft = { preview, bodyHex: built.bodyHex, bodyHash: built.bodyHash };
      if (poolRefs.length > 0) {
        reservedDelegateRefsByDraft.set(draft, poolRefs);
      }

      recordBuiltTx({
        draft,
        unsignedTxHex: built.built.tx,
        unsignedWitnessSetHex: built.witnessSetHex,
        nonKeyWitnessEntries: built.nonKeyEntries,
        actionName: 'Pay',
        role: 'delegate',
        requiredSignerHashes: [...requiredSigners],
        approvalSignerHashes,
        ref: readInput.ref,
        validToSlot: validityBounds.untilSlot.toString(),
        upperMs: validityBounds.upperMs,
        maxTxSize: built.maxTxSize,
        knownUtxos: built.knownUtxos,
      });

      return {
        draft,
        unsignedTxHex: built.built.tx,
        nextState,
        action: payAction,
        role: 'delegate',
        requiredSignerHashes: [...requiredSigners],
        validToSlot: validityBounds.untilSlot.toString(),
        upperMs: validityBounds.upperMs.toString(),
        changeAddress: funds.changeAddress,
        payouts: accounting.payouts,
      };
    } catch (err) {
      if (poolRefs.length > 0) {
        config.delegatePool?.release?.(poolRefs);
      }
      throw err;
    }
  }

  async function buildAction(opts: BuildActionOptions): Promise<BuiltSettlementResult> {
    if (opts.action.name === 'Pay') {
      throw new SettlementError(
        'SCOPE',
        'ROLE_BOUNDARY_VIOLATION',
        'Use build/buildPay for Pay actions; buildAction is for owner and recovery lifecycle actions'
      );
    }
    if (opts.role === 'delegate') {
      throw new SettlementError(
        'SCOPE',
        'ROLE_BOUNDARY_VIOLATION',
        `Delegate role cannot construct ${opts.action.name} transactions`
      );
    }
    const validScope = parseScope(opts.scope);
    if (validScope.network !== config.genesisDigest) {
      throw new SettlementError('SCOPE', 'NETWORK_MISMATCH', 'Scope network digest mismatch');
    }
    const nowMs = opts.nowMs ?? clock();
    const { tipSlot } = await getBuildContext(nowMs);
    const validityBounds = computeChainAnchoredValidity(tipSlot, nowMs, null);

    const reserveIncrease = opts.reserveIncrease ?? 0n;
    const isCreate = opts.action.name === 'Create';
    let descriptor: VaultScriptDescriptor;
    let vaultInput: ProviderUtxo | null = null;
    let prevState: State | null = null;
    let nextState: State | null = null;

    if (isCreate) {
      if (!opts.seedUtxo || !opts.initialState) {
        throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Create requires seedUtxo and initialState');
      }
      prevState = parseState(opts.initialState);
      for (const b of prevState.balances) {
        config.assets.assertAssetRegistered(b.asset);
      }
      if (config.scripts.resolveCreateScript) {
        descriptor = verifyVaultScriptDescriptor(
          await config.scripts.resolveCreateScript({
            genesis32: config.genesisHash,
            seedRef: opts.seedUtxo.ref,
            initialOwners: prevState.owners,
            network: config.network,
          }),
          validScope.account,
          config.genesisHash
        );
      } else {
        descriptor = await resolveDescriptor(validScope);
      }
      nextState = await evalPolicy(
        descriptor.scriptHash,
        prevState,
        opts.action,
        validityBounds.lowerMs.toString(),
        validityBounds.upperMs.toString()
      );
      verifyAccountingConservation(prevState, opts.action, nextState, reserveIncrease);
    } else {
      if (!opts.read) {
        throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Action ${opts.action.name} requires a confirmed Read`);
      }
      if (opts.read.confidence === 'stale') {
        throw new SettlementError('STALE', 'STALE_STATE', 'Cannot build on stale Read', true);
      }
      if (opts.read.confidence !== 'confirmed') {
        throw new SettlementError('POLICY', 'UNCONFIRMED_STATE', 'Confirmed Read is required');
      }
      const ctx = await resolveContextForRead(opts.read, validScope);
      descriptor = ctx.descriptor;
      vaultInput = ctx.utxo;
      prevState = parseState(opts.read.state);

      if (opts.action.name === 'Fund' || opts.action.name === 'Withdraw' || opts.action.name === 'Sweep' || opts.action.name === 'Allocate') {
        config.assets.assertAssetRegistered(opts.action.asset);
      }
      const evaluated = await evalPolicy(
        descriptor.scriptHash,
        prevState,
        opts.action,
        validityBounds.lowerMs.toString(),
        validityBounds.upperMs.toString()
      );
      nextState =
        opts.action.name === 'Close'
          ? null
          : opts.action.name === 'Fund' && reserveIncrease > 0n
            ? { ...evaluated, reserve: formatUint63(parseUint63(evaluated.reserve) + reserveIncrease) }
            : evaluated;
      verifyAccountingConservation(prevState, opts.action, nextState ?? evaluated, reserveIncrease);
    }

    const accounting = computeAccountingTransition(prevState, opts.action, reserveIncrease);
    const feeChangeKey = requirePaymentKeyAddress(opts.changeAddress, 0);
    if (!opts.signerKeyHashes.includes(feeChangeKey)) {
      throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', 'Change address key must belong to required signers');
    }

    const isRecoveryAction = opts.action.name === 'Start' || opts.action.name === 'Finish';
    if (isRecoveryAction && opts.role !== 'recovery' && opts.role !== 'owner') {
      throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', 'Invalid role for recovery action');
    }
    if (!isRecoveryAction && opts.role !== 'owner') {
      throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', `Action ${opts.action.name} requires owner role`);
    }

    // Validate owner or recovery threshold signers.
    if (opts.action.name === 'Start') {
      if (!prevState.recovery) {
        throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Recovery is not configured');
      }
      const recMatched = prevState.recovery.owners.keys.filter(k => opts.signerKeyHashes.includes(k)).length;
      const newMatched = opts.action.newOwners.keys.filter(k => opts.signerKeyHashes.includes(k)).length;
      if (recMatched < Number(prevState.recovery.owners.threshold) || newMatched < Number(opts.action.newOwners.threshold)) {
        throw new SettlementError('AUTH', 'ROLE_BOUNDARY_VIOLATION', 'Start requires recovery and newOwners threshold');
      }
    } else if (opts.action.name === 'Finish') {
      if (!prevState.recovery || !prevState.pending) {
        throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Pending recovery is required for Finish');
      }
      const recMatched = prevState.recovery.owners.keys.filter(k => opts.signerKeyHashes.includes(k)).length;
      const newMatched = prevState.pending.newOwners.keys.filter(k => opts.signerKeyHashes.includes(k)).length;
      if (recMatched < Number(prevState.recovery.owners.threshold) || newMatched < Number(prevState.pending.newOwners.threshold)) {
        throw new SettlementError('AUTH', 'ROLE_BOUNDARY_VIOLATION', 'Finish requires recovery and newOwners threshold');
      }
    } else {
      const ownerSet = isCreate ? prevState.owners : prevState.owners;
      const matched = ownerSet.keys.filter(k => opts.signerKeyHashes.includes(k)).length;
      if (matched < Number(ownerSet.threshold)) {
        throw new SettlementError('AUTH', 'ROLE_BOUNDARY_VIOLATION', 'Insufficient owner threshold signers');
      }
      if (opts.action.name === 'Rotate') {
        const incMatched = opts.action.owners.keys.filter(k => opts.signerKeyHashes.includes(k)).length;
        if (incMatched < Number(opts.action.owners.threshold)) {
          throw new SettlementError('AUTH', 'ROLE_BOUNDARY_VIOLATION', 'Rotate requires incoming owner threshold');
        }
      }
    }

    const built = await runMeshBuildAndVerify({
      scope: validScope,
      descriptor,
      action: opts.action,
      role: opts.role,
      vaultInput,
      prevState: isCreate ? null : prevState,
      nextState,
      reserveIncrease,
      feeCandidates: opts.feeUtxos,
      collateralInput: opts.collateralUtxo,
      changeAddress: opts.changeAddress,
      signerKeyHashes: opts.signerKeyHashes,
      approvalSignerHashes: [],
      requiredSignerKeyForFees: feeChangeKey,
      validityBounds,
      payouts: accounting.payouts,
      maxNetworkFee: opts.maxNetworkFee ?? maxOwnerFee,
      maxAttachment: opts.maxAttachment ?? 5_000_000n,
      maxCollateral: opts.maxCollateral ?? maxOwnerCollateral,
      seedUtxo: opts.seedUtxo,
      allocateDatumInlineHex: opts.allocateDatumInlineHex,
      referenceScriptUtxo: opts.referenceScriptUtxo ?? descriptor.referenceScriptUtxo ?? config.referenceScriptUtxo,
    });

    const ref = isCreate ? opts.seedUtxo!.ref : opts.read!.ref;
    const previewQ =
      opts.action.name === 'Fund' || opts.action.name === 'Withdraw' || opts.action.name === 'Allocate'
        ? opts.action.q
        : opts.action.name === 'Sweep'
          ? formatUint63(accounting.sweptAmount > 0n ? accounting.sweptAmount : 1n)
          : opts.action.name === 'Close'
            ? formatUint63(
                accounting.payouts.reduce((acc, p) => acc + (isAdaAsset(p.asset) ? p.quantity : 0n), 0n) || 1n
              )
            : '1';
    const previewReserve = nextState ? nextState.reserve : '0';
    const digest = computePreviewDigest({
      ref,
      version: prevState.version,
      merchant: '00'.repeat(32),
      asset:
        opts.action.name === 'Fund' ||
        opts.action.name === 'Withdraw' ||
        opts.action.name === 'Sweep' ||
        opts.action.name === 'Allocate'
          ? opts.action.asset
          : ADA_ASSET,
      q: previewQ,
      fee: '0',
      reserve: previewReserve,
      networkFee: formatUint63(built.built.fee, 'preview.networkFee'),
      attachment: formatUint63(built.attachment, 'preview.attachment'),
      collateral: formatUint63(built.collateralAtRisk, 'preview.collateral'),
      upper: validityBounds.upperMs.toString(),
    });

    const preview: Preview = parsePreview({
      ref,
      version: prevState.version,
      q: previewQ,
      fee: '0',
      reserve: previewReserve,
      networkFee: formatUint63(built.built.fee, 'preview.networkFee'),
      attachment: formatUint63(built.attachment, 'preview.attachment'),
      collateral: formatUint63(built.collateralAtRisk, 'preview.collateral'),
      upper: validityBounds.upperMs.toString(),
      digest,
    });
    const draft: Draft = { preview, bodyHex: built.bodyHex, bodyHash: built.bodyHash };

    recordBuiltTx({
      draft,
      unsignedTxHex: built.built.tx,
      unsignedWitnessSetHex: built.witnessSetHex,
      nonKeyWitnessEntries: built.nonKeyEntries,
      actionName: opts.action.name,
      role: opts.role,
      requiredSignerHashes: [...opts.signerKeyHashes],
      approvalSignerHashes: [],
      ref,
      validToSlot: validityBounds.untilSlot.toString(),
      upperMs: validityBounds.upperMs,
      maxTxSize: built.maxTxSize,
      knownUtxos: built.knownUtxos,
    });

    return {
      draft,
      unsignedTxHex: built.built.tx,
      nextState,
      action: opts.action,
      role: opts.role,
      requiredSignerHashes: [...opts.signerKeyHashes],
      validToSlot: validityBounds.untilSlot.toString(),
      upperMs: validityBounds.upperMs.toString(),
      changeAddress: opts.changeAddress,
      payouts: accounting.payouts,
    };
  }

  function validateSignRole(rec: BuiltRecord, role: SignerRole, signerKeyHash: string): void {
    if (!rec.requiredSignerHashes.includes(signerKeyHash)) {
      throw new SettlementError(
        'SCOPE',
        'ROLE_BOUNDARY_VIOLATION',
        `Signer ${signerKeyHash} is not a required signer of this transaction`
      );
    }
    if (rec.actionName === 'Pay') {
      if (role === 'owner' || role === 'recovery') {
        throw new SettlementError(
          'SCOPE',
          'ROLE_BOUNDARY_VIOLATION',
          `Role ${role} cannot sign delegate Pay transaction`
        );
      }
      if (role === 'approval' && !rec.approvalSignerHashes.includes(signerKeyHash)) {
        throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', 'Key is not an authorized approval signer');
      }
      if (role === 'delegate' && rec.approvalSignerHashes.includes(signerKeyHash) && !rec.requiredSignerHashes.some(k => k === signerKeyHash && !rec.approvalSignerHashes.includes(k))) {
        // An approval-only key cannot pose as delegate role.
        throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', 'Approval signer must use approval role');
      }
      return;
    }
    if (role === 'delegate') {
      throw new SettlementError(
        'SCOPE',
        'ROLE_BOUNDARY_VIOLATION',
        `Delegate role cannot sign ${rec.actionName} administrative transaction`
      );
    }
    if ((rec.actionName === 'Start' || rec.actionName === 'Finish') && role !== 'recovery' && role !== 'owner') {
      throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', 'Invalid role for recovery transaction');
    }
    if (rec.actionName !== 'Start' && rec.actionName !== 'Finish' && role !== 'owner') {
      throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', `Action ${rec.actionName} requires owner role`);
    }
  }

  async function applySignerToTx(
    baseTxHex: string,
    bodyHash: string,
    signer: DigestSigner
  ): Promise<{ readonly signedTxHex: string; readonly witnessSetHex: string }> {
    const signatureHex = (await signer.signDigest(bodyHash)).toLowerCase();
    const derivedKeyHash = verifyEd25519Signature(signer.publicKeyHex.toLowerCase(), signatureHex, bodyHash);
    if (derivedKeyHash !== signer.keyHash) {
      throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Signer publicKeyHash mismatches signer.keyHash');
    }
    const vw = cst.VkeyWitness.fromCore([signer.publicKeyHex.toLowerCase(), signatureHex]);
    const keyWsHex = cst.vkeyWitnessSetFor(baseTxHex, [vw]);
    const signedTxHex = await addWitnesses(baseTxHex, keyWsHex);
    const signedParts = readTxParts(signedTxHex);
    if (signedParts.bodyHash !== bodyHash) {
      throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Signing modified transaction body bytes');
    }
    return { signedTxHex, witnessSetHex: signedParts.witnessSetHex };
  }

  async function signDraft(
    draft: Draft,
    options: { readonly role: SignerRole; readonly signer: DigestSigner }
  ): Promise<Witness> {
    if (!EVEN_HEX_RE.test(draft.bodyHex) || !HEX_64_RE.test(draft.bodyHash)) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Malformed Draft bodyHex/bodyHash');
    }
    const computedHash = blake2bHex(Buffer.from(draft.bodyHex, 'hex'), 32);
    if (computedHash !== draft.bodyHash) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Draft bodyHex digest mismatch');
    }
    const rec = builtByBodyHash.get(draft.bodyHash);
    if (!rec) {
      throw new SettlementError(
        'ABSENT',
        'VAULT_NOT_FOUND',
        'Unsigned draft not found in settlement engine; cannot verify role boundary'
      );
    }
    if (clock() >= rec.upperMs) {
      throw new SettlementError('STALE', 'STALE_STATE', 'Draft validity window has expired before signing', true);
    }
    validateSignRole(rec, options.role, options.signer.keyHash);
    const { witnessSetHex } = await applySignerToTx(rec.unsignedTxHex, draft.bodyHash, options.signer);
    return { bodyHash: draft.bodyHash, witnessSetHex };
  }

  async function assemblePartialTransaction(draft: Draft, witness: Witness): Promise<string> {
    if (!EVEN_HEX_RE.test(draft.bodyHex) || !HEX_64_RE.test(draft.bodyHash)) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Malformed Draft');
    }
    if (witness.bodyHash !== draft.bodyHash || !EVEN_HEX_RE.test(witness.witnessSetHex)) {
      throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Witness bodyHash or hex format invalid');
    }
    const bodyBytes = Buffer.from(draft.bodyHex, 'hex');
    if (blake2bHex(bodyBytes, 32) !== draft.bodyHash) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Draft bodyHash does not match bodyHex');
    }
    const rec = builtByBodyHash.get(draft.bodyHash);
    if (rec) {
      const candidateTx = Buffer.concat([
        Buffer.from([0x84]),
        bodyBytes,
        Buffer.from(witness.witnessSetHex, 'hex'),
        Buffer.from([0xf5, 0xf6]),
      ]).toString('hex');
      const incomingParts = readTxParts(candidateTx);
      if (incomingParts.nonKeyEntries.length > 0) {
        if (
          incomingParts.nonKeyEntries.length !== rec.nonKeyWitnessEntries.length ||
          incomingParts.nonKeyEntries.some(
            ([k, v], idx) => k !== rec.nonKeyWitnessEntries[idx][0] || v !== rec.nonKeyWitnessEntries[idx][1]
          )
        ) {
          throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Witness modified script witnesses or redeemers');
        }
      }
      let assembledHex: string;
      try {
        assembledHex = await addWitnesses(rec.unsignedTxHex, witness.witnessSetHex);
      } catch {
        throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Witness failed signature or CBOR assembly check');
      }
      if (assembledHex.length / 2 > rec.maxTxSize) {
        throw new SettlementError('POLICY', 'TX_SIZE_EXCEEDED', 'Signed transaction exceeds maxTxSize');
      }
      return assembledHex;
    }

    const rawTxHex = Buffer.concat([
      Buffer.from([0x84]),
      bodyBytes,
      Buffer.from(witness.witnessSetHex, 'hex'),
      Buffer.from([0xf5, 0xf6]),
    ]).toString('hex');
    if (rawTxHex.length / 2 > MAX_TX_BYTES) {
      throw new SettlementError('POLICY', 'TX_SIZE_EXCEEDED', 'Signed transaction exceeds 32 KiB limit');
    }
    readTxParts(rawTxHex);
    return rawTxHex;
  }

  async function coSignWitness(
    draft: Draft,
    existingWitness: Witness,
    options: { readonly role: SignerRole; readonly signer: DigestSigner }
  ): Promise<Witness> {
    if (existingWitness.bodyHash !== draft.bodyHash) {
      throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'Existing witness bodyHash mismatch');
    }
    const rec = builtByBodyHash.get(draft.bodyHash);
    if (!rec) {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Unsigned draft not found in settlement engine');
    }
    if (clock() >= rec.upperMs) {
      throw new SettlementError('STALE', 'STALE_STATE', 'Draft validity window has expired before co-signing', true);
    }
    validateSignRole(rec, options.role, options.signer.keyHash);
    const currentPartial = await assemblePartialTransaction(draft, existingWitness);
    const { witnessSetHex } = await applySignerToTx(currentPartial, draft.bodyHash, options.signer);
    return { bodyHash: draft.bodyHash, witnessSetHex };
  }

  async function assembleSignedTransaction(draft: Draft, witness: Witness): Promise<string> {
    const assembledHex = await assemblePartialTransaction(draft, witness);
    const rec = builtByBodyHash.get(draft.bodyHash);
    const signedKeys = await signedKeyHashes(assembledHex);
    if (rec) {
      for (const reqKey of rec.requiredSignerHashes) {
        if (!signedKeys.includes(reqKey)) {
          throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', `Missing required key witness ${reqKey}`);
        }
      }
      return assembledHex;
    }

    const parts = readTxParts(assembledHex);
    const reqSigners =
      parts.decoded
        .body()
        .requiredSigners()
        ?.values()
        .map(k => k.value().toString().toLowerCase()) ?? [];
    for (const rk of reqSigners) {
      if (!signedKeys.includes(rk)) {
        throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', `Missing or invalid signature for ${rk}`);
      }
    }
    return assembledHex;
  }

  async function submit(draft: Draft, witness: Witness): Promise<string> {
    const rec = builtByBodyHash.get(draft.bodyHash);
    if (rec && clock() >= rec.upperMs) {
      throw new SettlementError('STALE', 'STALE_STATE', 'Transaction validity window expired prior to submission', true);
    }
    const signedTxHex = await assembleSignedTransaction(draft, witness);
    try {
      const nowMs = clock();
      const res = config.dual
        ? await config.dual.submitVerifiedTx(signedTxHex, draft.bodyHash, nowMs)
        : config.provider.submitTx
          ? await config.provider.submitTx(signedTxHex, draft.bodyHash)
          : null;
      if (!res) {
        throw new SettlementError('UNKNOWN', 'PROVIDER_UNAVAILABLE', 'Configured provider cannot submit transactions', false);
      }
      if (res.outcome === 'ACKNOWLEDGED') {
        return draft.bodyHash;
      }
      if (res.outcome === 'REJECTED') {
        throw new SettlementError(
          'POLICY',
          'SUBMISSION_REJECTED',
          res.diagnostic?.reason ?? 'Transaction rejected by ledger node',
          false
        );
      }
      if (res.outcome === 'NOT_SUBMITTED') {
        throw new SettlementError(
          'STALE',
          'PROVIDER_UNAVAILABLE',
          res.diagnostic?.reason ?? 'Transaction was not submitted due to pre-submit provider check',
          true
        );
      }
      throw new SettlementError(
        'UNKNOWN',
        'SUBMISSION_AMBIGUOUS',
        res.diagnostic?.reason ?? 'Submission outcome is ambiguous; reconciliation required',
        false
      );
    } catch (err) {
      throw toSettlementError(err, 'UNKNOWN', 'PROVIDER_UNAVAILABLE');
    }
  }

  function updateReorgCache(tx: string, obs: TxObservation): boolean {
    const prev = lastSeenByTxId.get(tx);
    if (obs.kind === 'included' && obs.txBlock && obs.txSlot) {
      if (prev && (prev.block !== obs.txBlock || prev.slot !== obs.txSlot)) {
        setCacheBounded(lastSeenByTxId, tx, { block: obs.txBlock, slot: obs.txSlot, rolledBack: false });
        return true;
      }
      setCacheBounded(lastSeenByTxId, tx, { block: obs.txBlock, slot: obs.txSlot, rolledBack: false });
      return false;
    }
    if (prev !== undefined) {
      setCacheBounded(lastSeenByTxId, tx, { block: null, slot: null, rolledBack: true });
      return true;
    }
    return false;
  }

  async function observeDetailed(tx: string): Promise<DetailedObservation> {
    if (!HEX_64_RE.test(tx)) {
      throw new SettlementError('INVALID', 'INVALID_INTEGER', 'txId must be 32-byte lowercase hex');
    }
    const tracked = trackedByTxId.get(tx);
    const nowMs = clock();

    if (config.dual) {
      const res = await config.dual.observeConfirmedTx(tx, tracked?.ref, tracked?.validToSlot ?? null, nowMs);
      if (res.status === 'reconciliation-required') {
        return {
          txId: tx,
          status: 'reconciliation-required',
          point: res.primary.txSlot && res.primary.txBlock ? { slot: res.primary.txSlot, block: res.primary.txBlock } : null,
          depth: res.depth,
          validContract: res.primary.validContract,
          collateralLoss: '0',
          agreed: false,
          reorgDetected: true,
          reason: res.reasonCode ?? 'TIP_MISMATCH',
        };
      }
      if (res.primary.kind === 'included' && res.observer.kind === 'included') {
        const reorg = updateReorgCache(tx, res.primary);
        const point =
          res.primary.txSlot && res.primary.txBlock ? { slot: res.primary.txSlot, block: res.primary.txBlock } : null;
        if (res.primary.validContract === false) {
          return {
            txId: tx,
            status: 'failed',
            point,
            depth: res.depth,
            validContract: false,
            collateralLoss: '1',
            agreed: res.agreed,
            reorgDetected: reorg,
            reason: 'SCRIPT_FAILED_COLLATERAL_LOST',
          };
        }
        return {
          txId: tx,
          status: reorg ? 'reorg' : res.status === 'confirmed' ? 'confirmed' : 'pending',
          point,
          depth: res.depth,
          validContract: res.primary.validContract,
          collateralLoss: '0',
          agreed: res.agreed,
          reorgDetected: reorg,
          reason: reorg ? 'ROLLBACK_DETECTED' : null,
        };
      }
      const reorg = updateReorgCache(tx, res.primary);
      return {
        txId: tx,
        status: reorg ? 'reorg' : res.status,
        point: null,
        depth: res.depth,
        validContract: res.primary.validContract,
        collateralLoss: '0',
        agreed: res.agreed,
        reorgDetected: reorg,
        reason: reorg ? 'ROLLBACK_DETECTED' : res.reasonCode,
      };
    }

    const obs = await config.provider.observeTx(tx, tracked?.ref, tracked?.validToSlot ?? null);
    if (obs.kind === 'conflicting') {
      return {
        txId: tx,
        status: 'reconciliation-required',
        point: null,
        depth: obs.depth,
        validContract: obs.validContract,
        collateralLoss: '0',
        agreed: false,
        reorgDetected: true,
        reason: 'ROLLBACK_DETECTED',
      };
    }
    const reorg = updateReorgCache(tx, obs);
    if (obs.kind === 'included' && obs.txSlot && obs.txBlock) {
      const point = { slot: obs.txSlot, block: obs.txBlock };
      if (obs.validContract === false) {
        return {
          txId: tx,
          status: 'failed',
          point,
          depth: obs.depth,
          validContract: false,
          collateralLoss: '1',
          agreed: true,
          reorgDetected: reorg,
          reason: 'SCRIPT_FAILED_COLLATERAL_LOST',
        };
      }
      return {
        txId: tx,
        status: reorg ? 'reorg' : BigInt(obs.depth) >= minConfirmations ? 'confirmed' : 'pending',
        point,
        depth: obs.depth,
        validContract: obs.validContract,
        collateralLoss: '0',
        agreed: true,
        reorgDetected: reorg,
        reason: reorg ? 'ROLLBACK_DETECTED' : null,
      };
    }
    return {
      txId: tx,
      status: reorg ? 'reorg' : obs.kind === 'expiredUnspent' ? 'failed' : obs.kind === 'inMempool' ? 'pending' : 'unseen',
      point: null,
      depth: obs.depth,
      validContract: obs.validContract,
      collateralLoss: '0',
      agreed: true,
      reorgDetected: reorg,
      reason: reorg ? 'ROLLBACK_DETECTED' : null,
    };
  }

  async function observe(tx: string): Promise<Point | null> {
    try {
      const det = await observeDetailed(tx);
      if (det.status === 'reconciliation-required') {
        throw new SettlementError(
          'UNKNOWN',
          'ROLLBACK_DETECTED',
          'Rollback or observer disagreement requires reconciliation',
          false
        );
      }
      if (det.validContract === false) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_FAILED_COLLATERAL_LOST',
          'Transaction landed invalid and forfeited collateral',
          false
        );
      }
      if (det.status === 'confirmed' || det.status === 'pending' || (det.status === 'reorg' && det.point !== null)) {
        return det.point;
      }
      return null;
    } catch (err) {
      throw toSettlementError(err, 'UNKNOWN', 'PROVIDER_UNAVAILABLE');
    }
  }

  return {
    read: async (scope: Scope) => (await readVaultInternal(scope)).read,
    readVault: readVaultInternal,
    build: async (read: Read, intent: Intent) => (await buildPay(read, intent)).draft,
    buildPay,
    buildAction,
    signDraft,
    coSignWitness,
    assembleSignedTransaction,
    submit,
    observe,
    observeDetailed,
    releaseDraft,
  };
}
