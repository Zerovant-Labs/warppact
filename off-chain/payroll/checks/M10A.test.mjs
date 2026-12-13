import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as v2 from '../../../shared/v2/index.ts';
import {
  ADA_ASSET,
  CLAIM_ACTION_CONSTRUCTORS,
  CONTRACTS_LIBRARY_VESTING_COMPARISON,
  ConsentConflictGuard,
  LOCK_NFT_NAME_HEX,
  MAX_UINT,
  MINT_LOCK_CONSTRUCTORS,
  PINNED_VESTING_SOURCE_VERSION,
  PayrollError,
  buildContractorConsentMessage,
  buildReinvestIntentMessage,
  compareLinearWithLibraryVestedQuantity,
  computeClaimableAt,
  computeVestedAt,
  createPayroll,
  decodeClaimActionPlutusDataHex,
  decodeLockPlutusDataHex,
  deriveCardanoKeyHash,
  encodeClaimActionPlutusDataHex,
  encodeLockPlutusDataHex,
  encodeMintLockActionPlutusDataHex,
  evaluateMultiBeneficiaryBatch,
  evaluatePayrollTransition,
  hashLockTerms,
  isWellFormedLock,
  issueContractorConsentPayload,
  issueReinvestIntentPayload,
  lockDatumHash,
  payroll,
  signCanonicalEd25519,
  verifyContractorConsentBeforeFunding,
  verifyReinvestIntent,
} from '../index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const payrollDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(__dirname, '../../..');
const onChainDir = path.join(repoRoot, 'on-chain');
const tscBin = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

const DAY_MS = 86_400_000n;
const NET_PREPROD = '99'.repeat(32);
const NET_OTHER = '88'.repeat(32);

const LOCKER_1 = '11'.repeat(28);
const LOCKER_2 = '22'.repeat(28);
const ALICE_KEY = '33'.repeat(28);
const BOB_KEY = '44'.repeat(28);
const USDM_ASSET = { policy: 'dd'.repeat(28), name: '5553444d' };

const LOCK_ID_A = '12'.repeat(32);
const LOCK_ID_B = '34'.repeat(32);
const VAULT_ACC = 'aa'.repeat(28);

function makeEd25519Identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  const rawPubHex = Buffer.from(spkiDer.subarray(-32)).toString('hex');
  const keyHash = deriveCardanoKeyHash(rawPubHex);
  return { rawPubHex, privateKey, keyHash };
}

function makeLinearLock(overrides = {}) {
  return v2.lock({
    id: LOCK_ID_A,
    lockerOwners: { threshold: '2', keys: [LOCKER_1, LOCKER_2] },
    beneficiaryKey: ALICE_KEY,
    asset: ADA_ASSET,
    total: '10000000',
    claimed: '0',
    start: '0',
    cliff: String(2n * DAY_MS),
    end: String(10n * DAY_MS),
    steps: [],
    reserve: '2000000',
    ...overrides,
  });
}

