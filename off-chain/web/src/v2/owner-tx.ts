/// <reference types="node" />
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { blake2b } from 'blakejs';
import { addWitnesses } from '@meshsdk/transaction';
import {
  action as parseAction,
  preview as parsePreview,
  scope as parseScope,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, Draft, Point, Read, Scope, State, Witness } from '@warppact/contracts-v2';
import {
  DEFAULT_KOIOS_PREPROD_URL,
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  createKoiosV2Adapter,
  type EraParameters,
  type GenesisParameters,
  type ProviderAdapter,
  type ProviderUtxo,
} from '../../../engine/src/v2/provider/index.ts';
import {
  SettlementError,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
  toMeshProtocolParams,
  verifyVaultScriptDescriptor,
  type BuiltSettlementResult,
  type LiveVaultScriptRegistry,
  type SettlementEngineConfig,
  type VaultScriptDescriptor,
} from '../../../engine/src/v2/settlement/index.ts';
import { MARKER_ASSET_NAME_HEX } from '../../../engine/src/v2/settlement/accounting.ts';
import { addressBech32ToHex, parseAddress } from '../../../engine/src/v2/settlement/address.ts';
import { ownersHash as coreOwnersHash } from '../../../../on-chain/lib/v2/core/index.ts';
import { applyCoreBlueprintParams, buildDeployScriptTx, customNetwork } from '../../../../on-chain/lib/v2/core/tx-builder.ts';

interface CstParsedUtxo {
  toCore(): [
    { readonly txId: string; readonly index: number },
    {
      readonly address: string;
      readonly value: { readonly coins: bigint | string; readonly assets?: Map<unknown, bigint | string> };
    },
  ];
  output(): {
    address(): { toBech32(): string };
    datum():
      | {
          kind(): number;
          asInlineData?(): { toCbor(): string } | undefined;
          asDataHash?(): { toString(): string } | undefined;
        }
      | undefined;
    scriptRef(): { hash(): { toString(): string } } | undefined;
  };
}

interface CstOwnerModule {
  readonly TransactionUnspentOutput: {
    fromCbor(hex: string): CstParsedUtxo;
  };
  readonly readTransactionItems: (txHex: string) => { readonly top: { readonly items: Uint8Array[] } };
}

const requireCst = createRequire(import.meta.url);
const cst = requireCst('@meshsdk/core-cst') as CstOwnerModule;

export const OWNER_ACTION_NAMES = [
  'Create',
  'Fund',
  'Configure',
  'Withdraw',
  'Close',
  'Start',
  'Cancel',
  'Finish',
] as const;

export type OwnerActionName = (typeof OWNER_ACTION_NAMES)[number];

const OWNER_ACTION_SET = new Set<string>(OWNER_ACTION_NAMES);

const FORBIDDEN_SECRET_FIELDS = new Set([
  'privateKey',
  'privateKeyHex',
  'skey',
  'mnemonic',
  'seedPhrase',
  'providerApiKey',
  'pgPassword',
  'gatewaySealingKey',
  'delegateKeystore',
  'apiHmacKey',
  'merchantHmacKey',
]);

function assertNoSecretFields(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoSecretFields(item);
    return;
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (FORBIDDEN_SECRET_FIELDS.has(key)) {
      throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', `Forbidden secret field ${key}`);
    }
    assertNoSecretFields(rec[key]);
  }
}

export type VaultManifestFields = {
  readonly seedRef: string;
  readonly genesis32: string;
  readonly initialOwnersHash32: string;
  readonly referenceScriptRef?: string | null;
};

export type BuildOwnerUnsignedTxInput = {
  readonly scope: Scope;
  readonly read: Read | null;
  readonly action: Action;
  readonly reserveIncrease?: string;
  readonly feeUtxos?: readonly ProviderUtxo[];
  readonly feeUtxosHex?: readonly string[];
  readonly collateralUtxo?: ProviderUtxo;
  readonly collateralUtxoHex?: string;
  readonly changeAddress: string;
  readonly signerKeyHashes: readonly string[];
  readonly role: 'owner' | 'recovery';
  readonly seedUtxo?: ProviderUtxo;
  readonly seedUtxoHex?: string;
  readonly initialState?: State;
  readonly allocateDatumInlineHex?: string;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly referenceScriptRef?: string;
  readonly manifest?: VaultManifestFields;
  readonly nowMs?: string;
  readonly maxNetworkFee?: string;
  readonly maxCollateral?: string;
  readonly maxAttachment?: string;
};

export type PublishOwnerCoreScriptInput = {
  readonly scope: Scope;
  readonly seedUtxo?: ProviderUtxo;
  readonly seedUtxoHex?: string;
  readonly owners?: State['owners'];
  readonly initialOwnersHash32?: string;
  readonly feeUtxos?: readonly ProviderUtxo[];
  readonly feeUtxosHex?: readonly string[];
  readonly collateralUtxo?: ProviderUtxo;
  readonly collateralUtxoHex?: string;
  readonly changeAddress: string;
  readonly signerKeyHashes?: readonly string[];
};

