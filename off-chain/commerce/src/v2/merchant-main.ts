import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Scope } from '../../../../shared/v2/index.ts';
import { PREPROD_GENESIS_HASH } from '../../../engine/src/v2/provider/index.ts';
import {
  createFacilitatorHttpClient,
  createMerchantHttpServer,
  requestBounded,
  type MerchantServerOptions,
} from './http.ts';
import { assertHex64, CommerceError, fail } from './errors.ts';
import { createPreprodRegistry, type CodecVectorRegistry, type CommerceProfile } from './mapping.ts';
import {
  createCommerceMerchant,
  type ChainObserver,
  type CommerceMerchant,
  type DirectSubmissionPort,
  type FacilitatorPort,
  type MerchantOrderPort,
  type ResourceCatalogEntry,
} from './merchant.ts';
import {
  createMerchantReceiptSigner,
  type MerchantReceiptSigner,
  type OwnerCoseVerifier,
} from './owner-auth.ts';
import {
  openMerchantStore,
  openQuoteStore,
  type MerchantOrderStore,
  type QuoteStore,
} from './store.ts';

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export type MerchantEnvConfig = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly port: number;
  readonly host: string;
  readonly observerUrl: string;
  readonly dataDir: string;
  readonly hmacKeyFile: string | null;
  readonly accessTokenFile: string | null;
  readonly facilitatorUrl: string | null;
  readonly profile: CommerceProfile;
  readonly resourcePath: string;
  readonly allowedOwnerOrigins: readonly string[];
  readonly allowLoopbackHttp: boolean;
};

export function parseMerchantEnvConfig(env: NodeJS.ProcessEnv = process.env): MerchantEnvConfig {
  const networkRaw = env.NETWORK ?? 'preprod';
  if (networkRaw !== 'preprod' && networkRaw !== 'devnet') {
    fail('INVALID', 'NETWORK must be preprod or devnet');
  }
  const genesisHash = env.WARPPACT_GENESIS_HASH
    ? assertHex64(env.WARPPACT_GENESIS_HASH, 'WARPPACT_GENESIS_HASH')
    : PREPROD_GENESIS_HASH;
  const portRaw = env.WARPPACT_MERCHANT_PORT ?? '8084';
  const port = Number(portRaw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    fail('INVALID', 'WARPPACT_MERCHANT_PORT must be an integer in 0..65535');
  }
  const profileRaw = env.WARPPACT_MERCHANT_PROFILE ?? 'x402-self-hosted';
  if (
    profileRaw !== 'x402-hosted' &&
    profileRaw !== 'x402-self-hosted' &&
    profileRaw !== 'merchant-operated' &&
    profileRaw !== 'direct'
  ) {
    fail('INVALID', 'Invalid WARPPACT_MERCHANT_PROFILE');
  }
  const allowedOwnerOrigins = (env.WARPPACT_MERCHANT_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    network: networkRaw,
    genesisHash,
    port,
    host: env.WARPPACT_MERCHANT_HOST ?? '127.0.0.1',
    observerUrl: env.WARPPACT_OBSERVER_URL ?? 'http://127.0.0.1:8091',
    dataDir: env.WARPPACT_MERCHANT_DATA_DIR ?? './data/merchant',
    hmacKeyFile: env.WARPPACT_MERCHANT_HMAC_FILE ?? null,
    accessTokenFile: env.WARPPACT_MERCHANT_ACCESS_TOKEN_FILE ?? null,
    facilitatorUrl: env.WARPPACT_FACILITATOR_URL ?? null,
    profile: profileRaw,
    resourcePath: env.WARPPACT_MERCHANT_RESOURCE_PATH ?? '/paid/resource',
    allowedOwnerOrigins,
    allowLoopbackHttp: env.WARPPACT_ALLOW_LOOPBACK_HTTP === 'true',
  };
}

export function loadSecretFile(filePath: string): string {
  try {
    const value = readFileSync(filePath, 'utf8').trim();
    if (!value) {
      fail('AUTH', 'Merchant secret file is empty');
    }
    return value;
  } catch (err) {
    if (err instanceof CommerceError) throw err;
    fail('AUTH', 'Unable to read merchant secret file');
  }
}

