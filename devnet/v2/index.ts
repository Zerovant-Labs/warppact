import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { hostname, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';

export const DEFAULT_DEVNET_PORTS: readonly number[] = Object.freeze([8080, 10000, 1337, 8090]);
export const DEFAULT_DEVNET_API_URL = 'http://127.0.0.1:8080/api/v1';
export const DEFAULT_DEVNET_ADMIN_URL = 'http://127.0.0.1:10000';
export const DEFAULT_PROBE_ADDRESS = 'addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t';
export const DEFAULT_STARTUP_TIMEOUT_MS = 150_000;
export const DEFAULT_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_SHUTDOWN_GRACE_MS = 15_000;
export const MAX_SCOPED_STARTUP_RETRIES = 1;

const HEX_64_RE = /^[0-9a-f]{64}$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$/;

export type DevnetErrorCode =
  | 'INVALID_CONFIG'
  | 'LOCK_HELD'
  | 'PORT_IN_USE'
  | 'BINARY_MISSING'
  | 'GENESIS_MISMATCH'
  | 'STARTUP_TIMEOUT'
  | 'PROCESS_EXITED'
  | 'TIP_STALLED'
  | 'TIP_STALE'
  | 'FAUCET_UNAVAILABLE'
  | 'FUNDED_INPUT_MISSING'
  | 'SNAPSHOT_MISMATCH'
  | 'TEARDOWN_FAILED';

export class DevnetLifecycleError extends Error {
  readonly code: DevnetErrorCode;
  readonly infrastructureRetryable: boolean;
  readonly diagnosis: string;

  constructor(
    code: DevnetErrorCode,
    message: string,
    infrastructureRetryable = false,
    diagnosis = message
  ) {
    super(message);
    this.name = 'DevnetLifecycleError';
    this.code = code;
    this.infrastructureRetryable = infrastructureRetryable;
    this.diagnosis = diagnosis;
  }
}

export type HostLockMetadata = {
  readonly lockId: string;
  readonly pid: number;
  readonly host: string;
  readonly bookingId: string;
  readonly ports: readonly number[];
  readonly acquiredAtMs: number;
};

export type HostLockHandle = {
  readonly lockId: string;
  readonly lockFilePath: string;
  readonly bookingId: string;
  readonly reclaimedStaleLock: boolean;
  release(): void;
};

export type AcquireLockOptions = {
  readonly lockFilePath: string;
  readonly bookingId: string;
  readonly ports?: readonly number[];
  readonly staleLockAfterMs?: number;
  readonly pid?: number;
  readonly host?: string;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly checkPorts?: (ports: readonly number[]) => Promise<void>;
  readonly clock?: () => number;
};

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

export async function defaultCheckPortsFree(ports: readonly number[]): Promise<void> {
  for (const port of ports) {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve();
      }, 300);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.destroy();
        reject(
          new DevnetLifecycleError(
            'PORT_IN_USE',
            `Devnet port ${port} is already bound on 127.0.0.1`,
            true,
            `Port ${port} occupied before exclusive devnet start`
          )
        );
      });
      socket.once('error', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve();
      });
    });
  }
}

export async function acquireExclusiveHostLock(options: AcquireLockOptions): Promise<HostLockHandle> {
  if (!options.bookingId || options.bookingId.trim().length === 0) {
    throw new DevnetLifecycleError('INVALID_CONFIG', 'bookingId is required for exclusive host lock');
  }
  const ports = options.ports ?? DEFAULT_DEVNET_PORTS;
  const pid = options.pid ?? process.pid;
  const host = options.host ?? hostname();
  const clock = options.clock ?? (() => Date.now());
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const checkPorts = options.checkPorts ?? defaultCheckPortsFree;
  const staleLockAfterMs = options.staleLockAfterMs ?? 3_600_000;
  const lockId = randomUUID();

  mkdirSync(dirname(options.lockFilePath), { recursive: true });

  const tryCreateLock = (): void => {
    const payload: HostLockMetadata = {
      lockId,
      pid,
      host,
      bookingId: options.bookingId,
      ports: [...ports],
      acquiredAtMs: clock(),
    };
    const fd = openSync(options.lockFilePath, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
    } finally {
      closeSync(fd);
    }
  };

  let reclaimedStaleLock = false;
  try {
    tryCreateLock();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EEXIST') {
      throw err;
    }
    let existingRaw = '';
    let existing: Partial<HostLockMetadata> | null = null;
    try {
      existingRaw = readFileSync(options.lockFilePath, 'utf8');
      existing = JSON.parse(existingRaw) as Partial<HostLockMetadata>;
    } catch {
      existing = null;
    }
    const existingPid = typeof existing?.pid === 'number' ? existing.pid : -1;
    let existingAgeMs =
      typeof existing?.acquiredAtMs === 'number' ? clock() - existing.acquiredAtMs : 0;
    if (existing === null) {
      try {
        existingAgeMs = clock() - statSync(options.lockFilePath).mtimeMs;
      } catch {
        existingAgeMs = 0;
      }
    }
    const alive = existingPid > 0 ? isPidAlive(existingPid) : false;

    if (alive) {
      throw new DevnetLifecycleError(
        'LOCK_HELD',
        `Exclusive host lock held by active PID ${existingPid} (booking ${existing?.bookingId ?? 'unknown'})`,
        false
      );
    }
    if (existing === null && existingAgeMs < staleLockAfterMs) {
      throw new DevnetLifecycleError(
        'LOCK_HELD',
        'Exclusive host lock file exists and could not be verified stale',
        false
      );
    }

    // Reclaim verified-dead lock only if content is unchanged since read.
    try {
      const currentRaw = readFileSync(options.lockFilePath, 'utf8');
      if (currentRaw === existingRaw) {
        unlinkSync(options.lockFilePath);
        reclaimedStaleLock = true;
      }
    } catch (unlinkErr) {
      if ((unlinkErr as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw new DevnetLifecycleError('LOCK_HELD', 'Failed to reclaim stale host lock', false);
      }
    }

    try {
      tryCreateLock();
    } catch {
      throw new DevnetLifecycleError(
        'LOCK_HELD',
        'Concurrent process acquired exclusive host lock during reclamation',
        false
      );
    }
  }

  let released = false;
  const release = (): void => {
    if (released) {
      return;
    }
    released = true;
    try {
      if (!existsSync(options.lockFilePath)) {
        return;
      }
      const parsed = JSON.parse(readFileSync(options.lockFilePath, 'utf8')) as Partial<HostLockMetadata>;
      if (parsed.lockId === lockId) {
        unlinkSync(options.lockFilePath);
      }
    } catch {
      // Best-effort lock release; never remove a lock owned by a different lockId.
    }
  };

  try {
    await checkPorts(ports);
  } catch (err) {
    release();
    throw err;
  }

  return {
    lockId,
    lockFilePath: options.lockFilePath,
    bookingId: options.bookingId,
    reclaimedStaleLock,
    release,
  };
}