export type PublishOwnerCoreScriptResult = {
  readonly draft: Draft;
  readonly unsignedTxHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly scriptHash: string;
  readonly scriptAddress: string;
  readonly genesis32: string;
  readonly seedRef: string;
  readonly initialOwnersHash32: string;
  readonly referenceOutputIndex: 0;
  readonly proposedReferenceScriptRef: string;
};

export type ReadOwnerVaultInput = {
  readonly scope: Scope;
  readonly manifest?: VaultManifestFields;
};

export type OwnerTxEngineRuntimeOptions = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash?: string;
  readonly genesisDigest?: string;
  readonly genesis?: GenesisParameters;
  readonly era?: EraParameters;
  readonly provider?: ProviderAdapter;
  readonly scripts?: LiveVaultScriptRegistry;
  readonly evaluator?: SettlementEngineConfig['evaluator'];
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly guardRef?: string;
  readonly requireGuardRef?: boolean;
  readonly resolveVaultManifest?: (params: {
    readonly scope: Scope;
    readonly genesisHash: string;
    readonly authorizationHeader?: string;
  }) => Promise<VaultManifestFields | null> | VaultManifestFields | null;
  readonly clock?: () => bigint;
};

export type AssembleOwnerSignedTxInput = {
  readonly draft: Draft;
  readonly witness: Witness;
  readonly network?: 'preprod' | 'devnet';
};

function parseBigIntField(raw: string | undefined, field: string): bigint | undefined {
  if (raw === undefined) return undefined;
  if (!/^(0|[1-9][0-9]{0,18})$/.test(raw)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', `${field} must be a non-negative integer string`);
  }
  return BigInt(raw);
}

function validateReadInput(raw: unknown): Read {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'read must be a JSON object');
  }
  const rec = raw as Record<string, unknown>;
  const validState = parseState(rec.state);
  const pt = rec.point as Record<string, unknown> | undefined;
  if (
    !pt ||
    typeof pt !== 'object' ||
    typeof pt.slot !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(pt.slot) ||
    typeof pt.block !== 'string' ||
    !/^[a-f0-9]{64}$/.test(pt.block)
  ) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'read.point must have slot and 64-hex block');
  }
  const validPoint: Point = { slot: pt.slot, block: pt.block };
  if (typeof rec.ref !== 'string' || !/^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/.test(rec.ref)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'read.ref must be txHash#index');
  }
  if (rec.confidence !== 'confirmed' && rec.confidence !== 'pending' && rec.confidence !== 'stale') {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'read.confidence must be confirmed, pending, or stale');
  }
  return {
    state: validState,
    ref: rec.ref,
    point: validPoint,
    confidence: rec.confidence,
  };
}

function validateDraftInput(raw: unknown): Draft {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'draft must be a JSON object');
  }
  const rec = raw as Record<string, unknown>;
  const validPreview = parsePreview(rec.preview);
  if (typeof rec.bodyHex !== 'string' || !/^(?:[a-f0-9]{2})+$/i.test(rec.bodyHex)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'draft.bodyHex must be canonical hex');
  }
  if (typeof rec.bodyHash !== 'string' || !/^[a-f0-9]{64}$/.test(rec.bodyHash)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'draft.bodyHash must be 64-char hex');
  }
  return {
    preview: validPreview,
    bodyHex: rec.bodyHex.toLowerCase(),
    bodyHash: rec.bodyHash.toLowerCase(),
  };
}

function validateWitnessInput(raw: unknown): Witness {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'witness must be a JSON object');
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.bodyHash !== 'string' || !/^[a-f0-9]{64}$/.test(rec.bodyHash)) {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'witness.bodyHash must be 64-char hex');
  }
  if (typeof rec.witnessSetHex !== 'string' || !/^(?:[a-f0-9]{2})+$/i.test(rec.witnessSetHex)) {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'witness.witnessSetHex must be canonical hex');
  }
  return {
    bodyHash: rec.bodyHash.toLowerCase(),
    witnessSetHex: rec.witnessSetHex.toLowerCase(),
  };
}

function createFallbackProvider(network: 'preprod' | 'devnet', genesisHash: string): ProviderAdapter {
  return createKoiosV2Adapter({
    name: network === 'preprod' ? 'koios-preprod' : 'devnet-observer',
    role: 'observer',
    network,
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
  });
}

const HEX_64_RE = /^[a-f0-9]{64}$/;
const OUTREF_RE = /^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/;
const MAX_PUBLISHED_DRAFTS = 128;

const bundleByScripts = new WeakMap<
  LiveVaultScriptRegistry,
  { readonly cacheKey: string; readonly bundle: ReturnType<typeof createLiveSettlementEngine> }
>();
const publishedUnsignedByBodyHash = new Map<string, string>();

