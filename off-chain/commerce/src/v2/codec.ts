import { Buffer } from 'node:buffer';
import type { Draft, Terms, Witness } from '../../../../shared/v2/index.ts';
import {
  assertAmount,
  assertEvenHex,
  assertHex64,
  assertOutRef,
  assertPositiveAmount,
  assertResourceUrl,
  blake2bHex,
  canonicalJson,
  closedObject,
  fail,
  parseJsonStrict,
  sha256Hex,
} from './errors.ts';
import {
  CodecVectorRegistry,
  decodeCardanoAddress,
  requiredCanonicalBlocks,
  type NetworkVector,
} from './mapping.ts';

export const MAX_REQUIRED_HEADER = 16384;
export const MAX_SIGNATURE_HEADER = 65536;
export const MAX_TX_BYTES = 32768;
export const MAX_TX_BASE64 = 43692;
export const MAX_SUPPORT_BYTES = 65536;
export const MAX_QUOTE_TTL_MS = 120_000n;

export type ConfirmationPolicy = {
  readonly l1Confirmations: number;
};

export type X402CardanoExtra = {
  readonly assetTransferMethod: 'default';
  readonly confirmationPolicy: ConfirmationPolicy;
  readonly areFeesSponsored?: false;
};

export type X402PaymentRequirements = {
  readonly scheme: 'exact';
  readonly network: string;
  readonly asset: string;
  readonly amount: string;
  readonly payTo: string;
  readonly maxTimeoutSeconds: number;
  readonly extra: X402CardanoExtra;
};

export type X402ResourceInfo = {
  readonly url: string;
  readonly mimeType?: string;
  readonly description?: string;
};

export type X402PaymentRequired = {
  readonly x402Version: 2;
  readonly resource: X402ResourceInfo;
  readonly accepts: readonly X402PaymentRequirements[];
  readonly extensions?: Readonly<Record<string, unknown>>;
  readonly error?: string;
};

export type X402PaymentPayload = {
  readonly x402Version: 2;
  readonly accepted: X402PaymentRequirements;
  readonly payload: {
    readonly transaction: string;
    readonly nonce: string;
  };
  readonly resource?: X402ResourceInfo;
  readonly extensions?: Readonly<Record<string, unknown>>;
};

export type X402PaymentResponse = {
  readonly success: boolean;
  readonly transaction: string;
  readonly network: string;
  readonly payer?: string;
  readonly errorReason?: string;
  readonly errorMessage?: string;
  readonly extra?: {
    readonly status?: string;
    readonly transactionId?: string;
    readonly confirmations?: number;
  };
};

export type DecodedTransactionInspection = {
  readonly txHash: string;
  readonly networkId?: number;
  readonly ttlSlot?: bigint;
  readonly validityStartSlot?: bigint;
  readonly inputs: readonly string[];
  readonly fee?: bigint;
  readonly sizeBytes?: number;
  readonly vkeyWitnessCount?: number;
  readonly scriptWitnessCount?: number;
  readonly redeemerCount?: number;
  readonly balanceChangingOperations?: readonly string[];
  readonly isValid: boolean;
  readonly signaturesValid: boolean;
  readonly outputs?: ReadonlyArray<{
    readonly address: string;
    readonly coin: bigint;
    readonly assets: Readonly<Record<string, bigint>>;
    readonly serializedSize?: number;
  }>;
};

export type TransactionInspector = (
  transactionBase64: string,
  expectedTxHash?: string
) => Promise<DecodedTransactionInspection>;

export type FacilitatorSupportAssessment = {
  readonly hostedInteroperability: 'supported' | 'unsupported';
  readonly scriptPayer: 'supported' | 'unsupported' | 'unknown';
  readonly fullLedgerValidationHook: 'present' | 'absent' | 'unknown';
  readonly l1ConfirmationsRange: { readonly minimum: number; readonly maximum: number } | null;
};

const CANONICAL_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function encodeBase64Json(value: unknown): string {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  return bytes.toString('base64');
}

export function decodeBase64Json(header: unknown, maxChars: number): unknown {
  if (
    typeof header !== 'string' ||
    header.length === 0 ||
    header.length > maxChars ||
    header.length % 4 !== 0 ||
    !CANONICAL_BASE64_RE.test(header)
  ) {
    fail('INVALID', 'Malformed base64 protocol header');
  }
  const bytes = Buffer.from(header, 'base64');
  if (bytes.toString('base64') !== header) {
    fail('INVALID', 'Non-canonical base64 protocol header');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('INVALID', 'Non-UTF-8 protocol header');
  }
  return parseJsonStrict(text, maxChars, 32);
}

function validateExtra(value: unknown): X402CardanoExtra {
  const extra = closedObject(
    value,
    ['confirmationPolicy'],
    ['assetTransferMethod', 'areFeesSponsored']
  );
  if (extra.assetTransferMethod !== undefined && extra.assetTransferMethod !== 'default') {
    fail('POLICY', 'Only default assetTransferMethod is supported in this profile');
  }
  if (extra.areFeesSponsored !== undefined && extra.areFeesSponsored !== false) {
    fail('POLICY', 'Sponsored Cardano facilitator fees are not supported');
  }
  const policyObj = closedObject(extra.confirmationPolicy, ['l1Confirmations']);
  const l1 = policyObj.l1Confirmations;
  requiredCanonicalBlocks(l1 as number);
  return Object.freeze({
    assetTransferMethod: 'default' as const,
    confirmationPolicy: Object.freeze({ l1Confirmations: l1 as number }),
    ...(extra.areFeesSponsored === false ? { areFeesSponsored: false as const } : {}),
  });
}

