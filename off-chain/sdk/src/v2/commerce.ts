import type { Operation, Receipt, Scope, Terms } from '@warppact/contracts-v2';
import {
  WarpPactV2Error,
  canonicalJson,
  contractsV2 as c,
  decodeDeliveredResource,
  evenHex,
  hexHash,
  hexKey,
  invalidInput,
  resourceBlobSchema,
  sha256Hex,
  strictChoice,
  strictObject,
  strictPlainJsonObject,
  strictRecord,
  uuidV4,
  x402PaymentRequiredSchema,
  x402PaymentResponseSchema,
  type DecodedMerchantResource,
  type X402PaymentRequiredV2,
  type X402PaymentRequirementsV2,
  type X402PaymentResponseV2,
} from './codecs.ts';

export const MAX_PAYMENT_REQUIRED_HEADER_BYTES = 16384;
export const MAX_COMMERCE_BODY_BYTES = 1048576;

export type CommerceClientV2Options = {
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly accessToken?: string;
  readonly fetchFn?: typeof fetch;
};

export type PaidResourceResult =
  | {
      readonly status: 'delivered';
      readonly txId: string | null;
      readonly resourceHash: string;
      readonly resource: DecodedMerchantResource;
    }
  | {
      readonly status: 'pending' | 'rejected';
      readonly operation: Operation;
    };

export type OwnerReceiptProof =
  | {
      readonly scheme: 'ed25519';
      readonly nonce: string;
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly nonce: string;
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };

const FORBIDDEN_AGENT_HEADERS = new Set([
  'authorization',
  'x-agent-token',
  'x-principal-token',
  'x-warppact-agent-key',
]);

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

export function assertCommerceOrigin(rawOrigin: string, allowLoopbackHttp = false): string {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    invalidInput();
  }
  const okProto =
    parsed.protocol === 'https:' ||
    (allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
  if (!okProto || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    invalidInput();
  }
  return parsed.origin;
}

export function assertCommerceResourceUrl(rawUrl: string, allowLoopbackHttp = false): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    invalidInput();
  }
  const okProto =
    parsed.protocol === 'https:' ||
    (allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
  if (!okProto || parsed.username || parsed.password || parsed.hash) {
    invalidInput();
  }
  return parsed.href;
}

export function assertNoAgentHeaders(headers?: Readonly<Record<string, string | undefined>>): void {
  if (!headers) return;
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && FORBIDDEN_AGENT_HEADERS.has(k.toLowerCase())) {
      throw new WarpPactV2Error('AUTH');
    }
  }
}

function measureJsonDepth(value: unknown, maxDepth: number, depth = 0): void {
  if (depth > maxDepth) invalidInput();
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) measureJsonDepth(item, maxDepth, depth + 1);
    return;
  }
  for (const v of Object.values(value as Record<string, unknown>)) {
    measureJsonDepth(v, maxDepth, depth + 1);
  }
}

export function parseJsonBounded(text: string, maxBytes: number, maxDepth = 32): unknown {
  if (Buffer.byteLength(text, 'utf8') > maxBytes) invalidInput();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    invalidInput();
  }
  measureJsonDepth(parsed, maxDepth);
  return parsed;
}

export function decodeBase64JsonBounded(
  encoded: string,
  maxBytes = MAX_PAYMENT_REQUIRED_HEADER_BYTES,
): unknown {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > maxBytes * 2) {
    invalidInput();
  }
  const buf = Buffer.from(encoded, 'base64');
  if (buf.length === 0 || buf.length > maxBytes) invalidInput();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    invalidInput();
  }
  return parseJsonBounded(text, maxBytes, 32);
}

export function parsePaymentRequiredHeader(
  headerValue: string | null,
  expected?: {
    readonly resourceUrl?: string;
    readonly network?: string;
    readonly payTo?: string;
    readonly amount?: string;
    readonly asset?: string;
  },
): {
  readonly required: X402PaymentRequiredV2;
  readonly requirements: X402PaymentRequirementsV2;
} {
  if (!headerValue) {
    throw new WarpPactV2Error('POLICY');
  }
  const decoded = decodeBase64JsonBounded(headerValue, MAX_PAYMENT_REQUIRED_HEADER_BYTES);
  const parsed = x402PaymentRequiredSchema(decoded);
  if (expected?.resourceUrl !== undefined && parsed.resource.url !== expected.resourceUrl) {
    throw new WarpPactV2Error('POLICY');
  }
  const req = parsed.accepts.find((item) => {
    if (expected?.network !== undefined && item.network !== expected.network) return false;
    if (expected?.payTo !== undefined && item.payTo !== expected.payTo) return false;
    if (expected?.amount !== undefined && item.amount !== expected.amount) return false;
    if (expected?.asset !== undefined && item.asset !== expected.asset) return false;
    return true;
  });
  if (!req) {
    throw new WarpPactV2Error('POLICY');
  }
  return { required: parsed, requirements: req };
}

