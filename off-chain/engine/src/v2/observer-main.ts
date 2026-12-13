import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_KOIOS_PREPROD_URL,
  DEMETER_BLOCKFROST_PREPROD_URL,
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  ProviderV2Error,
  createKoiosV2Adapter,
  createPreprodProviderRuntime,
  createProviderReadiness,
  scrubProviderSecret,
} from './provider/index.ts';
import type {
  PreprodProviderProfileConfig,
  ProviderAdapter,
  ProviderNetwork,
  ReadinessSnapshot,
} from './provider/index.ts';

export type ObserverEnvConfig = {
  readonly network: ProviderNetwork;
  readonly genesisHash: string;
  readonly port: number;
  readonly host: string;
  readonly providerProfile: string;
  readonly mode: 'read-only';
  readonly tipMaxLagSlots: string;
  readonly minConfirmBlocks: string;
  readonly providerKeyFile: string | null;
  readonly pgPasswordFile: string | null;
  readonly blockfrostUrl: string | null;
  readonly koiosUrl: string | null;
  readonly ogmiosUrl: string | null;
  readonly kupoUrl: string | null;
};

function resolveGenesisHash(raw: string | undefined, network: ProviderNetwork): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed || trimmed === '0'.repeat(64)) {
    return network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32);
  }
  if (!/^[a-f0-9]{64}$/.test(trimmed)) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'WARPPACT_GENESIS_HASH must be 64 lowercase hex characters');
  }
  return trimmed;
}

function parsePositiveIntString(raw: string | undefined, fallback: string, field: string): string {
  const val = (raw ?? fallback).trim();
  if (!/^[1-9][0-9]{0,18}$/.test(val)) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', `${field} must be a positive integer`);
  }
  return val;
}

export function parseObserverEnvConfig(env: NodeJS.ProcessEnv = process.env): ObserverEnvConfig {
  const netRaw = (env.NETWORK ?? 'preprod').trim().toLowerCase();
  if (netRaw !== 'preprod' && netRaw !== 'devnet') {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'NETWORK must be preprod or devnet');
  }
  const portRaw = env.WARPPACT_OBSERVER_PORT ?? '8091';
  const port = Number(portRaw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'WARPPACT_OBSERVER_PORT must be an integer in 0..65535');
  }
  const modeRaw = (env.WARPPACT_OBSERVER_MODE ?? 'read-only').trim();
  if (modeRaw !== 'read-only') {
    throw new ProviderV2Error('INVALID', 'INVALID_CONFIG', 'WARPPACT_OBSERVER_MODE must be read-only');
  }

  return {
    network: netRaw,
    genesisHash: resolveGenesisHash(env.WARPPACT_GENESIS_HASH, netRaw),
    port,
    host: (env.WARPPACT_OBSERVER_HOST ?? '127.0.0.1').trim() || '127.0.0.1',
    providerProfile: (env.WARPPACT_PROVIDER_PROFILE ?? 'koios-preprod').trim() || 'koios-preprod',
    mode: 'read-only',
    tipMaxLagSlots: parsePositiveIntString(env.WARPPACT_TIP_MAX_LAG_SLOTS, '120', 'WARPPACT_TIP_MAX_LAG_SLOTS'),
    minConfirmBlocks: parsePositiveIntString(env.WARPPACT_MIN_CONFIRM_BLOCKS, '3', 'WARPPACT_MIN_CONFIRM_BLOCKS'),
    providerKeyFile: env.WARPPACT_PROVIDER_KEY_FILE?.trim() || null,
    pgPasswordFile: env.WARPPACT_PG_PASSWORD_FILE?.trim() || null,
    blockfrostUrl: env.WARPPACT_BLOCKFROST_URL?.trim() || null,
    koiosUrl: env.WARPPACT_KOIOS_URL?.trim() || null,
    ogmiosUrl: env.WARPPACT_OGMIOS_URL?.trim() || null,
    kupoUrl: env.WARPPACT_KUPO_URL?.trim() || null,
  };
}

