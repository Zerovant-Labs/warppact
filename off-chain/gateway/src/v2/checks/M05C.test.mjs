import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { blake2b } from 'blakejs';
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import {
  intent as intentCodec,
  operation as operationCodec,
  preview as previewCodec,
  state as stateCodec,
} from '../../../../../shared/v2/index.ts';
import { createCore } from '../../../../../on-chain/lib/v2/core/index.ts';
import {
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
} from '../../../../engine/src/v2/provider/index.ts';
import {
  ADA_ASSET,
  MARKER_ASSET_NAME_HEX,
  createLiveCoreCodec,
  createLiveVaultScriptRegistry,
} from '../../../../engine/src/v2/settlement/index.ts';
import { parseAddress } from '../../../../engine/src/v2/settlement/address.ts';
import { deriveHmacKeys } from '../../../../org/src/base/api-main.ts';
import {
  createSqlitePgDriver,
  enrollOrg,
  provisionCredential,
  registerAgent,
  registerVault,
  sha256Hex,
  transitionAgentStatus,
} from '../../../../org/src/base/index.ts';
import {
  GatewayFailure,
  createSealedKeyCustody,
  hashIntent,
} from '../index.ts';
import { createLiveDelegatePool } from '../delegate-pool.ts';
import { decryptAndRegisterDelegateKeystore } from '../keystore.ts';
import {
  deriveSealingKeyFromSecretMaterial,
  sealDelegateKeyFile,
} from '../seal-keystore.ts';
import { createDbVaultScriptRegistry } from '../vault-scripts.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');
const GATEWAY_MAIN = resolve(HERE, '..', 'main.ts');
const cst = createRequire(import.meta.url)('@meshsdk/core-cst');

const BLOCK_HEX = '77'.repeat(32);
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const PRINCIPAL_ID = '33333333-3333-4333-8333-333333333333';
const GRANT_ID = 'aa'.repeat(32);
const MERCHANT_ID = 'bb'.repeat(32);

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore transient Windows lock on cleanup.
    }
  });
  return dir;
}

function makeEd25519Actor() {
  const pair = generateKeyPairSync('ed25519');
  const pubJwk = pair.publicKey.export({ format: 'jwk' });
  const privJwk = pair.privateKey.export({ format: 'jwk' });
  const pubBytes = Buffer.from(pubJwk.x, 'base64url');
  const privBytes = Buffer.from(privJwk.d, 'base64url');
  const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex');
  const addrHex = `60${keyHash}`;
  const parsed = parseAddress(addrHex, 0);
  return {
    keyHash,
    publicKeyHex: pubBytes.toString('hex'),
    privateKeyHex: privBytes.toString('hex'),
    address: parsed.bech32,
    addressHex: parsed.hex,
  };
}

function makeConwayParams() {
  return {
    epoch: 327,
    minFeeA: 44,
    minFeeB: 155381,
    maxTxSize: 16384,
    maxValSize: '5000',
    coinsPerUtxoSize: '4310',
    collateralPercent: 150,
    maxCollateralInputs: 3,
    priceMem: 0.0577,
    priceStep: 0.0000721,
    maxTxExMem: '14000000',
    maxTxExSteps: '10000000000',
    costModels: {
      PlutusV1: [...DEFAULT_V1_COST_MODEL_LIST],
      PlutusV2: [...DEFAULT_V2_COST_MODEL_LIST],
      PlutusV3: [...DEFAULT_V3_COST_MODEL_LIST],
    },
  };
}

async function stopChildCleanly(child) {
  if (child.exitCode !== null) return;
  await new Promise((resolveExit) => {
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already exited.
      }
      resolveExit();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolveExit();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(killTimer);
      resolveExit();
    }
  });
}

