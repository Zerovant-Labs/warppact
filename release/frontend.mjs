import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractError, requireLive } from '@warppact/v1';

const SECRET_ENV_KEYS = [
  'BLOCKFROST_PROJECT_ID',
  'DEMETER_API_KEY',
  'MNEMONIC',
  'WP_AGENT_TOKEN_FILE',
  'WP_DELEGATE_KEY_FILE',
  'WP_PAIRING_FILE',
];

function parseEnvFile(filePath) {
  const result = {};
  const text = readFileSync(filePath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      result[key] = val;
    }
  }
  return result;
}

function parsePort(raw, fallback, label) {
  const text = (raw ?? '').trim() || String(fallback);
  if (!/^\d+$/.test(text)) {
    throw new ContractError('INVALID_INPUT', `Invalid port for ${label}`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new ContractError('INVALID_INPUT', `Out-of-range port for ${label}`);
  }
  return port;
}

function loadJsonFile(filePath, label) {
  if (!filePath || !existsSync(filePath)) {
    throw new ContractError('PROVIDER_UNAVAILABLE', `Missing ${label} file`);
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw new ContractError('INVALID_INPUT', `Invalid JSON in ${label} file`);
  }
}

export function resolveFrontendConfig(env = process.env, repoRoot = process.cwd()) {
  const merged = { ...env };
  const operatorEnvPath = (merged.WP_OPERATOR_ENV ?? '').trim();
  if (operatorEnvPath) {
    const absOperator = resolve(repoRoot, operatorEnvPath);
    const absRepo = resolve(repoRoot);
    const insideRepo =
      absOperator === absRepo ||
      absOperator.startsWith(`${absRepo}/`) ||
      absOperator.startsWith(`${absRepo}\\`);
    if (insideRepo && absOperator !== resolve(absRepo, '.env')) {
      throw new ContractError(
        'INVALID_INPUT',
        'WP_OPERATOR_ENV must live outside the repository checkout',
      );
    }
    if (!existsSync(absOperator)) {
      throw new ContractError('PROVIDER_UNAVAILABLE', 'WP_OPERATOR_ENV file does not exist');
    }
    const fileValues = parseEnvFile(absOperator);
    for (const [k, v] of Object.entries(fileValues)) {
      if (!(k in merged) || merged[k] === '') {
        merged[k] = v;
      }
    }
  }

  const network = (merged.WP_NETWORK ?? '').trim();
  if (!['devnet', 'preprod'].includes(network)) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'WP_NETWORK must be set to devnet or preprod',
    );
  }

  const manifestPath = (merged.WP_MANIFEST ?? '').trim();
  const manifest = loadJsonFile(manifestPath ? resolve(repoRoot, manifestPath) : '', 'WP_MANIFEST');
  if (
    !manifest ||
    typeof manifest.network !== 'string' ||
    typeof manifest.genesisHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(manifest.genesisHash)
  ) {
    throw new ContractError('NETWORK_MISMATCH', 'WP_MANIFEST lacks valid network/genesisHash');
  }
  if (manifest.network !== network) {
    throw new ContractError('NETWORK_MISMATCH', 'WP_MANIFEST network disagrees with WP_NETWORK');
  }

  const descriptorPath = (merged.WP_OWNER_DESCRIPTOR ?? '').trim();
  const descriptor = loadJsonFile(
    descriptorPath ? resolve(repoRoot, descriptorPath) : '',
    'WP_OWNER_DESCRIPTOR',
  );
  const fundedInput = (merged.WP_FUNDED_INPUT ?? descriptor?.seedRef ?? '').trim();
  if (!fundedInput) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Missing funded input / descriptor seedRef');
  }
  if (descriptor?.genesisHash && descriptor.genesisHash !== manifest.genesisHash) {
    throw new ContractError('NETWORK_MISMATCH', 'Descriptor genesisHash disagrees with manifest');
  }

  const providerUrl = (merged.WP_PROVIDER_URL ?? merged.INDEXER_URL ?? '').trim();
  if (!providerUrl) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Missing WP_PROVIDER_URL or INDEXER_URL');
  }
  if (network === 'preprod' && !(merged.BLOCKFROST_PROJECT_ID ?? '').trim()) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'Preprod mode requires server-side BLOCKFROST_PROJECT_ID',
    );
  }

  const webPort = parsePort(merged.WP_WEB_PORT, 8571, 'WP_WEB_PORT');
  const ownerPort = parsePort(merged.WP_OWNER_PORT, 8572, 'WP_OWNER_PORT');
  const gatewayPort = parsePort(merged.WP_GATEWAY_PORT, 8573, 'WP_GATEWAY_PORT');
  if (new Set([webPort, ownerPort, gatewayPort]).size !== 3) {
    throw new ContractError('INVALID_INPUT', 'Frontend loopback ports must be distinct');
  }

  const provider = {
    network,
    genesisHash: manifest.genesisHash,
    async health() {
      return { ready: false, genesisHash: manifest.genesisHash };
    },
  };

  requireLive({
    network,
    manifest: { network: manifest.network, genesisHash: manifest.genesisHash },
    credentialsReady: true,
    fundedInput,
    provider,
  });

  return {
    network,
    manifest: { network: manifest.network, genesisHash: manifest.genesisHash },
    fundedInput,
    providerUrl,
    ports: { webPort, ownerPort, gatewayPort },
    provider,
    credentialsReady: true,
  };
}

export async function startFrontend(options = {}) {
  const config = resolveFrontendConfig(options.env, options.repoRoot);
  const liveConfig = {
    network: config.network,
    manifest: config.manifest,
    credentialsReady: config.credentialsReady,
    fundedInput: config.fundedInput,
    provider: config.provider,
  };

  const [engine, gateway, web] = await Promise.all([
    import('@warppact/engine'),
    import('@warppact/gateway'),
    import('@warppact/web'),
  ]);

  if (typeof web.startFrontendStack === 'function') {
    return web.startFrontendStack({
      ...liveConfig,
      providerUrl: config.providerUrl,
      ports: config.ports,
    });
  }

  await engine.startLive(liveConfig);
  await gateway.startLive(liveConfig);
  await web.startLive(liveConfig);
  throw new ContractError('PROVIDER_UNAVAILABLE', 'Live frontend stack is not available');
}

function redactErrorMessage(err, env = process.env) {
  let msg = err instanceof Error ? err.message : String(err);
  for (const key of SECRET_ENV_KEYS) {
    const val = (env[key] ?? '').trim();
    if (val) msg = msg.split(val).join('[REDACTED]');
  }
  return msg;
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(
      'Usage: node release/frontend.mjs [--check]\n' +
        'Requires WP_NETWORK, WP_MANIFEST, WP_OWNER_DESCRIPTOR, provider config, and loopback ports.',
    );
    return;
  }

  const checkOnly = process.argv.includes('--check');
  try {
    const config = resolveFrontendConfig();
    if (checkOnly) {
      console.log(
        `Frontend preflight configured for ${config.network} on 127.0.0.1:${config.ports.webPort} (owner:${config.ports.ownerPort}, gateway:${config.ports.gatewayPort})`,
      );
      return;
    }
    await startFrontend();
  } catch (err) {
    const code = err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE';
    console.error(`[${code}] ${redactErrorMessage(err)}`);
    process.exit(code === 'INVALID_INPUT' || code === 'NETWORK_MISMATCH' ? 2 : 1);
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main();
}
