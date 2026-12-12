import { execFileSync, spawn } from 'node:child_process';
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
  genesisSourceUrl: 'https://book.world.dev.cardano.org/environments/preprod/config.json',
  // Fixed Preprod checkpoint, independently sourced for lead review (DEC-PROVIDER-FINAL / PR #46 R1):
  // the official Preprod peer snapshot pins NetworkMagic 1 with this slot and hash, and a separate
  // Koios read returns the same slot and hash at this height. Runtime requires the approved
  // Blockfrost endpoint to agree exactly; overrides are refused.
  checkpoint: Object.freeze({
    height: '5215715',
    slot: '134598619',
    hash: 'a31c9616f0eb18b62f738b160c0bff1036f2713a7ca5ab00108773d995bcf5d4',
    sources: Object.freeze([
      'https://book.world.dev.cardano.org/environments/preprod/peer-snapshot.json',
      'https://preprod.koios.rest/api/v1/blocks?block_height=eq.5215715&select=block_height,abs_slot,hash',
    ]),
  }),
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

/**
 * Resolve the genesis hash for a deployment network. For Preprod the official Shelley genesis hash is
 * pinned: an unset value resolves to the pin and any other value is refused (NETWORK_MISMATCH).
 */
export function resolvePinnedGenesisHash(network, candidate, label = 'WP_PREPROD_GENESIS_HASH') {
  const raw = typeof candidate === 'string' ? candidate.trim() : candidate;
  if (network !== PREPROD_DEFAULTS.network) {
    return assertHex(raw, HEX_64_RE, label);
  }
  if (raw === undefined || raw === null || raw === '') {
    return PREPROD_DEFAULTS.shelleyGenesisHash;
  }
  if (raw !== PREPROD_DEFAULTS.shelleyGenesisHash) {
    throw new ContractError(
      'NETWORK_MISMATCH',
      `${label} must equal the official Preprod Shelley genesis hash ${PREPROD_DEFAULTS.shelleyGenesisHash}`,
    );
  }
  return raw;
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

const PROVIDER_RETRY_DEFAULTS = Object.freeze({ attempts: 4, backoffMs: Object.freeze([400, 1200, 2800]) });
const BLOCK_LOOKUP_RE = /^\/blocks\/(?:[0-9]+|[0-9a-f]{64})$/;
const PROVIDER_LOG_LIMIT = 24;

function describeFetchFailure(err) {
  const name = err instanceof Error ? err.name : 'Error';
  const code = err?.cause?.code ?? err?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? `${name}/${code}` : name;
}

/** Field-type summary of a block-like JSON row (no values), to expose payload-shape rejections. */
function summarizeBlockShape(text) {
  try {
    const row = JSON.parse(text);
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return 'not-an-object';
    return ['hash', 'height', 'slot', 'epoch']
      .map((k) => `${k}:${row[k] === null ? 'null' : Array.isArray(row[k]) ? 'array' : typeof row[k]}`)
      .join(',');
  } catch {
    return 'invalid-json';
  }
}

async function providerErrorMessage(response, redact) {
  try {
    const text = (await response.clone().text()).slice(0, 2048);
    let message = JSON.parse(text)?.message;
    if (typeof message !== 'string') return null;
    for (const secret of redact) if (secret) message = message.split(secret).join('[REDACTED]');
    return message.replace(/\s+/g, ' ').slice(0, 120);
  } catch {
    return null;
  }
}

/**
 * Release-side wrapper for every provider request of a deployment run (engine provider and getJson).
 * Records sanitized request lines (method, path with the base stripped, status, duration, error name or
 * cause code; never headers or bodies beyond Blockfrost's short JSON error message) and retries only
 * idempotent reads: GET on 404 for /blocks/{number|hash} (newest-block lag), 429, 5xx, and network errors.
 * POST (including /tx/submit and evaluate) is never retried, and optional-404 reads (/txs/{id}, address
 * listings, /blocks/latest) are never retried on 404. A caller-aborted signal ends retrying.
 */
export function createProviderDiagnostics(options = {}) {
  const underlying = options.fetchImpl ?? globalThis.fetch;
  const base = String(options.baseUrl ?? '').replace(/\/$/, '');
  const attempts = Number.isInteger(options.attempts) && options.attempts >= 1 ? options.attempts : PROVIDER_RETRY_DEFAULTS.attempts;
  const backoffMs = Array.isArray(options.backoffMs) ? options.backoffMs : PROVIDER_RETRY_DEFAULTS.backoffMs;
  const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const redact = (options.redact ?? []).filter((v) => typeof v === 'string' && v.length > 0);
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
  const entries = [];
  let counter = 0;

  const record = (entry) => {
    entries.push(entry);
    if (entries.length > PROVIDER_LOG_LIMIT) entries.shift();
    return entry;
  };
  const format = (e) =>
    `${e.method} ${e.path} -> ${e.error ?? e.status}` +
    ` (attempt ${e.attempt}/${e.attempts}, ${e.ms}ms${e.message ? `, "${e.message}"` : ''}${e.shape ? `, fields ${e.shape}` : ''})`;
  const pathOf = (url) => {
    const full = String(url);
    return base && full.startsWith(base) ? full.slice(base.length) || '/' : '/[outside-base]';
  };

  async function providerFetch(url, init = {}) {
    const method = String(init.method ?? 'GET').toUpperCase();
    const path = pathOf(url);
    const pathOnly = path.split('?')[0];
    const maxAttempts = method === 'GET' ? attempts : 1;
    const id = (counter += 1);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const started = performance.now();
      let response = null;
      let failure = null;
      try {
        response = await underlying(url, init);
      } catch (err) {
        failure = err;
      }
      const ms = Math.round(performance.now() - started);
      const entry = { id, method, path, attempt, attempts: maxAttempts, ms, status: response?.status ?? null, error: null, message: null, shape: null };
      if (failure) entry.error = describeFetchFailure(failure);
      else if (!response.ok) entry.message = await providerErrorMessage(response, redact);
      else if (method === 'GET' && /^\/blocks\//.test(pathOnly)) {
        try {
          entry.shape = summarizeBlockShape((await response.clone().text()).slice(0, 4096));
        } catch {
          entry.shape = 'unreadable';
        }
      }
      record(entry);

      const status = response?.status ?? 0;
      const retryable =
        method === 'GET' &&
        (failure !== null ||
          status === 429 ||
          status >= 500 ||
          (status === 404 && BLOCK_LOOKUP_RE.test(pathOnly)));
      const aborted = Boolean(init.signal?.aborted);
      if (!retryable || aborted || attempt === maxAttempts) {
        if (failure) throw failure;
        return response;
      }
      const delay = backoffMs[Math.min(attempt - 1, backoffMs.length - 1)] ?? 0;
      onEvent?.(`[provider] ${format(entry)}; retrying in ${delay}ms`);
      try {
        await response?.body?.cancel();
      } catch {
        /* body already closed */
      }
      await sleep(delay);
      if (init.signal?.aborted) {
        if (failure) throw failure;
        return response;
      }
    }
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Provider request loop ended unexpectedly');
  }

  return {
    fetch: providerFetch,
    entries: () => entries.map((e) => ({ ...e })),
    lastLines: (count = 3) => entries.slice(-count).map(format),
  };
}

