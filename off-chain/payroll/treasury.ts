import { lock as parseLock } from '../../shared/v2/index.ts';
import type { Action, Draft, Lock, Read, Scope, Witness } from '../../shared/v2/index.ts';
import type { BuiltSettlementResult, SettlementEngine } from '../engine/src/v2/settlement/index.ts';
import { authorizeMember } from '../org/src/base/index.ts';
import type { DbAdapter, DbSession, PageResult, TenantScope } from '../org/src/base/index.ts';
import {
  cancelAllocation,
  confirmAllocation,
  createLiveTreasuryExecutionDeps,
  createSettlementAllocateBuilder,
  exportTreasuryReportCsv,
  exportTreasuryReportJson,
  generateTreasuryReport,
  getAvailableTreasury,
  getVaultTreasuryAccounting,
  listAllocations,
  reconcileTreasuryState,
  requestAllocation,
  submitAllocationWithEngine,
  verifyInternalNetZero,
} from '../org/src/treasury/index.ts';
import type {
  AllocateBuilder,
  AllocationIntentRecord,
  InternalNetAuditReport,
  LiveTreasuryExecutionDepsOptions,
  ReconcileTreasuryReport,
  SettlementAllocateContext,
  TreasuryExecutionDeps,
  TreasuryFinancialReport,
  TreasuryReportQuery,
  TreasuryService,
  VaultTreasuryAccounting,
} from '../org/src/treasury/index.ts';
import { lockDatumHash } from './cbor.ts';
import {
  ConsentConflictGuard,
  verifyReinvestIntent,
} from './consent.ts';
import type {
  ContractorConsentPayload,
  CoseVerifier,
  ReinvestIntentPayload,
  SignatureProof,
} from './consent.ts';
import {
  assertAmount,
  assertHex56,
  assertHex64,
  assertOutRef,
  assertPositiveAmount,
  assertUuidV4,
  canonicalJson,
  failPayroll,
} from './errors.ts';
import type { Asset } from './errors.ts';
import {
  bech32OrHexToAddressHex,
  buildCoreAllocateCreateLockDraft,
  buildCreateLockDraft,
  buildReinvestTransferDraft,
  requiredAllocateQuantityForLock,
} from './tx.ts';
import type {
  BuiltPayrollDraft,
  MeshUtxoLike,
  PayrollChainEnv,
  PayrollScriptInstance,
  ReferenceScriptSpec,
} from './tx.ts';
import {
  ADA_ASSET,
  assertWellFormedLock,
  assetEqual,
  evaluatePayrollTransition,
} from './vesting.ts';

export type PayrollScheduleStatus =
  | 'reserved'
  | 'submitted'
  | 'active'
  | 'partially-claimed'
  | 'completed'
  | 'cancelled-unfunded'
  | 'rolled-back';

export type ReinvestRecordEntry = {
  readonly intentId: string;
  readonly tx: string;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly block: string;
  readonly slot: string;
};

export type PayrollLockSnapshot = {
  readonly lock: Lock;
  readonly ref: string;
  readonly block: string;
  readonly slot: string;
  readonly tx: string;
};

export type PayrollScheduleRecord = {
  readonly id: string;
  readonly account: string;
  readonly parentAccount: string | null;
  readonly idempotencyKey: string;
  readonly allocationId: string | null;
  readonly departmentId: string | null;
  readonly poolId: string | null;
  readonly status: PayrollScheduleStatus;
  readonly lock: Lock;
  readonly scriptHash: string;
  readonly lockAddress: string;
  readonly lockAddressHex: string;
  readonly genesis32: string;
  readonly seedRef: string;
  readonly fundingTx: string | null;
  readonly fundingBlock: string | null;
  readonly fundingSlot: string | null;
  readonly currentRef: string | null;
  readonly lastTx: string | null;
  readonly lastBlock: string | null;
  readonly lastSlot: string | null;
  readonly reserveFundedByAccount: boolean;
  readonly consentDigest: string;
  readonly consentNonce: string;
  readonly stateVersion: string;
  readonly lastCanonicalSnapshot: PayrollLockSnapshot | null;
  readonly reinvestHistory: ReadonlyArray<ReinvestRecordEntry>;
  readonly updatedAtMs: string;
  readonly version: string;
};

export type PayrollSqlRow = {
  readonly orgId: string;
  readonly network: string;
  readonly account: string;
  readonly id: string;
  readonly lockRecord: Lock;
  readonly ref: string;
};

export type PayrollAssetLockedSummary = {
  readonly asset: Asset;
  readonly principalRemaining: string;
  readonly reserveLocked: string;
  readonly totalLocked: string;
};

export type PayrollTreasuryReconciliationReport = {
  readonly orgId: string;
  readonly network: string;
  readonly account: string;
  readonly parentAccount: string | null;
  readonly locksTotalCount: number;
  readonly activeLocksCount: number;
  readonly completedLocksCount: number;
  readonly rolledBackLocksCount: number;
  readonly expectedLockedByAsset: ReadonlyArray<PayrollAssetLockedSummary>;
  readonly treasuryAccounting: VaultTreasuryAccounting;
  readonly internalNetZero: InternalNetAuditReport;
  readonly matched: boolean;
  readonly mismatches: ReadonlyArray<string>;
};

export type PayrollAllocateDraftPlan = {
  readonly lock: Lock;
  readonly script: PayrollScriptInstance;
  readonly env: PayrollChainEnv;
  readonly changeAddress: string;
  readonly collateralUtxo: MeshUtxoLike | string;
  readonly lockerSignerKeyHashes: ReadonlyArray<string>;
  readonly consent?: {
    readonly network: string;
    readonly consent: ContractorConsentPayload | unknown;
    readonly proof: SignatureProof | unknown;
    readonly nowMs: string;
    readonly expectedStateVersion?: string;
    readonly verifyCose?: CoseVerifier;
  };
  readonly mode: 'CreateLock' | 'CoreAllocateCreateLock' | 'SettlementAllocate';
  readonly fundingUtxos?: ReadonlyArray<MeshUtxoLike | string>;
  readonly settlementAllocate?: {
    readonly engine: Pick<SettlementEngine, 'buildAction'>;
    readonly scope: Scope;
    readonly context: SettlementAllocateContext;
  };
  readonly coreAllocate?: {
    readonly coreScriptCode?: string;
    readonly coreReferenceScript?: ReferenceScriptSpec;
    readonly payrollReferenceScript?: ReferenceScriptSpec;
    readonly coreStateUtxo: MeshUtxoLike | string;
    readonly nextCoreStateDatumHex: string;
    readonly nextCoreStateValue: Readonly<Record<string, bigint>>;
    readonly allocateEnvelopeRedeemerHex: string;
    readonly externalFundingUtxos: ReadonlyArray<MeshUtxoLike | string>;
    readonly requiredSignerKeyHashes: ReadonlyArray<string>;
  };
};

export type PayrollDevnetS2StepId =
  | 'create-consent'
  | 'reserve-treasury-allocation'
  | 'build-and-submit-create-lock'
  | 'confirm-allocation-and-record-lock'
  | 'partial-claim-and-record'
  | 'final-claim-or-complete-burn'
  | 'reconcile-and-verify-reports';

export type PayrollDevnetS2Plan = {
  readonly milestone: 'M10B';
  readonly scenario: 'S2';
  readonly genesis32: string;
  readonly lockId: string;
  readonly asset: Asset;
  readonly total: string;
  readonly reserve: string;
  readonly partialClaimQ: string;
  readonly remainingClaimQ: string;
  readonly steps: ReadonlyArray<{
    readonly id: PayrollDevnetS2StepId;
    readonly description: string;
    readonly requiresBurnNft: boolean;
  }>;
  readonly requiredEvidenceFields: readonly [
    'beforeUtxos',
    'afterUtxos',
    'txIds',
    'units',
    'points',
    'accountingSnapshot',
  ];
};

