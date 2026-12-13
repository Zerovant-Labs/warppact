import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OrgError, isOrgError } from './errors.ts';
import { createOrgRouter } from './http.ts';
import type { OrgHttpResponse, OrgRouterOptions } from './http.ts';

export type OrgHttpServerOptions = OrgRouterOptions & {
  readonly maxBodyBytes?: number;
};

export type OrgServerHandle = {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
};

async function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const rawLength = req.headers['content-length'];
  if (typeof rawLength === 'string') {
    const parsedLen = Number(rawLength);
    if (!Number.isFinite(parsedLen) || parsedLen < 0 || parsedLen > maxBytes) {
      throw new OrgError('INVALID', 'Request body exceeds maximum allowed size');
    }
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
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
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

function normalizeHeaders(headers: IncomingMessage['headers']): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) {
      out[k.toLowerCase()] = v.join(', ');
    } else if (typeof v === 'string') {
      out[k.toLowerCase()] = v;
    }
  }
  return out;
}

function writeResponse(res: ServerResponse, result: OrgHttpResponse): void {
  const contentType = result.contentType ?? 'application/json; charset=utf-8';
  const payload = contentType.startsWith('text/csv')
    ? String(result.body ?? '')
    : JSON.stringify(result.body);
  res.statusCode = result.status;
  res.setHeader('content-type', contentType);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(payload);
}

export function createOrgHttpServer(options: OrgHttpServerOptions) {
  const maxBodyBytes = options.maxBodyBytes ?? 262_144;
  const router = createOrgRouter(options);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const method = (req.method ?? 'GET').toUpperCase();
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');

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
        writeResponse(res, result);
      } catch (err) {
        if (isOrgError(err)) {
          writeResponse(res, { status: err.status, body: err.toFailure() });
          return;
        }
        const unknown = new OrgError('UNKNOWN', 'Internal server error');
        writeResponse(res, { status: unknown.status, body: unknown.toFailure() });
      }
    })();
  });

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

  const listen = async (port = 0, host = '127.0.0.1'): Promise<OrgServerHandle> => {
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
      server.listen(port, host);
    });
    const addr = server.address() as AddressInfo;
    const boundHost = addr.address === '::' ? '127.0.0.1' : addr.address;
    return {
      server,
      host: boundHost,
      port: addr.port,
      url: `http://${boundHost}:${addr.port}`,
      close,
    };
  };

  return {
    server,
    router,
    listen,
    close,
  };
}