async function spawnGatewayAndWaitReady(t, env) {
  const child = spawn(process.execPath, [GATEWAY_MAIN], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  t.after(() => stopChildCleanly(child));

  const boot = await new Promise((resolveBoot, rejectBoot) => {
    const timer = setTimeout(
      () => rejectBoot(new Error(`gateway boot timeout; stdout=${stdout} stderr=${stderr}`)),
      12_000,
    );
    const poll = () => {
      const line = stdout.split(/\r?\n/).find((l) => l.trim().startsWith('{'));
      if (line) {
        clearTimeout(timer);
        resolveBoot(JSON.parse(line));
        return;
      }
      if (child.exitCode !== null) {
        clearTimeout(timer);
        rejectBoot(new Error(`gateway exited (${child.exitCode}): ${stderr}`));
        return;
      }
      setTimeout(poll, 30);
    };
    poll();
  });

  return {
    child,
    boot,
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

async function createMockProviderServers(t, options = {}) {
  const conway = makeConwayParams();
  const utxosByRef = new Map();
  const txsByHash = new Map();
  const koiosHeadersLog = [];
  const unhandledRoutes = [];
  const submittedHexes = [];

  const anchorTimeMs = Date.now();
  const anchorNowSec = Math.floor(anchorTimeMs / 1000);
  const anchorTipSlot =
    BigInt(PREPROD_ERA_PROFILE.zeroSlot) +
    (BigInt(anchorTimeMs) - BigInt(PREPROD_ERA_PROFILE.zeroTimeMs)) / BigInt(PREPROD_ERA_PROFILE.slotLengthMs);
  const tipHeight = Number(PREPROD_CHECKPOINT.height) + 100;
  const getTipSlot = () => anchorTipSlot.toString();
  const slotForHeight = (h) => (anchorTipSlot - BigInt(tipHeight - h)).toString();

  const toBfAmount = (u) => {
    const out = [{ unit: 'lovelace', quantity: String(u.lovelace) }];
    for (const [k, q] of Object.entries(u.assets ?? {})) {
      out.push({ unit: k.replace('.', ''), quantity: String(q) });
    }
    return out;
  };

  const toBfUtxo = (u, slotStr) => ({
    tx_hash: u.txHash,
    output_index: u.outputIndex,
    address: u.address,
    amount: toBfAmount(u),
    inline_datum: u.inlineDatumHex ?? null,
    data_hash: u.datumHash ?? null,
    reference_script_hash: u.referenceScriptHash ?? null,
    block: u.block ?? BLOCK_HEX,
    slot: slotStr,
  });

  const toKoiosUtxo = (u, slotStr) => ({
    tx_hash: u.txHash,
    tx_index: u.outputIndex,
    address: u.address,
    value: String(u.lovelace),
    inline_datum: u.inlineDatumHex ? { bytes: u.inlineDatumHex } : null,
    datum_hash: u.datumHash ?? null,
    reference_script: u.referenceScriptHash ? { hash: u.referenceScriptHash } : null,
    asset_list: Object.entries(u.assets ?? {}).map(([unit, qty]) => {
      const clean = unit.replace('.', '');
      return { policy_id: clean.slice(0, 56), asset_name: clean.slice(56), quantity: String(qty) };
    }),
    block_hash: u.block ?? BLOCK_HEX,
    abs_slot: slotStr,
  });

  const blockfrost = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const bodyBuf = Buffer.concat(chunks);
    const nowSec = anchorNowSec;
    const currentSlot = getTipSlot();
    const json = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && u.pathname === '/genesis') {
      return json(200, {
        network_magic: PREPROD_GENESIS_PARAMS.networkMagic,
        epoch_length: PREPROD_GENESIS_PARAMS.epochLength,
        slot_length: Number(BigInt(PREPROD_GENESIS_PARAMS.slotLengthMs) / 1000n),
        system_start: Math.floor(Number(PREPROD_GENESIS_PARAMS.systemStartMs) / 1000),
      });
    }
    const blkNumMatch = /^\/blocks\/(\d+)$/.exec(u.pathname);
    if (req.method === 'GET' && blkNumMatch) {
      const h = Number(blkNumMatch[1]);
      if (h === Number(PREPROD_CHECKPOINT.height)) {
        return json(200, {
          hash: PREPROD_CHECKPOINT.hash,
          height: Number(PREPROD_CHECKPOINT.height),
          slot: PREPROD_CHECKPOINT.slot ?? '0',
          epoch: conway.epoch,
        });
      }
      return json(200, {
        hash: BLOCK_HEX,
        height: h,
        slot: slotForHeight(h),
        epoch: conway.epoch,
        time: nowSec,
      });
    }
    if (req.method === 'GET' && u.pathname === '/blocks/latest') {
      return json(200, {
        hash: BLOCK_HEX,
        height: tipHeight,
        slot: currentSlot,
        epoch: conway.epoch,
        time: nowSec,
      });
    }
    if (req.method === 'GET' && u.pathname === '/epochs/latest/parameters') {
      return json(200, {
        epoch: conway.epoch,
        min_fee_a: conway.minFeeA,
        min_fee_b: conway.minFeeB,
        max_tx_size: conway.maxTxSize,
        max_val_size: conway.maxValSize,
        coins_per_utxo_size: conway.coinsPerUtxoSize,
        collateral_percent: conway.collateralPercent,
        max_collateral_inputs: conway.maxCollateralInputs,
        price_mem: conway.priceMem,
        price_step: conway.priceStep,
        max_tx_ex_mem: conway.maxTxExMem,
        max_tx_ex_steps: conway.maxTxExSteps,
        cost_models_raw: conway.costModels,
      });
    }
    const addrMatch = /^\/addresses\/([^/]+)\/utxos(?:\/([a-f0-9]+))?$/.exec(u.pathname);
    if (req.method === 'GET' && addrMatch) {
      const targetAddr = decodeURIComponent(addrMatch[1]);
      const assetFilter = addrMatch[2] ?? null;
      const items = [...utxosByRef.values()]
        .filter((x) => x.address === targetAddr)
        .filter((x) => !assetFilter || Object.keys(x.assets ?? {}).some((k) => k.replace('.', '') === assetFilter))
        .map((x) => toBfUtxo(x, currentSlot));
      return json(200, items);
    }
    const txUtxoMatch = /^\/txs\/([a-f0-9]{64})\/utxos$/.exec(u.pathname);
    if (req.method === 'GET' && txUtxoMatch) {
      const txHash = txUtxoMatch[1];
      const outs = [...utxosByRef.values()]
        .filter((x) => x.txHash === txHash)
        .map((x) => ({
          output_index: x.outputIndex,
          address: x.address,
          amount: toBfAmount(x),
          inline_datum: x.inlineDatumHex ?? null,
          data_hash: x.datumHash ?? null,
          reference_script_hash: x.referenceScriptHash ?? null,
          collateral: false,
        }));
      return json(200, { hash: txHash, outputs: outs });
    }
    const txMatch = /^\/txs\/([a-f0-9]{64})$/.exec(u.pathname);
    if (req.method === 'GET' && txMatch) {
      const rec = txsByHash.get(txMatch[1]);
      if (!rec) return json(404, { status_code: 404, error: 'Not Found' });
      const txH = tipHeight - (rec.depth ?? 3) + 1;
      return json(200, {
        hash: rec.txId,
        block: BLOCK_HEX,
        block_height: txH,
        slot: slotForHeight(txH),
        valid_contract: rec.validContract ?? true,
      });
    }
    if (req.method === 'POST' && u.pathname === '/utils/txs/evaluate') {
      return json(200, {
        result: {
          EvaluationResult: {
            'spend:0': { memory: 500000, steps: 200000000 },
          },
        },
      });
    }
    if (req.method === 'POST' && u.pathname === '/tx/submit') {
      if (options.failSubmit500?.()) {
        return json(503, { error: 'Temporary submit outage' });
      }
      const hex = bodyBuf.toString('hex');
      const items = cst.readTransactionItems(hex);
      const txId = Buffer.from(blake2b(items.top.items[0], undefined, 32)).toString('hex');
      submittedHexes.push(hex);
      const outArr = Array.isArray(items.body?.outputs) ? items.body.outputs : [];
      txsByHash.set(txId, {
        txId,
        depth: 3,
        validContract: true,
        rawOutputs: null,
      });
      return json(200, txId);
    }
    unhandledRoutes.push(`BF:${req.method}:${u.pathname}`);
    return json(404, { error: `Unhandled blockfrost route ${u.pathname}` });
  });

  const koios = createServer(async (req, res) => {
    koiosHeadersLog.push({ path: req.url ?? '/', headers: { ...req.headers } });
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const nowSec = anchorNowSec;
    const currentSlot = getTipSlot();
    const tipSlot = options.koiosTipLagSlots ? (BigInt(currentSlot) + BigInt(options.koiosTipLagSlots)).toString() : currentSlot;
    const json = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && u.pathname === '/genesis') {
      return json(200, [
        {
          networkmagic: PREPROD_GENESIS_PARAMS.networkMagic,
          epochlength: PREPROD_GENESIS_PARAMS.epochLength,
          slotlength: Number(BigInt(PREPROD_GENESIS_PARAMS.slotLengthMs) / 1000n),
          systemstart: Math.floor(Number(PREPROD_GENESIS_PARAMS.systemStartMs) / 1000),
        },
      ]);
    }
    if (req.method === 'GET' && u.pathname === '/blocks') {
      return json(200, [
        {
          block_height: Number(PREPROD_CHECKPOINT.height),
          abs_slot: PREPROD_CHECKPOINT.slot ?? '0',
          hash: PREPROD_CHECKPOINT.hash,
        },
      ]);
    }
    if (req.method === 'GET' && u.pathname === '/tip') {
      return json(200, [
        {
          hash: options.koiosTipHash ?? BLOCK_HEX,
          abs_slot: tipSlot,
          block_no: Number(PREPROD_CHECKPOINT.height) + 100,
          epoch_no: conway.epoch,
          block_time: nowSec,
        },
      ]);
    }
    if (req.method === 'GET' && u.pathname.startsWith('/epoch_params')) {
      return json(200, [
        {
          epoch_no: conway.epoch,
          min_fee_a: conway.minFeeA,
          min_fee_b: conway.minFeeB,
          max_tx_size: conway.maxTxSize,
          max_val_size: conway.maxValSize,
          coins_per_utxo_size: conway.coinsPerUtxoSize,
          collateral_percent: conway.collateralPercent,
          max_collateral_inputs: conway.maxCollateralInputs,
          price_mem: conway.priceMem,
          price_step: conway.priceStep,
          max_tx_ex_mem: conway.maxTxExMem,
          max_tx_ex_steps: conway.maxTxExSteps,
          cost_models: conway.costModels,
        },
      ]);
    }
    if (req.method === 'POST' && u.pathname === '/utxo_info') {
      const parsed = JSON.parse(bodyText || '{}');
      const refs = Array.isArray(parsed._utxo_refs) ? parsed._utxo_refs : [];
      return json(
        200,
        refs
          .map((r) => utxosByRef.get(r))
          .filter(Boolean)
          .map((item) => toKoiosUtxo(item, currentSlot)),
      );
    }
    if (req.method === 'POST' && u.pathname === '/address_utxos') {
      const parsed = JSON.parse(bodyText || '{}');
      const addrs = new Set(Array.isArray(parsed._addresses) ? parsed._addresses : []);
      return json(
        200,
        [...utxosByRef.values()]
          .filter((item) => addrs.has(item.address))
          .map((item) => toKoiosUtxo(item, currentSlot)),
      );
    }
    if (req.method === 'POST' && u.pathname === '/tx_info') {
      const parsed = JSON.parse(bodyText || '{}');
      const hashes = Array.isArray(parsed._tx_hashes) ? parsed._tx_hashes : [];
      const rows = hashes
        .map((h) => txsByHash.get(h))
        .filter(Boolean)
        .map((r) => {
          const txH = tipHeight - (r.depth ?? 3) + 1;
          const txS = slotForHeight(txH);
          return {
            tx_hash: r.txId,
            block_hash: BLOCK_HEX,
            block_height: txH,
            absolute_slot: txS,
            num_confirmations: r.depth ?? 3,
            valid_contract: r.validContract ?? true,
            outputs: [...utxosByRef.values()]
              .filter((x) => x.txHash === r.txId)
              .map((x) => ({ ...toKoiosUtxo(x, txS), collateral: false })),
          };
        });
      return json(200, rows);
    }
    unhandledRoutes.push(`KOIOS:${req.method}:${u.pathname}`);
    return json(404, { error: `Unhandled koios route ${u.pathname}` });
  });

  await Promise.all([
    new Promise((r) => blockfrost.listen(0, '127.0.0.1', r)),
    new Promise((r) => koios.listen(0, '127.0.0.1', r)),
  ]);
  t.after(() => {
    blockfrost.close();
    koios.close();
  });

  return {
    blockfrostUrl: `http://127.0.0.1:${blockfrost.address().port}`,
    koiosUrl: `http://127.0.0.1:${koios.address().port}`,
    seedUtxo(u) {
      utxosByRef.set(u.ref, u);
      if (!txsByHash.has(u.txHash)) {
        txsByHash.set(u.txHash, { txId: u.txHash, depth: 10, validContract: true });
      }
    },
    koiosHeadersLog,
    unhandledRoutes,
    submittedHexes,
  };
}

