// V2 Gateway live wiring and CLI entrypoint matching deploy/v2/compose.yaml.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Engine, Organization, Policy, Point, Read, Scope } from '@warppact/contracts-v2';
import {
  createPolicy,
  createPolicyForVault,
  policy as defaultM04BPolicy,
} from '../../../../on-chain/lib/v2/policy/index.ts';
import {
  PREPROD_GENESIS_HASH,
  createDualObserverProvider,
  createPreprodProviderRuntime,
  createProviderReadiness,
  type DualObserverConfig,
  type PreprodProviderProfileConfig,
  type ProviderAdapter,
} from '../../../engine/src/v2/provider/index.ts';
import {
  OrgError,
  createOrganizationPort,
  deriveAgentScope,
  listVaults,
  type DbAdapter,
  type OrgPortOptions,
} from '../../../org/src/base/index.ts';
import {
  GatewayFailure,
  createGatewayRuntimeV2,
  createIsolatedSignerAdapter,
  createSealedKeyCustody,
  redactSecrets,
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
  readonly network: string;
  readonly genesisHash: string;
  readonly port: number;
  readonly host: string;
  readonly apiUrl: string;
  readonly observerUrl: string;
  readonly minConfirmBlocks: number;
  readonly sqliteDir: string;
  readonly delegateKeyFile: string | null;
  readonly sealingKeyFile: string | null;
  readonly providerKeyFile: string | null;
};

export function parseGatewayEnvConfig(env: NodeJS.ProcessEnv = process.env): GatewayEnvConfig {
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
  return {
    network: env.NETWORK ?? 'preprod',
    genesisHash: env.WARPPACT_GENESIS_HASH || PREPROD_GENESIS_HASH,
    port,
    host: env.WARPPACT_GATEWAY_HOST ?? '127.0.0.1',
    apiUrl: env.WARPPACT_API_URL ?? 'http://127.0.0.1:8082',
    observerUrl: env.WARPPACT_OBSERVER_URL ?? 'http://127.0.0.1:8091',
    minConfirmBlocks,
    sqliteDir: env.WARPPACT_SQLITE_DIR ?? './data/gateway-vaults',
    delegateKeyFile: env.WARPPACT_DELEGATE_KEY_FILE ?? null,
    sealingKeyFile: env.WARPPACT_SEALING_KEY_FILE ?? null,
    providerKeyFile: env.WARPPACT_PROVIDER_KEY_FILE ?? null,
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

function deriveSealingKeyFromSecret(secret: string): Buffer {
  if (/^[a-f0-9]{64}$/i.test(secret)) {
    return Buffer.from(secret, 'hex');
  }
  return createHash('sha256').update(secret, 'utf8').digest();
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
      sealingKey = deriveSealingKeyFromSecret(loadSecretFile(cfg.sealingKeyFile));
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

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainEntrypoint()) {
  try {
    parseGatewayEnvConfig(process.env);
    throw new GatewayFailure('INVALID', null, false);
  } catch (err) {
    process.stderr.write(`${JSON.stringify(redactSecrets(err))}\n`);
    process.exitCode = 1;
  }
}
