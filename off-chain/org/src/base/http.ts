import { randomUUID } from 'node:crypto';
import type { Operation } from '@warppact/contracts-v2';
import {
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertUuidV4,
  canonicalJson,
  hmacSha256Base64Url,
  timingSafeEqualUtf8,
} from './crypto.ts';
import {
  deriveAgentScope,
  provisionCredential,
  registerAgent,
  rotateCredential,
  transitionAgentStatus,
} from './credentials.ts';
import { OrgError, isOrgError } from './errors.ts';
import type { DbAdapter, TenantScope } from './migrations.ts';
import {
  HUMAN_PAGES,
  advanceCanonicalBlock,
  cancelProposal,
  castProposalVote,
  createOrganizationPort,
  createProposal,
  executeProposal,
  exportJournalCsv,
  listAgents,
  listJournalReport,
  listOrgPage,
  listProjections,
  listProposals,
  listVaultExpenses,
  recordJournalLegs,
  recordPolicySnapshot,
  registerMerchant,
  relayOutboxBatch,
  rollbackToCommonParent,
  rotateVaultOwners,
  upsertOrgPageMetadata,
} from './projection.ts';
import type { OutboxEvent } from './projection.ts';
import {
  addMember,
  assignDepartmentVault,
  authorizeMember,
  enrollOrg,
  registerVault,
  updateMemberStatus,
} from './rbac.ts';

export type OrgHttpRequest = {
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
};

export type OrgHttpResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
};

export type OrgRouterOptions = {
  readonly db: DbAdapter;
  readonly credentialPepper: Uint8Array;
  readonly cursorKey: Uint8Array;
  readonly sessionKey: Uint8Array;
  readonly internalKey?: Uint8Array;
  readonly requireProvisionedCredential?: boolean;
  readonly clock?: () => bigint;
};

export type InternalTokenScopeConstraint = {
  readonly org?: string;
  readonly network?: string;
  readonly account?: string;
};

const HUMAN_TOKEN_RE = /^Bearer (wph2\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+))$/;
const INTERNAL_TOKEN_RE = /^Bearer (wps2\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+))$/;

export function issueHumanToken(
  sessionKey: Uint8Array,
  userIdInput: string,
  expiresAtMsInput: string,
): string {
  const userId = assertUuidV4(userIdInput, 'userId');
  const exp = assertNonNegAmount(expiresAtMsInput, 'expiresAtMs');
  const payload = Buffer.from(canonicalJson({ exp, uid: userId }), 'utf8').toString('base64url');
  const sig = hmacSha256Base64Url(sessionKey, 'human-session-v2', payload);
  return `wph2.${payload}.${sig}`;
}

export function authenticateHumanHeader(
  sessionKey: Uint8Array,
  authorizationHeader: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): string {
  const match = typeof authorizationHeader === 'string' ? HUMAN_TOKEN_RE.exec(authorizationHeader) : null;
  if (!match) {
    throw new OrgError('AUTH', 'Valid human session token required');
  }
  const [, , payload, sig] = match;
  const expectedSig = hmacSha256Base64Url(sessionKey, 'human-session-v2', payload);
  if (!timingSafeEqualUtf8(sig, expectedSig)) {
    throw new OrgError('AUTH', 'Invalid human session token signature');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new OrgError('AUTH', 'Invalid human session token payload');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new OrgError('AUTH', 'Invalid human session token payload');
  }
  const rec = parsed as Record<string, unknown>;
  const uid = assertUuidV4(rec.uid, 'uid');
  const exp = assertNonNegAmount(rec.exp, 'exp');
  if (BigInt(exp) <= clock()) {
    throw new OrgError('AUTH', 'Human session token expired');
  }
  return uid;
}

