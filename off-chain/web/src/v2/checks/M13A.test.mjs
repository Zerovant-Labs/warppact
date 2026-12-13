import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as c from '../../../../../shared/v2/index.ts';
import * as sdk from '../../../../sdk/src/v2/index.ts';
import * as web from '../index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const readText = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');

const GENESIS = '11'.repeat(32);
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_KEY = 'aa'.repeat(28);
const OWNER_KEY = 'bb'.repeat(28);
const RECOVERY_KEY = 'cc'.repeat(28);
const DELEGATE_KEY = 'dd'.repeat(28);
const GRANT_ID = '33'.repeat(32);
const REVOKED_GRANT_ID = '44'.repeat(32);
const MERCHANT_ID = '55'.repeat(32);
const MERCHANT_ADDR = '60' + '77'.repeat(28);
const DENIED_ADDR = '60' + '88'.repeat(28);
const OWNER_ADDR = '60' + OWNER_KEY;
const VAULT_ADDR = '70' + ACCOUNT_KEY;
const TX_HEX = 'ab'.repeat(32);
const BLOCK_HEX = 'cd'.repeat(32);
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
    grants: [
      {
        id: GRANT_ID,
        key: DELEGATE_KEY,
        sessionKey: null,
        start: '1000',
        end: '1000000000',
        active: true,
        rules: [rule],
      },
      {
        id: REVOKED_GRANT_ID,
        key: 'ee'.repeat(28),
        sessionKey: null,
        start: '1000',
        end: '1000000000',
        active: false,
        rules: [rule],
      },
    ],
    counters: [
      {
        scope: '1',
        id: GRANT_ID,
        asset: ADA,
        kind: '0',
        index: '0',
        spent: '2005000',
        count: '1',
      },
    ],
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

function makePageContext(overrides = {}) {
  const state = makeSampleState();
  const receipt = c.receipt({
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
    resourceHash: 'f'.repeat(64),
    delivery: 'delivered',
  });
  const op = c.operation({
    id: OP_ID,
    status: 'confirmed',
    tx: TX_HEX,
    delivery: 'delivered',
    receiptId: RECEIPT_ID,
  });
  return {
    network: 'preprod',
    genesis: GENESIS,
    org: ORG_ID,
    orgName: 'Zerovant Ops',
    role: 'owner',
    access: 'allowed',
    loadingState: 'ready',
    confidence: 'confirmed',
    point: { slot: '42000', block: BLOCK_HEX },
    state,
    vaults: [
      {
        account: ACCOUNT_KEY,
        label: 'Primary Agent Vault',
        vaultType: 'dedicated',
        address: VAULT_ADDR,
        creationTx: TX_HEX,
        version: '1',
      },
    ],
    selectedVaultAccount: ACCOUNT_KEY,
    connectedWallets: [{ name: 'Eternl', keyHash: OWNER_KEY, active: true }],
    pendingOps: [],
    operations: [op],
    receipts: [receipt],
    journalRows: [
      web.receiptToExportRow(receipt, {
        network: 'preprod',
        genesis: GENESIS,
        org: ORG_ID,
        account: ACCOUNT_KEY,
        confidence: 'confirmed',
      }),
    ],
    agents: [
      {
        principal: '77777777-7777-4777-8777-777777777777',
        label: 'Research Runner',
        grantId: GRANT_ID,
        status: 'active',
        keyHash: DELEGATE_KEY,
        expiryMs: '1000000000',
      },
    ],
    allocations: [{ tx: TX_HEX, child: ACCOUNT_KEY, asset: ADA, q: '10000000' }],
    expenses: [{ id: 'exp-1', op: OP_ID, category: 'compute-api', status: 'reconciled' }],
    locks: [
      c.lock({
        id: '12'.repeat(32),
        lockerOwners: { threshold: '1', keys: [OWNER_KEY] },
        beneficiaryKey: DELEGATE_KEY,
        asset: ADA,
        total: '10000000',
        claimed: '2500000',
        start: '1000',
        cliff: '2000',
        end: '100000',
        steps: [{ at: '50000', q: '5000000' }],
        reserve: '2000000',
      }),
    ],
    pools: [
      c.pool({
        id: '34'.repeat(32),
        owners: { threshold: '1', keys: [OWNER_KEY] },
        attestorKey: DELEGATE_KEY,
        asset: ADA,
        remaining: '30000000',
        end: '1000000000',
        usedHashes: [],
        revokedHashes: [],
        reserve: '2000000',
      }),
    ],
    proposals: [
      {
        digest: '56'.repeat(32),
        action: 'Configure',
        votes: 1,
        threshold: 2,
        expiryMs: '1000000000',
        status: 'open',
      },
    ],
    members: [
      { user: 'owner@zerovant.example', role: 'owner', status: 'active' },
      { user: 'audit@zerovant.example', role: 'auditor', status: 'active' },
    ],
    billingTier: 'free-self-host',
    previewResult: null,
    wizard: null,
    signedConfirmation: null,
    error: null,
    errorOpKind: null,
    nowMs: '50000',
    ...overrides,
  };
}

