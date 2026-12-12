import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ContractError,
  addressBytes,
  addressKeyHash,
  parseQuantity,
  requireLive,
} from '@warppact/v1';

const SECRET_ENV_KEYS = [
  'BLOCKFROST_PROJECT_ID',
  'DEMETER_API_KEY',
  'MNEMONIC',
  'WP_AGENT_TOKEN_FILE',
  'WP_DELEGATE_KEY_FILE',
  'WP_PAIRING_FILE',
];

const HEX_56_RE = /^[0-9a-f]{56}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const GIT_SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]*)$/;
const SPONSOR_FLOAT_MAX_LOVELACE = 10_000_000n;

export const PREPROD_DEFAULTS = Object.freeze({
  network: 'preprod',
  networkMagic: 1,
  providerUrl: 'https://cardano-preprod.blockfrost.io/api/v0',
  facilitatorUrl: 'https://x402.preprod.cardanofoundation.org',
  markerAssetName: '5750',
  requiredPrecedingGates: Object.freeze(['CI0', 'E02-T02', 'G1', 'E07-T02']),
  manifestRelPath: 'release/preprod/manifest-v1.json',
  blueprintRelPath: 'blueprint/warppact-v1.json',
  blueprintShaRelPath: 'blueprint/warppact-v1.sha256',
});

export const EXPECTED_MANIFEST_SCHEMA = Object.freeze({
  schemaVersion: '1.0.0',
  requiredFields: Object.freeze([
    'schemaVersion',
    'network',
    'genesisHash',
    'blueprintSha256',
    'appliedScriptHash',
    'plutusVersion',
    'parameterSchema',
    'parameters',
    'scriptAddress',
    'markerPolicyId',
    'markerAssetName',
    'referenceTxOutRef',
    'creationTxId',
    'confirmation',
    'sourceSha',
    'verifiedBy',
    'tooling',
  ]),
  forbiddenFields: Object.freeze([
    'BLOCKFROST_PROJECT_ID',
    'blockfrostProjectId',
    'mnemonic',
    'privateKey',
    'signingKey',
    'signedCborHex',
    'witnessSetCborHex',
    'bearerToken',
  ]),
  parameterSchema: Object.freeze(['ownerKeyHash', 'seedRef']),
  plutusVersion: 'PlutusV3',
  markerAssetName: '5750',
});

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

function assertInsideExternalEnv(merged, repoRoot) {
  const operatorEnvPath = (merged.WP_OPERATOR_ENV ?? '').trim();
  if (!operatorEnvPath) return;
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

function assertBoundedString(value, label, maxLen = 256) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLen) {
    throw new ContractError('INVALID_INPUT', `Invalid ${label}`);
  }
  return value;
}

function assertHex(value, regex, label) {
  if (typeof value !== 'string' || !regex.test(value)) {
    throw new ContractError('INVALID_INPUT', `Invalid ${label}`);
  }
  return value;
}

function assertOutRef(value, label) {
  const text = assertHex(value, OUTREF_RE, label);
  parseQuantity(text.split('#')[1]);
  return text;
}

function assertPlainRecord(value, label) {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    throw new ContractError('INVALID_INPUT', `Expected object for ${label}`);
  }
  return value;
}

