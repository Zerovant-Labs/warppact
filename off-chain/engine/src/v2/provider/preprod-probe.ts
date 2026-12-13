import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_KOIOS_PREPROD_URL,
  DEFAULT_MAX_STALE_MS,
  DEFAULT_READINESS_CACHE_MAX_AGE_MS,
  DEFAULT_READINESS_TIMEOUT_MS,
  LEGACY_BLOCKFROST_PREPROD_URL,
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  ProviderV2Error,
  computeGenesisDigest,
  createBlockfrostV2Adapter,
  createDualObserverProvider,
  createKoiosV2Adapter,
  createProviderReadiness,
  evaluateProviderMigration,
  scrubProviderSecret,
  type CheckpointAnchor,
  type IdentitySnapshot,
  type MigrationStatus,
  type ProviderReasonCode,
  type ProviderUtxo,
  type ReadinessSnapshot,
  type TipAgreementResult,
} from './index.ts';

export const PREPROD_DEFAULT_PROBE_ADDRESS =
  'addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t';

export type ProbeEnv = Readonly<Record<string, string | undefined>>;

export type PreprodProbeOptions = {
  readonly help?: boolean;
  readonly env?: ProbeEnv;
  readonly blockfrostUrl?: string;
  readonly koiosUrl?: string;
  readonly probeAddress?: string;
  readonly asset?: string;
  readonly outref?: string;
  readonly allowLegacyEndpoint?: boolean;
  readonly sunsetAtMs?: string | null;
  readonly useCheckpoint?: boolean;
  readonly maxStaleMs?: number;
  readonly fetch?: typeof globalThis.fetch;
  readonly clock?: () => bigint;
  readonly nowMs?: () => number;
};

export type ProbeUtxoSummary = {
  readonly ref: string;
  readonly lovelace: string;
  readonly assetCount: number;
  readonly hasInlineDatum: boolean;
  readonly datumHash: string | null;
};

export type PreprodProbeReport = {
  readonly ok: boolean;
  readonly readOnly: true;
  readonly network: 'preprod';
  readonly checkedAtMs: string;
  readonly checkedAtIso: string;
  readonly expectedGenesisHash: string;
  readonly expectedGenesisDigest: string;
  readonly probeAddress: string;
  readonly migration: MigrationStatus;
  readonly identity: {
    readonly blockfrost: IdentitySnapshot | null;
    readonly koios: IdentitySnapshot | null;
    readonly genesisMatch: boolean;
    readonly blockfrostGenesisDigest: string | null;
    readonly koiosGenesisDigest: string | null;
  };
  readonly tipComparison: {
    readonly agreed: boolean;
    readonly stale: boolean;
    readonly confidence: TipAgreementResult['confidence'] | null;
    readonly slotDiff: string | null;
    readonly maxTipAgeMs: string | null;
    readonly primaryTip: TipAgreementResult['primaryTip'] | null;
    readonly observerTip: TipAgreementResult['observerTip'] | null;
    readonly reasonCode: ProviderReasonCode | null;
  };
  readonly utxoComparison: {
    readonly agreed: boolean;
    readonly primaryCount: number;
    readonly observerCount: number;
    readonly samplePrimary: readonly ProbeUtxoSummary[];
    readonly sampleObserver: readonly ProbeUtxoSummary[];
    readonly resolvedOutref: ProbeUtxoSummary | null;
    readonly reasonCode: ProviderReasonCode | null;
  };
  readonly readiness: ReadinessSnapshot | null;
  readonly reasonCode: ProviderReasonCode | null;
  readonly errors: readonly string[];
};

function summarizeUtxos(utxos: readonly ProviderUtxo[], limit = 10): readonly ProbeUtxoSummary[] {
  return utxos.slice(0, limit).map(u => ({
    ref: u.ref,
    lovelace: u.lovelace,
    assetCount: Object.keys(u.assets).length,
    hasInlineDatum: u.inlineDatumHex !== null,
    datumHash: u.datumHash,
  }));
}