export function loadSecretFile(filePath: string): string {
  try {
    const value = readFileSync(filePath, 'utf8').trim();
    if (!value) {
      throw new ProviderV2Error('AUTH', 'INVALID_CONFIG', 'Observer secret file is empty');
    }
    return value;
  } catch (err) {
    if (err instanceof ProviderV2Error) throw err;
    throw new ProviderV2Error('AUTH', 'INVALID_CONFIG', 'Unable to read observer secret file');
  }
}

export type ObserverMainOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly providerRuntime?: ReturnType<typeof createPreprodProviderRuntime>;
  readonly secondaryObserver?: ProviderAdapter;
  readonly allowMissingSecrets?: boolean;
  readonly clock?: () => bigint;
  readonly onSignalShutdown?: (signal: string) => void;
};

export type ObserverRuntimeHandle = {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  readonly config: ObserverEnvConfig;
  close(): Promise<void>;
};

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(body));
}

export async function startObserverMain(options: ObserverMainOptions = {}): Promise<ObserverRuntimeHandle> {
  const cfg = parseObserverEnvConfig(options.env);
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const loadedSecrets: string[] = [];

  let providerKey: string | undefined = options.env?.BLOCKFROST_PROJECT_ID?.trim() || (!options.env ? process.env.BLOCKFROST_PROJECT_ID?.trim() : undefined) || undefined;
  if (!providerKey && cfg.providerKeyFile) {
    try {
      providerKey = loadSecretFile(cfg.providerKeyFile);
      loadedSecrets.push(providerKey);
    } catch (err) {
      if (!options.allowMissingSecrets) throw err;
    }
  }
  const koiosTokenFile = options.env
    ? options.env.WARPPACT_KOIOS_TOKEN_FILE?.trim()
    : process.env.WARPPACT_KOIOS_TOKEN_FILE?.trim();
  const koiosTokenEnv = options.env
    ? options.env.WARPPACT_KOIOS_TOKEN?.trim()
    : process.env.WARPPACT_KOIOS_TOKEN?.trim();
  let koiosToken: string | undefined = koiosTokenEnv || undefined;
  if (!koiosToken && koiosTokenFile) {
    try {
      koiosToken = loadSecretFile(koiosTokenFile);
      loadedSecrets.push(koiosToken);
    } catch (err) {
      if (!options.allowMissingSecrets) throw err;
    }
  }
  if (cfg.pgPasswordFile) {
    try {
      loadedSecrets.push(loadSecretFile(cfg.pgPasswordFile));
    } catch (err) {
      if (!options.allowMissingSecrets) throw err;
    }
  }

  let runtime = options.providerRuntime ?? null;
  let singleAdapter: ProviderAdapter | null = null;

  if (!runtime && cfg.network === 'preprod') {
    const hasOgmiosKupo = Boolean(cfg.ogmiosUrl && cfg.kupoUrl);
    const hasBlockfrost = Boolean(providerKey && cfg.providerProfile.includes('blockfrost'));
    const hasDualSource = hasOgmiosKupo || hasBlockfrost || Boolean(options.secondaryObserver);

    if (cfg.providerProfile.includes('blockfrost') && !hasBlockfrost && !hasOgmiosKupo && !options.allowMissingSecrets) {
      throw new ProviderV2Error('AUTH', 'INVALID_CONFIG', 'Blockfrost provider key is required for blockfrost profile');
    }

    if (hasDualSource) {
      const profileCfg: PreprodProviderProfileConfig = {
        koios: {
          baseUrl: cfg.koiosUrl ?? DEFAULT_KOIOS_PREPROD_URL,
          bearerToken: koiosToken,
        },
        ...(hasBlockfrost
          ? {
              blockfrost: {
                baseUrl: cfg.blockfrostUrl ?? DEMETER_BLOCKFROST_PREPROD_URL,
                projectId: providerKey,
              },
            }
          : {}),
        ...(hasOgmiosKupo
          ? {
              ogmiosKupo: {
                ogmiosUrl: cfg.ogmiosUrl!,
                kupoUrl: cfg.kupoUrl!,
              },
            }
          : {}),
        secondaryObserver: options.secondaryObserver,
        maxTipSlotSkew: cfg.tipMaxLagSlots,
        minConfirmations: cfg.minConfirmBlocks,
        clock,
      };
      runtime = createPreprodProviderRuntime(profileCfg);
    } else {
      singleAdapter = createKoiosV2Adapter({
        name: 'koios-preprod',
        role: 'observer',
        network: 'preprod',
        baseUrl: cfg.koiosUrl ?? DEFAULT_KOIOS_PREPROD_URL,
        bearerToken: koiosToken,
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        era: PREPROD_ERA_PROFILE,
        checkpoint: PREPROD_CHECKPOINT,
        clock,
      });
    }
  }

  const readiness =
    runtime?.readiness ??
    createProviderReadiness({
      expectedGenesisHash: cfg.genesisHash,
      wallClockMs: clock,
      probe: async () => {
        if (!singleAdapter) {
          return {
            ready: false,
            genesisHash: cfg.genesisHash,
            reasonCode: 'INVALID_CONFIG' as const,
          };
        }
        const h = await singleAdapter.health(clock());
        return {
          ready: h.ready,
          genesisHash: h.genesisHash,
          reasonCode: h.reasonCode,
        };
      },
      writeCheck: async () => {
        throw new ProviderV2Error('POLICY', 'INVALID_CONFIG', 'Observer runs in read-only mode');
      },
    });

  let cachedSnapshot: ReadinessSnapshot | null = null;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const method = (req.method ?? 'GET').toUpperCase();
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');

        if (method === 'GET' && url.pathname === '/health') {
          writeJson(res, 200, {
            status: 'ok',
            service: 'warppact-observer',
            network: cfg.network,
            genesisHash: cfg.genesisHash,
            mode: cfg.mode,
            providerProfile: cfg.providerProfile,
            providerReady: cachedSnapshot?.ready ?? false,
            reasonCode: cachedSnapshot?.reasonCode ?? null,
          });
          return;
        }

        if (method === 'GET' && url.pathname === '/readiness') {
          const snap = await readiness.checkReadiness();
          cachedSnapshot = snap;
          writeJson(res, snap.ready ? 200 : 503, {
            ready: snap.ready,
            genesisHash: snap.genesisHash,
            reasonCode: snap.reasonCode,
            checkedAtMs: snap.checkedAtMs,
          });
          return;
        }

        const txMatch = /^\/tx\/([a-f0-9]{64})$/.exec(url.pathname);
        if (method === 'GET' && txMatch) {
          if (!runtime) {
            writeJson(res, 503, {
              kind: 'unknown',
              point: null,
              depth: '0',
              success: null,
              outputs: [],
            });
            return;
          }
          const obs = await runtime.dual.observeConfirmedTx(txMatch[1], undefined, undefined, clock());
          writeJson(res, 200, {
            kind: obs.status === 'confirmed' ? 'included' : 'unseen',
            point: obs.point,
            depth: obs.observer.depth,
            success: obs.observer.validContract,
            outputs: obs.observer.outputs,
          });
          return;
        }

        writeJson(res, 404, { error: { code: 'ABSENT' } });
      } catch (err) {
        const msg = err instanceof Error ? scrubProviderSecret(err.message, loadedSecrets) : 'Observer error';
        writeJson(res, 500, { error: { code: 'UNKNOWN', message: msg } });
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
    close,
  };
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainEntrypoint()) {
  startObserverMain({
    onSignalShutdown: () => {
      process.exitCode = 0;
    },
  })
    .then((handle) => {
      process.stdout.write(
        `${JSON.stringify({
          service: 'warppact-observer',
          network: handle.config.network,
          genesisHash: handle.config.genesisHash,
          origin: handle.origin,
        })}\n`
      );
    })
    .catch((err: unknown) => {
      const code = err instanceof ProviderV2Error ? err.code : 'UNKNOWN';
      process.stderr.write(`${JSON.stringify({ error: { code } })}\n`);
      process.exitCode = 1;
    });
}
