import { createServer, type IncomingMessage, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Operation, Scope, Terms } from '../../../../shared/v2/index.ts';
import {
  buildPaymentSignaturePayload,
  decodeBase64Json,
  encodeBase64Json,
  encodePaymentResponse,
  inspectFacilitatorSupport,
  MAX_SIGNATURE_HEADER,
  parsePaymentRequired,
  parsePaymentResponse,
  type FacilitatorSupportAssessment,
  type X402PaymentPayload,
  type X402PaymentRequirements,
} from './codec.ts';
import {
  assertHex56,
  assertHex64,
  assertOrigin,
  assertResourceUrl,
  assertScope,
  assertUuid4,
  canonicalJson,
  closedObject,
  CommerceError,
  fail,
  FAILURE_HTTP_STATUS,
  parseJsonStrict,
  sha256Hex,
} from './errors.ts';
import { requiredCanonicalBlocks, type CodecVectorRegistry } from './mapping.ts';
import type { ChainObserver, CommerceMerchant, FacilitatorPort } from './merchant.ts';
import type { OwnerChallengeProof, OwnerReceiptResponse } from './owner-auth.ts';
import { validateResourceBlob, type ResourceBlob } from './store.ts';

export async function requestBounded(
  url: string,
  init: RequestInit = {},
  options?: {
    readonly maxBytes?: number;
    readonly timeoutMs?: number;
    readonly allowLoopbackHttp?: boolean;
  }
): Promise<{ readonly status: number; readonly headers: Headers; readonly body: Buffer }> {
  const maxBytes = options?.maxBytes ?? 65536;
  const timeoutMs = options?.timeoutMs ?? 10000;
  const target = assertResourceUrl(url, options?.allowLoopbackHttp === true);

  let response: Response;
  try {
    response = await fetch(target, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof CommerceError) throw err;
    fail('UNKNOWN', 'Commerce HTTP transport unavailable', null, true);
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    fail('POLICY', 'Commerce HTTP redirect refused');
  }

  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    await response.body?.cancel().catch(() => {});
    fail('INVALID', 'Commerce HTTP response exceeds declared size limit');
  }

  const reader = response.body?.getReader();
  if (!reader) {
    fail('UNKNOWN', 'Empty commerce HTTP response body', null, true);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.length;
      if (total > maxBytes) {
        fail('INVALID', 'Commerce HTTP response stream exceeds size limit');
      }
      chunks.push(next.value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (err instanceof CommerceError) throw err;
    fail('UNKNOWN', 'Commerce HTTP stream interrupted', null, true);
  }

  return {
    status: response.status,
    headers: response.headers,
    body: Buffer.concat(chunks),
  };
}

function decodeUtf8Json(bytes: Uint8Array, maxBytes = 65536): unknown {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('INVALID', 'Invalid UTF-8 JSON body');
  }
  return parseJsonStrict(text, maxBytes, 32);
}

const DETERMINISTIC_VERIFY_REFUSAL_RE =
  /^(?:unsupported_scheme|network_mismatch|invalid_exact_cardano_(?:payload|requirements)(?:_[a-z0-9_]+)?)$/;
const TRANSIENT_VERIFY_SUFFIX_RE = /(?:unavailable|lookup_failed|verification_error)$/;

