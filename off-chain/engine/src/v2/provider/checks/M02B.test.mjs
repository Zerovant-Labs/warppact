import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BLOCKFROST_PREPROD_SUNSET_AT_MS,
  BLOCKFROST_PREPROD_SUNSET_ISO,
  DEFAULT_KOIOS_PREPROD_URL,
  DEFAULT_MAX_STALE_MS,
  DEFAULT_READINESS_CACHE_MAX_AGE_MS,
  DEFAULT_READINESS_TIMEOUT_MS,
  DEMETER_BLOCKFROST_PREPROD_URL,
  LEGACY_BLOCKFROST_PREPROD_URL,
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  computeGenesisDigest,
  createBlockfrostV2Adapter,
  createDualObserverProvider,
  createFailoverProviderAdapter,
  createKoiosV2Adapter,
  createOgmiosKupoV2Adapter,
  createPreprodProviderRuntime,
  evaluateProviderMigration,
  hashDatumCborHex,
  slotToTimeMs,
} from '../index.ts';
import {
  PREPROD_DEFAULT_PROBE_ADDRESS,
  main as probeMain,
  parseProbeCliArgs,
  runPreprodProbe,
} from '../preprod-probe.ts';
import {
  BATCH_GATE_OWNERS,
  BATCH_GROUP_GATES,
  acquireExclusiveHostLock,
  computeSeedDigest,
  createDevnetBatchHarness,
  createYaciLifecycle,
  validateGateEvidence,
  verifyDevnetReadiness,
} from '../../../../../../devnet/v2/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');

const TEST_ADDR = 'addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t';
const TEST_ADDR_2 = 'addr_test1vpqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqc2l74f';
const POLICY_A = '11'.repeat(28);
const ASSET_HEX = '5553444d';
const INLINE_DATUM_HEX = 'd8799f00ff';
const INLINE_DATUM_HASH = hashDatumCborHex(INLINE_DATUM_HEX);
const TX_1 = 'aa'.repeat(32);
const TX_2 = 'bb'.repeat(32);
const TX_3 = 'cc'.repeat(32);
const BLK_1 = '12'.repeat(32);
const BLK_2 = '34'.repeat(32);
const BLK_FORK = '56'.repeat(32);

const PREPROD_TIP_SLOT = '141400000';
const PREPROD_TIP_TIME_MS = BigInt(slotToTimeMs(PREPROD_TIP_SLOT, PREPROD_ERA_PROFILE));
const PREPROD_TIP_TIME_SEC = Number(PREPROD_TIP_TIME_MS / 1000n);
const PREPROD_NOW_MS = PREPROD_TIP_TIME_MS + 5_000n;
const MOCK_BF_ID = `preprod${'0'.repeat(18)}`;
const MOCK_KOIOS_CRED = `koios${'0'.repeat(18)}`;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sampleParams(epoch) {
  return {
    epoch,
    min_fee_a: 44,
    min_fee_b: 155381,
    max_tx_size: 16384,
    max_val_size: '5000',
    coins_per_utxo_size: '4310',
    collateral_percent: 150,
    max_collateral_inputs: 3,
    price_mem: 0.0577,
    price_step: 0.0000721,
    max_tx_ex_mem: '14000000',
    max_tx_ex_steps: '10000000000',
    cost_models_raw: {
      PlutusV1: [1, 2],
      PlutusV2: [3, 4],
      PlutusV3: [5, 6],
    },
  };
}

