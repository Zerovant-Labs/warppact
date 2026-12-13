import { randomUUID } from 'node:crypto';
import {
  action as encodeActionCodec,
  amount as parseAmount,
  asset as parseAsset,
  pool as parsePool,
  preview as parsePreview,
} from '@warppact/contracts-v2';
import type { Action, Draft, Operation, Organization, Pool, Read } from '@warppact/contracts-v2';
import type { UtxoInput } from '@meshsdk/transaction';
import {
  OrgError,
  assertAsset,
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPositiveAmount,
  assertRef,
  authorizeMember,
  canonicalJson,
  parseJsonColumn,
  rebuildVaultSnapshot,
  validateTenantScope,
} from '../../../org/src/base/index.ts';
import type {
  Asset,
  DbAdapter,
  DbSession,
  TenantScope,
  VaultSnapshotSummary,
} from '../../../org/src/base/index.ts';
import type { LiveSettlementBundle } from '../../../engine/src/v2/settlement/index.ts';
import {
  assertSafeId,
  assertVaultInTenant,
  assetKey,
  compareAscii,
  computePoolCommittedInTx,
  computeVaultAssetAvailabilityInTx,
  createLiveTreasuryExecutionDeps,
  createSettlementAllocateBuilder,
  defaultScopeForAccount,
  readLiveChainState,
  readOnePageMetadata,
  readPageMetadataByPrefix,
  sameAsset,
} from '../../../org/src/treasury/index.ts';
import type {
  AllocateBuilder,
  BudgetPoolRecord,
  DepartmentRecord,
  LiveTreasuryExecutionDepsOptions,
  SettlementAllocateBuilderOptions,
  TreasuryExecutionDeps,
  TreasuryService,
} from '../../../org/src/treasury/index.ts';
import {
  computeNullifier,
  deriveAttestorKeyHash,
  blake2b256Hex,
  signAttestation,
} from '../crypto.ts';
import type { SignedAttestation } from '../crypto.ts';
import { encodePool, isWellFormedPool } from '../codec.ts';
import { RewardsError } from '../errors.ts';
import type { RewardsFailureCode } from '../errors.ts';
import { derivePoolState } from '../rewards.ts';
import {
  buildClosePoolTx,
  buildCreatePoolTx,
  buildRedeemTx,
  buildRevokeTx,
  deriveCampaignScript,
} from './tx.ts';
import type {
  BuiltRewardsTx,
  CampaignScriptRef,
  RewardsBlueprint,
  RewardsNetworkInput,
  RewardsTxOptions,
} from './tx.ts';

const ADA_ASSET: Asset = { policy: '', name: '' };

export const CAMPAIGN_STATUSES = ['active', 'exhausted', 'closed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export type CampaignFundingSource = 'vault' | 'external';
export type CampaignRecoveryDestination = 'vault' | 'owner_external';

export interface CampaignMetadataRecord {
  readonly kind: 'campaign_pool';
  readonly poolId: string;
  readonly policyId: string;
  readonly scriptAddress: string;
  readonly account: string;
  readonly attestorVk: string;
  readonly seedTxHash: string | null;
  readonly seedOutputIndex: string | null;
  readonly budgetPoolId: string | null;
  readonly departmentId: string | null;
  readonly costCenter: string | null;
  readonly fundingSource: CampaignFundingSource;
  readonly status: CampaignStatus;
  readonly initialRemaining: string;
  readonly initialReserve: string;
  readonly claimedTotal: string;
  readonly claimCount: string;
  readonly revokedCount: string;
  readonly recoveredRemaining: string;
  readonly recoveredReserve: string;
  readonly recoveryDestination: CampaignRecoveryDestination | null;
  readonly createTx: string;
  readonly closeTx: string | null;
  readonly createdAtMs: string;
  readonly updatedAtMs: string;
  readonly version: string;
}

export interface CampaignPoolView {
  readonly account: string;
  readonly pool: Pool;
  readonly ref: string;
  readonly metadata: CampaignMetadataRecord;
}

export interface CampaignClaimView {
  readonly account: string;
  readonly poolId: string;
  readonly nullifier: string;
  readonly tx: string;
  readonly q: string;
}

export interface CampaignChainAnchor {
  readonly txHash: string;
  readonly outputIndex?: number | bigint | string;
  readonly block: string;
  readonly slot?: number | bigint | string;
  readonly parentBlock?: string;
}

export interface CreateCampaignPoolBridgeInput {
  readonly account: string;
  readonly owners: Pool['owners'];
  readonly attestorVk: string;
  readonly asset: Asset;
  readonly remaining: string | number | bigint;
  readonly end: string | number | bigint;
  readonly reserve?: string | number | bigint;
  readonly capacitySlots?: number;
  readonly budgetPoolId?: string | null;
  readonly departmentId?: string | null;
  readonly fundingSource?: CampaignFundingSource;
  readonly signerKeyHashes?: readonly string[];
  readonly blueprint?: RewardsBlueprint;
  readonly txOptions?: RewardsTxOptions;
  readonly verifyObserver?: boolean;
  readonly chain?: {
    readonly seedUtxo: UtxoInput;
    readonly fundingUtxos?: readonly UtxoInput[];
    readonly collateralUtxo?: UtxoInput;
    readonly changeAddress: string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
  };
  readonly settlement?: {
    readonly poolId?: string;
    readonly seedRef?: { readonly txHash: string; readonly outputIndex: number | bigint | string };
    readonly txHash: string;
    readonly outputIndex?: number | bigint | string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
    readonly scriptAddress?: string;
  };
}

export interface RedeemCampaignRewardInput {
  readonly account: string;
  readonly poolId: string;
  readonly attestation: {
    readonly event: string;
    readonly key: string;
    readonly q: string | number | bigint;
    readonly expiry: string | number | bigint;
    readonly signature: string;
  };
  readonly nowMs?: string | number | bigint;
  readonly validFromMs?: string | number | bigint;
  readonly validUntilMs?: string | number | bigint;
  readonly payoutAddress?: string;
  readonly payoutLovelace?: string | number | bigint;
  readonly txOptions?: RewardsTxOptions;
  readonly verifyObserver?: boolean;
  readonly chain?: {
    readonly script: CampaignScriptRef;
    readonly poolUtxo: UtxoInput;
    readonly feeUtxos: readonly UtxoInput[];
    readonly feeSignerKeyHashes?: readonly string[];
    readonly collateralUtxo: UtxoInput;
    readonly changeAddress: string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
  };
  readonly settlement?: CampaignChainAnchor;
  readonly attributeExpense?: {
    readonly opId?: string;
    readonly category?: string;
    readonly description?: string;
    readonly merchant?: string | null;
    readonly policyId?: string | null;
    readonly fee?: string;
    readonly networkFee?: string;
    readonly autoReconcile?: boolean;
  };
  readonly projectOperation?: {
    readonly principal?: string;
    readonly eventId?: string;
    readonly version?: string;
    readonly op: Operation;
  };
}

export interface RevokeCampaignNullifierInput {
  readonly account: string;
  readonly poolId: string;
  readonly hash: string;
  readonly signerKeyHashes?: readonly string[];
  readonly nowMs?: string | number | bigint;
  readonly txOptions?: RewardsTxOptions;
  readonly chain?: {
    readonly script: CampaignScriptRef;
    readonly poolUtxo: UtxoInput;
    readonly feeUtxos: readonly UtxoInput[];
    readonly feeSignerKeyHashes?: readonly string[];
    readonly collateralUtxo: UtxoInput;
    readonly changeAddress: string;
    readonly block?: string;
    readonly slot?: number | bigint | string;
  };
  readonly settlement?: {
    readonly txHash: string;
    readonly outputIndex?: number | bigint | string;
  };
}

export interface CloseCampaignPoolInput {
  readonly account: string;
  readonly poolId: string;
  readonly signerKeyHashes?: readonly string[];
  readonly recoveryDestination?: CampaignRecoveryDestination;
  readonly ownerRecoveryAddress?: string;
  readonly nowMs?: string | number | bigint;
  readonly validFromMs?: string | number | bigint;
  readonly validUntilMs?: string | number | bigint;
  readonly txOptions?: RewardsTxOptions;
  readonly verifyObserver?: boolean;
  readonly chain?: {
    readonly script: CampaignScriptRef;
    readonly poolUtxo: UtxoInput;
    readonly feeUtxos: readonly UtxoInput[];
    readonly feeSignerKeyHashes?: readonly string[];
    readonly collateralUtxo: UtxoInput;
    readonly changeAddress: string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
  };
  readonly settlement?: CampaignChainAnchor;
}

export interface CampaignConservationReport {
  readonly poolId: string;
  readonly account: string;
  readonly status: CampaignStatus;
  readonly initialRemaining: string;
  readonly claimedTotal: string;
  readonly claimRowsSum: string;
  readonly currentRemaining: string;
  readonly recoveredRemaining: string;
  readonly conserved: boolean;
  readonly claimCount: number;
  readonly usedHashesCount: number;
  readonly revokedHashesCount: number;
}

export interface CampaignAllocateBuilderOptions {
  readonly networkFee?: string;
  readonly fee?: string;
  readonly reserve?: string;
  readonly collateral?: string;
  readonly upperOffsetMs?: bigint;
  readonly customBuildDraft?: (
    read: Read,
    action: Extract<Action, { name: 'Allocate' }>,
    childAccount: string,
  ) => Promise<Draft>;
}

export interface RewardsOrganizationBridgeOptions {
  readonly db: DbAdapter;
  readonly treasuryService?: TreasuryService;
  readonly organization?: Organization;
  readonly genesis: string;
  readonly network?: RewardsNetworkInput;
  readonly txOptions?: RewardsTxOptions;
  readonly attestorKeys?: readonly string[] | Readonly<Record<string, string>>;
  readonly clock?: () => bigint;
  readonly treasuryDeps?: TreasuryExecutionDeps;
}

export interface RewardsOrganizationBridge {
  createCampaignPool(
    tenant: TenantScope,
    actorUserId: string,
    input: CreateCampaignPoolBridgeInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly builtTx: BuiltRewardsTx | null;
    readonly snapshot: VaultSnapshotSummary;
  }>;
  issueCampaignAttestation(input: {
    readonly poolId: string;
    readonly event: string;
    readonly key: string;
    readonly q: string | number | bigint;
    readonly expiry: string | number | bigint;
    readonly privateKeyHex: string;
  }): SignedAttestation;
  redeemCampaignReward(
    tenant: TenantScope,
    actorUserId: string | null,
    input: RedeemCampaignRewardInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly claim: CampaignClaimView;
    readonly builtTx: BuiltRewardsTx | null;
    readonly expenseId: string | null;
    readonly snapshot: VaultSnapshotSummary;
  }>;
  revokeCampaignNullifier(
    tenant: TenantScope,
    actorUserId: string,
    input: RevokeCampaignNullifierInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly builtTx: BuiltRewardsTx | null;
  }>;
  closeCampaignPool(
    tenant: TenantScope,
    actorUserId: string,
    input: CloseCampaignPoolInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly builtTx: BuiltRewardsTx | null;
    readonly recoveredRemaining: string;
    readonly recoveredReserve: string;
    readonly snapshot: VaultSnapshotSummary;
  }>;
  getCampaignPool(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    poolId: string,
  ): Promise<CampaignPoolView>;
  listCampaignPools(
    tenant: TenantScope,
    actorUserId: string,
    query?: { readonly account?: string; readonly status?: CampaignStatus; readonly limit?: number },
  ): Promise<readonly CampaignPoolView[]>;
  listCampaignClaims(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    poolId: string,
  ): Promise<readonly CampaignClaimView[]>;
  verifyCampaignConservation(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    poolId: string,
  ): Promise<CampaignConservationReport>;
}

function parseNonNegAmountStr(val: string | number | bigint, field: string): string {
  try {
    return assertNonNegAmount(typeof val === 'bigint' ? val.toString(10) : String(val), field);
  } catch (err) {
    throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, err instanceof Error ? err.message : String(err));
  }
}

