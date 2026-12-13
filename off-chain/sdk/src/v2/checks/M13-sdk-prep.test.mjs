import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as c from '../../../../../shared/v2/index.ts';
import * as orgBaseApi from '../../../../org/src/base/index.ts';
import * as sdk from '../index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const readText = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');

const GENESIS = '11'.repeat(32);
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const USER_OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const USER_AUDITOR = 'bbbbbbbb-1111-4111-8111-111111111111';
const USER_MGR = 'cccccccc-1111-4111-8111-111111111111';
const PRINCIPAL_ID = '77777777-7777-4777-8777-777777777777';
const ACCOUNT_KEY = 'aa'.repeat(28);
const OWNER_KEY = 'bb'.repeat(28);
const RECOVERY_KEY = 'cc'.repeat(28);
const DELEGATE_KEY = 'dd'.repeat(28);
const GRANT_ID = '33'.repeat(32);
const MERCHANT_ID = '55'.repeat(32);
const MERCHANT_ADDR = '60' + '77'.repeat(28);
const DENIED_ADDR = '60' + '88'.repeat(28);
const OWNER_ADDR = '60' + OWNER_KEY;
const VAULT_ADDR = '70' + ACCOUNT_KEY;
const TX_HEX = 'ab'.repeat(32);
const TX_HEX_2 = 'ac'.repeat(32);
const BLOCK_HEX = 'cd'.repeat(32);
const PARENT_HEX = '00'.repeat(32);
const OP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RECEIPT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const INTENT_KEY = '11111111-1111-4111-8111-111111111111';
const QUOTE_ID = '99999999-9999-4999-8999-999999999999';
const ADA = { policy: '', name: '' };

function makeSampleRule(overrides = {}) {
  return {
    asset: ADA,
    single: '5000000',
    total: '25000000',
    count: '10',
    windows: [
      { kind: '1', anchorMs: '0', lengthMs: '86400000', cap: '10000000', count: '5' },
    ],
    hours: [],
    approvalAbove: null,
    maxNetworkFee: '1000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
    ...overrides,
  };
}

function makeSampleGrant(overrides = {}) {
  return {
    id: GRANT_ID,
    key: DELEGATE_KEY,
    sessionKey: null,
    start: '1000',
    end: '2000000000000',
    active: true,
    rules: [makeSampleRule()],
    ...overrides,
  };
}

function makeSampleState(overrides = {}) {
  const rule = makeSampleRule();
  return c.state({
    version: '1',
    nonce: '2',
    owners: { threshold: '1', keys: [OWNER_KEY] },
    recovery: { owners: { threshold: '1', keys: [RECOVERY_KEY] }, delayMs: '604800000' },
    paused: false,
    reserve: '5000000',
    balances: [{ asset: ADA, principal: '100000000', accrued: '5000' }],
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: MERCHANT_ADDR, rules: [rule] }],
      deniedAddresses: [DENIED_ADDR],
      fee: { bps: '25', destination: OWNER_ADDR, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [OWNER_KEY] },
    },
    grants: [makeSampleGrant()],
    counters: [],
    pending: null,
    ...overrides,
  });
}

function makeRead(confidence = 'confirmed', stateOverrides = {}) {
  return {
    state: makeSampleState(stateOverrides),
    ref: `${TX_HEX}#0`,
    point: { slot: '42000', block: BLOCK_HEX },
    confidence,
  };
}

function makeDeploymentManifest() {
  return {
    sha: 'a'.repeat(40),
    genesis: GENESIS,
    toolchain: 'node:22.22.0/aiken:1.1.24',
    lockDigest: 'b'.repeat(64),
    imageDigests: [`node:22.22.0-alpine@sha256:${'0'.repeat(64)}`],
    blueprintDigest: 'c'.repeat(64),
    scriptHashes: [ACCOUNT_KEY],
    addresses: [VAULT_ADDR],
    policyIds: [ACCOUNT_KEY],
    providerProfiles: ['koios-preprod'],
    evidenceRoot: 'verification/v2/final',
  };
}

function makeAccountManifest() {
  return {
    version: '1',
    network: GENESIS,
    group: 'dedicated',
    seed: `${TX_HEX}#1`,
    marker: '575032',
    address: VAULT_ADDR,
    creationTx: TX_HEX,
    ownerSetHash: 'd'.repeat(64),
    artifactDigest: 'e'.repeat(64),
    point: { slot: '41000', block: BLOCK_HEX },
  };
}

test('C-V2-14: strict tsc --noEmit and reconciliation.json import boundary checks', () => {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const tsFiles = [
    'off-chain/sdk/src/v2/index.ts',
    'off-chain/sdk/src/v2/codecs.ts',
    'off-chain/sdk/src/v2/verbs.ts',
    'off-chain/sdk/src/v2/commerce.ts',
    'off-chain/sdk/src/v2/client.ts',
    'off-chain/sdk/src/v2/recovery.ts',
    'off-chain/sdk/src/v2/mcp.ts',
    'off-chain/sdk/src/v2/remote-mcp.ts',
    'off-chain/sdk/src/v2/cli.ts',
  ];

  execFileSync(
    npxCmd,
    ['tsc', '--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--allowImportingTsExtensions', ...tsFiles],
    { cwd: ROOT, timeout: 30000, encoding: 'utf8', shell: process.platform === 'win32' },
  );

  const recon = JSON.parse(readText('verification/v2/legacy/reconciliation.json'));
  const sdkRule = recon.runtimeReachability.v2Wave1Targets.find(
    (t) => t.targetDir === 'off-chain/sdk/src/v2',
  );
  assert.ok(sdkRule);

  const allowedExternal = new Set(sdkRule.allowedExternalImports);
  const forbidden = sdkRule.forbiddenPackages;

  for (const rel of tsFiles) {
    const src = readText(rel);
    for (const pkg of forbidden) {
      assert.equal(src.includes(`'${pkg}'`), false, `${rel} must not import ${pkg}`);
      assert.equal(src.includes(`"${pkg}"`), false, `${rel} must not import ${pkg}`);
    }
    const importMatches = [...src.matchAll(/^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm)];
    for (const m of importMatches) {
      const spec = m[1];
      if (spec.startsWith('./') || spec.startsWith('node:')) continue;
      assert.equal(allowedExternal.has(spec), true, `${rel} imports disallowed external specifier ${spec}`);
    }
  }

  for (const reqPat of sdkRule.requiredPatterns) {
    const body = readText(reqPat.file);
    assert.equal(body.includes(reqPat.pattern), true, `Missing required pattern ${reqPat.pattern} in ${reqPat.file}`);
  }
});

