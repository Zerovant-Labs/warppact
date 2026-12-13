// V2 Gateway live wiring and CLI entrypoint matching deploy/v2/compose.yaml.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Engine, Organization, Policy, Point, Read, Scope } from '@warppact/contracts-v2';
import {
  createPolicy,
  createPolicyForVault,
  policy as defaultM04BPolicy,
} from '../../../../on-chain/lib/v2/policy/index.ts';
import {
  DEFAULT_KOIOS_PREPROD_URL,
  DEMETER_BLOCKFROST_PREPROD_URL,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  ProviderV2Error,
  createDualObserverProvider,
  createKoiosV2Adapter,
  createPreprodProviderRuntime,
  createProviderReadiness,
  type DualObserverConfig,
  type PreprodProviderProfileConfig,
  type ProviderAdapter,
  type ProviderNetwork,
} from '../../../engine/src/v2/provider/index.ts';
import {
  createEd25519DigestSigner,
  createLiveSettlementEngine,
} from '../../../engine/src/v2/settlement/index.ts';
import {
  OrgError,
  createOrganizationPort,
  createSqlitePgDriver,
  deriveAgentScope,
  deriveHmacKeys,
  listVaults,
  type DbAdapter,
  type OrgPortOptions,
} from '../../../org/src/base/index.ts';
import { createLiveDelegatePool } from './delegate-pool.ts';
import { decryptAndRegisterDelegateKeystore } from './keystore.ts';
import { deriveSealingKeyFromSecretMaterial } from './seal-keystore.ts';
import { createDbVaultScriptRegistry } from './vault-scripts.ts';
import {
  GatewayFailure,
  createGatewayRuntimeV2,
  createIsolatedSignerAdapter,
  createSealedKeyCustody,
  type AuthenticatedCaller,
  type CallerAuthPort,
  type GatewayRuntimeV2,
  type GatewayRuntimeV2Options,
  type SignerPort,
  type VaultDirectoryPort,
  type VaultManifest,
  type VaultType,
} from './index.ts';

export type M04BPolicyWiring = {
  readonly policy: Policy;
  readonly createPolicy: typeof createPolicy;
  readonly policyForVault: (s: Scope) => Policy;
};

export function createM04BPolicyWiring(): M04BPolicyWiring {
  const vaultFactory = createPolicyForVault();
  return {
    policy: defaultM04BPolicy,
    createPolicy,
    policyForVault: (s: Scope) => vaultFactory({ account: s.account }),
  };
}

export type M02BObserverOptions = {
  readonly primary: ProviderAdapter;
  readonly observer: ProviderAdapter;
  readonly expectedNetwork: DualObserverConfig['expectedNetwork'];
  readonly expectedGenesisHash?: string;
  readonly maxStaleMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly maxTipSlotSkew?: string;
  readonly minConfirmations?: string;
  readonly readinessTimeoutMs?: number;
  readonly readinessCacheMaxAgeMs?: number;
  readonly signerStatus?: (() => Promise<{ readonly state: string }>) | null;
  readonly clock?: () => bigint;
  readonly nowMs?: () => number;
  readonly readState: (s: Scope) => Promise<Read>;
};

export type M02BObserverPort = {
  readonly dual: ReturnType<typeof createDualObserverProvider>;
  readonly readiness: ReturnType<typeof createProviderReadiness>;
  readonly independentObserver: Pick<Engine, 'read' | 'observe'>;
  readonly readinessCheck: () => Promise<{ readonly ready: boolean; readonly reason?: string }>;
};

export function createM02BObserverPort(options: M02BObserverOptions): M02BObserverPort {
  const expectedGenesisHash = options.expectedGenesisHash ?? PREPROD_GENESIS_HASH;
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const dual = createDualObserverProvider({
    primary: options.primary,
    observer: options.observer,
    expectedNetwork: options.expectedNetwork,
    expectedGenesisHash,
    maxStaleMs: options.maxStaleMs,
    maxFutureSkewMs: options.maxFutureSkewMs,
    maxTipSlotSkew: options.maxTipSlotSkew,
    minConfirmations: options.minConfirmations,
    clock,
  });

  const readiness = createProviderReadiness({
    expectedGenesisHash,
    timeoutMs: options.readinessTimeoutMs,
    maxCacheAgeMs: options.readinessCacheMaxAgeMs,
    signerStatus: options.signerStatus,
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
    writeCheck: (nowWallMs) => dual.assertWriteSafe(nowWallMs),
  });

  return attachObserverPorts(dual, readiness, options.readState, clock);
}

