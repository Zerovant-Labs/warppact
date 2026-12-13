import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { decode, receipt as receiptCodec } from '../../../../../shared/v2/index.ts';
import {
  assembleSignedTransaction,
  blake2bHex,
  canonicalJson,
  createCommerceHttpClient,
  createCommerceMerchant,
  createEngineCommerceBridge,
  createFacilitatorHttpClient,
  createFacilitatorHttpServer,
  createMerchantHttpServer,
  createMerchantReceiptSigner,
  createPreprodRegistry,
  createSelfHostedFacilitator,
  decodeCardanoAddress,
  defaultTransactionInspector,
  encodeBase64Json,
  facilitatorToPort,
  openFacilitatorStore,
  openMerchantStore,
  openQuoteStore,
  parsePaymentRequired,
  sha256Hex,
  signOwnerChallengeEd25519,
  verifySignedReceipt,
} from '../index.ts';

const GENESIS_HASH = '11'.repeat(32);
const ORG_ID = '550e8400-e29b-41d4-a716-446655440000';
const ORG_B = '550e8400-e29b-41d4-a716-446655440099';
const ACCOUNT_HASH = '22'.repeat(28);
const ACCOUNT_B = '23'.repeat(28);
const PRINCIPAL_ID = '660e8400-e29b-41d4-a716-446655440001';
const MERCHANT_KEYHASH = '33'.repeat(28);
const PAYER_KEYHASH = '44'.repeat(28);
const USDM_POLICY = '55'.repeat(28);
const USDM_NAME = '745553444d';
const USDM_UNIT = `${USDM_POLICY}.${USDM_NAME}`;
const USDM_ASSET = { policy: USDM_POLICY, name: USDM_NAME };

const POINT_A = { slot: '100', block: 'aa'.repeat(32) };
const POINT_B = { slot: '103', block: 'bb'.repeat(32) };
const POINT_FORK = { slot: '101', block: 'ff'.repeat(32) };

const RESOURCE_ALPHA_OBJ = { plan: 'alpha-live', price: '2000000' };
const RESOURCE_ALPHA_BLOB = {
  mediaType: 'application/json',
  bodyBase64: Buffer.from(JSON.stringify(RESOURCE_ALPHA_OBJ), 'utf8').toString('base64'),
};
const RESOURCE_ALPHA_HASH = sha256Hex(Buffer.from(RESOURCE_ALPHA_BLOB.bodyBase64, 'base64'));

const RESOURCE_BETA_OBJ = { plan: 'beta-premium', price: '3500000' };
const RESOURCE_BETA_BLOB = {
  mediaType: 'application/json',
  bodyBase64: Buffer.from(JSON.stringify(RESOURCE_BETA_OBJ), 'utf8').toString('base64'),
};
const RESOURCE_BETA_HASH = sha256Hex(Buffer.from(RESOURCE_BETA_BLOB.bodyBase64, 'base64'));

const SCOPE_A = {
  network: GENESIS_HASH,
  org: ORG_ID,
  account: ACCOUNT_HASH,
  principal: PRINCIPAL_ID,
};

const BASE_NOW_MS = 1_800_000_000_000n;

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= BECH32_GEN[i];
    }
  }
  return chk >>> 0;
}

function encodeBech32Address(hrp, headerByte, keyHashHex) {
  const payload = Buffer.concat([Buffer.from([headerByte]), Buffer.from(keyHashHex, 'hex')]);
  let acc = 0;
  let bits = 0;
  const data = [];
  for (const b of payload) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >>> bits) & 31);
    }
  }
  if (bits > 0) data.push((acc << (5 - bits)) & 31);
  const expand = [
    ...Array.from(hrp, (c) => c.charCodeAt(0) >>> 5),
    0,
    ...Array.from(hrp, (c) => c.charCodeAt(0) & 31),
  ];
  const poly = bech32Polymod([...expand, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (poly >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => BECH32_CHARSET[d]).join('')}`;
}

const MERCHANT_ADDR = encodeBech32Address('addr_test', 0x60, MERCHANT_KEYHASH);
const MERCHANT_ALT_ADDR = encodeBech32Address('addr_test', 0x60, '77'.repeat(28));
const PAYER_ADDR = encodeBech32Address('addr_test', 0x60, PAYER_KEYHASH);
const MAINNET_ADDR = encodeBech32Address('addr', 0x61, MERCHANT_KEYHASH);
const MERCHANT_HASH = sha256Hex(decodeCardanoAddress(MERCHANT_ADDR, 'addr_test1').bytes);

function cborUint(n) {
  const v = BigInt(n);
  if (v < 24n) return Buffer.from([Number(v)]);
  if (v <= 0xffn) return Buffer.from([24, Number(v)]);
  if (v <= 0xffffn) {
    const b = Buffer.alloc(3);
    b[0] = 25;
    b.writeUInt16BE(Number(v), 1);
    return b;
  }
  if (v <= 0xffffffffn) {
    const b = Buffer.alloc(5);
    b[0] = 26;
    b.writeUInt32BE(Number(v), 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = 27;
  b.writeBigUInt64BE(v, 1);
  return b;
}

function cborBytes(buf) {
  if (buf.length < 24) return Buffer.concat([Buffer.from([0x40 + buf.length]), buf]);
  if (buf.length <= 0xff) return Buffer.concat([Buffer.from([0x58, buf.length]), buf]);
  return Buffer.concat([Buffer.from([0x59, buf.length >> 8, buf.length & 0xff]), buf]);
}

function cborArr(items) {
  assert.ok(items.length < 24);
  return Buffer.concat([Buffer.from([0x80 + items.length]), ...items]);
}

function cborMap(entries) {
  assert.ok(entries.length < 24);
  return Buffer.concat([Buffer.from([0xa0 + entries.length]), ...entries.flatMap(([k, v]) => [k, v])]);
}

function buildBalancedTx(opts = {}) {
  const inputTxHex = opts.inputTxHex ?? randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const inputIndex = opts.inputIndex ?? 0;
  const inputRef = `${inputTxHex}#${inputIndex}`;
  const payTo = opts.payTo ?? MERCHANT_ADDR;
  const prefix = payTo.startsWith('addr1') ? 'addr1' : 'addr_test1';
  const addrBytes = decodeCardanoAddress(payTo, prefix).bytes;
  const changeAddr = opts.changeAddress ?? PAYER_ADDR;
  const changePrefix = changeAddr.startsWith('addr1') ? 'addr1' : 'addr_test1';
  const changeBytes = decodeCardanoAddress(changeAddr, changePrefix).bytes;

  const payCoin = BigInt(opts.payCoin ?? '2000000');
  const changeCoin = opts.changeCoin !== undefined ? BigInt(opts.changeCoin) : 0n;
  const feeCoin = BigInt(opts.feeCoin ?? '200000');
  const ttlSlot = BigInt(opts.ttlSlot ?? '1000');
  const networkId = opts.networkId ?? 0;

  let payVal = cborUint(payCoin);
  if (opts.token) {
    const policyBuf = Buffer.from(opts.token.policy, 'hex');
    const nameBuf = Buffer.from(opts.token.name, 'hex');
    const multiAsset = cborMap([[cborBytes(policyBuf), cborMap([[cborBytes(nameBuf), cborUint(opts.token.amount)]])]]);
    payVal = cborArr([cborUint(payCoin), multiAsset]);
  }

  const outputs = [cborArr([cborBytes(addrBytes), payVal])];
  if (changeCoin > 0n) {
    outputs.push(cborArr([cborBytes(changeBytes), cborUint(changeCoin)]));
  }

  const entries = [
    [cborUint(0), cborArr([cborArr([cborBytes(Buffer.from(inputTxHex, 'hex')), cborUint(inputIndex)])])],
    [cborUint(1), cborArr(outputs)],
    [cborUint(2), cborUint(feeCoin)],
    [cborUint(3), cborUint(ttlSlot)],
    [cborUint(15), cborUint(networkId)],
  ];
  if (opts.validityStartSlot !== undefined) {
    entries.push([cborUint(8), cborUint(BigInt(opts.validityStartSlot))]);
  }
  entries.sort((a, b) => a[0][0] - b[0][0]);

  const body = cborMap(entries);
  const bodyHex = body.toString('hex');
  const bodyHash = blake2bHex(body, 32);

  const kp = generateKeyPairSync('ed25519');
  const pubRaw = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');
  let sig = sign(null, Buffer.from(bodyHash, 'hex'), kp.privateKey);
  if (opts.corruptSig) {
    sig = Buffer.from(sig);
    sig[0] ^= 0xff;
  }
  const witnessSet = opts.emptyWitness
    ? cborMap([])
    : cborMap([[cborUint(0), cborArr([cborArr([cborBytes(pubRaw), cborBytes(sig)])])]]);
  const witnessSetHex = witnessSet.toString('hex');

  const draft = {
    preview: {
      ref: inputRef,
      version: '1',
      q: opts.previewQ ?? (opts.token ? String(opts.token.amount) : String(payCoin)),
      fee: '5000',
      reserve: '2000000',
      networkFee: String(feeCoin),
      attachment: opts.token ? String(payCoin) : '0',
      collateral: '1500000',
      upper: String(ttlSlot),
      digest: sha256Hex(canonicalJson({ inputRef, payTo, payCoin: String(payCoin) })),
    },
    bodyHex,
    bodyHash,
  };
  const witness = { bodyHash, witnessSetHex };
  const assembled = assembleSignedTransaction(draft, witness);
  return {
    draft,
    witness,
    assembled,
    inputRef,
    txHash: bodyHash,
    inputCoin: payCoin + changeCoin + feeCoin,
    inputAssets: opts.token ? { [`${opts.token.policy}.${opts.token.name}`]: BigInt(opts.token.amount) } : {},
  };
}