export type SeededSnapshotCheckpoint = {
  readonly height: string;
  readonly slot: string;
  readonly block: string;
};

export type SeededSnapshotRecord = {
  readonly snapshotId: string;
  readonly genesisHash: string;
  readonly seedDigest: string;
  readonly checkpoint: SeededSnapshotCheckpoint;
  readonly fundedRefs: readonly string[];
  readonly createdAtMs: string;
  readonly lastVerifiedAtMs: string;
  readonly reuseCount: number;
  readonly status: 'seeded' | 'invalidated';
  readonly invalidationReason?: string;
};

export type SnapshotReuseResult = {
  readonly reusable: boolean;
  readonly reason: string | null;
  readonly snapshot: SeededSnapshotRecord | null;
};

export function createSeededSnapshotStore(snapshotFilePath: string, clock: () => bigint = () => BigInt(Date.now())) {
  function writeAtomic(record: SeededSnapshotRecord): void {
    mkdirSync(dirname(snapshotFilePath), { recursive: true });
    const tmp = `${snapshotFilePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, snapshotFilePath);
    } catch (err) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        // Best-effort cleanup of temp snapshot file.
      }
      throw err;
    }
  }

  function read(): SeededSnapshotRecord | null {
    if (!existsSync(snapshotFilePath)) {
      return null;
    }
    try {
      const parsed = JSON.parse(readFileSync(snapshotFilePath, 'utf8')) as SeededSnapshotRecord;
      if (
        !parsed ||
        typeof parsed.snapshotId !== 'string' ||
        !HEX_64_RE.test(parsed.genesisHash) ||
        !HEX_64_RE.test(parsed.seedDigest) ||
        !parsed.checkpoint ||
        !HEX_64_RE.test(parsed.checkpoint.block)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function save(input: {
    readonly snapshotId?: string;
    readonly genesisHash: string;
    readonly seedDigest: string;
    readonly checkpoint: SeededSnapshotCheckpoint;
    readonly fundedRefs: readonly string[];
  }): SeededSnapshotRecord {
    if (!HEX_64_RE.test(input.genesisHash) || !HEX_64_RE.test(input.seedDigest)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', 'Snapshot genesisHash and seedDigest must be 32-byte hex');
    }
    if (!HEX_64_RE.test(input.checkpoint.block)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', 'Snapshot checkpoint block must be 32-byte hex');
    }
    for (const ref of input.fundedRefs) {
      if (!OUTREF_RE.test(ref)) {
        throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid snapshot funded ref ${ref}`);
      }
    }
    const nowStr = clock().toString();
    const record: SeededSnapshotRecord = {
      snapshotId: input.snapshotId ?? randomUUID(),
      genesisHash: input.genesisHash,
      seedDigest: input.seedDigest,
      checkpoint: { ...input.checkpoint },
      fundedRefs: [...input.fundedRefs],
      createdAtMs: nowStr,
      lastVerifiedAtMs: nowStr,
      reuseCount: 0,
      status: 'seeded',
    };
    writeAtomic(record);
    return record;
  }

  function invalidate(reason: string): SeededSnapshotRecord | null {
    const existing = read();
    if (!existing) {
      return null;
    }
    const updated: SeededSnapshotRecord = {
      ...existing,
      status: 'invalidated',
      invalidationReason: reason,
    };
    writeAtomic(updated);
    return updated;
  }

  function evaluateReuse(params: {
    readonly expectedGenesisHash: string;
    readonly expectedSeedDigest: string;
    readonly currentTip: SeededSnapshotCheckpoint;
    readonly checkpointBlockAtHeight?: string | null;
    readonly maxTipAgeMs?: number;
    readonly tipAgeMs?: number;
  }): SnapshotReuseResult {
    const snapshot = read();
    if (!snapshot) {
      return { reusable: false, reason: 'snapshot_absent', snapshot: null };
    }
    if (snapshot.status !== 'seeded') {
      return { reusable: false, reason: 'snapshot_invalidated', snapshot };
    }
    if (snapshot.genesisHash !== params.expectedGenesisHash) {
      return { reusable: false, reason: 'genesis_mismatch', snapshot };
    }
    if (snapshot.seedDigest !== params.expectedSeedDigest) {
      return { reusable: false, reason: 'seed_digest_mismatch', snapshot };
    }
    if (BigInt(params.currentTip.height) < BigInt(snapshot.checkpoint.height)) {
      return { reusable: false, reason: 'tip_below_snapshot_height', snapshot };
    }
    if (
      params.checkpointBlockAtHeight !== undefined &&
      params.checkpointBlockAtHeight !== null &&
      params.checkpointBlockAtHeight !== snapshot.checkpoint.block
    ) {
      return { reusable: false, reason: 'checkpoint_block_mismatch', snapshot };
    }
    if (
      params.maxTipAgeMs !== undefined &&
      params.tipAgeMs !== undefined &&
      params.tipAgeMs > params.maxTipAgeMs
    ) {
      return { reusable: false, reason: 'tip_stale', snapshot };
    }
    return { reusable: true, reason: null, snapshot };
  }

  function recordReuse(): SeededSnapshotRecord {
    const existing = read();
    if (!existing || existing.status !== 'seeded') {
      throw new DevnetLifecycleError('SNAPSHOT_MISMATCH', 'Cannot record reuse of absent or invalidated snapshot');
    }
    const updated: SeededSnapshotRecord = {
      ...existing,
      lastVerifiedAtMs: clock().toString(),
      reuseCount: existing.reuseCount + 1,
    };
    writeAtomic(updated);
    return updated;
  }

  return {
    read,
    save,
    invalidate,
    evaluateReuse,
    recordReuse,
  };
}