/** Run an operation and, if it fails with a provider-class ContractError, append the last sanitized request lines. */
export async function withProviderDiagnostics(diagnostics, operation) {
  try {
    return await operation();
  } catch (err) {
    if (err instanceof ContractError && ['PROVIDER_UNAVAILABLE', 'STALE_STATE'].includes(err.code)) {
      const lines = diagnostics.lastLines(3);
      if (lines.length > 0) {
        throw new ContractError(err.code, `${err.message} | last provider requests: ${lines.join(' ; ')}`);
      }
    }
    throw err;
  }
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
  if (
    endpoint.network === 'preprod' &&
    (genesis.epoch_length !== PREPROD_DEFAULTS.epochLength ||
      genesis.slot_length !== PREPROD_DEFAULTS.slotLength ||
      genesis.system_start !== PREPROD_DEFAULTS.systemStartSec)
  ) {
    throw new ContractError(
      'NETWORK_MISMATCH',
      `Provider /genesis era parameters differ from official Preprod (epoch_length ${PREPROD_DEFAULTS.epochLength}, slot_length ${PREPROD_DEFAULTS.slotLength}, system_start ${PREPROD_DEFAULTS.systemStartSec})`,
    );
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

  let pinnedGenesisHash = PREPROD_DEFAULTS.shelleyGenesisHash;
  try {
    pinnedGenesisHash = resolvePinnedGenesisHash(
      PREPROD_DEFAULTS.network,
      options.expectedGenesisHash ?? merged.WP_PREPROD_GENESIS_HASH,
    );
  } catch (err) {
    blockers.push({ code: err instanceof ContractError ? err.code : 'NETWORK_MISMATCH', area: 'genesis', detail: err.message });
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
  if (keyFile && !options.skipOwnerKeyRead) {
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
        expectedGenesisHash: pinnedGenesisHash,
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

const FIRST_ACCOUNT_DOMAIN = 'warppact:first-account:';
const OWNER_CHILD_ENV_KEYS = Object.freeze([
  'PATH',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'COMSPEC',
  'TMP',
  'TEMP',
  'TMPDIR',
  'LANG',
  'NODE_ENV',
  'WP_NETWORK',
  'WP_MANIFEST',
  'WP_OWNER_DESCRIPTOR',
  'WP_OWNER_KEY_HASH',
  'WP_PAIRING_FILE',
  'WP_PROVIDER_URL',
  'INDEXER_URL',
  'BLOCKFROST_PROJECT_ID',
  'WP_OWNER_PORT',
  'WP_PREPROD_GENESIS_HASH',
  'WP_GENESIS_HASH',
]);

function resolveManifestAndGenesis(merged, repoRoot, network, fallbackDevnetGenesisHash = '') {
  const manifestRel = (merged.WP_MANIFEST ?? '').trim();
  if (manifestRel) {
    const manifest = loadJsonFile(resolve(repoRoot, manifestRel), 'WP_MANIFEST');
    if (
      !manifest ||
      typeof manifest.network !== 'string' ||
      typeof manifest.genesisHash !== 'string' ||
      !HEX_64_RE.test(manifest.genesisHash)
    ) {
      throw new ContractError('NETWORK_MISMATCH', 'WP_MANIFEST lacks valid network/genesisHash');
    }
    if (manifest.network !== network) {
      throw new ContractError('NETWORK_MISMATCH', 'WP_MANIFEST network disagrees with WP_NETWORK');
    }
    return {
      manifest: { network: manifest.network, genesisHash: manifest.genesisHash },
      fromFile: true,
    };
  }
  if (network === 'preprod') {
    const genesisHash = resolvePinnedGenesisHash('preprod', merged.WP_PREPROD_GENESIS_HASH);
    return { manifest: { network: 'preprod', genesisHash }, fromFile: false };
  }
  const devnetGenesis = (merged.WP_GENESIS_HASH ?? fallbackDevnetGenesisHash ?? '').trim();
  if (!HEX_64_RE.test(devnetGenesis)) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'WP_MANIFEST or valid WP_GENESIS_HASH is required on devnet',
    );
  }
  return { manifest: { network: 'devnet', genesisHash: devnetGenesis }, fromFile: false };
}

function resolveOwnerDescriptorAndScope(merged, repoRoot, network) {
  const descriptorRel = (merged.WP_OWNER_DESCRIPTOR ?? '').trim();
  const descriptor = descriptorRel
    ? loadJsonFile(resolve(repoRoot, descriptorRel), 'WP_OWNER_DESCRIPTOR')
    : null;
  const rawOwnerKeyHash = (merged.WP_OWNER_KEY_HASH ?? '').trim();
  const ownerKeyHash = rawOwnerKeyHash ? assertHex(rawOwnerKeyHash, HEX_56_RE, 'WP_OWNER_KEY_HASH') : '';
  if (descriptor) {
    const descOwner = assertHex(descriptor.ownerKeyHash, HEX_56_RE, 'WP_OWNER_DESCRIPTOR ownerKeyHash');
    if (ownerKeyHash && descOwner !== ownerKeyHash) {
      throw new ContractError('SCOPE_DENIED', 'WP_OWNER_DESCRIPTOR ownerKeyHash disagrees with WP_OWNER_KEY_HASH');
    }
    if (typeof descriptor.accountId === 'string' && !descriptor.accountId.startsWith(`${network}:`)) {
      throw new ContractError('NETWORK_MISMATCH', 'WP_OWNER_DESCRIPTOR network disagrees with WP_NETWORK');
    }
    return { descriptor, ownerKeyHash: descOwner };
  }
  return { descriptor: null, ownerKeyHash };
}

function resolveOwnerPairing(merged, repoRoot) {
  const pairingRel = (merged.WP_PAIRING_FILE ?? '').trim();
  if (!pairingRel) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Missing WP_PAIRING_FILE file');
  }
  const absPairing = resolve(repoRoot, pairingRel);
  assertNoSymlinkPath(absPairing, 'WP_PAIRING_FILE');
  assertRealPathOutsideRepo(absPairing, repoRoot, { allowDotEnv: false, label: 'WP_PAIRING_FILE' });
  const pairing = loadJsonFile(absPairing, 'WP_PAIRING_FILE');
  const operatorCode = assertHex(pairing?.operatorCode, HEX_64_RE, 'operatorCode');
  return { pairingPath: absPairing, operatorCode };
}

export function buildOwnerChildEnv(merged) {
  const childEnv = {};
  for (const key of OWNER_CHILD_ENV_KEYS) {
    if (typeof merged[key] === 'string' && merged[key].length > 0) {
      childEnv[key] = merged[key];
    }
  }
  return childEnv;
}

async function terminateChildProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-exited child.
      }
      resolveExit();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolveExit();
    }
  });
}

const OWNER_CHILD_ENV_CACHE = new WeakMap();