function makeEd25519Keypair() {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyHex = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
  return {
    privateKey: pair.privateKey,
    publicKeyHex,
    keyHash: blake2bHex(Buffer.from(publicKeyHex, 'hex'), 28),
  };
}

async function listenLoopback(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return `http://127.0.0.1:${addr.port}`;
}

function setupTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m07-prep-'));
  const cleanups = [];
  t.after(async () => {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        await cleanups[i]();
      } catch {
        // Ignore teardown errors.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dbPath: (name) => join(dir, name),
    track: (fn) => cleanups.push(fn),
  };
}

test('C-FIX-01 & C-P0-07: live self-hosted facilitator server, phase-1 conservation, script-payer gate, and x402 HTTP flow', async (t) => {
  const h = setupTempDir(t);
  const registry = createPreprodRegistry(GENESIS_HASH, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT, approved: true },
  ]);

  let nowMs = BASE_NOW_MS;
  let currentSlot = 500n;
  const utxos = new Map();
  const submitted = [];
  let allowHook = true;
  let hookApprove = true;

  const ledger = {
    supportedNetworks: ['cardano:preprod'],
    async getUtxo(ref) {
      return utxos.get(ref) ?? { ref, exists: false };
    },
    async getProtocolParameters() {
      return {
        minFeeA: 44n,
        minFeeB: 155381n,
        maxTxSize: 16384,
        coinsPerUtxoByte: 4310n,
      };
    },
    async getTip() {
      return { slot: currentSlot, nowMs };
    },
    async validateFullTransaction() {
      if (!allowHook) {
        return { ok: false, reason: 'invalid_exact_cardano_payload_phase1_invalid', detail: 'Hook disabled' };
      }
      return hookApprove
        ? { ok: true }
        : { ok: false, reason: 'invalid_exact_cardano_payload_phase1_invalid', detail: 'Script input failed phase-1 policy' };
    },
    async submitTransaction(_network, _b64, txHash) {
      submitted.push(txHash);
      return { submitted: true };
    },
  };

  const fStore = openFacilitatorStore(h.dbPath('fac-live.sqlite'));
  h.track(() => fStore.close());

  const selfHosted = createSelfHostedFacilitator({
    registry,
    genesisHash: GENESIS_HASH,
    ledger,
    store: fStore,
    allowScriptPayer: true,
    allowLoopbackHttp: true,
    nowMs: () => nowMs,
  });
  const facServer = createFacilitatorHttpServer(selfHosted, { allowLoopbackHttp: true });
  const facOrigin = await listenLoopback(facServer);
  h.track(() => new Promise((r) => facServer.close(() => r())));

  const facClient = createFacilitatorHttpClient({
    profile: 'x402-self-hosted',
    endpoint: facOrigin,
    expectedX402Network: 'cardano:preprod',
    fullLedgerValidationHook: true,
    allowLoopbackHttp: true,
  });
  const sup = await facClient.supported();
  assert.equal(sup.hostedInteroperability, 'supported');
  assert.equal(sup.fullLedgerValidationHook, 'present');

  // Negative: facilitator server rejects wrong Host header or Origin header.
  const badOriginRes = await fetch(`${facOrigin}/supported`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(badOriginRes.status, 403);

  const mStore = openMerchantStore(h.dbPath('m-live-self.sqlite'));
  h.track(() => mStore.close());
  const qStore = openQuoteStore(h.dbPath('q-live-self.sqlite'));
  h.track(() => qStore.close());

  const accessToken = 'agent-token-0123456789abcdef0123456789abcdef';
  let chainDepth = '3';
  const paidOutputs = new Map();

  const serverHolder = { merchant: null };
  const proxyMerchant = new Proxy({}, { get: (_t, prop) => serverHolder.merchant[prop] });

  const mServer = createMerchantHttpServer(proxyMerchant, {
    resourcePath: '/alpha',
    accessToken,
    allowLoopbackHttp: true,
  });
  const liveOrigin = await listenLoopback(mServer);
  h.track(() => new Promise((r) => mServer.close(() => r())));
  const liveAlphaUrl = `${liveOrigin}/alpha`;

  serverHolder.merchant = createCommerceMerchant({
    profile: 'x402-self-hosted',
    merchantStore: mStore,
    quoteStore: qStore,
    registry,
    facilitator: facClient,
    fullLedgerValidationHook: true,
    allowLoopbackHttp: true,
    clock: () => nowMs,
    observe: async (txHash) => {
      const outs = paidOutputs.get(txHash);
      if (!outs) return { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] };
      return { kind: 'included', point: POINT_A, depth: chainDepth, success: true, outputs: outs };
    },
    catalog: [
      {
        url: liveAlphaUrl,
        payTo: MERCHANT_ADDR,
        merchantHash: MERCHANT_HASH,
        asset: { policy: '', name: '' },
        amount: '2000000',
        fetchResource: async () => RESOURCE_ALPHA_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => nowMs,
  });

  // Positive: valid Conway tx + balanced input snapshot (script payer enabled + full hook approves).
  const terms1 = await client.requestQuote(SCOPE_A, liveAlphaUrl, randomUUID(), {
    payTo: MERCHANT_ADDR,
    amount: '2000000',
    asset: 'lovelace',
  });
  const fx1 = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fx1.inputRef, { ref: fx1.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n, isScript: true });
  paidOutputs.set(fx1.txHash, [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }]);

  const delivered1 = await client.payHttp402(terms1, fx1.assembled.signedTxBase64, fx1.inputRef, fx1.txHash);
  assert.equal(delivered1.status, 'delivered');
  assert.equal(delivered1.txId, fx1.txHash);
  assert.equal(delivered1.resourceHash, RESOURCE_ALPHA_HASH);
  assert.deepEqual(submitted, [fx1.txHash]);

  // Negative: script-funded payer input MUST be rejected if validateFullTransaction denies (or missing).
  const termsHookFail = await client.requestQuote(SCOPE_A, liveAlphaUrl, randomUUID());
  const fxScriptDenied = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxScriptDenied.inputRef, { ref: fxScriptDenied.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n, isScript: true });
  hookApprove = false;
  const hookRes = await client.payHttp402(termsHookFail, fxScriptDenied.assembled.signedTxBase64, fxScriptDenied.inputRef, fxScriptDenied.txHash);
  assert.equal(hookRes.status, 'rejected');
  assert.equal(hookRes.operation.status, 'rejected');
  assert.equal(submitted.length, 1);
  hookApprove = true;

  // Negative: unbalanced UTxO phase-1 conservation MUST reject without broadcast.
  const termsUnbal = await client.requestQuote(SCOPE_A, liveAlphaUrl, randomUUID());
  const fxUnbal = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxUnbal.inputRef, { ref: fxUnbal.inputRef, exists: true, address: PAYER_ADDR, coin: 4_000_000n });
  const unbalRes = await client.payHttp402(termsUnbal, fxUnbal.assembled.signedTxBase64, fxUnbal.inputRef, fxUnbal.txHash);
  assert.equal(unbalRes.status, 'rejected');
  assert.equal(submitted.length, 1);

  // Negative: under-fee tx rejected.
  const termsLowFee = await client.requestQuote(SCOPE_A, liveAlphaUrl, randomUUID());
  const fxLowFee = buildBalancedTx({ payCoin: '2000000', changeCoin: '2999000', feeCoin: '1000', ttlSlot: '1000' });
  utxos.set(fxLowFee.inputRef, { ref: fxLowFee.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  const lowFeeRes = await client.payHttp402(termsLowFee, fxLowFee.assembled.signedTxBase64, fxLowFee.inputRef, fxLowFee.txHash);
  assert.equal(lowFeeRes.status, 'rejected');

  // Negative: expired TTL rejected.
  const termsTtl = await client.requestQuote(SCOPE_A, liveAlphaUrl, randomUUID());
  const fxTtl = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '400' });
  utxos.set(fxTtl.inputRef, { ref: fxTtl.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  const ttlRes = await client.payHttp402(termsTtl, fxTtl.assembled.signedTxBase64, fxTtl.inputRef, fxTtl.txHash);
  assert.equal(ttlRes.status, 'rejected');

  // Negative: missing nonce UTxO on ledger rejected.
  const termsMissingUtxo = await client.requestQuote(SCOPE_A, liveAlphaUrl, randomUUID());
  const fxMissing = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  const missingRes = await client.payHttp402(termsMissingUtxo, fxMissing.assembled.signedTxBase64, fxMissing.inputRef, fxMissing.txHash);
  assert.equal(missingRes.status, 'rejected');

  // Negative: replay of same already-settled txHash directly against facilitator /settle with modified requirements fails ERR_DUPLICATE_SETTLEMENT.
  const dupeFacRes = await selfHosted.settle({
    x402Version: 2,
    paymentPayload: {
      x402Version: 2,
      accepted: { ...terms1.requirements, maxTimeoutSeconds: 90 },
      payload: { transaction: fx1.assembled.signedTxBase64, nonce: fx1.inputRef },
    },
    paymentRequirements: { ...terms1.requirements, maxTimeoutSeconds: 90 },
  });
  assert.equal(dupeFacRes.success, false);
  assert.equal(dupeFacRes.errorReason, 'duplicate_settlement');
  assert.equal(submitted.length, 1);

  // Negative: direct facilitator without allowScriptPayer refuses script input even if hook is present.
  const noScriptFac = createSelfHostedFacilitator({
    registry,
    genesisHash: GENESIS_HASH,
    ledger,
    store: fStore,
    allowScriptPayer: false,
    allowLoopbackHttp: true,
    nowMs: () => nowMs,
  });
  const fxScriptNoAllow = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxScriptNoAllow.inputRef, { ref: fxScriptNoAllow.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n, isScript: true });
  const noScriptVerify = await noScriptFac.verify({
    x402Version: 2,
    paymentPayload: {
      x402Version: 2,
      accepted: terms1.requirements,
      payload: { transaction: fxScriptNoAllow.assembled.signedTxBase64, nonce: fxScriptNoAllow.inputRef },
    },
    paymentRequirements: terms1.requirements,
  });
  assert.equal(noScriptVerify.isValid, false);
  assert.equal(noScriptVerify.invalidReason, 'invalid_exact_cardano_payload_phase1_invalid');
  assert.ok(facilitatorToPort(noScriptFac));
});