export function validateRequirements(
  value: unknown,
  registry: CodecVectorRegistry,
  genesisHash: string
): { requirements: X402PaymentRequirements; networkVector: NetworkVector; requiredBlocks: bigint } {
  const req = closedObject(value, [
    'scheme',
    'network',
    'asset',
    'amount',
    'payTo',
    'maxTimeoutSeconds',
    'extra',
  ]);
  if (req.scheme !== 'exact') {
    fail('POLICY', 'Only exact x402 scheme is supported');
  }
  const networkVector = registry.verifyX402Network(genesisHash, req.network);
  registry.decodeAsset(req.asset);
  const q = assertPositiveAmount(req.amount, 'requirements.amount');
  decodeCardanoAddress(req.payTo, networkVector.addressPrefix);
  const timeout = req.maxTimeoutSeconds;
  if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120) {
    fail('POLICY', 'maxTimeoutSeconds must be an integer in 1..120');
  }
  const extra = validateExtra(req.extra);
  const requiredBlocks = requiredCanonicalBlocks(extra.confirmationPolicy.l1Confirmations);
  const requirements: X402PaymentRequirements = Object.freeze({
    scheme: 'exact',
    network: networkVector.x402Network,
    asset: req.asset as string,
    amount: q,
    payTo: req.payTo as string,
    maxTimeoutSeconds: timeout,
    extra,
  });
  return { requirements, networkVector, requiredBlocks };
}

function validateResourceInfo(
  value: unknown,
  expectedUrl: string | undefined,
  allowLoopbackHttp: boolean
): X402ResourceInfo {
  const res = closedObject(value, ['url'], ['mimeType', 'description', 'serviceName', 'tags', 'iconUrl']);
  const url = assertResourceUrl(res.url, allowLoopbackHttp);
  if (expectedUrl !== undefined && url !== expectedUrl) {
    fail('POLICY', 'Challenge resource URL does not match requested resource');
  }
  if (res.mimeType !== undefined && (typeof res.mimeType !== 'string' || res.mimeType.length > 128)) {
    fail('INVALID', 'Invalid resource mimeType');
  }
  if (res.description !== undefined && (typeof res.description !== 'string' || res.description.length > 256)) {
    fail('INVALID', 'Invalid resource description');
  }
  if (res.serviceName !== undefined || res.tags !== undefined || res.iconUrl !== undefined) {
    fail('INVALID', 'Unexpected resource metadata fields');
  }
  return Object.freeze({
    url,
    ...(res.mimeType !== undefined ? { mimeType: res.mimeType } : {}),
    ...(res.description !== undefined ? { description: res.description } : {}),
  });
}

export type ParsePaymentRequiredOptions = {
  readonly registry: CodecVectorRegistry;
  readonly genesisHash: string;
  readonly expectedResourceUrl?: string;
  readonly expectedPayTo?: string;
  readonly expectedAmount?: string;
  readonly expectedAsset?: string;
  readonly allowLoopbackHttp?: boolean;
};

export async function parsePaymentRequired(
  header: unknown,
  options: ParsePaymentRequiredOptions
): Promise<{
  readonly resource: X402ResourceInfo;
  readonly requirements: X402PaymentRequirements;
  readonly extensions: Readonly<Record<string, unknown>>;
  readonly requiredBlocks: bigint;
}> {
  const allowLoopback = options.allowLoopbackHttp === true;
  const raw = closedObject(
    decodeBase64Json(header, MAX_REQUIRED_HEADER),
    ['x402Version', 'resource', 'accepts'],
    ['extensions', 'error']
  );
  if (raw.x402Version !== 2) {
    fail('INVALID', 'Unsupported x402Version; expected 2');
  }
  if (raw.error !== undefined && (typeof raw.error !== 'string' || raw.error.length > 256)) {
    fail('INVALID', 'Invalid x402 error field');
  }
  if (raw.extensions !== undefined && raw.extensions !== null) {
    closedObject(raw.extensions, []);
  }
  const resource = validateResourceInfo(raw.resource, options.expectedResourceUrl, allowLoopback);
  if (!Array.isArray(raw.accepts) || raw.accepts.length !== 1) {
    fail('INVALID', 'Expected exactly one payment requirement in accepts');
  }
  const validated = validateRequirements(raw.accepts[0], options.registry, options.genesisHash);
  const req = validated.requirements;
  if (options.expectedPayTo !== undefined && req.payTo !== options.expectedPayTo) {
    fail('POLICY', 'Challenge recipient payTo does not match expected merchant');
  }
  if (options.expectedAmount !== undefined && req.amount !== options.expectedAmount) {
    fail('POLICY', 'Challenge amount does not match expected price');
  }
  if (options.expectedAsset !== undefined && req.asset !== options.expectedAsset) {
    fail('POLICY', 'Challenge asset does not match expected asset');
  }

  const { PaymentRequiredSchema } = await import('@x402/core/schemas');
  if (!PaymentRequiredSchema.safeParse(raw).success) {
    fail('INVALID', 'x402 PaymentRequired schema rejected challenge');
  }

  return Object.freeze({
    resource,
    requirements: req,
    extensions: Object.freeze({}),
    requiredBlocks: validated.requiredBlocks,
  });
}

export function validateTermsExpiry(terms: Terms, nowMs: bigint): void {
  const expiry = BigInt(assertPositiveAmount(terms.expiresAtMs, 'terms.expiresAtMs'));
  if (expiry <= nowMs) {
    fail('POLICY', 'Merchant quote has expired');
  }
  if (expiry > nowMs + MAX_QUOTE_TTL_MS) {
    fail('INVALID', 'Merchant quote expiry exceeds 120s profile ceiling');
  }
}

