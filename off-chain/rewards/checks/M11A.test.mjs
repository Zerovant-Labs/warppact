import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as v2 from '@warppact/contracts-v2';
import {
  MARKER_NAME_HEX,
  MAX_REWARD_SLOTS,
  MAX_UINT,
  MINT_CONSTRUCTORS,
  REWARD_CONSTRUCTORS,
  RewardsError,
  blake2b224Hex,
  blake2b256Hex,
  computeNullifier,
  createRewards,
  decodeMintAction,
  decodePool,
  decodeReward,
  deriveAttestorKeyHash,
  encodeAttestationMessageHex,
  encodeMintAction,
  encodePool,
  encodeReward,
  generateAttestorKeyPair,
  isWellFormedPool,
  poolDatumHash,
  poolIdFromPolicy,
  publicKeyFromPrivateKey,
  signAttestation,
  verifyAttestation,
} from '../src/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');
const onChainDir = path.join(repoRoot, 'on-chain');
const rewardsSrcDir = path.resolve(__dirname, '../src');
const tscEntry = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

const GENESIS = '99'.repeat(32);
const OTHER_GENESIS = '88'.repeat(32);
const POLICY_ID = 'aa'.repeat(28);
const POOL_ID = poolIdFromPolicy(POLICY_ID);
const OWNER_1 = '11'.repeat(28);
const OWNER_2 = '33'.repeat(28);
const OWNER_3 = '55'.repeat(28);
const BEN_KEY_1 = '22'.repeat(28);
const BEN_KEY_2 = '44'.repeat(28);
const EVENT_1 = 'cc'.repeat(32);
const EVENT_2 = 'dd'.repeat(32);
const EVENT_3 = 'ee'.repeat(32);
const USDM_ASSET = { policy: 'bb'.repeat(28), name: '5553444d' };
const ADA_ASSET = { policy: '', name: '' };

// Deterministic synthetic test seed (not a production key) matching rewards.ak golden vectors.
const GOLDEN_SEED = '42'.repeat(32);
const GOLDEN_VK = '2152f8d19b791d24453242e15f2eab6cb7cffa7b6a5ed30097960e069881db12';
const GOLDEN_KH = '93c191b1094746961f6f00fba27f3d8eff6a66490baf806d4e179fd8';
const GOLDEN_MSG_CBOR =
  '9f582099999999999999999999999999999999999999999999999999999999999999995820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa000000005820cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc581c222222222222222222222222222222222222222222222222222222220a1a004c4b40ff';
const GOLDEN_SIG =
  'ef091cf3ba1cc358388ee7f1d1be625f98b6cd2ef7a37131c5f2fad4a566cb7aaf5b7ad119c44d3b8b4615ee0379db49c288e019cf34239d93a0e6cc02d77c0f';
const GOLDEN_NULLIFIER = 'b7f923bfc0107b826d0a4ec0ea1c5cc3583210cc1b231691a448c3b66a0d1343';

function makePool(overrides = {}) {
  return {
    id: POOL_ID,
    owners: { threshold: '2', keys: [OWNER_1, OWNER_2, OWNER_3] },
    attestorKey: GOLDEN_KH,
    asset: ADA_ASSET,
    remaining: '40',
    end: '10000000',
    usedHashes: [],
    revokedHashes: [],
    reserve: '2000000',
    ...overrides,
  };
}

function makeSyntheticHashes(count) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(blake2b256Hex(Uint8Array.from([i & 0xff, (i >> 8) & 0xff])));
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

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

