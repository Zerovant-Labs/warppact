import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { blake2b } from 'blakejs';
import type { Scope } from '../../../../shared/v2/index.ts';
import { PREPROD_GENESIS_HASH } from '../../../engine/src/v2/provider/index.ts';
import {
  createFacilitatorHttpClient,
  createMerchantHttpServer,
  requestBounded,
  type MerchantServerOptions,
} from './http.ts';
import {
  assertEvenHex,
  assertHex56,
  assertHex64,
  assertPositiveAmount,
  assertResourceUrl,
  CommerceError,
  fail,
} from './errors.ts';
import { createPreprodRegistry, decodeCardanoAddress, type CodecVectorRegistry, type CommerceProfile } from './mapping.ts';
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
  validateResourceBlob,
  type MerchantOrderStore,
  type QuoteStore,
  type ResourceBlob,
} from './store.ts';

interface CstCoseModule {
  readonly Crypto?: { readonly ready?: () => Promise<void> };
  readonly CoseSign1: {
    fromCbor(hex: string): { getPayload(): Uint8Array | null | undefined };
  };
  readonly getPublicKeyFromCoseKey: (coseKeyHex: string) => Uint8Array;
  readonly checkSignature: (
    dataHex: string,
    signed: { readonly key: string; readonly signature: string },
  ) => Promise<boolean>;
}

const requireCst = createRequire(import.meta.url);
const cstCose = requireCst('@meshsdk/core-cst') as CstCoseModule;

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export type MerchantEnvConfig = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly port: number;
  readonly host: string;
  readonly observerUrl: string;
  readonly vaultReadUrl: string | null;
  readonly vaultOwnersFile: string | null;
  readonly catalogFile: string | null;
  readonly dataDir: string;
  readonly hmacKeyFile: string | null;
  readonly accessTokenFile: string | null;
  readonly facilitatorUrl: string | null;
  readonly profile: CommerceProfile;
  readonly resourcePath: string;
  readonly allowedHosts: readonly string[];
  readonly allowedOwnerOrigins: readonly string[];
  readonly nodeSubmitUrl: string | null;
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
  const allowedHosts = (env.WARPPACT_MERCHANT_ALLOWED_HOSTS ?? env.WARPPACT_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    network: networkRaw,
    genesisHash,
    port,
    host: env.WARPPACT_MERCHANT_HOST ?? '127.0.0.1',
    observerUrl: env.WARPPACT_OBSERVER_URL ?? 'http://127.0.0.1:8091',
    vaultReadUrl: env.WARPPACT_VAULT_READ_URL?.trim() || null,
    vaultOwnersFile: env.WARPPACT_VAULT_OWNERS_FILE?.trim() || null,
    catalogFile: env.WARPPACT_CATALOG_FILE?.trim() || null,
    dataDir: env.WARPPACT_MERCHANT_DATA_DIR ?? './data/merchant',
    hmacKeyFile: env.WARPPACT_MERCHANT_HMAC_FILE ?? null,
    accessTokenFile: env.WARPPACT_MERCHANT_ACCESS_TOKEN_FILE ?? null,
    facilitatorUrl: env.WARPPACT_FACILITATOR_URL?.trim() || null,
    profile: profileRaw,
    resourcePath: env.WARPPACT_MERCHANT_RESOURCE_PATH ?? '/paid/resource',
    allowedHosts,
    allowedOwnerOrigins,
    nodeSubmitUrl: env.WARPPACT_NODE_SUBMIT_URL?.trim() || null,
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

function parseCatalogAsset(raw: unknown): { readonly policy: string; readonly name: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID', 'Catalog entry asset must be an object { policy, name }');
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.policy !== 'string' || typeof rec.name !== 'string') {
    fail('INVALID', 'Catalog entry asset.policy and asset.name must be strings');
  }
  const policy = rec.policy.trim().toLowerCase();
  const name = rec.name.trim().toLowerCase();
  if (policy === '' && name === '') {
    return { policy: '', name: '' };
  }
  return {
    policy: assertHex56(policy, 'catalog.asset.policy'),
    name: assertEvenHex(name, 'catalog.asset.name', 64),
  };
}