export function issueInternalToken(
  internalKey: Uint8Array,
  serviceIdInput: string,
  expiresAtMsInput: string,
  constraint?: InternalTokenScopeConstraint,
): string {
  if (typeof serviceIdInput !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(serviceIdInput)) {
    throw new OrgError('INVALID', 'serviceId must be 1..64 safe characters');
  }
  const exp = assertNonNegAmount(expiresAtMsInput, 'expiresAtMs');
  const body: Record<string, unknown> = { exp, svc: serviceIdInput };
  if (constraint?.org !== undefined) body.org = assertUuidV4(constraint.org, 'org');
  if (constraint?.network !== undefined) body.network = assertHex32(constraint.network, 'network');
  if (constraint?.account !== undefined) body.account = assertKeyHex(constraint.account, 'account');
  const payload = Buffer.from(canonicalJson(body), 'utf8').toString('base64url');
  const sig = hmacSha256Base64Url(internalKey, 'internal-relay-v2', payload);
  return `wps2.${payload}.${sig}`;
}

export function authenticateInternalHeader(
  internalKey: Uint8Array,
  authorizationHeader: unknown,
  clock: () => bigint = () => BigInt(Date.now()),
): { readonly serviceId: string; readonly org?: string; readonly network?: string; readonly account?: string } {
  const match = typeof authorizationHeader === 'string' ? INTERNAL_TOKEN_RE.exec(authorizationHeader) : null;
  if (!match) {
    throw new OrgError('AUTH', 'Valid internal service token required');
  }
  const [, , payload, sig] = match;
  const expectedSig = hmacSha256Base64Url(internalKey, 'internal-relay-v2', payload);
  if (!timingSafeEqualUtf8(sig, expectedSig)) {
    throw new OrgError('AUTH', 'Invalid internal service token signature');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new OrgError('AUTH', 'Invalid internal service token payload');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new OrgError('AUTH', 'Invalid internal service token payload');
  }
  const rec = parsed as Record<string, unknown>;
  if (typeof rec.svc !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(rec.svc)) {
    throw new OrgError('AUTH', 'Invalid internal service token id');
  }
  const exp = assertNonNegAmount(rec.exp, 'exp');
  if (BigInt(exp) <= clock()) {
    throw new OrgError('AUTH', 'Internal service token expired');
  }
  return {
    serviceId: rec.svc,
    ...(rec.org !== undefined ? { org: assertUuidV4(rec.org, 'org') } : {}),
    ...(rec.network !== undefined ? { network: assertHex32(rec.network, 'network') } : {}),
    ...(rec.account !== undefined ? { account: assertKeyHex(rec.account, 'account') } : {}),
  };
}

function getHeader(headers: Readonly<Record<string, string | undefined>> | undefined, name: string): string | undefined {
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

function assertAllowedQueryKeys(query: Readonly<Record<string, string | undefined>>, allowed: readonly string[]): void {
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && !allowed.includes(k)) {
      throw new OrgError('INVALID', `Unknown query parameter ${k}`);
    }
  }
}

