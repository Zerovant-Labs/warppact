import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as v2 from '@warppact/contracts-v2';
import {
  ACTION_CONSTRUCTORS,
  MARKER_NAME_HEX,
  MAX_UINT,
  core,
  createCore,
  decodeAction,
  decodeEnvelope,
  encodeAction,
  encodeEnvelope,
  encodeOwners,
  isWellFormedState,
  ownersHash,
  vaultId,
} from '../index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../../../..');
const onChainDir = path.join(repoRoot, 'on-chain');
const tscEntry = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

const KEY1 = '11'.repeat(28);
const KEY2 = '22'.repeat(28);
const KEY3 = '33'.repeat(28);
const KEY4 = '44'.repeat(28);
const SCRIPT_H = 'aa'.repeat(28);
const POLICY_B = 'bb'.repeat(28);

const ENT_ADDR_1 = `60${KEY1}`;
const ENT_ADDR_2 = `60${KEY2}`;
const ENT_ADDR_3 = `60${KEY3}`;
const BASE_ADDR = `00${KEY1}${KEY4}`;
const PTR_KEY_ADDR = `40${KEY1}640102`;
const PTR_SCRIPT_ADDR = `50${SCRIPT_H}640102`;
const REWARD_ADDR = `e0${KEY1}`;

const MERCHANT_ID = 'aa'.repeat(32);
const GRANT_ID = 'bb'.repeat(32);
const INTENT_ID = 'cc'.repeat(32);
const DATUM_HASH = 'dd'.repeat(32);
const REF_TX = '00'.repeat(32);

function makeSampleState() {
  return {
    version: '0',
    nonce: '0',
    owners: { threshold: '2', keys: [KEY1, KEY2, KEY3] },
    recovery: null,
    paused: false,
    reserve: '2000000',
    balances: [{ asset: { policy: '', name: '' }, principal: '10000000', accrued: '0' }],
    settings: {
      vaultRules: [
        {
          asset: { policy: '', name: '' },
          single: '5000000',
          total: '25000000',
          count: '10',
          windows: [],
          hours: [],
          approvalAbove: null,
          maxNetworkFee: '2000000',
          maxAttachment: '2000000',
          maxCollateral: '5000000',
        },
      ],
      merchants: [
        {
          id: MERCHANT_ID,
          addressData: ENT_ADDR_2,
          rules: [
            {
              asset: { policy: '', name: '' },
              single: '5000000',
              total: '25000000',
              count: null,
              windows: [],
              hours: [],
              approvalAbove: null,
              maxNetworkFee: '2000000',
              maxAttachment: '2000000',
              maxCollateral: '5000000',
            },
          ],
        },
      ],
      deniedAddresses: [ENT_ADDR_3],
      fee: { bps: '25', destination: ENT_ADDR_1, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [KEY1] },
    },
    grants: [
      {
        id: GRANT_ID,
        key: KEY2,
        sessionKey: null,
        start: '1000',
        end: '90000000',
        active: true,
        rules: [
          {
            asset: { policy: '', name: '' },
            single: '5000000',
            total: '25000000',
            count: null,
            windows: [],
            hours: [],
            approvalAbove: null,
            maxNetworkFee: '2000000',
            maxAttachment: '2000000',
            maxCollateral: '5000000',
          },
        ],
      },
    ],
    counters: [],
    pending: null,
  };
}

