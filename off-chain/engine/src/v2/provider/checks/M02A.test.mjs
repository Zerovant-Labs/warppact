import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as v2 from '../../../../../../shared/v2/index.ts';
import {
  DEFAULT_KOIOS_PREPROD_URL,
  DEFAULT_MAX_STALE_MS,
  DEFAULT_READINESS_CACHE_MAX_AGE_MS,
  DEFAULT_READINESS_TIMEOUT_MS,
  LEGACY_BLOCKFROST_PREPROD_URL,
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  ProviderV2Error,
  createBlockfrostV2Adapter,
  createDualObserverProvider,
  createKoiosV2Adapter,
  createOgmiosKupoV2Adapter,
  createProviderReadiness,
  evaluateProviderMigration,
  hashDatumCborHex,
  scrubProviderSecret,
  slotToTimeMs,
  validateEndpointUrl,
} from '../index.ts';
import {
  DEFAULT_DEVNET_PORTS,
  DevnetLifecycleError,
  MAX_SCOPED_STARTUP_RETRIES,
  acquireExclusiveHostLock,
  createSeededSnapshotStore,
  createYaciLifecycle,
  verifyDevnetReadiness,
} from '../../../../../../devnet/v2/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');

const DEVNET_GENESIS_HASH = 'cc'.repeat(32);
const DEVNET_GENESIS_PARAMS = {
  networkMagic: 42,
  systemStartMs: '1700000000000',
  epochLength: 600,
  slotLengthMs: '1000',
};
const DEVNET_ERA_PROFILE = {
  zeroTimeMs: '1700000000000',
  zeroSlot: '0',
  slotLengthMs: '1000',
  ttlSlots: '30',
};

const TEST_ADDR = 'addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t';
const POLICY_A = '11'.repeat(28);
const ASSET_HEX = '5553444d';
const INLINE_DATUM_HEX = 'd8799f00ff';
const INLINE_DATUM_HASH = hashDatumCborHex(INLINE_DATUM_HEX);
const TX_1 = 'aa'.repeat(32);
const TX_2 = 'bb'.repeat(32);
const BLK_1 = '12'.repeat(32);
const BLK_2 = '34'.repeat(32);
const BLK_FORK = '56'.repeat(32);