async function createExpenseRecord(
  db: DbAdapter,
  tenant: TenantScope,
  actorUserId: string,
  account: string,
  bodyInput: unknown,
): Promise<{ id: string; op: string; category: string; status: string }> {
  const checkedAccount = assertKeyHex(account, 'account');
  const body = assertPlainRecord(
    bodyInput,
    ['id', 'op', 'category', 'status'],
    ['op', 'category'],
    'expense',
  );
  const id = body.id === undefined ? randomUUID() : assertUuidV4(body.id, 'id');
  const op = assertUuidV4(body.op, 'op');
  if (typeof body.category !== 'string' || body.category.trim().length < 1 || body.category.trim().length > 64) {
    throw new OrgError('INVALID', 'category must be 1..64 characters');
  }
  const category = body.category.trim();
  const status = body.status === undefined ? 'submitted' : String(body.status);
  if (!['pending', 'submitted', 'approved', 'reconciled', 'rejected', 'disputed'].includes(status)) {
    throw new OrgError('INVALID', 'Invalid expense status');
  }

  await authorizeMember(db, tenant, actorUserId, 'expense:manage_assigned', checkedAccount);

  await db.withTenantTx(tenant, async (tx) => {
    const vaultRow = await tx.queryOne<{ account: string }>(
      'SELECT account FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, checkedAccount],
    );
    if (!vaultRow) {
      throw new OrgError('ABSENT', 'Vault not found');
    }
    await tx.execute(
      `INSERT INTO expense (org_id, network, account, id, op_id, category, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tenant.org, tenant.network, checkedAccount, id, op, category, status],
    );
  });

  return { id, op, category, status };
}

function assertInternalScopeMatch(
  auth: { readonly org?: string; readonly network?: string; readonly account?: string },
  scopeObj: { readonly org: string; readonly network: string; readonly account: string },
): void {
  if (auth.org !== undefined && auth.org !== scopeObj.org) {
    throw new OrgError('SCOPE', 'Internal token org scope mismatch');
  }
  if (auth.network !== undefined && auth.network !== scopeObj.network) {
    throw new OrgError('SCOPE', 'Internal token network scope mismatch');
  }
  if (auth.account !== undefined && auth.account !== scopeObj.account) {
    throw new OrgError('SCOPE', 'Internal token account scope mismatch');
  }
}

export function createOrgRouter(options: OrgRouterOptions) {
  const { db, credentialPepper, cursorKey, sessionKey } = options;
  const internalKey = options.internalKey ?? sessionKey;
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const orgPort = createOrganizationPort(db, {
    clock,
    requireProvisionedCredential: options.requireProvisionedCredential,
  });

  return {
    orgPort,

    async handle(req: OrgHttpRequest): Promise<OrgHttpResponse> {
      try {
        const method = req.method.toUpperCase();
        const path = req.path.split('?')[0];
        const query = parseAndValidateQuery(req.path, req.query);
        const authHeader = getHeader(req.headers, 'authorization');

        if (method === 'GET' && path === '/healthz') {
          assertAllowedQueryKeys(query, []);
          return { status: 200, body: { ok: true } };
        }

        if (method === 'POST' && path === '/v2/orgs') {
          assertAllowedQueryKeys(query, []);
          const userId = authenticateHumanHeader(sessionKey, authHeader, clock);
          const created = await enrollOrg(db, req.body, userId);
          return { status: 201, body: created };
        }

        if (method === 'POST' && path === '/internal/project') {
          assertAllowedQueryKeys(query, []);
          if (!authHeader) {
            throw new OrgError('AUTH', 'Authentication required');
          }
          const body = assertPlainRecord(req.body, ['scope', 'event', 'version', 'op'], ['scope', 'event', 'version', 'op'], 'projectRequest');
          const scopeRec = assertPlainRecord(body.scope, ['network', 'org', 'account', 'principal'], ['network', 'org', 'account', 'principal'], 'scope');
          const tenant: TenantScope = {
            org: assertUuidV4(scopeRec.org, 'scope.org'),
            network: assertHex32(scopeRec.network, 'scope.network'),
          };
          const account = assertKeyHex(scopeRec.account, 'scope.account');
          assertUuidV4(scopeRec.principal, 'scope.principal');

          if (authHeader.startsWith('Bearer wps2.')) {
            const internalAuth = authenticateInternalHeader(internalKey, authHeader, clock);
            assertInternalScopeMatch(internalAuth, { org: tenant.org, network: tenant.network, account });
          } else if (authHeader.startsWith('Bearer wph2.')) {
            const userId = authenticateHumanHeader(sessionKey, authHeader, clock);
            await authorizeMember(db, tenant, userId, 'job:manage');
          } else if (authHeader.startsWith('Bearer wp2.')) {
            await deriveAgentScope(db, tenant, account, authHeader, credentialPepper, clock);
            throw new OrgError('SCOPE', 'Agent credential cannot directly invoke /internal/project');
          } else {
            throw new OrgError('AUTH', 'Unsupported authorization scheme');
          }

          const ackedVersion = await orgPort.project(
            body.scope as OutboxEvent['scope'],
            body.event as string,
            body.version as string,
            body.op as Operation,
          );
          return {
            status: 200,
            body: {
              event: body.event,
              acknowledgedVersion: ackedVersion,
              op: (body.op as Operation).id,
            },
          };
        }

        if (method === 'POST' && path === '/internal/project/batch') {
          assertAllowedQueryKeys(query, []);
          if (!authHeader) {
            throw new OrgError('AUTH', 'Authentication required');
          }
          const body = assertPlainRecord(req.body, ['events'], ['events'], 'projectBatch');
          if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > 100) {
            throw new OrgError('INVALID', 'events must be a non-empty array of 1..100 items');
          }
          const validatedEvents: OutboxEvent[] = [];
          for (const rawEv of body.events) {
            const ev = assertPlainRecord(rawEv, ['scope', 'event', 'version', 'op'], ['scope', 'event', 'version', 'op'], 'projectEvent');
            const sRec = assertPlainRecord(ev.scope, ['network', 'org', 'account', 'principal'], ['network', 'org', 'account', 'principal'], 'scope');
            validatedEvents.push({
              scope: {
                network: assertHex32(sRec.network, 'scope.network'),
                org: assertUuidV4(sRec.org, 'scope.org'),
                account: assertKeyHex(sRec.account, 'scope.account'),
                principal: assertUuidV4(sRec.principal, 'scope.principal'),
              },
              event: ev.event as string,
              version: ev.version as string,
              op: ev.op as Operation,
            });
          }
          if (authHeader.startsWith('Bearer wps2.')) {
            const internalAuth = authenticateInternalHeader(internalKey, authHeader, clock);
            for (const item of validatedEvents) {
              assertInternalScopeMatch(internalAuth, item.scope);
            }
          } else if (authHeader.startsWith('Bearer wph2.')) {
            const userId = authenticateHumanHeader(sessionKey, authHeader, clock);
            for (const item of validatedEvents) {
              await authorizeMember(db, { org: item.scope.org, network: item.scope.network }, userId, 'job:manage');
            }
          } else {
            throw new OrgError('AUTH', 'Valid internal or operator token required');
          }
          const acknowledged = await relayOutboxBatch(orgPort, validatedEvents);
          return { status: 200, body: { acknowledged } };
        }

        if (method === 'POST' && path === '/internal/rollback') {
          assertAllowedQueryKeys(query, []);
          if (!authHeader) {
            throw new OrgError('AUTH', 'Authentication required');
          }
          if (authHeader.startsWith('Bearer wps2.')) {
            const internalAuth = authenticateInternalHeader(internalKey, authHeader, clock);
            if (internalAuth.org !== undefined || internalAuth.account !== undefined) {
              throw new OrgError('SCOPE', 'Network rollback requires network-level internal service token');
            }
            if (internalAuth.network !== undefined && req.body && typeof req.body === 'object') {
              const reqNet = (req.body as Record<string, unknown>).network;
              if (typeof reqNet === 'string' && reqNet !== internalAuth.network) {
                throw new OrgError('SCOPE', 'Internal token network scope mismatch');
              }
            }
          } else if (authHeader.startsWith('Bearer wph2.') || authHeader.startsWith('Bearer wp2.')) {
            throw new OrgError('SCOPE', 'Rollback endpoint requires internal relay credentials');
          } else {
            throw new OrgError('AUTH', 'Unsupported authorization scheme');
          }
          const report = await rollbackToCommonParent(db, req.body);
          return { status: 200, body: report };
        }

        if (method === 'POST' && path === '/internal/blocks') {
          assertAllowedQueryKeys(query, []);
          if (!authHeader) {
            throw new OrgError('AUTH', 'Authentication required');
          }
          if (!authHeader.startsWith('Bearer wps2.')) {
            throw new OrgError(authHeader.startsWith('Bearer wph2.') || authHeader.startsWith('Bearer wp2.') ? 'SCOPE' : 'AUTH', 'Internal relay token required');
          }
          const internalAuth = authenticateInternalHeader(internalKey, authHeader, clock);
          if (internalAuth.network !== undefined && req.body && typeof req.body === 'object') {
            const reqNet = (req.body as Record<string, unknown>).network;
            if (typeof reqNet === 'string' && reqNet !== internalAuth.network) {
              throw new OrgError('SCOPE', 'Internal token network scope mismatch');
            }
          }
          const tip = await advanceCanonicalBlock(db, req.body);
          return { status: 200, body: tip };
        }

        const baseMatch = /^\/v2\/([a-f0-9]{64})\/orgs\/([a-f0-9-]+)(\/.*)$/.exec(path);
        if (!baseMatch) {
          throw new OrgError('ABSENT', 'Unknown route');
        }
        const network = assertHex32(baseMatch[1], 'network');
        const org = assertUuidV4(baseMatch[2], 'org');
        const tail = baseMatch[3];
        const tenant: TenantScope = { org, network };

        // Agent credential Scope-derived vault endpoint (no human token required).
        const agentAuthMatch = /^\/vaults\/([a-f0-9]{56})\/authorize$/.exec(tail);
        if (method === 'POST' && agentAuthMatch) {
          assertAllowedQueryKeys(query, []);
          const account = assertKeyHex(agentAuthMatch[1], 'account');
          const derived = await deriveAgentScope(db, tenant, account, authHeader, credentialPepper, clock);
          const body = assertPlainRecord(req.body, ['verb'], ['verb'], 'authorize');
          const grant = await orgPort.authorize(derived.scope, String(body.verb));
          return {
            status: 200,
            body: {
              scope: derived.scope,
              credentialId: derived.credentialId,
              grant,
            },
          };
        }

        const userId = authenticateHumanHeader(sessionKey, authHeader, clock);

        const assignMatch = /^\/members\/([a-f0-9-]+)\/assignment$/.exec(tail);
        if (method === 'POST' && assignMatch) {
          assertAllowedQueryKeys(query, []);
          const body = assertPlainRecord(req.body, ['account'], ['account'], 'assignment');
          const res = await assignDepartmentVault(db, tenant, userId, assignMatch[1], String(body.account));
          return { status: 200, body: res };
        }

        const memberStatusMatch = /^\/members\/([a-f0-9-]+)\/status$/.exec(tail);
        if (method === 'POST' && memberStatusMatch) {
          assertAllowedQueryKeys(query, []);
          const body = assertPlainRecord(req.body, ['status'], ['status'], 'memberStatus');
          const res = await updateMemberStatus(db, tenant, userId, memberStatusMatch[1], body.status);
          return { status: 200, body: res };
        }

        if (method === 'GET' && tail === '/health') {
          assertAllowedQueryKeys(query, []);
          await authorizeMember(db, tenant, userId, 'health:read');
          const counts = await db.withTenantTx(tenant, async (tx) => {
            const pendingJobs = await tx.queryOne<{ cnt: number | string | bigint }>(
              "SELECT COUNT(*) AS cnt FROM job WHERE org_id = $1 AND network = $2 AND status = 'pending'",
              [org, network],
            );
            return { org, network, status: 'ok', pendingJobs: String(pendingJobs?.cnt ?? 0) };
          });
          return { status: 200, body: counts };
        }

        if (method === 'GET' && tail === '/reports/journal') {
          assertAllowedQueryKeys(query, ['after', 'limit', 'account', 'format']);
          if (query.format !== undefined && query.format !== 'json' && query.format !== 'csv') {
            throw new OrgError('INVALID', 'format must be json or csv');
          }
          const pageRes = await listJournalReport(db, tenant, userId, cursorKey, query);
          if (query.format === 'csv') {
            return {
              status: 200,
              body: exportJournalCsv(pageRes.items),
              contentType: 'text/csv; charset=utf-8',
            };
          }
          return { status: 200, body: pageRes };
        }

        const pageMatch = /^\/([a-z]+)$/.exec(tail);
        if (pageMatch && (HUMAN_PAGES as readonly string[]).includes(pageMatch[1])) {
          const page = pageMatch[1];
          if (method === 'GET') {
            if (page === 'reports') {
              assertAllowedQueryKeys(query, ['after', 'limit', 'account', 'format']);
              if (query.format !== undefined && query.format !== 'json' && query.format !== 'csv') {
                throw new OrgError('INVALID', 'format must be json or csv');
              }
              if (query.format === 'csv') {
                const pageRes = await listJournalReport(db, tenant, userId, cursorKey, query);
                return {
                  status: 200,
                  body: exportJournalCsv(pageRes.items),
                  contentType: 'text/csv; charset=utf-8',
                };
              }
            } else {
              assertAllowedQueryKeys(query, ['after', 'limit', 'account']);
            }
            const res = await listOrgPage(db, tenant, userId, page, cursorKey, query);
            return { status: 200, body: res };
          }
          if (method === 'POST') {
            assertAllowedQueryKeys(query, []);
            if (
              page === 'vaults' &&
              req.body &&
              typeof req.body === 'object' &&
              Object.hasOwn(req.body, 'account')
            ) {
              const v = await registerVault(db, tenant, userId, req.body);
              return { status: 201, body: v };
            }
            if (
              page === 'members' &&
              req.body &&
              typeof req.body === 'object' &&
              Object.hasOwn(req.body, 'userId')
            ) {
              const m = await addMember(db, tenant, userId, req.body);
              return { status: 201, body: m };
            }
            if (
              page === 'merchants' &&
              req.body &&
              typeof req.body === 'object' &&
              Object.hasOwn(req.body, 'address') &&
              !Object.hasOwn(req.body, 'record') &&
              !Object.hasOwn(req.body, 'version')
            ) {
              const merch = await registerMerchant(db, tenant, userId, req.body);
              return { status: 201, body: merch };
            }
            const updated = await upsertOrgPageMetadata(db, tenant, userId, page, req.body);
            return {
              status: updated.created ? 201 : 200,
              body: {
                id: updated.id,
                version: updated.version,
                record: updated.record,
              },
            };
          }
        }

        const vaultMatch = /^\/vaults\/([a-f0-9]{56})(\/.*)$/.exec(tail);
        if (!vaultMatch) {
          throw new OrgError('ABSENT', 'Unknown route');
        }
        const account = assertKeyHex(vaultMatch[1], 'account');
        const vTail = vaultMatch[2];

        if (method === 'GET' && vTail === '/agents') {
          assertAllowedQueryKeys(query, ['after', 'limit']);
          const page = await listAgents(db, tenant, userId, account, cursorKey, query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && vTail === '/agents') {
          assertAllowedQueryKeys(query, []);
          const agent = await registerAgent(db, tenant, userId, account, req.body, clock);
          return { status: 201, body: agent };
        }
        const provMatch = /^\/agents\/([a-f0-9-]+)\/provision$/.exec(vTail);
        if (method === 'POST' && provMatch) {
          assertAllowedQueryKeys(query, []);
          const res = await provisionCredential(
            db,
            tenant,
            userId,
            account,
            provMatch[1],
            req.body,
            credentialPepper,
            { clock },
          );
          return { status: 200, body: res };
        }
        const rotMatch = /^\/agents\/([a-f0-9-]+)\/rotate$/.exec(vTail);
        if (method === 'POST' && rotMatch) {
          assertAllowedQueryKeys(query, []);
          const res = await rotateCredential(
            db,
            tenant,
            userId,
            account,
            rotMatch[1],
            req.body,
            credentialPepper,
            { clock },
          );
          return { status: 200, body: res };
        }
        if (method === 'POST' && vTail === '/credentials/rotate') {
          assertAllowedQueryKeys(query, []);
          const body = assertPlainRecord(
            req.body,
            ['principal', 'expiry', 'oldCredentialId', 'newKeyHash'],
            ['principal', 'expiry'],
            'credentialRotate',
          );
          const principal = assertUuidV4(body.principal, 'principal');
          const rotatePayload: Record<string, unknown> = { expiry: body.expiry };
          if (body.oldCredentialId !== undefined) rotatePayload.oldCredentialId = body.oldCredentialId;
          if (body.newKeyHash !== undefined) rotatePayload.newKeyHash = body.newKeyHash;
          const res = await rotateCredential(
            db,
            tenant,
            userId,
            account,
            principal,
            rotatePayload,
            credentialPepper,
            { clock },
          );
          return { status: 200, body: res };
        }
        const statusMatch = /^\/agents\/([a-f0-9-]+)\/status$/.exec(vTail);
        if (method === 'POST' && statusMatch) {
          assertAllowedQueryKeys(query, []);
          const body = assertPlainRecord(req.body, ['status'], ['status'], 'statusTransition');
          const res = await transitionAgentStatus(
            db,
            tenant,
            userId,
            account,
            statusMatch[1],
            body.status,
            clock,
          );
          return { status: 200, body: res };
        }
        if (method === 'GET' && vTail === '/projections') {
          assertAllowedQueryKeys(query, ['after', 'limit']);
          const page = await listProjections(db, tenant, userId, account, cursorKey, query);
          return { status: 200, body: page };
        }
        if (method === 'GET' && vTail === '/proposals') {
          assertAllowedQueryKeys(query, ['after', 'limit']);
          const page = await listProposals(db, tenant, userId, account, cursorKey, query, clock);
          return { status: 200, body: page };
        }
        if (method === 'POST' && vTail === '/proposals') {
          assertAllowedQueryKeys(query, []);
          const res = await createProposal(db, tenant, userId, account, req.body, clock);
          return { status: 201, body: res };
        }
        const voteMatch = /^\/proposals\/([a-f0-9]{64})\/votes$/.exec(vTail);
        if (method === 'POST' && voteMatch) {
          assertAllowedQueryKeys(query, []);
          const res = await castProposalVote(db, tenant, userId, account, voteMatch[1], req.body, clock);
          return { status: 201, body: res };
        }
        const execMatch = /^\/proposals\/([a-f0-9]{64})\/execute$/.exec(vTail);
        if (method === 'POST' && execMatch) {
          assertAllowedQueryKeys(query, []);
          const res = await executeProposal(db, tenant, userId, account, execMatch[1], clock);
          return { status: 200, body: res };
        }
        const cancelMatch = /^\/proposals\/([a-f0-9]{64})\/cancel$/.exec(vTail);
        if (method === 'POST' && cancelMatch) {
          assertAllowedQueryKeys(query, []);
          const res = await cancelProposal(db, tenant, userId, account, cancelMatch[1]);
          return { status: 200, body: res };
        }
        if (method === 'POST' && vTail === '/rotate') {
          assertAllowedQueryKeys(query, []);
          const res = await rotateVaultOwners(db, tenant, userId, account, req.body);
          return { status: 200, body: res };
        }
        if (method === 'POST' && vTail === '/policy') {
          assertAllowedQueryKeys(query, []);
          const res = await recordPolicySnapshot(db, tenant, userId, account, req.body);
          return { status: 200, body: res };
        }
        if (method === 'GET' && vTail === '/expenses') {
          assertAllowedQueryKeys(query, ['after', 'limit']);
          const page = await listVaultExpenses(db, tenant, userId, account, cursorKey, query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && vTail === '/expenses') {
          assertAllowedQueryKeys(query, []);
          const res = await createExpenseRecord(db, tenant, userId, account, req.body);
          return { status: 201, body: res };
        }
        if (method === 'POST' && vTail === '/journal') {
          assertAllowedQueryKeys(query, []);
          const body = assertPlainRecord(req.body, ['legs'], ['legs'], 'journalLegs');
          const res = await recordJournalLegs(db, tenant, userId, body.legs);
          return { status: 201, body: res };
        }

        throw new OrgError('ABSENT', 'Unknown route');
      } catch (err) {
        if (isOrgError(err)) {
          return { status: err.status, body: err.toFailure() };
        }
        const unknown = new OrgError('UNKNOWN', 'Internal organization error');
        return { status: unknown.status, body: unknown.toFailure() };
      }
    },
  };
}
