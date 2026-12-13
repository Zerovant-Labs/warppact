import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as v2 from '@warppact/contracts-v2';
import {
  ACTION_CONSTRUCTORS,
  DEFAULT_RECOVERY_DELAY_MS,
  GovernanceError,
  MARKER_NAME_HEX,
  MAX_UINT,
  buildIndependentOwnerExitPlan,
  buildOwnerRotatePlan,
  buildRecoveryCancelPlan,
  buildRecoveryFinishPlan,
  buildRecoveryStartPlan,
  computeProposalDigest,
  createGovernanceCoordinator,
  createM09TreasuryBridge,
  decodeAction,
  decodeGovernanceEnvelope,
  decodeOwners,
  decodePending,
  decodeRecovery,
  decodeSpendEnvelope,
  decodeState,
  deriveNextStateForAction,
  encodeAction,
  encodeGovernanceEnvelope,
  encodeOwners,
  encodePending,
  encodeProposalDigestInputHex,
  encodeRecovery,
  encodeSpendEnvelope,
  encodeState,
  evaluateRecoveryTimelock,
  generateOwnerKeyPair,
  isWellFormedState,
  ownersHash,
  signProposalDigest,
  stateDatumHash,
  vaultIdFromPolicy,
  verifyProposalWitness,
} from '../index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const govDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(__dirname, '../../..');
const onChainDir = path.join(repoRoot, 'on-chain');
const tscBin = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

const GENESIS = '99'.repeat(32);
const OTHER_GENESIS = '88'.repeat(32);
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL_ID = '22222222-2222-4222-8222-222222222222';
const POLICY_H = 'aa'.repeat(28);
const FOREIGN_SCRIPT = 'bb'.repeat(28);

const KEY1 = '11'.repeat(28);
const KEY2 = '22'.repeat(28);
const KEY3 = '33'.repeat(28);
const KEY4 = '44'.repeat(28);
const KEY5 = '55'.repeat(28);
const ATTACKER_KEY = '77'.repeat(28);

const OWN_REF = `${'66'.repeat(32)}#0`;
const NEXT_REF = `${'77'.repeat(32)}#0`;
const REF_3 = `${'88'.repeat(32)}#0`;
const MERCHANT_ID = 'aa'.repeat(32);
const GRANT_ID = 'bb'.repeat(32);
const INTENT_ID = 'cc'.repeat(32);
const LOCK_DATUM_HASH = 'dd'.repeat(32);
const TX_1 = '10'.repeat(32);
const TX_2 = '20'.repeat(32);

const ADA_ASSET = { policy: '', name: '' };
const USDM_ASSET = { policy: 'cc'.repeat(28), name: '5553444d' };

const addrKey = (k) => `60${k}`;
const addrScript = (s) => `70${s}`;

function runAiken(args) {
  const res = spawnSync('aiken', args, {
    cwd: onChainDir,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`aiken ${args.join(' ')} failed (${res.status}): ${res.stderr}\n${res.stdout}`);
  }
  return res;
}

function makeBaseRule(overrides = {}) {
  return {
    asset: ADA_ASSET,
    single: '5000000',
    total: '25000000',
    count: '10',
    windows: [],
    hours: [],
    approvalAbove: '2000000',
    maxNetworkFee: '2000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
    ...overrides,
  };
}

function makeState(overrides = {}) {
  const owners = { threshold: '2', keys: [KEY1, KEY2, KEY3] };
  const rule = makeBaseRule();
  return v2.state({
    version: '0',
    nonce: '0',
    owners,
    recovery: {
      owners: { threshold: '2', keys: [KEY3, KEY4, KEY5] },
      delayMs: String(DEFAULT_RECOVERY_DELAY_MS),
    },
    paused: false,
    reserve: '2000000',
    balances: [{ asset: ADA_ASSET, principal: '10000000', accrued: '0' }],
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: addrKey(KEY2), rules: [rule] }],
      deniedAddresses: [addrKey(ATTACKER_KEY)],
      fee: { bps: '25', destination: addrKey(KEY1), thresholdByAsset: [] },
      approvalOwners: owners,
    },
    grants: [
      {
        id: GRANT_ID,
        key: KEY2,
        sessionKey: null,
        start: '1000',
        end: '90000000',
        active: true,
        rules: [rule],
      },
    ],
    counters: [],
    pending: null,
    ...overrides,
  });
}