/** Validate the expected Preprod release/preprod/manifest-v1.json structure without trusting unverified claims. */
export function validateExpectedManifest(input, options = {}) {
  const manifest = assertPlainRecord(input, 'Preprod deployment manifest');
  for (const secretField of EXPECTED_MANIFEST_SCHEMA.forbiddenFields) {
    if (Object.hasOwn(manifest, secretField)) {
      throw new ContractError('INVALID_INPUT', `Forbidden secret field in manifest: ${secretField}`);
    }
  }
  const keys = Object.keys(manifest);
  const expectedSet = new Set(EXPECTED_MANIFEST_SCHEMA.requiredFields);
  if (
    keys.length !== expectedSet.size ||
    keys.some((k) => !expectedSet.has(k))
  ) {
    throw new ContractError('INVALID_INPUT', 'Manifest keys do not match closed E07-D schema');
  }
  if (manifest.schemaVersion !== EXPECTED_MANIFEST_SCHEMA.schemaVersion) {
    throw new ContractError('INVALID_INPUT', 'Unsupported Preprod manifest schemaVersion');
  }
  if (manifest.network !== PREPROD_DEFAULTS.network) {
    throw new ContractError('NETWORK_MISMATCH', 'Deployment manifest network must be preprod');
  }
  const genesisHash = assertHex(manifest.genesisHash, HEX_64_RE, 'manifest.genesisHash');
  const blueprintSha256 = assertHex(manifest.blueprintSha256, HEX_64_RE, 'manifest.blueprintSha256');
  const appliedScriptHash = assertHex(
    manifest.appliedScriptHash,
    HEX_56_RE,
    'manifest.appliedScriptHash',
  );
  if (manifest.plutusVersion !== EXPECTED_MANIFEST_SCHEMA.plutusVersion) {
    throw new ContractError('INVALID_INPUT', 'Manifest requires PlutusV3 language');
  }
  if (
    !Array.isArray(manifest.parameterSchema) ||
    manifest.parameterSchema.length !== 2 ||
    manifest.parameterSchema[0] !== 'ownerKeyHash' ||
    manifest.parameterSchema[1] !== 'seedRef'
  ) {
    throw new ContractError('INVALID_INPUT', 'Manifest parameterSchema must be [ownerKeyHash, seedRef]');
  }
  const parameters = assertPlainRecord(manifest.parameters, 'manifest.parameters');
  if (
    Object.keys(parameters).length !== 2 ||
    !Object.hasOwn(parameters, 'ownerKeyHash') ||
    !Object.hasOwn(parameters, 'seedRef')
  ) {
    throw new ContractError('INVALID_INPUT', 'Manifest parameters must close on ownerKeyHash and seedRef');
  }
  assertHex(parameters.ownerKeyHash, HEX_56_RE, 'manifest.parameters.ownerKeyHash');
  const seedRef = assertOutRef(parameters.seedRef, 'manifest.parameters.seedRef');

  const scriptAddress = assertBoundedString(manifest.scriptAddress, 'manifest.scriptAddress', 128);
  const addrBytes = addressBytes(scriptAddress);
  if (addrBytes[0] !== 0x70) {
    throw new ContractError('INVALID_INPUT', 'manifest.scriptAddress must be a script enterprise address');
  }
  const scriptAddrHash = Buffer.from(addrBytes.slice(1, 29)).toString('hex');
  if (scriptAddrHash !== appliedScriptHash) {
    throw new ContractError('INVALID_INPUT', 'manifest.scriptAddress hash disagrees with appliedScriptHash');
  }
  if (manifest.markerPolicyId !== appliedScriptHash) {
    throw new ContractError('INVALID_INPUT', 'manifest.markerPolicyId disagrees with appliedScriptHash');
  }
  if (manifest.markerAssetName !== EXPECTED_MANIFEST_SCHEMA.markerAssetName) {
    throw new ContractError('INVALID_INPUT', 'manifest.markerAssetName must be 5750');
  }
  const referenceTxOutRef = assertOutRef(manifest.referenceTxOutRef, 'manifest.referenceTxOutRef');
  const creationTxId = assertHex(manifest.creationTxId, HEX_64_RE, 'manifest.creationTxId');
  const refTxId = referenceTxOutRef.split('#')[0];
  if (refTxId === seedRef.split('#')[0] || refTxId === creationTxId) {
    throw new ContractError(
      'INVALID_INPUT',
      'referenceTxOutRef, creationTxId, and seedRef must belong to separate transactions',
    );
  }

  const confirmation = assertPlainRecord(manifest.confirmation, 'manifest.confirmation');
  if (
    Object.keys(confirmation).length !== 3 ||
    !Object.hasOwn(confirmation, 'slot') ||
    !Object.hasOwn(confirmation, 'blockHash') ||
    !Object.hasOwn(confirmation, 'depth')
  ) {
    throw new ContractError('INVALID_INPUT', 'manifest.confirmation must contain slot, blockHash, and depth');
  }
  parseQuantity(confirmation.slot);
  assertHex(confirmation.blockHash, HEX_64_RE, 'manifest.confirmation.blockHash');
  if (parseQuantity(confirmation.depth) < 1n) {
    throw new ContractError('NOT_CONFIRMED', 'Deployment manifest requires positive confirmation depth');
  }

  assertHex(manifest.sourceSha, GIT_SHA_RE, 'manifest.sourceSha');
  assertBoundedString(manifest.verifiedBy, 'manifest.verifiedBy', 128);
  const tooling = assertPlainRecord(manifest.tooling, 'manifest.tooling');
  if (
    Object.keys(tooling).length !== 3 ||
    !Object.hasOwn(tooling, 'node') ||
    !Object.hasOwn(tooling, 'npm') ||
    !Object.hasOwn(tooling, 'aiken')
  ) {
    throw new ContractError('INVALID_INPUT', 'manifest.tooling must contain node, npm, and aiken');
  }
  assertBoundedString(tooling.node, 'manifest.tooling.node', 64);
  assertBoundedString(tooling.npm, 'manifest.tooling.npm', 64);
  assertBoundedString(tooling.aiken, 'manifest.tooling.aiken', 64);

  if (options.expectedGenesisHash && genesisHash !== options.expectedGenesisHash) {
    throw new ContractError('NETWORK_MISMATCH', 'Manifest genesisHash disagrees with expected genesisHash');
  }
  if (options.expectedBlueprintSha256 && blueprintSha256 !== options.expectedBlueprintSha256) {
    throw new ContractError('INVALID_INPUT', 'Manifest blueprintSha256 disagrees with verified G1 blueprint');
  }
  if (options.expectedOwnerKeyHash && parameters.ownerKeyHash !== options.expectedOwnerKeyHash) {
    throw new ContractError('INVALID_INPUT', 'Manifest ownerKeyHash disagrees with dedicated account config');
  }
  if (options.expectedSeedRef && seedRef !== options.expectedSeedRef) {
    throw new ContractError('INVALID_INPUT', 'Manifest seedRef disagrees with dedicated account config');
  }

  return {
    accountId: `preprod:${appliedScriptHash}.5750`,
    creationTxId,
    genesisHash,
    blueprintSha256,
    appliedScriptHash,
    referenceTxOutRef,
    seedRef,
  };
}