export function parsePaymentResponseHeader(
  headerValue: string | null,
  expectedTxId?: string,
  expectedNetwork?: string,
): X402PaymentResponseV2 {
  if (!headerValue) {
    throw new WarpPactV2Error('POLICY');
  }
  const decoded = decodeBase64JsonBounded(headerValue, MAX_PAYMENT_REQUIRED_HEADER_BYTES);
  const parsed = x402PaymentResponseSchema(decoded);
  if (!parsed.success) {
    throw new WarpPactV2Error('POLICY');
  }
  if (expectedTxId !== undefined && parsed.transaction !== expectedTxId) {
    throw new WarpPactV2Error('POLICY');
  }
  if (expectedNetwork !== undefined && parsed.network !== expectedNetwork) {
    throw new WarpPactV2Error('POLICY');
  }
  return parsed;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    await response.body?.cancel().catch(() => {});
    throw new WarpPactV2Error('INVALID');
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new WarpPactV2Error('INVALID');
      }
      chunks.push(next.value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (err instanceof WarpPactV2Error) throw err;
    throw new WarpPactV2Error('UNKNOWN', null, true);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const quoteEnvelopeSchema = strictRecord({
  quote: strictRecord({
    quoteId: uuidV4,
    resource: (x: unknown) => {
      if (typeof x !== 'string' || x.length === 0 || x.length > 2048) invalidInput();
      return x;
    },
    requirements: strictPlainJsonObject,
    expiresAtMs: c.amount,
  }),
});

const merchantOrderResponseSchema = strictRecord({
  operation: c.operation,
  receipt: (x: unknown) => (x === null ? null : c.receipt(x)),
  resourceHash: (x: unknown) => (x === null ? null : hexHash(x)),
  resource: (x: unknown) => (x === null ? null : resourceBlobSchema(x)),
});

const ownerChallengeResponseSchema = strictObject(
  {
    challenge: strictPlainJsonObject,
    messageText: (x: unknown) => (typeof x === 'string' && x.length > 0 ? x : invalidInput()),
    messageHex: evenHex,
    nonce: hexHash,
    expiresAtMs: c.amount,
  },
  {},
);

function parseOwnerProof(proof: unknown): OwnerReceiptProof {
  const obj = strictPlainJsonObject(proof);
  if (obj.scheme === 'ed25519') {
    return strictRecord({
      scheme: strictChoice('ed25519'),
      nonce: hexHash,
      publicKeyHex: evenHex,
      signatureHex: evenHex,
    })(proof);
  }
  if (obj.scheme === 'cip30-cose') {
    return strictRecord({
      scheme: strictChoice('cip30-cose'),
      nonce: hexHash,
      coseKeyHex: evenHex,
      coseSign1Hex: evenHex,
    })(proof);
  }
  invalidInput();
}

const ownerReceiptResponseSchema = strictRecord({
  receipt: c.receipt,
  confirmed: (x: unknown) => (typeof x === 'boolean' ? x : invalidInput()),
  delivery: (x: unknown) => {
    if (x !== 'none' && x !== 'waiting' && x !== 'delivered' && x !== 'disputed') invalidInput();
    return x;
  },
  resourceHash: (x: unknown) => (x === null ? null : hexHash(x)),
  resource: (x: unknown) => (x === null ? null : resourceBlobSchema(x)),
  deliveredHistoryPreserved: (x: unknown) => (typeof x === 'boolean' ? x : invalidInput()),
});

export function createCommerceClientV2(options: CommerceClientV2Options = {}) {
  const allowLoopback = options.allowLoopbackHttp === true;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxBytes = options.maxBytes ?? MAX_COMMERCE_BODY_BYTES;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const accessToken = options.accessToken;

  async function requestMerchant(
    url: string,
    init: RequestInit,
  ): Promise<{ readonly status: number; readonly headers: Headers; readonly body: Uint8Array }> {
    const target = assertCommerceResourceUrl(url, allowLoopback);
    let response: Response;
    try {
      response = await fetchImpl(target, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new WarpPactV2Error('UNKNOWN', null, true);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new WarpPactV2Error('POLICY');
    }
    const body = await readBoundedBytes(response, maxBytes);
    return { status: response.status, headers: response.headers, body };
  }

  function merchantAuthHeaders(): Record<string, string> {
    return accessToken ? { authorization: `Bearer ${accessToken}` } : {};
  }

  return {
    async probeChallenge(
      scopeVal: Scope,
      resourceUrl: string,
      intentKey: string,
      expected?: {
        readonly network?: string;
        readonly payTo?: string;
        readonly amount?: string;
        readonly asset?: string;
      },
    ): Promise<Terms> {
      const checkedScope = c.scope(scopeVal);
      const checkedKey = uuidV4(intentKey);
      const targetUrl = assertCommerceResourceUrl(resourceUrl, allowLoopback);
      const res = await requestMerchant(targetUrl, {
        method: 'GET',
        headers: {
          ...merchantAuthHeaders(),
          'idempotency-key': checkedKey,
          'x-warppact-scope': JSON.stringify(checkedScope),
        },
      });
      if (res.status !== 402) {
        throw new WarpPactV2Error('POLICY');
      }
      const parsedHeader = parsePaymentRequiredHeader(res.headers.get('payment-required'), {
        resourceUrl: targetUrl,
        ...expected,
      });
      const bodyText = new TextDecoder('utf-8', { fatal: true }).decode(res.body);
      const bodyParsed = quoteEnvelopeSchema(parseJsonBounded(bodyText, maxBytes));
      if (bodyParsed.quote.resource !== targetUrl) {
        throw new WarpPactV2Error('POLICY');
      }
      if (canonicalJson(bodyParsed.quote.requirements) !== canonicalJson(parsedHeader.requirements)) {
        throw new WarpPactV2Error('POLICY');
      }
      return {
        quoteId: bodyParsed.quote.quoteId,
        resource: bodyParsed.quote.resource,
        requirements: parsedHeader.requirements as Readonly<Record<string, unknown>>,
        expiresAtMs: bodyParsed.quote.expiresAtMs,
      };
    },

    async fetchPaidResource(input: {
      readonly resourceUrl: string;
      readonly quoteId: string;
      readonly paymentSignature?: string;
      readonly expectedResourceHash?: string;
      readonly expectedTxId?: string;
      readonly expectedNetwork?: string;
    }): Promise<PaidResourceResult> {
      const targetUrl = assertCommerceResourceUrl(input.resourceUrl, allowLoopback);
      const quoteId = uuidV4(input.quoteId);
      const expectedHash =
        input.expectedResourceHash !== undefined ? hexHash(input.expectedResourceHash) : null;
      const expectedTxId =
        input.expectedTxId !== undefined ? hexHash(input.expectedTxId) : undefined;

      const headers: Record<string, string> = {
        ...merchantAuthHeaders(),
        'x-warppact-quote-id': quoteId,
      };
      if (input.paymentSignature !== undefined) {
        if (
          typeof input.paymentSignature !== 'string' ||
          input.paymentSignature.length === 0 ||
          input.paymentSignature.length > 65536
        ) {
          invalidInput();
        }
        headers['payment-signature'] = input.paymentSignature;
      }

      const res = await requestMerchant(targetUrl, { method: 'GET', headers });

      if (res.status === 200) {
        const payRespHeader = res.headers.get('payment-response');
        let txId: string | null = expectedTxId ?? null;
        if (payRespHeader !== null) {
          const parsedResp = parsePaymentResponseHeader(
            payRespHeader,
            expectedTxId,
            input.expectedNetwork,
          );
          txId = parsedResp.transaction || txId;
        }
        const hashHeader = res.headers.get('x-warppact-resource-hash');
        const actualHash = await sha256Hex(res.body);
        if (hashHeader !== null) {
          const checkedHeaderHash = hexHash(hashHeader);
          if (actualHash !== checkedHeaderHash) {
            throw new WarpPactV2Error('INVALID');
          }
        }
        if (expectedHash !== null && actualHash !== expectedHash) {
          throw new WarpPactV2Error('INVALID');
        }
        const mediaType =
          res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
        const resource = await decodeDeliveredResource(
          { mediaType, bodyBase64: Buffer.from(res.body).toString('base64') },
          expectedHash ?? actualHash,
        );
        return {
          status: 'delivered',
          txId,
          resourceHash: actualHash,
          resource,
        };
      }

      if (res.status === 202 || res.status === 403 || res.status === 422) {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(res.body);
        const raw = strictRecord({ operation: c.operation })(parseJsonBounded(text, maxBytes));
        return {
          status: res.status === 202 ? 'pending' : 'rejected',
          operation: raw.operation,
        };
      }

      throw new WarpPactV2Error('UNKNOWN', null, true);
    },

    async submitMerchantOrder(input: {
      readonly origin: string;
      readonly quoteId: string;
      readonly txHash: string;
      readonly signedTxBase64?: string;
    }): Promise<{
      readonly operation: Operation;
      readonly receipt: Receipt | null;
      readonly resourceHash: string | null;
      readonly resource: DecodedMerchantResource | null;
    }> {
      const origin = assertCommerceOrigin(input.origin, allowLoopback);
      const quoteId = uuidV4(input.quoteId);
      const tx = hexHash(input.txHash);
      const orderUrl = new URL(`/merchant/orders/${quoteId}`, origin).href;
      const postBody =
        input.signedTxBase64 !== undefined
          ? JSON.stringify({ tx, signedTxBase64: input.signedTxBase64 })
          : JSON.stringify({ tx });

      const postRes = await requestMerchant(orderUrl, {
        method: 'POST',
        headers: {
          ...merchantAuthHeaders(),
          'content-type': 'application/json',
        },
        body: postBody,
      });
      if (![200, 202, 403].includes(postRes.status)) {
        throw new WarpPactV2Error('UNKNOWN', null, true);
      }

      const getRes = await requestMerchant(orderUrl, {
        method: 'GET',
        headers: merchantAuthHeaders(),
      });
      if (getRes.status !== 200) {
        throw new WarpPactV2Error('UNKNOWN', null, true);
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(getRes.body);
      const parsed = merchantOrderResponseSchema(parseJsonBounded(text, maxBytes));
      const decodedResource =
        parsed.resource !== null
          ? await decodeDeliveredResource(
              parsed.resource,
              parsed.resourceHash ?? parsed.receipt?.resourceHash ?? null,
            )
          : null;
      return {
        operation: parsed.operation,
        receipt: parsed.receipt,
        resourceHash: parsed.resourceHash,
        resource: decodedResource,
      };
    },

    async requestOwnerReceiptChallenge(input: {
      readonly origin: string;
      readonly scope: Scope;
      readonly ownerKeyHash: string;
      readonly headers?: Readonly<Record<string, string | undefined>>;
    }) {
      assertNoAgentHeaders(input.headers);
      const origin = assertCommerceOrigin(input.origin, allowLoopback);
      const checkedScope = c.scope(input.scope);
      const ownerKeyHash = hexKey(input.ownerKeyHash);
      const url = new URL('/owner/receipts/challenge', origin).href;

      const res = await requestMerchant(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin,
          ...(input.headers ?? {}),
        },
        body: JSON.stringify({
          origin,
          scope: checkedScope,
          ownerKeyHash,
        }),
      });
      if (res.status !== 200) {
        throw new WarpPactV2Error(res.status === 403 ? 'SCOPE' : 'AUTH');
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(res.body);
      return ownerChallengeResponseSchema(parseJsonBounded(text, maxBytes));
    },

    async fetchOwnerReceipt(input: {
      readonly origin: string;
      readonly network: string;
      readonly quoteId: string;
      readonly proof: OwnerReceiptProof;
      readonly headers?: Readonly<Record<string, string | undefined>>;
    }) {
      assertNoAgentHeaders(input.headers);
      const origin = assertCommerceOrigin(input.origin, allowLoopback);
      const network = hexHash(input.network);
      const quoteId = uuidV4(input.quoteId);
      const proof = parseOwnerProof(input.proof);
      const url = new URL(`/owner/receipts/${quoteId}`, origin).href;

      const res = await requestMerchant(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin,
          ...(input.headers ?? {}),
        },
        body: JSON.stringify({
          origin,
          network,
          proof,
        }),
      });
      if (res.status !== 200) {
        throw new WarpPactV2Error(
          res.status === 403 ? 'SCOPE' : res.status === 404 ? 'ABSENT' : 'AUTH',
        );
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(res.body);
      const parsed = ownerReceiptResponseSchema(parseJsonBounded(text, maxBytes));
      const decodedResource =
        parsed.resource !== null
          ? await decodeDeliveredResource(
              parsed.resource,
              parsed.resourceHash ?? parsed.receipt.resourceHash,
            )
          : null;
      return {
        receipt: parsed.receipt,
        confirmed: parsed.confirmed,
        delivery: parsed.delivery,
        resourceHash: parsed.resourceHash,
        resource: decodedResource,
        deliveredHistoryPreserved: parsed.deliveredHistoryPreserved,
      };
    },
  };
}

export type CommerceClientV2 = ReturnType<typeof createCommerceClientV2>;
