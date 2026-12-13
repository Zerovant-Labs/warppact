import { timingSafeEqual } from 'node:crypto';
import {
  WarpPactV2Error,
  sha256Hex,
  type OrgBase,
} from './codecs.ts';
import type { WarpPactV2Client } from './client.ts';
import type { CommerceClientV2 } from './commerce.ts';
import {
  FULL_TOOLS_V2,
  TOOLS_V2,
  callToolV2,
  isKnownMcpTool,
  type BoundMcpBase,
} from './mcp.ts';
import {
  ALLOWED_WALLET_SCOPES,
  FORBIDDEN_SIGNER_SCOPES,
  FORBIDDEN_TOOL_NAMES,
  TOOL_SPEC_BY_NAME,
  type AnyMcpToolName,
  type VerbScope,
} from './verbs.ts';

export const MAX_REMOTE_TOKEN_TTL_SECONDS = 900;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_S256_RE = /^[A-Za-z0-9_-]{43}$/;
const ALLOWED_SCOPE_SET: ReadonlySet<string> = new Set(ALLOWED_WALLET_SCOPES);

export type ProtectedResourceMetadata = {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
  readonly scopes_supported: readonly VerbScope[];
};

export type AuthServerMetadata = {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly response_types_supported: readonly ['code'];
  readonly grant_types_supported: readonly ['authorization_code'];
  readonly code_challenge_methods_supported: readonly ['S256'];
  readonly token_endpoint_auth_methods_supported: readonly ['none'];
  readonly scopes_supported: readonly VerbScope[];
};

export type ScopedTokenClaims = {
  readonly sub: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
  readonly scopes: readonly string[];
  readonly boundBase?: BoundMcpBase;
};

export type TokenVerifier = (token: string) => Promise<ScopedTokenClaims | null>;

export type OAuthAuthorizeRequest = {
  readonly response_type: string;
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly code_challenge: string;
  readonly code_challenge_method: string;
  readonly resource: string;
  readonly scope: string;
  readonly state?: string;
};

export type StoredAuthCodeGrant = {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly scopes: readonly VerbScope[];
  readonly expiresAtEpochSeconds: number;
};

export type OAuthTokenExchangeRequest = {
  readonly grant_type: string;
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly code: string;
  readonly code_verifier: string;
  readonly resource: string;
  readonly requestedTtlSeconds?: number;
};

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

function validateOrigin(origin: string, allowLoopbackHttp: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new WarpPactV2Error('INVALID');
  }
  const okProto =
    parsed.protocol === 'https:' ||
    (allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
  if (!okProto || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new WarpPactV2Error('INVALID');
  }
  return parsed.origin;
}

function validateRedirectUri(rawUri: string, allowLoopbackHttp: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new WarpPactV2Error('INVALID');
  }
  const okProto =
    parsed.protocol === 'https:' ||
    (allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
  if (!okProto || parsed.username || parsed.password || parsed.hash) {
    throw new WarpPactV2Error('INVALID');
  }
  return parsed.href;
}

export function validateRequestedScopes(rawScopes: readonly string[] | string): readonly VerbScope[] {
  const list =
    typeof rawScopes === 'string'
      ? rawScopes.trim().split(/\s+/).filter(Boolean)
      : rawScopes;
  if (list.length === 0) {
    throw new WarpPactV2Error('SCOPE');
  }
  const unique = new Set<VerbScope>();
  for (const s of list) {
    if (FORBIDDEN_SIGNER_SCOPES.has(s) || !ALLOWED_SCOPE_SET.has(s)) {
      throw new WarpPactV2Error('SCOPE');
    }
    unique.add(s as VerbScope);
  }
  return Array.from(unique);
}

export function buildProtectedResourceMetadata(
  origin: string,
  allowLoopbackHttp = false,
): ProtectedResourceMetadata {
  const normalized = validateOrigin(origin, allowLoopbackHttp);
  return {
    resource: `${normalized}/v2/mcp`,
    authorization_servers: [normalized],
    bearer_methods_supported: ['header'],
    scopes_supported: [...ALLOWED_WALLET_SCOPES],
  };
}