export async function buildPaymentSignaturePayload(
  terms: Terms,
  signedTxBase64: string,
  nonceOutRef: string,
  nowMs: bigint,
  registry: CodecVectorRegistry,
  genesisHash: string
): Promise<X402PaymentPayload> {
  validateTermsExpiry(terms, nowMs);
  const { requirements } = validateRequirements(terms.requirements, registry, genesisHash);
  if (
    typeof signedTxBase64 !== 'string' ||
    signedTxBase64.length === 0 ||
    signedTxBase64.length > MAX_TX_BASE64 ||
    !CANONICAL_BASE64_RE.test(signedTxBase64)
  ) {
    fail('INVALID', 'Invalid base64 transaction payload');
  }
  const txBytes = Buffer.from(signedTxBase64, 'base64');
  if (txBytes.length === 0 || txBytes.length > MAX_TX_BYTES || txBytes.toString('base64') !== signedTxBase64) {
    fail('INVALID', 'Signed transaction exceeds 32 KiB limit or is non-canonical base64');
  }
  const nonce = assertOutRef(nonceOutRef, 'payload.nonce');

  const { ExactCardanoScheme } = await import('@x402/cardano/exact/client');
  const scheme = new ExactCardanoScheme({
    getAddress: () => requirements.payTo,
    buildAndSignPaymentTransaction: async () => ({
      transaction: signedTxBase64,
      nonce,
    }),
  });
  const created = await scheme.createPaymentPayload(2, requirements as never);
  const envelope: X402PaymentPayload = {
    x402Version: 2,
    accepted: requirements,
    payload: {
      transaction: String(created.payload.transaction),
      nonce: String(created.payload.nonce),
    },
  };
  const { PaymentPayloadSchema } = await import('@x402/core/schemas');
  if (!PaymentPayloadSchema.safeParse(envelope).success) {
    fail('INVALID', 'Constructed PaymentPayload failed x402 schema validation');
  }
  return envelope;
}

export async function defaultTransactionInspector(
  transactionBase64: string,
  expectedTxHash?: string
): Promise<DecodedTransactionInspection> {
  const { decodeCardanoTransaction } = await import('@x402/cardano');
  let decoded: ReturnType<typeof decodeCardanoTransaction>;
  try {
    decoded = decodeCardanoTransaction(transactionBase64);
  } catch {
    fail('INVALID', 'Signed Cardano CBOR transaction could not be decoded');
  }
  if (expectedTxHash !== undefined && decoded.txHash !== expectedTxHash) {
    fail('INVALID', 'Decoded transaction hash differs from expected bodyHash');
  }
  return {
    txHash: decoded.txHash,
    networkId: decoded.networkId,
    ttlSlot: decoded.ttlSlot,
    validityStartSlot: decoded.validityStartSlot,
    inputs: decoded.inputs,
    fee: decoded.fee,
    sizeBytes: decoded.sizeBytes,
    vkeyWitnessCount: decoded.vkeyWitnessCount,
    scriptWitnessCount: decoded.scriptWitnessCount,
    redeemerCount: decoded.redeemerCount,
    balanceChangingOperations: decoded.balanceChangingOperations,
    isValid: decoded.isValid,
    signaturesValid: decoded.signaturesValid,
    outputs: decoded.outputs,
  };
}

export function assembleSignedTransaction(draft: Draft, witness: Witness): {
  readonly bodyBytes: Buffer;
  readonly witnessBytes: Buffer;
  readonly signedTxBytes: Buffer;
  readonly signedTxBase64: string;
  readonly txHash: string;
} {
  const bodyHex = assertEvenHex(draft.bodyHex, MAX_TX_BYTES, 'draft.bodyHex');
  const bodyHash = assertHex64(draft.bodyHash, 'draft.bodyHash');
  const witnessBodyHash = assertHex64(witness.bodyHash, 'witness.bodyHash');
  if (witnessBodyHash !== bodyHash) {
    fail('INVALID', 'Witness bodyHash does not match draft bodyHash');
  }
  const witnessHex = assertEvenHex(witness.witnessSetHex, MAX_TX_BYTES, 'witness.witnessSetHex');
  const bodyBytes = Buffer.from(bodyHex, 'hex');
  const witnessBytes = Buffer.from(witnessHex, 'hex');
  if ((bodyBytes[0] & 0xe0) !== 0xa0 || (witnessBytes[0] & 0xe0) !== 0xa0) {
    fail('INVALID', 'Draft body and witnessSet must be CBOR map encodings');
  }
  if (blake2bHex(bodyBytes, 32) !== bodyHash) {
    fail('INVALID', 'Draft bodyHex Blake2b-256 digest does not match draft.bodyHash');
  }
  const signedTxBytes = Buffer.concat([
    Buffer.from([0x84]),
    bodyBytes,
    witnessBytes,
    Buffer.from([0xf5, 0xf6]),
  ]);
  if (signedTxBytes.length > MAX_TX_BYTES) {
    fail('INVALID', 'Assembled signed transaction exceeds 32 KiB limit');
  }
  return {
    bodyBytes,
    witnessBytes,
    signedTxBytes,
    signedTxBase64: signedTxBytes.toString('base64'),
    txHash: bodyHash,
  };
}

export type ParsePaymentSignatureOptions = {
  readonly expectedTerms: Terms;
  readonly registry: CodecVectorRegistry;
  readonly genesisHash: string;
  readonly expectedResourceUrl?: string;
  readonly allowLoopbackHttp?: boolean;
  readonly inspectTransaction?: TransactionInspector;
  readonly expectedTxHash?: string;
};