function createPreprodMockFetch(overrides = {}) {
  let bfSubmitCalls = 0;
  let ogmiosSubmitCalls = 0;

  const fetcher = async (url, init = {}) => {
    if (overrides.handler) {
      const custom = await overrides.handler(String(url), init);
      if (custom) return custom;
    }
    const parsed = new URL(String(url));

    if (parsed.hostname.includes('blockfrost') || parsed.hostname.includes('dmtr')) {
      if (overrides.bfDown) {
        return jsonResponse({ error: `upstream fail ${overrides.bfLeak ?? ''}` }, overrides.bfStatus ?? 503);
      }
      const path = parsed.pathname.replace(/^\/api\/v0/, '');
      if (path === '/genesis') {
        return jsonResponse({
          network_magic: overrides.bfNetworkMagic ?? 1,
          system_start: 1654041600,
          epoch_length: 432000,
          slot_length: 1,
        });
      }
      if (path === `/blocks/${PREPROD_CHECKPOINT.height}`) {
        return jsonResponse({
          hash: overrides.bfCheckpointHash ?? PREPROD_CHECKPOINT.hash,
          height: Number(PREPROD_CHECKPOINT.height),
          slot: Number(PREPROD_CHECKPOINT.slot),
          epoch: 311,
        });
      }
      if (path === '/blocks/latest') {
        return jsonResponse({
          hash: overrides.bfTipHash ?? BLK_1,
          height: overrides.bfTipHeight ?? 5525000,
          slot: overrides.bfTipSlot ?? Number(PREPROD_TIP_SLOT),
          epoch: overrides.bfTipEpoch ?? 327,
          time: overrides.bfTipTimeSec ?? PREPROD_TIP_TIME_SEC,
        });
      }
      if (path === '/blocks/5524997') {
        return jsonResponse({
          hash: BLK_2,
          height: 5524997,
          slot: Number(PREPROD_TIP_SLOT) - 60,
          epoch: 327,
        });
      }
      if (path.startsWith(`/addresses/${encodeURIComponent(TEST_ADDR)}/utxos`)) {
        if (overrides.bfUtxos === null) {
          return jsonResponse({ status_code: 404, error: 'Not Found' }, 404);
        }
        if (parsed.searchParams.get('page') === '1') {
          return jsonResponse(
            overrides.bfUtxos ?? [
              {
                tx_hash: TX_1,
                output_index: 0,
                address: TEST_ADDR,
                amount: [
                  { unit: 'lovelace', quantity: '10000000' },
                  { unit: `${POLICY_A}${ASSET_HEX}`, quantity: '500' },
                ],
                inline_datum: INLINE_DATUM_HEX,
                data_hash: INLINE_DATUM_HASH,
                reference_script_hash: null,
              },
            ]
          );
        }
        return jsonResponse({}, 404);
      }
      if (path === `/txs/${TX_1}/utxos`) {
        return jsonResponse({
          hash: TX_1,
          inputs: [],
          outputs: [
            {
              output_index: 0,
              address: TEST_ADDR,
              amount: [
                { unit: 'lovelace', quantity: '10000000' },
                { unit: `${POLICY_A}${ASSET_HEX}`, quantity: '500' },
              ],
              inline_datum: INLINE_DATUM_HEX,
              data_hash: INLINE_DATUM_HASH,
              reference_script_hash: null,
              consumed_by_tx: null,
              collateral: false,
            },
          ],
        });
      }
      if (path === '/epochs/latest/parameters') {
        return jsonResponse(sampleParams(overrides.bfTipEpoch ?? 327));
      }
      if (path === '/utils/txs/evaluate' && init.method === 'POST') {
        return jsonResponse({
          result: { EvaluationResult: { 'spend:0': { memory: 12000, steps: 4500000 } } },
        });
      }
      if (path === '/tx/submit' && init.method === 'POST') {
        bfSubmitCalls++;
        if (overrides.bfSubmitStatus && overrides.bfSubmitStatus !== 200) {
          return jsonResponse({ error: 'bf submit failure' }, overrides.bfSubmitStatus);
        }
        return jsonResponse(TX_2);
      }
      return jsonResponse({}, 404);
    }

    if (parsed.hostname.includes('koios')) {
      const path = parsed.pathname.replace(/^\/api\/v1/, '');
      if (path === '/genesis') {
        return jsonResponse([
          {
            networkmagic: String(overrides.koiosNetworkMagic ?? 1),
            epochlength: '432000',
            slotlength: '1',
            systemstart: overrides.koiosSystemStart ?? 1654041600,
          },
        ]);
      }
      if (path === '/blocks') {
        return jsonResponse([
          {
            block_height: Number(PREPROD_CHECKPOINT.height),
            abs_slot: Number(PREPROD_CHECKPOINT.slot),
            hash: overrides.koiosCheckpointHash ?? PREPROD_CHECKPOINT.hash,
          },
        ]);
      }
      if (path === '/tip') {
        const tipRow = overrides.koiosUseBlockHeightOnly
          ? {
              hash: overrides.koiosTipHash ?? BLK_1,
              epoch_no: overrides.koiosTipEpoch ?? 327,
              abs_slot: overrides.koiosTipSlot ?? Number(PREPROD_TIP_SLOT),
              block_height: overrides.koiosTipHeight ?? 5525000,
              block_time: overrides.koiosTipTimeSec ?? PREPROD_TIP_TIME_SEC,
            }
          : {
              hash: overrides.koiosTipHash ?? BLK_1,
              epoch_no: overrides.koiosTipEpoch ?? 327,
              abs_slot: overrides.koiosTipSlot ?? Number(PREPROD_TIP_SLOT),
              block_no: overrides.koiosTipHeight ?? 5525000,
              block_time: overrides.koiosTipTimeSec ?? PREPROD_TIP_TIME_SEC,
            };
        return jsonResponse([tipRow]);
      }
      if (path === '/address_utxos' && init.method === 'POST') {
        if (overrides.koiosPaginated) {
          const offset = parsed.searchParams.get('offset');
          if (!offset) {
            return jsonResponse(
              Array.from({ length: 1000 }, (_, i) => ({
                tx_hash: i.toString(16).padStart(64, '0'),
                tx_index: 0,
                address: TEST_ADDR,
                value: '2000000',
                datum_hash: null,
                inline_datum: null,
                reference_script: null,
                asset_list: [],
              }))
            );
          }
          return jsonResponse([
            {
              tx_hash: TX_1,
              tx_index: 0,
              address: TEST_ADDR,
              value: '10000000',
              datum_hash: INLINE_DATUM_HASH,
              inline_datum: { bytes: INLINE_DATUM_HEX },
              reference_script: null,
              asset_list: [{ policy_id: POLICY_A, asset_name: null, quantity: '500' }],
            },
          ]);
        }
        return jsonResponse(
          overrides.koiosUtxos ?? [
            {
              tx_hash: TX_1,
              tx_index: 0,
              address: TEST_ADDR,
              value: '10000000',
              datum_hash: INLINE_DATUM_HASH,
              inline_datum: { bytes: INLINE_DATUM_HEX },
              reference_script: null,
              asset_list: [{ policy_id: POLICY_A, asset_name: ASSET_HEX, quantity: '500' }],
            },
          ]
        );
      }
      if (path === '/utxo_info' && init.method === 'POST') {
        return jsonResponse(
          overrides.koiosUtxos ?? [
            {
              tx_hash: TX_1,
              tx_index: 0,
              address: TEST_ADDR,
              value: '10000000',
              datum_hash: INLINE_DATUM_HASH,
              inline_datum: { bytes: INLINE_DATUM_HEX },
              reference_script: null,
              asset_list: [{ policy_id: POLICY_A, asset_name: ASSET_HEX, quantity: '500' }],
              is_spent: false,
            },
          ]
        );
      }
      if (path === '/epoch_params') {
        return jsonResponse([
          {
            epoch_no: 327,
            min_fee_a: 44,
            min_fee_b: 155381,
            max_tx_size: 16384,
            max_val_size: 5000,
            coins_per_utxo_size: '4310',
            collateral_percent: 150,
            max_collateral_inputs: 3,
            price_mem: 0.0577,
            price_step: 0.0000721,
            max_tx_ex_mem: '14000000',
            max_tx_ex_steps: '10000000000',
            cost_models: { PlutusV1: [1, 2], PlutusV2: [3, 4], PlutusV3: [5, 6] },
          },
        ]);
      }
      if (path === '/tx_info' && init.method === 'POST') {
        return jsonResponse([]);
      }
      return jsonResponse({}, 404);
    }

    if (parsed.port === '1337') {
      const req = JSON.parse(String(init.body));
      const reply = result => jsonResponse({ jsonrpc: '2.0', id: req.id, result });
      if (req.method === 'queryNetwork/genesisConfiguration') {
        return reply({
          networkMagic: 1,
          startTime: '2022-06-01T00:00:00Z',
          epochLength: 432000,
          slotLength: { milliseconds: 1000 },
        });
      }
      if (req.method === 'queryNetwork/tip') {
        return reply({
          slot: overrides.ogSlot ?? Number(PREPROD_TIP_SLOT),
          id: overrides.ogHash ?? BLK_1,
          height: overrides.ogHeight ?? 5525000,
        });
      }
      if (req.method === 'queryLedgerState/protocolParameters') {
        return reply({
          minFeeCoefficient: 44,
          minFeeConstant: { ada: { lovelace: 155381 } },
          maxTransactionSize: { bytes: 16384 },
          maxValueSize: { bytes: 5000 },
          minUtxoDepositCoefficient: 4310,
          collateralPercentage: 150,
          maxCollateralInputs: 3,
          scriptExecutionPrices: { memory: '577/10000', cpu: '721/10000000' },
          maxExecutionUnitsPerTransaction: { memory: 14000000, cpu: 10000000000 },
          plutusCostModels: { 'plutus:v1': [1, 2], 'plutus:v2': [3, 4], 'plutus:v3': [5, 6] },
        });
      }
      if (req.method === 'queryLedgerState/epoch') {
        return reply(327);
      }
      if (req.method === 'evaluateTransaction') {
        return reply([{ validator: { purpose: 'spend', index: 0 }, budget: { memory: 14000, cpu: 4800000 } }]);
      }
      if (req.method === 'submitTransaction') {
        ogmiosSubmitCalls++;
        return reply({ transaction: { id: TX_2 } });
      }
      return jsonResponse({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'unknown' } });
    }

    if (parsed.port === '1442') {
      if (parsed.pathname === '/checkpoints') {
        return jsonResponse([
          {
            slot_no: overrides.kupoSlot ?? Number(PREPROD_TIP_SLOT),
            header_hash: overrides.kupoHash ?? BLK_1,
          },
        ]);
      }
      if (parsed.pathname === `/matches/${encodeURIComponent(TEST_ADDR)}`) {
        return jsonResponse(
          overrides.kupoUtxos ?? [
            {
              transaction_id: TX_1,
              output_index: 0,
              address: TEST_ADDR,
              value: { coins: 10000000, assets: { [`${POLICY_A}.${ASSET_HEX}`]: 500 } },
              datum_hash: INLINE_DATUM_HASH,
              datum_type: 'inline',
              script_hash: null,
              created_at: { slot_no: Number(PREPROD_TIP_SLOT) - 60, header_hash: BLK_2, block_height: 5524997 },
            },
          ]
        );
      }
      if (parsed.pathname === `/datums/${INLINE_DATUM_HASH}`) {
        return jsonResponse({ datum: INLINE_DATUM_HEX });
      }
      if (parsed.pathname === `/matches/0@${TX_1}`) {
        return jsonResponse([
          {
            transaction_id: TX_1,
            output_index: 0,
            address: TEST_ADDR,
            value: { coins: 10000000, assets: { [`${POLICY_A}.${ASSET_HEX}`]: 500 } },
            datum_hash: INLINE_DATUM_HASH,
            datum_type: 'inline',
            script_hash: null,
            spent_at: null,
            created_at: { slot_no: Number(PREPROD_TIP_SLOT) - 60, header_hash: BLK_2, block_height: 5524997 },
          },
        ]);
      }
      return jsonResponse([], 200);
    }

    return jsonResponse({}, 404);
  };

  return {
    fetcher,
    getBfSubmitCalls: () => bfSubmitCalls,
    getOgmiosSubmitCalls: () => ogmiosSubmitCalls,
  };
}