function makeEdState(k1, k2, k3, r1, r2, r3) {
  const ownersKeys = [k1.keyHash, k2.keyHash, k3.keyHash].sort();
  const recKeys = [r1.keyHash, r2.keyHash, r3.keyHash].sort();
  const owners = { threshold: '2', keys: ownersKeys };
  const rule = makeBaseRule();
  return makeState({
    owners,
    recovery: {
      owners: { threshold: '2', keys: recKeys },
      delayMs: String(DEFAULT_RECOVERY_DELAY_MS),
    },
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: addrKey(k2.keyHash), rules: [rule] }],
      deniedAddresses: [addrKey(ATTACKER_KEY)],
      fee: { bps: '25', destination: addrKey(ownersKeys[0]), thresholdByAsset: [] },
      approvalOwners: owners,
    },
    grants: [
      {
        id: GRANT_ID,
        key: k2.keyHash,
        sessionKey: null,
        start: '1000',
        end: '1000000000',
        active: true,
        rules: [rule],
      },
    ],
  });
}

test('C-V2-13: Aiken v2/governance checks, Plutus V3 blueprint, and strict tsc compilation pass with zero warnings', () => {
  const checkRes = runAiken(['check', '-m', 'v2/governance']);
  const report = JSON.parse(checkRes.stdout);
  assert.ok(report.summary.total >= 45);
  assert.equal(report.summary.passed, report.summary.total);
  assert.equal(report.summary.failed, 0);
  assert.match(checkRes.stderr, /Summary\s+\d+ checks,\s*0 errors,\s*0 warnings/);

  runAiken(['build']);
  const plutus = JSON.parse(readFileSync(path.join(onChainDir, 'plutus.json'), 'utf8'));
  const govValidators = plutus.validators.filter((v) => v.title.startsWith('v2/governance.governance.'));
  assert.equal(govValidators.length, 3);
  assert.equal(new Set(govValidators.map((v) => v.hash)).size, 1);
  for (const val of govValidators) {
    assert.deepEqual(
      val.parameters.map((p) => p.title),
      ['genesis32', 'seed', 'initial_owners_hash32'],
    );
  }
  const actionDef = plutus.definitions['v2/core/types/Action'];
  assert.ok(actionDef);
  const registry = JSON.parse(readFileSync(path.join(repoRoot, 'blueprint/v2/registry.json'), 'utf8'));
  assert.deepEqual(
    actionDef.anyOf.map((c) => ({ action: c.title, index: String(c.index) })),
    registry.constructors,
  );
  assert.equal(MARKER_NAME_HEX, registry.marker);

  const envDef = plutus.definitions['v2/governance/GovernanceEnvelope'];
  assert.ok(envDef);
  assert.deepEqual(
    envDef.anyOf[0].fields.map((f) => f.title),
    ['ref', 'version', 'nonce', 'reserve_increase', 'expiry', 'digest', 'signers', 'action'],
  );

  const tsFiles = readdirSync(govDir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => path.join(govDir, f));
  assert.equal(tsFiles.length, 5);
  execFileSync(
    process.execPath,
    [
      tscBin,
      '--noEmit',
      '--strict',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      ...tsFiles,
    ],
    { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 },
  );
});

