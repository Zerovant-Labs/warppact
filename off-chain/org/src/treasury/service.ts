import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { operation as operationCodec, scope as scopeCodec } from '@warppact/contracts-v2';
import type { Action, Draft, Engine, Operation, Organization, Read, Scope, Witness } from '@warppact/contracts-v2';
import type { ProviderUtxo } from '../../../engine/src/v2/provider/index.ts';
import {
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
} from '../../../engine/src/v2/settlement/index.ts';
import type {
  BuiltSettlementResult,
  LiveSettlementBundle,
  LiveSettlementEngineOptions,
  SettlementEngine,
} from '../../../engine/src/v2/settlement/index.ts';
import {
  createM02BObserverPort,
  createM04BPolicyWiring,
  createM08BOrgPorts,
} from '../../../gateway/src/v2/main.ts';
import type {
  M02BObserverOptions,
  M02BObserverPort,
  M04BPolicyWiring,
  M08BOrgPorts,
  M08BOrgPortsOptions,
} from '../../../gateway/src/v2/main.ts';
import {
  OrgError,
  assertHex32,
  assertKeyHex,
  assertPlainRecord,
  assertUuidV4,
  authenticateHumanHeader,
  createOrgRouter,
  createOrganizationPort,
  isOrgError,
} from '../base/index.ts';
import type {
  DbAdapter,
  Grant,
  OrgHttpRequest,
  OrgHttpResponse,
  OrgRouterOptions,
  OrgServerHandle,
  TenantScope,
} from '../base/index.ts';
import {
  cancelAllocation,
  confirmAllocation,
  getAvailableTreasury,
  listAllocations,
  listBudgetPools,
  listDepartments,
  readOnePageMetadata,
  requestAllocation,
  submitAllocationWithEngine,
  upsertBudgetPool,
  upsertDepartment,
  writePageMetadataCas,
} from './allocations.ts';
import type { AllocateBuilder, GatewayBalancePort, TreasuryExecutionDeps } from './allocations.ts';
import {
  approveExpense,
  disputeExpense,
  evaluateExpensePolicy,
  listExpensePolicies,
  listExpenses,
  reconcileExpense,
  rejectExpense,
  submitExpense,
  upsertExpensePolicy,
} from './expenses.ts';
import type { ExpenseDetailRecord } from './expenses.ts';
import {
  getIndependentTreasuryHistory,
  getVaultTreasuryAccounting,
  reconcileTreasuryState,
  verifyInternalNetZero,
} from './reconciliation.ts';
import {
  exportTreasuryReportCsv,
  exportTreasuryReportJson,
  generateTreasuryReport,
} from './reports.ts';

export type TreasuryServiceOptions = {
  readonly db: DbAdapter;
  readonly cursorKey: Uint8Array;
  readonly clock?: () => bigint;
  readonly requireProvisionedCredential?: boolean;
  readonly executionDeps?: TreasuryExecutionDeps;
};

export type TreasuryRouterOptions = OrgRouterOptions & {
  readonly executionDeps?: TreasuryExecutionDeps;
};

export type TreasuryHttpServerOptions = TreasuryRouterOptions & {
  readonly maxBodyBytes?: number;
};

