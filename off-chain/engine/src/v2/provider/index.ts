import { blake2b } from 'blakejs';

export type ProviderNetwork = 'preprod' | 'devnet';
export type ProviderKind = 'blockfrost' | 'koios' | 'ogmios-kupo';
export type ProviderRole = 'primary' | 'observer';
export type ProviderConfidence = 'confirmed' | 'pending' | 'stale';
export type ProviderFailureCode =
  | 'INVALID'
  | 'AUTH'
  | 'SCOPE'
  | 'ABSENT'
  | 'CONFLICT'
  | 'POLICY'
  | 'STALE'
  | 'UNKNOWN';

export type ProviderReasonCode =
  | 'INVALID_CONFIG'
  | 'INVALID_INPUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_SUNSET'
  | 'NETWORK_MISMATCH'
  | 'GENESIS_MISMATCH'
  | 'CHECKPOINT_MISMATCH'
  | 'TIP_STALE'
  | 'TIP_MISMATCH'
  | 'TIP_DIVERGENCE'
  | 'UTXO_MISMATCH'
  | 'INDEXER_LAGGING'
  | 'SIGNER_BUSY'
  | 'SIGNER_UNAVAILABLE'
  | 'MALFORMED_RESPONSE'
  | 'RESPONSE_TOO_LARGE';

export type ProviderPoint = {
  readonly slot: string;
  readonly block: string;
};

export type ProviderFailure = {
  readonly code: ProviderFailureCode;
  readonly op: string | null;
  readonly retryable: boolean;
};

export type ProviderDiagnostic = {
  readonly provider: string;
  readonly stage: 'identity' | 'tip' | 'utxo' | 'params' | 'observe' | 'evaluate' | 'submit' | 'readiness';
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly status?: number;
  readonly kind: 'http' | 'network' | 'timeout' | 'malformed' | 'size' | 'mismatch' | 'stale' | 'sunset';
  readonly reason?: string;
  readonly attempts: number;
};

export type GenesisParameters = {
  readonly networkMagic: number;
  readonly systemStartMs: string;
  readonly epochLength: number;
  readonly slotLengthMs: string;
};

export type EraParameters = {
  readonly zeroTimeMs: string;
  readonly zeroSlot: string;
  readonly slotLengthMs: string;
  readonly ttlSlots: string;
};

export type CheckpointAnchor = {
  readonly height: string;
  readonly slot?: string;
  readonly hash: string;
};

export type MigrationStatus = {
  readonly legacy: boolean;
  readonly migrated: boolean;
  readonly sunsetAtMs: string | null;
  readonly expired: boolean;
  readonly warning: string | null;
};

export type IdentitySnapshot = {
  readonly provider: string;
  readonly kind: ProviderKind;
  readonly network: ProviderNetwork;
  readonly genesisHash: string;
  readonly genesis: GenesisParameters;
  readonly checkpoint: CheckpointAnchor | null;
  readonly verifiedAtMs: string;
};

export type TipObservation = {
  readonly provider: string;
  readonly kind: ProviderKind;
  readonly network: ProviderNetwork;
  readonly genesisHash: string;
  readonly point: ProviderPoint;
  readonly height: string;
  readonly epoch: number;
  readonly blockTimeMs: string;
  readonly slotTimeMs: string;
  readonly observedAtMs: string;
};

export type ProviderUtxo = {
  readonly ref: string;
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly lovelace: string;
  readonly assets: Readonly<Record<string, string>>;
  readonly inlineDatumHex: string | null;
  readonly datumHash: string | null;
  readonly referenceScriptHash: string | null;
  readonly block: string | null;
  readonly slot: string | null;
};

export type ProviderProtocolParameters = {
  readonly epoch: number;
  readonly minFeeA: number;
  readonly minFeeB: number;
  readonly maxTxSize: number;
  readonly maxValSize: string;
  readonly coinsPerUtxoSize: string;
  readonly collateralPercent: number;
  readonly maxCollateralInputs: number;
  readonly priceMem: number;
  readonly priceStep: number;
  readonly maxTxExMem: string;
  readonly maxTxExSteps: string;
  readonly costModels: Readonly<Record<string, readonly number[]>>;
};

export type ExUnitEvaluation = {
  readonly tag: 'SPEND' | 'MINT' | 'CERT' | 'REWARD';
  readonly index: number;
  readonly mem: number;
  readonly steps: number;
};

export type NormalizedOutput = {
  readonly index: number;
  readonly address: string;
  readonly lovelace: string;
  readonly assets: Readonly<Record<string, string>>;
  readonly inlineDatumHex: string | null;
  readonly datumHash: string | null;
  readonly collateral: boolean;
};

export type TxObservation = {
  readonly kind: 'included' | 'inMempool' | 'unseen' | 'conflicting' | 'expiredUnspent' | 'unknown';
  readonly txId: string;
  readonly point: ProviderPoint;
  readonly depth: string;
  readonly txBlock: string | null;
  readonly txSlot: string | null;
  readonly validContract: boolean | null;
  readonly outputs: readonly NormalizedOutput[];
};

export type SubmitOutcome = 'NOT_SUBMITTED' | 'REJECTED' | 'ACKNOWLEDGED' | 'AMBIGUOUS';

export type SubmitResult = {
  readonly outcome: SubmitOutcome;
  readonly txId?: string;
  readonly diagnostic?: ProviderDiagnostic;
};

export type ProviderHealth = {
  readonly ready: boolean;
  readonly provider: string;
  readonly genesisHash: string;
  readonly tip: TipObservation | null;
  readonly ageMs: string | null;
  readonly reasonCode: ProviderReasonCode | null;
  readonly migration: MigrationStatus;
};

export type ProviderCapabilities = {
  readonly submit: boolean;
  readonly evaluate: boolean;
  readonly utxos: boolean;
  readonly txObservation: boolean;
};

export interface ProviderAdapter {
  readonly name: string;
  readonly kind: ProviderKind;
  readonly role: ProviderRole;
  readonly network: ProviderNetwork;
  readonly genesisHash: string;
  readonly endpointKey: string;
  readonly capabilities: ProviderCapabilities;
  migrationStatus(nowMs?: bigint): MigrationStatus;
  verifyIdentity(nowMs?: bigint): Promise<IdentitySnapshot>;
  getTip(nowMs?: bigint): Promise<TipObservation>;
  getUtxosAtAddress(address: string, asset?: string): Promise<readonly ProviderUtxo[]>;
  resolveUtxos(refs: readonly string[]): Promise<readonly ProviderUtxo[]>;
  getProtocolParameters(): Promise<ProviderProtocolParameters>;
  observeTx(txId: string, stateRef?: string, validToSlot?: string | null): Promise<TxObservation>;
  health(nowMs?: bigint): Promise<ProviderHealth>;
  evaluateTx?(txCborHex: string): Promise<readonly ExUnitEvaluation[]>;
  submitTx?(signedCborHex: string, expectedTxId?: string): Promise<SubmitResult>;
}

export const PREPROD_GENESIS_HASH =
  '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86';
export const PREPROD_BYRON_GENESIS_HASH =
  'd4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937';
export const LEGACY_BLOCKFROST_PREPROD_URL = 'https://cardano-preprod.blockfrost.io/api/v0';
export const DEMETER_BLOCKFROST_PREPROD_URL = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
export const DEFAULT_KOIOS_PREPROD_URL = 'https://preprod.koios.rest/api/v1';
export const BLOCKFROST_PREPROD_SUNSET_ISO = '2026-12-30T00:00:00.000Z';
export const BLOCKFROST_PREPROD_SUNSET_AT_MS = '1798588800000';

export const PREPROD_GENESIS_PARAMS: GenesisParameters = Object.freeze({
  networkMagic: 1,
  systemStartMs: '1654041600000',
  epochLength: 432000,
  slotLengthMs: '1000',
});

export const PREPROD_ERA_PROFILE: EraParameters = Object.freeze({
  zeroTimeMs: '1655769600000',
  zeroSlot: '86400',
  slotLengthMs: '1000',
  ttlSlots: '120',
});

export const PREPROD_CHECKPOINT: CheckpointAnchor = Object.freeze({
  height: '5215715',
  slot: '134598619',
  hash: 'a31c9616f0eb18b62f738b160c0bff1036f2713a7ca5ab00108773d995bcf5d4',
});

export const DEFAULT_MAX_STALE_MS = 120_000;
export const DEFAULT_READINESS_TIMEOUT_MS = 12_000;
export const DEFAULT_READINESS_CACHE_MAX_AGE_MS = 60_000;
export const DEFAULT_MAX_FUTURE_SKEW_MS = 30_000;
export const DEFAULT_MIN_CONFIRMATIONS = 3n;
export const DEFAULT_MAX_TIP_SLOT_SKEW = 2n;

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_INT64 = 9223372036854775807n;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const HEX_56_RE = /^[0-9a-f]{56}$/;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})*$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$/;
const INTEGER_STR_RE = /^(0|[1-9][0-9]{0,18})$/;
const ASSET_UNIT_HEX_RE = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/;
const ASSET_FILTER_DOT_RE = /^[0-9a-f]{56}\.(?:[0-9a-f]{2}){0,32}$/;
const ADDRESS_STR_RE = /^(?:addr(?:_test)?1[02-9ac-hj-np-z]{16,}|(?:[0-9a-f]{2}){29,128})$/;
const BLOCK_LOOKUP_PATH_RE = /^\/blocks\/(?:[0-9]+|[0-9a-f]{64})$/;
const DEFAULT_RETRY_BACKOFF_MS = [400, 1200, 2800] as const;

export class ProviderV2Error extends Error {
  readonly code: ProviderFailureCode;
  readonly reasonCode: ProviderReasonCode;
  readonly retryable: boolean;
  readonly diagnostic?: ProviderDiagnostic;

  constructor(
    code: ProviderFailureCode,
    reasonCode: ProviderReasonCode,
    message: string,
    retryable = code === 'STALE',
    diagnostic?: ProviderDiagnostic
  ) {
    super(message);
    this.name = 'ProviderV2Error';
    this.code = code;
    this.reasonCode = reasonCode;
    this.retryable = retryable;
    this.diagnostic = diagnostic;
  }

  toFailure(op: string | null = null): ProviderFailure {
    return {
      code: this.code,
      op,
      retryable: this.retryable,
    };
  }
}

export function scrubProviderSecret(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text.replace(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join('[redacted]');
    }
  }
  out = out
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/(?:preprod|mainnet|preview|testnet)[A-Za-z0-9_-]{16,}/g, '[redacted]')
    .replace(/[0-9a-fA-F]{65,}/g, '[hex]');
  return out.slice(0, 500);
}

function isLoopbackHost(hostname: string, network: ProviderNetwork): boolean {
  if (hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1') {
    return true;
  }
  return network === 'devnet' && hostname === 'localhost';
}

export function validateEndpointUrl(rawUrl: string, network: ProviderNetwork): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Invalid provider endpoint URL');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ProviderV2Error(
      'INVALID',
      'INVALID_CONFIG',
      'Provider endpoint URL must not contain credentials, query, or hash'
    );
  }
  const loopback = isLoopbackHost(parsed.hostname, network);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new ProviderV2Error(
      'INVALID',
      'INVALID_CONFIG',
      'Provider endpoint must use https (or loopback http for local node/devnet)'
    );
  }
  if (!/^(?:\/[a-zA-Z0-9._-]+)*\/?$/.test(parsed.pathname)) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Invalid provider endpoint path');
  }
  return parsed.href.replace(/\/$/, '');
}

function parseInt64String(value: unknown, field: string): string {
  let str: string;
  if (typeof value === 'bigint') {
    str = value.toString();
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid integer for ${field}`, true);
    }
    str = String(value);
  } else if (typeof value === 'string') {
    str = value;
  } else {
    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Expected integer string for ${field}`, true);
  }
  if (!INTEGER_STR_RE.test(str) || BigInt(str) > MAX_INT64) {
    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Out-of-range integer for ${field}`, true);
  }
  return str;
}

function parseSafeWholeNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid whole number for ${field}`, true);
    }
    return value;
  }
  if (typeof value === 'string' && INTEGER_STR_RE.test(value)) {
    const num = Number(value);
    if (Number.isSafeInteger(num) && num >= 0) {
      return num;
    }
  }
  throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid whole number for ${field}`, true);
}

function parseNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) {
      return num;
    }
  }
  throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid numeric field ${field}`, true);
}

function parseHex64(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_64_RE.test(value)) {
    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid 32-byte hex for ${field}`, true);
  }
  return value;
}

function parseInlineHex(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 65536 ||
    !EVEN_HEX_RE.test(value)
  ) {
    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid inline datum hex for ${field}`, true);
  }
  return value;
}

function parseRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Expected object for ${field}`, true);
  }
  return value as Record<string, unknown>;
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function computeGenesisDigest(genesis: GenesisParameters): string {
  const canonical = JSON.stringify({
    epochLength: genesis.epochLength,
    networkMagic: genesis.networkMagic,
    slotLengthMs: genesis.slotLengthMs,
    systemStartMs: genesis.systemStartMs,
  });
  return bytesToHex(blake2b(new TextEncoder().encode(canonical), undefined, 32));
}

export const PREPROD_GENESIS_DIGEST = computeGenesisDigest(PREPROD_GENESIS_PARAMS);

export function hashDatumCborHex(cborHex: string): string {
  const normalized = parseInlineHex(cborHex, 'datumCborHex');
  if (!normalized) {
    throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Empty datum CBOR hex');
  }
  return bytesToHex(blake2b(hexToBytes(normalized), undefined, 32));
}

function validateAddress(address: unknown, field = 'address'): string {
  if (typeof address !== 'string' || !ADDRESS_STR_RE.test(address)) {
    throw new ProviderV2Error('INVALID', 'INVALID_INPUT', `Invalid Cardano ${field}`);
  }
  return address;
}

function normalizeAssetFilter(asset: string | undefined): { compact: string; dotted: string } | null {
  if (asset === undefined) {
    return null;
  }
  if (ASSET_FILTER_DOT_RE.test(asset)) {
    return {
      compact: asset.replace('.', ''),
      dotted: asset,
    };
  }
  if (ASSET_UNIT_HEX_RE.test(asset)) {
    return {
      compact: asset,
      dotted: `${asset.slice(0, 56)}.${asset.slice(56)}`,
    };
  }
  throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid native asset filter');
}

function sortAssets(raw: Record<string, string>): Readonly<Record<string, string>> {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(raw).sort()) {
    sorted[key] = raw[key];
  }
  return sorted;
}

function sortUtxos(utxos: ProviderUtxo[]): readonly ProviderUtxo[] {
  return [...utxos].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

export function slotToTimeMs(slot: string, era: EraParameters): string {
  const s = BigInt(parseInt64String(slot, 'slot'));
  const zeroSlot = BigInt(parseInt64String(era.zeroSlot, 'zeroSlot'));
  const zeroTimeMs = BigInt(parseInt64String(era.zeroTimeMs, 'zeroTimeMs'));
  const slotLengthMs = BigInt(parseInt64String(era.slotLengthMs, 'slotLengthMs'));
  if (s < zeroSlot) {
    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Slot precedes configured era zeroSlot', true);
  }
  return (zeroTimeMs + (s - zeroSlot) * slotLengthMs).toString();
}

function parseTimestampMs(raw: unknown, field: string): string {
  if (typeof raw === 'number' || typeof raw === 'bigint') {
    const num = BigInt(parseInt64String(raw, field));
    return (num * 1000n).toString();
  }
  if (typeof raw === 'string') {
    if (INTEGER_STR_RE.test(raw)) {
      return (BigInt(raw) * 1000n).toString();
    }
    const normalizedIso = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
      ? `${raw.replace(' ', 'T')}Z`
      : raw;
    const parsed = Date.parse(normalizedIso);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return String(Math.trunc(parsed));
    }
  }
  throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid timestamp for ${field}`, true);
}

function parseFreshnessBounds(
  maxStaleMs?: number,
  maxFutureSkewMs?: number
): { readonly maxStaleMs: bigint; readonly maxFutureSkewMs: bigint } {
  const stale = maxStaleMs ?? DEFAULT_MAX_STALE_MS;
  const skew = maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS;
  if (!Number.isSafeInteger(stale) || stale <= 0) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'maxStaleMs must be a positive integer');
  }
  if (!Number.isSafeInteger(skew) || skew < 0) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'maxFutureSkewMs must be a non-negative integer');
  }
  return { maxStaleMs: BigInt(stale), maxFutureSkewMs: BigInt(skew) };
}

type BaseProfileConfig = {
  readonly network: ProviderNetwork;
  readonly genesisHash: string;
  readonly genesis: GenesisParameters;
  readonly era: EraParameters;
  readonly checkpoint?: CheckpointAnchor;
};

function validateProfileConfig(config: BaseProfileConfig): {
  network: ProviderNetwork;
  genesisHash: string;
  genesis: GenesisParameters;
  era: EraParameters;
  checkpoint: CheckpointAnchor | null;
} {
  if (config.network !== 'preprod' && config.network !== 'devnet') {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Network must be preprod or devnet');
  }
  if (!HEX_64_RE.test(config.genesisHash)) {
    throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', 'Invalid 32-byte genesisHash');
  }
  const startMs = BigInt(parseInt64String(config.genesis.systemStartMs, 'systemStartMs'));
  const slotLen = BigInt(parseInt64String(config.genesis.slotLengthMs, 'slotLengthMs'));
  const zeroTime = BigInt(parseInt64String(config.era.zeroTimeMs, 'zeroTimeMs'));
  const zeroSlot = BigInt(parseInt64String(config.era.zeroSlot, 'zeroSlot'));
  const eraSlotLen = BigInt(parseInt64String(config.era.slotLengthMs, 'era.slotLengthMs'));
  const ttl = BigInt(parseInt64String(config.era.ttlSlots, 'ttlSlots'));

  if (
    !Number.isSafeInteger(config.genesis.networkMagic) ||
    config.genesis.networkMagic < 0 ||
    !Number.isSafeInteger(config.genesis.epochLength) ||
    config.genesis.epochLength <= 0 ||
    slotLen <= 0n ||
    slotLen > 120_000n ||
    eraSlotLen !== slotLen ||
    ttl <= 0n ||
    ttl * slotLen > 120_000n
  ) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Invalid genesis or era timing profile');
  }

  if (config.network === 'preprod') {
    if (config.genesisHash !== PREPROD_GENESIS_HASH) {
      throw new ProviderV2Error(
        'SCOPE',
        'GENESIS_MISMATCH',
        'Preprod provider profile genesisHash does not match canonical Preprod Shelley genesis'
      );
    }
    if (
      config.genesis.networkMagic !== PREPROD_GENESIS_PARAMS.networkMagic ||
      startMs.toString() !== PREPROD_GENESIS_PARAMS.systemStartMs ||
      config.genesis.epochLength !== PREPROD_GENESIS_PARAMS.epochLength ||
      zeroTime.toString() !== PREPROD_ERA_PROFILE.zeroTimeMs ||
      zeroSlot.toString() !== PREPROD_ERA_PROFILE.zeroSlot
    ) {
      throw new ProviderV2Error(
        'SCOPE',
        'NETWORK_MISMATCH',
        'Preprod provider genesis/era parameters do not match canonical Preprod network'
      );
    }
  }

  let checkpoint: CheckpointAnchor | null = null;
  if (config.checkpoint) {
    if (!HEX_64_RE.test(config.checkpoint.hash)) {
      throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Invalid checkpoint hash');
    }
    const height = parseInt64String(config.checkpoint.height, 'checkpoint.height');
    const slot =
      config.checkpoint.slot !== undefined
        ? parseInt64String(config.checkpoint.slot, 'checkpoint.slot')
        : undefined;
    checkpoint = {
      height,
      ...(slot !== undefined ? { slot } : {}),
      hash: config.checkpoint.hash,
    };
  }

  return {
    network: config.network,
    genesisHash: config.genesisHash,
    genesis: {
      networkMagic: config.genesis.networkMagic,
      systemStartMs: startMs.toString(),
      epochLength: config.genesis.epochLength,
      slotLengthMs: slotLen.toString(),
    },
    era: {
      zeroTimeMs: zeroTime.toString(),
      zeroSlot: zeroSlot.toString(),
      slotLengthMs: eraSlotLen.toString(),
      ttlSlots: ttl.toString(),
    },
    checkpoint,
  };
}