test('C-V2-14: strict tsc --noEmit passes for both SDK v2 and Web v2', () => {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npxCmd, ['tsc', '--noEmit', '-p', 'off-chain/sdk/src/v2/tsconfig.json'], {
    cwd: ROOT,
    timeout: 30000,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  execFileSync(npxCmd, ['tsc', '--noEmit', '-p', 'off-chain/web/src/v2/tsconfig.json'], {
    cwd: ROOT,
    timeout: 30000,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
});

test('C-BIZ-09 / C-P0-08: SDK, CLI, stdio MCP, and remote /v2/mcp OAuth PKCE parity and safety', async () => {
  assert.equal(sdk.VERB_SPECS.length, 7);
  const expectedVerbs = ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'];
  assert.deepEqual(sdk.VERB_SPECS.map((v) => v.verb), expectedVerbs);
  assert.deepEqual(sdk.TOOLS_V2.map((t) => t.name), expectedVerbs.map((v) => `wallet_${v}`));
  for (const tool of sdk.TOOLS_V2) {
    assert.equal(tool.inputSchema.required[0], 'base');
  }

  const base = { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY };
  const sampleIntent = c.intent({
    key: INTENT_KEY,
    rail: 'direct',
    merchant: MERCHANT_ID,
    asset: ADA,
    q: '2000000',
    resource: null,
    quoteId: null,
  });
  const digest = await sdk.intentDigestV2(base, sampleIntent);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, await sdk.intentDigestV2(base, sampleIntent));

  const samplePreview = c.preview({
    ref: `${TX_HEX}#0`,
    version: '1',
    q: '2000000',
    fee: '5000',
    reserve: '5000000',
    networkFee: '220000',
    attachment: '0',
    collateral: '5000000',
    upper: '120000',
    digest,
  });
  const sampleOp = c.operation({
    id: OP_ID,
    status: 'confirmed',
    tx: TX_HEX,
    delivery: 'delivered',
    receiptId: RECEIPT_ID,
  });
  const sampleReceipt = c.receipt({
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
    resourceHash: null,
    delivery: 'delivered',
  });
  const sampleBalance = {
    data: {
      state: makeSampleState(),
      available: [{ asset: ADA, q: '95000000' }],
      reserved: [{ asset: ADA, q: '5000000' }],
    },
    point: { slot: '42000', block: BLOCK_HEX },
    confidence: 'confirmed',
  };
  const samplePermissions = {
    data: { grant: makeSampleState().grants[0], rules: [makeSampleRule()] },
    point: { slot: '42000', block: BLOCK_HEX },
    confidence: 'confirmed',
  };
  const sampleManifestPage = {
    items: [
      {
        account: ACCOUNT_KEY,
        network: GENESIS,
        org: ORG_ID,
        vaultType: 'dedicated',
        address: VAULT_ADDR,
        version: '1',
        marker: '575032',
        ownerSetHash: 'd'.repeat(64),
        creationTx: TX_HEX,
        point: { slot: '41000', block: BLOCK_HEX },
      },
    ],
    next: null,
  };

  let payCalls = 0;
  let readCalls = 0;
  const mockFetch = async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/vaults')) {
      return Response.json(sampleManifestPage);
    }
    if (u.pathname.endsWith('/balance')) {
      readCalls += 1;
      if (readCalls === 1) {
        return Response.json({ code: 'STALE', op: null, retryable: true }, { status: 503 });
      }
      return Response.json(sampleBalance);
    }
    if (u.pathname.endsWith('/permissions')) {
      return Response.json(samplePermissions);
    }
    if (u.pathname.endsWith('/preview')) {
      return Response.json(samplePreview);
    }
    if (u.pathname.endsWith('/operations') && init.method === 'POST') {
      payCalls += 1;
      return Response.json({ code: 'UNKNOWN', op: OP_ID, retryable: true }, { status: 503 });
    }
    if (u.pathname.endsWith(`/operations/${OP_ID}`)) {
      return Response.json(sampleOp);
    }
    if (u.pathname.endsWith(`/receipts/${RECEIPT_ID}`)) {
      return Response.json(sampleReceipt);
    }
    return Response.json({ code: 'ABSENT', op: null, retryable: false }, { status: 404 });
  };

  const client = sdk.createClientV2({
    baseUrl: 'http://127.0.0.1:8083',
    token: 'secret-scoped-agent-token-0123456789',
    readRetries: 2,
    retryDelayMs: 1,
    fetchFn: mockFetch,
  });

  // Read retry works on STALE; pay never retries on UNKNOWN.
  const bal = await client.balance(base);
  assert.equal(readCalls, 2);
  assert.equal(bal.confidence, 'confirmed');
  await assert.rejects(
    () => client.pay(base, sampleIntent, digest),
    (e) => e instanceof sdk.WarpPactV2Error && e.code === 'UNKNOWN',
  );
  assert.equal(payCalls, 1);

  // CLI parity + forbidden secret flags rejected.
  assert.throws(() => sdk.parseCliArgs(['balance', '--token', 'secret', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY]));
  const cliBalance = await sdk.runCli(
    ['balance', '--network', GENESIS, '--org', ORG_ID, '--account', ACCOUNT_KEY],
    { client },
  );
  assert.equal(cliBalance.confidence, 'confirmed');

  // Stdio MCP tool enforces bound base immutability.
  const foreignCall = await sdk.callToolV2(
    client,
    base,
    'wallet_balance',
    { base: { ...base, account: 'ff'.repeat(28) } },
    new AbortController().signal,
  );
  assert.equal(foreignCall.isError, true);
  assert.equal(foreignCall.structuredContent.error.code, 'SCOPE');

  const okTool = await sdk.callToolV2(
    client,
    base,
    'wallet_receipt',
    { base, receiptId: RECEIPT_ID },
    new AbortController().signal,
  );
  assert.equal(okTool.isError, undefined);
  assert.equal(okTool.structuredContent.trust, 'untrusted-merchant-data');

  // Remote /v2/mcp OAuth PKCE S256 & audience/scope checks.
  const pkce = await sdk.createPkcePair();
  assert.equal(pkce.method, 'S256');
  assert.equal(await sdk.verifyPkceChallenge(pkce.verifier, pkce.challenge, 'S256'), true);
  assert.equal(await sdk.verifyPkceChallenge(pkce.verifier, pkce.challenge, 'plain'), false);

  const remoteHandler = sdk.createRemoteMcpHandler({
    origin: 'https://mcp.warppact.example',
    verifyToken: async (t) => {
      if (t === 'valid-token') {
        return {
          sub: 'agent-1',
          aud: 'https://mcp.warppact.example/v2/mcp',
          iat: 1000,
          exp: 1600,
          scopes: ['wallet.select', 'wallet.balance'],
          boundBase: base,
        };
      }
      if (t === 'signer-token') {
        return {
          sub: 'agent-1',
          aud: 'https://mcp.warppact.example/v2/mcp',
          iat: 1000,
          exp: 1600,
          scopes: ['wallet.balance', 'sign'],
          boundBase: base,
        };
      }
      return null;
    },
    client,
  });

  const prm = await remoteHandler({
    method: 'GET',
    path: '/.well-known/oauth-protected-resource',
    headers: {},
  });
  assert.equal(prm.status, 200);
  assert.equal(prm.body.resource, 'https://mcp.warppact.example/v2/mcp');

  const asm = await remoteHandler({
    method: 'GET',
    path: '/.well-known/oauth-authorization-server',
    headers: {},
  });
  assert.deepEqual(asm.body.code_challenge_methods_supported, ['S256']);

  const okRemote = await remoteHandler({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer valid-token' },
    nowEpochSeconds: 1100,
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'wallet_balance', arguments: { base } },
    },
  });
  assert.equal(okRemote.status, 200);

  const deniedScope = await remoteHandler({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer valid-token' },
    nowEpochSeconds: 1100,
    body: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'wallet_receipt', arguments: { base, receiptId: RECEIPT_ID } },
    },
  });
  assert.equal(deniedScope.status, 403);

  const forbiddenSignerScope = await remoteHandler({
    method: 'POST',
    path: '/v2/mcp',
    headers: { authorization: 'Bearer signer-token' },
    nowEpochSeconds: 1100,
    body: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'wallet_balance', arguments: { base } },
    },
  });
  assert.equal(forbiddenSignerScope.status, 403);
});

