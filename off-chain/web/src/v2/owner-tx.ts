/// <reference types="node" />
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
  type BuiltSettlementResult,
  type LiveVaultScriptRegistry,
  type SettlementEngineConfig,
} from '../../../engine/src/v2/settlement/index.ts';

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

export type BuildOwnerUnsignedTxInput = {
  readonly scope: Scope;
  readonly read: Read | null;
  readonly action: Action;
  readonly reserveIncrease?: string;
  readonly feeUtxos: readonly ProviderUtxo[];
  readonly collateralUtxo: ProviderUtxo;
  readonly changeAddress: string;
  readonly signerKeyHashes: readonly string[];
  readonly role: 'owner' | 'recovery';
  readonly seedUtxo?: ProviderUtxo;
  readonly initialState?: State;
  readonly allocateDatumInlineHex?: string;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly nowMs?: string;
  readonly maxNetworkFee?: string;
  readonly maxCollateral?: string;
  readonly maxAttachment?: string;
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

export async function buildOwnerUnsignedTxV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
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

  const validScope = parseScope(input.scope);
  const validRead = input.read === null ? null : validateReadInput(input.read);
  const validInitialState = input.initialState !== undefined ? parseState(input.initialState) : undefined;

  if (!Array.isArray(input.feeUtxos) || input.feeUtxos.length === 0) {
    throw new SettlementError('INVALID', 'INSUFFICIENT_BALANCE', 'At least one feeUtxo is required');
  }
  if (!input.collateralUtxo || typeof input.collateralUtxo !== 'object') {
    throw new SettlementError('INVALID', 'COLLATERAL_SEPARATION_FAILED', 'collateralUtxo is required');
  }
  if (typeof input.changeAddress !== 'string' || input.changeAddress.trim().length === 0) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'changeAddress is required');
  }
  if (!Array.isArray(input.signerKeyHashes) || input.signerKeyHashes.length === 0) {
    throw new SettlementError('INVALID', 'SIGN_VERIFICATION_FAILED', 'At least one signerKeyHash is required');
  }

  const genesisHash =
    runtime.genesisHash ??
    (runtime.network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32));
  const genesis = runtime.genesis ?? PREPROD_GENESIS_PARAMS;
  const genesisDigest =
    runtime.genesisDigest ??
    (runtime.network === 'preprod' ? PREPROD_GENESIS_DIGEST : validScope.network);
  const era = runtime.era ?? PREPROD_ERA_PROFILE;
  const provider = runtime.provider ?? createFallbackProvider(runtime.network, genesisHash);
  const scripts = runtime.scripts ?? createLiveVaultScriptRegistry();

  const bundle = createLiveSettlementEngine({
    network: runtime.network,
    genesisHash,
    genesisDigest,
    genesis,
    era,
    provider,
    scripts,
    core: createLiveCoreCodec(),
    policy: createLivePolicyEvaluator(),
    evaluator: runtime.evaluator,
    referenceScriptUtxo: runtime.referenceScriptUtxo,
    clock: runtime.clock,
  });

  return bundle.engine.buildAction({
    scope: validScope,
    read: validRead,
    action: validAction,
    reserveIncrease: parseBigIntField(input.reserveIncrease, 'reserveIncrease'),
    feeUtxos: input.feeUtxos,
    collateralUtxo: input.collateralUtxo,
    changeAddress: input.changeAddress,
    signerKeyHashes: input.signerKeyHashes,
    role: input.role,
    seedUtxo: input.seedUtxo,
    initialState: validInitialState,
    allocateDatumInlineHex: input.allocateDatumInlineHex,
    referenceScriptUtxo: input.referenceScriptUtxo,
    nowMs: parseBigIntField(input.nowMs, 'nowMs'),
    maxNetworkFee: parseBigIntField(input.maxNetworkFee, 'maxNetworkFee'),
    maxCollateral: parseBigIntField(input.maxCollateral, 'maxCollateral'),
    maxAttachment: parseBigIntField(input.maxAttachment, 'maxAttachment'),
  });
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
  const genesisHash =
    runtime.genesisHash ??
    (network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32));

  const bundle = createLiveSettlementEngine({
    network,
    genesisHash,
    genesisDigest: runtime.genesisDigest ?? (network === 'preprod' ? PREPROD_GENESIS_DIGEST : '11'.repeat(32)),
    genesis: runtime.genesis ?? PREPROD_GENESIS_PARAMS,
    era: runtime.era ?? PREPROD_ERA_PROFILE,
    provider: runtime.provider ?? createFallbackProvider(network, genesisHash),
    scripts: runtime.scripts ?? createLiveVaultScriptRegistry(),
    core: createLiveCoreCodec(),
    policy: createLivePolicyEvaluator(),
    evaluator: runtime.evaluator,
    clock: runtime.clock,
  });

  const signedTxCborHex = await bundle.engine.assembleSignedTransaction(draft, witness);
  return {
    signedTxCborHex,
    txHash: draft.bodyHash,
  };
}