function parseCatalogResource(raw: unknown): ResourceBlob {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID', 'Catalog entry resource must be an object');
  }
  const rec = raw as Record<string, unknown>;
  const mediaType =
    typeof rec.mediaType === 'string' && rec.mediaType.trim()
      ? rec.mediaType.trim()
      : typeof rec.contentType === 'string' && rec.contentType.trim()
        ? rec.contentType.trim()
        : 'application/json';
  let bodyBase64: string;
  if (typeof rec.bodyBase64 === 'string') {
    bodyBase64 = rec.bodyBase64;
  } else if (typeof rec.bodyText === 'string') {
    bodyBase64 = Buffer.from(rec.bodyText, 'utf8').toString('base64');
  } else if (typeof rec.body === 'string') {
    bodyBase64 = Buffer.from(rec.body, 'utf8').toString('base64');
  } else if (rec.bodyJson !== undefined) {
    bodyBase64 = Buffer.from(JSON.stringify(rec.bodyJson), 'utf8').toString('base64');
  } else {
    fail('INVALID', 'Catalog entry resource must include bodyBase64, bodyText, body, or bodyJson');
    throw new Error('unreachable');
  }
  return validateResourceBlob({ mediaType, bodyBase64 }).blob;
}

export function loadAndValidateCatalogFile(
  filePath: string,
  expectedPrefix: string,
  allowLoopbackHttp: boolean,
): readonly ResourceCatalogEntry[] {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch {
    fail('INVALID', `Unable to read WARPPACT_CATALOG_FILE at ${filePath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    fail('INVALID', 'WARPPACT_CATALOG_FILE contains malformed JSON');
  }

  const rawItems = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : null;
  if (!rawItems || rawItems.length === 0) {
    fail('INVALID', 'WARPPACT_CATALOG_FILE must contain a non-empty array of catalog entries');
  }

  const entries: ResourceCatalogEntry[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const row = rawItems[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      fail('INVALID', `Catalog entry ${i} must be an object`);
    }
    const rec = row as Record<string, unknown>;
    const hasPath = typeof rec.path === 'string' && rec.path.trim().length > 0;
    const hasUrl = typeof rec.url === 'string' && rec.url.trim().length > 0;
    if (!hasPath && !hasUrl) {
      fail('INVALID', `Catalog entry ${i} must specify url or path`);
    }
    let rawUrl: string;
    let matchByPath = false;
    if (hasUrl) {
      rawUrl = String(rec.url).trim();
    } else {
      const p = String(rec.path).trim();
      if (!p.startsWith('/')) {
        fail('INVALID', `Catalog entry ${i} path must start with '/'`);
      }
      rawUrl = `http://127.0.0.1:8084${p}`;
      matchByPath = true;
    }
    const normalizedUrl = assertResourceUrl(rawUrl, allowLoopbackHttp || matchByPath);
    if (typeof rec.payTo !== 'string' || rec.payTo.trim().length === 0) {
      fail('INVALID', `Catalog entry ${i} requires payTo address`);
    }
    const payTo = rec.payTo.trim();
    decodeCardanoAddress(payTo, expectedPrefix);
    const asset = parseCatalogAsset(rec.asset);
    const amount = assertPositiveAmount(rec.amount, `catalog[${i}].amount`);
    let maxTimeoutSeconds: number | undefined;
    if (rec.maxTimeoutSeconds !== undefined) {
      if (
        typeof rec.maxTimeoutSeconds !== 'number' ||
        !Number.isSafeInteger(rec.maxTimeoutSeconds) ||
        rec.maxTimeoutSeconds < 1 ||
        rec.maxTimeoutSeconds > 120
      ) {
        fail('INVALID', `Catalog entry ${i} maxTimeoutSeconds must be 1..120`);
      }
      maxTimeoutSeconds = rec.maxTimeoutSeconds;
    }
    let l1Confirmations: number | undefined;
    if (rec.l1Confirmations !== undefined) {
      if (
        typeof rec.l1Confirmations !== 'number' ||
        !Number.isSafeInteger(rec.l1Confirmations) ||
        rec.l1Confirmations < 1
      ) {
        fail('INVALID', `Catalog entry ${i} l1Confirmations must be >= 1`);
      }
      l1Confirmations = rec.l1Confirmations;
    }
    const merchantHash =
      rec.merchantHash !== undefined ? assertHex64(rec.merchantHash, `catalog[${i}].merchantHash`) : undefined;
    const blob = parseCatalogResource(rec.resource);
    entries.push({
      url: normalizedUrl,
      matchByPath,
      payTo,
      ...(merchantHash ? { merchantHash } : {}),
      asset,
      amount,
      ...(maxTimeoutSeconds !== undefined ? { maxTimeoutSeconds } : {}),
      ...(l1Confirmations !== undefined ? { l1Confirmations } : {}),
      fetchResource: async () => blob,
    });
  }
  return entries;
}