export async function parsePaymentSignature(
  headerOrObject: unknown,
  options: ParsePaymentSignatureOptions
): Promise<{
  readonly payload: X402PaymentPayload;
  readonly inspection: DecodedTransactionInspection | null;
}> {
  const rawObj =
    typeof headerOrObject === 'string'
      ? decodeBase64Json(headerOrObject, MAX_SIGNATURE_HEADER)
      : headerOrObject;
  const raw = closedObject(rawObj, ['x402Version', 'accepted', 'payload'], ['resource', 'extensions']);
  if (raw.x402Version !== 2) {
    fail('INVALID', 'Unsupported PAYMENT-SIGNATURE x402Version');
  }
  if (raw.extensions !== undefined && raw.extensions !== null) {
    closedObject(raw.extensions, []);
  }
  if (raw.resource !== undefined) {
    validateResourceInfo(
      raw.resource,
      options.expectedResourceUrl ?? options.expectedTerms.resource,
      options.allowLoopbackHttp === true
    );
  }

  const { requirements: acceptedReqs, networkVector } = validateRequirements(
    raw.accepted,
    options.registry,
    options.genesisHash
  );
  const { requirements: expectedReqs } = validateRequirements(
    options.expectedTerms.requirements,
    options.registry,
    options.genesisHash
  );
  if (canonicalJson(acceptedReqs) !== canonicalJson(expectedReqs)) {
    fail('POLICY', 'PAYMENT-SIGNATURE accepted requirements differ from durable quote terms');
  }

  const payloadObj = closedObject(raw.payload, ['transaction', 'nonce']);
  const txB64 = payloadObj.transaction;
  if (
    typeof txB64 !== 'string' ||
    txB64.length === 0 ||
    txB64.length > MAX_TX_BASE64 ||
    !CANONICAL_BASE64_RE.test(txB64)
  ) {
    fail('INVALID', 'Invalid base64 transaction in PAYMENT-SIGNATURE');
  }
  const txBytes = Buffer.from(txB64, 'base64');
  if (txBytes.length === 0 || txBytes.length > MAX_TX_BYTES || txBytes.toString('base64') !== txB64) {
    fail('INVALID', 'Decoded transaction in PAYMENT-SIGNATURE is invalid or exceeds 32 KiB');
  }
  const nonce = assertOutRef(payloadObj.nonce, 'payload.nonce');

  const normalized: X402PaymentPayload = {
    x402Version: 2,
    accepted: expectedReqs,
    payload: {
      transaction: txB64,
      nonce,
    },
  };

  const { PaymentPayloadSchema } = await import('@x402/core/schemas');
  if (!PaymentPayloadSchema.safeParse(normalized).success) {
    fail('INVALID', 'PAYMENT-SIGNATURE failed x402 PaymentPayload schema validation');
  }

  let inspection: DecodedTransactionInspection | null = null;
  if (options.inspectTransaction || options.expectedTxHash) {
    const inspect = options.inspectTransaction ?? defaultTransactionInspector;
    inspection = await inspect(txB64, options.expectedTxHash);
    if (!inspection.isValid || !inspection.signaturesValid) {
      fail('POLICY', 'Transaction failed validity or signature inspection');
    }
    if (inspection.inputs.length === 0 || !inspection.inputs.includes(nonce)) {
      fail('POLICY', 'Transaction inputs do not consume the declared payload nonce outref');
    }
    if (inspection.networkId !== undefined && inspection.networkId !== networkVector.cardanoNetworkId) {
      fail('POLICY', 'Transaction networkId disagrees with approved network vector');
    }
    if (inspection.outputs) {
      const expectedUnit = expectedReqs.asset;
      const expectedQty = BigInt(expectedReqs.amount);
      const matching = inspection.outputs.filter((out) => out.address === expectedReqs.payTo);
      const paid = matching.reduce((acc, out) => {
        if (expectedUnit === 'lovelace') {
          return acc + out.coin;
        }
        if ((out.assets[expectedUnit] ?? 0n) > 0n && out.coin <= 0n) {
          fail('POLICY', 'Native asset output to merchant must carry non-zero min-ADA');
        }
        return acc + (out.assets[expectedUnit] ?? 0n);
      }, 0n);
      if (paid < expectedQty) {
        fail('POLICY', 'Transaction outputs do not satisfy required merchant payment amount');
      }
    }
  }

  return { payload: normalized, inspection };
}

export function encodePaymentResponse(response: X402PaymentResponse): string {
  const checked = parsePaymentResponseObj(response);
  return encodeBase64Json(checked);
}

function parsePaymentResponseObj(value: unknown, expectedNetwork?: string): X402PaymentResponse {
  const obj = closedObject(
    value,
    ['success', 'transaction', 'network'],
    ['payer', 'errorReason', 'errorMessage', 'extra']
  );
  if (typeof obj.success !== 'boolean') {
    fail('INVALID', 'Invalid PAYMENT-RESPONSE success flag');
  }
  if (typeof obj.transaction !== 'string' || !/^(?:[a-f0-9]{64})?$/.test(obj.transaction)) {
    fail('INVALID', 'Invalid PAYMENT-RESPONSE transaction hash');
  }
  if (typeof obj.network !== 'string' || (expectedNetwork !== undefined && obj.network !== expectedNetwork)) {
    fail('POLICY', 'PAYMENT-RESPONSE network mismatch');
  }
  for (const field of ['payer', 'errorReason', 'errorMessage'] as const) {
    if (obj[field] !== undefined && (typeof obj[field] !== 'string' || String(obj[field]).length > 1024)) {
      fail('INVALID', `Invalid PAYMENT-RESPONSE field ${field}`);
    }
  }
  if (obj.extra !== undefined) {
    const extra = closedObject(obj.extra, [], ['status', 'transactionId', 'confirmations']);
    if (extra.transactionId !== undefined && extra.transactionId !== obj.transaction) {
      fail('INVALID', 'PAYMENT-RESPONSE extra.transactionId differs from transaction');
    }
    if (extra.status !== undefined && (typeof extra.status !== 'string' || extra.status.length > 64)) {
      fail('INVALID', 'Invalid PAYMENT-RESPONSE extra.status');
    }
    if (
      extra.confirmations !== undefined &&
      (typeof extra.confirmations !== 'number' || !Number.isSafeInteger(extra.confirmations) || extra.confirmations < -1)
    ) {
      fail('INVALID', 'Invalid PAYMENT-RESPONSE extra.confirmations');
    }
  }
  return obj as X402PaymentResponse;
}