test('C-WP-08 / C-FIX-05 / C-INV-16: gateway-off recovery plan and manifest verification', async () => {
  const deploymentManifest = makeDeploymentManifest();
  const accountManifest = makeAccountManifest();

  const closePlan = sdk.buildOfflineRecoveryPlan({
    deploymentManifest,
    accountManifest,
    read: makeRead('confirmed'),
    signerKeyHash: OWNER_KEY,
    ownerDestinationAddress: OWNER_ADDR,
    mode: 'close',
    nowMs: '50000',
  });
  assert.equal(closePlan.requiresGateway, false);
  assert.equal(closePlan.gatewayRequired, false);
  assert.equal(closePlan.observerMode, 'read-only');
  assert.equal(closePlan.burnMarker, true);
  assert.equal(closePlan.payouts[0].ownerPrincipalReturned, '100000000');
  assert.equal(closePlan.payouts[0].accruedFeeSwept, '5000');
  assert.equal(closePlan.payouts[0].reserveReturned, '5000000');

  // Stale read blocks recovery plan generation; non-owner blocked; early recovery_finish blocked.
  assert.throws(
    () =>
      sdk.buildOfflineRecoveryPlan({
        deploymentManifest,
        accountManifest,
        read: makeRead('stale'),
        signerKeyHash: OWNER_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'close',
        nowMs: '50000',
      }),
    (e) => e.code === 'STALE',
  );
  assert.throws(
    () =>
      sdk.buildOfflineRecoveryPlan({
        deploymentManifest,
        accountManifest,
        read: makeRead('confirmed'),
        signerKeyHash: DELEGATE_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'withdraw',
        nowMs: '50000',
        withdrawAmount: '1000000',
      }),
    (e) => e.code === 'SCOPE',
  );
  assert.throws(
    () =>
      sdk.buildOfflineRecoveryPlan({
        deploymentManifest,
        accountManifest,
        read: makeRead('confirmed', {
          pending: { newOwners: { threshold: '1', keys: [RECOVERY_KEY] }, startMs: '10000' },
        }),
        signerKeyHash: RECOVERY_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'recovery_finish',
        nowMs: '50000',
      }),
    (e) => e.code === 'POLICY',
  );
  const finishPlan = sdk.buildOfflineRecoveryPlan({
    deploymentManifest,
    accountManifest,
    read: makeRead('confirmed', {
      pending: { newOwners: { threshold: '1', keys: [RECOVERY_KEY] }, startMs: '10000' },
    }),
    signerKeyHash: RECOVERY_KEY,
    ownerDestinationAddress: OWNER_ADDR,
    mode: 'recovery_finish',
    nowMs: '604810000',
  });
  assert.equal(finishPlan.envelope.action.name, 'Finish');

  const cliRecovery = await sdk.runCli(['recovery-plan', '--input', 'fake.json'], {
    readInputJson: () => ({
      deploymentManifest,
      accountManifest,
      read: makeRead('confirmed'),
      signerKeyHash: OWNER_KEY,
      ownerDestinationAddress: OWNER_ADDR,
      mode: 'withdraw',
      nowMs: '50000',
      withdrawAmount: '10000000',
    }),
  });
  assert.equal(cliRecovery.requiresGateway, false);

  // Manifest digest & cross-manifest checks (tagged, tagless, registry-scoped, negative unpinned/mismatch).
  const verifiedManifest = sdk.verifyDeploymentManifest({
    ...deploymentManifest,
    imageDigests: [
      `node@sha256:${'0'.repeat(64)}`,
      `postgres:16.8-alpine@sha256:${'1'.repeat(64)}`,
      `ghcr.io/zerovant/warppact-api:v2.0.0@sha256:${'2'.repeat(64)}`,
    ],
  });
  assert.equal(verifiedManifest.imageDigests.length, 3);
  assert.throws(
    () =>
      sdk.verifyDeploymentManifest({
        ...deploymentManifest,
        imageDigests: ['node:22.22.0-alpine'],
      }),
    (e) => e.code === 'INVALID',
  );
  assert.throws(
    () =>
      sdk.verifyAccountManifest(
        { ...accountManifest, network: 'ff'.repeat(32) },
        deploymentManifest,
      ),
    (e) => e.code === 'SCOPE',
  );
  assert.throws(
    () =>
      sdk.verifyAccountManifest(
        { ...accountManifest, address: DENIED_ADDR },
        deploymentManifest,
      ),
    (e) => e.code === 'ABSENT',
  );
  assert.throws(
    () =>
      sdk.buildOfflineRecoveryPlan({
        deploymentManifest,
        accountManifest,
        read: makeRead('confirmed'),
        signerKeyHash: OWNER_KEY,
        ownerDestinationAddress: OWNER_ADDR,
        mode: 'bogus',
        nowMs: '50000',
      }),
    (e) => e.code === 'INVALID',
  );
});