function recordPublishedDraft(bodyHash: string, unsignedTxHex: string): void {
  if (publishedUnsignedByBodyHash.has(bodyHash)) {
    publishedUnsignedByBodyHash.delete(bodyHash);
  }
  while (publishedUnsignedByBodyHash.size >= MAX_PUBLISHED_DRAFTS) {
    const oldest = publishedUnsignedByBodyHash.keys().next().value;
    if (oldest === undefined) break;
    publishedUnsignedByBodyHash.delete(oldest);
  }
  publishedUnsignedByBodyHash.set(bodyHash, unsignedTxHex);
}

export function decodeCip30UtxoHex(rawHex: unknown): ProviderUtxo {
  if (typeof rawHex !== 'string' || !/^(?:[a-f0-9]{2})+$/i.test(rawHex.trim())) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'CIP-30 UTxO entry must be even CBOR hex');
  }
  const cleanHex = rawHex.trim().toLowerCase();
  try {
    const parsed = cst.TransactionUnspentOutput.fromCbor(cleanHex);
    const [txIn, txOut] = parsed.toCore();
    const out = parsed.output();
    const txHash = String(txIn.txId).toLowerCase();
    const outputIndex = Number(txIn.index);
    const assets: Record<string, string> = {};
    if (txOut.value.assets instanceof Map) {
      for (const [unit, qty] of txOut.value.assets.entries()) {
        const cleanUnit = String(unit).toLowerCase();
        const q = BigInt(qty);
        if (q > 0n) assets[cleanUnit] = q.toString();
      }
    }
    const datum = out.datum();
    const inlineDatumHex =
      datum && datum.kind() === 1 ? datum.asInlineData?.()?.toCbor()?.toLowerCase() ?? null : null;
    const datumHash =
      datum && datum.kind() === 0 ? datum.asDataHash?.()?.toString()?.toLowerCase() ?? null : null;
    const referenceScriptHash = out.scriptRef()?.hash()?.toString()?.toLowerCase() ?? null;
    return {
      ref: `${txHash}#${outputIndex}`,
      txHash,
      outputIndex,
      address: out.address().toBech32(),
      lovelace: BigInt(txOut.value.coins).toString(),
      assets,
      inlineDatumHex,
      datumHash,
      referenceScriptHash,
      block: null,
      slot: null,
    };
  } catch (err) {
    if (err instanceof SettlementError) throw err;
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Failed to decode CIP-30 UTxO CBOR hex');
  }
}

function resolveFeeUtxos(input: {
  readonly feeUtxos?: readonly ProviderUtxo[];
  readonly feeUtxosHex?: readonly string[];
}): readonly ProviderUtxo[] {
  if (Array.isArray(input.feeUtxosHex) && input.feeUtxosHex.length > 0) {
    return input.feeUtxosHex.map((hex) => decodeCip30UtxoHex(hex));
  }
  if (Array.isArray(input.feeUtxos) && input.feeUtxos.length > 0) {
    return input.feeUtxos;
  }
  throw new SettlementError('INVALID', 'INSUFFICIENT_BALANCE', 'At least one feeUtxo or feeUtxosHex entry is required');
}

function resolveCollateralUtxo(input: {
  readonly collateralUtxo?: ProviderUtxo;
  readonly collateralUtxoHex?: string;
}): ProviderUtxo {
  if (typeof input.collateralUtxoHex === 'string' && input.collateralUtxoHex.trim().length > 0) {
    return decodeCip30UtxoHex(input.collateralUtxoHex);
  }
  if (input.collateralUtxo && typeof input.collateralUtxo === 'object') {
    return input.collateralUtxo;
  }
  throw new SettlementError('INVALID', 'COLLATERAL_SEPARATION_FAILED', 'collateralUtxo or collateralUtxoHex is required');
}

function assertCollateralNotInFeeInputs(
  feeUtxos: readonly ProviderUtxo[],
  collateralUtxo: ProviderUtxo | null,
): void {
  if (!collateralUtxo) return;
  if (feeUtxos.some((u) => u.ref === collateralUtxo.ref)) {
    throw new SettlementError(
      'POLICY',
      'COLLATERAL_SEPARATION_FAILED',
      'Collateral UTxO must only be used as collateral, never as a fee input',
    );
  }
}

function resolveSeedUtxoInput(input: {
  readonly seedUtxo?: ProviderUtxo;
  readonly seedUtxoHex?: string;
}): ProviderUtxo | undefined {
  if (typeof input.seedUtxoHex === 'string' && input.seedUtxoHex.trim().length > 0) {
    return decodeCip30UtxoHex(input.seedUtxoHex);
  }
  return input.seedUtxo;
}

