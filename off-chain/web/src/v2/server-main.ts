/// <reference types="node" />
import { readFileSync } from 'node:fs';
import {
  DEFAULT_KOIOS_PREPROD_URL,
  DEMETER_BLOCKFROST_PREPROD_URL,
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_PARAMS,
  createBlockfrostV2Adapter,
  createFailoverProviderAdapter,
  createKoiosV2Adapter,
  createOgmiosKupoV2Adapter,
  type ProviderAdapter,
} from '../../../engine/src/v2/provider/index.ts';
import { createLiveVaultScriptRegistry } from '../../../engine/src/v2/settlement/index.ts';
import type { NetworkKind } from './explorer.ts';
import { PREPROD_GENESIS_HASH, startWebConsoleV2 } from './server.ts';

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new RangeError('WARPPACT_WEB_PORT must be an integer between 0 and 65535');
  }
  return parsed;
}

function resolveNetwork(raw: string | undefined): NetworkKind {
  const val = (raw ?? 'preprod').trim().toLowerCase();
  if (val === 'preprod' || val === 'devnet') return val;
  throw new RangeError('NETWORK must be preprod or devnet');
}

function resolveGenesis(raw: string | undefined, network: NetworkKind): string {
  const val = (raw ?? '').trim().toLowerCase();
  if (val === '' || val === '0'.repeat(64)) {
    return network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32);
  }
  if (!/^[a-f0-9]{64}$/.test(val)) {
    throw new RangeError('WARPPACT_GENESIS_HASH must be 64 lowercase hexadecimal characters');
  }
  return val;
}

function loadOptionalSecret(filePath: string | undefined, envFallback?: string): string | undefined {
  const cleanFile = filePath?.trim();
  if (cleanFile) {
    try {
      const val = readFileSync(cleanFile, 'utf8').trim();
      if (val.length > 0) return val;
    } catch {
      // Secret file may be omitted in koios-only / CI environments.
    }
  }
  const fallback = envFallback?.trim();
  return fallback && fallback.length > 0 ? fallback : undefined;
}

function createWebProviderAdapter(
  network: NetworkKind,
  genesisHash: string,
  env: NodeJS.ProcessEnv = process.env,
): ProviderAdapter {
  const profile = (env.WARPPACT_PROVIDER_PROFILE ?? 'koios-preprod').trim().toLowerCase();
  const providerKey = loadOptionalSecret(env.WARPPACT_PROVIDER_KEY_FILE, env.BLOCKFROST_PROJECT_ID);
  const koiosToken = loadOptionalSecret(env.WARPPACT_KOIOS_TOKEN_FILE, env.WARPPACT_KOIOS_TOKEN);
  const koiosUrl = env.WARPPACT_KOIOS_URL?.trim() || DEFAULT_KOIOS_PREPROD_URL;
  const blockfrostUrl = env.WARPPACT_BLOCKFROST_URL?.trim() || DEMETER_BLOCKFROST_PREPROD_URL;
  const ogmiosUrl = env.WARPPACT_OGMIOS_URL?.trim() || null;
  const kupoUrl = env.WARPPACT_KUPO_URL?.trim() || null;

  const koiosAdapter = createKoiosV2Adapter({
    name: network === 'preprod' ? 'koios-preprod' : 'devnet-koios',
    role: 'observer',
    network,
    baseUrl: koiosUrl,
    bearerToken: koiosToken,
    genesisHash,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: network === 'preprod' ? PREPROD_CHECKPOINT : undefined,
  });

  if (network !== 'preprod') {
    return koiosAdapter;
  }

  const bfAdapter =
    providerKey && profile.includes('blockfrost')
      ? createBlockfrostV2Adapter({
          name: 'blockfrost-preprod',
          role: 'primary',
          network: 'preprod',
          baseUrl: blockfrostUrl,
          projectId: providerKey,
          genesisHash,
          genesis: PREPROD_GENESIS_PARAMS,
          era: PREPROD_ERA_PROFILE,
          checkpoint: PREPROD_CHECKPOINT,
        })
      : null;

  const ogmiosAdapter =
    ogmiosUrl && kupoUrl
      ? createOgmiosKupoV2Adapter({
          name: 'ogmios-kupo-preprod',
          role: 'primary',
          network: 'preprod',
          ogmiosUrl,
          kupoUrl,
          genesisHash,
          genesis: PREPROD_GENESIS_PARAMS,
          era: PREPROD_ERA_PROFILE,
          checkpoint: PREPROD_CHECKPOINT,
        })
      : null;

  if (ogmiosAdapter && bfAdapter) {
    return createFailoverProviderAdapter({
      name: 'web-preprod-failover',
      primary: ogmiosAdapter,
      fallbacks: [bfAdapter, koiosAdapter],
    });
  }
  if (ogmiosAdapter) {
    return createFailoverProviderAdapter({
      name: 'web-preprod-ogmios-koios',
      primary: ogmiosAdapter,
      fallbacks: [koiosAdapter],
    });
  }
  if (bfAdapter) {
    return createFailoverProviderAdapter({
      name: 'web-preprod-blockfrost-koios',
      primary: bfAdapter,
      fallbacks: [koiosAdapter],
    });
  }
  return koiosAdapter;
}

async function main(): Promise<void> {
  const network = resolveNetwork(process.env.NETWORK);
  const genesis = resolveGenesis(process.env.WARPPACT_GENESIS_HASH, network);
  const port = parsePort(process.env.WARPPACT_WEB_PORT, 8080);
  const host = (process.env.WARPPACT_WEB_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const allowedHosts = (process.env.WARPPACT_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);

  const scripts = createLiveVaultScriptRegistry();
  const provider = createWebProviderAdapter(network, genesis);
  const guardRef = process.env.WARPPACT_GUARD_REF?.trim().toLowerCase() || undefined;
  const genesisDigest =
    network === 'preprod' ? PREPROD_GENESIS_DIGEST : genesis;

  const handle = await startWebConsoleV2({
    network,
    genesis,
    host,
    port,
    allowedHosts,
    apiUrl: process.env.WARPPACT_API_URL ?? null,
    gatewayUrl: process.env.WARPPACT_GATEWAY_URL ?? null,
    merchantUrl: process.env.WARPPACT_MERCHANT_URL ?? null,
    observerUrl: process.env.WARPPACT_OBSERVER_URL ?? null,
    nodeSubmitUrl: process.env.WARPPACT_NODE_SUBMIT_URL ?? null,
    ownerTxRuntime: {
      genesisHash: genesis,
      genesisDigest,
      provider,
      scripts,
      guardRef,
      requireGuardRef: network === 'preprod',
    },
  });

  process.stdout.write(
    `${JSON.stringify({ service: 'warppact-web', network, genesis, origin: handle.origin, guardRefConfigured: Boolean(guardRef) })}\n`,
  );

  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