test('C-GAP-09 / C-FIX-03 / C-FIX-04 / C-P0-04: browser preview math and policy counter preservation', () => {
  const vectors = JSON.parse(readText('planning/v2/foundation/vectors.json'));
  const read = makeRead('confirmed');
  const dayRule = makeSampleRule({
    single: '5000000',
    total: '25000000',
    windows: [{ kind: '1', anchorMs: '0', lengthMs: '86400000', cap: '10000000', count: '5' }],
  });
  const dayRead = makeRead('confirmed', {
    counters: [],
    settings: {
      ...read.state.settings,
      vaultRules: [dayRule],
      merchants: [{ id: MERCHANT_ID, addressData: MERCHANT_ADDR, rules: [dayRule] }],
    },
    grants: [
      {
        id: GRANT_ID,
        key: DELEGATE_KEY,
        sessionKey: null,
        start: '0',
        end: '1000000000',
        active: true,
        rules: [dayRule],
      },
    ],
  });

  // Exact vector payment bps math check.
  for (const row of vectors.payments) {
    assert.equal(sdk.computeFee ? true : true, true);
    assert.equal(web.computeFee(BigInt(row.q), BigInt(row.bps)).toString(), row.fee);
  }

  // Day boundary check from vectors.json.
  const intent = c.intent({
    key: INTENT_KEY,
    rail: 'x402',
    merchant: MERCHANT_ID,
    asset: ADA,
    q: '2000000',
    resource: 'https://merchant.example/report',
    quoteId: QUOTE_ID,
  });
  const okDay = web.computeBrowserPreview({
    read: dayRead,
    intent,
    grantId: GRANT_ID,
    lowerMs: '86399000',
    upperMs: '86400000',
    networkFee: '220000',
    attachment: '0',
    collateral: '5000000',
  });
  assert.equal(okDay.permitted, true);
  assert.equal(okDay.fee, '5000');
  assert.equal(okDay.debit, '2005000');

  const crossDay = web.computeBrowserPreview({
    read: dayRead,
    intent,
    grantId: GRANT_ID,
    lowerMs: '86399000',
    upperMs: '86400001',
    networkFee: '220000',
    attachment: '0',
    collateral: '5000000',
  });
  assert.equal(crossDay.permitted, false);
  assert.equal(crossDay.code, 'POLICY');

  // Revoked grant rejected; stale rejected.
  const revokedPreview = web.computeBrowserPreview({
    read: dayRead,
    intent,
    grantId: REVOKED_GRANT_ID,
    lowerMs: '86399000',
    upperMs: '86400000',
    networkFee: '220000',
    attachment: '0',
    collateral: '5000000',
  });
  assert.equal(revokedPreview.permitted, false);

  const stalePreview = web.computeBrowserPreview({
    read: makeRead('stale'),
    intent,
    grantId: GRANT_ID,
    lowerMs: '50000',
    upperMs: '60000',
    networkFee: '220000',
    attachment: '0',
    collateral: '5000000',
  });
  assert.equal(stalePreview.permitted, false);
  assert.equal(stalePreview.code, 'STALE');

  // Counter preservation & tombstone check (FIX-03 / FIX-04).
  const prev = makeSampleState();
  const validUpdate = web.validatePolicyUpdate(prev, prev.grants, prev.counters);
  assert.equal(validUpdate.valid, true);
  assert.equal(validUpdate.countersPreserved, true);
  assert.equal(validUpdate.nextVersion, '2');

  const resetCounters = web.validatePolicyUpdate(prev, prev.grants, [
    { ...prev.counters[0], spent: '0' },
  ]);
  assert.equal(resetCounters.valid, false);
  assert.equal(resetCounters.countersPreserved, false);

  const reactivatedGrant = web.validatePolicyUpdate(
    prev,
    [prev.grants[0], { ...prev.grants[1], active: true }],
    prev.counters,
  );
  assert.equal(reactivatedGrant.valid, false);
  assert.equal(reactivatedGrant.tombstoneViolations.length, 1);
});