export type TreasuryService = Organization & {
  bindGateway(gateway: GatewayBalancePort): void;
  setExecutionDeps(partial: Partial<TreasuryExecutionDeps>): void;
  syncProjectedOperation(s: Scope, op: Operation): Promise<void>;
  setVaultFreeze(tenant: TenantScope, account: string, frozen: boolean): Promise<void>;
  upsertDepartment(tenant: TenantScope, actorUserId: string, input: unknown): ReturnType<typeof upsertDepartment>;
  listDepartments(
    tenant: TenantScope,
    actorUserId: string,
    query?: { after?: string; limit?: unknown; account?: string },
  ): ReturnType<typeof listDepartments>;
  upsertBudgetPool(tenant: TenantScope, actorUserId: string, input: unknown): ReturnType<typeof upsertBudgetPool>;
  listBudgetPools(
    tenant: TenantScope,
    actorUserId: string,
    query?: { after?: string; limit?: unknown; account?: string; departmentId?: string },
  ): ReturnType<typeof listBudgetPools>;
  getAvailableTreasury(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    asset: unknown,
  ): ReturnType<typeof getAvailableTreasury>;
  requestAllocation(
    tenant: TenantScope,
    actorUserId: string,
    parentAccount: string,
    input: unknown,
  ): ReturnType<typeof requestAllocation>;
  submitAllocation(
    tenant: TenantScope,
    actorUserId: string,
    parentAccount: string,
    idempotencyKey: string,
    witness: Witness,
  ): ReturnType<typeof submitAllocationWithEngine>;
  confirmAllocation(
    tenant: TenantScope,
    actorUserId: string,
    parentAccount: string,
    input: unknown,
  ): ReturnType<typeof confirmAllocation>;
  cancelAllocation(
    tenant: TenantScope,
    actorUserId: string,
    parentAccount: string,
    idempotencyKey: string,
  ): ReturnType<typeof cancelAllocation>;
  listAllocations(
    tenant: TenantScope,
    actorUserId: string,
    query?: { after?: string; limit?: unknown; account?: string; status?: string },
  ): ReturnType<typeof listAllocations>;
  upsertExpensePolicy(tenant: TenantScope, actorUserId: string, input: unknown): ReturnType<typeof upsertExpensePolicy>;
  listExpensePolicies(
    tenant: TenantScope,
    actorUserId: string,
    query?: { after?: string; limit?: unknown; account?: string },
  ): ReturnType<typeof listExpensePolicies>;
  evaluateExpensePolicy(
    tenant: TenantScope,
    actorUserId: string,
    input: unknown,
  ): ReturnType<typeof evaluateExpensePolicy>;
  submitExpense(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    input: unknown,
  ): ReturnType<typeof submitExpense>;
  approveExpense(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    expenseId: string,
  ): ReturnType<typeof approveExpense>;
  rejectExpense(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    expenseId: string,
    input?: unknown,
  ): ReturnType<typeof rejectExpense>;
  disputeExpense(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    expenseId: string,
    input?: unknown,
  ): ReturnType<typeof disputeExpense>;
  reconcileExpense(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    expenseId: string,
    input?: unknown,
  ): ReturnType<typeof reconcileExpense>;
  listExpenses(
    tenant: TenantScope,
    actorUserId: string,
    query?: { after?: string; limit?: unknown; account?: string; status?: string },
  ): ReturnType<typeof listExpenses>;
  getVaultAccounting(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
  ): ReturnType<typeof getVaultTreasuryAccounting>;
  reconcileTreasury(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
  ): ReturnType<typeof reconcileTreasuryState>;
  getIndependentHistory(
    tenant: TenantScope,
    actorUserId: string,
    query?: {
      after?: string;
      limit?: unknown;
      account?: string;
      assetPolicy?: string;
      assetName?: string;
      fromSlot?: string;
      toSlot?: string;
      includeOrphaned?: string | boolean;
    },
  ): ReturnType<typeof getIndependentTreasuryHistory>;
  verifyInternalNetZero(tenant: TenantScope, actorUserId: string): ReturnType<typeof verifyInternalNetZero>;
  generateReport(
    tenant: TenantScope,
    actorUserId: string,
    query?: Parameters<typeof generateTreasuryReport>[3],
  ): ReturnType<typeof generateTreasuryReport>;
  exportReportCsv(report: Parameters<typeof exportTreasuryReportCsv>[0]): string;
  exportReportJson(report: Parameters<typeof exportTreasuryReportJson>[0]): string;
};

function getHeader(
  headers: Readonly<Record<string, string | undefined>> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function parseAndValidateQuery(
  rawPath: string,
  explicitQuery: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const qIdx = rawPath.indexOf('?');
  if (qIdx !== -1) {
    const params = new URLSearchParams(rawPath.slice(qIdx + 1));
    const seen = new Set<string>();
    for (const [k, v] of params.entries()) {
      if (seen.has(k)) {
        throw new OrgError('INVALID', `Duplicate query parameter ${k}`);
      }
      seen.add(k);
      out[k] = v;
    }
  }
  if (explicitQuery) {
    for (const [k, v] of Object.entries(explicitQuery)) {
      if (v !== undefined) {
        out[k] = v;
      }
    }
  }
  return out;
}

function assertAllowedQueryKeys(
  query: Readonly<Record<string, string | undefined>>,
  allowed: readonly string[],
): void {
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && !allowed.includes(k)) {
      throw new OrgError('INVALID', `Unknown query parameter ${k}`);
    }
  }
}