test('C-V2-13: Plutus Data CBOR golden vectors, Action constructors 0..11, and fail-closed shared/v2 validation', () => {
  const st0 = makeState();
  const expectedOwnersHash = '0cf6cce71ac5f710677cbd9f40a113fe818acaf2e5d1ada42fd56dc8142709b4';
  const expectedStateHex =
    'd8799f0000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffd8799fd8799fd8799f029f581c33333333333333333333333333333333333333333333333333333333581c44444444444444444444444444444444444444444444444444444444581c55555555555555555555555555555555555555555555555555555555ffff1a240c8400ffffd879801a001e84809fd8799fd8799f4040ff1a0098968000ffffd8799f9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffff9fd8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799fd8799f581c22222222222222222222222222222222222222222222222222222222ffd87a80ff9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffffffff9fd8799fd8799f581c77777777777777777777777777777777777777777777777777777777ffd87a80ffffd8799f1819d8799fd8799f581c11111111111111111111111111111111111111111111111111111111ffd87a80ff80ffd8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffff9fd8799f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb581c22222222222222222222222222222222222222222222222222222222d87a801903e81a055d4a80d87a809fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffffffff80d87a80ff';
  const startAct = { name: 'Start', newOwners: { threshold: '1', keys: [KEY5] } };
  const expectedStartHex = 'd905019fd8799f019f581c55555555555555555555555555555555555555555555555555555555ffffff';
  const expectedDigest = '4308353dd4074dfb79dc1905e6b8de23843d3dfc4f9d9641fa35104746f7f7e5';
  const expectedEnvHex =
    'd8799fd8799f5820666666666666666666666666666666666666666666666666666666666666666600ff0000001a000f424058204308353dd4074dfb79dc1905e6b8de23843d3dfc4f9d9641fa35104746f7f7e59f581c33333333333333333333333333333333333333333333333333333333581c44444444444444444444444444444444444444444444444444444444ffd905019fd8799f019f581c55555555555555555555555555555555555555555555555555555555ffffffff';

  assert.equal(ownersHash(st0.owners), expectedOwnersHash);
  assert.equal(encodeState(st0), expectedStateHex);
  assert.deepEqual(decodeState(expectedStateHex), st0);
  assert.equal(encodeAction(startAct), expectedStartHex);
  assert.deepEqual(decodeAction(expectedStartHex), startAct);

  const digest = computeProposalDigest({
    genesis: GENESIS,
    ref: OWN_REF,
    version: '0',
    nonce: '0',
    action: startAct,
    expiry: '1000000',
  });
  assert.equal(digest, expectedDigest);
  assert.match(encodeProposalDigestInputHex({
    genesis: GENESIS,
    ref: OWN_REF,
    version: '0',
    nonce: '0',
    action: startAct,
    expiry: '1000000',
  }), /^9f582099/);

  const govEnv = {
    ref: OWN_REF,
    version: '0',
    nonce: '0',
    reserveIncrease: '0',
    expiry: '1000000',
    digest,
    signers: [KEY3, KEY4],
    action: startAct,
  };
  assert.equal(encodeGovernanceEnvelope(govEnv), expectedEnvHex);
  assert.deepEqual(decodeGovernanceEnvelope(expectedEnvHex), govEnv);

  const spendEnv = { ref: OWN_REF, version: '0', nonce: '0', reserveIncrease: '0', action: startAct };
  assert.deepEqual(decodeSpendEnvelope(encodeSpendEnvelope(spendEnv)), spendEnv);
  assert.equal(vaultIdFromPolicy(POLICY_H), `${POLICY_H}00000000`);
  assert.match(stateDatumHash(st0), /^[a-f0-9]{64}$/);

  const allActions = [
    { name: 'Create' },
    { name: 'Fund', asset: USDM_ASSET, q: '1000' },
    { name: 'Configure', settings: st0.settings, grants: st0.grants, paused: true },
    { name: 'Pay', grant: GRANT_ID, merchant: MERCHANT_ID, asset: ADA_ASSET, q: '1000000', intent: INTENT_ID },
    { name: 'Withdraw', asset: ADA_ASSET, q: '5000000' },
    { name: 'Sweep', asset: ADA_ASSET },
    { name: 'Close' },
    { name: 'Rotate', owners: { threshold: '1', keys: [KEY5] }, recovery: st0.recovery },
    startAct,
    { name: 'Cancel' },
    { name: 'Finish' },
    { name: 'Allocate', targetAddress: addrScript(FOREIGN_SCRIPT), datumHash: LOCK_DATUM_HASH, asset: ADA_ASSET, q: '2000000' },
  ];
  assert.equal(Object.keys(ACTION_CONSTRUCTORS).length, 12);
  for (const act of allActions) {
    assert.deepEqual(decodeAction(encodeAction(act)), act);
  }

  // Owners / Recovery / Pending codecs
  assert.deepEqual(decodeOwners(encodeOwners(st0.owners)), st0.owners);
  assert.deepEqual(decodeRecovery(encodeRecovery(st0.recovery)), st0.recovery);
  const pend = { newOwners: { threshold: '1', keys: [KEY5] }, startMs: '1000000' };
  assert.deepEqual(decodePending(encodePending(pend)), pend);

  // Negative codec & shared/v2 rejections
  assert.throws(() => decodeState(`${expectedStateHex}00`), GovernanceError);
  assert.throws(() => decodeState(expectedStateHex.toUpperCase()), GovernanceError);
  assert.throws(() => decodeGovernanceEnvelope(expectedEnvHex.slice(0, -4)), GovernanceError);
  assert.throws(() => decodeAction('d87b80'.replace('7b', '81')), GovernanceError);
  assert.equal(isWellFormedState(makeState({ owners: { threshold: '2', keys: [KEY2, KEY1] } })), false);
  assert.equal(isWellFormedState(makeState({ owners: { threshold: '2', keys: [KEY1, KEY1] } })), false);
  assert.equal(
    isWellFormedState(makeState({ settings: { ...st0.settings, fee: { ...st0.settings.fee, bps: '101' } } })),
    false,
  );
  assert.throws(() => encodeOwners({ threshold: '2', keys: [KEY1, KEY1] }), GovernanceError);
  assert.throws(() => encodeGovernanceEnvelope({ ...govEnv, signers: [KEY3, KEY3] }), GovernanceError);
  assert.throws(
    () => encodeGovernanceEnvelope({ ...govEnv, reserveIncrease: '1000' }),
    GovernanceError,
  );
  assert.throws(
    () => encodeState({ ...st0, version: String(MAX_UINT + 1n) }),
    GovernanceError,
  );
});