export function parsePaymentResponse(
  header: unknown,
  expectedTxId: string,
  expectedNetwork: string
): X402PaymentResponse {
  const parsed = parsePaymentResponseObj(decodeBase64Json(header, MAX_REQUIRED_HEADER), expectedNetwork);
  if (parsed.success !== true || parsed.transaction !== expectedTxId) {
    fail('POLICY', 'PAYMENT-RESPONSE failed verification or tx mismatch');
  }
  return parsed;
}

export function inspectFacilitatorSupport(
  rawText: string,
  expectedX402Network: string,
  options?: { readonly fullLedgerValidationHook?: 'present' | 'absent' | 'unknown' }
): FacilitatorSupportAssessment {
  if (typeof rawText !== 'string' || Buffer.byteLength(rawText, 'utf8') > MAX_SUPPORT_BYTES) {
    fail('INVALID', 'Facilitator /supported response exceeds 64 KiB limit');
  }
  const body = closedObject(parseJsonStrict(rawText, MAX_SUPPORT_BYTES, 16), ['kinds'], ['extensions', 'signers']);
  if (!Array.isArray(body.kinds) || body.kinds.length > 16) {
    fail('INVALID', 'Invalid facilitator /supported kinds list');
  }
  let matchedRange: { minimum: number; maximum: number } | null = null;
  let scriptTransferAdvertised = false;
  let supported = false;
  for (const item of body.kinds) {
    const kind = closedObject(item, ['x402Version', 'scheme', 'network'], ['extra']);
    if (kind.x402Version !== 2 || kind.scheme !== 'exact' || kind.network !== expectedX402Network) {
      continue;
    }
    const extra = closedObject(kind.extra, ['assetTransferMethods', 'areFeesSponsored', 'l1Confirmations']);
    const l1 = closedObject(extra.l1Confirmations, ['minimum', 'maximum']);
    if (
      !Array.isArray(extra.assetTransferMethods) ||
      extra.assetTransferMethods.length > 8 ||
      !extra.assetTransferMethods.every((m) => typeof m === 'string' && m.length <= 32)
    ) {
      fail('INVALID', 'Invalid facilitator assetTransferMethods');
    }
    if (
      typeof l1.minimum !== 'number' ||
      typeof l1.maximum !== 'number' ||
      !Number.isSafeInteger(l1.minimum) ||
      !Number.isSafeInteger(l1.maximum)
    ) {
      fail('INVALID', 'Invalid facilitator l1Confirmations bounds');
    }
    if (extra.assetTransferMethods.includes('default') && extra.areFeesSponsored === false) {
      supported = true;
      matchedRange = { minimum: l1.minimum, maximum: l1.maximum };
      scriptTransferAdvertised = extra.assetTransferMethods.includes('script');
    }
  }
  return {
    hostedInteroperability: supported ? 'supported' : 'unsupported',
    // Advertising script transfer recipient never proves script-funded payer phase-1 validation.
    scriptPayer: scriptTransferAdvertised ? 'unknown' : 'unsupported',
    fullLedgerValidationHook: options?.fullLedgerValidationHook ?? 'unknown',
    l1ConfirmationsRange: matchedRange,
  };
}

export function assertOrderAmounts(q: string, fee: string, networkFee: string, collateral: string): void {
  assertPositiveAmount(q, 'q');
  assertAmount(fee, 'fee');
  assertAmount(networkFee, 'networkFee');
  assertAmount(collateral, 'collateral');
}

export type FacilitatorInputSnapshot = {
  readonly ref: string;
  readonly exists: boolean;
  readonly address?: string;
  readonly coin?: bigint;
  readonly assets?: Readonly<Record<string, bigint>>;
  readonly isScript?: boolean;
};

export type FacilitatorProtocolParams = {
  readonly minFeeA: bigint;
  readonly minFeeB: bigint;
  readonly maxTxSize?: number;
  readonly coinsPerUtxoByte?: bigint;
};

export type FacilitatorPhase1CheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly detail?: string };

export type FacilitatorLedgerPort = {
  readonly supportedNetworks?: readonly string[];
  getUtxo(ref: string, network: string): Promise<FacilitatorInputSnapshot>;
  getProtocolParameters(network: string): Promise<FacilitatorProtocolParams>;
  getTip(network: string): Promise<{ readonly slot: bigint; readonly nowMs: bigint }>;
  validateFullTransaction?(input: {
    readonly network: string;
    readonly txBase64: string;
    readonly txHash: string;
    readonly inputs: readonly FacilitatorInputSnapshot[];
    readonly hasScriptInput: boolean;
  }): Promise<FacilitatorPhase1CheckResult>;
  submitTransaction(
    network: string,
    txBase64: string,
    txHash: string
  ): Promise<{
    readonly submitted: boolean;
    readonly definitivelyRejected?: boolean;
    readonly reason?: string;
    readonly detail?: string;
  }>;
  getTxStatus?(
    network: string,
    txHash: string
  ): Promise<{
    readonly confirmations: number;
    readonly rejected?: boolean;
  }>;
};

export type FacilitatorClaimStorePort = {
  claimForSettlement(entry: {
    network: string;
    txHash: string;
    txSha256: string;
    reqDigest: string;
    payer: string;
    payTo: string;
    asset: string;
    amount: string;
    nowMs: bigint;
  }): { readonly kind: 'acquired' | 'already-settled' };
  markOutcome(input: {
    network: string;
    txHash: string;
    status: 'submitted' | 'confirmed' | 'rejected' | 'failed';
    errorReason?: string | null;
    nowMs: bigint;
  }): unknown;
  releaseClaim(network: string, txHash: string): void;
};

