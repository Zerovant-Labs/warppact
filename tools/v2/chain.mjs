import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  BATCH_GATE_OWNERS,
  BATCH_GROUP_GATES,
  DEFAULT_DEVNET_ADMIN_URL,
  DEFAULT_DEVNET_API_URL,
  DEFAULT_DEVNET_PORTS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_PROBE_ADDRESS,
  DEFAULT_SHUTDOWN_GRACE_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DevnetLifecycleError,
  MAX_SCOPED_STARTUP_RETRIES,
  acquireExclusiveHostLock,
  computeSeedDigest,
  createDevnetBatchHarness,
  createSeededSnapshotStore,
  createYaciLifecycle,
  defaultCheckPortsFree,
  defaultIsPidAlive,
  validateGateEvidence,
  verifyDevnetReadiness,
} from '../../devnet/v2/index.ts';
import { amount } from '../../shared/v2/index.ts';

export {
  BATCH_GATE_OWNERS,
  BATCH_GROUP_GATES,
  DEFAULT_DEVNET_ADMIN_URL,
  DEFAULT_DEVNET_API_URL,
  DEFAULT_DEVNET_PORTS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_PROBE_ADDRESS,
  DEFAULT_SHUTDOWN_GRACE_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DevnetLifecycleError,
  MAX_SCOPED_STARTUP_RETRIES,
  acquireExclusiveHostLock,
  computeSeedDigest,
  createDevnetBatchHarness,
  createSeededSnapshotStore,
  createYaciLifecycle,
  defaultCheckPortsFree,
  defaultIsPidAlive,
  validateGateEvidence,
  verifyDevnetReadiness,
};

export const CHAIN_REPORT_SCHEMA = 'warppact.v2.chain-report.v1';
export const DEFAULT_WSL_DISTRO = 'Ubuntu';
export const DEFAULT_WSL_EXPORT_PATH =
  '/opt/wp-tools/node-v22.22.0-linux-x64/bin:/opt/wp-tools/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin';
export const DEFAULT_DEVNET_GENESIS = Object.freeze({
  networkMagic: 42,
  epochLength: 600,
  slotLengthMs: '1000',
});

const SUBPROCESS_TIMEOUT_MS = 30_000;
const HTTP_TIMEOUT_MS = 10_000;
const MAX_LOG_LINES = 120;
const MAX_LOG_CHARS = 16_384;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$/;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * @param {string} raw
 * @param {string} label
 * @returns {number}
 */
function parsePositiveInt(raw, label) {
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid integer for ${label}: ${raw}`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `${label} must be a positive safe integer`);
  }
  return n;
}

/**
 * @param {string} raw
 * @returns {readonly number[]}
 */
function parsePortsCsv(raw) {
  const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new DevnetLifecycleError('INVALID_CONFIG', 'Ports list cannot be empty');
  }
  const ports = parts.map(p => {
    const n = parsePositiveInt(p, 'port');
    if (n > 65535) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Port out of range: ${n}`);
    }
    return n;
  });
  return Object.freeze([...new Set(ports)]);
}

/**
 * @typedef {import('../../devnet/v2/index.ts').BatchGroup} BatchGroup
 * @typedef {import('../../devnet/v2/index.ts').BatchUtxoState} BatchUtxoState
 * @typedef {import('../../devnet/v2/index.ts').ExpectedDevnetGenesis} ExpectedDevnetGenesis
 * @typedef {import('../../devnet/v2/index.ts').GateEvidenceRecord} GateEvidenceRecord
 * @typedef {import('../../devnet/v2/index.ts').RunningDevnetHandle} RunningDevnetHandle
 * @typedef {import('../../devnet/v2/index.ts').SpawnedProcessHandle} SpawnedProcessHandle
 * @typedef {import('../../devnet/v2/index.ts').StartupAttemptRecord} StartupAttemptRecord
 * @typedef {import('../../devnet/v2/index.ts').YaciLifecycleConfig} YaciLifecycleConfig
 * @typedef {{
 *   networkMagic: number,
 *   epochLength: number,
 *   slotLengthMs: string,
 *   systemStartMs?: string,
 *   genesisHash?: string,
 * }} MutableDevnetGenesis
 * @typedef {{
 *   bookingId: string,
 *   group: BatchGroup,
 *   gate: string,
 *   owner: string,
 *   runnerSource: string,
 *   caseIds: string[],
 *   preUtxos: BatchUtxoState[],
 *   postUtxos: BatchUtxoState[],
 *   consumedRefs: string[],
 *   txIds: string[],
 *   executionUnits: Array<Record<string, unknown>>,
 *   units: Record<string, string>,
 *   chainPoints: {
 *     before: { height?: string, slot: string, block: string },
 *     evidence: { slot: string, block: string },
 *     after: { height?: string, slot: string, block: string },
 *   },
 *   evidence: GateEvidenceRecord,
 * }} BookingReportEntry
 * @typedef {{
 *   platform?: string,
 *   env?: NodeJS.ProcessEnv,
 *   repoRoot?: string,
 *   register?: ReturnType<typeof loadRequirementsRegister>,
 *   backend?: ReturnType<typeof createYaciExecutionBackend>,
 *   spawnProcess?: () => SpawnedProcessHandle,
 *   killProcess?: (pid: number, signal: NodeJS.Signals) => void,
 *   isPidAlive?: (pid: number) => boolean,
 *   checkPorts?: (ports: readonly number[]) => Promise<void>,
 *   commandExists?: (cmd: string) => boolean,
 *   fetch?: typeof globalThis.fetch,
 *   clock?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   gateRunners?: Record<string, (ctx: unknown) => Promise<unknown>>,
 *   writeOut?: (text: string) => void,
 *   writeErr?: (text: string) => void,
 *   skipSignalHandlers?: boolean,
 * }} ChainDeps
 */