/** Validate G1 CIP-57 blueprint file and SHA-256 digest before any Preprod deployment. */
export function validateBlueprintArtifact(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const blueprintPath = resolve(
    repoRoot,
    options.blueprintRelPath ?? PREPROD_DEFAULTS.blueprintRelPath,
  );
  const shaPath = resolve(
    repoRoot,
    options.blueprintShaRelPath ?? PREPROD_DEFAULTS.blueprintShaRelPath,
  );
  if (!existsSync(blueprintPath) || !existsSync(shaPath)) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'Missing G1 blueprint artifact (blueprint/warppact-v1.json or warppact-v1.sha256)',
    );
  }
  const raw = readFileSync(blueprintPath, 'utf8');
  const expectedSha = readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0] ?? '';
  assertHex(expectedSha, HEX_64_RE, 'blueprint/warppact-v1.sha256');
  const actualSha = createHash('sha256').update(raw, 'utf8').digest('hex');
  if (actualSha !== expectedSha) {
    throw new ContractError('INVALID_INPUT', 'G1 blueprint SHA-256 mismatch against warppact-v1.sha256');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ContractError('INVALID_INPUT', 'Invalid JSON in blueprint/warppact-v1.json');
  }
  const validators = Array.isArray(parsed?.validators) ? parsed.validators : [];
  const accountEntries = validators.filter((v) =>
    v && ['account.account.spend', 'account.account.mint'].includes(v.title),
  );
  if (accountEntries.length !== 2) {
    throw new ContractError(
      'INVALID_INPUT',
      'G1 blueprint must expose account.account.spend and account.account.mint',
    );
  }
  for (const entry of accountEntries) {
    if (
      !Array.isArray(entry.parameters) ||
      entry.parameters.length !== 2 ||
      entry.parameters[0]?.title !== 'owner' ||
      entry.parameters[1]?.title !== 'seed'
    ) {
      throw new ContractError(
        'INVALID_INPUT',
        'G1 blueprint parameter order must be [owner, seed]',
      );
    }
    if (typeof entry.compiledCode !== 'string' || entry.compiledCode.length === 0 || !/^(?:[0-9a-f]{2})+$/.test(entry.compiledCode)) {
      throw new ContractError('INVALID_INPUT', `G1 blueprint ${entry.title} lacks valid hex compiledCode`);
    }
    assertHex(entry.hash, HEX_56_RE, `${entry.title}.hash`);
  }
  if (accountEntries[0].hash !== accountEntries[1].hash || accountEntries[0].compiledCode !== accountEntries[1].compiledCode) {
    throw new ContractError('INVALID_INPUT', 'G1 account spend and mint hashes or compiled code diverge');
  }
  return {
    blueprintSha256: actualSha,
    unappliedScriptHash: accountEntries[0].hash,
    parameterOrder: ['owner', 'seed'],
  };
}