function makeInstallmentLock(overrides = {}) {
  return v2.lock({
    id: LOCK_ID_B,
    lockerOwners: { threshold: '1', keys: [LOCKER_1] },
    beneficiaryKey: BOB_KEY,
    asset: USDM_ASSET,
    total: '1000',
    claimed: '0',
    start: '1000',
    cliff: '2000',
    end: '10000',
    steps: [
      { at: '2000', q: '250' },
      { at: '6000', q: '250' },
      { at: '10000', q: '500' },
    ],
    reserve: '2000000',
    ...overrides,
  });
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

test('C-V2-11: Aiken v2/payroll validator checks, blueprint ABI, and strict tsc pass', () => {
  const checkRes = runAiken(['check', '-m', 'v2/payroll']);
  const report = JSON.parse(checkRes.stdout);
  assert.equal(report.summary.failed, 0);
  assert.ok(report.summary.passed >= 25, `Expected >= 25 Aiken checks, got ${report.summary.passed}`);
  assert.match(checkRes.stderr, /Summary\s+\d+\s+checks,\s*0 errors,\s*0 warnings/);

  runAiken(['build']);
  const plutus = JSON.parse(readFileSync(path.join(onChainDir, 'plutus.json'), 'utf8'));
  const payrollValidators = plutus.validators.filter((v) => v.title.startsWith('v2/payroll.payroll.'));
  assert.equal(payrollValidators.length, 3);
  assert.equal(new Set(payrollValidators.map((v) => v.hash)).size, 1);
  for (const validator of payrollValidators) {
    assert.deepEqual(
      validator.parameters.map((p) => p.title),
      ['genesis32', 'seed'],
    );
  }
  const claimDef = plutus.definitions['v2/payroll/ClaimAction'];
  assert.ok(claimDef);
  assert.deepEqual(
    claimDef.anyOf.map((c) => ({ title: c.title, index: c.index })),
    [
      { title: 'Claim', index: 0 },
      { title: 'Complete', index: 1 },
    ],
  );

  const tsFiles = readdirSync(payrollDir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => path.join(payrollDir, f));
  assert.ok(tsFiles.length >= 6);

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

test('C-V2-11: Plutus Data CBOR golden parity matches Aiken serializer and rejects malformed CBOR', () => {
  const linear = makeLinearLock();
  const inst = makeInstallmentLock();

  const expectedLinearHex =
    'd8799f58201212121212121212121212121212121212121212121212121212121212121212d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222ffff581c33333333333333333333333333333333333333333333333333333333d8799f4040ff1a0098968000001a0a4cb8001a337f9800801a001e8480ff';
  const expectedInstHex =
    'd8799f58203434343434343434343434343434343434343434343434343434343434343434d8799f019f581c11111111111111111111111111111111111111111111111111111111ffff581c44444444444444444444444444444444444444444444444444444444d8799f581cdddddddddddddddddddddddddddddddddddddddddddddddddddddddd445553444dff1903e8001903e81907d01927109fd8799f1907d018faffd8799f19177018faffd8799f1927101901f4ffff1a001e8480ff';

  const linearHex = encodeLockPlutusDataHex(linear);
  const instHex = encodeLockPlutusDataHex(inst);
  assert.equal(linearHex, expectedLinearHex);
  assert.equal(instHex, expectedInstHex);
  assert.deepEqual(decodeLockPlutusDataHex(linearHex), linear);
  assert.deepEqual(decodeLockPlutusDataHex(instHex), inst);
  assert.match(lockDatumHash(linear), /^[a-f0-9]{64}$/);
  assert.equal(Buffer.from(LOCK_NFT_NAME_HEX, 'hex').toString('ascii'), 'LOCK');

  assert.equal(CLAIM_ACTION_CONSTRUCTORS.Claim, 0);
  assert.equal(CLAIM_ACTION_CONSTRUCTORS.Complete, 1);
  assert.equal(MINT_LOCK_CONSTRUCTORS.CreateLock, 0);
  assert.equal(MINT_LOCK_CONSTRUCTORS.BurnLock, 1);
  assert.equal(encodeClaimActionPlutusDataHex({ name: 'Claim', q: '50' }), 'd8799f1832ff');
  assert.equal(encodeClaimActionPlutusDataHex({ name: 'Complete' }), 'd87a80');
  assert.deepEqual(decodeClaimActionPlutusDataHex('d8799f1832ff'), { name: 'Claim', q: '50' });
  assert.deepEqual(decodeClaimActionPlutusDataHex('d87a80'), { name: 'Complete' });
  assert.equal(encodeMintLockActionPlutusDataHex('CreateLock'), 'd87980');
  assert.equal(encodeMintLockActionPlutusDataHex('BurnLock'), 'd87a80');

  assert.throws(() => decodeLockPlutusDataHex(`${linearHex}00`), PayrollError);
  assert.throws(() => decodeLockPlutusDataHex(''), PayrollError);
  assert.throws(() => decodeClaimActionPlutusDataHex('d87b80'), PayrollError);
  assert.throws(() => decodeClaimActionPlutusDataHex('d8799f00ff'), PayrollError);
});

test('C-V2-11: source comparison records ContractsLibrary incompatibility and linear parity', async () => {
  assert.equal(PINNED_VESTING_SOURCE_VERSION.aikenPackage, 'input-output-hk/contracts-library-aiken@v0.2.0');
  assert.equal(PINNED_VESTING_SOURCE_VERSION.meshPackage, '@contracts-library/meshjs@0.2.0');
  assert.equal(PINNED_VESTING_SOURCE_VERSION.decision, 'separate-lock-per-05-POLICY-SYSTEM');

  const incompatAreas = CONTRACTS_LIBRARY_VESTING_COMPARISON.filter((item) => !item.compatible).map(
    (item) => item.area,
  );
  assert.deepEqual(incompatAreas, [
    'cancellation-and-grace',
    'cliff-and-installments',
    'stateful-claimed-and-reserve',
    'lock-identity-and-locker-quorum',
  ]);

  const linearNoCliff = makeLinearLock({
    total: '101',
    start: '0',
    cliff: '0',
    end: String(10n * DAY_MS),
    reserve: '2000000',
  });
  for (const day of [0n, 1n, 5n, 9n, 10n, 12n]) {
    const tsMs = Number(day * DAY_MS);
    const cmp = await compareLinearWithLibraryVestedQuantity(linearNoCliff, tsMs);
    assert.equal(cmp.equal, true);
    assert.equal(cmp.warppactVested, cmp.libraryVested);
  }
  const day5 = await compareLinearWithLibraryVestedQuantity(linearNoCliff, Number(5n * DAY_MS));
  assert.equal(day5.warppactVested, 50n);
});

test('C-V2-11 & C-BIZ-04: 101 over 10 days at day 5 permits 50 and linear/cliff/partial/final lifecycle', async () => {
  const port = createPayroll();
  const lock101 = makeLinearLock({
    total: '101',
    start: '0',
    cliff: '0',
    end: String(10n * DAY_MS),
  });
  const day5 = 5n * DAY_MS;
  assert.equal(computeVestedAt(lock101, day5), 50n);
  const summary5 = computeClaimableAt(lock101, String(day5));
  assert.deepEqual(summary5, { vested: '50', claimed: '0', claimable: '50', remaining: '101' });

  const derived50 = await port.derive(lock101, { name: 'Claim', q: '50' }, String(day5), String(day5 + 1000n));
  assert.deepEqual(derived50, { ...lock101, claimed: '50' });
  assert.equal(
    await port.derive(lock101, { name: 'Claim', q: '51' }, String(day5), String(day5 + 1000n)),
    null,
  );

  // Cliffed linear lock: 0 before cliff, unlocks at cliff, partial claim, then final claim returning reserve.
  const cliffLock = makeLinearLock();
  assert.equal(computeVestedAt(cliffLock, 2n * DAY_MS - 1n), 0n);
  assert.equal(computeVestedAt(cliffLock, 2n * DAY_MS), 2_000_000n);

  const step1 = evaluatePayrollTransition(
    cliffLock,
    { name: 'Claim', q: '2000000' },
    String(2n * DAY_MS),
    String(2n * DAY_MS + 60_000n),
  );
  assert.equal(step1.nextLock.claimed, '2000000');
  assert.equal(step1.payout, '2000000');
  assert.equal(step1.reserveReturned, '0');
  assert.equal(step1.burnNft, false);
  assert.equal(step1.isFinal, false);
  assert.equal(step1.remaining, '8000000');

  const step2 = evaluatePayrollTransition(
    step1.nextLock,
    { name: 'Claim', q: '8000000' },
    String(10n * DAY_MS),
    String(10n * DAY_MS + 60_000n),
  );
  assert.equal(step2.nextLock.claimed, '10000000');
  assert.equal(step2.payout, '8000000');
  assert.equal(step2.reserveReturned, '2000000');
  assert.equal(step2.burnNft, true);
  assert.equal(step2.isFinal, true);
  assert.equal(step2.remaining, '0');
});

test('C-BIZ-04: sorted cumulative installments, Complete action, and multi-beneficiary isolation', async () => {
  const inst = makeInstallmentLock();
  assert.equal(computeVestedAt(inst, 1999n), 0n);
  assert.equal(computeVestedAt(inst, 2000n), 250n);
  assert.equal(computeVestedAt(inst, 5999n), 250n);
  assert.equal(computeVestedAt(inst, 6000n), 500n);
  assert.equal(computeVestedAt(inst, 9999n), 500n);
  assert.equal(computeVestedAt(inst, 10000n), 1000n);

  const part1 = evaluatePayrollTransition(inst, { name: 'Claim', q: '250' }, '2000', '2500');
  assert.equal(part1.nextLock.claimed, '250');
  assert.equal(part1.burnNft, false);

  const completeFinal = evaluatePayrollTransition(part1.nextLock, { name: 'Complete' }, '10000', '10500');
  assert.equal(completeFinal.nextLock.claimed, '1000');
  assert.equal(completeFinal.payout, '750');
  assert.equal(completeFinal.reserveReturned, '2000000');
  assert.equal(completeFinal.burnNft, true);

  // Complete when already claimed == total also burns and returns reserve with 0 payout.
  const completeAlreadyClaimed = evaluatePayrollTransition(
    completeFinal.nextLock,
    { name: 'Complete' },
    '10000',
    '10500',
  );
  assert.equal(completeAlreadyClaimed.payout, '0');
  assert.equal(completeAlreadyClaimed.reserveReturned, '2000000');
  assert.equal(completeAlreadyClaimed.burnNft, true);

  // Multi-beneficiary independent batch transitions.
  const aliceLock = makeLinearLock();
  const bobLock = makeInstallmentLock();
  const batch = evaluateMultiBeneficiaryBatch(
    [
      { lock: aliceLock, action: { name: 'Claim', q: '2000000' } },
      { lock: bobLock, action: { name: 'Claim', q: '250' } },
    ],
    String(2n * DAY_MS),
    String(2n * DAY_MS + 1000n),
  );
  assert.equal(batch.length, 2);
  assert.equal(batch[0].beneficiaryKey, ALICE_KEY);
  assert.equal(batch[0].result.nextLock.claimed, '2000000');
  assert.equal(batch[0].result.isFinal, false);
  assert.equal(batch[1].beneficiaryKey, BOB_KEY);
  assert.equal(batch[1].result.nextLock.claimed, '250');
  assert.equal(batch[1].result.isFinal, false);
  assert.equal(batch[1].result.payout, '250');

  // Negative batch & malformed installment cases.
  assert.throws(
    () =>
      evaluateMultiBeneficiaryBatch(
        [
          { lock: aliceLock, action: { name: 'Claim', q: '1000' } },
          { lock: aliceLock, action: { name: 'Claim', q: '1000' } },
        ],
        String(2n * DAY_MS),
        String(2n * DAY_MS + 1000n),
      ),
    (err) => err instanceof PayrollError && err.code === 'CONFLICT',
  );
  assert.equal(
    isWellFormedLock({
      ...inst,
      steps: [
        { at: '6000', q: '500' },
        { at: '2000', q: '500' },
      ],
    }),
    false,
  );
  assert.equal(
    isWellFormedLock({
      ...inst,
      steps: [
        { at: '2000', q: '250' },
        { at: '2000', q: '750' },
      ],
    }),
    false,
  );
  assert.equal(
    isWellFormedLock({
      ...inst,
      steps: [
        { at: '1500', q: '500' },
        { at: '10000', q: '500' },
      ],
    }),
    false,
  );
  assert.equal(
    isWellFormedLock({
      ...inst,
      steps: [
        { at: '2000', q: '500' },
        { at: '10001', q: '500' },
      ],
    }),
    false,
  );
  assert.equal(
    isWellFormedLock({
      ...inst,
      steps: [
        { at: '2000', q: '400' },
        { at: '10000', q: '500' },
      ],
    }),
    false,
  );
  assert.equal(
    isWellFormedLock({
      ...aliceLock,
      lockerOwners: { threshold: '2', keys: [LOCKER_2, LOCKER_1] },
    }),
    false,
  );
});

test('C-BIZ-05: contractor approval before funding, conflict reload, and reinvest separate signed intent', async () => {
  const contractor = makeEd25519Identity();
  const attacker = makeEd25519Identity();
  const lock = makeLinearLock({ beneficiaryKey: contractor.keyHash });
  const nowMs = '1700000000000';
  const expMs = '1700000300000';

  const consent = issueContractorConsentPayload({
    lock,
    network: NET_PREPROD,
    stateVersion: '1',
    issuedAtMs: nowMs,
    expiresAtMs: expMs,
  });
  const consentMsg = buildContractorConsentMessage(consent);
  const consentProof = {
    scheme: 'ed25519',
    publicKeyHex: contractor.rawPubHex,
    signatureHex: signCanonicalEd25519(consentMsg.bytes, contractor.privateKey),
  };

  const guard = new ConsentConflictGuard();
  const verifiedConsent = await guard.approveFunding({
    lock,
    network: NET_PREPROD,
    consent,
    proof: consentProof,
    nowMs,
    expectedStateVersion: '1',
  });
  assert.equal(verifiedConsent.lockHash, hashLockTerms(lock));
  assert.equal(verifiedConsent.beneficiaryKey, contractor.keyHash);

  // Replay of same consent nonce fails CONFLICT.
  await assert.rejects(
    () =>
      guard.approveFunding({
        lock,
        network: NET_PREPROD,
        consent,
        proof: consentProof,
        nowMs,
        expectedStateVersion: '1',
      }),
    (err) => err instanceof PayrollError && err.code === 'CONFLICT',
  );

  // Conflict reload before new consent: stateVersion drift rejects CONFLICT.
  const freshConsent = issueContractorConsentPayload({
    lock,
    network: NET_PREPROD,
    stateVersion: '1',
    issuedAtMs: nowMs,
    expiresAtMs: expMs,
  });
  const freshMsg = buildContractorConsentMessage(freshConsent);
  const freshProof = {
    scheme: 'ed25519',
    publicKeyHex: contractor.rawPubHex,
    signatureHex: signCanonicalEd25519(freshMsg.bytes, contractor.privateKey),
  };
  await assert.rejects(
    () =>
      verifyContractorConsentBeforeFunding({
        lock,
        network: NET_PREPROD,
        consent: freshConsent,
        proof: freshProof,
        nowMs,
        expectedStateVersion: '2',
      }),
    (err) => err instanceof PayrollError && err.code === 'CONFLICT' && err.reason === 'STALE_STATE_RELOAD_REQUIRED',
  );

  // Tampered lock terms after signing fail POLICY.
  await assert.rejects(
    () =>
      verifyContractorConsentBeforeFunding({
        lock: makeLinearLock({ beneficiaryKey: contractor.keyHash, total: '9000000' }),
        network: NET_PREPROD,
        consent: freshConsent,
        proof: freshProof,
        nowMs,
        expectedStateVersion: '1',
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'CONSENT_TERMS_DRIFT',
  );

  // Wrong signer, expired consent, wrong network, and pre-claimed lock fail.
  const attackerProof = {
    scheme: 'ed25519',
    publicKeyHex: attacker.rawPubHex,
    signatureHex: signCanonicalEd25519(freshMsg.bytes, attacker.privateKey),
  };
  await assert.rejects(
    () =>
      verifyContractorConsentBeforeFunding({
        lock,
        network: NET_PREPROD,
        consent: freshConsent,
        proof: attackerProof,
        nowMs,
      }),
    (err) => err instanceof PayrollError && err.code === 'AUTH',
  );
  await assert.rejects(
    () =>
      verifyContractorConsentBeforeFunding({
        lock,
        network: NET_PREPROD,
        consent: freshConsent,
        proof: freshProof,
        nowMs: '1700000300001',
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'CONSENT_EXPIRED',
  );
  await assert.rejects(
    () =>
      verifyContractorConsentBeforeFunding({
        lock,
        network: NET_OTHER,
        consent: freshConsent,
        proof: freshProof,
        nowMs,
      }),
    (err) => err instanceof PayrollError && err.code === 'SCOPE',
  );

  // CIP-30 COSE consent path succeeds with valid verifier and rejects invalid.
  const coseVerified = await verifyContractorConsentBeforeFunding({
    lock,
    network: NET_PREPROD,
    consent: freshConsent,
    proof: { scheme: 'cip30-cose', coseKeyHex: 'a10101', coseSign1Hex: '8440a04040' },
    nowMs,
    verifyCose: async (_bytes, _k, _s, expected) => expected === contractor.keyHash,
  });
  assert.equal(coseVerified.beneficiaryKey, contractor.keyHash);

  // Reinvest requires a separate signed intent distinct from funding consent.
  const claimOpId = '11111111-1111-4111-8111-111111111111';
  const reinvestId = '22222222-2222-4222-8222-222222222222';
  const reinvest = issueReinvestIntentPayload({
    lock,
    network: NET_PREPROD,
    intentId: reinvestId,
    claimOpId,
    q: '1500000',
    target: VAULT_ACC,
    targetKind: 'vault',
    issuedAtMs: nowMs,
    expiresAtMs: expMs,
  });
  const reinvestMsg = buildReinvestIntentMessage(reinvest);
  const reinvestProof = {
    scheme: 'ed25519',
    publicKeyHex: contractor.rawPubHex,
    signatureHex: signCanonicalEd25519(reinvestMsg.bytes, contractor.privateKey),
  };

  const verifiedReinvest = await guard.authorizeReinvest({
    lock,
    network: NET_PREPROD,
    claimedQ: '2000000',
    intent: reinvest,
    proof: reinvestProof,
    nowMs,
  });
  assert.equal(verifiedReinvest.q, '1500000');
  assert.equal(verifiedReinvest.target, VAULT_ACC);

  // Replay of reinvest intentId fails CONFLICT.
  await assert.rejects(
    () =>
      guard.authorizeReinvest({
        lock,
        network: NET_PREPROD,
        claimedQ: '2000000',
        intent: reinvest,
        proof: reinvestProof,
        nowMs,
      }),
    (err) => err instanceof PayrollError && err.code === 'CONFLICT',
  );

  // Substituting funding consent as reinvest intent fails POLICY.
  await assert.rejects(
    () =>
      verifyReinvestIntent({
        lock,
        network: NET_PREPROD,
        claimedQ: '2000000',
        intent: consent,
        proof: consentProof,
        nowMs,
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY',
  );

  // Reusing funding consent nonce inside reinvest intent fails POLICY.
  const reusedNonceIntent = issueReinvestIntentPayload({
    lock,
    network: NET_PREPROD,
    intentId: '33333333-3333-4333-8333-333333333333',
    claimOpId,
    q: '1000000',
    target: VAULT_ACC,
    targetKind: 'vault',
    issuedAtMs: nowMs,
    expiresAtMs: expMs,
    nonce: consent.nonce,
  });
  const reusedNonceMsg = buildReinvestIntentMessage(reusedNonceIntent);
  await assert.rejects(
    () =>
      guard.authorizeReinvest({
        lock,
        network: NET_PREPROD,
        claimedQ: '2000000',
        intent: reusedNonceIntent,
        proof: {
          scheme: 'ed25519',
          publicKeyHex: contractor.rawPubHex,
          signatureHex: signCanonicalEd25519(reusedNonceMsg.bytes, contractor.privateKey),
        },
        nowMs,
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'CONSENT_SUBSTITUTION_DENIED',
  );

  // Reinvesting above claimed payout or mismatched asset fails POLICY.
  const overReinvest = issueReinvestIntentPayload({
    lock,
    network: NET_PREPROD,
    intentId: '44444444-4444-4444-8444-444444444444',
    claimOpId,
    q: '2000001',
    target: VAULT_ACC,
    targetKind: 'vault',
    issuedAtMs: nowMs,
    expiresAtMs: expMs,
  });
  const overMsg = buildReinvestIntentMessage(overReinvest);
  await assert.rejects(
    () =>
      verifyReinvestIntent({
        lock,
        network: NET_PREPROD,
        claimedQ: '2000000',
        intent: overReinvest,
        proof: {
          scheme: 'ed25519',
          publicKeyHex: contractor.rawPubHex,
          signatureHex: signCanonicalEd25519(overMsg.bytes, contractor.privateKey),
        },
        nowMs,
      }),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'REINVEST_EXCEEDS_CLAIMED',
  );
});

test('C-INV-11: early cancellation denied, exact vested boundaries, and state unchanged on denial', async () => {
  const lock = makeLinearLock();
  const snapshot = v2.encode(v2.lock, lock);

  // Reject Cancel / Revoke / unknown action.
  assert.throws(
    () => evaluatePayrollTransition(lock, { name: 'Cancel' }, String(10n * DAY_MS), String(10n * DAY_MS + 1000n)),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'UNSUPPORTED_PAYROLL_ACTION',
  );
  assert.equal(await payroll.derive(lock, { name: 'Cancel' }, String(10n * DAY_MS), String(10n * DAY_MS + 1000n)), null);

  // Reject early Complete before end (end - 1).
  const beforeEnd = 10n * DAY_MS - 1n;
  assert.throws(
    () => evaluatePayrollTransition(lock, { name: 'Complete' }, String(beforeEnd), String(beforeEnd + 1000n)),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'EARLY_COMPLETION_DENIED',
  );
  assert.equal(
    await payroll.derive(lock, { name: 'Complete' }, String(beforeEnd), String(beforeEnd + 1000n)),
    null,
  );

  // Reject claiming before cliff (cliff - 1).
  const beforeCliff = 2n * DAY_MS - 1n;
  assert.throws(
    () => evaluatePayrollTransition(lock, { name: 'Claim', q: '1' }, String(beforeCliff), String(beforeCliff + 1000n)),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'BEFORE_CLIFF',
  );
  assert.equal(
    await payroll.derive(lock, { name: 'Claim', q: '1' }, String(beforeCliff), String(beforeCliff + 1000n)),
    null,
  );

  // Reject claiming vested + 1 at cliff.
  assert.throws(
    () =>
      evaluatePayrollTransition(
        lock,
        { name: 'Claim', q: '2000001' },
        String(2n * DAY_MS),
        String(2n * DAY_MS + 1000n),
      ),
    (err) => err instanceof PayrollError && err.code === 'POLICY' && err.reason === 'EXCEEDS_VESTED',
  );
  assert.equal(
    await payroll.derive(lock, { name: 'Claim', q: '2000001' }, String(2n * DAY_MS), String(2n * DAY_MS + 1000n)),
    null,
  );

  // Reject q = 0, inverted interval, and uint63 overflow.
  assert.equal(
    await payroll.derive(lock, { name: 'Claim', q: '0' }, String(2n * DAY_MS), String(2n * DAY_MS + 1000n)),
    null,
  );
  assert.equal(
    await payroll.derive(lock, { name: 'Claim', q: '1' }, String(2n * DAY_MS), String(2n * DAY_MS)),
    null,
  );
  assert.equal(
    await payroll.derive(lock, { name: 'Claim', q: String(MAX_UINT + 1n) }, String(2n * DAY_MS), String(2n * DAY_MS + 1000n)),
    null,
  );

  // Input lock remains strictly unmodified across all rejections.
  assert.equal(v2.encode(v2.lock, lock), snapshot);
});