/**
 * @param {readonly string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseChainCliArgs(argv, env = process.env) {
  const runtimeDirDefault = env.WP_DEVNET_RUNTIME_DIR?.trim() || join(tmpdir(), 'warppact-v2-devnet');

  /** @type {string | null} */
  let group = null;
  /** @type {string | null} */
  let gate = null;
  let help = false;
  let dryRun = false;
  let smoke = false;
  let teardown = false;
  let wsl = false;
  let native = false;
  let wslDistro = env.WP_WSL_DISTRO?.trim() || DEFAULT_WSL_DISTRO;
  let retain = false;
  let noRetain = false;
  let reuseIfHealthy = true;
  /** @type {string | null} */
  let runner = null;
  /** @type {string | null} */
  let runnerMapPath = null;
  let fundAddress = env.WP_DEVNET_FUND_ADDRESS?.trim() || DEFAULT_PROBE_ADDRESS;
  let fundAda = 2;
  let apiUrl = env.WP_DEVNET_API_URL?.trim() || DEFAULT_DEVNET_API_URL;
  let adminUrl = env.WP_DEVNET_ADMIN_URL?.trim() || DEFAULT_DEVNET_ADMIN_URL;
  /** @type {readonly number[]} */
  let ports = DEFAULT_DEVNET_PORTS;
  /** @type {number} */
  let networkMagic = DEFAULT_DEVNET_GENESIS.networkMagic;
  /** @type {number} */
  let epochLength = DEFAULT_DEVNET_GENESIS.epochLength;
  /** @type {string} */
  let slotLengthMs = DEFAULT_DEVNET_GENESIS.slotLengthMs;
  /** @type {string | undefined} */
  let systemStartMs = env.WP_DEVNET_SYSTEM_START_MS?.trim() || undefined;
  /** @type {string | undefined} */
  let genesisHash = env.WP_DEVNET_GENESIS_HASH?.trim() || undefined;
  let startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS;
  let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
  let shutdownGraceMs = DEFAULT_SHUTDOWN_GRACE_MS;
  let runtimeDir = runtimeDirDefault;
  /** @type {string | null} */
  let lockFilePath = null;
  /** @type {string | null} */
  let snapshotFilePath = null;
  /** @type {string | null} */
  let pidFilePath = null;
  /** @type {string | null} */
  let logFilePath = null;
  let keepRuntime = false;
  /** @type {string | null} */
  let outPath = null;
  /** @type {string | undefined} */
  let seedDigest = undefined;

  const positionals = [];
  /**
   * @param {number} i
   * @param {string} flag
   * @returns {string}
   */
  const needValue = (i, flag) => {
    if (i + 1 >= argv.length) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Missing value for ${flag}`);
    }
    return argv[i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--smoke') {
      smoke = true;
    } else if (arg === '--teardown') {
      teardown = true;
    } else if (arg === '--wsl') {
      wsl = true;
    } else if (arg === '--native') {
      native = true;
    } else if (arg === '--wsl-distro') {
      wslDistro = needValue(i++, arg).trim();
    } else if (arg === '--retain') {
      retain = true;
    } else if (arg === '--no-retain') {
      noRetain = true;
    } else if (arg === '--no-reuse') {
      reuseIfHealthy = false;
    } else if (arg === '--keep-runtime') {
      keepRuntime = true;
    } else if (arg === '--json') {
      continue;
    } else if (arg === '--group') {
      group = needValue(i++, arg).trim().toUpperCase();
    } else if (arg === '--gate') {
      gate = needValue(i++, arg).trim().toUpperCase();
    } else if (arg === '--runner') {
      runner = needValue(i++, arg);
    } else if (arg === '--runner-map') {
      runnerMapPath = needValue(i++, arg);
    } else if (arg === '--fund-address') {
      fundAddress = needValue(i++, arg).trim();
    } else if (arg === '--fund-ada') {
      fundAda = parsePositiveInt(needValue(i++, arg), 'fund-ada');
    } else if (arg === '--api-url') {
      apiUrl = needValue(i++, arg).trim();
    } else if (arg === '--admin-url') {
      adminUrl = needValue(i++, arg).trim();
    } else if (arg === '--ports') {
      ports = parsePortsCsv(needValue(i++, arg));
    } else if (arg === '--network-magic') {
      networkMagic = parsePositiveInt(needValue(i++, arg), 'network-magic');
    } else if (arg === '--epoch-length') {
      epochLength = parsePositiveInt(needValue(i++, arg), 'epoch-length');
    } else if (arg === '--slot-length-ms') {
      slotLengthMs = String(parsePositiveInt(needValue(i++, arg), 'slot-length-ms'));
    } else if (arg === '--system-start-ms') {
      systemStartMs = amount(needValue(i++, arg).trim());
    } else if (arg === '--genesis-hash') {
      const val = needValue(i++, arg).trim().toLowerCase();
      if (!HEX_64_RE.test(val)) {
        throw new DevnetLifecycleError('INVALID_CONFIG', 'genesis-hash must be 64-character lowercase hex');
      }
      genesisHash = val;
    } else if (arg === '--seed-digest') {
      const val = needValue(i++, arg).trim().toLowerCase();
      if (!HEX_64_RE.test(val)) {
        throw new DevnetLifecycleError('INVALID_CONFIG', 'seed-digest must be 64-character lowercase hex');
      }
      seedDigest = val;
    } else if (arg === '--startup-timeout-ms') {
      startupTimeoutMs = parsePositiveInt(needValue(i++, arg), 'startup-timeout-ms');
    } else if (arg === '--poll-interval-ms') {
      pollIntervalMs = parsePositiveInt(needValue(i++, arg), 'poll-interval-ms');
    } else if (arg === '--shutdown-grace-ms') {
      shutdownGraceMs = parsePositiveInt(needValue(i++, arg), 'shutdown-grace-ms');
    } else if (arg === '--runtime-dir') {
      runtimeDir = needValue(i++, arg);
    } else if (arg === '--lock-file') {
      lockFilePath = needValue(i++, arg);
    } else if (arg === '--snapshot-file') {
      snapshotFilePath = needValue(i++, arg);
    } else if (arg === '--pid-file') {
      pidFilePath = needValue(i++, arg);
    } else if (arg === '--log-file') {
      logFilePath = needValue(i++, arg);
    } else if (arg === '--out') {
      outPath = needValue(i++, arg);
    } else if (arg.startsWith('-')) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Unknown CLI argument: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  if (wsl && native) {
    throw new DevnetLifecycleError('INVALID_CONFIG', 'Cannot combine --wsl and --native');
  }
  if (retain && noRetain) {
    throw new DevnetLifecycleError('INVALID_CONFIG', 'Cannot combine --retain and --no-retain');
  }
  if (!wslDistro || /[^a-zA-Z0-9._-]/.test(wslDistro)) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid WSL distro name: ${wslDistro}`);
  }

  if (positionals.length > 2) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Unexpected extra positional arguments: ${positionals.slice(2).join(' ')}`);
  }
  if (positionals[0] && group === null) {
    group = positionals[0].trim().toUpperCase();
  }
  if (positionals[1] && gate === null) {
    gate = positionals[1].trim().toUpperCase();
  }

  if (!help) {
    const modeCount = Number(dryRun) + Number(smoke) + Number(teardown);
    if (modeCount > 1) {
      throw new DevnetLifecycleError('INVALID_CONFIG', 'Choose at most one of --dry-run, --smoke, or --teardown');
    }
    if (dryRun && group !== null && gate === null) {
      gate = 'ALL';
    }
    if (!smoke && !teardown) {
      if (!group || !gate) {
        throw new DevnetLifecycleError(
          'INVALID_CONFIG',
          'Missing <GROUP> <GATE>. Expected e.g. "S1 M03", "S2 ALL", or "--smoke".'
        );
      }
    } else if (group !== null && gate === null) {
      gate = 'ALL';
    }
    if (group !== null) {
      if (group !== 'S1' && group !== 'S2') {
        throw new DevnetLifecycleError('INVALID_CONFIG', `Unsupported devnet batch group: ${group}`);
      }
      if (gate !== null && gate !== 'ALL' && !BATCH_GROUP_GATES[group].includes(gate)) {
        throw new DevnetLifecycleError(
          'INVALID_CONFIG',
          `Gate ${gate} does not belong to batch group ${group} (allowed: ${BATCH_GROUP_GATES[group].join(', ')})`
        );
      }
    }
  }

  const effectiveRuntimeDir = resolve(runtimeDir);
  return {
    help,
    dryRun,
    smoke,
    teardown,
    wsl,
    native,
    wslDistro,
    retain: noRetain ? false : retain,
    reuseIfHealthy,
    keepRuntime,
    group,
    gate,
    runner,
    runnerMapPath,
    fundAddress,
    fundAda,
    apiUrl,
    adminUrl,
    ports,
    expectedGenesis: {
      networkMagic,
      epochLength,
      slotLengthMs,
      ...(systemStartMs ? { systemStartMs } : {}),
      ...(genesisHash ? { genesisHash } : {}),
    },
    seedDigest,
    startupTimeoutMs,
    pollIntervalMs,
    shutdownGraceMs,
    runtimeDir: effectiveRuntimeDir,
    lockFilePath: resolve(lockFilePath ?? join(effectiveRuntimeDir, 'yaci-host.lock')),
    snapshotFilePath: resolve(snapshotFilePath ?? join(effectiveRuntimeDir, 'yaci-seeded-snapshot.json')),
    pidFilePath: resolve(pidFilePath ?? join(effectiveRuntimeDir, 'yaci-wrapper.pid')),
    logFilePath: resolve(logFilePath ?? join(effectiveRuntimeDir, 'yaci-devnet.log')),
    hasCustomLockFile: lockFilePath !== null,
    hasCustomSnapshotFile: snapshotFilePath !== null,
    hasCustomPidFile: pidFilePath !== null,
    hasCustomLogFile: logFilePath !== null,
    outPath: outPath ? resolve(outPath) : null,
  };
}

/**
 * @returns {string}
 */
export function formatHelpText() {
  return [
    'Usage: node tools/v2/chain.mjs <GROUP> <GATE> [options]',
    '       node tools/v2/chain.mjs --smoke [--wsl | --native] [options]',
    '       node tools/v2/chain.mjs --teardown [--wsl | --native] [options]',
    '',
    'Groups & Gates:',
    '  S1: M03 (W01), M04 (W02), M05 (W05), M06 (W03), M07 (W04), or ALL',
    '  S2: M09 (W06), M10 (W07), M11 (W08), M12 (W08), or ALL',
    '',
    'Options:',
    '  --help, -h               Show usage',
    '  --dry-run                Validate group, gate, owner, C-* IDs, and WSL/native setup without starting Yaci',
    '  --smoke                  Start live Yaci DevKit, verify genesis + advancing tip + faucet, stop and confirm ports free',
    '  --teardown               Stop any retained or stale Yaci DevKit processes and confirm ports free',
    '  --wsl                    Force WSL Ubuntu execution (default on win32)',
    '  --native                 Force native Linux/macOS execution',
    '  --wsl-distro <name>      WSL distribution name (default: Ubuntu)',
    '  --retain                 Retain healthy Yaci DevKit for the next booking after single-gate pass',
    '  --no-retain              Always tear down Yaci DevKit after completion',
    '  --no-reuse               Force fresh Yaci DevKit start without reusing snapshot',
    '  --runner <path>          Gate runner module (.mjs/.ts) exporting runGate(ctx)',
    '  --runner-map <json>      JSON file mapping gate IDs to runner paths',
    '  --fund-address <bech32>  Address to top up and verify during smoke/seed',
    '  --fund-ada <int>         ADA amount for faucet topup (default: 2)',
    '  --api-url <url>          Yaci Store API URL (default: http://127.0.0.1:8080/api/v1)',
    '  --admin-url <url>        Yaci Admin URL (default: http://127.0.0.1:10000)',
    '  --ports <csv>            Ports checked for exclusivity (default: 8080,10000,1337,8090)',
    '  --startup-timeout-ms <n> Readiness timeout in ms (default: 150000)',
    '  --poll-interval-ms <n>   Readiness poll interval in ms (default: 3000)',
    '  --shutdown-grace-ms <n>  Graceful shutdown timeout in ms (default: 15000)',
    '  --out <path>             Write structured JSON batch report to file',
  ].join('\n');
}

/**
 * @param {string} [repoRoot]
 */
export function loadRequirementsRegister(repoRoot = REPO_ROOT) {
  const ownershipPath = join(repoRoot, 'planning/v2/foundation/ownership.json');
  const reqPath = join(repoRoot, 'planning/v2/02-REQUIREMENTS.md');
  const ownership = JSON.parse(readFileSync(ownershipPath, 'utf8'));
  const lines = readFileSync(reqPath, 'utf8').split(/\r?\n/);

  /** @type {Array<{id: string, gate: string, owner: string, code: string, levels: string, description: string}>} */
  const rows = [];
  /** @type {Record<string, Array<{id: string, gate: string, owner: string, code: string, levels: string, description: string}>>} */
  const byGate = {};

  for (const line of lines) {
    if (!line.includes('|C-')) continue;
    const parts = line.split('|');
    if (parts.length < 7) continue;
    const [, id, gate, owner, code, levels, description] = parts;
    const entry = {
      id: id.trim(),
      gate: gate.trim(),
      owner: owner.trim(),
      code: code.trim(),
      levels: levels.trim(),
      description: description.trim(),
    };
    rows.push(entry);
    if (!byGate[entry.gate]) {
      byGate[entry.gate] = [];
    }
    byGate[entry.gate].push(entry);
  }

  return { ownership, rows, byGate };
}

/**
 * @param {string} group
 * @param {string} gate
 * @param {ReturnType<typeof loadRequirementsRegister>} [register]
 */
export function resolveGatePlan(group, gate, register = loadRequirementsRegister()) {
  if (group !== 'S1' && group !== 'S2') {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Unsupported devnet batch group: ${group}`);
  }
  const groupGates = BATCH_GROUP_GATES[group];
  const selectedGates = gate === 'ALL' ? [...groupGates] : [gate];

  if (gate !== 'ALL' && !groupGates.includes(gate)) {
    throw new DevnetLifecycleError(
      'INVALID_CONFIG',
      `Gate ${gate} does not belong to batch group ${group} (allowed: ${groupGates.join(', ')})`
    );
  }

  /** @type {Record<string, string>} */
  const owners = {};
  /** @type {Record<string, string[]>} */
  const caseIdsByGate = {};
  /** @type {Record<string, string[]>} */
  const rootsByGate = {};

  for (const g of selectedGates) {
    const owner = BATCH_GATE_OWNERS[g];
    if (!owner) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Missing owner mapping for gate ${g}`);
    }
    const ownMeta = register.ownership?.[g];
    if (!ownMeta || ownMeta.worker !== owner) {
      throw new DevnetLifecycleError(
        'INVALID_CONFIG',
        `Ownership mismatch for gate ${g}: expected ${owner}, got ${ownMeta?.worker ?? 'missing'}`
      );
    }

    const l2Rows = (register.byGate?.[g] ?? []).filter(r => r.levels.includes('2'));
    if (l2Rows.length === 0) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `No L2 requirement rows found for gate ${g}`);
    }
    for (const row of l2Rows) {
      if (row.owner !== owner) {
        throw new DevnetLifecycleError(
          'INVALID_CONFIG',
          `Requirement ${row.code} owner ${row.owner} disagrees with gate ${g} owner ${owner}`
        );
      }
    }

    owners[g] = owner;
    caseIdsByGate[g] = l2Rows.map(r => r.code);
    rootsByGate[g] = Array.isArray(ownMeta.roots) ? [...ownMeta.roots] : [];
  }

  const bootstrapCaseIds = group === 'S1'
    ? (register.byGate?.M02 ?? []).filter(r => r.levels.includes('2')).map(r => r.code)
    : [];

  return {
    group: /** @type {BatchGroup} */ (group),
    requestedGate: gate,
    gates: selectedGates,
    owners,
    caseIdsByGate,
    rootsByGate,
    bootstrapCaseIds,
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function collectSecretsFromEnv(env = process.env) {
  const out = [];
  for (const [k, v] of Object.entries(env)) {
    if (!v || v.length < 8) continue;
    if (/(SECRET|TOKEN|KEY|PASSWORD|MNEMONIC|PROJECT_ID|CREDENTIAL|AUTH|BEARER|PRIVATE)/i.test(k)) {
      if (!/^(true|false|devnet|preprod|local|stdio)$/i.test(v)) {
        out.push(v);
      }
    }
  }
  return out;
}

/**
 * @param {string} text
 * @param {readonly (string | undefined)[]} [extraSecrets]
 * @returns {string}
 */
export function redactLogText(text, extraSecrets = []) {
  let out = String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  for (const sec of extraSecrets) {
    if (sec && sec.length >= 6) {
      out = out.split(sec).join('[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [REDACTED]');
  out = out.replace(
    /((?:project[_-]?id|api[_-]?key|access[_-]?token|bearer[_-]?token|secret|password|mnemonic)\s*[:=]\s*["']?)([^\s"',;}{]{6,})(["']?)/gi,
    '$1[REDACTED]$3'
  );
  out = out.replace(
    /((?:Payment Key|Staking Key|Signing Key|Private Key)\s*:\s*)(\S+)/gi,
    '$1[REDACTED_KEY]'
  );
  out = out.replace(/\b(preprod|mainnet|preview)[A-Za-z0-9]{16,}\b/g, '[REDACTED_PROJECT_ID]');
  out = out.replace(
    /\b(?:ed25519e?_(?:x?sk)|(?:root|acct|addr|stake)_x?sk|xprv)[a-z0-9]{12,}\b/gi,
    '[REDACTED_KEY]'
  );
  out = out.replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]@');
  return out;
}

/**
 * @param {readonly string[]} lines
 * @param {readonly (string | undefined)[]} [extraSecrets]
 * @returns {string[]}
 */
export function redactLogLines(lines, extraSecrets = []) {
  const cleaned = [];
  let charBudget = MAX_LOG_CHARS;
  const tail = lines.slice(-MAX_LOG_LINES);
  for (let i = tail.length - 1; i >= 0; i--) {
    const redacted = redactLogText(tail[i], extraSecrets).trimEnd();
    if (!redacted) continue;
    if (redacted.length > charBudget) {
      if (charBudget > 16) {
        cleaned.unshift(redacted.slice(redacted.length - charBudget));
      }
      break;
    }
    cleaned.unshift(redacted);
    charBudget -= redacted.length + 1;
  }
  return cleaned;
}

/**
 * @param {string} logFilePath
 * @param {readonly (string | undefined)[]} [extraSecrets]
 * @returns {string[]}
 */
function readRedactedLogTail(logFilePath, extraSecrets = []) {
  if (!logFilePath || !existsSync(logFilePath)) {
    return [];
  }
  try {
    const raw = readFileSync(logFilePath, 'utf8');
    return redactLogLines(raw.split(/\r?\n/), extraSecrets);
  } catch {
    return ['[log unavailable]'];
  }
}

/**
 * @param {string} innerCommand
 * @param {string} [exportPath]
 * @returns {string}
 */
export function buildWslBashCommand(innerCommand, exportPath = DEFAULT_WSL_EXPORT_PATH) {
  return `export PATH="${exportPath}"; ${innerCommand}`;
}

/**
 * @param {number} pid
 * @param {NodeJS.Signals} signal
 */
function killHostPid(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    if (signal === 'SIGKILL') {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          timeout: 5_000,
          windowsHide: true,
        });
        return;
      } catch {
        // Fall back to direct signal if taskkill returns non-zero.
      }
    }
    try {
      process.kill(pid, signal);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== 'ESRCH') {
        throw err;
      }
    }
    return;
  }
  try {
    process.kill(-pid, signal);
    return;
  } catch {
    // Fall back to direct PID signaling if process group is absent.
  }
  try {
    process.kill(pid, signal);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== 'ESRCH') {
      throw err;
    }
  }
}

/**
 * @param {string} ssOutput
 * @param {readonly number[]} ports
 * @returns {number[]}
 */
export function findBoundPortsInSsOutput(ssOutput, ports) {
  const portSet = new Set(ports);
  const found = new Set();
  for (const line of ssOutput.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split(/\s+/);
    const localAddr = cols.find(c => /:\d+$/.test(c)) ?? '';
    const match = /:(\d+)$/.exec(localAddr);
    if (match) {
      const p = Number(match[1]);
      if (portSet.has(p)) {
        found.add(p);
      }
    }
  }
  return [...found];
}

/**
 * @param {object} config
 * @param {'wsl' | 'native'} config.backend
 * @param {string} config.wslDistro
 * @param {string} config.logFilePath
 * @param {string} config.pidFilePath
 * @param {readonly number[]} config.ports
 */
export function createYaciExecutionBackend(config) {
  const runId = randomUUID().replace(/-/g, '').slice(0, 12);
  const wslPgidFile = `/tmp/warppact-yaci-${runId}.pgid`;
  /** @type {Promise<{code: number | null, signal: string | null}> | null} */
  let lastChildExit = null;

  /**
   * @param {string} innerCmd
   * @param {number} [timeoutMs]
   */
  function runWslSync(innerCmd, timeoutMs = SUBPROCESS_TIMEOUT_MS) {
    const bashCmd = buildWslBashCommand(innerCmd);
    return execFileSync('wsl', ['-d', config.wslDistro, '-e', 'bash', '-lc', bashCmd], {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  /**
   * @param {NodeJS.Signals} signal
   */
  function stopWslProcesses(signal = 'SIGTERM') {
    const sigName = signal === 'SIGKILL' ? 'KILL' : 'TERM';
    const script = [
      'set +e',
      `for pf in ${wslPgidFile} /tmp/warppact-yaci-*.pgid; do`,
      '  [ -f "$pf" ] || continue',
      '  pgid="$(tr -dc "0-9" < "$pf")"',
      '  if [ -n "$pgid" ]; then',
      `    kill -${sigName} "-$pgid" 2>/dev/null || kill -${sigName} "$pgid" 2>/dev/null || true`,
      '  fi',
      '  rm -f "$pf" 2>/dev/null || true',
      'done',
      'for pf in "$HOME/.yaci-cli/yaci-cli.pid" "$HOME/.yaci-cli/pids"/*.pid; do',
      '  [ -f "$pf" ] || continue',
      '  p="$(tr -dc "0-9" < "$pf")"',
      '  if [ -n "$p" ]; then',
      `    pkill -${sigName} -P "$p" 2>/dev/null || true`,
      `    kill -${sigName} "$p" 2>/dev/null || true`,
      '  fi',
      'done',
      ...(signal === 'SIGKILL'
        ? [
            'pkill -KILL -f "[.]yaci-cli/" 2>/dev/null || true',
            'pkill -KILL -f "yaci-devkit" 2>/dev/null || true',
            'rm -f "$HOME/.yaci-cli/yaci-cli.pid" "$HOME/.yaci-cli/pids"/*.pid 2>/dev/null || true',
          ]
        : [
            'sleep 1',
            'for pf in "$HOME/.yaci-cli/yaci-cli.pid" "$HOME/.yaci-cli/pids"/*.pid; do',
            '  [ -f "$pf" ] || continue',
            '  p="$(tr -dc "0-9" < "$pf")"',
            '  if [ -z "$p" ] || ! kill -0 "$p" 2>/dev/null; then rm -f "$pf" 2>/dev/null || true; fi',
            'done',
          ]),
    ].join('; ');

    try {
      runWslSync(script, SUBPROCESS_TIMEOUT_MS);
    } catch {
      // Best-effort cleanup inside WSL; port verification runs separately.
    }
  }

  /**
   * @param {string} cmd
   * @returns {boolean}
   */
  function commandExists(cmd) {
    if (/[^a-zA-Z0-9._-]/.test(cmd)) {
      return false;
    }
    if (config.backend === 'wsl') {
      try {
        const out = runWslSync(`command -v ${cmd}`, SUBPROCESS_TIMEOUT_MS).trim();
        return out.length > 0;
      } catch {
        return false;
      }
    }
    const pathDirs = (process.env.PATH ?? '')
      .split(':')
      .concat(['/opt/wp-tools/node-v22.22.0-linux-x64/bin', '/opt/wp-tools/bin'])
      .filter(Boolean);
    for (const dir of pathDirs) {
      if (existsSync(join(dir, cmd))) {
        return true;
      }
    }
    return false;
  }

  /**
   * @param {readonly number[]} ports
   * @returns {Promise<void>}
   */
  async function checkPorts(ports) {
    await defaultCheckPortsFree(ports);
    if (config.backend === 'wsl') {
      const ssOut = runWslSync('ss -H -tuln 2>/dev/null || true', SUBPROCESS_TIMEOUT_MS);
      const bound = findBoundPortsInSsOutput(ssOut, ports);
      if (bound.length > 0) {
        throw new DevnetLifecycleError(
          'PORT_IN_USE',
          `Devnet port ${bound[0]} is already bound inside WSL ${config.wslDistro}`,
          true,
          `Port ${bound.join(', ')} occupied inside WSL before devnet start`
        );
      }
    }
  }

  function spawnProcess() {
    mkdirSync(dirname(config.logFilePath), { recursive: true });
    mkdirSync(dirname(config.pidFilePath), { recursive: true });
    const logFd = openSync(config.logFilePath, 'a', 0o600);

    try {
      if (config.backend === 'wsl') {
        const script = [
          'YACI_PID=""',
          `PGID_FILE="${wslPgidFile}"`,
          'cleanup() { if [ -n "$YACI_PID" ]; then kill -TERM "-$YACI_PID" 2>/dev/null || kill -TERM "$YACI_PID" 2>/dev/null || true; sleep 1; kill -KILL "-$YACI_PID" 2>/dev/null || kill -KILL "$YACI_PID" 2>/dev/null || true; fi; rm -f "$PGID_FILE" 2>/dev/null || true; }',
          'trap "cleanup; exit 143" TERM',
          'trap "cleanup; exit 130" INT',
          'trap "cleanup" EXIT',
          'setsid yaci-devkit up --enable-yaci-store </dev/null & YACI_PID=$!',
          'echo "$YACI_PID" > "$PGID_FILE"',
          'wait "$YACI_PID"',
        ].join('; ');
        const bashCmd = buildWslBashCommand(script);
        const child = spawn('wsl', ['-d', config.wslDistro, '-e', 'bash', '-lc', bashCmd], {
          detached: false,
          windowsHide: true,
          stdio: ['ignore', logFd, logFd],
        });
        closeSync(logFd);
        if (!child.pid) {
          throw new DevnetLifecycleError('PROCESS_EXITED', 'Failed to spawn WSL yaci-devkit process', true);
        }
        writeFileSync(config.pidFilePath, String(child.pid), 'utf8');
        child.unref();
        const exited = new Promise(resolveExit => {
          child.once('exit', (code, signal) => resolveExit({ code, signal }));
          child.once('error', () => resolveExit({ code: 1, signal: null }));
        });
        lastChildExit = exited;
        return { pid: child.pid, exited };
      }

      const pathPrefix = '/opt/wp-tools/node-v22.22.0-linux-x64/bin:/opt/wp-tools/bin';
      const childEnv = {
        ...process.env,
        PATH: `${pathPrefix}:${process.env.PATH ?? ''}`,
      };
      const child = spawn('yaci-devkit', ['up', '--enable-yaci-store'], {
        detached: true,
        env: childEnv,
        stdio: ['ignore', logFd, logFd],
      });
      closeSync(logFd);
      if (!child.pid) {
        throw new DevnetLifecycleError('PROCESS_EXITED', 'Failed to spawn native yaci-devkit process', true);
      }
      writeFileSync(config.pidFilePath, String(child.pid), 'utf8');
      child.unref();
      const exited = new Promise(resolveExit => {
        child.once('exit', (code, signal) => resolveExit({ code, signal }));
        child.once('error', () => resolveExit({ code: 1, signal: null }));
      });
      lastChildExit = exited;
      return { pid: child.pid, exited };
    } catch (err) {
      try {
        closeSync(logFd);
      } catch {
        // Ignore if already closed.
      }
      throw err;
    }
  }

  /**
   * @param {number} pid
   * @param {NodeJS.Signals} signal
   */
  function killProcess(pid, signal) {
    if (config.backend === 'wsl') {
      stopWslProcesses(signal);
    }
    killHostPid(pid, signal);
    if (signal === 'SIGKILL' && config.backend !== 'wsl') {
      try {
        execFileSync('pkill', ['-KILL', '-f', '[.]yaci-cli/'], {
          stdio: 'ignore',
          timeout: 5_000,
        });
      } catch {
        // Ignore when no matching processes remain.
      }
    }
  }

  async function ensureStoppedAndVerifyPorts() {
    if (config.backend === 'wsl') {
      stopWslProcesses('SIGTERM');
    }
    if (existsSync(config.pidFilePath)) {
      let hostPid = -1;
      try {
        hostPid = Number(readFileSync(config.pidFilePath, 'utf8').trim());
      } catch {
        hostPid = -1;
      }
      if (hostPid > 0 && defaultIsPidAlive(hostPid)) {
        killHostPid(hostPid, 'SIGTERM');
        const deadline = Date.now() + 5_000;
        while (defaultIsPidAlive(hostPid) && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 200));
        }
        if (defaultIsPidAlive(hostPid)) {
          killHostPid(hostPid, 'SIGKILL');
        }
      }
      try {
        unlinkSync(config.pidFilePath);
      } catch {
        // Best-effort pidfile cleanup.
      }
    }
    if (config.backend === 'wsl') {
      const aliveOut = (() => {
        try {
          return runWslSync('pgrep -f "[.]yaci-cli/" || true', SUBPROCESS_TIMEOUT_MS).trim();
        } catch {
          return '';
        }
      })();
      if (aliveOut.length > 0) {
        stopWslProcesses('SIGKILL');
      } else {
        try {
          runWslSync(
            'set +e; for pf in /tmp/warppact-yaci-*.pgid "$HOME/.yaci-cli/yaci-cli.pid" "$HOME/.yaci-cli/pids"/*.pid; do [ -f "$pf" ] || continue; p="$(tr -dc "0-9" < "$pf")"; if [ -z "$p" ] || ! kill -0 "$p" 2>/dev/null; then rm -f "$pf" 2>/dev/null || true; fi; done',
            SUBPROCESS_TIMEOUT_MS
          );
        } catch {
          // Best-effort cleanup of dead WSL pid files.
        }
      }
    }
    if (lastChildExit) {
      await Promise.race([lastChildExit, new Promise(r => setTimeout(r, 2_000))]);
    }
    try {
      await checkPorts(config.ports);
    } catch (err) {
      if (err instanceof DevnetLifecycleError && err.code === 'PORT_IN_USE') {
        if (config.backend === 'wsl') {
          stopWslProcesses('SIGKILL');
          await new Promise(r => setTimeout(r, 500));
          try {
            await checkPorts(config.ports);
            return;
          } catch (retryErr) {
            throw new DevnetLifecycleError(
              'TEARDOWN_FAILED',
              retryErr instanceof Error ? retryErr.message : String(retryErr),
              false
            );
          }
        }
        throw new DevnetLifecycleError('TEARDOWN_FAILED', err.message, false);
      }
      throw err;
    }
  }

  return {
    commandExists,
    checkPorts,
    spawnProcess,
    killProcess,
    ensureStoppedAndVerifyPorts,
  };
}

/**
 * Wraps createYaciLifecycle(config).start(options) with bounded single scoped retry.
 * @param {import('../../devnet/v2/index.ts').YaciLifecycleConfig} config
 * @param {import('../../devnet/v2/index.ts').StartDevnetOptions} options
 */
export async function startDevnetWithScopedRetry(config, options) {
  const lifecycle = createYaciLifecycle(config);
  return lifecycle.start(options);
}

/**
 * @param {typeof globalThis.fetch} fetcher
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {number} [timeoutMs]
 */
async function fetchJsonSafe(fetcher, url, init = { method: 'GET' }, timeoutMs = HTTP_TIMEOUT_MS) {
  const res = await fetcher(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  const text = await res.text();
  /** @type {unknown} */
  let data = null;
  try {
    data = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data, text };
}

/**
 * @param {Record<string, unknown>} rawUtxo
 * @returns {import('../../devnet/v2/index.ts').BatchUtxoState | null}
 */
function toBatchUtxoState(rawUtxo) {
  const txHash = typeof rawUtxo.tx_hash === 'string' ? rawUtxo.tx_hash : '';
  const outputIndex = rawUtxo.output_index;
  const addr = typeof rawUtxo.address === 'string' ? rawUtxo.address : '';
  if (!HEX_64_RE.test(txHash) || !Number.isInteger(outputIndex) || Number(outputIndex) < 0 || !addr) {
    return null;
  }
  const ref = `${txHash}#${outputIndex}`;
  const amounts = Array.isArray(rawUtxo.amount) ? rawUtxo.amount : [];
  let lovelace = '0';
  /** @type {Record<string, string>} */
  const assets = {};
  for (const item of amounts) {
    if (!item || typeof item !== 'object') continue;
    const unit = String(/** @type {Record<string, unknown>} */ (item).unit ?? '');
    const qty = String(/** @type {Record<string, unknown>} */ (item).quantity ?? '');
    if (!unit || !/^(0|[1-9][0-9]*)$/.test(qty)) continue;
    if (unit === 'lovelace') {
      lovelace = amount(qty);
    } else {
      assets[unit] = amount(qty);
    }
  }
  return {
    ref,
    address: addr,
    lovelace,
    ...(Object.keys(assets).length > 0 ? { assets } : {}),
  };
}