function parsePosAmountStr(val: string | number | bigint, field: string): string {
  try {
    return assertPositiveAmount(typeof val === 'bigint' ? val.toString(10) : String(val), field);
  } catch (err) {
    throw new RewardsError('INVALID', `BAD_${field.toUpperCase()}`, err instanceof Error ? err.message : String(err));
  }
}

function formatRef(txHash: string, outputIndex: number | bigint | string | undefined): string {
  const tx = assertHex32(txHash, 'txHash');
  const idx = outputIndex === undefined ? '0' : parseNonNegAmountStr(outputIndex, 'outputIndex');
  if (BigInt(idx) > 99999n) {
    throw new RewardsError('INVALID', 'BAD_OUTPUT_INDEX', 'outputIndex exceeds 99999');
  }
  return assertRef(`${tx}#${idx}`, 'ref');
}

const VALID_REWARDS_CODES = new Set<string>([
  'INVALID',
  'AUTH',
  'SCOPE',
  'ABSENT',
  'CONFLICT',
  'POLICY',
  'STALE',
  'UNKNOWN',
]);

function rethrowMapped(err: unknown): never {
  if (err instanceof RewardsError) throw err;
  if (err instanceof OrgError) {
    throw new RewardsError(err.code, 'ORG_ERROR', err.message, {
      op: err.op,
      retryable: err.retryable,
    });
  }
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    const code = (err as { code: string }).code;
    if (VALID_REWARDS_CODES.has(code)) {
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = 'retryable' in err ? Boolean((err as { retryable?: unknown }).retryable) : false;
      throw new RewardsError(code as RewardsFailureCode, 'EXTERNAL_ERROR', msg, { retryable });
    }
  }
  throw err;
}

async function runRewardsTenantTx<T>(
  db: DbAdapter,
  tenant: TenantScope,
  work: (tx: DbSession) => Promise<T>,
): Promise<T> {
  let caughtRewardsError: RewardsError | null = null;
  try {
    return await db.withTenantTx(tenant, async (tx) => {
      try {
        return await work(tx);
      } catch (err) {
        if (err instanceof RewardsError) {
          caughtRewardsError = err;
        }
        throw err;
      }
    });
  } catch (outerErr) {
    if (caughtRewardsError !== null) {
      throw caughtRewardsError;
    }
    rethrowMapped(outerErr);
  }
}

async function ensureCanonicalBlockInTx(
  tx: DbSession,
  network: string,
  blockRaw: string,
  slotRaw: number | bigint | string,
  parentRaw?: string,
): Promise<{ readonly block: string; readonly slot: string }> {
  const block = assertHex32(blockRaw, 'block');
  const slot = parseNonNegAmountStr(slotRaw, 'slot');
  const parent = parentRaw !== undefined ? assertHex32(parentRaw, 'parentBlock') : '00'.repeat(32);

  const existing = await tx.queryOne<{ slot: string | number | bigint; canonical: boolean | number }>(
    'SELECT slot, canonical FROM block_map WHERE network = $1 AND block = $2',
    [network, block],
  );
  if (existing) {
    const isCan = existing.canonical === true || existing.canonical === 1;
    if (!isCan) {
      throw new RewardsError('CONFLICT', 'NON_CANONICAL_BLOCK', `Block ${block} is non-canonical`);
    }
    return { block, slot: String(existing.slot) };
  }

  await tx.execute(
    `INSERT INTO block_map (network, block, slot, parent, canonical)
     VALUES ($1, $2, $3, $4, TRUE)
     ON CONFLICT (network, block) DO NOTHING`,
    [network, block, BigInt(slot), parent],
  );
  return { block, slot };
}

async function readCampaignMetadataRow(
  tx: DbSession,
  tenant: TenantScope,
  poolId: string,
): Promise<{ readonly version: bigint; readonly record: CampaignMetadataRecord } | null> {
  const row = await tx.queryOne<{ version: string | number | bigint; record: string | Record<string, unknown> }>(
    `SELECT version, record FROM page_metadata
     WHERE org_id = $1 AND network = $2 AND page = 'campaigns' AND id = $3`,
    [tenant.org, tenant.network, poolId],
  );
  if (!row) return null;
  return {
    version: BigInt(row.version),
    record: parseJsonColumn<CampaignMetadataRecord>(row.record),
  };
}

async function writeCampaignMetadataCas(
  tx: DbSession,
  tenant: TenantScope,
  poolId: string,
  expectedVersion: bigint,
  record: CampaignMetadataRecord,
): Promise<string> {
  const recordJson = canonicalJson(record);
  if (expectedVersion === 0n) {
    const existing = await tx.queryOne<{ version: string | number | bigint }>(
      `SELECT version FROM page_metadata
       WHERE org_id = $1 AND network = $2 AND page = 'campaigns' AND id = $3`,
      [tenant.org, tenant.network, poolId],
    );
    if (existing) {
      throw new RewardsError('CONFLICT', 'CAMPAIGN_EXISTS', `Campaign metadata ${poolId} already exists`);
    }
    await tx.execute(
      `INSERT INTO page_metadata (org_id, network, page, id, version, record)
       VALUES ($1, $2, 'campaigns', $3, 1, $4)`,
      [tenant.org, tenant.network, poolId, recordJson],
    );
    return '1';
  }
  const nextVersion = expectedVersion + 1n;
  const updated = await tx.execute(
    `UPDATE page_metadata
     SET version = $5, record = $6
     WHERE org_id = $1 AND network = $2 AND page = 'campaigns' AND id = $3 AND version = $4`,
    [tenant.org, tenant.network, poolId, expectedVersion, nextVersion, recordJson],
  );
  if (updated !== 1) {
    throw new RewardsError('CONFLICT', 'CAMPAIGN_CAS_CONFLICT', `Campaign ${poolId} concurrent modification`);
  }
  return String(nextVersion);
}

