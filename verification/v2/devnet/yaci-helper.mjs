import { createHash, generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { blake2b } from 'blakejs';
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from '@meshsdk/common';
import {
  createBlockfrostV2Adapter,
  slotToTimeMs,
} from '../../../off-chain/engine/src/v2/provider/index.ts';
import {
  createEd25519DigestSigner,
  enterpriseKeyAddress,
} from '../../../off-chain/engine/src/v2/settlement/index.ts';
import {
  CONWAY_CORE_PROTOCOL_PARAMS,
  customNetwork,
  deriveKeyHashFromEd25519Seed,
  keyHashToEnterpriseAddress,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');

export function seedHexToWallet(seedHex, networkId = 0) {
  const keyHash = deriveKeyHashFromEd25519Seed(seedHex);
  const addr = keyHashToEnterpriseAddress(keyHash, networkId);
  const signer = createEd25519DigestSigner(Buffer.from(seedHex, 'hex'));
  return { seedHex, keyHash, address: addr.bech32, addressHex: addr.hex, signer };
}

export function generateEphemeralWallet(networkId = 0) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const publicKeyHex = pubBytes.toString('hex');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const seedHex = Buffer.from(rawPriv).toString('hex');
  const signer = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex');
  const addr = enterpriseKeyAddress(keyHash, networkId);
  return { seedHex, publicKeyHex, privateKey, keyHash, address: addr.bech32, addressHex: addr.hex, signer };
}

export function toCoreUtxo(u) {
  let txHash = u.txHash;
  let outputIndex = u.outputIndex;
  if ((!txHash || outputIndex === undefined) && typeof u.ref === 'string') {
    const [h, idx] = u.ref.split('#');
    txHash = h;
    outputIndex = Number(idx);
  }
  const value = { lovelace: BigInt(u.lovelace) };
  for (const [unit, qty] of Object.entries(u.assets ?? {})) {
    const compact = unit.replace('.', '');
    value[compact] = BigInt(qty);
  }
  return {
    txHash,
    outputIndex,
    address: u.address,
    value,
    ...(u.inlineDatumHex
      ? { datum: { type: 'inline', data: { type: 'CBOR', content: u.inlineDatumHex } } }
      : {}),
  };
}

export function toBatchUtxo(u) {
  const out = {
    ref: u.ref ?? `${u.txHash}#${u.outputIndex}`,
    address: u.address,
    lovelace: String(u.lovelace),
  };
  if (u.assets && Object.keys(u.assets).length > 0) {
    out.assets = { ...u.assets };
  }
  return out;
}

export async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function createYaciContext(ctx) {
  const baseUrl = ctx.apiUrl.replace(/\/$/, '');
  const genesis = await ctx.helpers.fetchJson(`${baseUrl}/genesis`, { method: 'GET' }, 10_000);
  if (!genesis.ok || !genesis.data) {
    throw new Error(`Failed to fetch Yaci genesis: HTTP ${genesis.status}`);
  }
  const systemStartSec = Number(genesis.data.system_start);
  const epochLength = Number(genesis.data.epoch_length ?? 600);
  const slotLengthSec = Number(genesis.data.slot_length ?? 1);
  const networkMagic = Number(genesis.data.network_magic ?? 42);
  const systemStartMs = String(Math.round(systemStartSec * 1000));
  const slotLengthMs = Math.round(slotLengthSec * 1000);

  const era = {
    zeroTimeMs: systemStartMs,
    zeroSlot: '0',
    slotLengthMs: String(slotLengthMs),
    ttlSlots: '120',
  };
  const genesisParams = {
    networkMagic,
    systemStartMs,
    epochLength,
    slotLengthMs: String(slotLengthMs),
  };
  const genesisHash = ctx.seedFixture.genesisHash;
  let tipBaseMs = Number(systemStartMs);
  let wallBaseMs = Date.now();
  function nowTipTimeMs() {
    return tipBaseMs + Math.max(0, Date.now() - wallBaseMs);
  }
  const diagFetcher = async (url, init) => {
    const res = await globalThis.fetch(url, init);
    if (!res.ok && String(url).includes('/utils/txs/evaluate')) {
      const clone = res.clone();
      const bodyText = await clone.text().catch(() => '');
      console.error(`[yaci-diag] POST /utils/txs/evaluate HTTP ${res.status}: ${bodyText.slice(0, 1200)}`);
    }
    return res;
  };
  const rawAdapter = createBlockfrostV2Adapter({
    name: 'yaci-devnet',
    network: 'devnet',
    baseUrl,
    genesisHash,
    genesis: genesisParams,
    era,
    genesisEndpoint: false,
    fetcher: diagFetcher,
    timeoutMs: 15_000,
    maxStaleMs: 86_400_000,
    maxFutureSkewMs: 300_000,
    clock: () => BigInt(nowTipTimeMs()),
    retry: { attempts: 2, backoffMs: 300 },
  });
  const adapter = {
    ...rawAdapter,
    async getTip(nowMsArg) {
      const t = await rawAdapter.getTip(nowMsArg);
      const slotMs = Number(slotToTimeMs(t.point.slot, era));
      if (slotMs > tipBaseMs) {
        tipBaseMs = slotMs;
        wallBaseMs = Date.now();
      }
      return t;
    },
    async evaluateTx(txCborHex) {
      try {
        return await rawAdapter.evaluateTx(txCborHex);
      } catch (err) {
        if (err && typeof err === 'object' && 'diagnostic' in err) {
          const r = String(err.diagnostic?.reason ?? '').replace(/\s+/g, ' ');
          const idx = r.lastIndexOf('"validationError"');
          const idx2 = r.indexOf('EvaluationFailure');
          err.message = idx >= 0 ? r.slice(idx) : idx2 >= 0 ? r.slice(idx2) : r || err.message;
        }
        throw err;
      }
    },
  };
  const meshNet = customNetwork({
    name: 'devnet',
    networkId: 0,
    magic: networkMagic,
    systemStart: Number(systemStartMs),
    slotLengthMs,
    epochLength,
    zeroSlot: 0,
  });

  const tip = await adapter.getTip();
  let liveParams = null;
  try {
    liveParams = await adapter.getProtocolParameters();
  } catch {
    // Fallback to Conway defaults if epoch 0 parameters endpoint is not yet populated
  }

  const coreParams = liveParams
    ? {
        ...CONWAY_CORE_PROTOCOL_PARAMS,
        epoch: liveParams.epoch,
        minFeeA: liveParams.minFeeA,
        minFeeB: liveParams.minFeeB,
        maxTxSize: liveParams.maxTxSize,
        maxValSize: Number(liveParams.maxValSize),
        coinsPerUtxoSize: Number(liveParams.coinsPerUtxoSize),
        collateralPercent: liveParams.collateralPercent,
        maxCollateralInputs: liveParams.maxCollateralInputs,
        priceMem: liveParams.priceMem,
        priceStep: liveParams.priceStep,
        maxTxExMem: liveParams.maxTxExMem,
        maxTxExSteps: liveParams.maxTxExSteps,
      }
    : CONWAY_CORE_PROTOCOL_PARAMS;

  const costModels = liveParams?.costModels
    ? [
        [...(liveParams.costModels.PlutusV1 ?? DEFAULT_V1_COST_MODEL_LIST)],
        [...(liveParams.costModels.PlutusV2 ?? DEFAULT_V2_COST_MODEL_LIST)],
        [...(liveParams.costModels.PlutusV3 ?? DEFAULT_V3_COST_MODEL_LIST)],
      ]
    : [
        [...DEFAULT_V1_COST_MODEL_LIST],
        [...DEFAULT_V2_COST_MODEL_LIST],
        [...DEFAULT_V3_COST_MODEL_LIST],
      ];

  const txIds = [];
  const consumedSet = new Set();
  const initialUtxosByAddr = new Map();

  async function fundAndRecord(address, adaAmount) {
    const res = await ctx.helpers.topupAddress(address, adaAmount);
    for (const u of res.utxos) {
      if (!initialUtxosByAddr.has(address)) initialUtxosByAddr.set(address, new Map());
      initialUtxosByAddr.get(address).set(u.ref, toBatchUtxo(u));
    }
    return res.utxos;
  }

  async function waitForTx(txId, timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const obs = await adapter.observeTx(txId);
        if (obs.kind === 'included') {
          if (obs.validContract === false) {
            throw new Error(`Transaction ${txId} failed script validation on-chain (validContract=false)`);
          }
          if (obs.txSlot) {
            const slotMs = Number(slotToTimeMs(obs.txSlot, era));
            if (slotMs > tipBaseMs) {
              tipBaseMs = slotMs;
              wallBaseMs = Date.now();
            }
          }
          await adapter.getTip().catch(() => {});
          return obs;
        }
      } catch (err) {
        if (String(err?.message ?? err).includes('validContract=false')) throw err;
      }
      await sleep(1000);
    }
    throw new Error(`Timed out waiting for tx ${txId} on Yaci DevKit`);
  }

  async function submitAndWait(signedTxHex, expectedTxId) {
    const submitRes = await adapter.submitTx(signedTxHex, expectedTxId);
    if (submitRes.outcome !== 'ACKNOWLEDGED') {
      throw new Error(`Yaci submit rejected (${submitRes.outcome}): ${JSON.stringify(submitRes.diagnostic ?? {})}`);
    }
    const txId = submitRes.txId ?? expectedTxId;
    txIds.push(txId);
    const obs = await waitForTx(txId);
    return { txId, obs };
  }

  async function snapshotBeforeAndAfter(addresses) {
    const beforeUtxos = [];
    const seenBefore = new Set();
    for (const map of initialUtxosByAddr.values()) {
      for (const [ref, u] of map.entries()) {
        if (!seenBefore.has(ref)) {
          seenBefore.add(ref);
          beforeUtxos.push(u);
        }
      }
    }
    const afterUtxos = [];
    const afterRefs = new Set();
    for (const addr of addresses) {
      const live = await ctx.helpers.getAddressUtxos(addr);
      for (const u of live) {
        if (!afterRefs.has(u.ref)) {
          afterRefs.add(u.ref);
          afterUtxos.push(toBatchUtxo(u));
        }
      }
    }
    const consumedRefs = [...consumedSet].filter((r) => seenBefore.has(r) && !afterRefs.has(r));
    if (consumedRefs.length === 0) {
      for (const b of beforeUtxos) {
        if (!afterRefs.has(b.ref)) consumedRefs.push(b.ref);
      }
    }
    return { beforeUtxos, afterUtxos, consumedRefs };
  }

  async function latestPoint() {
    const latest = await ctx.helpers.fetchJson(`${baseUrl}/blocks/latest`, { method: 'GET' }, 5_000);
    if (!latest.ok || !latest.data) {
      throw new Error(`Failed to fetch latest block: HTTP ${latest.status}`);
    }
    return {
      slot: String(latest.data.slot),
      block: String(latest.data.hash),
    };
  }

  function recordConsumedFromTx(builtOrInputs) {
    if (Array.isArray(builtOrInputs)) {
      for (const inp of builtOrInputs) {
        const u = meshTx.toUtxo(inp);
        consumedSet.add(`${u.txHash}#${u.outputIndex}`);
      }
    }
  }

  const evaluator = {
    async evaluateTx(txCborHex) {
      const units = await adapter.evaluateTx(txCborHex);
      return units.map((u) => ({
        tag: u.tag,
        index: u.index,
        budget: { mem: u.mem, steps: u.steps },
      }));
    },
  };

  return {
    baseUrl,
    adapter,
    evaluator,
    era,
    genesisParams,
    genesisHash: tip.genesisHash,
    genesis32: createHash('sha256').update(JSON.stringify(genesisParams)).digest('hex'),
    meshNet,
    liveParams,
    coreParams,
    costModels,
    tip,
    txIds,
    consumedSet,
    fundAndRecord,
    waitForTx,
    submitAndWait,
    snapshotBeforeAndAfter,
    latestPoint,
    recordConsumedFromTx,
    nowTipTimeMs,
  };
}