export function createTreasuryService(options: TreasuryServiceOptions): TreasuryService {
  const { db, cursorKey } = options;
  const clock = options.clock ?? options.executionDeps?.clock ?? (() => BigInt(Date.now()));
  let deps: TreasuryExecutionDeps = {
    ...options.executionDeps,
    clock,
  };
  const baseOrgPort = createOrganizationPort(db, {
    clock,
    requireProvisionedCredential: options.requireProvisionedCredential,
  });

  const syncProjectedOperation = async (sInput: Scope, opInput: Operation): Promise<void> => {
    const s = scopeCodec(sInput);
    const op = operationCodec(opInput);
    const tenant: TenantScope = { org: s.org, network: s.network };
    const nowStr = String(clock());

    await db.withTenantTx(tenant, async (tx) => {
      const expRows = await tx.query<{ id: string; status: string }>(
        `SELECT id, status FROM expense
         WHERE org_id = $1 AND network = $2 AND account = $3 AND op_id = $4`,
        [tenant.org, tenant.network, s.account, op.id],
      );
      for (const er of expRows) {
        const meta = await readOnePageMetadata<ExpenseDetailRecord>(tx, tenant, `exp_meta:${er.id}`);
        if (meta) {
          const nextTx = op.tx ?? meta.record.tx;
          const nextReceiptId = op.receiptId ?? meta.record.receiptId;
          // Preserve disputed/rejected status; auto-reconcile approved expense on confirmed op.
          const nextStatus =
            er.status === 'approved' && op.status === 'confirmed'
              ? 'reconciled'
              : meta.record.status;
          if (
            nextTx !== meta.record.tx ||
            nextReceiptId !== meta.record.receiptId ||
            nextStatus !== meta.record.status
          ) {
            if (nextStatus !== er.status) {
              await tx.execute(
                `UPDATE expense SET status = $5
                 WHERE org_id = $1 AND network = $2 AND account = $3 AND id = $4`,
                [tenant.org, tenant.network, s.account, er.id, nextStatus],
              );
            }
            await writePageMetadataCas(tx, tenant, meta.id, meta.version, {
              ...meta.record,
              tx: nextTx,
              receiptId: nextReceiptId,
              status: nextStatus,
              updatedAtMs: nowStr,
              version: String(meta.version + 1n),
            });
          }
        }
      }

      const holdMeta = await readOnePageMetadata<{
        kind: string;
        account: string;
        asset: { policy: string; name: string };
        q: string;
        active: boolean;
      }>(tx, tenant, `op_hold:${op.id}`);
      if (
        holdMeta &&
        holdMeta.record.active &&
        (op.status === 'confirmed' || op.status === 'rejected' || op.status === 'failed')
      ) {
        await writePageMetadataCas(tx, tenant, holdMeta.id, holdMeta.version, {
          ...holdMeta.record,
          active: false,
        });
      }
    });
  };

  return {
    bindGateway(gateway: GatewayBalancePort): void {
      deps = { ...deps, gateway };
    },
    setExecutionDeps(partial: Partial<TreasuryExecutionDeps>): void {
      deps = { ...deps, ...partial, clock: partial.clock ?? deps.clock };
    },
    async authorize(s: Scope, verb: string): Promise<Grant> {
      const grant = await baseOrgPort.authorize(s, verb);
      const normVerb = verb.startsWith('wallet.') ? verb.slice('wallet.'.length) : verb;
      if (normVerb === 'pay') {
        const frozen = await db.withTenantTx({ org: s.org, network: s.network }, async (tx) => {
          const policyRow = await readOnePageMetadata<{ kind: string; frozen: boolean }>(
            tx,
            { org: s.org, network: s.network },
            `vault_policy:${s.account}`,
          );
          return Boolean(policyRow?.record.frozen);
        });
        if (frozen) {
          throw new OrgError('POLICY', 'Target treasury vault is frozen');
        }
      }
      return grant;
    },

    async project(s: Scope, event: string, version: string, op: Operation): Promise<string> {
      const acked = await baseOrgPort.project(s, event, version, op);
      await syncProjectedOperation(s, op);
      return acked;
    },

    syncProjectedOperation,

    async setVaultFreeze(tenant: TenantScope, account: string, frozen: boolean): Promise<void> {
      const checkedAccount = assertKeyHex(account, 'account');
      await db.withTenantTx(tenant, async (tx) => {
        const meta = await readOnePageMetadata<{ kind: string; frozen: boolean }>(
          tx,
          tenant,
          `vault_policy:${checkedAccount}`,
        );
        const curVer = meta ? meta.version : 0n;
        await writePageMetadataCas(tx, tenant, `vault_policy:${checkedAccount}`, curVer, {
          kind: 'vault_policy',
          account: checkedAccount,
          frozen,
        });
      });
    },

    upsertDepartment: (tenant, actorUserId, input) => upsertDepartment(db, tenant, actorUserId, input),
    listDepartments: (tenant, actorUserId, query) => listDepartments(db, tenant, actorUserId, cursorKey, query),
    upsertBudgetPool: (tenant, actorUserId, input) => upsertBudgetPool(db, tenant, actorUserId, input),
    listBudgetPools: (tenant, actorUserId, query) => listBudgetPools(db, tenant, actorUserId, cursorKey, query),
    getAvailableTreasury: (tenant, actorUserId, account, asset) =>
      getAvailableTreasury(db, tenant, actorUserId, account, asset, deps),
    requestAllocation: (tenant, actorUserId, parentAccount, input) =>
      requestAllocation(db, tenant, actorUserId, parentAccount, input, deps),
    submitAllocation: (tenant, actorUserId, parentAccount, idempotencyKey, witness) =>
      submitAllocationWithEngine(db, tenant, actorUserId, parentAccount, idempotencyKey, witness, deps),
    confirmAllocation: (tenant, actorUserId, parentAccount, input) =>
      confirmAllocation(db, tenant, actorUserId, parentAccount, input, deps),
    cancelAllocation: (tenant, actorUserId, parentAccount, idempotencyKey) =>
      cancelAllocation(db, tenant, actorUserId, parentAccount, idempotencyKey, { clock }),
    listAllocations: (tenant, actorUserId, query) => listAllocations(db, tenant, actorUserId, cursorKey, query),
    upsertExpensePolicy: (tenant, actorUserId, input) => upsertExpensePolicy(db, tenant, actorUserId, input),
    listExpensePolicies: (tenant, actorUserId, query) =>
      listExpensePolicies(db, tenant, actorUserId, cursorKey, query),
    evaluateExpensePolicy: (tenant, actorUserId, input) =>
      evaluateExpensePolicy(db, tenant, actorUserId, input),
    submitExpense: (tenant, actorUserId, account, input) =>
      submitExpense(db, tenant, actorUserId, account, input, deps),
    approveExpense: (tenant, actorUserId, account, expenseId) =>
      approveExpense(db, tenant, actorUserId, account, expenseId, { clock }),
    rejectExpense: (tenant, actorUserId, account, expenseId, input) =>
      rejectExpense(db, tenant, actorUserId, account, expenseId, input, { clock }),
    disputeExpense: (tenant, actorUserId, account, expenseId, input) =>
      disputeExpense(db, tenant, actorUserId, account, expenseId, input, { clock }),
    reconcileExpense: (tenant, actorUserId, account, expenseId, input) =>
      reconcileExpense(db, tenant, actorUserId, account, expenseId, input, deps),
    listExpenses: (tenant, actorUserId, query) => listExpenses(db, tenant, actorUserId, cursorKey, query),
    getVaultAccounting: (tenant, actorUserId, account) =>
      getVaultTreasuryAccounting(db, tenant, actorUserId, account, deps),
    reconcileTreasury: (tenant, actorUserId, account) =>
      reconcileTreasuryState(db, tenant, actorUserId, account, deps),
    getIndependentHistory: (tenant, actorUserId, query) =>
      getIndependentTreasuryHistory(db, tenant, actorUserId, cursorKey, query, deps),
    verifyInternalNetZero: (tenant, actorUserId) => verifyInternalNetZero(db, tenant, actorUserId),
    generateReport: (tenant, actorUserId, query) => generateTreasuryReport(db, tenant, actorUserId, query, deps),
    exportReportCsv: exportTreasuryReportCsv,
    exportReportJson: exportTreasuryReportJson,
  };
}