async function setupSeededGatewayFixture(t, providers, options = {}) {
  const dir = makeTempDir(t, 'wp-m05c-');
  const owner = makeEd25519Actor();
  const recovery = makeEd25519Actor();
  const delegate = makeEd25519Actor();
  const wrongDelegate = makeEd25519Actor();
  const merchant = makeEd25519Actor();

  const sealSecret = 'a1'.repeat(32);
  const hmacSecret = 'b2'.repeat(32);
  const bfKeySentinel = 'bf_secret_do_not_send_to_koios_999';
  const sealFile = join(dir, 'sealing.key');
  const hmacFile = join(dir, 'api_hmac.key');
  const bfKeyFile = join(dir, 'provider_api.key');
  const rawDelFile = join(dir, 'delegate.skey');
  const keystoreFile = join(dir, 'delegate_keystore.enc');
  const orgSqlite = join(dir, 'org.sqlite');
  const vaultsDir = join(dir, 'vaults');

  writeFileSync(sealFile, sealSecret, 'utf8');
  writeFileSync(hmacFile, hmacSecret, 'utf8');
  writeFileSync(bfKeyFile, bfKeySentinel, 'utf8');
  writeFileSync(rawDelFile, (options.sealWrongKey ? wrongDelegate : delegate).privateKeyHex, 'utf8');

  const core = createLiveCoreCodec();
  const seedRef = `${'10'.repeat(32)}#0`;
  const scripts = createLiveVaultScriptRegistry();
  const descriptor = scripts.resolveCreateScript({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  const initialOwnersHash32 = await core.ownersHash({ threshold: '1', keys: [owner.keyHash] });

  const nowMs = BigInt(Date.now());
  const rule = {
    asset: ADA_ASSET,
    single: '5000000',
    total: '25000000',
    count: '10',
    windows: [{ kind: '1', anchorMs: '0', lengthMs: '86400000', cap: '10000000', count: '5' }],
    hours: [],
    approvalAbove: null,
    maxNetworkFee: '1500000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  };
  const grantRecord = {
    id: GRANT_ID,
    key: delegate.keyHash,
    sessionKey: null,
    start: (nowMs - 60_000n).toString(),
    end: (nowMs + 86_400_000n).toString(),
    active: true,
    rules: [rule],
  };
  const vaultState = stateCodec({
    version: '1',
    nonce: '1',
    owners: { threshold: '1', keys: [owner.keyHash] },
    recovery: { owners: { threshold: '1', keys: [recovery.keyHash] }, delayMs: '604800000' },
    paused: false,
    reserve: '6000000',
    balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: merchant.addressHex, rules: [rule] }],
      deniedAddresses: [`60${'88'.repeat(28)}`],
      fee: { bps: '25', destination: owner.addressHex, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [owner.keyHash] },
    },
    grants: [grantRecord],
    pending: null,
    counters: [],
  });

  const refUtxo = {
    ref: `${'14'.repeat(32)}#0`,
    txHash: '14'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '25000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: descriptor.scriptHash,
    block: BLOCK_HEX,
    slot: '0',
  };
  const markerDotted = `${descriptor.scriptHash}.${MARKER_ASSET_NAME_HEX}`;
  const vaultUtxo = {
    ref: `${'15'.repeat(32)}#0`,
    txHash: '15'.repeat(32),
    outputIndex: 0,
    address: descriptor.scriptAddress,
    lovelace: '106000000',
    assets: { [markerDotted]: '1' },
    inlineDatumHex: await core.encode(vaultState),
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: '0',
  };
  const delFee1 = {
    ref: `${'21'.repeat(32)}#0`,
    txHash: '21'.repeat(32),
    outputIndex: 0,
    address: delegate.address,
    lovelace: '50000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: '0',
  };
  const delFee2 = {
    ref: `${'22'.repeat(32)}#0`,
    txHash: '22'.repeat(32),
    outputIndex: 0,
    address: delegate.address,
    lovelace: '60000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: '0',
  };
  const delCol1 = {
    ref: `${'23'.repeat(32)}#0`,
    txHash: '23'.repeat(32),
    outputIndex: 0,
    address: delegate.address,
    lovelace: '5000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: '0',
  };
  const delCol2 = {
    ref: `${'24'.repeat(32)}#0`,
    txHash: '24'.repeat(32),
    outputIndex: 0,
    address: delegate.address,
    lovelace: '6000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: '0',
  };

  for (const u of [refUtxo, vaultUtxo, delFee1, delFee2, delCol1, delCol2]) {
    providers.seedUtxo(u);
  }

  const db = createSqlitePgDriver({ path: orgSqlite });
  const apiKeys = deriveHmacKeys(hmacSecret);
  const enrolled = await enrollOrg(
    db,
    {
      name: 'M05C Live Org',
      network: PREPROD_GENESIS_DIGEST,
    },
    USER_ID,
  );
  const tenant = { org: enrolled.org, network: PREPROD_GENESIS_DIGEST };
  sealDelegateKeyFile({
    inputKeyFile: rawDelFile,
    outputKeystoreFile: keystoreFile,
    sealingKeyFile: sealFile,
    network: PREPROD_GENESIS_DIGEST,
    org: enrolled.org,
    account: descriptor.scriptHash,
  });
  await registerVault(db, tenant, USER_ID, {
    account: descriptor.scriptHash,
    type: 'dedicated',
    manifest: {
      seedRef,
      genesis32: PREPROD_GENESIS_HASH,
      initialOwnersHash32,
      referenceScriptRef: refUtxo.ref,
    },
  });
  await registerAgent(db, tenant, USER_ID, descriptor.scriptHash, {
    principal: PRINCIPAL_ID,
    grant: grantRecord,
    expiry: (nowMs + 86_400_000n).toString(),
    keyHash: sha256Hex(delegate.keyHash),
    verbs: ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt'],
  });
  const issued = await provisionCredential(
    db,
    tenant,
    USER_ID,
    descriptor.scriptHash,
    PRINCIPAL_ID,
    { expiry: (nowMs + 86_400_000n).toString() },
    apiKeys.credentialPepper,
  );
  await transitionAgentStatus(db, tenant, USER_ID, descriptor.scriptHash, PRINCIPAL_ID, 'active');
  db.raw.close();

  return {
    dir,
    orgId: enrolled.org,
    sealFile,
    hmacFile,
    bfKeyFile,
    bfKeySentinel,
    keystoreFile,
    orgSqlite,
    vaultsDir,
    token: issued.token,
    account: descriptor.scriptHash,
    descriptor,
    owner,
    delegate,
    wrongDelegate,
    merchant,
    seedRef,
    initialOwnersHash32,
    referenceScriptRef: refUtxo.ref,
    delFee1,
    delFee2,
    delCol1,
    delCol2,
  };
}