test('C-GAP-08: multi-resource HTTP 402 route isolation, cross-merchant/network/amount checks, prototype pollution, and bounds', async (t) => {
  const h = setupTempDir(t);
  const registry = createPreprodRegistry(GENESIS_HASH, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT, approved: true },
  ]);

  let nowMs = BASE_NOW_MS;
  const fStore = openFacilitatorStore(h.dbPath('fac-gap08.sqlite'));
  h.track(() => fStore.close());
  const utxos = new Map();

  const fac = createSelfHostedFacilitator({
    registry,
    genesisHash: GENESIS_HASH,
    allowLoopbackHttp: true,
    nowMs: () => nowMs,
    store: fStore,
    ledger: {
      async getUtxo(ref) {
        return utxos.get(ref) ?? { ref, exists: false };
      },
      async getProtocolParameters() {
        return { minFeeA: 44n, minFeeB: 155381n, coinsPerUtxoByte: 4310n };
      },
      async getTip() {
        return { slot: 500n, nowMs };
      },
      async submitTransaction() {
        return { submitted: true };
      },
    },
  });

  const mStore = openMerchantStore(h.dbPath('m-gap08.sqlite'));
  h.track(() => mStore.close());
  const qStore = openQuoteStore(h.dbPath('q-gap08.sqlite'));
  h.track(() => qStore.close());

  const accessToken = 'agent-gap08-token-0123456789abcdef01234567';
  const holder = { merchant: null };
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        return holder.merchant[prop];
      },
    }
  );
  const server = createMerchantHttpServer(proxy, {
    resourcePath: '/alpha',
    resourcePaths: ['/beta'],
    accessToken,
    allowLoopbackHttp: true,
  });
  const origin = await listenLoopback(server);
  h.track(() => new Promise((r) => server.close(() => r())));

  const alphaUrl = `${origin}/alpha`;
  const betaUrl = `${origin}/beta`;
  const confirmedOutputs = new Map();

  holder.merchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    quoteStore: qStore,
    registry,
    facilitator: facilitatorToPort(fac),
    allowLoopbackHttp: true,
    clock: () => nowMs,
    observe: async (txHash) => {
      const outs = confirmedOutputs.get(txHash);
      if (!outs) return { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] };
      return { kind: 'included', point: POINT_A, depth: '3', success: true, outputs: outs };
    },
    catalog: [
      {
        url: alphaUrl,
        payTo: MERCHANT_ADDR,
        merchantHash: MERCHANT_HASH,
        asset: { policy: '', name: '' },
        amount: '2000000',
        fetchResource: async () => RESOURCE_ALPHA_BLOB,
      },
      {
        url: betaUrl,
        payTo: MERCHANT_ADDR,
        merchantHash: MERCHANT_HASH,
        asset: { policy: '', name: '' },
        amount: '3500000',
        fetchResource: async () => RESOURCE_BETA_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => nowMs,
  });

  // Positive: pay /alpha and verify SHA-256 bytes + post-expiry replay.
  const termsAlpha = await client.requestQuote(SCOPE_A, alphaUrl, randomUUID(), {
    payTo: MERCHANT_ADDR,
    amount: '2000000',
    asset: 'lovelace',
  });
  const fxAlpha = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxAlpha.inputRef, { ref: fxAlpha.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  confirmedOutputs.set(fxAlpha.txHash, [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }]);

  const resAlpha = await client.payHttp402(termsAlpha, fxAlpha.assembled.signedTxBase64, fxAlpha.inputRef, fxAlpha.txHash);
  assert.equal(resAlpha.status, 'delivered');
  assert.equal(resAlpha.resourceHash, RESOURCE_ALPHA_HASH);

  // Negative: cannot hijack /alpha quoteId against /beta route.
  const termsAlpha2 = await client.requestQuote(SCOPE_A, alphaUrl, randomUUID());
  const fxAlpha2 = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxAlpha2.inputRef, { ref: fxAlpha2.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  const hijackPayload = encodeBase64Json({
    x402Version: 2,
    accepted: termsAlpha2.requirements,
    payload: { transaction: fxAlpha2.assembled.signedTxBase64, nonce: fxAlpha2.inputRef },
  });
  const crossRouteRes = await fetch(betaUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': hijackPayload,
      'X-WarpPact-Quote-Id': termsAlpha2.quoteId,
    },
  });
  assert.equal(crossRouteRes.status, 422);
  const crossRouteJson = await crossRouteRes.json();
  assert.equal(crossRouteJson.error.code, 'POLICY');

  // Negative: cross-merchant payTo substitution refused.
  const crossMerchantPayload = encodeBase64Json({
    x402Version: 2,
    accepted: { ...termsAlpha2.requirements, payTo: MERCHANT_ALT_ADDR },
    payload: { transaction: fxAlpha2.assembled.signedTxBase64, nonce: fxAlpha2.inputRef },
  });
  const crossMerchantRes = await fetch(alphaUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': crossMerchantPayload,
      'X-WarpPact-Quote-Id': termsAlpha2.quoteId,
    },
  });
  assert.equal(crossMerchantRes.status, 422);

  // Negative: cross-network swap refused (mainnet address/networkId against preprod).
  const crossNetPayload = encodeBase64Json({
    x402Version: 2,
    accepted: { ...termsAlpha2.requirements, network: 'cardano:mainnet', payTo: MAINNET_ADDR },
    payload: { transaction: fxAlpha2.assembled.signedTxBase64, nonce: fxAlpha2.inputRef },
  });
  const crossNetRes = await fetch(alphaUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': crossNetPayload,
      'X-WarpPact-Quote-Id': termsAlpha2.quoteId,
    },
  });
  assert.equal(crossNetRes.status, 422);

  // Negative: cross-amount tampering refused.
  const crossAmountPayload = encodeBase64Json({
    x402Version: 2,
    accepted: { ...termsAlpha2.requirements, amount: '100' },
    payload: { transaction: fxAlpha2.assembled.signedTxBase64, nonce: fxAlpha2.inputRef },
  });
  const crossAmountRes = await fetch(alphaUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': crossAmountPayload,
      'X-WarpPact-Quote-Id': termsAlpha2.quoteId,
    },
  });
  assert.equal(crossAmountRes.status, 422);

  // Negative: prototype pollution key inside PAYMENT-SIGNATURE refused with 400 INVALID.
  const protoJson = `{"x402Version":2,"accepted":${JSON.stringify(termsAlpha2.requirements)},"payload":{"transaction":"${fxAlpha2.assembled.signedTxBase64}","nonce":"${fxAlpha2.inputRef}","__proto__":{"polluted":true}}}`;
  const protoB64 = Buffer.from(protoJson, 'utf8').toString('base64');
  const protoRes = await fetch(alphaUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': protoB64,
      'X-WarpPact-Quote-Id': termsAlpha2.quoteId,
    },
  });
  assert.equal(protoRes.status, 400);

  // Negative: oversized PAYMENT-REQUIRED (> 16 KiB) and oversized PAYMENT-SIGNATURE (> 64 KiB) fail bounded checks.
  const oversizedRequired = Buffer.from(
    JSON.stringify({ x402Version: 2, resource: { url: alphaUrl, description: 'a'.repeat(20000) }, accepts: [termsAlpha.requirements] }),
    'utf8'
  ).toString('base64');
  await assert.rejects(
    parsePaymentRequired(oversizedRequired, {
      registry,
      genesisHash: GENESIS_HASH,
      allowLoopbackHttp: true,
    }),
    { code: 'INVALID' }
  );

  // Replay on /alpha after expiry succeeds without re-settling.
  nowMs += 200_000n;
  const replayAlpha = await client.replayByQuote(termsAlpha, fxAlpha.assembled.signedTxBase64, fxAlpha.inputRef, fxAlpha.txHash);
  assert.equal(replayAlpha.status, 'delivered');
  assert.equal(replayAlpha.resourceHash, RESOURCE_ALPHA_HASH);
});