export function createTreasuryRouter(options: TreasuryRouterOptions) {
  const baseRouter = createOrgRouter(options);
  const clock = options.clock ?? options.executionDeps?.clock ?? (() => BigInt(Date.now()));
  const treasury = createTreasuryService({
    db: options.db,
    cursorKey: options.cursorKey,
    clock,
    requireProvisionedCredential: options.requireProvisionedCredential,
    executionDeps: options.executionDeps,
  });

  return {
    orgPort: treasury,
    treasury,

    async handle(req: OrgHttpRequest): Promise<OrgHttpResponse> {
      try {
        const method = req.method.toUpperCase();
        const path = req.path.split('?')[0];
        const query = parseAndValidateQuery(req.path, req.query);
        const authHeader = getHeader(req.headers, 'authorization');

        if (method === 'POST' && path === '/internal/project') {
          const res = await baseRouter.handle(req);
          if (res.status === 200 && req.body && typeof req.body === 'object') {
            const b = req.body as { scope?: Scope; op?: Operation };
            if (b.scope && b.op) {
              await treasury.syncProjectedOperation(b.scope, b.op);
            }
          }
          return res;
        }

        if (method === 'POST' && path === '/internal/project/batch') {
          const res = await baseRouter.handle(req);
          if (res.status === 200 && req.body && typeof req.body === 'object') {
            const b = req.body as { events?: Array<{ scope?: Scope; op?: Operation }> };
            if (Array.isArray(b.events)) {
              for (const ev of b.events) {
                if (ev.scope && ev.op) {
                  await treasury.syncProjectedOperation(ev.scope, ev.op);
                }
              }
            }
          }
          return res;
        }

        const baseMatch = /^\/v2\/([a-f0-9]{64})\/orgs\/([a-f0-9-]+)(\/.*)$/.exec(path);
        if (!baseMatch) {
          return await baseRouter.handle(req);
        }

        const network = assertHex32(baseMatch[1], 'network');
        const org = assertUuidV4(baseMatch[2], 'org');
        const tail = baseMatch[3];
        const tenant: TenantScope = { org, network };

        const isTreasuryRoute =
          tail.startsWith('/treasury/') || /^\/vaults\/[a-f0-9]{56}\/treasury(\/|$)/.test(tail);
        if (!isTreasuryRoute) {
          return await baseRouter.handle(req);
        }

        const userId = authenticateHumanHeader(options.sessionKey, authHeader, clock);

        if (method === 'GET' && tail === '/treasury/departments') {
          assertAllowedQueryKeys(query, ['after', 'limit', 'account']);
          const page = await treasury.listDepartments(tenant, userId, query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && tail === '/treasury/departments') {
          assertAllowedQueryKeys(query, []);
          const res = await treasury.upsertDepartment(tenant, userId, req.body);
          return { status: res.version === '1' ? 201 : 200, body: res };
        }

        if (method === 'GET' && tail === '/treasury/pools') {
          assertAllowedQueryKeys(query, ['after', 'limit', 'account', 'departmentId']);
          const page = await treasury.listBudgetPools(tenant, userId, query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && tail === '/treasury/pools') {
          assertAllowedQueryKeys(query, []);
          const res = await treasury.upsertBudgetPool(tenant, userId, req.body);
          return { status: res.version === '1' ? 201 : 200, body: res };
        }

        if (method === 'GET' && tail === '/treasury/allocations') {
          assertAllowedQueryKeys(query, ['after', 'limit', 'account', 'status']);
          const page = await treasury.listAllocations(tenant, userId, query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && tail === '/treasury/allocations') {
          assertAllowedQueryKeys(query, []);
          const bodyObj = assertPlainRecord(
            req.body,
            [
              'account',
              'idempotencyKey',
              'child',
              'targetAddress',
              'datumHash',
              'asset',
              'q',
              'ref',
              'nonce',
              'departmentId',
              'poolId',
              'proposalDigest',
              'expectedTreasuryVersion',
            ],
            ['account', 'idempotencyKey', 'child', 'asset', 'q'],
            'treasuryAllocation',
          );
          const parentAcct = assertKeyHex(bodyObj.account, 'account');
          const { account: _omitted, ...rest } = bodyObj;
          void _omitted;
          const res = await treasury.requestAllocation(tenant, userId, parentAcct, rest);
          return { status: res.created ? 201 : 200, body: res };
        }

        if (method === 'GET' && tail === '/treasury/expense-policies') {
          assertAllowedQueryKeys(query, ['after', 'limit', 'account']);
          const page = await treasury.listExpensePolicies(tenant, userId, query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && tail === '/treasury/expense-policies') {
          assertAllowedQueryKeys(query, []);
          const res = await treasury.upsertExpensePolicy(tenant, userId, req.body);
          return { status: res.version === '1' ? 201 : 200, body: res };
        }
        if (method === 'POST' && tail === '/treasury/expenses/evaluate') {
          assertAllowedQueryKeys(query, []);
          const decision = await treasury.evaluateExpensePolicy(tenant, userId, req.body);
          return { status: 200, body: decision };
        }
        if (method === 'GET' && tail === '/treasury/expenses') {
          assertAllowedQueryKeys(query, ['after', 'limit', 'account', 'status']);
          const page = await treasury.listExpenses(tenant, userId, query);
          return { status: 200, body: page };
        }

        if (method === 'GET' && tail === '/treasury/history') {
          assertAllowedQueryKeys(query, [
            'after',
            'limit',
            'account',
            'assetPolicy',
            'assetName',
            'fromSlot',
            'toSlot',
            'includeOrphaned',
          ]);
          const page = await treasury.getIndependentHistory(tenant, userId, query);
          return { status: 200, body: page };
        }
        if (method === 'GET' && tail === '/treasury/internal-audit') {
          assertAllowedQueryKeys(query, []);
          const audit = await treasury.verifyInternalNetZero(tenant, userId);
          return { status: 200, body: audit };
        }
        if (method === 'GET' && tail === '/treasury/reports') {
          assertAllowedQueryKeys(query, ['account', 'departmentId', 'costCenter', 'fromSlot', 'toSlot', 'format']);
          if (query.format !== undefined && query.format !== 'json' && query.format !== 'csv') {
            throw new OrgError('INVALID', 'format must be json or csv');
          }
          const report = await treasury.generateReport(tenant, userId, query);
          if (query.format === 'csv') {
            return {
              status: 200,
              body: treasury.exportReportCsv(report),
              contentType: 'text/csv; charset=utf-8',
            };
          }
          return { status: 200, body: report };
        }

        const vaultMatch = /^\/vaults\/([a-f0-9]{56})\/treasury(\/.*)$/.exec(tail);
        if (vaultMatch) {
          const account = assertKeyHex(vaultMatch[1], 'account');
          const vTail = vaultMatch[2];

          if (method === 'GET' && vTail === '/available') {
            assertAllowedQueryKeys(query, ['policy', 'name']);
            const res = await treasury.getAvailableTreasury(tenant, userId, account, {
              policy: query.policy ?? '',
              name: query.name ?? '',
            });
            return { status: 200, body: res };
          }
          if (method === 'POST' && vTail === '/allocations') {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.requestAllocation(tenant, userId, account, req.body);
            return { status: res.created ? 201 : 200, body: res };
          }
          if (method === 'POST' && vTail === '/allocations/confirm') {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.confirmAllocation(tenant, userId, account, req.body);
            return { status: 200, body: res };
          }
          const cancelAllocMatch = /^\/allocations\/([a-f0-9-]+)\/cancel$/.exec(vTail);
          if (method === 'POST' && cancelAllocMatch) {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.cancelAllocation(tenant, userId, account, cancelAllocMatch[1]);
            return { status: 200, body: res };
          }
          const submitAllocMatch = /^\/allocations\/([a-f0-9-]+)\/submit$/.exec(vTail);
          if (method === 'POST' && submitAllocMatch) {
            assertAllowedQueryKeys(query, []);
            const body = assertPlainRecord(req.body, ['witness'], ['witness'], 'allocationSubmit');
            const res = await treasury.submitAllocation(
              tenant,
              userId,
              account,
              submitAllocMatch[1],
              body.witness as Witness,
            );
            return { status: 200, body: res };
          }
          if (method === 'POST' && vTail === '/expenses') {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.submitExpense(tenant, userId, account, req.body);
            return { status: res.created ? 201 : 200, body: res };
          }
          const approveMatch = /^\/expenses\/([a-f0-9-]+)\/approve$/.exec(vTail);
          if (method === 'POST' && approveMatch) {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.approveExpense(tenant, userId, account, approveMatch[1]);
            return { status: 200, body: res };
          }
          const rejectMatch = /^\/expenses\/([a-f0-9-]+)\/reject$/.exec(vTail);
          if (method === 'POST' && rejectMatch) {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.rejectExpense(tenant, userId, account, rejectMatch[1], req.body ?? {});
            return { status: 200, body: res };
          }
          const disputeMatch = /^\/expenses\/([a-f0-9-]+)\/dispute$/.exec(vTail);
          if (method === 'POST' && disputeMatch) {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.disputeExpense(tenant, userId, account, disputeMatch[1], req.body ?? {});
            return { status: 200, body: res };
          }
          const recExpMatch = /^\/expenses\/([a-f0-9-]+)\/reconcile$/.exec(vTail);
          if (method === 'POST' && recExpMatch) {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.reconcileExpense(tenant, userId, account, recExpMatch[1], req.body ?? {});
            return { status: 200, body: res };
          }
          if (method === 'GET' && vTail === '/accounting') {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.getVaultAccounting(tenant, userId, account);
            return { status: 200, body: res };
          }
          if (method === 'POST' && vTail === '/reconcile') {
            assertAllowedQueryKeys(query, []);
            const res = await treasury.reconcileTreasury(tenant, userId, account);
            return { status: 200, body: res };
          }
        }

        throw new OrgError('ABSENT', 'Unknown treasury route');
      } catch (err) {
        if (isOrgError(err)) {
          return { status: err.status, body: err.toFailure() };
        }
        const unknown = new OrgError('UNKNOWN', 'Internal treasury error');
        return { status: unknown.status, body: unknown.toFailure() };
      }
    },
  };
}

async function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const rawLength = req.headers['content-length'];
  if (typeof rawLength === 'string') {
    const parsedLen = Number(rawLength);
    if (!Number.isFinite(parsedLen) || parsedLen < 0 || parsedLen > maxBytes) {
      throw new OrgError('INVALID', 'Request body exceeds maximum allowed size');
    }
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.destroy();
        fail(new OrgError('INVALID', 'Request body exceeds maximum allowed size'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => fail(err));
  });
}

function normalizeHeaders(headers: IncomingMessage['headers']): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) out[k.toLowerCase()] = v.join(', ');
    else if (typeof v === 'string') out[k.toLowerCase()] = v;
  }
  return out;
}