export function createM02BPreprodObserverPort(
  config: PreprodProviderProfileConfig & { readonly readState: (s: Scope) => Promise<Read> }
): M02BObserverPort & { readonly runtime: ReturnType<typeof createPreprodProviderRuntime> } {
  const { readState, ...providerConfig } = config;
  const runtime = createPreprodProviderRuntime(providerConfig);
  const clock = config.clock ?? (() => BigInt(Date.now()));
  const attached = attachObserverPorts(runtime.dual, runtime.readiness, readState, clock);
  return {
    ...attached,
    runtime,
  };
}

function attachObserverPorts(
  dual: ReturnType<typeof createDualObserverProvider>,
  readiness: ReturnType<typeof createProviderReadiness>,
  readState: (s: Scope) => Promise<Read>,
  clock: () => bigint
): M02BObserverPort {
  const independentObserver: Pick<Engine, 'read' | 'observe'> = {
    async read(s: Scope): Promise<Read> {
      const [agreement, baseRead] = await Promise.all([dual.verifyAgreement(clock()), readState(s)]);
      const agreed = agreement.agreed && !agreement.stale;
      return {
        state: baseRead.state,
        ref: baseRead.ref,
        point: agreement.primaryTip.point,
        confidence: agreed ? baseRead.confidence : 'stale',
      };
    },
    async observe(tx: string): Promise<Point | null> {
      const confirmed = await dual.observeConfirmedTx(tx, undefined, undefined, clock());
      if (confirmed.status !== 'confirmed' || !confirmed.agreed) {
        return null;
      }
      return {
        slot: confirmed.observer.txSlot ?? confirmed.point.slot,
        block: confirmed.observer.txBlock ?? confirmed.point.block,
      };
    },
  };

  const readinessCheck = async (): Promise<{ readonly ready: boolean; readonly reason?: string }> => {
    const snap = await readiness.checkReadiness();
    return snap.reasonCode ? { ready: snap.ready, reason: snap.reasonCode } : { ready: snap.ready };
  };

  return {
    dual,
    readiness,
    independentObserver,
    readinessCheck,
  };
}

export type M08BOrgPortsOptions = {
  readonly db: DbAdapter;
  readonly pepper: Uint8Array;
  readonly cursorKey: Uint8Array;
  readonly actorUserId?: string;
  readonly clock?: () => bigint;
  readonly requireProvisionedCredential?: boolean;
};

export type M08BOrgPorts = {
  readonly organization: Organization;
  readonly callerAuth: CallerAuthPort;
  readonly vaultDirectory: VaultDirectoryPort;
};