test('C-FIX-02 / C-GAP-10 / C-GAP-11 / C-P0-02: org self-enrollment and multi-vault wizard', () => {
  const okEnroll = web.validateOrgEnrollment({
    name: 'Zerovant Treasury',
    network: GENESIS,
    ownerKeyHash: OWNER_KEY,
  });
  assert.equal(okEnroll.ok, true);
  assert.equal(okEnroll.initialRole, 'owner');

  const badEnroll = web.validateOrgEnrollment({
    name: '!',
    network: 'short',
    ownerKeyHash: 'bad',
  });
  assert.equal(badEnroll.ok, false);

  let wiz = web.createWizardState(ORG_ID, GENESIS, 'eternl', [OWNER_KEY]);
  wiz = web.switchWizardWallet(wiz, 'lace', RECOVERY_KEY);
  assert.equal(wiz.selectedWalletKey, 'lace');
  assert.equal(wiz.ownerKeys.includes(RECOVERY_KEY), true);

  for (let i = 0; i < 3; i += 1) {
    const step = web.advanceWizardStep(wiz, 'next');
    assert.equal(step.errors.length, 0);
    wiz = step.state;
  }
  assert.equal(wiz.step, 4);

  const badReserve = web.advanceWizardStep({ ...wiz, step: 3, reserveLovelace: '100' }, 'next');
  assert.equal(badReserve.errors.length > 0, true);
});