const PREPROD_TIP_SLOT = '134599000';
const PREPROD_TIP_TIME_MS = BigInt(slotToTimeMs(PREPROD_TIP_SLOT, PREPROD_ERA_PROFILE));
const PREPROD_TIP_TIME_SEC = Number(PREPROD_TIP_TIME_MS / 1000n);
const PREPROD_NOW_MS = PREPROD_TIP_TIME_MS + 5_000n;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sampleBlockfrostParams(epoch) {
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

function createMockBlockfrostFetch(overrides = {}) {
  let submitCalls = 0;
  const fetcher = async (url, init = {}) => {
    if (overrides.handler) {
      const custom = await overrides.handler(String(url), init);
      if (custom) return custom;
    }
    const parsed = new URL(String(url));
    const path = parsed.pathname.replace(/^\/api\/v0/, '').replace(/^\/api\/v1/, '');

    if (path === '/genesis') {
      return jsonResponse({
        network_magic: overrides.networkMagic ?? 1,
        system_start: 1654041600,
        epoch_length: 432000,
        slot_length: 1,
      });
    }
    if (path === `/blocks/${PREPROD_CHECKPOINT.height}`) {
      return jsonResponse({
        hash: overrides.checkpointHash ?? PREPROD_CHECKPOINT.hash,
        height: Number(PREPROD_CHECKPOINT.height),
        slot: Number(PREPROD_CHECKPOINT.slot),
        epoch: 311,
      });
    }
    if (path === '/blocks/latest') {
      return jsonResponse({
        hash: overrides.tipHash ?? BLK_1,
        height: overrides.tipHeight ?? 5215720,
        slot: overrides.tipSlot ?? Number(PREPROD_TIP_SLOT),
        epoch: overrides.tipEpoch ?? 311,
        time: overrides.tipTimeSec ?? PREPROD_TIP_TIME_SEC,
      });
    }
    if (path === `/blocks/${5215717}`) {
      return jsonResponse({
        hash: BLK_2,
        height: 5215717,
        slot: Number(PREPROD_TIP_SLOT) - 60,
        epoch: 311,
      });
    }
    if (path.startsWith(`/addresses/${encodeURIComponent(TEST_ADDR)}/utxos`)) {
      const page = parsed.searchParams.get('page');
      if (overrides.paginated && page === '1') {
        const rows = Array.from({ length: 100 }, (_, i) => ({
          tx_hash: i.toString(16).padStart(64, '0'),
          output_index: 0,
          address: TEST_ADDR,
          amount: [{ unit: 'lovelace', quantity: '2000000' }],
          inline_datum: null,
          data_hash: null,
          reference_script_hash: null,
        }));
        return jsonResponse(rows);
      }
      if (overrides.paginated && page === '2') {
        return jsonResponse([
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
        ]);
      }
      if (page === '1') {
        return jsonResponse(
          overrides.utxos ?? [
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
    if (path === `/txs/${TX_1}`) {
      return jsonResponse({
        hash: TX_1,
        block: BLK_2,
        block_height: 5215717,
        slot: Number(PREPROD_TIP_SLOT) - 60,
        valid_contract: true,
      });
    }
    if (path === '/epochs/latest/parameters') {
      return jsonResponse(sampleBlockfrostParams(overrides.tipEpoch ?? 311));
    }
    if (path === '/utils/txs/evaluate' && init.method === 'POST') {
      return jsonResponse({
        result: { EvaluationResult: { 'spend:0': { memory: 12000, steps: 4500000 } } },
      });
    }
    if (path === '/tx/submit' && init.method === 'POST') {
      submitCalls++;
      if (overrides.submitStatus && overrides.submitStatus !== 200) {
        return jsonResponse({ error: 'submit error' }, overrides.submitStatus);
      }
      return jsonResponse(TX_2);
    }
    return jsonResponse({}, 404);
  };
  return { fetcher, getSubmitCalls: () => submitCalls };
}

function createMockKoiosFetch(overrides = {}) {
  let submitCalls = 0;
  const fetcher = async (url, init = {}) => {
    if (overrides.handler) {
      const custom = await overrides.handler(String(url), init);
      if (custom) return custom;
    }
    const parsed = new URL(String(url));
    const path = parsed.pathname.replace(/^\/api\/v1/, '');

    if (path === '/genesis') {
      return jsonResponse([
        {
          networkmagic: String(overrides.networkMagic ?? 1),
          epochlength: '432000',
          slotlength: '1',
          systemstart: '2022-06-01T00:00:00Z',
        },
      ]);
    }
    if (path === '/blocks' && parsed.searchParams.get('block_height') === `eq.${PREPROD_CHECKPOINT.height}`) {
      return jsonResponse([
        {
          block_height: Number(PREPROD_CHECKPOINT.height),
          abs_slot: Number(PREPROD_CHECKPOINT.slot),
          hash: overrides.checkpointHash ?? PREPROD_CHECKPOINT.hash,
        },
      ]);
    }
    if (path === '/tip') {
      return jsonResponse([
        {
          hash: overrides.tipHash ?? BLK_1,
          epoch_no: overrides.tipEpoch ?? 311,
          abs_slot: overrides.tipSlot ?? Number(PREPROD_TIP_SLOT),
          block_no: overrides.tipHeight ?? 5215720,
          block_time: overrides.tipTimeSec ?? PREPROD_TIP_TIME_SEC,
        },
      ]);
    }
    if (path === '/address_utxos' && init.method === 'POST') {
      return jsonResponse(
        overrides.utxos ?? [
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
      if (overrides.utxoSpent) {
        return jsonResponse([{ tx_hash: TX_1, tx_index: 0, address: TEST_ADDR, value: '10000000', is_spent: true }]);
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
          asset_list: [{ policy_id: POLICY_A, asset_name: ASSET_HEX, quantity: '500' }],
          is_spent: false,
        },
      ]);
    }
    if (path === '/epoch_params') {
      return jsonResponse([
        {
          epoch_no: overrides.tipEpoch ?? 311,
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
          cost_models: { PlutusV1: [1, 2], PlutusV2: [3, 4], PlutusV3: [5, 6] },
        },
      ]);
    }
    if (path === '/tx_info' && init.method === 'POST') {
      if (overrides.txUnseen) {
        return jsonResponse([]);
      }
      return jsonResponse([
        {
          tx_hash: TX_1,
          block_hash: overrides.txBlock ?? BLK_2,
          block_height: overrides.txHeight ?? 5215717,
          absolute_slot: Number(PREPROD_TIP_SLOT) - 60,
          valid_contract: overrides.validContract ?? true,
          outputs: [
            {
              tx_hash: TX_1,
              tx_index: 0,
              address: TEST_ADDR,
              value: '10000000',
              datum_hash: INLINE_DATUM_HASH,
              inline_datum: { bytes: INLINE_DATUM_HEX },
              reference_script: null,
              asset_list: [{ policy_id: POLICY_A, asset_name: ASSET_HEX, quantity: '500' }],
              collateral: false,
            },
          ],
        },
      ]);
    }
    if (path === '/submittx' && init.method === 'POST') {
      submitCalls++;
      return jsonResponse(TX_2);
    }
    return jsonResponse({}, 404);
  };
  return { fetcher, getSubmitCalls: () => submitCalls };
}

function createMockOgmiosKupoFetch(overrides = {}) {
  const fetcher = async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.port === '1337') {
      const req = JSON.parse(String(init.body));
      const reply = result => jsonResponse({ jsonrpc: '2.0', id: req.id, result });
      if (req.method === 'queryNetwork/genesisConfiguration') {
        return reply({
          networkMagic: overrides.networkMagic ?? 1,
          startTime: '2022-06-01T00:00:00Z',
          epochLength: 432000,
          slotLength: { milliseconds: 1000 },
        });
      }
      if (req.method === 'queryNetwork/tip') {
        return reply({
          slot: overrides.tipSlot ?? Number(PREPROD_TIP_SLOT),
          id: overrides.tipHash ?? BLK_1,
          height: overrides.tipHeight ?? 5215720,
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
        return reply(311);
      }
      if (req.method === 'evaluateTransaction') {
        return reply([{ validator: { purpose: 'spend', index: 0 }, budget: { memory: 12000, cpu: 4500000 } }]);
      }
      if (req.method === 'submitTransaction') {
        if (overrides.submitError) {
          return jsonResponse({ jsonrpc: '2.0', id: req.id, error: { code: -1, message: 'rejected' } });
        }
        return reply({ transaction: { id: TX_2 } });
      }
      return jsonResponse({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'not found' } });
    }

    if (parsed.port === '1442') {
      const path = parsed.pathname;
      if (path === '/checkpoints') {
        return jsonResponse([
          {
            slot_no: overrides.kupoSlot ?? Number(PREPROD_TIP_SLOT),
            header_hash: overrides.kupoHash ?? BLK_1,
          },
        ]);
      }
      if (path === `/matches/${encodeURIComponent(TEST_ADDR)}`) {
        return jsonResponse(
          overrides.utxos ?? [
            {
              transaction_id: TX_1,
              output_index: 0,
              address: TEST_ADDR,
              value: { coins: 10000000, assets: { [`${POLICY_A}.${ASSET_HEX}`]: 500 } },
              datum_hash: INLINE_DATUM_HASH,
              datum_type: 'inline',
              script_hash: null,
              created_at: { slot_no: Number(PREPROD_TIP_SLOT) - 60, header_hash: BLK_2, block_height: 5215717 },
            },
          ]
        );
      }
      if (path === `/datums/${INLINE_DATUM_HASH}`) {
        return jsonResponse({ datum: INLINE_DATUM_HEX });
      }
      if (path === `/matches/0@${TX_1}`) {
        return jsonResponse([
          {
            transaction_id: TX_1,
            output_index: 0,
            address: TEST_ADDR,
            value: { coins: 10000000, assets: { [`${POLICY_A}.${ASSET_HEX}`]: 500 } },
            datum_hash: INLINE_DATUM_HASH,
            datum_type: 'inline',
            script_hash: null,
            spent_at: overrides.spentAt ?? null,
            created_at: { slot_no: Number(PREPROD_TIP_SLOT) - 60, header_hash: BLK_2, block_height: 5215717 },
          },
        ]);
      }
      if (path === `/matches/*@${TX_1}`) {
        if (overrides.txUnseen) {
          return jsonResponse([]);
        }
        return jsonResponse([
          {
            transaction_id: TX_1,
            output_index: 0,
            address: TEST_ADDR,
            value: { coins: 10000000, assets: { [`${POLICY_A}.${ASSET_HEX}`]: 500 } },
            datum_hash: INLINE_DATUM_HASH,
            datum_type: 'inline',
            script_hash: null,
            created_at: {
              slot_no: Number(PREPROD_TIP_SLOT) - 60,
              header_hash: overrides.txBlock ?? BLK_2,
              block_height: overrides.txHeight ?? 5215717,
            },
          },
        ]);
      }
      return jsonResponse([], 200);
    }
    return jsonResponse({}, 404);
  };
  return { fetcher };
}

test('C-V2-03 & C-GAP-22: strict tsc --noEmit passes and shared/v2 wire constraints + secret scrubbing hold', () => {
  const tscPath = resolve(ROOT, 'node_modules/typescript/bin/tsc');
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
      resolve(ROOT, 'off-chain/engine/src/v2/provider/index.ts'),
      resolve(ROOT, 'devnet/v2/index.ts'),
    ],
    { encoding: 'utf8', timeout: 30_000 }
  );
  assert.equal(out.trim(), '');

  // Shared/v2 Point and Failure shape compatibility
  const err = new ProviderV2Error('STALE', 'TIP_STALE', 'tip lagged');
  const failure = err.toFailure('op-1');
  assert.deepEqual(failure, { code: 'STALE', op: 'op-1', retryable: true });
  assert.equal(v2.amount('134599000'), '134599000');

  // Secret scrubbing and URL validation
  const scrubbed = scrubProviderSecret(
    'Failed preprodSuperSecretProjectId123456 with Bearer secretTokenXYZ and ' + 'ab'.repeat(40),
    ['preprodSuperSecretProjectId123456', 'secretTokenXYZ']
  );
  assert.equal(scrubbed.includes('SuperSecret'), false);
  assert.equal(scrubbed.includes('secretTokenXYZ'), false);
  assert.equal(scrubbed.includes('ab'.repeat(40)), false);

  assert.throws(() => validateEndpointUrl('http://preprod.example.com/api', 'preprod'), { code: 'INVALID' });
  assert.throws(() => validateEndpointUrl('https://user:pass@preprod.example.com/api', 'preprod'), {
    code: 'INVALID',
  });
  assert.throws(() => validateEndpointUrl('https://preprod.example.com/api?key=123', 'preprod'), {
    code: 'INVALID',
  });
  assert.equal(validateEndpointUrl('http://127.0.0.1:8080/api/v1/', 'devnet'), 'http://127.0.0.1:8080/api/v1');
});

test('C-GAP-22: Blockfrost V2 adapter supports migrated Preprod & Devnet and fails closed on mismatch or ambiguous submit', async () => {
  const mock = createMockBlockfrostFetch({ paginated: true });
  const bf = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: 'https://preprod-bf.example.invalid/api/v0',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: 'preprodTestKeySecret9999',
    fetch: mock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });

  const id = await bf.verifyIdentity();
  assert.equal(id.genesisHash, PREPROD_GENESIS_HASH);
  const tip = await bf.getTip();
  assert.equal(v2.amount(tip.point.slot), PREPROD_TIP_SLOT);
  assert.equal(tip.point.block, BLK_1);

  const utxos = await bf.getUtxosAtAddress(TEST_ADDR);
  assert.equal(utxos.length, 101);
  const target = utxos.find(u => u.ref === `${TX_1}#0`);
  assert.ok(target);
  assert.equal(target.assets[`${POLICY_A}.${ASSET_HEX}`], '500');
  assert.equal(target.inlineDatumHex, INLINE_DATUM_HEX);

  const params = await bf.getProtocolParameters();
  assert.equal(params.epoch, 311);
  const evals = await bf.evaluateTx('84a0');
  assert.deepEqual(evals, [{ tag: 'SPEND', index: 0, mem: 12000, steps: 4500000 }]);

  const obs = await bf.observeTx(TX_1);
  assert.equal(obs.kind, 'included');
  assert.equal(obs.depth, '4');

  const submitOk = await bf.submitTx('84a0', TX_2);
  assert.deepEqual(submitOk, { outcome: 'ACKNOWLEDGED', txId: TX_2 });
  assert.equal(mock.getSubmitCalls(), 1);

  // Single-shot submit: 500 must return AMBIGUOUS with 1 POST attempt (never retried), secret scrubbed
  const failSubmit = createMockBlockfrostFetch({ submitStatus: 500 });
  const bfFail = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: 'https://preprod-bf.example.invalid/api/v0',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: 'preprodSecretShouldRedact1234',
    fetch: failSubmit.fetcher,
    retry: { attempts: 3, backoffMs: [0, 0], sleep: async () => {} },
    clock: () => PREPROD_NOW_MS,
  });
  const amb = await bfFail.submitTx('84a0');
  assert.equal(amb.outcome, 'AMBIGUOUS');
  assert.equal(failSubmit.getSubmitCalls(), 1);

  // Checkpoint mismatch fails closed
  const badCp = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: 'https://preprod-bf.example.invalid/api/v0',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockBlockfrostFetch({ checkpointHash: 'ff'.repeat(32) }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  await assert.rejects(badCp.verifyIdentity(), { code: 'SCOPE', reasonCode: 'CHECKPOINT_MISMATCH' });

  // Preprod refuses Yaci Store devnet-only invalid field relaxation
  const preprodYaciQuirk = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: 'https://preprod-bf.example.invalid/api/v0',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockBlockfrostFetch({
      handler: async url => {
        if (url.endsWith(`/txs/${TX_1}`)) {
          return jsonResponse({
            hash: TX_1,
            block: BLK_2,
            block_height: 5215717,
            slot: Number(PREPROD_TIP_SLOT) - 60,
            invalid: false,
          });
        }
        return null;
      },
    }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  await assert.rejects(preprodYaciQuirk.observeTx(TX_1), { reasonCode: 'MALFORMED_RESPONSE' });

  // Devnet handles Yaci Store inline_datum_json and missing params epoch
  const devnetNow = BigInt(DEVNET_GENESIS_PARAMS.systemStartMs) + 20_000n;
  const devnetAdapter = createBlockfrostV2Adapter({
    network: 'devnet',
    baseUrl: 'http://127.0.0.1:8080/api/v1',
    genesisHash: DEVNET_GENESIS_HASH,
    genesis: DEVNET_GENESIS_PARAMS,
    era: DEVNET_ERA_PROFILE,
    clock: () => devnetNow,
    fetch: async url => {
      const p = new URL(String(url)).pathname.replace(/^\/api\/v1/, '');
      if (p === '/genesis') {
        return jsonResponse({ network_magic: 42, system_start: 1700000000, epoch_length: 600, slot_length: 1 });
      }
      if (p === '/blocks/latest') {
        return jsonResponse({ hash: BLK_1, height: 15, slot: 15, epoch: 0 });
      }
      if (p === '/epochs/latest/parameters') {
        const raw = sampleBlockfrostParams(0);
        delete raw.epoch;
        return jsonResponse(raw);
      }
      if (p.startsWith('/addresses/')) {
        return new Response(
          JSON.stringify([
            {
              tx_hash: TX_1,
              output_index: 0,
              address: TEST_ADDR,
              amount: [{ unit: 'lovelace', quantity: '5000000' }],
              inline_datum: INLINE_DATUM_HEX,
              inline_datum_json: { constructor: 0, fields: [] },
              data_hash: INLINE_DATUM_HASH,
              reference_script_hash: null,
            },
          ]),
          { status: 200 }
        );
      }
      return jsonResponse({}, 404);
    },
  });
  const devParams = await devnetAdapter.getProtocolParameters();
  assert.equal(devParams.epoch, 0);
  const devUtxos = await devnetAdapter.getUtxosAtAddress(TEST_ADDR);
  assert.equal(devUtxos[0].inlineDatumHex, INLINE_DATUM_HEX);
});