async function launchIsolatedOwnerChild(config, merged, repoRoot, startupTimeoutMs = 15000) {
  resolveOwnerPairing(merged, repoRoot);
  ensurePinnedAiken();
  const childEnv = buildOwnerChildEnv({
    ...merged,
    WP_NETWORK: config.network,
    WP_PROVIDER_URL: config.providerUrl,
    WP_OWNER_PORT: String(config.ports.ownerPort),
    ...(merged.WP_MANIFEST?.trim() ? {} : config.network === 'devnet' ? { WP_GENESIS_HASH: config.manifest.genesisHash } : {}),
  });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--recover-owner'], {
    cwd: repoRoot,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  const pushLog = (chunk) => {
    const line = redactErrorMessage(chunk.toString('utf8'), merged).trim();
    if (!line) return;
    logs.push(line.slice(0, 300));
    if (logs.length > 20) logs.shift();
  };
  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);
  const closed = new Promise((resolveClose) => {
    child.once('close', () => resolveClose());
  });

  const healthUrl = `http://127.0.0.1:${config.ports.ownerPort}/health`;
  const deadline = Date.now() + startupTimeoutMs;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        await Promise.race([closed, new Promise((r) => setTimeout(r, 500))]);
        const detail = logs.at(-1) || `Owner service exited (${child.exitCode ?? child.signalCode})`;
        const codeMatch = /^\[(INVALID_INPUT|NETWORK_MISMATCH|SCOPE_DENIED|PROVIDER_UNAVAILABLE)\]/.exec(detail);
        throw new ContractError(codeMatch ? codeMatch[1] : 'PROVIDER_UNAVAILABLE', detail);
      }
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const payload = await res.json();
          if (payload?.service === 'warppact-owner' && payload?.network === config.network) {
            return {
              close: () => terminateChildProcess(child),
              pid: child.pid ?? null,
            };
          }
          throw new ContractError('PROVIDER_UNAVAILABLE', `Unexpected service on owner port ${config.ports.ownerPort}`);
        }
      } catch (err) {
        if (err instanceof ContractError) throw err;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new ContractError('PROVIDER_UNAVAILABLE', `Timed out waiting for warppact-owner on 127.0.0.1:${config.ports.ownerPort}`);
  } catch (err) {
    await terminateChildProcess(child);
    throw err;
  }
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

  const { descriptor, ownerKeyHash } = resolveOwnerDescriptorAndScope(merged, repoRoot, network);
  const explicitFundedInput = (merged.WP_FUNDED_INPUT ?? descriptor?.seedRef ?? '').trim();
  if (!explicitFundedInput && !ownerKeyHash) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'Missing WP_OWNER_DESCRIPTOR, WP_FUNDED_INPUT, or WP_OWNER_KEY_HASH',
    );
  }

  const { manifest } = resolveManifestAndGenesis(merged, repoRoot, network, descriptor?.genesisHash);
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

  const bootstrapMode = descriptor
    ? 'existing-account'
    : explicitFundedInput
      ? 'funded-input'
      : 'first-account';
  const fundedInput = explicitFundedInput || null;
  // Shared V1 requireLive() expects a <64-hex>#<index> seam field even before a CIP-30 owner has
  // selected a seed UTxO for their first account; keep resolved fundedInput honestly null.
  const compatFundedInput =
    explicitFundedInput ||
    `${createHash('sha256').update(`${FIRST_ACCOUNT_DOMAIN}${ownerKeyHash}`).digest('hex')}#0`;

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
    fundedInput: compatFundedInput,
    provider,
  });

  const resolvedConfig = {
    network,
    manifest: { network: manifest.network, genesisHash: manifest.genesisHash },
    fundedInput,
    compatFundedInput,
    bootstrapMode,
    ownerKeyHash: ownerKeyHash || null,
    descriptorCount: descriptor ? 1 : 0,
    providerUrl,
    ports: { webPort, ownerPort, gatewayPort },
    provider,
    credentialsReady: true,
  };
  OWNER_CHILD_ENV_CACHE.set(resolvedConfig, merged);
  return resolvedConfig;
}

export async function startFrontend(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const config = resolveFrontendConfig(options.env, repoRoot);
  const merged = OWNER_CHILD_ENV_CACHE.get(config) ?? { ...(options.env ?? {}) };
  const liveConfig = {
    network: config.network,
    manifest: config.manifest,
    credentialsReady: config.credentialsReady,
    fundedInput: config.compatFundedInput,
    provider: config.provider,
  };

  const [engine, gateway, web] = await Promise.all([
    import('@warppact/engine'),
    import('@warppact/gateway'),
    import('@warppact/web'),
  ]);

  let ownerProcess = null;
  if (options.launchOwner) {
    ownerProcess = await launchIsolatedOwnerChild(
      config,
      merged,
      repoRoot,
      options.ownerStartupTimeoutMs,
    );
  }

  try {
    if (typeof web.startFrontendStack === 'function') {
      const stack = await web.startFrontendStack({
        ...liveConfig,
        providerUrl: config.providerUrl,
        ports: config.ports,
      });
      return {
        ...stack,
        bootstrapMode: config.bootstrapMode,
        descriptorCount: config.descriptorCount,
        ownerOrigin: ownerProcess ? `http://127.0.0.1:${config.ports.ownerPort}` : null,
        async close() {
          try {
            await stack.close();
          } finally {
            if (ownerProcess) await ownerProcess.close();
          }
        },
      };
    }

    await engine.startLive(liveConfig);
    await gateway.startLive(liveConfig);
    await web.startLive(liveConfig);
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Live frontend stack is not available');
  } catch (err) {
    if (ownerProcess) await ownerProcess.close().catch(() => {});
    throw err;
  }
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
  const genesisHash = resolvePinnedGenesisHash(network, options.genesisHash, 'genesisHash');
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
  let requestedCheckpoint;
  let checkpointHash;
  if (network === 'preprod') {
    // R1: the Preprod checkpoint is fixed and independently sourced, never derived from the same provider's tip.
    const pinned = PREPROD_DEFAULTS.checkpoint;
    if (options.checkpointHeight !== undefined && String(options.checkpointHeight) !== pinned.height) {
      throw new ContractError('NETWORK_MISMATCH', `Preprod checkpoint is pinned at height ${pinned.height}; overrides are refused`);
    }
    requestedCheckpoint = BigInt(pinned.height);
    if (tipHeight < requestedCheckpoint) {
      throw new ContractError('NETWORK_MISMATCH', 'Provider tip is below the pinned Preprod checkpoint');
    }
    const checkpointBlock = await getJson(`/blocks/${pinned.height}`);
    if (
      checkpointBlock?.hash !== pinned.hash ||
      String(checkpointBlock?.height) !== pinned.height ||
      String(checkpointBlock?.slot) !== pinned.slot
    ) {
      throw new ContractError(
        'NETWORK_MISMATCH',
        'Provider disagrees with the independently sourced Preprod checkpoint (height/slot/hash)',
      );
    }
    checkpointHash = pinned.hash;
  } else {
    requestedCheckpoint =
      options.checkpointHeight !== undefined
        ? BigInt(options.checkpointHeight)
        : tipHeight >= 20n
          ? tipHeight - 20n
          : 0n;
    if (requestedCheckpoint < 0n || requestedCheckpoint > tipHeight) {
      throw new ContractError('INVALID_INPUT', 'Checkpoint height exceeds current chain tip');
    }
    const checkpointBlock = await getJson(`/blocks/${requestedCheckpoint}`);
    checkpointHash = assertHex(checkpointBlock?.hash, HEX_64_RE, 'checkpoint block hash');
    if (String(checkpointBlock?.height) !== requestedCheckpoint.toString()) {
      throw new ContractError('PROVIDER_UNAVAILABLE', 'Checkpoint block height mismatch');
    }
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
  const genesisHash = resolvePinnedGenesisHash(network, options.genesisHash, 'genesisHash');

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

const PLACEHOLDER_HEX_RE = /^([0-9a-f]{2})\1+$/;
const REVIEW_EXCLUDED_BODY_KEYS = Object.freeze([3, 8]); // ttl (invalid_hereafter) and validity_start_interval

function blake2b256Hex(bytes) {
  return Buffer.from(blake2b(bytes, undefined, 32)).toString('hex');
}

function cborHead(buf, off) {
  if (off >= buf.length) {
    throw new ContractError('INVALID_INPUT', 'Truncated transaction body CBOR');
  }
  const ib = buf[off];
  const major = ib >> 5;
  const ai = ib & 31;
  let next = off + 1;
  let arg;
  if (ai < 24) arg = BigInt(ai);
  else if (ai === 24) arg = BigInt(buf[next]), (next += 1);
  else if (ai === 25) arg = BigInt(buf.readUInt16BE(next)), (next += 2);
  else if (ai === 26) arg = BigInt(buf.readUInt32BE(next)), (next += 4);
  else if (ai === 27) arg = buf.readBigUInt64BE(next), (next += 8);
  else if (ai === 31 && major >= 2 && major <= 5) arg = null;
  else throw new ContractError('INVALID_INPUT', 'Unsupported CBOR item in transaction body');
  if (next > buf.length) {
    throw new ContractError('INVALID_INPUT', 'Truncated transaction body CBOR');
  }
  return { major, arg, next };
}

function cborItemEnd(buf, off) {
  const head = cborHead(buf, off);
  let p = head.next;
  const indefinite = () => {
    while (buf[p] !== 0xff) {
      p = cborItemEnd(buf, p);
    }
    return p + 1;
  };
  switch (head.major) {
    case 0:
    case 1:
    case 7:
      return p;
    case 2:
    case 3:
      if (head.arg === null) return indefinite();
      p += Number(head.arg);
      if (p > buf.length) throw new ContractError('INVALID_INPUT', 'Truncated transaction body CBOR');
      return p;
    case 4:
    case 5: {
      if (head.arg === null) return indefinite();
      const items = head.arg * (head.major === 5 ? 2n : 1n);
      for (let i = 0n; i < items; i += 1n) p = cborItemEnd(buf, p);
      return p;
    }
    default:
      return cborItemEnd(buf, p); // major 6: tag + one item
  }
}

/**
 * Review digest of an unsigned transaction body: Blake2b-256 over the body map with only the validity
 * interval keys (3 ttl, 8 validity start) removed, every other entry kept byte-for-byte. A body without a
 * validity interval therefore binds to its exact transaction body hash.
 */
export function reviewDigestOfBody(bodyCborHex) {
  const body = Buffer.from(assertHex(bodyCborHex, /^(?:[0-9a-f]{2})+$/, 'transaction body CBOR'), 'hex');
  const head = cborHead(body, 0);
  if (head.major !== 5 || head.arg === null) {
    throw new ContractError('INVALID_INPUT', 'Transaction body must be a definite-length CBOR map');
  }
  let p = head.next;
  const kept = [];
  for (let i = 0n; i < head.arg; i += 1n) {
    const keyHead = cborHead(body, p);
    if (keyHead.major !== 0) {
      throw new ContractError('INVALID_INPUT', 'Transaction body keys must be unsigned integers');
    }
    const valueEnd = cborItemEnd(body, cborItemEnd(body, p));
    if (!REVIEW_EXCLUDED_BODY_KEYS.includes(Number(keyHead.arg))) {
      kept.push(body.subarray(p, valueEnd));
    }
    p = valueEnd;
  }
  if (p !== body.length) {
    throw new ContractError('INVALID_INPUT', 'Trailing bytes after transaction body');
  }
  const header = kept.length < 24 ? Buffer.from([0xa0 | kept.length]) : Buffer.from([0xb8, kept.length]);
  return blake2b256Hex(Buffer.concat([header, ...kept]));
}

/** Refuse repeated-byte placeholder identities (e.g. 11…/44…#0) for any deployment account input. */
export function assertNoPlaceholderAccounts(accountsInput, referenceHolderAddress) {
  const input = assertPlainRecord(accountsInput, 'dedicated Preprod accounts');
  const keyOf = (address, label) => {
    try {
      return addressKeyHash(address);
    } catch {
      throw new ContractError('INVALID_INPUT', `Invalid ${label}`);
    }
  };
  const identities = [
    ['ownerKeyHash', input.ownerKeyHash],
    ['delegateKeyHash', input.delegateKeyHash],
    ['merchantAddress key hash', keyOf(input.merchantAddress, 'merchantAddress')],
    ['sponsorChangeAddress key hash', keyOf(input.sponsorChangeAddress, 'sponsorChangeAddress')],
    ['referenceHolderAddress key hash', keyOf(referenceHolderAddress, 'referenceHolderAddress')],
    ...['seedRef', 'feeUtxoRef', 'referenceFeeUtxoRef', 'collateralUtxoRef'].map((k) => [
      k,
      String(input[k] ?? '').split('#')[0],
    ]),
  ];
  for (const [label, value] of identities) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new ContractError('INVALID_INPUT', `Missing ${label}`);
    }
    if (PLACEHOLDER_HEX_RE.test(value)) {
      throw new ContractError('INVALID_INPUT', `${label} is a placeholder identity; configure the real Preprod account`);
    }
  }
}

