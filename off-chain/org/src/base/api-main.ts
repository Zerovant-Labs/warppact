import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  OrgError,
  createSqlitePgDriver,
  isOrgError,
} from './index.ts';
import type { DbAdapter } from './index.ts';
import { createTreasuryRouter } from '../treasury/service.ts';
import type { TreasuryRouterOptions } from '../treasury/service.ts';

const PREPROD_GENESIS_HASH =
  '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86';

export type ApiEnvConfig = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly port: number;
  readonly host: string;
  readonly observerUrl: string;
  readonly sqlitePath: string;
  readonly pgPasswordFile: string | null;
  readonly authHmacFile: string | null;
};

function resolveGenesisHash(raw: string | undefined, network: 'preprod' | 'devnet'): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed || trimmed === '0'.repeat(64)) {
    return network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32);
  }
  if (!/^[a-f0-9]{64}$/.test(trimmed)) {
    throw new OrgError('INVALID', 'WARPPACT_GENESIS_HASH must be 64 lowercase hex characters');
  }
  return trimmed;
}

export function parseApiEnvConfig(env: NodeJS.ProcessEnv = process.env): ApiEnvConfig {
  const netRaw = (env.NETWORK ?? 'preprod').trim().toLowerCase();
  if (netRaw !== 'preprod' && netRaw !== 'devnet') {
    throw new OrgError('INVALID', 'NETWORK must be preprod or devnet');
  }
  const portRaw = env.WARPPACT_API_PORT ?? '8082';
  const port = Number(portRaw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new OrgError('INVALID', 'WARPPACT_API_PORT must be an integer in 0..65535');
  }

  return {
    network: netRaw,
    genesisHash: resolveGenesisHash(env.WARPPACT_GENESIS_HASH, netRaw),
    port,
    host: (env.WARPPACT_API_HOST ?? '127.0.0.1').trim() || '127.0.0.1',
    observerUrl: env.WARPPACT_OBSERVER_URL?.trim() || 'http://127.0.0.1:8091',
    sqlitePath: env.WARPPACT_API_SQLITE_PATH?.trim() || ':memory:',
    pgPasswordFile: env.WARPPACT_PG_PASSWORD_FILE?.trim() || null,
    authHmacFile: env.WARPPACT_AUTH_HMAC_FILE?.trim() || null,
  };
}

export function loadSecretFile(filePath: string): string {
  try {
    const value = readFileSync(filePath, 'utf8').trim();
    if (!value) {
      throw new OrgError('AUTH', 'API secret file is empty');
    }
    return value;
  } catch (err) {
    if (err instanceof OrgError) throw err;
    throw new OrgError('AUTH', 'Unable to read API secret file');
  }
}

export function deriveHmacKeys(secret: string | Uint8Array): {
  readonly credentialPepper: Uint8Array;
  readonly cursorKey: Uint8Array;
  readonly sessionKey: Uint8Array;
  readonly internalKey: Uint8Array;
} {
  const material = typeof secret === 'string' ? Buffer.from(secret, 'utf8') : Buffer.from(secret);
  const derive = (label: string) =>
    new Uint8Array(createHash('sha256').update(material).update(':').update(label).digest());
  return {
    credentialPepper: derive('credential-pepper-v2'),
    cursorKey: derive('cursor-key-v2'),
    sessionKey: derive('session-key-v2'),
    internalKey: derive('internal-key-v2'),
  };
}

async function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const rawLength = req.headers['content-length'];
  if (typeof rawLength === 'string') {
    const parsedLen = Number(rawLength);
    if (!Number.isFinite(parsedLen) || parsedLen < 0 || parsedLen > maxBytes) {
      throw new OrgError('INVALID', 'Request body exceeds maximum allowed size');
    }
  }

  return new Promise<string>((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.destroy();
        fail(new OrgError('INVALID', 'Request body exceeds maximum allowed size'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolveBody(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => fail(err));
  });
}

function normalizeHeaders(headers: IncomingMessage['headers']): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) out[k.toLowerCase()] = v.join(', ');
    else if (typeof v === 'string') out[k.toLowerCase()] = v;
  }
  return out;
}

function writeResponse(
  res: ServerResponse,
  status: number,
  body: unknown,
  contentType = 'application/json; charset=utf-8'
): void {
  const payload = contentType.startsWith('text/csv') ? String(body ?? '') : JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('content-type', contentType);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(payload);
}

export type ApiMainOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly db?: DbAdapter & { readonly raw?: { close(): void } };
  readonly hmacSecret?: string | Uint8Array;
  readonly allowEphemeralSecret?: boolean;
  readonly requireProvisionedCredential?: boolean;
  readonly maxBodyBytes?: number;
  readonly clock?: () => bigint;
  readonly onSignalShutdown?: (signal: string) => void;
};

