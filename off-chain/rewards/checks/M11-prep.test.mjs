import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import {
  TxBuilder,
  collateral,
  guard,
  keySigner,
  mint,
  output,
  spend,
  validity,
} from '@meshsdk/transaction';
import {
  addMember,
  advanceCanonicalBlock,
  assertPgParameterizedSql,
  createSqlitePgDriver,
  enrollOrg,
  issueHumanToken,
  recordJournalLegs,
  registerVault,
} from '../../org/src/base/index.ts';
import {
  createTreasuryHttpServer,
  createTreasuryService,
} from '../../org/src/treasury/index.ts';
import {
  DEFAULT_PLUTUS_BLUEPRINT_PATH,
  MARKER_NAME_HEX,
  MAX_REWARD_SLOTS,
  RewardsError,
  addWitnessesToRewardsTx,
  buildClosePoolTx,
  buildCreatePoolTx,
  buildRedeemTx,
  buildRevokeTx,
  computeMinPayoutLovelace,
  computeMinPoolReserve,
  computeNullifier,
  createCampaignAllocateBuilder,
  createRewards,
  createRewardsChainSubmitter,
  createRewardsOrganizationBridge,
  decodePool,
  deriveCampaignScript,
  encodeMintAction,
  encodeOutputReferenceDataHex,
  encodePool,
  encodeReward,
  generateAttestorKeyPair,
  keyHashToEnterpriseAddress,
  loadRewardsBlueprint,
  poolIdFromPolicy,
  signAttestation,
  signBuiltRewardsTx,
} from '../src/index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const REWARDS_SRC_DIR = fileURLToPath(new URL('../src', import.meta.url));
const DB_DIR = fileURLToPath(new URL('../../org/db', import.meta.url));
const ON_CHAIN_DIR = join(REPO_ROOT, 'on-chain');

const GENESIS_PREPROD = '11'.repeat(32);
const GENESIS_ALT = '22'.repeat(32);
const BLOCK_0 = '00'.repeat(32);
const BLOCK_1 = '31'.repeat(32);
const BLOCK_2 = '32'.repeat(32);
const BLOCK_3 = '33'.repeat(32);
const BLOCK_4 = '34'.repeat(32);
const TX_FUND = '40'.repeat(32);
const TX_ALLOC_1 = '41'.repeat(32);
const REF_ALLOC = `${'55'.repeat(32)}#0`;
const ACC_CHILD = 'bb'.repeat(28);
const ACC_FOREIGN = 'dd'.repeat(28);
const MERCHANT_HASH = 'ee'.repeat(32);

const USDM_POLICY = '55'.repeat(28);
const USDM_NAME = '5553444d';
const USDM_UNIT = `${USDM_POLICY}${USDM_NAME}`;
const ADA = { policy: '', name: '' };
const USDM = { policy: USDM_POLICY, name: USDM_NAME };

const TEST_PEPPER = Buffer.from('61'.repeat(32), 'hex');
const TEST_CURSOR_KEY = Buffer.from('62'.repeat(32), 'hex');
const TEST_SESSION_KEY = Buffer.from('63'.repeat(32), 'hex');
const TEST_INTERNAL_KEY = Buffer.from('64'.repeat(32), 'hex');

function makeClock(initial = 1_700_000_000_000n) {
  let now = initial;
  const fn = () => now;
  fn.advance = (delta) => {
    now += delta;
  };
  return fn;
}

function makeSortedOwners(count, threshold) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    list.push(generateAttestorKeyPair());
  }
  list.sort((a, b) => a.keyHash.localeCompare(b.keyHash));
  return {
    threshold: String(threshold),
    pairs: list,
    owners: { threshold: String(threshold), keys: list.map((p) => p.keyHash) },
  };
}

function makeVaultReadState(principalAda) {
  const key = '91'.repeat(28);
  return {
    state: {
      version: '0',
      nonce: '0',
      owners: { threshold: '1', keys: [key] },
      recovery: null,
      paused: false,
      reserve: '2000000',
      balances: [{ asset: ADA, principal: String(principalAda), accrued: '0' }],
      settings: {
        vaultRules: [],
        merchants: [],
        deniedAddresses: [],
        fee: { bps: '0', destination: `60${'99'.repeat(28)}`, thresholdByAsset: [] },
        approvalOwners: { threshold: '1', keys: [key] },
      },
      grants: [],
      counters: [],
      pending: null,
    },
    ref: REF_ALLOC,
    point: { slot: '100', block: BLOCK_1 },
    confidence: 'confirmed',
  };
}

async function httpJson(url, method, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  return {
    status: res.status,
    contentType,
    text,
    json: contentType.includes('application/json') ? JSON.parse(text) : null,
  };
}

function collectTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out.sort();
}