test('C-V2-12: Aiken v2/rewards checks and Plutus V3 blueprint pass with zero warnings', () => {
  const checkRes = runAiken(['check', '-m', 'v2/rewards']);
  const report = JSON.parse(checkRes.stdout);
  assert.equal(report.summary.total, 36);
  assert.equal(report.summary.passed, 36);
  assert.equal(report.summary.failed, 0);
  assert.match(checkRes.stderr, /Summary\s+36 checks,\s*0 errors,\s*0 warnings/);

  runAiken(['build']);
  const plutus = JSON.parse(readFileSync(path.join(onChainDir, 'plutus.json'), 'utf8'));
  const rewardValidators = plutus.validators.filter((v) => v.title.startsWith('v2/rewards.rewards.'));
  assert.equal(rewardValidators.length, 3);
  const hashes = new Set(rewardValidators.map((v) => v.hash));
  assert.equal(hashes.size, 1);
  for (const v of rewardValidators) {
    assert.deepEqual(
      v.parameters.map((p) => p.title),
      ['genesis32', 'seed', 'attestor_vk'],
    );
  }
  const rewardDef = plutus.definitions['v2/rewards/Reward'];
  assert.ok(rewardDef);
  assert.deepEqual(
    rewardDef.anyOf.map((c) => ({ title: c.title, index: c.index })),
    [
      { title: 'Redeem', index: 0 },
      { title: 'Revoke', index: 1 },
      { title: 'Close', index: 2 },
    ],
  );
  assert.equal(MARKER_NAME_HEX, '575032');
});