/** Validate isolated Preprod owner, delegate, merchant, collateral, and separate fee UTxO inputs. */
export function checkDedicatedAccounts(config) {
  const input = assertPlainRecord(config, 'dedicated Preprod accounts');
  const ownerKeyHash = assertHex(input.ownerKeyHash, HEX_56_RE, 'ownerKeyHash');
  const delegateKeyHash = assertHex(input.delegateKeyHash, HEX_56_RE, 'delegateKeyHash');
  const merchantKeyHash = addressKeyHash(input.merchantAddress);
  const sponsorChangeKeyHash = addressKeyHash(input.sponsorChangeAddress);

  if (new Set([ownerKeyHash, delegateKeyHash, merchantKeyHash, sponsorChangeKeyHash]).size !== 4) {
    throw new ContractError(
      'INVALID_INPUT',
      'Owner, delegate, merchant, and sponsor change keys must be distinct',
    );
  }

  const seedRef = assertOutRef(input.seedRef, 'seedRef');
  const feeUtxoRef = assertOutRef(input.feeUtxoRef, 'feeUtxoRef');
  const collateralUtxoRef = assertOutRef(input.collateralUtxoRef, 'collateralUtxoRef');
  const outRefs = [seedRef, feeUtxoRef, collateralUtxoRef];
  if (input.referenceFeeUtxoRef !== undefined) {
    outRefs.push(assertOutRef(input.referenceFeeUtxoRef, 'referenceFeeUtxoRef'));
  }
  if (new Set(outRefs).size !== outRefs.length) {
    throw new ContractError(
      'INVALID_INPUT',
      'Creation seed, fee UTxO(s), and ADA-only collateral UTxO must all be distinct',
    );
  }

  const principal = parseQuantity(input.principal);
  const reserve = parseQuantity(input.reserve);
  if (reserve === 0n) {
    throw new ContractError('INVALID_INPUT', 'Account reserve must be positive');
  }
  if (principal + reserve > 9223372036854775807n) {
    throw new ContractError('INVALID_INPUT', 'Initial principal + reserve exceeds V1 bound');
  }
  if (input.sponsorFloatLovelace !== undefined) {
    const sponsorFloat = parseQuantity(input.sponsorFloatLovelace);
    if (sponsorFloat === 0n || sponsorFloat > SPONSOR_FLOAT_MAX_LOVELACE) {
      throw new ContractError(
        'COST_LIMIT',
        'Operating sponsor float must stay between 1 and 10000000 lovelace (10 ADA)',
      );
    }
  }

  return {
    ownerKeyHash,
    delegateKeyHash,
    merchantKeyHash,
    sponsorChangeKeyHash,
    distinctOutRefs: outRefs.length,
  };
}