function writeResponse(res: ServerResponse, result: OrgHttpResponse): void {
  const contentType = result.contentType ?? 'application/json; charset=utf-8';
  const payload = contentType.startsWith('text/csv') ? String(result.body ?? '') : JSON.stringify(result.body);
  res.statusCode = result.status;
  res.setHeader('content-type', contentType);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(payload);
}

export function createTreasuryHttpServer(options: TreasuryHttpServerOptions) {
  const maxBodyBytes = options.maxBodyBytes ?? 262_144;
  const router = createTreasuryRouter(options);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const method = (req.method ?? 'GET').toUpperCase();
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');

        const query: Record<string, string | undefined> = {};
        const seenKeys = new Set<string>();
        for (const [k, v] of url.searchParams.entries()) {
          if (seenKeys.has(k)) {
            throw new OrgError('INVALID', `Duplicate query parameter ${k}`);
          }
          seenKeys.add(k);
          query[k] = v;
        }

        let body: unknown = undefined;
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          const rawBody = await readBoundedBody(req, maxBodyBytes);
          if (rawBody.trim().length > 0) {
            try {
              body = JSON.parse(rawBody);
            } catch {
              throw new OrgError('INVALID', 'Malformed JSON request body');
            }
          }
        }

        const result = await router.handle({
          method,
          path: url.pathname,
          query,
          headers: normalizeHeaders(req.headers),
          body,
        });
        writeResponse(res, result);
      } catch (err) {
        if (isOrgError(err)) {
          writeResponse(res, { status: err.status, body: err.toFailure() });
          return;
        }
        const unknown = new OrgError('UNKNOWN', 'Internal server error');
        writeResponse(res, { status: unknown.status, body: unknown.toFailure() });
      }
    })();
  });

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (!server.listening) return;
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
  };

  const listen = async (port = 0, host = '127.0.0.1'): Promise<OrgServerHandle> => {
    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        server.removeListener('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        server.removeListener('error', onErr);
        resolve();
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(port, host);
    });
    const addr = server.address() as AddressInfo;
    const boundHost = addr.address === '::' ? '127.0.0.1' : addr.address;
    return {
      server,
      host: boundHost,
      port: addr.port,
      url: `http://${boundHost}:${addr.port}`,
      close,
    };
  };

  return {
    server,
    router,
    listen,
    close,
  };
}