test('M05C-01: main.ts dual Blockfrost+Koios returns 200 ready, leaks zero BF keys to Koios, authenticates API token, pays once across dotted assets, and replays idempotently', async (t) => {
  const providers = await createMockProviderServers(t);
  const fx = await setupSeededGatewayFixture(t, providers);

  const proc = await spawnGatewayAndWaitReady(t, {
    NETWORK: 'preprod',
    WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
    WARPPACT_PROVIDER_PROFILE: 'blockfrost-koios',
    WARPPACT_BLOCKFROST_URL: providers.blockfrostUrl,
    WARPPACT_KOIOS_URL: providers.koiosUrl,
    WARPPACT_PROVIDER_KEY_FILE: fx.bfKeyFile,
    WARPPACT_SEALING_KEY_FILE: fx.sealFile,
    WARPPACT_AUTH_HMAC_FILE: fx.hmacFile,
    WARPPACT_DELEGATE_KEY_FILE: fx.keystoreFile,
    WARPPACT_API_SQLITE_PATH: fx.orgSqlite,
    WARPPACT_SQLITE_DIR: fx.vaultsDir,
    WARPPACT_GATEWAY_PORT: '0',
    WARPPACT_GATEWAY_HOST: '127.0.0.1',
  });

  const healthRes = await fetch(`${proc.boot.origin}/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.ready, true);

  // Tampered API token rejected with AUTH (401).
  const badAuth = await fetch(
    `${proc.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/balance`,
    { headers: { authorization: `Bearer ${fx.token}tamper` } },
  );
  assert.equal(badAuth.status, 401);

  // Authentic API-issued token accepted and reads dotted-asset vault from live stubs.
  const balRes = await fetch(
    `${proc.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/balance`,
    { headers: { authorization: `Bearer ${fx.token}` } },
  );
  assert.equal(balRes.status, 200, `Unexpected balance status: ${balRes.status}`);
  const bal = await balRes.json();
  assert.equal(bal.data.state.balances[0].principal, '100000000');

  const intent = intentCodec({
    key: '11111111-2222-4333-8444-555555555555',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    rail: 'direct',
    quoteId: null,
    resource: null,
  });
  const digest = hashIntent(intent);

  const prevRes = await fetch(
    `${proc.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/preview`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fx.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(intent),
    },
  );
  assert.equal(prevRes.status, 200);
  const prevBody = previewCodec(await prevRes.json());
  assert.equal(prevBody.q, '2000000');
  assert.equal(prevBody.fee, '5000');

  // Execute live Pay through gateway -> vault-scripts -> delegatePool -> keystore -> signer -> submit.
  const opRes1 = await fetch(
    `${proc.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/operations`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fx.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent, digest }),
    },
  );
  assert.equal(opRes1.status, 202);
  const op1 = operationCodec(await opRes1.json());
  assert.equal(op1.status, 'submitted');
  assert.equal(providers.submittedHexes.length, 1);

  // Poll status endpoint -> returns durable submitted operation matching tx hash.
  const statusRes = await fetch(
    `${proc.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/operations/${op1.id}`,
    { headers: { authorization: `Bearer ${fx.token}` } },
  );
  assert.equal(statusRes.status, 200);
  const fetched = operationCodec(await statusRes.json());
  assert.equal(fetched.status, 'submitted');
  assert.equal(fetched.tx, op1.tx);

  // Same idempotency key -> exact same operation, zero second submission.
  const opRes2 = await fetch(
    `${proc.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/operations`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fx.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent, digest }),
    },
  );
  assert.equal(opRes2.status, 202);
  const op2 = operationCodec(await opRes2.json());
  assert.equal(op2.id, op1.id);
  assert.equal(op2.tx, op1.tx);
  assert.equal(op2.status, 'submitted');
  assert.equal(providers.submittedHexes.length, 1);

  // Koios never received the Blockfrost credential or any project_id header.
  assert.ok(providers.koiosHeadersLog.length > 0);
  for (const entry of providers.koiosHeadersLog) {
    assert.equal(entry.headers.project_id, undefined);
    assert.equal(JSON.stringify(entry.headers).includes(fx.bfKeySentinel), false);
  }

  await stopChildCleanly(proc.child);
});

test('M05C-02: Koios-only returns 503 SINGLE_SOURCE_READ_ONLY and refuses Pay; tip divergence returns 503 and refuses Pay', async (t) => {
  const providersKoios = await createMockProviderServers(t);
  const fx1 = await setupSeededGatewayFixture(t, providersKoios);
  const procSingle = await spawnGatewayAndWaitReady(t, {
    NETWORK: 'preprod',
    WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
    WARPPACT_PROVIDER_PROFILE: 'koios-preprod',
    WARPPACT_KOIOS_URL: providersKoios.koiosUrl,
    WARPPACT_SEALING_KEY_FILE: fx1.sealFile,
    WARPPACT_AUTH_HMAC_FILE: fx1.hmacFile,
    WARPPACT_DELEGATE_KEY_FILE: fx1.keystoreFile,
    WARPPACT_API_SQLITE_PATH: fx1.orgSqlite,
    WARPPACT_SQLITE_DIR: fx1.vaultsDir,
    WARPPACT_GATEWAY_PORT: '0',
    WARPPACT_GATEWAY_HOST: '127.0.0.1',
  });

  const singleHealth = await fetch(`${procSingle.boot.origin}/health`);
  assert.equal(singleHealth.status, 503);
  const singleJson = await singleHealth.json();
  assert.equal(singleJson.ready, false);
  assert.equal(singleJson.reason, 'SINGLE_SOURCE_READ_ONLY');

  const intent = intentCodec({
    key: '11111111-3333-4333-8444-555555555555',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    rail: 'direct',
    quoteId: null,
    resource: null,
  });
  const singlePay = await fetch(
    `${procSingle.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx1.orgId}/vaults/${fx1.account}/operations`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fx1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent, digest: hashIntent(intent) }),
    },
  );
  assert.equal(singlePay.status >= 400, true);
  assert.equal(providersKoios.submittedHexes.length, 0);
  await stopChildCleanly(procSingle.child);

  // Divergent Koios tip (>10000 slots ahead) vs Blockfrost -> 503 & payment refused.
  const providersDiv = await createMockProviderServers(t, { koiosTipLagSlots: 50000 });
  const fx2 = await setupSeededGatewayFixture(t, providersDiv);
  const procDiv = await spawnGatewayAndWaitReady(t, {
    NETWORK: 'preprod',
    WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
    WARPPACT_PROVIDER_PROFILE: 'blockfrost-koios',
    WARPPACT_BLOCKFROST_URL: providersDiv.blockfrostUrl,
    WARPPACT_KOIOS_URL: providersDiv.koiosUrl,
    WARPPACT_PROVIDER_KEY_FILE: fx2.bfKeyFile,
    WARPPACT_SEALING_KEY_FILE: fx2.sealFile,
    WARPPACT_AUTH_HMAC_FILE: fx2.hmacFile,
    WARPPACT_DELEGATE_KEY_FILE: fx2.keystoreFile,
    WARPPACT_API_SQLITE_PATH: fx2.orgSqlite,
    WARPPACT_SQLITE_DIR: fx2.vaultsDir,
    WARPPACT_GATEWAY_PORT: '0',
    WARPPACT_GATEWAY_HOST: '127.0.0.1',
  });

  const divHealth = await fetch(`${procDiv.boot.origin}/health`);
  assert.equal(divHealth.status, 503);
  const divPay = await fetch(
    `${procDiv.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx2.orgId}/vaults/${fx2.account}/operations`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fx2.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent, digest: hashIntent(intent) }),
    },
  );
  assert.equal(divPay.status >= 400, true);
  assert.equal(providersDiv.submittedHexes.length, 0);
  await stopChildCleanly(procDiv.child);
});

test('M05C-03: missing secret/keystore exits 1 with clean code only and zero leaked secret; ambiguous submit enters reconciliation-required once', async (t) => {
  const providers = await createMockProviderServers(t, { failSubmit500: () => true });
  const fx = await setupSeededGatewayFixture(t, providers);

  for (const dropKey of ['WARPPACT_SEALING_KEY_FILE', 'WARPPACT_AUTH_HMAC_FILE', 'WARPPACT_DELEGATE_KEY_FILE']) {
    const env = {
      ...process.env,
      NETWORK: 'preprod',
      WARPPACT_PROVIDER_PROFILE: 'koios-preprod',
      WARPPACT_KOIOS_URL: providers.koiosUrl,
      WARPPACT_SEALING_KEY_FILE: fx.sealFile,
      WARPPACT_AUTH_HMAC_FILE: fx.hmacFile,
      WARPPACT_DELEGATE_KEY_FILE: fx.keystoreFile,
      WARPPACT_API_SQLITE_PATH: fx.orgSqlite,
      WARPPACT_SQLITE_DIR: fx.vaultsDir,
      WARPPACT_GATEWAY_PORT: '0',
    };
    delete env[dropKey];
    const failProc = spawn(process.execPath, [GATEWAY_MAIN], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    failProc.stdout.on('data', (c) => {
      out += String(c);
    });
    failProc.stderr.on('data', (c) => {
      err += String(c);
    });
    const code = await new Promise((r) => failProc.once('exit', (c) => r(c)));
    assert.equal(code, 1);
    const jsonLine = err.split(/\r?\n/).find((l) => l.trim().startsWith('{')) ?? err.trim();
    const errParsed = JSON.parse(jsonLine);
    assert.equal(errParsed.error.code, 'AUTH');
    assert.equal(`${out}${err}`.includes(fx.bfKeySentinel), false);
  }

  // Submit returning 503 enters reconciliation-required cleanly (no double submit).
  const procOutage = await spawnGatewayAndWaitReady(t, {
    NETWORK: 'preprod',
    WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
    WARPPACT_PROVIDER_PROFILE: 'blockfrost-koios',
    WARPPACT_BLOCKFROST_URL: providers.blockfrostUrl,
    WARPPACT_KOIOS_URL: providers.koiosUrl,
    WARPPACT_PROVIDER_KEY_FILE: fx.bfKeyFile,
    WARPPACT_SEALING_KEY_FILE: fx.sealFile,
    WARPPACT_AUTH_HMAC_FILE: fx.hmacFile,
    WARPPACT_DELEGATE_KEY_FILE: fx.keystoreFile,
    WARPPACT_API_SQLITE_PATH: fx.orgSqlite,
    WARPPACT_SQLITE_DIR: fx.vaultsDir,
    WARPPACT_GATEWAY_PORT: '0',
    WARPPACT_GATEWAY_HOST: '127.0.0.1',
  });
  const intent = intentCodec({
    key: '11111111-4444-4333-8444-555555555555',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    rail: 'direct',
    quoteId: null,
    resource: null,
  });
  const resOutage = await fetch(
    `${procOutage.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fx.orgId}/vaults/${fx.account}/operations`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fx.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent, digest: hashIntent(intent) }),
    },
  );
  assert.equal(resOutage.status, 202, `Outage op failed (${resOutage.status}): ${await resOutage.clone().text()}`);
  const opOutage = operationCodec(await resOutage.json());
  assert.equal(opOutage.status, 'reconciliation-required');
  assert.equal(providers.submittedHexes.length, 0);
  await stopChildCleanly(procOutage.child);
});

test('M05C-04: negative security invariants for vault-scripts (changed seedRef), keystore (wrong sealing key), wrong grant delegate, and concurrent delegatePool isolation', async (t) => {
  const providers = await createMockProviderServers(t);
  const fx = await setupSeededGatewayFixture(t, providers);

  // 1. Wrong sealing key refuses decryption with AUTH.
  const custodyBad = createSealedKeyCustody(deriveSealingKeyFromSecretMaterial('ff'.repeat(32)));
  t.after(() => custodyBad.close());
  assert.throws(
    () =>
      decryptAndRegisterDelegateKeystore({
        filePath: fx.keystoreFile,
        sealingKey: deriveSealingKeyFromSecretMaterial('ff'.repeat(32)),
        custody: custodyBad,
        expectedNetwork: PREPROD_GENESIS_DIGEST,
      }),
    (err) => err instanceof GatewayFailure && err.code === 'AUTH',
  );

  // 2. Changed seedRef in org manifest is refused with SCRIPT_IDENTITY_MISMATCH.
  const db = createSqlitePgDriver({ path: fx.orgSqlite });
  t.after(() => db.raw.close());
  await db.withTenantTx({ org: fx.orgId, network: PREPROD_GENESIS_DIGEST }, (tx) =>
    tx.execute(`UPDATE vault SET manifest = $1 WHERE org_id = $2 AND network = $3 AND account = $4`, [
      JSON.stringify({
        seedRef: `${'99'.repeat(32)}#0`,
        genesis32: PREPROD_GENESIS_HASH,
        initialOwnersHash32: fx.initialOwnersHash32,
        referenceScriptRef: fx.referenceScriptRef,
      }),
      fx.orgId,
      PREPROD_GENESIS_DIGEST,
      fx.account,
    ]),
  );
  const scripts = createDbVaultScriptRegistry({
    db,
    network: 'preprod',
    expectedGenesisHash: PREPROD_GENESIS_HASH,
    expectedGenesisDigest: PREPROD_GENESIS_DIGEST,
  });
  await assert.rejects(
    scripts.resolveVaultScript({
      network: PREPROD_GENESIS_DIGEST,
      org: fx.orgId,
      account: fx.account,
      principal: PRINCIPAL_ID,
    }),
    (err) => err?.reason === 'SCRIPT_IDENTITY_MISMATCH',
  );

  // 3. Concurrent delegatePool.getFunds calls never share fee or collateral UTxOs; 3rd concurrent call rejects COIN_SELECTION_FAILED.
  const stubUtxos = [fx.delFee1, fx.delFee2, fx.delCol1, fx.delCol2];
  const fakeDual = {
    async getVerifiedUtxos(addr) {
      return {
        agreed: true,
        confidence: 'confirmed',
        point: { slot: '1', block: BLOCK_HEX },
        utxos: stubUtxos.filter((u) => u.address === addr),
        observerUtxos: stubUtxos.filter((u) => u.address === addr),
        reasonCode: null,
      };
    },
  };
  const pool = createLiveDelegatePool({ network: 'preprod', dual: fakeDual });
  const dummyState = stateCodec({
    version: '1',
    nonce: '1',
    owners: { threshold: '1', keys: [fx.owner.keyHash] },
    recovery: null,
    paused: false,
    reserve: '6000000',
    balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
    settings: {
      vaultRules: [],
      merchants: [],
      deniedAddresses: [],
      fee: { bps: '0', destination: fx.owner.addressHex, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [fx.owner.keyHash] },
    },
    grants: [],
    pending: null,
    counters: [],
  });

  const [f1, f2] = await Promise.all([
    pool.getFunds({ scope: null, state: dummyState, grantId: GRANT_ID, delegateKeyHash: fx.delegate.keyHash }),
    pool.getFunds({ scope: null, state: dummyState, grantId: GRANT_ID, delegateKeyHash: fx.delegate.keyHash }),
  ]);
  const refs1 = new Set([f1.collateralUtxo.ref, ...f1.feeUtxos.map((u) => u.ref)]);
  const refs2 = new Set([f2.collateralUtxo.ref, ...f2.feeUtxos.map((u) => u.ref)]);
  for (const r of refs1) {
    assert.equal(refs2.has(r), false, `Concurrent getFunds reused UTxO ${r}`);
  }
  await assert.rejects(
    pool.getFunds({ scope: null, state: dummyState, grantId: GRANT_ID, delegateKeyHash: fx.delegate.keyHash }),
    (err) => err?.reason === 'COIN_SELECTION_FAILED',
  );

  // 4. Key in delegate keystore that is NOT the grant key fails signature when gateway tries to pay.
  const wrongProviders = await createMockProviderServers(t);
  const fxWrong = await setupSeededGatewayFixture(t, wrongProviders, { sealWrongKey: true });
  const procWrong = await spawnGatewayAndWaitReady(t, {
    NETWORK: 'preprod',
    WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
    WARPPACT_PROVIDER_PROFILE: 'blockfrost-koios',
    WARPPACT_BLOCKFROST_URL: wrongProviders.blockfrostUrl,
    WARPPACT_KOIOS_URL: wrongProviders.koiosUrl,
    WARPPACT_PROVIDER_KEY_FILE: fxWrong.bfKeyFile,
    WARPPACT_SEALING_KEY_FILE: fxWrong.sealFile,
    WARPPACT_AUTH_HMAC_FILE: fxWrong.hmacFile,
    WARPPACT_DELEGATE_KEY_FILE: fxWrong.keystoreFile,
    WARPPACT_API_SQLITE_PATH: fxWrong.orgSqlite,
    WARPPACT_SQLITE_DIR: fxWrong.vaultsDir,
    WARPPACT_GATEWAY_PORT: '0',
    WARPPACT_GATEWAY_HOST: '127.0.0.1',
  });
  const intentWrong = intentCodec({
    key: '11111111-5555-4333-8444-555555555555',
    merchant: MERCHANT_ID,
    asset: ADA_ASSET,
    q: '2000000',
    rail: 'direct',
    quoteId: null,
    resource: null,
  });
  const wrongRes = await fetch(
    `${procWrong.boot.origin}/v2/${PREPROD_GENESIS_DIGEST}/orgs/${fxWrong.orgId}/vaults/${fxWrong.account}/operations`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fxWrong.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ intent: intentWrong, digest: hashIntent(intentWrong) }),
    },
  );
  assert.equal(wrongRes.status >= 400, true);
  assert.equal(wrongProviders.submittedHexes.length, 0);
  await stopChildCleanly(procWrong.child);
});