export function createFacilitatorHttpClient(options: {
  readonly profile: 'x402-hosted' | 'x402-self-hosted';
  readonly endpoint: string;
  readonly expectedX402Network: string;
  readonly fullLedgerValidationHook?: boolean;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
}): FacilitatorPort & {
  readonly profile: 'x402-hosted' | 'x402-self-hosted';
  supported(): Promise<FacilitatorSupportAssessment>;
} {
  const baseUrl = assertResourceUrl(options.endpoint, options.allowLoopbackHttp === true);
  const timeoutMs = options.timeoutMs ?? 10000;
  const allowLoopback = options.allowLoopbackHttp === true;

  if (options.profile === 'x402-self-hosted' && options.fullLedgerValidationHook !== true) {
    fail('POLICY', 'Self-hosted facilitator requires verified full ledger validation hook');
  }

  const postEnvelope = async (
    path: '/verify' | '/settle',
    payload: X402PaymentPayload,
    requirements: X402PaymentRequirements
  ): Promise<unknown> => {
    const body = JSON.stringify({
      x402Version: 2,
      paymentPayload: payload,
      paymentRequirements: requirements,
    });
    if (Buffer.byteLength(body, 'utf8') > 98304) {
      fail('INVALID', 'Facilitator envelope exceeds 96 KiB limit');
    }
    const res = await requestBounded(
      new URL(path, baseUrl).href,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      },
      { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
    );
    if (res.status !== 200) {
      fail('UNKNOWN', `Facilitator returned HTTP ${res.status}`, null, true);
    }
    if (res.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      fail('INVALID', 'Facilitator response must be application/json');
    }
    return decodeUtf8Json(res.body);
  };

  return {
    profile: options.profile,

    async supported() {
      const res = await requestBounded(
        new URL('/supported', baseUrl).href,
        { method: 'GET' },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (res.status !== 200) {
        fail('UNKNOWN', `Facilitator /supported returned HTTP ${res.status}`, null, true);
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(res.body);
      return inspectFacilitatorSupport(text, options.expectedX402Network, {
        fullLedgerValidationHook:
          options.profile === 'x402-self-hosted'
            ? options.fullLedgerValidationHook
              ? 'present'
              : 'absent'
            : 'unknown',
      });
    },

    async verify(payload, requirements) {
      const raw = closedObject(
        await postEnvelope('/verify', payload, requirements),
        ['isValid'],
        ['payer', 'invalidReason', 'invalidMessage']
      );
      if (typeof raw.isValid !== 'boolean') {
        fail('INVALID', 'Facilitator verify isValid must be boolean');
      }
      for (const k of ['payer', 'invalidReason', 'invalidMessage'] as const) {
        if (raw[k] !== undefined && (typeof raw[k] !== 'string' || String(raw[k]).length > 1024)) {
          fail('INVALID', `Facilitator verify field ${k} invalid`);
        }
      }
      if (raw.isValid === true) {
        if (raw.invalidReason !== undefined) {
          return { status: 'unknown', invalidReason: String(raw.invalidReason) };
        }
        return { status: 'valid' };
      }
      const reason = typeof raw.invalidReason === 'string' ? raw.invalidReason : '';
      if (
        reason &&
        !TRANSIENT_VERIFY_SUFFIX_RE.test(reason) &&
        DETERMINISTIC_VERIFY_REFUSAL_RE.test(reason)
      ) {
        return { status: 'rejected', invalidReason: reason };
      }
      return { status: 'unknown', invalidReason: reason || 'verification_unknown' };
    },

    async settle(payload, requirements) {
      const raw = closedObject(
        await postEnvelope('/settle', payload, requirements),
        ['success', 'transaction', 'network'],
        ['payer', 'errorReason', 'errorMessage', 'extra']
      );
      if (typeof raw.success !== 'boolean') {
        fail('INVALID', 'Facilitator settle success must be boolean');
      }
      if (typeof raw.transaction !== 'string' || !/^(?:[a-f0-9]{64})?$/.test(raw.transaction)) {
        fail('INVALID', 'Facilitator settle transaction hash malformed');
      }
      if (raw.network !== options.expectedX402Network) {
        fail('POLICY', 'Facilitator settle network mismatch');
      }
      const reason = typeof raw.errorReason === 'string' ? raw.errorReason : undefined;
      if (raw.success) {
        return {
          status: 'submitted',
          txId: raw.transaction || null,
          reason,
        };
      }
      if (reason === 'settlement_pending') {
        return { status: 'pending', txId: raw.transaction || null, reason };
      }
      if (reason === 'exact_cardano_settlement_definitively_rejected') {
        return { status: 'rejected', txId: raw.transaction || null, reason };
      }
      return { status: 'unknown', txId: raw.transaction || null, reason };
    },
  };
}

async function readIncomingBody(req: IncomingMessage, maxBytes = 65536): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      fail('INVALID', 'HTTP request body exceeds limit');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function checkNoDuplicateHeaders(req: IncomingMessage, names: readonly string[]): void {
  const lower = new Set(names.map((n) => n.toLowerCase()));
  const counts = new Map<string, number>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (lower.has(name)) {
      const next = (counts.get(name) ?? 0) + 1;
      if (next > 1) {
        fail('INVALID', `Duplicate sensitive header: ${name}`);
      }
      counts.set(name, next);
    }
  }
}

export type MerchantServerOptions = {
  readonly resourcePath: string;
  readonly accessToken?: string;
  readonly defaultScope?: Scope;
  readonly allowLoopbackHttp?: boolean;
};

export function createMerchantHttpServer(
  merchant: CommerceMerchant,
  options: MerchantServerOptions
): Server {
  const resourcePath = options.resourcePath.startsWith('/') ? options.resourcePath : `/${options.resourcePath}`;
  const allowLoopback = options.allowLoopbackHttp === true;
  if (options.accessToken !== undefined) {
    if (
      typeof options.accessToken !== 'string' ||
      options.accessToken.length < 32 ||
      options.accessToken.length > 256 ||
      !/^[\x21-\x7e]+$/.test(options.accessToken)
    ) {
      fail('INVALID', 'Invalid merchant accessToken configuration');
    }
  }
  const expectedBearer = options.accessToken ? Buffer.from(`Bearer ${options.accessToken}`, 'utf8') : null;

  const server = createServer(
    { maxHeaderSize: 98304, headersTimeout: 5000, requestTimeout: 10000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.setHeader('Connection', 'close');

      const sendJson = (status: number, body: unknown): void => {
        const bytes = Buffer.from(JSON.stringify(body), 'utf8');
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': bytes.length,
        });
        res.end(bytes);
      };

      try {
        const addr = server.address();
        const host = addr && typeof addr !== 'string' ? `127.0.0.1:${addr.port}` : '';
        const protocol = allowLoopback ? 'http' : 'https';
        const serverOrigin = `${protocol}://${host}`;
        if (!host || req.headers.host !== host) {
          fail('SCOPE', 'Host header mismatch');
        }

        checkNoDuplicateHeaders(req, [
          'authorization',
          'payment-signature',
          'idempotency-key',
          'x-warppact-quote-id',
          'x-warppact-scope',
          'origin',
        ]);

        const urlPath = (req.url ?? '/').split('?')[0];

        // Owner receipt challenge & lookup routes: strictly isolated from agent credentials.
        if (urlPath === '/owner/receipts/challenge' && req.method === 'POST') {
          if (req.headers.origin !== undefined && req.headers.origin !== serverOrigin) {
            fail('SCOPE', 'Origin mismatch on owner challenge endpoint');
          }
          const body = closedObject(
            decodeUtf8Json(await readIncomingBody(req)),
            ['scope', 'ownerKeyHash'],
            ['origin']
          );
          const reqOrigin = body.origin !== undefined ? assertOrigin(body.origin, allowLoopback) : serverOrigin;
          if (reqOrigin !== serverOrigin) {
            fail('SCOPE', 'Requested origin differs from server origin');
          }
          const issued = merchant.issueOwnerReceiptChallenge({
            origin: reqOrigin,
            scope: assertScope(body.scope),
            ownerKeyHash: assertHex56(body.ownerKeyHash, 'ownerKeyHash'),
            headers: req.headers,
          });
          sendJson(200, issued);
          return;
        }

        const ownerReceiptMatch = /^\/owner\/receipts\/([0-9a-f-]{36})$/.exec(urlPath);
        if (ownerReceiptMatch && req.method === 'POST') {
          if (req.headers.origin !== undefined && req.headers.origin !== serverOrigin) {
            fail('SCOPE', 'Origin mismatch on owner receipt endpoint');
          }
          const body = closedObject(
            decodeUtf8Json(await readIncomingBody(req)),
            ['network', 'proof'],
            ['origin']
          );
          const reqOrigin = body.origin !== undefined ? assertOrigin(body.origin, allowLoopback) : serverOrigin;
          if (reqOrigin !== serverOrigin) {
            fail('SCOPE', 'Requested origin differs from server origin');
          }
          const result = await merchant.lookupOwnerReceipt({
            origin: reqOrigin,
            network: assertHex64(body.network, 'network'),
            quoteId: assertUuid4(ownerReceiptMatch[1], 'quoteId'),
            proof: body.proof as OwnerChallengeProof,
            headers: req.headers,
          });
          sendJson(200, result);
          return;
        }

        // Agent / merchant routes reject untrusted browser Origin headers and enforce paired bearer token.
        if (req.headers.origin !== undefined) {
          fail('SCOPE', 'Browser origin refused on agent commerce route');
        }
        if (expectedBearer) {
          const authBuf = Buffer.from(
            typeof req.headers.authorization === 'string' ? req.headers.authorization : '',
            'utf8'
          );
          if (authBuf.length !== expectedBearer.length || !timingSafeEqual(authBuf, expectedBearer)) {
            fail('AUTH', 'Merchant bearer credential required');
          }
        }

        // Merchant-operated profile route: POST /merchant/orders/{id} {tx} and GET readback.
        const merchantOrderMatch = /^\/merchant\/orders\/([0-9a-f-]{36})$/.exec(urlPath);
        if (merchantOrderMatch) {
          const quoteId = assertUuid4(merchantOrderMatch[1], 'quoteId');
          if (req.method === 'POST') {
            const body = closedObject(decodeUtf8Json(await readIncomingBody(req)), ['tx'], ['signedTxBase64']);
            const tx = assertHex64(body.tx, 'tx');
            const signedB64 =
              body.signedTxBase64 !== undefined ? String(body.signedTxBase64) : undefined;
            const { operation, order } = await merchant.submitMerchantOrder(quoteId, tx, signedB64);
            const status =
              operation.status === 'confirmed'
                ? 200
                : operation.status === 'rejected' || operation.status === 'failed'
                  ? 403
                  : 202;
            const delivered =
              operation.status === 'confirmed' && operation.delivery === 'delivered'
                ? merchant.getDeliveredResource(quoteId)
                : null;
            sendJson(status, {
              operation,
              receipt: delivered?.receipt ?? null,
              resourceHash: delivered?.receipt.resourceHash ?? null,
              resource: delivered?.resource ?? null,
            });
            return;
          }
          if (req.method === 'GET') {
            const order = await merchant.reconcile(quoteId);
            const delivered = order.tx ? merchant.getDeliveredResource(quoteId) : null;
            sendJson(200, {
              operation: {
                id: order.opId,
                status: order.status,
                tx: order.tx,
                delivery: order.delivery,
                receiptId: order.tx ? order.receiptId : null,
              } satisfies Operation,
              receipt: delivered?.receipt ?? null,
              resourceHash: delivered?.receipt.resourceHash ?? null,
              resource: delivered?.resource ?? null,
            });
            return;
          }
          fail('INVALID', 'Unsupported method on /merchant/orders');
        }

        if (urlPath === resourcePath && req.method === 'GET') {
          const sigHeader = req.headers['payment-signature'];
          const fullResourceUrl = `${serverOrigin}${resourcePath}`;

          if (sigHeader === undefined) {
            const intentKey = assertUuid4(req.headers['idempotency-key'], 'Idempotency-Key');
            const scopeHeader = req.headers['x-warppact-scope'];
            const scopeVal =
              typeof scopeHeader === 'string'
                ? assertScope(parseJsonStrict(scopeHeader, 4096, 8))
                : options.defaultScope
                  ? assertScope(options.defaultScope)
                  : fail('INVALID', 'Scope header required for merchant quote');

            const terms = await merchant.quote(scopeVal, fullResourceUrl, intentKey);
            res.setHeader(
              'PAYMENT-REQUIRED',
              encodeBase64Json({
                x402Version: 2,
                resource: { url: fullResourceUrl, mimeType: 'application/json' },
                accepts: [terms.requirements],
                extensions: {},
              })
            );
            sendJson(402, { quote: terms });
            return;
          }

          const quoteId = assertUuid4(req.headers['x-warppact-quote-id'], 'X-WarpPact-Quote-Id');
          const { operation, order } = await merchant.payFromPaymentSignature(quoteId, sigHeader);
          if (operation.status === 'confirmed' && operation.delivery === 'delivered') {
            const delivered = merchant.getDeliveredResource(quoteId);
            if (!delivered.resource || !delivered.receipt.resourceHash) {
              fail('UNKNOWN', 'Delivered resource missing after confirmation', operation.id);
            }
            const validated = validateResourceBlob(delivered.resource, delivered.receipt.resourceHash);
            const bodyBytes = Buffer.from(validated.blob.bodyBase64, 'base64');
            const reqObj = order.terms.requirements as unknown as X402PaymentRequirements;
            res.setHeader(
              'PAYMENT-RESPONSE',
              encodePaymentResponse({
                success: true,
                transaction: delivered.receipt.tx,
                network: reqObj.network,
              })
            );
            res.setHeader('X-WarpPact-Resource-Hash', validated.hash);
            res.writeHead(200, {
              'Content-Type': validated.blob.mediaType,
              'Content-Length': bodyBytes.length,
            });
            res.end(bodyBytes);
            return;
          }
          const code = operation.status === 'rejected' || operation.status === 'failed' ? 403 : 202;
          sendJson(code, { operation });
          return;
        }

        fail('ABSENT', 'Unknown merchant endpoint');
      } catch (err) {
        const ce =
          err instanceof CommerceError
            ? err
            : new CommerceError('UNKNOWN', 'Merchant HTTP request failed', null, true);
        if (!res.headersSent) {
          sendJson(FAILURE_HTTP_STATUS[ce.code], { error: ce.toJSON() });
        } else {
          res.destroy();
        }
      }
    }
  );

  return server;
}