export type SettlementAllocateContext = {
  readonly feeUtxos: readonly ProviderUtxo[];
  readonly collateralUtxo: ProviderUtxo;
  readonly changeAddress: string;
  readonly signerKeyHashes: readonly string[];
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly allocateDatumInlineHex?: string;
  readonly nowMs?: bigint;
  readonly maxNetworkFee?: bigint;
  readonly maxCollateral?: bigint;
  readonly maxAttachment?: bigint;
};

export type SettlementAllocateBuilderOptions = {
  readonly engine: Pick<SettlementEngine, 'buildAction'>;
  readonly scope: Scope;
  readonly resolveBuildContext: (params: {
    readonly read: Read;
    readonly action: Extract<Action, { name: 'Allocate' }>;
    readonly childAccount: string;
  }) => Promise<SettlementAllocateContext> | SettlementAllocateContext;
  readonly onBuilt?: (result: BuiltSettlementResult) => void;
};

export function createSettlementAllocateBuilder(options: SettlementAllocateBuilderOptions): AllocateBuilder {
  return {
    async buildAllocate(
      read: Read,
      action: Extract<Action, { name: 'Allocate' }>,
      childAccount: string,
    ): Promise<Draft> {
      const ctx = await options.resolveBuildContext({ read, action, childAccount });
      const built = await options.engine.buildAction({
        scope: options.scope,
        read,
        action,
        feeUtxos: ctx.feeUtxos,
        collateralUtxo: ctx.collateralUtxo,
        changeAddress: ctx.changeAddress,
        signerKeyHashes: ctx.signerKeyHashes,
        role: 'owner',
        referenceScriptUtxo: ctx.referenceScriptUtxo,
        allocateDatumInlineHex: ctx.allocateDatumInlineHex,
        nowMs: ctx.nowMs,
        maxNetworkFee: ctx.maxNetworkFee,
        maxCollateral: ctx.maxCollateral,
        maxAttachment: ctx.maxAttachment,
      });
      if (options.onBuilt) {
        options.onBuilt(built);
      }
      return built.draft;
    },
  };
}