function compactAssetRecord(raw: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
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

function normalizeUtxoCompactAssets(u: ProviderUtxo): ProviderUtxo {
  const normalized = compactAssetRecord(u.assets);
  return normalized === u.assets ? u : { ...u, assets: normalized };
}

function wrapProviderCompactAssets(provider: ProviderAdapter): ProviderAdapter {
  return {
    ...provider,
    async getUtxosAtAddress(address: string, asset?: string) {
      const utxos = await provider.getUtxosAtAddress(address, asset);
      return utxos.map(normalizeUtxoCompactAssets);
    },
    async resolveUtxos(refs: readonly string[]) {
      const utxos = await provider.resolveUtxos(refs);
      return utxos.map(normalizeUtxoCompactAssets);
    },
    async observeTx(txId: string, stateRef?: string, validToSlot?: string | null) {
      const obs = await provider.observeTx(txId, stateRef, validToSlot);
      if (obs.kind !== 'included') return obs;
      return {
        ...obs,
        outputs: obs.outputs.map((out) => {
          const normalized = compactAssetRecord(out.assets);
          return normalized === out.assets ? out : { ...out, assets: normalized };
        }),
      };
    },
  };
}

function resolveRuntimeDefaults(
  runtime: OwnerTxEngineRuntimeOptions,
  fallbackScopeNetwork?: string,
): {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly genesisDigest: string;
  readonly genesis: GenesisParameters;
  readonly era: EraParameters;
  readonly provider: ProviderAdapter;
  readonly scripts: LiveVaultScriptRegistry;
} {
  const genesisHash =
    runtime.genesisHash ??
    (runtime.network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32));
  const genesis = runtime.genesis ?? PREPROD_GENESIS_PARAMS;
  const genesisDigest =
    runtime.genesisDigest ??
    (runtime.network === 'preprod' ? PREPROD_GENESIS_DIGEST : (fallbackScopeNetwork ?? '11'.repeat(32)));
  const era = runtime.era ?? PREPROD_ERA_PROFILE;
  const provider = wrapProviderCompactAssets(
    runtime.provider ?? createFallbackProvider(runtime.network, genesisHash),
  );
  const scripts = runtime.scripts ?? createLiveVaultScriptRegistry();
  return {
    network: runtime.network,
    genesisHash,
    genesisDigest,
    genesis,
    era,
    provider,
    scripts,
  };
}

function normalizeOwnerScope(
  rawScope: Scope,
  genesisHash: string,
  genesisDigest: string,
): { readonly normalizedScope: Scope; readonly apiNetworkHash: string } {
  const validScope = parseScope(rawScope);
  if (validScope.network !== genesisDigest && validScope.network !== genesisHash) {
    throw new SettlementError('SCOPE', 'NETWORK_MISMATCH', 'Scope network does not match configured runtime genesis');
  }
  return {
    normalizedScope: {
      ...validScope,
      network: genesisDigest,
    },
    apiNetworkHash: genesisHash,
  };
}

function parseManifestFields(raw: unknown): VaultManifestFields {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Vault manifest must be a JSON object');
  }
  const rec = raw as Record<string, unknown>;
  const seedRef = typeof rec.seedRef === 'string' ? rec.seedRef.trim().toLowerCase() : '';
  const genesis32 = typeof rec.genesis32 === 'string' ? rec.genesis32.trim().toLowerCase() : '';
  const initialOwnersHash32 =
    typeof rec.initialOwnersHash32 === 'string' ? rec.initialOwnersHash32.trim().toLowerCase() : '';
  const refRaw = rec.referenceScriptRef;
  const referenceScriptRef =
    refRaw === undefined || refRaw === null || refRaw === ''
      ? null
      : typeof refRaw === 'string'
        ? refRaw.trim().toLowerCase()
        : '';

  if (!OUTREF_RE.test(seedRef)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Vault manifest missing valid seedRef');
  }
  if (!HEX_64_RE.test(genesis32)) {
    throw new SettlementError('INVALID', 'GENESIS_MISMATCH', 'Vault manifest missing valid genesis32');
  }
  if (!HEX_64_RE.test(initialOwnersHash32)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Vault manifest missing valid initialOwnersHash32');
  }
  if (referenceScriptRef !== null && !OUTREF_RE.test(referenceScriptRef)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Vault manifest referenceScriptRef must be txHash#index');
  }
  return { seedRef, genesis32, initialOwnersHash32, referenceScriptRef };
}

function getOrCreateSettlementBundle(
  runtime: OwnerTxEngineRuntimeOptions,
  defaults: ReturnType<typeof resolveRuntimeDefaults>,
): ReturnType<typeof createLiveSettlementEngine> {
  const cacheKey = `${defaults.network}|${defaults.genesisHash}|${defaults.genesisDigest}|${runtime.referenceScriptUtxo?.ref ?? ''}|${runtime.guardRef ?? ''}`;
  const cached = bundleByScripts.get(defaults.scripts);
  if (cached && cached.cacheKey === cacheKey) {
    return cached.bundle;
  }
  const bundle = createLiveSettlementEngine({
    network: defaults.network,
    genesisHash: defaults.genesisHash,
    genesisDigest: defaults.genesisDigest,
    genesis: defaults.genesis,
    era: defaults.era,
    provider: defaults.provider,
    scripts: defaults.scripts,
    core: createLiveCoreCodec(),
    policy: createLivePolicyEvaluator(),
    evaluator: runtime.evaluator,
    referenceScriptUtxo: runtime.referenceScriptUtxo,
    clock: runtime.clock,
  });
  bundleByScripts.set(defaults.scripts, { cacheKey, bundle });
  return bundle;
}