function assertOwnerUtxo(utxo, ownerKeyHash, label, { adaOnly = false } = {}) {
  let keyHash = null;
  try {
    keyHash = addressKeyHash(utxo.address);
  } catch {
    keyHash = null;
  }
  if (keyHash !== ownerKeyHash) {
    throw new ContractError('INVALID_INPUT', `${label} must sit at the owner's payment key`);
  }
  if (adaOnly && (utxo.datum || utxo.script || Object.keys(utxo.value ?? {}).some((u) => u !== 'lovelace'))) {
    throw new ContractError('INVALID_INPUT', `${label} must be ADA-only (no tokens, datum or script)`);
  }
}

function stringValue(value) {
  return Object.fromEntries(
    Object.entries(value ?? {})
      .map(([unit, qty]) => [unit, String(qty)])
      .sort(([a], [b]) => (a === 'lovelace' ? -1 : b === 'lovelace' ? 1 : a < b ? -1 : a > b ? 1 : 0)),
  );
}

function protoValue(amount) {
  if (amount === undefined || amount === null) return null;
  const out = { lovelace: String(amount.coin ?? '0') };
  const assets = amount.multiasset;
  const entries = (m) => (m instanceof Map ? [...m.entries()] : Object.entries(m ?? {}));
  for (const [policy, names] of entries(assets)) {
    for (const [name, qty] of entries(names)) out[`${policy}${name}`] = String(qty);
  }
  return stringValue(out);
}

function protoRef(input) {
  return `${input.transaction_id}#${Number(input.index)}`;
}

function assertTestnetAddress(address, label) {
  let header;
  try {
    header = addressBytes(address)[0];
  } catch {
    throw new ContractError('INVALID_INPUT', `${label} has an invalid address`);
  }
  if ((header & 0x0f) !== PREPROD_DEFAULTS.networkId) {
    throw new ContractError('NETWORK_MISMATCH', `${label} address is not a Preprod (testnet) address`);
  }
}

/**
 * Decode an unsigned transaction into the full review preview required by PR #46 R2: network identity,
 * every input/collateral/reference input with address and value, every output with address, value, datum
 * and script reference, fee, validity interval, required signers, total collateral, collateral return,
 * transaction ID, body hash and review digest. Never reads key material.
 */