export function buildAuthServerMetadata(
  origin: string,
  allowLoopbackHttp = false,
): AuthServerMetadata {
  const normalized = validateOrigin(origin, allowLoopbackHttp);
  return {
    issuer: normalized,
    authorization_endpoint: `${normalized}/v2/oauth/authorize`,
    token_endpoint: `${normalized}/v2/oauth/token`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...ALLOWED_WALLET_SCOPES],
  };
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export async function derivePkceChallenge(verifier: string): Promise<string> {
  if (!PKCE_VERIFIER_RE.test(verifier)) {
    throw new WarpPactV2Error('INVALID');
  }
  const hashHex = await sha256Hex(verifier);
  const bytes = new Uint8Array(hashHex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hashHex.slice(i * 2, i * 2 + 2), 16);
  }
  return toBase64Url(bytes);
}

export async function createPkcePair(): Promise<{
  readonly verifier: string;
  readonly challenge: string;
  readonly method: 'S256';
}> {
  const random = new Uint8Array(32);
  globalThis.crypto.getRandomValues(random);
  const verifier = toBase64Url(random);
  const challenge = await derivePkceChallenge(verifier);
  return { verifier, challenge, method: 'S256' };
}

export async function verifyPkceChallenge(
  verifier: string,
  expectedChallenge: string,
  method: string,
): Promise<boolean> {
  if (
    method !== 'S256' ||
    !PKCE_VERIFIER_RE.test(verifier) ||
    !PKCE_CHALLENGE_S256_RE.test(expectedChallenge)
  ) {
    return false;
  }
  const derived = await derivePkceChallenge(verifier);
  const a = Buffer.from(derived, 'utf8');
  const b = Buffer.from(expectedChallenge, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validateOAuthAuthorizeRequest(
  req: OAuthAuthorizeRequest,
  origin: string,
  allowLoopbackHttp = false,
): {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly scopes: readonly VerbScope[];
} {
  const normalizedOrigin = validateOrigin(origin, allowLoopbackHttp);
  const expectedResource = `${normalizedOrigin}/v2/mcp`;
  if (req.response_type !== 'code') {
    throw new WarpPactV2Error('INVALID');
  }
  if (!req.client_id || !/^[A-Za-z0-9._-]{3,128}$/.test(req.client_id)) {
    throw new WarpPactV2Error('INVALID');
  }
  if (req.code_challenge_method !== 'S256' || !PKCE_CHALLENGE_S256_RE.test(req.code_challenge)) {
    throw new WarpPactV2Error('INVALID');
  }
  if (req.resource !== expectedResource) {
    throw new WarpPactV2Error('SCOPE');
  }
  const redirectUri = validateRedirectUri(req.redirect_uri, allowLoopbackHttp);
  const scopes = validateRequestedScopes(req.scope);
  return {
    clientId: req.client_id,
    redirectUri,
    codeChallenge: req.code_challenge,
    resource: expectedResource,
    scopes,
  };
}

export async function validateOAuthTokenExchange(
  req: OAuthTokenExchangeRequest,
  storedGrant: StoredAuthCodeGrant,
  origin: string,
  nowEpochSeconds: number,
  allowLoopbackHttp = false,
): Promise<{
  readonly scopes: readonly VerbScope[];
  readonly resource: string;
  readonly ttlSeconds: number;
}> {
  const normalizedOrigin = validateOrigin(origin, allowLoopbackHttp);
  const expectedResource = `${normalizedOrigin}/v2/mcp`;
  if (req.grant_type !== 'authorization_code') {
    throw new WarpPactV2Error('INVALID');
  }
  if (nowEpochSeconds >= storedGrant.expiresAtEpochSeconds) {
    throw new WarpPactV2Error('AUTH');
  }
  if (req.client_id !== storedGrant.clientId || req.redirect_uri !== storedGrant.redirectUri) {
    throw new WarpPactV2Error('AUTH');
  }
  if (req.resource !== expectedResource || storedGrant.resource !== expectedResource) {
    throw new WarpPactV2Error('SCOPE');
  }
  const pkceOk = await verifyPkceChallenge(req.code_verifier, storedGrant.codeChallenge, 'S256');
  if (!pkceOk) {
    throw new WarpPactV2Error('AUTH');
  }
  const ttlSeconds = req.requestedTtlSeconds ?? MAX_REMOTE_TOKEN_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds <= 0 ||
    ttlSeconds > MAX_REMOTE_TOKEN_TTL_SECONDS
  ) {
    throw new WarpPactV2Error('POLICY');
  }
  const scopes = validateRequestedScopes(storedGrant.scopes);
  return { scopes, resource: expectedResource, ttlSeconds };
}

export function validateScopedBearerToken(
  claims: ScopedTokenClaims | null,
  requiredScope: VerbScope | null,
  expectedResource: string,
  nowEpochSeconds: number,
): ScopedTokenClaims {
  if (!claims) throw new WarpPactV2Error('AUTH');
  if (!Number.isFinite(claims.iat) || !Number.isFinite(claims.exp)) {
    throw new WarpPactV2Error('AUTH');
  }
  if (claims.exp <= claims.iat || claims.exp - claims.iat > MAX_REMOTE_TOKEN_TTL_SECONDS) {
    throw new WarpPactV2Error('AUTH');
  }
  if (nowEpochSeconds < claims.iat || nowEpochSeconds >= claims.exp) {
    throw new WarpPactV2Error('AUTH');
  }
  if (claims.aud !== expectedResource) {
    throw new WarpPactV2Error('SCOPE');
  }
  if (!Array.isArray(claims.scopes) || claims.scopes.length === 0) {
    throw new WarpPactV2Error('SCOPE');
  }
  for (const s of claims.scopes) {
    if (FORBIDDEN_SIGNER_SCOPES.has(s) || !ALLOWED_SCOPE_SET.has(s)) {
      throw new WarpPactV2Error('SCOPE');
    }
  }
  if (requiredScope !== null && !claims.scopes.includes(requiredScope)) {
    throw new WarpPactV2Error('SCOPE');
  }
  return claims;
}

export type RemoteMcpRequest = {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly nowEpochSeconds?: number;
};

export type RemoteMcpResponse = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
};

