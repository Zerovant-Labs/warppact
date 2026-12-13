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
  MAX_TX_BASE64,
  parsePaymentRequired,
  parsePaymentResponse,
  type FacilitatorSupportAssessment,
  type SelfHostedFacilitator,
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
import {
  verifySignedReceipt,
  type OwnerChallengeProof,
  type OwnerReceiptResponse,
  type SignedReceiptArtifact,
} from './owner-auth.ts';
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
      if (
        reason === 'exact_cardano_settlement_definitively_rejected' ||
        reason === 'duplicate_settlement' ||
        (reason !== undefined && DETERMINISTIC_VERIFY_REFUSAL_RE.test(reason))
      ) {
        return { status: 'rejected', txId: raw.transaction || null, reason };
      }
      return { status: 'unknown', txId: raw.transaction || null, reason };
    },
  };
}

export function createFacilitatorHttpServer(
  facilitator: SelfHostedFacilitator,
  options?: { readonly allowLoopbackHttp?: boolean }
): Server {
  const allowLoopback = options?.allowLoopbackHttp === true;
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
        if (!host || req.headers.host !== host) {
          fail('SCOPE', 'Host header mismatch on facilitator server');
        }
        if (req.headers.origin !== undefined) {
          fail('SCOPE', 'Browser Origin refused on facilitator endpoint');
        }
        if (!allowLoopback) {
          fail('POLICY', 'Loopback HTTP facilitator requires allowLoopbackHttp=true');
        }
        const urlPath = (req.url ?? '/').split('?')[0];
        if (urlPath === '/supported' && req.method === 'GET') {
          sendJson(200, facilitator.supported());
          return;
        }
        if (urlPath === '/verify' && req.method === 'POST') {
          const body = decodeUtf8Json(await readIncomingBody(req, 98304), 98304);
          sendJson(200, await facilitator.verify(body));
          return;
        }
        if (urlPath === '/settle' && req.method === 'POST') {
          const body = decodeUtf8Json(await readIncomingBody(req, 98304), 98304);
          sendJson(200, await facilitator.settle(body));
          return;
        }
        fail('ABSENT', 'Unknown facilitator endpoint');
      } catch (err) {
        const ce =
          err instanceof CommerceError
            ? err
            : new CommerceError('UNKNOWN', 'Facilitator HTTP request failed', null, true);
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
  readonly resourcePaths?: readonly string[];
  readonly allowedHosts?: readonly string[];
  readonly allowedOwnerOrigins?: readonly string[];
  readonly accessToken?: string;
  readonly defaultScope?: Scope;
  readonly allowLoopbackHttp?: boolean;
};