async function ensureGuardConfigured(
  runtime: OwnerTxEngineRuntimeOptions,
  defaults: ReturnType<typeof resolveRuntimeDefaults>,
  actionName: string,
): Promise<void> {
  const guardRef = runtime.guardRef?.trim().toLowerCase() ?? '';
  if (!guardRef) {
    if (runtime.requireGuardRef && (actionName === 'Create' || actionName === 'Configure')) {
      throw new SettlementError(
        'POLICY',
        'SCRIPT_IDENTITY_MISMATCH',
        'WARPPACT_GUARD_REF must be configured for Create and Configure on live Preprod',
      );
    }
    return;
  }
  if (!OUTREF_RE.test(guardRef)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'WARPPACT_GUARD_REF must be txHash#index');
  }
  const resolved = await defaults.provider.resolveUtxos([guardRef]);
  if (resolved.length !== 1) {
    throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Guard reference script UTxO ${guardRef} was not found on chain`);
  }
  defaults.scripts.setGuardReferenceScriptUtxo(resolved[0]);
}

async function ensureVaultDescriptorRegistered(params: {
  readonly scope: Scope;
  readonly apiScope: Scope;
  readonly defaults: ReturnType<typeof resolveRuntimeDefaults>;
  readonly runtime: OwnerTxEngineRuntimeOptions;
  readonly explicitManifest?: VaultManifestFields;
  readonly explicitReferenceUtxo?: ProviderUtxo;
  readonly explicitReferenceRef?: string;
  readonly authorizationHeader?: string;
}): Promise<VaultScriptDescriptor> {
  const { scope, apiScope, defaults, runtime } = params;
  let existing: VaultScriptDescriptor | null = null;
  try {
    existing = await defaults.scripts.resolveVaultScript(scope);
  } catch (err) {
    if (!(err instanceof SettlementError) || err.code !== 'ABSENT') {
      throw err;
    }
  }

  let manifest: VaultManifestFields | null = null;
  if (params.explicitManifest !== undefined) {
    manifest = parseManifestFields(params.explicitManifest);
  } else if (!existing && runtime.resolveVaultManifest) {
    const resolved = await runtime.resolveVaultManifest({
      scope: apiScope,
      genesisHash: defaults.genesisHash,
      authorizationHeader: params.authorizationHeader,
    });
    if (resolved !== null) {
      manifest = parseManifestFields(resolved);
    }
  }

  if (manifest) {
    if (manifest.genesis32 !== defaults.genesisHash) {
      throw new SettlementError('SCOPE', 'GENESIS_MISMATCH', 'Vault manifest genesis32 differs from runtime genesis');
    }
    const applied = applyCoreBlueprintParams(
      {
        genesis32: manifest.genesis32,
        seed: manifest.seedRef,
        initialOwnersHash32: manifest.initialOwnersHash32,
      },
      {
        method: 'mesh-cst',
        verifyParity: false,
        network: defaults.network === 'preprod' ? 'preprod' : 'preview',
      },
    );
    if (applied.scriptHash !== scope.account) {
      throw new SettlementError(
        'SCOPE',
        'SCRIPT_IDENTITY_MISMATCH',
        `Derived scriptHash ${applied.scriptHash} from manifest differs from account ${scope.account}`,
      );
    }

    let referenceScriptUtxo = params.explicitReferenceUtxo ?? existing?.referenceScriptUtxo;
    const refToResolve = params.explicitReferenceRef ?? manifest.referenceScriptRef ?? null;
    if (!referenceScriptUtxo && refToResolve) {
      const utxos = await defaults.provider.resolveUtxos([refToResolve]);
      if (utxos.length !== 1) {
        throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Vault reference script UTxO ${refToResolve} not found on chain`);
      }
      if (utxos[0].referenceScriptHash !== applied.scriptHash) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          'Vault manifest referenceScriptRef does not hold the expected vault scriptHash',
        );
      }
      referenceScriptUtxo = utxos[0];
    }

    const descriptor = verifyVaultScriptDescriptor(
      {
        account: applied.scriptHash,
        scriptHash: applied.scriptHash,
        scriptAddress: applied.enterpriseAddress,
        scriptAddressHex: addressBech32ToHex(applied.enterpriseAddress),
        markerAssetNameHex: MARKER_ASSET_NAME_HEX,
        code: applied.compiledCode,
        version: 'V3',
        genesis32: manifest.genesis32,
        seedRef: manifest.seedRef,
        initialOwnersHash32: manifest.initialOwnersHash32,
        ...(referenceScriptUtxo ? { referenceScriptUtxo } : {}),
        settingsGuard: {
          scriptHash: applied.guard.scriptHash,
          code: applied.guard.compiledCode,
          version: 'V3',
        },
      },
      scope.account,
      defaults.genesisHash,
    );
    defaults.scripts.register(descriptor);
    return await defaults.scripts.resolveVaultScript(scope);
  }

  if (existing) {
    if (!existing.referenceScriptUtxo && params.explicitReferenceRef) {
      const utxos = await defaults.provider.resolveUtxos([params.explicitReferenceRef]);
      if (utxos.length === 1) {
        defaults.scripts.setReferenceScriptUtxo(scope.account, utxos[0]);
      }
    }
    return await defaults.scripts.resolveVaultScript(scope);
  }

  throw new SettlementError(
    'ABSENT',
    'VAULT_NOT_FOUND',
    `Vault ${scope.account} manifest (seedRef, genesis32, initialOwnersHash32, referenceScriptRef) not found in API or runtime registry`,
  );
}