test('C-P0-08: complete typed V2 SDK client integration against real M08B org HTTP server and agent parity gateway', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m13-sdk-org-'));
  const driver = orgBaseApi.createSqlitePgDriver({ path: join(dir, 'org.sqlite') });

  let nowMs = 1_700_000_000_000n;
  const sessionKey = Buffer.from('11'.repeat(32), 'hex');
  const cursorKey = Buffer.from('22'.repeat(32), 'hex');
  const pepper = Buffer.from('33'.repeat(32), 'hex');
  const internalKey = Buffer.from('44'.repeat(32), 'hex');

  const srv = orgBaseApi.createOrgHttpServer({
    db: driver,
    sessionKey,
    cursorKey,
    credentialPepper: pepper,
    internalKey,
    clock: () => nowMs,
  });
  const handle = await srv.listen(0, '127.0.0.1');
  t.after(async () => {
    await handle.close();
    await driver.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const ownerToken = orgBaseApi.issueHumanToken(sessionKey, USER_OWNER, (nowMs + 3600_000n).toString());
  const auditorToken = orgBaseApi.issueHumanToken(sessionKey, USER_AUDITOR, (nowMs + 3600_000n).toString());
  const internalToken = orgBaseApi.issueInternalToken(internalKey, 'relay-1', (nowMs + 3600_000n).toString());

  const ownerClient = sdk.createClientV2({ baseUrl: handle.url, token: ownerToken });
  const auditorClient = sdk.createClientV2({ baseUrl: handle.url, token: auditorToken });

  // 1. Org enrollment & health
  const enrolled = await ownerClient.orgs.enroll({ name: 'Zerovant Core V2', network: GENESIS });
  assert.match(enrolled.org, /^[a-f0-9-]{36}$/);
  const oBase = { network: GENESIS, org: enrolled.org };
  const vBase = { ...oBase, account: ACCOUNT_KEY };

  const health = await ownerClient.orgs.health(oBase);
  assert.equal(health.status, 'ok');

  // 2. Members & RBAC negative check
  await ownerClient.orgs.members.add(oBase, { userId: USER_AUDITOR, role: 'auditor' });
  await ownerClient.orgs.members.add(oBase, { userId: USER_MGR, role: 'department_manager' });
  const membersPage = await ownerClient.orgs.members.list(oBase);
  assert.equal(membersPage.items.length, 3);

  await assert.rejects(
    () =>
      auditorClient.vaults.register(oBase, {
        account: ACCOUNT_KEY,
        type: 'dedicated',
        manifest: makeAccountManifest(),
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'SCOPE',
  );

  // 3. Vault register, list, assign manager, rotate owners, CAS conflict check
  const regVault = await ownerClient.vaults.register(oBase, {
    account: ACCOUNT_KEY,
    type: 'dedicated',
    manifest: makeAccountManifest(),
    version: '1',
  });
  assert.equal(regVault.account, ACCOUNT_KEY);
  const listedVaults = await ownerClient.vaults.list(oBase);
  assert.equal(listedVaults.items.length, 1);

  await ownerClient.orgs.members.assignVault(oBase, USER_MGR, ACCOUNT_KEY);
  const rotatedOwners = await ownerClient.vaults.rotateOwners(vBase, {
    expectedVersion: '1',
    owners: { threshold: '1', keys: [OWNER_KEY] },
    nextVersion: '2',
  });
  assert.equal(rotatedOwners.version, '2');
  await assert.rejects(
    () =>
      ownerClient.vaults.rotateOwners(vBase, {
        expectedVersion: '1',
        owners: { threshold: '1', keys: [OWNER_KEY] },
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'CONFLICT',
  );

  // 4. Org page metadata & secret rejection (WP-15)
  assert.throws(
    () =>
      sdk.assertNoSecretFields({
        label: 'bad',
        privateKey: 'skey_should_not_pass',
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'INVALID',
  );
  const upsertedPage = await ownerClient.orgs.pages.upsert(oBase, 'overview', {
    id: 'dashboard-note',
    version: '0',
    record: { label: 'Treasury Ops', tier: 'org-79' },
  });
  assert.equal(upsertedPage.version, '1');

  // 5. Agent lifecycle: register -> provision -> activate -> authorize -> atomic rotate -> old credential rejected
  await ownerClient.agents.register(vBase, {
    principal: PRINCIPAL_ID,
    grant: makeSampleGrant(),
    expiry: (nowMs + 86400_000n).toString(),
    keyHash: '12'.repeat(32),
    verbs: ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'],
  });
  const prov = await ownerClient.agents.provision(vBase, PRINCIPAL_ID, {
    expiry: (nowMs + 3600_000n).toString(),
  });
  assert.match(prov.token, /^wp2\./);
  await ownerClient.agents.updateStatus(vBase, PRINCIPAL_ID, 'active');

  const agentClientV1 = sdk.createClientV2({ baseUrl: handle.url, token: prov.token });
  const authOk = await agentClientV1.agents.authorize(vBase, 'wallet.pay');
  assert.equal(authOk.scope.principal, PRINCIPAL_ID);

  const rotated = await ownerClient.agents.rotate(vBase, PRINCIPAL_ID, {
    expiry: (nowMs + 7200_000n).toString(),
    oldCredentialId: prov.credentialId,
  });
  assert.notEqual(rotated.token, prov.token);

  await assert.rejects(
    () => agentClientV1.agents.authorize(vBase, 'wallet.balance'),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'AUTH',
  );
  const agentClientV2 = sdk.createClientV2({ baseUrl: handle.url, token: rotated.token });
  const authV2 = await agentClientV2.agents.authorize(vBase, 'wallet.balance');
  assert.equal(authV2.credentialId, rotated.credentialId);

  const agentsPage = await ownerClient.agents.list(vBase);
  assert.equal(agentsPage.items.length, 1);

  // 6. Merchants & Policies
  const merch = await ownerClient.merchants.register(oBase, {
    id: MERCHANT_ID,
    address: MERCHANT_ADDR,
    label: 'Reference Compute API',
  });
  assert.equal(merch.label, 'Reference Compute API');
  const merchList = await ownerClient.merchants.list(oBase);
  assert.equal(merchList.items.length, 1);

  const snap = await ownerClient.policies.recordSnapshot(vBase, {
    version: '2',
    state: makeSampleState({ version: '2' }),
    point: { slot: '42000', block: BLOCK_HEX },
  });
  assert.equal(snap.version, '2');
  const polList = await ownerClient.policies.list(oBase, { account: ACCOUNT_KEY });
  assert.equal(polList.items.length >= 1, true);
  assert.equal(ownerClient.policies.computeFee(2000000n, 25n), 5000n);
  assert.equal(ownerClient.policies.computeDebit(2000000n, 25n), 2005000n);

  // 7. Treasury, Journal, Analytics, Reports (JSON + CSV)
  const exp = await ownerClient.treasury.createExpense(vBase, {
    op: OP_ID,
    category: 'compute-api',
    status: 'reconciled',
  });
  assert.equal(exp.category, 'compute-api');
  const expPage = await ownerClient.treasury.listExpenses(vBase);
  assert.equal(expPage.items.length, 1);

  const blockRes = await fetch(`${handle.url}/internal/blocks`, {
    method: 'POST',
    headers: { authorization: `Bearer ${internalToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ network: GENESIS, slot: '42000', block: BLOCK_HEX, parent: PARENT_HEX }),
  });
  assert.equal(blockRes.status, 200);

  const jInserted = await ownerClient.treasury.recordJournalLegs(vBase, [
    {
      account: ACCOUNT_KEY,
      tx: TX_HEX,
      outputIndex: '0',
      asset: ADA,
      leg: 'fund-principal',
      block: BLOCK_HEX,
      q: '100000000',
      direction: 'credit',
      category: 'fund',
    },
    {
      account: ACCOUNT_KEY,
      tx: TX_HEX_2,
      outputIndex: '0',
      asset: ADA,
      leg: 'pay-merchant',
      block: BLOCK_HEX,
      q: '2000000',
      direction: 'debit',
      category: 'pay',
    },
  ]);
  assert.equal(jInserted.inserted, 2);

  const ovPage = await ownerClient.analytics.overview(oBase, { account: ACCOUNT_KEY });
  assert.equal(ovPage.items.length >= 1, true);
  const anPage = await ownerClient.analytics.summary(oBase, { account: ACCOUNT_KEY });
  assert.equal(anPage.items.length >= 1, true);

  const jrJson = await ownerClient.reports.journalJson(oBase, { account: ACCOUNT_KEY });
  assert.equal(jrJson.items.length, 2);
  const jrCsv = await ownerClient.reports.journalCsv(oBase, { account: ACCOUNT_KEY });
  assert.match(jrCsv, /^account,tx,outputIndex,policy,assetName,leg,block,slot,q,direction,category,canonical/m);
  assert.equal(jrCsv.includes('fund-principal'), true);

  // 8. Governance proposals, votes, execution, and duplicate-vote denial
  const propInput = {
    action: {
      name: 'Configure',
      settings: makeSampleState().settings,
      grants: makeSampleState().grants,
      paused: false,
    },
    ref: `${TX_HEX}#0`,
    version: '2',
    nonce: '2',
    expiry: (nowMs + 3600_000n).toString(),
  };
  const expectedProp = await ownerClient.governance.computeProposalDigest(vBase, propInput);
  const createdProp = await ownerClient.governance.createProposal(vBase, propInput);
  assert.equal(createdProp.digest, expectedProp.digest);
  assert.equal(createdProp.unsignedBody, expectedProp.unsignedBodyHex);

  const voteRes = await ownerClient.governance.castVote(vBase, createdProp.digest, {
    key: OWNER_KEY,
    witness: { bodyHash: createdProp.digest, witnessSetHex: 'aabbccdd' },
  });
  assert.equal(voteRes.status, 'approved');

  await assert.rejects(
    () =>
      ownerClient.governance.castVote(vBase, createdProp.digest, {
        key: OWNER_KEY,
        witness: { bodyHash: createdProp.digest, witnessSetHex: 'aabbccdd' },
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'CONFLICT',
  );

  const execRes = await ownerClient.governance.executeProposal(vBase, createdProp.digest);
  assert.equal(execRes.status, 'executed');

  // 9. Payroll & Rewards client pure math + validation
  const lock = c.lock({
    id: '12'.repeat(32),
    lockerOwners: { threshold: '1', keys: [OWNER_KEY] },
    beneficiaryKey: DELEGATE_KEY,
    asset: ADA,
    total: '100',
    claimed: '0',
    start: '0',
    cliff: '5',
    end: '10',
    steps: [],
    reserve: '2000000',
  });
  assert.equal(ownerClient.payroll.computeClaimableAt(lock, '4').claimable, '0');
  assert.equal(ownerClient.payroll.computeClaimableAt(lock, '5').claimable, '50');
  assert.equal(ownerClient.payroll.computeClaimableAt(lock, '10').claimable, '100');

  const pool = c.pool({
    id: '34'.repeat(32),
    owners: { threshold: '1', keys: [OWNER_KEY] },
    attestorKey: DELEGATE_KEY,
    asset: ADA,
    remaining: '40',
    end: '1000',
    usedHashes: [],
    revokedHashes: [],
    reserve: '2000000',
  });
  const okRedeem = ownerClient.rewards.validateRedemption(
    pool,
    { name: 'Redeem', event: '11'.repeat(32), key: DELEGATE_KEY, q: '10', expiry: '900', signature: 'aa'.repeat(64) },
    '100',
    '200',
  );
  assert.equal(okRedeem.valid, true);
  const badRedeem = ownerClient.rewards.validateRedemption(
    pool,
    { name: 'Redeem', event: '11'.repeat(32), key: DELEGATE_KEY, q: '41', expiry: '900', signature: 'aa'.repeat(64) },
    '100',
    '200',
  );
  assert.equal(badRedeem.valid, false);
});

test('C-P0-08 / C-WP-15: x402 commerce client hash verification, redirect refusal, and owner-only receipt isolation', async (t) => {
  const resourceBytes = Buffer.from('{"report":"verified-data","rows":3}', 'utf8');
  const resourceHash = createHash('sha256').update(resourceBytes).digest('hex');

  let serverOrigin = '';
  const merchantSrv = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0];
    if (urlPath === '/paid/report' && req.method === 'GET') {
      const sig = req.headers['payment-signature'];
      if (!sig) {
        const reqs = {
          scheme: 'exact',
          network: 'cardano:preprod',
          amount: '2000000',
          asset: 'lovelace',
          payTo: MERCHANT_ADDR,
          maxTimeoutSeconds: 120,
          extra: { confirmationPolicy: { l1Confirmations: 3 } },
        };
        const payReq = Buffer.from(
          JSON.stringify({
            x402Version: 2,
            resource: { url: `${serverOrigin}/paid/report`, mimeType: 'application/json' },
            accepts: [reqs],
            extensions: {},
          }),
          'utf8',
        ).toString('base64');
        res.writeHead(402, {
          'content-type': 'application/json',
          'payment-required': payReq,
        });
        res.end(
          JSON.stringify({
            quote: {
              quoteId: QUOTE_ID,
              resource: `${serverOrigin}/paid/report`,
              requirements: reqs,
              expiresAtMs: '1800000000000',
            },
          }),
        );
        return;
      }
      if (req.headers['x-warppact-quote-id'] === QUOTE_ID && sig === 'tampered') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-warppact-resource-hash': resourceHash,
        });
        res.end('{"tampered":true}');
        return;
      }
      const payResp = Buffer.from(
        JSON.stringify({ success: true, transaction: TX_HEX, network: 'cardano:preprod' }),
        'utf8',
      ).toString('base64');
      res.writeHead(200, {
        'content-type': 'application/json',
        'payment-response': payResp,
        'x-warppact-resource-hash': resourceHash,
      });
      res.end(resourceBytes);
      return;
    }

    if (urlPath === '/redirect' && req.method === 'GET') {
      res.writeHead(302, { location: `${serverOrigin}/paid/report` });
      res.end();
      return;
    }

    if (urlPath === '/owner/receipts/challenge' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          challenge: { nonce: 'aa'.repeat(32) },
          messageText: 'challenge-msg',
          messageHex: 'aabb',
          nonce: 'aa'.repeat(32),
          expiresAtMs: '1800000300000',
        }),
      );
      return;
    }

    if (urlPath === `/owner/receipts/${QUOTE_ID}` && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          receipt: c.receipt({
            id: RECEIPT_ID,
            op: OP_ID,
            tx: TX_HEX,
            point: { slot: '42000', block: BLOCK_HEX },
            asset: ADA,
            q: '2000000',
            fee: '5000',
            networkFee: '220000',
            collateralLoss: '0',
            merchant: MERCHANT_ID,
            resourceHash,
            delivery: 'delivered',
          }),
          confirmed: true,
          delivery: 'delivered',
          resourceHash,
          resource: {
            mediaType: 'application/json',
            bodyBase64: resourceBytes.toString('base64'),
          },
          deliveredHistoryPreserved: true,
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolveListen) => merchantSrv.listen(0, '127.0.0.1', resolveListen));
  const addr = merchantSrv.address();
  serverOrigin = `http://127.0.0.1:${addr.port}`;
  t.after(() => merchantSrv.close());

  const commerce = sdk.createCommerceClientV2({ allowLoopbackHttp: true });
  const terms = await commerce.probeChallenge(
    { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY, principal: PRINCIPAL_ID },
    `${serverOrigin}/paid/report`,
    INTENT_KEY,
    { amount: '2000000', payTo: MERCHANT_ADDR },
  );
  assert.equal(terms.quoteId, QUOTE_ID);

  const delivered = await commerce.fetchPaidResource({
    resourceUrl: `${serverOrigin}/paid/report`,
    quoteId: QUOTE_ID,
    paymentSignature: 'valid-b64-sig',
    expectedResourceHash: resourceHash,
    expectedTxId: TX_HEX,
    expectedNetwork: 'cardano:preprod',
  });
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.resource.trust, 'untrusted-merchant-data');
  assert.equal(delivered.resource.sha256, resourceHash);
  assert.equal(delivered.resource.encoding, 'utf8');

  // Tampered bytes fail SHA-256 verification.
  await assert.rejects(
    () =>
      commerce.fetchPaidResource({
        resourceUrl: `${serverOrigin}/paid/report`,
        quoteId: QUOTE_ID,
        paymentSignature: 'tampered',
        expectedResourceHash: resourceHash,
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'INVALID',
  );

  // Redirects are refused.
  await assert.rejects(
    () =>
      commerce.probeChallenge(
        { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY, principal: PRINCIPAL_ID },
        `${serverOrigin}/redirect`,
        INTENT_KEY,
      ),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'POLICY',
  );

  // Agent credentials cannot authorize owner receipt lookup.
  await assert.rejects(
    () =>
      commerce.requestOwnerReceiptChallenge({
        origin: serverOrigin,
        scope: { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY, principal: PRINCIPAL_ID },
        ownerKeyHash: OWNER_KEY,
        headers: { authorization: 'Bearer wp2.agent.secret' },
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'AUTH',
  );

  const ownerRec = await commerce.fetchOwnerReceipt({
    origin: serverOrigin,
    network: GENESIS,
    quoteId: QUOTE_ID,
    proof: {
      scheme: 'ed25519',
      nonce: 'aa'.repeat(32),
      publicKeyHex: 'bb'.repeat(32),
      signatureHex: 'cc'.repeat(64),
    },
  });
  assert.equal(ownerRec.confirmed, true);
  assert.equal(ownerRec.resource.trust, 'untrusted-merchant-data');
});

test('C-BIZ-09 / C-P0-08 / C-WP-15: CLI strict arg validation, human/JSON formatting, and secret redaction', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m13-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const secretToken = 'wp2.11111111-1111-4111-8111-111111111111.secretTokenPayloadValue012345';
  const tokenFile = join(dir, 'agent.token');
  writeFileSync(tokenFile, `${secretToken}\n`, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    chmodSync(tokenFile, 0o600);
  }

  // Forbidden secret flags rejected (including inline --flag=val syntax and duplicates).
  for (const badArgv of [
    ['balance', '--token', 'abc', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    ['balance', '--token=abc', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    ['balance', '--skey', 'abc', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    ['balance', '--mnemonic', 'words', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    ['balance', '--network', GENESIS, '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    ['balance', '--unknown', 'x', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    ['select', '--network', GENESIS, '--org', ORG_ID, '--limit', '999'],
  ]) {
    assert.throws(() => sdk.parseCliArgs(badArgv), (e) => e instanceof sdk.WarpPactV2Error && e.code === 'INVALID');
  }

  // Base shorthand + human/json formatting + secret redaction (while preserving UTxO ref seed).
  const parsedShort = sdk.parseCliArgs([`${GENESIS}/${ORG_ID}/${ACCOUNT_KEY}`, 'balance', '--format', 'human']);
  assert.equal(parsedShort.kind, 'verb');
  assert.equal(parsedShort.format, 'human');

  const formattedManifest = sdk.formatCliOutput(
    {
      manifest: makeAccountManifest(),
      bearer: `Bearer ${secretToken}`,
      token: secretToken,
      skey: 'skey_ed25519_should_be_scrubbed',
    },
    'json',
    [secretToken],
  );
  assert.equal(formattedManifest.includes(secretToken), false);
  assert.equal(formattedManifest.includes('skey_ed25519'), false);
  assert.equal(formattedManifest.includes(`${TX_HEX}#1`), true);

  // formatCliError never echoes secrets.
  const errOut = sdk.formatCliError(new Error(`leak ${secretToken}`), 'human');
  assert.equal(errOut.includes(secretToken), false);
  assert.match(errOut, /^ERROR UNKNOWN:/);

  // executeCliProcess end-to-end with token file.
  const stdoutLines = [];
  const stderrLines = [];
  const sampleBalance = {
    data: { state: makeSampleState(), available: [{ asset: ADA, q: '95000000' }], reserved: [{ asset: ADA, q: '5000000' }] },
    point: { slot: '42000', block: BLOCK_HEX },
    confidence: 'confirmed',
  };
  const exitOk = await sdk.executeCliProcess(
    ['balance', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY, '--format', 'human'],
    { WP_GATEWAY_PORT: '8083', WP_AGENT_TOKEN_FILE: tokenFile },
    {
      stdout: (s) => stdoutLines.push(s),
      stderr: (s) => stderrLines.push(s),
      clientFactory: () =>
        sdk.createClientV2({
          baseUrl: 'http://127.0.0.1:8083',
          token: secretToken,
          fetchFn: async () => Response.json(sampleBalance),
        }),
    },
  );
  assert.equal(exitOk, 0);
  assert.equal(stderrLines.length, 0);
  assert.equal(stdoutLines.join('\n').includes('confirmed'), true);
  assert.equal(stdoutLines.join('\n').includes(secretToken), false);

  // agent-provision writes issued token to 0600 file and redacts token from formatted output.
  const outTokPath = join(dir, 'issued.token');
  const provRes = await sdk.runCli(
    [
      'agent-provision',
      '--network',
      GENESIS,
      '--org',
      ORG_ID,
      '--account',
      ACCOUNT_KEY,
      '--principal',
      PRINCIPAL_ID,
      '--expiry',
      '1800000000000',
      '--out-token-file',
      outTokPath,
    ],
    {
      client: sdk.createClientV2({
        baseUrl: 'http://127.0.0.1:8083',
        token: secretToken,
        fetchFn: async () =>
          Response.json({
            credentialId: OP_ID,
            token: 'wp2.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.issuedAgentCredentialSecret01234567',
            expiry: '1800000000000',
            status: 'provisioned',
          }),
      }),
    },
  );
  assert.equal(readFileSync(outTokPath, 'utf8').trim(), 'wp2.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.issuedAgentCredentialSecret01234567');
  assert.equal(sdk.formatCliOutput(provRes, 'json').includes('issuedAgentCredentialSecret'), false);
});

test('C-BIZ-09 / C-P0-08 / C-WP-15: MCP tool catalog, merchant fetching, OAuth PKCE <=900s, and refusal of signing/secrets', async () => {
  const base = { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY };
  assert.equal(sdk.FULL_TOOLS_V2.length, 9);
  assert.deepEqual(
    sdk.MERCHANT_TOOLS_V2.map((t) => t.name),
    ['merchant_quote', 'merchant_fetch'],
  );

  // Refusal of unrestricted signing / secret access tools on stdio callToolV2.
  const dummyClient = sdk.createClientV2({
    baseUrl: 'http://127.0.0.1:8083',
    token: 'wp2.11111111-1111-4111-8111-111111111111.agentToken0123456789abcdef',
    fetchFn: async () => Response.json({ code: 'ABSENT', op: null, retryable: false }, { status: 404 }),
  });

  for (const badTool of ['sign', 'raw_sign', 'wallet_sign', 'owner_sign', 'export_key', 'get_secret', 'read_token']) {
    const res = await sdk.callToolV2(dummyClient, base, badTool, { base }, new AbortController().signal);
    assert.equal(res.isError, true);
    assert.equal(res.structuredContent.error.code, 'SCOPE');
  }

  // merchant_quote & merchant_fetch via mocked commerce port.
  const fakeBytes = Buffer.from('hello-merchant-bytes', 'utf8');
  const fakeHash = createHash('sha256').update(fakeBytes).digest('hex');
  const commerceMock = sdk.createCommerceClientV2({
    allowLoopbackHttp: false,
    fetchFn: async (url, init) => {
      const h = init?.headers ?? {};
      if (!h['payment-signature']) {
        const reqs = {
          scheme: 'exact',
          network: 'cardano:preprod',
          amount: '2000000',
          asset: 'lovelace',
          payTo: MERCHANT_ADDR,
          maxTimeoutSeconds: 60,
        };
        return new Response(
          JSON.stringify({
            quote: {
              quoteId: QUOTE_ID,
              resource: String(url),
              requirements: reqs,
              expiresAtMs: '1800000000000',
            },
          }),
          {
            status: 402,
            headers: {
              'content-type': 'application/json',
              'payment-required': Buffer.from(
                JSON.stringify({
                  x402Version: 2,
                  resource: { url: String(url), mimeType: 'text/plain' },
                  accepts: [reqs],
                  extensions: {},
                }),
                'utf8',
              ).toString('base64'),
            },
          },
        );
      }
      return new Response(fakeBytes, {
        status: 200,
        headers: {
          'content-type': 'text/plain',
          'x-warppact-resource-hash': fakeHash,
        },
      });
    },
  });

  const qTool = await sdk.callToolV2(
    dummyClient,
    base,
    'merchant_quote',
    {
      base,
      principal: PRINCIPAL_ID,
      resource: 'https://merchant.warppact.example/data',
      intentKey: INTENT_KEY,
    },
    new AbortController().signal,
    { commerce: commerceMock },
  );
  assert.equal(qTool.isError, undefined);
  assert.equal(qTool.structuredContent.trust, 'untrusted-merchant-data');
  assert.equal(qTool.structuredContent.terms.quoteId, QUOTE_ID);

  const fTool = await sdk.callToolV2(
    dummyClient,
    base,
    'merchant_fetch',
    {
      base,
      resource: 'https://merchant.warppact.example/data',
      quoteId: QUOTE_ID,
      paymentSignature: 'signed-payload',
      expectedResourceHash: fakeHash,
    },
    new AbortController().signal,
    { commerce: commerceMock },
  );
  assert.equal(fTool.isError, undefined);
  assert.equal(fTool.structuredContent.trust, 'untrusted-merchant-data');
  assert.equal(fTool.structuredContent.resourceHash, fakeHash);

  // OAuth 2.0 PKCE authorize + token exchange + <=900s TTL + Origin/Scope/Wildcard refusal.
  const pkce = await sdk.createPkcePair();
  const authReq = sdk.validateOAuthAuthorizeRequest(
    {
      response_type: 'code',
      client_id: 'agent-mcp-client',
      redirect_uri: 'https://client.warppact.example/callback',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      resource: 'https://mcp.warppact.example/v2/mcp',
      scope: 'wallet.balance wallet.preview',
    },
    'https://mcp.warppact.example',
  );
  assert.deepEqual(authReq.scopes, ['wallet.balance', 'wallet.preview']);

  assert.throws(
    () =>
      sdk.validateOAuthAuthorizeRequest(
        {
          response_type: 'code',
          client_id: 'agent-mcp-client',
          redirect_uri: 'https://client.warppact.example/callback',
          code_challenge: pkce.challenge,
          code_challenge_method: 'plain',
          resource: 'https://mcp.warppact.example/v2/mcp',
          scope: 'wallet.balance',
        },
        'https://mcp.warppact.example',
      ),
    (e) => e instanceof sdk.WarpPactV2Error && e.code === 'INVALID',
  );

  assert.throws(
    () => sdk.validateRequestedScopes(['wallet.balance', 'wallet.*']),
    (e) => e instanceof sdk.WarpPactV2Error && e.code === 'SCOPE',
  );

  const storedGrant = {
    clientId: authReq.clientId,
    redirectUri: authReq.redirectUri,
    codeChallenge: authReq.codeChallenge,
    resource: authReq.resource,
    scopes: authReq.scopes,
    expiresAtEpochSeconds: 2000,
  };
  const exchanged = await sdk.validateOAuthTokenExchange(
    {
      grant_type: 'authorization_code',
      client_id: authReq.clientId,
      redirect_uri: authReq.redirectUri,
      code: 'code-1',
      code_verifier: pkce.verifier,
      resource: authReq.resource,
      requestedTtlSeconds: 900,
    },
    storedGrant,
    'https://mcp.warppact.example',
    1500,
  );
  assert.equal(exchanged.ttlSeconds, 900);

  await assert.rejects(
    () =>
      sdk.validateOAuthTokenExchange(
        {
          grant_type: 'authorization_code',
          client_id: authReq.clientId,
          redirect_uri: authReq.redirectUri,
          code: 'code-1',
          code_verifier: pkce.verifier,
          resource: authReq.resource,
          requestedTtlSeconds: 901,
        },
        storedGrant,
        'https://mcp.warppact.example',
        1500,
      ),
    (e) => e instanceof sdk.WarpPactV2Error && e.code === 'POLICY',
  );

  const remote = sdk.createRemoteMcpHandler({
    origin: 'https://mcp.warppact.example',
    verifyToken: async (t) => {
      if (t === 'ttl-too-long') {
        return {
          sub: 'agent-1',
          aud: 'https://mcp.warppact.example/v2/mcp',
          iat: 1000,
          exp: 1901,
          scopes: ['wallet.balance'],
          boundBase: base,
        };
      }
      if (t === 'valid-900') {
        return {
          sub: 'agent-1',
          aud: 'https://mcp.warppact.example/v2/mcp',
          iat: 1000,
          exp: 1900,
          scopes: ['wallet.balance', 'wallet.preview'],
          boundBase: base,
        };
      }
      return null;
    },
    client: dummyClient,
  });

  const tooLongRes = await remote({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer ttl-too-long' },
    nowEpochSeconds: 1100,
    body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(tooLongRes.status, 401);

  const evilOriginRes = await remote({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer valid-900', origin: 'https://evil.attacker.example' },
    nowEpochSeconds: 1100,
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  });
  assert.equal(evilOriginRes.status, 403);

  const listRes = await remote({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer valid-900', origin: 'https://mcp.warppact.example' },
    nowEpochSeconds: 1100,
    body: { jsonrpc: '2.0', id: 3, method: 'tools/list' },
  });
  assert.equal(listRes.status, 200);
  assert.deepEqual(
    listRes.body.result.tools.map((t) => t.name),
    ['wallet_balance', 'wallet_preview', 'merchant_quote'],
  );

  const signRefused = await remote({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer valid-900' },
    nowEpochSeconds: 1100,
    body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'sign', arguments: { base } } },
  });
  assert.equal(signRefused.status, 403);
});

test('C-WP-08 / C-INV-16 / C-GAP-15: direct read-only node & dual-observer recovery flow without gateway, plus explorer links', async () => {
  const deploymentManifest = makeDeploymentManifest();
  const accountManifest = makeAccountManifest();
  const sampleState = makeSampleState();

  const makeNode = (role, overrides = {}) => ({
    name: `node-${role}`,
    role,
    network: 'preprod',
    genesisHash: GENESIS,
    verifyIdentity: async () => ({
      provider: `node-${role}`,
      kind: 'ogmios-kupo',
      network: 'preprod',
      genesisHash: GENESIS,
    }),
    getTip: async () => ({
      provider: `node-${role}`,
      network: 'preprod',
      genesisHash: GENESIS,
      point: { slot: '42010', block: BLOCK_HEX },
      height: '5215720',
      blockTimeMs: '1700000000000',
    }),
    getUtxosAtAddress: async () => [
      {
        ref: `${TX_HEX}#0`,
        txHash: TX_HEX,
        outputIndex: 0,
        address: VAULT_ADDR,
        lovelace: '105005000',
        assets: { [`${ACCOUNT_KEY}575032`]: '1' },
        inlineDatumHex: 'a1',
        datumHash: null,
        block: BLOCK_HEX,
        slot: '42000',
      },
    ],
    observeTx: async (txId) => ({
      kind: 'included',
      txId,
      point: { slot: '42015', block: BLOCK_HEX },
      depth: '3',
      validContract: true,
    }),
    ...(role === 'primary'
      ? {
          submitTx: async (signedCborHex, expectedTxId) => ({
            outcome: 'ACKNOWLEDGED',
            txId: expectedTxId ?? TX_HEX_2,
          }),
        }
      : {}),
    ...overrides,
  });

  // Positive: direct recovery session prepares plan + submits signed tx without gateway.
  const session = sdk.createDirectRecoverySession({
    primary: makeNode('primary'),
    observer: makeNode('observer'),
    network: 'preprod',
    deploymentManifest,
    accountManifest,
    decodeInlineDatum: () => sampleState,
    clock: () => 1_700_000_010_000n,
  });

  const prepared = await session.prepareRecoveryPlan({
    signerKeyHash: OWNER_KEY,
    ownerDestinationAddress: OWNER_ADDR,
    mode: 'close',
  });
  assert.equal(prepared.plan.requiresGateway, false);
  assert.equal(prepared.plan.observerMode, 'read-only');
  assert.equal(prepared.plan.burnMarker, true);
  assert.equal(prepared.read.confidence, 'confirmed');

  const submitted = await session.submitSignedRecoveryTx({
    signedTxCborHex: '84a40081825820',
    expectedTxId: TX_HEX_2,
  });
  assert.equal(submitted.submittedVia, 'direct-node-no-gateway');
  assert.equal(submitted.outcome, 'ACKNOWLEDGED');

  const obs = await session.observeRecoveryTx(TX_HEX_2, `${TX_HEX}#0`);
  assert.equal(obs.confirmed, true);

  // Negative INV-16: observer with submitTx/signing capability refused.
  assert.throws(
    () =>
      sdk.createDirectRecoverySession({
        primary: makeNode('primary'),
        observer: makeNode('observer', { submitTx: async () => ({ outcome: 'ACKNOWLEDGED' }) }),
        network: 'preprod',
        deploymentManifest,
        accountManifest,
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'SCOPE',
  );

  // Negative INV-16: slot skew disagreement between primary and observer fails closed with STALE.
  const skewedSession = sdk.createDirectRecoverySession({
    primary: makeNode('primary'),
    observer: makeNode('observer', {
      getTip: async () => ({
        provider: 'node-observer',
        network: 'preprod',
        genesisHash: GENESIS,
        point: { slot: '42020', block: BLOCK_HEX },
        height: '5215730',
        blockTimeMs: '1700000000000',
      }),
    }),
    network: 'preprod',
    deploymentManifest,
    accountManifest,
    decodeInlineDatum: () => sampleState,
    clock: () => 1_700_000_010_000n,
  });
  await assert.rejects(
    () =>
      skewedSession.prepareRecoveryPlan({
        signerKeyHash: OWNER_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'close',
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'STALE',
  );

  // Pending recovery freeze: withdraw/close blocked with POLICY; recovery_cancel allowed for owner.
  assert.throws(
    () =>
      sdk.buildOfflineRecoveryPlan({
        deploymentManifest,
        accountManifest,
        read: makeRead('confirmed', {
          pending: { newOwners: { threshold: '1', keys: [RECOVERY_KEY] }, startMs: '10000' },
        }),
        signerKeyHash: OWNER_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'close',
        nowMs: '50000',
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'POLICY',
  );
  const cancelPlan = sdk.buildOfflineRecoveryPlan({
    deploymentManifest,
    accountManifest,
    read: makeRead('confirmed', {
      pending: { newOwners: { threshold: '1', keys: [RECOVERY_KEY] }, startMs: '10000' },
    }),
    signerKeyHash: OWNER_KEY,
    ownerDestinationAddress: OWNER_ADDR,
    mode: 'recovery_cancel',
    nowMs: '50000',
  });
  assert.equal(cancelPlan.envelope.action.name, 'Cancel');

  // Secret fields passed into recovery plan input are rejected.
  assert.throws(
    () =>
      sdk.buildOfflineRecoveryPlan({
        deploymentManifest,
        accountManifest,
        read: makeRead('confirmed'),
        signerKeyHash: OWNER_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'close',
        nowMs: '50000',
        privateKey: 'skey_forbidden',
      }),
    (err) => err instanceof sdk.WarpPactV2Error && err.code === 'INVALID',
  );

  // Explorer provenance helpers (C-GAP-15).
  assert.equal(sdk.explorerTxUrl('preprod', TX_HEX), `https://preprod.cardanoscan.io/transaction/${TX_HEX}`);
  assert.equal(sdk.explorerAddressUrl('preprod', VAULT_ADDR), `https://preprod.cardanoscan.io/address/${VAULT_ADDR}`);
  assert.equal(sdk.explorerPolicyUrl('preprod', ACCOUNT_KEY), `https://preprod.cardanoscan.io/tokenPolicy/${ACCOUNT_KEY}`);
  assert.equal(sdk.explorerTxUrl('devnet', TX_HEX), `#devnet/tx/${TX_HEX}`);

  // HTTP read-only node adapter parses Blockfrost-style responses cleanly without MeshJS.
  const nodeAdapter = sdk.createHttpReadOnlyNodeAdapter({
    name: 'koios-or-bf-http',
    network: 'preprod',
    genesisHash: GENESIS,
    baseUrl: 'https://preprod.example',
    fetchFn: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/genesis') return Response.json({ genesisHash: GENESIS });
      if (path === '/blocks/latest') return Response.json({ hash: BLOCK_HEX, slot: 42050, height: 5215750, time: 1700000000 });
      if (path.startsWith('/addresses/')) {
        return Response.json([
          {
            tx_hash: TX_HEX,
            output_index: 0,
            amount: [{ unit: 'lovelace', quantity: '105005000' }],
            inline_datum: 'a1',
            block: BLOCK_HEX,
            slot: 42000,
          },
        ]);
      }
      if (path.startsWith('/txs/')) {
        return Response.json({ slot: 42015, block: BLOCK_HEX, confirmations: 4, valid_contract: true });
      }
      return Response.json({}, { status: 404 });
    },
  });
  assert.equal((await nodeAdapter.verifyIdentity()).genesisHash, GENESIS);
  assert.equal((await nodeAdapter.getTip()).point.slot, '42050');
  assert.equal((await nodeAdapter.getUtxosAtAddress(VAULT_ADDR))[0].ref, `${TX_HEX}#0`);
  assert.equal((await nodeAdapter.observeTx(TX_HEX)).depth, '4');

  // Offline CLI payroll-claimable works without gateway client.
  const offlineClaimable = await sdk.runCli(
    ['payroll-claimable', '--input', 'lock.json', '--at-ms', '5'],
    {
      readInputJson: () =>
        c.lock({
          id: '12'.repeat(32),
          lockerOwners: { threshold: '1', keys: [OWNER_KEY] },
          beneficiaryKey: DELEGATE_KEY,
          asset: ADA,
          total: '100',
          claimed: '0',
          start: '0',
          cliff: '5',
          end: '10',
          steps: [],
          reserve: '2000000',
        }),
    },
  );
  assert.equal(offlineClaimable.claimable, '50');
});