const CRED_ID_RE = /^Bearer wp2\.([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.[A-Za-z0-9_-]{43}$/;

function mapOrgFailure(err: unknown): GatewayFailure {
  if (err instanceof GatewayFailure) return err;
  if (err instanceof OrgError) {
    return new GatewayFailure(err.code, null, false);
  }
  return new GatewayFailure('AUTH', null, false);
}

function toVaultManifest(
  network: string,
  org: string,
  account: string,
  vaultTypeRaw: string,
  raw: Record<string, unknown>
): VaultManifest {
  const vaultType: VaultType =
    vaultTypeRaw === 'shared' || vaultTypeRaw === 'treasury' ? vaultTypeRaw : 'dedicated';
  const pointRaw = raw.point as { readonly slot?: unknown; readonly block?: unknown } | undefined;
  return {
    vaultType,
    address: typeof raw.address === 'string' ? raw.address : '00'.repeat(29),
    version: typeof raw.version === 'string' ? raw.version : '1',
    marker: typeof raw.marker === 'string' ? raw.marker : '575032',
    ownerSetHash: typeof raw.ownerSetHash === 'string' ? raw.ownerSetHash : '00'.repeat(32),
    creationTx: typeof raw.creationTx === 'string' ? raw.creationTx : '00'.repeat(32),
    point: {
      slot: typeof pointRaw?.slot === 'string' ? pointRaw.slot : '0',
      block: typeof pointRaw?.block === 'string' ? pointRaw.block : '00'.repeat(32),
    },
    account,
    network,
    org,
  };
}

export function createM08BOrgPorts(options: M08BOrgPortsOptions): M08BOrgPorts {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const orgOpts: OrgPortOptions = {
    clock,
    requireProvisionedCredential: options.requireProvisionedCredential ?? true,
  };
  const baseOrg = createOrganizationPort(options.db, orgOpts);

  const organization: Organization = {
    async authorize(s, verb) {
      try {
        return await baseOrg.authorize(s, verb);
      } catch (err) {
        throw mapOrgFailure(err);
      }
    },
    async project(s, event, version, op) {
      try {
        return await baseOrg.project(s, event, version, op);
      } catch (err) {
        throw mapOrgFailure(err);
      }
    },
  };

  const callerAuth: CallerAuthPort = {
    async authenticate(input): Promise<AuthenticatedCaller> {
      try {
        let account = input.account;
        if (!account) {
          const match = typeof input.authorization === 'string' ? CRED_ID_RE.exec(input.authorization) : null;
          if (!match) {
            throw new GatewayFailure('AUTH', null, false);
          }
          const credId = match[1];
          const row = await options.db.withTenantTx(
            { org: input.org, network: input.network },
            (tx) =>
              tx.queryOne<{ readonly account: string }>(
                `SELECT account FROM credential WHERE org_id = $1 AND network = $2 AND id = $3`,
                [input.org, input.network, credId]
              )
          );
          if (!row) {
            throw new GatewayFailure('AUTH', null, false);
          }
          account = row.account;
        }

        const auth = await deriveAgentScope(
          options.db,
          { org: input.org, network: input.network },
          account,
          input.authorization,
          options.pepper,
          clock
        );
        return {
          scope: input.account
            ? {
                network: auth.scope.network,
                org: auth.scope.org,
                principal: auth.scope.principal,
                account: auth.scope.account,
              }
            : {
                network: auth.scope.network,
                org: auth.scope.org,
                principal: auth.scope.principal,
              },
          credentialId: auth.credentialId,
          verbs: auth.verbs,
        };
      } catch (err) {
        throw mapOrgFailure(err);
      }
    },
  };

  const vaultDirectory: VaultDirectoryPort = {
    async selectVaults(input) {
      try {
        if (options.actorUserId) {
          const page = await listVaults(
            options.db,
            { org: input.org, network: input.network },
            options.actorUserId,
            options.cursorKey,
            { after: input.after, limit: input.limit }
          );
          const filtered = input.account ? page.items.filter((v) => v.account === input.account) : page.items;
          return {
            items: filtered.map((v) =>
              toVaultManifest(input.network, input.org, v.account, v.type, v.manifest)
            ),
            next: page.next ?? null,
          };
        }

        const rows = await options.db.withTenantTx(
          { org: input.org, network: input.network },
          (tx) => {
            if (input.account) {
              return tx.query<{
                readonly account: string;
                readonly vault_type: string;
                readonly manifest: string | Record<string, unknown>;
              }>(
                `SELECT account, vault_type, manifest FROM vault WHERE org_id = $1 AND network = $2 AND account = $3 ORDER BY account ASC`,
                [input.org, input.network, input.account]
              );
            }
            if (input.after) {
              return tx.query<{
                readonly account: string;
                readonly vault_type: string;
                readonly manifest: string | Record<string, unknown>;
              }>(
                `SELECT account, vault_type, manifest FROM vault WHERE org_id = $1 AND network = $2 AND account > $3 ORDER BY account ASC LIMIT $4`,
                [input.org, input.network, input.after, input.limit + 1]
              );
            }
            return tx.query<{
              readonly account: string;
              readonly vault_type: string;
              readonly manifest: string | Record<string, unknown>;
            }>(
              `SELECT account, vault_type, manifest FROM vault WHERE org_id = $1 AND network = $2 ORDER BY account ASC LIMIT $3`,
              [input.org, input.network, input.limit + 1]
            );
          }
        );

        const hasMore = !input.account && rows.length > input.limit;
        const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
        const items = pageRows.map((r) => {
          const parsed =
            typeof r.manifest === 'string'
              ? (JSON.parse(r.manifest) as Record<string, unknown>)
              : r.manifest;
          return toVaultManifest(input.network, input.org, r.account, r.vault_type, parsed);
        });
        const next = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].account : null;
        return { items, next };
      } catch (err) {
        throw mapOrgFailure(err);
      }
    },
  };

  return {
    organization,
    callerAuth,
    vaultDirectory,
  };
}

export type GatewayEnvConfig = {
  readonly network: ProviderNetwork;
  readonly genesisHash: string;
  readonly port: number;
  readonly host: string;
  readonly apiUrl: string;
  readonly observerUrl: string;
  readonly minConfirmBlocks: number;
  readonly sqliteDir: string;
  readonly apiSqlitePath: string | null;
  readonly delegateKeyFile: string | null;
  readonly sealingKeyFile: string | null;
  readonly providerKeyFile: string | null;
  readonly authHmacFile: string | null;
  readonly providerProfile: string;
  readonly koiosUrl: string | null;
  readonly blockfrostUrl: string | null;
  readonly ogmiosUrl: string | null;
  readonly kupoUrl: string | null;
  readonly allowedHosts: readonly string[];
  readonly allowEphemeralSealingKey: boolean;
};

function resolveGatewayGenesisHash(raw: string | undefined, network: ProviderNetwork): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed || trimmed === '0'.repeat(64)) {
    return network === 'preprod' ? PREPROD_GENESIS_HASH : '11'.repeat(32);
  }
  if (!/^[a-f0-9]{64}$/.test(trimmed)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  return trimmed;
}

