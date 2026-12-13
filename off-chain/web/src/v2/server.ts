/// <reference types="node" />
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Failure } from '@warppact/contracts-v2';
import { SettlementError } from '../../../engine/src/v2/settlement/index.ts';
import { escapeHtml, type NetworkKind } from './explorer.ts';
import {
  assembleOwnerSignedTxV2,
  buildOwnerUnsignedTxV2,
  publishOwnerCoreScriptV2,
  readOwnerVaultV2,
  type OwnerTxEngineRuntimeOptions,
  type VaultManifestFields,
} from './owner-tx.ts';
import type { Scope } from '@warppact/contracts-v2';
import { renderShellHtml, type PageContext } from './pages.ts';
import { buildWebRecoveryPlan, WebRecoveryError, type WebRecoveryPlanInput } from './recovery.ts';
import { hrefV2, parseRouteV2, titleV2, type AppRoute, type RouteV2Page } from './routes.ts';

export type WebServerV2Options = {
  readonly network?: NetworkKind;
  readonly genesis?: string;
  readonly org?: string;
  readonly orgName?: string;
  readonly host?: string;
  readonly port?: number;
  readonly allowedHosts?: readonly string[];
  readonly apiUrl?: string | null;
  readonly gatewayUrl?: string | null;
  readonly merchantUrl?: string | null;
  readonly observerUrl?: string | null;
  readonly nodeSubmitUrl?: string | null;
  readonly ownerTxRuntime?: Omit<OwnerTxEngineRuntimeOptions, 'network'>;
  readonly upstreamTimeoutMs?: number;
  readonly getInitialContext?: (route: RouteV2Page, req: IncomingMessage) => PageContext | Promise<PageContext>;
  readonly getBootstrapState?: (route: RouteV2Page) => {
    readonly initialContext?: Partial<PageContext>;
    readonly initialRead?: unknown;
    readonly deploymentManifest?: unknown;
    readonly accountManifest?: unknown;
  } | null;
  readonly v1Handler?: (req: IncomingMessage, res: ServerResponse, route: AppRoute) => Promise<boolean> | boolean;
  readonly onLog?: (event: string, detail: Readonly<Record<string, unknown>>) => void;
};

export type WebServerHandleV2 = {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  close(): Promise<void>;
};

export const PREPROD_GENESIS_HASH =
  '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86';

const CSP_HEADER_V2 =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'";

const MAX_REQUEST_BYTES = 262_144;
const MAX_UPSTREAM_BYTES = 262_144;
const DEFAULT_ORG = '22222222-2222-4222-8222-222222222222';
const HEX64_RE = /^[a-f0-9]{64}$/;
const HUMAN_TOKEN_RE = /^wph2\.[A-Za-z0-9_-]{8,512}\.[A-Za-z0-9_-]{16,128}$/;

const HTTP_STATUS_MAP: Readonly<Record<Failure['code'], number>> = {
  INVALID: 400,
  AUTH: 401,
  SCOPE: 403,
  ABSENT: 404,
  CONFLICT: 409,
  POLICY: 422,
  STALE: 503,
  UNKNOWN: 503,
};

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

class HttpApiFailure extends Error {
  readonly code: Failure['code'];
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(code: Failure['code'], retryable = false, op: string | null = null, message?: string) {
    super(message ?? code);
    this.name = 'HttpApiFailure';
    this.code = code;
    this.op = op;
    this.retryable = retryable;
  }

  toJSON(): Failure {
    return { code: this.code, op: this.op, retryable: this.retryable };
  }
}

