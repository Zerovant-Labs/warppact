import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blake2b } from 'blakejs';
import {
  ContractError,
  addressBytes,
  addressKeyHash,
  parseQuantity,
  requireLive,
} from '@warppact/v1';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const DARWIN_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc']);

const SECRET_ENV_KEYS = [
  'BLOCKFROST_PROJECT_ID',
  'DEMETER_API_KEY',
  'MNEMONIC',
  'WP_AGENT_TOKEN_FILE',
  'WP_DELEGATE_KEY_FILE',
  'WP_OWNER_KEY_FILE',
  'WP_PAIRING_FILE',
];

const HEX_56_RE = /^[0-9a-f]{56}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const GIT_SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]*)$/;
const SPONSOR_FLOAT_MAX_LOVELACE = 10_000_000n;
const MIN_CONFIRMATION_DEPTH = 2n;
const MAX_DEPLOY_FEE_LOVELACE = 2_000_000n;

export const PREPROD_DEFAULTS = Object.freeze({
  network: 'preprod',
  networkMagic: 1,
  networkId: 0,
  systemStart: '2022-06-01T00:00:00Z',
  systemStartSec: 1654041600,
  epochLength: 432000,
  slotLength: 1,
  zeroTimeMs: '1655769600000',
  zeroSlot: '86400',
  shelleyGenesisHash: '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',
  byronGenesisHash: 'd4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937',
  genesisSourceUrl: 'https://book.play.dev.cardano.org/environments/preprod/config.json',
  defaultMinConfirmations: '2',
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

function parseEnvText(text) {
  const result = {};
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

function isInsideRepo(targetPath, repoRoot) {
  const absTarget = resolve(repoRoot, targetPath);
  const absRepo = resolve(repoRoot);
  return (
    absTarget === absRepo ||
    absTarget.startsWith(`${absRepo}/`) ||
    absTarget.startsWith(`${absRepo}\\`)
  );
}

function assertNoSymlinkPath(absPath, label, { allowDirectoryOnly = false } = {}) {
  let cur = absPath;
  for (;;) {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink() && (process.platform !== 'darwin' || !DARWIN_SYSTEM_SYMLINKS.has(cur))) {
        throw new ContractError(
          'INVALID_INPUT',
          `${label} must not reference or traverse a symbolic link`,
        );
      }
      if (cur === absPath && !allowDirectoryOnly && !st.isFile()) {
        throw new ContractError('INVALID_INPUT', `${label} must be a regular file`);
      }
    } catch (err) {
      if (err instanceof ContractError) throw err;
      if (err?.code !== 'ENOENT') {
        throw new ContractError('INVALID_INPUT', `Unable to inspect ${label}`);
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
}

function resolveRealPathMaybeMissing(absTarget) {
  const pending = [];
  let cur = absTarget;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return absTarget;
    pending.unshift(cur.slice(parent.length).replace(/^[\\/]+/, ''));
    cur = parent;
  }
  const baseReal = realpathSync(cur);
  return pending.length > 0 ? resolve(baseReal, ...pending) : baseReal;
}

function assertRealPathOutsideRepo(absTarget, repoRoot, { allowDotEnv = false, label = 'External file' } = {}) {
  const absRepo = resolve(repoRoot);
  const dotEnvPath = resolve(absRepo, '.env');
  const isLexicalInside = isInsideRepo(absTarget, absRepo);
  if (isLexicalInside && !(allowDotEnv && absTarget === dotEnvPath)) {
    throw new ContractError('INVALID_INPUT', `${label} must reside outside the repository checkout`);
  }
  const realRepo = existsSync(absRepo) ? realpathSync(absRepo) : absRepo;
  const realTarget = resolveRealPathMaybeMissing(absTarget);
  const isRealInside = isInsideRepo(realTarget, realRepo);
  if (isRealInside && !(allowDotEnv && absTarget === dotEnvPath && realTarget === resolveRealPathMaybeMissing(dotEnvPath))) {
    throw new ContractError('INVALID_INPUT', `${label} must reside outside the repository checkout`);
  }
}

function readProtectedExternalText(absPath, label, { enforceMode0600 = true } = {}) {
  assertNoSymlinkPath(absPath, label);
  let targetStat;
  try {
    targetStat = lstatSync(absPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new ContractError('PROVIDER_UNAVAILABLE', `Missing ${label} file`);
    }
    throw new ContractError('INVALID_INPUT', `Unable to inspect ${label}`);
  }
  if (targetStat.isSymbolicLink()) {
    throw new ContractError('INVALID_INPUT', `${label} must not reference or traverse a symbolic link`);
  }
  if (!targetStat.isFile()) {
    throw new ContractError('INVALID_INPUT', `${label} must be a regular file`);
  }
  if (process.platform === 'win32') {
    return readFileSync(absPath, 'utf8');
  }
  let fd;
  try {
    fd = openSync(
      absPath,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (err) {
    if (err?.code === 'ELOOP') {
      throw new ContractError('INVALID_INPUT', `${label} must not be a symbolic link`);
    }
    if (err?.code === 'ENOENT') {
      throw new ContractError('PROVIDER_UNAVAILABLE', `Missing ${label} file`);
    }
    throw new ContractError('INVALID_INPUT', `Unable to open ${label}`);
  }
  try {
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new ContractError('INVALID_INPUT', `${label} must be a regular file`);
    }
    if (enforceMode0600 && (fdStat.mode & 0o077) !== 0) {
      throw new ContractError(
        'INVALID_INPUT',
        `${label} must enforce restrictive mode 0600 (operator-only access)`,
      );
    }
    if (typeof process.getuid === 'function' && fdStat.uid !== process.getuid()) {
      throw new ContractError('INVALID_INPUT', `${label} must belong to the current operator user`);
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function assertInsideExternalEnv(merged, repoRoot) {
  const operatorEnvPath = (merged.WP_OPERATOR_ENV ?? '').trim();
  if (!operatorEnvPath) return;
  const absOperator = resolve(repoRoot, operatorEnvPath);
  const absRepo = resolve(repoRoot);
  assertNoSymlinkPath(absOperator, 'WP_OPERATOR_ENV');
  assertRealPathOutsideRepo(absOperator, repoRoot, { allowDotEnv: true, label: 'WP_OPERATOR_ENV' });
  const isDotEnv = absOperator === resolve(absRepo, '.env');
  const raw = readProtectedExternalText(absOperator, 'WP_OPERATOR_ENV', {
    enforceMode0600: !isDotEnv,
  });
  const fileValues = parseEnvText(raw);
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

function normalizeProviderEndpoint(options) {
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
  return {
    network,
    normalizedBase,
    projectId: typeof input.projectId === 'string' ? input.projectId.trim() : undefined,
    fetchImpl,
    timeoutMs,
    headers,
  };
}

function createProviderGetter(endpoint) {
  return async (suffix, { optional = false } = {}) => {
    let response;
    try {
      response = await endpoint.fetchImpl(endpoint.normalizedBase + suffix, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        headers: endpoint.headers,
        signal: AbortSignal.timeout(endpoint.timeoutMs),
      });
    } catch {
      throw new ContractError('PROVIDER_UNAVAILABLE', `Provider probe failed on ${suffix}`);
    }
    if (response.status === 404 && optional) {
      return null;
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
}

/** Probe a configured Cardano Blockfrost-compatible endpoint for readiness and network identity. */
export async function probeProviderReadiness(options) {
  const endpoint = normalizeProviderEndpoint(options);
  const getJson = createProviderGetter(endpoint);

  const genesis = await getJson('/genesis');
  if (
    !Number.isSafeInteger(genesis?.network_magic) ||
    genesis.network_magic < 0 ||
    (endpoint.network === 'preprod' && genesis.network_magic !== PREPROD_DEFAULTS.networkMagic)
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
    network: endpoint.network,
    networkMagic: genesis.network_magic,
    tip: { hash: tipHash, height: String(tip.height), slot: String(tip.slot) },
    genesis,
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

  const keyFile = (merged.WP_OWNER_KEY_FILE ?? '').trim();
  if (keyFile) {
    try {
      const expectedKeyHash = accounts?.ownerKeyHash || ((merged.WP_OWNER_KEY_HASH ?? '').trim() || undefined);
      loadExternalSigningKey(keyFile, repoRoot, expectedKeyHash);
    } catch (err) {
      blockers.push({ code: err instanceof ContractError ? err.code : 'INVALID_INPUT', area: 'ownerKey', detail: err.message });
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

/** Verify pinned Aiken v1.1.24 is on PATH; G1 hashes forbid Mesh applyParamsToScript fallback. */
export function ensurePinnedAiken() {
  let raw;
  try {
    raw = execFileSync('aiken', ['--version'], { encoding: 'utf8', timeout: 10000 }).trim();
  } catch {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'Pinned Aiken v1.1.24 is required for E07-D script reconstruction and owner recovery',
    );
  }
  if (!/^aiken v1\.1\.24\+/.test(raw)) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      `Pinned Aiken v1.1.24 is required (found ${raw})`,
    );
  }
  return raw;
}

function assertExternalStatePath(filePath, repoRoot, label = 'External file') {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new ContractError('PROVIDER_UNAVAILABLE', `${label} path must be set outside the repository`);
  }
  const full = resolve(filePath.trim());
  assertNoSymlinkPath(full, label);
  assertRealPathOutsideRepo(full, repoRoot, { allowDotEnv: false, label });
  return full;
}

function loadDeployState(statePath, repoRoot) {
  const full = assertExternalStatePath(statePath, repoRoot, 'WP_DEPLOY_STATE_FILE');
  let st;
  try {
    st = lstatSync(full);
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw new ContractError('INVALID_INPUT', 'Unable to inspect deploy state file');
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new ContractError('INVALID_INPUT', 'WP_DEPLOY_STATE_FILE must be a regular file, not a symbolic link');
  }
  const raw = readProtectedExternalText(full, 'WP_DEPLOY_STATE_FILE', { enforceMode0600: true });
  try {
    return assertPlainRecord(JSON.parse(raw), 'deploy state');
  } catch (err) {
    if (err instanceof ContractError) throw err;
    throw new ContractError('INVALID_INPUT', 'Invalid JSON in deploy state file');
  }
}

function saveDeployState(statePath, state, repoRoot) {
  const full = assertExternalStatePath(statePath, repoRoot, 'WP_DEPLOY_STATE_FILE');
  const parent = dirname(full);
  assertNoSymlinkPath(parent, 'WP_DEPLOY_STATE_FILE directory', { allowDirectoryOnly: true });
  mkdirSync(parent, { recursive: true });
  const tmp = `${full}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, full);
  try {
    chmodSync(full, 0o600);
  } catch {
    // Windows NTFS ignores POSIX mode bits cleanly.
  }
  return full;
}

async function loadDeployModules() {
  const [engine, tx, cst, common] = await Promise.all([
    import('@warppact/engine'),
    import('@meshsdk/transaction'),
    import('@meshsdk/core-cst'),
    import('@meshsdk/common'),
  ]);
  return { engine, tx, cst, common };
}

function assertAllDeployGatesPassed(repoRoot, ledgerStates) {
  const states = ledgerStates ?? readLedgerGateStates(repoRoot);
  for (const gateId of PREPROD_DEFAULTS.requiredPrecedingGates) {
    if (states[gateId] !== 'PASSED') {
      throw new ContractError(
        'PROVIDER_UNAVAILABLE',
        `Gate ${gateId} is ${states[gateId] ?? 'NOT_STARTED'} in planning/integration-ledger.md (expected PASSED)`,
      );
    }
  }
  return states;
}

function assertNonOwnerHolderAddress(referenceHolderAddress, accounts) {
  const holderKeyHash = addressKeyHash(referenceHolderAddress);
  // engine/blockfrost.ts rejects listing UTxOs on any address holding a reference script,
  // so reference script outputs must sit outside owner, delegate, and merchant addresses.
  if ([accounts.ownerKeyHash, accounts.delegateKeyHash, accounts.merchantKeyHash].includes(holderKeyHash)) {
    throw new ContractError(
      'INVALID_INPUT',
      'Reference script holder address must not share a key hash with owner, delegate, or merchant',
    );
  }
  return holderKeyHash;
}

/** Query live /genesis, tip, and checkpoint block to construct a validated BlockfrostProfile. */
export async function buildPreprodProfile(options) {
  const { common } = await loadDeployModules();
  const network = assertBoundedString(options.network ?? 'preprod', 'network', 16);
  const genesisHash = assertHex(options.genesisHash, HEX_64_RE, 'genesisHash');
  const providerUrl =
    options.providerUrl ?? (network === 'preprod' ? PREPROD_DEFAULTS.providerUrl : undefined);
  const endpoint = normalizeProviderEndpoint({
    network,
    providerUrl,
    projectId: options.projectId,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });
  const getJson = createProviderGetter(endpoint);
  const probe = await probeProviderReadiness({
    network,
    providerUrl: endpoint.normalizedBase,
    projectId: options.projectId,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });

  const tipHeight = BigInt(probe.tip.height);
  const requestedCheckpoint =
    options.checkpointHeight !== undefined
      ? BigInt(options.checkpointHeight)
      : tipHeight >= 20n
        ? tipHeight - 20n
        : 0n;
  if (requestedCheckpoint < 0n || requestedCheckpoint > tipHeight) {
    throw new ContractError('INVALID_INPUT', 'Checkpoint height exceeds current chain tip');
  }
  const checkpointBlock = await getJson(`/blocks/${requestedCheckpoint}`);
  const checkpointHash = assertHex(checkpointBlock?.hash, HEX_64_RE, 'checkpoint block hash');
  if (String(checkpointBlock?.height) !== requestedCheckpoint.toString()) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Checkpoint block height mismatch');
  }

  const slotMs = BigInt(probe.genesis.slot_length) * 1000n;
  const ttlSlots = String(options.ttlSlots ?? (slotMs > 0n ? 120000n / slotMs : 120n));
  const meshPreprod = common.networkConfig('preprod');
  const era =
    network === 'preprod'
      ? {
          zeroTimeMs: String(meshPreprod.slotConfig.zeroTime),
          zeroSlot: String(meshPreprod.slotConfig.zeroSlot),
          slotLengthMs: String(meshPreprod.slotConfig.slotLength),
          ttlSlots,
        }
      : {
          zeroTimeMs: String(BigInt(probe.genesis.system_start) * 1000n),
          zeroSlot: String(options.zeroSlot ?? '0'),
          slotLengthMs: slotMs.toString(),
          ttlSlots,
        };

  return {
    profile: {
      network,
      baseUrl: endpoint.normalizedBase,
      genesisHash,
      checkpoint: { height: requestedCheckpoint.toString(), hash: checkpointHash },
      genesis: {
        networkMagic: probe.genesis.network_magic,
        systemStartMs: String(BigInt(probe.genesis.system_start) * 1000n),
        epochLength: probe.genesis.epoch_length,
        slotLengthMs: slotMs.toString(),
      },
      era,
      genesisEndpoint: true,
    },
    tip: probe.tip,
    rawGenesis: probe.genesis,
  };
}

/** Reconstruct applied V3 account script via pinned Aiken v1.1.24 and emit unsigned candidate descriptor. */
export async function prepareCandidateDescriptor(options) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const network = assertBoundedString(options.network ?? 'preprod', 'network', 16);
  if (!['preprod', 'devnet'].includes(network)) {
    throw new ContractError('NETWORK_MISMATCH', 'Deployment network must be preprod or devnet');
  }
  if (!options.skipLedgerCheck) {
    assertAllDeployGatesPassed(repoRoot, options.ledgerStates);
  }
  const ownerKeyHash = assertHex(options.ownerKeyHash, HEX_56_RE, 'ownerKeyHash');
  const seedRef = assertOutRef(options.seedRef, 'seedRef');
  const genesisHash = assertHex(options.genesisHash, HEX_64_RE, 'genesisHash');

  const bp = validateBlueprintArtifact({
    repoRoot,
    blueprintRelPath: options.blueprintRelPath,
    blueprintShaRelPath: options.blueprintShaRelPath,
  });
  const aikenVersion = ensurePinnedAiken();
  const blueprintText = readFileSync(
    resolve(repoRoot, options.blueprintRelPath ?? PREPROD_DEFAULTS.blueprintRelPath),
    'utf8',
  );

  const { engine } = await loadDeployModules();
  const scripts = await engine.createScriptSource({
    blueprint: blueprintText,
    blueprintHash: bp.blueprintSha256,
    network,
    genesisHash,
  });
  const instance = await scripts.derive(ownerKeyHash, seedRef);

  const candidate = {
    schemaVersion: '1.0.0',
    status: 'unsigned_candidate',
    network,
    genesisHash,
    blueprintSha256: bp.blueprintSha256,
    unappliedScriptHash: bp.unappliedScriptHash,
    appliedScriptHash: instance.scriptHash,
    plutusVersion: 'PlutusV3',
    parameterSchema: ['ownerKeyHash', 'seedRef'],
    parameters: { ownerKeyHash, seedRef },
    frozenSeedRef: seedRef,
    scriptAddress: instance.address,
    markerPolicyId: instance.scriptHash,
    markerAssetName: PREPROD_DEFAULTS.markerAssetName,
    accountId: `${network}:${instance.scriptHash}.${PREPROD_DEFAULTS.markerAssetName}`,
    aikenVersion,
  };

  if (options.deployStatePath) {
    const existing = loadDeployState(options.deployStatePath, repoRoot);
    if (existing.frozenSeedRef && existing.frozenSeedRef !== seedRef) {
      throw new ContractError(
        'STALE_STATE',
        `Existing deploy state binds seed ${existing.frozenSeedRef}; refuse regenerating a different seed`,
      );
    }
    saveDeployState(
      options.deployStatePath,
      { ...existing, candidate, frozenSeedRef: seedRef },
      repoRoot,
    );
  }

  return { candidate, instance, scripts, blueprintText };
}

/** Build an unsigned key-spent transaction publishing the applied V3 account script as a reference output. */
export async function buildReferencePublishTx(options) {
  const { tx, cst, common } = await loadDeployModules();
  const input = assertPlainRecord(options, 'reference publish options');
  const instance = assertPlainRecord(input.instance, 'script instance');
  const signerKeyHash = assertHex(input.signerKeyHash, HEX_56_RE, 'signerKeyHash');
  const referenceHolderAddress = assertBoundedString(input.referenceHolderAddress, 'referenceHolderAddress', 256);
  const referenceChangeAddress = assertBoundedString(
    input.referenceChangeAddress ?? input.changeAddress,
    'referenceChangeAddress',
    256,
  );
  if (addressKeyHash(referenceChangeAddress) !== signerKeyHash) {
    throw new ContractError('INVALID_INPUT', 'Reference change address must use signerKeyHash');
  }
  if (input.accounts) {
    assertNonOwnerHolderAddress(referenceHolderAddress, checkDedicatedAccounts(input.accounts));
  }

  const feeUtxo = tx.toUtxo(input.referenceFeeUtxo);
  if (
    feeUtxo.datum ||
    feeUtxo.script ||
    Object.keys(feeUtxo.value).some((u) => u !== 'lovelace') ||
    addressKeyHash(feeUtxo.address) !== signerKeyHash
  ) {
    throw new ContractError('INVALID_INPUT', 'Reference fee input must be plain ADA controlled by signerKeyHash');
  }
  const feeRef = `${feeUtxo.txHash}#${feeUtxo.outputIndex}`;
  if (input.forbiddenRefs && input.forbiddenRefs.includes(feeRef)) {
    throw new ContractError('INVALID_INPUT', 'Reference publish fee UTxO must remain separate from seed/creation/collateral UTxOs');
  }

  const env = assertPlainRecord(input.environment, 'build environment');
  const networkObj =
    env.network ??
    (instance.network === 'preprod'
      ? common.networkConfig('preprod')
      : common.customNetwork({
          name: 'devnet',
          networkId: 0,
          magic: 42,
          systemStart: Number(env.systemStartMs ?? 0),
          slotLengthMs: 1000,
          epochLength: 600,
        }));
  const params = assertPlainRecord(env.params, 'protocol parameters');
  const minRefLovelace = tx.minCoin(
    tx.output({
      address: referenceHolderAddress,
      value: {},
      scriptRef: { code: instance.code, version: 'V3' },
    }),
    { coinsPerUtxoSize: params.coinsPerUtxoSize },
  );

  const builder = new tx.TxBuilder({ network: networkObj, params });
  const built = await builder.build(
    [
      tx.spend.pubKey({ utxo: feeUtxo }),
      tx.output({
        address: referenceHolderAddress,
        value: { lovelace: minRefLovelace },
        scriptRef: { code: instance.code, version: 'V3' },
        label: 'reference',
      }),
      tx.guard.pubKey({ keyHash: signerKeyHash }),
    ],
    {
      payer: { changeAddress: referenceChangeAddress, utxos: [] },
      canSelect: () => false,
    },
  );
  const parsed = await new tx.TxBuilder({ network: networkObj }).fromCbor(built.tx, {
    knownUtxos: [feeUtxo],
  });
  const requiredFee = tx.minFee(parsed.prototype, { params, vkeyWitnesses: 1, inputs: [feeUtxo] });
  if (parsed.fee < requiredFee || parsed.fee > MAX_DEPLOY_FEE_LOVELACE) {
    throw new ContractError('COST_LIMIT', 'Reference script publish fee outside safety bounds');
  }
  if (!parsed.outputs[0]?.script || parsed.outputs[0].script.hash !== instance.scriptHash) {
    throw new ContractError('INVALID_INPUT', 'Reference output script hash mismatch');
  }
  const deserialized = cst.deserializeTx(built.tx);
  const txId = String(deserialized.getId());
  const bodyCborHex = Buffer.from(cst.readTransactionItems(built.tx).top.items[0]).toString('hex');

  return {
    action: 'PublishReference',
    txId,
    referenceTxOutRef: `${txId}#0`,
    unsignedTxCborHex: built.tx,
    bodyCborHex,
    fee: parsed.fee.toString(),
    referenceMinLovelace: minRefLovelace.toString(),
    referenceHolderAddress,
    appliedScriptHash: instance.scriptHash,
    inputs: [feeRef],
    outputs: parsed.outputs.map((out, index) => ({
      index: String(index),
      address: out.address,
      lovelace: out.value.lovelace.toString(),
      scriptHash: out.script?.hash ?? null,
    })),
  };
}

/** Build an account Creation draft and unsigned descriptor using E02's createEngineRuntime. */
export async function buildAccountCreationDraft(options) {
  const { engine, cst } = await loadDeployModules();
  const input = assertPlainRecord(options, 'account creation options');
  const ownerKeyHash = assertHex(input.ownerKeyHash, HEX_56_RE, 'ownerKeyHash');
  const seedRef = assertOutRef(input.seedRef, 'seedRef');
  const principal = parseQuantity(input.principal);
  const reserve = parseQuantity(input.reserve);
  if (reserve === 0n) {
    throw new ContractError('INVALID_INPUT', 'Account reserve must be positive');
  }

  const runtime = engine.createEngineRuntime({
    ownerKeyHash,
    provider: input.provider,
    scripts: input.scripts,
    descriptors: [],
    clock: input.clock ?? (() => BigInt(Date.now())),
    signer: null,
    delegateFunds: null,
    ...(input.construct ? { construct: input.construct } : {}),
  });
  const built = await runtime.owner.build({
    descriptor: null,
    ownerAction: {
      kind: 'Create',
      ownerKeyHash,
      seedRef,
      principal: principal.toString(),
      reserve: reserve.toString(),
    },
    walletUtxos: input.walletUtxos,
    changeAddress: input.changeAddress,
    collateralUtxos: input.collateralUtxos,
  });
  const descriptor = await runtime.descriptorForDraft(built.draft);
  const creationTxId = String(cst.deserializeTx(built.draft.unsignedTxCborHex).getId());
  return {
    creationTxId,
    draft: built.draft,
    summary: built.summary,
    descriptor,
    assemble: (witnesses) => runtime.owner.assemble(built.draft, witnesses),
  };
}

async function fetchConfirmedTxWithDepth(getJson, txId, tipHeight, minDepth, label) {
  const txInfo = await getJson(`/txs/${txId}`, { optional: true });
  if (!txInfo || txInfo.hash !== txId) {
    throw new ContractError('NOT_CONFIRMED', `${label} transaction ${txId} is not yet included on-chain`);
  }
  if (txInfo.valid_contract !== true) {
    throw new ContractError('INVALID_INPUT', `${label} transaction ${txId} failed script validation on-chain`);
  }
  const height = BigInt(txInfo.block_height);
  const block = await getJson(`/blocks/${height}`);
  if (!block || block.hash !== txInfo.block || BigInt(block.slot) !== BigInt(txInfo.slot)) {
    throw new ContractError('STALE_STATE', `${label} block ${height} disagreed with canonical chain`);
  }
  if (tipHeight < height) {
    throw new ContractError('STALE_STATE', `${label} block ${height} is ahead of tip ${tipHeight}`);
  }
  const depth = tipHeight - height + 1n;
  if (depth < minDepth) {
    throw new ContractError(
      'NOT_CONFIRMED',
      `${label} confirmation depth ${depth} is below required minimum ${minDepth}`,
    );
  }
  return { txInfo, block, depth };
}

/** Independently read and verify Preprod reference publish + account creation before emitting manifest-v1.json. */
export async function verifyPreprodDeployment(options) {
  const { cst } = await loadDeployModules();
  const repoRoot = options.repoRoot ?? process.cwd();
  const network = assertBoundedString(options.network ?? 'preprod', 'network', 16);
  const minDepth =
    options.minConfirmations !== undefined
      ? parseQuantity(String(options.minConfirmations))
      : MIN_CONFIRMATION_DEPTH;
  if (minDepth < MIN_CONFIRMATION_DEPTH) {
    throw new ContractError('INVALID_INPUT', 'Confirmation depth must be at least 2 (inclusion + 1 block)');
  }

  const endpoint = normalizeProviderEndpoint({
    network,
    providerUrl: options.providerUrl ?? (network === 'preprod' ? PREPROD_DEFAULTS.providerUrl : undefined),
    projectId: options.projectId,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });
  const getJson = createProviderGetter(endpoint);
  const probe = await probeProviderReadiness({
    network,
    providerUrl: endpoint.normalizedBase,
    projectId: options.projectId,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });
  const tipHeight = BigInt(probe.tip.height);

  const descriptor = assertPlainRecord(options.descriptor, 'descriptor');
  const referenceTxOutRef = assertOutRef(options.referenceTxOutRef, 'referenceTxOutRef');
  const [refTxId, refIxStr] = referenceTxOutRef.split('#');
  const refIx = Number(refIxStr);

  const refConfirm = await fetchConfirmedTxWithDepth(getJson, refTxId, tipHeight, minDepth, 'Reference publish');
  const refUtxos = await getJson(`/txs/${refTxId}/utxos`);
  const refOut = Array.isArray(refUtxos?.outputs)
    ? refUtxos.outputs.find((o) => Number(o?.output_index) === refIx)
    : null;
  if (!refOut || refOut.consumed_by_tx !== null) {
    throw new ContractError('NOT_CONFIRMED', `Reference script output ${referenceTxOutRef} is missing or already spent`);
  }
  if (refOut.reference_script_hash !== descriptor.scriptHash) {
    throw new ContractError('INVALID_INPUT', `Reference output ${referenceTxOutRef} hash mismatch`);
  }
  if (options.referenceHolderAddress && refOut.address !== options.referenceHolderAddress) {
    throw new ContractError('INVALID_INPUT', 'Reference output holder address mismatch');
  }

  const creationConfirm = await fetchConfirmedTxWithDepth(
    getJson,
    descriptor.creationTxId,
    tipHeight,
    minDepth,
    'Account creation',
  );
  if ((await options.provider.verifyCreation(descriptor)) !== true) {
    throw new ContractError('NOT_CONFIRMED', 'Independent engine verifyCreation rejected creation transaction');
  }
  const snapshot = await options.provider.snapshot(descriptor);
  if (!Array.isArray(snapshot?.outputs) || snapshot.outputs.length !== 1) {
    throw new ContractError('NOT_FOUND', 'Canonical account marker output not found in independent snapshot');
  }

  const aikenVersion = options.tooling?.aiken ?? ensurePinnedAiken();
  const bp = validateBlueprintArtifact({
    repoRoot,
    blueprintRelPath: options.blueprintRelPath,
    blueprintShaRelPath: options.blueprintShaRelPath,
  });
  const scriptAddress = String(cst.scriptHashToBech32(descriptor.scriptHash, undefined, 0));
  const minConfirm =
    creationConfirm.depth < refConfirm.depth ? creationConfirm : refConfirm;

  const manifest = {
    schemaVersion: EXPECTED_MANIFEST_SCHEMA.schemaVersion,
    network,
    genesisHash: descriptor.genesisHash,
    blueprintSha256: bp.blueprintSha256,
    appliedScriptHash: descriptor.scriptHash,
    plutusVersion: EXPECTED_MANIFEST_SCHEMA.plutusVersion,
    parameterSchema: [...EXPECTED_MANIFEST_SCHEMA.parameterSchema],
    parameters: { ownerKeyHash: descriptor.ownerKeyHash, seedRef: descriptor.seedRef },
    scriptAddress,
    markerPolicyId: descriptor.scriptHash,
    markerAssetName: EXPECTED_MANIFEST_SCHEMA.markerAssetName,
    referenceTxOutRef,
    creationTxId: descriptor.creationTxId,
    confirmation: {
      slot: String(minConfirm.block.slot),
      blockHash: String(minConfirm.block.hash),
      depth: minConfirm.depth.toString(),
    },
    sourceSha: assertHex(options.sourceSha, GIT_SHA_RE, 'sourceSha'),
    verifiedBy: assertBoundedString(options.verifiedBy ?? 'E07-D deployment verifier', 'verifiedBy', 128),
    tooling: {
      node: options.tooling?.node ?? process.version,
      npm: options.tooling?.npm ?? '10.9.4',
      aiken: aikenVersion.replace(/^aiken\s+/, ''),
    },
  };
  validateExpectedManifest(manifest, {
    expectedBlueprintSha256: bp.blueprintSha256,
    expectedGenesisHash: descriptor.genesisHash,
    expectedOwnerKeyHash: descriptor.ownerKeyHash,
    expectedSeedRef: descriptor.seedRef,
  });

  return { manifest, snapshot, refOut, creationDepth: creationConfirm.depth.toString(), refDepth: refConfirm.depth.toString() };
}

/**
 * Orchestrate fail-closed E07-D deployment: candidate descriptor, reference publish, account Create,
 * independent confirmation check (depth >= 2), and release manifest emission.
 */
export async function runPreprodDeployment(options) {
  const { engine, cst } = await loadDeployModules();
  const repoRoot = options.repoRoot ?? process.cwd();
  const env = { ...(options.env ?? {}) };
  assertInsideExternalEnv(env, repoRoot);
  const network = assertBoundedString(env.WP_NETWORK ?? '', 'WP_NETWORK', 16);
  if (network !== PREPROD_DEFAULTS.network && !options.allowDevnetTest) {
    throw new ContractError('NETWORK_MISMATCH', 'E07-D deployment requires WP_NETWORK=preprod');
  }
  if ((env.WP_SMOKE_MODE ?? '').trim() !== 'authorized') {
    throw new ContractError('SCOPE_DENIED', 'Separate human authorization (WP_SMOKE_MODE=authorized) is required before public deployment');
  }
  if (!options.skipLedgerCheck) {
    assertAllDeployGatesPassed(repoRoot, options.ledgerStates);
  }
  const accounts = checkDedicatedAccounts(options.accounts);
  assertNonOwnerHolderAddress(options.referenceHolderAddress, accounts);
  if (typeof options.approveSubmit !== 'function') {
    throw new ContractError('SCOPE_DENIED', 'Explicit interactive operator confirmation callback (approveSubmit) is required');
  }

  const statePath = assertExternalStatePath(
    options.deployStatePath ?? env.WP_DEPLOY_STATE_FILE ?? '',
    repoRoot,
  );
  let state = loadDeployState(statePath, repoRoot);

  const genesisHash = assertHex(
    options.expectedGenesisHash ?? env.WP_PREPROD_GENESIS_HASH,
    HEX_64_RE,
    'WP_PREPROD_GENESIS_HASH',
  );
  const { candidate, instance, scripts } = await prepareCandidateDescriptor({
    repoRoot,
    network,
    ownerKeyHash: accounts.ownerKeyHash,
    seedRef: options.accounts.seedRef,
    genesisHash,
    skipLedgerCheck: options.skipLedgerCheck,
    ledgerStates: options.ledgerStates,
    deployStatePath: statePath,
  });

  const providerUrl = (env.WP_PROVIDER_URL ?? '').trim() || PREPROD_DEFAULTS.providerUrl;
  const projectId = (env.BLOCKFROST_PROJECT_ID ?? '').trim();
  const { profile } = await buildPreprodProfile({
    network,
    providerUrl,
    projectId,
    genesisHash,
    checkpointHeight: options.checkpointHeight,
    fetchImpl: options.fetchImpl,
  });
  const provider = engine.createBlockfrostProvider({
    ...profile,
    ...(projectId ? { projectId } : {}),
    fetch: options.fetchImpl,
  });
  const endpoint = normalizeProviderEndpoint({ network, providerUrl, projectId, fetchImpl: options.fetchImpl });
  const getJson = createProviderGetter(endpoint);

  // Step 1: Publish or reconcile the reference script output before creating the account.
  let referenceTxOutRef = state.referenceTxOutRef ?? null;
  if (referenceTxOutRef) {
    const [existingRefTxId] = referenceTxOutRef.split('#');
    const seenRef = await getJson(`/txs/${existingRefTxId}`, { optional: true });
    if (!seenRef) {
      throw new ContractError(
        'RECONCILE_REQUIRED',
        `Previous prospective reference publish tx ${existingRefTxId} is unresolved; reconcile state before retrying`,
      );
    }
  } else {
    const ctx = await provider.context();
    const resolved = await provider.resolve([options.accounts.referenceFeeUtxoRef]);
    const refBuilt = await buildReferencePublishTx({
      instance,
      signerKeyHash: options.referenceSignerKeyHash ?? accounts.ownerKeyHash,
      referenceHolderAddress: options.referenceHolderAddress,
      referenceChangeAddress: options.referenceChangeAddress,
      referenceFeeUtxo: resolved[0],
      forbiddenRefs: [
        options.accounts.seedRef,
        options.accounts.feeUtxoRef,
        options.accounts.collateralUtxoRef,
      ],
      environment: {
        ...ctx.environment,
        systemStartMs: profile.genesis.systemStartMs,
      },
      accounts: options.accounts,
    });
    const acceptedRef = await options.approveSubmit('publish_reference', refBuilt);
    if (acceptedRef !== true) {
      throw new ContractError('SCOPE_DENIED', 'Operator rejected reference script publication');
    }
    // Persist prospective tx ID BEFORE submission to satisfy PREPROD-DEPLOYMENT resume rules.
    state = {
      ...loadDeployState(statePath, repoRoot),
      prospectiveReferenceTxId: refBuilt.txId,
      referenceTxOutRef: refBuilt.referenceTxOutRef,
      referenceHolderAddress: options.referenceHolderAddress,
    };
    saveDeployState(statePath, state, repoRoot);

    const signedRef = await options.signReferenceTx(refBuilt);
    const submittedRefTxId = await provider.submit(signedRef);
    if (submittedRefTxId !== refBuilt.txId) {
      throw new ContractError('RECONCILE_REQUIRED', 'Reference submission txId mismatch');
    }
    referenceTxOutRef = refBuilt.referenceTxOutRef;
  }

  // Poll/confirm reference output before creation if confirmation hook provided.
  const minDepth =
    options.minConfirmations !== undefined
      ? parseQuantity(String(options.minConfirmations))
      : MIN_CONFIRMATION_DEPTH;
  const awaitConfirmation = async (txId, label) => {
    const maxPolls = Number.isInteger(options.maxPolls) && options.maxPolls > 0 ? options.maxPolls : 24;
    const pollMs = Number.isInteger(options.pollIntervalMs) && options.pollIntervalMs >= 0 ? options.pollIntervalMs : 5000;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      try {
        const latest = await getJson('/blocks/latest');
        return await fetchConfirmedTxWithDepth(getJson, txId, BigInt(latest.height), minDepth, label);
      } catch (err) {
        if (!(err instanceof ContractError) || err.code !== 'NOT_CONFIRMED' || attempt + 1 >= maxPolls) {
          throw err;
        }
        if (options.onWaitConfirmation) {
          await options.onWaitConfirmation(label, txId, attempt);
        } else if (pollMs > 0) {
          await new Promise((r) => setTimeout(r, pollMs));
        }
      }
    }
    throw new ContractError('NOT_CONFIRMED', `${label} confirmation timed out`);
  };
  await awaitConfirmation(referenceTxOutRef.split('#')[0], 'Reference publish');

  // Step 2: Build or reconcile E02 Create transaction (owner builder).
  let descriptor = state.descriptor ?? null;
  if (descriptor) {
    const seenCreate = await getJson(`/txs/${descriptor.creationTxId}`, { optional: true });
    if (!seenCreate) {
      throw new ContractError(
        'RECONCILE_REQUIRED',
        `Previous prospective account creation tx ${descriptor.creationTxId} is unresolved; reconcile before retrying`,
      );
    }
  } else {
    const resolvedOwnerUtxos = await provider.resolve([
      options.accounts.seedRef,
      options.accounts.feeUtxoRef,
      options.accounts.collateralUtxoRef,
    ]);
    const txMod = (await loadDeployModules()).tx;
    const utxoAsCbor = (u) => cst.toTxUnspentOutput(txMod.toMeshUtxo(u)).toCbor();

    const created = await buildAccountCreationDraft({
      ownerKeyHash: accounts.ownerKeyHash,
      seedRef: options.accounts.seedRef,
      principal: options.accounts.principal,
      reserve: options.accounts.reserve,
      provider,
      scripts,
      clock: options.clock,
      walletUtxos: resolvedOwnerUtxos.slice(0, 2).map(utxoAsCbor),
      collateralUtxos: [utxoAsCbor(resolvedOwnerUtxos[2])],
      changeAddress: options.ownerChangeAddress,
    });
    const acceptedCreate = await options.approveSubmit('create_account', created);
    if (acceptedCreate !== true) {
      throw new ContractError('SCOPE_DENIED', 'Operator rejected account creation transaction');
    }

    descriptor = created.descriptor;
    state = {
      ...loadDeployState(statePath, repoRoot),
      prospectiveCreationTxId: created.creationTxId,
      descriptor,
    };
    saveDeployState(statePath, state, repoRoot);

    const signedCreate = await options.signCreationTx(created);
    const submittedCreateId = await provider.submit(signedCreate);
    if (submittedCreateId !== created.creationTxId) {
      throw new ContractError('RECONCILE_REQUIRED', 'Creation submission txId mismatch');
    }
  }
  await awaitConfirmation(descriptor.creationTxId, 'Account creation');

  const sourceSha =
    options.sourceSha ??
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const verified = await verifyPreprodDeployment({
    repoRoot,
    network,
    providerUrl,
    projectId,
    fetchImpl: options.fetchImpl,
    descriptor,
    referenceTxOutRef,
    referenceHolderAddress: options.referenceHolderAddress,
    provider,
    minConfirmations: minDepth,
    sourceSha,
    verifiedBy: options.verifiedBy ?? 'E07-D authorized Preprod deployer',
    tooling: options.tooling,
  });

  state = {
    ...loadDeployState(statePath, repoRoot),
    manifest: verified.manifest,
  };
  saveDeployState(statePath, state, repoRoot);

  if (options.writeManifest === true) {
    const manifestOut = resolve(repoRoot, options.manifestOutRelPath ?? PREPROD_DEFAULTS.manifestRelPath);
    mkdirSync(dirname(manifestOut), { recursive: true });
    writeFileSync(manifestOut, `${JSON.stringify(verified.manifest, null, 2)}\n`);
  }

  return {
    candidate,
    descriptor,
    referenceTxOutRef,
    manifest: verified.manifest,
    verification: verified,
    statePath,
  };
}

/** Launch standalone loopback owner recovery using pinned Aiken v1.1.24 and an external provider. */
export async function startOwnerRecovery(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const env = { ...(options.env ?? {}) };
  assertInsideExternalEnv(env, repoRoot);
  ensurePinnedAiken();

  const network = (env.WP_NETWORK ?? '').trim();
  if (!['preprod', 'devnet'].includes(network)) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'WP_NETWORK must be preprod or devnet for owner recovery');
  }
  const manifestRel = (env.WP_MANIFEST ?? '').trim();
  const manifest = loadJsonFile(manifestRel ? resolve(repoRoot, manifestRel) : '', 'WP_MANIFEST');
  if (manifest.network !== network || !HEX_64_RE.test(manifest.genesisHash ?? '')) {
    throw new ContractError('NETWORK_MISMATCH', 'WP_MANIFEST lacks valid network/genesisHash');
  }
  const descriptorRel = (env.WP_OWNER_DESCRIPTOR ?? '').trim();
  const descriptor = loadJsonFile(
    descriptorRel ? resolve(repoRoot, descriptorRel) : '',
    'WP_OWNER_DESCRIPTOR',
  );
  const pairingPath = (env.WP_PAIRING_FILE ?? '').trim();
  const pairing = loadJsonFile(pairingPath ? resolve(repoRoot, pairingPath) : '', 'WP_PAIRING_FILE');
  const operatorCode = assertHex(pairing.operatorCode, HEX_64_RE, 'operatorCode');
  const providerUrl = (env.WP_PROVIDER_URL ?? '').trim() || (network === 'preprod' ? PREPROD_DEFAULTS.providerUrl : '');
  const projectId = (env.BLOCKFROST_PROJECT_ID ?? '').trim();
  const bp = validateBlueprintArtifact({ repoRoot });
  const blueprintText = readFileSync(resolve(repoRoot, PREPROD_DEFAULTS.blueprintRelPath), 'utf8');
  const port = options.port !== undefined ? options.port : parsePort(env.WP_OWNER_PORT, 8572, 'WP_OWNER_PORT');

  const { profile } = await buildPreprodProfile({
    network,
    providerUrl,
    projectId,
    genesisHash: manifest.genesisHash,
    checkpointHeight: options.checkpointHeight,
    fetchImpl: options.fetchImpl,
  });
  const { engine } = await loadDeployModules();
  return engine.startRecovery({
    provider: {
      ...profile,
      ...(projectId ? { projectId } : {}),
      fetch: options.fetchImpl,
    },
    blueprint: blueprintText,
    blueprintHash: bp.blueprintSha256,
    ownerKeyHash: descriptor.ownerKeyHash,
    descriptors: [descriptor],
    operatorCode,
    port,
    ...(options.browserBundle !== undefined ? { browserBundle: options.browserBundle } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
  });
}

/**
 * Derive Cardano Blake2b-224 payment key hash from Shelley 5820 CBOR hex or 64-hex Ed25519 seed.
 * Returns null for extended/bech32 formats that require async Mesh keySigner verification.
 */
export function deriveSigningKeyHash(keyMaterial) {
  if (typeof keyMaterial !== 'string') {
    throw new ContractError('INVALID_INPUT', 'Expected signing key string');
  }
  const trimmed = keyMaterial.trim();
  let seedHex = null;
  if (/^5820[0-9a-fA-F]{64}$/.test(trimmed)) {
    seedHex = trimmed.slice(4);
  } else if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    seedHex = trimmed;
  } else {
    return null;
  }
  const privKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privKey).export({ format: 'der', type: 'spki' });
  const pubRaw = spki.subarray(-32);
  return Buffer.from(blake2b(pubRaw, undefined, 28)).toString('hex');
}

/** Verify an external signing key string derives the expected 28-byte ownerKeyHash synchronously when possible. */
export function verifyExternalKeyHash(keyMaterial, expectedOwnerKeyHash) {
  const expected = assertHex(expectedOwnerKeyHash, HEX_56_RE, 'expectedOwnerKeyHash');
  const derived = deriveSigningKeyHash(keyMaterial);
  if (derived !== null && derived !== expected) {
    throw new ContractError(
      'INVALID_INPUT',
      'WP_OWNER_KEY_FILE public key hash does not match WP_OWNER_KEY_HASH',
    );
  }
  return derived;
}

/** Verify any Mesh keySigner instance signs for expectedOwnerKeyHash on an unsigned transaction CBOR. */
export async function verifySignerMatchesKeyHash(signer, txIdHex, unsignedTxCborHex, expectedOwnerKeyHash) {
  const expected = assertHex(expectedOwnerKeyHash, HEX_56_RE, 'expectedOwnerKeyHash');
  const matches = await signer.signTxHash({
    txHash: txIdHex,
    tx: unsignedTxCborHex,
  });
  if (!Array.isArray(matches) || matches.length === 0) {
    throw new ContractError(
      'INVALID_INPUT',
      'WP_OWNER_KEY_FILE signer does not derive WP_OWNER_KEY_HASH',
    );
  }
  const vkeyBytes = Buffer.from(String(matches[0].vkey ?? ''), 'hex');
  if (vkeyBytes.length !== 32 || Buffer.from(blake2b(vkeyBytes, undefined, 28)).toString('hex') !== expected) {
    throw new ContractError(
      'INVALID_INPUT',
      'WP_OWNER_KEY_FILE verification key hash disagrees with WP_OWNER_KEY_HASH',
    );
  }
}

export function loadExternalSigningKey(keyFilePath, repoRoot, expectedOwnerKeyHash) {
  const full = assertExternalStatePath(keyFilePath, repoRoot, 'WP_OWNER_KEY_FILE');
  const raw = readProtectedExternalText(full, 'WP_OWNER_KEY_FILE', { enforceMode0600: true }).trim();
  let keyMaterial;
  if (raw.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ContractError('INVALID_INPUT', 'Malformed JSON in external signing key file');
    }
    if (typeof parsed?.cborHex === 'string' && parsed.cborHex.trim()) {
      keyMaterial = parsed.cborHex.trim();
    } else {
      throw new ContractError('INVALID_INPUT', 'External signing key JSON lacks cborHex');
    }
  } else {
    if (!raw) {
      throw new ContractError('INVALID_INPUT', 'External signing key file is empty');
    }
    keyMaterial = raw;
  }
  if (expectedOwnerKeyHash !== undefined) {
    verifyExternalKeyHash(keyMaterial, expectedOwnerKeyHash);
  }
  return keyMaterial;
}

/**
 * Compute sanitized E07-D deployment dry-run including candidate descriptor, official Preprod
 * genesis metadata, actual PublishReference/Create min-output & fee estimates, collateral bounds,
 * and expected G1 script identities. Never signs, submits, or emits release/preprod/manifest-v1.json.
 */
export async function computeDeploymentDryRun(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const env = { ...(options.env ?? {}) };
  assertInsideExternalEnv(env, repoRoot);

  const v1 = await import('@warppact/v1');
  const { tx, common } = await loadDeployModules();

  const hasAccountInputs = Boolean((env.WP_OWNER_KEY_HASH ?? '').trim() && (env.WP_SEED_REF ?? '').trim());
  const configuredAccounts = hasAccountInputs ? await deployAccountsFromEnv(env) : options.accounts;
  const genesisHash =
    (options.expectedGenesisHash ?? env.WP_PREPROD_GENESIS_HASH ?? '').trim() ||
    PREPROD_DEFAULTS.shelleyGenesisHash;

  const preflight = await resolveDeploymentPreflight({
    repoRoot,
    env,
    accounts: configuredAccounts,
    expectedGenesisHash: genesisHash,
    ledgerStates: options.ledgerStates,
    probeProvider: Boolean(options.probeProvider ?? (hasAccountInputs && (env.BLOCKFROST_PROJECT_ID ?? '').trim())),
    fetchImpl: options.fetchImpl,
  });

  const explicitOwnerHash = configuredAccounts?.ownerKeyHash || (env.WP_OWNER_KEY_HASH ?? '').trim();
  const ownerKeyHash = explicitOwnerHash || '11'.repeat(28);
  const seedRef = configuredAccounts?.seedRef || `${'44'.repeat(32)}#0`;
  const delegateKeyHash =
    configuredAccounts?.delegateKeyHash || (env.WP_DELEGATE_KEY_HASH ?? '').trim() || '22'.repeat(28);
  const merchantAddress =
    configuredAccounts?.merchantAddress ||
    (env.WP_MERCHANT_ADDRESS ?? '').trim() ||
    v1.enterpriseAddress('33'.repeat(28));
  const referenceHolderAddress =
    (options.referenceHolderAddress ?? env.WP_REFERENCE_ADDRESS ?? '').trim() ||
    v1.enterpriseAddress('55'.repeat(28));

  const prepared = await prepareCandidateDescriptor({
    repoRoot,
    network: 'preprod',
    ownerKeyHash,
    seedRef,
    genesisHash,
    ledgerStates: options.ledgerStates,
    skipLedgerCheck: options.skipLedgerCheck,
    deployStatePath: configuredAccounts && (env.WP_DEPLOY_STATE_FILE ?? '').trim() ? env.WP_DEPLOY_STATE_FILE.trim() : undefined,
  });

  let params = common.DEFAULT_PROTOCOL_PARAMETERS;
  let protocolSource = 'default_preprod_parameters';
  if (
    options.probeProtocol &&
    (env.BLOCKFROST_PROJECT_ID ?? '').trim() &&
    ((env.WP_PROVIDER_URL ?? '').trim() || PREPROD_DEFAULTS.providerUrl) === PREPROD_DEFAULTS.providerUrl
  ) {
    const getter = createProviderGetter(
      normalizeProviderEndpoint({
        network: 'preprod',
        providerUrl: PREPROD_DEFAULTS.providerUrl,
        projectId: env.BLOCKFROST_PROJECT_ID.trim(),
        fetchImpl: options.fetchImpl,
      }),
    );
    const liveParams = await getter('/epochs/latest/parameters');
    if (liveParams && liveParams.coins_per_utxo_size) {
      params = {
        ...common.DEFAULT_PROTOCOL_PARAMETERS,
        coinsPerUtxoSize: Number(liveParams.coins_per_utxo_size),
        minFeeA: Number(liveParams.min_fee_a),
        minFeeB: Number(liveParams.min_fee_b),
        collateralPercent: Number(liveParams.collateral_percent),
      };
      protocolSource = 'live_blockfrost';
    }
  }

  const refFeeTx = `${'88'.repeat(32)}#0`;
  const refInput = {
    txHash: refFeeTx.split('#')[0],
    outputIndex: 0,
    address: v1.enterpriseAddress(ownerKeyHash),
    value: { lovelace: 35_000_000n },
  };
  const refBuilt = await buildReferencePublishTx({
    instance: prepared.instance,
    signerKeyHash: ownerKeyHash,
    referenceHolderAddress,
    referenceChangeAddress: v1.enterpriseAddress(ownerKeyHash),
    referenceFeeUtxo: refInput,
    environment: { network: common.networkConfig('preprod'), params },
  });

  const principal = (configuredAccounts?.principal ?? env.WP_PRINCIPAL ?? '').trim() || '25000000';
  const reserve = (configuredAccounts?.reserve ?? env.WP_RESERVE ?? '').trim() || '5000000';
  const accountOutputLovelace = (parseQuantity(principal) + parseQuantity(reserve)).toString();
  const marker = `${prepared.candidate.appliedScriptHash}5750`;
  const worstDatum = {
    version: '1',
    seq: '9223372036854775807',
    reserve: '9223372036854775807',
    ceiling: '9223372036854775807',
    spent: '9223372036854775807',
    enabled: true,
    delegate: delegateKeyHash,
    cap: '9223372036854775807',
    merchant: merchantAddress,
    expiryMs: '9223372036854775807',
  };
  const worstInlineCbor = v1.dataToCbor(v1.datumData(worstDatum));
  const minWorstAccountLovelace = tx.minCoin(
    tx.output({
      address: prepared.candidate.scriptAddress,
      value: { lovelace: 9_223_372_036_854_775_807n, [marker]: 1n },
      datum: { type: 'inline', data: { type: 'CBOR', content: worstInlineCbor } },
    }),
    { coinsPerUtxoSize: params.coinsPerUtxoSize },
  );

  const sanitizedCandidate = { ...prepared.candidate };
  if (!configuredAccounts) {
    sanitizedCandidate.identitySource = 'dry_run_example';
  } else {
    sanitizedCandidate.identitySource = 'configured_accounts';
  }

  let ownerKeyVerified = false;
  const keyFile = (env.WP_OWNER_KEY_FILE ?? '').trim();
  if (keyFile) {
    const keyMaterial = loadExternalSigningKey(
      keyFile,
      repoRoot,
      explicitOwnerHash || undefined,
    );
    if (explicitOwnerHash) {
      const checkSigner = tx.keySigner(keyMaterial);
      await verifySignerMatchesKeyHash(
        checkSigner,
        refBuilt.txId,
        refBuilt.unsignedTxCborHex,
        explicitOwnerHash,
      );
      ownerKeyVerified = true;
    }
  }

  return {
    preflight,
    officialPreprodConfig: {
      networkMagic: PREPROD_DEFAULTS.networkMagic,
      networkId: PREPROD_DEFAULTS.networkId,
      systemStart: PREPROD_DEFAULTS.systemStart,
      systemStartSec: PREPROD_DEFAULTS.systemStartSec,
      epochLength: PREPROD_DEFAULTS.epochLength,
      slotLength: PREPROD_DEFAULTS.slotLength,
      shelleyGenesisHash: PREPROD_DEFAULTS.shelleyGenesisHash,
      byronGenesisHash: PREPROD_DEFAULTS.byronGenesisHash,
      genesisSourceUrl: PREPROD_DEFAULTS.genesisSourceUrl,
      providerUrl: PREPROD_DEFAULTS.providerUrl,
      facilitatorUrl: PREPROD_DEFAULTS.facilitatorUrl,
      minConfirmations: PREPROD_DEFAULTS.defaultMinConfirmations,
    },
    candidate: sanitizedCandidate,
    expectedScriptIdentities: {
      blueprintSha256: prepared.candidate.blueprintSha256,
      unappliedScriptHash: prepared.candidate.unappliedScriptHash,
      appliedScriptHash: prepared.candidate.appliedScriptHash,
      plutusVersion: 'PlutusV3',
      parameterSchema: ['ownerKeyHash', 'seedRef'],
      scriptAddress: prepared.candidate.scriptAddress,
      markerPolicyId: prepared.candidate.markerPolicyId,
      markerAssetName: PREPROD_DEFAULTS.markerAssetName,
      accountId: prepared.candidate.accountId,
    },
    referenceEstimate: {
      protocolSource,
      coinsPerUtxoSize: String(params.coinsPerUtxoSize),
      referenceInputBudgetLovelace: '35000000',
      minReferenceOutputLovelace: refBuilt.referenceMinLovelace,
      estimatedFeeLovelace: refBuilt.fee,
      collateralAtRiskLovelace: '0',
      estimatedChangeLovelace: refBuilt.outputs[1]?.lovelace ?? '0',
    },
    creationEstimate: {
      protocolSource,
      principalLovelace: principal,
      reserveLovelace: reserve,
      accountOutputLovelace,
      minWorstDatumAccountLovelace: minWorstAccountLovelace.toString(),
      ownerFeeInputBudgetLovelace: '5000000',
      ownerCollateralBudgetLovelace: '5000000',
      feeUpperBoundLovelace: MAX_DEPLOY_FEE_LOVELACE.toString(),
      collateralUpperBoundLovelace: '5000000',
      delegateOperatingPoolMaxLovelace: SPONSOR_FLOAT_MAX_LOVELACE.toString(),
    },
    signingPath: {
      cliCommand: 'just deploy-preprod (node release/frontend.mjs --deploy-preprod --confirm-submit)',
      envLoader: 'WP_OPERATOR_ENV (external mode-0600 file outside repo)',
      keyLoader: 'WP_OWNER_KEY_FILE (external mode-0600 key outside repo; keySigner + signWitnesses)',
      authorizationGates: ['WP_SMOKE_MODE=authorized', '--confirm-submit', 'interactive DEPLOY PREPROD prompt'],
      ownerKeyVerified,
      repoManifestExists: existsSync(resolve(repoRoot, PREPROD_DEFAULTS.manifestRelPath)),
    },
  };
}

async function deployAccountsFromEnv(env) {
  return {
    ownerKeyHash: (env.WP_OWNER_KEY_HASH ?? '').trim(),
    delegateKeyHash: (env.WP_DELEGATE_KEY_HASH ?? '').trim(),
    merchantAddress: (env.WP_MERCHANT_ADDRESS ?? '').trim(),
    sponsorChangeAddress: (env.WP_SPONSOR_CHANGE_ADDRESS ?? '').trim(),
    seedRef: (env.WP_SEED_REF ?? '').trim(),
    feeUtxoRef: (env.WP_FEE_UTXO_REF ?? '').trim(),
    referenceFeeUtxoRef: (env.WP_REFERENCE_FEE_UTXO_REF ?? '').trim(),
    collateralUtxoRef: (env.WP_COLLATERAL_UTXO_REF ?? '').trim(),
    principal: (env.WP_PRINCIPAL ?? '').trim(),
    reserve: (env.WP_RESERVE ?? '').trim(),
    ...(env.WP_SPONSOR_FLOAT ? { sponsorFloatLovelace: env.WP_SPONSOR_FLOAT.trim() } : {}),
  };
}

async function runDeployPreprodCli(argv = process.argv, rawEnv = process.env, repoRoot = process.cwd()) {
  const dryRun = argv.includes('--dry-run');
  const confirmSubmit = argv.includes('--confirm-submit');
  const asJson = argv.includes('--json');
  const env = { ...(rawEnv ?? {}) };
  assertInsideExternalEnv(env, repoRoot);

  if (dryRun) {
    const dryReport = await computeDeploymentDryRun({
      repoRoot,
      env,
      probeProvider: argv.includes('--probe'),
      probeProtocol: argv.includes('--probe'),
    });
    if (asJson) {
      console.log(JSON.stringify(dryReport, null, 2));
    } else {
      console.log(
        `Preprod dry-run: ready=${dryReport.preflight.ready} blockers=${dryReport.preflight.blockers.length} ` +
          `unapplied=${dryReport.expectedScriptIdentities.unappliedScriptHash} ` +
          `minRef=${dryReport.referenceEstimate.minReferenceOutputLovelace} ` +
          `refFee=${dryReport.referenceEstimate.estimatedFeeLovelace}`,
      );
    }
    return;
  }

  const hasAccountInputs = Boolean((env.WP_OWNER_KEY_HASH ?? '').trim() && (env.WP_SEED_REF ?? '').trim());
  const accounts = hasAccountInputs ? await deployAccountsFromEnv(env) : undefined;
  const report = await resolveDeploymentPreflight({
    repoRoot,
    env,
    accounts,
    expectedGenesisHash: (env.WP_PREPROD_GENESIS_HASH ?? '').trim() || undefined,
    probeProvider: confirmSubmit && Boolean(hasAccountInputs && (env.BLOCKFROST_PROJECT_ID ?? '').trim()),
  });

  if (!report.ready) {
    if (asJson) console.log(JSON.stringify(report, null, 2));
    else for (const b of report.blockers) console.error(`[${b.code}] (${b.area}) ${b.detail}`);
    process.exit(1);
  }
  if (!confirmSubmit) {
    throw new ContractError(
      'SCOPE_DENIED',
      'Live Preprod submission requires --confirm-submit and interactive operator confirmation',
    );
  }
  const keyFile = (env.WP_OWNER_KEY_FILE ?? '').trim();
  const referenceAddress = (env.WP_REFERENCE_ADDRESS ?? '').trim();
  if (!keyFile || !referenceAddress) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'Live CLI submission requires external WP_OWNER_KEY_FILE and WP_REFERENCE_ADDRESS',
    );
  }
  const { tx } = await loadDeployModules();
  const keyMaterial = loadExternalSigningKey(keyFile, repoRoot, accounts.ownerKeyHash);
  const ownerSigner = tx.keySigner(keyMaterial);
  const { enterpriseAddress } = await import('@warppact/v1');
  const ownerEnterprise = enterpriseAddress(accounts.ownerKeyHash);
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const result = await runPreprodDeployment({
      repoRoot,
      env,
      accounts,
      referenceHolderAddress: referenceAddress,
      referenceChangeAddress: ownerEnterprise,
      ownerChangeAddress: ownerEnterprise,
      writeManifest: true,
      minConfirmations: (env.WP_DEPLOYMENT_CONFIRMATIONS ?? '').trim() || '2',
      approveSubmit: async (stage, detail) => {
        await verifySignerMatchesKeyHash(
          ownerSigner,
          stage === 'publish_reference' ? detail.txId : detail.creationTxId,
          stage === 'publish_reference' ? detail.unsignedTxCborHex : detail.draft.unsignedTxCborHex,
          accounts.ownerKeyHash,
        );
        console.error(`=== APPROVAL REQUIRED: ${stage} ===`);
        console.error(
          JSON.stringify(
            {
              txId: detail.txId ?? detail.creationTxId,
              summary: detail.summary ?? detail.outputs,
              fee: detail.fee ?? detail.draft?.fee,
            },
            null,
            2,
          ),
        );
        const answer = await rl.question('Type DEPLOY PREPROD to sign and broadcast: ');
        return answer.trim() === 'DEPLOY PREPROD';
      },
      signReferenceTx: async (refBuilt) => {
        const witness = await tx.signWitnesses(ownerSigner, refBuilt.unsignedTxCborHex);
        return tx.addWitnesses(refBuilt.unsignedTxCborHex, witness);
      },
      signCreationTx: async (created) => {
        const witness = await tx.signWitnesses(ownerSigner, created.draft.unsignedTxCborHex);
        return created.assemble(witness);
      },
    });
    if (asJson) {
      console.log(JSON.stringify(result.manifest, null, 2));
    } else {
      console.log(`Preprod deployment verified: account=${result.descriptor.accountId} manifest=${PREPROD_DEFAULTS.manifestRelPath}`);
    }
  } finally {
    rl.close();
  }
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(
      'Usage: node release/frontend.mjs [--check | --deploy-preflight [--json] [--probe] | --deploy-preprod [--dry-run] [--confirm-submit] [--json] | --recover-owner]\n' +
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

  if (process.argv.includes('--deploy-preprod')) {
    try {
      await runDeployPreprodCli();
    } catch (err) {
      const code = err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE';
      console.error(`[${code}] ${redactErrorMessage(err)}`);
      process.exit(code === 'INVALID_INPUT' || code === 'NETWORK_MISMATCH' ? 2 : 1);
    }
    return;
  }

  if (process.argv.includes('--recover-owner')) {
    try {
      const service = await startOwnerRecovery({ env: process.env });
      console.log(`Owner recovery listening at ${service.origin}`);
    } catch (err) {
      const code = err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE';
      console.error(`[${code}] ${redactErrorMessage(err)}`);
      process.exit(code === 'INVALID_INPUT' || code === 'NETWORK_MISMATCH' ? 2 : 1);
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