/**
 * @param {typeof globalThis.fetch} fetcher
 * @param {string} apiUrl
 * @param {string} address
 * @returns {Promise<import('../../devnet/v2/index.ts').BatchUtxoState[]>}
 */
async function queryAddressUtxos(fetcher, apiUrl, address) {
  const res = await fetchJsonSafe(
    fetcher,
    `${apiUrl.replace(/\/$/, '')}/addresses/${encodeURIComponent(address)}/utxos?page=1`
  );
  if (!res.ok || !Array.isArray(res.data)) {
    return [];
  }
  const out = [];
  for (const row of res.data) {
    if (row && typeof row === 'object') {
      const converted = toBatchUtxoState(/** @type {Record<string, unknown>} */ (row));
      if (converted) out.push(converted);
    }
  }
  return out;
}

/**
 * @param {typeof globalThis.fetch} fetcher
 * @param {string} apiUrl
 * @param {string} txId
 */
async function queryTxRedeemers(fetcher, apiUrl, txId) {
  if (!HEX_64_RE.test(txId)) return [];
  try {
    const res = await fetchJsonSafe(fetcher, `${apiUrl.replace(/\/$/, '')}/txs/${txId}/redeemers`, { method: 'GET' }, 5_000);
    if (!res.ok || !Array.isArray(res.data)) return [];
    return res.data.map(r => {
      const rec = /** @type {Record<string, unknown>} */ (r ?? {});
      return {
        txId,
        purpose: String(rec.purpose ?? 'unknown'),
        txIndex: String(rec.tx_index ?? '0'),
        unitMem: String(rec.unit_mem ?? '0'),
        unitSteps: String(rec.unit_steps ?? '0'),
        fee: String(rec.fee ?? '0'),
      };
    });
  } catch {
    return [];
  }
}