function normalizeUpstreamUrl(raw: string | null | undefined): string | null {
  if (!raw || raw.trim().length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new HttpApiFailure('INVALID', false, null, 'Invalid upstream URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpApiFailure('INVALID', false, null, 'Upstream protocol must be http or https');
  }
  return parsed.origin;
}

function defaultPageContext(opts: {
  readonly network: NetworkKind;
  readonly genesis: string;
  readonly org: string;
  readonly orgName: string;
}): PageContext {
  return {
    network: opts.network,
    genesis: opts.genesis,
    org: opts.org,
    orgName: opts.orgName,
    role: 'owner',
    access: 'allowed',
    loadingState: 'ready',
    confidence: 'unobserved',
    point: { slot: '0', block: '0'.repeat(64) },
    state: null,
    vaults: [],
    selectedVaultAccount: null,
    connectedWallets: [],
    pendingOps: [],
    operations: [],
    receipts: [],
    journalRows: [],
    agents: [],
    allocations: [],
    expenses: [],
    locks: [],
    pools: [],
    proposals: [],
    members: [{ user: 'owner@warppact.local', role: 'owner', status: 'active' }],
    billingTier: 'free-self-host',
    previewResult: null,
    wizard: null,
    signedConfirmation: null,
    error: null,
    errorOpKind: null,
    nowMs: String(Date.now()),
  };
}

function securityHeaders(contentType: string): Record<string, string> {
  return {
    'content-type': contentType,
    'content-security-policy': CSP_HEADER_V2,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  };
}

function sendBytes(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string | Uint8Array,
  extraHeaders: Readonly<Record<string, string | string[]>> = {},
): void {
  const headers: Record<string, string | string[]> = {
    ...securityHeaders(contentType),
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(body);
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Readonly<Record<string, string | string[]>> = {},
): void {
  sendBytes(res, status, 'application/json; charset=utf-8', JSON.stringify(payload), extraHeaders);
}

async function readBoundedRequestBody(req: IncomingMessage): Promise<string> {
  const rawLen = req.headers['content-length'];
  if (typeof rawLen === 'string') {
    const num = Number(rawLen);
    if (!Number.isFinite(num) || num < 0 || num > MAX_REQUEST_BYTES) {
      throw new HttpApiFailure('INVALID', false, null, 'Request body exceeds maximum byte limit');
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      throw new HttpApiFailure('INVALID', false, null, 'Request body exceeds maximum byte limit');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function assertNoForbiddenSecrets(val: unknown, depth = 0): void {
  if (depth > 16 || val === null || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (const item of val) assertNoForbiddenSecrets(item, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_FIELDS.has(k)) {
      throw new HttpApiFailure('INVALID', false, null, 'Forbidden secret field in request payload');
    }
    assertNoForbiddenSecrets(v, depth + 1);
  }
}

function parseJsonSafe(rawText: string): unknown {
  if (rawText.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpApiFailure('INVALID', false, null, 'Malformed JSON payload');
  }
  assertNoForbiddenSecrets(parsed);
  return parsed;
}

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      return trimmed.slice(name.length + 1);
    }
  }
  return null;
}

function renderHtmlDocument(params: {
  readonly title: string;
  readonly cssHref: string;
  readonly scriptHref: string | null;
  readonly bodyHtml: string;
  readonly configJson?: string;
}): string {
  const configTag = params.configJson
    ? `<meta name="warppact-v2-config" content="${escapeHtml(params.configJson)}">`
    : '';
  const scriptTag = params.scriptHref
    ? `<script type="module" src="${escapeHtml(params.scriptHref)}"></script>`
    : '';
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    configTag,
    `<title>${escapeHtml(params.title)}</title>`,
    '<link rel="icon" href="data:,">',
    `<link rel="stylesheet" href="${escapeHtml(params.cssHref)}">`,
    scriptTag,
    '</head>',
    '<body>',
    `<div id="app">${params.bodyHtml}</div>`,
    '</body>',
    '</html>',
  ].join('\n');
}

function renderV1PreservedHtml(route: AppRoute, network: NetworkKind): string {
  const nav = [
    `<a href="/">Owner console</a>`,
    `<a href="/accounts/new">Create account</a>`,
    `<a href="/connect-agent">Connect an agent</a>`,
    `<a href="/v2/overview">Open WarpPact V2 Console</a>`,
  ].join(' | ');
  const detail =
    route.version === 'v1' && 'id' in route
      ? `<p>Account ID: <code class="hash">${escapeHtml(route.id)}</code></p>`
      : '';
  const bodyHtml = [
    `<a class="skip-link" href="#main">Skip to main content</a>`,
    `<header class="site-header"><span class="badge">${escapeHtml(network)}</span><nav aria-label="V1 Console Navigation">${nav}</nav></header>`,
    `<main id="main" tabindex="-1">`,
    `<h1 tabindex="-1">${escapeHtml(titleV2(route))}</h1>`,
    `<p class="lead">V1 Owner Console route preserved independently from V2 multi-tenant surfaces.</p>`,
    detail,
    `<section class="panel"><p>V1 accounts and descriptors stay isolated from V2 vaults. Switch to <a href="${hrefV2({ version: 'v2', page: 'overview', target: null })}">WarpPact V2</a> for multi-vault policies, treasury, and gateway-off recovery.</p></section>`,
    `</main>`,
  ].join('');
  return renderHtmlDocument({
    title: titleV2(route),
    cssHref: '/assets/styles.css',
    scriptHref: null,
    bodyHtml,
  });
}

async function buildBrowserAssets(): Promise<{
  readonly cssV2: string;
  readonly jsV2: Uint8Array;
  readonly cssV1: string;
}> {
  const v2CssPath = fileURLToPath(new URL('./styles.css', import.meta.url));
  const v2EntryPath = fileURLToPath(new URL('./browser-main.ts', import.meta.url));
  const v1CssPath = fileURLToPath(new URL('../styles.css', import.meta.url));

  const [cssV2, cssV1] = await Promise.all([
    readFile(v2CssPath, 'utf8'),
    readFile(v1CssPath, 'utf8').catch(() => 'body{font-family:system-ui,sans-serif;}'),
  ]);

  let jsV2: Uint8Array;
  try {
    const esbuildMod = (await import('esbuild')) as {
      build: (opts: Record<string, unknown>) => Promise<{
        outputFiles: Array<{ contents: Uint8Array }>;
      }>;
    };
    const bundled = await esbuildMod.build({
      entryPoints: [v2EntryPath],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      logLevel: 'silent',
    });
    jsV2 = bundled.outputFiles[0].contents;
  } catch {
    jsV2 = new TextEncoder().encode(
      '/* esbuild unavailable; SSR shell active */\nexport {};\n',
    );
  }

  return { cssV2, jsV2, cssV1 };
}

function isAllowedOrgUpstreamPath(method: string, subPath: string): boolean {
  if (subPath.startsWith('/internal')) return false;
  if (method === 'POST' && subPath === '/v2/orgs') return true;
  if (/^\/v2\/[a-f0-9]{64}\/orgs\/[a-f0-9-]{36}\//.test(subPath)) {
    return method === 'GET' || method === 'POST';
  }
  return false;
}

function isAllowedGatewayUpstreamPath(method: string, subPath: string): boolean {
  if (/^\/v2\/[a-f0-9]{64}\/orgs\/[a-f0-9-]{36}\/vaults$/.test(subPath)) {
    return method === 'GET';
  }
  if (/^\/v2\/[a-f0-9]{64}\/orgs\/[a-f0-9-]{36}\/vaults\/[a-f0-9]{56}\/(balance|permissions)$/.test(subPath)) {
    return method === 'GET';
  }
  if (/^\/v2\/[a-f0-9]{64}\/orgs\/[a-f0-9-]{36}\/vaults\/[a-f0-9]{56}\/preview$/.test(subPath)) {
    return method === 'POST';
  }
  if (/^\/v2\/[a-f0-9]{64}\/orgs\/[a-f0-9-]{36}\/vaults\/[a-f0-9]{56}\/(operations|receipts)\/[a-f0-9-]{36}$/.test(subPath)) {
    return method === 'GET';
  }
  if (/^\/v2\/[a-f0-9]{64}\/orgs\/[a-f0-9-]{36}\/vaults\/[a-f0-9]{56}\/operations\/[a-f0-9-]{36}\/receipt$/.test(subPath)) {
    return method === 'GET';
  }
  return false;
}

function isAllowedMerchantOwnerPath(method: string, subPath: string): boolean {
  if (method !== 'POST') return false;
  if (subPath === '/owner/receipts/challenge') return true;
  if (subPath === '/owner/receipts') return true;
  if (/^\/owner\/receipts\/[0-9a-f-]{36}(?:\/download)?$/.test(subPath)) return true;
  return false;
}

function isAllowedObserverReadPath(method: string, subPath: string): boolean {
  if (method !== 'GET') return false;
  if (['/health', '/readiness', '/read', '/tip', '/utxo', '/manifest'].includes(subPath)) {
    return true;
  }
  return /^\/tx\/[a-f0-9]{64}$/.test(subPath);
}

async function readBoundedFetchBody(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > MAX_UPSTREAM_BYTES) {
      await reader.cancel().catch(() => {});
      throw new HttpApiFailure('INVALID', false, null, 'Upstream response exceeded 256 KiB bound');
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks);
}