test('C-V2-12: strict TypeScript, Plutus V3 blueprint parity, and reserve sizing', () => {
  const tsFiles = collectTsFiles(REWARDS_SRC_DIR);
  assert.equal(tsFiles.length, 7);

  const tscBin = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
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
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );

  const blueprint = loadRewardsBlueprint(DEFAULT_PLUTUS_BLUEPRINT_PATH);
  assert.equal(blueprint.plutusVersion, 'v3');
  assert.deepEqual(blueprint.parameters, ['genesis32', 'seed', 'attestor_vk']);

  const attestor = generateAttestorKeyPair();
  const seedRef = { txHash: 'aa'.repeat(32), outputIndex: 2 };
  const derived = deriveCampaignScript({
    blueprint,
    genesis: GENESIS_PREPROD,
    seedRef,
    attestorVk: attestor.publicKeyHex,
    network: 'preprod',
  });
  assert.equal(derived.poolId, poolIdFromPolicy(derived.policyId));
  assert.match(derived.scriptAddress, /^addr_test1w/);

  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m11-bp-'));
  try {
    const out1 = join(tmpDir, 'p1.json');
    const out2 = join(tmpDir, 'p2.json');
    const out3 = join(tmpDir, 'p3.json');
    const pGenHex = `5820${GENESIS_PREPROD}`;
    const pSeedHex = encodeOutputReferenceDataHex(seedRef.txHash, seedRef.outputIndex);
    const pVkHex = `5820${attestor.publicKeyHex}`;

    execFileSync(
      'aiken',
      ['blueprint', 'apply', '-m', 'v2/rewards', '-v', 'rewards', '--in', DEFAULT_PLUTUS_BLUEPRINT_PATH, '--out', out1, pGenHex],
      { cwd: ON_CHAIN_DIR, encoding: 'utf8', timeout: 20_000 },
    );
    execFileSync(
      'aiken',
      ['blueprint', 'apply', '-m', 'v2/rewards', '-v', 'rewards', '--in', out1, '--out', out2, pSeedHex],
      { cwd: ON_CHAIN_DIR, encoding: 'utf8', timeout: 20_000 },
    );
    execFileSync(
      'aiken',
      ['blueprint', 'apply', '-m', 'v2/rewards', '-v', 'rewards', '--in', out2, '--out', out3, pVkHex],
      { cwd: ON_CHAIN_DIR, encoding: 'utf8', timeout: 20_000 },
    );
    const appliedJson = JSON.parse(readFileSync(out3, 'utf8'));
    const spendEntry = appliedJson.validators.find((v) => v.title === 'v2/rewards.rewards.spend');
    assert.ok(spendEntry);
    assert.equal(derived.policyId, spendEntry.hash);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const group = makeSortedOwners(3, 2);
  const reserve8 = BigInt(computeMinPoolReserve({ owners: group.owners, asset: ADA, targetSlots: 8 }));
  const reserve32 = BigInt(computeMinPoolReserve({ owners: group.owners, asset: ADA, targetSlots: 32 }));
  assert.ok(reserve32 > reserve8 && reserve32 < 12_000_000n);
  const nativePayoutMin = BigInt(computeMinPayoutLovelace({ asset: USDM, q: '150' }));
  assert.ok(nativePayoutMin >= 1_000_000n);
});

test('C-V2-12 & C-BIZ-06: ADA pool Plutus V3 lifecycle, partial co-signing, revocation, exhaustion, and close', async () => {
  const { owners, pairs: ownerPairs } = makeSortedOwners(3, 2);
  const attestor = generateAttestorKeyPair();
  const alice = generateAttestorKeyPair();
  const bob = generateAttestorKeyPair();
  const carol = generateAttestorKeyPair();

  const owner0Addr = keyHashToEnterpriseAddress(ownerPairs[0].keyHash, 0);
  const aliceAddr = keyHashToEnterpriseAddress(alice.keyHash, 0);
  const bobAddr = keyHashToEnterpriseAddress(bob.keyHash, 0);

  const seedUtxo = { txHash: '71'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 120_000_000n } };
  const colUtxo = { txHash: '72'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } };

  const created = await buildCreatePoolTx({
    genesis: GENESIS_PREPROD,
    seedUtxo,
    owners,
    attestorVk: attestor.publicKeyHex,
    asset: ADA,
    remaining: '40000000',
    end: '2000000000000',
    capacitySlots: 8,
    signerKeyHashes: [ownerPairs[0].keyHash, ownerPairs[2].keyHash],
    fundingUtxos: [colUtxo],
    collateralUtxo: colUtxo,
    changeAddress: owner0Addr,
  });
  assert.equal(created.action, 'CreatePool');
  assert.ok(BigInt(created.exUnits.steps) > 0n);
  assert.ok(created.poolOutput);
  assert.equal(created.pool.remaining, '40000000');
  assert.equal(decodePool(created.poolDatumHex).id, created.script.poolId);
  assert.equal(created.draft.bodyHash, created.txHash);

  // Co-sign sequentially across 2 distinct owners via addWitnessesToRewardsTx.
  const partial1 = await created.builtTx.sign({ signers: [keySigner(ownerPairs[0].privateKeyHex)], partial: true });
  assert.equal(partial1.missing.length, 1);
  const fullWitness = await created.builtTx.sign({ signers: [keySigner(ownerPairs[2].privateKeyHex)], partial: true });
  const signedCreate = await addWitnessesToRewardsTx(created.builtTx, fullWitness.partialTx);
  assert.ok(signedCreate.signedKeyHashes.includes(ownerPairs[0].keyHash));
  assert.ok(signedCreate.signedKeyHashes.includes(ownerPairs[2].keyHash));

  // 1. Redeem 10 ADA from 40 ADA -> leaves exact 30 ADA + reserve.
  const ev1 = 'a1'.repeat(32);
  const att1 = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: ev1, key: alice.keyHash, q: '10000000', expiry: '1850000000000' },
    attestor.privateKeyHex,
  );
  const aliceFeeUtxo = { txHash: '73'.repeat(32), outputIndex: 1, address: aliceAddr, value: { lovelace: 15_000_000n } };
  const redeemed1 = await buildRedeemTx({
    script: created.script,
    currentPool: created.pool,
    poolUtxo: created.poolOutput,
    attestation: { event: ev1, key: alice.keyHash, q: '10000000', expiry: '1850000000000', signature: att1.signature },
    feeUtxos: [aliceFeeUtxo],
    collateralUtxo: colUtxo,
    changeAddress: aliceAddr,
    nowMs: 1_700_000_000_000,
  });
  const signedR1 = await signBuiltRewardsTx(redeemed1.builtTx, [alice.privateKeyHex, ownerPairs[0].privateKeyHex]);
  assert.equal(redeemed1.pool.remaining, '30000000');
  assert.equal(redeemed1.payoutOutput.value.lovelace, 10_000_000n);
  assert.equal(redeemed1.poolOutput.value[`${created.script.policyId}${MARKER_NAME_HEX}`], 1n);
  assert.ok(signedR1.witnessSetHex.length > 0);

  // 2. Revoke Carol's unspent nullifier with owners [1, 2].
  const carolNullifier = computeNullifier(created.script.poolId, 'a2'.repeat(32), carol.keyHash);
  const ownerFeeUtxo = { txHash: '74'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 15_000_000n } };
  const revoked = await buildRevokeTx({
    script: created.script,
    currentPool: redeemed1.pool,
    poolUtxo: redeemed1.poolOutput,
    hash: carolNullifier,
    signerKeyHashes: [ownerPairs[1].keyHash, ownerPairs[2].keyHash],
    feeUtxos: [ownerFeeUtxo],
    collateralUtxo: colUtxo,
    changeAddress: owner0Addr,
  });
  await signBuiltRewardsTx(revoked.builtTx, [ownerPairs[1].privateKeyHex, ownerPairs[2].privateKeyHex, ownerPairs[0].privateKeyHex]);
  assert.equal(revoked.pool.remaining, '30000000');
  assert.deepEqual(revoked.pool.revokedHashes, [carolNullifier]);

  // 3. Exhaust remaining 30 ADA -> remaining reaches 0.
  const ev2 = 'a3'.repeat(32);
  const att2 = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: ev2, key: bob.keyHash, q: '30000000', expiry: '1850000000000' },
    attestor.privateKeyHex,
  );
  const bobFeeUtxo = { txHash: '75'.repeat(32), outputIndex: 0, address: bobAddr, value: { lovelace: 15_000_000n } };
  const redeemed2 = await buildRedeemTx({
    script: created.script,
    currentPool: revoked.pool,
    poolUtxo: revoked.poolOutput,
    attestation: { event: ev2, key: bob.keyHash, q: '30000000', expiry: '1850000000000', signature: att2.signature },
    feeUtxos: [bobFeeUtxo],
    collateralUtxo: colUtxo,
    changeAddress: bobAddr,
    nowMs: 1_700_000_100_000,
  });
  await signBuiltRewardsTx(redeemed2.builtTx, [bob.privateKeyHex, ownerPairs[0].privateKeyHex]);
  assert.equal(redeemed2.pool.remaining, '0');
  assert.equal(redeemed2.pool.usedHashes.length, 2);
  assert.equal(redeemed2.payoutOutput.value.lovelace, 30_000_000n);

  // 4. Close exhausted pool immediately (burns -1 WP2, recovers exact reserve to owners[0]).
  const closeFeeUtxo = { txHash: '76'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 15_000_000n } };
  const closed = await buildClosePoolTx({
    script: created.script,
    currentPool: redeemed2.pool,
    poolUtxo: redeemed2.poolOutput,
    signerKeyHashes: [ownerPairs[0].keyHash, ownerPairs[1].keyHash],
    feeUtxos: [closeFeeUtxo],
    collateralUtxo: colUtxo,
    changeAddress: owner0Addr,
  });
  await signBuiltRewardsTx(closed.builtTx, [ownerPairs[0].privateKeyHex, ownerPairs[1].privateKeyHex]);
  assert.equal(closed.pool, null);
  assert.equal(closed.recoveryOutput.address, owner0Addr);
  assert.equal(closed.recoveryOutput.value.lovelace, BigInt(created.pool.reserve));
});