/** Probe a configured Cardano Blockfrost-compatible endpoint for readiness and network identity. */
export async function probeProviderReadiness(options) {
  const input = assertPlainRecord(options, 'provider readiness config');
  const network = assertBoundedString(input.network, 'network', 16);
  if (!['preprod', 'devnet'].includes(network)) {
    throw new ContractError('NETWORK_MISMATCH', 'Provider network must be preprod or devnet');
  }
  const rawUrl = assertBoundedString(input.providerUrl, 'providerUrl', 512);
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ContractError('INVALID_INPUT', 'Invalid providerUrl');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ContractError('INVALID_INPUT', 'Provider URL must not carry credentials, query, or fragment');
  }
  const normalizedBase = url.href.replace(/\/$/, '');
  if (network === 'preprod') {
    if (normalizedBase !== PREPROD_DEFAULTS.providerUrl) {
      throw new ContractError(
        'NETWORK_MISMATCH',
        `Preprod providerUrl must equal ${PREPROD_DEFAULTS.providerUrl}`,
      );
    }
    if (typeof input.projectId !== 'string' || input.projectId.trim().length === 0) {
      throw new ContractError('PROVIDER_UNAVAILABLE', 'Preprod readiness probe requires server-side BLOCKFROST_PROJECT_ID');
    }
  } else {
    const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (!loopback) {
      throw new ContractError('INVALID_INPUT', 'Devnet providerUrl must use loopback HTTP');
    }
  }

  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 10000;
  const headers = { accept: 'application/json' };
  if (network === 'preprod') {
    headers.project_id = input.projectId.trim();
  }

  const getJson = async (suffix) => {
    let response;
    try {
      response = await fetchImpl(normalizedBase + suffix, {
        method: 'GET',
        redirect: 'error',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ContractError('PROVIDER_UNAVAILABLE', `Provider probe failed on ${suffix}`);
    }
    if (!response.ok) {
      throw new ContractError(
        'PROVIDER_UNAVAILABLE',
        `Provider returned HTTP ${response.status} on ${suffix}`,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new ContractError('PROVIDER_UNAVAILABLE', `Provider returned invalid JSON on ${suffix}`);
    }
  };

  const genesis = await getJson('/genesis');
  if (
    !Number.isSafeInteger(genesis?.network_magic) ||
    genesis.network_magic < 0 ||
    (network === 'preprod' && genesis.network_magic !== PREPROD_DEFAULTS.networkMagic)
  ) {
    throw new ContractError('NETWORK_MISMATCH', 'Provider /genesis network_magic mismatch');
  }
  if (
    !Number.isSafeInteger(genesis?.epoch_length) ||
    genesis.epoch_length <= 0 ||
    !Number.isSafeInteger(genesis?.slot_length) ||
    genesis.slot_length <= 0 ||
    !Number.isSafeInteger(genesis?.system_start) ||
    genesis.system_start < 0
  ) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Provider /genesis lacks valid era parameters');
  }

  const tip = await getJson('/blocks/latest');
  const tipHash = assertHex(tip?.hash, HEX_64_RE, 'latest block hash');
  if (!Number.isSafeInteger(tip?.height) || tip.height < 0 || !Number.isSafeInteger(tip?.slot) || tip.slot < 0) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Provider /blocks/latest lacks valid height/slot');
  }

  return {
    ready: true,
    network,
    networkMagic: genesis.network_magic,
    tip: { hash: tipHash, height: String(tip.height), slot: String(tip.slot) },
  };
}

