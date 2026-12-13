import { randomUUID } from 'node:crypto';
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
  provisionCredential,
  registerAgent,
  rotateCredential,
  transitionAgentStatus,
} from './credentials.ts';
import { OrgError, isOrgError } from './errors.ts';
import type { DbAdapter, TenantScope } from './migrations.ts';
import {
  listAgents,
  listProjections,
  listVaults,
} from './projection.ts';
import {
  addMember,
  assignDepartmentVault,
  authorizeMember,
  enrollOrg,
  registerVault,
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
};

export type OrgRouterOptions = {
  readonly db: DbAdapter;
  readonly credentialPepper: Uint8Array;
  readonly cursorKey: Uint8Array;
  readonly sessionKey: Uint8Array;
  readonly clock?: () => bigint;
};

const HUMAN_TOKEN_RE = /^Bearer (wph2\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+))$/;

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

function getHeader(headers: Readonly<Record<string, string | undefined>> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

async function createProposalRecord(
  db: DbAdapter,
  tenant: TenantScope,
  actorUserId: string,
  account: string,
  bodyInput: unknown,
  clock: () => bigint,
): Promise<{ digest: string; status: string }> {
  const checkedAccount = assertKeyHex(account, 'account');
  const body = assertPlainRecord(
    bodyInput,
    ['digest', 'action', 'expiry'],
    ['digest', 'action', 'expiry'],
    'proposal',
  );
  const digest = assertHex32(body.digest, 'digest');
  const expiry = assertNonNegAmount(body.expiry, 'expiry');
  if (BigInt(expiry) <= clock()) {
    throw new OrgError('INVALID', 'Proposal expiry must be in the future');
  }
  if (!body.action || typeof body.action !== 'object' || Object.getPrototypeOf(body.action) !== Object.prototype) {
    throw new OrgError('INVALID', 'action must be a plain JSON object');
  }
  const actionRec = body.action as Record<string, unknown>;
  if (typeof actionRec.name !== 'string' || actionRec.name.length === 0) {
    throw new OrgError('INVALID', 'action.name is required');
  }

  await authorizeMember(db, tenant, actorUserId, 'proposal:create');

  await db.withTenantTx(tenant, async (tx) => {
    const vaultRow = await tx.queryOne<{ account: string }>(
      'SELECT account FROM vault WHERE org_id = $1 AND network = $2 AND account = $3',
      [tenant.org, tenant.network, checkedAccount],
    );
    if (!vaultRow) {
      throw new OrgError('ABSENT', 'Vault not found');
    }
    await tx.execute(
      `INSERT INTO proposal (org_id, network, account, digest, action, expiry, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
      [tenant.org, tenant.network, checkedAccount, digest, canonicalJson(body.action), BigInt(expiry)],
    );
  });

  return { digest, status: 'open' };
}

async function castProposalVote(
  db: DbAdapter,
  tenant: TenantScope,
  actorUserId: string,
  account: string,
  digestInput: string,
  bodyInput: unknown,
): Promise<{ digest: string; key: string }> {
  const checkedAccount = assertKeyHex(account, 'account');
  const digest = assertHex32(digestInput, 'digest');
  const body = assertPlainRecord(bodyInput, ['key', 'witness'], ['key', 'witness'], 'vote');
  const key = assertKeyHex(body.key, 'key');
  const witness = assertPlainRecord(body.witness, ['bodyHash', 'witnessSetHex'], ['bodyHash', 'witnessSetHex'], 'witness');
  assertHex32(witness.bodyHash, 'witness.bodyHash');
  if (typeof witness.witnessSetHex !== 'string' || !/^[a-f0-9]+$/.test(witness.witnessSetHex)) {
    throw new OrgError('INVALID', 'witness.witnessSetHex must be hex');
  }

  await authorizeMember(db, tenant, actorUserId, 'proposal:vote');

  await db.withTenantTx(tenant, async (tx) => {
    const prop = await tx.queryOne<{ status: string }>(
      'SELECT status FROM proposal WHERE org_id = $1 AND network = $2 AND account = $3 AND digest = $4',
      [tenant.org, tenant.network, checkedAccount, digest],
    );
    if (!prop) {
      throw new OrgError('ABSENT', 'Proposal not found');
    }
    if (prop.status !== 'open') {
      throw new OrgError('CONFLICT', `Proposal is ${prop.status}`);
    }
    await tx.execute(
      `INSERT INTO vote (org_id, network, account, digest, voter_key, witness)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenant.org, tenant.network, checkedAccount, digest, key, canonicalJson(witness)],
    );
  });

  return { digest, key };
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

export function createOrgRouter(options: OrgRouterOptions) {
  const { db, credentialPepper, cursorKey, sessionKey } = options;
  const clock = options.clock ?? (() => BigInt(Date.now()));

  return {
    async handle(req: OrgHttpRequest): Promise<OrgHttpResponse> {
      try {
        const method = req.method.toUpperCase();
        const path = req.path.split('?')[0];
        const authHeader = getHeader(req.headers, 'authorization');

        if (method === 'POST' && path === '/v2/orgs') {
          const userId = authenticateHumanHeader(sessionKey, authHeader, clock);
          const created = await enrollOrg(db, req.body, userId);
          return { status: 201, body: created };
        }

        const baseMatch = /^\/v2\/([a-f0-9]{64})\/orgs\/([a-f0-9-]+)(\/.*)$/.exec(path);
        if (!baseMatch) {
          throw new OrgError('ABSENT', 'Unknown route');
        }
        const network = assertHex32(baseMatch[1], 'network');
        const org = assertUuidV4(baseMatch[2], 'org');
        const tail = baseMatch[3];
        const tenant: TenantScope = { org, network };
        const userId = authenticateHumanHeader(sessionKey, authHeader, clock);

        if (method === 'GET' && tail === '/vaults') {
          const page = await listVaults(db, tenant, userId, cursorKey, req.query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && tail === '/vaults') {
          const v = await registerVault(db, tenant, userId, req.body);
          return { status: 201, body: v };
        }
        if (method === 'POST' && tail === '/members') {
          const m = await addMember(db, tenant, userId, req.body);
          return { status: 201, body: m };
        }
        const assignMatch = /^\/members\/([a-f0-9-]+)\/assignment$/.exec(tail);
        if (method === 'POST' && assignMatch) {
          const body = assertPlainRecord(req.body, ['account'], ['account'], 'assignment');
          const res = await assignDepartmentVault(db, tenant, userId, assignMatch[1], String(body.account));
          return { status: 200, body: res };
        }
        if (method === 'GET' && tail === '/health') {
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
          await authorizeMember(db, tenant, userId, 'report:export');
          const entries = await db.withTenantTx(tenant, async (tx) =>
            tx.query(
              `SELECT account, tx, output_index, asset, leg, block, q, direction, category, canonical
               FROM journal WHERE org_id = $1 AND network = $2 ORDER BY block ASC, tx ASC, output_index ASC`,
              [org, network],
            ),
          );
          return { status: 200, body: { items: entries } };
        }

        const vaultMatch = /^\/vaults\/([a-f0-9]{56})(\/.*)$/.exec(tail);
        if (!vaultMatch) {
          throw new OrgError('ABSENT', 'Unknown route');
        }
        const account = assertKeyHex(vaultMatch[1], 'account');
        const vTail = vaultMatch[2];

        if (method === 'GET' && vTail === '/agents') {
          const page = await listAgents(db, tenant, userId, account, cursorKey, req.query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && vTail === '/agents') {
          const agent = await registerAgent(db, tenant, userId, account, req.body, clock);
          return { status: 201, body: agent };
        }
        const provMatch = /^\/agents\/([a-f0-9-]+)\/provision$/.exec(vTail);
        if (method === 'POST' && provMatch) {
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
        const statusMatch = /^\/agents\/([a-f0-9-]+)\/status$/.exec(vTail);
        if (method === 'POST' && statusMatch) {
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
          const page = await listProjections(db, tenant, userId, account, cursorKey, req.query);
          return { status: 200, body: page };
        }
        if (method === 'POST' && vTail === '/proposals') {
          const res = await createProposalRecord(db, tenant, userId, account, req.body, clock);
          return { status: 201, body: res };
        }
        const voteMatch = /^\/proposals\/([a-f0-9]{64})\/votes$/.exec(vTail);
        if (method === 'POST' && voteMatch) {
          const res = await castProposalVote(db, tenant, userId, account, voteMatch[1], req.body);
          return { status: 201, body: res };
        }
        if (method === 'POST' && vTail === '/expenses') {
          const res = await createExpenseRecord(db, tenant, userId, account, req.body);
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