export function createDefaultCoseVerifier(): OwnerCoseVerifier {
  return async (message, coseKeyHex, coseSign1Hex, expectedOwnerKeyHash) => {
    try {
      await cstCose.Crypto?.ready?.();
      const pubBuf = Buffer.from(cstCose.getPublicKeyFromCoseKey(coseKeyHex));
      if (pubBuf.length !== 32) {
        return false;
      }
      const derivedKeyHash = Buffer.from(blake2b(pubBuf, undefined, 28)).toString('hex');
      if (derivedKeyHash !== expectedOwnerKeyHash.toLowerCase()) {
        return false;
      }
      const parsed = cstCose.CoseSign1.fromCbor(coseSign1Hex);
      const payload = parsed.getPayload();
      if (!payload || !Buffer.from(payload).equals(Buffer.from(message))) {
        return false;
      }
      const msgHex = Buffer.from(message).toString('hex');
      return await cstCose.checkSignature(msgHex, { key: coseKeyHex, signature: coseSign1Hex });
    } catch {
      return false;
    }
  };
}

function loadStaticVaultOwners(filePath: string | null): Map<string, readonly string[]> | null {
  if (!filePath) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    fail('INVALID', `Unable to read or parse WARPPACT_VAULT_OWNERS_FILE at ${filePath}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('INVALID', 'WARPPACT_VAULT_OWNERS_FILE must be a JSON object mapping account -> ownerKeyHash[]');
  }
  const map = new Map<string, readonly string[]>();
  for (const [acc, keys] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(keys)) {
      fail('INVALID', `WARPPACT_VAULT_OWNERS_FILE entry for ${acc} must be an array`);
    }
    const clean = keys.map((k, idx) => assertHex56(k, `vaultOwners[${acc}][${idx}]`));
    map.set(acc.trim().toLowerCase(), clean);
  }
  return map;
}

function createDefaultResolveVaultOwners(cfg: MerchantEnvConfig, allowLoopbackHttp: boolean) {
  const staticMap = loadStaticVaultOwners(cfg.vaultOwnersFile);
  return async (org: string, network: string, account: string): Promise<readonly string[]> => {
    const cleanAccount = account.trim().toLowerCase();
    const compositeKey = `${org.toLowerCase()}:${network.toLowerCase()}:${cleanAccount}`;
    if (staticMap) {
      const hit = staticMap.get(compositeKey) ?? staticMap.get(cleanAccount);
      if (hit) return hit;
    }
    if (cfg.vaultReadUrl) {
      try {
        const res = await requestBounded(
          cfg.vaultReadUrl,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ scope: { network, org, account: cleanAccount, principal: org } }),
          },
          { maxBytes: 131072, timeoutMs: 5000, allowLoopbackHttp },
        );
        if (res.status === 200) {
          const parsed = JSON.parse(res.body.toString('utf8')) as {
            readonly found?: boolean;
            readonly read?: { readonly state?: { readonly owners?: { readonly keys?: readonly string[] } } };
          };
          const keys = parsed.read?.state?.owners?.keys;
          if (parsed.found && Array.isArray(keys)) {
            return keys.map((k) => k.toLowerCase());
          }
        }
      } catch {
        // Fall through to direct observer read.
      }
    }
    try {
      const target = new URL(`/read?network=${encodeURIComponent(network)}&account=${encodeURIComponent(cleanAccount)}`, cfg.observerUrl).href;
      const res = await requestBounded(target, { method: 'GET' }, { maxBytes: 131072, timeoutMs: 5000, allowLoopbackHttp });
      if (res.status === 200) {
        const parsed = JSON.parse(res.body.toString('utf8')) as {
          readonly state?: { readonly owners?: { readonly keys?: readonly string[] } };
        };
        const keys = parsed.state?.owners?.keys;
        if (Array.isArray(keys)) {
          return keys.map((k) => k.toLowerCase());
        }
      }
    } catch {
      // Fail closed when vault owners cannot be resolved.
    }
    return [];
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
  readonly resolveVaultOwners?: (org: string, network: string, account: string) => readonly string[] | Promise<readonly string[]>;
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

  let catalog = options.catalog;
  if (catalog === undefined) {
    if (!cfg.catalogFile) {
      fail('INVALID', 'WARPPACT_CATALOG_FILE is required when starting merchant without injected catalog');
    }
    const netVec = (options.registry ?? createPreprodRegistry(cfg.genesisHash)).resolveNetwork(cfg.genesisHash);
    catalog = loadAndValidateCatalogFile(cfg.catalogFile, netVec.addressPrefix, allowLoopback);
  }

  const accessToken = cfg.accessTokenFile ? loadSecretFile(cfg.accessTokenFile) : undefined;
  if (!existsSync(cfg.dataDir)) {
    mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  }

  const merchantStore = openMerchantStore(join(cfg.dataDir, 'merchant.sqlite'));
  let quoteStore: QuoteStore;
  try {
    quoteStore = openQuoteStore(join(cfg.dataDir, 'quotes.sqlite'));
  } catch (err) {
    try {
      merchantStore.close();
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }

  let server: Server | undefined;
  try {
    const registry = options.registry ?? createPreprodRegistry(cfg.genesisHash);
    const observe = options.observe ?? createDefaultObserver(cfg.observerUrl, allowLoopback);

    let facilitator = options.facilitator;
    let x402Available = cfg.profile === 'x402-hosted' || cfg.profile === 'x402-self-hosted' ? Boolean(options.facilitator) : false;
    let x402Reason: string | null = x402Available ? null : cfg.profile === 'direct' ? 'direct profile' : null;
    if (!facilitator && (cfg.profile === 'x402-hosted' || cfg.profile === 'x402-self-hosted')) {
      if (cfg.facilitatorUrl) {
        facilitator = createFacilitatorHttpClient({
          profile: cfg.profile,
          endpoint: cfg.facilitatorUrl,
          expectedX402Network: cfg.network === 'preprod' ? 'cardano:preprod' : 'cardano:preview',
          fullLedgerValidationHook: cfg.profile === 'x402-self-hosted',
          allowLoopbackHttp: allowLoopback,
        });
        x402Available = true;
        x402Reason = null;
      } else {
        facilitator = createUnavailableFacilitatorPort();
        x402Available = false;
        x402Reason = 'WARPPACT_FACILITATOR_URL is not configured; x402 settlement is unavailable';
      }
    }

    const resolveVaultOwners = options.resolveVaultOwners ?? createDefaultResolveVaultOwners(cfg, allowLoopback);
    const verifyCose = options.verifyCose ?? createDefaultCoseVerifier();
    let merchantOrderPort = options.merchantOrderPort;
    if (!merchantOrderPort && cfg.profile === 'merchant-operated') {
      merchantOrderPort = {
        async submitOrder(quoteId, txHash, signedTxBase64) {
          if (cfg.nodeSubmitUrl && signedTxBase64) {
            const cborBytes = Buffer.from(signedTxBase64, 'base64');
            const res = await requestBounded(
              new URL('/submit', cfg.nodeSubmitUrl).href,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ signedTxCborHex: cborBytes.toString('hex') }),
              },
              { maxBytes: 65536, timeoutMs: 8000, allowLoopbackHttp: allowLoopback },
            );
            return {
              id: quoteId,
              tx: txHash,
              status: res.status >= 200 && res.status < 300 ? 'submitted' : 'rejected',
            };
          }
          const seen = await observe(txHash, `${txHash}#0`);
          if (seen.kind === 'included' || seen.kind === 'inMempool') {
            return { id: quoteId, tx: txHash, status: 'pending' };
          }
          return { id: quoteId, tx: txHash, status: 'submitted' };
        },
        async readOrder(quoteId) {
          return { id: quoteId, tx: null, status: 'pending' };
        },
      };
    }

    const merchant = createCommerceMerchant({
      profile: cfg.profile,
      merchantStore,
      quoteStore,
      registry,
      observe,
      facilitator,
      x402Available,
      x402Reason,
      fullLedgerValidationHook: cfg.profile === 'x402-self-hosted',
      merchantOrderPort,
      directSubmitter: options.directSubmitter,
      catalog,
      resolveVaultOwners,
      verifyCose,
      merchantSigner,
      allowLoopbackHttp: allowLoopback,
      clock: options.clock,
    });

    const catalogPaths = catalog.map((item) => new URL(item.url).pathname);
    const mergedResourcePaths = Array.from(new Set([...(options.resourcePaths ?? []), ...catalogPaths]));

    const serverOpts: MerchantServerOptions = {
      resourcePath: cfg.resourcePath,
      resourcePaths: mergedResourcePaths,
      allowedHosts: cfg.allowedHosts,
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