export function createMerchantHttpServer(
  merchant: CommerceMerchant,
  options: MerchantServerOptions
): Server {
  const configuredPaths = Array.from(
    new Set(
      [options.resourcePath, ...(options.resourcePaths ?? [])].map((p) => (p.startsWith('/') ? p : `/${p}`))
    )
  );
  const resourcePathSet = new Set(configuredPaths);
  const allowLoopback = options.allowLoopbackHttp === true;
  const allowedHosts = new Set((options.allowedHosts ?? []).map((h) => h.trim()).filter(Boolean));
  const allowedOwnerOrigins = (options.allowedOwnerOrigins ?? []).map((o) => assertOrigin(o, allowLoopback));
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

      const sendJson = (status: number, body: unknown, extraHeaders?: Record<string, string>): void => {
        const bytes = Buffer.from(JSON.stringify(body), 'utf8');
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': bytes.length,
          ...(extraHeaders ?? {}),
        });
        res.end(bytes);
      };

      try {
        const addr = server.address();
        const host = addr && typeof addr !== 'string' ? `127.0.0.1:${addr.port}` : '';
        const protocol = allowLoopback ? 'http' : 'https';
        const reqHost = typeof req.headers.host === 'string' ? req.headers.host : '';
        if (!host || (reqHost !== host && !allowedHosts.has(reqHost))) {
          fail('SCOPE', 'Host header mismatch');
        }
        const serverOrigin = `${protocol}://${reqHost}`;

        checkNoDuplicateHeaders(req, [
          'authorization',
          'payment-signature',
          'idempotency-key',
          'x-warppact-quote-id',
          'x-warppact-scope',
          'origin',
        ]);

        const urlPath = (req.url ?? '/').split('?')[0];
        if (urlPath === '/health' && req.method === 'GET') {
          if (req.headers.origin !== undefined) {
            fail('SCOPE', 'Browser origin refused on health endpoint');
          }
          sendJson(200, {
            ok: true,
            profile: merchant.profile,
            x402Available: merchant.x402Available,
            ...(merchant.x402Reason ? { x402Reason: merchant.x402Reason } : {}),
          });
          return;
        }
        const isOwnerRoute = urlPath === '/owner/receipts/challenge' || urlPath === '/owner/receipts' || /^\/owner\/receipts\/([0-9a-f-]{36})(?:\/download)?$/.test(urlPath);
        const resolveOwnerOrigin = (bodyOrigin?: unknown): string => {
          const headerOrigin =
            req.headers.origin !== undefined ? assertOrigin(req.headers.origin, allowLoopback) : undefined;
          const allowed = (val: string): boolean => val === serverOrigin || allowedOwnerOrigins.includes(val);
          if (headerOrigin !== undefined) {
            if (!allowed(headerOrigin)) {
              fail('SCOPE', 'Origin mismatch on owner endpoint');
            }
            res.setHeader('Access-Control-Allow-Origin', headerOrigin);
            res.setHeader('Vary', 'Origin');
          }
          const resolved =
            bodyOrigin !== undefined ? assertOrigin(bodyOrigin, allowLoopback) : headerOrigin ?? serverOrigin;
          if (!allowed(resolved)) {
            fail('SCOPE', 'Requested origin is not permitted on owner endpoint');
          }
          if (headerOrigin !== undefined && resolved !== headerOrigin) {
            fail('SCOPE', 'Requested origin differs from HTTP Origin header');
          }
          return resolved;
        };

        if (isOwnerRoute && req.method === 'OPTIONS') {
          resolveOwnerOrigin();
          res.writeHead(204, {
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          });
          res.end();
          return;
        }

        // Owner receipt challenge & lookup routes: strictly isolated from agent credentials.
        if (urlPath === '/owner/receipts/challenge' && req.method === 'POST') {
          const preliminaryOrigin = resolveOwnerOrigin();
          const body = closedObject(
            decodeUtf8Json(await readIncomingBody(req)),
            ['scope', 'ownerKeyHash'],
            ['origin']
          );
          const reqOrigin = body.origin !== undefined ? resolveOwnerOrigin(body.origin) : preliminaryOrigin;
          const challengeInput = {
            origin: reqOrigin,
            scope: assertScope(body.scope),
            ownerKeyHash: assertHex56(body.ownerKeyHash, 'ownerKeyHash'),
            headers: req.headers,
          };
          const issued = merchant.issueOwnerReceiptChallengeAsync
            ? await merchant.issueOwnerReceiptChallengeAsync(challengeInput)
            : merchant.issueOwnerReceiptChallenge(challengeInput);
          sendJson(200, issued);
          return;
        }

        if (urlPath === '/owner/receipts' && req.method === 'POST') {
          const preliminaryOrigin = resolveOwnerOrigin();
          const body = closedObject(
            decodeUtf8Json(await readIncomingBody(req)),
            ['scope', 'proof'],
            ['origin', 'limit']
          );
          const reqOrigin = body.origin !== undefined ? resolveOwnerOrigin(body.origin) : preliminaryOrigin;
          let limit: number | undefined;
          if (body.limit !== undefined) {
            if (typeof body.limit !== 'number' || !Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > 200) {
              fail('INVALID', 'Owner receipt list limit must be integer 1..200');
            }
            limit = body.limit;
          }
          const receipts = await merchant.listOwnerReceipts({
            origin: reqOrigin,
            scope: assertScope(body.scope),
            proof: body.proof as OwnerChallengeProof,
            limit,
            headers: req.headers,
          });
          sendJson(200, { receipts });
          return;
        }

        const ownerDownloadMatch = /^\/owner\/receipts\/([0-9a-f-]{36})\/download$/.exec(urlPath);
        if (ownerDownloadMatch && req.method === 'POST') {
          const preliminaryOrigin = resolveOwnerOrigin();
          const body = closedObject(
            decodeUtf8Json(await readIncomingBody(req)),
            ['network', 'proof'],
            ['origin']
          );
          const reqOrigin = body.origin !== undefined ? resolveOwnerOrigin(body.origin) : preliminaryOrigin;
          const result = await merchant.lookupOwnerReceipt({
            origin: reqOrigin,
            network: assertHex64(body.network, 'network'),
            quoteId: assertUuid4(ownerDownloadMatch[1], 'quoteId'),
            proof: body.proof as OwnerChallengeProof,
            headers: req.headers,
          });
          if (!result.signedReceipt) {
            fail('POLICY', 'Merchant signed receipt key is not configured');
          }
          sendJson(200, result.signedReceipt, {
            'Content-Disposition': `attachment; filename="warppact-receipt-${result.receipt.id}.json"`,
            'X-WarpPact-Receipt-Signature': result.signedReceipt.signatureHex,
            'X-WarpPact-Receipt-Key-Id': result.signedReceipt.keyId,
          });
          return;
        }

        const ownerReceiptMatch = /^\/owner\/receipts\/([0-9a-f-]{36})$/.exec(urlPath);
        if (ownerReceiptMatch && req.method === 'POST') {
          const preliminaryOrigin = resolveOwnerOrigin();
          const body = closedObject(
            decodeUtf8Json(await readIncomingBody(req)),
            ['network', 'proof'],
            ['origin']
          );
          const reqOrigin = body.origin !== undefined ? resolveOwnerOrigin(body.origin) : preliminaryOrigin;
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
            let signedB64: string | undefined;
            if (body.signedTxBase64 !== undefined) {
              if (typeof body.signedTxBase64 !== 'string' || body.signedTxBase64.length > MAX_TX_BASE64) {
                fail('INVALID', 'signedTxBase64 must be a bounded base64 string');
              }
              signedB64 = body.signedTxBase64;
            }
            const { operation } = await merchant.submitMerchantOrder(quoteId, tx, signedB64);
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

        if (resourcePathSet.has(urlPath) && req.method === 'GET') {
          const sigHeader = req.headers['payment-signature'];
          const fullResourceUrl = `${serverOrigin}${urlPath}`;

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
          const { operation, order } = await merchant.payFromPaymentSignature(quoteId, sigHeader, {
            expectedResourceUrl: fullResourceUrl,
          });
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

  const requestOwnerProof = async (input: {
    readonly origin: string;
    readonly callerOrigin?: string;
    readonly scope: Scope;
    readonly ownerKeyHash: string;
    readonly signChallenge: (messageHex: string, nonce: string) => Promise<OwnerChallengeProof>;
    readonly extraHeaders?: Readonly<Record<string, string>>;
  }): Promise<{
    readonly base: string;
    readonly callerOrigin: string;
    readonly checkedScope: Scope;
    readonly proof: OwnerChallengeProof;
  }> => {
    const base = assertOrigin(input.origin, allowLoopback);
    const callerOrigin = assertOrigin(input.callerOrigin ?? input.origin, allowLoopback);
    const checkedScope = assertScope(input.scope);

    const challengeRes = await requestBounded(
      new URL('/owner/receipts/challenge', base).href,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: callerOrigin,
          ...(input.extraHeaders ?? {}),
        },
        body: JSON.stringify({
          origin: callerOrigin,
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
    return { base, callerOrigin, checkedScope, proof };
  };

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

      if (res.status === 202 || res.status === 403 || res.status === 409 || res.status === 422) {
        const parsedBody = decodeUtf8Json(res.body) as Record<string, unknown>;
        if ('error' in parsedBody && parsedBody.error && typeof parsedBody.error === 'object') {
          const errObj = parsedBody.error as { code?: CommerceError['code']; message?: string };
          fail(errObj.code ?? 'POLICY', String(errObj.message ?? `HTTP ${res.status} on x402 payment retry`));
        }
        const body = closedObject(parsedBody, ['operation']);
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
      readonly callerOrigin?: string;
      readonly scope: Scope;
      readonly ownerKeyHash: string;
      readonly quoteId: string;
      readonly signChallenge: (messageHex: string, nonce: string) => Promise<OwnerChallengeProof>;
      readonly expectedMerchantPublicKeyHex?: string;
      readonly extraHeaders?: Readonly<Record<string, string>>;
    }): Promise<OwnerReceiptResponse> {
      const { base, callerOrigin, checkedScope, proof } = await requestOwnerProof(input);
      const quoteId = assertUuid4(input.quoteId, 'quoteId');

      const receiptRes = await requestBounded(
        new URL(`/owner/receipts/${quoteId}`, base).href,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: callerOrigin,
            ...(input.extraHeaders ?? {}),
          },
          body: JSON.stringify({
            origin: callerOrigin,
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
      const parsed = decodeUtf8Json(receiptRes.body) as OwnerReceiptResponse;
      if (parsed.signedReceipt !== undefined && input.expectedMerchantPublicKeyHex !== undefined) {
        const verified = verifySignedReceipt(parsed.signedReceipt, input.expectedMerchantPublicKeyHex);
        if (!verified.valid) {
          fail('POLICY', 'Merchant signed receipt signature verification failed');
        }
      }
      return parsed;
    },

    async listOwnerReceiptsHttp(input: {
      readonly origin: string;
      readonly callerOrigin?: string;
      readonly scope: Scope;
      readonly ownerKeyHash: string;
      readonly limit?: number;
      readonly signChallenge: (messageHex: string, nonce: string) => Promise<OwnerChallengeProof>;
      readonly expectedMerchantPublicKeyHex?: string;
      readonly extraHeaders?: Readonly<Record<string, string>>;
    }): Promise<readonly OwnerReceiptResponse[]> {
      const { base, callerOrigin, checkedScope, proof } = await requestOwnerProof(input);

      const listRes = await requestBounded(
        new URL('/owner/receipts', base).href,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: callerOrigin,
            ...(input.extraHeaders ?? {}),
          },
          body: JSON.stringify({
            origin: callerOrigin,
            scope: checkedScope,
            proof,
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          }),
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (listRes.status !== 200) {
        const errBody = decodeUtf8Json(listRes.body) as { error?: { code?: CommerceError['code'] } };
        fail(errBody.error?.code ?? 'AUTH', `Owner receipt listing refused (${listRes.status})`);
      }
      const bodyObj = closedObject(decodeUtf8Json(listRes.body), ['receipts']);
      if (!Array.isArray(bodyObj.receipts)) {
        fail('INVALID', 'Malformed owner receipt list response');
      }
      const list = bodyObj.receipts as OwnerReceiptResponse[];
      for (const item of list) {
        if (item.signedReceipt !== undefined && input.expectedMerchantPublicKeyHex !== undefined) {
          const verified = verifySignedReceipt(item.signedReceipt, input.expectedMerchantPublicKeyHex);
          if (!verified.valid) {
            fail('POLICY', 'Listed signed receipt failed signature verification');
          }
        }
      }
      return list;
    },

    async downloadOwnerReceiptHttp(input: {
      readonly origin: string;
      readonly callerOrigin?: string;
      readonly scope: Scope;
      readonly ownerKeyHash: string;
      readonly quoteId: string;
      readonly signChallenge: (messageHex: string, nonce: string) => Promise<OwnerChallengeProof>;
      readonly expectedMerchantPublicKeyHex?: string;
      readonly extraHeaders?: Readonly<Record<string, string>>;
    }): Promise<{
      readonly artifact: SignedReceiptArtifact;
      readonly filename: string;
      readonly rawJson: string;
    }> {
      const { base, callerOrigin, checkedScope, proof } = await requestOwnerProof(input);
      const quoteId = assertUuid4(input.quoteId, 'quoteId');

      const dlRes = await requestBounded(
        new URL(`/owner/receipts/${quoteId}/download`, base).href,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: callerOrigin,
            ...(input.extraHeaders ?? {}),
          },
          body: JSON.stringify({
            origin: callerOrigin,
            network: checkedScope.network,
            proof,
          }),
        },
        { maxBytes: 65536, timeoutMs, allowLoopbackHttp: allowLoopback }
      );
      if (dlRes.status !== 200) {
        const errBody = decodeUtf8Json(dlRes.body) as { error?: { code?: CommerceError['code'] } };
        fail(errBody.error?.code ?? 'AUTH', `Owner receipt download refused (${dlRes.status})`);
      }
      const disp = dlRes.headers.get('content-disposition') ?? '';
      const fnMatch = /filename="([^"]+)"/.exec(disp);
      if (!fnMatch) {
        fail('INVALID', 'Downloaded receipt missing Content-Disposition filename');
      }
      const rawJson = new TextDecoder('utf-8', { fatal: true }).decode(dlRes.body);
      const parsed = decodeUtf8Json(dlRes.body);
      const verified = verifySignedReceipt(parsed, input.expectedMerchantPublicKeyHex);
      if (!verified.valid) {
        fail('POLICY', 'Downloaded merchant receipt failed Ed25519 signature check');
      }
      const sigHdr = dlRes.headers.get('x-warppact-receipt-signature');
      const keyHdr = dlRes.headers.get('x-warppact-receipt-key-id');
      if (sigHdr !== verified.artifact.signatureHex || keyHdr !== verified.artifact.keyId) {
        fail('POLICY', 'Downloaded receipt headers disagree with verified artifact');
      }
      return {
        artifact: verified.artifact,
        filename: fnMatch[1],
        rawJson,
      };
    },
  };
}