/** Read the latest recorded state per gate/task from planning/integration-ledger.md. */
export function readLedgerGateStates(repoRoot = process.cwd(), ledgerRelPath = 'planning/integration-ledger.md') {
  const fullPath = resolve(repoRoot, ledgerRelPath);
  if (!existsSync(fullPath)) {
    return {};
  }
  const text = readFileSync(fullPath, 'utf8');
  const states = {};
  for (const match of text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)) {
    let entry;
    try {
      entry = JSON.parse(match[1]);
    } catch {
      continue;
    }
    if (entry && typeof entry.id === 'string' && typeof entry.state === 'string') {
      states[entry.id] = entry.state;
    }
    if (entry && typeof entry.gate === 'string' && typeof entry.state === 'string') {
      states[entry.gate] = entry.state;
    }
  }
  return states;
}

/** Evaluate complete E07-D Preprod deployment prerequisites and return structured blockers. */
export async function resolveDeploymentPreflight(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const merged = { ...(options.env ?? {}) };
  const blockers = [];

  try {
    assertInsideExternalEnv(merged, repoRoot);
  } catch (err) {
    blockers.push({ code: err instanceof ContractError ? err.code : 'INVALID_INPUT', area: 'operatorEnv', detail: err.message });
  }

  const ledgerStates = options.ledgerStates ?? readLedgerGateStates(repoRoot);
  for (const gateId of ['CI0', 'E02-T02']) {
    if (ledgerStates[gateId] !== 'PASSED') {
      blockers.push({
        code: 'PROVIDER_UNAVAILABLE',
        area: 'ledger',
        detail: `Predecessor ${gateId} state is ${ledgerStates[gateId] ?? 'NOT_STARTED'} (expected PASSED)`,
      });
    }
  }
  if (ledgerStates.G1 !== 'PASSED' && ledgerStates['E01-T03'] !== 'PASSED') {
    blockers.push({
      code: 'PROVIDER_UNAVAILABLE',
      area: 'ledger',
      detail: 'G1 (E01-T03) is not yet PASSED in planning/integration-ledger.md',
    });
  }

  if ((merged.WP_SMOKE_MODE ?? '').trim() !== 'authorized') {
    blockers.push({
      code: 'SCOPE_DENIED',
      area: 'authorization',
      detail: 'Separate human deployment authorization required (WP_SMOKE_MODE=authorized)',
    });
  }

  const network = (merged.WP_NETWORK ?? '').trim();
  if (network !== PREPROD_DEFAULTS.network) {
    blockers.push({
      code: network === 'mainnet' ? 'NETWORK_MISMATCH' : 'PROVIDER_UNAVAILABLE',
      area: 'network',
      detail: `WP_NETWORK must equal preprod for E07-D deployment preflight (got ${network || 'unset'})`,
    });
  }

  let blueprint = null;
  try {
    blueprint = validateBlueprintArtifact({
      repoRoot,
      blueprintRelPath: options.blueprintRelPath,
      blueprintShaRelPath: options.blueprintShaRelPath,
    });
  } catch (err) {
    blockers.push({ code: err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE', area: 'blueprint', detail: err.message });
  }

  const providerUrl = (merged.WP_PROVIDER_URL ?? '').trim() || PREPROD_DEFAULTS.providerUrl;
  const projectId = (merged.BLOCKFROST_PROJECT_ID ?? '').trim();
  if (!projectId) {
    blockers.push({
      code: 'PROVIDER_UNAVAILABLE',
      area: 'provider',
      detail: 'Missing server-side BLOCKFROST_PROJECT_ID',
    });
  } else if (providerUrl !== PREPROD_DEFAULTS.providerUrl) {
    blockers.push({
      code: 'NETWORK_MISMATCH',
      area: 'provider',
      detail: `Preprod providerUrl must equal ${PREPROD_DEFAULTS.providerUrl}`,
    });
  }

  let accounts = null;
  if (options.accounts) {
    try {
      accounts = checkDedicatedAccounts(options.accounts);
    } catch (err) {
      blockers.push({ code: err instanceof ContractError ? err.code : 'INVALID_INPUT', area: 'accounts', detail: err.message });
    }
  } else {
    blockers.push({
      code: 'PROVIDER_UNAVAILABLE',
      area: 'accounts',
      detail: 'Dedicated Preprod owner/delegate/merchant/sponsor UTxO allocation not supplied',
    });
  }

  const facilitatorUrl = (merged.WP_FACILITATOR_URL ?? '').trim();
  if (facilitatorUrl) {
    try {
      const fUrl = new URL(facilitatorUrl);
      if (fUrl.protocol !== 'https:' || fUrl.username || fUrl.password || fUrl.search || fUrl.hash) {
        blockers.push({
          code: 'INVALID_INPUT',
          area: 'facilitator',
          detail: 'WP_FACILITATOR_URL must be an HTTPS URL without credentials or query parameters',
        });
      }
    } catch {
      blockers.push({ code: 'INVALID_INPUT', area: 'facilitator', detail: 'Invalid WP_FACILITATOR_URL' });
    }
  }

  let manifestSummary = null;
  const manifestRel = (merged.WP_MANIFEST ?? '').trim();
  if (manifestRel) {
    try {
      const parsedManifest = loadJsonFile(resolve(repoRoot, manifestRel), 'WP_MANIFEST');
      manifestSummary = validateExpectedManifest(parsedManifest, {
        expectedBlueprintSha256: blueprint?.blueprintSha256,
        expectedGenesisHash: options.expectedGenesisHash,
        expectedOwnerKeyHash: accounts?.ownerKeyHash,
        expectedSeedRef: options.accounts?.seedRef,
      });
    } catch (err) {
      blockers.push({ code: err instanceof ContractError ? err.code : 'INVALID_INPUT', area: 'manifest', detail: err.message });
    }
  }

  let providerProbe = null;
  if (options.probeProvider && projectId && providerUrl === PREPROD_DEFAULTS.providerUrl && network === 'preprod') {
    try {
      providerProbe = await probeProviderReadiness({
        network,
        providerUrl,
        projectId,
        fetchImpl: options.fetchImpl,
      });
    } catch (err) {
      blockers.push({ code: err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE', area: 'providerProbe', detail: err.message });
    }
  }

  return {
    ready: blockers.length === 0,
    network: network || null,
    expectedManifestSchema: EXPECTED_MANIFEST_SCHEMA.requiredFields,
    ledgerStates: {
      CI0: ledgerStates.CI0 ?? 'NOT_STARTED',
      E02T02: ledgerStates['E02-T02'] ?? 'NOT_STARTED',
      G1: ledgerStates.G1 ?? ledgerStates['E01-T03'] ?? 'NOT_STARTED',
      E07T02: ledgerStates['E07-T02'] ?? 'IN_PROGRESS',
    },
    blueprint,
    accounts,
    manifestSummary,
    providerProbe,
    blockers: blockers.map((b) => ({
      code: b.code,
      area: b.area,
      detail: redactErrorMessage(b.detail, merged),
    })),
  };
}

export function resolveFrontendConfig(env = process.env, repoRoot = process.cwd()) {
  const merged = { ...env };
  assertInsideExternalEnv(merged, repoRoot);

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
      'Usage: node release/frontend.mjs [--check | --deploy-preflight [--json] [--probe]]\n' +
        'Requires WP_NETWORK, WP_MANIFEST, WP_OWNER_DESCRIPTOR, provider config, and loopback ports.',
    );
    return;
  }

  if (process.argv.includes('--deploy-preflight')) {
    const asJson = process.argv.includes('--json');
    const probeProvider = process.argv.includes('--probe');
    const report = await resolveDeploymentPreflight({ env: process.env, probeProvider });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.ready) {
      console.log(`Deployment preflight READY for ${report.network} (blueprint ${report.blueprint.blueprintSha256})`);
    } else {
      for (const b of report.blockers) {
        console.error(`[${b.code}] (${b.area}) ${b.detail}`);
      }
    }
    if (!report.ready) {
      process.exit(1);
    }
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