function parseOwnersInput(raw: unknown): State['owners'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'owners must be an object { threshold, keys }');
  }
  const rec = raw as Record<string, unknown>;
  const keysRaw = Array.isArray(rec.keys) ? rec.keys : null;
  if (!keysRaw || keysRaw.length === 0) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'owners.keys must be a non-empty array');
  }
  const keys = keysRaw.map((k) => {
    const clean = typeof k === 'string' ? k.trim().toLowerCase() : '';
    if (!/^[a-f0-9]{56}$/.test(clean)) {
      throw new SettlementError('INVALID', 'INVALID_INTEGER', 'owners.keys entries must be 56-hex hashes');
    }
    return clean;
  });
  const threshold = String(rec.threshold ?? '');
  if (!/^[1-9][0-9]*$/.test(threshold) || BigInt(threshold) > BigInt(keys.length)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'owners.threshold must be in 1..keys.length');
  }
  return { threshold, keys };
}

export async function publishOwnerCoreScriptV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
): Promise<PublishOwnerCoreScriptResult> {
  assertNoSecretFields(rawInput);
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Owner publish-script payload must be a JSON object');
  }
  const input = rawInput as PublishOwnerCoreScriptInput;
  const rawScope = parseScope(input.scope);
  const defaults = resolveRuntimeDefaults(runtime, rawScope.network);
  normalizeOwnerScope(rawScope, defaults.genesisHash, defaults.genesisDigest);

  if (typeof input.changeAddress !== 'string' || input.changeAddress.trim().length === 0) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'changeAddress is required');
  }
  const feeUtxos = resolveFeeUtxos(input);
  const collateralUtxo =
    input.collateralUtxo !== undefined || typeof input.collateralUtxoHex === 'string'
      ? resolveCollateralUtxo(input)
      : null;
  assertCollateralNotInFeeInputs(feeUtxos, collateralUtxo);

  const seedUtxo = resolveSeedUtxoInput(input);
  if (!seedUtxo) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'seedUtxo or seedUtxoHex is required to derive scriptHash');
  }
  const deployFeeUtxos = feeUtxos.filter((u) => u.ref !== seedUtxo.ref);
  if (deployFeeUtxos.length === 0) {
    throw new SettlementError(
      'INVALID',
      'INSUFFICIENT_BALANCE',
      'At least one plain ADA UTxO separate from seedUtxo and collateralUtxo is required to publish the core script cleanly',
    );
  }

  let initialOwnersHash32: string;
  if (input.owners !== undefined) {
    initialOwnersHash32 = coreOwnersHash(parseOwnersInput(input.owners));
  } else if (typeof input.initialOwnersHash32 === 'string' && HEX_64_RE.test(input.initialOwnersHash32.trim().toLowerCase())) {
    initialOwnersHash32 = input.initialOwnersHash32.trim().toLowerCase();
  } else {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'owners or 64-hex initialOwnersHash32 is required');
  }

  const applied = applyCoreBlueprintParams(
    {
      genesis32: defaults.genesisHash,
      seed: seedUtxo.ref,
      initialOwnersHash32,
    },
    {
      method: 'mesh-cst',
      verifyParity: false,
      network: defaults.network === 'preprod' ? 'preprod' : 'preview',
    },
  );

  const protocolParams = await defaults.provider.getProtocolParameters();
  const { params: meshParams, costModels } = toMeshProtocolParams(protocolParams);
  const coreNetwork =
    defaults.network === 'preprod'
      ? ('preprod' as const)
      : customNetwork({
          name: 'devnet',
          networkId: 0,
          magic: Number(defaults.genesis.networkMagic),
          systemStart: Number(defaults.era.zeroTimeMs),
          slotLengthMs: Number(defaults.era.slotLengthMs),
          epochLength: defaults.genesis.epochLength,
          zeroSlot: Number(defaults.era.zeroSlot),
        });
  const coreUtxos = deployFeeUtxos.map((u) => ({
    txHash: u.txHash,
    outputIndex: u.outputIndex,
    address: u.address,
    value: {
      lovelace: BigInt(u.lovelace),
      ...Object.fromEntries(Object.entries(u.assets).map(([k, v]) => [k, BigInt(v)])),
    },
  }));

  const changeAddressBech32 = parseAddress(input.changeAddress.trim(), 0).bech32;
  const built = await buildDeployScriptTx({
    compiledCode: applied.compiledCode,
    holderAddress: changeAddressBech32,
    payer: {
      changeAddress: changeAddressBech32,
      utxos: coreUtxos,
    },
    config: {
      network: coreNetwork,
      params: meshParams,
      costModels,
      evaluate: false,
    },
  });

  const items = cst.readTransactionItems(built.tx);
  const bodyBytes = items.top.items[0];
  if (!bodyBytes) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Built publish-script transaction has no body');
  }
  const bodyHex = Buffer.from(bodyBytes).toString('hex');
  const bodyHash = Buffer.from(blake2b(bodyBytes, undefined, 32)).toString('hex');
  if (bodyHash !== built.txHash.toLowerCase()) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Built publish-script bodyHash mismatch');
  }

  const upperMs = BigInt(Date.now()) + 120_000n;
  const attachment = built.outputs[0]?.value?.lovelace ?? 0n;
  const feeStr = built.fee.toString();
  const digest = createHash('sha256')
    .update(JSON.stringify({ ref: seedUtxo.ref, txHash: bodyHash, fee: feeStr, attachment: attachment.toString(), scriptHash: applied.scriptHash }))
    .digest('hex');

  const preview = parsePreview({
    ref: seedUtxo.ref,
    version: '0',
    q: '1',
    fee: '0',
    reserve: '0',
    networkFee: feeStr,
    attachment: attachment.toString(),
    collateral: '0',
    upper: upperMs.toString(),
    digest,
  });

  const draft: Draft = { preview, bodyHex, bodyHash };
  recordPublishedDraft(bodyHash, built.tx);

  return {
    draft,
    unsignedTxHex: built.tx,
    txHash: bodyHash,
    fee: feeStr,
    scriptHash: applied.scriptHash,
    scriptAddress: applied.enterpriseAddress,
    genesis32: defaults.genesisHash,
    seedRef: seedUtxo.ref,
    initialOwnersHash32,
    referenceOutputIndex: 0,
    proposedReferenceScriptRef: `${bodyHash}#0`,
  };
}