function assetKey(asset: Asset): string {
  return asset.policy === '' && asset.name === '' ? 'lovelace' : `${asset.policy}.${asset.name}`;
}

function compareAssetAsc(a: Asset, b: Asset): number {
  const ka = assetKey(a);
  const kb = assetKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function canonicalAssetJson(asset: Asset): string {
  return canonicalJson({ name: asset.name, policy: asset.policy });
}

function parseJsonColumn<T>(value: unknown): T {
  if (typeof value === 'string') {
    return JSON.parse(value) as T;
  }
  return value as T;
}

function isRowCanonical(canonical: number | boolean | null | undefined): boolean {
  return canonical === true || canonical === 1;
}

function payrollMetaId(lockId: string): string {
  return `payroll:${assertHex64(lockId, 'lock.id')}`;
}

export function verifyTreasuryAllocationTarget(input: {
  readonly lock: Lock;
  readonly script: PayrollScriptInstance;
  readonly action: Extract<Action, { name: 'Allocate' }>;
}): void {
  const lock = assertWellFormedLock(parseLock(input.lock));
  const actionTargetHex = bech32OrHexToAddressHex(input.action.targetAddress);
  if (actionTargetHex !== input.script.lockAddressHex) {
    failPayroll(
      'SCOPE',
      'ALLOCATE_TARGET_MISMATCH',
      `Allocate targetAddress ${actionTargetHex} does not match payroll lockAddress ${input.script.lockAddressHex}`,
    );
  }
  const expectedDatumHash = lockDatumHash(lock);
  if (input.action.datumHash.toLowerCase() !== expectedDatumHash) {
    failPayroll(
      'CONFLICT',
      'ALLOCATE_DATUM_HASH_MISMATCH',
      `Allocate datumHash ${input.action.datumHash} does not match Lock datum hash ${expectedDatumHash}`,
    );
  }
  if (!assetEqual(input.action.asset, lock.asset)) {
    failPayroll('INVALID', 'ALLOCATE_ASSET_MISMATCH', 'Allocate asset does not match Lock asset');
  }
  const expectedQ = requiredAllocateQuantityForLock(lock);
  if (input.action.q !== expectedQ) {
    failPayroll(
      'POLICY',
      'ALLOCATE_AMOUNT_MISMATCH',
      `Allocate quantity ${input.action.q} must equal ${expectedQ}`,
    );
  }
}

export function createPayrollAllocateBuilder(options: {
  readonly resolvePlan: (
    action: Extract<Action, { name: 'Allocate' }>,
    childAccount: string,
    read: Read,
  ) => Promise<PayrollAllocateDraftPlan | null> | PayrollAllocateDraftPlan | null;
  readonly guard?: ConsentConflictGuard;
}): AllocateBuilder & {
  getBuiltDraftByBodyHash(bodyHash: string): BuiltPayrollDraft | undefined;
  getBuiltSettlementByBodyHash(bodyHash: string): BuiltSettlementResult | undefined;
} {
  const builtByBodyHash = new Map<string, BuiltPayrollDraft>();
  const builtSettlementByBodyHash = new Map<string, BuiltSettlementResult>();
  const approvedConsentByKey = new Map<string, string>();
  const guard = options.guard ?? new ConsentConflictGuard();

  return {
    getBuiltDraftByBodyHash(bodyHash: string): BuiltPayrollDraft | undefined {
      return builtByBodyHash.get(bodyHash.toLowerCase());
    },

    getBuiltSettlementByBodyHash(bodyHash: string): BuiltSettlementResult | undefined {
      return builtSettlementByBodyHash.get(bodyHash.toLowerCase());
    },

    async buildAllocate(
      read: Read,
      action: Extract<Action, { name: 'Allocate' }>,
      childAccount: string,
    ): Promise<Draft> {
      if (read.confidence === 'stale') {
        failPayroll('STALE', 'STALE_READ', 'Chain read is stale; cannot build payroll Allocate draft', null, true);
      }
      const plan = await options.resolvePlan(action, childAccount, read);
      if (!plan) {
        failPayroll('ABSENT', 'PAYROLL_PLAN_ABSENT', `No payroll schedule plan found for datumHash ${action.datumHash}`);
      }
      verifyTreasuryAllocationTarget({
        lock: plan.lock,
        script: plan.script,
        action,
      });
      if (plan.consent) {
        const stateVer = plan.consent.expectedStateVersion ?? read.state.version;
        const consentPayload = plan.consent.consent as { nonce?: string } | null;
        const consentNonce = consentPayload && typeof consentPayload.nonce === 'string' ? consentPayload.nonce : null;
        const approvalKey = `${plan.lock.id}:${stateVer}:${plan.consent.network}`;
        if (!consentNonce || approvedConsentByKey.get(approvalKey) !== consentNonce) {
          const verified = await guard.approveFunding({
            lock: plan.lock,
            network: plan.consent.network,
            consent: plan.consent.consent,
            proof: plan.consent.proof,
            nowMs: plan.consent.nowMs,
            expectedStateVersion: stateVer,
            verifyCose: plan.consent.verifyCose,
          });
          approvedConsentByKey.set(approvalKey, verified.nonce);
        }
      }

      if (plan.mode === 'SettlementAllocate') {
        const sa = plan.settlementAllocate;
        if (!sa) {
          failPayroll('INVALID', 'MISSING_SETTLEMENT_ALLOCATE_INPUTS', 'settlementAllocate inputs required for SettlementAllocate');
        }
        const settlementBuilder = createSettlementAllocateBuilder({
          engine: sa.engine,
          scope: sa.scope,
          resolveBuildContext: () => sa.context,
          onBuilt: (res) => {
            builtSettlementByBodyHash.set(res.draft.bodyHash.toLowerCase(), res);
          },
        });
        return await settlementBuilder.buildAllocate(read, action, childAccount);
      }

      let built: BuiltPayrollDraft;
      if (plan.mode === 'CoreAllocateCreateLock') {
        if (!plan.coreAllocate) {
          failPayroll('INVALID', 'MISSING_CORE_ALLOCATE_INPUTS', 'coreAllocate inputs required for CoreAllocateCreateLock');
        }
        built = await buildCoreAllocateCreateLockDraft({
          coreScriptCode: plan.coreAllocate.coreScriptCode,
          coreReferenceScript: plan.coreAllocate.coreReferenceScript,
          payrollReferenceScript: plan.coreAllocate.payrollReferenceScript,
          coreStateUtxo: plan.coreAllocate.coreStateUtxo,
          nextCoreStateDatumHex: plan.coreAllocate.nextCoreStateDatumHex,
          nextCoreStateValue: plan.coreAllocate.nextCoreStateValue,
          allocateEnvelopeRedeemerHex: plan.coreAllocate.allocateEnvelopeRedeemerHex,
          payrollScript: plan.script,
          lock: plan.lock,
          externalFundingUtxos: plan.coreAllocate.externalFundingUtxos,
          collateralUtxo: plan.collateralUtxo,
          requiredSignerKeyHashes: plan.coreAllocate.requiredSignerKeyHashes,
          changeAddress: plan.changeAddress,
          env: plan.env,
        });
      } else {
        if (!plan.fundingUtxos || plan.fundingUtxos.length === 0) {
          failPayroll('INVALID', 'MISSING_FUNDING_UTXOS', 'fundingUtxos required for CreateLock allocate draft');
        }
        built = await buildCreateLockDraft({
          script: plan.script,
          lock: plan.lock,
          fundingUtxos: plan.fundingUtxos,
          collateralUtxo: plan.collateralUtxo,
          lockerSignerKeyHashes: plan.lockerSignerKeyHashes,
          changeAddress: plan.changeAddress,
          env: plan.env,
        });
      }

      builtByBodyHash.set(built.draft.bodyHash.toLowerCase(), built);
      return built.draft;
    },
  };
}

export type PayrollVaultRow = {
  readonly orgId: string;
  readonly network: string;
  readonly account: string;
  readonly vaultType: 'dedicated' | 'default' | 'shared' | 'treasury' | 'child';
  readonly manifest: Record<string, unknown>;
  readonly version: string;
};

async function readPayrollMetadataInTx(
  tx: DbSession,
  tenant: TenantScope,
  lockId: string,
): Promise<{ readonly version: bigint; readonly record: PayrollScheduleRecord } | null> {
  const row = await tx.queryOne<{
    version: number | string | bigint;
    record: unknown;
  }>(
    `SELECT version, record
     FROM page_metadata
     WHERE org_id = $1 AND network = $2 AND page = 'payroll' AND id = $3`,
    [tenant.org, tenant.network, payrollMetaId(lockId)],
  );
  if (!row) return null;
  return {
    version: BigInt(row.version),
    record: parseJsonColumn<PayrollScheduleRecord>(row.record),
  };
}

async function writePayrollMetadataCasInTx(
  tx: DbSession,
  tenant: TenantScope,
  lockId: string,
  expectedVersion: bigint | null,
  record: PayrollScheduleRecord,
): Promise<void> {
  const id = payrollMetaId(lockId);
  const payloadJson = JSON.stringify(record);
  if (expectedVersion === null) {
    const existing = await tx.queryOne<{ id: string }>(
      `SELECT id FROM page_metadata
       WHERE org_id = $1 AND network = $2 AND page = 'payroll' AND id = $3`,
      [tenant.org, tenant.network, id],
    );
    if (existing) {
      failPayroll('CONFLICT', 'PAYROLL_METADATA_EXISTS', `Payroll schedule ${lockId} already exists`);
    }
    await tx.execute(
      `INSERT INTO page_metadata (org_id, network, page, id, record, version)
       VALUES ($1, $2, 'payroll', $3, $4, $5)`,
      [tenant.org, tenant.network, id, payloadJson, BigInt(record.version)],
    );
    return;
  }

  const nextVersion = BigInt(record.version);
  const affected = await tx.execute(
    `UPDATE page_metadata
     SET record = $1, version = $2
     WHERE org_id = $3 AND network = $4 AND page = 'payroll' AND id = $5 AND version = $6`,
    [payloadJson, nextVersion, tenant.org, tenant.network, id, expectedVersion],
  );
  if (affected !== 1) {
    failPayroll('CONFLICT', 'PAYROLL_VERSION_CONFLICT', `Concurrent modification on payroll schedule ${lockId}`);
  }
}

async function assertVaultExistsInTx(
  tx: DbSession,
  tenant: TenantScope,
  account: string,
  label: string,
): Promise<PayrollVaultRow> {
  const row = await tx.queryOne<{
    org_id: string;
    network: string;
    account: string;
    vault_type: PayrollVaultRow['vaultType'];
    manifest: unknown;
    version: number | string | bigint;
  }>(
    `SELECT org_id, network, account, vault_type, manifest, version
     FROM vault
     WHERE org_id = $1 AND network = $2 AND account = $3`,
    [tenant.org, tenant.network, account],
  );
  if (!row) {
    failPayroll('ABSENT', 'VAULT_NOT_FOUND', `${label} ${account} is not registered in vault`);
  }
  return {
    orgId: row.org_id,
    network: row.network,
    account: row.account,
    vaultType: row.vault_type,
    manifest: parseJsonColumn<Record<string, unknown>>(row.manifest),
    version: String(row.version),
  };
}

async function ensureCanonicalBlockInTx(tx: DbSession, network: string, block: string): Promise<string> {
  const row = await tx.queryOne<{ canonical: number | boolean; slot: number | string | bigint }>(
    `SELECT canonical, slot FROM block_map WHERE network = $1 AND block = $2`,
    [network, block],
  );
  if (!row || !isRowCanonical(row.canonical)) {
    failPayroll('CONFLICT', 'NON_CANONICAL_BLOCK', `Block ${block} is absent or non-canonical`);
  }
  return String(row.slot);
}

async function insertJournalLegIdempotentInTx(
  tx: DbSession,
  tenant: TenantScope,
  input: {
    readonly account: string;
    readonly txHash: string;
    readonly outputIndex: number;
    readonly asset: Asset;
    readonly leg: string;
    readonly block: string;
    readonly q: bigint;
    readonly direction: 'credit' | 'debit';
    readonly category: 'allocate' | 'payroll' | 'reserve' | 'fund' | 'internal';
  },
): Promise<void> {
  const assetJson = canonicalAssetJson(input.asset);
  const existing = await tx.queryOne<{
    block: string;
    q: number | string | bigint;
    direction: string;
    category: string;
  }>(
    `SELECT block, q, direction, category
     FROM journal
     WHERE org_id = $1 AND network = $2 AND account = $3 AND tx = $4
       AND output_index = $5 AND asset = $6 AND leg = $7 AND canonical = TRUE`,
    [tenant.org, tenant.network, input.account, input.txHash, input.outputIndex, assetJson, input.leg],
  );
  if (existing) {
    if (
      existing.block !== input.block ||
      String(existing.q) !== String(input.q) ||
      existing.direction !== input.direction ||
      existing.category !== input.category
    ) {
      failPayroll('CONFLICT', 'JOURNAL_LEG_CONFLICT', `Conflicting journal leg ${input.leg} for tx ${input.txHash}`);
    }
    return;
  }

  await tx.execute(
    `INSERT INTO journal (org_id, network, account, tx, output_index, asset, leg, block, q, direction, category, canonical)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)`,
    [
      tenant.org,
      tenant.network,
      input.account,
      input.txHash,
      input.outputIndex,
      assetJson,
      input.leg,
      input.block,
      input.q,
      input.direction,
      input.category,
    ],
  );
}

export function createPayrollLiveTreasuryDeps(
  options: LiveTreasuryExecutionDepsOptions & { readonly payrollAllocateBuilder?: AllocateBuilder },
) {
  return createLiveTreasuryExecutionDeps({
    ...options,
    allocateBuilder: options.allocateBuilder ?? options.payrollAllocateBuilder,
  });
}

export function createPayrollTreasuryAdapter(options: {
  readonly db: DbAdapter;
  readonly consentGuard?: ConsentConflictGuard;
  readonly service?: TreasuryService;
  readonly liveDeps?: LiveTreasuryExecutionDepsOptions & { readonly payrollAllocateBuilder?: AllocateBuilder };
  readonly deps?: TreasuryExecutionDeps;
  readonly clock?: () => bigint;
}) {
  const { db } = options;
  const guard = options.consentGuard ?? new ConsentConflictGuard();
  const liveBundle = options.liveDeps ? createPayrollLiveTreasuryDeps(options.liveDeps) : null;
  const baseDeps: TreasuryExecutionDeps = {
    ...(liveBundle ? liveBundle.deps : {}),
    ...(options.deps ?? {}),
    ...(options.clock ? { clock: options.clock } : {}),
  };
  if (options.service && Object.keys(baseDeps).length > 0) {
    options.service.setExecutionDeps(baseDeps);
  }

  return {
    service: options.service ?? null,
    deps: baseDeps,
    settlement: liveBundle ? liveBundle.settlement : null,

    async reserveAuthorizedSchedule(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly account: string;
      readonly parentAccount?: string;
      readonly idempotencyKey: string;
      readonly lock: Lock;
      readonly script: PayrollScriptInstance;
      readonly consent: {
        readonly network: string;
        readonly payload: ContractorConsentPayload | unknown;
        readonly proof: SignatureProof | unknown;
        readonly nowMs: string;
        readonly expectedStateVersion: string;
        readonly verifyCose?: CoseVerifier;
      };
      readonly allocation?: {
        readonly sourceRef?: string;
        readonly departmentId?: string;
        readonly poolId?: string;
        readonly expectedTreasuryVersion?: string;
        readonly deps?: TreasuryExecutionDeps;
      };
      readonly reserveFundedByAccount?: boolean;
      readonly nowMs?: string;
    }): Promise<{
      readonly created: boolean;
      readonly schedule: PayrollScheduleRecord;
      readonly allocation: AllocationIntentRecord | null;
      readonly availableBefore: string;
      readonly availableAfter: string;
    }> {
      const account = assertHex56(input.account, 'account');
      const parentAccount = input.parentAccount ? assertHex56(input.parentAccount, 'parentAccount') : null;
      const idempotencyKey = assertUuidV4(input.idempotencyKey, 'idempotencyKey');
      const lock = assertWellFormedLock(parseLock(input.lock));
      if (BigInt(lock.claimed) !== 0n) {
        failPayroll('INVALID', 'NONZERO_INITIAL_CLAIMED', 'New schedule lock must start with claimed == 0');
      }
      await authorizeMember(db, input.tenant, input.actorUserId, 'proposal:create');

      const existingBefore = await db.withTenantTx(input.tenant, async (tx) => {
        await assertVaultExistsInTx(tx, input.tenant, account, 'Payroll vault');
        if (parentAccount) {
          await assertVaultExistsInTx(tx, input.tenant, parentAccount, 'Parent treasury vault');
        }
        return await readPayrollMetadataInTx(tx, input.tenant, lock.id);
      });

      if (existingBefore) {
        if (existingBefore.record.idempotencyKey !== idempotencyKey) {
          failPayroll('CONFLICT', 'DUPLICATE_LOCK_ID', `Lock ${lock.id} already exists under another idempotencyKey`);
        }
        const avail =
          options.service && !input.allocation?.deps
            ? await options.service.getAvailableTreasury(
                input.tenant,
                input.actorUserId,
                parentAccount ?? account,
                lock.asset,
              )
            : await getAvailableTreasury(
                db,
                input.tenant,
                input.actorUserId,
                parentAccount ?? account,
                lock.asset,
                input.allocation?.deps ?? baseDeps,
              );
        return {
          created: false,
          schedule: existingBefore.record,
          allocation: null,
          availableBefore: avail.availableUnallocated,
          availableAfter: avail.availableUnallocated,
        };
      }

      const verifiedConsent = await guard.approveFunding({
        lock,
        network: input.consent.network,
        consent: input.consent.payload,
        proof: input.consent.proof,
        nowMs: input.consent.nowMs,
        expectedStateVersion: input.consent.expectedStateVersion,
        verifyCose: input.consent.verifyCose,
      });

      let allocResult: {
        readonly created: boolean;
        readonly allocation: AllocationIntentRecord;
        readonly availableBefore: string;
        readonly availableAfter: string;
      } | null = null;

      if (parentAccount) {
        const allocQ = requiredAllocateQuantityForLock(lock);
        const allocInput = {
          idempotencyKey,
          child: account,
          targetAddress: input.script.lockAddressHex,
          datumHash: lockDatumHash(lock),
          asset: lock.asset,
          q: allocQ,
          ...(input.allocation?.sourceRef ? { ref: input.allocation.sourceRef } : {}),
          ...(input.allocation?.departmentId ? { departmentId: input.allocation.departmentId } : {}),
          ...(input.allocation?.poolId ? { poolId: input.allocation.poolId } : {}),
          ...(input.allocation?.expectedTreasuryVersion
            ? { expectedTreasuryVersion: input.allocation.expectedTreasuryVersion }
            : {}),
        };
        allocResult =
          options.service && !input.allocation?.deps
            ? await options.service.requestAllocation(
                input.tenant,
                input.actorUserId,
                parentAccount,
                allocInput,
              )
            : await requestAllocation(
                db,
                input.tenant,
                input.actorUserId,
                parentAccount,
                allocInput,
                input.allocation?.deps ?? baseDeps,
              );
      } else {
        const avail =
          options.service && !input.allocation?.deps
            ? await options.service.getAvailableTreasury(
                input.tenant,
                input.actorUserId,
                account,
                lock.asset,
              )
            : await getAvailableTreasury(
                db,
                input.tenant,
                input.actorUserId,
                account,
                lock.asset,
                input.allocation?.deps ?? baseDeps,
              );
        const requiredAssetQ = BigInt(requiredAllocateQuantityForLock(lock));
        if (requiredAssetQ > BigInt(avail.availableUnallocated)) {
          failPayroll(
            'POLICY',
            'INSUFFICIENT_TREASURY_AVAILABLE',
            `Requested payroll allocation ${requiredAssetQ} exceeds available ${avail.availableUnallocated}`,
          );
        }
        if (lock.asset.policy !== '' && input.reserveFundedByAccount !== false) {
          const adaAvail =
            options.service && !input.allocation?.deps
              ? await options.service.getAvailableTreasury(
                  input.tenant,
                  input.actorUserId,
                  account,
                  ADA_ASSET,
                )
              : await getAvailableTreasury(
                  db,
                  input.tenant,
                  input.actorUserId,
                  account,
                  ADA_ASSET,
                  input.allocation?.deps ?? baseDeps,
                );
          if (BigInt(lock.reserve) > BigInt(adaAvail.availableUnallocated)) {
            failPayroll(
              'POLICY',
              'INSUFFICIENT_RESERVE_ADA',
              `Requested reserve ${lock.reserve} exceeds available ADA ${adaAvail.availableUnallocated}`,
            );
          }
        }
      }

      const nowStr = input.nowMs ?? String(Date.now());
      const schedule: PayrollScheduleRecord = {
        id: lock.id,
        account,
        parentAccount,
        idempotencyKey,
        allocationId: allocResult ? allocResult.allocation.idempotencyKey : null,
        departmentId: input.allocation?.departmentId ?? null,
        poolId: input.allocation?.poolId ?? null,
        status: 'reserved',
        lock,
        scriptHash: input.script.scriptHash,
        lockAddress: input.script.lockAddress,
        lockAddressHex: input.script.lockAddressHex,
        genesis32: input.script.genesis32,
        seedRef: input.script.seedRef,
        fundingTx: null,
        fundingBlock: null,
        fundingSlot: null,
        currentRef: null,
        lastTx: null,
        lastBlock: null,
        lastSlot: null,
        reserveFundedByAccount: input.reserveFundedByAccount ?? true,
        consentDigest: verifiedConsent.consentDigest,
        consentNonce: verifiedConsent.nonce,
        stateVersion: input.consent.expectedStateVersion,
        lastCanonicalSnapshot: null,
        reinvestHistory: [],
        updatedAtMs: nowStr,
        version: '1',
      };

      await db.withTenantTx(input.tenant, async (tx) => {
        await writePayrollMetadataCasInTx(tx, input.tenant, lock.id, null, schedule);
      });

      const availAfter =
        options.service && !input.allocation?.deps
          ? await options.service.getAvailableTreasury(
              input.tenant,
              input.actorUserId,
              parentAccount ?? account,
              lock.asset,
            )
          : await getAvailableTreasury(
              db,
              input.tenant,
              input.actorUserId,
              parentAccount ?? account,
              lock.asset,
              input.allocation?.deps ?? baseDeps,
            );
      return {
        created: true,
        schedule,
        allocation: allocResult ? allocResult.allocation : null,
        availableBefore: allocResult ? allocResult.availableBefore : availAfter.availableUnallocated,
        availableAfter: allocResult ? allocResult.availableAfter : availAfter.availableUnallocated,
      };
    },

    async submitAuthorizedAllocation(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly lockId: string;
      readonly witness: Witness;
      readonly deps?: TreasuryExecutionDeps;
      readonly nowMs?: string;
    }): Promise<{
      readonly allocation: AllocationIntentRecord;
      readonly schedule: PayrollScheduleRecord;
    }> {
      const lockId = assertHex64(input.lockId, 'lockId');
      await authorizeMember(db, input.tenant, input.actorUserId, 'vault:write_metadata');

      const metaBefore = await db.withTenantTx(input.tenant, async (tx) => {
        const meta = await readPayrollMetadataInTx(tx, input.tenant, lockId);
        if (!meta) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} not found`);
        }
        return meta;
      });

      const rec = metaBefore.record;
      if (!rec.parentAccount || !rec.allocationId) {
        failPayroll('INVALID', 'NO_PARENT_ALLOCATION', `Payroll schedule ${lockId} has no parent allocation`);
      }

      const resolvedDeps = input.deps ?? baseDeps;
      const alloc =
        options.service && !input.deps
          ? await options.service.submitAllocation(
              input.tenant,
              input.actorUserId,
              rec.parentAccount,
              rec.idempotencyKey,
              input.witness,
            )
          : await submitAllocationWithEngine(
              db,
              input.tenant,
              input.actorUserId,
              rec.parentAccount,
              rec.idempotencyKey,
              input.witness,
              resolvedDeps,
            );

      if (rec.status !== 'reserved' || alloc.status !== 'submitted') {
        return { allocation: alloc, schedule: rec };
      }

      const nowStr = input.nowMs ?? String(Date.now());
      let updated!: PayrollScheduleRecord;
      await db.withTenantTx(input.tenant, async (txSession) => {
        const fresh = await readPayrollMetadataInTx(txSession, input.tenant, lockId);
        if (!fresh) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} disappeared`);
        }
        updated = {
          ...fresh.record,
          status: 'submitted',
          lastTx: alloc.tx,
          updatedAtMs: nowStr,
          version: String(fresh.version + 1n),
        };
        await writePayrollMetadataCasInTx(txSession, input.tenant, lockId, fresh.version, updated);
      });

      return { allocation: alloc, schedule: updated };
    },

    async cancelUnfundedReservation(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly lockId: string;
      readonly reason?: string;
      readonly nowMs?: string;
    }): Promise<PayrollScheduleRecord> {
      const lockId = assertHex64(input.lockId, 'lockId');
      await authorizeMember(db, input.tenant, input.actorUserId, 'vault:write_metadata');

      const currentMeta = await db.withTenantTx(input.tenant, async (tx) => {
        const meta = await readPayrollMetadataInTx(tx, input.tenant, lockId);
        if (!meta) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} not found`);
        }
        return meta;
      });

      const rec = currentMeta.record;
      if (rec.status === 'cancelled-unfunded') {
        return rec;
      }
      if (rec.status !== 'reserved') {
        failPayroll(
          'POLICY',
          'EARLY_CANCELLATION_FORBIDDEN',
          `Cannot cancel payroll schedule ${lockId} in status ${rec.status}; funded locks settle only at end boundary ${rec.lock.end}`,
        );
      }

      if (rec.parentAccount && rec.allocationId) {
        if (options.service) {
          await options.service.cancelAllocation(
            input.tenant,
            input.actorUserId,
            rec.parentAccount,
            rec.idempotencyKey,
          );
        } else {
          await cancelAllocation(
            db,
            input.tenant,
            input.actorUserId,
            rec.parentAccount,
            rec.idempotencyKey,
            {},
          );
        }
      }

      const updated: PayrollScheduleRecord = {
        ...rec,
        status: 'cancelled-unfunded',
        updatedAtMs: input.nowMs ?? String(Date.now()),
        version: String(currentMeta.version + 1n),
      };
      await db.withTenantTx(input.tenant, async (tx) => {
        await writePayrollMetadataCasInTx(tx, input.tenant, lockId, currentMeta.version, updated);
      });
      return updated;
    },

    async recordFundedLock(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly lockId: string;
      readonly txHash: string;
      readonly outputIndex: number;
      readonly block: string;
      readonly deps?: TreasuryExecutionDeps;
      readonly nowMs?: string;
    }): Promise<PayrollScheduleRecord> {
      const lockId = assertHex64(input.lockId, 'lockId');
      const txHash = assertHex64(input.txHash, 'txHash');
      const block = assertHex64(input.block, 'block');
      if (!Number.isSafeInteger(input.outputIndex) || input.outputIndex < 0 || input.outputIndex > 99999) {
        failPayroll('INVALID', 'INVALID_OUTPUT_INDEX', 'outputIndex must be 0..99999');
      }
      const lockRef = assertOutRef(`${txHash}#${input.outputIndex}`, 'lockRef');
      await authorizeMember(db, input.tenant, input.actorUserId, 'vault:write_metadata');

      const metaBefore = await db.withTenantTx(input.tenant, async (tx) => {
        const meta = await readPayrollMetadataInTx(tx, input.tenant, lockId);
        if (!meta) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} not found`);
        }
        return meta;
      });

      const current = metaBefore.record;
      if (current.status === 'active' || current.status === 'partially-claimed' || current.status === 'completed') {
        if (current.fundingTx === txHash && current.fundingBlock === block) {
          return current;
        }
        failPayroll('CONFLICT', 'DUPLICATE_PAYROLL_FUNDING', `Payroll lock ${lockId} already funded by ${current.fundingTx}`);
      }
      if (current.status !== 'reserved' && current.status !== 'submitted') {
        failPayroll('CONFLICT', 'INVALID_STATUS_FOR_FUNDING', `Cannot confirm funding in status ${current.status}`);
      }

      if (current.parentAccount && current.allocationId) {
        const allocQ = requiredAllocateQuantityForLock(current.lock);
        const confirmPayload = {
          child: current.account,
          asset: current.lock.asset,
          q: allocQ,
          tx: txHash,
          outputIndex: String(input.outputIndex),
          block,
          idempotencyKey: current.idempotencyKey,
        };
        if (options.service && !input.deps) {
          await options.service.confirmAllocation(
            input.tenant,
            input.actorUserId,
            current.parentAccount,
            confirmPayload,
          );
        } else {
          await confirmAllocation(
            db,
            input.tenant,
            input.actorUserId,
            current.parentAccount,
            confirmPayload,
            input.deps ?? baseDeps,
          );
        }
      }

      const nowStr = input.nowMs ?? String(Date.now());
      let updated!: PayrollScheduleRecord;

      await db.withTenantTx(input.tenant, async (txSession) => {
        const meta = await readPayrollMetadataInTx(txSession, input.tenant, lockId);
        if (!meta) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} disappeared`);
        }
        const slotStr = await ensureCanonicalBlockInTx(txSession, input.tenant.network, block);

        const existingPayroll = await txSession.queryOne<{ ref: string }>(
          `SELECT ref FROM payroll WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
          [input.tenant.org, input.tenant.network, current.account, lockId],
        );
        if (existingPayroll) {
          if (existingPayroll.ref !== lockRef) {
            failPayroll('CONFLICT', 'PAYROLL_REF_CONFLICT', `Payroll row ${lockId} already recorded with ref ${existingPayroll.ref}`);
          }
        } else {
          await txSession.execute(
            `INSERT INTO payroll (org_id, network, account, id, lock_record, ref)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [input.tenant.org, input.tenant.network, current.account, lockId, JSON.stringify(current.lock), lockRef],
          );
        }

        const totalBig = BigInt(current.lock.total);
        const reserveBig = BigInt(current.lock.reserve);
        const outIdx = input.outputIndex;
        const isAda = assetEqual(current.lock.asset, ADA_ASSET);

        await insertJournalLegIdempotentInTx(txSession, input.tenant, {
          account: current.account,
          txHash,
          outputIndex: outIdx,
          asset: current.lock.asset,
          leg: `payroll_out_${lockId.slice(0, 12)}`,
          block,
          q: totalBig,
          direction: 'debit',
          category: 'allocate',
        });
        await insertJournalLegIdempotentInTx(txSession, input.tenant, {
          account: current.account,
          txHash,
          outputIndex: outIdx,
          asset: current.lock.asset,
          leg: `payroll_lock_${lockId.slice(0, 12)}`,
          block,
          q: totalBig,
          direction: 'credit',
          category: 'payroll',
        });

        if (reserveBig > 0n) {
          if (!isAda && !current.reserveFundedByAccount) {
            await insertJournalLegIdempotentInTx(txSession, input.tenant, {
              account: current.account,
              txHash,
              outputIndex: outIdx,
              asset: ADA_ASSET,
              leg: `payroll_reserve_sponsor_${lockId.slice(0, 12)}`,
              block,
              q: reserveBig,
              direction: 'credit',
              category: 'fund',
            });
          }
          await insertJournalLegIdempotentInTx(txSession, input.tenant, {
            account: current.account,
            txHash,
            outputIndex: outIdx,
            asset: ADA_ASSET,
            leg: `payroll_reserve_out_${lockId.slice(0, 12)}`,
            block,
            q: reserveBig,
            direction: 'debit',
            category: 'allocate',
          });
          await insertJournalLegIdempotentInTx(txSession, input.tenant, {
            account: current.account,
            txHash,
            outputIndex: outIdx,
            asset: ADA_ASSET,
            leg: `payroll_reserve_lock_${lockId.slice(0, 12)}`,
            block,
            q: reserveBig,
            direction: 'credit',
            category: 'reserve',
          });
        }

        updated = {
          ...meta.record,
          status: 'active',
          fundingTx: txHash,
          fundingBlock: block,
          fundingSlot: slotStr,
          currentRef: lockRef,
          lastTx: txHash,
          lastBlock: block,
          lastSlot: slotStr,
          lastCanonicalSnapshot: {
            lock: current.lock,
            ref: lockRef,
            block,
            slot: slotStr,
            tx: txHash,
          },
          updatedAtMs: nowStr,
          version: String(meta.version + 1n),
        };
        await writePayrollMetadataCasInTx(txSession, input.tenant, lockId, meta.version, updated);
      });

      return updated;
    },

    async recordClaimSettlement(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly lockId: string;
      readonly action: { readonly name: 'Claim'; readonly q: string } | { readonly name: 'Complete' };
      readonly inputRef: string;
      readonly txHash: string;
      readonly nextLockRef: string | null;
      readonly block: string;
      readonly lowerMs: string;
      readonly upperMs?: string;
      readonly reserveReturnAccount?: string;
      readonly nowMs?: string;
    }): Promise<PayrollScheduleRecord> {
      const lockId = assertHex64(input.lockId, 'lockId');
      const inputRef = assertOutRef(input.inputRef, 'inputRef');
      const txHash = assertHex64(input.txHash, 'txHash');
      const block = assertHex64(input.block, 'block');
      const lowerMs = assertAmount(input.lowerMs, 'lowerMs');
      const upperMs = input.upperMs
        ? assertAmount(input.upperMs, 'upperMs')
        : String(BigInt(lowerMs) + 1000n);
      await authorizeMember(db, input.tenant, input.actorUserId, 'vault:write_metadata');

      const currentMeta = await db.withTenantTx(input.tenant, async (tx) => {
        const meta = await readPayrollMetadataInTx(tx, input.tenant, lockId);
        if (!meta) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} not found`);
        }
        return meta;
      });

      const rec = currentMeta.record;
      if (rec.status !== 'active' && rec.status !== 'partially-claimed') {
        if (rec.lastTx === txHash) return rec;
        failPayroll('CONFLICT', 'PAYROLL_NOT_ACTIVE', `Cannot claim payroll schedule ${lockId} in status ${rec.status}`);
      }
      if (rec.currentRef !== inputRef) {
        failPayroll(
          'CONFLICT',
          'STALE_LOCK_REF',
          `Claim inputRef ${inputRef} does not match current canonical lock ref ${rec.currentRef}`,
        );
      }

      if (input.action.name === 'Complete' && BigInt(lowerMs) < BigInt(rec.lock.end)) {
        failPayroll(
          'POLICY',
          'EARLY_CANCELLATION_FORBIDDEN',
          `Cannot complete or cancel payroll lock ${lockId} at ${lowerMs} before end ${rec.lock.end}`,
        );
      }

      const transition = evaluatePayrollTransition(rec.lock, input.action, lowerMs, upperMs);
      const nextLock = transition.nextLock;
      const isFinal = transition.isFinal;

      const resolvedNextRef = isFinal
        ? `${txHash}#0`
        : assertOutRef(input.nextLockRef, 'nextLockRef');

      const nowStr = input.nowMs ?? String(Date.now());
      let updated!: PayrollScheduleRecord;

      await db.withTenantTx(input.tenant, async (txSession) => {
        const meta = await readPayrollMetadataInTx(txSession, input.tenant, lockId);
        if (!meta) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} disappeared`);
        }
        const slotStr = await ensureCanonicalBlockInTx(txSession, input.tenant.network, block);

        await txSession.execute(
          `UPDATE payroll
           SET lock_record = $1, ref = $2
           WHERE org_id = $3 AND network = $4 AND account = $5 AND id = $6`,
          [
            JSON.stringify(nextLock),
            resolvedNextRef,
            input.tenant.org,
            input.tenant.network,
            meta.record.account,
            lockId,
          ],
        );

        const claimPayout = BigInt(transition.payout);
        const stepTag = `${meta.record.lock.claimed}_${nextLock.claimed}`;
        if (claimPayout > 0n) {
          await insertJournalLegIdempotentInTx(txSession, input.tenant, {
            account: meta.record.account,
            txHash,
            outputIndex: 0,
            asset: meta.record.lock.asset,
            leg: `payroll_claim_${lockId.slice(0, 8)}_${stepTag}`,
            block,
            q: claimPayout,
            direction: 'debit',
            category: 'payroll',
          });
        }

        if (isFinal && BigInt(meta.record.lock.reserve) > 0n) {
          const reserveBig = BigInt(meta.record.lock.reserve);
          await insertJournalLegIdempotentInTx(txSession, input.tenant, {
            account: meta.record.account,
            txHash,
            outputIndex: 0,
            asset: ADA_ASSET,
            leg: `payroll_reserve_release_${lockId.slice(0, 12)}`,
            block,
            q: reserveBig,
            direction: 'debit',
            category: 'reserve',
          });
          await insertJournalLegIdempotentInTx(txSession, input.tenant, {
            account: meta.record.account,
            txHash,
            outputIndex: 0,
            asset: ADA_ASSET,
            leg: `payroll_reserve_restore_${lockId.slice(0, 12)}`,
            block,
            q: reserveBig,
            direction: 'credit',
            category: 'allocate',
          });

          const returnVault = input.reserveReturnAccount
            ? assertHex56(input.reserveReturnAccount, 'reserveReturnAccount')
            : meta.record.parentAccount;
          if (returnVault && returnVault !== meta.record.account) {
            await assertVaultExistsInTx(txSession, input.tenant, returnVault, 'Reserve return vault');
            await insertJournalLegIdempotentInTx(txSession, input.tenant, {
              account: meta.record.account,
              txHash,
              outputIndex: 0,
              asset: ADA_ASSET,
              leg: 'internal_out',
              block,
              q: reserveBig,
              direction: 'debit',
              category: 'internal',
            });
            await insertJournalLegIdempotentInTx(txSession, input.tenant, {
              account: returnVault,
              txHash,
              outputIndex: 0,
              asset: ADA_ASSET,
              leg: 'internal_in',
              block,
              q: reserveBig,
              direction: 'credit',
              category: 'internal',
            });
          }
        }

        updated = {
          ...meta.record,
          status: isFinal ? 'completed' : 'partially-claimed',
          lock: nextLock,
          currentRef: isFinal ? null : resolvedNextRef,
          lastTx: txHash,
          lastBlock: block,
          lastSlot: slotStr,
          lastCanonicalSnapshot: {
            lock: nextLock,
            ref: resolvedNextRef,
            block,
            slot: slotStr,
            tx: txHash,
          },
          updatedAtMs: nowStr,
          version: String(meta.version + 1n),
        };
        await writePayrollMetadataCasInTx(txSession, input.tenant, lockId, meta.version, updated);
      });

      return updated;
    },

    async executeReinvestFromClaimed(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly lockId: string;
      readonly script: PayrollScriptInstance;
      readonly env: PayrollChainEnv;
      readonly network: string;
      readonly intent: ReinvestIntentPayload | unknown;
      readonly proof: SignatureProof | unknown;
      readonly nowMs: string;
      readonly sourceUtxos: ReadonlyArray<MeshUtxoLike | string>;
      readonly targetAddress: string;
      readonly changeAddress: string;
      readonly verifyCose?: CoseVerifier;
      readonly txHash?: string;
      readonly block?: string;
    }): Promise<{
      readonly verifiedIntentId: string;
      readonly draft: BuiltPayrollDraft;
      readonly schedule: PayrollScheduleRecord;
    }> {
      const lockId = assertHex64(input.lockId, 'lockId');
      await authorizeMember(db, input.tenant, input.actorUserId, 'vault:write_metadata');

      const meta = await db.withTenantTx(input.tenant, async (tx) => {
        const row = await readPayrollMetadataInTx(tx, input.tenant, lockId);
        if (!row) {
          failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} not found`);
        }
        return row;
      });

      const usedIntentIds = new Set(meta.record.reinvestHistory.map((h) => h.intentId));
      const forbiddenNonces = new Set<string>([meta.record.consentNonce]);
      const claimedQ = meta.record.lock.claimed;
      if (BigInt(claimedQ) <= 0n) {
        failPayroll('POLICY', 'NO_CLAIMED_PROCEEDS', 'Cannot reinvest before any payroll claim succeeds');
      }

      const verified = await verifyReinvestIntent({
        lock: meta.record.lock,
        network: input.network,
        claimedQ,
        intent: input.intent,
        proof: input.proof,
        nowMs: input.nowMs,
        usedIntentIds,
        forbiddenNonces,
        verifyCose: input.verifyCose,
      });

      const draft = await buildReinvestTransferDraft({
        script: input.script,
        lock: meta.record.lock,
        network: input.network,
        claimedQ,
        intent: input.intent,
        proof: input.proof,
        nowMs: input.nowMs,
        sourceUtxos: input.sourceUtxos,
        targetAddress: input.targetAddress,
        changeAddress: input.changeAddress,
        usedIntentIds,
        forbiddenNonces,
        verifyCose: input.verifyCose,
        env: input.env,
      });

      let updatedSchedule = meta.record;
      if (input.block && input.txHash) {
        const settleTx = assertHex64(input.txHash, 'txHash');
        const settleBlock = assertHex64(input.block, 'block');
        await db.withTenantTx(input.tenant, async (txSession) => {
          const fresh = await readPayrollMetadataInTx(txSession, input.tenant, lockId);
          if (!fresh) {
            failPayroll('ABSENT', 'PAYROLL_NOT_FOUND', `Payroll schedule ${lockId} disappeared`);
          }
          const slotStr = await ensureCanonicalBlockInTx(txSession, input.tenant.network, settleBlock);
          updatedSchedule = {
            ...fresh.record,
            reinvestHistory: [
              ...fresh.record.reinvestHistory,
              {
                intentId: verified.intentId,
                tx: settleTx,
                q: verified.q,
                target: verified.target,
                targetKind: verified.targetKind,
                block: settleBlock,
                slot: slotStr,
              },
            ],
            updatedAtMs: input.nowMs,
            version: String(fresh.version + 1n),
          };
          await writePayrollMetadataCasInTx(txSession, input.tenant, lockId, fresh.version, updatedSchedule);
        });
      }

      return {
        verifiedIntentId: verified.intentId,
        draft,
        schedule: updatedSchedule,
      };
    },

    async listPayrollRows(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly account?: string;
    }): Promise<ReadonlyArray<PayrollSqlRow>> {
      await authorizeMember(db, input.tenant, input.actorUserId, 'vault:read');
      const accountFilter = input.account ? assertHex56(input.account, 'account') : null;
      const rows = await db.withTenantTx(input.tenant, async (tx) => {
        if (accountFilter) {
          return await tx.query<{
            org_id: string;
            network: string;
            account: string;
            id: string;
            lock_record: unknown;
            ref: string;
          }>(
            `SELECT org_id, network, account, id, lock_record, ref
             FROM payroll
             WHERE org_id = $1 AND network = $2 AND account = $3
             ORDER BY id ASC`,
            [input.tenant.org, input.tenant.network, accountFilter],
          );
        }
        return await tx.query<{
          org_id: string;
          network: string;
          account: string;
          id: string;
          lock_record: unknown;
          ref: string;
        }>(
          `SELECT org_id, network, account, id, lock_record, ref
           FROM payroll
           WHERE org_id = $1 AND network = $2
           ORDER BY id ASC`,
          [input.tenant.org, input.tenant.network],
        );
      });

      return rows.map((r) => ({
        orgId: r.org_id,
        network: r.network,
        account: r.account,
        id: r.id,
        lockRecord: parseLock(parseJsonColumn<unknown>(r.lock_record)),
        ref: r.ref,
      }));
    },

    async reconcileWithTreasury(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly account: string;
      readonly parentAccount?: string;
      readonly deps?: TreasuryExecutionDeps;
    }): Promise<PayrollTreasuryReconciliationReport> {
      const account = assertHex56(input.account, 'account');
      const parentAccount = input.parentAccount ? assertHex56(input.parentAccount, 'parentAccount') : null;
      await authorizeMember(db, input.tenant, input.actorUserId, 'report:read');

      await db.withTenantTx(input.tenant, async (tx) => {
        const metaRows = await tx.query<{ id: string; version: number | string | bigint; record: unknown }>(
          `SELECT id, version, record
           FROM page_metadata
           WHERE org_id = $1 AND network = $2 AND page = 'payroll'`,
          [input.tenant.org, input.tenant.network],
        );
        for (const row of metaRows) {
          const rec = parseJsonColumn<PayrollScheduleRecord>(row.record);
          if (rec.account !== account) continue;
          if (rec.fundingBlock && rec.status !== 'rolled-back') {
            const blk = await tx.queryOne<{ canonical: number | boolean }>(
              `SELECT canonical FROM block_map WHERE network = $1 AND block = $2`,
              [input.tenant.network, rec.fundingBlock],
            );
            if (!blk || !isRowCanonical(blk.canonical)) {
              const rolled: PayrollScheduleRecord = {
                ...rec,
                status: 'rolled-back',
                currentRef: null,
                version: String(BigInt(row.version) + 1n),
              };
              await writePayrollMetadataCasInTx(tx, input.tenant, rec.id, BigInt(row.version), rolled);
              await tx.execute(
                `DELETE FROM payroll WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
                [input.tenant.org, input.tenant.network, account, rec.id],
              );
            }
          }
        }
      });

      const payrollRows = await this.listPayrollRows({
        tenant: input.tenant,
        actorUserId: input.actorUserId,
        account,
      });

      let activeLocksCount = 0;
      let completedLocksCount = 0;
      let rolledBackLocksCount = 0;
      const expectedByAsset = new Map<
        string,
        { readonly asset: Asset; principalRemaining: bigint; reserveLocked: bigint }
      >();

      const addExpected = (asset: Asset, principalDelta: bigint, reserveDelta: bigint) => {
        const key = assetKey(asset);
        const cur = expectedByAsset.get(key) ?? { asset, principalRemaining: 0n, reserveLocked: 0n };
        cur.principalRemaining += principalDelta;
        cur.reserveLocked += reserveDelta;
        expectedByAsset.set(key, cur);
      };

      const metaList = await db.withTenantTx(input.tenant, async (tx) => {
        return await tx.query<{ record: unknown }>(
          `SELECT record FROM page_metadata WHERE org_id = $1 AND network = $2 AND page = 'payroll'`,
          [input.tenant.org, input.tenant.network],
        );
      });
      for (const m of metaList) {
        const rec = parseJsonColumn<PayrollScheduleRecord>(m.record);
        if (rec.account !== account) continue;
        if (rec.status === 'rolled-back') rolledBackLocksCount += 1;
      }

      for (const r of payrollRows) {
        const rem = BigInt(r.lockRecord.total) - BigInt(r.lockRecord.claimed);
        if (rem > 0n) {
          activeLocksCount += 1;
          addExpected(r.lockRecord.asset, rem, 0n);
          addExpected(ADA_ASSET, 0n, BigInt(r.lockRecord.reserve));
        } else {
          completedLocksCount += 1;
        }
      }

      const isChildPayrollAccount = Boolean(parentAccount && parentAccount !== account);
      const treasuryAccounting =
        options.service && !input.deps && !isChildPayrollAccount
          ? await options.service.getVaultAccounting(input.tenant, input.actorUserId, account)
          : await getVaultTreasuryAccounting(
              db,
              input.tenant,
              input.actorUserId,
              account,
              isChildPayrollAccount ? {} : (input.deps ?? baseDeps),
            );
      const internalNetZero =
        options.service && !input.deps
          ? await options.service.verifyInternalNetZero(input.tenant, input.actorUserId)
          : await verifyInternalNetZero(db, input.tenant, input.actorUserId);

      const mismatches: string[] = [];
      if (!internalNetZero.balanced) {
        mismatches.push(`Internal journal transfers do not sum to zero (delta=${internalNetZero.internalNetDelta})`);
      }

      const accountingLockedByKey = new Map<string, bigint>();
      for (const entry of treasuryAccounting.assets) {
        accountingLockedByKey.set(assetKey(entry.asset), BigInt(entry.confirmedLocked));
      }

      for (const [k, exp] of expectedByAsset.entries()) {
        const expectedTotal = exp.principalRemaining + exp.reserveLocked;
        const actualLocked = accountingLockedByKey.get(k) ?? 0n;
        if (expectedTotal !== actualLocked) {
          mismatches.push(
            `Asset ${k} locked mismatch: expected payroll=${expectedTotal}, treasuryAccounting.confirmedLocked=${actualLocked}`,
          );
        }
      }

      for (const [k, actualLocked] of accountingLockedByKey.entries()) {
        if (actualLocked > 0n && !expectedByAsset.has(k)) {
          mismatches.push(
            `Asset ${k} has treasuryAccounting.confirmedLocked=${actualLocked} with zero active payroll rows`,
          );
        }
      }

      const expectedLockedByAsset = Array.from(expectedByAsset.values())
        .sort((a, b) => compareAssetAsc(a.asset, b.asset))
        .map((e) => ({
          asset: e.asset,
          principalRemaining: String(e.principalRemaining),
          reserveLocked: String(e.reserveLocked),
          totalLocked: String(e.principalRemaining + e.reserveLocked),
        }));

      return {
        orgId: input.tenant.org,
        network: input.tenant.network,
        account,
        parentAccount,
        locksTotalCount: payrollRows.length,
        activeLocksCount,
        completedLocksCount,
        rolledBackLocksCount,
        expectedLockedByAsset,
        treasuryAccounting,
        internalNetZero,
        matched: mismatches.length === 0,
        mismatches,
      };
    },

    async syncAndReconcileTreasuryService(input: {
      readonly tenant: TenantScope;
      readonly actorUserId: string;
      readonly account: string;
      readonly parentAccount?: string;
      readonly deps?: TreasuryExecutionDeps;
      readonly reportQuery?: TreasuryReportQuery;
      readonly cursorKey?: Uint8Array;
    }): Promise<{
      readonly stateReconciliation: ReconcileTreasuryReport;
      readonly payrollReconciliation: PayrollTreasuryReconciliationReport;
      readonly report: TreasuryFinancialReport;
      readonly reportCsv: string;
      readonly reportJson: string;
      readonly allocations: PageResult<Record<string, unknown>>;
    }> {
      const targetAccount = assertHex56(input.parentAccount ?? input.account, 'account');
      const useService = Boolean(options.service && !input.deps);
      const stateReconciliation = useService
        ? await options.service!.reconcileTreasury(input.tenant, input.actorUserId, targetAccount)
        : await reconcileTreasuryState(
            db,
            input.tenant,
            input.actorUserId,
            targetAccount,
            input.deps ?? baseDeps,
          );
      const payrollReconciliation = await this.reconcileWithTreasury({
        tenant: input.tenant,
        actorUserId: input.actorUserId,
        account: input.account,
        parentAccount: input.parentAccount,
        deps: input.deps,
      });
      const report = useService
        ? await options.service!.generateReport(input.tenant, input.actorUserId, input.reportQuery ?? {})
        : await generateTreasuryReport(
            db,
            input.tenant,
            input.actorUserId,
            input.reportQuery ?? {},
            input.deps ?? baseDeps,
          );
      const allocations = useService
        ? await options.service!.listAllocations(input.tenant, input.actorUserId, { account: targetAccount })
        : await listAllocations(
            db,
            input.tenant,
            input.actorUserId,
            input.cursorKey ?? new Uint8Array(32),
            { account: targetAccount },
          );
      return {
        stateReconciliation,
        payrollReconciliation,
        report,
        reportCsv: exportTreasuryReportCsv(report),
        reportJson: exportTreasuryReportJson(report),
        allocations,
      };
    },
  };
}

export function createPayrollS2DevnetPlan(input: {
  readonly genesis32: string;
  readonly lock: Lock;
  readonly partialClaimQ: string;
}): PayrollDevnetS2Plan {
  const lock = assertWellFormedLock(parseLock(input.lock));
  const partialQ = BigInt(assertPositiveAmount(input.partialClaimQ, 'partialClaimQ'));
  const totalQ = BigInt(lock.total);
  if (partialQ >= totalQ) {
    failPayroll('INVALID', 'INVALID_S2_PARTIAL', 'S2 partialClaimQ must be strictly less than total so final burn executes separately');
  }
  const remainingQ = String(totalQ - partialQ);
  return {
    milestone: 'M10B',
    scenario: 'S2',
    genesis32: assertHex64(input.genesis32, 'genesis32'),
    lockId: lock.id,
    asset: lock.asset,
    total: lock.total,
    reserve: lock.reserve,
    partialClaimQ: String(partialQ),
    remainingClaimQ: remainingQ,
    steps: [
      {
        id: 'create-consent',
        description: 'Sign and verify pre-funding contractor Ed25519/COSE consent against expected vault stateVersion',
        requiresBurnNft: false,
      },
      {
        id: 'reserve-treasury-allocation',
        description: 'Reserve payroll funding inside M09 treasury with allocation budget and balance checks',
        requiresBurnNft: false,
      },
      {
        id: 'build-and-submit-create-lock',
        description: 'Construct and submit Plutus V3 CreateLock transaction minting +1 LOCK NFT to script address',
        requiresBurnNft: false,
      },
      {
        id: 'confirm-allocation-and-record-lock',
        description: 'Confirm canonical block and persist payroll SQL row plus balanced allocate/payroll/reserve legs',
        requiresBurnNft: false,
      },
      {
        id: 'partial-claim-and-record',
        description: 'Advance devnet slot, submit partial Claim transaction returning updated continuation Lock UTxO, update DB',
        requiresBurnNft: false,
      },
      {
        id: 'final-claim-or-complete-burn',
        description: 'Advance devnet slot, submit Final Claim or Complete transaction burning -1 LOCK NFT and returning reserve',
        requiresBurnNft: true,
      },
      {
        id: 'reconcile-and-verify-reports',
        description: 'Reconcile payroll table, confirmedLocked=0, internalNetZero=true, and export CSV/JSON treasury report',
        requiresBurnNft: false,
      },
    ],
    requiredEvidenceFields: [
      'beforeUtxos',
      'afterUtxos',
      'txIds',
      'units',
      'points',
      'accountingSnapshot',
    ],
  };
}