test('M02B gate: strict tsc --noEmit, M02A regression, and stealth/secret hygiene pass', () => {
  const tscPath = resolve(ROOT, 'node_modules/typescript/bin/tsc');
  assert.equal(existsSync(tscPath), true);
  const out = execFileSync(
    process.execPath,
    [
      tscPath,
      '--noEmit',
      '--strict',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--allowImportingTsExtensions',
      resolve(ROOT, 'off-chain/engine/src/v2/provider/index.ts'),
      resolve(ROOT, 'off-chain/engine/src/v2/provider/preprod-probe.ts'),
      resolve(ROOT, 'devnet/v2/index.ts'),
    ],
    { cwd: ROOT, encoding: 'utf8', timeout: 30_000 }
  );
  assert.equal(out.trim(), '');

  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const tap = execFileSync(
    process.execPath,
    [
      '--test',
      '--test-reporter=tap',
      resolve(ROOT, 'off-chain/engine/src/v2/provider/checks/M02A.test.mjs'),
    ],
    { cwd: ROOT, env: childEnv, encoding: 'utf8', timeout: 30_000 }
  );
  assert.match(tap, /^# pass 6$/m);
  assert.match(tap, /^# fail 0$/m);
  assert.match(tap, /^# skipped 0$/m);
  assert.match(tap, /^# todo 0$/m);

  const ownedFiles = [
    'off-chain/engine/src/v2/provider/index.ts',
    'off-chain/engine/src/v2/provider/preprod-probe.ts',
    'off-chain/engine/src/v2/provider/checks/M02A.test.mjs',
    'off-chain/engine/src/v2/provider/checks/M02B.test.mjs',
    'devnet/v2/index.ts',
  ];
  const badChars = /[\u2013\u2014\u2018\u2019\u201c\u201d]/;
  const sigPattern = new RegExp(
    '\\b(' + ['clau' + 'de', 'gemi' + 'ni', 'antigrav' + 'ity', 'cod' + 'ex', 'l' + 'lm'].join('|') + ')\\b|' +
      'co-' + 'authored-' + 'by',
    'i'
  );
  for (const rel of ownedFiles) {
    const text = readFileSync(resolve(ROOT, rel), 'utf8');
    assert.equal(badChars.test(text), false, `Found non-ASCII dash or curly quote in ${rel}`);
    assert.equal(sigPattern.test(text), false, `Found prohibited signature token in ${rel}`);
  }
});

test('C-FIX-14 & C-GAP-22: Blockfrost 30 Dec 2026 sunset window, clean failover profile, and single-shot submit safety', async () => {
  assert.equal(BLOCKFROST_PREPROD_SUNSET_ISO, '2026-12-30T00:00:00.000Z');
  assert.equal(BLOCKFROST_PREPROD_SUNSET_AT_MS, '1798588800000');

  const sunsetMs = BigInt(BLOCKFROST_PREPROD_SUNSET_AT_MS);
  const preSunset = evaluateProviderMigration(
    { kind: 'blockfrost', network: 'preprod', baseUrl: LEGACY_BLOCKFROST_PREPROD_URL },
    sunsetMs - 1n
  );
  assert.equal(preSunset.legacy, true);
  assert.equal(preSunset.sunsetAtMs, BLOCKFROST_PREPROD_SUNSET_AT_MS);
  assert.equal(preSunset.expired, false);

  const atSunset = evaluateProviderMigration(
    { kind: 'blockfrost', network: 'preprod', baseUrl: LEGACY_BLOCKFROST_PREPROD_URL },
    sunsetMs
  );
  assert.equal(atSunset.legacy, true);
  assert.equal(atSunset.expired, true);

  const migratedDemeter = evaluateProviderMigration(
    { kind: 'blockfrost', network: 'preprod', baseUrl: DEMETER_BLOCKFROST_PREPROD_URL },
    sunsetMs + 86_400_000n
  );
  assert.equal(migratedDemeter.legacy, false);
  assert.equal(migratedDemeter.migrated, true);
  assert.equal(migratedDemeter.expired, false);

  // Expired legacy adapter refuses UTxO reads and evaluate calls as well as identity/submit
  const mock = createPreprodMockFetch();
  const expiredBf = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: LEGACY_BLOCKFROST_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: MOCK_BF_ID,
    fetch: mock.fetcher,
    clock: () => sunsetMs,
  });
  await assert.rejects(expiredBf.getUtxosAtAddress(TEST_ADDR), { code: 'STALE', reasonCode: 'PROVIDER_SUNSET' });
  await assert.rejects(expiredBf.evaluateTx('84a0'), { code: 'STALE', reasonCode: 'PROVIDER_SUNSET' });

  // Runtime transitions cleanly at 30 Dec 2026 sunset from legacy Blockfrost to Ogmios+Kupo while keeping Koios observer
  let currentNowMs = PREPROD_NOW_MS;
  const runtimeWithFallback = createPreprodProviderRuntime({
    blockfrost: {
      baseUrl: LEGACY_BLOCKFROST_PREPROD_URL,
      projectId: MOCK_BF_ID,
      fetch: mock.fetcher,
    },
    ogmiosKupo: {
      ogmiosUrl: 'http://127.0.0.1:1337',
      kupoUrl: 'http://127.0.0.1:1442',
      fetch: mock.fetcher,
    },
    koios: {
      baseUrl: DEFAULT_KOIOS_PREPROD_URL,
      fetch: mock.fetcher,
    },
    clock: () => currentNowMs,
  });
  assert.equal(runtimeWithFallback.migrationProfile, 'legacy-with-failover');
  const preAgree = await runtimeWithFallback.dual.verifyAgreement(currentNowMs);
  assert.equal(preAgree.agreed, true);
  assert.equal(preAgree.primaryTip.kind, 'blockfrost');

  // Crossing 30 Dec 2026 seamlessly switches primary to ogmios-kupo without losing dual observation
  currentNowMs = sunsetMs;
  const postMock = createPreprodMockFetch({
    ogSlot: Number(PREPROD_TIP_SLOT),
    koiosTipTimeSec: Number(sunsetMs / 1000n) - 5,
    bfTipTimeSec: Number(sunsetMs / 1000n) - 5,
  });
  const postSunsetRuntime = createPreprodProviderRuntime({
    blockfrost: {
      baseUrl: LEGACY_BLOCKFROST_PREPROD_URL,
      projectId: MOCK_BF_ID,
      fetch: postMock.fetcher,
    },
    ogmiosKupo: {
      ogmiosUrl: 'http://127.0.0.1:1337',
      kupoUrl: 'http://127.0.0.1:1442',
      fetch: postMock.fetcher,
    },
    koios: {
      baseUrl: DEFAULT_KOIOS_PREPROD_URL,
      fetch: postMock.fetcher,
    },
    clock: () => sunsetMs,
  });
  assert.equal(postSunsetRuntime.migrationProfile, 'post-sunset-ogmios-kupo');
  assert.equal(postSunsetRuntime.primary.kind, 'ogmios-kupo');

  // At sunset without ogmiosKupo or secondaryObserver, runtime fails closed rather than dropping independent dual observation
  assert.throws(
    () =>
      createPreprodProviderRuntime({
        blockfrost: {
          baseUrl: LEGACY_BLOCKFROST_PREPROD_URL,
          projectId: MOCK_BF_ID,
          fetch: mock.fetcher,
        },
        koios: {
          baseUrl: DEFAULT_KOIOS_PREPROD_URL,
          fetch: mock.fetcher,
        },
        clock: () => sunsetMs,
      }),
    { code: 'STALE', reasonCode: 'PROVIDER_SUNSET' }
  );

  // Failover adapter retries reads on primary outage, NEVER retries POST submit on AMBIGUOUS
  const downMock = createPreprodMockFetch({ bfDown: true, bfStatus: 503 });
  const downBf = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: DEMETER_BLOCKFROST_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: MOCK_BF_ID,
    retry: { attempts: 1, backoffMs: [0], sleep: async () => {} },
    fetch: downMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const ogFallback = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: downMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const failover = createFailoverProviderAdapter({
    primary: downBf,
    fallbacks: [ogFallback],
    clock: () => PREPROD_NOW_MS,
  });
  const foTip = await failover.getTip();
  assert.equal(foTip.kind, 'ogmios-kupo');
  assert.equal(failover.failoverHistory().length, 1);

  // Single-shot AMBIGUOUS submit on active primary MUST NOT fall over to secondary submit
  const ambMock = createPreprodMockFetch({ bfSubmitStatus: 500 });
  const ambBf = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: DEMETER_BLOCKFROST_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: MOCK_BF_ID,
    retry: { attempts: 1, backoffMs: [0], sleep: async () => {} },
    fetch: ambMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const ogSubmitBackup = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: ambMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const foSubmit = createFailoverProviderAdapter({
    primary: ambBf,
    fallbacks: [ogSubmitBackup],
    clock: () => PREPROD_NOW_MS,
  });
  const ambRes = await foSubmit.submitTx('84a0', TX_2);
  assert.equal(ambRes.outcome, 'AMBIGUOUS');
  assert.equal(ambMock.getBfSubmitCalls(), 1);
  assert.equal(ambMock.getOgmiosSubmitCalls(), 0);

  // Dual observer rejects overlapping failover endpoint
  const koiosObs = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: mock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const collidingFailover = createFailoverProviderAdapter({
    primary: ambBf,
    fallbacks: [koiosObs],
    clock: () => PREPROD_NOW_MS,
  });
  assert.throws(
    () =>
      createDualObserverProvider({
        primary: collidingFailover,
        observer: koiosObs,
        expectedNetwork: 'preprod',
        expectedGenesisHash: PREPROD_GENESIS_HASH,
      }),
    { code: 'INVALID', reasonCode: 'INVALID_CONFIG' }
  );
});

test('C-GAP-22 & C-V2-03: genesis digest, Koios real-world shapes, stale >120s health & write refusal, and dual evaluation', async () => {
  assert.equal(computeGenesisDigest(PREPROD_GENESIS_PARAMS), PREPROD_GENESIS_DIGEST);
  assert.notEqual(
    computeGenesisDigest({ ...PREPROD_GENESIS_PARAMS, networkMagic: 2 }),
    PREPROD_GENESIS_DIGEST
  );

  // Koios handles timezone-less ISO systemstart, block_height fallback, null asset_name, and >1000 UTxO pagination
  const mock = createPreprodMockFetch({
    koiosSystemStart: '2022-06-01 00:00:00',
    koiosUseBlockHeightOnly: true,
    koiosPaginated: true,
  });
  const koios = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    bearerToken: MOCK_KOIOS_CRED,
    fetch: mock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const kTip = await koios.getTip();
  assert.equal(kTip.height, '5525000');
  const pagedUtxos = await koios.getUtxosAtAddress(TEST_ADDR);
  assert.equal(pagedUtxos.length, 1001);
  const targetUtxo = pagedUtxos.find(u => u.ref === `${TX_1}#0`);
  assert.ok(targetUtxo);
  assert.equal(targetUtxo.assets[`${POLICY_A}.`], '500');

  // Individual adapter health refuses >120s stale tip (120,001ms) and passes at exact 120,000ms
  let staleNow = PREPROD_TIP_TIME_MS + BigInt(DEFAULT_MAX_STALE_MS);
  const bfHealthTest = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: DEMETER_BLOCKFROST_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: MOCK_BF_ID,
    fetch: createPreprodMockFetch().fetcher,
    clock: () => staleNow,
  });
  const at120 = await bfHealthTest.health();
  assert.equal(at120.ready, true);
  assert.equal(at120.reasonCode, null);

  staleNow = PREPROD_TIP_TIME_MS + BigInt(DEFAULT_MAX_STALE_MS) + 1n;
  const over120 = await bfHealthTest.health();
  assert.equal(over120.ready, false);
  assert.equal(over120.reasonCode, 'TIP_STALE');
  assert.equal(over120.ageMs, '120001');

  // Dual observer refuses >120s stale writes on getProtocolParameters, evaluateTx, resolveVerifiedUtxos, and reports unhealthy
  const og = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createPreprodMockFetch().fetcher,
    clock: () => staleNow,
  });
  const koiosFresh = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createPreprodMockFetch().fetcher,
    clock: () => staleNow,
  });
  const dual = createDualObserverProvider({
    primary: og,
    observer: koiosFresh,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock: () => staleNow,
  });
  const staleHealth = await dual.health();
  assert.equal(staleHealth.ready, false);
  assert.equal(staleHealth.reasonCode, 'TIP_STALE');
  await assert.rejects(dual.getProtocolParameters(), { code: 'STALE', reasonCode: 'TIP_STALE' });
  await assert.rejects(dual.evaluateTx('84a0'), { code: 'STALE', reasonCode: 'TIP_STALE' });
  await assert.rejects(dual.resolveVerifiedUtxos([`${TX_1}#0`]), { code: 'STALE', reasonCode: 'TIP_STALE' });

  // Fresh dual observer succeeds for params, eval, and UTxO agreement
  staleNow = PREPROD_NOW_MS;
  const freshHealth = await dual.health();
  assert.equal(freshHealth.ready, true);
  const params = await dual.getProtocolParameters();
  assert.equal(params.epoch, 327);
  const evalUnits = await dual.evaluateTx('84a0');
  assert.equal(evalUnits[0].mem, 14000);
});