export async function readOwnerVaultV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
  context?: { readonly authorizationHeader?: string },
): Promise<{
  readonly found: boolean;
  readonly read: Read | null;
  readonly descriptor?: Omit<VaultScriptDescriptor, 'code' | 'settingsGuard'>;
}> {
  assertNoSecretFields(rawInput);
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Owner vault read payload must be a JSON object');
  }
  const input = rawInput as ReadOwnerVaultInput;
  const rawScope = parseScope(input.scope);
  const defaults = resolveRuntimeDefaults(runtime, rawScope.network);
  const { normalizedScope } = normalizeOwnerScope(rawScope, defaults.genesisHash, defaults.genesisDigest);
  const descriptor = await ensureVaultDescriptorRegistered({
    scope: normalizedScope,
    apiScope: rawScope,
    defaults,
    runtime,
    explicitManifest: input.manifest,
    authorizationHeader: context?.authorizationHeader,
  });
  const bundle = getOrCreateSettlementBundle(runtime, defaults);
  try {
    const read = await bundle.engine.read(normalizedScope);
    const { code: _omitCode, settingsGuard: _omitGuard, ...safeDesc } = descriptor;
    return { found: true, read, descriptor: safeDesc };
  } catch (err) {
    if (err instanceof SettlementError && err.code === 'ABSENT') {
      const { code: _omitCode, settingsGuard: _omitGuard, ...safeDesc } = descriptor;
      return { found: false, read: null, descriptor: safeDesc };
    }
    throw err;
  }
}