export async function describeUnsignedTransaction(options) {
  const { tx, cst, common } = await loadDeployModules();
  const input = assertPlainRecord(options, 'transaction preview options');
  const network = assertBoundedString(input.network ?? 'preprod', 'network', 16);
  const genesisHash = resolvePinnedGenesisHash(network, input.genesisHash, 'genesisHash');
  const unsignedTxCborHex = assertHex(input.unsignedTxCborHex, /^(?:[0-9a-f]{2})+$/, 'unsignedTxCborHex');
  const bodyCborHex = Buffer.from(cst.readTransactionItems(unsignedTxCborHex).top.items[0]).toString('hex');
  const bodyHash = blake2b256Hex(Buffer.from(bodyCborHex, 'hex'));
  const txId = String(cst.deserializeTx(unsignedTxCborHex).getId());
  if (txId !== bodyHash) {
    throw new ContractError('INVALID_INPUT', 'Transaction ID disagrees with the body hash');
  }
  const body = cst.transactionPrototypeFromHex(unsignedTxCborHex).body;
  if (body.network_id !== undefined && body.network_id !== null && Number(body.network_id) !== PREPROD_DEFAULTS.networkId) {
    throw new ContractError('NETWORK_MISMATCH', 'Transaction body network ID is not Preprod (0)');
  }

  const inputRefs = (body.inputs ?? []).map(protoRef);
  const collateralRefs = (body.collateral ?? []).map(protoRef);
  const referenceRefs = (body.reference_inputs ?? []).map(protoRef);
  const known = new Map();
  for (const u of input.knownUtxos ?? []) {
    const m = tx.toUtxo(u);
    known.set(`${m.txHash}#${m.outputIndex}`, m);
  }
  const unresolved = [...new Set([...inputRefs, ...collateralRefs, ...referenceRefs])].filter((r) => !known.has(r));
  if (unresolved.length > 0 && typeof input.resolveRefs === 'function') {
    for (const u of (await input.resolveRefs(unresolved)) ?? []) {
      const m = tx.toUtxo(u);
      known.set(`${m.txHash}#${m.outputIndex}`, m);
    }
  }
  const describeRef = (ref) => {
    const u = known.get(ref);
    if (!u) {
      throw new ContractError('PROVIDER_UNAVAILABLE', `Cannot resolve ${ref} for the transaction preview`);
    }
    assertTestnetAddress(u.address, `Input ${ref}`);
    return { ref, address: u.address, value: stringValue(u.value) };
  };

  const parsed = await new tx.TxBuilder({ network: common.networkConfig('preprod') }).fromCbor(unsignedTxCborHex, {
    knownUtxos: [...known.values()],
  });
  const outputs = parsed.outputs.map((o, index) => {
    assertTestnetAddress(o.address, `Output ${index}`);
    let datum = null;
    if (o.datum?.type === 'inline') datum = { inline: String(o.datum.data?.content ?? '') };
    else if (o.datum?.type === 'hash') datum = { hash: String(o.datum.data ?? o.datum.hash ?? '') };
    else if (o.datum) datum = { [o.datum.type]: JSON.stringify(o.datum.data ?? null) };
    return {
      index: String(index),
      address: o.address,
      value: stringValue(o.value),
      datum,
      scriptRef: o.script ? { hash: o.script.hash, version: o.script.version ?? null } : null,
    };
  });
  const collateralReturn = body.collateral_return
    ? { address: body.collateral_return.address, value: protoValue(body.collateral_return.amount) }
    : null;
  if (collateralReturn) assertTestnetAddress(collateralReturn.address, 'Collateral return');

  return {
    network,
    networkId: PREPROD_DEFAULTS.networkId,
    networkMagic: PREPROD_DEFAULTS.networkMagic,
    bodyNetworkId: body.network_id === undefined || body.network_id === null ? null : String(body.network_id),
    genesisHash,
    txId,
    bodyHash,
    reviewDigest: reviewDigestOfBody(bodyCborHex),
    inputs: inputRefs.map(describeRef),
    referenceInputs: referenceRefs.map(describeRef),
    outputs,
    fee: String(body.fee),
    validityInterval: {
      invalidBefore: body.validity_start_interval === undefined || body.validity_start_interval === null ? null : String(body.validity_start_interval),
      invalidHereafter: body.ttl === undefined || body.ttl === null ? null : String(body.ttl),
    },
    requiredSigners: (body.required_signers ?? []).map(String),
    mint: body.mint
      ? Object.fromEntries(Object.entries(protoValue({ coin: 0, multiasset: body.mint })).filter(([u]) => u !== 'lovelace'))
      : null,
    scriptDataHash: body.script_data_hash ? String(body.script_data_hash) : null,
    collateral: collateralRefs.map(describeRef),
    totalCollateral: body.total_collateral === undefined || body.total_collateral === null ? null : String(body.total_collateral),
    collateralReturn,
    bodyCborHex,
  };
}

function assertPreviewInputs(preview, { inputs, collateral = [], label }) {
  const allowedInputs = new Set(inputs);
  const allowedCollateral = new Set(collateral);
  if (preview.inputs.length === 0 || preview.inputs.some((i) => !allowedInputs.has(i.ref))) {
    throw new ContractError('INVALID_INPUT', `${label} spends an input outside the configured owner UTxOs`);
  }
  if (preview.collateral.some((c) => !allowedCollateral.has(c.ref))) {
    throw new ContractError('INVALID_INPUT', `${label} uses collateral outside the configured ADA-only collateral UTxO`);
  }
}

/**
 * Bound the one part the review digest does not cover (validity interval keys 3 and 8).
 * `currentSlot` is max(fresh canonical tip slot, wall-clock slot), the same base the engine uses, so the
 * check is exact without false refusals when the clock runs a few slots ahead of the tip.
 * The reference publish carries no interval and must stay that way (its digest is its exact body hash);
 * the Create body must have a finite upper bound within ttlSlots + 1 of the current slot and, if it has a
 * lower bound, one that is already reached.
 */
export function assertValidityWindow(preview, { currentSlot, ttlSlots, stage }) {
  const current = parseQuantity(String(currentSlot));
  const ttl = parseQuantity(String(ttlSlots));
  const { invalidBefore, invalidHereafter } = preview.validityInterval;
  if (stage === 'publish_reference') {
    if (invalidBefore !== null || invalidHereafter !== null) {
      throw new ContractError('INVALID_INPUT', 'Reference publish must not carry a validity interval');
    }
    return;
  }
  if (invalidHereafter === null) {
    throw new ContractError('INVALID_INPUT', `${stage} body has no validity upper bound (invalid_hereafter)`);
  }
  if (invalidBefore !== null && parseQuantity(invalidBefore) > current) {
    throw new ContractError(
      'STALE_STATE',
      `${stage} invalid_before ${invalidBefore} is later than the current slot ${current}`,
    );
  }
  const upper = parseQuantity(invalidHereafter);
  if (upper <= current || upper > current + ttl + 1n) {
    throw new ContractError(
      'STALE_STATE',
      `${stage} invalid_hereafter ${invalidHereafter} is outside the window (${current}, ${current + ttl + 1n}]`,
    );
  }
}

async function currentSlotFor(o) {
  const tip = await o.getTipSlot();
  const era = o.profile.era;
  const clockMs = BigInt((o.clock ?? (() => BigInt(Date.now())))());
  const zero = parseQuantity(era.zeroTimeMs);
  const clockSlot =
    clockMs < zero ? 0n : parseQuantity(era.zeroSlot) + (clockMs - zero) / parseQuantity(era.slotLengthMs);
  return tip > clockSlot ? tip : clockSlot;
}

/** Build the unsigned reference-publish transaction from the actual reference fee UTxO, plus its full preview. */
async function buildReviewedReference(o) {
  const { tx } = await loadDeployModules();
  const refFeeRef = assertOutRef(o.accountsInput.referenceFeeUtxoRef, 'referenceFeeUtxoRef');
  const ctx = await o.provider.context();
  const resolved = await o.provider.resolve([refFeeRef]);
  if (!resolved?.[0]) {
    throw new ContractError('NOT_FOUND', `Reference fee UTxO ${refFeeRef} is not available on-chain`);
  }
  assertOwnerUtxo(tx.toUtxo(resolved[0]), o.ownerKeyHash, 'Reference fee UTxO');
  const refBuilt = await buildReferencePublishTx({
    instance: o.instance,
    signerKeyHash: o.ownerKeyHash,
    referenceHolderAddress: o.referenceHolderAddress,
    referenceChangeAddress: o.referenceChangeAddress,
    referenceFeeUtxo: resolved[0],
    forbiddenRefs: [o.accountsInput.seedRef, o.accountsInput.feeUtxoRef, o.accountsInput.collateralUtxoRef],
    environment: { ...ctx.environment, systemStartMs: o.profile.genesis.systemStartMs },
    accounts: o.accountsInput,
  });
  const preview = await describeUnsignedTransaction({
    network: o.network,
    genesisHash: o.genesisHash,
    unsignedTxCborHex: refBuilt.unsignedTxCborHex,
    knownUtxos: resolved,
    resolveRefs: (refs) => o.provider.resolve(refs),
  });
  if (preview.txId !== refBuilt.txId) {
    throw new ContractError('INVALID_INPUT', 'Reference publish preview disagrees with the built transaction');
  }
  assertPreviewInputs(preview, { inputs: [refFeeRef], label: 'Reference publish' });
  assertValidityWindow(preview, { stage: 'publish_reference', currentSlot: 0, ttlSlots: 0 });
  return { ...refBuilt, preview };
}