export type MigrationPolicyInput = {
  readonly kind: ProviderKind;
  readonly network: ProviderNetwork;
  readonly baseUrl: string;
  readonly allowLegacyEndpoint?: boolean;
  readonly sunsetAtMs?: string | null;
};

export function evaluateProviderMigration(
  input: MigrationPolicyInput,
  nowMs: bigint = BigInt(Date.now())
): MigrationStatus {
  const normalizedUrl = input.baseUrl.replace(/\/$/, '');
  const isLegacy =
    input.kind === 'blockfrost' &&
    input.network === 'preprod' &&
    normalizedUrl === LEGACY_BLOCKFROST_PREPROD_URL;
  if (!isLegacy) {
    return {
      legacy: false,
      migrated: true,
      sunsetAtMs: null,
      expired: false,
      warning: null,
    };
  }
  const sunsetAtMs =
    input.sunsetAtMs === undefined
      ? BLOCKFROST_PREPROD_SUNSET_AT_MS
      : input.sunsetAtMs !== null
        ? parseInt64String(input.sunsetAtMs, 'sunsetAtMs')
        : null;
  const expired =
    input.allowLegacyEndpoint === false ||
    (sunsetAtMs !== null && nowMs >= BigInt(sunsetAtMs));
  return {
    legacy: true,
    migrated: false,
    sunsetAtMs,
    expired,
    warning:
      'Legacy Blockfrost Preprod endpoint is scheduled for sunset; migrate to supported self-hosted, Demeter, Koios, or local Ogmios+Kupo provider',
  };
}

function assertNotSunset(migration: MigrationStatus, provider: string): void {
  if (migration.expired) {
    throw new ProviderV2Error(
      'STALE',
      'PROVIDER_SUNSET',
      `Provider ${provider} uses a sunset or disallowed legacy Blockfrost Preprod endpoint`,
      false,
      {
        provider,
        stage: 'identity',
        method: 'GET',
        path: '/genesis',
        kind: 'sunset',
        reason: migration.warning ?? 'Legacy endpoint past sunset',
        attempts: 0,
      }
    );
  }
}

type HttpReply =
  | { readonly status: number; readonly text: string }
  | { readonly failure: 'timeout' | 'network' | 'size' };

type HttpTransportConfig = {
  readonly provider: string;
  readonly baseUrl: string;
  readonly fetcher: typeof globalThis.fetch;
  readonly headers?: Readonly<Record<string, string>>;
  readonly secrets?: readonly (string | undefined)[];
  readonly timeoutMs: number;
  readonly retryAttempts: number;
  readonly retryBackoffMs: readonly number[];
  readonly sleep: (ms: number) => Promise<void>;
  readonly stripYaciDatumJson?: boolean;
};

function createHttpTransport(cfg: HttpTransportConfig) {
  async function attempt(
    path: string,
    opts: {
      method?: 'GET' | 'POST';
      body?: string | Uint8Array;
      contentType?: string;
      stage: ProviderDiagnostic['stage'];
    }
  ): Promise<HttpReply> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        ...(cfg.headers ?? {}),
        ...(opts.contentType ? { 'content-type': opts.contentType } : {}),
      };
      const init: RequestInit = {
        method: opts.method ?? 'GET',
        redirect: 'error',
        credentials: 'omit',
        signal: controller.signal,
        headers,
      };
      if (opts.body !== undefined) {
        init.body = opts.body as BodyInit;
      }
      const response = await cfg.fetcher(`${cfg.baseUrl}${path}`, init);
      if (!response.body) {
        return { status: response.status, text: '' };
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) {
            break;
          }
          totalBytes += next.value.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            await reader.cancel();
            return { failure: 'size' };
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      return {
        status: response.status,
        text: new TextDecoder('utf-8', { fatal: false }).decode(merged),
      };
    } catch {
      return { failure: controller.signal.aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  function extractReason(text: string): string | undefined {
    if (!text) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const candidate =
        typeof parsed?.message === 'string'
          ? parsed.message
          : typeof parsed?.error === 'string'
            ? parsed.error
            : text;
      return scrubProviderSecret(candidate, cfg.secrets);
    } catch {
      return scrubProviderSecret(text, cfg.secrets);
    }
  }

  function diagnosticOf(
    path: string,
    stage: ProviderDiagnostic['stage'],
    method: 'GET' | 'POST',
    reply: HttpReply,
    attempts: number
  ): ProviderDiagnostic {
    const cleanPath = path.split('?')[0];
    if ('failure' in reply) {
      return {
        provider: cfg.provider,
        stage,
        method,
        path: cleanPath,
        kind: reply.failure,
        attempts,
      };
    }
    const reason = extractReason(reply.text);
    return {
      provider: cfg.provider,
      stage,
      method,
      path: cleanPath,
      status: reply.status,
      kind: reply.status >= 200 && reply.status < 300 ? 'malformed' : 'http',
      ...(reason !== undefined ? { reason } : {}),
      attempts,
    };
  }

  function parseJsonSafe(rawText: string): unknown {
    const source =
      cfg.stripYaciDatumJson && rawText.includes('"inline_datum_json"')
        ? JSON.stringify(
            JSON.parse(rawText, (key, value) => (key === 'inline_datum_json' ? undefined : value))
          )
        : rawText;
    return JSON.parse(source);
  }

  async function requestJson(
    path: string,
    opts: {
      method?: 'GET' | 'POST';
      body?: string | Uint8Array;
      contentType?: string;
      optional?: boolean;
      retryGet?: boolean;
      stage: ProviderDiagnostic['stage'];
    }
  ): Promise<unknown | null> {
    const method = opts.method ?? 'GET';
    const maxAttempts = method === 'GET' && opts.retryGet !== false ? Math.max(1, cfg.retryAttempts) : 1;
    let tries = 0;
    let reply: HttpReply;
    for (;;) {
      tries++;
      reply = await attempt(path, opts);
      if (!('failure' in reply) && reply.status === 404 && opts.optional) {
        return null;
      }
      if (!('failure' in reply) && reply.status >= 200 && reply.status < 300 && reply.text.length > 0) {
        break;
      }
      const status = 'failure' in reply ? 0 : reply.status;
      const retryable =
        method === 'GET' &&
        opts.retryGet !== false &&
        ('failure' in reply ||
          status === 429 ||
          status >= 500 ||
          (status === 404 && BLOCK_LOOKUP_PATH_RE.test(path)));
      if (!retryable || tries >= maxAttempts) {
        const diag = diagnosticOf(path, opts.stage, method, reply, tries);
        const reasonCode: ProviderReasonCode =
          diag.kind === 'timeout'
            ? 'PROVIDER_TIMEOUT'
            : diag.kind === 'size'
              ? 'RESPONSE_TOO_LARGE'
              : 'PROVIDER_UNAVAILABLE';
        throw new ProviderV2Error(
          'UNKNOWN',
          reasonCode,
          `Provider ${cfg.provider} request failed at ${diag.path}`,
          true,
          diag
        );
      }
      await cfg.sleep(cfg.retryBackoffMs[Math.min(tries - 1, cfg.retryBackoffMs.length - 1)] ?? 0);
    }

    const okReply = reply as { status: number; text: string };
    try {
      return parseJsonSafe(okReply.text);
    } catch {
      throw new ProviderV2Error(
        'UNKNOWN',
        'MALFORMED_RESPONSE',
        `Provider ${cfg.provider} returned malformed JSON`,
        true,
        { ...diagnosticOf(path, opts.stage, method, reply, tries), kind: 'malformed' }
      );
    }
  }

  return { attempt, diagnosticOf, requestJson, parseJsonSafe };
}

export type RetryPolicy = {
  readonly attempts?: number;
  readonly backoffMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
};

export type BlockfrostV2Config = BaseProfileConfig & {
  readonly name?: string;
  readonly role?: ProviderRole;
  readonly baseUrl: string;
  readonly projectId?: string;
  readonly genesisEndpoint?: boolean;
  readonly allowLegacyEndpoint?: boolean;
  readonly sunsetAtMs?: string | null;
  readonly maxStaleMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly timeoutMs?: number;
  readonly retry?: RetryPolicy;
  readonly fetch?: typeof globalThis.fetch;
  readonly clock?: () => bigint;
};