test('C-FIX-13: preprod runtime readiness distinguishes 60s cached reads from fail-closed writes', async () => {
  assert.equal(DEFAULT_READINESS_TIMEOUT_MS, 12_000);
  assert.equal(DEFAULT_READINESS_CACHE_MAX_AGE_MS, 60_000);

  let monoMs = 10_000;
  let wallMs = PREPROD_NOW_MS;
  let hangKoios = false;
  let pendingRelease = null;

  const mock = createPreprodMockFetch({
    handler: async url => {
      if (hangKoios && String(url).includes('koios')) {
        return new Promise(resolveHang => {
          pendingRelease = () => resolveHang(jsonResponse([]));
        });
      }
      return null;
    },
  });

  const runtime = createPreprodProviderRuntime({
    ogmiosKupo: {
      ogmiosUrl: 'http://127.0.0.1:1337',
      kupoUrl: 'http://127.0.0.1:1442',
      fetch: mock.fetcher,
    },
    koios: {
      baseUrl: DEFAULT_KOIOS_PREPROD_URL,
      fetch: mock.fetcher,
    },
    readinessTimeoutMs: 25,
    readinessCacheMaxAgeMs: 60_000,
    nowMs: () => monoMs,
    clock: () => wallMs,
  });

  const live = await runtime.readiness.checkReadiness();
  assert.equal(live.ready, true);
  assert.equal(live.mode, 'live');
  assert.equal(live.writeAllowed, true);
  const writeOk = await runtime.readiness.verifyWriteReady();
  assert.equal(writeOk.agreed, true);

  // Within 60s on timeout: checkReadiness serves cached read health, writeAllowed=false, verifyWriteReady FAILS CLOSED
  monoMs = 40_000;
  hangKoios = true;
  const cached = await runtime.readiness.checkReadiness();
  assert.equal(cached.ready, true);
  assert.equal(cached.mode, 'cached');
  assert.equal(cached.cached, true);
  assert.equal(cached.cacheAgeMs, 30_000);
  assert.equal(cached.writeAllowed, false);
  await assert.rejects(runtime.readiness.verifyWriteReady(), {
    code: 'STALE',
    reasonCode: 'PROVIDER_TIMEOUT',
  });
  pendingRelease?.();

  // Past 60s on timeout: readiness itself fails closed
  monoMs = 70_001;
  const expired = await runtime.readiness.checkReadiness();
  assert.equal(expired.ready, false);
  assert.equal(expired.mode, 'fail_closed');
  assert.equal(expired.reasonCode, 'PROVIDER_TIMEOUT');
  assert.equal(expired.advisory, 'READINESS_CACHE_EXPIRED');
  pendingRelease?.();
});