export type ApiRuntimeHandle = {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  readonly config: ApiEnvConfig;
  readonly db: DbAdapter;
  close(): Promise<void>;
};

export async function startApiMain(options: ApiMainOptions = {}): Promise<ApiRuntimeHandle> {
  const cfg = parseApiEnvConfig(options.env);
  const maxBodyBytes = options.maxBodyBytes ?? 262_144;

  if (cfg.pgPasswordFile) {
    loadSecretFile(cfg.pgPasswordFile);
  }

  let hmacSecret = options.hmacSecret;
  if (!hmacSecret) {
    if (cfg.authHmacFile) {
      hmacSecret = loadSecretFile(cfg.authHmacFile);
    } else if (options.allowEphemeralSecret) {
      hmacSecret = randomBytes(32);
    } else {
      throw new OrgError('AUTH', 'WARPPACT_AUTH_HMAC_FILE is required');
    }
  }

  const keys = deriveHmacKeys(hmacSecret);
  const db = options.db ?? createSqlitePgDriver({ path: cfg.sqlitePath });
  const routerOpts: TreasuryRouterOptions = {
    db,
    credentialPepper: keys.credentialPepper,
    cursorKey: keys.cursorKey,
    sessionKey: keys.sessionKey,
    internalKey: keys.internalKey,
    requireProvisionedCredential: options.requireProvisionedCredential ?? true,
    clock: options.clock,
  };
  const router = createTreasuryRouter(routerOpts);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const method = (req.method ?? 'GET').toUpperCase();
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');

        if (method === 'GET' && url.pathname === '/health') {
          writeResponse(res, 200, {
            status: 'ok',
            service: 'warppact-api',
            network: cfg.network,
            genesisHash: cfg.genesisHash,
          });
          return;
        }

        const query: Record<string, string | undefined> = {};
        const seenKeys = new Set<string>();
        for (const [k, v] of url.searchParams.entries()) {
          if (seenKeys.has(k)) {
            throw new OrgError('INVALID', `Duplicate query parameter ${k}`);
          }
          seenKeys.add(k);
          query[k] = v;
        }

        let body: unknown = undefined;
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          const rawBody = await readBoundedBody(req, maxBodyBytes);
          if (rawBody.trim().length > 0) {
            try {
              body = JSON.parse(rawBody);
            } catch {
              throw new OrgError('INVALID', 'Malformed JSON request body');
            }
          }
        }

        const result = await router.handle({
          method,
          path: url.pathname,
          query,
          headers: normalizeHeaders(req.headers),
          body,
        });
        writeResponse(res, result.status, result.body, result.contentType);
      } catch (err) {
        if (isOrgError(err)) {
          writeResponse(res, err.status, err.toFailure());
          return;
        }
        const unknown = new OrgError('UNKNOWN', 'Internal server error');
        writeResponse(res, unknown.status, unknown.toFailure());
      }
    })();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onErr = (err: Error) => {
      server.removeListener('listening', onListen);
      rejectListen(err);
    };
    const onListen = () => {
      server.removeListener('error', onErr);
      resolveListen();
    };
    server.once('error', onErr);
    server.once('listening', onListen);
    server.listen(cfg.port, cfg.host);
  });

  const addr = server.address() as AddressInfo;
  const boundHost = addr.address === '::' ? '127.0.0.1' : addr.address;
  const origin = `http://${boundHost}:${addr.port}`;

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    process.removeListener('SIGTERM', handleSignal);
    process.removeListener('SIGINT', handleSignal);
    if (server.listening) {
      server.closeIdleConnections?.();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
    }
    try {
      (db as { raw?: { close(): void } }).raw?.close();
    } catch {
      // Ignore close error on shutdown.
    }
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    void close()
      .then(() => {
        options.onSignalShutdown?.(signal);
      })
      .catch(() => {
        options.onSignalShutdown?.(signal);
      });
  };

  process.once('SIGTERM', handleSignal);
  process.once('SIGINT', handleSignal);

  return {
    server,
    host: boundHost,
    port: addr.port,
    origin,
    config: cfg,
    db,
    close,
  };
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainEntrypoint()) {
  startApiMain({
    onSignalShutdown: () => {
      process.exitCode = 0;
    },
  })
    .then((handle) => {
      process.stdout.write(
        `${JSON.stringify({
          service: 'warppact-api',
          network: handle.config.network,
          genesisHash: handle.config.genesisHash,
          origin: handle.origin,
        })}\n`
      );
    })
    .catch((err: unknown) => {
      const code = isOrgError(err) ? err.code : 'UNKNOWN';
      process.stderr.write(`${JSON.stringify({ error: { code } })}\n`);
      process.exitCode = 1;
    });
}