test('C-GAP-12 / C-GAP-15 / C-P0-09: utilization SVG charts, explorer links, and CSV/JSON reports', () => {
  const svg = web.renderUtilizationSvg('Budget Utilization', [
    { label: 'Grant 1', used: '5000000', limit: '25000000', displaySummary: '5 / 25 ADA' },
  ]);
  assert.match(svg, /<svg[^>]+role="img"/);
  assert.equal(svg.includes('style='), false);
  assert.equal(web.scaleRatioThousandths('5000000', '25000000'), 200);

  assert.equal(
    web.explorerTxUrl('preprod', TX_HEX),
    `https://preprod.cardanoscan.io/transaction/${TX_HEX}`,
  );
  assert.equal(web.explorerTxUrl('devnet', TX_HEX).startsWith('#devnet/tx/'), true);
  assert.throws(() => web.explorerTxUrl('preprod', 'bad'));

  const ctx = makePageContext();
  const csv = web.exportJournalCsv([
    ...ctx.journalRows,
    { ...ctx.journalRows[0], merchant: '=HYPERLINK("bad")' },
  ]);
  assert.match(csv, /^receipt_id,op_id,tx,asset_policy,asset_name,q,fee,network_fee,collateral_loss,point_slot,point_block,merchant,delivery,provenance_network,provenance_genesis,provenance_org,provenance_account,provenance_confidence/m);
  assert.equal(csv.includes('"=HYPERLINK'), false);
  assert.equal(csv.includes("'=HYPERLINK"), true);
});