export function parseProbeCliArgs(
  argv: readonly string[],
  env: ProbeEnv = process.env
): PreprodProbeOptions {
  let blockfrostUrl = env.WP_BLOCKFROST_PREPROD_URL?.trim() || LEGACY_BLOCKFROST_PREPROD_URL;
  let koiosUrl = env.WP_KOIOS_PREPROD_URL?.trim() || DEFAULT_KOIOS_PREPROD_URL;
  let probeAddress = env.WP_PROBE_ADDRESS?.trim() || PREPROD_DEFAULT_PROBE_ADDRESS;
  let asset: string | undefined;
  let outref: string | undefined;
  let allowLegacyEndpoint: boolean | undefined;
  let useCheckpoint = true;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--address' && i + 1 < argv.length) {
      probeAddress = argv[++i];
    } else if (arg === '--asset' && i + 1 < argv.length) {
      asset = argv[++i];
    } else if (arg === '--outref' && i + 1 < argv.length) {
      outref = argv[++i];
    } else if (arg === '--blockfrost-url' && i + 1 < argv.length) {
      blockfrostUrl = argv[++i];
    } else if (arg === '--koios-url' && i + 1 < argv.length) {
      koiosUrl = argv[++i];
    } else if (arg === '--allow-legacy') {
      allowLegacyEndpoint = true;
    } else if (arg === '--disallow-legacy') {
      allowLegacyEndpoint = false;
    } else if (arg === '--no-checkpoint') {
      useCheckpoint = false;
    } else if (arg === '--json') {
      continue;
    } else {
      throw new ProviderV2Error('INVALID', 'INVALID_INPUT', `Unknown CLI argument: ${arg}`);
    }
  }

  return {
    help,
    env,
    blockfrostUrl,
    koiosUrl,
    probeAddress,
    asset,
    outref,
    allowLegacyEndpoint,
    useCheckpoint,
  };
}