test('C-FIX-14, C-GAP-22, C-V2-03: preprod-probe.ts runs read-only offline with env secrets scrubbed', async () => {
  const parsed = parseProbeCliArgs(['--address', TEST_ADDR_2, '--no-checkpoint', '--json'], {});
  assert.equal(parsed.probeAddress, TEST_ADDR_2);
  assert.equal(parsed.useCheckpoint, false);
  assert.equal(PREPROD_DEFAULT_PROBE_ADDRESS, TEST_ADDR);

  const mock = createPreprodMockFetch();

  // 1. Missing BLOCKFROST_PROJECT_ID fails cleanly without crashing or needing real key
  const missingReport = await runPreprodProbe({
    env: {},
    fetch: mock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  assert.equal(missingReport.ok, false);
  assert.equal(missingReport.readOnly, true);
  assert.equal(missingReport.reasonCode, 'INVALID_CONFIG');
  assert.equal(missingReport.identity.koios !== null, true);
  assert.equal(missingReport.identity.blockfrost, null);

  // 2. Healthy Blockfrost + Koios Preprod probe passes and agrees on genesis, tip, and UTxO
  const okReport = await runPreprodProbe({
    env: {
      BLOCKFROST_PROJECT_ID: MOCK_BF_ID,
      WP_KOIOS_BEARER_TOKEN: MOCK_KOIOS_CRED,
    },
    outref: `${TX_1}#0`,
    fetch: mock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  assert.equal(okReport.ok, true);
  assert.equal(okReport.identity.genesisMatch, true);
  assert.equal(okReport.tipComparison.agreed, true);
  assert.equal(okReport.tipComparison.slotDiff, '0');
  assert.equal(okReport.utxoComparison.agreed, true);
  assert.equal(okReport.utxoComparison.primaryCount, 1);
  assert.equal(okReport.utxoComparison.resolvedOutref?.ref, `${TX_1}#0`);
  assert.equal(okReport.readiness?.ready, true);

  // 3. UTxO mismatch or tip fork fails probe cleanly with scrubbed error text
  const mismatchMock = createPreprodMockFetch({ bfTipHash: BLK_FORK });
  const forkReport = await runPreprodProbe({
    env: { BLOCKFROST_PROJECT_ID: MOCK_BF_ID },
    fetch: mismatchMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  assert.equal(forkReport.ok, false);
  assert.equal(forkReport.reasonCode, 'TIP_MISMATCH');

  const leakMock = createPreprodMockFetch({ bfDown: true, bfStatus: 502, bfLeak: MOCK_BF_ID });
  const outLines = [];
  const code = await probeMain(
    ['--address', TEST_ADDR],
    { BLOCKFROST_PROJECT_ID: MOCK_BF_ID },
    {
      fetch: leakMock.fetcher,
      writeOut: t => outLines.push(t),
      writeErr: t => outLines.push(t),
    }
  );
  assert.equal(code, 1);
  assert.equal(outLines.join('\n').includes(MOCK_BF_ID), false);

  const okLines = [];
  const helpCode = await probeMain(
    ['--help'],
    {},
    { writeOut: t => okLines.push(t), writeErr: t => okLines.push(t) }
  );
  assert.equal(helpCode, 0);
  assert.match(okLines.join('\n'), /BLOCKFROST_PROJECT_ID/);
});

test('C-FIX-11 & C-V2-03: Yaci STARTUP_TIMEOUT scoped retry, corrupt lock reclamation, and S1/S2 batched harness', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-m02b-devnet-'));
  try {
    const lockPath = join(workDir, 'yaci.lock');
    const snapshotPath = join(workDir, 'snapshot.json');
    const pidFilePath = join(workDir, 'yaci-cli.pid');

    // 1. Corrupt lock older than staleLockAfterMs is reclaimed; recent corrupt lock is rejected
    writeFileSync(lockPath, '{corrupt', 'utf8');
    await assert.rejects(
      acquireExclusiveHostLock({
        lockFilePath: lockPath,
        bookingId: 'corrupt-fresh',
        staleLockAfterMs: 60_000,
        checkPorts: async () => {},
        clock: () => Date.now(),
      }),
      { code: 'LOCK_HELD' }
    );
    const oldTime = new Date(Date.now() - 120_000);
    utimesSync(lockPath, oldTime, oldTime);
    const reclaimedCorrupt = await acquireExclusiveHostLock({
      lockFilePath: lockPath,
      bookingId: 'corrupt-expired',
      staleLockAfterMs: 60_000,
      checkPorts: async () => {},
      clock: () => Date.now(),
    });
    assert.equal(reclaimedCorrupt.reclaimedStaleLock, true);
    reclaimedCorrupt.release();

    // 2. STARTUP_TIMEOUT on attempt 1 cleans up and succeeds on the single scoped retry; exhausting 2 timeouts fails closed
    const devnetGenesis = {
      networkMagic: 42,
      systemStartMs: '1700000000000',
      epochLength: 600,
      slotLengthMs: '1000',
      genesisHash: 'dd'.repeat(32),
    };
    const pidAlive = new Set();
    const kills = [];
    let spawnAttempt = 0;
    let nowMs = 1_700_000_020_000;
    let pollCount = 0;
    const fundedRef = `${TX_1}#0`;

    const mockYaciFetch = async (url, init = {}) => {
      const u = new URL(String(url));
      if (spawnAttempt === 1) {
        return jsonResponse({}, 503);
      }
      if (u.pathname === '/api/v1/genesis') {
        return jsonResponse({
          network_magic: 42,
          system_start: '2023-11-14T22:13:20Z',
          epoch_length: 600,
          slot_length: 1,
          genesis_hash: devnetGenesis.genesisHash,
        });
      }
      if (u.pathname === '/api/v1/blocks/latest') {
        const h = pollCount >= 2 ? 3 : 0;
        return jsonResponse({
          hash: h >= 3 ? BLK_1 : BLK_2,
          height: h,
          slot: h,
          epoch: 0,
          time: Math.floor(nowMs / 1000),
        });
      }
      if (u.pathname === '/api/v1/blocks/3') {
        return jsonResponse({ hash: BLK_1, height: 3, slot: 3, epoch: 0 });
      }
      if (u.pathname === '/local-cluster/api/admin/devnet/tip') {
        pollCount++;
        return jsonResponse({ tips: [{ nodeName: 'node-1', blockNumber: pollCount >= 2 ? 3 : 0 }] });
      }
      if (u.pathname === '/local-cluster/api/addresses/topup' && init.method === 'POST') {
        return jsonResponse({ ok: true });
      }
      if (u.pathname === `/api/v1/txs/${TX_1}/utxos`) {
        return jsonResponse({ hash: TX_1, outputs: [{ output_index: 0, consumed_by_tx: null }] });
      }
      return jsonResponse({}, 404);
    };

    const timeoutRetryLifecycle = createYaciLifecycle({
      lockFilePath: lockPath,
      snapshotFilePath: snapshotPath,
      pidFilePath,
      expectedGenesis: devnetGenesis,
      startupTimeoutMs: 100,
      pollIntervalMs: 1,
      shutdownGraceMs: 5,
      maxStartupRetries: 1,
      commandExists: () => true,
      checkPorts: async () => {},
      isPidAlive: p => pidAlive.has(p),
      killProcess: (p, sig) => {
        kills.push({ p, sig });
        if (sig === 'SIGKILL') pidAlive.delete(p);
      },
      spawnProcess: () => {
        spawnAttempt++;
        pollCount = 0;
        const pid = 8100 + spawnAttempt;
        pidAlive.add(pid);
        writeFileSync(pidFilePath, String(pid), 'utf8');
        return { pid, exited: new Promise(() => {}) };
      },
      fetch: mockYaciFetch,
      clock: () => (nowMs += 10),
      sleep: async () => {},
    });

    const recovered = await timeoutRetryLifecycle.start({
      bookingId: 'timeout-retry',
      requiredFundedRefs: [fundedRef],
    });
    assert.equal(spawnAttempt, 2);
    assert.equal(recovered.attempts[0].code, 'STARTUP_TIMEOUT');
    assert.equal(recovered.attempts[0].cleanedUp, true);
    assert.equal(recovered.attempts[1].outcome, 'ready');
    assert.ok(kills.some(k => k.p === 8101 && k.sig === 'SIGTERM'));
    await recovered.teardown();
    assert.equal(existsSync(lockPath), false);

    // Exhausting both attempts on timeout throws STARTUP_TIMEOUT with zero third spawn
    let alwaysTimeoutSpawns = 0;
    const alwaysTimeout = createYaciLifecycle({
      lockFilePath: lockPath,
      snapshotFilePath: snapshotPath,
      pidFilePath,
      expectedGenesis: devnetGenesis,
      startupTimeoutMs: 20,
      pollIntervalMs: 1,
      shutdownGraceMs: 5,
      maxStartupRetries: 1,
      commandExists: () => true,
      checkPorts: async () => {},
      isPidAlive: p => pidAlive.has(p),
      killProcess: (p, sig) => {
        if (sig === 'SIGKILL') pidAlive.delete(p);
      },
      spawnProcess: () => {
        alwaysTimeoutSpawns++;
        const pid = 8200 + alwaysTimeoutSpawns;
        pidAlive.add(pid);
        return { pid, exited: new Promise(() => {}) };
      },
      fetch: async () => jsonResponse({}, 503),
      clock: () => (nowMs += 15),
      sleep: async () => {},
    });
    await assert.rejects(alwaysTimeout.start({ bookingId: 'always-timeout' }), {
      code: 'STARTUP_TIMEOUT',
    });
    assert.equal(alwaysTimeoutSpawns, 2);
    assert.equal(existsSync(lockPath), false);

    // Verify readiness rejects bad numeric /genesis payload with GENESIS_MISMATCH
    await assert.rejects(
      verifyDevnetReadiness({
        apiUrl: 'http://127.0.0.1:8080/api/v1',
        adminUrl: 'http://127.0.0.1:10000',
        expectedGenesis: devnetGenesis,
        startupTimeoutMs: 100,
        pollIntervalMs: 1,
        fetch: async () => jsonResponse({ network_magic: 42, epoch_length: 600, slot_length: 'bad' }),
      }),
      { code: 'GENESIS_MISMATCH' }
    );

    // 3. Batched S1/S2 harness: S1 (M03..M07) and S2 (M09..M12) execute with 1 start per group (2 total)
    assert.deepEqual(BATCH_GROUP_GATES.S1, ['M03', 'M04', 'M05', 'M06', 'M07']);
    assert.deepEqual(BATCH_GROUP_GATES.S2, ['M09', 'M10', 'M11', 'M12']);
    assert.equal(BATCH_GATE_OWNERS.M06, 'W03');

    const seedFixture = {
      genesisHash: devnetGenesis.genesisHash,
      seedDigest: computeSeedDigest({
        genesisHash: devnetGenesis.genesisHash,
        fundedRefs: [fundedRef],
      }),
      fundedRefs: [fundedRef],
    };

    let batchSpawns = 0;
    let batchBlock = 0;
    const hashForHeight = h => (h === 0 ? BLK_2 : BLK_1);
    const harness = createDevnetBatchHarness({
      lockFilePath: lockPath,
      snapshotFilePath: snapshotPath,
      pidFilePath,
      expectedGenesis: devnetGenesis,
      startupTimeoutMs: 5_000,
      pollIntervalMs: 1,
      shutdownGraceMs: 5,
      commandExists: () => true,
      checkPorts: async () => {},
      isPidAlive: p => pidAlive.has(p),
      killProcess: (p, sig) => {
        if (sig === 'SIGKILL' || sig === 'SIGTERM') pidAlive.delete(p);
      },
      spawnProcess: () => {
        batchSpawns++;
        batchBlock = 0;
        const pid = 8300 + batchSpawns;
        pidAlive.add(pid);
        writeFileSync(pidFilePath, String(pid), 'utf8');
        return { pid, exited: new Promise(() => {}) };
      },
      fetch: async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/v1/genesis') {
          return jsonResponse({
            network_magic: 42,
            system_start: 1700000000,
            epoch_length: 600,
            slot_length: 1,
            genesis_hash: devnetGenesis.genesisHash,
          });
        }
        if (u.pathname === '/api/v1/blocks/latest') {
          return jsonResponse({
            hash: hashForHeight(batchBlock),
            height: batchBlock,
            slot: batchBlock,
            epoch: 0,
            time: Math.floor(nowMs / 1000),
          });
        }
        const blkMatch = /^\/api\/v1\/blocks\/([0-9]+)$/.exec(u.pathname);
        if (blkMatch) {
          const h = Number(blkMatch[1]);
          return jsonResponse({ hash: hashForHeight(h), height: h, slot: h, epoch: 0 });
        }
        if (u.pathname === '/local-cluster/api/admin/devnet/tip') {
          const reported = batchBlock;
          batchBlock++;
          return jsonResponse({ tips: [{ nodeName: 'node-1', blockNumber: reported }] });
        }
        if (u.pathname === '/local-cluster/api/addresses/topup' && init.method === 'POST') {
          return jsonResponse({ ok: true });
        }
        if (u.pathname === `/api/v1/txs/${TX_1}/utxos`) {
          return jsonResponse({ hash: TX_1, outputs: [{ output_index: 0, consumed_by_tx: null }] });
        }
        return jsonResponse({}, 404);
      },
      clock: () => (nowMs += 5),
      sleep: async () => {},
    });

    const makeEvidence = (group, gate, caseId) => ({
      group,
      gate,
      owner: BATCH_GATE_OWNERS[gate],
      caseIds: [caseId],
      txIds: [TX_2],
      consumedRefs: [fundedRef],
      beforeUtxos: [{ ref: fundedRef, address: TEST_ADDR, lovelace: '50000000' }],
      afterUtxos: [{ ref: `${TX_2}#0`, address: TEST_ADDR, lovelace: '48000000' }],
      units: { lovelace: '48000000' },
      point: { slot: '3', block: BLK_1 },
      witnessed: true,
    });

    const s1Report = await harness.runBatch({
      group: 'S1',
      seedFixture,
      bookings: [
        { group: 'S1', gate: 'M03', owner: 'W01', caseIds: ['C-V2-04'], run: async () => makeEvidence('S1', 'M03', 'C-V2-04') },
        { group: 'S1', gate: 'M04', owner: 'W02', caseIds: ['C-V2-05'], run: async () => makeEvidence('S1', 'M04', 'C-V2-05') },
        { group: 'S1', gate: 'M05', owner: 'W05', caseIds: ['C-WP-13'], run: async () => makeEvidence('S1', 'M05', 'C-WP-13') },
        { group: 'S1', gate: 'M06', owner: 'W03', caseIds: ['C-V2-07'], run: async () => makeEvidence('S1', 'M06', 'C-V2-07') },
        { group: 'S1', gate: 'M07', owner: 'W04', caseIds: ['C-P0-07'], run: async () => makeEvidence('S1', 'M07', 'C-P0-07') },
      ],
    });
    assert.equal(s1Report.startsUsed, 1);
    assert.equal(s1Report.reusesUsed, 4);
    assert.equal(s1Report.teardownCompleted, true);
    assert.equal(existsSync(lockPath), false);

    const s2Report = await harness.runBatch({
      group: 'S2',
      seedFixture,
      bookings: [
        { group: 'S2', gate: 'M09', owner: 'W06', caseIds: ['C-BIZ-03'], run: async () => makeEvidence('S2', 'M09', 'C-BIZ-03') },
        { group: 'S2', gate: 'M10', owner: 'W07', caseIds: ['C-BIZ-04'], run: async () => makeEvidence('S2', 'M10', 'C-BIZ-04') },
        { group: 'S2', gate: 'M11', owner: 'W08', caseIds: ['C-BIZ-06'], run: async () => makeEvidence('S2', 'M11', 'C-BIZ-06') },
        { group: 'S2', gate: 'M12', owner: 'W08', caseIds: ['C-BIZ-07'], run: async () => makeEvidence('S2', 'M12', 'C-BIZ-07') },
      ],
    });
    assert.equal(s2Report.startsUsed, 1);
    assert.equal(s2Report.reusesUsed, 3);
    assert.equal(batchSpawns, 2);
    assert.equal(existsSync(lockPath), false);

    // Negative evidence checks: unconsumed input, missing witness, wrong owner rejected cleanly
    assert.throws(
      () =>
        validateGateEvidence({
          ...makeEvidence('S1', 'M06', 'C-V2-07'),
          afterUtxos: [{ ref: fundedRef, address: TEST_ADDR, lovelace: '50000000' }],
        }),
      { code: 'INVALID_CONFIG' }
    );
    assert.throws(
      () =>
        validateGateEvidence({
          ...makeEvidence('S1', 'M06', 'C-V2-07'),
          witnessed: false,
        }),
      { code: 'INVALID_CONFIG' }
    );
    assert.throws(
      () =>
        validateGateEvidence({
          ...makeEvidence('S1', 'M06', 'C-V2-07'),
          owner: 'W01',
        }),
      { code: 'INVALID_CONFIG' }
    );

    // Booking failure inside S1 batch tears down devnet immediately without retrying gate
    let failedRuns = 0;
    await assert.rejects(
      harness.runBatch({
        group: 'S1',
        seedFixture,
        bookings: [
          {
            group: 'S1',
            gate: 'M06',
            owner: 'W03',
            caseIds: ['C-V2-07'],
            run: async () => {
              failedRuns++;
              throw new Error('gate M06 assertion failed');
            },
          },
        ],
      }),
      /gate M06 assertion failed/
    );
    assert.equal(failedRuns, 1);
    assert.equal(existsSync(lockPath), false);
    void TX_3;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