export type CommerceHttpClientOptions = {
  readonly registry: CodecVectorRegistry;
  readonly genesisHash: string;
  readonly accessToken?: string;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly observe?: ChainObserver;
  readonly clock?: () => bigint;
};

export function createCommerceHttpClient(options: CommerceHttpClientOptions) {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const allowLoopback = options.allowLoopbackHttp === true;
  const timeoutMs = options.timeoutMs ?? 10000;
  const authHeaders = (): Record<string, string> =>
    options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {};

  return {
    async requestQuote(
      scopeVal: Scope,
      resourceUrl: string,
      intentKey: string,
      expected?: { readonly payTo?: string; readonly amount?: string; readonly asset?: string }
    ): Promise<Terms> {
      const checkedScope = assertScope(scopeVal);
      assertUuid4(intentKey, 'intentKey');
      const targetUrl = assertResourceUrl(resourceUrl, allowLoopback);
      const res = await requestBounded(
        targetUrl,
        {
          method: 'GET',
          headers: {
            ...authHeaders(),
            'Idempotency-Key': intentKey,
            'X-WarpPact-Scope': JSON.stringify(checkedScope),
          },
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (res.status !== 402) {
        fail('POLICY', `Expected HTTP 402 challenge, received ${res.status}`);
      }
      const requiredHeader = res.headers.get('PAYMENT-REQUIRED');
      const parsed = await parsePaymentRequired(requiredHeader, {
        registry: options.registry,
        genesisHash: checkedScope.network,
        expectedResourceUrl: targetUrl,
        expectedPayTo: expected?.payTo,
        expectedAmount: expected?.amount,
        expectedAsset: expected?.asset,
        allowLoopbackHttp: allowLoopback,
      });
      const bodyObj = closedObject(decodeUtf8Json(res.body), ['quote']);
      const quoteObj = closedObject(bodyObj.quote, ['quoteId', 'resource', 'requirements', 'expiresAtMs']);
      assertUuid4(quoteObj.quoteId, 'quote.quoteId');
      if (quoteObj.resource !== targetUrl) {
        fail('POLICY', 'Quote body resource differs from PAYMENT-REQUIRED resource');
      }
      if (canonicalJson(quoteObj.requirements) !== canonicalJson(parsed.requirements)) {
        fail('POLICY', 'Quote body requirements differ from PAYMENT-REQUIRED header');
      }
      return {
        quoteId: quoteObj.quoteId as string,
        resource: quoteObj.resource as string,
        requirements: parsed.requirements as unknown as Readonly<Record<string, unknown>>,
        expiresAtMs: String(quoteObj.expiresAtMs),
      };
    },

    async payHttp402(
      terms: Terms,
      signedTxBase64: string,
      nonceOutRef: string,
      expectedTxId: string,
      optionsOverride?: { readonly replayWithoutExpiryCheck?: boolean }
    ): Promise<
      | {
          readonly status: 'delivered';
          readonly txId: string;
          readonly resourceHash: string;
          readonly resource: ResourceBlob;
        }
      | { readonly status: 'pending' | 'rejected'; readonly operation: Operation }
    > {
      assertHex64(expectedTxId, 'expectedTxId');
      const now = clock();
      const effectiveClock =
        optionsOverride?.replayWithoutExpiryCheck && now >= BigInt(terms.expiresAtMs)
          ? BigInt(terms.expiresAtMs) - 1n
          : now;

      const payload = await buildPaymentSignaturePayload(
        terms,
        signedTxBase64,
        nonceOutRef,
        effectiveClock,
        options.registry,
        options.genesisHash
      );

      const res = await requestBounded(
        terms.resource,
        {
          method: 'GET',
          headers: {
            ...authHeaders(),
            'PAYMENT-SIGNATURE': encodeBase64Json(payload),
            'X-WarpPact-Quote-Id': terms.quoteId,
          },
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );

      if (res.status === 200) {
        const reqObj = terms.requirements as unknown as X402PaymentRequirements;
        const paymentResponse = parsePaymentResponse(
          res.headers.get('PAYMENT-RESPONSE'),
          expectedTxId,
          reqObj.network
        );
        const hashHeader = assertHex64(res.headers.get('X-WarpPact-Resource-Hash'), 'X-WarpPact-Resource-Hash');
        const bodyHash = sha256Hex(res.body);
        if (bodyHash !== hashHeader) {
          fail('INVALID', 'Delivered HTTP body SHA-256 differs from X-WarpPact-Resource-Hash');
        }
        const blob: ResourceBlob = {
          mediaType: res.headers.get('content-type')?.split(';')[0]?.trim() ?? '',
          bodyBase64: res.body.toString('base64'),
        };
        validateResourceBlob(blob, hashHeader);

        // Refuse false HTTP 200 if independent chain observer proves tx unconfirmed.
        if (options.observe) {
          const minDepth = requiredCanonicalBlocks(reqObj.extra.confirmationPolicy.l1Confirmations);
          const obs = await options.observe(paymentResponse.transaction, nonceOutRef);
          if (obs.kind !== 'included' || obs.success !== true || BigInt(obs.depth) < minDepth) {
            fail('POLICY', 'Server returned HTTP 200 before canonical confirmation depth was met');
          }
        }

        return {
          status: 'delivered',
          txId: paymentResponse.transaction,
          resourceHash: hashHeader,
          resource: blob,
        };
      }

      if (res.status === 202 || res.status === 403 || res.status === 422) {
        const body = closedObject(decodeUtf8Json(res.body), ['operation']);
        const op = body.operation as Operation;
        return {
          status: res.status === 202 ? 'pending' : 'rejected',
          operation: op,
        };
      }

      fail('UNKNOWN', `Unexpected HTTP status ${res.status} on x402 payment retry`, null, true);
    },

    async replayByQuote(
      terms: Terms,
      signedTxBase64: string,
      nonceOutRef: string,
      expectedTxId: string
    ) {
      return this.payHttp402(terms, signedTxBase64, nonceOutRef, expectedTxId, {
        replayWithoutExpiryCheck: true,
      });
    },

    async submitMerchantOrderHttp(
      origin: string,
      quoteId: string,
      txHash: string,
      signedTxBase64?: string
    ): Promise<unknown> {
      const base = assertOrigin(origin, allowLoopback);
      const id = assertUuid4(quoteId, 'quoteId');
      const tx = assertHex64(txHash, 'tx');
      const postRes = await requestBounded(
        new URL(`/merchant/orders/${id}`, base).href,
        {
          method: 'POST',
          headers: {
            ...authHeaders(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(signedTxBase64 !== undefined ? { tx, signedTxBase64 } : { tx }),
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (![200, 202, 403].includes(postRes.status)) {
        fail('UNKNOWN', `Unexpected HTTP ${postRes.status} on POST /merchant/orders`, null, true);
      }
      const readRes = await requestBounded(
        new URL(`/merchant/orders/${id}`, base).href,
        {
          method: 'GET',
          headers: authHeaders(),
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (readRes.status !== 200) {
        fail('UNKNOWN', `Unexpected HTTP ${readRes.status} on GET /merchant/orders`, null, true);
      }
      return decodeUtf8Json(readRes.body);
    },

    async fetchOwnerReceiptHttp(input: {
      readonly origin: string;
      readonly scope: Scope;
      readonly ownerKeyHash: string;
      readonly quoteId: string;
      readonly signChallenge: (messageHex: string, nonce: string) => Promise<OwnerChallengeProof>;
      readonly extraHeaders?: Readonly<Record<string, string>>;
    }): Promise<OwnerReceiptResponse> {
      const base = assertOrigin(input.origin, allowLoopback);
      const checkedScope = assertScope(input.scope);
      const quoteId = assertUuid4(input.quoteId, 'quoteId');

      const challengeRes = await requestBounded(
        new URL('/owner/receipts/challenge', base).href,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: base,
            ...(input.extraHeaders ?? {}),
          },
          body: JSON.stringify({
            origin: base,
            scope: checkedScope,
            ownerKeyHash: assertHex56(input.ownerKeyHash, 'ownerKeyHash'),
          }),
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (challengeRes.status !== 200) {
        const errBody = decodeUtf8Json(challengeRes.body) as { error?: { code?: CommerceError['code'] } };
        fail(errBody.error?.code ?? 'AUTH', `Owner challenge refused (${challengeRes.status})`);
      }
      const challengeObj = closedObject(
        decodeUtf8Json(challengeRes.body),
        ['challenge', 'messageText', 'messageHex', 'nonce', 'expiresAtMs']
      );
      const proof = await input.signChallenge(
        String(challengeObj.messageHex),
        String(challengeObj.nonce)
      );

      const receiptRes = await requestBounded(
        new URL(`/owner/receipts/${quoteId}`, base).href,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: base,
            ...(input.extraHeaders ?? {}),
          },
          body: JSON.stringify({
            origin: base,
            network: checkedScope.network,
            proof,
          }),
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (receiptRes.status !== 200) {
        const errBody = decodeUtf8Json(receiptRes.body) as { error?: { code?: CommerceError['code'] } };
        fail(errBody.error?.code ?? 'AUTH', `Owner receipt retrieval refused (${receiptRes.status})`);
      }
      return decodeUtf8Json(receiptRes.body) as OwnerReceiptResponse;
    },
  };
}