export async function runPreprodProbe(options: PreprodProbeOptions = {}): Promise<PreprodProbeReport> {
  const env = options.env ?? process.env;
  const projectId = env.BLOCKFROST_PROJECT_ID?.trim() || undefined;
  const koiosToken = env.WP_KOIOS_BEARER_TOKEN?.trim() || undefined;
  const secrets = [projectId, koiosToken];

  const clock = options.clock ?? (() => BigInt(Date.now()));
  const nowBig = clock();
  const checkedAtIso = new Date(Number(nowBig)).toISOString();

  const blockfrostUrl =
    options.blockfrostUrl ?? env.WP_BLOCKFROST_PREPROD_URL?.trim() ?? LEGACY_BLOCKFROST_PREPROD_URL;
  const koiosUrl = options.koiosUrl ?? env.WP_KOIOS_PREPROD_URL?.trim() ?? DEFAULT_KOIOS_PREPROD_URL;
  const probeAddress =
    options.probeAddress ?? env.WP_PROBE_ADDRESS?.trim() ?? PREPROD_DEFAULT_PROBE_ADDRESS;
  const checkpoint: CheckpointAnchor | undefined =
    options.useCheckpoint === false ? undefined : PREPROD_CHECKPOINT;

  const migration = evaluateProviderMigration(
    {
      kind: 'blockfrost',
      network: 'preprod',
      baseUrl: blockfrostUrl,
      allowLegacyEndpoint: options.allowLegacyEndpoint,
      sunsetAtMs: options.sunsetAtMs,
    },
    nowBig
  );

  const errors: string[] = [];
  let reasonCode: ProviderReasonCode | null = null;

  let koiosId: IdentitySnapshot | null = null;
  let bfId: IdentitySnapshot | null = null;
  let koiosAdapter: ReturnType<typeof createKoiosV2Adapter> | null = null;
  let bfAdapter: ReturnType<typeof createBlockfrostV2Adapter> | null = null;

  const safeMsg = (err: unknown): string =>
    scrubProviderSecret(err instanceof Error ? err.message : String(err), secrets);

  try {
    koiosAdapter = createKoiosV2Adapter({
      name: 'koios-preprod',
      role: 'observer',
      network: 'preprod',
      baseUrl: koiosUrl,
      bearerToken: koiosToken,
      genesisHash: PREPROD_GENESIS_HASH,
      genesis: PREPROD_GENESIS_PARAMS,
      era: PREPROD_ERA_PROFILE,
      checkpoint,
      maxStaleMs: options.maxStaleMs ?? DEFAULT_MAX_STALE_MS,
      fetch: options.fetch,
      clock,
    });
    koiosId = await koiosAdapter.verifyIdentity(nowBig);
  } catch (err) {
    if (err instanceof ProviderV2Error && reasonCode === null) {
      reasonCode = err.reasonCode;
    }
    errors.push(`koios: ${safeMsg(err)}`);
  }

  if (migration.expired) {
    reasonCode = reasonCode ?? 'PROVIDER_SUNSET';
    errors.push(
      `blockfrost: legacy Preprod endpoint past sunset (${migration.sunsetAtMs ?? 'disallowed'})`
    );
  } else {
    try {
      bfAdapter = createBlockfrostV2Adapter({
        name: migration.legacy ? 'blockfrost-preprod-legacy' : 'blockfrost-preprod',
        role: 'primary',
        network: 'preprod',
        baseUrl: blockfrostUrl,
        projectId,
        allowLegacyEndpoint: options.allowLegacyEndpoint,
        sunsetAtMs: options.sunsetAtMs,
        genesisHash: PREPROD_GENESIS_HASH,
        genesis: PREPROD_GENESIS_PARAMS,
        era: PREPROD_ERA_PROFILE,
        checkpoint,
        maxStaleMs: options.maxStaleMs ?? DEFAULT_MAX_STALE_MS,
        fetch: options.fetch,
        clock,
      });
      bfId = await bfAdapter.verifyIdentity(nowBig);
    } catch (err) {
      if (err instanceof ProviderV2Error && reasonCode === null) {
        reasonCode = err.reasonCode;
      }
      errors.push(`blockfrost: ${safeMsg(err)}`);
    }
  }

  const bfDigest = bfId ? computeGenesisDigest(bfId.genesis) : null;
  const koiosDigest = koiosId ? computeGenesisDigest(koiosId.genesis) : null;
  const genesisMatch =
    bfId !== null &&
    koiosId !== null &&
    bfId.genesisHash === PREPROD_GENESIS_HASH &&
    koiosId.genesisHash === PREPROD_GENESIS_HASH &&
    bfDigest === PREPROD_GENESIS_DIGEST &&
    koiosDigest === PREPROD_GENESIS_DIGEST;

  let tipComparison: PreprodProbeReport['tipComparison'] = {
    agreed: false,
    stale: true,
    confidence: null,
    slotDiff: null,
    maxTipAgeMs: null,
    primaryTip: null,
    observerTip: null,
    reasonCode,
  };

  let utxoComparison: PreprodProbeReport['utxoComparison'] = {
    agreed: false,
    primaryCount: 0,
    observerCount: 0,
    samplePrimary: [],
    sampleObserver: [],
    resolvedOutref: null,
    reasonCode,
  };

  let readiness: ReadinessSnapshot | null = null;

  if (bfAdapter && koiosAdapter && bfId && koiosId && genesisMatch) {
    try {
      const dual = createDualObserverProvider({
        primary: bfAdapter,
        observer: koiosAdapter,
        expectedNetwork: 'preprod',
        expectedGenesisHash: PREPROD_GENESIS_HASH,
        maxStaleMs: options.maxStaleMs ?? DEFAULT_MAX_STALE_MS,
        clock,
      });

      const agreement = await dual.verifyAgreement(nowBig);
      const pSlot = BigInt(agreement.primaryTip.point.slot);
      const oSlot = BigInt(agreement.observerTip.point.slot);
      const slotDiff = (pSlot >= oSlot ? pSlot - oSlot : oSlot - pSlot).toString();

      tipComparison = {
        agreed: agreement.agreed,
        stale: agreement.stale,
        confidence: agreement.confidence,
        slotDiff,
        maxTipAgeMs: agreement.maxTipAgeMs,
        primaryTip: agreement.primaryTip,
        observerTip: agreement.observerTip,
        reasonCode: agreement.reasonCode,
      };
      if (!agreement.agreed && reasonCode === null) {
        reasonCode = agreement.reasonCode ?? 'TIP_MISMATCH';
      }

      const utxos = await dual.getVerifiedUtxos(probeAddress, options.asset, {
        strictWrite: false,
        nowMs: nowBig,
      });

      let resolvedOutref: ProbeUtxoSummary | null = null;
      if (options.outref) {
        const resolved = await dual.resolveVerifiedUtxos([options.outref], {
          strictWrite: false,
          nowMs: nowBig,
        });
        if (resolved.length === 1) {
          resolvedOutref = summarizeUtxos(resolved, 1)[0];
        }
      }

      utxoComparison = {
        agreed: utxos.agreed,
        primaryCount: utxos.utxos.length,
        observerCount: utxos.observerUtxos.length,
        samplePrimary: summarizeUtxos(utxos.utxos),
        sampleObserver: summarizeUtxos(utxos.observerUtxos),
        resolvedOutref,
        reasonCode: utxos.reasonCode,
      };
      if (!utxos.agreed && reasonCode === null) {
        reasonCode = utxos.reasonCode ?? 'UTXO_MISMATCH';
      }

      const guard = createProviderReadiness({
        expectedGenesisHash: PREPROD_GENESIS_HASH,
        timeoutMs: DEFAULT_READINESS_TIMEOUT_MS,
        maxCacheAgeMs: DEFAULT_READINESS_CACHE_MAX_AGE_MS,
        nowMs: options.nowMs,
        wallClockMs: clock,
        probe: async () => {
          const h = await dual.health(clock());
          return {
            ready: h.ready,
            genesisHash: h.genesisHash,
            reasonCode: h.reasonCode,
          };
        },
        writeCheck: checkNowMs => dual.assertWriteSafe(checkNowMs),
      });
      readiness = await guard.checkReadiness();
    } catch (err) {
      if (err instanceof ProviderV2Error && reasonCode === null) {
        reasonCode = err.reasonCode;
      }
      errors.push(`dual: ${safeMsg(err)}`);
    }
  }

  const ok =
    errors.length === 0 &&
    genesisMatch &&
    tipComparison.agreed &&
    !tipComparison.stale &&
    utxoComparison.agreed &&
    readiness?.ready === true;

  return {
    ok,
    readOnly: true,
    network: 'preprod',
    checkedAtMs: nowBig.toString(),
    checkedAtIso,
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    expectedGenesisDigest: PREPROD_GENESIS_DIGEST,
    probeAddress,
    migration,
    identity: {
      blockfrost: bfId,
      koios: koiosId,
      genesisMatch,
      blockfrostGenesisDigest: bfDigest,
      koiosGenesisDigest: koiosDigest,
    },
    tipComparison,
    utxoComparison,
    readiness,
    reasonCode: ok ? null : (reasonCode ?? 'PROVIDER_UNAVAILABLE'),
    errors,
  };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: ProbeEnv = process.env,
  io: {
    readonly writeOut?: (text: string) => void;
    readonly writeErr?: (text: string) => void;
    readonly fetch?: typeof globalThis.fetch;
  } = {}
): Promise<number> {
  const writeOut = io.writeOut ?? (text => process.stdout.write(`${text}\n`));
  const writeErr = io.writeErr ?? (text => process.stderr.write(`${text}\n`));
  const secrets = [env.BLOCKFROST_PROJECT_ID, env.WP_KOIOS_BEARER_TOKEN];

  try {
    const opts = parseProbeCliArgs(argv, env);
    if (opts.help) {
      writeOut(
        [
          'Usage: node off-chain/engine/src/v2/provider/preprod-probe.ts [options]',
          'Reads BLOCKFROST_PROJECT_ID from process.env at runtime (read-only).',
          'Options: --address <bech32> --asset <unit> --outref <tx#idx> --blockfrost-url <url> --koios-url <url> --allow-legacy --disallow-legacy --no-checkpoint --json',
        ].join('\n')
      );
      return 0;
    }
    const report = await runPreprodProbe({ ...opts, fetch: io.fetch });
    writeOut(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  } catch (err) {
    const msg = scrubProviderSecret(err instanceof Error ? err.message : String(err), secrets);
    const code = err instanceof ProviderV2Error ? err.reasonCode : 'INVALID_INPUT';
    writeErr(JSON.stringify({ ok: false, reasonCode: code, error: msg }));
    return 1;
  }
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isDirectEntry()) {
  const exitCode = await main();
  process.exitCode = exitCode;
}