export function createBlockfrostV2Adapter(config: BlockfrostV2Config): ProviderAdapter {
  const name = config.name ?? 'blockfrost';
  const role: ProviderRole = config.role ?? 'primary';
  const profile = validateProfileConfig(config);
  const baseUrl = validateEndpointUrl(config.baseUrl, profile.network);
  const freshness = parseFreshnessBounds(config.maxStaleMs, config.maxFutureSkewMs);

  if (
    config.projectId !== undefined &&
    (config.projectId.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(config.projectId))
  ) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Invalid Blockfrost projectId format');
  }
  if (profile.network === 'preprod' && config.genesisEndpoint === false) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Preprod Blockfrost adapter requires /genesis verification');
  }
  if (profile.network === 'preprod' && !config.projectId && baseUrl === LEGACY_BLOCKFROST_PREPROD_URL) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Legacy Blockfrost Preprod requires projectId');
  }

  const clock = config.clock ?? (() => BigInt(Date.now()));
  const timeoutMs = config.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'timeoutMs must be a positive integer');
  }

  const transport = createHttpTransport({
    provider: name,
    baseUrl,
    fetcher: config.fetch ?? globalThis.fetch,
    headers: config.projectId ? { project_id: config.projectId } : undefined,
    secrets: [config.projectId],
    timeoutMs,
    retryAttempts: config.retry?.attempts ?? (profile.network === 'preprod' ? 3 : 1),
    retryBackoffMs: config.retry?.backoffMs ?? DEFAULT_RETRY_BACKOFF_MS,
    sleep: config.retry?.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))),
    stripYaciDatumJson: profile.network === 'devnet',
  });

  function migrationStatus(nowMs: bigint = clock()): MigrationStatus {
    return evaluateProviderMigration(
      {
        kind: 'blockfrost',
        network: profile.network,
        baseUrl,
        allowLegacyEndpoint: config.allowLegacyEndpoint,
        sunsetAtMs: config.sunsetAtMs,
      },
      nowMs
    );
  }

  function parseBlock(raw: unknown): { hash: string; height: string; slot: string; epoch: number; timeSec: string | null } {
    const row = parseRecord(raw, 'block');
    const timeSec =
      row.time !== undefined && row.time !== null ? parseInt64String(row.time, 'block.time') : null;
    return {
      hash: parseHex64(row.hash, 'block.hash'),
      height: parseInt64String(row.height, 'block.height'),
      slot: parseInt64String(row.slot, 'block.slot'),
      epoch: parseSafeWholeNumber(row.epoch, 'block.epoch'),
      timeSec,
    };
  }

  function parseUtxoRow(raw: unknown, overrideTxHash?: string, blockHash: string | null = null, slot: string | null = null): ProviderUtxo {
    const row = parseRecord(raw, 'utxo');
    const txHash = overrideTxHash ?? parseHex64(row.tx_hash, 'utxo.tx_hash');
    const outputIndex = parseSafeWholeNumber(row.output_index, 'utxo.output_index');
    const address = validateAddress(row.address, 'utxo.address');
    const refHash = row.reference_script_hash;
    const referenceScriptHash =
      refHash === null || refHash === undefined
        ? null
        : typeof refHash === 'string' && (HEX_56_RE.test(refHash) || HEX_64_RE.test(refHash))
          ? refHash
          : (() => {
              throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid reference_script_hash', true);
            })();

    if (!Array.isArray(row.amount) || row.amount.length === 0 || row.amount.length > 64) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid utxo amount list', true);
    }

    let lovelace: string | null = null;
    const assetsRaw: Record<string, string> = {};
    for (const itemRaw of row.amount) {
      const item = parseRecord(itemRaw, 'utxo.amount[]');
      const unit = item.unit;
      const qty = parseInt64String(item.quantity, 'utxo.amount[].quantity');
      if (unit === 'lovelace') {
        if (lovelace !== null) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Duplicate lovelace entry', true);
        }
        lovelace = qty;
      } else if (typeof unit === 'string' && ASSET_UNIT_HEX_RE.test(unit)) {
        const dotted = `${unit.slice(0, 56)}.${unit.slice(56)}`;
        if (Object.hasOwn(assetsRaw, dotted)) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Duplicate native asset unit', true);
        }
        assetsRaw[dotted] = qty;
      } else {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid asset unit', true);
      }
    }
    if (lovelace === null) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'UTxO missing lovelace', true);
    }

    const inlineDatumHex = parseInlineHex(row.inline_datum, 'utxo.inline_datum');
    const datumHash =
      row.data_hash !== null && row.data_hash !== undefined
        ? parseHex64(row.data_hash, 'utxo.data_hash')
        : null;
    if (inlineDatumHex && datumHash && hashDatumCborHex(inlineDatumHex) !== datumHash) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Inline datum hash mismatch', true);
    }

    const rowBlock =
      row.block !== undefined && row.block !== null ? parseHex64(row.block, 'utxo.block') : blockHash;

    return {
      ref: `${txHash}#${outputIndex}`,
      txHash,
      outputIndex,
      address,
      lovelace,
      assets: sortAssets(assetsRaw),
      inlineDatumHex,
      datumHash: datumHash ?? (inlineDatumHex ? hashDatumCborHex(inlineDatumHex) : null),
      referenceScriptHash,
      block: rowBlock,
      slot,
    };
  }

  async function verifyIdentity(nowMs: bigint = clock()): Promise<IdentitySnapshot> {
    assertNotSunset(migrationStatus(nowMs), name);
    if (profile.checkpoint) {
      const cp = parseBlock(
        await transport.requestJson(`/blocks/${profile.checkpoint.height}`, { stage: 'identity' })
      );
      if (
        cp.hash !== profile.checkpoint.hash ||
        cp.height !== profile.checkpoint.height ||
        (profile.checkpoint.slot !== undefined && cp.slot !== profile.checkpoint.slot)
      ) {
        throw new ProviderV2Error(
          'SCOPE',
          'CHECKPOINT_MISMATCH',
          `Provider ${name} checkpoint hash/slot does not match pinned chain`
        );
      }
    }

    if (config.genesisEndpoint !== false) {
      const actual = parseRecord(await transport.requestJson('/genesis', { stage: 'identity' }), 'genesis');
      if (actual.genesis_hash !== undefined && actual.genesis_hash !== null) {
        const reportedGenesisHash = parseHex64(actual.genesis_hash, 'genesis.genesis_hash');
        if (reportedGenesisHash !== profile.genesisHash) {
          throw new ProviderV2Error(
            'SCOPE',
            'GENESIS_MISMATCH',
            `Provider ${name} genesis_hash mismatch`
          );
        }
      }
      const magic = parseSafeWholeNumber(actual.network_magic, 'genesis.network_magic');
      const sysStartMs = (BigInt(parseSafeWholeNumber(actual.system_start, 'genesis.system_start')) * 1000n).toString();
      const epochLen = parseSafeWholeNumber(actual.epoch_length, 'genesis.epoch_length');
      const slotLenMs = (BigInt(parseSafeWholeNumber(actual.slot_length, 'genesis.slot_length')) * 1000n).toString();
      if (
        magic !== profile.genesis.networkMagic ||
        sysStartMs !== profile.genesis.systemStartMs ||
        epochLen !== profile.genesis.epochLength ||
        slotLenMs !== profile.genesis.slotLengthMs
      ) {
        throw new ProviderV2Error(
          'SCOPE',
          'GENESIS_MISMATCH',
          `Provider ${name} genesis parameters mismatch`
        );
      }
    }

    return {
      provider: name,
      kind: 'blockfrost',
      network: profile.network,
      genesisHash: profile.genesisHash,
      genesis: profile.genesis,
      checkpoint: profile.checkpoint,
      verifiedAtMs: nowMs.toString(),
    };
  }

  async function getTip(nowMs: bigint = clock()): Promise<TipObservation> {
    await verifyIdentity(nowMs);
    const latest = parseBlock(await transport.requestJson('/blocks/latest', { stage: 'tip' }));
    if (profile.checkpoint && BigInt(latest.height) < BigInt(profile.checkpoint.height)) {
      throw new ProviderV2Error(
        'STALE',
        'CHECKPOINT_MISMATCH',
        `Provider ${name} latest height precedes pinned checkpoint`
      );
    }
    const derivedSlotTimeMs = slotToTimeMs(latest.slot, profile.era);
    const blockTimeMs =
      latest.timeSec !== null ? (BigInt(latest.timeSec) * 1000n).toString() : derivedSlotTimeMs;
    return {
      provider: name,
      kind: 'blockfrost',
      network: profile.network,
      genesisHash: profile.genesisHash,
      point: { slot: latest.slot, block: latest.hash },
      height: latest.height,
      epoch: latest.epoch,
      blockTimeMs,
      slotTimeMs: derivedSlotTimeMs,
      observedAtMs: nowMs.toString(),
    };
  }

  async function getUtxosAtAddress(address: string, asset?: string): Promise<readonly ProviderUtxo[]> {
    assertNotSunset(migrationStatus(), name);
    validateAddress(address);
    const filter = normalizeAssetFilter(asset);
    const items: ProviderUtxo[] = [];
    const seen = new Set<string>();

    for (let page = 1; page <= 41; page++) {
      const suffix = filter ? `/${filter.compact}` : '';
      const batch = await transport.requestJson(
        `/addresses/${encodeURIComponent(address)}/utxos${suffix}?count=100&page=${page}&order=asc`,
        { optional: true, stage: 'utxo' }
      );
      if (batch === null) {
        break;
      }
      if (!Array.isArray(batch) || batch.length > 100 || items.length + batch.length > 4096) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid address UTxO pagination batch', true);
      }
      for (const raw of batch) {
        const parsed = parseUtxoRow(raw);
        if (parsed.address !== address || seen.has(parsed.ref)) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Inconsistent address UTxO entry', true);
        }
        seen.add(parsed.ref);
        items.push(parsed);
      }
      if (batch.length < 100) {
        break;
      }
      if (page === 41) {
        throw new ProviderV2Error('UNKNOWN', 'RESPONSE_TOO_LARGE', 'Address UTxO page limit exceeded', true);
      }
    }

    return sortUtxos(items);
  }

  async function resolveUtxos(refs: readonly string[]): Promise<readonly ProviderUtxo[]> {
    if (refs.length === 0 || refs.length > 128 || new Set(refs).size !== refs.length) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Input references must be unique and bounded');
    }
    for (const ref of refs) {
      if (!OUTREF_RE.test(ref)) {
        throw new ProviderV2Error('INVALID', 'INVALID_INPUT', `Invalid outref ${ref}`);
      }
    }
    const anchor = await getTip();
    const byAddress = new Map<string, readonly ProviderUtxo[]>();
    const resolved: ProviderUtxo[] = [];

    for (const ref of refs) {
      const [txHash, idxStr] = ref.split('#');
      const txUtxoData = parseRecord(
        await transport.requestJson(`/txs/${txHash}/utxos`, { stage: 'utxo' }),
        'txUtxos'
      );
      if (parseHex64(txUtxoData.hash, 'txUtxos.hash') !== txHash || !Array.isArray(txUtxoData.outputs)) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid tx utxo response', true);
      }
      const match = txUtxoData.outputs.find(
        out => String(parseSafeWholeNumber(parseRecord(out, 'output').output_index, 'output_index')) === idxStr
      );
      if (!match) {
        throw new ProviderV2Error('STALE', 'TIP_STALE', `Output ${ref} not found`, true);
      }
      const matchRow = parseRecord(match, 'output');
      if (matchRow.consumed_by_tx !== null && matchRow.consumed_by_tx !== undefined) {
        throw new ProviderV2Error('STALE', 'TIP_STALE', `Output ${ref} already spent`, true);
      }
      const item = parseUtxoRow(matchRow, txHash, null, null);
      let liveList = byAddress.get(item.address);
      if (!liveList) {
        liveList = await getUtxosAtAddress(item.address);
        byAddress.set(item.address, liveList);
      }
      const live = liveList.find(u => u.ref === ref);
      if (!live || live.lovelace !== item.lovelace || JSON.stringify(live.assets) !== JSON.stringify(item.assets)) {
        throw new ProviderV2Error('STALE', 'TIP_STALE', `Output ${ref} is no longer unspent`, true);
      }
      resolved.push(live);
    }

    const tipAfter = await getTip();
    if (BigInt(tipAfter.height) < BigInt(anchor.height)) {
      throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Chain tip regressed during resolution', true);
    }
    return resolved;
  }

  async function getProtocolParameters(): Promise<ProviderProtocolParameters> {
    const tip = await getTip();
    let raw = parseRecord(
      await transport.requestJson('/epochs/latest/parameters', { stage: 'params' }),
      'protocolParameters'
    );
    if (profile.network === 'devnet' && raw.epoch === undefined) {
      raw = { ...raw, epoch: tip.epoch };
    }
    const epoch = parseSafeWholeNumber(raw.epoch, 'params.epoch');
    if (epoch !== tip.epoch) {
      throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Protocol parameter epoch differs from tip epoch', true);
    }
    const coinsPerUtxoSize = parseInt64String(raw.coins_per_utxo_size, 'params.coins_per_utxo_size');
    const maxTxSize = parseSafeWholeNumber(raw.max_tx_size, 'params.max_tx_size');
    const maxCollateralInputs = parseSafeWholeNumber(raw.max_collateral_inputs, 'params.max_collateral_inputs');
    if (BigInt(coinsPerUtxoSize) <= 0n || maxTxSize <= 0 || maxCollateralInputs <= 0) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Protocol parameters contain zero bounds', true);
    }
    const modelsRaw = parseRecord(raw.cost_models_raw, 'params.cost_models_raw');
    const costModels: Record<string, readonly number[]> = {};
    for (const lang of ['PlutusV1', 'PlutusV2', 'PlutusV3']) {
      const list = modelsRaw[lang];
      if (
        !Array.isArray(list) ||
        list.length === 0 ||
        list.length > 1000 ||
        list.some(v => typeof v !== 'number' || !Number.isSafeInteger(v))
      ) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid cost model for ${lang}`, true);
      }
      costModels[lang] = [...list];
    }

    return {
      epoch,
      minFeeA: parseSafeWholeNumber(raw.min_fee_a, 'params.min_fee_a'),
      minFeeB: parseSafeWholeNumber(raw.min_fee_b, 'params.min_fee_b'),
      maxTxSize,
      maxValSize: parseInt64String(raw.max_val_size, 'params.max_val_size'),
      coinsPerUtxoSize,
      collateralPercent: parseSafeWholeNumber(raw.collateral_percent, 'params.collateral_percent'),
      maxCollateralInputs,
      priceMem: parseNonNegativeNumber(raw.price_mem, 'params.price_mem'),
      priceStep: parseNonNegativeNumber(raw.price_step, 'params.price_step'),
      maxTxExMem: parseInt64String(raw.max_tx_ex_mem, 'params.max_tx_ex_mem'),
      maxTxExSteps: parseInt64String(raw.max_tx_ex_steps, 'params.max_tx_ex_steps'),
      costModels,
    };
  }

  async function canonicalTx(txId: string): Promise<{
    hash: string;
    block: string;
    height: bigint;
    slot: string;
    validContract: boolean;
  } | null> {
    const raw = await transport.requestJson(`/txs/${txId}`, { optional: true, stage: 'observe' });
    if (raw === null) {
      return null;
    }
    let info = parseRecord(raw, 'tx');
    if (profile.network === 'devnet' && info.valid_contract === undefined && typeof info.invalid === 'boolean') {
      const blk = parseBlock(
        await transport.requestJson(`/blocks/${parseInt64String(info.block_height, 'tx.block_height')}`, {
          stage: 'observe',
        })
      );
      info = { ...info, valid_contract: !info.invalid, block: info.block ?? blk.hash };
    }
    if (parseHex64(info.hash, 'tx.hash') !== txId || typeof info.valid_contract !== 'boolean') {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid transaction status fields', true);
    }
    const height = BigInt(parseInt64String(info.block_height, 'tx.block_height'));
    const blk = parseBlock(await transport.requestJson(`/blocks/${height}`, { stage: 'observe' }));
    const blockHash = parseHex64(info.block, 'tx.block');
    const slot = parseInt64String(info.slot, 'tx.slot');
    if (blk.hash !== blockHash || blk.slot !== slot) {
      throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Transaction block header does not match canonical block', true);
    }
    return {
      hash: txId,
      block: blockHash,
      height,
      slot,
      validContract: info.valid_contract,
    };
  }

  async function observeTx(
    txId: string,
    stateRef?: string,
    validToSlot: string | null = null
  ): Promise<TxObservation> {
    parseHex64(txId, 'txId');
    if (stateRef !== undefined && !OUTREF_RE.test(stateRef)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid stateRef');
    }
    if (validToSlot !== null) {
      parseInt64String(validToSlot, 'validToSlot');
    }
    const tip = await getTip();
    const tx = await canonicalTx(txId);
    if (tx) {
      const tipHeight = BigInt(tip.height);
      if (tx.height > tipHeight) {
        throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Transaction block exceeds current tip', true);
      }
      const depth = (tipHeight - tx.height + 1n).toString();
      const txUtxoData = parseRecord(
        await transport.requestJson(`/txs/${txId}/utxos`, { stage: 'observe' }),
        'txUtxos'
      );
      if (parseHex64(txUtxoData.hash, 'txUtxos.hash') !== txId || !Array.isArray(txUtxoData.outputs)) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid tx outputs payload', true);
      }
      const outputs: NormalizedOutput[] = txUtxoData.outputs
        .map(raw => {
          const row = parseRecord(raw, 'txOutput');
          const parsed = parseUtxoRow(row, txId, tx.block, tx.slot);
          const collateral =
            typeof row.collateral === 'boolean'
              ? row.collateral
              : profile.network === 'devnet'
                ? false
                : (() => {
                    throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Missing output collateral flag', true);
                  })();
          return {
            index: parsed.outputIndex,
            address: parsed.address,
            lovelace: parsed.lovelace,
            assets: parsed.assets,
            inlineDatumHex: parsed.inlineDatumHex,
            datumHash: parsed.datumHash,
            collateral,
          };
        })
        .filter(out => out.collateral === !tx.validContract)
        .sort((a, b) => a.index - b.index);

      return {
        kind: 'included',
        txId,
        point: tip.point,
        depth,
        txBlock: tx.block,
        txSlot: tx.slot,
        validContract: tx.validContract,
        outputs,
      };
    }

    if (stateRef) {
      const [srcHash, srcIdx] = stateRef.split('#');
      const srcTx = await canonicalTx(srcHash);
      if (srcTx) {
        const srcUtxos = parseRecord(
          await transport.requestJson(`/txs/${srcHash}/utxos`, { stage: 'observe' }),
          'sourceTxUtxos'
        );
        const outRow = Array.isArray(srcUtxos.outputs)
          ? srcUtxos.outputs.find(
              o => String(parseSafeWholeNumber(parseRecord(o, 'output').output_index, 'output_index')) === srcIdx
            )
          : undefined;
        if (outRow) {
          const rec = parseRecord(outRow, 'sourceOutput');
          if (rec.consumed_by_tx !== null && rec.consumed_by_tx !== undefined) {
            const spender = parseHex64(rec.consumed_by_tx, 'consumed_by_tx');
            const conflict = spender === txId ? null : await canonicalTx(spender);
            if (conflict) {
              const conflictDepth =
                BigInt(tip.height) >= conflict.height ? (BigInt(tip.height) - conflict.height + 1n).toString() : '0';
              return {
                kind: 'conflicting',
                txId,
                point: tip.point,
                depth: conflictDepth,
                txBlock: conflict.block,
                txSlot: conflict.slot,
                validContract: conflict.validContract,
                outputs: [],
              };
            }
          }
          if (validToSlot !== null && BigInt(tip.point.slot) >= BigInt(validToSlot)) {
            return {
              kind: 'expiredUnspent',
              txId,
              point: tip.point,
              depth: '1',
              txBlock: null,
              txSlot: null,
              validContract: null,
              outputs: [],
            };
          }
        }
      }
    }

    let inMempool = false;
    try {
      inMempool = (await transport.requestJson(`/mempool/${txId}`, { optional: true, stage: 'observe' })) !== null;
    } catch {
      inMempool = false;
    }

    return {
      kind: inMempool ? 'inMempool' : 'unseen',
      txId,
      point: tip.point,
      depth: '0',
      txBlock: null,
      txSlot: null,
      validContract: null,
      outputs: [],
    };
  }

  async function evaluateTx(txCborHex: string): Promise<readonly ExUnitEvaluation[]> {
    assertNotSunset(migrationStatus(), name);
    if (txCborHex.length === 0 || txCborHex.length > 131072 || !EVEN_HEX_RE.test(txCborHex)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid CBOR transaction hex');
    }
    const raw = parseRecord(
      await transport.requestJson('/utils/txs/evaluate', {
        method: 'POST',
        contentType: 'application/cbor',
        body: txCborHex,
        stage: 'evaluate',
      }),
      'evaluateResponse'
    );
    const result = parseRecord(parseRecord(raw.result, 'evaluate.result').EvaluationResult, 'EvaluationResult');
    const entries = Object.entries(result);
    if (entries.length === 0 || entries.length > 64) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Empty or oversized EvaluationResult', true);
    }
    return entries.map(([key, val]) => {
      const m = /^(spend|mint|cert|reward|withdraw|withdrawal):(0|[1-9][0-9]*)$/.exec(key);
      if (!m) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid EvaluationResult key', true);
      }
      const budget = parseRecord(val, 'budget');
      const mem = parseSafeWholeNumber(budget.memory, 'budget.memory');
      const steps = parseSafeWholeNumber(budget.steps, 'budget.steps');
      if (mem <= 0 || steps <= 0) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Zero execution budget in EvaluationResult', true);
      }
      const tag = (m[1] === 'withdraw' || m[1] === 'withdrawal' ? 'REWARD' : m[1].toUpperCase()) as ExUnitEvaluation['tag'];
      return {
        tag,
        index: Number(m[2]),
        mem,
        steps,
      };
    });
  }

  async function submitTx(signedCborHex: string, expectedTxId?: string): Promise<SubmitResult> {
    if (signedCborHex.length === 0 || signedCborHex.length > 131072 || !EVEN_HEX_RE.test(signedCborHex)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid signed CBOR transaction');
    }
    if (expectedTxId !== undefined) {
      parseHex64(expectedTxId, 'expectedTxId');
    }
    try {
      await verifyIdentity();
    } catch (err) {
      if (err instanceof ProviderV2Error && err.diagnostic) {
        return { outcome: 'NOT_SUBMITTED', diagnostic: err.diagnostic };
      }
      return {
        outcome: 'NOT_SUBMITTED',
        diagnostic: {
          provider: name,
          stage: 'identity',
          method: 'GET',
          path: '/genesis',
          kind: 'mismatch',
          reason: err instanceof Error ? scrubProviderSecret(err.message, [config.projectId]) : 'Identity check failed',
          attempts: 1,
        },
      };
    }

    const contentType = profile.network === 'devnet' ? 'text/plain' : 'application/cbor';
    const body = profile.network === 'devnet' ? signedCborHex : hexToBytes(signedCborHex);
    const reply = await transport.attempt('/tx/submit', {
      method: 'POST',
      contentType,
      body,
      stage: 'submit',
    });
    if ('failure' in reply) {
      return {
        outcome: 'AMBIGUOUS',
        diagnostic: transport.diagnosticOf('/tx/submit', 'submit', 'POST', reply, 1),
      };
    }
    if (reply.status >= 400 && reply.status < 500) {
      return {
        outcome: 'REJECTED',
        diagnostic: transport.diagnosticOf('/tx/submit', 'submit', 'POST', reply, 1),
      };
    }
    if (reply.status < 200 || reply.status >= 300) {
      return {
        outcome: 'AMBIGUOUS',
        diagnostic: transport.diagnosticOf('/tx/submit', 'submit', 'POST', reply, 1),
      };
    }
    let id: unknown;
    try {
      id = JSON.parse(reply.text);
    } catch {
      id = undefined;
    }
    if (typeof id !== 'string' || !HEX_64_RE.test(id)) {
      return {
        outcome: 'AMBIGUOUS',
        diagnostic: {
          ...transport.diagnosticOf('/tx/submit', 'submit', 'POST', reply, 1),
          kind: 'malformed',
          reason: 'submit acknowledgement is not a 32-byte tx id',
        },
      };
    }
    if (expectedTxId !== undefined && id !== expectedTxId) {
      return {
        outcome: 'AMBIGUOUS',
        diagnostic: {
          ...transport.diagnosticOf('/tx/submit', 'submit', 'POST', reply, 1),
          kind: 'mismatch',
          reason: 'submit acknowledgement differs from expectedTxId',
        },
      };
    }
    return { outcome: 'ACKNOWLEDGED', txId: id };
  }

  async function health(nowMs: bigint = clock()): Promise<ProviderHealth> {
    const migration = migrationStatus(nowMs);
    if (migration.expired) {
      return {
        ready: false,
        provider: name,
        genesisHash: profile.genesisHash,
        tip: null,
        ageMs: null,
        reasonCode: 'PROVIDER_SUNSET',
        migration,
      };
    }
    try {
      const tip = await getTip(nowMs);
      const age = nowMs - BigInt(tip.blockTimeMs);
      const ageMs = age.toString();
      if (age > freshness.maxStaleMs || age < -freshness.maxFutureSkewMs) {
        return {
          ready: false,
          provider: name,
          genesisHash: profile.genesisHash,
          tip,
          ageMs,
          reasonCode: 'TIP_STALE',
          migration,
        };
      }
      return {
        ready: true,
        provider: name,
        genesisHash: profile.genesisHash,
        tip,
        ageMs,
        reasonCode: null,
        migration,
      };
    } catch (err) {
      const reasonCode =
        err instanceof ProviderV2Error ? err.reasonCode : 'PROVIDER_UNAVAILABLE';
      return {
        ready: false,
        provider: name,
        genesisHash: profile.genesisHash,
        tip: null,
        ageMs: null,
        reasonCode,
        migration,
      };
    }
  }

  return {
    name,
    kind: 'blockfrost',
    role,
    network: profile.network,
    genesisHash: profile.genesisHash,
    endpointKey: `blockfrost:${baseUrl}`,
    capabilities: { submit: true, evaluate: true, utxos: true, txObservation: true },
    migrationStatus,
    verifyIdentity,
    getTip,
    getUtxosAtAddress,
    resolveUtxos,
    getProtocolParameters,
    observeTx,
    evaluateTx,
    submitTx,
    health,
  };
}

export type KoiosV2Config = BaseProfileConfig & {
  readonly name?: string;
  readonly role?: ProviderRole;
  readonly baseUrl: string;
  readonly bearerToken?: string;
  readonly maxStaleMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly timeoutMs?: number;
  readonly retry?: RetryPolicy;
  readonly fetch?: typeof globalThis.fetch;
  readonly clock?: () => bigint;
};

export function createKoiosV2Adapter(config: KoiosV2Config): ProviderAdapter {
  const name = config.name ?? 'koios';
  const role: ProviderRole = config.role ?? 'observer';
  const profile = validateProfileConfig(config);
  const baseUrl = validateEndpointUrl(config.baseUrl, profile.network);
  const freshness = parseFreshnessBounds(config.maxStaleMs, config.maxFutureSkewMs);

  if (
    config.bearerToken !== undefined &&
    (config.bearerToken.length > 512 || /\s/.test(config.bearerToken))
  ) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Invalid Koios bearerToken format');
  }

  const clock = config.clock ?? (() => BigInt(Date.now()));
  const timeoutMs = config.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'timeoutMs must be a positive integer');
  }

  const transport = createHttpTransport({
    provider: name,
    baseUrl,
    fetcher: config.fetch ?? globalThis.fetch,
    headers: config.bearerToken ? { authorization: `Bearer ${config.bearerToken}` } : undefined,
    secrets: [config.bearerToken],
    timeoutMs,
    retryAttempts: config.retry?.attempts ?? (profile.network === 'preprod' ? 3 : 1),
    retryBackoffMs: config.retry?.backoffMs ?? DEFAULT_RETRY_BACKOFF_MS,
    sleep: config.retry?.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))),
  });

  function migrationStatus(): MigrationStatus {
    return {
      legacy: false,
      migrated: true,
      sunsetAtMs: null,
      expired: false,
      warning: null,
    };
  }

  function parseKoiosUtxo(raw: unknown, fallbackBlock: string | null = null, fallbackSlot: string | null = null): ProviderUtxo {
    const row = parseRecord(raw, 'koiosUtxo');
    const txHash = parseHex64(row.tx_hash, 'koiosUtxo.tx_hash');
    const outputIndex = parseSafeWholeNumber(row.tx_index, 'koiosUtxo.tx_index');
    const rawAddress =
      typeof row.address === 'string'
        ? row.address
        : row.payment_addr && typeof row.payment_addr === 'object' && !Array.isArray(row.payment_addr)
          ? (row.payment_addr as Record<string, unknown>).bech32
          : undefined;
    const address = validateAddress(rawAddress, 'koiosUtxo.address');
    const lovelace = parseInt64String(row.value, 'koiosUtxo.value');

    let inlineDatumHex: string | null = null;
    if (row.inline_datum !== null && row.inline_datum !== undefined) {
      if (typeof row.inline_datum === 'string') {
        inlineDatumHex = parseInlineHex(row.inline_datum, 'koiosUtxo.inline_datum');
      } else {
        const inlineObj = parseRecord(row.inline_datum, 'koiosUtxo.inline_datum');
        inlineDatumHex = parseInlineHex(inlineObj.bytes, 'koiosUtxo.inline_datum.bytes');
      }
    }
    const datumHash =
      row.datum_hash !== null && row.datum_hash !== undefined
        ? parseHex64(row.datum_hash, 'koiosUtxo.datum_hash')
        : null;
    if (inlineDatumHex && datumHash && hashDatumCborHex(inlineDatumHex) !== datumHash) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Koios inline datum hash mismatch', true);
    }

    let referenceScriptHash: string | null = null;
    if (row.reference_script !== null && row.reference_script !== undefined) {
      const refObj = parseRecord(row.reference_script, 'koiosUtxo.reference_script');
      if (refObj.hash !== null && refObj.hash !== undefined) {
        if (typeof refObj.hash !== 'string' || (!HEX_56_RE.test(refObj.hash) && !HEX_64_RE.test(refObj.hash))) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios reference_script.hash', true);
        }
        referenceScriptHash = refObj.hash;
      }
    }

    const assetsRaw: Record<string, string> = {};
    if (row.asset_list !== undefined && row.asset_list !== null) {
      if (!Array.isArray(row.asset_list) || row.asset_list.length > 64) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios asset_list', true);
      }
      for (const aRaw of row.asset_list) {
        const a = parseRecord(aRaw, 'koiosUtxo.asset_list[]');
        if (typeof a.policy_id !== 'string' || !HEX_56_RE.test(a.policy_id)) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios asset policy_id', true);
        }
        let assetName = '';
        if (a.asset_name !== null && a.asset_name !== undefined) {
          if (typeof a.asset_name !== 'string') {
            throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios asset_name type', true);
          }
          assetName = a.asset_name;
        }
        if (!EVEN_HEX_RE.test(assetName) || assetName.length > 64) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios asset_name hex', true);
        }
        const dotted = `${a.policy_id}.${assetName}`;
        if (Object.hasOwn(assetsRaw, dotted)) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Duplicate Koios asset entry', true);
        }
        assetsRaw[dotted] = parseInt64String(a.quantity, 'koiosUtxo.asset_list[].quantity');
      }
    }

    return {
      ref: `${txHash}#${outputIndex}`,
      txHash,
      outputIndex,
      address,
      lovelace,
      assets: sortAssets(assetsRaw),
      inlineDatumHex,
      datumHash: datumHash ?? (inlineDatumHex ? hashDatumCborHex(inlineDatumHex) : null),
      referenceScriptHash,
      block:
        row.block_hash !== undefined && row.block_hash !== null
          ? parseHex64(row.block_hash, 'koiosUtxo.block_hash')
          : fallbackBlock,
      slot:
        row.abs_slot !== undefined && row.abs_slot !== null
          ? parseInt64String(row.abs_slot, 'koiosUtxo.abs_slot')
          : fallbackSlot,
    };
  }

  async function verifyIdentity(nowMs: bigint = clock()): Promise<IdentitySnapshot> {
    const rawGenesis = await transport.requestJson('/genesis', { stage: 'identity' });
    if (!Array.isArray(rawGenesis) || rawGenesis.length !== 1) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Koios /genesis must return a single-item array', true);
    }
    const g = parseRecord(rawGenesis[0], 'koiosGenesis');
    if (g.genesis_hash !== undefined && g.genesis_hash !== null) {
      const reportedHash = parseHex64(g.genesis_hash, 'koiosGenesis.genesis_hash');
      if (reportedHash !== profile.genesisHash) {
        throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', `Provider ${name} genesis_hash mismatch`);
      }
    }
    const magic = parseSafeWholeNumber(g.networkmagic, 'koiosGenesis.networkmagic');
    const epochLength = parseSafeWholeNumber(g.epochlength, 'koiosGenesis.epochlength');
    const slotLengthMs = (BigInt(parseSafeWholeNumber(g.slotlength, 'koiosGenesis.slotlength')) * 1000n).toString();
    const systemStartMs = parseTimestampMs(g.systemstart, 'koiosGenesis.systemstart');
    if (
      magic !== profile.genesis.networkMagic ||
      epochLength !== profile.genesis.epochLength ||
      slotLengthMs !== profile.genesis.slotLengthMs ||
      systemStartMs !== profile.genesis.systemStartMs
    ) {
      throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', `Provider ${name} genesis parameters mismatch`);
    }

    if (profile.checkpoint) {
      const cpRaw = await transport.requestJson(
        `/blocks?block_height=eq.${profile.checkpoint.height}&select=block_height,abs_slot,hash`,
        { stage: 'identity' }
      );
      if (!Array.isArray(cpRaw) || cpRaw.length !== 1) {
        throw new ProviderV2Error(
          'SCOPE',
          'CHECKPOINT_MISMATCH',
          `Provider ${name} checkpoint block not found`
        );
      }
      const cp = parseRecord(cpRaw[0], 'koiosCheckpoint');
      const cpHash = parseHex64(cp.hash, 'koiosCheckpoint.hash');
      const cpHeight = parseInt64String(cp.block_height, 'koiosCheckpoint.block_height');
      const cpSlot = parseInt64String(cp.abs_slot, 'koiosCheckpoint.abs_slot');
      if (
        cpHash !== profile.checkpoint.hash ||
        cpHeight !== profile.checkpoint.height ||
        (profile.checkpoint.slot !== undefined && cpSlot !== profile.checkpoint.slot)
      ) {
        throw new ProviderV2Error(
          'SCOPE',
          'CHECKPOINT_MISMATCH',
          `Provider ${name} checkpoint hash/slot mismatch`
        );
      }
    }

    return {
      provider: name,
      kind: 'koios',
      network: profile.network,
      genesisHash: profile.genesisHash,
      genesis: profile.genesis,
      checkpoint: profile.checkpoint,
      verifiedAtMs: nowMs.toString(),
    };
  }

  async function getTip(nowMs: bigint = clock()): Promise<TipObservation> {
    await verifyIdentity(nowMs);
    const rawTip = await transport.requestJson('/tip', { stage: 'tip' });
    if (!Array.isArray(rawTip) || rawTip.length !== 1) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Koios /tip must return a single-item array', true);
    }
    const row = parseRecord(rawTip[0], 'koiosTip');
    const hash = parseHex64(row.hash, 'koiosTip.hash');
    const slot = parseInt64String(row.abs_slot, 'koiosTip.abs_slot');
    const rawHeight = row.block_no !== undefined && row.block_no !== null ? row.block_no : row.block_height;
    const height = parseInt64String(rawHeight, 'koiosTip.block_no');
    const epoch = parseSafeWholeNumber(row.epoch_no, 'koiosTip.epoch_no');
    if (profile.checkpoint && BigInt(height) < BigInt(profile.checkpoint.height)) {
      throw new ProviderV2Error(
        'STALE',
        'CHECKPOINT_MISMATCH',
        `Provider ${name} tip height precedes pinned checkpoint`
      );
    }
    const derivedSlotTimeMs = slotToTimeMs(slot, profile.era);
    const blockTimeMs =
      row.block_time !== undefined && row.block_time !== null
        ? parseTimestampMs(row.block_time, 'koiosTip.block_time')
        : derivedSlotTimeMs;
    return {
      provider: name,
      kind: 'koios',
      network: profile.network,
      genesisHash: profile.genesisHash,
      point: { slot, block: hash },
      height,
      epoch,
      blockTimeMs,
      slotTimeMs: derivedSlotTimeMs,
      observedAtMs: nowMs.toString(),
    };
  }

  async function getUtxosAtAddress(address: string, asset?: string): Promise<readonly ProviderUtxo[]> {
    validateAddress(address);
    const filter = normalizeAssetFilter(asset);
    const seen = new Set<string>();
    const result: ProviderUtxo[] = [];
    for (let offset = 0; offset < 4096; offset += 1000) {
      const path = offset === 0 ? '/address_utxos' : `/address_utxos?offset=${offset}&limit=1000`;
      const raw = await transport.requestJson(path, {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ _addresses: [address], _extended: true }),
        stage: 'utxo',
      });
      if (!Array.isArray(raw) || raw.length > 1000 || result.length + raw.length > 4096) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios address_utxos response', true);
      }
      for (const item of raw) {
        const parsed = parseKoiosUtxo(item);
        if (parsed.address !== address || seen.has(parsed.ref)) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Inconsistent Koios UTxO row', true);
        }
        seen.add(parsed.ref);
        if (filter && !Object.hasOwn(parsed.assets, filter.dotted)) {
          continue;
        }
        result.push(parsed);
      }
      if (raw.length < 1000) {
        break;
      }
    }
    return sortUtxos(result);
  }

  async function resolveUtxos(refs: readonly string[]): Promise<readonly ProviderUtxo[]> {
    if (refs.length === 0 || refs.length > 128 || new Set(refs).size !== refs.length) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Input references must be unique and bounded');
    }
    for (const ref of refs) {
      if (!OUTREF_RE.test(ref)) {
        throw new ProviderV2Error('INVALID', 'INVALID_INPUT', `Invalid outref ${ref}`);
      }
    }
    await getTip();
    const raw = await transport.requestJson('/utxo_info', {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ _utxo_refs: refs, _extended: true }),
      stage: 'utxo',
    });
    if (!Array.isArray(raw)) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios utxo_info response', true);
    }
    const resolved: ProviderUtxo[] = [];
    for (const row of raw) {
      const rec = parseRecord(row, 'utxoInfo');
      if (rec.is_spent === true) {
        throw new ProviderV2Error('STALE', 'TIP_STALE', 'Resolved UTxO is already spent', true);
      }
      resolved.push(parseKoiosUtxo(rec));
    }
    if (resolved.length !== refs.length) {
      throw new ProviderV2Error('STALE', 'TIP_STALE', 'One or more UTxOs are absent or spent', true);
    }
    const resolvedSet = new Set(resolved.map(u => u.ref));
    for (const ref of refs) {
      if (!resolvedSet.has(ref)) {
        throw new ProviderV2Error('STALE', 'TIP_STALE', `UTxO ${ref} missing from Koios resolution`, true);
      }
    }
    return sortUtxos(resolved);
  }

  async function getProtocolParameters(): Promise<ProviderProtocolParameters> {
    const tip = await getTip();
    const raw = await transport.requestJson(`/epoch_params?epoch_no=eq.${tip.epoch}`, { stage: 'params' });
    if (!Array.isArray(raw) || raw.length !== 1) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Koios epoch_params missing current epoch', true);
    }
    const p = parseRecord(raw[0], 'koiosEpochParams');
    const epoch = parseSafeWholeNumber(p.epoch_no, 'epoch_params.epoch_no');
    if (epoch !== tip.epoch) {
      throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Koios epoch_params epoch differs from tip', true);
    }
    const coinsPerUtxoSize = parseInt64String(p.coins_per_utxo_size, 'epoch_params.coins_per_utxo_size');
    const maxTxSize = parseSafeWholeNumber(p.max_tx_size, 'epoch_params.max_tx_size');
    const maxCollateralInputs = parseSafeWholeNumber(p.max_collateral_inputs, 'epoch_params.max_collateral_inputs');
    if (BigInt(coinsPerUtxoSize) <= 0n || maxTxSize <= 0 || maxCollateralInputs <= 0) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Koios protocol parameters contain zero bounds', true);
    }
    const modelsRaw = parseRecord(p.cost_models, 'epoch_params.cost_models');
    const costModels: Record<string, readonly number[]> = {};
    for (const lang of ['PlutusV1', 'PlutusV2', 'PlutusV3']) {
      const list = modelsRaw[lang];
      if (!Array.isArray(list) || list.length === 0 || list.some(v => typeof v !== 'number' || !Number.isSafeInteger(v))) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid Koios cost model ${lang}`, true);
      }
      costModels[lang] = [...list];
    }
    return {
      epoch,
      minFeeA: parseSafeWholeNumber(p.min_fee_a, 'epoch_params.min_fee_a'),
      minFeeB: parseSafeWholeNumber(p.min_fee_b, 'epoch_params.min_fee_b'),
      maxTxSize,
      maxValSize: parseInt64String(p.max_val_size, 'epoch_params.max_val_size'),
      coinsPerUtxoSize,
      collateralPercent: parseSafeWholeNumber(p.collateral_percent, 'epoch_params.collateral_percent'),
      maxCollateralInputs,
      priceMem: parseNonNegativeNumber(p.price_mem, 'epoch_params.price_mem'),
      priceStep: parseNonNegativeNumber(p.price_step, 'epoch_params.price_step'),
      maxTxExMem: parseInt64String(p.max_tx_ex_mem, 'epoch_params.max_tx_ex_mem'),
      maxTxExSteps: parseInt64String(p.max_tx_ex_steps, 'epoch_params.max_tx_ex_steps'),
      costModels,
    };
  }

  async function observeTx(
    txId: string,
    stateRef?: string,
    validToSlot: string | null = null
  ): Promise<TxObservation> {
    parseHex64(txId, 'txId');
    if (stateRef !== undefined && !OUTREF_RE.test(stateRef)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid stateRef');
    }
    if (validToSlot !== null) {
      parseInt64String(validToSlot, 'validToSlot');
    }
    const tip = await getTip();
    const raw = await transport.requestJson('/tx_info', {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ _tx_hashes: [txId], _inputs: true, _assets: true }),
      stage: 'observe',
    });
    if (!Array.isArray(raw) || raw.length > 1) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios tx_info response', true);
    }
    if (raw.length === 1) {
      const info = parseRecord(raw[0], 'koiosTxInfo');
      if (
        parseHex64(info.tx_hash, 'tx_info.tx_hash') !== txId ||
        (info.valid_contract !== undefined && typeof info.valid_contract !== 'boolean')
      ) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Koios tx_info metadata', true);
      }
      const plutusContracts = Array.isArray(info.plutus_contracts) ? info.plutus_contracts : [];
      const validContract =
        typeof info.valid_contract === 'boolean'
          ? info.valid_contract
          : !plutusContracts.some(
              (c) =>
                Boolean(c) &&
                typeof c === 'object' &&
                !Array.isArray(c) &&
                (c as Record<string, unknown>).valid_contract === false,
            );
      const txBlock = parseHex64(info.block_hash, 'tx_info.block_hash');
      const txHeight = BigInt(parseInt64String(info.block_height, 'tx_info.block_height'));
      const txSlot = parseInt64String(info.absolute_slot, 'tx_info.absolute_slot');
      const tipHeight = BigInt(tip.height);
      if (txHeight > tipHeight) {
        throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Koios tx_info block exceeds tip height', true);
      }
      const rawOutputs = Array.isArray(info.outputs) ? info.outputs : [];
      const parsedOutputs = rawOutputs.map(oRaw => {
        const row = parseRecord(oRaw, 'tx_info.outputs[]');
        const parsed = parseKoiosUtxo(row, txBlock, txSlot);
        const collateral = typeof row.collateral === 'boolean' ? row.collateral : false;
        const needsDatumBytes =
          parsed.inlineDatumHex === null &&
          row.inline_datum !== null &&
          row.inline_datum !== undefined &&
          typeof row.inline_datum === 'object' &&
          !Array.isArray(row.inline_datum) &&
          (row.inline_datum as Record<string, unknown>).bytes === null;
        return { parsed, collateral, needsDatumBytes };
      });
      const refsNeedingDatum = parsedOutputs
        .filter(o => o.needsDatumBytes)
        .map(o => o.parsed.ref);
      const hydratedDatums = new Map<string, string>();
      if (refsNeedingDatum.length > 0) {
        const utxoRows = await transport.requestJson('/utxo_info', {
          method: 'POST',
          contentType: 'application/json',
          body: JSON.stringify({ _utxo_refs: refsNeedingDatum, _extended: true }),
          stage: 'observe',
        });
        if (Array.isArray(utxoRows)) {
          for (const uRaw of utxoRows) {
            const h = parseKoiosUtxo(uRaw, txBlock, txSlot);
            if (h.inlineDatumHex) {
              hydratedDatums.set(h.ref, h.inlineDatumHex);
            }
          }
        }
      }
      const outputs: NormalizedOutput[] = parsedOutputs
        .map(({ parsed, collateral }) => ({
          index: parsed.outputIndex,
          address: parsed.address,
          lovelace: parsed.lovelace,
          assets: parsed.assets,
          inlineDatumHex: parsed.inlineDatumHex ?? hydratedDatums.get(parsed.ref) ?? null,
          datumHash: parsed.datumHash,
          collateral,
        }))
        .filter(out => out.collateral === !validContract)
        .sort((a, b) => a.index - b.index);

      return {
        kind: 'included',
        txId,
        point: tip.point,
        depth: (tipHeight - txHeight + 1n).toString(),
        txBlock,
        txSlot,
        validContract,
        outputs,
      };
    }

    if (stateRef) {
      const utxoRaw = await transport.requestJson('/utxo_info', {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ _utxo_refs: [stateRef], _extended: false }),
        stage: 'observe',
      });
      if (Array.isArray(utxoRaw) && utxoRaw.length === 1) {
        const u = parseRecord(utxoRaw[0], 'koiosUtxoInfo');
        if (u.is_spent === true) {
          return {
            kind: 'conflicting',
            txId,
            point: tip.point,
            depth: '1',
            txBlock: null,
            txSlot: null,
            validContract: null,
            outputs: [],
          };
        }
        if (validToSlot !== null && BigInt(tip.point.slot) >= BigInt(validToSlot)) {
          return {
            kind: 'expiredUnspent',
            txId,
            point: tip.point,
            depth: '1',
            txBlock: null,
            txSlot: null,
            validContract: null,
            outputs: [],
          };
        }
      }
    }

    return {
      kind: 'unseen',
      txId,
      point: tip.point,
      depth: '0',
      txBlock: null,
      txSlot: null,
      validContract: null,
      outputs: [],
    };
  }

  async function submitTx(signedCborHex: string, expectedTxId?: string): Promise<SubmitResult> {
    if (signedCborHex.length === 0 || signedCborHex.length > 131072 || !EVEN_HEX_RE.test(signedCborHex)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid signed CBOR transaction');
    }
    if (expectedTxId !== undefined) {
      parseHex64(expectedTxId, 'expectedTxId');
    }
    try {
      await verifyIdentity();
    } catch (err) {
      return {
        outcome: 'NOT_SUBMITTED',
        diagnostic:
          err instanceof ProviderV2Error && err.diagnostic
            ? err.diagnostic
            : {
                provider: name,
                stage: 'identity',
                method: 'GET',
                path: '/genesis',
                kind: 'mismatch',
                reason: 'Identity verification failed',
                attempts: 1,
              },
      };
    }

    const reply = await transport.attempt('/submittx', {
      method: 'POST',
      contentType: 'application/cbor',
      body: hexToBytes(signedCborHex),
      stage: 'submit',
    });
    if ('failure' in reply) {
      return { outcome: 'AMBIGUOUS', diagnostic: transport.diagnosticOf('/submittx', 'submit', 'POST', reply, 1) };
    }
    if (reply.status >= 400 && reply.status < 500) {
      return { outcome: 'REJECTED', diagnostic: transport.diagnosticOf('/submittx', 'submit', 'POST', reply, 1) };
    }
    if (reply.status < 200 || reply.status >= 300) {
      return { outcome: 'AMBIGUOUS', diagnostic: transport.diagnosticOf('/submittx', 'submit', 'POST', reply, 1) };
    }
    let id: unknown;
    try {
      id = JSON.parse(reply.text);
    } catch {
      id = reply.text.trim();
    }
    if (typeof id !== 'string' || !HEX_64_RE.test(id)) {
      return {
        outcome: 'AMBIGUOUS',
        diagnostic: {
          ...transport.diagnosticOf('/submittx', 'submit', 'POST', reply, 1),
          kind: 'malformed',
          reason: 'Koios submit acknowledgement is not a 32-byte tx id',
        },
      };
    }
    if (expectedTxId !== undefined && id !== expectedTxId) {
      return {
        outcome: 'AMBIGUOUS',
        diagnostic: {
          ...transport.diagnosticOf('/submittx', 'submit', 'POST', reply, 1),
          kind: 'mismatch',
          reason: 'Koios submit acknowledgement differs from expectedTxId',
        },
      };
    }
    return { outcome: 'ACKNOWLEDGED', txId: id };
  }

  async function health(nowMs: bigint = clock()): Promise<ProviderHealth> {
    const migration = migrationStatus();
    try {
      const tip = await getTip(nowMs);
      const age = nowMs - BigInt(tip.blockTimeMs);
      const ageMs = age.toString();
      if (age > freshness.maxStaleMs || age < -freshness.maxFutureSkewMs) {
        return {
          ready: false,
          provider: name,
          genesisHash: profile.genesisHash,
          tip,
          ageMs,
          reasonCode: 'TIP_STALE',
          migration,
        };
      }
      return {
        ready: true,
        provider: name,
        genesisHash: profile.genesisHash,
        tip,
        ageMs,
        reasonCode: null,
        migration,
      };
    } catch (err) {
      return {
        ready: false,
        provider: name,
        genesisHash: profile.genesisHash,
        tip: null,
        ageMs: null,
        reasonCode: err instanceof ProviderV2Error ? err.reasonCode : 'PROVIDER_UNAVAILABLE',
        migration,
      };
    }
  }

  return {
    name,
    kind: 'koios',
    role,
    network: profile.network,
    genesisHash: profile.genesisHash,
    endpointKey: `koios:${baseUrl}`,
    capabilities: { submit: true, evaluate: false, utxos: true, txObservation: true },
    migrationStatus,
    verifyIdentity,
    getTip,
    getUtxosAtAddress,
    resolveUtxos,
    getProtocolParameters,
    observeTx,
    submitTx,
    health,
  };
}

export type OgmiosKupoV2Config = BaseProfileConfig & {
  readonly name?: string;
  readonly role?: ProviderRole;
  readonly ogmiosUrl: string;
  readonly kupoUrl: string;
  readonly maxIndexerLagSlots?: string;
  readonly maxStaleMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly timeoutMs?: number;
  readonly retry?: RetryPolicy;
  readonly fetch?: typeof globalThis.fetch;
  readonly clock?: () => bigint;
};

export function createOgmiosKupoV2Adapter(config: OgmiosKupoV2Config): ProviderAdapter {
  const name = config.name ?? 'ogmios-kupo';
  const role: ProviderRole = config.role ?? 'primary';
  const profile = validateProfileConfig(config);
  const ogmiosUrl = validateEndpointUrl(config.ogmiosUrl, profile.network);
  const kupoUrl = validateEndpointUrl(config.kupoUrl, profile.network);
  const maxIndexerLagSlots = BigInt(parseInt64String(config.maxIndexerLagSlots ?? '2', 'maxIndexerLagSlots'));
  const freshness = parseFreshnessBounds(config.maxStaleMs, config.maxFutureSkewMs);
  const clock = config.clock ?? (() => BigInt(Date.now()));
  const timeoutMs = config.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'timeoutMs must be a positive integer');
  }

  const fetcher = config.fetch ?? globalThis.fetch;
  const retryAttempts = config.retry?.attempts ?? 2;
  const retryBackoffMs = config.retry?.backoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
  const sleep = config.retry?.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));

  const ogmiosHttp = createHttpTransport({
    provider: `${name}:ogmios`,
    baseUrl: ogmiosUrl,
    fetcher,
    timeoutMs,
    retryAttempts: 1,
    retryBackoffMs,
    sleep,
  });

  const kupoHttp = createHttpTransport({
    provider: `${name}:kupo`,
    baseUrl: kupoUrl,
    fetcher,
    timeoutMs,
    retryAttempts,
    retryBackoffMs,
    sleep,
  });

  let rpcSeq = 0;

  async function ogmiosRpc(
    method: string,
    params: Record<string, unknown> = {},
    stage: ProviderDiagnostic['stage'] = 'identity'
  ): Promise<unknown> {
    const id = ++rpcSeq;
    const raw = parseRecord(
      await ogmiosHttp.requestJson('', {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ jsonrpc: '2.0', method, params, id }),
        retryGet: false,
        stage,
      }),
      `ogmios:${method}`
    );
    if (raw.jsonrpc !== '2.0' || raw.id !== id) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Ogmios ${method} JSON-RPC envelope mismatch`, true);
    }
    if (raw.error !== undefined && raw.error !== null) {
      const errObj = parseRecord(raw.error, 'ogmios.error');
      const msg = typeof errObj.message === 'string' ? scrubProviderSecret(errObj.message) : method;
      throw new ProviderV2Error('UNKNOWN', 'PROVIDER_UNAVAILABLE', `Ogmios ${method} rejected: ${msg}`, true);
    }
    return raw.result;
  }

  async function getOgmiosTip(): Promise<{ slot: string; block: string; height: string }> {
    const raw = parseRecord(await ogmiosRpc('queryNetwork/tip', {}, 'tip'), 'ogmiosTip');
    const slot = parseInt64String(raw.slot, 'ogmiosTip.slot');
    const block = parseHex64(raw.id, 'ogmiosTip.id');
    let height: string;
    if (raw.height !== undefined && raw.height !== null) {
      height = parseInt64String(raw.height, 'ogmiosTip.height');
    } else {
      const hRaw = await ogmiosRpc('queryNetwork/blockHeight', {}, 'tip');
      height = parseInt64String(hRaw, 'ogmiosBlockHeight');
    }
    return { slot, block, height };
  }

  async function verifyKupoSync(ogmiosTip: { slot: string; block: string; height: string }): Promise<{
    slot: string;
    block: string;
  }> {
    const raw = await kupoHttp.requestJson('/checkpoints', { stage: 'tip' });
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new ProviderV2Error('STALE', 'INDEXER_LAGGING', 'Kupo has no synced checkpoints', true);
    }
    let bestSlot = -1n;
    let bestHash = '';
    for (const entry of raw) {
      const cp = parseRecord(entry, 'kupoCheckpoint');
      const slot = BigInt(parseInt64String(cp.slot_no, 'kupoCheckpoint.slot_no'));
      const hash = parseHex64(cp.header_hash, 'kupoCheckpoint.header_hash');
      if (slot > bestSlot) {
        bestSlot = slot;
        bestHash = hash;
      }
    }
    const ogmiosSlot = BigInt(ogmiosTip.slot);
    if (bestSlot === ogmiosSlot && bestHash !== ogmiosTip.block) {
      throw new ProviderV2Error(
        'STALE',
        'TIP_MISMATCH',
        'Kupo checkpoint hash disagrees with Ogmios tip at same slot',
        true
      );
    }
    if (bestSlot > ogmiosSlot) {
      throw new ProviderV2Error(
        'STALE',
        'TIP_DIVERGENCE',
        'Kupo checkpoint slot exceeds Ogmios node tip',
        true
      );
    }
    if (ogmiosSlot - bestSlot > maxIndexerLagSlots) {
      throw new ProviderV2Error(
        'STALE',
        'INDEXER_LAGGING',
        `Kupo lags Ogmios tip by ${(ogmiosSlot - bestSlot).toString()} slots`,
        true
      );
    }
    return { slot: bestSlot.toString(), block: bestHash };
  }

  async function verifyIdentity(nowMs: bigint = clock()): Promise<IdentitySnapshot> {
    const gen = parseRecord(
      await ogmiosRpc('queryNetwork/genesisConfiguration', { era: 'shelley' }, 'identity'),
      'ogmiosGenesis'
    );
    const magic = parseSafeWholeNumber(gen.networkMagic, 'ogmiosGenesis.networkMagic');
    const epochLength = parseSafeWholeNumber(gen.epochLength, 'ogmiosGenesis.epochLength');
    const systemStartMs = parseTimestampMs(gen.startTime, 'ogmiosGenesis.startTime');
    let slotLengthMs: string;
    if (gen.slotLength && typeof gen.slotLength === 'object') {
      const sl = parseRecord(gen.slotLength, 'ogmiosGenesis.slotLength');
      slotLengthMs = parseInt64String(sl.milliseconds, 'ogmiosGenesis.slotLength.milliseconds');
    } else {
      slotLengthMs = (BigInt(parseSafeWholeNumber(gen.slotLength, 'ogmiosGenesis.slotLength')) * 1000n).toString();
    }
    if (gen.genesisHash !== undefined && gen.genesisHash !== null) {
      if (parseHex64(gen.genesisHash, 'ogmiosGenesis.genesisHash') !== profile.genesisHash) {
        throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', `Provider ${name} Ogmios genesisHash mismatch`);
      }
    }
    if (
      magic !== profile.genesis.networkMagic ||
      epochLength !== profile.genesis.epochLength ||
      systemStartMs !== profile.genesis.systemStartMs ||
      slotLengthMs !== profile.genesis.slotLengthMs
    ) {
      throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', `Provider ${name} Ogmios genesis mismatch`);
    }

    const ogTip = await getOgmiosTip();
    await verifyKupoSync(ogTip);

    return {
      provider: name,
      kind: 'ogmios-kupo',
      network: profile.network,
      genesisHash: profile.genesisHash,
      genesis: profile.genesis,
      checkpoint: profile.checkpoint,
      verifiedAtMs: nowMs.toString(),
    };
  }

  async function getTip(nowMs: bigint = clock()): Promise<TipObservation> {
    await verifyIdentity(nowMs);
    const ogTip = await getOgmiosTip();
    await verifyKupoSync(ogTip);
    const epoch = Number(
      (BigInt(ogTip.slot) - BigInt(profile.era.zeroSlot)) / BigInt(profile.genesis.epochLength)
    );
    const slotTimeMs = slotToTimeMs(ogTip.slot, profile.era);
    return {
      provider: name,
      kind: 'ogmios-kupo',
      network: profile.network,
      genesisHash: profile.genesisHash,
      point: { slot: ogTip.slot, block: ogTip.block },
      height: ogTip.height,
      epoch: epoch >= 0 ? epoch : 0,
      blockTimeMs: slotTimeMs,
      slotTimeMs,
      observedAtMs: nowMs.toString(),
    };
  }

  async function parseKupoMatch(raw: unknown): Promise<ProviderUtxo> {
    const row = parseRecord(raw, 'kupoMatch');
    const txHash = parseHex64(row.transaction_id, 'kupoMatch.transaction_id');
    const outputIndex = parseSafeWholeNumber(row.output_index, 'kupoMatch.output_index');
    const address = validateAddress(row.address, 'kupoMatch.address');
    const value = parseRecord(row.value, 'kupoMatch.value');
    const lovelace = parseInt64String(value.coins, 'kupoMatch.value.coins');

    const assetsRaw: Record<string, string> = {};
    if (value.assets !== undefined && value.assets !== null) {
      const assetMap = parseRecord(value.assets, 'kupoMatch.value.assets');
      for (const [unitKey, qtyVal] of Object.entries(assetMap)) {
        const normalized = unitKey.includes('.')
          ? unitKey
          : `${unitKey.slice(0, 56)}.${unitKey.slice(56)}`;
        if (!ASSET_FILTER_DOT_RE.test(normalized)) {
          throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Kupo asset identifier', true);
        }
        assetsRaw[normalized] = parseInt64String(qtyVal, 'kupoMatch.value.assets[]');
      }
    }

    const datumHash =
      row.datum_hash !== null && row.datum_hash !== undefined
        ? parseHex64(row.datum_hash, 'kupoMatch.datum_hash')
        : null;
    let inlineDatumHex = parseInlineHex(row.datum, 'kupoMatch.datum');
    if (!inlineDatumHex && row.datum_type === 'inline' && datumHash) {
      const datumResp = await kupoHttp.requestJson(`/datums/${datumHash}`, { stage: 'utxo' });
      const datumRec = parseRecord(datumResp, 'kupoDatum');
      inlineDatumHex = parseInlineHex(datumRec.datum, 'kupoDatum.datum');
    }
    if (inlineDatumHex && datumHash && hashDatumCborHex(inlineDatumHex) !== datumHash) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Kupo inline datum hash mismatch', true);
    }

    const createdAt = row.created_at ? parseRecord(row.created_at, 'kupoMatch.created_at') : null;
    const block =
      createdAt && createdAt.header_hash ? parseHex64(createdAt.header_hash, 'created_at.header_hash') : null;
    const slot =
      createdAt && createdAt.slot_no !== undefined
        ? parseInt64String(createdAt.slot_no, 'created_at.slot_no')
        : null;
    const referenceScriptHash =
      row.script_hash !== null && row.script_hash !== undefined
        ? (() => {
            if (typeof row.script_hash !== 'string' || (!HEX_56_RE.test(row.script_hash) && !HEX_64_RE.test(row.script_hash))) {
              throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Kupo script_hash', true);
            }
            return row.script_hash;
          })()
        : null;

    return {
      ref: `${txHash}#${outputIndex}`,
      txHash,
      outputIndex,
      address,
      lovelace,
      assets: sortAssets(assetsRaw),
      inlineDatumHex,
      datumHash: datumHash ?? (inlineDatumHex ? hashDatumCborHex(inlineDatumHex) : null),
      referenceScriptHash,
      block,
      slot,
    };
  }

  async function getUtxosAtAddress(address: string, asset?: string): Promise<readonly ProviderUtxo[]> {
    validateAddress(address);
    const filter = normalizeAssetFilter(asset);
    await getTip();
    const raw = await kupoHttp.requestJson(`/matches/${encodeURIComponent(address)}?unspent`, { stage: 'utxo' });
    if (!Array.isArray(raw) || raw.length > 4096) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Kupo address matches response', true);
    }
    const items: ProviderUtxo[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
      const parsed = await parseKupoMatch(entry);
      if (parsed.address !== address || seen.has(parsed.ref)) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Inconsistent Kupo UTxO match', true);
      }
      seen.add(parsed.ref);
      if (filter && !Object.hasOwn(parsed.assets, filter.dotted)) {
        continue;
      }
      items.push(parsed);
    }
    return sortUtxos(items);
  }

  async function resolveUtxos(refs: readonly string[]): Promise<readonly ProviderUtxo[]> {
    if (refs.length === 0 || refs.length > 128 || new Set(refs).size !== refs.length) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Input references must be unique and bounded');
    }
    await getTip();
    const resolved: ProviderUtxo[] = [];
    for (const ref of refs) {
      if (!OUTREF_RE.test(ref)) {
        throw new ProviderV2Error('INVALID', 'INVALID_INPUT', `Invalid outref ${ref}`);
      }
      const [txHash, idx] = ref.split('#');
      const raw = await kupoHttp.requestJson(`/matches/${idx}@${txHash}?unspent`, { stage: 'utxo' });
      if (!Array.isArray(raw) || raw.length !== 1) {
        throw new ProviderV2Error('STALE', 'TIP_STALE', `UTxO ${ref} is spent or absent in Kupo`, true);
      }
      resolved.push(await parseKupoMatch(raw[0]));
    }
    return sortUtxos(resolved);
  }

  async function getProtocolParameters(): Promise<ProviderProtocolParameters> {
    const tip = await getTip();
    const raw = parseRecord(await ogmiosRpc('queryLedgerState/protocolParameters', {}, 'params'), 'ogmiosParams');
    const epochRaw = await ogmiosRpc('queryLedgerState/epoch', {}, 'params');
    const epoch = parseSafeWholeNumber(epochRaw, 'ogmiosEpoch');
    if (epoch !== tip.epoch) {
      throw new ProviderV2Error('STALE', 'TIP_DIVERGENCE', 'Ogmios epoch changed during params read', true);
    }
    const minFeeConstant = parseRecord(raw.minFeeConstant, 'minFeeConstant');
    const minFeeAda = parseRecord(minFeeConstant.ada, 'minFeeConstant.ada');
    const maxTxSizeObj = parseRecord(raw.maxTransactionSize, 'maxTransactionSize');
    const maxValSizeObj = parseRecord(raw.maxValueSize, 'maxValueSize');
    const prices = parseRecord(raw.scriptExecutionPrices, 'scriptExecutionPrices');
    const maxEx = parseRecord(raw.maxExecutionUnitsPerTransaction, 'maxExecutionUnitsPerTransaction');
    const modelsRaw = parseRecord(raw.plutusCostModels, 'plutusCostModels');
    const costModels: Record<string, readonly number[]> = {};
    for (const [k, v] of [['PlutusV1', 'plutus:v1'], ['PlutusV2', 'plutus:v2'], ['PlutusV3', 'plutus:v3']] as const) {
      const arr = modelsRaw[v] ?? modelsRaw[k];
      if (!Array.isArray(arr) || arr.length === 0 || arr.some(x => typeof x !== 'number' || !Number.isSafeInteger(x))) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Missing Ogmios cost model ${k}`, true);
      }
      costModels[k] = [...arr];
    }

    const parseRatio = (val: unknown, field: string): number => {
      if (typeof val === 'number') {
        return parseNonNegativeNumber(val, field);
      }
      if (typeof val === 'string' && /^\d+\/\d+$/.test(val)) {
        const [num, den] = val.split('/').map(Number);
        if (den > 0) {
          return num / den;
        }
      }
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', `Invalid Ogmios rational ${field}`, true);
    };

    const coinsPerUtxoSize = parseInt64String(raw.minUtxoDepositCoefficient, 'minUtxoDepositCoefficient');
    const maxTxSize = parseSafeWholeNumber(maxTxSizeObj.bytes, 'maxTransactionSize.bytes');
    const maxCollateralInputs = parseSafeWholeNumber(raw.maxCollateralInputs, 'maxCollateralInputs');
    if (BigInt(coinsPerUtxoSize) <= 0n || maxTxSize <= 0 || maxCollateralInputs <= 0) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Ogmios protocol parameters contain zero bounds', true);
    }

    return {
      epoch,
      minFeeA: parseSafeWholeNumber(raw.minFeeCoefficient, 'minFeeCoefficient'),
      minFeeB: parseSafeWholeNumber(minFeeAda.lovelace, 'minFeeConstant.ada.lovelace'),
      maxTxSize,
      maxValSize: parseInt64String(maxValSizeObj.bytes, 'maxValueSize.bytes'),
      coinsPerUtxoSize,
      collateralPercent: parseSafeWholeNumber(raw.collateralPercentage, 'collateralPercentage'),
      maxCollateralInputs,
      priceMem: parseRatio(prices.memory, 'scriptExecutionPrices.memory'),
      priceStep: parseRatio(prices.cpu, 'scriptExecutionPrices.cpu'),
      maxTxExMem: parseInt64String(maxEx.memory, 'maxExecutionUnitsPerTransaction.memory'),
      maxTxExSteps: parseInt64String(maxEx.cpu, 'maxExecutionUnitsPerTransaction.cpu'),
      costModels,
    };
  }

  async function observeTx(
    txId: string,
    stateRef?: string,
    validToSlot: string | null = null
  ): Promise<TxObservation> {
    parseHex64(txId, 'txId');
    if (stateRef !== undefined && !OUTREF_RE.test(stateRef)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid stateRef');
    }
    if (validToSlot !== null) {
      parseInt64String(validToSlot, 'validToSlot');
    }
    const tip = await getTip();
    const raw = await kupoHttp.requestJson(`/matches/*@${txId}`, { stage: 'observe' });
    if (!Array.isArray(raw)) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Kupo tx match response', true);
    }
    if (raw.length > 0) {
      const outputs: NormalizedOutput[] = [];
      let txBlock: string | null = null;
      let txSlot: string | null = null;
      let txHeight: bigint | null = null;
      for (const entry of raw) {
        const rec = parseRecord(entry, 'kupoTxOutput');
        const parsed = await parseKupoMatch(rec);
        txBlock = txBlock ?? parsed.block;
        txSlot = txSlot ?? parsed.slot;
        const created = rec.created_at ? parseRecord(rec.created_at, 'created_at') : null;
        if (created && created.block_height !== undefined && created.block_height !== null) {
          txHeight = BigInt(parseInt64String(created.block_height, 'created_at.block_height'));
        }
        outputs.push({
          index: parsed.outputIndex,
          address: parsed.address,
          lovelace: parsed.lovelace,
          assets: parsed.assets,
          inlineDatumHex: parsed.inlineDatumHex,
          datumHash: parsed.datumHash,
          collateral: false,
        });
      }
      outputs.sort((a, b) => a.index - b.index);
      const depth =
        txHeight !== null && BigInt(tip.height) >= txHeight
          ? (BigInt(tip.height) - txHeight + 1n).toString()
          : txBlock === tip.point.block
            ? '1'
            : '1';
      return {
        kind: 'included',
        txId,
        point: tip.point,
        depth,
        txBlock,
        txSlot,
        validContract: true,
        outputs,
      };
    }

    if (stateRef) {
      const [srcHash, srcIdx] = stateRef.split('#');
      const srcRaw = await kupoHttp.requestJson(`/matches/${srcIdx}@${srcHash}`, { stage: 'observe' });
      if (Array.isArray(srcRaw) && srcRaw.length === 1) {
        const row = parseRecord(srcRaw[0], 'kupoSourceMatch');
        if (row.spent_at !== null && row.spent_at !== undefined) {
          return {
            kind: 'conflicting',
            txId,
            point: tip.point,
            depth: '1',
            txBlock: null,
            txSlot: null,
            validContract: null,
            outputs: [],
          };
        }
        if (validToSlot !== null && BigInt(tip.point.slot) >= BigInt(validToSlot)) {
          return {
            kind: 'expiredUnspent',
            txId,
            point: tip.point,
            depth: '1',
            txBlock: null,
            txSlot: null,
            validContract: null,
            outputs: [],
          };
        }
      }
    }

    return {
      kind: 'unseen',
      txId,
      point: tip.point,
      depth: '0',
      txBlock: null,
      txSlot: null,
      validContract: null,
      outputs: [],
    };
  }

  async function evaluateTx(txCborHex: string): Promise<readonly ExUnitEvaluation[]> {
    if (txCborHex.length === 0 || txCborHex.length > 131072 || !EVEN_HEX_RE.test(txCborHex)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid transaction CBOR hex');
    }
    const raw = await ogmiosRpc('evaluateTransaction', { transaction: { cbor: txCborHex } }, 'evaluate');
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 64) {
      throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Ogmios evaluateTransaction result', true);
    }
    return raw.map(entry => {
      const item = parseRecord(entry, 'ogmiosEvalItem');
      const validator = parseRecord(item.validator, 'validator');
      const budget = parseRecord(item.budget, 'budget');
      const purpose = validator.purpose;
      if (typeof purpose !== 'string' || !['spend', 'mint', 'withdraw', 'publish'].includes(purpose)) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Invalid Ogmios validator purpose', true);
      }
      const tagMap: Record<string, ExUnitEvaluation['tag']> = {
        spend: 'SPEND',
        mint: 'MINT',
        withdraw: 'REWARD',
        publish: 'CERT',
      };
      const mem = parseSafeWholeNumber(budget.memory, 'budget.memory');
      const steps = parseSafeWholeNumber(budget.cpu, 'budget.cpu');
      if (mem <= 0 || steps <= 0) {
        throw new ProviderV2Error('UNKNOWN', 'MALFORMED_RESPONSE', 'Zero budget in Ogmios evaluation', true);
      }
      return {
        tag: tagMap[purpose],
        index: parseSafeWholeNumber(validator.index, 'validator.index'),
        mem,
        steps,
      };
    });
  }

  async function submitTx(signedCborHex: string, expectedTxId?: string): Promise<SubmitResult> {
    if (signedCborHex.length === 0 || signedCborHex.length > 131072 || !EVEN_HEX_RE.test(signedCborHex)) {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', 'Invalid signed CBOR transaction');
    }
    if (expectedTxId !== undefined) {
      parseHex64(expectedTxId, 'expectedTxId');
    }
    try {
      await verifyIdentity();
    } catch (err) {
      return {
        outcome: 'NOT_SUBMITTED',
        diagnostic:
          err instanceof ProviderV2Error && err.diagnostic
            ? err.diagnostic
            : {
                provider: name,
                stage: 'identity',
                method: 'POST',
                path: '/',
                kind: 'mismatch',
                reason: err instanceof Error ? scrubProviderSecret(err.message) : 'Identity failed',
                attempts: 1,
              },
      };
    }

    try {
      const raw = parseRecord(
        await ogmiosRpc('submitTransaction', { transaction: { cbor: signedCborHex } }, 'submit'),
        'ogmiosSubmit'
      );
      const txObj = parseRecord(raw.transaction, 'ogmiosSubmit.transaction');
      const id = parseHex64(txObj.id, 'ogmiosSubmit.transaction.id');
      if (expectedTxId !== undefined && id !== expectedTxId) {
        return {
          outcome: 'AMBIGUOUS',
          diagnostic: {
            provider: name,
            stage: 'submit',
            method: 'POST',
            path: '/',
            kind: 'mismatch',
            reason: 'Ogmios submit id differs from expectedTxId',
            attempts: 1,
          },
        };
      }
      return { outcome: 'ACKNOWLEDGED', txId: id };
    } catch (err) {
      if (err instanceof ProviderV2Error && err.diagnostic?.kind === 'http') {
        return { outcome: 'REJECTED', diagnostic: err.diagnostic };
      }
      return {
        outcome: 'AMBIGUOUS',
        diagnostic:
          err instanceof ProviderV2Error && err.diagnostic
            ? err.diagnostic
            : {
                provider: name,
                stage: 'submit',
                method: 'POST',
                path: '/',
                kind: 'network',
                reason: err instanceof Error ? scrubProviderSecret(err.message) : 'Submit ambiguous',
                attempts: 1,
              },
      };
    }
  }

  async function health(nowMs: bigint = clock()): Promise<ProviderHealth> {
    const migration: MigrationStatus = {
      legacy: false,
      migrated: true,
      sunsetAtMs: null,
      expired: false,
      warning: null,
    };
    try {
      const tip = await getTip(nowMs);
      const age = nowMs - BigInt(tip.blockTimeMs);
      const ageMs = age.toString();
      if (age > freshness.maxStaleMs || age < -freshness.maxFutureSkewMs) {
        return {
          ready: false,
          provider: name,
          genesisHash: profile.genesisHash,
          tip,
          ageMs,
          reasonCode: 'TIP_STALE',
          migration,
        };
      }
      return {
        ready: true,
        provider: name,
        genesisHash: profile.genesisHash,
        tip,
        ageMs,
        reasonCode: null,
        migration,
      };
    } catch (err) {
      return {
        ready: false,
        provider: name,
        genesisHash: profile.genesisHash,
        tip: null,
        ageMs: null,
        reasonCode: err instanceof ProviderV2Error ? err.reasonCode : 'PROVIDER_UNAVAILABLE',
        migration,
      };
    }
  }

  return {
    name,
    kind: 'ogmios-kupo',
    role,
    network: profile.network,
    genesisHash: profile.genesisHash,
    endpointKey: `ogmios-kupo:${ogmiosUrl}|${kupoUrl}`,
    capabilities: { submit: true, evaluate: true, utxos: true, txObservation: true },
    migrationStatus: () => ({
      legacy: false,
      migrated: true,
      sunsetAtMs: null,
      expired: false,
      warning: null,
    }),
    verifyIdentity,
    getTip,
    getUtxosAtAddress,
    resolveUtxos,
    getProtocolParameters,
    observeTx,
    evaluateTx,
    submitTx,
    health,
  };
}

export type TipAgreementResult = {
  readonly agreed: boolean;
  readonly stale: boolean;
  readonly confidence: ProviderConfidence;
  readonly genesisHash: string;
  readonly network: ProviderNetwork;
  readonly primaryTip: TipObservation;
  readonly observerTip: TipObservation;
  readonly canonicalPoint: ProviderPoint;
  readonly maxTipAgeMs: string;
  readonly reasonCode: ProviderReasonCode | null;
  readonly message: string | null;
};

export type VerifiedUtxoResult = {
  readonly agreed: boolean;
  readonly confidence: ProviderConfidence;
  readonly point: ProviderPoint;
  readonly utxos: readonly ProviderUtxo[];
  readonly observerUtxos: readonly ProviderUtxo[];
  readonly reasonCode: ProviderReasonCode | null;
};

export type ConfirmedTxResult = {
  readonly status: 'confirmed' | 'pending' | 'reconciliation-required' | 'failed' | 'unseen';
  readonly depth: string;
  readonly point: ProviderPoint;
  readonly agreed: boolean;
  readonly primary: TxObservation;
  readonly observer: TxObservation;
  readonly reasonCode: ProviderReasonCode | null;
};

export type DualObserverConfig = {
  readonly primary: ProviderAdapter;
  readonly observer: ProviderAdapter;
  readonly expectedNetwork: ProviderNetwork;
  readonly expectedGenesisHash: string;
  readonly maxStaleMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly maxTipSlotSkew?: string;
  readonly minConfirmations?: string;
  readonly clock?: () => bigint;
};

function utxosEqual(a: readonly ProviderUtxo[], b: readonly ProviderUtxo[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.ref !== y.ref ||
      x.address !== y.address ||
      x.lovelace !== y.lovelace ||
      x.inlineDatumHex !== y.inlineDatumHex ||
      x.datumHash !== y.datumHash ||
      x.referenceScriptHash !== y.referenceScriptHash
    ) {
      return false;
    }
    const keysX = Object.keys(x.assets);
    const keysY = Object.keys(y.assets);
    if (keysX.length !== keysY.length) {
      return false;
    }
    for (let k = 0; k < keysX.length; k++) {
      const key = keysX[k];
      if (key !== keysY[k] || x.assets[key] !== y.assets[key]) {
        return false;
      }
    }
  }
  return true;
}

function normalizedOutputsEqual(a: readonly NormalizedOutput[], b: readonly NormalizedOutput[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.index !== y.index ||
      x.address !== y.address ||
      x.lovelace !== y.lovelace ||
      x.inlineDatumHex !== y.inlineDatumHex ||
      x.datumHash !== y.datumHash ||
      x.collateral !== y.collateral
    ) {
      return false;
    }
    const kx = Object.keys(x.assets);
    const ky = Object.keys(y.assets);
    if (kx.length !== ky.length || kx.some((key, idx) => key !== ky[idx] || x.assets[key] !== y.assets[key])) {
      return false;
    }
  }
  return true;
}

export type DualProviderHealth = {
  readonly ready: boolean;
  readonly genesisHash: string;
  readonly ageMs: string | null;
  readonly reasonCode: ProviderReasonCode | null;
  readonly agreement: TipAgreementResult | null;
};

function endpointKeysOf(adapter: ProviderAdapter): readonly string[] {
  const raw = (adapter as ProviderAdapter & { readonly memberEndpointKeys?: readonly string[] }).memberEndpointKeys;
  return Array.isArray(raw) && raw.length > 0 ? raw : [adapter.endpointKey];
}

export function createDualObserverProvider(config: DualObserverConfig) {
  const { primary, observer, expectedNetwork, expectedGenesisHash } = config;
  if (!HEX_64_RE.test(expectedGenesisHash)) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'expectedGenesisHash must be 32-byte hex');
  }
  const primaryEndpoints = new Set(endpointKeysOf(primary));
  const observerEndpoints = endpointKeysOf(observer);
  if (
    primary === observer ||
    primary.endpointKey === observer.endpointKey ||
    observerEndpoints.some(ep => primaryEndpoints.has(ep))
  ) {
    throw new ProviderV2Error(
      'INVALID',
      'INVALID_CONFIG',
      'Dual observation requires two independent provider endpoints'
    );
  }
  if (primary.network !== expectedNetwork || observer.network !== expectedNetwork) {
    throw new ProviderV2Error('SCOPE', 'NETWORK_MISMATCH', 'Primary and observer networks must match expectedNetwork');
  }
  if (primary.genesisHash !== expectedGenesisHash || observer.genesisHash !== expectedGenesisHash) {
    throw new ProviderV2Error(
      'SCOPE',
      'GENESIS_MISMATCH',
      'Primary and observer genesis hashes must match expectedGenesisHash'
    );
  }

  const maxStaleMs = BigInt(config.maxStaleMs ?? DEFAULT_MAX_STALE_MS);
  const maxFutureSkewMs = BigInt(config.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS);
  const maxTipSlotSkew = BigInt(parseInt64String(config.maxTipSlotSkew ?? DEFAULT_MAX_TIP_SLOT_SKEW.toString(), 'maxTipSlotSkew'));
  const minConfirmations = BigInt(
    parseInt64String(config.minConfirmations ?? DEFAULT_MIN_CONFIRMATIONS.toString(), 'minConfirmations')
  );
  if (maxStaleMs <= 0n || minConfirmations <= 0n) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'maxStaleMs and minConfirmations must be positive');
  }
  const clock = config.clock ?? (() => BigInt(Date.now()));

  async function verifyAgreement(nowMs: bigint = clock()): Promise<TipAgreementResult> {
    assertNotSunset(primary.migrationStatus(nowMs), primary.name);
    assertNotSunset(observer.migrationStatus(nowMs), observer.name);

    const [pId, oId] = await Promise.all([primary.verifyIdentity(nowMs), observer.verifyIdentity(nowMs)]);
    if (pId.genesisHash !== expectedGenesisHash || oId.genesisHash !== expectedGenesisHash) {
      throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', 'Genesis hash mismatch between independent providers');
    }
    if (
      pId.genesis.networkMagic !== oId.genesis.networkMagic ||
      pId.genesis.systemStartMs !== oId.genesis.systemStartMs ||
      pId.genesis.epochLength !== oId.genesis.epochLength ||
      pId.genesis.slotLengthMs !== oId.genesis.slotLengthMs
    ) {
      throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', 'Genesis parameters differ between primary and observer');
    }
    if (
      pId.checkpoint &&
      oId.checkpoint &&
      (pId.checkpoint.height !== oId.checkpoint.height ||
        pId.checkpoint.hash !== oId.checkpoint.hash ||
        pId.checkpoint.slot !== oId.checkpoint.slot)
    ) {
      throw new ProviderV2Error('SCOPE', 'CHECKPOINT_MISMATCH', 'Checkpoint differs between primary and observer');
    }

    const [primaryTip, observerTip] = await Promise.all([primary.getTip(nowMs), observer.getTip(nowMs)]);
    if (primaryTip.genesisHash !== expectedGenesisHash || observerTip.genesisHash !== expectedGenesisHash) {
      throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', 'Tip genesis hash mismatch');
    }

    const pAge = nowMs - BigInt(primaryTip.blockTimeMs);
    const oAge = nowMs - BigInt(observerTip.blockTimeMs);
    const maxTipAge = pAge > oAge ? pAge : oAge;
    const minTipAge = pAge < oAge ? pAge : oAge;

    const pSlot = BigInt(primaryTip.point.slot);
    const oSlot = BigInt(observerTip.point.slot);
    const slotDiff = pSlot >= oSlot ? pSlot - oSlot : oSlot - pSlot;
    const pHeight = BigInt(primaryTip.height);
    const oHeight = BigInt(observerTip.height);

    let reasonCode: ProviderReasonCode | null = null;
    let message: string | null = null;

    if (
      (pSlot === oSlot && primaryTip.point.block !== observerTip.point.block) ||
      (pHeight === oHeight && primaryTip.point.block !== observerTip.point.block)
    ) {
      reasonCode = 'TIP_MISMATCH';
      message = 'Primary and observer report conflicting block hashes at matching slot/height';
    } else if (slotDiff > maxTipSlotSkew) {
      reasonCode = 'TIP_DIVERGENCE';
      message = `Primary and observer tips diverge by ${slotDiff.toString()} slots`;
    } else if (maxTipAge > maxStaleMs || minTipAge < -maxFutureSkewMs) {
      reasonCode = 'TIP_STALE';
      message = `Tip age ${maxTipAge.toString()}ms exceeds stale ceiling ${maxStaleMs.toString()}ms`;
    }

    const agreed = reasonCode === null;
    const stale = !agreed;
    const canonicalPoint = pSlot <= oSlot ? primaryTip.point : observerTip.point;

    return {
      agreed,
      stale,
      confidence: stale ? 'stale' : 'confirmed',
      genesisHash: expectedGenesisHash,
      network: expectedNetwork,
      primaryTip,
      observerTip,
      canonicalPoint,
      maxTipAgeMs: maxTipAge.toString(),
      reasonCode,
      message,
    };
  }

  async function assertWriteSafe(nowMs: bigint = clock()): Promise<TipAgreementResult> {
    const agreement = await verifyAgreement(nowMs);
    if (!agreement.agreed || agreement.stale || agreement.confidence === 'stale') {
      throw new ProviderV2Error(
        'STALE',
        agreement.reasonCode ?? 'TIP_STALE',
        agreement.message ?? 'Write refused: independent providers are stale or disagreed',
        true
      );
    }
    return agreement;
  }

  async function getVerifiedUtxos(
    address: string,
    asset?: string,
    options: { readonly strictWrite?: boolean; readonly nowMs?: bigint } = {}
  ): Promise<VerifiedUtxoResult> {
    const nowMs = options.nowMs ?? clock();
    const agreement = options.strictWrite ? await assertWriteSafe(nowMs) : await verifyAgreement(nowMs);
    const [primaryUtxos, observerUtxos] = await Promise.all([
      primary.getUtxosAtAddress(address, asset),
      observer.getUtxosAtAddress(address, asset),
    ]);
    const matching = utxosEqual(primaryUtxos, observerUtxos);
    if (!matching && options.strictWrite) {
      throw new ProviderV2Error(
        'STALE',
        'UTXO_MISMATCH',
        'Write refused: primary and observer UTxO views diverge',
        true
      );
    }
    return {
      agreed: agreement.agreed && matching,
      confidence: !matching || agreement.stale ? 'stale' : agreement.confidence,
      point: agreement.canonicalPoint,
      utxos: primaryUtxos,
      observerUtxos,
      reasonCode: !matching ? 'UTXO_MISMATCH' : agreement.reasonCode,
    };
  }

  async function resolveVerifiedUtxos(
    refs: readonly string[],
    options: { readonly strictWrite?: boolean; readonly nowMs?: bigint } = {}
  ): Promise<readonly ProviderUtxo[]> {
    const strictWrite = options.strictWrite ?? true;
    const nowMs = options.nowMs ?? clock();
    if (strictWrite) {
      await assertWriteSafe(nowMs);
    } else {
      await verifyAgreement(nowMs);
    }
    const [pUtxos, oUtxos] = await Promise.all([primary.resolveUtxos(refs), observer.resolveUtxos(refs)]);
    if (!utxosEqual(pUtxos, oUtxos)) {
      throw new ProviderV2Error(
        'STALE',
        'UTXO_MISMATCH',
        'Primary and observer resolved different UTxO sets',
        true
      );
    }
    return pUtxos;
  }

  async function observeConfirmedTx(
    txId: string,
    stateRef?: string,
    validToSlot: string | null = null,
    nowMs: bigint = clock()
  ): Promise<ConfirmedTxResult> {
    const [agreement, primaryObs, observerObs] = await Promise.all([
      verifyAgreement(nowMs),
      primary.observeTx(txId, stateRef, validToSlot),
      observer.observeTx(txId, stateRef, validToSlot),
    ]);

    if (primaryObs.kind === 'conflicting' || observerObs.kind === 'conflicting') {
      return {
        status: 'reconciliation-required',
        depth: '0',
        point: agreement.canonicalPoint,
        agreed: false,
        primary: primaryObs,
        observer: observerObs,
        reasonCode: 'TIP_MISMATCH',
      };
    }

    if (primaryObs.kind === 'included' && observerObs.kind === 'included') {
      const sameInclusion =
        primaryObs.txBlock === observerObs.txBlock &&
        primaryObs.txSlot === observerObs.txSlot &&
        primaryObs.validContract === observerObs.validContract &&
        normalizedOutputsEqual(primaryObs.outputs, observerObs.outputs);

      if (!sameInclusion) {
        return {
          status: 'reconciliation-required',
          depth: '0',
          point: agreement.canonicalPoint,
          agreed: false,
          primary: primaryObs,
          observer: observerObs,
          reasonCode: 'TIP_MISMATCH',
        };
      }

      const dP = BigInt(primaryObs.depth);
      const dO = BigInt(observerObs.depth);
      const minDepth = dP < dO ? dP : dO;

      if (primaryObs.validContract === false && minDepth >= minConfirmations && agreement.agreed) {
        return {
          status: 'failed',
          depth: minDepth.toString(),
          point: agreement.canonicalPoint,
          agreed: true,
          primary: primaryObs,
          observer: observerObs,
          reasonCode: null,
        };
      }

      if (minDepth >= minConfirmations && agreement.agreed && !agreement.stale) {
        return {
          status: 'confirmed',
          depth: minDepth.toString(),
          point: agreement.canonicalPoint,
          agreed: true,
          primary: primaryObs,
          observer: observerObs,
          reasonCode: null,
        };
      }

      return {
        status: 'pending',
        depth: minDepth.toString(),
        point: agreement.canonicalPoint,
        agreed: agreement.agreed,
        primary: primaryObs,
        observer: observerObs,
        reasonCode: agreement.reasonCode,
      };
    }

    if (primaryObs.kind === 'expiredUnspent' && observerObs.kind === 'expiredUnspent') {
      return {
        status: 'failed',
        depth: '1',
        point: agreement.canonicalPoint,
        agreed: agreement.agreed,
        primary: primaryObs,
        observer: observerObs,
        reasonCode: null,
      };
    }

    if (primaryObs.kind === 'included' || observerObs.kind === 'included' || primaryObs.kind === 'inMempool' || observerObs.kind === 'inMempool') {
      return {
        status: 'pending',
        depth: '0',
        point: agreement.canonicalPoint,
        agreed: false,
        primary: primaryObs,
        observer: observerObs,
        reasonCode: agreement.reasonCode,
      };
    }

    return {
      status: 'unseen',
      depth: '0',
      point: agreement.canonicalPoint,
      agreed: agreement.agreed,
      primary: primaryObs,
      observer: observerObs,
      reasonCode: agreement.reasonCode,
    };
  }

  async function submitVerifiedTx(
    signedCborHex: string,
    expectedTxId?: string,
    nowMs: bigint = clock()
  ): Promise<SubmitResult> {
    await assertWriteSafe(nowMs);
    if (!primary.submitTx) {
      throw new ProviderV2Error('UNKNOWN', 'PROVIDER_UNAVAILABLE', `Primary provider ${primary.name} cannot submit transactions`, false);
    }
    return primary.submitTx(signedCborHex, expectedTxId);
  }

  async function health(nowMs: bigint = clock()): Promise<DualProviderHealth> {
    try {
      const agreement = await verifyAgreement(nowMs);
      return {
        ready: agreement.agreed && !agreement.stale,
        genesisHash: expectedGenesisHash,
        ageMs: agreement.maxTipAgeMs,
        reasonCode: agreement.reasonCode,
        agreement,
      };
    } catch (err) {
      return {
        ready: false,
        genesisHash: expectedGenesisHash,
        ageMs: null,
        reasonCode: err instanceof ProviderV2Error ? err.reasonCode : 'PROVIDER_UNAVAILABLE',
        agreement: null,
      };
    }
  }

  async function getProtocolParameters(nowMs: bigint = clock()): Promise<ProviderProtocolParameters> {
    await assertWriteSafe(nowMs);
    return primary.getProtocolParameters();
  }

  async function evaluateTx(
    txCborHex: string,
    nowMs: bigint = clock()
  ): Promise<readonly ExUnitEvaluation[]> {
    await assertWriteSafe(nowMs);
    if (primary.evaluateTx) {
      return primary.evaluateTx(txCborHex);
    }
    if (observer.evaluateTx) {
      return observer.evaluateTx(txCborHex);
    }
    throw new ProviderV2Error(
      'UNKNOWN',
      'PROVIDER_UNAVAILABLE',
      'Neither primary nor observer supports script evaluation',
      false
    );
  }

  return {
    primary,
    observer,
    verifyAgreement,
    assertWriteSafe,
    getVerifiedUtxos,
    resolveVerifiedUtxos,
    observeConfirmedTx,
    submitVerifiedTx,
    getProtocolParameters,
    evaluateTx,
    health,
  };
}

export type ReadinessProbeResult = {
  readonly ready: boolean;
  readonly genesisHash: string;
  readonly reasonCode?: ProviderReasonCode | null;
};

export type ReadinessSnapshot = {
  readonly ready: boolean;
  readonly mode: 'live' | 'cached' | 'fail_closed';
  readonly cached: boolean;
  readonly cacheAgeMs: number | null;
  readonly maxCacheAgeMs: number;
  readonly timeoutMs: number;
  readonly writeAllowed: boolean;
  readonly reasonCode: ProviderReasonCode | null;
  readonly advisory: string | null;
};

export type ReadinessGuardOptions = {
  readonly expectedGenesisHash: string;
  readonly probe: () => Promise<ReadinessProbeResult>;
  readonly writeCheck: (nowMs: bigint) => Promise<TipAgreementResult>;
  readonly signerStatus?: (() => Promise<{ readonly state: string }>) | null;
  readonly timeoutMs?: number;
  readonly maxCacheAgeMs?: number;
  readonly nowMs?: () => number;
  readonly wallClockMs?: () => bigint;
  readonly onChange?: (snapshot: ReadinessSnapshot) => void;
};

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), timeoutMs);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function createProviderReadiness(options: ReadinessGuardOptions) {
  if (!HEX_64_RE.test(options.expectedGenesisHash)) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'expectedGenesisHash must be 32-byte hex');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  const maxCacheAgeMs = options.maxCacheAgeMs ?? DEFAULT_READINESS_CACHE_MAX_AGE_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'timeoutMs must be positive');
  }
  if (
    !Number.isSafeInteger(maxCacheAgeMs) ||
    maxCacheAgeMs < 0 ||
    maxCacheAgeMs > DEFAULT_READINESS_CACHE_MAX_AGE_MS
  ) {
    throw new ProviderV2Error(
      'INVALID',
      'INVALID_CONFIG',
      `maxCacheAgeMs must be within 0..${DEFAULT_READINESS_CACHE_MAX_AGE_MS}`
    );
  }

  const nowMs = options.nowMs ?? (() => performance.now());
  const wallClockMs = options.wallClockMs ?? (() => BigInt(Date.now()));

  type ProbeAttempt = {
    readonly promise: Promise<{ ok: true } | { ok: false; reasonCode: ProviderReasonCode }>;
    readonly state: { timedOut: boolean };
  };

  let inflight: ProbeAttempt | null = null;
  let lastGoodAtMs: number | null = null;
  let lastSignature: string | null = null;

  function emit(snapshot: ReadinessSnapshot): ReadinessSnapshot {
    const signature = `${snapshot.ready}|${snapshot.mode}|${snapshot.reasonCode ?? ''}|${snapshot.writeAllowed}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      options.onChange?.(snapshot);
    }
    return snapshot;
  }

  function clearInflightIfState(state: { timedOut: boolean }): void {
    if (inflight?.state === state) {
      inflight = null;
    }
  }

  function runSingleflightProbe(): ProbeAttempt {
    if (inflight) {
      return inflight;
    }
    const state = { timedOut: false };
    const promise = (async (): Promise<{ ok: true } | { ok: false; reasonCode: ProviderReasonCode }> => {
      try {
        const res = await options.probe();
        if (state.timedOut) {
          return { ok: false, reasonCode: 'PROVIDER_TIMEOUT' };
        }
        if (res.genesisHash !== options.expectedGenesisHash) {
          lastGoodAtMs = null;
          return { ok: false, reasonCode: 'GENESIS_MISMATCH' };
        }
        if (res.ready !== true) {
          lastGoodAtMs = null;
          return { ok: false, reasonCode: res.reasonCode ?? 'PROVIDER_UNAVAILABLE' };
        }
        lastGoodAtMs = nowMs();
        return { ok: true };
      } catch (err) {
        if (state.timedOut) {
          return { ok: false, reasonCode: 'PROVIDER_TIMEOUT' };
        }
        lastGoodAtMs = null;
        return {
          ok: false,
          reasonCode: err instanceof ProviderV2Error ? err.reasonCode : 'PROVIDER_UNAVAILABLE',
        };
      } finally {
        clearInflightIfState(state);
      }
    })();
    const attempt: ProbeAttempt = { promise, state };
    inflight = attempt;
    return attempt;
  }

  async function checkSignerLive(): Promise<ProviderReasonCode | null> {
    if (!options.signerStatus) {
      return null;
    }
    try {
      const status = await withTimeout(
        options.signerStatus(),
        Math.min(timeoutMs, 5000),
        () => new ProviderV2Error('STALE', 'SIGNER_UNAVAILABLE', 'Signer status check timed out', true)
      );
      if (status.state === 'READY') {
        return null;
      }
      return status.state === 'UNAVAILABLE' || status.state === 'OFFLINE'
        ? 'SIGNER_UNAVAILABLE'
        : 'SIGNER_BUSY';
    } catch {
      return 'SIGNER_UNAVAILABLE';
    }
  }

  async function checkReadiness(): Promise<ReadinessSnapshot> {
    const signerPromise = checkSignerLive();
    let probeTimedOut = false;
    let probeOutcome: { ok: true } | { ok: false; reasonCode: ProviderReasonCode };
    const probeAttempt = runSingleflightProbe();

    try {
      probeOutcome = await withTimeout(
        probeAttempt.promise,
        timeoutMs,
        () => new ProviderV2Error('STALE', 'PROVIDER_TIMEOUT', 'Provider readiness probe timed out', true)
      );
    } catch {
      probeTimedOut = true;
      probeAttempt.state.timedOut = true;
      if (inflight?.state === probeAttempt.state) {
        inflight = null;
      }
      probeOutcome = { ok: false, reasonCode: 'PROVIDER_TIMEOUT' };
    }

    const signerReason = await signerPromise;

    if (!probeTimedOut && probeOutcome.ok) {
      if (signerReason) {
        return emit({
          ready: false,
          mode: 'live',
          cached: false,
          cacheAgeMs: 0,
          maxCacheAgeMs,
          timeoutMs,
          writeAllowed: false,
          reasonCode: signerReason,
          advisory: null,
        });
      }
      return emit({
        ready: true,
        mode: 'live',
        cached: false,
        cacheAgeMs: 0,
        maxCacheAgeMs,
        timeoutMs,
        writeAllowed: true,
        reasonCode: null,
        advisory: null,
      });
    }

    if (probeTimedOut && lastGoodAtMs !== null) {
      const age = nowMs() - lastGoodAtMs;
      if (age >= 0 && age <= maxCacheAgeMs) {
        if (signerReason) {
          return emit({
            ready: false,
            mode: 'cached',
            cached: true,
            cacheAgeMs: age,
            maxCacheAgeMs,
            timeoutMs,
            writeAllowed: false,
            reasonCode: signerReason,
            advisory: 'PROVIDER_TIMEOUT_USING_CACHE',
          });
        }
        return emit({
          ready: true,
          mode: 'cached',
          cached: true,
          cacheAgeMs: age,
          maxCacheAgeMs,
          timeoutMs,
          writeAllowed: false,
          reasonCode: null,
          advisory: 'PROVIDER_TIMEOUT_USING_CACHE',
        });
      }
      lastGoodAtMs = null;
      return emit({
        ready: false,
        mode: 'fail_closed',
        cached: false,
        cacheAgeMs: age,
        maxCacheAgeMs,
        timeoutMs,
        writeAllowed: false,
        reasonCode: 'PROVIDER_TIMEOUT',
        advisory: 'READINESS_CACHE_EXPIRED',
      });
    }

    return emit({
      ready: false,
      mode: 'fail_closed',
      cached: false,
      cacheAgeMs: null,
      maxCacheAgeMs,
      timeoutMs,
      writeAllowed: false,
      reasonCode: probeOutcome.ok ? signerReason : probeOutcome.reasonCode,
      advisory: null,
    });
  }

  // Never uses the 60s readiness cache: state-mutating paths must pass live dual verification.
  async function verifyWriteReady(nowWallMs: bigint = wallClockMs()): Promise<TipAgreementResult> {
    const signerReason = await checkSignerLive();
    if (signerReason) {
      throw new ProviderV2Error(
        'STALE',
        signerReason,
        `Write refused: signer status is ${signerReason}`,
        true
      );
    }

    const result = await withTimeout(
      options.writeCheck(nowWallMs),
      timeoutMs,
      () =>
        new ProviderV2Error(
          'STALE',
          'PROVIDER_TIMEOUT',
          'Write readiness check timed out (readiness cache is never valid for writes)',
          true
        )
    );

    if (!result.agreed || result.stale || result.confidence === 'stale') {
      throw new ProviderV2Error(
        'STALE',
        result.reasonCode ?? 'TIP_STALE',
        result.message ?? 'Write refused: chain tip is stale or unverified',
        true
      );
    }

    return result;
  }

  function clearCache(): void {
    lastGoodAtMs = null;
    if (inflight) {
      inflight.state.timedOut = true;
      inflight = null;
    }
  }

  return {
    checkReadiness,
    verifyWriteReady,
    clearCache,
  };
}

export type FailoverEvent = {
  readonly atMs: string;
  readonly fromProvider: string;
  readonly toProvider: string | null;
  readonly op: string;
  readonly reasonCode: ProviderReasonCode;
  readonly message: string;
};

export type FailoverAdapterConfig = {
  readonly name?: string;
  readonly primary: ProviderAdapter;
  readonly fallbacks: readonly ProviderAdapter[];
  readonly cooldownMs?: number;
  readonly clock?: () => bigint;
};

export type FailoverProviderAdapter = ProviderAdapter & {
  readonly memberEndpointKeys: readonly string[];
  activeAdapter(nowMs?: bigint): ProviderAdapter;
  failoverHistory(): readonly FailoverEvent[];
};

const FAILOVER_ELIGIBLE_REASONS = new Set<ProviderReasonCode>([
  'PROVIDER_SUNSET',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
  'TIP_STALE',
  'INDEXER_LAGGING',
]);

export function createFailoverProviderAdapter(config: FailoverAdapterConfig): FailoverProviderAdapter {
  const candidates = [config.primary, ...config.fallbacks];
  if (candidates.length < 2) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Failover adapter requires at least one fallback');
  }
  const seenKeys = new Set<string>();
  for (const cand of candidates) {
    if (cand.network !== config.primary.network) {
      throw new ProviderV2Error('SCOPE', 'NETWORK_MISMATCH', 'All failover candidates must share the same network');
    }
    if (cand.genesisHash !== config.primary.genesisHash) {
      throw new ProviderV2Error('SCOPE', 'GENESIS_MISMATCH', 'All failover candidates must share the same genesisHash');
    }
    for (const ep of endpointKeysOf(cand)) {
      if (seenKeys.has(ep)) {
        throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'Failover candidates must have distinct endpoints');
      }
      seenKeys.add(ep);
    }
  }

  const cooldownMs = BigInt(config.cooldownMs ?? 30_000);
  if (cooldownMs < 0n) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'cooldownMs must be non-negative');
  }
  const clock = config.clock ?? (() => BigInt(Date.now()));
  const cooldownUntil = new Map<string, bigint>();
  const events: FailoverEvent[] = [];

  function orderedCandidates(nowMs: bigint): ProviderAdapter[] {
    const active: ProviderAdapter[] = [];
    const cooling: ProviderAdapter[] = [];
    for (const cand of candidates) {
      if (cand.migrationStatus(nowMs).expired) {
        continue;
      }
      const until = cooldownUntil.get(cand.endpointKey);
      if (until !== undefined && nowMs < until) {
        cooling.push(cand);
      } else {
        active.push(cand);
      }
    }
    return active.length > 0 ? [...active, ...cooling] : cooling;
  }

  function activeAdapter(nowMs: bigint = clock()): ProviderAdapter {
    const list = orderedCandidates(nowMs);
    return list[0] ?? candidates[candidates.length - 1];
  }

  function recordFailover(
    nowMs: bigint,
    from: ProviderAdapter,
    to: ProviderAdapter | null,
    op: string,
    reasonCode: ProviderReasonCode,
    message: string
  ): void {
    if (events.length >= 128) {
      events.shift();
    }
    events.push({
      atMs: nowMs.toString(),
      fromProvider: from.name,
      toProvider: to?.name ?? null,
      op,
      reasonCode,
      message: scrubProviderSecret(message),
    });
  }

  async function withFailover<T>(
    op: string,
    fn: (adapter: ProviderAdapter) => Promise<T>,
    filter: (adapter: ProviderAdapter) => boolean = () => true,
    nowMs: bigint = clock()
  ): Promise<T> {
    const list = orderedCandidates(nowMs).filter(filter);
    if (list.length === 0) {
      throw new ProviderV2Error(
        'STALE',
        'PROVIDER_SUNSET',
        'No non-expired provider candidate remains available',
        false
      );
    }
    let lastErr: unknown;
    for (let i = 0; i < list.length; i++) {
      const cand = list[i];
      const next = list[i + 1] ?? null;
      try {
        const res = await fn(cand);
        cooldownUntil.delete(cand.endpointKey);
        return res;
      } catch (err) {
        lastErr = err;
        const pErr = err instanceof ProviderV2Error ? err : null;
        if (pErr && !FAILOVER_ELIGIBLE_REASONS.has(pErr.reasonCode)) {
          throw pErr;
        }
        const reason: ProviderReasonCode = pErr?.reasonCode ?? 'PROVIDER_UNAVAILABLE';
        if (reason !== 'PROVIDER_SUNSET') {
          cooldownUntil.set(cand.endpointKey, nowMs + cooldownMs);
        }
        recordFailover(
          nowMs,
          cand,
          next,
          op,
          reason,
          err instanceof Error ? err.message : 'Provider call failed'
        );
      }
    }
    if (lastErr instanceof ProviderV2Error) {
      throw lastErr;
    }
    throw new ProviderV2Error('UNKNOWN', 'PROVIDER_UNAVAILABLE', 'All failover providers failed', true);
  }

  const canEvaluate = candidates.some(c => Boolean(c.evaluateTx));
  const canSubmit = candidates.some(c => Boolean(c.submitTx));

  return {
    name: config.name ?? `${config.primary.name}-failover`,
    kind: config.primary.kind,
    role: config.primary.role,
    network: config.primary.network,
    genesisHash: config.primary.genesisHash,
    endpointKey: `failover:${candidates.map(c => c.endpointKey).join('>')}`,
    memberEndpointKeys: Array.from(seenKeys),
    capabilities: {
      submit: canSubmit,
      evaluate: canEvaluate,
      utxos: candidates.some(c => c.capabilities.utxos),
      txObservation: candidates.some(c => c.capabilities.txObservation),
    },
    activeAdapter,
    failoverHistory: () => [...events],
    migrationStatus: (nowMs: bigint = clock()) => activeAdapter(nowMs).migrationStatus(nowMs),
    verifyIdentity: (nowMs: bigint = clock()) =>
      withFailover('verifyIdentity', a => a.verifyIdentity(nowMs), () => true, nowMs),
    getTip: (nowMs: bigint = clock()) =>
      withFailover('getTip', a => a.getTip(nowMs), () => true, nowMs),
    getUtxosAtAddress: (address: string, asset?: string) =>
      withFailover('getUtxosAtAddress', a => a.getUtxosAtAddress(address, asset)),
    resolveUtxos: (refs: readonly string[]) =>
      withFailover('resolveUtxos', a => a.resolveUtxos(refs)),
    getProtocolParameters: () =>
      withFailover('getProtocolParameters', a => a.getProtocolParameters()),
    observeTx: (txId: string, stateRef?: string, validToSlot?: string | null) =>
      withFailover('observeTx', a => a.observeTx(txId, stateRef, validToSlot)),
    ...(canEvaluate
      ? {
          evaluateTx: (txCborHex: string) =>
            withFailover(
              'evaluateTx',
              a => a.evaluateTx!(txCborHex),
              a => Boolean(a.evaluateTx)
            ),
        }
      : {}),
    ...(canSubmit
      ? {
          // Single-shot submit: never try another provider once a POST attempt returned ACKNOWLEDGED, REJECTED, or AMBIGUOUS.
          submitTx: async (signedCborHex: string, expectedTxId?: string): Promise<SubmitResult> => {
            const nowMs = clock();
            const list = orderedCandidates(nowMs).filter(a => Boolean(a.submitTx));
            if (list.length === 0) {
              return {
                outcome: 'NOT_SUBMITTED',
                diagnostic: {
                  provider: config.primary.name,
                  stage: 'identity',
                  method: 'GET',
                  path: '/genesis',
                  kind: 'sunset',
                  reason: 'All submit-capable providers are past sunset',
                  attempts: 0,
                },
              };
            }
            let lastResult: SubmitResult | null = null;
            for (let i = 0; i < list.length; i++) {
              const cand = list[i];
              const next = list[i + 1] ?? null;
              const res = await cand.submitTx!(signedCborHex, expectedTxId);
              if (res.outcome !== 'NOT_SUBMITTED') {
                return res;
              }
              lastResult = res;
              cooldownUntil.set(cand.endpointKey, nowMs + cooldownMs);
              recordFailover(
                nowMs,
                cand,
                next,
                'submitTx',
                'PROVIDER_UNAVAILABLE',
                res.diagnostic?.reason ?? 'Pre-submit check failed'
              );
            }
            return (
              lastResult ?? {
                outcome: 'NOT_SUBMITTED',
                diagnostic: {
                  provider: config.primary.name,
                  stage: 'submit',
                  method: 'POST',
                  path: '/tx/submit',
                  kind: 'network',
                  reason: 'No provider accepted pre-submit verification',
                  attempts: 0,
                },
              }
            );
          },
        }
      : {}),
    health: async (nowMs: bigint = clock()): Promise<ProviderHealth> => {
      const list = orderedCandidates(nowMs);
      if (list.length === 0) {
        return config.primary.health(nowMs);
      }
      let lastHealth: ProviderHealth | null = null;
      for (const cand of list) {
        const h = await cand.health(nowMs);
        lastHealth = h;
        if (h.ready) {
          return h;
        }
      }
      return lastHealth!;
    },
  };
}

export type PreprodMigrationProfile =
  | 'legacy-preprod-window'
  | 'legacy-with-failover'
  | 'migrated-blockfrost-koios'
  | 'migrated-blockfrost-with-failover'
  | 'ogmios-kupo-koios'
  | 'ogmios-kupo-with-failover'
  | 'post-sunset-ogmios-kupo'
  | 'post-sunset-koios-dual';

export type PreprodProviderProfileConfig = {
  readonly blockfrost?: {
    readonly baseUrl?: string;
    readonly projectId?: string;
    readonly allowLegacyEndpoint?: boolean;
    readonly sunsetAtMs?: string | null;
    readonly checkpoint?: CheckpointAnchor | null;
    readonly timeoutMs?: number;
    readonly retry?: RetryPolicy;
    readonly fetch?: typeof globalThis.fetch;
  };
  readonly koios?: {
    readonly baseUrl?: string;
    readonly bearerToken?: string;
    readonly checkpoint?: CheckpointAnchor | null;
    readonly timeoutMs?: number;
    readonly retry?: RetryPolicy;
    readonly fetch?: typeof globalThis.fetch;
  };
  readonly ogmiosKupo?: {
    readonly ogmiosUrl: string;
    readonly kupoUrl: string;
    readonly maxIndexerLagSlots?: string;
    readonly checkpoint?: CheckpointAnchor | null;
    readonly timeoutMs?: number;
    readonly retry?: RetryPolicy;
    readonly fetch?: typeof globalThis.fetch;
  };
  readonly secondaryObserver?: ProviderAdapter;
  readonly preferSupported?: boolean;
  readonly maxStaleMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly maxTipSlotSkew?: string;
  readonly minConfirmations?: string;
  readonly readinessTimeoutMs?: number;
  readonly readinessCacheMaxAgeMs?: number;
  readonly signerStatus?: (() => Promise<{ readonly state: string }>) | null;
  readonly clock?: () => bigint;
  readonly nowMs?: () => number;
  readonly onReadinessChange?: (snapshot: ReadinessSnapshot) => void;
};

export function createPreprodProviderRuntime(config: PreprodProviderProfileConfig) {
  const clock = config.clock ?? (() => BigInt(Date.now()));
  const nowBig = clock();
  const maxStaleMs = config.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
  const maxFutureSkewMs = config.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS;

  const koiosAdapter = config.koios
    ? createKoiosV2Adapter({
        name: 'koios-preprod',
        role: 'observer',
        network: 'preprod',
        baseUrl: config.koios.baseUrl ?? DEFAULT_KOIOS_PREPROD_URL,
        bearerToken: config.koios.bearerToken,
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        era: PREPROD_ERA_PROFILE,
        checkpoint: config.koios.checkpoint === null ? undefined : (config.koios.checkpoint ?? PREPROD_CHECKPOINT),
        maxStaleMs,
        maxFutureSkewMs,
        timeoutMs: config.koios.timeoutMs,
        retry: config.koios.retry,
        fetch: config.koios.fetch,
        clock,
      })
    : null;

  const ogmiosKupoAdapter = config.ogmiosKupo
    ? createOgmiosKupoV2Adapter({
        name: 'ogmios-kupo-preprod',
        role: 'primary',
        network: 'preprod',
        ogmiosUrl: config.ogmiosKupo.ogmiosUrl,
        kupoUrl: config.ogmiosKupo.kupoUrl,
        maxIndexerLagSlots: config.ogmiosKupo.maxIndexerLagSlots,
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        era: PREPROD_ERA_PROFILE,
        checkpoint:
          config.ogmiosKupo.checkpoint === null
            ? undefined
            : (config.ogmiosKupo.checkpoint ?? PREPROD_CHECKPOINT),
        maxStaleMs,
        maxFutureSkewMs,
        timeoutMs: config.ogmiosKupo.timeoutMs,
        retry: config.ogmiosKupo.retry,
        fetch: config.ogmiosKupo.fetch,
        clock,
      })
    : null;

  const bfUrl = config.blockfrost?.baseUrl ?? LEGACY_BLOCKFROST_PREPROD_URL;
  const bfMig = config.blockfrost
    ? evaluateProviderMigration(
        {
          kind: 'blockfrost',
          network: 'preprod',
          baseUrl: bfUrl,
          allowLegacyEndpoint: config.blockfrost.allowLegacyEndpoint,
          sunsetAtMs: config.blockfrost.sunsetAtMs,
        },
        nowBig
      )
    : null;

  const bfUsable =
    Boolean(config.blockfrost) &&
    Boolean(bfMig && !bfMig.expired) &&
    (bfUrl.replace(/\/$/, '') !== LEGACY_BLOCKFROST_PREPROD_URL || Boolean(config.blockfrost?.projectId));

  const bfAdapter =
    config.blockfrost && bfUsable
      ? createBlockfrostV2Adapter({
          name: bfMig?.legacy ? 'blockfrost-preprod-legacy' : 'blockfrost-preprod',
          role: 'primary',
          network: 'preprod',
          baseUrl: bfUrl,
          projectId: config.blockfrost.projectId,
          allowLegacyEndpoint: config.blockfrost.allowLegacyEndpoint,
          sunsetAtMs: config.blockfrost.sunsetAtMs,
          genesisHash: PREPROD_GENESIS_HASH,
          genesis: PREPROD_GENESIS_PARAMS,
          era: PREPROD_ERA_PROFILE,
          checkpoint:
            config.blockfrost.checkpoint === null
              ? undefined
              : (config.blockfrost.checkpoint ?? PREPROD_CHECKPOINT),
          maxStaleMs,
          maxFutureSkewMs,
          timeoutMs: config.blockfrost.timeoutMs,
          retry: config.blockfrost.retry,
          fetch: config.blockfrost.fetch,
          clock,
        })
      : null;

  let primary: ProviderAdapter;
  let observer: ProviderAdapter;
  let migrationProfile: PreprodMigrationProfile;

  const explicitObserver =
    config.secondaryObserver && koiosAdapter && config.secondaryObserver.endpointKey !== koiosAdapter.endpointKey
      ? config.secondaryObserver
      : null;

  if (ogmiosKupoAdapter && (koiosAdapter || config.secondaryObserver)) {
    observer = koiosAdapter ?? config.secondaryObserver!;
    if (bfAdapter) {
      if (config.preferSupported) {
        primary = createFailoverProviderAdapter({
          name: 'preprod-supported-primary',
          primary: ogmiosKupoAdapter,
          fallbacks: [bfAdapter],
          clock,
        });
        migrationProfile = 'ogmios-kupo-with-failover';
      } else if (bfMig?.legacy) {
        primary = createFailoverProviderAdapter({
          name: 'preprod-legacy-failover',
          primary: bfAdapter,
          fallbacks: [ogmiosKupoAdapter],
          clock,
        });
        migrationProfile = 'legacy-with-failover';
      } else {
        primary = createFailoverProviderAdapter({
          name: 'preprod-migrated-failover',
          primary: bfAdapter,
          fallbacks: [ogmiosKupoAdapter],
          clock,
        });
        migrationProfile = 'migrated-blockfrost-with-failover';
      }
    } else if (config.blockfrost && bfMig?.expired) {
      primary = ogmiosKupoAdapter;
      migrationProfile = 'post-sunset-ogmios-kupo';
    } else {
      primary = ogmiosKupoAdapter;
      migrationProfile = 'ogmios-kupo-koios';
    }
  } else if (bfAdapter && (koiosAdapter || config.secondaryObserver)) {
    primary = bfAdapter;
    observer = koiosAdapter ?? config.secondaryObserver!;
    migrationProfile = bfMig?.legacy ? 'legacy-preprod-window' : 'migrated-blockfrost-koios';
  } else if (koiosAdapter && explicitObserver) {
    primary = koiosAdapter;
    observer = explicitObserver;
    migrationProfile = 'post-sunset-koios-dual';
  } else if (config.blockfrost && bfMig?.expired) {
    throw new ProviderV2Error(
      'STALE',
      'PROVIDER_SUNSET',
      'Legacy Blockfrost Preprod is past sunset and no supported failover stack (ogmiosKupo, migrated Blockfrost, or dual observer) is configured',
      false
    );
  } else {
    throw new ProviderV2Error(
      'INVALID',
      'INVALID_CONFIG',
      'Preprod runtime requires at least two independent providers (primary + observer)'
    );
  }

  const dual = createDualObserverProvider({
    primary,
    observer,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    maxStaleMs,
    maxFutureSkewMs,
    maxTipSlotSkew: config.maxTipSlotSkew,
    minConfirmations: config.minConfirmations,
    clock,
  });

  const readiness = createProviderReadiness({
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    timeoutMs: config.readinessTimeoutMs,
    maxCacheAgeMs: config.readinessCacheMaxAgeMs,
    signerStatus: config.signerStatus,
    nowMs: config.nowMs,
    wallClockMs: clock,
    onChange: config.onReadinessChange,
    probe: async () => {
      const h = await dual.health(clock());
      return {
        ready: h.ready,
        genesisHash: h.genesisHash,
        reasonCode: h.reasonCode,
      };
    },
    writeCheck: checkNowMs => dual.assertWriteSafe(checkNowMs),
  });

  return {
    network: 'preprod' as const,
    genesisHash: PREPROD_GENESIS_HASH,
    genesisDigest: PREPROD_GENESIS_DIGEST,
    migrationProfile,
    primary,
    observer,
    dual,
    readiness,
    migrationStatus: (atMs: bigint = clock()) => primary.migrationStatus(atMs),
  };
}