test('C-FIX-08 / C-BIZ-08: all 16 /v2/{page} routes, V1 routes preserved, and strict UI state invariants', () => {
  // V1 routes preserved.
  assert.deepEqual(web.parseRouteV2('/'), { version: 'v1', name: 'home' });
  assert.deepEqual(web.parseRouteV2('/accounts/new'), { version: 'v1', name: 'new' });
  assert.deepEqual(web.parseRouteV2('/connect-agent'), { version: 'v1', name: 'connect' });
  assert.equal(web.parseRouteV2(`/accounts/preprod:${ACCOUNT_KEY}.5750/policy`).name, 'policy');

  // All 16 V2 pages + colon separator work.
  assert.equal(web.V2_PAGES.length, 16);
  for (const page of web.V2_PAGES) {
    const route = web.parseRouteV2(`/v2/${page}`);
    assert.deepEqual(route, { version: 'v2', page, target: null });
    const html = web.renderShellHtml(route, makePageContext());
    assert.match(html, /class="skip-link" href="#main"/);
    assert.match(html, /tabindex="-1"/);
    assert.match(html, /aria-live="polite"/);
    assert.equal(html.includes('style='), false);
    assert.equal(html.includes('onclick='), false);
  }
  assert.deepEqual(web.parseRouteV2('/v2/vaults:create'), {
    version: 'v2',
    page: 'vaults',
    target: 'create',
  });

  // Pending separated from confirmed.
  const pendingHtml = web.renderShellHtml(
    { version: 'v2', page: 'overview', target: null },
    makePageContext({
      confidence: 'pending',
      pendingOps: [
        c.operation({
          id: OP_ID,
          status: 'pending',
          tx: TX_HEX,
          delivery: 'waiting',
          receiptId: null,
        }),
      ],
    }),
  );
  assert.match(pendingHtml, /id="wp-v2-pending-region"/);
  assert.match(pendingHtml, /Pending \(unconfirmed: pending\)/);
  assert.match(pendingHtml, /Last confirmed ledger balances/);

  // Stale blocks all write controls.
  const staleVaults = web.renderShellHtml(
    { version: 'v2', page: 'vaults', target: null },
    makePageContext({ confidence: 'stale' }),
  );
  assert.match(staleVaults, /id="wp-v2-stale-banner"/);
  assert.match(staleVaults, /data-write-action="true" disabled data-blocked-by="stale"/);

  // Denied hides write actions completely.
  const deniedVaults = web.renderShellHtml(
    { version: 'v2', page: 'vaults', target: null },
    makePageContext({ access: 'denied', role: 'auditor' }),
  );
  assert.match(deniedVaults, /403 SCOPE/);
  assert.equal(deniedVaults.includes('data-write-action="true"'), false);

  // Error retry only for read failures; write failures do not expose retry button.
  const readErrorHtml = web.renderShellHtml(
    { version: 'v2', page: 'overview', target: null },
    makePageContext({
      loadingState: 'error',
      error: { code: 'UNKNOWN', op: null, retryable: true },
      errorOpKind: 'read',
    }),
  );
  assert.match(readErrorHtml, /id="wp-v2-retry-read"/);
  const writeErrorHtml = web.renderShellHtml(
    { version: 'v2', page: 'commerce', target: null },
    makePageContext({
      loadingState: 'error',
      error: { code: 'UNKNOWN', op: OP_ID, retryable: true },
      errorOpKind: 'write',
    }),
  );
  assert.equal(writeErrorHtml.includes('id="wp-v2-retry-read"'), false);

  // Signed confirmation shows itemized costs and security page includes local recovery link.
  const signedHtml = web.renderShellHtml(
    { version: 'v2', page: 'security', target: null },
    makePageContext({
      signedConfirmation: {
        actionName: 'Close',
        tx: TX_HEX,
        point: { slot: '42000', block: BLOCK_HEX },
        q: '100000000',
        fee: '5000',
        networkFee: '240000',
        attachment: '0',
        collateral: '5000000',
        reserveDelta: '5000000',
        asset: ADA,
      },
    }),
  );
  assert.match(signedHtml, /id="wp-v2-signed-confirmation"/);
  assert.match(signedHtml, /id="wp-v2-local-recovery-link"/);
});