export function deriveMerchantReceiptSignerFromSecret(secret: string): MerchantReceiptSigner {
  const seed = /^[a-f0-9]{64}$/i.test(secret)
    ? Buffer.from(secret, 'hex')
    : createHash('sha256').update(secret, 'utf8').digest();
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: 'jwk' });
  const pubHex = Buffer.from(String(jwk.x), 'base64url').toString('hex');
  return createMerchantReceiptSigner(privateKey, pubHex);
}

function createEphemeralReceiptSigner(): MerchantReceiptSigner {
  const pair = generateKeyPairSync('ed25519');
  const pubHex = Buffer.from(String(pair.publicKey.export({ format: 'jwk' }).x), 'base64url').toString('hex');
  return createMerchantReceiptSigner(pair.privateKey, pubHex);
}

function createDefaultObserver(observerUrl: string, allowLoopbackHttp: boolean): ChainObserver {
  return async (txHash) => {
    try {
      const target = new URL(`/tx/${txHash}`, observerUrl).href;
      const res = await requestBounded(target, { method: 'GET' }, { maxBytes: 65536, timeoutMs: 5000, allowLoopbackHttp });
      if (res.status === 404) {
        return { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] };
      }
      if (res.status !== 200) {
        return { kind: 'unknown', point: null, depth: '0', success: null, outputs: [] };
      }
      const data = JSON.parse(res.body.toString('utf8')) as {
        kind?: string;
        point?: { slot: string; block: string } | null;
        depth?: string;
        success?: boolean | null;
        outputs?: Array<{ address: string; lovelace: string; assets: Record<string, string> }>;
      };
      return {
        kind: (data.kind as 'included' | 'unseen' | 'inMempool' | 'unknown') ?? 'unknown',
        point: data.point ?? null,
        depth: data.depth ?? '0',
        success: data.success ?? null,
        outputs: data.outputs ?? [],
      };
    } catch {
      return { kind: 'unknown', point: null, depth: '0', success: null, outputs: [] };
    }
  };
}

function createUnavailableFacilitatorPort(): FacilitatorPort {
  return {
    async verify() {
      return { status: 'unknown', invalidReason: 'facilitator_unconfigured' };
    },
    async settle() {
      return { status: 'unknown', txId: null, reason: 'facilitator_unconfigured' };
    },
  };
}

export type MerchantMainOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly registry?: CodecVectorRegistry;
  readonly observe?: ChainObserver;
  readonly facilitator?: FacilitatorPort;
  readonly merchantOrderPort?: MerchantOrderPort;
  readonly directSubmitter?: DirectSubmissionPort;
  readonly catalog?: readonly ResourceCatalogEntry[];
  readonly resourcePaths?: readonly string[];
  readonly resolveVaultOwners?: (org: string, network: string, account: string) => readonly string[];
  readonly verifyCose?: OwnerCoseVerifier;
  readonly merchantSigner?: MerchantReceiptSigner;
  readonly defaultScope?: Scope;
  readonly allowEphemeralSecret?: boolean;
  readonly allowLoopbackHttp?: boolean;
  readonly clock?: () => bigint;
  readonly onSignalShutdown?: (signal: string) => void;
};

export type MerchantRuntimeHandle = {
  readonly merchant: CommerceMerchant;
  readonly server: Server;
  readonly origin: string;
  readonly port: number;
  readonly merchantStore: MerchantOrderStore;
  readonly quoteStore: QuoteStore;
  close(): Promise<void>;
};

