import {
  WarpPactV2Error,
  sha256Hex,
  type OrgBase,
} from './codecs.ts';
import type { WarpPactV2Client } from './client.ts';
import { TOOLS_V2, callToolV2, type BoundMcpBase } from './mcp.ts';
import { ALLOWED_WALLET_SCOPES, VERB_BY_MCP_TOOL, type McpToolName, type VerbScope } from './verbs.ts';

export const MAX_REMOTE_TOKEN_TTL_SECONDS = 900;
const FORBIDDEN_SIGNER_SCOPES = new Set(['sign', 'raw_sign', 'owner', 'admin', 'wallet.sign']);
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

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

function validateOrigin(origin: string, allowLoopbackHttp: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new WarpPactV2Error('INVALID');
  }
  const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  const okProto =
    parsed.protocol === 'https:' || (allowLoopbackHttp && parsed.protocol === 'http:' && loopback);
  if (!okProto || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new WarpPactV2Error('INVALID');
  }
  return parsed.origin;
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
  if (method !== 'S256' || !PKCE_VERIFIER_RE.test(verifier)) {
    return false;
  }
  const derived = await derivePkceChallenge(verifier);
  return derived === expectedChallenge;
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
  for (const s of claims.scopes) {
    if (FORBIDDEN_SIGNER_SCOPES.has(s)) {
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

export function createRemoteMcpHandler(deps: {
  readonly origin: string;
  readonly allowLoopbackHttp?: boolean;
  readonly verifyToken: TokenVerifier;
  readonly client: WarpPactV2Client;
  readonly defaultBoundBase?: OrgBase;
}) {
  const normalizedOrigin = validateOrigin(deps.origin, deps.allowLoopbackHttp ?? false);
  const resource = `${normalizedOrigin}/v2/mcp`;
  const prm = buildProtectedResourceMetadata(normalizedOrigin, deps.allowLoopbackHttp ?? false);
  const asm = buildAuthServerMetadata(normalizedOrigin, deps.allowLoopbackHttp ?? false);

  return async function handleRemoteMcp(req: RemoteMcpRequest): Promise<RemoteMcpResponse> {
    if (req.method === 'GET' && req.path === '/.well-known/oauth-protected-resource') {
      return { status: 200, headers: { 'content-type': 'application/json' }, body: prm };
    }
    if (req.method === 'GET' && req.path === '/.well-known/oauth-authorization-server') {
      return { status: 200, headers: { 'content-type': 'application/json' }, body: asm };
    }
    if (req.method !== 'POST' || req.path !== '/v2/mcp') {
      return {
        status: 404,
        headers: { 'content-type': 'application/json' },
        body: { code: 'ABSENT', op: null, retryable: false },
      };
    }

    const authHeader = req.headers.authorization ?? req.headers.Authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return {
        status: 401,
        headers: {
          'content-type': 'application/json',
          'www-authenticate': `Bearer resource_metadata="${normalizedOrigin}/.well-known/oauth-protected-resource"`,
        },
        body: { code: 'AUTH', op: null, retryable: false },
      };
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const rawClaims = await deps.verifyToken(token);
    const nowSec = req.nowEpochSeconds ?? Math.floor(Date.now() / 1000);

    const payload = req.body as {
      readonly jsonrpc?: unknown;
      readonly id?: unknown;
      readonly method?: unknown;
      readonly params?: { readonly name?: unknown; readonly arguments?: unknown };
    } | null;

    if (!payload || typeof payload !== 'object' || payload.jsonrpc !== '2.0') {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { code: 'INVALID', op: null, retryable: false },
      };
    }

    try {
      if (payload.method === 'tools/list') {
        const claims = validateScopedBearerToken(rawClaims, null, resource, nowSec);
        const visible = TOOLS_V2.filter((tool) => {
          const spec = VERB_BY_MCP_TOOL[tool.name as McpToolName];
          return claims.scopes.includes(spec.scope);
        });
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: { jsonrpc: '2.0', id: payload.id ?? null, result: { tools: visible } },
        };
      }

      if (payload.method === 'tools/call') {
        const toolName = payload.params?.name;
        if (typeof toolName !== 'string' || !Object.hasOwn(VERB_BY_MCP_TOOL, toolName)) {
          return {
            status: 400,
            headers: { 'content-type': 'application/json' },
            body: { code: 'INVALID', op: null, retryable: false },
          };
        }
        const spec = VERB_BY_MCP_TOOL[toolName as McpToolName];
        const claims = validateScopedBearerToken(rawClaims, spec.scope, resource, nowSec);
        const boundBase = claims.boundBase ?? deps.defaultBoundBase;
        const result = await callToolV2(
          deps.client,
          boundBase,
          toolName,
          payload.params?.arguments,
          new AbortController().signal,
        );
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: { jsonrpc: '2.0', id: payload.id ?? null, result },
        };
      }

      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { code: 'INVALID', op: null, retryable: false },
      };
    } catch (error) {
      if (error instanceof WarpPactV2Error) {
        const status = error.code === 'AUTH' ? 401 : error.code === 'SCOPE' ? 403 : 400;
        return {
          status,
          headers: { 'content-type': 'application/json' },
          body: error.toFailure(),
        };
      }
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: { code: 'UNKNOWN', op: null, retryable: true },
      };
    }
  };
}