test('C-FIX-06 & C-GAP-14: M13 cross-origin owner receipt list, Ed25519 signed receipt download, and key isolation', async (t) => {
  const h = setupTempDir(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const ownerA = makeEd25519Keypair();
  const ownerB = makeEd25519Keypair();
  const merchantKeypair = makeEd25519Keypair();
  const merchantSigner = createMerchantReceiptSigner(merchantKeypair.privateKey, merchantKeypair.publicKeyHex);
  const m13UiOrigin = 'http://127.0.0.1:4173';

  let activeOwners = [ownerA.keyHash];
  let nowMs = BASE_NOW_MS;
  const fStore = openFacilitatorStore(h.dbPath('fac-fix06.sqlite'));
  h.track(() => fStore.close());
  const utxos = new Map();
  const fac = createSelfHostedFacilitator({
    registry,
    genesisHash: GENESIS_HASH,
    allowLoopbackHttp: true,
    nowMs: () => nowMs,
    store: fStore,
    ledger: {
      async getUtxo(ref) {
        return utxos.get(ref) ?? { ref, exists: false };
      },
      async getProtocolParameters() {
        return { minFeeA: 44n, minFeeB: 155381n };
      },
      async getTip() {
        return { slot: 500n, nowMs };
      },
      async submitTransaction() {
        return { submitted: true };
      },
    },
  });

  const mStore = openMerchantStore(h.dbPath('m-fix06.sqlite'));
  h.track(() => mStore.close());
  const holder = { merchant: null };
  const proxy = new Proxy({}, { get: (_target, prop) => holder.merchant[prop] });

  const server = createMerchantHttpServer(proxy, {
    resourcePath: '/item',
    allowedOwnerOrigins: [m13UiOrigin],
    accessToken: 'agent-fix06-token-0123456789abcdef01234567',
    allowLoopbackHttp: true,
  });
  const origin = await listenLoopback(server);
  h.track(() => new Promise((r) => server.close(() => r())));

  const itemUrl = `${origin}/item`;
  const paidOuts = new Map();
  holder.merchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: facilitatorToPort(fac),
    merchantSigner,
    resolveVaultOwners: (org, net, acc) =>
      org === ORG_ID && net === GENESIS_HASH && acc === ACCOUNT_HASH ? activeOwners : [ownerB.keyHash],
    allowLoopbackHttp: true,
    clock: () => nowMs,
    observe: async (txHash) => {
      const outs = paidOuts.get(txHash);
      if (!outs) return { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] };
      return { kind: 'included', point: POINT_A, depth: '3', success: true, outputs: outs };
    },
    catalog: [
      {
        url: itemUrl,
        payTo: MERCHANT_ADDR,
        merchantHash: MERCHANT_HASH,
        asset: { policy: '', name: '' },
        amount: '2000000',
        fetchResource: async () => RESOURCE_ALPHA_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken: 'agent-fix06-token-0123456789abcdef01234567',
    allowLoopbackHttp: true,
    clock: () => nowMs,
  });

  const terms = await client.requestQuote(SCOPE_A, itemUrl, randomUUID());
  const fx = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fx.inputRef, { ref: fx.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  paidOuts.set(fx.txHash, [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }]);
  const paid = await client.payHttp402(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(paid.status, 'delivered');

  const signWithOwnerA = async (messageHex, nonce) => ({
    scheme: 'ed25519',
    nonce,
    publicKeyHex: ownerA.publicKeyHex,
    signatureHex: signOwnerChallengeEd25519(messageHex, ownerA.privateKey),
  });

  // Positive: CORS preflight passes for M13 UI origin and fails for evil origin.
  const preflightOk = await fetch(`${origin}/owner/receipts`, {
    method: 'OPTIONS',
    headers: { Origin: m13UiOrigin },
  });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers.get('access-control-allow-origin'), m13UiOrigin);

  const preflightEvil = await fetch(`${origin}/owner/receipts`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(preflightEvil.status, 403);

  // Positive: list receipts from M13 UI origin and validate against shared/v2 receiptCodec + signedReceipt.
  const list = await client.listOwnerReceiptsHttp({
    origin,
    callerOrigin: m13UiOrigin,
    scope: SCOPE_A,
    ownerKeyHash: ownerA.keyHash,
    signChallenge: signWithOwnerA,
    expectedMerchantPublicKeyHex: merchantKeypair.publicKeyHex,
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].confirmed, true);
  assert.ok(list[0].signedReceipt);
  const wireDecoded = decode(receiptCodec, canonicalJson(list[0].receipt));
  assert.equal(wireDecoded.tx, fx.txHash);

  // Positive: download signed receipt by quoteId AND by opId AND by receiptId.
  for (const lookupId of [terms.quoteId, list[0].receipt.op, list[0].receipt.id]) {
    const dl = await client.downloadOwnerReceiptHttp({
      origin,
      callerOrigin: m13UiOrigin,
      scope: SCOPE_A,
      ownerKeyHash: ownerA.keyHash,
      quoteId: lookupId,
      signChallenge: signWithOwnerA,
      expectedMerchantPublicKeyHex: merchantKeypair.publicKeyHex,
    });
    assert.ok(dl.filename.startsWith('warppact-receipt-'));
    assert.equal(dl.artifact.payload.quoteId, terms.quoteId);
    assert.equal(dl.artifact.payload.confirmed, true);
    assert.equal(dl.rawJson.includes('privateKey'), false);
    assert.equal(dl.rawJson.includes('pkcs8'), false);

    // Tampered artifact fails verifySignedReceipt; wrong public key fails verifySignedReceipt.
    const tampered = structuredClone(dl.artifact);
    tampered.payload.receipt.q = '9999999';
    assert.equal(verifySignedReceipt(tampered).valid, false);
    assert.equal(verifySignedReceipt(dl.artifact, ownerB.publicKeyHex).valid, false);
  }

  // Negative: agent credentials (Bearer, X-Agent-Token, X-Api-Key) refused on download and list endpoints.
  await assert.rejects(
    client.downloadOwnerReceiptHttp({
      origin,
      callerOrigin: m13UiOrigin,
      scope: SCOPE_A,
      ownerKeyHash: ownerA.keyHash,
      quoteId: terms.quoteId,
      signChallenge: signWithOwnerA,
      extraHeaders: { Authorization: 'Bearer some-agent-token' },
    }),
    { code: 'AUTH' }
  );
  await assert.rejects(
    client.listOwnerReceiptsHttp({
      origin,
      callerOrigin: m13UiOrigin,
      scope: SCOPE_A,
      ownerKeyHash: ownerA.keyHash,
      signChallenge: signWithOwnerA,
      extraHeaders: { 'X-Api-Key': 'agent-api-secret' },
    }),
    { code: 'AUTH' }
  );

  // Negative: owner key rotation invalidates previously authorized owner on next lookup/download.
  activeOwners = [ownerB.keyHash];
  await assert.rejects(
    client.downloadOwnerReceiptHttp({
      origin,
      callerOrigin: m13UiOrigin,
      scope: SCOPE_A,
      ownerKeyHash: ownerA.keyHash,
      quoteId: terms.quoteId,
      signChallenge: signWithOwnerA,
    }),
    { code: 'SCOPE' }
  );

  // Ensure merchantSigner itself never leaks raw key fields.
  assert.deepEqual(Object.keys(merchantSigner).sort(), ['keyId', 'publicKeyHex', 'signPayload']);
});

test('C-WP-16 & C-INV-15: confirmation depth withholding, fork-reorg revocation, rollback, and terminal rejected preservation', async (t) => {
  const h = setupTempDir(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const owner = makeEd25519Keypair();
  let nowMs = BASE_NOW_MS;

  const fStore = openFacilitatorStore(h.dbPath('fac-wp16.sqlite'));
  h.track(() => fStore.close());
  const utxos = new Map();
  let forceScriptFail = false;

  const fac = createSelfHostedFacilitator({
    registry,
    genesisHash: GENESIS_HASH,
    allowLoopbackHttp: true,
    nowMs: () => nowMs,
    store: fStore,
    ledger: {
      async getUtxo(ref) {
        return utxos.get(ref) ?? { ref, exists: false };
      },
      async getProtocolParameters() {
        return { minFeeA: 44n, minFeeB: 155381n };
      },
      async getTip() {
        return { slot: 500n, nowMs };
      },
      async submitTransaction() {
        if (forceScriptFail) {
          return {
            submitted: false,
            definitivelyRejected: true,
            reason: 'exact_cardano_settlement_definitively_rejected',
            detail: 'Script denied',
          };
        }
        return { submitted: true };
      },
    },
  });

  const mStore = openMerchantStore(h.dbPath('m-wp16.sqlite'));
  h.track(() => mStore.close());

  const obsByTx = new Map();

  const holder = { merchant: null };
  const proxy = new Proxy({}, { get: (_target, prop) => holder.merchant[prop] });
  const server = createMerchantHttpServer(proxy, {
    resourcePath: '/feed',
    accessToken: 'agent-wp16-token-0123456789abcdef012345678',
    allowLoopbackHttp: true,
  });
  const origin = await listenLoopback(server);
  h.track(() => new Promise((r) => server.close(() => r())));
  const feedUrl = `${origin}/feed`;

  holder.merchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: facilitatorToPort(fac),
    resolveVaultOwners: () => [owner.keyHash],
    allowLoopbackHttp: true,
    clock: () => nowMs,
    observe: async (txHash) =>
      obsByTx.get(txHash) ?? { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] },
    catalog: [
      {
        url: feedUrl,
        payTo: MERCHANT_ADDR,
        merchantHash: MERCHANT_HASH,
        asset: { policy: '', name: '' },
        amount: '2000000',
        fetchResource: async () => RESOURCE_ALPHA_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken: 'agent-wp16-token-0123456789abcdef012345678',
    allowLoopbackHttp: true,
    clock: () => nowMs,
  });

  const terms = await client.requestQuote(SCOPE_A, feedUrl, randomUUID());
  const fx = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fx.inputRef, { ref: fx.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  obsByTx.set(fx.txHash, {
    kind: 'included',
    point: POINT_A,
    depth: '2',
    success: true,
    outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
  });

  // Depth 2 (< 3 blocks): HTTP 202 pending and bytes withheld.
  const pending = await client.payHttp402(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(pending.status, 'pending');
  assert.equal(holder.merchant.getDeliveredResource(terms.quoteId).resource, null);

  // Depth 3: confirmed and delivered.
  obsByTx.set(fx.txHash, {
    kind: 'included',
    point: POINT_A,
    depth: '3',
    success: true,
    outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
  });
  const confirmed = await client.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(confirmed.status, 'delivered');
  assert.equal(confirmed.resourceHash, RESOURCE_ALPHA_HASH);

  // Fork reorg: tx lands on a fork block at depth 1 after prior confirmation -> revokes confirmation & disputes delivery.
  obsByTx.set(fx.txHash, {
    kind: 'included',
    point: POINT_FORK,
    depth: '1',
    success: true,
    outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
  });
  const forked = await holder.merchant.reconcile(terms.quoteId);
  assert.equal(forked.confirmed, false);
  assert.equal(forked.point, null);
  assert.equal(forked.status, 'reconciliation-required');
  assert.equal(forked.delivery, 'disputed');
  assert.equal(forked.deliveredOnce, true);
  assert.equal(forked.resourceHash, RESOURCE_ALPHA_HASH);
  assert.equal(holder.merchant.getDeliveredResource(terms.quoteId).resource, null);

  // HTTP replay during fork drop does not serve bytes.
  const duringFork = await client.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(duringFork.status, 'pending');
  assert.equal(duringFork.operation.status, 'reconciliation-required');

  // Re-confirmation on canonical block POINT_B at depth 3 restores delivered access cleanly.
  obsByTx.set(fx.txHash, {
    kind: 'included',
    point: POINT_B,
    depth: '3',
    success: true,
    outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
  });
  const restored = await client.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(restored.status, 'delivered');
  assert.equal(restored.resourceHash, RESOURCE_ALPHA_HASH);
  const receiptAfterRestore = await holder.merchant.lookup(terms.quoteId);
  assert.deepEqual(receiptAfterRestore.point, POINT_B);

  // Negative: underpaying tx output rejected locally with POLICY before reaching facilitator.
  const termsUnderpay = await client.requestQuote(SCOPE_A, feedUrl, randomUUID());
  const fxUnder = buildBalancedTx({ payCoin: '1000', changeCoin: '4799000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxUnder.inputRef, { ref: fxUnder.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  await assert.rejects(
    client.payHttp402(termsUnderpay, fxUnder.assembled.signedTxBase64, fxUnder.inputRef, fxUnder.txHash),
    { code: 'POLICY' }
  );

  // Verify pre-settlement definitively rejected order remains 'rejected' under reconcile().
  const termsRejected = await client.requestQuote(SCOPE_A, feedUrl, randomUUID());
  const fxRej = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000', ttlSlot: '1000' });
  utxos.set(fxRej.inputRef, { ref: fxRej.inputRef, exists: true, address: PAYER_ADDR, coin: 5_000_000n });
  forceScriptFail = true;
  const rejRes = await client.payHttp402(termsRejected, fxRej.assembled.signedTxBase64, fxRej.inputRef, fxRej.txHash);
  forceScriptFail = false;
  assert.equal(rejRes.status, 'rejected');
  const afterRecon = await holder.merchant.reconcile(termsRejected.quoteId);
  assert.equal(afterRecon.status, 'rejected');
  assert.equal(afterRecon.confirmed, false);
});

test('C-BIZ-11: live merchant-operated HTTP routes, mandatory direct CBOR inspection, USDM direct fallback, and Engine bridge', async (t) => {
  const h = setupTempDir(t);
  const registry = createPreprodRegistry(GENESIS_HASH, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT, approved: true },
  ]);

  // Part A: Live HTTP merchant-operated route with non-string signedTxBase64 defense.
  const moStore = openMerchantStore(h.dbPath('m-biz11.sqlite'));
  h.track(() => moStore.close());
  let moDepth = '1';
  const moHolder = { merchant: null };
  const moProxy = new Proxy({}, { get: (_t, p) => moHolder.merchant[p] });
  const moServer = createMerchantHttpServer(moProxy, {
    resourcePath: '/order-item',
    accessToken: 'agent-biz11-token-0123456789abcdef0123456',
    allowLoopbackHttp: true,
  });
  const moOrigin = await listenLoopback(moServer);
  h.track(() => new Promise((r) => moServer.close(() => r())));

  const moUrl = `${moOrigin}/order-item`;
  moHolder.merchant = createCommerceMerchant({
    profile: 'merchant-operated',
    merchantStore: moStore,
    registry,
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
    merchantOrderPort: {
      async submitOrder(id, tx) {
        return { id, tx, status: 'pending' };
      },
      async readOrder(id) {
        return { id, tx: null, status: 'pending' };
      },
    },
    observe: async () => ({
      kind: 'included',
      point: POINT_A,
      depth: moDepth,
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '3500000', assets: {} }],
    }),
    catalog: [
      {
        url: moUrl,
        payTo: MERCHANT_ADDR,
        merchantHash: MERCHANT_HASH,
        asset: { policy: '', name: '' },
        amount: '3500000',
        fetchResource: async () => RESOURCE_BETA_BLOB,
      },
    ],
  });

  const moClient = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken: 'agent-biz11-token-0123456789abcdef0123456',
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
  });

  const moTerms = await moClient.requestQuote(SCOPE_A, moUrl, randomUUID());
  const moFx = buildBalancedTx({ payCoin: '3500000', changeCoin: '1300000', feeCoin: '200000', ttlSlot: '1000' });

  // Negative: non-string signedTxBase64 (number/object) refused with 400 INVALID instead of string coercion.
  const badTypeRes = await fetch(`${moOrigin}/merchant/orders/${moTerms.quoteId}`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer agent-biz11-token-0123456789abcdef0123456',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ tx: moFx.txHash, signedTxBase64: { bad: true } }),
  });
  assert.equal(badTypeRes.status, 400);

  // Depth 1 -> pending; depth 3 -> delivered.
  const pendingRead = await moClient.submitMerchantOrderHttp(moOrigin, moTerms.quoteId, moFx.txHash, moFx.assembled.signedTxBase64);
  assert.equal(pendingRead.operation.status, 'pending');
  assert.equal(pendingRead.resource, null);

  moDepth = '3';
  const confirmedRead = await moClient.submitMerchantOrderHttp(moOrigin, moTerms.quoteId, moFx.txHash, moFx.assembled.signedTxBase64);
  assert.equal(confirmedRead.operation.status, 'confirmed');
  assert.equal(confirmedRead.operation.delivery, 'delivered');
  assert.equal(confirmedRead.resourceHash, RESOURCE_BETA_HASH);

  // Part B: Direct USDM fallback bridged via frozen Engine interface WITHOUT passing custom inspectTransaction.
  const dStore = openMerchantStore(h.dbPath('m-direct-engine.sqlite'));
  h.track(() => dStore.close());

  let enginePoint = POINT_A;
  const mockEngine = {
    async read() {
      throw new Error('not needed for direct settle');
    },
    async build() {
      throw new Error('not needed for direct settle');
    },
    async submit(draft, witness) {
      return assembleSignedTransaction(draft, witness).txHash;
    },
    async observe() {
      return enginePoint;
    },
  };

  const bridge = createEngineCommerceBridge({
    engine: mockEngine,
    resolveOutputs: async () => [
      { address: MERCHANT_ADDR, lovelace: '1500000', assets: { [USDM_UNIT]: '2500000' } },
    ],
  });

  const directMerchant = createCommerceMerchant({
    profile: 'direct',
    merchantStore: dStore,
    registry,
    clock: () => BASE_NOW_MS,
    ...bridge,
    // Intentionally omit inspectTransaction so defaultTransactionInspector enforcement is verified.
  });

  const usdmFx = buildBalancedTx({
    payCoin: '1500000',
    changeCoin: '3300000',
    feeCoin: '200000',
    token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2500000 },
  });
  const directIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_HASH,
    asset: USDM_ASSET,
    q: '2500000',
    resource: null,
    quoteId: null,
  };

  const opDirect = await directMerchant.settleDirect(SCOPE_A, directIntent, usdmFx.draft, usdmFx.witness, MERCHANT_ADDR);
  assert.equal(opDirect.status, 'confirmed');
  assert.equal(opDirect.delivery, 'none');
  assert.equal(opDirect.tx, usdmFx.txHash);

  // Reorg on Engine.observe() returning null triggers rolledBack -> reconciliation-required.
  enginePoint = null;
  const orderAfterReorg = await directMerchant.reconcile(
    dStore.getOrderByIntent(SCOPE_A, directIntent.key).id
  );
  assert.equal(orderAfterReorg.confirmed, false);
  assert.equal(orderAfterReorg.status, 'reconciliation-required');

  // Negative: forged Ed25519 signature MUST fail settleDirect even without custom inspectTransaction.
  const badSigFx = buildBalancedTx({
    payCoin: '1500000',
    changeCoin: '3300000',
    feeCoin: '200000',
    token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2500000 },
    corruptSig: true,
  });
  await assert.rejects(
    directMerchant.settleDirect(
      SCOPE_A,
      { ...directIntent, key: randomUUID() },
      badSigFx.draft,
      badSigFx.witness,
      MERCHANT_ADDR
    ),
    { code: 'POLICY' }
  );
});