async function probeUpstreamHealth(url: string | null, timeoutMs: number): Promise<{
  readonly configured: boolean;
  readonly reachable: boolean | null;
}> {
  if (!url) return { configured: false, reachable: null };
  for (const path of ['/health', '/healthz']) {
    try {
      const res = await fetch(`${url}${path}`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(timeoutMs, 1500)),
      });
      await res.body?.cancel().catch(() => {});
      if (res.ok || res.status === 401) return { configured: true, reachable: true };
    } catch {
      // try next health endpoint
    }
  }
  return { configured: true, reachable: false };
}

export async function createWebConsoleServerV2(options: WebServerV2Options = {}) {
  const network: NetworkKind = options.network === 'devnet' ? 'devnet' : 'preprod';
  const genesis =
    options.genesis && HEX64_RE.test(options.genesis)
      ? options.genesis
      : network === 'preprod'
        ? PREPROD_GENESIS_HASH
        : '11'.repeat(32);
  const org = options.org ?? DEFAULT_ORG;
  const orgName = options.orgName ?? 'WarpPact Ops';
  const host = options.host ?? '127.0.0.1';
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? 10_000;

  const apiUrl = normalizeUpstreamUrl(options.apiUrl);
  const gatewayUrl = normalizeUpstreamUrl(options.gatewayUrl);
  const merchantUrl = normalizeUpstreamUrl(options.merchantUrl);
  const observerUrl = normalizeUpstreamUrl(options.observerUrl);
  const nodeSubmitUrl = normalizeUpstreamUrl(options.nodeSubmitUrl);

  const assets = await buildBrowserAssets();
  let boundOrigin = '';
  const allowedHosts = new Set(options.allowedHosts ?? []);

  function isHostAllowed(rawHost: string | undefined): boolean {
    if (!rawHost) return false;
    if (boundOrigin && rawHost === new URL(boundOrigin).host) return true;
    if (allowedHosts.has(rawHost)) return true;
    if (host === '0.0.0.0') {
      const port = boundOrigin ? new URL(boundOrigin).port : '';
      return (
        rawHost === `127.0.0.1:${port}` ||
        rawHost === `localhost:${port}` ||
        rawHost === `[::1]:${port}`
      );
    }
    return false;
  }

  function validateSameOriginForMutation(req: IncomingMessage): void {
    const reqOrigin = req.headers.origin;
    if (typeof reqOrigin === 'string' && boundOrigin && reqOrigin !== boundOrigin) {
      throw new HttpApiFailure('SCOPE', false, null, 'Cross-origin request refused');
    }
  }

  async function forwardUpstream(
    upstreamBase: string | null,
    subPathWithSearch: string,
    method: string,
    headers: Record<string, string>,
    bodyText?: string,
  ): Promise<{ readonly status: number; readonly headers: Headers; readonly bytes: Uint8Array }> {
    if (!upstreamBase) {
      throw new HttpApiFailure('UNKNOWN', true, null, 'Upstream service not configured');
    }
    let response: Response;
    try {
      response = await fetch(`${upstreamBase}${subPathWithSearch}`, {
        method,
        redirect: 'error',
        headers,
        signal: AbortSignal.timeout(upstreamTimeoutMs),
        ...(bodyText !== undefined ? { body: bodyText } : {}),
      });
    } catch {
      throw new HttpApiFailure('UNKNOWN', true, null, 'Upstream service unreachable');
    }
    const bytes = await readBoundedFetchBody(response);
    return { status: response.status, headers: response.headers, bytes };
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isHostAllowed(req.headers.host)) {
      sendJson(res, 403, new HttpApiFailure('SCOPE', false, null, 'Host header refused').toJSON());
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', boundOrigin || 'http://127.0.0.1');
    const path = url.pathname;

    if (method === 'GET' && path === '/favicon.ico') {
      sendBytes(res, 204, 'image/x-icon', '');
      return;
    }

    if (method === 'GET' && path === '/health') {
      const [apiHealth, gatewayHealth, merchantHealth, observerHealth] = await Promise.all([
        probeUpstreamHealth(apiUrl, upstreamTimeoutMs),
        probeUpstreamHealth(gatewayUrl, upstreamTimeoutMs),
        probeUpstreamHealth(merchantUrl, upstreamTimeoutMs),
        probeUpstreamHealth(observerUrl, upstreamTimeoutMs),
      ]);
      const strict = url.searchParams.get('strict') === '1';
      const allConfiguredUp = [apiHealth, gatewayHealth, merchantHealth, observerHealth]
        .filter((u) => u.configured)
        .every((u) => u.reachable === true);
      const status = strict && !allConfiguredUp ? 503 : 200;
      sendJson(res, status, {
        ok: status === 200,
        service: 'warppact-web',
        version: '2',
        network,
        genesis,
        ready: allConfiguredUp,
        schemaVersion: '2.0.0',
        upstreams: {
          api: apiHealth,
          gateway: gatewayHealth,
          merchant: merchantHealth,
          observer: observerHealth,
        },
      });
      return;
    }

    if (method === 'GET' && path === '/v2/assets/styles.css') {
      sendBytes(res, 200, 'text/css; charset=utf-8', assets.cssV2);
      return;
    }
    if (method === 'GET' && path === '/v2/assets/app.js') {
      sendBytes(res, 200, 'text/javascript; charset=utf-8', assets.jsV2);
      return;
    }
    if (method === 'GET' && path === '/assets/styles.css') {
      sendBytes(res, 200, 'text/css; charset=utf-8', assets.cssV1);
      return;
    }

    if (path.startsWith('/v2/api/')) {
      if (method === 'POST' || method === 'DELETE' || method === 'PUT' || method === 'PATCH') {
        validateSameOriginForMutation(req);
      }

      if (method === 'GET' && path === '/v2/api/config') {
        sendJson(res, 200, {
          network,
          genesis,
          org,
          orgName,
          apiConfigured: apiUrl !== null,
          gatewayConfigured: gatewayUrl !== null,
          merchantConfigured: merchantUrl !== null,
          observerConfigured: observerUrl !== null || options.ownerTxRuntime?.provider !== undefined,
          nodeSubmitConfigured:
            nodeSubmitUrl !== null || typeof options.ownerTxRuntime?.provider?.submitTx === 'function',
        });
        return;
      }

      if (path === '/v2/api/session') {
        if (method === 'POST') {
          const raw = await readBoundedRequestBody(req);
          const body = parseJsonSafe(raw) as { token?: unknown };
          if (typeof body.token !== 'string' || !HUMAN_TOKEN_RE.test(body.token)) {
            throw new HttpApiFailure('INVALID', false, null, 'Valid wph2 human session token required');
          }
          sendJson(
            res,
            200,
            { ok: true },
            {
              'set-cookie': `wp_v2_human=${body.token}; HttpOnly; SameSite=Strict; Path=/v2/api; Max-Age=3600`,
            },
          );
          return;
        }
        if (method === 'DELETE') {
          sendJson(
            res,
            200,
            { ok: true },
            { 'set-cookie': 'wp_v2_human=; HttpOnly; SameSite=Strict; Path=/v2/api; Max-Age=0' },
          );
          return;
        }
        throw new HttpApiFailure('ABSENT', false);
      }

      if (method === 'POST' && path === '/v2/api/recovery/plan') {
        const raw = await readBoundedRequestBody(req);
        const body = parseJsonSafe(raw) as WebRecoveryPlanInput;
        const plan = buildWebRecoveryPlan(body);
        sendJson(res, 200, plan);
        return;
      }

      const extractAuthHeader = (): string | undefined => {
        if (typeof req.headers.authorization === 'string' && req.headers.authorization.trim()) {
          return req.headers.authorization;
        }
        const cookieToken = parseCookie(req.headers.cookie, 'wp_v2_human');
        return cookieToken ? `Bearer ${cookieToken}` : undefined;
      };

      const resolveVaultManifestFromApi = async (params: {
        readonly scope: Scope;
        readonly genesisHash: string;
        readonly authorizationHeader?: string;
      }): Promise<VaultManifestFields | null> => {
        if (!apiUrl) return null;
        const headers: Record<string, string> = { accept: 'application/json' };
        if (params.authorizationHeader) {
          headers.authorization = params.authorizationHeader;
        }
        try {
          const upstreamPath = `/v2/${params.genesisHash}/orgs/${params.scope.org}/vaults?account=${encodeURIComponent(params.scope.account)}`;
          const out = await forwardUpstream(apiUrl, upstreamPath, 'GET', headers);
          if (out.status < 200 || out.status >= 300) {
            return null;
          }
          const parsed = JSON.parse(Buffer.from(out.bytes).toString('utf8')) as {
            readonly items?: ReadonlyArray<{ readonly account?: string; readonly manifest?: unknown }>;
          };
          const match = (parsed.items ?? []).find(
            (item) => typeof item.account === 'string' && item.account.toLowerCase() === params.scope.account.toLowerCase(),
          );
          if (!match || !match.manifest || typeof match.manifest !== 'object') {
            return null;
          }
          return match.manifest as VaultManifestFields;
        } catch {
          return null;
        }
      };

      const mergedOwnerRuntime = (): OwnerTxEngineRuntimeOptions => ({
        ...(options.ownerTxRuntime ?? {}),
        network,
        genesisHash: options.ownerTxRuntime?.genesisHash ?? genesis,
        resolveVaultManifest:
          options.ownerTxRuntime?.resolveVaultManifest ??
          (apiUrl ? resolveVaultManifestFromApi : undefined),
      });

      if (method === 'POST' && path === '/v2/api/owner/tx/publish-script') {
        const raw = await readBoundedRequestBody(req);
        const body = parseJsonSafe(raw);
        const published = await publishOwnerCoreScriptV2(body, mergedOwnerRuntime());
        const serializable = JSON.parse(
          JSON.stringify(published, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
        );
        sendJson(res, 200, serializable);
        return;
      }

      if (method === 'POST' && path === '/v2/api/owner/tx/build') {
        const raw = await readBoundedRequestBody(req);
        const body = parseJsonSafe(raw);
        const built = await buildOwnerUnsignedTxV2(body, mergedOwnerRuntime(), {
          authorizationHeader: extractAuthHeader(),
        });
        const serializable = JSON.parse(
          JSON.stringify(built, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
        );
        sendJson(res, 200, serializable);
        return;
      }

      if (method === 'POST' && path === '/v2/api/owner/tx/assemble') {
        const raw = await readBoundedRequestBody(req);
        const body = parseJsonSafe(raw);
        const assembled = await assembleOwnerSignedTxV2(body, mergedOwnerRuntime());
        sendJson(res, 200, assembled);
        return;
      }

      if (method === 'POST' && path === '/v2/api/owner/vault/read') {
        const raw = await readBoundedRequestBody(req);
        const body = parseJsonSafe(raw);
        const vaultRead = await readOwnerVaultV2(body, mergedOwnerRuntime(), {
          authorizationHeader: extractAuthHeader(),
        });
        sendJson(res, 200, vaultRead);
        return;
      }

      if (path.startsWith('/v2/api/org/')) {
        const subPath = path.slice('/v2/api/org'.length);
        if (!isAllowedOrgUpstreamPath(method, subPath)) {
          throw new HttpApiFailure('SCOPE', false, null, 'Org proxy route refused');
        }
        const raw = method === 'POST' ? await readBoundedRequestBody(req) : undefined;
        if (raw !== undefined) parseJsonSafe(raw);
        const cookieToken = parseCookie(req.headers.cookie, 'wp_v2_human');
        const auth =
          typeof req.headers.authorization === 'string'
            ? req.headers.authorization
            : cookieToken
              ? `Bearer ${cookieToken}`
              : undefined;
        const fwdHeaders: Record<string, string> = { accept: 'application/json' };
        if (auth) fwdHeaders.authorization = auth;
        if (raw !== undefined) fwdHeaders['content-type'] = 'application/json';
        const out = await forwardUpstream(apiUrl, `${subPath}${url.search}`, method, fwdHeaders, raw);
        sendBytes(
          res,
          out.status,
          out.headers.get('content-type') ?? 'application/json; charset=utf-8',
          out.bytes,
        );
        return;
      }

      if (path.startsWith('/v2/api/gateway/')) {
        const subPath = path.slice('/v2/api/gateway'.length);
        if (!isAllowedGatewayUpstreamPath(method, subPath)) {
          throw new HttpApiFailure('SCOPE', false, null, 'Gateway proxy route refused');
        }
        const raw = method === 'POST' ? await readBoundedRequestBody(req) : undefined;
        if (raw !== undefined) parseJsonSafe(raw);
        const fwdHeaders: Record<string, string> = { accept: 'application/json' };
        if (typeof req.headers.authorization === 'string') {
          fwdHeaders.authorization = req.headers.authorization;
        }
        if (raw !== undefined) fwdHeaders['content-type'] = 'application/json';
        const out = await forwardUpstream(
          gatewayUrl,
          `${subPath}${url.search}`,
          method,
          fwdHeaders,
          raw,
        );
        sendBytes(
          res,
          out.status,
          out.headers.get('content-type') ?? 'application/json; charset=utf-8',
          out.bytes,
        );
        return;
      }

      if (path.startsWith('/v2/api/merchant/')) {
        const subPath = path.slice('/v2/api/merchant'.length);
        if (!isAllowedMerchantOwnerPath(method, subPath)) {
          throw new HttpApiFailure('SCOPE', false, null, 'Merchant owner route refused');
        }
        const raw = await readBoundedRequestBody(req);
        parseJsonSafe(raw);
        // Never forward Authorization, cookies, or agent credentials to merchant owner-receipt routes (FIX-06).
        const fwdOrigin =
          typeof req.headers.origin === 'string' ? req.headers.origin : boundOrigin;
        const out = await forwardUpstream(
          merchantUrl,
          subPath,
          'POST',
          {
            accept: 'application/json',
            'content-type': 'application/json',
            origin: fwdOrigin,
          },
          raw,
        );
        const passHeaders: Record<string, string> = {};
        for (const hName of [
          'content-disposition',
          'x-warppact-receipt-signature',
          'x-warppact-receipt-key-id',
        ]) {
          const val = out.headers.get(hName);
          if (val) passHeaders[hName] = val;
        }
        sendBytes(
          res,
          out.status,
          out.headers.get('content-type') ?? 'application/json; charset=utf-8',
          out.bytes,
          passHeaders,
        );
        return;
      }

      if (path.startsWith('/v2/api/observer/')) {
        const subPath = path.slice('/v2/api/observer'.length);
        if (!isAllowedObserverReadPath(method, subPath)) {
          throw new HttpApiFailure(
            'SCOPE',
            false,
            null,
            'Observer interface is strictly read-only (C-INV-16)',
          );
        }
        if (observerUrl) {
          const out = await forwardUpstream(
            observerUrl,
            `${subPath}${url.search}`,
            'GET',
            { accept: 'application/json' },
          );
          if (out.status !== 404 || !options.ownerTxRuntime?.provider) {
            sendBytes(
              res,
              out.status,
              out.headers.get('content-type') ?? 'application/json; charset=utf-8',
              out.bytes,
            );
            return;
          }
        }
        const provider = options.ownerTxRuntime?.provider;
        if (!provider) {
          const out = await forwardUpstream(
            observerUrl,
            `${subPath}${url.search}`,
            'GET',
            { accept: 'application/json' },
          );
          sendBytes(
            res,
            out.status,
            out.headers.get('content-type') ?? 'application/json; charset=utf-8',
            out.bytes,
          );
          return;
        }
        if (subPath === '/read') {
          const netParam = (url.searchParams.get('network') ?? genesis).trim().toLowerCase();
          const accountParam = (url.searchParams.get('account') ?? '').trim().toLowerCase();
          const orgParam = (url.searchParams.get('org') ?? org).trim().toLowerCase();
          if (!/^[a-f0-9]{56}$/.test(accountParam)) {
            throw new HttpApiFailure('INVALID', false, null, 'account query parameter must be 56-hex script hash');
          }
          const result = await readOwnerVaultV2(
            {
              scope: {
                network: netParam,
                org: orgParam,
                account: accountParam,
                principal: orgParam,
              },
            },
            mergedOwnerRuntime(),
            { authorizationHeader: extractAuthHeader() },
          );
          if (!result.found || !result.read) {
            throw new HttpApiFailure('ABSENT', false, null, 'Vault UTxO not found on ledger');
          }
          sendJson(res, 200, result.read);
          return;
        }
        if (subPath === '/tip') {
          const tip = await provider.getTip();
          sendJson(res, 200, tip);
          return;
        }
        const txObsMatch = /^\/tx\/([a-f0-9]{64})$/.exec(subPath);
        if (txObsMatch) {
          const obs = await provider.observeTx(txObsMatch[1]);
          sendJson(res, 200, {
            kind: obs.kind,
            point: obs.point,
            depth: obs.depth,
            success: obs.validContract,
            outputs: obs.outputs,
          });
          return;
        }
        if (subPath === '/health' || subPath === '/readiness') {
          const h = await provider.health();
          sendJson(res, h.ready ? 200 : 503, h);
          return;
        }
        throw new HttpApiFailure('ABSENT', false, null, 'Observer route requires explicit query');
      }

      if (method === 'POST' && path === '/v2/api/node/submit') {
        const raw = await readBoundedRequestBody(req);
        const body = parseJsonSafe(raw) as { signedTxCborHex?: unknown };
        if (
          typeof body.signedTxCborHex !== 'string' ||
          !/^(?:[0-9a-f]{2})+$/i.test(body.signedTxCborHex)
        ) {
          throw new HttpApiFailure('INVALID', false, null, 'signedTxCborHex must be canonical hex');
        }
        const cleanHex = body.signedTxCborHex.toLowerCase();
        if (!nodeSubmitUrl && options.ownerTxRuntime?.provider?.submitTx) {
          const subRes = await options.ownerTxRuntime.provider.submitTx(cleanHex);
          if (subRes.outcome === 'ACKNOWLEDGED') {
            sendJson(res, 200, { outcome: subRes.outcome, txId: subRes.txId ?? null });
            return;
          }
          const code = subRes.outcome === 'REJECTED' ? 'POLICY' : 'UNKNOWN';
          throw new HttpApiFailure(
            code,
            subRes.outcome !== 'REJECTED',
            null,
            subRes.diagnostic?.reason ?? `Node submit outcome: ${subRes.outcome}`,
          );
        }
        const out = await forwardUpstream(
          nodeSubmitUrl,
          '/submit',
          'POST',
          { accept: 'application/json', 'content-type': 'application/json' },
          JSON.stringify({ signedTxCborHex: cleanHex }),
        );
        sendBytes(
          res,
          out.status,
          out.headers.get('content-type') ?? 'application/json; charset=utf-8',
          out.bytes,
        );
        return;
      }

      throw new HttpApiFailure('ABSENT', false);
    }

    if (method === 'GET' && path === '/v2/rewards') {
      res.statusCode = 302;
      res.setHeader('location', '/v2/campaigns');
      res.setHeader('cache-control', 'no-store');
      res.end();
      return;
    }

    if (method === 'GET' && path === '/v2/recovery') {
      res.statusCode = 302;
      res.setHeader('location', '/v2/vaults');
      res.setHeader('cache-control', 'no-store');
      res.end();
      return;
    }

    const route = parseRouteV2(path, url.search);
    if (route.version === 'v1') {
      if (options.v1Handler) {
        const handled = await options.v1Handler(req, res, route);
        if (handled) return;
      }
      if (method !== 'GET') {
        throw new HttpApiFailure('ABSENT', false);
      }
      sendBytes(res, 200, 'text/html; charset=utf-8', renderV1PreservedHtml(route, network));
      return;
    }

    if (route.version === 'v2') {
      if (method !== 'GET') {
        throw new HttpApiFailure('ABSENT', false);
      }
      const baseCtx = defaultPageContext({ network, genesis, org, orgName });
      const ctx = options.getInitialContext
        ? await options.getInitialContext(route, req)
        : baseCtx;
      const bootExtra = options.getBootstrapState?.(route) ?? null;
      const configPayload = JSON.stringify({
        network,
        genesis,
        org,
        orgName,
        role: ctx.role,
        gatewayConfigured: gatewayUrl !== null,
        observerConfigured: observerUrl !== null || options.ownerTxRuntime?.provider !== undefined,
        ownerTxConfigured: options.ownerTxRuntime !== undefined,
        ...(bootExtra?.initialContext ? { initialContext: bootExtra.initialContext } : {}),
        ...(bootExtra?.initialRead ? { initialRead: bootExtra.initialRead } : {}),
        ...(bootExtra?.deploymentManifest
          ? { deploymentManifest: bootExtra.deploymentManifest }
          : {}),
        ...(bootExtra?.accountManifest ? { accountManifest: bootExtra.accountManifest } : {}),
      });
      const html = renderHtmlDocument({
        title: titleV2(route),
        cssHref: '/v2/assets/styles.css',
        scriptHref: '/v2/assets/app.js',
        bodyHtml: renderShellHtml(route, ctx),
        configJson: configPayload,
      });
      sendBytes(res, 200, 'text/html; charset=utf-8', html);
      return;
    }

    if (method !== 'GET') {
      throw new HttpApiFailure('ABSENT', false);
    }
    const notFoundHtml = renderHtmlDocument({
      title: 'Page not found - WarpPact',
      cssHref: '/v2/assets/styles.css',
      scriptHref: null,
      bodyHtml: `<main id="main" tabindex="-1"><h1 tabindex="-1">Page not found</h1><p><a href="/v2/overview">Open WarpPact V2</a> | <a href="/">Open V1 Console</a></p></main>`,
    });
    sendBytes(res, 404, 'text/html; charset=utf-8', notFoundHtml);
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        await handleRequest(req, res);
      } catch (err) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        let failure: Failure;
        if (err instanceof HttpApiFailure) {
          failure = err.toJSON();
        } else if (err instanceof WebRecoveryError) {
          failure = err.toFailure();
        } else if (err instanceof SettlementError) {
          failure = err.toFailure();
        } else if (
          err &&
          typeof err === 'object' &&
          'code' in err &&
          typeof (err as { code: unknown }).code === 'string' &&
          (err as { code: string }).code in HTTP_STATUS_MAP
        ) {
          const e = err as { code: Failure['code']; op?: string | null; retryable?: boolean };
          failure = {
            code: e.code,
            op: typeof e.op === 'string' ? e.op : null,
            retryable: Boolean(e.retryable),
          };
        } else {
          failure = { code: 'UNKNOWN', op: null, retryable: true };
        }
        options.onLog?.('web.request_error', { code: failure.code, retryable: failure.retryable });
        sendJson(res, HTTP_STATUS_MAP[failure.code], failure);
      }
    })();
  });

  server.maxHeadersCount = 64;
  server.headersTimeout = 5_000;
  server.requestTimeout = 15_000;

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (!server.listening) return;
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
  };

  return {
    server,
    async listen(port = options.port ?? 8080, bindHost = host): Promise<WebServerHandleV2> {
      await new Promise<void>((resolve, reject) => {
        const onErr = (err: Error) => {
          server.removeListener('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          server.removeListener('error', onErr);
          resolve();
        };
        server.once('error', onErr);
        server.once('listening', onListen);
        server.listen(port, bindHost);
      });
      const addr = server.address() as AddressInfo;
      const resolvedHost = addr.address === '::' || addr.address === '0.0.0.0' ? '127.0.0.1' : addr.address;
      boundOrigin = `http://${resolvedHost}:${addr.port}`;
      return {
        server,
        host: resolvedHost,
        port: addr.port,
        origin: boundOrigin,
        close,
      };
    },
    close,
  };
}

export async function startWebConsoleV2(options: WebServerV2Options = {}): Promise<WebServerHandleV2> {
  const srv = await createWebConsoleServerV2(options);
  return srv.listen(options.port ?? 8080, options.host ?? '127.0.0.1');
}