export function parseGatewayEnvConfig(env: NodeJS.ProcessEnv = process.env): GatewayEnvConfig {
  const netRaw = (env.NETWORK ?? 'preprod').trim().toLowerCase();
  if (netRaw !== 'preprod' && netRaw !== 'devnet') {
    throw new GatewayFailure('INVALID', null, false);
  }
  const portRaw = env.WARPPACT_GATEWAY_PORT ?? '8083';
  const port = Number(portRaw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const minConfirmRaw = env.WARPPACT_MIN_CONFIRM_BLOCKS ?? '3';
  const minConfirmBlocks = Number(minConfirmRaw);
  if (!Number.isSafeInteger(minConfirmBlocks) || minConfirmBlocks < 1) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const allowedHosts = (env.WARPPACT_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
  return {
    network: netRaw,
    genesisHash: resolveGatewayGenesisHash(env.WARPPACT_GENESIS_HASH, netRaw),
    port,
    host: env.WARPPACT_GATEWAY_HOST?.trim() || '127.0.0.1',
    apiUrl: env.WARPPACT_API_URL?.trim() || 'http://127.0.0.1:8082',
    observerUrl: env.WARPPACT_OBSERVER_URL?.trim() || 'http://127.0.0.1:8091',
    minConfirmBlocks,
    sqliteDir: env.WARPPACT_SQLITE_DIR?.trim() || './data/gateway-vaults',
    apiSqlitePath: env.WARPPACT_API_SQLITE_PATH?.trim() || null,
    delegateKeyFile: env.WARPPACT_DELEGATE_KEY_FILE?.trim() || null,
    sealingKeyFile: env.WARPPACT_SEALING_KEY_FILE?.trim() || null,
    providerKeyFile: env.WARPPACT_PROVIDER_KEY_FILE?.trim() || null,
    authHmacFile: env.WARPPACT_AUTH_HMAC_FILE?.trim() || null,
    providerProfile: env.WARPPACT_PROVIDER_PROFILE?.trim() || 'koios-preprod',
    koiosUrl: env.WARPPACT_KOIOS_URL?.trim() || null,
    blockfrostUrl: env.WARPPACT_BLOCKFROST_URL?.trim() || null,
    ogmiosUrl: env.WARPPACT_OGMIOS_URL?.trim() || null,
    kupoUrl: env.WARPPACT_KUPO_URL?.trim() || null,
    allowedHosts,
    allowEphemeralSealingKey: env.WARPPACT_ALLOW_EPHEMERAL_SEALING_KEY === 'true',
  };
}

export function loadSecretFile(filePath: string): string {
  try {
    const value = readFileSync(filePath, 'utf8').trim();
    if (!value) {
      throw new GatewayFailure('AUTH', null, false);
    }
    return value;
  } catch (err) {
    if (err instanceof GatewayFailure) throw err;
    throw new GatewayFailure('AUTH', null, false);
  }
}

export type GatewayLiveRuntimeOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly engine: Engine;
  readonly organization: Organization;
  readonly signer?: SignerPort;
  readonly independentObserver?: Pick<Engine, 'read' | 'observe'> | null;
  readonly readinessCheck?: (() => Promise<{ readonly ready: boolean; readonly reason?: string }>) | null;
  readonly http?: GatewayRuntimeV2Options['http'];
  readonly sealingKey?: Buffer;
  readonly allowEphemeralSealingKey?: boolean;
  readonly requireRegisteredVault?: boolean;
  readonly clock?: () => bigint;
  readonly onSignalShutdown?: (signal: string) => void;
};

export async function startGatewayMain(options: GatewayLiveRuntimeOptions): Promise<GatewayRuntimeV2> {
  const cfg = parseGatewayEnvConfig(options.env);
  const policyWiring = createM04BPolicyWiring();

  let sealingKey = options.sealingKey;
  if (!sealingKey) {
    if (cfg.sealingKeyFile) {
      sealingKey = deriveSealingKeyFromSecretMaterial(loadSecretFile(cfg.sealingKeyFile));
    } else if (options.allowEphemeralSealingKey) {
      sealingKey = randomBytes(32);
    } else {
      throw new GatewayFailure('AUTH', null, false);
    }
  }

  let custody: ReturnType<typeof createSealedKeyCustody> | undefined;
  let signer: SignerPort;
  if (options.signer) {
    signer = options.signer;
  } else {
    custody = createSealedKeyCustody(sealingKey);
    signer = createIsolatedSignerAdapter({ custody });
  }

  const runtime = await createGatewayRuntimeV2({
    engine: options.engine,
    organization: options.organization,
    signer,
    custody,
    policy: policyWiring.policy,
    policyForVault: policyWiring.policyForVault,
    independentObserver: options.independentObserver ?? undefined,
    readinessCheck: options.readinessCheck ?? undefined,
    strictPolicyRequired: true,
    strictObserverRequired: Boolean(options.independentObserver),
    requireRegisteredVault: options.requireRegisteredVault ?? !options.http?.vaultDirectory,
    minConfirmBlocks: cfg.minConfirmBlocks,
    dataDir: cfg.sqliteDir,
    sealingKey,
    clock: options.clock,
    port: cfg.port,
    host: cfg.host,
    http: options.http,
  });

  let shuttingDown = false;
  const handleSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    void runtime
      .close()
      .then(() => {
        options.onSignalShutdown?.(signal);
      })
      .catch(() => {
        options.onSignalShutdown?.(signal);
      });
  };

  process.once('SIGTERM', handleSignal);
  process.once('SIGINT', handleSignal);

  const originalClose = runtime.close.bind(runtime);
  return {
    gateway: runtime.gateway,
    http: runtime.http,
    async close() {
      process.removeListener('SIGTERM', handleSignal);
      process.removeListener('SIGINT', handleSignal);
      await originalClose();
    },
  };
}