test('C-GAP-22: Koios and Ogmios+Kupo V2 adapters normalize Preprod state and enforce indexer sync', async () => {
  const koiosMock = createMockKoiosFetch();
  const koios = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    bearerToken: 'koiosSecretToken123456',
    fetch: koiosMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });

  const kTip = await koios.getTip();
  assert.equal(kTip.point.slot, PREPROD_TIP_SLOT);
  assert.equal(kTip.point.block, BLK_1);
  const kUtxos = await koios.getUtxosAtAddress(TEST_ADDR, `${POLICY_A}.${ASSET_HEX}`);
  assert.equal(kUtxos.length, 1);
  assert.equal(kUtxos[0].lovelace, '10000000');
  const kResolved = await koios.resolveUtxos([`${TX_1}#0`]);
  assert.equal(kResolved.length, 1);
  const kObs = await koios.observeTx(TX_1);
  assert.equal(kObs.kind, 'included');
  assert.equal(kObs.depth, '4');

  // Spent UTxO rejected by Koios resolveUtxos
  const koiosSpent = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockKoiosFetch({ utxoSpent: true }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  await assert.rejects(koiosSpent.resolveUtxos([`${TX_1}#0`]), { code: 'STALE', reasonCode: 'TIP_STALE' });

  // Ogmios + Kupo adapter
  const ogMock = createMockOgmiosKupoFetch();
  const og = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    fetch: ogMock.fetcher,
    clock: () => PREPROD_NOW_MS,
  });

  const ogTip = await og.getTip();
  assert.equal(ogTip.point.slot, PREPROD_TIP_SLOT);
  const ogUtxos = await og.getUtxosAtAddress(TEST_ADDR);
  assert.deepEqual(ogUtxos[0].assets, kUtxos[0].assets);
  assert.equal(ogUtxos[0].inlineDatumHex, INLINE_DATUM_HEX);
  const ogParams = await og.getProtocolParameters();
  assert.equal(ogParams.minFeeA, 44);
  assert.equal(ogParams.coinsPerUtxoSize, '4310');
  const ogEval = await og.evaluateTx('84a0');
  assert.equal(ogEval[0].mem, 12000);
  const ogSubmit = await og.submitTx('84a0', TX_2);
  assert.deepEqual(ogSubmit, { outcome: 'ACKNOWLEDGED', txId: TX_2 });

  // Lagging Kupo checkpoint fails closed
  const ogLag = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    maxIndexerLagSlots: '2',
    fetch: createMockOgmiosKupoFetch({ kupoSlot: Number(PREPROD_TIP_SLOT) - 10 }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  await assert.rejects(ogLag.getTip(), { code: 'STALE', reasonCode: 'INDEXER_LAGGING' });

  // Kupo checkpoint hash mismatch at same slot fails closed
  const ogMismatch = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    fetch: createMockOgmiosKupoFetch({ kupoHash: BLK_FORK }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  await assert.rejects(ogMismatch.getTip(), { code: 'STALE', reasonCode: 'TIP_MISMATCH' });
});