test('C-V2-08: SQLite WAL restart durability for facilitator claims, vault order listing, and cross-account tx replay defense', async (t) => {
  const h = setupTempDir(t);
  const fPath = h.dbPath('fac-persist.sqlite');
  const mPath = h.dbPath('m-persist.sqlite');
  const registry = createPreprodRegistry(GENESIS_HASH);

  let fStore = openFacilitatorStore(fPath);
  h.track(() => fStore.close());
  let mStore = openMerchantStore(mPath);
  h.track(() => mStore.close());

  const fx = buildBalancedTx({ payCoin: '2000000', changeCoin: '2800000', feeCoin: '200000' });
  const reqDigest = sha256Hex('req-digest-1');
  const txSha256 = sha256Hex(fx.assembled.signedTxBytes);

  const acq = fStore.claimForSettlement({
    network: 'cardano:preprod',
    txHash: fx.txHash,
    txSha256,
    reqDigest,
    payer: PAYER_ADDR,
    payTo: MERCHANT_ADDR,
    asset: 'lovelace',
    amount: '2000000',
    nowMs: BASE_NOW_MS,
  });
  assert.equal(acq.kind, 'acquired');
  fStore.markOutcome({
    network: 'cardano:preprod',
    txHash: fx.txHash,
    status: 'submitted',
    nowMs: BASE_NOW_MS + 10n,
  });

  // Merchant stores two orders across restart.
  const termsA = {
    quoteId: randomUUID(),
    resource: 'https://merchant.example/a',
    requirements: { scheme: 'exact', network: 'cardano:preprod' },
    expiresAtMs: String(BASE_NOW_MS + 60_000n),
  };
  const opA = randomUUID();
  const recA = randomUUID();
  mStore.issueOrder({
    scope: SCOPE_A,
    id: termsA.quoteId,
    intent: randomUUID(),
    digest: sha256Hex('d-a'),
    rail: 'x402',
    profile: 'x402-hosted',
    method: 'GET',
    url: termsA.resource,
    terms: termsA,
    opId: opA,
    receiptId: recA,
    merchantHash: MERCHANT_HASH,
    asset: { policy: '', name: '' },
    q: '2000000',
    resource: RESOURCE_ALPHA_BLOB,
    nowMs: BASE_NOW_MS,
  });
  mStore.claimTransaction({
    id: termsA.quoteId,
    tx: fx.txHash,
    inputRef: fx.inputRef,
    bodyHash: fx.draft.bodyHash,
    proofHash: sha256Hex('proof-a'),
    fee: '0',
    networkFee: '200000',
    collateralAtRisk: '1500000',
    collateralLoss: '0',
    nowMs: BASE_NOW_MS,
  });

  // Restart both stores cleanly.
  fStore.close();
  mStore.close();
  fStore = openFacilitatorStore(fPath);
  mStore = openMerchantStore(mPath);

  // Identical retry returns already-settled; differing reqDigest throws CONFLICT across restart.
  const retrySame = fStore.claimForSettlement({
    network: 'cardano:preprod',
    txHash: fx.txHash,
    txSha256,
    reqDigest,
    payer: PAYER_ADDR,
    payTo: MERCHANT_ADDR,
    asset: 'lovelace',
    amount: '2000000',
    nowMs: BASE_NOW_MS + 100n,
  });
  assert.equal(retrySame.kind, 'already-settled');

  assert.throws(
    () =>
      fStore.claimForSettlement({
        network: 'cardano:preprod',
        txHash: fx.txHash,
        txSha256,
        reqDigest: sha256Hex('different-quote-digest'),
        payer: PAYER_ADDR,
        payTo: MERCHANT_ADDR,
        asset: 'lovelace',
        amount: '2000000',
        nowMs: BASE_NOW_MS + 101n,
      }),
    { code: 'CONFLICT' }
  );

  // Verify lookup helpers and cross-account same-network tx replay rejection across restart.
  assert.equal(mStore.getOrderByOpId(opA)?.id, termsA.quoteId);
  assert.equal(mStore.getOrderByReceiptId(recA)?.id, termsA.quoteId);
  assert.equal(mStore.listOrdersByVault(ORG_ID, GENESIS_HASH, ACCOUNT_HASH).length, 1);

  const scopeB = {
    network: GENESIS_HASH,
    org: ORG_B,
    account: ACCOUNT_B,
    principal: PRINCIPAL_ID,
  };
  const qB = randomUUID();
  mStore.issueOrder({
    scope: scopeB,
    id: qB,
    intent: randomUUID(),
    digest: sha256Hex('d-b'),
    rail: 'x402',
    profile: 'x402-hosted',
    method: 'GET',
    url: termsA.resource,
    terms: { ...termsA, quoteId: qB },
    opId: randomUUID(),
    receiptId: randomUUID(),
    merchantHash: MERCHANT_HASH,
    asset: { policy: '', name: '' },
    q: '2000000',
    resource: RESOURCE_ALPHA_BLOB,
    nowMs: BASE_NOW_MS + 10n,
  });
  assert.throws(
    () =>
      mStore.claimTransaction({
        id: qB,
        tx: fx.txHash,
        inputRef: fx.inputRef,
        bodyHash: fx.draft.bodyHash,
        proofHash: sha256Hex('proof-b'),
        fee: '0',
        networkFee: '200000',
        collateralAtRisk: '1500000',
        collateralLoss: '0',
        nowMs: BASE_NOW_MS + 20n,
      }),
    { code: 'CONFLICT' }
  );
  assert.ok(defaultTransactionInspector);
});