test('C-V2-12: strict TypeScript compilation under tsc NodeNext passes for all off-chain/rewards modules', () => {
  const tsFiles = readdirSync(rewardsSrcDir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => path.join(rewardsSrcDir, f));
  assert.equal(tsFiles.length, 5);

  execFileSync(
    process.execPath,
    [
      tscEntry,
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

test('C-V2-12: Ed25519 attestation signer/verifier and Blake2b256 nullifier match Aiken CBOR vectors verbatim', () => {
  assert.equal(publicKeyFromPrivateKey(GOLDEN_SEED), GOLDEN_VK);
  assert.equal(deriveAttestorKeyHash(GOLDEN_VK), GOLDEN_KH);
  assert.equal(blake2b224Hex(Buffer.from(GOLDEN_VK, 'hex')), GOLDEN_KH);

  const fields = {
    genesis: GENESIS,
    poolId: POOL_ID,
    event: EVENT_1,
    key: BEN_KEY_1,
    q: '10',
    expiry: '5000000',
  };
  assert.equal(encodeAttestationMessageHex(fields), GOLDEN_MSG_CBOR);
  assert.equal(computeNullifier(POOL_ID, EVENT_1, BEN_KEY_1), GOLDEN_NULLIFIER);

  const signed = signAttestation(fields, GOLDEN_SEED);
  assert.equal(signed.signature, GOLDEN_SIG);
  assert.equal(signed.messageHex, GOLDEN_MSG_CBOR);
  assert.equal(signed.nullifier, GOLDEN_NULLIFIER);
  assert.equal(signed.publicKey, GOLDEN_VK);
  assert.equal(signed.attestorKey, GOLDEN_KH);
  assert.equal(verifyAttestation(signed, GOLDEN_VK), true);

  // Runtime generated Ed25519 keypair roundtrip
  const kp = generateAttestorKeyPair();
  assert.equal(kp.keyHash, deriveAttestorKeyHash(kp.publicKeyHex));
  const rtSigned = signAttestation({ ...fields, key: BEN_KEY_2, q: '12345' }, kp.privateKeyHex);
  assert.equal(verifyAttestation(rtSigned, kp.publicKeyHex), true);
  assert.equal(verifyAttestation(rtSigned, GOLDEN_VK), false);
  assert.equal(verifyAttestation({ ...rtSigned, q: '12346' }, kp.publicKeyHex), false);
  assert.equal(verifyAttestation({ ...rtSigned, signature: '00'.repeat(32) }, kp.publicKeyHex), false);
});

test('C-V2-12: Pool, Reward, and MintAction Plutus CBOR codecs roundtrip and reject malformed inputs', () => {
  const richPool = makePool({
    asset: USDM_ASSET,
    remaining: '30',
    usedHashes: [GOLDEN_NULLIFIER],
    revokedHashes: ['dd'.repeat(32)],
  });
  const poolHex = encodePool(richPool);
  const expectedRichPoolHex =
    'd8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00000000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c33333333333333333333333333333333333333333333333333333333581c55555555555555555555555555555555555555555555555555555555ffff581c93c191b1094746961f6f00fba27f3d8eff6a66490baf806d4e179fd8d8799f581cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb445553444dff181e1a009896809f5820b7f923bfc0107b826d0a4ec0ea1c5cc3583210cc1b231691a448c3b66a0d1343ff9f5820ddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddff1a001e8480ff';
  assert.equal(poolHex, expectedRichPoolHex);
  assert.deepEqual(decodePool(poolHex), richPool);
  assert.equal(v2.encode(v2.pool, decodePool(poolHex)), v2.encode(v2.pool, richPool));
  assert.match(poolDatumHash(richPool), /^[a-f0-9]{64}$/);

  const redeemAct = {
    name: 'Redeem',
    event: EVENT_1,
    key: BEN_KEY_1,
    q: '10',
    expiry: '5000000',
    signature: GOLDEN_SIG,
  };
  const revokeAct = { name: 'Revoke', hash: GOLDEN_NULLIFIER };
  const closeAct = { name: 'Close' };

  assert.equal(REWARD_CONSTRUCTORS.Redeem, 0);
  assert.equal(REWARD_CONSTRUCTORS.Revoke, 1);
  assert.equal(REWARD_CONSTRUCTORS.Close, 2);
  assert.equal(MINT_CONSTRUCTORS.CreatePool, 0);
  assert.equal(MINT_CONSTRUCTORS.BurnPool, 1);

  assert.deepEqual(decodeReward(encodeReward(redeemAct)), redeemAct);
  assert.deepEqual(decodeReward(encodeReward(revokeAct)), revokeAct);
  assert.deepEqual(decodeReward(encodeReward(closeAct)), closeAct);
  assert.equal(encodeReward(closeAct), 'd87b80');
  assert.equal(decodeMintAction(encodeMintAction('CreatePool')), 'CreatePool');
  assert.equal(decodeMintAction(encodeMintAction('BurnPool')), 'BurnPool');

  // Negative codec rejections
  assert.throws(() => decodePool(`${poolHex}00`), RewardsError);
  assert.throws(() => decodePool(poolHex.slice(0, -4)), RewardsError);
  assert.throws(() => decodePool(poolHex.toUpperCase()), RewardsError);
  assert.throws(() => decodeReward('d87c80'), RewardsError);
  assert.throws(() => decodeMintAction('d87b80'), RewardsError);
  assert.equal(isWellFormedPool(makePool({ usedHashes: [EVENT_2, EVENT_1] })), false);
  assert.equal(isWellFormedPool(makePool({ usedHashes: [EVENT_1], revokedHashes: [EVENT_1] })), false);
  assert.equal(isWellFormedPool(makePool({ remaining: MAX_UINT.toString(), reserve: '1' })), false);
  assert.equal(isWellFormedPool(makePool({ usedHashes: makeSyntheticHashes(33) })), false);
  assert.throws(() => encodePool(makePool({ owners: { threshold: '2', keys: [OWNER_2, OWNER_1] } })), RewardsError);
});

test('C-BIZ-06: full attest, redeem (10 from 40 leaves 30), revoke, exhaust, and close recovery lifecycle', async () => {
  const kp = generateAttestorKeyPair();
  const rewards = createRewards({ genesis: GENESIS, attestorKeys: [kp.publicKeyHex] });
  const pool0 = makePool({ attestorKey: kp.keyHash, remaining: '40', end: '10000000', reserve: '2000000' });

  // 1. Attest and redeem 10 from 40 -> leaves 30, reserve conserved
  const att1 = signAttestation(
    { genesis: GENESIS, poolId: POOL_ID, event: EVENT_1, key: BEN_KEY_1, q: '10', expiry: '5000000' },
    kp.privateKeyHex,
  );
  const pool1 = await rewards.derive(
    pool0,
    { name: 'Redeem', event: EVENT_1, key: BEN_KEY_1, q: '10', expiry: '5000000', signature: att1.signature },
    '1000000',
    '5000000',
  );
  assert.ok(pool1);
  assert.equal(pool1.remaining, '30');
  assert.equal(pool1.reserve, '2000000');
  assert.deepEqual(pool1.usedHashes, [att1.nullifier]);
  assert.equal(pool0.remaining, '40');
  assert.deepEqual(pool0.usedHashes, []);

  // 2. Owner revokes an unused nullifier before use
  const unusedNullifier = computeNullifier(POOL_ID, EVENT_2, BEN_KEY_2);
  const pool2 = await rewards.derive(pool1, { name: 'Revoke', hash: unusedNullifier }, '1000000', '2000000');
  assert.ok(pool2);
  assert.equal(pool2.remaining, '30');
  assert.equal(pool2.reserve, '2000000');
  assert.deepEqual(pool2.revokedHashes, [unusedNullifier]);

  // 3. Cannot close non-exhausted pool before pool.end
  await assert.rejects(
    () => rewards.derive(pool2, { name: 'Close' }, '9999999', '10005000'),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'POOL_ACTIVE',
  );

  // 4. Close after pool.end returns null (terminal burn)
  const closedAfterEnd = await rewards.derive(pool2, { name: 'Close' }, '10000000', '10060000');
  assert.equal(closedAfterEnd, null);

  // 5. Exhaust remaining 30 via second attestation, then close early before pool.end
  const att3 = signAttestation(
    { genesis: GENESIS, poolId: POOL_ID, event: EVENT_3, key: BEN_KEY_2, q: '30', expiry: '8000000' },
    kp.privateKeyHex,
  );
  const pool3 = await rewards.derive(
    pool2,
    { name: 'Redeem', event: EVENT_3, key: BEN_KEY_2, q: '30', expiry: '8000000', signature: att3.signature },
    '2000000',
    '8000000',
  );
  assert.ok(pool3);
  assert.equal(pool3.remaining, '0');
  assert.equal(pool3.reserve, '2000000');
  assert.equal(pool3.usedHashes.length, 2);

  const closedExhausted = await rewards.derive(pool3, { name: 'Close' }, '2500000', '2600000');
  assert.equal(closedExhausted, null);
});

test('C-BIZ-06: native asset pool conserves token remainder and ADA reserve through redeem and close', async () => {
  const rewards = createRewards({
    genesis: GENESIS,
    attestorKeys: { [GOLDEN_KH]: GOLDEN_VK },
  });
  const pool0 = makePool({ asset: USDM_ASSET, remaining: '40', reserve: '2000000' });
  const pool1 = await rewards.derive(
    pool0,
    { name: 'Redeem', event: EVENT_1, key: BEN_KEY_1, q: '10', expiry: '5000000', signature: GOLDEN_SIG },
    '1000000',
    '4000000',
  );
  assert.ok(pool1);
  assert.deepEqual(pool1.asset, USDM_ASSET);
  assert.equal(pool1.remaining, '30');
  assert.equal(pool1.reserve, '2000000');
  assert.equal(await rewards.derive(pool1, { name: 'Close' }, '10000000', '10060000'), null);
});

test('C-INV-12: wrong eligibility, duplicate/revoked nullifier, expiry, over-spend, and capacity 32 are denied', async () => {
  const kp = generateAttestorKeyPair();
  const otherKp = generateAttestorKeyPair();
  const rewards = createRewards({ genesis: GENESIS, attestorKeys: [kp.publicKeyHex] });
  const pool0 = makePool({ attestorKey: kp.keyHash, remaining: '40', end: '10000000' });
  const att = signAttestation(
    { genesis: GENESIS, poolId: POOL_ID, event: EVENT_1, key: BEN_KEY_1, q: '10', expiry: '5000000' },
    kp.privateKeyHex,
  );
  const baseRedeem = {
    name: 'Redeem',
    event: EVENT_1,
    key: BEN_KEY_1,
    q: '10',
    expiry: '5000000',
    signature: att.signature,
  };

  // Bad signature
  const flipped = (att.signature.startsWith('0') ? '1' : '0') + att.signature.slice(1);
  await assert.rejects(
    () => rewards.derive(pool0, { ...baseRedeem, signature: flipped }, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // Wrong genesis domain
  const wrongGenesisRewards = createRewards({ genesis: OTHER_GENESIS, attestorKeys: [kp.publicKeyHex] });
  await assert.rejects(
    () => wrongGenesisRewards.derive(pool0, baseRedeem, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // Unknown attestorKey on Rewards instance (fail-closed)
  const poolUnknownKey = makePool({ attestorKey: otherKp.keyHash });
  await assert.rejects(
    () => rewards.derive(poolUnknownKey, baseRedeem, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'AUTH' && err.reason === 'UNKNOWN_ATTESTOR_KEY',
  );

  // Wrong beneficiary key against signed attestation
  await assert.rejects(
    () => rewards.derive(pool0, { ...baseRedeem, key: BEN_KEY_2 }, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'AUTH',
  );

  // Duplicate nullifier rejected
  const poolWithUsed = makePool({ attestorKey: kp.keyHash, remaining: '30', usedHashes: [att.nullifier] });
  await assert.rejects(
    () => rewards.derive(poolWithUsed, baseRedeem, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'CONFLICT' && err.reason === 'DUPLICATE_NULLIFIER',
  );

  // Revoked nullifier rejected
  const poolWithRevoked = makePool({ attestorKey: kp.keyHash, revokedHashes: [att.nullifier] });
  await assert.rejects(
    () => rewards.derive(poolWithRevoked, baseRedeem, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'REVOKED_NULLIFIER',
  );

  // Revoke after use rejected, duplicate revoke rejected
  await assert.rejects(
    () => rewards.derive(poolWithUsed, { name: 'Revoke', hash: att.nullifier }, '1000000', '2000000'),
    (err) => err instanceof RewardsError && err.code === 'CONFLICT' && err.reason === 'ALREADY_USED',
  );
  await assert.rejects(
    () => rewards.derive(poolWithRevoked, { name: 'Revoke', hash: att.nullifier }, '1000000', '2000000'),
    (err) => err instanceof RewardsError && err.code === 'CONFLICT' && err.reason === 'ALREADY_REVOKED',
  );

  // Past attestation expiry & past pool.end
  await assert.rejects(
    () => rewards.derive(pool0, baseRedeem, '1000000', '5000001'),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'ATTESTATION_EXPIRED',
  );
  const shortEndPool = makePool({ attestorKey: kp.keyHash, end: '3000000' });
  await assert.rejects(
    () => rewards.derive(shortEndPool, baseRedeem, '1000000', '3000001'),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'POOL_EXPIRED',
  );

  // Exceeding remaining pool balance
  const smallPool = makePool({ attestorKey: kp.keyHash, remaining: '9' });
  await assert.rejects(
    () => rewards.derive(smallPool, baseRedeem, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'INSUFFICIENT_POOL',
  );

  // Invalid inputs & interval
  await assert.rejects(
    () => rewards.derive(pool0, { ...baseRedeem, q: '0' }, '1000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'INVALID',
  );
  await assert.rejects(
    () => rewards.derive(pool0, baseRedeem, '4000000', '4000000'),
    (err) => err instanceof RewardsError && err.code === 'INVALID',
  );
  await assert.rejects(
    () => rewards.derive(pool0, { name: 'Close', extra: true }, '10000000', '10060000'),
    (err) => err instanceof RewardsError && err.code === 'INVALID',
  );

  // Combined 32 nullifier slot limit: 31 used -> 32nd succeeds, 32 combined -> 33rd fails
  const hashes31 = makeSyntheticHashes(31).filter((h) => h !== att.nullifier);
  assert.equal(hashes31.length, 31);
  const pool31 = makePool({ attestorKey: kp.keyHash, usedHashes: hashes31.slice(0, 20), revokedHashes: hashes31.slice(20, 31) });
  const pool32 = await rewards.derive(pool31, baseRedeem, '1000000', '4000000');
  assert.ok(pool32);
  assert.equal(pool32.usedHashes.length + pool32.revokedHashes.length, MAX_REWARD_SLOTS);

  const att2 = signAttestation(
    { genesis: GENESIS, poolId: POOL_ID, event: EVENT_2, key: BEN_KEY_2, q: '5', expiry: '5000000' },
    kp.privateKeyHex,
  );
  await assert.rejects(
    () =>
      rewards.derive(
        pool32,
        { name: 'Redeem', event: EVENT_2, key: BEN_KEY_2, q: '5', expiry: '5000000', signature: att2.signature },
        '1000000',
        '4000000',
      ),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'NULLIFIER_CAPACITY_EXCEEDED',
  );
  await assert.rejects(
    () => rewards.derive(pool32, { name: 'Revoke', hash: att2.nullifier }, '1000000', '2000000'),
    (err) => err instanceof RewardsError && err.code === 'POLICY' && err.reason === 'NULLIFIER_CAPACITY_EXCEEDED',
  );
});