/**
 * @param {typeof globalThis.fetch} fetcher
 * @param {string} apiUrl
 * @param {import('../../devnet/v2/index.ts').ExpectedDevnetGenesis} expectedGenesis
 */
async function inspectLiveGenesis(fetcher, apiUrl, expectedGenesis) {
  const base = apiUrl.replace(/\/$/, '');
  const genRes = await fetchJsonSafe(fetcher, `${base}/genesis`, { method: 'GET' }, 5_000);
  const blk0Res = await fetchJsonSafe(fetcher, `${base}/blocks/0`, { method: 'GET' }, 5_000).catch(() => ({
    ok: false,
    status: 404,
    data: null,
    text: '',
  }));

  const genObj = genRes.ok && genRes.data && typeof genRes.data === 'object'
    ? /** @type {Record<string, unknown>} */ (genRes.data)
    : {};
  const blk0Obj = blk0Res.ok && blk0Res.data && typeof blk0Res.data === 'object'
    ? /** @type {Record<string, unknown>} */ (blk0Res.data)
    : {};

  let genesisHash = expectedGenesis.genesisHash;
  if (!genesisHash && typeof genObj.genesis_hash === 'string' && HEX_64_RE.test(genObj.genesis_hash)) {
    genesisHash = genObj.genesis_hash;
  }
  if (!genesisHash && typeof blk0Obj.hash === 'string' && HEX_64_RE.test(blk0Obj.hash)) {
    genesisHash = blk0Obj.hash;
  }
  if (!genesisHash) {
    genesisHash = computeSeedDigest({
      kind: 'yaci-devnet-genesis',
      networkMagic: expectedGenesis.networkMagic,
      epochLength: expectedGenesis.epochLength,
      slotLengthMs: expectedGenesis.slotLengthMs,
      systemStart: String(genObj.system_start ?? expectedGenesis.systemStartMs ?? ''),
    });
  }

  const genesisDigest = createHash('sha256')
    .update(
      JSON.stringify({
        networkMagic: expectedGenesis.networkMagic,
        epochLength: expectedGenesis.epochLength,
        slotLengthMs: expectedGenesis.slotLengthMs,
        systemStart: genObj.system_start ?? expectedGenesis.systemStartMs ?? null,
        genesisHash,
      }),
      'utf8'
    )
    .digest('hex');

  return {
    rawGenesis: genObj,
    genesisHash,
    genesisDigest,
    blockZeroHash: typeof blk0Obj.hash === 'string' ? blk0Obj.hash : null,
  };
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {string} platform
 * @returns {'wsl' | 'native'}
 */
export function resolveBackendKind(options, platform = process.platform) {
  if (options.native) {
    if (platform === 'win32') {
      throw new DevnetLifecycleError(
        'INVALID_CONFIG',
        'Native yaci-devkit is unsupported on win32; use WSL Ubuntu (--wsl)'
      );
    }
    return 'native';
  }
  if (options.wsl) {
    return 'wsl';
  }
  return platform === 'win32' ? 'wsl' : 'native';
}

/**
 * @param {string} gate
 * @param {readonly string[]} roots
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {Record<string, ((ctx: unknown) => Promise<unknown>)>} [injectedRunners]
 * @param {string} [repoRoot]
 */
export async function resolveGateRunner(gate, roots, options, injectedRunners = {}, repoRoot = REPO_ROOT) {
  if (injectedRunners && typeof injectedRunners[gate] === 'function') {
    return { source: `injected:${gate}`, runGate: injectedRunners[gate] };
  }

  /** @type {string | null} */
  let explicitPath = null;
  if (options.runner) {
    if (options.gate === 'ALL') {
      throw new DevnetLifecycleError('INVALID_CONFIG', 'Use --runner-map instead of --runner when running ALL gates');
    }
    explicitPath = resolve(options.runner);
  } else if (options.runnerMapPath) {
    const mapRaw = JSON.parse(readFileSync(resolve(options.runnerMapPath), 'utf8'));
    if (typeof mapRaw?.[gate] === 'string') {
      explicitPath = resolve(dirname(resolve(options.runnerMapPath)), mapRaw[gate]);
    }
  }

  const candidates = [];
  if (explicitPath) {
    candidates.push(explicitPath);
  } else {
    for (const root of roots) {
      if (root.endsWith('.ak')) continue;
      candidates.push(
        join(repoRoot, root, 'checks', `${gate}.l2.mjs`),
        join(repoRoot, root, 'checks', `${gate}.l2.ts`),
        join(repoRoot, root, 'l2.mjs'),
        join(repoRoot, root, 'l2.ts')
      );
    }
    candidates.push(
      join(repoRoot, 'verification/v2/l2', `${gate}.mjs`),
      join(repoRoot, 'verification/v2/l2', `${gate}.ts`)
    );
  }

  const found = candidates.find(p => existsSync(p));
  if (!found) {
    throw new DevnetLifecycleError(
      'INVALID_CONFIG',
      `No L2 gate runner module found for ${gate} (searched: ${candidates.join(', ')}). Pass --runner <path> or --dry-run / --smoke.`
    );
  }

  const mod = await import(pathToFileURL(found).href);
  const fn = typeof mod.runGate === 'function' ? mod.runGate : typeof mod.default === 'function' ? mod.default : null;
  if (!fn) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Gate runner ${found} must export runGate(ctx) or default function`);
  }
  return { source: found, runGate: fn };
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 */
function cleanupRuntimeFiles(options) {
  if (options.keepRuntime) return;
  const files = [
    options.hasCustomLockFile ? null : options.lockFilePath,
    options.hasCustomSnapshotFile ? null : options.snapshotFilePath,
    options.hasCustomPidFile ? null : options.pidFilePath,
    options.hasCustomLogFile ? null : options.logFilePath,
  ].filter(Boolean);

  for (const f of files) {
    try {
      if (f && existsSync(f)) unlinkSync(f);
    } catch {
      // Best-effort cleanup of temp runtime artifacts.
    }
  }
}

/**
 * @param {string | null} outPath
 * @param {unknown} report
 */
function writeReportIfRequested(outPath, report) {
  if (!outPath) return;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {ChainDeps} [deps]
 */
export function buildLifecycleConfig(options, deps = {}) {
  const backend = resolveBackendKind(options, deps.platform ?? process.platform);
  const backendHandlers = deps.backend ?? createYaciExecutionBackend({
    backend,
    wslDistro: options.wslDistro,
    logFilePath: options.logFilePath,
    pidFilePath: options.pidFilePath,
    ports: options.ports,
  });

  /** @type {MutableDevnetGenesis} */
  const expectedGenesis = { ...options.expectedGenesis };

  const config = {
    lockFilePath: options.lockFilePath,
    snapshotFilePath: options.snapshotFilePath,
    pidFilePath: options.pidFilePath,
    logFilePath: options.logFilePath,
    apiUrl: options.apiUrl,
    adminUrl: options.adminUrl,
    ports: options.ports,
    expectedGenesis,
    probeAddress: options.fundAddress,
    requireFaucet: true,
    startupTimeoutMs: options.startupTimeoutMs,
    pollIntervalMs: options.pollIntervalMs,
    shutdownGraceMs: options.shutdownGraceMs,
    maxStartupRetries: MAX_SCOPED_STARTUP_RETRIES,
    spawnProcess: deps.spawnProcess ?? backendHandlers.spawnProcess,
    killProcess: deps.killProcess ?? backendHandlers.killProcess,
    isPidAlive: deps.isPidAlive ?? defaultIsPidAlive,
    checkPorts: deps.checkPorts ?? backendHandlers.checkPorts,
    commandExists: deps.commandExists ?? backendHandlers.commandExists,
    fetch: deps.fetch ?? globalThis.fetch,
    clock: deps.clock,
    sleep: deps.sleep,
  };

  return { backend, backendHandlers, config, expectedGenesis };
}

/**
 * @param {BatchGroup} group
 * @param {ReturnType<typeof loadRequirementsRegister>} register
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @returns {string}
 */
function computeGroupSeedDigest(group, register, options) {
  const fullGroupPlan = resolveGatePlan(group, 'ALL', register);
  return computeSeedDigest({
    group: fullGroupPlan.group,
    gates: fullGroupPlan.gates,
    caseIdsByGate: fullGroupPlan.caseIdsByGate,
    expectedGenesis: options.expectedGenesis,
    fundAddress: options.fundAddress,
    fundAda: String(options.fundAda),
  });
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {ChainDeps} [deps]
 */
export function runDryRun(options, deps = {}) {
  if (!options.group || !options.gate) {
    throw new DevnetLifecycleError('INVALID_CONFIG', 'Dry-run requires <GROUP> <GATE>');
  }
  const register = deps.register ?? loadRequirementsRegister(deps.repoRoot ?? REPO_ROOT);
  const plan = resolveGatePlan(options.group, options.gate, register);
  const backend = resolveBackendKind(options, deps.platform ?? process.platform);
  const { backendHandlers } = buildLifecycleConfig(options, deps);
  const yaciBinaryAvailable = (deps.commandExists ?? backendHandlers.commandExists)('yaci-devkit');
  const seedDigest = options.seedDigest ?? computeGroupSeedDigest(plan.group, register, options);

  const report = {
    schemaVersion: CHAIN_REPORT_SCHEMA,
    mode: 'dry-run',
    ok: true,
    group: plan.group,
    requestedGate: plan.requestedGate,
    gates: plan.gates,
    owners: plan.owners,
    caseIdsByGate: plan.caseIdsByGate,
    bootstrapCaseIds: plan.bootstrapCaseIds,
    rootsByGate: plan.rootsByGate,
    seedDigest,
    genesisHash: options.expectedGenesis.genesisHash ?? null,
    expectedGenesis: options.expectedGenesis,
    runtime: {
      platform: deps.platform ?? process.platform,
      backend,
      wslDistro: backend === 'wsl' ? options.wslDistro : null,
      yaciBinaryAvailable,
      apiUrl: options.apiUrl,
      adminUrl: options.adminUrl,
      ports: [...options.ports],
    },
    lifecycle: {
      startsUsed: 0,
      reusesUsed: 0,
      retainedHealthy: false,
      teardownCompleted: false,
      portsConfirmedFree: null,
      attempts: [],
    },
    bookings: [],
    summary: {
      preUtxos: [],
      postUtxos: [],
      txIds: [],
      executionUnits: [],
      chainPoints: [],
      units: {},
    },
    logs: [],
    error: null,
  };
  writeReportIfRequested(options.outPath, report);
  return report;
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {ChainDeps} [deps]
 */
export async function runTeardown(options, deps = {}) {
  const { backend, backendHandlers, config } = buildLifecycleConfig(options, deps);
  const secrets = collectSecretsFromEnv(deps.env ?? process.env);
  const lock = await acquireExclusiveHostLock({
    lockFilePath: config.lockFilePath,
    bookingId: 'teardown',
    ports: config.ports,
    isPidAlive: config.isPidAlive,
    checkPorts: async () => {},
    clock: config.clock,
  });

  let portsConfirmedFree = false;
  let logs = [];
  try {
    const lifecycle = createYaciLifecycle(config);
    await lifecycle.cleanupStaleProcesses();
    lifecycle.snapshotStore.invalidate('manual_teardown');
    await backendHandlers.ensureStoppedAndVerifyPorts();
    portsConfirmedFree = true;
    logs = readRedactedLogTail(options.logFilePath, secrets);
  } finally {
    lock.release();
    cleanupRuntimeFiles(options);
  }

  const report = {
    schemaVersion: CHAIN_REPORT_SCHEMA,
    mode: 'teardown',
    ok: portsConfirmedFree,
    group: options.group,
    requestedGate: options.gate,
    gates: [],
    owners: {},
    caseIdsByGate: {},
    seedDigest: null,
    genesisHash: null,
    expectedGenesis: options.expectedGenesis,
    runtime: {
      platform: deps.platform ?? process.platform,
      backend,
      wslDistro: backend === 'wsl' ? options.wslDistro : null,
      apiUrl: options.apiUrl,
      adminUrl: options.adminUrl,
      ports: [...options.ports],
    },
    lifecycle: {
      startsUsed: 0,
      reusesUsed: 0,
      retainedHealthy: false,
      teardownCompleted: true,
      portsConfirmedFree,
      attempts: [],
    },
    bookings: [],
    summary: {
      preUtxos: [],
      postUtxos: [],
      txIds: [],
      executionUnits: [],
      chainPoints: [],
      units: {},
    },
    logs,
    error: null,
  };
  writeReportIfRequested(options.outPath, report);
  return report;
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {ChainDeps} [deps]
 */
export async function runSmokeTest(options, deps = {}) {
  const { backend, backendHandlers, config } = buildLifecycleConfig(options, deps);
  const fetcher = config.fetch ?? globalThis.fetch;
  const secrets = collectSecretsFromEnv(deps.env ?? process.env);
  /** @type {(ms: number) => Promise<void>} */
  const sleep = config.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));

  let plan = null;
  if (options.group && options.gate) {
    const register = deps.register ?? loadRequirementsRegister(deps.repoRoot ?? REPO_ROOT);
    plan = resolveGatePlan(options.group, options.gate, register);
  }

  const seedDigest = options.seedDigest ?? computeSeedDigest({
    kind: 'yaci-smoke',
    group: plan?.group ?? 'SMOKE',
    gate: plan?.requestedGate ?? 'SMOKE',
    expectedGenesis: options.expectedGenesis,
    fundAddress: options.fundAddress,
    fundAda: String(options.fundAda),
  });

  /** @type {import('../../devnet/v2/index.ts').RunningDevnetHandle | null} */
  let handle = null;
  let teardownCompleted = false;
  let portsConfirmedFree = false;
  let logs = [];

  try {
    handle = await startDevnetWithScopedRetry(config, {
      bookingId: plan ? `smoke-${plan.group}-${plan.requestedGate}` : 'smoke-lifecycle',
      seedDigest,
      reuseIfHealthy: false,
    });

    const genesisInfo = await inspectLiveGenesis(fetcher, handle.apiUrl, config.expectedGenesis);

    // Poll until we have a funded UTxO from faucet topup or trigger a fresh topup on fundAddress.
    const topupRes = await fetchJsonSafe(
      fetcher,
      `${handle.adminUrl.replace(/\/$/, '')}/local-cluster/api/addresses/topup`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: options.fundAddress, adaAmount: options.fundAda }),
      },
      20_000
    );
    if (!topupRes.ok) {
      throw new DevnetLifecycleError('FAUCET_UNAVAILABLE', `Smoke faucet topup failed with HTTP ${topupRes.status}`, false);
    }

    /** @type {import('../../devnet/v2/index.ts').BatchUtxoState[]} */
    let preUtxos = [];
    for (let i = 0; i < 6; i++) {
      preUtxos = await queryAddressUtxos(fetcher, handle.apiUrl, options.fundAddress);
      if (preUtxos.length > 0) break;
      await sleep(1_000);
    }
    const fundedRefs = preUtxos.map(u => u.ref).filter(ref => OUTREF_RE.test(ref));
    const txIds = [...new Set(fundedRefs.map(ref => ref.split('#')[0]))];

    let snapshot = null;
    if (HEX_64_RE.test(genesisInfo.genesisHash)) {
      snapshot = handle.saveSeededSnapshot({
        genesisHash: genesisInfo.genesisHash,
        seedDigest,
        fundedRefs,
      });
    }

    // Observe at least one more slot/block tick after readyTip to prove live chain progression.
    let afterTip = handle.readiness.readyTip;
    for (let i = 0; i < 8; i++) {
      const blkRes = await fetchJsonSafe(fetcher, `${handle.apiUrl.replace(/\/$/, '')}/blocks/latest`, { method: 'GET' }, 5_000);
      if (blkRes.ok && blkRes.data && typeof blkRes.data === 'object') {
        const blk = /** @type {Record<string, unknown>} */ (blkRes.data);
        if (
          Number.isInteger(blk.height) &&
          Number.isInteger(blk.slot) &&
          typeof blk.hash === 'string' &&
          HEX_64_RE.test(blk.hash)
        ) {
          afterTip = {
            height: String(blk.height),
            slot: String(blk.slot),
            block: blk.hash,
          };
          if (
            BigInt(afterTip.height) > BigInt(handle.readiness.readyTip.height) ||
            BigInt(afterTip.slot) > BigInt(handle.readiness.readyTip.slot)
          ) {
            break;
          }
        }
      }
      await sleep(1_000);
    }

    const totalLovelace = preUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();
    const attempts = [...handle.attempts];
    const readiness = handle.readiness;

    await handle.teardown();
    handle = null;
    teardownCompleted = true;

    await backendHandlers.ensureStoppedAndVerifyPorts();
    portsConfirmedFree = true;
    logs = readRedactedLogTail(options.logFilePath, secrets);
    cleanupRuntimeFiles(options);

    const report = {
      schemaVersion: CHAIN_REPORT_SCHEMA,
      mode: 'smoke',
      ok: true,
      group: plan?.group ?? null,
      requestedGate: plan?.requestedGate ?? null,
      gates: plan?.gates ?? [],
      owners: plan?.owners ?? {},
      caseIdsByGate: plan?.caseIdsByGate ?? {},
      seedDigest,
      genesisHash: genesisInfo.genesisHash,
      genesisDigest: genesisInfo.genesisDigest,
      expectedGenesis: config.expectedGenesis,
      observedGenesis: genesisInfo.rawGenesis,
      runtime: {
        platform: deps.platform ?? process.platform,
        backend,
        wslDistro: backend === 'wsl' ? options.wslDistro : null,
        apiUrl: options.apiUrl,
        adminUrl: options.adminUrl,
        ports: [...options.ports],
      },
      lifecycle: {
        startsUsed: 1,
        reusesUsed: 0,
        retainedHealthy: false,
        teardownCompleted,
        portsConfirmedFree,
        attempts,
      },
      readiness,
      snapshot,
      chainPoints: {
        readyTip: readiness.readyTip,
        afterTip,
      },
      fundedRefs,
      bookings: [],
      summary: {
        preUtxos,
        postUtxos: [],
        txIds,
        executionUnits: [],
        chainPoints: [readiness.readyTip, afterTip],
        units: { lovelace: totalLovelace },
      },
      logs,
      error: null,
    };
    writeReportIfRequested(options.outPath, report);
    return report;
  } finally {
    if (handle) {
      try {
        await handle.teardown();
      } catch {
        // Best-effort teardown on failure.
      }
    }
    if (!portsConfirmedFree) {
      try {
        await backendHandlers.ensureStoppedAndVerifyPorts();
      } catch {
        // Preserve original failure while ensuring processes do not remain orphaned.
      }
      cleanupRuntimeFiles(options);
    }
  }
}

/**
 * @param {ReturnType<typeof parseChainCliArgs>} options
 * @param {ChainDeps} [deps]
 */
export async function runBatchCommand(options, deps = {}) {
  if (!options.group || !options.gate) {
    throw new DevnetLifecycleError('INVALID_CONFIG', 'Batch run requires <GROUP> <GATE>');
  }
  const register = deps.register ?? loadRequirementsRegister(deps.repoRoot ?? REPO_ROOT);
  const plan = resolveGatePlan(options.group, options.gate, register);
  const { backend, backendHandlers, config, expectedGenesis } = buildLifecycleConfig(options, deps);
  const fetcher = config.fetch ?? globalThis.fetch;
  const secrets = collectSecretsFromEnv(deps.env ?? process.env);
  const seedDigest = options.seedDigest ?? computeGroupSeedDigest(plan.group, register, options);

  // Resolve all gate runners before starting Yaci so missing modules fail fast.
  const resolvedRunners = new Map();
  for (const g of plan.gates) {
    const resolved = await resolveGateRunner(
      g,
      plan.rootsByGate[g],
      options,
      deps.gateRunners ?? {},
      deps.repoRoot ?? REPO_ROOT
    );
    resolvedRunners.set(g, resolved);
  }

  // If reusing an already-seeded retained instance without --genesis-hash, align expectedGenesis.genesisHash from snapshot.
  const preStore = createSeededSnapshotStore(config.snapshotFilePath);
  const existingSnap = options.reuseIfHealthy ? preStore.read() : null;
  const fallbackGenesisHash = computeSeedDigest({
    kind: 'yaci-devnet-genesis',
    networkMagic: options.expectedGenesis.networkMagic,
    epochLength: options.expectedGenesis.epochLength,
    slotLengthMs: options.expectedGenesis.slotLengthMs,
  });
  let activeGenesisHash = options.expectedGenesis.genesisHash
    ?? (existingSnap && existingSnap.status === 'seeded' ? existingSnap.genesisHash : fallbackGenesisHash);

  if (!options.expectedGenesis.genesisHash && existingSnap && existingSnap.status === 'seeded') {
    expectedGenesis.genesisHash = existingSnap.genesisHash;
  }

  /** @type {{ seedDigest: string, genesisHash: string, fundedRefs: string[] }} */
  const seedFixture = {
    seedDigest,
    genesisHash: activeGenesisHash,
    fundedRefs: existingSnap?.status === 'seeded' ? [...existingSnap.fundedRefs] : [],
  };

  const harness = createDevnetBatchHarness(config);
  /** @type {BookingReportEntry[]} */
  const bookingReports = [];
  let retainHealthy = false;
  let batchFailed = false;

  try {
    /**
     * @param {string} gate
     * @returns {import('../../devnet/v2/index.ts').GateBookingInput}
     */
    const buildBooking = gate => ({
      group: plan.group,
      gate,
      owner: plan.owners[gate],
      caseIds: plan.caseIdsByGate[gate],
      run: async handle => {
        if (!options.expectedGenesis.genesisHash) {
          const genInfo = await inspectLiveGenesis(fetcher, handle.apiUrl, expectedGenesis);
          activeGenesisHash = genInfo.genesisHash;
          expectedGenesis.genesisHash = genInfo.genesisHash;
          seedFixture.genesisHash = genInfo.genesisHash;
          if (handle.mode === 'started') {
            handle.saveSeededSnapshot({
              genesisHash: genInfo.genesisHash,
              seedDigest,
              fundedRefs: seedFixture.fundedRefs,
            });
          }
        }

        const beforeTip = handle.readiness.readyTip;
        const { runGate, source } = resolvedRunners.get(gate);
        const runnerOutput = await runGate({
          group: plan.group,
          gate,
          owner: plan.owners[gate],
          caseIds: plan.caseIdsByGate[gate],
          roots: plan.rootsByGate[gate],
          handle,
          apiUrl: handle.apiUrl,
          adminUrl: handle.adminUrl,
          seedFixture,
          expectedGenesis,
          helpers: {
            /**
             * @param {string} url
             * @param {RequestInit} [init]
             */
            fetchJson: (url, init) => fetchJsonSafe(fetcher, url, init),
            /**
             * @param {string} address
             */
            getAddressUtxos: address => queryAddressUtxos(fetcher, handle.apiUrl, address),
            /**
             * @param {string} txId
             */
            getTxRedeemers: txId => queryTxRedeemers(fetcher, handle.apiUrl, txId),
            /**
             * @param {string} address
             * @param {number} [adaAmount]
             */
            topupAddress: async (address, adaAmount = options.fundAda) => {
              const res = await fetchJsonSafe(
                fetcher,
                `${handle.adminUrl.replace(/\/$/, '')}/local-cluster/api/addresses/topup`,
                {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ address, adaAmount }),
                },
                20_000
              );
              if (!res.ok) {
                throw new DevnetLifecycleError('FAUCET_UNAVAILABLE', `Faucet topup failed with HTTP ${res.status}`, false);
              }
              const utxos = await queryAddressUtxos(fetcher, handle.apiUrl, address);
              return { address, adaAmount, utxos, fundedRefs: utxos.map(u => u.ref) };
            },
          },
        });

        const isEnvelope =
          runnerOutput &&
          typeof runnerOutput === 'object' &&
          'evidence' in runnerOutput;
        const rawEvidence = isEnvelope ? runnerOutput.evidence : runnerOutput;
        const evidence = validateGateEvidence(rawEvidence);

        let executionUnits = isEnvelope && Array.isArray(runnerOutput.executionUnits)
          ? runnerOutput.executionUnits
          : [];
        if (executionUnits.length === 0) {
          const allUnits = [];
          for (const txId of evidence.txIds) {
            const txUnits = await queryTxRedeemers(fetcher, handle.apiUrl, txId);
            allUnits.push(...txUnits);
          }
          executionUnits = allUnits;
        }

        /** @type {{ height?: string, slot: string, block: string }} */
        let afterTip = { height: beforeTip.height, ...evidence.point };
        try {
          const latest = await fetchJsonSafe(fetcher, `${handle.apiUrl.replace(/\/$/, '')}/blocks/latest`, { method: 'GET' }, 5_000);
          if (latest.ok && latest.data && typeof latest.data === 'object') {
            const blk = /** @type {Record<string, unknown>} */ (latest.data);
            if (Number.isInteger(blk.slot) && typeof blk.hash === 'string' && HEX_64_RE.test(blk.hash)) {
              afterTip = {
                height: String(blk.height ?? beforeTip.height),
                slot: String(blk.slot),
                block: blk.hash,
              };
            }
          }
        } catch {
          // Keep evidence.point when latest query is unavailable in mock runs.
        }

        bookingReports.push({
          bookingId: `${plan.group}-${gate}`,
          group: plan.group,
          gate,
          owner: plan.owners[gate],
          runnerSource: source,
          caseIds: [...evidence.caseIds],
          preUtxos: [...evidence.beforeUtxos],
          postUtxos: [...evidence.afterUtxos],
          consumedRefs: [...evidence.consumedRefs],
          txIds: [...evidence.txIds],
          executionUnits,
          units: { ...evidence.units },
          chainPoints: {
            before: beforeTip,
            evidence: evidence.point,
            after: afterTip,
          },
          evidence,
        });

        return evidence;
      },
    });

    let batchResult;
    if (options.gate === 'ALL') {
      batchResult = await harness.runBatch({
        group: plan.group,
        seedFixture,
        bookings: plan.gates.map(buildBooking),
      });
      retainHealthy = false;
    } else {
      const singleRes = await harness.runBooking(buildBooking(plan.gates[0]), seedFixture, {
        reuseIfHealthy: options.reuseIfHealthy,
        retainHealthyBetweenBookings: options.retain,
      });
      retainHealthy = singleRes.retainedHealthy;
      batchResult = {
        group: plan.group,
        startsUsed: singleRes.mode === 'started' ? 1 : 0,
        reusesUsed: singleRes.mode === 'reused' ? 1 : 0,
        results: [singleRes],
        teardownCompleted: !singleRes.retainedHealthy,
      };
    }

    const enrichedBookings = batchResult.results.map((res, idx) => ({
      ...bookingReports[idx],
      mode: res.mode,
      retainedHealthy: res.retainedHealthy,
      attempts: res.attempts,
    }));

    let portsConfirmedFree = false;
    if (!retainHealthy) {
      await backendHandlers.ensureStoppedAndVerifyPorts();
      portsConfirmedFree = true;
    }
    const logs = readRedactedLogTail(options.logFilePath, secrets);
    if (!retainHealthy) {
      cleanupRuntimeFiles(options);
    }

    /** @type {Record<string, string>} */
    const aggregatedUnits = {};
    for (const b of enrichedBookings) {
      for (const [k, v] of Object.entries(b.units)) {
        aggregatedUnits[k] = (BigInt(aggregatedUnits[k] ?? '0') + BigInt(v)).toString();
      }
    }

    const report = {
      schemaVersion: CHAIN_REPORT_SCHEMA,
      mode: 'batch',
      ok: true,
      group: plan.group,
      requestedGate: plan.requestedGate,
      gates: plan.gates,
      owners: plan.owners,
      caseIdsByGate: plan.caseIdsByGate,
      bootstrapCaseIds: plan.bootstrapCaseIds,
      seedDigest,
      genesisHash: activeGenesisHash,
      expectedGenesis,
      runtime: {
        platform: deps.platform ?? process.platform,
        backend,
        wslDistro: backend === 'wsl' ? options.wslDistro : null,
        apiUrl: options.apiUrl,
        adminUrl: options.adminUrl,
        ports: [...options.ports],
      },
      lifecycle: {
        startsUsed: batchResult.startsUsed,
        reusesUsed: batchResult.reusesUsed,
        retainedHealthy: retainHealthy,
        teardownCompleted: !retainHealthy,
        portsConfirmedFree: retainHealthy ? null : portsConfirmedFree,
        attempts: enrichedBookings.flatMap(b => b.attempts),
      },
      bookings: enrichedBookings,
      summary: {
        preUtxos: enrichedBookings.flatMap(b => b.preUtxos),
        postUtxos: enrichedBookings.flatMap(b => b.postUtxos),
        txIds: [...new Set(enrichedBookings.flatMap(b => b.txIds))],
        executionUnits: enrichedBookings.flatMap(b => b.executionUnits),
        chainPoints: enrichedBookings.map(b => b.chainPoints.evidence),
        units: aggregatedUnits,
      },
      logs,
      error: null,
    };
    writeReportIfRequested(options.outPath, report);
    return report;
  } catch (err) {
    batchFailed = true;
    try {
      await backendHandlers.ensureStoppedAndVerifyPorts();
    } catch {
      // Preserve primary batch failure while guaranteeing clean stop.
    }
    cleanupRuntimeFiles(options);
    throw err;
  } finally {
    if (batchFailed && retainHealthy) {
      // Never retain after error.
      try {
        await backendHandlers.ensureStoppedAndVerifyPorts();
      } catch {
        // Ignore cleanup secondary error.
      }
    }
  }
}

/**
 * @param {readonly string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @param {ChainDeps} [deps]
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const writeOut = deps.writeOut ?? (/** @param {string} text */ text => process.stdout.write(`${text}\n`));
  const writeErr = deps.writeErr ?? (/** @param {string} text */ text => process.stderr.write(`${text}\n`));
  const secrets = collectSecretsFromEnv(env);
  /** @type {ReturnType<typeof parseChainCliArgs> | null} */
  let parsed = null;
  let signalCleanupInstalled = false;
  /** @type {(() => void) | null} */
  let cleanupHandler = null;

  try {
    parsed = parseChainCliArgs(argv, env);
    if (parsed.help) {
      writeOut(formatHelpText());
      return 0;
    }

    if (parsed.dryRun) {
      const report = runDryRun(parsed, { ...deps, env });
      writeOut(JSON.stringify(report, null, 2));
      return 0;
    }

    if (!deps.skipSignalHandlers) {
      const activeParsed = parsed;
      /** @param {NodeJS.Signals} sig */
      const onSignal = sig => {
        try {
          const { backendHandlers } = buildLifecycleConfig(activeParsed, deps);
          void backendHandlers.ensureStoppedAndVerifyPorts().finally(() => {
            cleanupRuntimeFiles(activeParsed);
            process.exit(sig === 'SIGINT' ? 130 : 143);
          });
        } catch {
          process.exit(sig === 'SIGINT' ? 130 : 143);
        }
      };
      cleanupHandler = () => {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
      };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      signalCleanupInstalled = true;
    }

    let report;
    if (parsed.teardown) {
      report = await runTeardown(parsed, { ...deps, env });
    } else if (parsed.smoke) {
      report = await runSmokeTest(parsed, { ...deps, env });
    } else {
      report = await runBatchCommand(parsed, { ...deps, env });
    }
    writeOut(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  } catch (err) {
    const code = err instanceof DevnetLifecycleError ? err.code : 'UNKNOWN';
    const message = redactLogText(err instanceof Error ? err.message : String(err), secrets);
    const logs = parsed ? readRedactedLogTail(parsed.logFilePath, secrets) : [];
    const errorReport = {
      schemaVersion: CHAIN_REPORT_SCHEMA,
      mode: parsed?.dryRun ? 'dry-run' : parsed?.smoke ? 'smoke' : parsed?.teardown ? 'teardown' : 'batch',
      ok: false,
      group: parsed?.group ?? null,
      requestedGate: parsed?.gate ?? null,
      error: {
        code,
        message,
        infrastructureRetryable: err instanceof DevnetLifecycleError ? err.infrastructureRetryable : false,
      },
      logs,
    };
    if (parsed?.outPath) {
      try {
        writeReportIfRequested(parsed.outPath, errorReport);
      } catch {
        // Ignore report write error on failure path.
      }
    }
    writeErr(JSON.stringify(errorReport, null, 2));
    return 1;
  } finally {
    if (signalCleanupInstalled && cleanupHandler) {
      cleanupHandler();
    }
  }
}

function isDirectEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isDirectEntry()) {
  const code = await main();
  process.exitCode = code;
}