export async function startGatewayCli(options: {
  readonly env?: NodeJS.ProcessEnv;
  readonly onSignalShutdown?: (signal: string) => void;
} = {}): Promise<GatewayRuntimeV2 & { readonly config: GatewayEnvConfig }> {
  const env = options.env ?? process.env;
  const cfg = parseGatewayEnvConfig(env);
  mkdirSync(cfg.sqliteDir, { recursive: true, mode: 0o700 });

  const sealingKey = cfg.sealingKeyFile
    ? deriveSealingKeyFromSecretMaterial(loadSecretFile(cfg.sealingKeyFile))
    : cfg.allowEphemeralSealingKey
      ? randomBytes(32)
      : (() => {
          throw new GatewayFailure('AUTH', null, false);
        })();

  if (!cfg.authHmacFile) {
    sealingKey.fill(0);
    throw new GatewayFailure('AUTH', null, false);
  }
  if (!cfg.apiSqlitePath) {
    sealingKey.fill(0);
    throw new GatewayFailure('INVALID', null, false);
  }
  if (!cfg.delegateKeyFile) {
    sealingKey.fill(0);
    throw new GatewayFailure('AUTH', null, false);
  }

  let derivedKeys: ReturnType<typeof deriveHmacKeys>;
  try {
    derivedKeys = deriveHmacKeys(loadSecretFile(cfg.authHmacFile));
  } catch (err) {
    sealingKey.fill(0);
    throw err;
  }
  const { credentialPepper: pepper, cursorKey } = derivedKeys;
  const expectedScopeNetwork =
    cfg.network === 'preprod' ? PREPROD_GENESIS_DIGEST : '11'.repeat(32);

  const custody = createSealedKeyCustody(sealingKey);
  const orgDb = createSqlitePgDriver({ path: cfg.apiSqlitePath });

  try {
    decryptAndRegisterDelegateKeystore({
      filePath: cfg.delegateKeyFile,
      sealingKey,
      custody,
      expectedNetwork: expectedScopeNetwork,
    });

    const orgPorts = createM08BOrgPorts({
      db: orgDb,
      pepper,
      cursorKey,
      requireProvisionedCredential: true,
    });

    let providerKey: string | undefined = env.BLOCKFROST_PROJECT_ID?.trim() || undefined;
    if (!providerKey && cfg.providerKeyFile) {
      providerKey = loadSecretFile(cfg.providerKeyFile);
    }
    const koiosTokenFile = env.WARPPACT_KOIOS_TOKEN_FILE?.trim();
    const koiosToken =
      (koiosTokenFile ? loadSecretFile(koiosTokenFile) : env.WARPPACT_KOIOS_TOKEN?.trim()) || undefined;

    let engine: Engine;
    let signer: SignerPort;
    let independentObserver: Pick<Engine, 'read' | 'observe'> | null = null;
    let readinessCheck: () => Promise<{ readonly ready: boolean; readonly reason?: string }>;

    if (cfg.network === 'preprod') {
      const hasOgmiosKupo = Boolean(cfg.ogmiosUrl && cfg.kupoUrl);
      const wantsBlockfrost = cfg.providerProfile.includes('blockfrost') || Boolean(cfg.blockfrostUrl);
      const hasBlockfrost = Boolean(providerKey && wantsBlockfrost);
      const hasDualSource = hasOgmiosKupo || hasBlockfrost;

      if (cfg.providerProfile.includes('blockfrost') && !hasBlockfrost && !hasOgmiosKupo) {
        throw new GatewayFailure('AUTH', null, false);
      }

      if (hasDualSource) {
        const profileCfg: PreprodProviderProfileConfig = {
          koios: {
            baseUrl: cfg.koiosUrl ?? DEFAULT_KOIOS_PREPROD_URL,
            bearerToken: koiosToken,
          },
          ...(hasBlockfrost
            ? {
                blockfrost: {
                  baseUrl: cfg.blockfrostUrl ?? DEMETER_BLOCKFROST_PREPROD_URL,
                  projectId: providerKey,
                },
              }
            : {}),
          ...(hasOgmiosKupo
            ? {
                ogmiosKupo: {
                  ogmiosUrl: cfg.ogmiosUrl!,
                  kupoUrl: cfg.kupoUrl!,
                },
              }
            : {}),
          minConfirmations: String(cfg.minConfirmBlocks),
        };
        const runtime = createPreprodProviderRuntime(profileCfg);
        const vaultScripts = createDbVaultScriptRegistry({
          db: orgDb,
          network: 'preprod',
          expectedGenesisHash: cfg.genesisHash,
          expectedGenesisDigest: expectedScopeNetwork,
          dual: runtime.dual,
        });
        const delegatePool = createLiveDelegatePool({
          network: 'preprod',
          dual: runtime.dual,
        });
        const settlement = createLiveSettlementEngine({
          network: 'preprod',
          genesisHash: cfg.genesisHash,
          genesisDigest: expectedScopeNetwork,
          genesis: PREPROD_GENESIS_PARAMS,
          era: PREPROD_ERA_PROFILE,
          provider: runtime.primary,
          dual: runtime.dual,
          scripts: vaultScripts,
          delegatePool,
        });
        engine = settlement.engine;
        signer = createIsolatedSignerAdapter({
          custody,
          expectedNetwork: expectedScopeNetwork,
          signWithKey: (_scope, keyBytes, draft) =>
            settlement.engine.signDraft(draft, {
              role: 'delegate',
              signer: createEd25519DigestSigner(keyBytes),
            }),
        });
        const obsPort = attachObserverPorts(
          runtime.dual,
          runtime.readiness,
          (s) => engine.read(s),
          () => BigInt(Date.now()),
        );
        independentObserver = obsPort.independentObserver;
        readinessCheck = obsPort.readinessCheck;
      } else {
        const koiosAdapter = createKoiosV2Adapter({
          name: 'koios-preprod',
          role: 'observer',
          network: 'preprod',
          baseUrl: cfg.koiosUrl ?? DEFAULT_KOIOS_PREPROD_URL,
          bearerToken: koiosToken,
          genesisHash: PREPROD_GENESIS_HASH,
          genesis: PREPROD_GENESIS_PARAMS,
          era: PREPROD_ERA_PROFILE,
        });
        const vaultScripts = createDbVaultScriptRegistry({
          db: orgDb,
          network: 'preprod',
          expectedGenesisHash: cfg.genesisHash,
          expectedGenesisDigest: expectedScopeNetwork,
          provider: koiosAdapter,
        });
        const settlement = createLiveSettlementEngine({
          network: 'preprod',
          genesisHash: cfg.genesisHash,
          genesisDigest: expectedScopeNetwork,
          genesis: PREPROD_GENESIS_PARAMS,
          era: PREPROD_ERA_PROFILE,
          provider: koiosAdapter,
          scripts: vaultScripts,
        });
        const refuseSingleSourceWrite = () => {
          throw new GatewayFailure('STALE', null, true);
        };
        engine = {
          read: (s) => settlement.engine.read(s),
          observe: (tx) => settlement.engine.observe(tx),
          async build() {
            return refuseSingleSourceWrite();
          },
          async submit() {
            return refuseSingleSourceWrite();
          },
        };
        signer = createIsolatedSignerAdapter({
          custody,
          expectedNetwork: expectedScopeNetwork,
          signWithKey: () => refuseSingleSourceWrite(),
        });
        readinessCheck = async () => ({
          ready: false,
          reason: 'SINGLE_SOURCE_READ_ONLY',
        });
      }
    } else {
      const devnetUnavailable = () => {
        throw new GatewayFailure('UNKNOWN', null, true);
      };
      engine = {
        async read() {
          return devnetUnavailable();
        },
        async build() {
          return devnetUnavailable();
        },
        async submit() {
          return devnetUnavailable();
        },
        async observe() {
          return devnetUnavailable();
        },
      };
      signer = createIsolatedSignerAdapter({
        custody,
        expectedNetwork: expectedScopeNetwork,
        signWithKey: () => devnetUnavailable(),
      });
      readinessCheck = async () => ({
        ready: false,
        reason: 'DEVNET_PROVIDER_UNCONFIGURED',
      });
    }

    const allowedHosts = Array.from(
      new Set([
        '127.0.0.1',
        'localhost',
        'gateway',
        ...(cfg.port > 0 ? [`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, `gateway:${cfg.port}`] : []),
        ...cfg.allowedHosts,
      ]),
    );

    const runtime = await startGatewayMain({
      env,
      sealingKey,
      engine,
      signer,
      organization: orgPorts.organization,
      independentObserver,
      readinessCheck,
      http: {
        auth: orgPorts.callerAuth,
        vaultDirectory: orgPorts.vaultDirectory,
        allowedHosts,
      },
      onSignalShutdown: options.onSignalShutdown,
    });

    const closeRuntime = runtime.close.bind(runtime);
    return {
      gateway: runtime.gateway,
      http: runtime.http,
      config: cfg,
      async close() {
        try {
          await closeRuntime();
        } finally {
          custody.close();
          sealingKey.fill(0);
          try {
            (orgDb as { raw?: { close(): void } }).raw?.close();
          } catch {
            // Ignore close error on cleanup.
          }
        }
      },
    };
  } catch (err) {
    custody.close();
    sealingKey.fill(0);
    try {
      (orgDb as { raw?: { close(): void } }).raw?.close();
    } catch {
      // Ignore close error on cleanup.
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
  startGatewayCli({
    onSignalShutdown: () => {
      process.exitCode = 0;
    },
  })
    .then((handle) => {
      process.stdout.write(
        `${JSON.stringify({
          service: 'warppact-gateway',
          network: handle.config.network,
          genesisHash: handle.config.genesisHash,
          origin: handle.http.url,
        })}\n`
      );
    })
    .catch((err: unknown) => {
      const code =
        err instanceof GatewayFailure || err instanceof ProviderV2Error || err instanceof OrgError
          ? err.code
          : 'UNKNOWN';
      process.stderr.write(`${JSON.stringify({ error: { code } })}\n`);
      process.exitCode = 1;
    });
}