export type LiveTreasuryExecutionDepsOptions = {
  readonly settlement?: LiveSettlementBundle;
  readonly settlementOptions?: LiveSettlementEngineOptions;
  readonly independentObserver?: Pick<Engine, 'read' | 'observe'>;
  readonly observerPort?: M02BObserverPort;
  readonly gateway?: GatewayBalancePort;
  readonly allocateBuilder?: AllocateBuilder;
  readonly allocate?: Omit<SettlementAllocateBuilderOptions, 'engine'>;
  readonly clock?: () => bigint;
  readonly scopePrincipal?: string;
};

export function createLiveTreasuryExecutionDeps(options: LiveTreasuryExecutionDepsOptions): {
  readonly deps: TreasuryExecutionDeps;
  readonly settlement: LiveSettlementBundle | null;
} {
  const settlement =
    options.settlement ??
    (options.settlementOptions
      ? createLiveSettlementEngine({
          ...options.settlementOptions,
          core: options.settlementOptions.core ?? createLiveCoreCodec(),
          policy: options.settlementOptions.policy ?? createLivePolicyEvaluator(),
        })
      : null);

  const allocateBuilder =
    options.allocateBuilder ??
    (options.allocate && settlement
      ? createSettlementAllocateBuilder({
          ...options.allocate,
          engine: settlement.engine,
        })
      : undefined);

  const independentObserver =
    options.independentObserver ?? options.observerPort?.independentObserver;

  const deps: TreasuryExecutionDeps = {
    engine: settlement?.engine,
    independentObserver,
    gateway: options.gateway,
    allocateBuilder,
    clock: options.clock,
    scopePrincipal: options.scopePrincipal,
  };

  return { deps, settlement };
}

export function createTreasuryOrganizationPort(
  treasury: Pick<TreasuryService, 'authorize' | 'project'>,
): Organization {
  return {
    authorize: (s, verb) => treasury.authorize(s, verb),
    project: (s, event, version, op) => treasury.project(s, event, version, op),
  };
}

export type TreasuryGatewayWiringBundle = {
  readonly orgPorts: M08BOrgPorts;
  readonly policyWiring: M04BPolicyWiring;
  readonly observerPort: M02BObserverPort | null;
};

export function createTreasuryGatewayWiring(options: {
  readonly org: M08BOrgPortsOptions;
  readonly observer?: M02BObserverOptions;
}): TreasuryGatewayWiringBundle {
  const orgPorts = createM08BOrgPorts(options.org);
  const policyWiring = createM04BPolicyWiring();
  const observerPort = options.observer ? createM02BObserverPort(options.observer) : null;
  return {
    orgPorts,
    policyWiring,
    observerPort,
  };
}