export type ExpectedDevnetGenesis = {
  readonly networkMagic: number;
  readonly epochLength: number;
  readonly slotLengthMs: string;
  readonly systemStartMs?: string;
  readonly genesisHash?: string;
};

export type DevnetReadinessConfig = {
  readonly apiUrl: string;
  readonly adminUrl: string;
  readonly expectedGenesis: ExpectedDevnetGenesis;
  readonly probeAddress?: string;
  readonly requireFaucet?: boolean;
  readonly requiredFundedRefs?: readonly string[];
  readonly startupTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly maxTipAgeMs?: number;
  readonly fetch?: typeof globalThis.fetch;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly abortSignal?: AbortSignal;
};

export type DevnetReadinessResult = {
  readonly genesisVerified: boolean;
  readonly initialTipHeight: string;
  readonly readyTip: SeededSnapshotCheckpoint;
  readonly faucetReady: boolean;
  readonly verifiedFundedRefs: readonly string[];
  readonly polls: number;
};

function assertLoopbackDevnetUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid ${label} URL`);
  }
  if (
    parsed.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', '::1', 'localhost'].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `${label} must be a clean loopback http URL`);
  }
  return parsed.href.replace(/\/$/, '');
}

async function fetchJsonWithTimeout(
  fetcher: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  abortSignal?: AbortSignal
): Promise<{ ok: boolean; status: number; data: unknown; text: string }> {
  if (abortSignal?.aborted) {
    throw new DevnetLifecycleError(
      'PROCESS_EXITED',
      'Yaci DevKit process exited before readiness completed',
      true
    );
  }
  const controller = new AbortController();
  const onParentAbort = (): void => controller.abort();
  abortSignal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { ...init, signal: controller.signal, redirect: 'error' });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, text };
  } catch (err) {
    if (abortSignal?.aborted) {
      throw new DevnetLifecycleError(
        'PROCESS_EXITED',
        'Yaci DevKit process exited before readiness completed',
        true
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    abortSignal?.removeEventListener('abort', onParentAbort);
  }
}

export async function verifyDevnetReadiness(config: DevnetReadinessConfig): Promise<DevnetReadinessResult> {
  const apiUrl = assertLoopbackDevnetUrl(config.apiUrl, 'apiUrl');
  const adminUrl = assertLoopbackDevnetUrl(config.adminUrl, 'adminUrl');
  const fetcher = config.fetch ?? globalThis.fetch;
  const clock = config.clock ?? (() => Date.now());
  const sleep = config.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const startupTimeoutMs = config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxTipAgeMs = config.maxTipAgeMs ?? 120_000;
  const probeAddress = config.probeAddress ?? DEFAULT_PROBE_ADDRESS;
  const requireFaucet = config.requireFaucet !== false;
  const requiredFundedRefs = config.requiredFundedRefs ?? [];

  for (const ref of requiredFundedRefs) {
    if (!OUTREF_RE.test(ref)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid requiredFundedRef ${ref}`);
    }
  }

  const deadline = clock() + startupTimeoutMs;
  let genesisVerified = false;
  let firstAdminHeight: bigint | null = null;
  let chainReady = false;
  let readyTip: SeededSnapshotCheckpoint | null = null;
  let faucetReady = !requireFaucet;
  let lastFaucetMsg = 'faucet not probed';
  let polls = 0;

  for (;;) {
    if (config.abortSignal?.aborted) {
      throw new DevnetLifecycleError(
        'PROCESS_EXITED',
        'Yaci DevKit process exited before readiness completed',
        true
      );
    }
    polls++;

    if (!genesisVerified) {
      try {
        const genRes = await fetchJsonWithTimeout(
          fetcher,
          `${apiUrl}/genesis`,
          { method: 'GET' },
          5_000,
          config.abortSignal
        );
        if (genRes.ok && genRes.data && typeof genRes.data === 'object') {
          const g = genRes.data as Record<string, unknown>;
          const magic = Number(g.network_magic);
          const epochLen = Number(g.epoch_length);
          const slotLenSec = Number(g.slot_length);
          if (
            !Number.isSafeInteger(magic) ||
            !Number.isSafeInteger(epochLen) ||
            !Number.isSafeInteger(slotLenSec) ||
            slotLenSec <= 0
          ) {
            throw new DevnetLifecycleError(
              'GENESIS_MISMATCH',
              'Devnet /genesis response contains invalid numeric parameters',
              false
            );
          }
          const slotLenMs = (BigInt(slotLenSec) * 1000n).toString();
          if (
            magic !== config.expectedGenesis.networkMagic ||
            epochLen !== config.expectedGenesis.epochLength ||
            slotLenMs !== config.expectedGenesis.slotLengthMs
          ) {
            throw new DevnetLifecycleError(
              'GENESIS_MISMATCH',
              'Devnet /genesis parameters do not match expected configuration',
              false
            );
          }
          if (config.expectedGenesis.systemStartMs !== undefined) {
            let startMs: string | null = null;
            if (typeof g.system_start === 'number' && Number.isSafeInteger(g.system_start) && g.system_start >= 0) {
              startMs = (BigInt(g.system_start) * 1000n).toString();
            } else if (typeof g.system_start === 'string') {
              if (/^(?:0|[1-9][0-9]*)$/.test(g.system_start)) {
                startMs = (BigInt(g.system_start) * 1000n).toString();
              } else {
                const parsedMs = Date.parse(g.system_start);
                if (Number.isFinite(parsedMs) && parsedMs >= 0) {
                  startMs = String(Math.trunc(parsedMs));
                }
              }
            }
            if (startMs !== config.expectedGenesis.systemStartMs) {
              throw new DevnetLifecycleError(
                'GENESIS_MISMATCH',
                'Devnet /genesis system_start mismatches expected configuration',
                false
              );
            }
          }
          if (config.expectedGenesis.genesisHash !== undefined && g.genesis_hash !== undefined) {
            if (g.genesis_hash !== config.expectedGenesis.genesisHash) {
              throw new DevnetLifecycleError(
                'GENESIS_MISMATCH',
                'Devnet /genesis hash mismatches expected configuration',
                false
              );
            }
          }
          genesisVerified = true;
        }
      } catch (err) {
        if (
          err instanceof DevnetLifecycleError &&
          (err.code === 'GENESIS_MISMATCH' || err.code === 'PROCESS_EXITED')
        ) {
          throw err;
        }
      }
    }

    if (config.abortSignal?.aborted) {
      throw new DevnetLifecycleError(
        'PROCESS_EXITED',
        'Yaci DevKit process exited before readiness completed',
        true
      );
    }

    if (genesisVerified && !chainReady) {
      try {
        const [blkRes, admRes] = await Promise.all([
          fetchJsonWithTimeout(fetcher, `${apiUrl}/blocks/latest`, { method: 'GET' }, 5_000, config.abortSignal),
          fetchJsonWithTimeout(
            fetcher,
            `${adminUrl}/local-cluster/api/admin/devnet/tip`,
            { method: 'GET' },
            5_000,
            config.abortSignal
          ),
        ]);
        if (blkRes.ok && admRes.ok && blkRes.data && admRes.data) {
          const blk = blkRes.data as Record<string, unknown>;
          const adm = admRes.data as Record<string, unknown>;
          const tips = Array.isArray(adm.tips) ? (adm.tips as Record<string, unknown>[]) : [];
          const nodeTip = tips.find(t => t.nodeName === 'node-1') ?? tips[0];
          const adminHeight =
            nodeTip && Number.isInteger(nodeTip.blockNumber) && Number(nodeTip.blockNumber) >= 0
              ? BigInt(Number(nodeTip.blockNumber))
              : null;
          const idxHeight =
            Number.isInteger(blk.height) && Number(blk.height) >= 0 ? BigInt(Number(blk.height)) : null;
          const idxSlot =
            Number.isInteger(blk.slot) && Number(blk.slot) >= 0 ? BigInt(Number(blk.slot)) : null;
          const idxHash = typeof blk.hash === 'string' && HEX_64_RE.test(blk.hash) ? blk.hash : null;

          if (adminHeight !== null && idxHeight !== null && idxSlot !== null && idxHash) {
            if (firstAdminHeight === null) {
              firstAdminHeight = adminHeight;
            }
            const freshOk =
              typeof blk.time === 'number' && Number.isFinite(blk.time)
                ? clock() - blk.time * 1000 <= maxTipAgeMs
                : true;
            if (!freshOk) {
              throw new DevnetLifecycleError('TIP_STALE', 'Devnet indexer tip time is stale', true);
            }
            if (adminHeight > firstAdminHeight && idxHeight >= firstAdminHeight && idxSlot > 0n) {
              chainReady = true;
              readyTip = {
                height: idxHeight.toString(),
                slot: idxSlot.toString(),
                block: idxHash,
              };
            }
          }
        }
      } catch (err) {
        if (
          err instanceof DevnetLifecycleError &&
          (err.code === 'TIP_STALE' || err.code === 'PROCESS_EXITED')
        ) {
          throw err;
        }
      }
    }

    if (config.abortSignal?.aborted) {
      throw new DevnetLifecycleError(
        'PROCESS_EXITED',
        'Yaci DevKit process exited before readiness completed',
        true
      );
    }

    if (genesisVerified && chainReady && !faucetReady) {
      try {
        const fRes = await fetchJsonWithTimeout(
          fetcher,
          `${adminUrl}/local-cluster/api/addresses/topup`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ address: probeAddress, adaAmount: 2 }),
          },
          20_000,
          config.abortSignal
        );
        if (fRes.ok) {
          faucetReady = true;
        } else {
          lastFaucetMsg = `HTTP ${fRes.status}`;
        }
      } catch (err) {
        if (err instanceof DevnetLifecycleError && err.code === 'PROCESS_EXITED') {
          throw err;
        }
        lastFaucetMsg = err instanceof Error ? err.message : String(err);
      }
    }

    if (config.abortSignal?.aborted) {
      throw new DevnetLifecycleError(
        'PROCESS_EXITED',
        'Yaci DevKit process exited before readiness completed',
        true
      );
    }

    if (genesisVerified && chainReady && faucetReady && readyTip) {
      for (const ref of requiredFundedRefs) {
        const [txHash, idx] = ref.split('#');
        const txRes = await fetchJsonWithTimeout(
          fetcher,
          `${apiUrl}/txs/${txHash}/utxos`,
          { method: 'GET' },
          5_000,
          config.abortSignal
        );
        if (!txRes.ok || !txRes.data || typeof txRes.data !== 'object') {
          throw new DevnetLifecycleError(
            'FUNDED_INPUT_MISSING',
            `Required funded input ${ref} not found on devnet`,
            false
          );
        }
        const outputs = Array.isArray((txRes.data as Record<string, unknown>).outputs)
          ? ((txRes.data as Record<string, unknown>).outputs as Record<string, unknown>[])
          : [];
        const match = outputs.find(o => String(o.output_index) === idx);
        if (!match || (match.consumed_by_tx !== null && match.consumed_by_tx !== undefined)) {
          throw new DevnetLifecycleError(
            'FUNDED_INPUT_MISSING',
            `Required funded input ${ref} is absent or already spent`,
            false
          );
        }
      }

      return {
        genesisVerified: true,
        initialTipHeight: (firstAdminHeight ?? 0n).toString(),
        readyTip,
        faucetReady: true,
        verifiedFundedRefs: [...requiredFundedRefs],
        polls,
      };
    }

    if (clock() >= deadline) {
      if (!genesisVerified) {
        throw new DevnetLifecycleError(
          'STARTUP_TIMEOUT',
          'Timed out waiting for devnet /genesis endpoint',
          true
        );
      }
      if (!chainReady) {
        throw new DevnetLifecycleError(
          'TIP_STALLED',
          'Timed out waiting for advancing devnet node and indexer tip',
          true
        );
      }
      throw new DevnetLifecycleError(
        'FAUCET_UNAVAILABLE',
        `Timed out waiting for devnet faucet readiness (${lastFaucetMsg})`,
        true
      );
    }

    await new Promise<void>(resolve => {
      if (config.abortSignal?.aborted) {
        resolve();
        return;
      }
      let settled = false;
      const onAbort = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      config.abortSignal?.addEventListener('abort', onAbort, { once: true });
      void sleep(pollIntervalMs).then(() => {
        config.abortSignal?.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          resolve();
        }
      });
    });
  }
}