function makeRichState() {
  const nativeAsset = { policy: POLICY_B, name: '5553444d' };
  const ada = { asset: { policy: '', name: '' }, principal: '50000000', accrued: '1250' };
  const usdm = { asset: nativeAsset, principal: '1000000', accrued: '2500' };
  const richRule = {
    asset: nativeAsset,
    single: '500000',
    total: MAX_UINT.toString(),
    count: '5',
    windows: [
      { kind: '1', anchorMs: '0', lengthMs: '86400000', cap: '1000000', count: '3' },
      { kind: '4', anchorMs: '1000', lengthMs: '3600000', cap: null, count: null },
    ],
    hours: [
      { start: '8', end: '18' },
      { start: '20', end: '22' },
    ],
    approvalAbove: '250000',
    maxNetworkFee: '2000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  };
  return {
    version: '3',
    nonce: '42',
    owners: { threshold: '2', keys: [KEY1, KEY2] },
    recovery: {
      owners: { threshold: '1', keys: [KEY4] },
      delayMs: '604800000',
    },
    paused: true,
    reserve: '4000000',
    balances: [ada, usdm],
    settings: {
      vaultRules: [richRule],
      merchants: [
        { id: MERCHANT_ID, addressData: BASE_ADDR, rules: [richRule] },
      ],
      deniedAddresses: [PTR_KEY_ADDR, ENT_ADDR_3, PTR_SCRIPT_ADDR],
      fee: {
        bps: '100',
        destination: ENT_ADDR_1,
        thresholdByAsset: [{ asset: nativeAsset, threshold: '10000' }],
      },
      approvalOwners: { threshold: '2', keys: [KEY1, KEY3] },
    },
    grants: [
      {
        id: GRANT_ID,
        key: KEY2,
        sessionKey: KEY3,
        start: '1700000000000',
        end: '1800000000000',
        active: false,
        rules: [richRule],
      },
    ],
    counters: [
      {
        scope: '1',
        id: GRANT_ID,
        asset: nativeAsset,
        kind: '1',
        index: '19700',
        spent: '250000',
        count: '2',
      },
    ],
    pending: {
      newOwners: { threshold: '1', keys: [KEY3] },
      startMs: '1700000500000',
    },
  };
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

test('C-P0-01: pins contracts-library-aiken v0.2.0 and composes predicates in Aiken', () => {
  const aikenToml = readFileSync(path.join(onChainDir, 'aiken.toml'), 'utf8');
  assert.match(aikenToml, /compiler\s*=\s*"v1\.1\.24"/);
  assert.match(aikenToml, /plutus\s*=\s*"v3"/);
  assert.match(aikenToml, /name\s*=\s*"aiken-lang\/stdlib"\s*\r?\nversion\s*=\s*"v4\.0\.0"/);
  assert.match(
    aikenToml,
    /name\s*=\s*"input-output-hk\/contracts-library-aiken"\s*\r?\nversion\s*=\s*"v0\.2\.0"/,
  );

  const compAk = readFileSync(path.join(onChainDir, 'lib/v2/core/composition.ak'), 'utf8');
  for (const mod of [
    'contracts_library/event_triggered/vault_nft',
    'contracts_library/smart_wallet/checks',
    'contracts_library/smart_wallet/mint',
    'contracts_library/smart_wallet/withdrawal_scripts/fee_cap_logic',
    'contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic',
    'contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic',
    'contracts_library/smart_wallet/withdrawal_scripts/asset_list_logic',
    'contracts_library/settings/utils',
  ]) {
    assert.ok(compAk.includes(mod), `Missing ContractsLibrary import: ${mod}`);
  }
});

test('C-V2-04: Aiken v2/core checks, blueprint plutus.json, and tsc strict pass', () => {
  const checkRes = runAiken(['check', '-m', 'v2/core.{..}']);
  const report = JSON.parse(checkRes.stdout);
  assert.ok(report.summary.total >= 31);
  assert.equal(report.summary.passed, report.summary.total);
  assert.equal(report.summary.failed, 0);
  assert.match(checkRes.stderr, /Summary\s+\d+\s+checks,\s*0 errors,\s*0 warnings/);

  runAiken(['build']);
  const plutus = JSON.parse(readFileSync(path.join(onChainDir, 'plutus.json'), 'utf8'));
  const registry = JSON.parse(readFileSync(path.join(repoRoot, 'blueprint/v2/registry.json'), 'utf8'));
  const vectors = JSON.parse(readFileSync(path.join(repoRoot, 'planning/v2/foundation/vectors.json'), 'utf8'));

  const v2Validators = plutus.validators.filter((v) => v.title.startsWith('v2/core.core.'));
  assert.equal(v2Validators.length, 3);
  const hashes = new Set(v2Validators.map((v) => v.hash));
  assert.equal(hashes.size, 1);
  for (const v of v2Validators) {
    assert.deepEqual(
      v.parameters.map((p) => p.title),
      ['genesis32', 'seed', 'initial_owners_hash32'],
    );
  }

  const actionDef = plutus.definitions['v2/core/types/Action'];
  assert.ok(actionDef);
  const compiledAbi = actionDef.anyOf.map((c) => ({ action: c.title, index: String(c.index) }));
  assert.deepEqual(compiledAbi, registry.constructors);
  assert.deepEqual(compiledAbi, vectors.abi);
  assert.equal(registry.marker, MARKER_NAME_HEX);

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
      path.join(onChainDir, 'lib/v2/core/index.ts'),
    ],
    { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 },
  );
});