export type SelfHostedFacilitatorOptions = {
  readonly registry: CodecVectorRegistry;
  readonly genesisHash: string;
  readonly ledger: FacilitatorLedgerPort;
  readonly store: FacilitatorClaimStorePort;
  readonly allowScriptPayer?: boolean;
  readonly allowLoopbackHttp?: boolean;
  readonly nowMs?: () => bigint;
};

export type FacilitatorVerifyResponse = {
  readonly isValid: boolean;
  readonly payer: string;
  readonly invalidReason?: string;
  readonly invalidMessage?: string;
};

export type SelfHostedFacilitator = {
  supported(): {
    readonly kinds: ReadonlyArray<{
      readonly x402Version: 2;
      readonly scheme: 'exact';
      readonly network: string;
      readonly extra: {
        readonly assetTransferMethods: readonly string[];
        readonly areFeesSponsored: false;
        readonly l1Confirmations: { readonly minimum: -1; readonly maximum: 20 };
      };
    }>;
    readonly extensions: readonly string[];
    readonly signers: Readonly<Record<string, unknown>>;
  };
  verify(rawBody: unknown): Promise<FacilitatorVerifyResponse>;
  settle(rawBody: unknown): Promise<X402PaymentResponse>;
};

export function createSelfHostedFacilitator(options: SelfHostedFacilitatorOptions): SelfHostedFacilitator {
  const nowFn = options.nowMs ?? (() => BigInt(Date.now()));
  const allowLoopback = options.allowLoopbackHttp === true;
  const allowScriptPayer = options.allowScriptPayer === true;
  const hasFullHook = typeof options.ledger.validateFullTransaction === 'function';

  const resolveContext = async (rawBody: unknown) => {
    const x402Cardano = await import('@x402/cardano');
    const top = closedObject(rawBody, ['x402Version', 'paymentPayload', 'paymentRequirements']);
    if (top.x402Version !== 2) {
      fail('INVALID', 'Facilitator request requires x402Version=2');
    }
    const { requirements, networkVector } = validateRequirements(
      top.paymentRequirements,
      options.registry,
      options.genesisHash
    );
    if (
      options.ledger.supportedNetworks &&
      !options.ledger.supportedNetworks.includes(requirements.network)
    ) {
      return {
        kind: 'invalid' as const,
        txHash: '',
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_NETWORK_MISMATCH,
        detail: `Network ${requirements.network} not supported by facilitator instance`,
      };
    }

    const rawPayloadObj = closedObject(
      top.paymentPayload,
      ['x402Version', 'accepted', 'payload'],
      ['resource', 'extensions']
    );
    if (rawPayloadObj.x402Version !== 2) {
      return {
        kind: 'invalid' as const,
        txHash: '',
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_INVALID_PAYLOAD,
        detail: 'PaymentPayload x402Version must equal 2',
      };
    }

    let payload: X402PaymentPayload;
    try {
      const parsed = await parsePaymentSignature(rawPayloadObj, {
        expectedTerms: {
          quoteId: '00000000-0000-4000-8000-000000000000',
          resource: 'https://facilitator.local/resource',
          requirements: top.paymentRequirements as Readonly<Record<string, unknown>>,
          expiresAtMs: String(nowFn() + 60_000n),
        },
        registry: options.registry,
        genesisHash: options.genesisHash,
        allowLoopbackHttp: allowLoopback,
      });
      payload = parsed.payload;
    } catch (err) {
      return {
        kind: 'invalid' as const,
        txHash: '',
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_INVALID_PAYLOAD,
        detail: err instanceof Error ? err.message : String(err),
      };
    }

    const cardanoPayload = x402Cardano.decodeCardanoPayload(
      payload.payload as unknown as Record<string, unknown>
    );
    let decoded: ReturnType<typeof x402Cardano.decodeCardanoTransaction>;
    try {
      decoded = x402Cardano.decodeCardanoTransaction(cardanoPayload.transaction);
    } catch (err) {
      return {
        kind: 'invalid' as const,
        txHash: '',
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_TRANSACTION_DECODE_FAILED,
        detail: err instanceof Error ? err.message : String(err),
      };
    }

    if (!decoded.isValid) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_TRANSACTION_PHASE2_INVALID,
        detail: 'Transaction marks script validation flag isValid=false',
      };
    }
    if (decoded.vkeyWitnessCount + decoded.scriptWitnessCount === 0) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_TRANSACTION_UNSIGNED,
        detail: 'Transaction carries no verification or script witnesses',
      };
    }
    if (!decoded.signaturesValid) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_INVALID_SIGNATURE,
        detail: 'Ed25519 signature verification failed on transaction body hash',
      };
    }
    if (decoded.networkId !== undefined && decoded.networkId !== networkVector.cardanoNetworkId) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_NETWORK_ID_MISMATCH,
        detail: `Transaction networkId ${String(decoded.networkId)} disagrees with ${requirements.network}`,
      };
    }
    const nonceLower = cardanoPayload.nonce.toLowerCase();
    if (decoded.inputs.length === 0 || !decoded.inputs.some((ref) => ref.toLowerCase() === nonceLower)) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_NONCE_NOT_IN_INPUTS,
        detail: 'Transaction inputs do not include declared nonce outref',
      };
    }
    if (decoded.balanceChangingOperations.length > 0 && !hasFullHook) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_TRANSACTION_PHASE1_INVALID,
        detail: 'Balance-changing ledger operations require fullLedgerValidationHook',
      };
    }

    const tip = await options.ledger.getTip(requirements.network);
    if (decoded.validityStartSlot !== undefined && decoded.validityStartSlot > tip.slot) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_VALIDITY_NOT_YET_VALID,
        detail: 'Transaction validity start slot is in the future',
      };
    }
    if (decoded.ttlSlot !== undefined) {
      if (decoded.ttlSlot <= tip.slot) {
        return {
          kind: 'invalid' as const,
          txHash: decoded.txHash,
          network: requirements.network,
          payer: '',
          reason: x402Cardano.ERR_TTL_EXPIRED,
          detail: 'Transaction TTL slot has expired',
        };
      }
      const ttlDeltaMs =
        x402Cardano.slotToPosixMs(requirements.network, decoded.ttlSlot) -
        x402Cardano.slotToPosixMs(requirements.network, tip.slot);
      if (ttlDeltaMs > requirements.maxTimeoutSeconds * 1000 + 600_000) {
        return {
          kind: 'invalid' as const,
          txHash: decoded.txHash,
          network: requirements.network,
          payer: '',
          reason: x402Cardano.ERR_TTL_TOO_FAR,
          detail: 'Transaction TTL exceeds quote maxTimeoutSeconds horizon',
        };
      }
    }

    let inputSnapshots: FacilitatorInputSnapshot[];
    let protocolParams: FacilitatorProtocolParams;
    try {
      inputSnapshots = await Promise.all(
        decoded.inputs.map((ref) => options.ledger.getUtxo(ref, requirements.network))
      );
      protocolParams = await options.ledger.getProtocolParameters(requirements.network);
    } catch (err) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_CHAIN_LOOKUP_FAILED,
        detail: err instanceof Error ? err.message : String(err),
      };
    }

    const nonceIdx = decoded.inputs.findIndex((ref) => ref.toLowerCase() === nonceLower);
    const nonceSnapshot = nonceIdx >= 0 ? inputSnapshots[nonceIdx] : undefined;
    const payer = nonceSnapshot?.address ?? '';
    if (!nonceSnapshot?.exists) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_NONCE_NOT_ON_CHAIN,
        detail: 'Nonce UTxO is missing or already spent on ledger',
      };
    }
    if (inputSnapshots.some((snap) => !snap.exists)) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_INPUT_NOT_AVAILABLE,
        detail: 'One or more transaction inputs are not available unspent on ledger',
      };
    }
    if (payer.length === 0) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer: '',
        reason: x402Cardano.ERR_NONCE_NOT_ON_CHAIN,
        detail: 'Unable to resolve payer address from nonce input snapshot',
      };
    }

    const hasScriptInput =
      inputSnapshots.some((snap) => snap.isScript === true) || decoded.scriptWitnessCount > 0;
    if (hasScriptInput && (!allowScriptPayer || !hasFullHook)) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_TRANSACTION_PHASE1_INVALID,
        detail: 'Script-funded payer inputs require allowScriptPayer and fullLedgerValidationHook',
      };
    }

    if (decoded.balanceChangingOperations.length === 0) {
      let inCoin = 0n;
      const inAssets = new Map<string, bigint>();
      for (const snap of inputSnapshots) {
        if (snap.coin === undefined) {
          return {
            kind: 'invalid' as const,
            txHash: decoded.txHash,
            network: requirements.network,
            payer,
            reason: x402Cardano.ERR_INPUT_VALUE_UNAVAILABLE,
            detail: `Missing UTxO value for input ${snap.ref}`,
          };
        }
        inCoin += snap.coin;
        for (const [unit, qty] of Object.entries(snap.assets ?? {})) {
          const norm = unit.toLowerCase();
          inAssets.set(norm, (inAssets.get(norm) ?? 0n) + qty);
        }
      }
      let outCoin = decoded.fee;
      const outAssets = new Map<string, bigint>();
      for (const out of decoded.outputs) {
        outCoin += out.coin;
        for (const [unit, qty] of Object.entries(out.assets)) {
          const norm = unit.toLowerCase();
          outAssets.set(norm, (outAssets.get(norm) ?? 0n) + qty);
        }
      }
      if (inCoin !== outCoin || inAssets.size !== outAssets.size) {
        return {
          kind: 'invalid' as const,
          txHash: decoded.txHash,
          network: requirements.network,
          payer,
          reason: x402Cardano.ERR_VALUE_NOT_CONSERVED,
          detail: 'Transaction phase-1 value conservation check failed',
        };
      }
      for (const [unit, qty] of inAssets.entries()) {
        if (outAssets.get(unit) !== qty) {
          return {
            kind: 'invalid' as const,
            txHash: decoded.txHash,
            network: requirements.network,
            payer,
            reason: x402Cardano.ERR_VALUE_NOT_CONSERVED,
            detail: `Asset ${unit} value conservation failed`,
          };
        }
      }
    }

    const minFee = protocolParams.minFeeA * BigInt(decoded.sizeBytes) + protocolParams.minFeeB;
    if (decoded.fee < minFee) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_FEE_BELOW_MINIMUM,
        detail: `Declared fee ${decoded.fee} below protocol minimum ${minFee}`,
      };
    }
    if (protocolParams.maxTxSize !== undefined && decoded.sizeBytes > protocolParams.maxTxSize) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_TRANSACTION_PHASE1_INVALID,
        detail: `Transaction size ${decoded.sizeBytes} exceeds maxTxSize ${protocolParams.maxTxSize}`,
      };
    }

    if (options.ledger.validateFullTransaction) {
      const fullRes = await options.ledger.validateFullTransaction({
        network: requirements.network,
        txBase64: cardanoPayload.transaction,
        txHash: decoded.txHash,
        inputs: inputSnapshots,
        hasScriptInput,
      });
      if (!fullRes.ok) {
        return {
          kind: 'invalid' as const,
          txHash: decoded.txHash,
          network: requirements.network,
          payer,
          reason: fullRes.reason,
          detail: fullRes.detail ?? 'Full ledger phase-1 transaction validation rejected transaction',
        };
      }
    }

    const requestedAmount = BigInt(requirements.amount);
    const assetKey = requirements.asset.toLowerCase();
    const isLovelace = assetKey === 'lovelace';
    let recipientFound = false;
    let assetFound = false;
    let outputSatisfied = false;
    for (const out of decoded.outputs) {
      if (out.address !== requirements.payTo) continue;
      recipientFound = true;
      const available = isLovelace ? out.coin : out.assets[assetKey];
      if (available === undefined) continue;
      assetFound = true;
      if (available < requestedAmount) continue;
      if (protocolParams.coinsPerUtxoByte !== undefined && out.serializedSize !== undefined) {
        const minUtxo = x402Cardano.minUtxoLovelace(out.serializedSize, protocolParams.coinsPerUtxoByte);
        if (out.coin < minUtxo) {
          return {
            kind: 'invalid' as const,
            txHash: decoded.txHash,
            network: requirements.network,
            payer,
            reason: x402Cardano.ERR_MIN_UTXO_INSUFFICIENT,
            detail: `Recipient output lovelace ${out.coin} below min-UTxO ${minUtxo}`,
          };
        }
      }
      outputSatisfied = true;
      break;
    }

    if (!recipientFound) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_RECIPIENT_MISMATCH,
        detail: 'No transaction output pays the required merchant address',
      };
    }
    if (!assetFound) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_ASSET_MISMATCH,
        detail: 'Merchant output does not carry the quoted asset',
      };
    }
    if (!outputSatisfied) {
      return {
        kind: 'invalid' as const,
        txHash: decoded.txHash,
        network: requirements.network,
        payer,
        reason: x402Cardano.ERR_AMOUNT_INSUFFICIENT,
        detail: 'Merchant output carries less than quoted quantity',
      };
    }

    return {
      kind: 'valid' as const,
      txHash: decoded.txHash,
      txBase64: cardanoPayload.transaction,
      network: requirements.network,
      payer,
      requirements,
    };
  };

  return {
    supported() {
      const vectors = options.registry
        .approvedVectors()
        .filter((v) => !options.ledger.supportedNetworks || options.ledger.supportedNetworks.includes(v.x402Network));
      return {
        kinds: vectors.map((vec) => ({
          x402Version: 2 as const,
          scheme: 'exact' as const,
          network: vec.x402Network,
          extra: {
            assetTransferMethods: hasFullHook && allowScriptPayer ? ['default', 'script'] : ['default'],
            areFeesSponsored: false as const,
            l1Confirmations: { minimum: -1 as const, maximum: 20 as const },
          },
        })),
        extensions: [],
        signers: {},
      };
    },

    async verify(rawBody) {
      const res = await resolveContext(rawBody);
      if (res.kind === 'invalid') {
        return {
          isValid: false,
          payer: res.payer,
          invalidReason: res.reason,
          invalidMessage: res.detail,
        };
      }
      return { isValid: true, payer: res.payer };
    },

    async settle(rawBody) {
      const x402Cardano = await import('@x402/cardano');
      const res = await resolveContext(rawBody);
      if (res.kind === 'invalid') {
        return {
          success: false,
          transaction: res.txHash,
          network: res.network,
          payer: res.payer,
          errorReason: res.reason,
          errorMessage: res.detail,
        };
      }
      const txSha256 = sha256Hex(Buffer.from(res.txBase64, 'base64'));
      const reqDigest = sha256Hex(canonicalJson(res.requirements));

      let claimResult: { kind: 'acquired' | 'already-settled' };
      try {
        claimResult = options.store.claimForSettlement({
          network: res.network,
          txHash: res.txHash,
          txSha256,
          reqDigest,
          payer: res.payer,
          payTo: res.requirements.payTo,
          asset: res.requirements.asset,
          amount: res.requirements.amount,
          nowMs: nowFn(),
        });
      } catch (err) {
        return {
          success: false,
          transaction: res.txHash,
          network: res.network,
          payer: res.payer,
          errorReason: x402Cardano.ERR_DUPLICATE_SETTLEMENT,
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }

      if (claimResult.kind === 'already-settled') {
        return {
          success: true,
          transaction: res.txHash,
          network: res.network,
          payer: res.payer,
          extra: {
            status: 'submitted',
            transactionId: res.txHash,
          },
        };
      }

      try {
        const sub = await options.ledger.submitTransaction(res.network, res.txBase64, res.txHash);
        if (sub.submitted) {
          options.store.markOutcome({
            network: res.network,
            txHash: res.txHash,
            status: 'submitted',
            nowMs: nowFn(),
          });
          return {
            success: true,
            transaction: res.txHash,
            network: res.network,
            payer: res.payer,
            extra: {
              status: 'submitted',
              transactionId: res.txHash,
              confirmations: -1,
            },
          };
        }
        const status = sub.definitivelyRejected ? 'rejected' : 'failed';
        options.store.markOutcome({
          network: res.network,
          txHash: res.txHash,
          status,
          errorReason: sub.reason ?? null,
          nowMs: nowFn(),
        });
        return {
          success: false,
          transaction: res.txHash,
          network: res.network,
          payer: res.payer,
          errorReason:
            sub.reason ??
            (sub.definitivelyRejected
              ? x402Cardano.ERR_SETTLEMENT_DEFINITIVELY_REJECTED
              : x402Cardano.ERR_SETTLEMENT_FAILED),
          errorMessage: sub.detail,
        };
      } catch (err) {
        options.store.markOutcome({
          network: res.network,
          txHash: res.txHash,
          status: 'failed',
          errorReason: x402Cardano.ERR_SETTLEMENT_FAILED,
          nowMs: nowFn(),
        });
        return {
          success: false,
          transaction: res.txHash,
          network: res.network,
          payer: res.payer,
          errorReason: x402Cardano.ERR_SETTLEMENT_FAILED,
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}