test('C-BIZ-07 & C-V2-13: 2-of-3 Ed25519 governance, DAO Configure, approvalOwners Pay, and Rotate version invalidation', async () => {
  const k1 = generateOwnerKeyPair();
  const k2 = generateOwnerKeyPair();
  const k3 = generateOwnerKeyPair();
  const r1 = generateOwnerKeyPair();
  const r2 = generateOwnerKeyPair();
  const r3 = generateOwnerKeyPair();
  const k4 = generateOwnerKeyPair();

  const st0 = makeEdState(k1, k2, k3, r1, r2, r3);
  const sortedOwners = st0.owners.keys;
  const kpByHash = new Map([
    [k1.keyHash, k1],
    [k2.keyHash, k2],
    [k3.keyHash, k3],
    [k4.keyHash, k4],
    [r1.keyHash, r1],
    [r2.keyHash, r2],
    [r3.keyHash, r3],
  ]);

  const coord = createGovernanceCoordinator({
    scope: { network: GENESIS, org: ORG_ID, account: POLICY_H, principal: PRINCIPAL_ID },
    genesis: GENESIS,
    ref: OWN_REF,
    initialState: st0,
  });

  // 1. Propose DAO Settings Configure (remove attacker deniedAddress, keep fee.bps=25)
  const nextSettings = { ...st0.settings, deniedAddresses: [] };
  const cfgProp = coord.createProposal({
    ref: OWN_REF,
    version: '0',
    nonce: '0',
    expiry: '5000000',
    action: { name: 'Configure', settings: nextSettings, grants: st0.grants, paused: false },
    nowMs: '1000000',
  });
  assert.equal(cfgProp.status, 'open');
  assert.equal(cfgProp.requiredThreshold, '2');

  // Create competing proposal at v0/n0 (will be invalidated when Rotate/Configure executes)
  const sideProp = coord.createProposal({
    ref: OWN_REF,
    version: '0',
    nonce: '0',
    expiry: '6000000',
    action: { name: 'Withdraw', asset: ADA_ASSET, q: '1000000' },
    nowMs: '1000000',
  });

  // Cast vote 1 -> stays open
  const v1 = await coord.castVote({
    digest: cfgProp.digest,
    key: sortedOwners[0],
    witness: signProposalDigest(cfgProp.digest, kpByHash.get(sortedOwners[0]).privateKeyHex),
    nowMs: '1100000',
  });
  assert.equal(v1.status, 'open');
  assert.equal(v1.votes, '1');

  // Cast vote 2 -> approved
  const v2Res = await coord.castVote({
    digest: cfgProp.digest,
    key: sortedOwners[1],
    witness: signProposalDigest(cfgProp.digest, kpByHash.get(sortedOwners[1]).privateKeyHex),
    nowMs: '1200000',
  });
  assert.equal(v2Res.status, 'approved');
  assert.equal(v2Res.votes, '2');

  const cfgBundle = coord.buildExecutionBundle({
    digest: cfgProp.digest,
    validityLowerMs: '1250000',
    validityUpperMs: '1300000',
  });
  assert.equal(cfgBundle.nextState.version, '1');
  assert.equal(cfgBundle.nextState.nonce, '1');
  assert.deepEqual(cfgBundle.nextState.settings.deniedAddresses, []);

  const cfgCommit = coord.commitExecutedProposal({
    digest: cfgProp.digest,
    nextRef: NEXT_REF,
    nextState: cfgBundle.nextState,
    txHash: TX_1,
    nowMs: '1300000',
  });
  assert.equal(cfgCommit.proposal.status, 'executed');
  assert.deepEqual(cfgCommit.invalidatedDigests, [sideProp.digest]);
  assert.equal(coord.getProposal(sideProp.digest).status, 'invalidated');

  // 2. High-value Pay above 2 ADA requires approvalOwners quorum at v1/n1
  const payProp = coord.createProposal({
    ref: NEXT_REF,
    version: '1',
    nonce: '1',
    expiry: '5000000',
    action: {
      name: 'Pay',
      grant: GRANT_ID,
      merchant: MERCHANT_ID,
      asset: ADA_ASSET,
      q: '3000000',
      intent: INTENT_ID,
    },
    nowMs: '1400000',
  });
  assert.equal(payProp.quorumKind, 'approvalOwners');
  assert.equal(payProp.requiredThreshold, '2');

  await coord.castVote({
    digest: payProp.digest,
    key: sortedOwners[0],
    witness: signProposalDigest(payProp.digest, kpByHash.get(sortedOwners[0]).privateKeyHex),
    nowMs: '1410000',
  });
  await coord.castVote({
    digest: payProp.digest,
    key: sortedOwners[2],
    witness: signProposalDigest(payProp.digest, kpByHash.get(sortedOwners[2]).privateKeyHex),
    nowMs: '1420000',
  });
  const payBundle = coord.buildExecutionBundle({
    digest: payProp.digest,
    validityLowerMs: '1430000',
    validityUpperMs: '1490000',
  });
  // 3,000,000 at 25 bps = 7,500 fee, 3,007,500 debited from 10,000,000 -> 6,992,500
  assert.equal(payBundle.nextState.balances[0].principal, '6992500');
  assert.equal(payBundle.nextState.balances[0].accrued, '7500');
  assert.deepEqual(
    payBundle.nextState.counters.map((c) => [c.scope, c.kind, c.spent, c.count]),
    [['0', '0', '3007500', '1'], ['1', '0', '3007500', '1'], ['2', '0', '3007500', '1']],
  );

  coord.commitExecutedProposal({
    digest: payProp.digest,
    nextRef: REF_3,
    nextState: payBundle.nextState,
    txHash: TX_2,
    nowMs: '1500000',
  });

  // 3. Rotate owners via coordinator + verify version bump 1 -> 2 and open proposal invalidation
  const newOwners = { threshold: '1', keys: [k4.keyHash] };
  const rotProp = coord.createProposal({
    ref: REF_3,
    version: '1',
    nonce: '2',
    expiry: '5000000',
    action: { name: 'Rotate', owners: newOwners, recovery: coord.getState().recovery },
    nowMs: '1550000',
  });
  const unrotWithdraw = coord.createProposal({
    ref: REF_3,
    version: '1',
    nonce: '2',
    expiry: '5000000',
    action: { name: 'Withdraw', asset: ADA_ASSET, q: '1000000' },
    nowMs: '1550000',
  });
  await coord.castVote({
    digest: rotProp.digest,
    key: sortedOwners[1],
    witness: signProposalDigest(rotProp.digest, kpByHash.get(sortedOwners[1]).privateKeyHex),
    nowMs: '1560000',
  });
  await coord.castVote({
    digest: rotProp.digest,
    key: sortedOwners[2],
    witness: signProposalDigest(rotProp.digest, kpByHash.get(sortedOwners[2]).privateKeyHex),
    nowMs: '1570000',
  });
  const rotBundle = coord.buildExecutionBundle({
    digest: rotProp.digest,
    validityLowerMs: '1580000',
    validityUpperMs: '1600000',
    cosigners: [k4.keyHash],
  });
  assert.equal(rotBundle.nextState.version, '2');
  assert.equal(rotBundle.nextState.nonce, '3');
  assert.deepEqual(rotBundle.nextState.owners, newOwners);
  const rotCommit = coord.commitExecutedProposal({
    digest: rotProp.digest,
    nextRef: OWN_REF,
    nextState: rotBundle.nextState,
    txHash: TX_1,
    nowMs: '1600000',
  });
  assert.deepEqual(rotCommit.invalidatedDigests, [unrotWithdraw.digest]);
  assert.equal(coord.getProposal(unrotWithdraw.digest).status, 'invalidated');
});