export async function startMerchantMain(options: MerchantMainOptions = {}): Promise<MerchantRuntimeHandle> {
  const cfg = parseMerchantEnvConfig(options.env);
  const allowLoopback = options.allowLoopbackHttp ?? cfg.allowLoopbackHttp;

  let merchantSigner = options.merchantSigner;
  if (!merchantSigner) {
    if (cfg.hmacKeyFile) {
      merchantSigner = deriveMerchantReceiptSignerFromSecret(loadSecretFile(cfg.hmacKeyFile));
    } else if (options.allowEphemeralSecret) {
      merchantSigner = createEphemeralReceiptSigner();
    } else {
      fail('AUTH', 'WARPPACT_MERCHANT_HMAC_FILE is required');
    }
  }

  const accessToken = cfg.accessTokenFile ? loadSecretFile(cfg.accessTokenFile) : undefined;
  if (!existsSync(cfg.dataDir)) {
    mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  }

  const merchantStore = openMerchantStore(join(cfg.dataDir, 'merchant.sqlite'));
  const quoteStore = openQuoteStore(join(cfg.dataDir, 'quotes.sqlite'));

  let server: Server | undefined;
  try {
    const registry = options.registry ?? createPreprodRegistry(cfg.genesisHash);
    const observe = options.observe ?? createDefaultObserver(cfg.observerUrl, allowLoopback);

    let facilitator = options.facilitator;
    if (!facilitator && (cfg.profile === 'x402-hosted' || cfg.profile === 'x402-self-hosted')) {
      if (cfg.facilitatorUrl) {
        facilitator = createFacilitatorHttpClient({
          profile: cfg.profile,
          endpoint: cfg.facilitatorUrl,
          expectedX402Network: cfg.network === 'preprod' ? 'cardano:preprod' : 'cardano:preview',
          fullLedgerValidationHook: cfg.profile === 'x402-self-hosted',
          allowLoopbackHttp: allowLoopback,
        });
      } else {
        facilitator = createUnavailableFacilitatorPort();
      }
    }

    const merchant = createCommerceMerchant({
      profile: cfg.profile,
      merchantStore,
      quoteStore,
      registry,
      observe,
      facilitator,
      fullLedgerValidationHook: cfg.profile === 'x402-self-hosted',
      merchantOrderPort: options.merchantOrderPort,
      directSubmitter: options.directSubmitter,
      catalog: options.catalog,
      resolveVaultOwners: options.resolveVaultOwners,
      verifyCose: options.verifyCose,
      merchantSigner,
      allowLoopbackHttp: allowLoopback,
      clock: options.clock,
    });

    const serverOpts: MerchantServerOptions = {
      resourcePath: cfg.resourcePath,
      resourcePaths: options.resourcePaths,
      allowedOwnerOrigins: cfg.allowedOwnerOrigins,
      accessToken,
      defaultScope: options.defaultScope,
      allowLoopbackHttp: allowLoopback,
    };
    server = createMerchantHttpServer(merchant, serverOpts);

    await new Promise<void>((resolveListen, rejectListen) => {
      server!.once('error', rejectListen);
      server!.listen(cfg.port, cfg.host, () => {
        server!.removeListener('error', rejectListen);
        resolveListen();
      });
    });

    const addr = server.address();
    const boundPort = addr && typeof addr !== 'string' ? addr.port : cfg.port;
    const protocol = allowLoopback ? 'http' : 'https';
    const origin = `${protocol}://${cfg.host}:${boundPort}`;

    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      process.removeListener('SIGTERM', handleSignal);
      process.removeListener('SIGINT', handleSignal);
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
      }
      quoteStore.close();
      merchantStore.close();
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
      merchant,
      server,
      origin,
      port: boundPort,
      merchantStore,
      quoteStore,
      close,
    };
  } catch (err) {
    try {
      server?.closeAllConnections?.();
      server?.close();
    } catch {
      // Ignore cleanup error.
    }
    try {
      quoteStore.close();
    } catch {
      // Ignore cleanup error.
    }
    try {
      merchantStore.close();
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainEntrypoint()) {
  startMerchantMain({
    allowLoopbackHttp: process.env.WARPPACT_ALLOW_LOOPBACK_HTTP !== 'false',
    onSignalShutdown: () => {
      process.exitCode = 0;
    },
  }).catch((err: unknown) => {
    const code = err instanceof CommerceError ? err.code : 'UNKNOWN';
    process.stderr.write(`${JSON.stringify({ error: { code } })}\n`);
    process.exitCode = 1;
  });
}