test('C-V2-04: TS Core encode/decode roundtrip matches Aiken CBOR golden vectors and all 12 Actions', async () => {
  const sample = makeSampleState();
  const sampleCbor = await core.encode(sample);
  const expectedPrefix =
    'd8799f0000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffff';
  assert.ok(sampleCbor.startsWith(expectedPrefix));
  assert.deepEqual(await core.decode(sampleCbor), sample);
  assert.equal(v2.encode(v2.state, await core.decode(sampleCbor)), v2.encode(v2.state, sample));

  const rich = makeRichState();
  const port = createCore();
  const richCbor = await port.encode(rich);
  assert.deepEqual(await port.decode(richCbor), rich);
  assert.equal(isWellFormedState(sample), true);
  assert.equal(isWellFormedState(rich), true);

  const actionCases = [
    { name: 'Create' },
    { name: 'Fund', asset: { policy: '', name: '' }, q: '1000000' },
    { name: 'Configure', settings: sample.settings, grants: sample.grants, paused: true },
    { name: 'Pay', grant: GRANT_ID, merchant: MERCHANT_ID, asset: { policy: '', name: '' }, q: '2000000', intent: INTENT_ID },
    { name: 'Withdraw', asset: { policy: '', name: '' }, q: '4000000' },
    { name: 'Sweep', asset: { policy: POLICY_B, name: '5553444d' } },
    { name: 'Close' },
    { name: 'Rotate', owners: { threshold: '1', keys: [KEY1] }, recovery: rich.recovery },
    { name: 'Start', newOwners: { threshold: '1', keys: [KEY3] } },
    { name: 'Cancel' },
    { name: 'Finish' },
    { name: 'Allocate', targetAddress: PTR_SCRIPT_ADDR, datumHash: DATUM_HASH, asset: { policy: '', name: '' }, q: '3000000' },
  ];

  actionCases.forEach((act, idx) => {
    assert.equal(ACTION_CONSTRUCTORS[act.name], idx);
    const hex = encodeAction(act);
    assert.deepEqual(decodeAction(hex), act);
    const env = { ref: `${REF_TX}#0`, version: '0', nonce: '0', reserveIncrease: '0', action: act };
    assert.deepEqual(decodeEnvelope(encodeEnvelope(env)), env);
  });

  // Negative CBOR and schema cases
  await assert.rejects(() => core.decode(`${sampleCbor}00`));
  await assert.rejects(() => core.decode(sampleCbor.slice(0, -4)));
  await assert.rejects(() => core.decode(''));
  await assert.rejects(() => core.decode('d87980'));
  await assert.rejects(() => core.decode(sampleCbor.toUpperCase()));
  await assert.rejects(() => core.encode({ ...sample, owners: { threshold: '0', keys: [KEY1] } }));
  await assert.rejects(() => core.encode({
    ...sample,
    settings: { ...sample.settings, deniedAddresses: [REWARD_ADDR] },
  }));
});

test('C-GAP-07: Settings allowlist/denylist/fee cap and bps fee vectors', async () => {
  const vectors = JSON.parse(readFileSync(path.join(repoRoot, 'planning/v2/foundation/vectors.json'), 'utf8'));
  for (const row of vectors.payments) {
    const q = BigInt(row.q);
    const fee = (q * BigInt(row.bps)) / 10000n;
    assert.equal(fee.toString(), row.fee);
    assert.equal((q + fee).toString(), row.debit);
    assert.equal(q + fee <= BigInt(row.available), row.expected === 'allow');
  }

  const badFeeBps = makeSampleState();
  badFeeBps.settings.fee.bps = '101';
  assert.equal(isWellFormedState(badFeeBps), false);

  const unsortedDenied = makeSampleState();
  unsortedDenied.settings.deniedAddresses = [ENT_ADDR_3, ENT_ADDR_1];
  assert.equal(isWellFormedState(unsortedDenied), false);
  const unsortedMixedDenied = makeRichState();
  unsortedMixedDenied.settings.deniedAddresses = [PTR_KEY_ADDR, PTR_SCRIPT_ADDR, ENT_ADDR_3];
  assert.equal(isWellFormedState(unsortedMixedDenied), false);

  const decoded = await core.decode(await core.encode(makeSampleState()));
  assert.deepEqual(decoded.settings.deniedAddresses, [ENT_ADDR_3]);
  assert.equal(decoded.settings.vaultRules[0].maxNetworkFee, '2000000');
});

test('C-WP-01: owner threshold hash and ordering invariants', () => {
  const owners = { threshold: '2', keys: [KEY1, KEY2, KEY3] };
  assert.equal(
    ownersHash(owners),
    '0cf6cce71ac5f710677cbd9f40a113fe818acaf2e5d1ada42fd56dc8142709b4',
  );
  assert.equal(vaultId(SCRIPT_H), `${SCRIPT_H}00000000`);

  assert.throws(() => encodeOwners({ threshold: '3', keys: [KEY1, KEY2] }));
  assert.throws(() => encodeOwners({ threshold: '2', keys: [KEY2, KEY1] }));
  assert.throws(() => encodeOwners({ threshold: '1', keys: [KEY1, KEY1] }));
  assert.throws(() => encodeOwners({ threshold: '0', keys: [KEY1] }));
  assert.throws(() => vaultId('abcd'));
});

test('C-INV-01: marker identity and false tag/CBOR rejection', () => {
  assert.equal(MARKER_NAME_HEX, '575032');
  assert.equal(Buffer.from(MARKER_NAME_HEX, 'hex').toString('ascii'), 'WP2');

  // Action index 12 is outside 0..11
  assert.throws(() => decodeAction('d9050580'));
  // Invalid Bool tag 2 inside Grant.active or VaultState.paused
  assert.throws(() => decodeAction('d87c80'));
  // Negative integer inside Fund
  assert.throws(() => decodeAction('d87a9fd8799f4040ff20ff'));
  // Integer above 2^63 - 1 inside Fund
  assert.throws(() => decodeAction('d87a9fd8799f4040ff1b8000000000000000ff'));
});