test('C-BIZ-07 & C-INV-13: delayed recovery Start, timelock gating, Finish grant suspension, and Cancel blocking Finish', () => {
  const st0 = makeState();
  const recoveredOwners = { threshold: '1', keys: [KEY5] };
  assert.equal(evaluateRecoveryTimelock(st0, '1000000').status, 'none');

  // 1. Start recovery with 2-of-3 recovery quorum + incoming key5 consent
  const startPlan = buildRecoveryStartPlan({
    genesis: GENESIS,
    ref: OWN_REF,
    state: st0,
    newOwners: recoveredOwners,
    recoverySigners: [KEY3, KEY4],
    incomingSigners: [KEY5],
    validityLowerMs: '900000',
    validityUpperMs: '1000000',
    expiryMs: '1000000',
  });
  assert.equal(startPlan.gatewayRequired, false);
  assert.equal(startPlan.nextState.nonce, '1');
  assert.equal(startPlan.nextState.version, '1');
  assert.equal(startPlan.nextState.paused, true);
  assert.deepEqual(startPlan.nextState.pending, { newOwners: recoveredOwners, startMs: '1000000' });
  const readyAt = 1000000n + DEFAULT_RECOVERY_DELAY_MS;
  assert.equal(startPlan.readyAtMs, String(readyAt));
  assert.deepEqual(decodeGovernanceEnvelope(startPlan.envelopeCborHex), startPlan.envelope);

  const pendingState = startPlan.nextState;
  const waitingEval = evaluateRecoveryTimelock(pendingState, String(readyAt - 1000n));
  assert.equal(waitingEval.status, 'pending_waiting');
  assert.equal(waitingEval.remainingMs, '1000');

  // 2. Early Finish before 7-day timelock denied (readyAt - 1)
  assert.throws(
    () =>
      buildRecoveryFinishPlan({
        genesis: GENESIS,
        ref: NEXT_REF,
        state: pendingState,
        recoverySigners: [KEY3, KEY4],
        incomingSigners: [KEY5],
        validityLowerMs: String(readyAt - 1n),
        validityUpperMs: String(readyAt + 60_000n),
        expiryMs: String(readyAt + 120_000n),
      }),
    (err) => err instanceof GovernanceError && err.code === 'POLICY' && err.reason === 'TIMELOCK_NOT_ELAPSED',
  );

  // 3. Vault frozen while pending: Withdraw, Rotate, Configure denied
  assert.throws(
    () =>
      buildOwnerRotatePlan({
        genesis: GENESIS,
        ref: NEXT_REF,
        state: pendingState,
        nextOwners: { threshold: '1', keys: [KEY1] },
        nextRecovery: pendingState.recovery,
        currentOwnerSigners: [KEY1, KEY2],
        incomingOwnerSigners: [KEY1],
        validityLowerMs: '1100000',
        validityUpperMs: '1200000',
        expiryMs: '5000000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'POLICY' && err.reason === 'VAULT_FROZEN_IN_RECOVERY',
  );
  assert.throws(
    () =>
      buildIndependentOwnerExitPlan({
        genesis: GENESIS,
        ref: NEXT_REF,
        state: pendingState,
        mode: 'withdraw',
        ownerSigners: [KEY1, KEY2],
        validityLowerMs: '1100000',
        validityUpperMs: '1200000',
        expiryMs: '5000000',
        withdrawAmount: '1000000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'POLICY' && err.reason === 'VAULT_FROZEN_IN_RECOVERY',
  );

  // 4. Delayed Finish after recovery window succeeds, replaces owners, bumps version, suspends grants
  assert.equal(evaluateRecoveryTimelock(pendingState, String(readyAt)).status, 'ready');
  const finishPlan = buildRecoveryFinishPlan({
    genesis: GENESIS,
    ref: NEXT_REF,
    state: pendingState,
    recoverySigners: [KEY3, KEY4],
    incomingSigners: [KEY5],
    validityLowerMs: String(readyAt),
    validityUpperMs: String(readyAt + 60_000n),
    expiryMs: String(readyAt + 120_000n),
  });
  assert.equal(finishPlan.nextState.version, '2');
  assert.equal(finishPlan.nextState.paused, false);
  assert.equal(finishPlan.nextState.nonce, '2');
  assert.deepEqual(finishPlan.nextState.owners, recoveredOwners);
  assert.equal(finishPlan.nextState.pending, null);
  assert.equal(finishPlan.nextState.grants.every((g) => g.active === false), true);

  // 5. Cancel by authorized current owners clears pending and blocks Finish permanently
  assert.throws(
    () =>
      buildRecoveryCancelPlan({
        genesis: GENESIS,
        ref: NEXT_REF,
        state: pendingState,
        ownerSigners: [KEY4, KEY5],
        validityLowerMs: '1100000',
        validityUpperMs: '1200000',
        expiryMs: '5000000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'SCOPE' && err.reason === 'UNAUTHORIZED_SIGNER',
  );

  const cancelPlan = buildRecoveryCancelPlan({
    genesis: GENESIS,
    ref: NEXT_REF,
    state: pendingState,
    ownerSigners: [KEY1, KEY2],
    validityLowerMs: '1100000',
    validityUpperMs: '1200000',
    expiryMs: '5000000',
  });
  assert.equal(cancelPlan.nextState.pending, null);
  assert.equal(cancelPlan.nextState.nonce, '2');
  assert.equal(cancelPlan.nextState.version, '2');
  assert.equal(cancelPlan.nextState.paused, false);

  assert.throws(
    () =>
      buildRecoveryFinishPlan({
        genesis: GENESIS,
        ref: REF_3,
        state: cancelPlan.nextState,
        recoverySigners: [KEY3, KEY4],
        incomingSigners: [KEY5],
        validityLowerMs: String(readyAt),
        validityUpperMs: String(readyAt + 60_000n),
        expiryMs: String(readyAt + 120_000n),
      }),
    (err) => err instanceof GovernanceError && err.code === 'CONFLICT' && err.reason === 'NO_PENDING_RECOVERY',
  );

  // 6. Gateway-off independent Close exit returns principal + reserve and fee accrual breakdown
  const accruedState = makeState({
    balances: [{ asset: ADA_ASSET, principal: '8000000', accrued: '50000' }],
  });
  const closePlan = buildIndependentOwnerExitPlan({
    genesis: GENESIS,
    ref: OWN_REF,
    state: accruedState,
    mode: 'close',
    ownerSigners: [KEY1, KEY3],
    validityLowerMs: '100000',
    validityUpperMs: '200000',
    expiryMs: '5000000',
  });
  assert.equal(closePlan.gatewayRequired, false);
  assert.equal(closePlan.burnMarker, true);
  assert.equal(closePlan.nextState, null);
  assert.equal(closePlan.firstSortedOwnerKey, KEY1);
  assert.deepEqual(closePlan.payouts, [
    {
      asset: ADA_ASSET,
      ownerPrincipalReturned: '8000000',
      accruedFeeSwept: '50000',
      reserveReturned: '2000000',
      feeDestination: addrKey(KEY1),
    },
  ]);
});

test('C-INV-13: duplicate votes/signers, below threshold, bad witnesses, expired/stale proposals, and secret leaks fail closed', async () => {
  const k1 = generateOwnerKeyPair();
  const k2 = generateOwnerKeyPair();
  const k3 = generateOwnerKeyPair();
  const r1 = generateOwnerKeyPair();
  const r2 = generateOwnerKeyPair();
  const r3 = generateOwnerKeyPair();
  const outsider = generateOwnerKeyPair();

  const st0 = makeEdState(k1, k2, k3, r1, r2, r3);
  const sortedOwners = st0.owners.keys;
  const kpByHash = new Map([
    [k1.keyHash, k1],
    [k2.keyHash, k2],
    [k3.keyHash, k3],
  ]);

  const coord = createGovernanceCoordinator({
    scope: { network: GENESIS, org: ORG_ID, account: POLICY_H, principal: PRINCIPAL_ID },
    genesis: GENESIS,
    ref: OWN_REF,
    initialState: st0,
    cardanoWitnessVerifier: async (_digest, _key, wit) => wit.witnessSetHex !== 'deadbeef',
  });

  const prop = coord.createProposal({
    ref: OWN_REF,
    version: '0',
    nonce: '0',
    expiry: '2000000',
    action: { name: 'Withdraw', asset: ADA_ASSET, q: '1000000' },
    nowMs: '1000000',
  });

  // 1. Non-owner voter rejected
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: outsider.keyHash,
        witness: signProposalDigest(prop.digest, outsider.privateKeyHex),
        nowMs: '1010000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'SCOPE',
  );

  // 2. Key hash mismatch / forged signature rejected
  const realSig0 = signProposalDigest(prop.digest, kpByHash.get(sortedOwners[0]).privateKeyHex);
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: sortedOwners[1],
        witness: realSig0,
        nowMs: '1010000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'AUTH' && err.reason === 'KEY_HASH_MISMATCH',
  );

  const flippedSig = (realSig0.signatureHex.startsWith('0') ? '1' : '0') + realSig0.signatureHex.slice(1);
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: sortedOwners[0],
        witness: { ...realSig0, signatureHex: flippedSig },
        nowMs: '1010000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'AUTH' && err.reason === 'INVALID_SIGNATURE',
  );

  // 3. Cardano witness verifier failure & bodyHash mismatch rejected
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: sortedOwners[0],
        witness: { bodyHash: TX_1, witnessSetHex: 'aabb' },
        nowMs: '1010000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'INVALID',
  );
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: sortedOwners[0],
        witness: { bodyHash: prop.digest, witnessSetHex: 'deadbeef' },
        nowMs: '1010000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'AUTH',
  );

  // 4. Below threshold execution denied after 1 vote
  await coord.castVote({
    digest: prop.digest,
    key: sortedOwners[0],
    witness: realSig0,
    nowMs: '1020000',
  });
  assert.throws(
    () =>
      coord.buildExecutionBundle({
        digest: prop.digest,
        validityLowerMs: '1020000',
        validityUpperMs: '1050000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'CONFLICT' && err.reason === 'PROPOSAL_NOT_APPROVED',
  );

  // 5. Duplicate vote from same key rejected
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: sortedOwners[0],
        witness: realSig0,
        nowMs: '1030000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'CONFLICT' && err.reason === 'DUPLICATE_VOTE',
  );

  // 6. Duplicate signer in deriveNextStateForAction / buildRecoveryStartPlan denied
  assert.throws(
    () =>
      deriveNextStateForAction({
        genesis: GENESIS,
        ref: OWN_REF,
        state: st0,
        envelope: {
          ref: OWN_REF,
          version: '0',
          nonce: '0',
          reserveIncrease: '0',
          expiry: '2000000',
          digest: prop.digest,
          signers: [sortedOwners[0], sortedOwners[0]],
          action: prop.action,
        },
        validityLowerMs: '1000000',
        validityUpperMs: '1100000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'INVALID',
  );

  // 7. Expired proposal denied on vote and execute
  await assert.rejects(
    () =>
      coord.castVote({
        digest: prop.digest,
        key: sortedOwners[1],
        witness: signProposalDigest(prop.digest, kpByHash.get(sortedOwners[1]).privateKeyHex),
        nowMs: '2000000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'CONFLICT' && err.reason === 'PROPOSAL_EXPIRED',
  );
  assert.equal(coord.getProposal(prop.digest).status, 'expired');

  // 8. Immutable fee.bps change rejected
  assert.throws(
    () =>
      coord.createProposal({
        ref: OWN_REF,
        version: '0',
        nonce: '0',
        expiry: '5000000',
        action: {
          name: 'Configure',
          settings: { ...st0.settings, fee: { ...st0.settings.fee, bps: '50' } },
          grants: st0.grants,
          paused: false,
        },
        nowMs: '1000000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'POLICY' && err.reason === 'FEE_BPS_IMMUTABLE',
  );

  // 9. Secret field leak in proposal input rejected fail-closed
  assert.throws(
    () =>
      coord.createProposal({
        ref: OWN_REF,
        version: '0',
        nonce: '0',
        expiry: '5000000',
        action: { name: 'Close' },
        nowMs: '1000000',
        secretKey: 'should-never-enter',
      }),
    (err) => err instanceof GovernanceError && err.code === 'INVALID',
  );

  // 10. Wrong genesis in deriveNextStateForAction rejected
  assert.throws(
    () =>
      deriveNextStateForAction({
        genesis: OTHER_GENESIS,
        ref: OWN_REF,
        state: st0,
        envelope: {
          ref: OWN_REF,
          version: '0',
          nonce: '0',
          reserveIncrease: '0',
          expiry: '2000000',
          digest: prop.digest,
          signers: [sortedOwners[0], sortedOwners[1]],
          action: prop.action,
        },
        validityLowerMs: '1000000',
        validityUpperMs: '1100000',
      }),
    (err) => err instanceof GovernanceError && err.code === 'INVALID' && err.reason === 'DIGEST_MISMATCH',
  );

  // 11. verifyProposalWitness rejects unknown schemes
  await assert.rejects(
    () => verifyProposalWitness(prop.digest, sortedOwners[0], { scheme: 'bogus' }),
    (err) => err instanceof GovernanceError && err.code === 'INVALID',
  );
});

test('C-V2-13 & C-BIZ-07: thin M09 org-treasury governance bridge executes and invalidates cleanly', async () => {
  const k1 = generateOwnerKeyPair();
  const k2 = generateOwnerKeyPair();
  const k3 = generateOwnerKeyPair();
  const r1 = generateOwnerKeyPair();
  const r2 = generateOwnerKeyPair();
  const r3 = generateOwnerKeyPair();

  let persistedState = makeEdState(k1, k2, k3, r1, r2, r3);
  let persistedRef = OWN_REF;
  const persistedProposals = new Map();
  const executedCommits = [];

  const adapter = {
    async loadVaultGovernanceContext() {
      return { ref: persistedRef, state: persistedState };
    },
    async persistProposal(p) {
      persistedProposals.set(p.digest, p);
    },
    async persistVote(_scope, digest, key, witness, nextStatus) {
      const p = persistedProposals.get(digest);
      assert.ok(p);
      persistedProposals.set(digest, {
        ...p,
        status: nextStatus,
        votes: [...p.votes, { key, witness, votedAtMs: '1200000' }],
      });
    },
    async persistExecutedState(params) {
      executedCommits.push(params);
      persistedState = params.nextState;
      persistedRef = NEXT_REF;
    },
  };

  const bridge = createM09TreasuryBridge({
    scope: { network: GENESIS, org: ORG_ID, account: POLICY_H, principal: PRINCIPAL_ID },
    genesis: GENESIS,
    adapter,
  });

  const prop = await bridge.openProposal({
    expiry: '5000000',
    action: {
      name: 'Allocate',
      targetAddress: addrScript(FOREIGN_SCRIPT),
      datumHash: LOCK_DATUM_HASH,
      asset: ADA_ASSET,
      q: '2000000',
    },
    nowMs: '1000000',
  });
  assert.equal(persistedProposals.has(prop.digest), true);

  const sortedOwners = persistedState.owners.keys;
  const kpByHash = new Map([
    [k1.keyHash, k1],
    [k2.keyHash, k2],
    [k3.keyHash, k3],
  ]);

  const approvedProp = {
    ...prop,
    votes: [
      {
        key: sortedOwners[0],
        witness: signProposalDigest(prop.digest, kpByHash.get(sortedOwners[0]).privateKeyHex),
        votedAtMs: '1100000',
      },
      {
        key: sortedOwners[1],
        witness: signProposalDigest(prop.digest, kpByHash.get(sortedOwners[1]).privateKeyHex),
        votedAtMs: '1150000',
      },
    ],
  };

  const execRes = await bridge.executePreparedProposal({
    proposal: approvedProp,
    validityLowerMs: '1200000',
    validityUpperMs: '1250000',
    txHash: TX_1,
    nextRef: NEXT_REF,
    nowMs: '1250000',
  });
  assert.equal(execRes.bundle.nextState.balances[0].principal, '8000000');
  assert.equal(executedCommits.length, 1);
  assert.equal(executedCommits[0].txHash, TX_1);
  assert.equal(persistedState.nonce, '1');
});