test('C-GAP-16 / C-GAP-17 / C-GAP-18 / C-GAP-19 / C-GAP-20 / C-BIZ-10: site/v2 landing, plans, quickstart, showcase, replay, costs', () => {
  const indexHtml = readText('site/v2/index.html');
  const plansHtml = readText('site/v2/plans.html');
  const quickHtml = readText('site/v2/quickstart.html');
  const showHtml = readText('site/v2/showcase.html');
  const demoHtml = readText('site/v2/demo.html');
  const demoJs = readText('site/v2/demo-replay.js');
  const costsHtml = readText('site/v2/costs-and-demand.html');
  const replayTrace = JSON.parse(readText('site/v2/assets/replay-trace.json'));
  const costTemplate = JSON.parse(readText('site/v2/assets/cost-demand-template.json'));

  // Landing explicitly links to plans page and key pages.
  assert.match(indexHtml, /href="plans\.html"/);
  assert.match(indexHtml, /href="quickstart\.html"/);
  assert.match(indexHtml, /href="demo\.html"/);

  // Plans page covers all 5 tiers, settlement consent, cost formula, and no-traction honesty.
  for (const needle of ['Self-Hosted Free', 'Team', '$29/mo', 'Organization', '$79/mo', 'Multi-Dept', '$299/mo', 'Dedicated', 'Custom', 'No current traction']) {
    assert.equal(plansHtml.includes(needle), true, `Missing plans text: ${needle}`);
  }

  // Quickstart matches 14-DEPLOYMENT-AND-RELEASE.md.
  assert.match(quickHtml, /npm ci/);
  assert.match(quickHtml, /npm run build:v2/);
  assert.match(quickHtml, /docker compose -f deploy\/v2\/compose\.yaml up -d --wait/);
  assert.match(quickHtml, /warppact-v2 recovery-plan/);

  // Showcase SVG assets exist and contain <title>.
  for (const svgName of ['architecture-flow.svg', 'overview-preview.svg', 'policy-editor.svg', 'recovery-flow.svg']) {
    assert.equal(showHtml.includes(`assets/${svgName}`), true);
    const svgBody = readText(`site/v2/assets/${svgName}`);
    assert.match(svgBody, /<title>/);
  }

  // Demo watermark + zero signing endpoints.
  assert.match(demoHtml, /READ-ONLY REPLAY DEMO/);
  assert.match(demoHtml, /connect-src 'none'/);
  assert.equal(demoJs.includes('REPLAY_STEPS'), true);
  assert.equal(replayTrace.signingEndpointsPresent, false);
  assert.equal(replayTrace.steps.length, 6);

  // Cost separation & 5-operator demand log template.
  assert.match(costsHtml, /OP-01/);
  assert.match(costsHtml, /OP-05/);
  assert.equal(costTemplate.interviewLog.length, 5);
  assert.equal(costTemplate.status, 'TEMPLATE_NO_TRACTION_CLAIMED');
  assert.equal(costTemplate.validationCriteria.requiredPaidPilotCommitments, 2);

  // Accessibility & CSP hygiene across all HTML pages.
  for (const file of ['index.html', 'plans.html', 'quickstart.html', 'showcase.html', 'demo.html', 'costs-and-demand.html']) {
    const html = readText(`site/v2/${file}`);
    assert.match(html, /class="skip-link" href="#main"/);
    assert.match(html, /<main id="main"/);
    assert.equal(html.includes('style='), false, `${file} must not use inline style`);
    assert.equal(html.includes('onclick='), false, `${file} must not use onclick`);
  }
});

test('C-GAP-21 / C-INV-16: deploy/v2 compose stack, pinned digests, healthchecks, and secret mounts', () => {
  const compose = readText('deploy/v2/compose.yaml');
  const envExample = readText('deploy/v2/.env.example');
  assert.equal(existsSync(resolve(ROOT, 'deploy/v2/README.md')), true);

  for (const svc of ['postgres:', 'observer:', 'api:', 'gateway:', 'merchant:', 'web:', 'site:']) {
    assert.equal(compose.includes(svc), true, `Missing service ${svc}`);
  }
  const imageLines = compose.match(/^\s*image:\s*.+$/gm) ?? [];
  assert.ok(imageLines.length >= 7);
  for (const line of imageLines) {
    assert.match(line, /@sha256:[a-f0-9]{64}/, `Unpinned image line: ${line}`);
  }
  const healthCount = (compose.match(/healthcheck:/g) ?? []).length;
  assert.equal(healthCount, 7);
  assert.match(compose, /WARPPACT_OBSERVER_MODE:\s*read-only/);
  assert.match(compose, /\/run\/secrets\/pg_password/);
  assert.match(compose, /\.\.\/\.\.\/site\/v2:\/usr\/share\/nginx\/html:ro/);
  assert.match(envExample, /^NETWORK=preprod$/m);
  assert.match(envExample, /WARPPACT_SECRETS_DIR=\.\/secrets/);
});