/** Build the unsigned E02 Create transaction from the actual owner seed/fee/collateral UTxOs, plus its full preview. */
async function buildReviewedCreate(o) {
  const { tx, cst } = await loadDeployModules();
  const refs = [o.accountsInput.seedRef, o.accountsInput.feeUtxoRef, o.accountsInput.collateralUtxoRef];
  const resolved = await o.provider.resolve(refs);
  if (!Array.isArray(resolved) || resolved.length !== 3 || resolved.some((u) => !u)) {
    throw new ContractError('NOT_FOUND', 'Creation seed, fee or collateral UTxO is not available on-chain');
  }
  const meshUtxos = resolved.map((u) => tx.toUtxo(u));
  assertOwnerUtxo(meshUtxos[0], o.ownerKeyHash, 'Creation seed UTxO');
  assertOwnerUtxo(meshUtxos[1], o.ownerKeyHash, 'Creation fee UTxO');
  assertOwnerUtxo(meshUtxos[2], o.ownerKeyHash, 'Collateral UTxO', { adaOnly: true });
  const utxoAsCbor = (u) => cst.toTxUnspentOutput(tx.toMeshUtxo(u)).toCbor();
  const created = await buildAccountCreationDraft({
    ownerKeyHash: o.ownerKeyHash,
    seedRef: o.accountsInput.seedRef,
    principal: o.accountsInput.principal,
    reserve: o.accountsInput.reserve,
    provider: o.provider,
    scripts: o.scripts,
    clock: o.clock,
    walletUtxos: resolved.slice(0, 2).map(utxoAsCbor),
    collateralUtxos: [utxoAsCbor(resolved[2])],
    changeAddress: o.ownerChangeAddress,
  });
  const preview = await describeUnsignedTransaction({
    network: o.network,
    genesisHash: o.genesisHash,
    unsignedTxCborHex: created.draft.unsignedTxCborHex,
    knownUtxos: resolved,
    resolveRefs: (more) => o.provider.resolve(more),
  });
  if (preview.txId !== created.creationTxId) {
    throw new ContractError('INVALID_INPUT', 'Creation preview disagrees with the built transaction');
  }
  assertPreviewInputs(preview, {
    inputs: refs.slice(0, 2),
    collateral: [refs[2]],
    label: 'Account creation',
  });
  assertValidityWindow(preview, {
    stage: 'create_account',
    currentSlot: await currentSlotFor(o),
    ttlSlots: o.profile.era.ttlSlots,
  });
  return { ...created, preview };
}

function resolveReviewedDigests(options, env) {
  const pick = (value) => (typeof value === 'string' ? value.trim() : '');
  return {
    publishReference: pick(options.reviewedDigests?.publishReference ?? env.WP_REVIEWED_REFERENCE_DIGEST),
    createAccount: pick(options.reviewedDigests?.createAccount ?? env.WP_REVIEWED_CREATE_DIGEST),
  };
}

/** Stop before any approval prompt unless the live body matches the reviewed dry-run digest. */
function assertReviewedDigest(preview, reviewedDigest, stage) {
  if (!HEX_64_RE.test(reviewedDigest ?? '')) {
    throw new ContractError('SCOPE_DENIED', `A reviewed dry-run digest for ${stage} is required before the approval prompt`);
  }
  if (preview.reviewDigest !== reviewedDigest) {
    throw new ContractError(
      'STALE_STATE',
      `${stage} transaction body differs from the reviewed dry run (digest ${preview.reviewDigest}, reviewed ${reviewedDigest}); rerun the dry run and obtain a fresh review`,
    );
  }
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
  resolvePinnedGenesisHash(network, descriptor.genesisHash, 'descriptor.genesisHash');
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
  const providerUrl = (String(options.env?.WP_PROVIDER_URL ?? '').trim() || PREPROD_DEFAULTS.providerUrl).replace(/\/$/, '');
  const diagnostics = createProviderDiagnostics({
    fetchImpl: options.fetchImpl,
    baseUrl: providerUrl,
    redact: [String(options.env?.BLOCKFROST_PROJECT_ID ?? '').trim()],
    onEvent: options.onProviderEvent,
    ...(options.providerRetry ?? {}),
  });
  return withProviderDiagnostics(diagnostics, () => runPreprodDeploymentCore(options, diagnostics.fetch));
}

async function runPreprodDeploymentCore(options, providerFetch) {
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
  if (options.accounts.referenceFeeUtxoRef === undefined) {
    throw new ContractError('INVALID_INPUT', 'A separate referenceFeeUtxoRef is required for reference publication');
  }
  assertNoPlaceholderAccounts(options.accounts, options.referenceHolderAddress);
  assertNonOwnerHolderAddress(options.referenceHolderAddress, accounts);
  if (typeof options.approveSubmit !== 'function') {
    throw new ContractError('SCOPE_DENIED', 'Explicit interactive operator confirmation callback (approveSubmit) is required');
  }

  const statePath = assertExternalStatePath(
    options.deployStatePath ?? env.WP_DEPLOY_STATE_FILE ?? '',
    repoRoot,
  );
  let state = loadDeployState(statePath, repoRoot);

  const genesisHash = resolvePinnedGenesisHash(network, options.expectedGenesisHash ?? env.WP_PREPROD_GENESIS_HASH);
  const reviewedDigests = resolveReviewedDigests(options, env);
  for (const [stage, digest] of Object.entries(reviewedDigests)) {
    if (!HEX_64_RE.test(digest)) {
      throw new ContractError(
        'SCOPE_DENIED',
        `Reviewed dry-run digest for ${stage} (WP_REVIEWED_REFERENCE_DIGEST / WP_REVIEWED_CREATE_DIGEST) is required before any approval prompt`,
      );
    }
  }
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
    fetchImpl: providerFetch,
  });
  const provider = engine.createBlockfrostProvider({
    ...profile,
    ...(projectId ? { projectId } : {}),
    fetch: providerFetch,
    // providerFetch already retries GETs (createProviderDiagnostics); the engine must not multiply those
    // attempts (4 x 4 = 16 reads). POST /tx/submit and evaluate are never retried by either layer.
    retry: { attempts: 1 },
  });
  const endpoint = normalizeProviderEndpoint({ network, providerUrl, projectId, fetchImpl: providerFetch });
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
    const refBuilt = await buildReviewedReference({
      provider,
      profile,
      instance,
      network,
      genesisHash,
      accountsInput: options.accounts,
      ownerKeyHash: accounts.ownerKeyHash,
      referenceHolderAddress: options.referenceHolderAddress,
      referenceChangeAddress: options.referenceChangeAddress,
    });
    // R2: stop before the approval prompt unless the live body is the one reviewed in the dry run.
    assertReviewedDigest(refBuilt.preview, reviewedDigests.publishReference, 'publish_reference');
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
    const created = await buildReviewedCreate({
      provider,
      profile,
      getTipSlot: async () => BigInt((await getJson('/blocks/latest')).slot),
      scripts,
      network,
      genesisHash,
      accountsInput: options.accounts,
      ownerKeyHash: accounts.ownerKeyHash,
      ownerChangeAddress: options.ownerChangeAddress,
      clock: options.clock,
    });
    assertReviewedDigest(created.preview, reviewedDigests.createAccount, 'create_account');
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
    fetchImpl: providerFetch,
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