const BASE_SEC_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
} as const;

function readHeader(
  headers: Readonly<Record<string, string | undefined>>,
  target: string,
): string | undefined {
  const lower = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function createRemoteMcpHandler(deps: {
  readonly origin: string;
  readonly allowLoopbackHttp?: boolean;
  readonly allowedOrigins?: readonly string[];
  readonly verifyToken: TokenVerifier;
  readonly client: WarpPactV2Client;
  readonly defaultBoundBase?: OrgBase;
  readonly includeMerchantTools?: boolean;
  readonly commerce?: CommerceClientV2;
}) {
  const allowLoopback = deps.allowLoopbackHttp ?? false;
  const normalizedOrigin = validateOrigin(deps.origin, allowLoopback);
  const allowedOriginSet = new Set<string>([
    normalizedOrigin,
    ...(deps.allowedOrigins ?? []).map((o) => validateOrigin(o, allowLoopback)),
  ]);
  const resource = `${normalizedOrigin}/v2/mcp`;
  const prm = buildProtectedResourceMetadata(normalizedOrigin, allowLoopback);
  const asm = buildAuthServerMetadata(normalizedOrigin, allowLoopback);
  const activeTools = (deps.includeMerchantTools ?? true) ? FULL_TOOLS_V2 : TOOLS_V2;

  return async function handleRemoteMcp(req: RemoteMcpRequest): Promise<RemoteMcpResponse> {
    if (req.method === 'GET' && req.path === '/.well-known/oauth-protected-resource') {
      return { status: 200, headers: { ...BASE_SEC_HEADERS }, body: prm };
    }
    if (req.method === 'GET' && req.path === '/.well-known/oauth-authorization-server') {
      return { status: 200, headers: { ...BASE_SEC_HEADERS }, body: asm };
    }
    if (req.method !== 'POST' || req.path !== '/v2/mcp') {
      return {
        status: 404,
        headers: { ...BASE_SEC_HEADERS },
        body: { code: 'ABSENT', op: null, retryable: false },
      };
    }

    const requestOrigin = readHeader(req.headers, 'origin');
    if (requestOrigin !== undefined) {
      let normalizedReqOrigin: string;
      try {
        normalizedReqOrigin = validateOrigin(requestOrigin, allowLoopback);
      } catch {
        return {
          status: 403,
          headers: { ...BASE_SEC_HEADERS },
          body: { code: 'SCOPE', op: null, retryable: false },
        };
      }
      if (!allowedOriginSet.has(normalizedReqOrigin)) {
        return {
          status: 403,
          headers: { ...BASE_SEC_HEADERS },
          body: { code: 'SCOPE', op: null, retryable: false },
        };
      }
    }

    const authHeader = readHeader(req.headers, 'authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return {
        status: 401,
        headers: {
          ...BASE_SEC_HEADERS,
          'www-authenticate': `Bearer resource_metadata="${normalizedOrigin}/.well-known/oauth-protected-resource"`,
        },
        body: { code: 'AUTH', op: null, retryable: false },
      };
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token.length < 8) {
      return {
        status: 401,
        headers: { ...BASE_SEC_HEADERS },
        body: { code: 'AUTH', op: null, retryable: false },
      };
    }

    const rawClaims = await deps.verifyToken(token);
    const nowSec = req.nowEpochSeconds ?? Math.floor(Date.now() / 1000);

    if (Array.isArray(req.body)) {
      return {
        status: 400,
        headers: { ...BASE_SEC_HEADERS },
        body: { code: 'INVALID', op: null, retryable: false },
      };
    }

    const payload = req.body as {
      readonly jsonrpc?: unknown;
      readonly id?: unknown;
      readonly method?: unknown;
      readonly params?: { readonly name?: unknown; readonly arguments?: unknown };
    } | null;

    if (!payload || typeof payload !== 'object' || payload.jsonrpc !== '2.0') {
      return {
        status: 400,
        headers: { ...BASE_SEC_HEADERS },
        body: { code: 'INVALID', op: null, retryable: false },
      };
    }

    try {
      if (payload.method === 'initialize') {
        validateScopedBearerToken(rawClaims, null, resource, nowSec);
        return {
          status: 200,
          headers: { ...BASE_SEC_HEADERS },
          body: {
            jsonrpc: '2.0',
            id: payload.id ?? null,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'warppact-v2-remote', version: '2.0.0' },
            },
          },
        };
      }

      if (payload.method === 'ping') {
        validateScopedBearerToken(rawClaims, null, resource, nowSec);
        return {
          status: 200,
          headers: { ...BASE_SEC_HEADERS },
          body: { jsonrpc: '2.0', id: payload.id ?? null, result: {} },
        };
      }

      if (payload.method === 'tools/list') {
        const claims = validateScopedBearerToken(rawClaims, null, resource, nowSec);
        const visible = activeTools.filter((tool) => {
          if (!isKnownMcpTool(tool.name)) return false;
          const spec = TOOL_SPEC_BY_NAME[tool.name];
          return claims.scopes.includes(spec.scope);
        });
        return {
          status: 200,
          headers: { ...BASE_SEC_HEADERS },
          body: { jsonrpc: '2.0', id: payload.id ?? null, result: { tools: visible } },
        };
      }

      if (payload.method === 'tools/call') {
        const toolName = payload.params?.name;
        if (typeof toolName === 'string' && FORBIDDEN_TOOL_NAMES.has(toolName)) {
          validateScopedBearerToken(rawClaims, null, resource, nowSec);
          throw new WarpPactV2Error('SCOPE');
        }
        if (typeof toolName !== 'string' || !isKnownMcpTool(toolName)) {
          return {
            status: 400,
            headers: { ...BASE_SEC_HEADERS },
            body: { code: 'INVALID', op: null, retryable: false },
          };
        }
        if (!activeTools.some((t) => t.name === toolName)) {
          return {
            status: 403,
            headers: { ...BASE_SEC_HEADERS },
            body: { code: 'SCOPE', op: null, retryable: false },
          };
        }
        const spec = TOOL_SPEC_BY_NAME[toolName as AnyMcpToolName];
        const claims = validateScopedBearerToken(rawClaims, spec.scope, resource, nowSec);
        const boundBase = claims.boundBase ?? deps.defaultBoundBase;
        const result = await callToolV2(
          deps.client,
          boundBase,
          toolName,
          payload.params?.arguments,
          new AbortController().signal,
          {
            commerce: deps.commerce,
            allowLoopbackHttp: allowLoopback,
          },
        );
        return {
          status: 200,
          headers: { ...BASE_SEC_HEADERS },
          body: { jsonrpc: '2.0', id: payload.id ?? null, result },
        };
      }

      return {
        status: 400,
        headers: { ...BASE_SEC_HEADERS },
        body: { code: 'INVALID', op: null, retryable: false },
      };
    } catch (error) {
      if (error instanceof WarpPactV2Error) {
        const status = error.code === 'AUTH' ? 401 : error.code === 'SCOPE' ? 403 : 400;
        return {
          status,
          headers: { ...BASE_SEC_HEADERS },
          body: error.toFailure(),
        };
      }
      return {
        status: 503,
        headers: { ...BASE_SEC_HEADERS },
        body: { code: 'UNKNOWN', op: null, retryable: true },
      };
    }
  };
}