test('C-FIX-14 & C-V2-03: Blockfrost Preprod sunset enforcement and independent dual-observer comparator', async () => {
  const sunsetMs = 1_800_000_000_000n;
  const beforeSunset = evaluateProviderMigration(
    {
      kind: 'blockfrost',
      network: 'preprod',
      baseUrl: LEGACY_BLOCKFROST_PREPROD_URL,
      sunsetAtMs: sunsetMs.toString(),
    },
    sunsetMs - 1n
  );
  assert.equal(beforeSunset.legacy, true);
  assert.equal(beforeSunset.expired, false);

  const legacyBf = createBlockfrostV2Adapter({
    network: 'preprod',
    baseUrl: LEGACY_BLOCKFROST_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    projectId: 'preprodLegacyKey00001111',
    sunsetAtMs: sunsetMs.toString(),
    fetch: createMockBlockfrostFetch().fetcher,
    clock: () => sunsetMs,
  });
  await assert.rejects(legacyBf.verifyIdentity(), { code: 'STALE', reasonCode: 'PROVIDER_SUNSET' });
  const legacyHealth = await legacyBf.health();
  assert.equal(legacyHealth.ready, false);
  assert.equal(legacyHealth.reasonCode, 'PROVIDER_SUNSET');

  // Dual observer refuses identical endpoint
  const ogPrimary = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    fetch: createMockOgmiosKupoFetch().fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  assert.throws(
    () =>
      createDualObserverProvider({
        primary: ogPrimary,
        observer: ogPrimary,
        expectedNetwork: 'preprod',
        expectedGenesisHash: PREPROD_GENESIS_HASH,
      }),
    { code: 'INVALID' }
  );

  // Agreed fresh dual observation (including exact 120,000 ms boundary)
  const koiosObserver = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockKoiosFetch().fetcher,
    clock: () => PREPROD_NOW_MS,
  });

  let currentNowMs = PREPROD_TIP_TIME_MS + BigInt(DEFAULT_MAX_STALE_MS);
  const dual = createDualObserverProvider({
    primary: ogPrimary,
    observer: koiosObserver,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock: () => currentNowMs,
  });

  const atBoundary = await dual.assertWriteSafe();
  assert.equal(atBoundary.agreed, true);
  assert.equal(atBoundary.confidence, 'confirmed');
  const verifiedUtxos = await dual.getVerifiedUtxos(TEST_ADDR, undefined, { strictWrite: true });
  assert.equal(verifiedUtxos.agreed, true);
  assert.equal(verifiedUtxos.utxos.length, 1);

  const txConfirmed = await dual.observeConfirmedTx(TX_1);
  assert.equal(txConfirmed.status, 'confirmed');
  assert.equal(txConfirmed.depth, '4');

  const submitOk = await dual.submitVerifiedTx('84a0', TX_2);
  assert.equal(submitOk.outcome, 'ACKNOWLEDGED');

  // >120s stale refuses writes (120,001 ms)
  currentNowMs = PREPROD_TIP_TIME_MS + BigInt(DEFAULT_MAX_STALE_MS) + 1n;
  await assert.rejects(dual.assertWriteSafe(), { code: 'STALE', reasonCode: 'TIP_STALE' });
  await assert.rejects(dual.submitVerifiedTx('84a0', TX_2), { code: 'STALE', reasonCode: 'TIP_STALE' });

  // Tip fork mismatch refuses writes
  const forkedKoios = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockKoiosFetch({ tipHash: BLK_FORK }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const dualFork = createDualObserverProvider({
    primary: ogPrimary,
    observer: forkedKoios,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock: () => PREPROD_NOW_MS,
  });
  await assert.rejects(dualFork.assertWriteSafe(), { code: 'STALE', reasonCode: 'TIP_MISMATCH' });

  // UTxO mismatch refuses writes and marks read view stale
  const divergedKoios = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockKoiosFetch({
      utxos: [
        {
          tx_hash: TX_1,
          tx_index: 0,
          address: TEST_ADDR,
          value: '9999999',
          datum_hash: INLINE_DATUM_HASH,
          inline_datum: { bytes: INLINE_DATUM_HEX },
          reference_script: null,
          asset_list: [{ policy_id: POLICY_A, asset_name: ASSET_HEX, quantity: '500' }],
        },
      ],
    }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const dualUtxoDiff = createDualObserverProvider({
    primary: ogPrimary,
    observer: divergedKoios,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock: () => PREPROD_NOW_MS,
  });
  const readStale = await dualUtxoDiff.getVerifiedUtxos(TEST_ADDR, undefined, { strictWrite: false });
  assert.equal(readStale.agreed, false);
  assert.equal(readStale.confidence, 'stale');
  assert.equal(readStale.reasonCode, 'UTXO_MISMATCH');
  await assert.rejects(dualUtxoDiff.getVerifiedUtxos(TEST_ADDR, undefined, { strictWrite: true }), {
    code: 'STALE',
    reasonCode: 'UTXO_MISMATCH',
  });

  // < 3 confirmations stays pending (even when agreed)
  const shallowOg = createOgmiosKupoV2Adapter({
    network: 'preprod',
    ogmiosUrl: 'http://127.0.0.1:1337',
    kupoUrl: 'http://127.0.0.1:1442',
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    fetch: createMockOgmiosKupoFetch({ txHeight: 5215719 }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const shallowKoios = createKoiosV2Adapter({
    network: 'preprod',
    baseUrl: DEFAULT_KOIOS_PREPROD_URL,
    genesisHash: PREPROD_GENESIS_HASH,
    genesis: PREPROD_GENESIS_PARAMS,
    era: PREPROD_ERA_PROFILE,
    checkpoint: PREPROD_CHECKPOINT,
    fetch: createMockKoiosFetch({ txHeight: 5215719 }).fetcher,
    clock: () => PREPROD_NOW_MS,
  });
  const dualShallow = createDualObserverProvider({
    primary: shallowOg,
    observer: shallowKoios,
    expectedNetwork: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    clock: () => PREPROD_NOW_MS,
  });
  const pendingTx = await dualShallow.observeConfirmedTx(TX_1);
  assert.equal(pendingTx.status, 'pending');
  assert.equal(pendingTx.depth, '2');
});

test('C-FIX-13: readiness cache (max 60s, 12s timeout) is strictly distinguished from fail-closed write guard', async () => {
  assert.equal(DEFAULT_READINESS_TIMEOUT_MS, 12_000);
  assert.equal(DEFAULT_READINESS_CACHE_MAX_AGE_MS, 60_000);

  assert.throws(
    () =>
      createProviderReadiness({
        expectedGenesisHash: PREPROD_GENESIS_HASH,
        maxCacheAgeMs: 60_001,
        probe: async () => ({ ready: true, genesisHash: PREPROD_GENESIS_HASH }),
        writeCheck: async () => {
          throw new Error('unused');
        },
      }),
    { code: 'INVALID', reasonCode: 'INVALID_CONFIG' }
  );

  let monoMs = 1_000;
  let probeBehavior = 'ok';
  let writeBehavior = 'ok';
  let signerState = 'READY';
  const changes = [];

  const mockAgreement = {
    agreed: true,
    stale: false,
    confidence: 'confirmed',
    genesisHash: PREPROD_GENESIS_HASH,
    network: 'preprod',
    primaryTip: {
      provider: 'ogmios-kupo',
      kind: 'ogmios-kupo',
      network: 'preprod',
      genesisHash: PREPROD_GENESIS_HASH,
      point: { slot: PREPROD_TIP_SLOT, block: BLK_1 },
      height: '5215720',
      epoch: 311,
      blockTimeMs: PREPROD_TIP_TIME_MS.toString(),
      slotTimeMs: PREPROD_TIP_TIME_MS.toString(),
      observedAtMs: PREPROD_NOW_MS.toString(),
    },
    observerTip: {
      provider: 'koios',
      kind: 'koios',
      network: 'preprod',
      genesisHash: PREPROD_GENESIS_HASH,
      point: { slot: PREPROD_TIP_SLOT, block: BLK_1 },
      height: '5215720',
      epoch: 311,
      blockTimeMs: PREPROD_TIP_TIME_MS.toString(),
      slotTimeMs: PREPROD_TIP_TIME_MS.toString(),
      observedAtMs: PREPROD_NOW_MS.toString(),
    },
    canonicalPoint: { slot: PREPROD_TIP_SLOT, block: BLK_1 },
    maxTipAgeMs: '5000',
    reasonCode: null,
    message: null,
  };

  let pendingHangReject = null;
  const readiness = createProviderReadiness({
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    timeoutMs: 25,
    maxCacheAgeMs: 60_000,
    nowMs: () => monoMs,
    wallClockMs: () => PREPROD_NOW_MS,
    onChange: snap => changes.push(snap),
    signerStatus: async () => ({ state: signerState }),
    probe: async () => {
      if (probeBehavior === 'ok') {
        return { ready: true, genesisHash: PREPROD_GENESIS_HASH };
      }
      if (probeBehavior === 'hang') {
        return new Promise((_, reject) => {
          pendingHangReject = reject;
        });
      }
      if (probeBehavior === 'genesis_mismatch') {
        return { ready: true, genesisHash: 'ff'.repeat(32) };
      }
      return { ready: false, genesisHash: PREPROD_GENESIS_HASH, reasonCode: 'PROVIDER_UNAVAILABLE' };
    },
    writeCheck: async () => {
      if (writeBehavior === 'ok') return mockAgreement;
      if (writeBehavior === 'hang') {
        return new Promise(() => {});
      }
      throw new ProviderV2Error('STALE', 'TIP_STALE', 'Live tip is stale >120s', true);
    },
  });

  // 1. Live success
  const liveSnap = await readiness.checkReadiness();
  assert.equal(liveSnap.ready, true);
  assert.equal(liveSnap.mode, 'live');
  assert.equal(liveSnap.cached, false);
  assert.equal(liveSnap.writeAllowed, true);

  // 2. Timeout at cacheAge = 30,000ms (<= 60s): read health stays ready=true (cached), BUT writeAllowed=false AND verifyWriteReady FAILS CLOSED
  monoMs = 31_000;
  probeBehavior = 'hang';
  writeBehavior = 'hang';
  const cachedSnap = await readiness.checkReadiness();
  assert.equal(cachedSnap.ready, true);
  assert.equal(cachedSnap.mode, 'cached');
  assert.equal(cachedSnap.cached, true);
  assert.equal(cachedSnap.cacheAgeMs, 30_000);
  assert.equal(cachedSnap.writeAllowed, false);

  await assert.rejects(readiness.verifyWriteReady(), { code: 'STALE', reasonCode: 'PROVIDER_TIMEOUT' });

  // Also test when writeCheck returns stale >120s while readiness cache is warm
  writeBehavior = 'stale';
  await assert.rejects(readiness.verifyWriteReady(), { code: 'STALE', reasonCode: 'TIP_STALE' });

  // Clean up previous hanging probe promise before moving to next test step
  pendingHangReject?.(new Error('reset'));

  // 3. Timeout at cacheAge = 60,001ms (> 60s) expires readiness cache
  monoMs = 61_001;
  probeBehavior = 'hang';
  const expiredSnap = await readiness.checkReadiness();
  assert.equal(expiredSnap.ready, false);
  assert.equal(expiredSnap.mode, 'fail_closed');
  assert.equal(expiredSnap.reasonCode, 'PROVIDER_TIMEOUT');
  assert.equal(expiredSnap.advisory, 'READINESS_CACHE_EXPIRED');
  assert.equal(expiredSnap.cacheAgeMs, 60_001);
  pendingHangReject?.(new Error('reset2'));

  // 4. Explicit genesis mismatch immediately invalidates cache (no grace on subsequent timeout)
  monoMs = 70_000;
  probeBehavior = 'ok';
  await readiness.checkReadiness();
  monoMs = 75_000;
  probeBehavior = 'genesis_mismatch';
  const mismatchSnap = await readiness.checkReadiness();
  assert.equal(mismatchSnap.ready, false);
  assert.equal(mismatchSnap.reasonCode, 'GENESIS_MISMATCH');

  monoMs = 76_000;
  probeBehavior = 'hang';
  const afterInvalidateSnap = await readiness.checkReadiness();
  assert.equal(afterInvalidateSnap.ready, false);
  assert.equal(afterInvalidateSnap.reasonCode, 'PROVIDER_TIMEOUT');
  pendingHangReject?.(new Error('reset3'));

  // 5. Signer BUSY blocks both readiness and write execution even when provider probe is live
  probeBehavior = 'ok';
  writeBehavior = 'ok';
  signerState = 'BUSY';
  const signerBusySnap = await readiness.checkReadiness();
  assert.equal(signerBusySnap.ready, false);
  assert.equal(signerBusySnap.reasonCode, 'SIGNER_BUSY');
  assert.equal(signerBusySnap.writeAllowed, false);
  await assert.rejects(readiness.verifyWriteReady(), { code: 'STALE', reasonCode: 'SIGNER_BUSY' });
  assert.ok(changes.length >= 4);
});

test('C-FIX-11 & C-V2-03: Yaci DevKit exclusive lock, advancing tip, snapshot reuse, single scoped startup retry and teardown', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'wp-m02a-yaci-'));
  try {
    const lockPath = join(workDir, 'yaci.lock');
    const snapshotPath = join(workDir, 'snapshot.json');
    const pidFilePath = join(workDir, 'yaci-cli.pid');

    // 1. Exclusive host lock: live holder blocks concurrent start; dead stale lock is reclaimed; release verifies ownership
    const liveLock = await acquireExclusiveHostLock({
      lockFilePath: lockPath,
      bookingId: 'booking-1',
      ports: DEFAULT_DEVNET_PORTS,
      pid: 44444,
      isPidAlive: p => p === 44444,
      checkPorts: async () => {},
    });
    assert.equal(liveLock.reclaimedStaleLock, false);

    await assert.rejects(
      acquireExclusiveHostLock({
        lockFilePath: lockPath,
        bookingId: 'booking-2',
        ports: DEFAULT_DEVNET_PORTS,
        pid: 55555,
        isPidAlive: p => p === 44444 || p === 55555,
        checkPorts: async () => {},
      }),
      { code: 'LOCK_HELD' }
    );
    liveLock.release();
    assert.equal(existsSync(lockPath), false);

    // Stale lock left by dead PID is reclaimed
    writeFileSync(
      lockPath,
      JSON.stringify({ lockId: 'dead-lock-id', pid: 99999, host: 'h', bookingId: 'dead', ports: [8080], acquiredAtMs: 1 })
    );
    const reclaimed = await acquireExclusiveHostLock({
      lockFilePath: lockPath,
      bookingId: 'booking-3',
      ports: DEFAULT_DEVNET_PORTS,
      pid: 55555,
      isPidAlive: p => p === 55555,
      checkPorts: async () => {},
    });
    assert.equal(reclaimed.reclaimedStaleLock, true);
    reclaimed.release();

    // Port conflict releases lock cleanly
    await assert.rejects(
      acquireExclusiveHostLock({
        lockFilePath: lockPath,
        bookingId: 'booking-port',
        ports: [8080],
        checkPorts: async () => {
          throw new DevnetLifecycleError('PORT_IN_USE', 'Port 8080 busy', true);
        },
      }),
      { code: 'PORT_IN_USE' }
    );
    assert.equal(existsSync(lockPath), false);

    // 2. Rejects >1 startup retries
    assert.throws(
      () =>
        createYaciLifecycle({
          lockFilePath: lockPath,
          snapshotFilePath: snapshotPath,
          expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
          maxStartupRetries: 2,
        }),
      { code: 'INVALID_CONFIG' }
    );
    assert.equal(MAX_SCOPED_STARTUP_RETRIES, 1);

    // 3. Single scoped startup retry after diagnosed startup failure + cleanup, advancing tip + funded ref check
    const fundedRef = `${TX_1}#0`;
    let nowMs = 1_700_000_020_000;
    let spawnCount = 0;
    const killedSignals = [];
    let pollRound = 0;

    const devnetFetch = async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.pathname === '/api/v1/genesis') {
        return jsonResponse({
          network_magic: 42,
          system_start: 1700000000,
          epoch_length: 600,
          slot_length: 1,
          genesis_hash: DEVNET_GENESIS_HASH,
        });
      }
      if (u.pathname === '/api/v1/blocks/latest') {
        const h = pollRound >= 2 ? 2 : 0;
        const s = pollRound >= 2 ? 2 : 0;
        return jsonResponse({ hash: h >= 2 ? BLK_1 : BLK_2, height: h, slot: s, epoch: 0, time: Math.floor(nowMs / 1000) });
      }
      if (u.pathname === `/api/v1/blocks/2`) {
        return jsonResponse({ hash: BLK_1, height: 2, slot: 2, epoch: 0 });
      }
      if (u.pathname === '/local-cluster/api/admin/devnet/tip') {
        pollRound++;
        return jsonResponse({ tips: [{ nodeName: 'node-1', blockNumber: pollRound >= 2 ? 2 : 0 }] });
      }
      if (u.pathname === '/local-cluster/api/addresses/topup' && init.method === 'POST') {
        return jsonResponse({ ok: true });
      }
      if (u.pathname === `/api/v1/txs/${TX_1}/utxos`) {
        return jsonResponse({
          hash: TX_1,
          outputs: [{ output_index: 0, consumed_by_tx: null }],
        });
      }
      return jsonResponse({}, 404);
    };

    const pidAliveSet = new Set();
    let exitFirstProcess = null;

    const lifecycle = createYaciLifecycle({
      lockFilePath: lockPath,
      snapshotFilePath: snapshotPath,
      pidFilePath,
      expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
      startupTimeoutMs: 5_000,
      pollIntervalMs: 1,
      shutdownGraceMs: 10,
      maxStartupRetries: 1,
      commandExists: () => true,
      checkPorts: async () => {},
      isPidAlive: p => pidAliveSet.has(p),
      killProcess: (p, sig) => {
        killedSignals.push({ pid: p, sig });
        if (sig === 'SIGKILL' || p === 7002) {
          pidAliveSet.delete(p);
        }
      },
      spawnProcess: () => {
        spawnCount++;
        pollRound = 0;
        if (spawnCount === 1) {
          pidAliveSet.add(7001);
          writeFileSync(pidFilePath, '7001', 'utf8');
          return {
            pid: 7001,
            exited: new Promise(resolveExit => {
              exitFirstProcess = resolveExit;
              queueMicrotask(() => {
                pidAliveSet.delete(7001);
                resolveExit({ code: 1, signal: null });
              });
            }),
          };
        }
        pidAliveSet.add(7002);
        writeFileSync(pidFilePath, '7002', 'utf8');
        return {
          pid: 7002,
          exited: new Promise(() => {}),
        };
      },
      fetch: devnetFetch,
      clock: () => {
        nowMs += 5;
        return nowMs;
      },
      sleep: async () => {},
    });

    const handle = await lifecycle.start({
      bookingId: 'gate-m03-s1',
      seedDigest: 'dd'.repeat(32),
      requiredFundedRefs: [fundedRef],
    });
    assert.equal(spawnCount, 2);
    assert.equal(handle.mode, 'started');
    assert.equal(handle.attempts.length, 2);
    assert.equal(handle.attempts[0].outcome, 'failed');
    assert.equal(handle.attempts[0].cleanedUp, true);
    assert.equal(handle.attempts[1].outcome, 'ready');
    assert.deepEqual(handle.readiness.verifiedFundedRefs, [fundedRef]);

    // Save seeded snapshot, release booking lock for healthy reuse, and verify second booking reuses without respawn
    const savedSnap = handle.saveSeededSnapshot({
      genesisHash: DEVNET_GENESIS_HASH,
      seedDigest: 'dd'.repeat(32),
      fundedRefs: [fundedRef],
    });
    assert.equal(savedSnap.status, 'seeded');
    handle.releaseForReuse();

    pollRound = 0;
    const reusedHandle = await lifecycle.start({
      bookingId: 'gate-m04-s1',
      seedDigest: 'dd'.repeat(32),
      reuseIfHealthy: true,
      requiredFundedRefs: [fundedRef],
    });
    assert.equal(spawnCount, 2);
    assert.equal(reusedHandle.mode, 'reused');
    assert.equal(reusedHandle.snapshot?.reuseCount, 1);

    await reusedHandle.teardown();
    await reusedHandle.teardown(); // idempotent teardown
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(pidFilePath), false);
    assert.ok(killedSignals.some(k => k.pid === 7002 && k.sig === 'SIGTERM'));

    // 4. Caller test failure after ready triggers ZERO suite retries and tears down cleanly
    let suiteRuns = 0;
    pollRound = 0;
    const singleRunLifecycle = createYaciLifecycle({
      lockFilePath: lockPath,
      snapshotFilePath: snapshotPath,
      pidFilePath,
      expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
      startupTimeoutMs: 5_000,
      pollIntervalMs: 1,
      shutdownGraceMs: 5,
      commandExists: () => true,
      checkPorts: async () => {},
      isPidAlive: p => pidAliveSet.has(p),
      killProcess: (p, sig) => {
        if (sig === 'SIGKILL') pidAliveSet.delete(p);
      },
      spawnProcess: () => {
        pollRound = 0;
        pidAliveSet.add(8001);
        return { pid: 8001, exited: new Promise(() => {}) };
      },
      fetch: devnetFetch,
      clock: () => (nowMs += 5),
      sleep: async () => {},
    });

    await assert.rejects(
      singleRunLifecycle.runScoped({ bookingId: 'suite-fail' }, async () => {
        suiteRuns++;
        throw new Error('application assertion failure');
      }),
      /application assertion failure/
    );
    assert.equal(suiteRuns, 1);
    assert.equal(pidAliveSet.has(8001), false);
    assert.equal(existsSync(lockPath), false);

    // 5. Genesis mismatch refuses retry (spawns once, zero retry)
    let mismatchSpawns = 0;
    const genesisFailLifecycle = createYaciLifecycle({
      lockFilePath: lockPath,
      snapshotFilePath: snapshotPath,
      pidFilePath,
      expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
      startupTimeoutMs: 1_000,
      pollIntervalMs: 1,
      shutdownGraceMs: 5,
      maxStartupRetries: 1,
      commandExists: () => true,
      checkPorts: async () => {},
      isPidAlive: () => false,
      killProcess: () => {},
      spawnProcess: () => {
        mismatchSpawns++;
        return { pid: 9001, exited: new Promise(() => {}) };
      },
      fetch: async () =>
        jsonResponse({ network_magic: 999, system_start: 1700000000, epoch_length: 600, slot_length: 1 }),
      clock: () => (nowMs += 5),
      sleep: async () => {},
    });
    await assert.rejects(genesisFailLifecycle.start({ bookingId: 'bad-genesis' }), { code: 'GENESIS_MISMATCH' });
    assert.equal(mismatchSpawns, 1);
    assert.equal(existsSync(lockPath), false);

    // 6. Seeded snapshot rejects changed seedDigest or checkpoint block mismatch
    const snapStore = createSeededSnapshotStore(snapshotPath);
    snapStore.save({
      genesisHash: DEVNET_GENESIS_HASH,
      seedDigest: 'ee'.repeat(32),
      checkpoint: { height: '2', slot: '2', block: BLK_1 },
      fundedRefs: [fundedRef],
    });
    const wrongSeed = snapStore.evaluateReuse({
      expectedGenesisHash: DEVNET_GENESIS_HASH,
      expectedSeedDigest: 'ff'.repeat(32),
      currentTip: { height: '5', slot: '5', block: BLK_2 },
      checkpointBlockAtHeight: BLK_1,
    });
    assert.equal(wrongSeed.reusable, false);
    assert.equal(wrongSeed.reason, 'seed_digest_mismatch');

    const wrongBlock = snapStore.evaluateReuse({
      expectedGenesisHash: DEVNET_GENESIS_HASH,
      expectedSeedDigest: 'ee'.repeat(32),
      currentTip: { height: '5', slot: '5', block: BLK_2 },
      checkpointBlockAtHeight: BLK_FORK,
    });
    assert.equal(wrongBlock.reusable, false);
    assert.equal(wrongBlock.reason, 'checkpoint_block_mismatch');

    // Also validate direct verifyDevnetReadiness error on missing funded input, stalled tip, and stale tip
    pollRound = 0;
    await assert.rejects(
      verifyDevnetReadiness({
        apiUrl: 'http://127.0.0.1:8080/api/v1',
        adminUrl: 'http://127.0.0.1:10000',
        expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
        requiredFundedRefs: [`${TX_2}#0`],
        pollIntervalMs: 1,
        startupTimeoutMs: 500,
        fetch: devnetFetch,
        clock: () => (nowMs += 5),
        sleep: async () => {},
      }),
      { code: 'FUNDED_INPUT_MISSING' }
    );

    await assert.rejects(
      verifyDevnetReadiness({
        apiUrl: 'http://127.0.0.1:8080/api/v1',
        adminUrl: 'http://127.0.0.1:10000',
        expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
        pollIntervalMs: 1,
        startupTimeoutMs: 50,
        fetch: async url => {
          const u = new URL(String(url));
          if (u.pathname === '/api/v1/genesis') {
            return jsonResponse({
              network_magic: 42,
              system_start: 1700000000,
              epoch_length: 600,
              slot_length: 1,
              genesis_hash: DEVNET_GENESIS_HASH,
            });
          }
          if (u.pathname === '/api/v1/blocks/latest') {
            return jsonResponse({ hash: BLK_2, height: 0, slot: 0, epoch: 0, time: Math.floor(nowMs / 1000) });
          }
          if (u.pathname === '/local-cluster/api/admin/devnet/tip') {
            return jsonResponse({ tips: [{ nodeName: 'node-1', blockNumber: 0 }] });
          }
          return jsonResponse({}, 404);
        },
        clock: () => (nowMs += 10),
        sleep: async () => {},
      }),
      { code: 'TIP_STALLED' }
    );

    await assert.rejects(
      verifyDevnetReadiness({
        apiUrl: 'http://127.0.0.1:8080/api/v1',
        adminUrl: 'http://127.0.0.1:10000',
        expectedGenesis: { ...DEVNET_GENESIS_PARAMS, genesisHash: DEVNET_GENESIS_HASH },
        pollIntervalMs: 1,
        startupTimeoutMs: 50,
        maxTipAgeMs: 120_000,
        fetch: async url => {
          const u = new URL(String(url));
          if (u.pathname === '/api/v1/genesis') {
            return jsonResponse({
              network_magic: 42,
              system_start: 1700000000,
              epoch_length: 600,
              slot_length: 1,
              genesis_hash: DEVNET_GENESIS_HASH,
            });
          }
          if (u.pathname === '/api/v1/blocks/latest') {
            return jsonResponse({
              hash: BLK_1,
              height: 2,
              slot: 2,
              epoch: 0,
              time: Math.floor((nowMs - 300_000) / 1000),
            });
          }
          if (u.pathname === '/local-cluster/api/admin/devnet/tip') {
            return jsonResponse({ tips: [{ nodeName: 'node-1', blockNumber: 2 }] });
          }
          return jsonResponse({}, 404);
        },
        clock: () => (nowMs += 5),
        sleep: async () => {},
      }),
      { code: 'TIP_STALE' }
    );
    void exitFirstProcess;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