/** Launch standalone loopback owner service (first-account Create or independent recovery) using pinned Aiken v1.1.24. */
export async function startOwnerRecovery(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const env = { ...(options.env ?? {}) };
  assertInsideExternalEnv(env, repoRoot);
  ensurePinnedAiken();

  const network = (env.WP_NETWORK ?? '').trim();
  if (!['preprod', 'devnet'].includes(network)) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'WP_NETWORK must be preprod or devnet for owner recovery');
  }

  const { descriptor, ownerKeyHash } = resolveOwnerDescriptorAndScope(env, repoRoot, network);
  if (!descriptor && !ownerKeyHash) {
    throw new ContractError(
      'PROVIDER_UNAVAILABLE',
      'WP_OWNER_DESCRIPTOR or WP_OWNER_KEY_HASH is required for owner service startup',
    );
  }
  const { manifest } = resolveManifestAndGenesis(env, repoRoot, network, descriptor?.genesisHash);
  if (network === 'preprod') {
    resolvePinnedGenesisHash('preprod', manifest.genesisHash, 'WP_MANIFEST genesisHash');
  }
  if (descriptor && descriptor.genesisHash !== manifest.genesisHash) {
    throw new ContractError('NETWORK_MISMATCH', 'WP_OWNER_DESCRIPTOR genesisHash disagrees with network manifest');
  }

  const { operatorCode } = resolveOwnerPairing(env, repoRoot);
  const providerUrl =
    (env.WP_PROVIDER_URL ?? (network === 'devnet' ? env.INDEXER_URL : '') ?? '').trim() ||
    (network === 'preprod' ? PREPROD_DEFAULTS.providerUrl : '');
  if (!providerUrl) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Missing WP_PROVIDER_URL or INDEXER_URL');
  }
  const projectId = (env.BLOCKFROST_PROJECT_ID ?? '').trim();
  const bp = validateBlueprintArtifact({ repoRoot });
  const blueprintText = readFileSync(resolve(repoRoot, PREPROD_DEFAULTS.blueprintRelPath), 'utf8');
  const port = options.port !== undefined ? options.port : parsePort(env.WP_OWNER_PORT, 8572, 'WP_OWNER_PORT');
  const descriptors = descriptor ? [descriptor] : [];

  const { profile } = await buildPreprodProfile({
    network,
    providerUrl,
    projectId,
    genesisHash: manifest.genesisHash,
    checkpointHeight: options.checkpointHeight,
    fetchImpl: options.fetchImpl,
  });
  const { engine } = await loadDeployModules();
  const service = await engine.startRecovery({
    provider: {
      ...profile,
      ...(projectId ? { projectId } : {}),
      fetch: options.fetchImpl,
    },
    blueprint: blueprintText,
    blueprintHash: bp.blueprintSha256,
    ownerKeyHash,
    descriptors,
    operatorCode,
    port,
    ...(options.browserBundle !== undefined ? { browserBundle: options.browserBundle } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
  });
  return {
    ...service,
    network,
    ownerKeyHash,
    descriptorsCount: descriptors.length,
    bootstrapMode: descriptor ? 'recovery' : 'first-account',
  };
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

const DRY_RUN_REQUIRED_INPUTS = Object.freeze([
  ['ownerKeyHash', 'WP_OWNER_KEY_HASH'],
  ['delegateKeyHash', 'WP_DELEGATE_KEY_HASH'],
  ['merchantAddress', 'WP_MERCHANT_ADDRESS'],
  ['sponsorChangeAddress', 'WP_SPONSOR_CHANGE_ADDRESS'],
  ['seedRef', 'WP_SEED_REF'],
  ['feeUtxoRef', 'WP_FEE_UTXO_REF'],
  ['referenceFeeUtxoRef', 'WP_REFERENCE_FEE_UTXO_REF'],
  ['collateralUtxoRef', 'WP_COLLATERAL_UTXO_REF'],
  ['principal', 'WP_PRINCIPAL'],
  ['reserve', 'WP_RESERVE'],
]);

/**
 * Compute the sanitized E07-D authorization dry run. It refuses placeholder identities and reports
 * INCOMPLETE unless every configured Preprod account input is present and --probe reads the actual UTxOs
 * from the approved endpoint. With --probe it builds both unsigned transactions (reference publish and
 * Create) and returns their full previews and review digests. It never reads key material, signs, submits
 * or writes release/preprod/manifest-v1.json.
 */
export async function computeDeploymentDryRun(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const env = { ...(options.env ?? {}) };
  assertInsideExternalEnv(env, repoRoot);
  const network = PREPROD_DEFAULTS.network;
  const genesisHash = resolvePinnedGenesisHash(network, options.expectedGenesisHash ?? env.WP_PREPROD_GENESIS_HASH);

  const accountsInput = options.accounts ? { ...options.accounts } : await deployAccountsFromEnv(env);
  const referenceHolderAddress = String(options.referenceHolderAddress ?? env.WP_REFERENCE_ADDRESS ?? '').trim();
  const missing = DRY_RUN_REQUIRED_INPUTS.filter(([field]) => !String(accountsInput[field] ?? '').trim()).map(
    ([, envName]) => envName,
  );
  if (!referenceHolderAddress) missing.push('WP_REFERENCE_ADDRESS');
  const probe = Boolean(options.probeProvider);

  const preflight = await resolveDeploymentPreflight({
    repoRoot,
    env,
    accounts: missing.length === 0 ? accountsInput : undefined,
    expectedGenesisHash: genesisHash,
    ledgerStates: options.ledgerStates,
    probeProvider: probe,
    fetchImpl: options.fetchImpl,
    skipOwnerKeyRead: true,
  });

  const report = {
    status: 'INCOMPLETE',
    complete: false,
    incompleteReasons: [],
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
      checkpoint: {
        height: PREPROD_DEFAULTS.checkpoint.height,
        slot: PREPROD_DEFAULTS.checkpoint.slot,
        hash: PREPROD_DEFAULTS.checkpoint.hash,
        sources: [...PREPROD_DEFAULTS.checkpoint.sources],
      },
      providerUrl: PREPROD_DEFAULTS.providerUrl,
      facilitatorUrl: PREPROD_DEFAULTS.facilitatorUrl,
      minConfirmations: PREPROD_DEFAULTS.defaultMinConfirmations,
    },
    candidate: null,
    expectedScriptIdentities: null,
    creationBounds: null,
    transactions: null,
    reviewedDigests: null,
    signingPath: {
      keyMaterialRead: false,
      cliCommand: 'just deploy-preprod (node release/frontend.mjs --deploy-preprod --confirm-submit)',
      envLoader: 'WP_OPERATOR_ENV (external mode-0600 file outside repo)',
      keyLoader: 'WP_OWNER_KEY_FILE (external mode-0600 key outside repo; read only by the live path, keySigner + signWitnesses)',
      reviewBinding:
        'WP_REVIEWED_REFERENCE_DIGEST and WP_REVIEWED_CREATE_DIGEST must equal transactions.*.reviewDigest; the live path stops before each approval prompt on mismatch',
      authorizationGates: [
        'WP_SMOKE_MODE=authorized',
        '--confirm-submit',
        'reviewed dry-run digest match',
        'interactive DEPLOY PREPROD prompt',
      ],
      repoManifestExists: existsSync(resolve(repoRoot, PREPROD_DEFAULTS.manifestRelPath)),
    },
  };

  if (missing.length > 0) {
    report.incompleteReasons.push(
      `Configured Preprod account inputs missing (placeholders are refused): ${missing.join(', ')}`,
    );
    return report;
  }

  const accounts = checkDedicatedAccounts(accountsInput);
  assertNoPlaceholderAccounts(accountsInput, referenceHolderAddress);
  assertNonOwnerHolderAddress(referenceHolderAddress, accounts);

  const prepared = await prepareCandidateDescriptor({
    repoRoot,
    network,
    ownerKeyHash: accounts.ownerKeyHash,
    seedRef: accountsInput.seedRef,
    genesisHash,
    ledgerStates: options.ledgerStates,
    skipLedgerCheck: options.skipLedgerCheck,
    deployStatePath: (env.WP_DEPLOY_STATE_FILE ?? '').trim() || undefined,
  });
  report.candidate = { ...prepared.candidate, identitySource: 'configured_accounts' };
  report.expectedScriptIdentities = {
    blueprintSha256: prepared.candidate.blueprintSha256,
    unappliedScriptHash: prepared.candidate.unappliedScriptHash,
    appliedScriptHash: prepared.candidate.appliedScriptHash,
    plutusVersion: 'PlutusV3',
    parameterSchema: ['ownerKeyHash', 'seedRef'],
    scriptAddress: prepared.candidate.scriptAddress,
    markerPolicyId: prepared.candidate.markerPolicyId,
    markerAssetName: PREPROD_DEFAULTS.markerAssetName,
    accountId: prepared.candidate.accountId,
  };

  if (!probe) {
    report.incompleteReasons.push(
      'Unsigned transaction bodies require --probe against the approved Preprod endpoint with BLOCKFROST_PROJECT_ID',
    );
    return report;
  }
  const projectId = (env.BLOCKFROST_PROJECT_ID ?? '').trim();
  if (!projectId) {
    throw new ContractError('PROVIDER_UNAVAILABLE', 'Dry-run --probe requires server-side BLOCKFROST_PROJECT_ID');
  }

  const { engine, tx, common } = await loadDeployModules();
  const v1 = await import('@warppact/v1');
  const providerUrl = (env.WP_PROVIDER_URL ?? '').trim() || PREPROD_DEFAULTS.providerUrl;
  const { profile, tip } = await buildPreprodProfile({
    network,
    providerUrl,
    projectId,
    genesisHash,
    fetchImpl: options.fetchImpl,
  });
  const provider = engine.createBlockfrostProvider({ ...profile, projectId, fetch: options.fetchImpl });
  const ownerEnterprise = v1.enterpriseAddress(accounts.ownerKeyHash);

  const reference = await buildReviewedReference({
    provider,
    profile,
    instance: prepared.instance,
    network,
    genesisHash,
    accountsInput,
    ownerKeyHash: accounts.ownerKeyHash,
    referenceHolderAddress,
    referenceChangeAddress: options.referenceChangeAddress ?? ownerEnterprise,
  });
  const dryGetJson = createProviderGetter(
    normalizeProviderEndpoint({ network, providerUrl, projectId, fetchImpl: options.fetchImpl }),
  );
  const creation = await buildReviewedCreate({
    provider,
    profile,
    getTipSlot: async () => BigInt((await dryGetJson('/blocks/latest')).slot),
    scripts: prepared.scripts,
    network,
    genesisHash,
    accountsInput,
    ownerKeyHash: accounts.ownerKeyHash,
    ownerChangeAddress: options.ownerChangeAddress ?? ownerEnterprise,
    clock: options.clock,
  });

  const params = (await provider.context()).environment?.params ?? common.DEFAULT_PROTOCOL_PARAMETERS;
  const marker = `${prepared.candidate.appliedScriptHash}${PREPROD_DEFAULTS.markerAssetName}`;
  const worstDatum = {
    version: '1',
    seq: '9223372036854775807',
    reserve: '9223372036854775807',
    ceiling: '9223372036854775807',
    spent: '9223372036854775807',
    enabled: true,
    delegate: accounts.delegateKeyHash,
    cap: '9223372036854775807',
    merchant: accountsInput.merchantAddress,
    expiryMs: '9223372036854775807',
  };
  const minWorstAccountLovelace = tx.minCoin(
    tx.output({
      address: prepared.candidate.scriptAddress,
      value: { lovelace: 9_223_372_036_854_775_807n, [marker]: 1n },
      datum: { type: 'inline', data: { type: 'CBOR', content: v1.dataToCbor(v1.datumData(worstDatum)) } },
    }),
    { coinsPerUtxoSize: params.coinsPerUtxoSize },
  );
  report.creationBounds = {
    principalLovelace: String(parseQuantity(accountsInput.principal)),
    reserveLovelace: String(parseQuantity(accountsInput.reserve)),
    accountOutputLovelace: (parseQuantity(accountsInput.principal) + parseQuantity(accountsInput.reserve)).toString(),
    minWorstDatumAccountLovelace: minWorstAccountLovelace.toString(),
    feeUpperBoundLovelace: MAX_DEPLOY_FEE_LOVELACE.toString(),
    delegateOperatingPoolMaxLovelace: SPONSOR_FLOAT_MAX_LOVELACE.toString(),
  };
  report.chainObservedAt = { tip, checkpoint: profile.checkpoint };
  report.transactions = {
    publishReference: {
      ...reference.preview,
      referenceTxOutRef: reference.referenceTxOutRef,
      referenceMinLovelace: reference.referenceMinLovelace,
    },
    createAccount: {
      ...creation.preview,
      creationTxId: creation.creationTxId,
      accountId: creation.descriptor?.accountId ?? prepared.candidate.accountId,
    },
  };
  report.reviewedDigests = {
    WP_REVIEWED_REFERENCE_DIGEST: reference.preview.reviewDigest,
    WP_REVIEWED_CREATE_DIGEST: creation.preview.reviewDigest,
  };
  report.status = 'TRANSACTIONS_BUILT';
  report.complete = true;
  return report;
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
        `Preprod dry-run: status=${dryReport.status} preflightBlockers=${dryReport.preflight.blockers.length}` +
          (dryReport.complete
            ? ` referenceDigest=${dryReport.reviewedDigests.WP_REVIEWED_REFERENCE_DIGEST}` +
              ` createDigest=${dryReport.reviewedDigests.WP_REVIEWED_CREATE_DIGEST}`
            : ''),
      );
      for (const reason of dryReport.incompleteReasons) console.error(`[INCOMPLETE] ${reason}`);
    }
    if (!dryReport.complete) {
      process.exitCode = 1;
    }
    return;
  }

  const hasAccountInputs = Boolean((env.WP_OWNER_KEY_HASH ?? '').trim() && (env.WP_SEED_REF ?? '').trim());
  const accounts = hasAccountInputs ? await deployAccountsFromEnv(env) : undefined;
  const report = await resolveDeploymentPreflight({
    repoRoot,
    env,
    accounts,
    expectedGenesisHash: resolvePinnedGenesisHash(PREPROD_DEFAULTS.network, env.WP_PREPROD_GENESIS_HASH),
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
      onProviderEvent: (line) => console.error(line),
      minConfirmations: (env.WP_DEPLOYMENT_CONFIRMATIONS ?? '').trim() || '2',
      approveSubmit: async (stage, detail) => {
        await verifySignerMatchesKeyHash(
          ownerSigner,
          stage === 'publish_reference' ? detail.txId : detail.creationTxId,
          stage === 'publish_reference' ? detail.unsignedTxCborHex : detail.draft.unsignedTxCborHex,
          accounts.ownerKeyHash,
        );
        // runPreprodDeployment already stopped unless detail.preview.reviewDigest equals the reviewed dry run.
        const { bodyCborHex: _omitBody, ...preview } = detail.preview;
        console.error(`=== APPROVAL REQUIRED: ${stage} (matches reviewed dry-run digest ${preview.reviewDigest}) ===`);
        console.error(JSON.stringify({ stage, ...preview }, null, 2));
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

function attachGracefulClose(closeFn) {
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      void Promise.resolve(closeFn()).then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(
      'Usage: node release/frontend.mjs [--check] [--with-owner] | --recover-owner | --deploy-preflight [--json] [--probe] | --deploy-preprod [--dry-run] [--confirm-submit] [--json]\n' +
        'Owner/console startup supports existing WP_OWNER_DESCRIPTOR or fresh WP_OWNER_KEY_HASH (first CIP-30 account); keep delegate signer/gateway separate.',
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
      attachGracefulClose(() => service.close());
      console.log(
        `Owner recovery listening at ${service.origin} (${service.bootstrapMode}, ${service.descriptorsCount} descriptor(s))`,
      );
    } catch (err) {
      const code = err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE';
      console.error(`[${code}] ${redactErrorMessage(err)}`);
      process.exit(code === 'INVALID_INPUT' || code === 'NETWORK_MISMATCH' ? 2 : 1);
    }
    return;
  }

  const checkOnly = process.argv.includes('--check');
  const withOwner = process.argv.includes('--with-owner');
  try {
    const config = resolveFrontendConfig(process.env);
    if (checkOnly) {
      if (withOwner) {
        ensurePinnedAiken();
        resolveOwnerPairing(OWNER_CHILD_ENV_CACHE.get(config) ?? process.env, process.cwd());
      }
      console.log(
        `Frontend preflight configured for ${config.network} (${config.bootstrapMode}, ${config.descriptorCount} descriptor(s)) on 127.0.0.1:${config.ports.webPort} (owner:${config.ports.ownerPort}, gateway:${config.ports.gatewayPort})`,
      );
      return;
    }
    const stack = await startFrontend({ env: process.env, launchOwner: withOwner });
    attachGracefulClose(() => stack.close());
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