export async function buildOwnerUnsignedTxV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
  context?: { readonly authorizationHeader?: string },
): Promise<BuiltSettlementResult> {
  assertNoSecretFields(rawInput);
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Owner tx build payload must be a JSON object');
  }
  const input = rawInput as BuildOwnerUnsignedTxInput;

  if (input.role !== 'owner' && input.role !== 'recovery') {
    throw new SettlementError('SCOPE', 'ROLE_BOUNDARY_VIOLATION', 'Owner tx builder only permits owner or recovery role');
  }
  const rawActionName =
    input.action && typeof input.action === 'object' && 'name' in input.action
      ? (input.action as { name?: unknown }).name
      : undefined;
  if (typeof rawActionName === 'string' && !OWNER_ACTION_SET.has(rawActionName)) {
    throw new SettlementError(
      'SCOPE',
      'ROLE_BOUNDARY_VIOLATION',
      `Action ${rawActionName} is not an owner or recovery action`,
    );
  }

  const validAction = parseAction(input.action);
  if (!OWNER_ACTION_SET.has(validAction.name)) {
    throw new SettlementError(
      'SCOPE',
      'ROLE_BOUNDARY_VIOLATION',
      `Action ${validAction.name} is not an owner or recovery action`,
    );
  }

  const rawScope = parseScope(input.scope);
  const validRead = input.read === null ? null : validateReadInput(input.read);
  const validInitialState = input.initialState !== undefined ? parseState(input.initialState) : undefined;

  const feeUtxos = resolveFeeUtxos(input);
  const collateralUtxo = resolveCollateralUtxo(input);
  assertCollateralNotInFeeInputs(feeUtxos, collateralUtxo);

  if (typeof input.changeAddress !== 'string' || input.changeAddress.trim().length === 0) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'changeAddress is required');
  }
  if (!Array.isArray(input.signerKeyHashes) || input.signerKeyHashes.length === 0) {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'At least one signerKeyHash is required');
  }

  const defaults = resolveRuntimeDefaults(runtime, rawScope.network);
  const { normalizedScope } = normalizeOwnerScope(rawScope, defaults.genesisHash, defaults.genesisDigest);

  await ensureGuardConfigured(runtime, defaults, validAction.name);

  let resolvedRefUtxo = input.referenceScriptUtxo;
  if (!resolvedRefUtxo && typeof input.referenceScriptRef === 'string' && OUTREF_RE.test(input.referenceScriptRef.trim().toLowerCase())) {
    const cleanRef = input.referenceScriptRef.trim().toLowerCase();
    const utxos = await defaults.provider.resolveUtxos([cleanRef]);
    if (utxos.length !== 1) {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Reference script UTxO ${cleanRef} was not found on chain`);
    }
    resolvedRefUtxo = utxos[0];
  }

  const seedUtxo = resolveSeedUtxoInput(input);
  if (validAction.name !== 'Create') {
    const desc = await ensureVaultDescriptorRegistered({
      scope: normalizedScope,
      apiScope: rawScope,
      defaults,
      runtime,
      explicitManifest: input.manifest,
      explicitReferenceUtxo: resolvedRefUtxo,
      explicitReferenceRef: input.referenceScriptRef,
      authorizationHeader: context?.authorizationHeader,
    });
    if (!resolvedRefUtxo && desc.referenceScriptUtxo) {
      resolvedRefUtxo = desc.referenceScriptUtxo;
    }
  } else if (resolvedRefUtxo && resolvedRefUtxo.referenceScriptHash !== normalizedScope.account) {
    throw new SettlementError(
      'POLICY',
      'SCRIPT_IDENTITY_MISMATCH',
      'Create referenceScriptUtxo hash does not match target account',
    );
  }

  const bundle = getOrCreateSettlementBundle(runtime, defaults);

  const changeAddressBech32 = parseAddress(input.changeAddress.trim(), 0).bech32;
  const built = await bundle.engine.buildAction({
    scope: normalizedScope,
    read: validRead,
    action: validAction,
    reserveIncrease: parseBigIntField(input.reserveIncrease, 'reserveIncrease'),
    feeUtxos,
    collateralUtxo,
    changeAddress: changeAddressBech32,
    signerKeyHashes: input.signerKeyHashes,
    role: input.role,
    seedUtxo,
    initialState: validInitialState,
    allocateDatumInlineHex: input.allocateDatumInlineHex,
    referenceScriptUtxo: resolvedRefUtxo,
    nowMs: parseBigIntField(input.nowMs, 'nowMs'),
    maxNetworkFee: parseBigIntField(input.maxNetworkFee, 'maxNetworkFee'),
    maxCollateral: parseBigIntField(input.maxCollateral, 'maxCollateral'),
    maxAttachment: parseBigIntField(input.maxAttachment, 'maxAttachment'),
  });

  if (validAction.name === 'Create' && resolvedRefUtxo) {
    try {
      defaults.scripts.setReferenceScriptUtxo(normalizedScope.account, resolvedRefUtxo);
    } catch {
      // Registry already updated inside resolveCreateScript if successful.
    }
  }

  return built;
}

export async function assembleOwnerSignedTxV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
): Promise<{ readonly signedTxCborHex: string; readonly txHash: string }> {
  assertNoSecretFields(rawInput);
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Owner tx assemble payload must be a JSON object');
  }
  const input = rawInput as AssembleOwnerSignedTxInput;
  const draft = validateDraftInput(input.draft);
  const witness = validateWitnessInput(input.witness);
  const network = input.network ?? runtime.network;

  if (witness.bodyHash !== draft.bodyHash) {
    throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Witness bodyHash does not match draft');
  }

  const pubUnsignedHex = publishedUnsignedByBodyHash.get(draft.bodyHash);
  if (pubUnsignedHex !== undefined) {
    let signedTxCborHex: string;
    try {
      signedTxCborHex = await addWitnesses(pubUnsignedHex, witness.witnessSetHex);
    } catch {
      throw new SettlementError('AUTH', 'SIGN_VERIFICATION_FAILED', 'Publish-script witness assembly failed');
    }
    return {
      signedTxCborHex,
      txHash: draft.bodyHash,
    };
  }

  const runtimeWithNetwork: OwnerTxEngineRuntimeOptions = {
    ...runtime,
    network,
  };
  const defaults = resolveRuntimeDefaults(runtimeWithNetwork);
  const bundle = getOrCreateSettlementBundle(runtimeWithNetwork, defaults);

  const signedTxCborHex = await bundle.engine.assembleSignedTransaction(draft, witness);
  return {
    signedTxCborHex,
    txHash: draft.bodyHash,
  };
}