async function insertJournalLegInTx(
  tx: DbSession,
  tenant: TenantScope,
  leg: {
    readonly account: string;
    readonly txHash: string;
    readonly outputIndex: number;
    readonly asset: Asset;
    readonly legName: string;
    readonly block: string;
    readonly q: string;
    readonly direction: 'credit' | 'debit';
    readonly category: 'allocate' | 'campaign' | 'reserve' | 'fee' | 'withdraw';
  },
): Promise<void> {
  const assetJson = canonicalJson(assertAsset(leg.asset));
  const existing = await tx.queryOne<{ block: string; q: string | number | bigint; direction: string; category: string }>(
    `SELECT block, q, direction, category FROM journal
     WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4
       AND output_index = $5 AND asset = $6 AND leg = $7 AND canonical = TRUE`,
    [tenant.org, tenant.network, leg.account, leg.txHash, leg.outputIndex, assetJson, leg.legName],
  );
  if (existing) {
    if (
      existing.block !== leg.block ||
      String(existing.q) !== leg.q ||
      existing.direction !== leg.direction ||
      existing.category !== leg.category
    ) {
      throw new RewardsError('CONFLICT', 'JOURNAL_LEG_CONFLICT', `Conflicting journal leg ${leg.legName} for ${leg.txHash}`);
    }
    return;
  }
  await tx.execute(
    `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)`,
    [
      tenant.org,
      tenant.network,
      leg.account,
      leg.txHash,
      leg.outputIndex,
      assetJson,
      leg.legName,
      leg.block,
      BigInt(leg.q),
      leg.direction,
      leg.category,
    ],
  );
}

async function listActiveCampaignRemainingForBudgetPoolInTx(
  tx: DbSession,
  tenant: TenantScope,
  budgetPoolId: string,
  asset: Asset,
): Promise<bigint> {
  const campRows = await tx.query<{ id: string; pool_record: string | Record<string, unknown> }>(
    'SELECT id, pool_record FROM campaign WHERE org_id = $1 AND network = $2 ORDER BY id ASC',
    [tenant.org, tenant.network],
  );
  const metaRows = await tx.query<{ id: string; record: string | Record<string, unknown> }>(
    `SELECT id, record FROM page_metadata
     WHERE org_id = $1 AND network = $2 AND page = 'campaigns' ORDER BY id ASC`,
    [tenant.org, tenant.network],
  );
  const metaMap = new Map(
    metaRows.map((m) => [m.id, parseJsonColumn<CampaignMetadataRecord>(m.record)]),
  );

  let committedRemaining = 0n;
  for (const row of campRows) {
    const meta = metaMap.get(row.id);
    if (!meta || meta.kind !== 'campaign_pool' || meta.budgetPoolId !== budgetPoolId) continue;
    if (meta.status === 'closed') continue;
    const poolRec = parsePool(parseJsonColumn<unknown>(row.pool_record));
    if (!sameAsset(poolRec.asset, asset)) continue;
    committedRemaining += BigInt(poolRec.remaining);
  }
  return committedRemaining;
}

export type LiveRewardsTreasuryDepsOptions = LiveTreasuryExecutionDepsOptions & {
  readonly fallbackCampaignAllocate?: CampaignAllocateBuilderOptions;
};

export function createCampaignSettlementAllocateBuilder(
  options: SettlementAllocateBuilderOptions,
): AllocateBuilder {
  return createSettlementAllocateBuilder(options);
}

export function createLiveRewardsTreasuryDeps(options: LiveRewardsTreasuryDepsOptions): {
  readonly deps: TreasuryExecutionDeps;
  readonly settlement: LiveSettlementBundle | null;
} {
  const { fallbackCampaignAllocate, ...orgOpts } = options;
  const result = createLiveTreasuryExecutionDeps(orgOpts);
  if (!result.deps.allocateBuilder && fallbackCampaignAllocate) {
    return {
      deps: {
        ...result.deps,
        allocateBuilder: createCampaignAllocateBuilder(fallbackCampaignAllocate),
      },
      settlement: result.settlement,
    };
  }
  return result;
}

async function verifyDualObserverTx(
  deps: TreasuryExecutionDeps | undefined,
  txHash: string,
  expectedBlock: string,
): Promise<void> {
  if (!deps?.engine) return;
  let observed: { readonly block: string } | null;
  try {
    observed = await deps.engine.observe(txHash);
  } catch (err) {
    rethrowMapped(err);
  }
  if (!observed || observed.block !== expectedBlock) {
    throw new RewardsError('CONFLICT', 'TX_NOT_OBSERVED', `Transaction ${txHash} not observed at block ${expectedBlock}`);
  }
  if (deps.independentObserver) {
    let obs2: { readonly block: string } | null;
    try {
      obs2 = await deps.independentObserver.observe(txHash);
    } catch (err) {
      rethrowMapped(err);
    }
    if (!obs2 || obs2.block !== observed.block) {
      throw new RewardsError(
        'STALE',
        'OBSERVER_DIVERGENCE',
        `Independent observer disagrees on inclusion of ${txHash}`,
        { retryable: true },
      );
    }
  }
}

export function createCampaignAllocateBuilder(options: CampaignAllocateBuilderOptions = {}): AllocateBuilder {
  return {
    async buildAllocate(
      read: Read,
      action: Extract<Action, { name: 'Allocate' }>,
      childAccount: string,
    ): Promise<Draft> {
      if (options.customBuildDraft) {
        return options.customBuildDraft(read, action, childAccount);
      }
      if (action.name !== 'Allocate') {
        throw new RewardsError('INVALID', 'BAD_ACTION', 'AllocateBuilder expects Allocate action');
      }
      assertKeyHex(childAccount, 'childAccount');
      assertHex32(action.datumHash, 'datumHash');
      assertAsset(action.asset);
      assertPositiveAmount(action.q, 'q');

      const validatedAction = encodeActionCodec(action);
      const bodyBytes = Uint8Array.from(Buffer.from(canonicalJson(validatedAction), 'utf8'));
      const bodyHex = Buffer.from(bodyBytes).toString('hex').toLowerCase();
      const bodyHash = blake2b256Hex(bodyBytes);
      const upper = BigInt(read.point.slot) + (options.upperOffsetMs ?? 300_000n);
      const preview = parsePreview({
        ref: read.ref,
        version: read.state.version,
        q: parseAmount(action.q),
        fee: parseAmount(options.fee ?? '0'),
        reserve: parseAmount(options.reserve ?? read.state.reserve),
        networkFee: parseAmount(options.networkFee ?? '250000'),
        attachment: '0',
        collateral: parseAmount(options.collateral ?? '5000000'),
        upper: upper.toString(10),
        digest: bodyHash,
      });
      return {
        preview,
        bodyHex,
        bodyHash,
      };
    },
  };
}