test('C-V2-12 & C-BIZ-06: native-asset (USDM) pool partial redeem and post-expiry owner recovery', async () => {
  const { owners, pairs: ownerPairs } = makeSortedOwners(1, 1);
  const attestor = generateAttestorKeyPair();
  const alice = generateAttestorKeyPair();
  const ownerAddr = keyHashToEnterpriseAddress(ownerPairs[0].keyHash, 0);
  const aliceAddr = keyHashToEnterpriseAddress(alice.keyHash, 0);

  const seedUtxo = {
    txHash: '81'.repeat(32),
    outputIndex: 0,
    address: ownerAddr,
    value: { lovelace: 25_000_000n, [USDM_UNIT]: 1000n },
  };
  const colUtxo = { txHash: '82'.repeat(32), outputIndex: 0, address: ownerAddr, value: { lovelace: 10_000_000n } };

  const created = await buildCreatePoolTx({
    genesis: GENESIS_PREPROD,
    seedUtxo,
    owners,
    attestorVk: attestor.publicKeyHex,
    asset: USDM,
    remaining: '500',
    end: '1700001000000',
    fundingUtxos: [colUtxo],
    collateralUtxo: colUtxo,
    changeAddress: ownerAddr,
  });
  assert.equal(created.poolOutput.value[USDM_UNIT], 500n);
  assert.equal(created.changeOutputs[0].value[USDM_UNIT], 500n);

  const ev = 'b1'.repeat(32);
  const att = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: ev, key: alice.keyHash, q: '150', expiry: '1700000900000' },
    attestor.privateKeyHex,
  );
  const redeemed = await buildRedeemTx({
    script: created.script,
    currentPool: created.pool,
    poolUtxo: created.poolOutput,
    attestation: { event: ev, key: alice.keyHash, q: '150', expiry: '1700000900000', signature: att.signature },
    feeUtxos: [{ txHash: '83'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 10_000_000n } }],
    collateralUtxo: colUtxo,
    changeAddress: aliceAddr,
    nowMs: 1_700_000_000_000,
  });
  await signBuiltRewardsTx(redeemed.builtTx, [alice.privateKeyHex, ownerPairs[0].privateKeyHex]);
  assert.equal(redeemed.pool.remaining, '350');
  assert.equal(redeemed.payoutOutput.value[USDM_UNIT], 150n);
  assert.ok(redeemed.payoutOutput.value.lovelace >= 1_000_000n);

  // Close non-exhausted pool after pool.end -> recovers 350 USDM + reserve to owner[0].
  const closed = await buildClosePoolTx({
    script: created.script,
    currentPool: redeemed.pool,
    poolUtxo: redeemed.poolOutput,
    feeUtxos: [{ txHash: '84'.repeat(32), outputIndex: 0, address: ownerAddr, value: { lovelace: 10_000_000n } }],
    collateralUtxo: colUtxo,
    changeAddress: ownerAddr,
    nowMs: 1_700_001_005_000,
  });
  await signBuiltRewardsTx(closed.builtTx, [ownerPairs[0].privateKeyHex]);
  assert.equal(closed.recoveryOutput.value[USDM_UNIT], 350n);
  assert.equal(closed.recoveryOutput.value.lovelace, BigInt(created.pool.reserve));
});