export type SpawnedProcessHandle = {
  readonly pid: number;
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
};

export type StartupAttemptRecord = {
  readonly attempt: number;
  readonly outcome: 'ready' | 'reused' | 'failed';
  readonly code?: DevnetErrorCode;
  readonly diagnosis?: string;
  readonly cleanedUp: boolean;
};

export type YaciLifecycleConfig = {
  readonly lockFilePath: string;
  readonly snapshotFilePath: string;
  readonly pidFilePath?: string;
  readonly logFilePath?: string;
  readonly apiUrl?: string;
  readonly adminUrl?: string;
  readonly ports?: readonly number[];
  readonly expectedGenesis: ExpectedDevnetGenesis;
  readonly probeAddress?: string;
  readonly requireFaucet?: boolean;
  readonly startupTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly shutdownGraceMs?: number;
  readonly maxStartupRetries?: number;
  readonly spawnProcess?: () => SpawnedProcessHandle;
  readonly killProcess?: (pid: number, signal: NodeJS.Signals) => void;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly checkPorts?: (ports: readonly number[]) => Promise<void>;
  readonly commandExists?: (cmd: string) => boolean;
  readonly fetch?: typeof globalThis.fetch;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

export type StartDevnetOptions = {
  readonly bookingId: string;
  readonly seedDigest?: string;
  readonly reuseIfHealthy?: boolean;
  readonly requiredFundedRefs?: readonly string[];
};

export type RunningDevnetHandle = {
  readonly bookingId: string;
  readonly mode: 'started' | 'reused';
  readonly apiUrl: string;
  readonly adminUrl: string;
  readonly lock: HostLockHandle;
  readonly readiness: DevnetReadinessResult;
  readonly attempts: readonly StartupAttemptRecord[];
  readonly snapshot: SeededSnapshotRecord | null;
  saveSeededSnapshot(input: {
    readonly genesisHash: string;
    readonly seedDigest: string;
    readonly fundedRefs: readonly string[];
  }): SeededSnapshotRecord;
  teardown(): Promise<void>;
  releaseForReuse(): void;
};

function resolveCommandPath(cmd: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const sep = process.platform === 'win32' ? ';' : ':';
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(sep).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, `${cmd}${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function defaultKillProcess(pid: number, signal: NodeJS.Signals): void {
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
        // Fall through to direct process.kill if taskkill fails.
      }
    }
    try {
      process.kill(pid, signal);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') {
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
    if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') {
      throw err;
    }
  }
}

function defaultSpawnYaci(logFilePath?: string): SpawnedProcessHandle {
  const resolved = resolveCommandPath('yaci-devkit') ?? 'yaci-devkit';
  const isWinScript = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(resolved);
  const bin = isWinScript ? (process.env.ComSpec || 'cmd.exe') : resolved;
  const args = isWinScript
    ? ['/d', '/s', '/c', resolved, 'up', '--enable-yaci-store']
    : ['up', '--enable-yaci-store'];

  let logFd: number | null = null;
  if (logFilePath) {
    mkdirSync(dirname(logFilePath), { recursive: true });
    logFd = openSync(logFilePath, 'a', 0o600);
  }

  try {
    const child = spawn(bin, args, {
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
    });
    if (logFd !== null) {
      closeSync(logFd);
      logFd = null;
    }
    if (!child.pid) {
      throw new DevnetLifecycleError('PROCESS_EXITED', 'Failed to spawn yaci-devkit process', true);
    }
    const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', () => resolve({ code: 1, signal: null }));
    });
    return { pid: child.pid, exited };
  } catch (err) {
    if (logFd !== null) {
      closeSync(logFd);
    }
    throw err;
  }
}

function defaultCommandExists(cmd: string): boolean {
  return resolveCommandPath(cmd) !== null;
}

export function createYaciLifecycle(config: YaciLifecycleConfig) {
  const apiUrl = assertLoopbackDevnetUrl(config.apiUrl ?? DEFAULT_DEVNET_API_URL, 'apiUrl');
  const adminUrl = assertLoopbackDevnetUrl(config.adminUrl ?? DEFAULT_DEVNET_ADMIN_URL, 'adminUrl');
  const ports = config.ports ?? DEFAULT_DEVNET_PORTS;
  const pidFilePath = config.pidFilePath ?? join(homedir(), '.yaci-cli', 'yaci-cli.pid');
  const maxStartupRetries = config.maxStartupRetries ?? MAX_SCOPED_STARTUP_RETRIES;
  if (!Number.isInteger(maxStartupRetries) || maxStartupRetries < 0 || maxStartupRetries > 1) {
    throw new DevnetLifecycleError(
      'INVALID_CONFIG',
      'maxStartupRetries must be 0 or 1 (single scoped startup retry only)'
    );
  }

  const shutdownGraceMs = config.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  const clock = config.clock ?? (() => Date.now());
  const sleep = config.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const isPidAlive = config.isPidAlive ?? defaultIsPidAlive;
  const killProcess = config.killProcess ?? defaultKillProcess;
  const checkPorts = config.checkPorts ?? defaultCheckPortsFree;
  const spawnProcess = config.spawnProcess ?? (() => defaultSpawnYaci(config.logFilePath));
  const commandExists = config.commandExists ?? defaultCommandExists;
  const snapshotStore = createSeededSnapshotStore(config.snapshotFilePath, () => BigInt(clock()));

  async function terminatePid(pid: number): Promise<void> {
    if (!isPidAlive(pid)) {
      return;
    }
    killProcess(pid, 'SIGTERM');
    const deadline = clock() + shutdownGraceMs;
    while (isPidAlive(pid) && clock() < deadline) {
      await sleep(250);
    }
    if (isPidAlive(pid)) {
      killProcess(pid, 'SIGKILL');
    }
  }

  async function cleanupStaleProcesses(spawnedPid?: number): Promise<void> {
    if (spawnedPid !== undefined && spawnedPid > 0) {
      await terminatePid(spawnedPid);
    }
    if (existsSync(pidFilePath)) {
      let yaciPid = -1;
      try {
        yaciPid = Number(readFileSync(pidFilePath, 'utf8').trim());
      } catch {
        yaciPid = -1;
      }
      if (yaciPid > 0 && isPidAlive(yaciPid)) {
        await terminatePid(yaciPid);
      }
      if (yaciPid <= 0 || !isPidAlive(yaciPid)) {
        try {
          unlinkSync(pidFilePath);
        } catch {
          // Ignore missing pid file on cleanup.
        }
      }
    }
  }

  async function start(options: StartDevnetOptions): Promise<RunningDevnetHandle> {
    const attempts: StartupAttemptRecord[] = [];

    if (options.reuseIfHealthy && options.seedDigest && config.expectedGenesis.genesisHash) {
      const existingSnap = snapshotStore.read();
      if (existingSnap && existingSnap.status === 'seeded') {
        let reuseLock: HostLockHandle | null = null;
        try {
          // When reusing a healthy running instance, acquire exclusive booking lock without failing on its active ports.
          reuseLock = await acquireExclusiveHostLock({
            lockFilePath: config.lockFilePath,
            bookingId: options.bookingId,
            ports,
            isPidAlive,
            checkPorts: async () => {},
            clock,
          });
          const fetcher = config.fetch ?? globalThis.fetch;
          const readiness = await verifyDevnetReadiness({
            apiUrl,
            adminUrl,
            expectedGenesis: config.expectedGenesis,
            probeAddress: config.probeAddress,
            requireFaucet: false,
            requiredFundedRefs: options.requiredFundedRefs ?? existingSnap.fundedRefs,
            startupTimeoutMs: Math.min(config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS, 20_000),
            pollIntervalMs: config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
            fetch: fetcher,
            clock,
            sleep,
          });
          const cpRes = await fetchJsonWithTimeout(
            fetcher,
            `${apiUrl}/blocks/${existingSnap.checkpoint.height}`,
            { method: 'GET' },
            5_000
          );
          const cpHash =
            cpRes.ok && cpRes.data && typeof cpRes.data === 'object'
              ? String((cpRes.data as Record<string, unknown>).hash ?? '')
              : null;
          const evalReuse = snapshotStore.evaluateReuse({
            expectedGenesisHash: config.expectedGenesis.genesisHash,
            expectedSeedDigest: options.seedDigest,
            currentTip: readiness.readyTip,
            checkpointBlockAtHeight: cpHash,
          });
          if (evalReuse.reusable) {
            const updatedSnap = snapshotStore.recordReuse();
            attempts.push({ attempt: 1, outcome: 'reused', cleanedUp: false });
            let tornDown = false;
            return {
              bookingId: options.bookingId,
              mode: 'reused',
              apiUrl,
              adminUrl,
              lock: reuseLock,
              readiness,
              attempts,
              snapshot: updatedSnap,
              saveSeededSnapshot(input) {
                return snapshotStore.save({
                  ...input,
                  checkpoint: readiness.readyTip,
                });
              },
              async teardown() {
                if (tornDown) {
                  return;
                }
                tornDown = true;
                try {
                  await cleanupStaleProcesses();
                  snapshotStore.invalidate('teardown');
                } finally {
                  reuseLock?.release();
                }
              },
              releaseForReuse() {
                reuseLock?.release();
              },
            };
          }
          reuseLock.release();
          await cleanupStaleProcesses();
          snapshotStore.invalidate(evalReuse.reason ?? 'not_reusable');
        } catch (err) {
          reuseLock?.release();
          if (err instanceof DevnetLifecycleError && err.code === 'LOCK_HELD') {
            throw err;
          }
          await cleanupStaleProcesses();
          snapshotStore.invalidate('reuse_check_failed');
        }
      }
    }

    let retriesRemaining = maxStartupRetries;
    let lock: HostLockHandle | null = null;
    for (let lockTry = 1; lockTry <= 1 + maxStartupRetries; lockTry++) {
      try {
        lock = await acquireExclusiveHostLock({
          lockFilePath: config.lockFilePath,
          bookingId: options.bookingId,
          ports,
          isPidAlive,
          checkPorts,
          clock,
        });
        break;
      } catch (err) {
        if (err instanceof DevnetLifecycleError && err.code === 'PORT_IN_USE' && retriesRemaining > 0) {
          retriesRemaining--;
          await cleanupStaleProcesses();
          attempts.push({
            attempt: lockTry,
            outcome: 'failed',
            code: err.code,
            diagnosis: err.diagnosis,
            cleanedUp: true,
          });
          continue;
        }
        throw err;
      }
    }

    if (!lock) {
      throw new DevnetLifecycleError('PORT_IN_USE', 'Unable to obtain clean ports for devnet');
    }

    if (!commandExists('yaci-devkit')) {
      lock.release();
      throw new DevnetLifecycleError(
        'BINARY_MISSING',
        'yaci-devkit CLI is not installed on PATH',
        false
      );
    }

    let attempt = attempts.length;
    for (;;) {
      attempt++;
      const abortController = new AbortController();
      let proc: SpawnedProcessHandle | null = null;
      let earlyExitCode: { code: number | null; signal: string | null } | null = null;
      try {
        proc = spawnProcess();
        void proc.exited.then(exitInfo => {
          earlyExitCode = exitInfo;
          abortController.abort();
        });
        const readiness = await verifyDevnetReadiness({
          apiUrl,
          adminUrl,
          expectedGenesis: config.expectedGenesis,
          probeAddress: config.probeAddress,
          requireFaucet: config.requireFaucet,
          requiredFundedRefs: options.requiredFundedRefs,
          startupTimeoutMs: config.startupTimeoutMs,
          pollIntervalMs: config.pollIntervalMs,
          fetch: config.fetch,
          clock,
          sleep,
          abortSignal: abortController.signal,
        });

        attempts.push({ attempt, outcome: 'ready', cleanedUp: false });
        let tornDown = false;
        const activeProc = proc;
        const activeLock = lock;
        return {
          bookingId: options.bookingId,
          mode: 'started',
          apiUrl,
          adminUrl,
          lock: activeLock,
          readiness,
          attempts,
          snapshot: snapshotStore.read(),
          saveSeededSnapshot(input) {
            return snapshotStore.save({
              ...input,
              checkpoint: readiness.readyTip,
            });
          },
          async teardown() {
            if (tornDown) {
              return;
            }
            tornDown = true;
            try {
              await cleanupStaleProcesses(activeProc.pid);
              snapshotStore.invalidate('teardown');
            } finally {
              activeLock.release();
            }
          },
          releaseForReuse() {
            activeLock.release();
          },
        };
      } catch (err) {
        await cleanupStaleProcesses(proc?.pid);
        snapshotStore.invalidate('startup_failure');
        const normalizedErr =
          err instanceof DevnetLifecycleError
            ? err
            : new DevnetLifecycleError(
                earlyExitCode ? 'PROCESS_EXITED' : 'STARTUP_TIMEOUT',
                err instanceof Error ? err.message : String(err),
                true
              );

        const canRetry = normalizedErr.infrastructureRetryable && retriesRemaining > 0;
        attempts.push({
          attempt,
          outcome: 'failed',
          code: normalizedErr.code,
          diagnosis: normalizedErr.diagnosis,
          cleanedUp: true,
        });
        if (canRetry) {
          retriesRemaining--;
          continue;
        }
        lock.release();
        throw normalizedErr;
      }
    }
  }

  // Runs suiteFn at most once once devnet is ready (never repeats full suite on test error).
  async function runScoped<T>(
    options: StartDevnetOptions & { readonly retainHealthyBetweenBookings?: boolean },
    suiteFn: (handle: RunningDevnetHandle) => Promise<T>
  ): Promise<T> {
    const handle = await start(options);
    let suitePassed = false;
    try {
      const result = await suiteFn(handle);
      suitePassed = true;
      return result;
    } finally {
      if (suitePassed && options.retainHealthyBetweenBookings) {
        handle.releaseForReuse();
      } else {
        await handle.teardown();
      }
    }
  }

  return {
    start,
    runScoped,
    snapshotStore,
    cleanupStaleProcesses,
  };
}

export type BatchGroup = 'S1' | 'S2';

export const BATCH_GROUP_GATES: Readonly<Record<BatchGroup, readonly string[]>> = Object.freeze({
  S1: Object.freeze(['M03', 'M04', 'M05', 'M06', 'M07']),
  S2: Object.freeze(['M09', 'M10', 'M11', 'M12']),
});

export const BATCH_GATE_OWNERS: Readonly<Record<string, string>> = Object.freeze({
  M03: 'W01',
  M04: 'W02',
  M05: 'W05',
  M06: 'W03',
  M07: 'W04',
  M09: 'W06',
  M10: 'W07',
  M11: 'W08',
  M12: 'W08',
});

export type BatchUtxoState = {
  readonly ref: string;
  readonly address: string;
  readonly lovelace: string;
  readonly assets?: Readonly<Record<string, string>>;
};

export type GateEvidenceRecord = {
  readonly group: BatchGroup;
  readonly gate: string;
  readonly owner: string;
  readonly caseIds: readonly string[];
  readonly txIds: readonly string[];
  readonly consumedRefs: readonly string[];
  readonly beforeUtxos: readonly BatchUtxoState[];
  readonly afterUtxos: readonly BatchUtxoState[];
  readonly units: Readonly<Record<string, string>>;
  readonly point: {
    readonly slot: string;
    readonly block: string;
  };
  readonly witnessed: boolean;
  readonly notes?: string;
};

export type BatchSeededFixture = {
  readonly seedDigest: string;
  readonly genesisHash: string;
  readonly fundedRefs: readonly string[];
};

const CASE_ID_RE = /^C-(?:FIX|GAP|V2|BIZ|P0|WP|INV)-\d{2}$/;
const INTEGER_STR_RE = /^(0|[1-9][0-9]{0,18})$/;

function sortCanonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortCanonicalValue);
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = sortCanonicalValue(obj[key]);
    }
    return out;
  }
  return value;
}

export function computeSeedDigest(fixture: Record<string, unknown>): string {
  const canonical = JSON.stringify(sortCanonicalValue(fixture));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function assertValidBookingMeta(
  group: BatchGroup,
  gate: string,
  owner: string,
  caseIds: readonly string[]
): void {
  if (group !== 'S1' && group !== 'S2') {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Unsupported devnet batch group: ${String(group)}`);
  }
  const allowedGates = BATCH_GROUP_GATES[group];
  if (!allowedGates.includes(gate)) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Gate ${gate} does not belong to batch group ${group}`);
  }
  if (BATCH_GATE_OWNERS[gate] !== owner) {
    throw new DevnetLifecycleError(
      'INVALID_CONFIG',
      `Gate ${gate} owner mismatch: expected ${BATCH_GATE_OWNERS[gate]}, got ${owner}`
    );
  }
  if (!Array.isArray(caseIds) || caseIds.length === 0) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Gate ${gate} must list covered C-* caseIds`);
  }
  for (const cid of caseIds) {
    if (!CASE_ID_RE.test(cid)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid requirement case ID ${cid}`);
    }
  }
}

function validateBatchUtxoList(
  utxos: readonly BatchUtxoState[],
  label: string,
  gate: string
): Set<string> {
  const refs = new Set<string>();
  for (const u of utxos) {
    if (!OUTREF_RE.test(u.ref) || !INTEGER_STR_RE.test(u.lovelace)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid ${label} entry in ${gate}`);
    }
    if (u.assets) {
      for (const [assetId, qty] of Object.entries(u.assets)) {
        if (!assetId || typeof qty !== 'string' || !INTEGER_STR_RE.test(qty)) {
          throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid ${label} asset in ${gate}`);
        }
      }
    }
    refs.add(u.ref);
  }
  return refs;
}

export function validateGateEvidence(record: GateEvidenceRecord): GateEvidenceRecord {
  assertValidBookingMeta(record.group, record.gate, record.owner, record.caseIds);
  if (!Array.isArray(record.txIds) || record.txIds.length === 0) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Gate ${record.gate} evidence requires at least one txId`);
  }
  for (const txId of record.txIds) {
    if (!HEX_64_RE.test(txId)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid txId in ${record.gate} evidence: ${txId}`);
    }
  }
  if (!Array.isArray(record.consumedRefs) || record.consumedRefs.length === 0) {
    throw new DevnetLifecycleError(
      'INVALID_CONFIG',
      `Gate ${record.gate} evidence requires consumedRefs proving real UTxO consumption`
    );
  }
  for (const ref of record.consumedRefs) {
    if (!OUTREF_RE.test(ref)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid consumedRef ${ref}`);
    }
  }
  if (!Array.isArray(record.beforeUtxos) || !Array.isArray(record.afterUtxos)) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Gate ${record.gate} must include beforeUtxos and afterUtxos`);
  }
  const beforeRefs = validateBatchUtxoList(record.beforeUtxos, 'beforeUtxos', record.gate);
  const afterRefs = validateBatchUtxoList(record.afterUtxos, 'afterUtxos', record.gate);
  for (const consumed of record.consumedRefs) {
    if (!beforeRefs.has(consumed)) {
      throw new DevnetLifecycleError(
        'INVALID_CONFIG',
        `Consumed UTxO ${consumed} missing from beforeUtxos in ${record.gate}`
      );
    }
    if (afterRefs.has(consumed)) {
      throw new DevnetLifecycleError(
        'INVALID_CONFIG',
        `Consumed UTxO ${consumed} still present in afterUtxos in ${record.gate}`
      );
    }
  }
  if (!record.units || typeof record.units !== 'object' || Object.keys(record.units).length === 0) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Gate ${record.gate} evidence requires asset/unit totals`);
  }
  for (const [unit, qty] of Object.entries(record.units)) {
    if (!unit || !INTEGER_STR_RE.test(qty)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid unit quantity ${unit}=${qty} in ${record.gate}`);
    }
  }
  if (!record.point || !INTEGER_STR_RE.test(record.point.slot) || !HEX_64_RE.test(record.point.block)) {
    throw new DevnetLifecycleError('INVALID_CONFIG', `Invalid chain point in ${record.gate} evidence`);
  }
  if (record.witnessed !== true) {
    throw new DevnetLifecycleError(
      'INVALID_CONFIG',
      `Gate ${record.gate} evidence must confirm accepted witnesses (witnessed === true)`
    );
  }
  return record;
}

export type GateBookingInput = {
  readonly group: BatchGroup;
  readonly gate: string;
  readonly owner: string;
  readonly caseIds: readonly string[];
  readonly requiredFundedRefs?: readonly string[];
  readonly run: (handle: RunningDevnetHandle) => Promise<GateEvidenceRecord>;
};

export type GateBookingResult = {
  readonly bookingId: string;
  readonly group: BatchGroup;
  readonly gate: string;
  readonly owner: string;
  readonly mode: 'started' | 'reused';
  readonly attempts: readonly StartupAttemptRecord[];
  readonly evidence: GateEvidenceRecord;
  readonly retainedHealthy: boolean;
};

export type BatchRunReport = {
  readonly group: BatchGroup;
  readonly startsUsed: number;
  readonly reusesUsed: number;
  readonly results: readonly GateBookingResult[];
  readonly teardownCompleted: boolean;
};

export function createDevnetBatchHarness(config: YaciLifecycleConfig) {
  const lifecycle = createYaciLifecycle(config);

  async function runBooking(
    booking: GateBookingInput,
    seedFixture: BatchSeededFixture,
    options: { readonly retainHealthyBetweenBookings?: boolean; readonly reuseIfHealthy?: boolean } = {}
  ): Promise<GateBookingResult> {
    assertValidBookingMeta(booking.group, booking.gate, booking.owner, booking.caseIds);
    if (!HEX_64_RE.test(seedFixture.genesisHash) || !HEX_64_RE.test(seedFixture.seedDigest)) {
      throw new DevnetLifecycleError('INVALID_CONFIG', 'Seed fixture genesisHash and seedDigest must be 32-byte hex');
    }

    const bookingId = `${booking.group}-${booking.gate}`;
    const fundedRefs = booking.requiredFundedRefs ?? seedFixture.fundedRefs;
    const retainHealthy = options.retainHealthyBetweenBookings ?? false;

    const handle = await lifecycle.start({
      bookingId,
      seedDigest: seedFixture.seedDigest,
      reuseIfHealthy: options.reuseIfHealthy ?? true,
      requiredFundedRefs: fundedRefs,
    });

    let completed = false;
    try {
      if (handle.mode === 'started') {
        handle.saveSeededSnapshot({
          genesisHash: seedFixture.genesisHash,
          seedDigest: seedFixture.seedDigest,
          fundedRefs,
        });
      }

      const rawEvidence = await booking.run(handle);
      const evidence = validateGateEvidence(rawEvidence);
      if (evidence.group !== booking.group || evidence.gate !== booking.gate || evidence.owner !== booking.owner) {
        throw new DevnetLifecycleError(
          'INVALID_CONFIG',
          `Gate ${bookingId} returned mismatched evidence metadata`
        );
      }
      const covered = new Set(evidence.caseIds);
      for (const expectedCase of booking.caseIds) {
        if (!covered.has(expectedCase)) {
          throw new DevnetLifecycleError(
            'INVALID_CONFIG',
            `Gate ${bookingId} evidence missing required case ${expectedCase}`
          );
        }
      }

      completed = true;
      return {
        bookingId,
        group: booking.group,
        gate: booking.gate,
        owner: booking.owner,
        mode: handle.mode,
        attempts: handle.attempts,
        evidence,
        retainedHealthy: retainHealthy,
      };
    } finally {
      if (completed && retainHealthy) {
        handle.releaseForReuse();
      } else {
        await handle.teardown();
      }
    }
  }

  async function runBatch(input: {
    readonly group: BatchGroup;
    readonly seedFixture: BatchSeededFixture;
    readonly bookings: readonly GateBookingInput[];
  }): Promise<BatchRunReport> {
    if (input.bookings.length === 0) {
      throw new DevnetLifecycleError('INVALID_CONFIG', `Batch ${input.group} requires at least one gate booking`);
    }
    const seenGates = new Set<string>();
    for (const booking of input.bookings) {
      if (booking.group !== input.group) {
        throw new DevnetLifecycleError(
          'INVALID_CONFIG',
          `Booking ${booking.gate} group ${booking.group} does not match batch ${input.group}`
        );
      }
      if (seenGates.has(booking.gate)) {
        throw new DevnetLifecycleError('INVALID_CONFIG', `Duplicate booking for gate ${booking.gate}`);
      }
      seenGates.add(booking.gate);
      assertValidBookingMeta(booking.group, booking.gate, booking.owner, booking.caseIds);
    }

    const results: GateBookingResult[] = [];
    let startsUsed = 0;
    let reusesUsed = 0;

    for (let i = 0; i < input.bookings.length; i++) {
      const booking = input.bookings[i];
      const isLast = i === input.bookings.length - 1;
      const result = await runBooking(booking, input.seedFixture, {
        reuseIfHealthy: true,
        retainHealthyBetweenBookings: !isLast,
      });
      if (result.mode === 'started') {
        startsUsed++;
      } else {
        reusesUsed++;
      }
      results.push(result);
    }

    return {
      group: input.group,
      startsUsed,
      reusesUsed,
      results,
      teardownCompleted: true,
    };
  }

  return {
    lifecycle,
    runBooking,
    runBatch,
  };
}