export function createRewardsOrganizationBridge(options: RewardsOrganizationBridgeOptions): RewardsOrganizationBridge {
  const genesis = assertHex32(options.genesis, 'genesis');
  const defaultClock = options.clock ?? (() => BigInt(Date.now()));
  const attestorKeyMap = new Map<string, string>();
  if (Array.isArray(options.attestorKeys)) {
    for (const pk of options.attestorKeys) {
      const cleanPk = assertHex32(pk, 'attestorKey');
      attestorKeyMap.set(deriveAttestorKeyHash(cleanPk), cleanPk);
    }
  } else if (options.attestorKeys) {
    for (const [kh, pk] of Object.entries(options.attestorKeys)) {
      const cleanKh = assertKeyHex(kh, 'attestorKeyHash');
      const cleanPk = assertHex32(pk, 'attestorKey');
      attestorKeyMap.set(cleanKh, cleanPk);
    }
  }

  return {
    async createCampaignPool(tenantInput, actorUserId, input) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        await authorizeMember(options.db, tenant, actorUserId, 'vault:write_metadata');
      } catch (err) {
        rethrowMapped(err);
      }

      const account = assertKeyHex(input.account, 'account');
      const asset = parseAsset(input.asset);
      const remaining = parsePosAmountStr(input.remaining, 'remaining');
      const end = parsePosAmountStr(input.end, 'end');
      const attestorVk = assertHex32(input.attestorVk, 'attestorVk');
      const attestorKh = deriveAttestorKeyHash(attestorVk);
      attestorKeyMap.set(attestorKh, attestorVk);

      const budgetPoolId =
        input.budgetPoolId !== undefined && input.budgetPoolId !== null
          ? assertSafeId(input.budgetPoolId, 'budgetPoolId')
          : null;
      const explicitDepartmentId =
        input.departmentId !== undefined && input.departmentId !== null
          ? assertSafeId(input.departmentId, 'departmentId')
          : null;
      const fundingSource: CampaignFundingSource = input.fundingSource ?? 'vault';

      let builtTx: BuiltRewardsTx | null = null;
      let pool: Pool;
      let policyId: string;
      let scriptAddress: string;
      let seedTxHash: string | null = null;
      let seedOutputIndex: string | null = null;
      let createTxHash: string;
      let createOutIdx = 0;
      let blockHash: string;
      let slotStr: string;
      let parentBlockHash: string | undefined;

      if (input.chain) {
        builtTx = await buildCreatePoolTx({
          blueprint: input.blueprint,
          txOptions: {
            network: options.network ?? 'preprod',
            ...options.txOptions,
            ...input.txOptions,
          },
          genesis,
          seedUtxo: input.chain.seedUtxo,
          owners: input.owners,
          attestorVk,
          asset,
          remaining,
          end,
          reserve: input.reserve,
          capacitySlots: input.capacitySlots,
          signerKeyHashes: input.signerKeyHashes,
          fundingUtxos: input.chain.fundingUtxos,
          collateralUtxo: input.chain.collateralUtxo,
          changeAddress: input.chain.changeAddress,
        });
        if (!builtTx.pool) {
          throw new RewardsError('INVALID', 'MISSING_CREATED_POOL', 'CreatePool tx produced no pool datum');
        }
        pool = builtTx.pool;
        policyId = builtTx.script.policyId;
        scriptAddress = builtTx.script.scriptAddress;
        seedTxHash = builtTx.script.seedRef.txHash;
        seedOutputIndex = String(builtTx.script.seedRef.outputIndex);
        createTxHash = builtTx.txHash;
        createOutIdx = builtTx.poolOutput?.outputIndex ?? 0;
        blockHash = assertHex32(input.chain.block, 'block');
        slotStr = parseNonNegAmountStr(input.chain.slot, 'slot');
        parentBlockHash = input.chain.parentBlock;
      } else if (input.settlement) {
        const s = input.settlement;
        createTxHash = assertHex32(s.txHash, 'txHash');
        createOutIdx = s.outputIndex === undefined ? 0 : Number(parseNonNegAmountStr(s.outputIndex, 'outputIndex'));
        blockHash = assertHex32(s.block, 'block');
        slotStr = parseNonNegAmountStr(s.slot, 'slot');
        parentBlockHash = s.parentBlock;
        const reserveStr = parseNonNegAmountStr(input.reserve ?? '0', 'reserve');

        if (s.seedRef) {
          const bpPath = input.txOptions?.blueprintPath ?? options.txOptions?.blueprintPath;
          const derived = deriveCampaignScript({
            ...(input.blueprint ? { blueprint: input.blueprint } : {}),
            ...(bpPath ? { plutusJsonPath: bpPath } : {}),
            genesis,
            seedRef: s.seedRef,
            attestorVk,
            network: input.txOptions?.network ?? options.network ?? 'preprod',
          });
          policyId = derived.policyId;
          scriptAddress = s.scriptAddress ?? derived.scriptAddress;
          seedTxHash = derived.seedRef.txHash;
          seedOutputIndex = String(derived.seedRef.outputIndex);
          pool = parsePool({
            id: derived.poolId,
            owners: input.owners,
            attestorKey: attestorKh,
            asset,
            remaining,
            end,
            usedHashes: [],
            revokedHashes: [],
            reserve: reserveStr,
          });
        } else {
          const explicitPoolId = s.poolId ? assertHex32(s.poolId, 'poolId') : `${createTxHash.slice(0, 56)}00000000`;
          policyId = explicitPoolId.slice(0, 56);
          scriptAddress = s.scriptAddress ?? '';
          pool = parsePool({
            id: explicitPoolId,
            owners: input.owners,
            attestorKey: attestorKh,
            asset,
            remaining,
            end,
            usedHashes: [],
            revokedHashes: [],
            reserve: reserveStr,
          });
        }
        if (!isWellFormedPool(pool)) {
          throw new RewardsError('INVALID', 'MALFORMED_POOL', 'Campaign pool failed well-formedness invariants');
        }
      } else {
        throw new RewardsError(
          'INVALID',
          'MISSING_CHAIN_OR_SETTLEMENT',
          'createCampaignPool requires either chain UTxOs or settlement proof',
        );
      }

      const nowStr = String(defaultClock());
      const ref = formatRef(createTxHash, createOutIdx);
      const isAda = asset.policy === '' && asset.name === '';

      let liveChain: {
        readonly read: Read | null;
        readonly observerRead: Read | null;
        readonly observerMatched: boolean | null;
      } = { read: null, observerRead: null, observerMatched: null };
      let gatewayReservedPrimary = 0n;
      let gatewayReservedAda = 0n;

      if (options.treasuryDeps) {
        if (input.verifyObserver) {
          await verifyDualObserverTx(options.treasuryDeps, createTxHash, blockHash);
        }
        if (fundingSource === 'vault') {
          try {
            liveChain = await readLiveChainState(tenant, account, options.treasuryDeps);
          } catch (err) {
            rethrowMapped(err);
          }
          if (liveChain.observerMatched === false) {
            throw new RewardsError(
              'CONFLICT',
              'OBSERVER_DIVERGENCE',
              'Primary engine and independent observer disagree on vault state',
            );
          }
          if (liveChain.read && liveChain.read.confidence === 'stale') {
            throw new RewardsError(
              'STALE',
              'STALE_VAULT_STATE',
              'Primary vault state is stale; cannot fund campaign pool',
            );
          }
          if (options.treasuryDeps.gateway?.availableBalance) {
            const gwScope = defaultScopeForAccount(tenant, account, options.treasuryDeps.scopePrincipal);
            try {
              const bal = await options.treasuryDeps.gateway.availableBalance(gwScope, asset);
              gatewayReservedPrimary = BigInt(assertNonNegAmount(bal.reserved, 'gateway.reserved'));
              if (!isAda) {
                const adaBal = await options.treasuryDeps.gateway.availableBalance(gwScope, ADA_ASSET);
                gatewayReservedAda = BigInt(assertNonNegAmount(adaBal.reserved, 'gateway.reserved'));
              }
            } catch (err) {
              rethrowMapped(err);
            }
          }
        }
      }

      try {
        const created = await runRewardsTenantTx(options.db, tenant, async (tx) => {
          await assertVaultInTenant(tx, tenant, account, 'Campaign vault');

          const existingCamp = await tx.queryOne<{ id: string }>(
            'SELECT id FROM campaign WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
            [tenant.org, tenant.network, account, pool.id],
          );
          if (existingCamp) {
            throw new RewardsError('CONFLICT', 'DUPLICATE_CAMPAIGN', `Campaign ${pool.id} already exists`);
          }

          let resolvedDepartmentId = explicitDepartmentId;
          let resolvedCostCenter: string | null = null;
          if (budgetPoolId !== null) {
            const bpMeta = await readOnePageMetadata<BudgetPoolRecord>(tx, tenant, `pool:${budgetPoolId}`);
            if (!bpMeta || bpMeta.record.kind !== 'budget_pool') {
              throw new RewardsError('ABSENT', 'BUDGET_POOL_ABSENT', `Budget pool ${budgetPoolId} not found`);
            }
            const bp = bpMeta.record;
            if (bp.account !== account) {
              throw new RewardsError('POLICY', 'BUDGET_POOL_ACCOUNT', `Budget pool ${budgetPoolId} belongs to ${bp.account}`);
            }
            if (bp.status !== 'active') {
              throw new RewardsError('POLICY', 'BUDGET_POOL_INACTIVE', `Budget pool ${budgetPoolId} is ${bp.status}`);
            }
            if (!sameAsset(bp.asset, asset)) {
              throw new RewardsError('POLICY', 'BUDGET_POOL_ASSET', 'Budget pool asset does not match campaign asset');
            }
            resolvedDepartmentId = resolvedDepartmentId ?? bp.departmentId;
            resolvedCostCenter = bp.costCenter;

            const orgCommitted = await computePoolCommittedInTx(tx, tenant, budgetPoolId, asset);
            const activeCampCommitted = await listActiveCampaignRemainingForBudgetPoolInTx(
              tx,
              tenant,
              budgetPoolId,
              asset,
            );
            const totalAfter = orgCommitted + activeCampCommitted + BigInt(pool.remaining);
            if (totalAfter > BigInt(bp.allocatedCap)) {
              throw new RewardsError(
                'POLICY',
                'BUDGET_POOL_CAP_EXCEEDED',
                `Campaign ${pool.remaining} exceeds budget pool ${budgetPoolId} cap ${bp.allocatedCap}`,
              );
            }
          }

          if (fundingSource === 'vault') {
            const avail = await computeVaultAssetAvailabilityInTx(
              tx,
              tenant,
              account,
              asset,
              liveChain,
              gatewayReservedPrimary,
            );
            const neededPrimary = isAda ? BigInt(pool.remaining) + BigInt(pool.reserve) : BigInt(pool.remaining);
            if (neededPrimary > BigInt(avail.availableUnallocated)) {
              throw new RewardsError(
                'POLICY',
                'INSUFFICIENT_TREASURY',
                `Campaign requires ${neededPrimary} but vault has only ${avail.availableUnallocated} available`,
              );
            }
            if (!isAda && BigInt(pool.reserve) > 0n) {
              const adaAvail = await computeVaultAssetAvailabilityInTx(
                tx,
                tenant,
                account,
                ADA_ASSET,
                liveChain,
                gatewayReservedAda,
              );
              if (BigInt(pool.reserve) > BigInt(adaAvail.availableUnallocated)) {
                throw new RewardsError(
                  'POLICY',
                  'INSUFFICIENT_TREASURY_ADA_RESERVE',
                  `Campaign ADA reserve ${pool.reserve} exceeds available ADA ${adaAvail.availableUnallocated}`,
                );
              }
            }
          }

          const blk = await ensureCanonicalBlockInTx(tx, tenant.network, blockHash, slotStr, parentBlockHash);

          await tx.execute(
            `INSERT INTO campaign (org_id, network, account, id, pool_record, ref)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [tenant.org, tenant.network, account, pool.id, canonicalJson(pool), ref],
          );

          const metadata: CampaignMetadataRecord = {
            kind: 'campaign_pool',
            poolId: pool.id,
            policyId,
            scriptAddress,
            account,
            attestorVk,
            seedTxHash,
            seedOutputIndex,
            budgetPoolId,
            departmentId: resolvedDepartmentId,
            costCenter: resolvedCostCenter,
            fundingSource,
            status: 'active',
            initialRemaining: pool.remaining,
            initialReserve: pool.reserve,
            claimedTotal: '0',
            claimCount: '0',
            revokedCount: '0',
            recoveredRemaining: '0',
            recoveredReserve: '0',
            recoveryDestination: null,
            createTx: createTxHash,
            closeTx: null,
            createdAtMs: nowStr,
            updatedAtMs: nowStr,
            version: '1',
          };
          await writeCampaignMetadataCas(tx, tenant, pool.id, 0n, metadata);

          if (fundingSource === 'vault') {
            await insertJournalLegInTx(tx, tenant, {
              account,
              txHash: createTxHash,
              outputIndex: createOutIdx,
              asset,
              legName: `camp_alloc_out:${pool.id.slice(0, 16)}`,
              block: blk.block,
              q: pool.remaining,
              direction: 'debit',
              category: 'allocate',
            });
            await insertJournalLegInTx(tx, tenant, {
              account,
              txHash: createTxHash,
              outputIndex: createOutIdx,
              asset,
              legName: `camp_lock:${pool.id.slice(0, 16)}`,
              block: blk.block,
              q: pool.remaining,
              direction: 'credit',
              category: 'campaign',
            });
            if (BigInt(pool.reserve) > 0n) {
              await insertJournalLegInTx(tx, tenant, {
                account,
                txHash: createTxHash,
                outputIndex: createOutIdx,
                asset: ADA_ASSET,
                legName: `camp_res_out:${pool.id.slice(0, 16)}`,
                block: blk.block,
                q: pool.reserve,
                direction: 'debit',
                category: 'allocate',
              });
              await insertJournalLegInTx(tx, tenant, {
                account,
                txHash: createTxHash,
                outputIndex: createOutIdx,
                asset: ADA_ASSET,
                legName: `camp_res_lock:${pool.id.slice(0, 16)}`,
                block: blk.block,
                q: pool.reserve,
                direction: 'credit',
                category: 'reserve',
              });
            }
          }

          return { account, pool, ref, metadata } satisfies CampaignPoolView;
        });

        const snapshot = await rebuildVaultSnapshot(options.db, tenant, account);
        return { campaign: created, builtTx, snapshot };
      } catch (err) {
        rethrowMapped(err);
      }
    },

    issueCampaignAttestation(input) {
      const poolId = assertHex32(input.poolId, 'poolId');
      const event = assertHex32(input.event, 'event');
      const key = assertKeyHex(input.key, 'key');
      const q = parsePosAmountStr(input.q, 'q');
      const expiry = parsePosAmountStr(input.expiry, 'expiry');
      const privateKeyHex = assertHex32(input.privateKeyHex, 'privateKeyHex');
      const signed = signAttestation({ genesis, poolId, event, key, q, expiry }, privateKeyHex);
      attestorKeyMap.set(signed.attestorKey, signed.publicKey);
      return signed;
    },

    async redeemCampaignReward(tenantInput, actorUserId, input) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        if (actorUserId !== null) {
          await authorizeMember(options.db, tenant, actorUserId, 'vault:read', assertKeyHex(input.account, 'account'));
        }
      } catch (err) {
        rethrowMapped(err);
      }

      const account = assertKeyHex(input.account, 'account');
      const poolId = assertHex32(input.poolId, 'poolId');
      const event = assertHex32(input.attestation.event, 'event');
      const key = assertKeyHex(input.attestation.key, 'key');
      const q = parsePosAmountStr(input.attestation.q, 'q');
      const expiry = parsePosAmountStr(input.attestation.expiry, 'expiry');
      const nullifier = computeNullifier(poolId, event, key);

      const preRead = await runRewardsTenantTx(options.db, tenant, async (tx) => {
        await assertVaultInTenant(tx, tenant, account, 'Campaign vault');
        const row = await tx.queryOne<{ pool_record: string | Record<string, unknown>; ref: string }>(
          'SELECT pool_record, ref FROM campaign WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
          [tenant.org, tenant.network, account, poolId],
        );
        if (!row) {
          throw new RewardsError('ABSENT', 'CAMPAIGN_NOT_FOUND', `Campaign ${poolId} not found`);
        }
        const metaRow = await readCampaignMetadataRow(tx, tenant, poolId);
        if (!metaRow) {
          throw new RewardsError('ABSENT', 'CAMPAIGN_META_ABSENT', `Campaign metadata ${poolId} not found`);
        }
        const existingClaim = await tx.queryOne<{ tx: string }>(
          'SELECT tx FROM claim WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4 AND nullifier = $5',
          [tenant.org, tenant.network, account, poolId, nullifier],
        );
        return {
          pool: parsePool(parseJsonColumn<unknown>(row.pool_record)),
          ref: row.ref,
          metaVersion: metaRow.version,
          meta: metaRow.record,
          existingClaim,
        };
      });

      if (preRead.meta.status === 'closed') {
        throw new RewardsError('CONFLICT', 'CAMPAIGN_CLOSED', `Campaign ${poolId} is closed`);
      }
      if (preRead.existingClaim) {
        throw new RewardsError('CONFLICT', 'DUPLICATE_NULLIFIER', `Nullifier ${nullifier} already claimed`);
      }

      const preAttestorVk = preRead.meta.attestorVk;
      attestorKeyMap.set(deriveAttestorKeyHash(preAttestorVk), preAttestorVk);

      let builtTx: BuiltRewardsTx | null = null;
      let redeemTxHash: string;
      let redeemOutIdx = 0;
      let blockHash: string;
      let slotStr: string;
      let parentBlockHash: string | undefined;
      let nextPool: Pool;

      if (input.chain) {
        builtTx = await buildRedeemTx({
          txOptions: {
            network: options.network ?? 'preprod',
            ...options.txOptions,
            ...input.txOptions,
          },
          script: input.chain.script,
          currentPool: preRead.pool,
          poolUtxo: input.chain.poolUtxo,
          attestation: {
            event,
            key,
            q,
            expiry,
            signature: input.attestation.signature,
          },
          payoutAddress: input.payoutAddress,
          payoutLovelace: input.payoutLovelace,
          feeUtxos: input.chain.feeUtxos,
          feeSignerKeyHashes: input.chain.feeSignerKeyHashes,
          collateralUtxo: input.chain.collateralUtxo,
          changeAddress: input.chain.changeAddress,
          nowMs: input.nowMs !== undefined ? BigInt(input.nowMs) : undefined,
          validFromMs: input.validFromMs !== undefined ? BigInt(input.validFromMs) : undefined,
          validUntilMs: input.validUntilMs !== undefined ? BigInt(input.validUntilMs) : undefined,
        });
        if (!builtTx.pool) {
          throw new RewardsError('INVALID', 'MISSING_REDEEM_POOL', 'Redeem tx produced no continuation pool datum');
        }
        nextPool = builtTx.pool;
        redeemTxHash = builtTx.txHash;
        redeemOutIdx = builtTx.poolOutput?.outputIndex ?? 0;
        blockHash = assertHex32(input.chain.block, 'block');
        slotStr = parseNonNegAmountStr(input.chain.slot, 'slot');
        parentBlockHash = input.chain.parentBlock;
      } else if (input.settlement) {
        const lowerMs = parseNonNegAmountStr(input.validFromMs ?? input.nowMs ?? '0', 'validFromMs');
        const upperDefault = BigInt(lowerMs) + 1000n;
        const upperMs = parseNonNegAmountStr(input.validUntilMs ?? upperDefault, 'validUntilMs');
        const derived = derivePoolState(
          preRead.pool,
          { name: 'Redeem', event, key, q, expiry, signature: input.attestation.signature },
          lowerMs,
          upperMs,
          { genesis, attestorKeys: attestorKeyMap },
        );
        if (!derived) {
          throw new RewardsError('INVALID', 'UNEXPECTED_NULL_POOL', 'Redeem transition produced null pool');
        }
        nextPool = derived;
        redeemTxHash = assertHex32(input.settlement.txHash, 'txHash');
        redeemOutIdx =
          input.settlement.outputIndex === undefined
            ? 0
            : Number(parseNonNegAmountStr(input.settlement.outputIndex, 'outputIndex'));
        blockHash = assertHex32(input.settlement.block, 'block');
        slotStr = parseNonNegAmountStr(input.settlement.slot ?? '0', 'slot');
        parentBlockHash = input.settlement.parentBlock;
      } else {
        throw new RewardsError(
          'INVALID',
          'MISSING_CHAIN_OR_SETTLEMENT',
          'redeemCampaignReward requires either chain UTxOs or settlement proof',
        );
      }

      const nextRef = formatRef(redeemTxHash, redeemOutIdx);
      const nowStr = String(defaultClock());

      if (input.verifyObserver && options.treasuryDeps) {
        await verifyDualObserverTx(options.treasuryDeps, redeemTxHash, blockHash);
      }

      let txOutcome: {
        readonly campaign: CampaignPoolView;
        readonly claim: CampaignClaimView;
        readonly expenseDepartmentId: string | null;
      };
      try {
        txOutcome = await runRewardsTenantTx(options.db, tenant, async (tx) => {
          const curMeta = await readCampaignMetadataRow(tx, tenant, poolId);
          if (!curMeta || curMeta.version !== preRead.metaVersion) {
            throw new RewardsError('CONFLICT', 'CAMPAIGN_CONCURRENT_UPDATE', `Campaign ${poolId} modified concurrently`);
          }
          if (curMeta.record.status === 'closed') {
            throw new RewardsError('CONFLICT', 'CAMPAIGN_CLOSED', `Campaign ${poolId} is closed`);
          }
          const dup = await tx.queryOne<{ tx: string }>(
            'SELECT tx FROM claim WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4 AND nullifier = $5',
            [tenant.org, tenant.network, account, poolId, nullifier],
          );
          if (dup) {
            throw new RewardsError('CONFLICT', 'DUPLICATE_NULLIFIER', `Nullifier ${nullifier} already claimed`);
          }

          const blk = await ensureCanonicalBlockInTx(tx, tenant.network, blockHash, slotStr, parentBlockHash);

          await tx.execute(
            `INSERT INTO claim (org_id, network, account, id, nullifier, tx, q)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [tenant.org, tenant.network, account, poolId, nullifier, redeemTxHash, BigInt(q)],
          );

          await tx.execute(
            `UPDATE campaign SET pool_record = $5, ref = $6
             WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
            [tenant.org, tenant.network, account, poolId, canonicalJson(nextPool), nextRef],
          );

          const newClaimedTotal = BigInt(curMeta.record.claimedTotal) + BigInt(q);
          const newClaimCount = BigInt(curMeta.record.claimCount) + 1n;
          const nextStatus: CampaignStatus = nextPool.remaining === '0' ? 'exhausted' : 'active';
          const updatedMeta: CampaignMetadataRecord = {
            ...curMeta.record,
            status: nextStatus,
            claimedTotal: String(newClaimedTotal),
            claimCount: String(newClaimCount),
            updatedAtMs: nowStr,
            version: String(curMeta.version + 1n),
          };
          await writeCampaignMetadataCas(tx, tenant, poolId, curMeta.version, updatedMeta);

          if (curMeta.record.fundingSource === 'vault') {
            await insertJournalLegInTx(tx, tenant, {
              account,
              txHash: redeemTxHash,
              outputIndex: redeemOutIdx,
              asset: nextPool.asset,
              legName: `camp_claim:${nullifier.slice(0, 16)}`,
              block: blk.block,
              q,
              direction: 'debit',
              category: 'campaign',
            });
          }

          let expenseDepartmentId: string | null = null;
          if (updatedMeta.departmentId !== null) {
            const deptRow = await readOnePageMetadata<DepartmentRecord>(
              tx,
              tenant,
              `dept:${updatedMeta.departmentId}`,
            );
            if (deptRow && deptRow.record.account === account) {
              expenseDepartmentId = updatedMeta.departmentId;
            }
          }

          return {
            campaign: { account, pool: nextPool, ref: nextRef, metadata: updatedMeta },
            claim: { account, poolId, nullifier, tx: redeemTxHash, q },
            expenseDepartmentId,
          };
        });
      } catch (err) {
        rethrowMapped(err);
      }

      if (input.projectOperation) {
        const projCfg = input.projectOperation;
        if (projCfg.op.tx !== null && projCfg.op.tx !== redeemTxHash) {
          throw new RewardsError(
            'CONFLICT',
            'PROJECTION_TX_MISMATCH',
            'projectOperation.op.tx does not match settled redeem transaction hash',
          );
        }
        const scope = defaultScopeForAccount(tenant, account, projCfg.principal);
        try {
          if (options.treasuryService) {
            await options.treasuryService.syncProjectedOperation(scope, projCfg.op);
          } else if (options.organization) {
            await options.organization.project(
              scope,
              projCfg.eventId ?? randomUUID(),
              projCfg.version ?? txOutcome.campaign.metadata.version,
              projCfg.op,
            );
          }
        } catch (err) {
          rethrowMapped(err);
        }
      }

      let expenseId: string | null = null;
      if (input.attributeExpense && options.treasuryService && actorUserId !== null) {
        try {
          const expCfg = input.attributeExpense;
          const opId = expCfg.opId ?? randomUUID();
          const expRes = await options.treasuryService.submitExpense(tenant, actorUserId, account, {
            op: opId,
            category: expCfg.category ?? 'campaign_reward',
            departmentId: txOutcome.expenseDepartmentId,
            costCenter: txOutcome.campaign.metadata.costCenter,
            poolId: txOutcome.campaign.metadata.budgetPoolId,
            policyId: expCfg.policyId ?? null,
            asset: nextPool.asset,
            q,
            fee: expCfg.fee ?? '0',
            networkFee: expCfg.networkFee ?? (builtTx ? builtTx.fee : '0'),
            collateralLoss: '0',
            merchant: expCfg.merchant ?? null,
            description: expCfg.description ?? `Campaign ${poolId.slice(0, 12)} claim ${nullifier.slice(0, 12)}`,
            initialStatus: 'submitted',
          });
          expenseId = expRes.expense.id;
          if (expRes.expense.status === 'submitted') {
            await options.treasuryService.approveExpense(tenant, actorUserId, account, expenseId);
          }
          if (expCfg.autoReconcile !== false) {
            await options.treasuryService.reconcileExpense(tenant, actorUserId, account, expenseId, {
              tx: redeemTxHash,
            });
          }
        } catch (err) {
          rethrowMapped(err);
        }
      }

      const snapshot = await rebuildVaultSnapshot(options.db, tenant, account);
      return {
        campaign: txOutcome.campaign,
        claim: txOutcome.claim,
        builtTx,
        expenseId,
        snapshot,
      };
    },

    async revokeCampaignNullifier(tenantInput, actorUserId, input) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        await authorizeMember(options.db, tenant, actorUserId, 'vault:write_metadata');
      } catch (err) {
        rethrowMapped(err);
      }

      const account = assertKeyHex(input.account, 'account');
      const poolId = assertHex32(input.poolId, 'poolId');
      const hash = assertHex32(input.hash, 'hash');

      const preRead = await runRewardsTenantTx(options.db, tenant, async (tx) => {
        await assertVaultInTenant(tx, tenant, account, 'Campaign vault');
        const row = await tx.queryOne<{ pool_record: string | Record<string, unknown>; ref: string }>(
          'SELECT pool_record, ref FROM campaign WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
          [tenant.org, tenant.network, account, poolId],
        );
        if (!row) {
          throw new RewardsError('ABSENT', 'CAMPAIGN_NOT_FOUND', `Campaign ${poolId} not found`);
        }
        const metaRow = await readCampaignMetadataRow(tx, tenant, poolId);
        if (!metaRow) {
          throw new RewardsError('ABSENT', 'CAMPAIGN_META_ABSENT', `Campaign metadata ${poolId} not found`);
        }
        return {
          pool: parsePool(parseJsonColumn<unknown>(row.pool_record)),
          ref: row.ref,
          metaVersion: metaRow.version,
          meta: metaRow.record,
        };
      });

      if (preRead.meta.status === 'closed') {
        throw new RewardsError('CONFLICT', 'CAMPAIGN_CLOSED', `Campaign ${poolId} is already closed`);
      }

      let builtTx: BuiltRewardsTx | null = null;
      let nextPool: Pool;
      let nextRef = preRead.ref;

      if (input.chain) {
        builtTx = await buildRevokeTx({
          txOptions: {
            network: options.network ?? 'preprod',
            ...options.txOptions,
            ...input.txOptions,
          },
          script: input.chain.script,
          currentPool: preRead.pool,
          poolUtxo: input.chain.poolUtxo,
          hash,
          signerKeyHashes: input.signerKeyHashes,
          feeUtxos: input.chain.feeUtxos,
          feeSignerKeyHashes: input.chain.feeSignerKeyHashes,
          collateralUtxo: input.chain.collateralUtxo,
          changeAddress: input.chain.changeAddress,
          nowMs: input.nowMs !== undefined ? BigInt(input.nowMs) : undefined,
        });
        if (!builtTx.pool) {
          throw new RewardsError('INVALID', 'MISSING_REVOKE_POOL', 'Revoke tx produced no pool datum');
        }
        nextPool = builtTx.pool;
        nextRef = formatRef(builtTx.txHash, builtTx.poolOutput?.outputIndex ?? 0);
      } else {
        if (input.signerKeyHashes) {
          const threshold = Number(preRead.pool.owners.threshold);
          const uniq = new Set(input.signerKeyHashes.map((k) => assertKeyHex(k, 'signerKeyHash')));
          for (const k of uniq) {
            if (!preRead.pool.owners.keys.includes(k)) {
              throw new RewardsError('AUTH', 'NON_OWNER_SIGNER', `Signer ${k} is not a pool owner`);
            }
          }
          if (uniq.size < threshold) {
            throw new RewardsError('AUTH', 'INSUFFICIENT_OWNERS', `Requires ${threshold} owner signatures`);
          }
        }
        const nowStr = parseNonNegAmountStr(input.nowMs ?? '0', 'nowMs');
        const upperStr = String(BigInt(nowStr) + 1000n);
        const derived = derivePoolState(
          preRead.pool,
          { name: 'Revoke', hash },
          nowStr,
          upperStr,
          { genesis, attestorKeys: attestorKeyMap },
        );
        if (!derived) {
          throw new RewardsError('INVALID', 'UNEXPECTED_NULL_POOL', 'Revoke transition produced null pool');
        }
        nextPool = derived;
        if (input.settlement) {
          nextRef = formatRef(input.settlement.txHash, input.settlement.outputIndex ?? 0);
        }
      }

      const nowMsStr = String(defaultClock());
      try {
        const updatedView = await runRewardsTenantTx(options.db, tenant, async (tx) => {
          const curMeta = await readCampaignMetadataRow(tx, tenant, poolId);
          if (!curMeta || curMeta.version !== preRead.metaVersion) {
            throw new RewardsError('CONFLICT', 'CAMPAIGN_CONCURRENT_UPDATE', `Campaign ${poolId} modified concurrently`);
          }
          if (curMeta.record.status === 'closed') {
            throw new RewardsError('CONFLICT', 'CAMPAIGN_CLOSED', `Campaign ${poolId} is already closed`);
          }
          await tx.execute(
            `UPDATE campaign SET pool_record = $5, ref = $6
             WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
            [tenant.org, tenant.network, account, poolId, canonicalJson(nextPool), nextRef],
          );
          const updatedMeta: CampaignMetadataRecord = {
            ...curMeta.record,
            revokedCount: String(nextPool.revokedHashes.length),
            updatedAtMs: nowMsStr,
            version: String(curMeta.version + 1n),
          };
          await writeCampaignMetadataCas(tx, tenant, poolId, curMeta.version, updatedMeta);
          return { account, pool: nextPool, ref: nextRef, metadata: updatedMeta } satisfies CampaignPoolView;
        });
        return { campaign: updatedView, builtTx };
      } catch (err) {
        rethrowMapped(err);
      }
    },

    async closeCampaignPool(tenantInput, actorUserId, input) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        await authorizeMember(options.db, tenant, actorUserId, 'vault:write_metadata');
      } catch (err) {
        rethrowMapped(err);
      }

      const account = assertKeyHex(input.account, 'account');
      const poolId = assertHex32(input.poolId, 'poolId');
      const recoveryDestination: CampaignRecoveryDestination = input.recoveryDestination ?? 'vault';

      const preRead = await runRewardsTenantTx(options.db, tenant, async (tx) => {
        await assertVaultInTenant(tx, tenant, account, 'Campaign vault');
        const row = await tx.queryOne<{ pool_record: string | Record<string, unknown>; ref: string }>(
          'SELECT pool_record, ref FROM campaign WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
          [tenant.org, tenant.network, account, poolId],
        );
        if (!row) {
          throw new RewardsError('ABSENT', 'CAMPAIGN_NOT_FOUND', `Campaign ${poolId} not found`);
        }
        const metaRow = await readCampaignMetadataRow(tx, tenant, poolId);
        if (!metaRow) {
          throw new RewardsError('ABSENT', 'CAMPAIGN_META_ABSENT', `Campaign metadata ${poolId} not found`);
        }
        return {
          pool: parsePool(parseJsonColumn<unknown>(row.pool_record)),
          ref: row.ref,
          metaVersion: metaRow.version,
          meta: metaRow.record,
        };
      });

      if (preRead.meta.status === 'closed') {
        throw new RewardsError('CONFLICT', 'CAMPAIGN_ALREADY_CLOSED', `Campaign ${poolId} is already closed`);
      }

      let builtTx: BuiltRewardsTx | null = null;
      let closeTxHash: string;
      let closeOutIdx = 0;
      let blockHash: string;
      let slotStr: string;
      let parentBlockHash: string | undefined;

      if (input.chain) {
        builtTx = await buildClosePoolTx({
          txOptions: {
            network: options.network ?? 'preprod',
            ...options.txOptions,
            ...input.txOptions,
          },
          script: input.chain.script,
          currentPool: preRead.pool,
          poolUtxo: input.chain.poolUtxo,
          signerKeyHashes: input.signerKeyHashes,
          feeUtxos: input.chain.feeUtxos,
          feeSignerKeyHashes: input.chain.feeSignerKeyHashes,
          collateralUtxo: input.chain.collateralUtxo,
          changeAddress: input.chain.changeAddress,
          ownerRecoveryAddress: input.ownerRecoveryAddress,
          nowMs: input.nowMs !== undefined ? BigInt(input.nowMs) : undefined,
          validFromMs: input.validFromMs !== undefined ? BigInt(input.validFromMs) : undefined,
          validUntilMs: input.validUntilMs !== undefined ? BigInt(input.validUntilMs) : undefined,
        });
        closeTxHash = builtTx.txHash;
        closeOutIdx = builtTx.recoveryOutput?.outputIndex ?? 0;
        blockHash = assertHex32(input.chain.block, 'block');
        slotStr = parseNonNegAmountStr(input.chain.slot, 'slot');
        parentBlockHash = input.chain.parentBlock;
      } else if (input.settlement) {
        if (input.signerKeyHashes) {
          const threshold = Number(preRead.pool.owners.threshold);
          const uniq = new Set(input.signerKeyHashes.map((k) => assertKeyHex(k, 'signerKeyHash')));
          for (const k of uniq) {
            if (!preRead.pool.owners.keys.includes(k)) {
              throw new RewardsError('AUTH', 'NON_OWNER_SIGNER', `Signer ${k} is not a pool owner`);
            }
          }
          if (uniq.size < threshold) {
            throw new RewardsError('AUTH', 'INSUFFICIENT_OWNERS', `Requires ${threshold} owner signatures`);
          }
        }
        const nowVal = input.validFromMs ?? input.nowMs ?? (preRead.pool.remaining === '0' ? '0' : String(defaultClock()));
        const lowerStr = parseNonNegAmountStr(nowVal, 'nowMs');
        const upperStr = parseNonNegAmountStr(input.validUntilMs ?? (BigInt(lowerStr) + 60_000n), 'validUntilMs');
        derivePoolState(
          preRead.pool,
          { name: 'Close' },
          lowerStr,
          upperStr,
          { genesis, attestorKeys: attestorKeyMap },
        );
        closeTxHash = assertHex32(input.settlement.txHash, 'txHash');
        closeOutIdx =
          input.settlement.outputIndex === undefined
            ? 0
            : Number(parseNonNegAmountStr(input.settlement.outputIndex, 'outputIndex'));
        blockHash = assertHex32(input.settlement.block, 'block');
        slotStr = parseNonNegAmountStr(input.settlement.slot ?? '0', 'slot');
        parentBlockHash = input.settlement.parentBlock;
      } else {
        throw new RewardsError(
          'INVALID',
          'MISSING_CHAIN_OR_SETTLEMENT',
          'closeCampaignPool requires either chain UTxOs or settlement proof',
        );
      }

      const recoveredRemaining = preRead.pool.remaining;
      const recoveredReserve = preRead.pool.reserve;
      const closedPool: Pool = parsePool({
        ...preRead.pool,
        remaining: '0',
        reserve: '0',
      });
      const closeRef = formatRef(closeTxHash, closeOutIdx);
      const nowStr = String(defaultClock());

      if (input.verifyObserver && options.treasuryDeps) {
        await verifyDualObserverTx(options.treasuryDeps, closeTxHash, blockHash);
      }

      let closedView: CampaignPoolView;
      try {
        closedView = await runRewardsTenantTx(options.db, tenant, async (tx) => {
          const curMeta = await readCampaignMetadataRow(tx, tenant, poolId);
          if (!curMeta || curMeta.version !== preRead.metaVersion) {
            throw new RewardsError('CONFLICT', 'CAMPAIGN_CONCURRENT_UPDATE', `Campaign ${poolId} modified concurrently`);
          }
          if (curMeta.record.status === 'closed') {
            throw new RewardsError('CONFLICT', 'CAMPAIGN_ALREADY_CLOSED', `Campaign ${poolId} is already closed`);
          }

          const blk = await ensureCanonicalBlockInTx(tx, tenant.network, blockHash, slotStr, parentBlockHash);

          await tx.execute(
            `UPDATE campaign SET pool_record = $5, ref = $6
             WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
            [tenant.org, tenant.network, account, poolId, canonicalJson(closedPool), closeRef],
          );

          const updatedMeta: CampaignMetadataRecord = {
            ...curMeta.record,
            status: 'closed',
            recoveredRemaining,
            recoveredReserve,
            recoveryDestination,
            closeTx: closeTxHash,
            updatedAtMs: nowStr,
            version: String(curMeta.version + 1n),
          };
          await writeCampaignMetadataCas(tx, tenant, poolId, curMeta.version, updatedMeta);

          if (curMeta.record.fundingSource === 'vault') {
            if (BigInt(recoveredRemaining) > 0n) {
              await insertJournalLegInTx(tx, tenant, {
                account,
                txHash: closeTxHash,
                outputIndex: closeOutIdx,
                asset: preRead.pool.asset,
                legName: `camp_close_unlock:${poolId.slice(0, 16)}`,
                block: blk.block,
                q: recoveredRemaining,
                direction: 'debit',
                category: 'campaign',
              });
              if (recoveryDestination === 'vault') {
                await insertJournalLegInTx(tx, tenant, {
                  account,
                  txHash: closeTxHash,
                  outputIndex: closeOutIdx,
                  asset: preRead.pool.asset,
                  legName: `camp_close_return:${poolId.slice(0, 16)}`,
                  block: blk.block,
                  q: recoveredRemaining,
                  direction: 'credit',
                  category: 'allocate',
                });
              }
            }
            if (BigInt(recoveredReserve) > 0n) {
              await insertJournalLegInTx(tx, tenant, {
                account,
                txHash: closeTxHash,
                outputIndex: closeOutIdx,
                asset: ADA_ASSET,
                legName: `camp_res_unlock:${poolId.slice(0, 16)}`,
                block: blk.block,
                q: recoveredReserve,
                direction: 'debit',
                category: 'reserve',
              });
              if (recoveryDestination === 'vault') {
                await insertJournalLegInTx(tx, tenant, {
                  account,
                  txHash: closeTxHash,
                  outputIndex: closeOutIdx,
                  asset: ADA_ASSET,
                  legName: `camp_res_return:${poolId.slice(0, 16)}`,
                  block: blk.block,
                  q: recoveredReserve,
                  direction: 'credit',
                  category: 'allocate',
                });
              }
            }
          }

          return { account, pool: closedPool, ref: closeRef, metadata: updatedMeta } satisfies CampaignPoolView;
        });
      } catch (err) {
        rethrowMapped(err);
      }

      const snapshot = await rebuildVaultSnapshot(options.db, tenant, account);
      return {
        campaign: closedView,
        builtTx,
        recoveredRemaining,
        recoveredReserve,
        snapshot,
      };
    },

    async getCampaignPool(tenantInput, actorUserId, accountInput, poolIdInput) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        const account = assertKeyHex(accountInput, 'account');
        await authorizeMember(options.db, tenant, actorUserId, 'vault:read', account);
        const poolId = assertHex32(poolIdInput, 'poolId');

        return await runRewardsTenantTx(options.db, tenant, async (tx) => {
          await assertVaultInTenant(tx, tenant, account, 'Campaign vault');
          const row = await tx.queryOne<{ pool_record: string | Record<string, unknown>; ref: string }>(
            'SELECT pool_record, ref FROM campaign WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
            [tenant.org, tenant.network, account, poolId],
          );
          if (!row) {
            throw new RewardsError('ABSENT', 'CAMPAIGN_NOT_FOUND', `Campaign ${poolId} not found`);
          }
          const metaRow = await readCampaignMetadataRow(tx, tenant, poolId);
          if (!metaRow) {
            throw new RewardsError('ABSENT', 'CAMPAIGN_META_ABSENT', `Campaign metadata ${poolId} not found`);
          }
          return {
            account,
            pool: parsePool(parseJsonColumn<unknown>(row.pool_record)),
            ref: row.ref,
            metadata: metaRow.record,
          };
        });
      } catch (err) {
        rethrowMapped(err);
      }
    },

    async listCampaignPools(tenantInput, actorUserId, query = {}) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        const accountFilter = query.account !== undefined ? assertKeyHex(query.account, 'account') : undefined;
        await authorizeMember(
          options.db,
          tenant,
          actorUserId,
          'vault:read',
          accountFilter,
        );
        const limit = query.limit ?? 50;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
          throw new RewardsError('INVALID', 'BAD_LIMIT', 'limit must be integer 1..200');
        }

        return await runRewardsTenantTx(options.db, tenant, async (tx) => {
          const rows = accountFilter !== undefined
            ? await tx.query<{ account: string; id: string; pool_record: string | Record<string, unknown>; ref: string }>(
                `SELECT account, id, pool_record, ref FROM campaign
                 WHERE org_id = $1 AND network = $2 AND account = $3
                 ORDER BY id ASC`,
                [tenant.org, tenant.network, accountFilter],
              )
            : await tx.query<{ account: string; id: string; pool_record: string | Record<string, unknown>; ref: string }>(
                `SELECT account, id, pool_record, ref FROM campaign
                 WHERE org_id = $1 AND network = $2
                 ORDER BY account ASC, id ASC`,
                [tenant.org, tenant.network],
              );

          const metaRows = await tx.query<{ id: string; record: string | Record<string, unknown> }>(
            `SELECT id, record FROM page_metadata
             WHERE org_id = $1 AND network = $2 AND page = 'campaigns'
             ORDER BY id ASC`,
            [tenant.org, tenant.network],
          );
          const metaMap = new Map(
            metaRows.map((m) => [m.id, parseJsonColumn<CampaignMetadataRecord>(m.record)]),
          );

          const out: CampaignPoolView[] = [];
          for (const row of rows) {
            const meta = metaMap.get(row.id);
            if (!meta) continue;
            if (query.status !== undefined && meta.status !== query.status) continue;
            out.push({
              account: row.account,
              pool: parsePool(parseJsonColumn<unknown>(row.pool_record)),
              ref: row.ref,
              metadata: meta,
            });
          }
          out.sort((a, b) => compareAscii(`${a.account}:${a.pool.id}`, `${b.account}:${b.pool.id}`));
          return out.slice(0, limit);
        });
      } catch (err) {
        rethrowMapped(err);
      }
    },

    async listCampaignClaims(tenantInput, actorUserId, accountInput, poolIdInput) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        const account = assertKeyHex(accountInput, 'account');
        const poolId = assertHex32(poolIdInput, 'poolId');
        await authorizeMember(options.db, tenant, actorUserId, 'vault:read', account);

        return await runRewardsTenantTx(options.db, tenant, async (tx) => {
          const rows = await tx.query<{ nullifier: string; tx: string; q: string | number | bigint }>(
            `SELECT nullifier, tx, q FROM claim
             WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4
             ORDER BY nullifier ASC`,
            [tenant.org, tenant.network, account, poolId],
          );
          return rows.map((r) => ({
            account,
            poolId,
            nullifier: r.nullifier,
            tx: r.tx,
            q: String(r.q),
          }));
        });
      } catch (err) {
        rethrowMapped(err);
      }
    },

    async verifyCampaignConservation(tenantInput, actorUserId, accountInput, poolIdInput) {
      let tenant: TenantScope;
      try {
        tenant = validateTenantScope(tenantInput);
        if (tenant.network !== genesis) {
          throw new RewardsError('SCOPE', 'NETWORK_GENESIS_MISMATCH', 'Tenant network differs from bridge genesis');
        }
        const account = assertKeyHex(accountInput, 'account');
        const poolId = assertHex32(poolIdInput, 'poolId');
        await authorizeMember(options.db, tenant, actorUserId, 'vault:read', account);

        return await runRewardsTenantTx(options.db, tenant, async (tx) => {
          const row = await tx.queryOne<{ pool_record: string | Record<string, unknown> }>(
            'SELECT pool_record FROM campaign WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4',
            [tenant.org, tenant.network, account, poolId],
          );
          if (!row) {
            throw new RewardsError('ABSENT', 'CAMPAIGN_NOT_FOUND', `Campaign ${poolId} not found`);
          }
          const metaRow = await readCampaignMetadataRow(tx, tenant, poolId);
          if (!metaRow) {
            throw new RewardsError('ABSENT', 'CAMPAIGN_META_ABSENT', `Campaign metadata ${poolId} not found`);
          }
          const claims = await tx.query<{ nullifier: string; q: string | number | bigint }>(
            `SELECT nullifier, q FROM claim
             WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4
             ORDER BY nullifier ASC`,
            [tenant.org, tenant.network, account, poolId],
          );
          const pool = parsePool(parseJsonColumn<unknown>(row.pool_record));
          const meta = metaRow.record;
          let claimRowsSum = 0n;
          const claimNullifiers = new Set<string>();
          for (const c of claims) {
            claimRowsSum += BigInt(c.q);
            claimNullifiers.add(c.nullifier);
          }

          const usedSetEqual =
            claimNullifiers.size === pool.usedHashes.length &&
            pool.usedHashes.every((h) => claimNullifiers.has(h));
          const initialBig = BigInt(meta.initialRemaining);
          const accounted = claimRowsSum + BigInt(pool.remaining) + BigInt(meta.recoveredRemaining);
          const conserved =
            usedSetEqual &&
            claimRowsSum === BigInt(meta.claimedTotal) &&
            BigInt(claims.length) === BigInt(meta.claimCount) &&
            initialBig === accounted;

          return {
            poolId,
            account,
            status: meta.status,
            initialRemaining: meta.initialRemaining,
            claimedTotal: meta.claimedTotal,
            claimRowsSum: String(claimRowsSum),
            currentRemaining: pool.remaining,
            recoveredRemaining: meta.recoveredRemaining,
            conserved,
            claimCount: claims.length,
            usedHashesCount: pool.usedHashes.length,
            revokedHashesCount: pool.revokedHashes.length,
          };
        });
      } catch (err) {
        rethrowMapped(err);
      }
    },
  };
}