test('C-INV-12: off-chain and direct Plutus V3 Scalus script denials for forgery, replay, revocation, expiry, conservation, and capacity', async () => {
  const { owners, pairs: ownerPairs } = makeSortedOwners(2, 2);
  const attestor = generateAttestorKeyPair();
  const wrongAttestor = generateAttestorKeyPair();
  const alice = generateAttestorKeyPair();
  const bob = generateAttestorKeyPair();

  const owner0Addr = keyHashToEnterpriseAddress(ownerPairs[0].keyHash, 0);
  const aliceAddr = keyHashToEnterpriseAddress(alice.keyHash, 0);
  const bobAddr = keyHashToEnterpriseAddress(bob.keyHash, 0);

  const seedUtxo = { txHash: '91'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 80_000_000n } };
  const colUtxo = { txHash: '92'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } };

  const created = await buildCreatePoolTx({
    genesis: GENESIS_PREPROD,
    seedUtxo,
    owners,
    attestorVk: attestor.publicKeyHex,
    asset: ADA,
    remaining: '20000000',
    end: '1700005000000',
    capacitySlots: 8,
    fundingUtxos: [colUtxo],
    collateralUtxo: colUtxo,
    changeAddress: owner0Addr,
  });

  const ev1 = 'c1'.repeat(32);
  const validAtt = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000' },
    attestor.privateKeyHex,
  );
  const feeUtxoAlice = { txHash: '93'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 15_000_000n } };

  // 1. Forged signature denied.
  const forgedAtt = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000' },
    wrongAttestor.privateKeyHex,
  );
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: forgedAtt.signature },
        feeUtxos: [feeUtxoAlice],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        nowMs: 1_700_000_000_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // 2. Wrong genesis domain denied.
  const wrongGenAtt = signAttestation(
    { genesis: GENESIS_ALT, poolId: created.script.poolId, event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000' },
    attestor.privateKeyHex,
  );
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: wrongGenAtt.signature },
        feeUtxos: [feeUtxoAlice],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        nowMs: 1_700_000_000_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // 3. Wrong beneficiary address denied.
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: validAtt.signature },
        payoutAddress: bobAddr,
        feeUtxos: [feeUtxoAlice],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        nowMs: 1_700_000_000_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // 4. Past expiry & past pool.end denied.
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: validAtt.signature },
        feeUtxos: [feeUtxoAlice],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        validFromMs: 1_700_004_001_000,
        validUntilMs: 1_700_004_010_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 5. Over-remaining q denied.
  const overAtt = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: 'c2'.repeat(32), key: alice.keyHash, q: '25000000', expiry: '1700004000000' },
    attestor.privateKeyHex,
  );
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        attestation: { event: 'c2'.repeat(32), key: alice.keyHash, q: '25000000', expiry: '1700004000000', signature: overAtt.signature },
        feeUtxos: [feeUtxoAlice],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        nowMs: 1_700_000_000_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 6. Early close before pool.end while remaining > 0 denied.
  await assert.rejects(
    () =>
      buildClosePoolTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        feeUtxos: [{ txHash: '94'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: owner0Addr,
        nowMs: 1_700_001_000_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 7. Insufficient owner threshold on revoke denied.
  const revHash = computeNullifier(created.script.poolId, 'c3'.repeat(32), bob.keyHash);
  await assert.rejects(
    () =>
      buildRevokeTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        hash: revHash,
        signerKeyHashes: [ownerPairs[0].keyHash],
        feeUtxos: [{ txHash: '94'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: owner0Addr,
      }),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // 8. Reserve below minCoin rejected before tx build.
  await assert.rejects(
    () =>
      buildCreatePoolTx({
        genesis: GENESIS_PREPROD,
        seedUtxo,
        owners,
        attestorVk: attestor.publicKeyHex,
        asset: ADA,
        remaining: '10000000',
        end: '1700005000000',
        reserve: '500000',
        fundingUtxos: [colUtxo],
        collateralUtxo: colUtxo,
        changeAddress: owner0Addr,
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 9. Non-ADA external fee UTxO rejected.
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: created.pool,
        poolUtxo: created.poolOutput,
        attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: validAtt.signature },
        feeUtxos: [{ txHash: '95'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 10_000_000n, [USDM_UNIT]: 10n } }],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        nowMs: 1_700_000_000_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // Execute valid redeem1 + revoke, then verify duplicate replay & revoked nullifier denials.
  const redeemed1 = await buildRedeemTx({
    script: created.script,
    currentPool: created.pool,
    poolUtxo: created.poolOutput,
    attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: validAtt.signature },
    feeUtxos: [feeUtxoAlice],
    collateralUtxo: colUtxo,
    changeAddress: aliceAddr,
    nowMs: 1_700_000_000_000,
  });

  // Duplicate nullifier replay denied.
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: redeemed1.pool,
        poolUtxo: redeemed1.poolOutput,
        attestation: { event: ev1, key: alice.keyHash, q: '5000000', expiry: '1700004000000', signature: validAtt.signature },
        feeUtxos: [feeUtxoAlice],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        nowMs: 1_700_000_010_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'CONFLICT',
  );

  // Revoke already-used nullifier denied.
  await assert.rejects(
    () =>
      buildRevokeTx({
        script: created.script,
        currentPool: redeemed1.pool,
        poolUtxo: redeemed1.poolOutput,
        hash: validAtt.nullifier,
        feeUtxos: [{ txHash: '96'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: owner0Addr,
      }),
    (err) => err instanceof RewardsError && err.code === 'CONFLICT',
  );

  // Revoke Bob's nullifier, then deny Bob's redeem.
  const evBob = 'c4'.repeat(32);
  const bobAtt = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: evBob, key: bob.keyHash, q: '5000000', expiry: '1700004000000' },
    attestor.privateKeyHex,
  );
  const revokedBob = await buildRevokeTx({
    script: created.script,
    currentPool: redeemed1.pool,
    poolUtxo: redeemed1.poolOutput,
    hash: bobAtt.nullifier,
    feeUtxos: [{ txHash: '97'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } }],
    collateralUtxo: colUtxo,
    changeAddress: owner0Addr,
  });
  await assert.rejects(
    () =>
      buildRedeemTx({
        script: created.script,
        currentPool: revokedBob.pool,
        poolUtxo: revokedBob.poolOutput,
        attestation: { event: evBob, key: bob.keyHash, q: '5000000', expiry: '1700004000000', signature: bobAtt.signature },
        feeUtxos: [{ txHash: '98'.repeat(32), outputIndex: 0, address: bobAddr, value: { lovelace: 10_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: bobAddr,
        nowMs: 1_700_000_020_000,
      }),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 10. Capacity limit (MAX_REWARD_SLOTS = 32): 33rd transition denied.
  const fullUsed = [];
  for (let i = 0; i < MAX_REWARD_SLOTS; i += 1) {
    fullUsed.push(`${i.toString(16).padStart(2, '0')}${'dd'.repeat(31)}`);
  }
  const fullPool = {
    ...created.pool,
    remaining: '5000000',
    usedHashes: fullUsed,
  };
  const rewardsPort = createRewards({
    genesis: GENESIS_PREPROD,
    attestorKeys: [attestor.publicKeyHex],
  });
  const capAtt = signAttestation(
    { genesis: GENESIS_PREPROD, poolId: created.script.poolId, event: 'c9'.repeat(32), key: alice.keyHash, q: '1000000', expiry: '1700004000000' },
    attestor.privateKeyHex,
  );
  await assert.rejects(
    () =>
      rewardsPort.derive(
        fullPool,
        { name: 'Redeem', event: 'c9'.repeat(32), key: alice.keyHash, q: '1000000', expiry: '1700004000000', signature: capAtt.signature },
        '1700000000000',
        '1700000100000',
      ),
    (err) => err instanceof RewardsError && err.code === 'POLICY',
  );

  // 11. Direct Plutus V3 OfflineEvaluatorScalus denials bypassing off-chain guards!
  const rawBuilder = () =>
    new TxBuilder({
      network: 'preprod',
      params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [
        [...DEFAULT_V1_COST_MODEL_LIST],
        [...DEFAULT_V2_COST_MODEL_LIST],
        [...DEFAULT_V3_COST_MODEL_LIST],
      ],
    });

  // 11a. Tampered Redeem datum keeping remaining unchanged (attempts asset theft).
  const stolenPool = {
    ...redeemed1.pool,
    remaining: created.pool.remaining,
  };
  await assert.rejects(
    () =>
      rawBuilder().build(
        [
          spend.plutus({
            utxo: created.poolOutput,
            script: { version: 'V3', code: created.script.scriptCode },
            redeemer: {
              data: {
                type: 'CBOR',
                content: encodeReward({
                  name: 'Redeem',
                  event: ev1,
                  key: alice.keyHash,
                  q: '5000000',
                  expiry: '1700004000000',
                  signature: validAtt.signature,
                }),
              },
            },
          }),
          spend.pubKey({ utxo: feeUtxoAlice }),
          collateral({ utxo: colUtxo }),
          output({
            address: created.script.scriptAddress,
            value: {
              lovelace: BigInt(created.pool.reserve) + BigInt(created.pool.remaining) - 5_000_000n,
              [`${created.script.policyId}${MARKER_NAME_HEX}`]: 1n,
            },
            datum: { type: 'inline', data: { type: 'CBOR', content: encodePool(stolenPool) } },
          }),
          output({ address: aliceAddr, value: { lovelace: 5_000_000n } }),
          validity({ from: 1_700_000_000_000, until: 1_700_000_060_000 }),
          guard.pubKey({ keyHash: alice.keyHash }),
        ],
        { payer: { changeAddress: aliceAddr, utxos: [] }, topUpCollateral: false },
      ),
    (err) => err instanceof Error,
  );

  // 11b. Direct Scalus Close stealing recovery funds to attacker address instead of owners.keys[0].
  await assert.rejects(
    () =>
      rawBuilder().build(
        [
          spend.plutus({
            utxo: created.poolOutput,
            script: { version: 'V3', code: created.script.scriptCode },
            redeemer: { data: { type: 'CBOR', content: encodeReward({ name: 'Close' }) } },
          }),
          mint.plutus({
            script: { version: 'V3', code: created.script.scriptCode },
            assets: { [MARKER_NAME_HEX]: -1n },
            redeemer: { data: { type: 'CBOR', content: encodeMintAction('BurnPool') } },
          }),
          spend.pubKey({ utxo: { txHash: '99'.repeat(32), outputIndex: 0, address: owner0Addr, value: { lovelace: 10_000_000n } } }),
          collateral({ utxo: colUtxo }),
          output({
            address: bobAddr,
            value: { lovelace: BigInt(created.pool.reserve) + BigInt(created.pool.remaining) },
          }),
          validity({ from: 1_700_005_005_000, until: 1_700_005_060_000 }),
          guard.pubKey({ keyHash: ownerPairs[0].keyHash }),
          guard.pubKey({ keyHash: ownerPairs[1].keyHash }),
        ],
        { payer: { changeAddress: owner0Addr, utxos: [] }, topUpCollateral: false },
      ),
    (err) => err instanceof Error,
  );
});

test('C-V2-12, C-BIZ-06 & C-INV-12: M09-prep live treasury bridge, budget pool cap, expense attribution, HTTP reports, and SQL audit', async () => {
  const clock = makeClock();
  const capturedSql = [];
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp-m11-org-'));
  const db = createSqlitePgDriver({
    path: join(tmpDir, 'rewards-org.sqlite'),
    migrationsDir: DB_DIR,
    clock: () => Number(clock()),
    onSql: (sql, params) => capturedSql.push({ sql, params }),
  });

  const allocateBuilder = createCampaignAllocateBuilder();
  const httpServer = createTreasuryHttpServer({
    db,
    credentialPepper: TEST_PEPPER,
    cursorKey: TEST_CURSOR_KEY,
    sessionKey: TEST_SESSION_KEY,
    internalKey: TEST_INTERNAL_KEY,
    clock,
    executionDeps: {
      clock,
      allocateBuilder,
      engine: {
        async read() {
          return makeVaultReadState('100000000');
        },
        async build() {
          throw new Error('unused');
        },
        async submit() {
          return TX_ALLOC_1;
        },
        async observe() {
          return { slot: '300', block: BLOCK_1 };
        },
      },
    },
  });

  let srv;
  try {
    srv = await httpServer.listen(0, '127.0.0.1');
    const treasury = createTreasuryService({
      db,
      cursorKey: TEST_CURSOR_KEY,
      clock,
      executionDeps: {
        clock,
        allocateBuilder,
        engine: {
          async read() {
            return makeVaultReadState('100000000');
          },
          async build() {
            throw new Error('unused');
          },
          async submit() {
            return TX_ALLOC_1;
          },
          async observe() {
            return { slot: '300', block: BLOCK_1 };
          },
        },
      },
    });

    const ownerUserId = randomUUID();
    const taUserId = randomUUID();
    const auditorUserId = randomUUID();
    const foreignUserId = randomUUID();

    const { owners, pairs: ownerPairs } = makeSortedOwners(2, 2);
    const accMain = ownerPairs[0].keyHash;
    const ownerAddr = keyHashToEnterpriseAddress(accMain, 0);
    const attestor = generateAttestorKeyPair();
    const alice = generateAttestorKeyPair();
    const bob = generateAttestorKeyPair();
    const carol = generateAttestorKeyPair();
    const aliceAddr = keyHashToEnterpriseAddress(alice.keyHash, 0);
    const bobAddr = keyHashToEnterpriseAddress(bob.keyHash, 0);

    const { org } = await enrollOrg(db, { name: 'WarpPact Growth Org', network: GENESIS_PREPROD }, ownerUserId);
    const tenant = { org, network: GENESIS_PREPROD };
    const { org: foreignOrg } = await enrollOrg(db, { name: 'Foreign Org', network: GENESIS_PREPROD }, foreignUserId);
    const foreignTenant = { org: foreignOrg, network: GENESIS_PREPROD };

    await addMember(db, tenant, ownerUserId, { userId: taUserId, role: 'treasury_admin' });
    await addMember(db, tenant, ownerUserId, { userId: auditorUserId, role: 'auditor' });

    await registerVault(db, tenant, ownerUserId, { account: accMain, type: 'treasury', manifest: { label: 'Campaign Main' } });
    await registerVault(db, tenant, ownerUserId, { account: ACC_CHILD, type: 'child', manifest: { label: 'Growth Ops' } });
    await registerVault(db, foreignTenant, foreignUserId, { account: ACC_FOREIGN, type: 'treasury', manifest: { label: 'Foreign Vault' } });

    await advanceCanonicalBlock(db, { network: GENESIS_PREPROD, slot: '300', block: BLOCK_1, parent: BLOCK_0 });
    await recordJournalLegs(db, tenant, ownerUserId, [
      {
        account: accMain,
        tx: TX_FUND,
        outputIndex: '0',
        asset: ADA,
        leg: 'principal',
        block: BLOCK_1,
        q: '100000000',
        direction: 'credit',
        category: 'fund',
      },
    ]);

    await treasury.upsertDepartment(tenant, taUserId, {
      id: 'growth',
      name: 'Growth Campaigns',
      costCenter: 'CC-GROWTH',
      account: ACC_CHILD,
      parentAccount: accMain,
    });
    await treasury.upsertBudgetPool(tenant, taUserId, {
      id: 'growth-ada',
      account: accMain,
      departmentId: 'growth',
      asset: ADA,
      allocatedCap: '50000000',
    });

    // Verify AllocateBuilder produces deterministic Draft when paired with TreasuryService allocation flow.
    const allocIdemp = randomUUID();
    const reservedAlloc = await treasury.requestAllocation(tenant, taUserId, accMain, {
      idempotencyKey: allocIdemp,
      child: ACC_CHILD,
      asset: ADA,
      q: '10000000',
      ref: REF_ALLOC,
      departmentId: 'growth',
      poolId: 'growth-ada',
    });
    assert.equal(reservedAlloc.allocation.status, 'reserved');
    const draft = await allocateBuilder.buildAllocate(
      makeVaultReadState('100000000'),
      {
        name: 'Allocate',
        targetAddress: `60${ACC_CHILD}`,
        datumHash: 'aa'.repeat(32),
        asset: ADA,
        q: '10000000',
      },
      ACC_CHILD,
    );
    assert.match(draft.bodyHash, /^[0-9a-f]{64}$/);
    await treasury.cancelAllocation(tenant, ownerUserId, accMain, allocIdemp);

    const bridge = createRewardsOrganizationBridge({
      db,
      treasuryService: treasury,
      genesis: GENESIS_PREPROD,
      network: 'preprod',
      attestorKeys: [attestor.publicKeyHex],
      clock,
    });

    const seedUtxo = { txHash: 'a5'.repeat(32), outputIndex: 0, address: ownerAddr, value: { lovelace: 90_000_000n } };
    const colUtxo = { txHash: 'a6'.repeat(32), outputIndex: 0, address: ownerAddr, value: { lovelace: 10_000_000n } };

    // RBAC denial: auditor cannot create campaign pool.
    await assert.rejects(
      () =>
        bridge.createCampaignPool(tenant, auditorUserId, {
          account: accMain,
          owners,
          attestorVk: attestor.publicKeyHex,
          asset: ADA,
          remaining: '40000000',
          end: '1700005000000',
          budgetPoolId: 'growth-ada',
          chain: { seedUtxo, fundingUtxos: [colUtxo], collateralUtxo: colUtxo, changeAddress: ownerAddr, block: BLOCK_1, slot: '300' },
        }),
      (err) => err instanceof RewardsError && err.code === 'SCOPE',
    );

    // BudgetPool cap denial: 60 ADA > 50 ADA allocatedCap.
    await assert.rejects(
      () =>
        bridge.createCampaignPool(tenant, taUserId, {
          account: accMain,
          owners,
          attestorVk: attestor.publicKeyHex,
          asset: ADA,
          remaining: '60000000',
          end: '1700005000000',
          budgetPoolId: 'growth-ada',
          chain: { seedUtxo, fundingUtxos: [colUtxo], collateralUtxo: colUtxo, changeAddress: ownerAddr, block: BLOCK_1, slot: '300' },
        }),
      (err) => err instanceof RewardsError && err.code === 'POLICY',
    );

    // 1. Create & fund 40 ADA campaign pool tied to budgetPoolId + Plutus V3 chain build.
    const campRes = await bridge.createCampaignPool(tenant, taUserId, {
      account: accMain,
      owners,
      attestorVk: attestor.publicKeyHex,
      asset: ADA,
      remaining: '40000000',
      end: '1700005000000',
      capacitySlots: 8,
      budgetPoolId: 'growth-ada',
      chain: {
        seedUtxo,
        fundingUtxos: [colUtxo],
        collateralUtxo: colUtxo,
        changeAddress: ownerAddr,
        block: BLOCK_1,
        slot: '300',
      },
    });
    const script = campRes.builtTx.script;
    const poolId = campRes.campaign.pool.id;
    const reserveBig = BigInt(campRes.campaign.pool.reserve);
    assert.equal(campRes.campaign.metadata.status, 'active');
    assert.equal(campRes.campaign.metadata.departmentId, 'growth');

    const availAfterCreate = await treasury.getAvailableTreasury(tenant, taUserId, accMain, ADA);
    assert.equal(availAfterCreate.confirmedLocked, String(40_000_000n + reserveBig));
    assert.equal(availAfterCreate.availableUnallocated, String(100_000_000n - 40_000_000n - reserveBig));

    // Over-available vault denial: 70 ADA requested when <= 60 ADA remains free.
    await assert.rejects(
      () =>
        bridge.createCampaignPool(tenant, taUserId, {
          account: accMain,
          owners,
          attestorVk: attestor.publicKeyHex,
          asset: ADA,
          remaining: '70000000',
          end: '1700005000000',
          settlement: { txHash: 'f1'.repeat(32), outputIndex: 0, block: BLOCK_1, slot: '300' },
        }),
      (err) => err instanceof RewardsError && err.code === 'POLICY',
    );

    // 2. Redeem Claim #1 (10 ADA) + Plutus V3 Redeem + expense attribution + projected operation!
    const ev1 = 'd1'.repeat(32);
    const att1 = bridge.issueCampaignAttestation({
      poolId,
      event: ev1,
      key: alice.keyHash,
      q: '10000000',
      expiry: '1700004000000',
      privateKeyHex: attestor.privateKeyHex,
    });
    const op1Id = randomUUID();
    const claim1 = await bridge.redeemCampaignReward(tenant, ownerUserId, {
      account: accMain,
      poolId,
      attestation: { event: ev1, key: alice.keyHash, q: '10000000', expiry: '1700004000000', signature: att1.signature },
      nowMs: 1_700_000_000_000n,
      chain: {
        script,
        poolUtxo: campRes.builtTx.poolOutput,
        feeUtxos: [{ txHash: 'a7'.repeat(32), outputIndex: 0, address: aliceAddr, value: { lovelace: 15_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: aliceAddr,
        block: BLOCK_2,
        slot: '301',
        parentBlock: BLOCK_1,
      },
      attributeExpense: {
        opId: op1Id,
        category: 'campaign_reward',
        merchant: MERCHANT_HASH,
        description: 'Campaign milestone payout Alice',
      },
      projectOperation: {
        op: {
          id: op1Id,
          status: 'confirmed',
          tx: null,
          delivery: 'delivered',
          receiptId: null,
        },
      },
    });
    assert.equal(claim1.campaign.pool.remaining, '30000000');
    assert.ok(claim1.expenseId);

    // Duplicate claim replay denied at DB/bridge boundary without altering campaign state.
    await assert.rejects(
      () =>
        bridge.redeemCampaignReward(tenant, ownerUserId, {
          account: accMain,
          poolId,
          attestation: { event: ev1, key: alice.keyHash, q: '10000000', expiry: '1700004000000', signature: att1.signature },
          nowMs: 1_700_000_010_000n,
          settlement: { txHash: 'd9'.repeat(32), outputIndex: 0, block: BLOCK_2, slot: '301' },
        }),
      (err) => err instanceof RewardsError && err.code === 'CONFLICT',
    );

    // 3. Revoke Carol's nullifier + Plutus V3 Revoke; verify subsequent claim attempt denied.
    const carolNull = computeNullifier(poolId, 'd2'.repeat(32), carol.keyHash);
    const revoked = await bridge.revokeCampaignNullifier(tenant, taUserId, {
      account: accMain,
      poolId,
      hash: carolNull,
      chain: {
        script,
        poolUtxo: claim1.builtTx.poolOutput,
        feeUtxos: [{ txHash: 'a8'.repeat(32), outputIndex: 0, address: ownerAddr, value: { lovelace: 15_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: ownerAddr,
      },
    });
    assert.deepEqual(revoked.campaign.pool.revokedHashes, [carolNull]);

    const carolAtt = bridge.issueCampaignAttestation({
      poolId,
      event: 'd2'.repeat(32),
      key: carol.keyHash,
      q: '5000000',
      expiry: '1700004000000',
      privateKeyHex: attestor.privateKeyHex,
    });
    await assert.rejects(
      () =>
        bridge.redeemCampaignReward(tenant, null, {
          account: accMain,
          poolId,
          attestation: { event: 'd2'.repeat(32), key: carol.keyHash, q: '5000000', expiry: '1700004000000', signature: carolAtt.signature },
          nowMs: 1_700_000_020_000n,
          settlement: { txHash: 'da'.repeat(32), outputIndex: 0, block: BLOCK_2, slot: '301' },
        }),
      (err) => err instanceof RewardsError && err.code === 'POLICY',
    );

    // 4. Redeem Claim #2 (15 ADA) leaving 15 ADA unspent.
    const ev2 = 'd3'.repeat(32);
    const att2 = bridge.issueCampaignAttestation({
      poolId,
      event: ev2,
      key: bob.keyHash,
      q: '15000000',
      expiry: '1700004000000',
      privateKeyHex: attestor.privateKeyHex,
    });
    const claim2 = await bridge.redeemCampaignReward(tenant, taUserId, {
      account: accMain,
      poolId,
      attestation: { event: ev2, key: bob.keyHash, q: '15000000', expiry: '1700004000000', signature: att2.signature },
      nowMs: 1_700_000_030_000n,
      chain: {
        script,
        poolUtxo: revoked.builtTx.poolOutput,
        feeUtxos: [{ txHash: 'a9'.repeat(32), outputIndex: 0, address: bobAddr, value: { lovelace: 15_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: bobAddr,
        block: BLOCK_3,
        slot: '302',
        parentBlock: BLOCK_2,
      },
    });
    assert.equal(claim2.campaign.pool.remaining, '15000000');

    // 5. Close pool after pool.end -> recover unspent 15 ADA + reserve back to vault!
    const closed = await bridge.closeCampaignPool(tenant, ownerUserId, {
      account: accMain,
      poolId,
      recoveryDestination: 'vault',
      nowMs: 1_700_005_010_000n,
      chain: {
        script,
        poolUtxo: claim2.builtTx.poolOutput,
        feeUtxos: [{ txHash: 'aa'.repeat(32), outputIndex: 0, address: ownerAddr, value: { lovelace: 15_000_000n } }],
        collateralUtxo: colUtxo,
        changeAddress: ownerAddr,
        block: BLOCK_4,
        slot: '303',
        parentBlock: BLOCK_3,
      },
    });
    assert.equal(closed.recoveredRemaining, '15000000');
    assert.equal(closed.recoveredReserve, String(reserveBig));
    assert.equal(closed.campaign.metadata.status, 'closed');

    // Double close denied.
    await assert.rejects(
      () =>
        bridge.closeCampaignPool(tenant, ownerUserId, {
          account: accMain,
          poolId,
          settlement: { txHash: 'db'.repeat(32), outputIndex: 0, block: BLOCK_4, slot: '303' },
        }),
      (err) => err instanceof RewardsError && err.code === 'CONFLICT',
    );

    // 6. Verify exact campaign conservation & M09-prep accounting/reports/HTTP parity!
    const conservation = await bridge.verifyCampaignConservation(tenant, ownerUserId, accMain, poolId);
    assert.equal(conservation.conserved, true);
    assert.equal(conservation.initialRemaining, '40000000');
    assert.equal(conservation.claimedTotal, '25000000');
    assert.equal(conservation.claimRowsSum, '25000000');
    assert.equal(conservation.currentRemaining, '0');
    assert.equal(conservation.recoveredRemaining, '15000000');
    assert.equal(conservation.claimCount, 2);
    assert.equal(conservation.usedHashesCount, 2);
    assert.equal(conservation.revokedHashesCount, 1);

    const claims = await bridge.listCampaignClaims(tenant, auditorUserId, accMain, poolId);
    assert.equal(claims.length, 2);
    const listedPools = await bridge.listCampaignPools(tenant, auditorUserId, { account: accMain, status: 'closed' });
    assert.equal(listedPools.length, 1);

    // Vault started with 100 ADA, 25 ADA claimed -> exact 75 ADA free, 0 locked!
    const finalAvail = await treasury.getAvailableTreasury(tenant, ownerUserId, accMain, ADA);
    assert.equal(finalAvail.confirmedLocked, '0');
    assert.equal(finalAvail.availableUnallocated, '75000000');

    const netAudit = await treasury.verifyInternalNetZero(tenant, ownerUserId);
    assert.equal(netAudit.balanced, true);

    const report = await treasury.generateReport(tenant, ownerUserId, { account: accMain });
    const adaAssetRow = report.summary.byAsset.find((a) => a.asset.policy === '');
    assert.ok(adaAssetRow);
    assert.equal(adaAssetRow.funded, '100000000');
    assert.equal(adaAssetRow.locked, '0');
    assert.equal(adaAssetRow.netCanonicalBalance, '75000000');

    // Cross-tenant isolation: foreign org cannot read or touch campaign.
    await assert.rejects(
      () => bridge.getCampaignPool(foreignTenant, foreignUserId, accMain, poolId),
      (err) => err instanceof RewardsError && err.code === 'ABSENT',
    );
    await assert.rejects(
      () => bridge.getCampaignPool(foreignTenant, foreignUserId, ACC_FOREIGN, poolId),
      (err) => err instanceof RewardsError && err.code === 'ABSENT',
    );

    // Query live M09 HTTP endpoints.
    const ownerTok = issueHumanToken(TEST_SESSION_KEY, ownerUserId, String(clock() + 3_600_000n));
    const httpAvail = await httpJson(
      `${srv.url}/v2/${GENESIS_PREPROD}/orgs/${org}/vaults/${accMain}/treasury/available`,
      'GET',
      ownerTok,
    );
    assert.equal(httpAvail.status, 200);
    assert.equal(httpAvail.json.availableUnallocated, '75000000');

    const httpCsv = await httpJson(
      `${srv.url}/v2/${GENESIS_PREPROD}/orgs/${org}/treasury/reports?format=csv&account=${accMain}`,
      'GET',
      ownerTok,
    );
    assert.equal(httpCsv.status, 200);
    assert.ok(httpCsv.text.includes('camp_claim:'));

    // Verify submitter wrapper forwards clean config & errors without live provider.
    const submitter = createRewardsChainSubmitter({ network: 'preprod' });
    await assert.rejects(
      () => submitter.submitSignedTx('80'),
      (err) => err instanceof RewardsError && err.code === 'POLICY',
    );

    // Every captured SQL query executed by org + rewards must pass parameterized PG parity.
    assert.ok(capturedSql.length >= 20);
    for (const entry of capturedSql) {
      assertPgParameterizedSql(entry.sql, entry.params);
    }
  } finally {
    if (srv) await srv.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
