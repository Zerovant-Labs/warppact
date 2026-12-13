import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import * as shared from '../../../../../shared/v2/index.ts';
import * as commerceV2 from '../index.ts';

const {
  ADA_ASSET,
  CommerceError,
  OWNER_CHALLENGE_TTL_MS,
  assembleSignedTransaction,
  blake2bHex,
  canonicalJson,
  createCommerceHttpClient,
  createCommerceMerchant,
  createFacilitatorHttpClient,
  createMerchantHttpServer,
  createPreprodRegistry,
  decodeCardanoAddress,
  defaultTransactionInspector,
  deriveCardanoKeyHash,
  encodeBase64Json,
  inspectFacilitatorSupport,
  openMerchantStore,
  openQuoteStore,
  parsePaymentRequired,
  parsePaymentSignature,
  requiredCanonicalBlocks,
  sha256Hex,
  signOwnerChallengeEd25519,
} = commerceV2;

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const GENESIS_HASH = '11'.repeat(32);
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_KEY = 'aa'.repeat(28);
const SCOPE = {
  network: GENESIS_HASH,
  org: ORG_ID,
  account: ACCOUNT_KEY,
  principal: PRINCIPAL_ID,
};
const BASE_NOW_MS = 1797163000000n;
const POINT_A = { slot: '100', block: '33'.repeat(32) };
const POINT_B = { slot: '104', block: '44'.repeat(32) };
const RESOURCE_JSON = JSON.stringify({ service: 'cardano-params', epoch: 512, feeCoeff: 44 });
const RESOURCE_BLOB = {
  mediaType: 'application/json',
  bodyBase64: Buffer.from(RESOURCE_JSON, 'utf8').toString('base64'),
};
const RESOURCE_HASH = createHash('sha256').update(Buffer.from(RESOURCE_JSON, 'utf8')).digest('hex');

const USDM_POLICY = 'cc'.repeat(28);
const USDM_NAME = Buffer.from('USDM', 'utf8').toString('hex');
const USDM_ASSET = { policy: USDM_POLICY, name: USDM_NAME };
const USDM_UNIT = `${USDM_POLICY}.${USDM_NAME}`;

function createHarness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-v2-m07a-'));
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) {
      await Promise.resolve(close()).catch(() => {});
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    track(close) {
      closers.push(close);
    },
    dbPath(name) {
      return join(dir, name);
    },
  };
}

function bech32Polymod(values) {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= gen[i];
    }
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp) {
  const hi = [];
  const lo = [];
  for (let i = 0; i < hrp.length; i++) {
    const c = hrp.charCodeAt(i);
    hi.push(c >>> 5);
    lo.push(c & 31);
  }
  return [...hi, 0, ...lo];
}

function encodeCardanoEnterpriseAddress(hrp, headerByte, keyHashHex) {
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const raw = Buffer.concat([Buffer.from([headerByte]), Buffer.from(keyHashHex, 'hex')]);
  const words = [];
  let acc = 0;
  let bits = 0;
  for (const b of raw) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >>> bits) & 31);
    }
  }
  if (bits > 0) {
    words.push((acc << (5 - bits)) & 31);
  }
  const mod = bech32Polymod([...bech32HrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const check = [];
  for (let i = 0; i < 6; i++) {
    check.push((mod >>> (5 * (5 - i))) & 31);
  }
  return `${hrp}1${[...words, ...check].map((w) => alphabet[w]).join('')}`;
}

const MERCHANT_KEYHASH = '22'.repeat(28);
const MERCHANT_ADDR = encodeCardanoEnterpriseAddress('addr_test', 0x60, MERCHANT_KEYHASH);
const MAINNET_ADDR = encodeCardanoEnterpriseAddress('addr', 0x61, MERCHANT_KEYHASH);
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

function buildSignedCardanoFixture(opts = {}) {
  const inputTxHex = opts.inputTxHex ?? 'aa'.repeat(32);
  const inputIndex = opts.inputIndex ?? 0;
  const inputRef = `${inputTxHex}#${inputIndex}`;
  const payTo = opts.payTo ?? MERCHANT_ADDR;
  const addrBytes = decodeCardanoAddress(payTo, payTo.startsWith('addr1') ? 'addr1' : 'addr_test1').bytes;
  const lovelace = BigInt(opts.lovelace ?? '2000000');
  const ttlSlot = BigInt(opts.ttlSlot ?? '5000');
  const networkId = opts.networkId ?? 0;
  const kp = generateKeyPairSync('ed25519');
  const pubRaw = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');

  let valueItem = cborUint(lovelace);
  if (opts.token) {
    const policyBuf = Buffer.from(opts.token.policy, 'hex');
    const nameBuf = Buffer.from(opts.token.name, 'hex');
    const multiAsset = cborMap([[cborBytes(policyBuf), cborMap([[cborBytes(nameBuf), cborUint(opts.token.amount)]])]]);
    valueItem = cborArr([cborUint(lovelace), multiAsset]);
  }

  const body = cborMap([
    [cborUint(0), cborArr([cborArr([cborBytes(Buffer.from(inputTxHex, 'hex')), cborUint(inputIndex)])])],
    [cborUint(1), cborArr([cborArr([cborBytes(addrBytes), valueItem])])],
    [cborUint(2), cborUint(200000n)],
    [cborUint(3), cborUint(ttlSlot)],
    [cborUint(15), cborUint(networkId)],
  ]);

  const bodyHex = body.toString('hex');
  const bodyHash = blake2bHex(body, 32);
  const sig = sign(null, Buffer.from(bodyHash, 'hex'), kp.privateKey);
  const witnessSet = cborMap([[cborUint(0), cborArr([cborArr([cborBytes(pubRaw), cborBytes(sig)])])]]);
  const witnessSetHex = witnessSet.toString('hex');

  const draft = {
    preview: {
      ref: inputRef,
      version: '1',
      q: opts.previewQ ?? (opts.token ? String(opts.token.amount) : String(lovelace)),
      fee: opts.fee ?? '5000',
      reserve: '2000000',
      networkFee: opts.networkFee ?? '200000',
      attachment: '0',
      collateral: opts.collateral ?? '1500000',
      upper: String(ttlSlot),
      digest: sha256Hex(canonicalJson({ inputRef, payTo, lovelace: String(lovelace) })),
    },
    bodyHex,
    bodyHash,
  };
  const witness = { bodyHash, witnessSetHex };
  const assembled = assembleSignedTransaction(draft, witness);
  return { draft, witness, assembled, inputRef, txHash: bodyHash };
}

function makeOwnerKey() {
  const pair = generateKeyPairSync('ed25519');
  const pubHex = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
  return {
    privateKey: pair.privateKey,
    publicKeyHex: pubHex,
    keyHash: deriveCardanoKeyHash(pubHex),
  };
}

async function listenLoopback(server, harness) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  harness.track(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return { origin: `http://127.0.0.1:${addr.port}`, port: addr.port };
}

async function startMockFacilitator(harness, behavior = {}) {
  const { createServer } = await import('node:http');
  let verifyCalls = 0;
  let settleCalls = 0;
  let supportedCalls = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const urlPath = (req.url ?? '/').split('?')[0];

    if (urlPath === '/supported' && req.method === 'GET') {
      supportedCalls++;
      const payload = behavior.supportedBody ?? {
        kinds: [
          {
            x402Version: 2,
            scheme: 'exact',
            network: 'cardano:preprod',
            extra: {
              assetTransferMethods: ['default', 'masumi', 'script'],
              areFeesSponsored: false,
              l1Confirmations: { minimum: 0, maximum: 20 },
            },
          },
        ],
        extensions: [],
        signers: { 'cardano:*': [] },
      };
      const out = typeof payload === 'string' ? payload : JSON.stringify(payload);
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(out);
      return;
    }

    if (urlPath === '/verify' && req.method === 'POST') {
      verifyCalls++;
      const parsed = JSON.parse(bodyText);
      if (behavior.onVerify) {
        const custom = await behavior.onVerify(parsed, res);
        if (custom === 'HANDLED') return;
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify(custom));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ isValid: true }));
      return;
    }

    if (urlPath === '/settle' && req.method === 'POST') {
      settleCalls++;
      const parsed = JSON.parse(bodyText);
      if (behavior.onSettle) {
        const custom = await behavior.onSettle(parsed, res);
        if (custom === 'HANDLED') return;
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify(custom));
        return;
      }
      const inspect = await defaultTransactionInspector(parsed.paymentPayload.payload.transaction);
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(
        JSON.stringify({
          success: true,
          transaction: inspect.txHash,
          network: 'cardano:preprod',
        })
      );
      return;
    }

    res.writeHead(404, { Connection: 'close' });
    res.end();
  });

  const { origin } = await listenLoopback(server, harness);
  return {
    origin,
    counts: () => ({ supportedCalls, verifyCalls, settleCalls }),
  };
}

test('M07A-smoke: barrel export and strict TypeScript check pass offline', () => {
  assert.equal(typeof createCommerceMerchant, 'function');
  assert.equal(typeof createMerchantHttpServer, 'function');
  assert.equal(typeof openMerchantStore, 'function');
  const tscPath = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const tsFiles = [
    'index.ts',
    'codec.ts',
    'errors.ts',
    'http.ts',
    'mapping.ts',
    'merchant.ts',
    'owner-auth.ts',
    'store.ts',
  ].map((f) => join(REPO_ROOT, 'off-chain', 'commerce', 'src', 'v2', f));
  execFileSync(
    process.execPath,
    [tscPath, '--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--allowImportingTsExtensions', ...tsFiles],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 }
  );
});

test('C-FIX-01: hosted vs self-hosted facilitator interoperability, script payer honesty, and failure classification', async (t) => {
  const h = createHarness(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const fx = buildSignedCardanoFixture({ lovelace: '2000000' });

  // Positive: /supported distinguishes hosted support without falsely claiming script-payer phase-1 support.
  const hostedSupport = inspectFacilitatorSupport(
    JSON.stringify({
      kinds: [
        {
          x402Version: 2,
          scheme: 'exact',
          network: 'cardano:preprod',
          extra: {
            assetTransferMethods: ['default', 'masumi', 'script'],
            areFeesSponsored: false,
            l1Confirmations: { minimum: 0, maximum: 20 },
          },
        },
      ],
      extensions: [],
      signers: {},
    }),
    'cardano:preprod'
  );
  assert.equal(hostedSupport.hostedInteroperability, 'supported');
  assert.equal(hostedSupport.scriptPayer, 'unknown');
  assert.equal(hostedSupport.fullLedgerValidationHook, 'unknown');
  assert.deepEqual(hostedSupport.l1ConfirmationsRange, { minimum: 0, maximum: 20 });

  // Negative: sponsored fees or missing default method reports unsupported; oversized body fails INVALID.
  const unsupported = inspectFacilitatorSupport(
    JSON.stringify({
      kinds: [
        {
          x402Version: 2,
          scheme: 'exact',
          network: 'cardano:preprod',
          extra: {
            assetTransferMethods: ['masumi'],
            areFeesSponsored: true,
            l1Confirmations: { minimum: 1, maximum: 10 },
          },
        },
      ],
    }),
    'cardano:preprod'
  );
  assert.equal(unsupported.hostedInteroperability, 'unsupported');
  assert.equal(unsupported.scriptPayer, 'unsupported');
  assert.throws(() => inspectFacilitatorSupport('x'.repeat(70000), 'cardano:preprod'), { code: 'INVALID' });

  // Negative: self-hosted profile refuses to start without fullLedgerValidationHook=true.
  assert.throws(
    () =>
      createFacilitatorHttpClient({
        profile: 'x402-self-hosted',
        endpoint: 'https://facilitator.example.org',
        expectedX402Network: 'cardano:preprod',
        fullLedgerValidationHook: false,
      }),
    { code: 'POLICY' }
  );

  // Positive: self-hosted facilitator over loopback HTTP verifies, settles once, confirms at 3 blocks, and delivers.
  const fac = await startMockFacilitator(h);
  const facClient = createFacilitatorHttpClient({
    profile: 'x402-self-hosted',
    endpoint: fac.origin,
    expectedX402Network: 'cardano:preprod',
    fullLedgerValidationHook: true,
    allowLoopbackHttp: true,
  });
  const sup = await facClient.supported();
  assert.equal(sup.fullLedgerValidationHook, 'present');
  assert.equal(sup.hostedInteroperability, 'supported');

  const merchantStore = openMerchantStore(h.dbPath('m-fix01.sqlite'));
  h.track(() => merchantStore.close());
  const quoteStore = openQuoteStore(h.dbPath('q-fix01.sqlite'));
  h.track(() => quoteStore.close());

  let depth = '2';
  const merchant = createCommerceMerchant({
    profile: 'x402-self-hosted',
    merchantStore,
    quoteStore,
    registry,
    facilitator: facClient,
    fullLedgerValidationHook: true,
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
    observe: async () => ({
      kind: 'included',
      point: POINT_A,
      depth,
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
    }),
    catalog: [
      {
        url: 'http://127.0.0.1:8080/data',
        payTo: MERCHANT_ADDR,
        asset: ADA_ASSET,
        amount: '2000000',
        l1Confirmations: 1,
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const terms = await merchant.quote(SCOPE, 'http://127.0.0.1:8080/data', randomUUID());
  // Shallow depth (2 < 3) remains pending, never delivered.
  const opPending = await merchant.settle(terms.quoteId, fx.draft, fx.witness);
  assert.equal(opPending.status, 'pending');
  assert.equal(opPending.delivery, 'waiting');
  assert.equal(merchant.getDeliveredResource(terms.quoteId).resource, null);

  // 3 canonical blocks confirms and delivers without calling facilitator again.
  depth = '3';
  const confirmed = await merchant.reconcile(terms.quoteId);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.delivery, 'delivered');
  assert.deepEqual(merchant.getDeliveredResource(terms.quoteId).resource, RESOURCE_BLOB);
  assert.deepEqual(fac.counts(), { supportedCalls: 1, verifyCalls: 1, settleCalls: 1 });
  assert.equal(quoteStore.getReceiptByQuote(SCOPE, terms.quoteId)?.delivery, 'delivered');

  // Negative: deterministic facilitator verify refusal rejects without calling settle.
  const badFac = await startMockFacilitator(h, {
    onVerify: async () => ({ isValid: false, invalidReason: 'invalid_exact_cardano_payload_signature' }),
  });
  const badMerchantStore = openMerchantStore(h.dbPath('m-fix01-bad.sqlite'));
  h.track(() => badMerchantStore.close());
  const badMerchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: badMerchantStore,
    registry,
    facilitator: createFacilitatorHttpClient({
      profile: 'x402-hosted',
      endpoint: badFac.origin,
      expectedX402Network: 'cardano:preprod',
      allowLoopbackHttp: true,
    }),
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
    observe: async () => ({ kind: 'unseen', point: null, depth: '0', success: null, outputs: [] }),
    catalog: [
      {
        url: 'http://127.0.0.1:8080/data',
        payTo: MERCHANT_ADDR,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });
  const fx2 = buildSignedCardanoFixture({ inputTxHex: 'bb'.repeat(32) });
  const terms2 = await badMerchant.quote(SCOPE, 'http://127.0.0.1:8080/data', randomUUID());
  const refusedOp = await badMerchant.settle(terms2.quoteId, fx2.draft, fx2.witness);
  assert.equal(refusedOp.status, 'rejected');
  assert.equal(refusedOp.delivery, 'none');
  assert.equal(badFac.counts().settleCalls, 0);
});

test('C-GAP-08: HTTP 402 quote challenge, PAYMENT-SIGNATURE retry, SHA-256 delivery, replay and negative bounds', async (t) => {
  const h = createHarness(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const fac = await startMockFacilitator(h);
  const mStore = openMerchantStore(h.dbPath('m-gap08-srv.sqlite'));
  h.track(() => mStore.close());

  let now = BASE_NOW_MS;
  const observedDepth = '3';
  const accessToken = 'agent-commerce-token-0123456789abcdef';
  const resourcePath = '/paid/report';
  const serverUrls = { url: '' };
  let serverOrigin = '';
  const serverMerchant = {
    get profile() {
      return innerMerchant.profile;
    },
    quote: (...a) => innerMerchant.quote(...a),
    settle: (...a) => innerMerchant.settle(...a),
    lookup: (...a) => innerMerchant.lookup(...a),
    payFromPaymentSignature: (...a) => innerMerchant.payFromPaymentSignature(...a),
    submitMerchantOrder: (...a) => innerMerchant.submitMerchantOrder(...a),
    settleDirect: (...a) => innerMerchant.settleDirect(...a),
    reconcile: (...a) => innerMerchant.reconcile(...a),
    getOrderStatus: (...a) => innerMerchant.getOrderStatus(...a),
    getDeliveredResource: (...a) => innerMerchant.getDeliveredResource(...a),
    issueOwnerReceiptChallenge: (...a) => innerMerchant.issueOwnerReceiptChallenge(...a),
    lookupOwnerReceipt: (...a) => innerMerchant.lookupOwnerReceipt(...a),
  };

  const server = createMerchantHttpServer(serverMerchant, {
    resourcePath,
    accessToken,
    allowLoopbackHttp: true,
  });
  const bound = await listenLoopback(server, h);
  serverOrigin = bound.origin;
  serverUrls.url = `${serverOrigin}${resourcePath}`;

  const innerMerchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: createFacilitatorHttpClient({
      profile: 'x402-hosted',
      endpoint: fac.origin,
      expectedX402Network: 'cardano:preprod',
      allowLoopbackHttp: true,
    }),
    allowLoopbackHttp: true,
    clock: () => now,
    observe: async () => ({
      kind: 'included',
      point: POINT_A,
      depth: observedDepth,
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
    }),
    catalog: [
      {
        url: serverUrls.url,
        payTo: MERCHANT_ADDR,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => now,
  });

  // Step 1: GET -> 402 quote challenge.
  const intentKey = randomUUID();
  const terms = await client.requestQuote(SCOPE, serverUrls.url, intentKey, {
    payTo: MERCHANT_ADDR,
    amount: '2000000',
    asset: 'lovelace',
  });
  assert.equal(terms.resource, serverUrls.url);

  // Step 2: Retry GET with PAYMENT-SIGNATURE using real signed CBOR tx -> HTTP 200 + SHA-256 verified bytes.
  const fx = buildSignedCardanoFixture({ lovelace: '2000000' });
  const paid = await client.payHttp402(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(paid.status, 'delivered');
  assert.equal(paid.txId, fx.txHash);
  assert.equal(paid.resourceHash, RESOURCE_HASH);
  assert.deepEqual(paid.resource, RESOURCE_BLOB);
  assert.deepEqual(fac.counts(), { supportedCalls: 0, verifyCalls: 1, settleCalls: 1 });

  // Step 3: Replay by quote AFTER expiry still returns exact bytes without re-settling.
  now += 200_000n;
  const replayed = await client.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(replayed.status, 'delivered');
  assert.equal(replayed.resourceHash, RESOURCE_HASH);
  assert.deepEqual(fac.counts(), { supportedCalls: 0, verifyCalls: 1, settleCalls: 1 });

  // Negative: second quote using same tx fails 409 CONFLICT.
  const termsB = await client.requestQuote(SCOPE, serverUrls.url, randomUUID());
  const conflictRes = await fetch(serverUrls.url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': encodeBase64Json({
        x402Version: 2,
        accepted: termsB.requirements,
        payload: { transaction: fx.assembled.signedTxBase64, nonce: fx.inputRef },
      }),
      'X-WarpPact-Quote-Id': termsB.quoteId,
    },
  });
  assert.equal(conflictRes.status, 409);

  // Negative: expired first-time quote refused without settlement.
  const termsC = await client.requestQuote(SCOPE, serverUrls.url, randomUUID());
  now += 120_000n;
  const fxExpired = buildSignedCardanoFixture({ inputTxHex: 'cc'.repeat(32) });
  await assert.rejects(
    client.payHttp402(termsC, fxExpired.assembled.signedTxBase64, fxExpired.inputRef, fxExpired.txHash),
    { code: 'POLICY' }
  );
  assert.equal(fac.counts().settleCalls, 1);

  // Negative: missing bearer token or browser Origin header refused on agent routes.
  const unauthRes = await fetch(serverUrls.url, {
    headers: { 'Idempotency-Key': randomUUID(), 'X-WarpPact-Scope': JSON.stringify(SCOPE) },
  });
  assert.equal(unauthRes.status, 401);
  const browserOriginRes = await fetch(serverUrls.url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Origin: serverOrigin,
      'Idempotency-Key': randomUUID(),
      'X-WarpPact-Scope': JSON.stringify(SCOPE),
    },
  });
  assert.equal(browserOriginRes.status, 403);

  // Negative: parsePaymentRequired refuses oversized/tampered headers and duplicate keys.
  await assert.rejects(parsePaymentRequired('A'.repeat(16388), { registry, genesisHash: GENESIS_HASH }), {
    code: 'INVALID',
  });
  const badChallenge = encodeBase64Json({
    x402Version: 2,
    resource: { url: serverUrls.url, mimeType: 'application/json' },
    accepts: [{ ...terms.requirements, amount: '9999999' }],
    extensions: {},
  });
  await assert.rejects(
    parsePaymentRequired(badChallenge, {
      registry,
      genesisHash: GENESIS_HASH,
      expectedAmount: '2000000',
    }),
    { code: 'POLICY' }
  );

  // Negative: independent client observer catches premature HTTP 200 if server lies about depth.
  const shallowClient = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => now,
    observe: async () => ({
      kind: 'included',
      point: POINT_A,
      depth: '1',
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
    }),
  });
  await assert.rejects(
    shallowClient.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash),
    { code: 'POLICY' }
  );
});

test('C-FIX-06 & C-GAP-14: owner receipt challenge/auth isolated from agent credentials and strict expiry/scope/replay', async (t) => {
  const h = createHarness(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const fac = await startMockFacilitator(h);
  const merchantStore = openMerchantStore(h.dbPath('m-owner.sqlite'));
  h.track(() => merchantStore.close());
  const quoteStore = openQuoteStore(h.dbPath('q-owner.sqlite'));
  h.track(() => quoteStore.close());

  const owner = makeOwnerKey();
  const intruder = makeOwnerKey();
  let registeredOwners = [owner.keyHash];
  let now = BASE_NOW_MS;
  let depth = '1';
  const accessToken = 'agent-secret-token-for-commerce-only-0001';
  const resourcePath = '/paid/owner-check';

  let serverOrigin = '';
  const serverMerchant = {
    get profile() {
      return merchant.profile;
    },
    quote: (...a) => merchant.quote(...a),
    settle: (...a) => merchant.settle(...a),
    lookup: (...a) => merchant.lookup(...a),
    payFromPaymentSignature: (...a) => merchant.payFromPaymentSignature(...a),
    submitMerchantOrder: (...a) => merchant.submitMerchantOrder(...a),
    settleDirect: (...a) => merchant.settleDirect(...a),
    reconcile: (...a) => merchant.reconcile(...a),
    getOrderStatus: (...a) => merchant.getOrderStatus(...a),
    getDeliveredResource: (...a) => merchant.getDeliveredResource(...a),
    issueOwnerReceiptChallenge: (...a) => merchant.issueOwnerReceiptChallenge(...a),
    lookupOwnerReceipt: (...a) => merchant.lookupOwnerReceipt(...a),
  };

  const server = createMerchantHttpServer(serverMerchant, {
    resourcePath,
    accessToken,
    allowLoopbackHttp: true,
  });
  const bound = await listenLoopback(server, h);
  serverOrigin = bound.origin;
  const resourceUrl = `${serverOrigin}${resourcePath}`;

  const merchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore,
    quoteStore,
    registry,
    facilitator: createFacilitatorHttpClient({
      profile: 'x402-hosted',
      endpoint: fac.origin,
      expectedX402Network: 'cardano:preprod',
      allowLoopbackHttp: true,
    }),
    resolveVaultOwners: () => registeredOwners,
    verifyCose: async (_msg, coseKeyHex, coseSign1Hex, expectedHash) =>
      coseKeyHex === 'aabb' && coseSign1Hex === 'ccdd' && expectedHash === owner.keyHash,
    allowLoopbackHttp: true,
    clock: () => now,
    observe: async () => ({
      kind: 'included',
      point: POINT_A,
      depth,
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
    }),
    catalog: [
      {
        url: resourceUrl,
        payTo: MERCHANT_ADDR,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => now,
  });

  const terms = await client.requestQuote(SCOPE, resourceUrl, randomUUID());
  const fx = buildSignedCardanoFixture({ lovelace: '2000000' });
  const pendingRes = await client.payHttp402(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(pendingRes.status, 'pending');

  // Pending receipt lookup via HTTP owner challenge succeeds with confirmed=false, delivery='waiting', point=null.
  const pendingOwnerView = await client.fetchOwnerReceiptHttp({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
    quoteId: terms.quoteId,
    signChallenge: async (messageHex, nonce) => ({
      scheme: 'ed25519',
      nonce,
      publicKeyHex: owner.publicKeyHex,
      signatureHex: signOwnerChallengeEd25519(messageHex, owner.privateKey),
    }),
  });
  assert.equal(pendingOwnerView.confirmed, false);
  assert.equal(pendingOwnerView.delivery, 'waiting');
  assert.equal(pendingOwnerView.receipt.point, null);
  assert.equal(pendingOwnerView.resource, null);

  // Advance chain confirmation to 3 blocks -> owner receipt lookup returns confirmed=true + delivered bytes.
  depth = '3';
  const confirmedOwnerView = await client.fetchOwnerReceiptHttp({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
    quoteId: terms.quoteId,
    signChallenge: async (messageHex, nonce) => ({
      scheme: 'ed25519',
      nonce,
      publicKeyHex: owner.publicKeyHex,
      signatureHex: signOwnerChallengeEd25519(messageHex, owner.privateKey),
    }),
  });
  assert.equal(confirmedOwnerView.confirmed, true);
  assert.equal(confirmedOwnerView.delivery, 'delivered');
  assert.deepEqual(confirmedOwnerView.receipt.point, POINT_A);
  assert.equal(confirmedOwnerView.resourceHash, RESOURCE_HASH);
  assert.deepEqual(confirmedOwnerView.resource, RESOURCE_BLOB);

  // CIP-30 COSE scheme supported cleanly.
  const coseView = await client.fetchOwnerReceiptHttp({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
    quoteId: terms.quoteId,
    signChallenge: async (_msgHex, nonce) => ({
      scheme: 'cip30-cose',
      nonce,
      coseKeyHex: 'aabb',
      coseSign1Hex: 'ccdd',
    }),
  });
  assert.equal(coseView.confirmed, true);

  // Negative: agent credentials (Bearer or X-Agent-Token) MUST be rejected on owner routes.
  await assert.rejects(
    client.fetchOwnerReceiptHttp({
      origin: serverOrigin,
      scope: SCOPE,
      ownerKeyHash: owner.keyHash,
      quoteId: terms.quoteId,
      extraHeaders: { Authorization: `Bearer ${accessToken}` },
      signChallenge: async (messageHex, nonce) => ({
        scheme: 'ed25519',
        nonce,
        publicKeyHex: owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(messageHex, owner.privateKey),
      }),
    }),
    { code: 'AUTH' }
  );
  await assert.rejects(
    client.fetchOwnerReceiptHttp({
      origin: serverOrigin,
      scope: SCOPE,
      ownerKeyHash: owner.keyHash,
      quoteId: terms.quoteId,
      extraHeaders: { 'X-Agent-Token': accessToken },
      signChallenge: async (messageHex, nonce) => ({
        scheme: 'ed25519',
        nonce,
        publicKeyHex: owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(messageHex, owner.privateKey),
      }),
    }),
    { code: 'AUTH' }
  );

  // Negative: non-owner refused at challenge issuance.
  await assert.rejects(
    client.fetchOwnerReceiptHttp({
      origin: serverOrigin,
      scope: SCOPE,
      ownerKeyHash: intruder.keyHash,
      quoteId: terms.quoteId,
      signChallenge: async (messageHex, nonce) => ({
        scheme: 'ed25519',
        nonce,
        publicKeyHex: intruder.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(messageHex, intruder.privateKey),
      }),
    }),
    { code: 'SCOPE' }
  );

  // Negative: single-use challenge nonce replay refused, wrong signature refused, 5-min expiry enforced.
  const ch1 = merchant.issueOwnerReceiptChallenge({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
  });
  assert.equal(BigInt(ch1.expiresAtMs) - BASE_NOW_MS, OWNER_CHALLENGE_TTL_MS);
  await assert.rejects(
    merchant.lookupOwnerReceipt({
      origin: serverOrigin,
      network: GENESIS_HASH,
      quoteId: terms.quoteId,
      proof: {
        scheme: 'ed25519',
        nonce: ch1.nonce,
        publicKeyHex: intruder.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(ch1.messageHex, intruder.privateKey),
      },
    }),
    { code: 'AUTH' }
  );
  // Consumed nonce cannot be replayed even with valid owner key!
  await assert.rejects(
    merchant.lookupOwnerReceipt({
      origin: serverOrigin,
      network: GENESIS_HASH,
      quoteId: terms.quoteId,
      proof: {
        scheme: 'ed25519',
        nonce: ch1.nonce,
        publicKeyHex: owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(ch1.messageHex, owner.privateKey),
      },
    }),
    { code: 'AUTH' }
  );

  // Expired challenge (exact boundary nowMs === expiresAtMs) fails AUTH.
  const ch2 = merchant.issueOwnerReceiptChallenge({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
  });
  now = BigInt(ch2.expiresAtMs);
  await assert.rejects(
    merchant.lookupOwnerReceipt({
      origin: serverOrigin,
      network: GENESIS_HASH,
      quoteId: terms.quoteId,
      proof: {
        scheme: 'ed25519',
        nonce: ch2.nonce,
        publicKeyHex: owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(ch2.messageHex, owner.privateKey),
      },
    }),
    { code: 'AUTH' }
  );

  // Negative: wrong origin on HTTP owner endpoint fails 403 SCOPE.
  const badOriginRes = await fetch(`${serverOrigin}/owner/receipts/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ scope: SCOPE, ownerKeyHash: owner.keyHash }),
  });
  assert.equal(badOriginRes.status, 403);

  // Negative: rotated-out owner rejected even with valid unconsumed challenge.
  now = BASE_NOW_MS;
  const ch3 = merchant.issueOwnerReceiptChallenge({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
  });
  registeredOwners = [intruder.keyHash];
  await assert.rejects(
    merchant.lookupOwnerReceipt({
      origin: serverOrigin,
      network: GENESIS_HASH,
      quoteId: terms.quoteId,
      proof: {
        scheme: 'ed25519',
        nonce: ch3.nonce,
        publicKeyHex: owner.publicKeyHex,
        signatureHex: signOwnerChallengeEd25519(ch3.messageHex, owner.privateKey),
      },
    }),
    { code: 'SCOPE' }
  );
});

test('C-V2-08: durable stores survive reopen, reject concurrent open, enforce SQLite triggers and codec vector mappings', async (t) => {
  const h = createHarness(t);
  const mPath = h.dbPath('durable-m.sqlite');
  const qPath = h.dbPath('durable-q.sqlite');

  // CodecVectorRegistry positive and negative checks.
  const registry = createPreprodRegistry(GENESIS_HASH, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT, approved: true },
    { asset: { policy: 'dd'.repeat(28), name: '55534458' }, x402Asset: `${'dd'.repeat(28)}.55534458`, approved: false },
  ]);
  assert.equal(registry.encodeAsset(USDM_ASSET), USDM_UNIT);
  assert.deepEqual(registry.decodeAsset(USDM_UNIT), USDM_ASSET);
  assert.throws(() => registry.resolveNetwork('99'.repeat(32)), { code: 'POLICY' });
  assert.throws(() => registry.decodeAsset(`${'dd'.repeat(28)}.55534458`), { code: 'POLICY' });
  assert.throws(() => decodeCardanoAddress(MAINNET_ADDR, 'addr_test1'), { code: 'INVALID' });
  assert.throws(() => decodeCardanoAddress(MERCHANT_ADDR.slice(0, -1) + 'q', 'addr_test1'), { code: 'INVALID' });

  let mStore = openMerchantStore(mPath);
  let qStore = openQuoteStore(qPath);
  const openRefs = { m: mStore, q: qStore };
  h.track(() => openRefs.m?.close());
  h.track(() => openRefs.q?.close());

  // Negative: concurrent exclusive handle open must fail closed.
  assert.throws(() => openMerchantStore(mPath), { code: 'UNKNOWN' });
  assert.throws(() => openQuoteStore(qPath), { code: 'UNKNOWN' });

  const fx = buildSignedCardanoFixture({ lovelace: '5000000', token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2500000 } });
  const terms = {
    quoteId: randomUUID(),
    resource: 'https://merchant.example/usdm',
    requirements: {
      scheme: 'exact',
      network: 'cardano:preprod',
      asset: USDM_UNIT,
      amount: '2500000',
      payTo: MERCHANT_ADDR,
      maxTimeoutSeconds: 120,
      extra: { assetTransferMethod: 'default', confirmationPolicy: { l1Confirmations: 1 } },
    },
    expiresAtMs: String(BASE_NOW_MS + 120_000n),
  };
  const intentKey = randomUUID();
  const digest = sha256Hex(canonicalJson(terms));
  const opId = randomUUID();
  const receiptId = randomUUID();

  qStore.issue({
    scope: SCOPE,
    intentKey,
    rail: 'x402',
    method: 'GET',
    url: terms.resource,
    digest,
    terms,
    op: null,
    createdAtMs: BASE_NOW_MS,
  });
  qStore.attachOperation(SCOPE, terms.quoteId, opId);

  mStore.issueOrder({
    scope: SCOPE,
    id: terms.quoteId,
    intent: intentKey,
    digest,
    rail: 'x402',
    profile: 'x402-hosted',
    method: 'GET',
    url: terms.resource,
    terms,
    opId,
    receiptId,
    merchantHash: MERCHANT_HASH,
    asset: USDM_ASSET,
    q: '2500000',
    resource: RESOURCE_BLOB,
    nowMs: BASE_NOW_MS,
  });
  mStore.claimTransaction({
    id: terms.quoteId,
    tx: fx.txHash,
    inputRef: fx.inputRef,
    bodyHash: fx.draft.bodyHash,
    proofHash: sha256Hex('proof-1'),
    fee: '0',
    networkFee: '200000',
    collateralAtRisk: '1500000',
    collateralLoss: '0',
    nowMs: BASE_NOW_MS,
  });
  mStore.markVerified(terms.quoteId, BASE_NOW_MS + 1n);
  mStore.startSettlement(terms.quoteId, BASE_NOW_MS + 2n);
  mStore.applyReconciliation({
    id: terms.quoteId,
    status: 'confirmed',
    confirmed: true,
    point: POINT_A,
    delivery: 'delivered',
    deliveredNow: true,
    nowMs: BASE_NOW_MS + 3n,
  });

  // Close and reopen cleanly, verifying full state persistence across restart.
  mStore.close();
  openRefs.m = null;
  qStore.close();
  openRefs.q = null;

  mStore = openMerchantStore(mPath);
  openRefs.m = mStore;
  qStore = openQuoteStore(qPath);
  openRefs.q = qStore;

  const reloadedOrder = mStore.getOrder(terms.quoteId);
  assert.ok(reloadedOrder);
  assert.equal(reloadedOrder.confirmed, true);
  assert.equal(reloadedOrder.deliveredOnce, true);
  assert.equal(reloadedOrder.resourceHash, RESOURCE_HASH);
  assert.deepEqual(reloadedOrder.resource, RESOURCE_BLOB);
  assert.equal(qStore.getById(SCOPE, terms.quoteId)?.op, opId);

  // Negative: conflicting intent parameters refused.
  assert.throws(
    () =>
      qStore.issue({
        scope: SCOPE,
        intentKey,
        rail: 'x402',
        method: 'GET',
        url: 'https://merchant.example/other',
        digest,
        terms: { ...terms, quoteId: randomUUID() },
        op: null,
        createdAtMs: BASE_NOW_MS,
      }),
    { code: 'CONFLICT' }
  );

  // Close stores and verify SQLite immutability triggers abort direct SQL tampering.
  mStore.close();
  openRefs.m = null;
  qStore.close();
  openRefs.q = null;

  const rawM = new DatabaseSync(mPath);
  try {
    assert.throws(() => rawM.prepare('UPDATE orders SET q=? WHERE id=?').run('1', terms.quoteId), /Immutable merchant order terms/);
    assert.throws(
      () => rawM.prepare('UPDATE orders SET delivered_once=0 WHERE id=?').run(terms.quoteId),
      /Delivered resource bytes and history are immutable/
    );
    assert.throws(
      () => rawM.prepare('UPDATE orders SET resource_body_base64=? WHERE id=?').run('e30=', terms.quoteId),
      /Delivered resource bytes and history are immutable/
    );
  } finally {
    rawM.close();
  }

  const rawQ = new DatabaseSync(qPath);
  try {
    assert.throws(() => rawQ.prepare('UPDATE quote SET url=? WHERE id=?').run('https://tamper.invalid', terms.quoteId), /Immutable quote terms/);
  } finally {
    rawQ.close();
  }
});

test('C-BIZ-11: merchant-operated (/merchant/orders/{id}) and direct profiles operate separately and reject cross-profile calls', async (t) => {
  const h = createHarness(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const accessToken = 'merchant-operated-bearer-token-0123456789';

  // 1) merchant-operated profile over HTTP (/paid/item + POST/GET /merchant/orders/:id).
  const mOpStore = openMerchantStore(h.dbPath('m-op.sqlite'));
  h.track(() => mOpStore.close());
  const portCalls = [];
  let mOpDepth = '1';
  let serverOrigin = '';
  const serverMerchant = {
    get profile() {
      return merchantOp.profile;
    },
    quote: (...a) => merchantOp.quote(...a),
    settle: (...a) => merchantOp.settle(...a),
    lookup: (...a) => merchantOp.lookup(...a),
    payFromPaymentSignature: (...a) => merchantOp.payFromPaymentSignature(...a),
    submitMerchantOrder: (...a) => merchantOp.submitMerchantOrder(...a),
    settleDirect: (...a) => merchantOp.settleDirect(...a),
    reconcile: (...a) => merchantOp.reconcile(...a),
    getOrderStatus: (...a) => merchantOp.getOrderStatus(...a),
    getDeliveredResource: (...a) => merchantOp.getDeliveredResource(...a),
    issueOwnerReceiptChallenge: (...a) => merchantOp.issueOwnerReceiptChallenge(...a),
    lookupOwnerReceipt: (...a) => merchantOp.lookupOwnerReceipt(...a),
  };
  const server = createMerchantHttpServer(serverMerchant, {
    resourcePath: '/paid/item',
    accessToken,
    allowLoopbackHttp: true,
  });
  const bound = await listenLoopback(server, h);
  serverOrigin = bound.origin;
  const itemUrl = `${serverOrigin}/paid/item`;

  const merchantOp = createCommerceMerchant({
    profile: 'merchant-operated',
    merchantStore: mOpStore,
    registry,
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
    merchantOrderPort: {
      async submitOrder(id, tx) {
        portCalls.push({ id, tx });
        return { id, tx, status: 'submitted' };
      },
      async readOrder(id) {
        return { id, tx: portCalls[0]?.tx ?? null, status: 'submitted' };
      },
    },
    observe: async () => ({
      kind: 'included',
      point: POINT_A,
      depth: mOpDepth,
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '3000000', assets: {} }],
    }),
    catalog: [
      {
        url: itemUrl,
        payTo: MERCHANT_ADDR,
        asset: ADA_ASSET,
        amount: '3000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
  });

  const terms = await client.requestQuote(SCOPE, itemUrl, randomUUID());
  const fxOp = buildSignedCardanoFixture({ lovelace: '3000000' });

  // Submit {tx} -> pending at depth 1 (resource withheld).
  const pendingReadback = await client.submitMerchantOrderHttp(
    serverOrigin,
    terms.quoteId,
    fxOp.txHash,
    fxOp.assembled.signedTxBase64
  );
  assert.equal(pendingReadback.operation.status, 'pending');
  assert.equal(pendingReadback.resource, null);
  assert.equal(pendingReadback.resourceHash, null);

  // Confirm at depth 3 -> GET /merchant/orders/:id returns confirmed + delivered resource.
  mOpDepth = '3';
  const confirmedReadbackRes = await fetch(`${serverOrigin}/merchant/orders/${terms.quoteId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assert.equal(confirmedReadbackRes.status, 200);
  const confirmedReadback = await confirmedReadbackRes.json();
  assert.equal(confirmedReadback.operation.status, 'confirmed');
  assert.equal(confirmedReadback.operation.delivery, 'delivered');
  assert.equal(confirmedReadback.resourceHash, RESOURCE_HASH);
  assert.deepEqual(confirmedReadback.resource, RESOURCE_BLOB);

  // Negative: merchant-operated server refuses x402 PAYMENT-SIGNATURE header.
  const wrongHeaderRes = await fetch(itemUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'PAYMENT-SIGNATURE': encodeBase64Json({ x402Version: 2, accepted: terms.requirements, payload: { transaction: fxOp.assembled.signedTxBase64, nonce: fxOp.inputRef } }),
      'X-WarpPact-Quote-Id': terms.quoteId,
    },
  });
  assert.equal(wrongHeaderRes.status, 422);

  // Negative: merchant-operated refuses settleDirect.
  const directIntent = {
    key: randomUUID(),
    rail: 'direct',
    merchant: MERCHANT_HASH,
    asset: ADA_ASSET,
    q: '3000000',
    resource: null,
    quoteId: null,
  };
  await assert.rejects(
    merchantOp.settleDirect(SCOPE, directIntent, fxOp.draft, fxOp.witness, MERCHANT_ADDR),
    { code: 'POLICY' }
  );

  // 2) direct profile operates without 402 quote/facilitator and rejects quoted endpoints.
  const dStore = openMerchantStore(h.dbPath('m-direct.sqlite'));
  h.track(() => dStore.close());
  const owner = makeOwnerKey();
  const submittedDirect = [];
  const directMerchant = createCommerceMerchant({
    profile: 'direct',
    merchantStore: dStore,
    registry,
    resolveVaultOwners: () => [owner.keyHash],
    clock: () => BASE_NOW_MS,
    directSubmitter: {
      async submitDirect(_d, _w, signedTxBase64) {
        const dec = await defaultTransactionInspector(signedTxBase64);
        submittedDirect.push(dec.txHash);
        return dec.txHash;
      },
    },
    inspectTransaction: defaultTransactionInspector,
    observe: async () => ({
      kind: 'included',
      point: POINT_B,
      depth: '3',
      success: true,
      outputs: [{ address: MERCHANT_ADDR, lovelace: '3000000', assets: {} }],
    }),
  });

  await assert.rejects(directMerchant.quote(SCOPE, 'https://merchant.example/item', randomUUID()), { code: 'POLICY' });
  await assert.rejects(directMerchant.settle(terms.quoteId, fxOp.draft, fxOp.witness), { code: 'POLICY' });
  await assert.rejects(directMerchant.submitMerchantOrder(terms.quoteId, fxOp.txHash), { code: 'POLICY' });

  const directOp = await directMerchant.settleDirect(SCOPE, directIntent, fxOp.draft, fxOp.witness, MERCHANT_ADDR);
  assert.equal(directOp.status, 'confirmed');
  assert.equal(directOp.delivery, 'none');
  assert.equal(directOp.tx, fxOp.txHash);
  assert.deepEqual(submittedDirect, [fxOp.txHash]);

  // Direct receipt lookup via owner auth returns confirmed receipt with resourceHash=null.
  const directOrder = dStore.getOrderByIntent(SCOPE, directIntent.key);
  assert.ok(directOrder);
  const ch = directMerchant.issueOwnerReceiptChallenge({
    origin: 'https://console.example',
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
  });
  const ownerDirectReceipt = await directMerchant.lookupOwnerReceipt({
    origin: 'https://console.example',
    network: GENESIS_HASH,
    quoteId: directOrder.id,
    proof: {
      scheme: 'ed25519',
      nonce: ch.nonce,
      publicKeyHex: owner.publicKeyHex,
      signatureHex: signOwnerChallengeEd25519(ch.messageHex, owner.privateKey),
    },
  });
  assert.equal(ownerDirectReceipt.confirmed, true);
  assert.equal(ownerDirectReceipt.delivery, 'none');
  assert.equal(ownerDirectReceipt.resourceHash, null);
  assert.equal(ownerDirectReceipt.resource, null);
});

test('C-P0-07: native asset commerce, single-flight concurrency, output mismatches and failed script collateral accounting', async (t) => {
  const h = createHarness(t);
  const registry = createPreprodRegistry(GENESIS_HASH, [
    { asset: USDM_ASSET, x402Asset: USDM_UNIT, approved: true },
  ]);
  const fac = await startMockFacilitator(h);
  const facClient = createFacilitatorHttpClient({
    profile: 'x402-hosted',
    endpoint: fac.origin,
    expectedX402Network: 'cardano:preprod',
    allowLoopbackHttp: true,
  });
  const mStore = openMerchantStore(h.dbPath('m-p007.sqlite'));
  h.track(() => mStore.close());

  let obsMode = 'valid-usdm';
  const merchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: facClient,
    allowLoopbackHttp: true,
    clock: () => BASE_NOW_MS,
    observe: async () => {
      if (obsMode === 'valid-usdm') {
        return {
          kind: 'included',
          point: POINT_A,
          depth: '3',
          success: true,
          outputs: [{ address: MERCHANT_ADDR, lovelace: '1500000', assets: { [USDM_UNIT]: '2500000' } }],
        };
      }
      if (obsMode === 'wrong-amount') {
        return {
          kind: 'included',
          point: POINT_A,
          depth: '3',
          success: true,
          outputs: [{ address: MERCHANT_ADDR, lovelace: '1500000', assets: { [USDM_UNIT]: '2499999' } }],
        };
      }
      return {
        kind: 'included',
        point: POINT_A,
        depth: '3',
        success: false,
        outputs: [],
      };
    },
    catalog: [
      {
        url: 'https://merchant.example/usdm-report',
        payTo: MERCHANT_ADDR,
        asset: USDM_ASSET,
        amount: '2500000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  // Positive: native asset (USDM) end-to-end with real Conway CBOR multi-asset tx decoded by @x402/cardano.
  const fxUsdm = buildSignedCardanoFixture({
    lovelace: '1500000',
    token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2500000 },
    previewQ: '2500000',
    collateral: '1750000',
  });
  const t1 = await merchant.quote(SCOPE, 'https://merchant.example/usdm-report', randomUUID());
  const t2 = await merchant.quote(SCOPE, 'https://merchant.example/usdm-report', randomUUID());

  // Single-flight: parallel settle on same quote calls facilitator verify/settle only once!
  const [r1, r2] = await Promise.all([
    merchant.settle(t1.quoteId, fxUsdm.draft, fxUsdm.witness),
    merchant.settle(t1.quoteId, fxUsdm.draft, fxUsdm.witness),
  ]);
  assert.equal(r1.status, 'confirmed');
  assert.equal(r2.status, 'confirmed');
  assert.equal(r1.tx, fxUsdm.txHash);
  assert.deepEqual(fac.counts(), { supportedCalls: 0, verifyCalls: 1, settleCalls: 1 });

  // Negative: second quote cannot steal the same signed tx/proof.
  await assert.rejects(merchant.settle(t2.quoteId, fxUsdm.draft, fxUsdm.witness), { code: 'CONFLICT' });

  // Negative: draft preview amount mismatch refused before claiming.
  const fxBadAmt = buildSignedCardanoFixture({
    inputTxHex: 'dd'.repeat(32),
    lovelace: '1500000',
    token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2499999 },
    previewQ: '2499999',
  });
  await assert.rejects(merchant.settle(t2.quoteId, fxBadAmt.draft, fxBadAmt.witness), { code: 'POLICY' });

  // Negative: on-chain script failure records collateralLoss and status='failed'.
  obsMode = 'failed-script';
  const t3 = await merchant.quote(SCOPE, 'https://merchant.example/usdm-report', randomUUID());
  const fxFail = buildSignedCardanoFixture({
    inputTxHex: 'ee'.repeat(32),
    lovelace: '1500000',
    token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2500000 },
    previewQ: '2500000',
    collateral: '1750000',
  });
  const failOp = await merchant.settle(t3.quoteId, fxFail.draft, fxFail.witness);
  assert.equal(failOp.status, 'failed');
  assert.equal(failOp.delivery, 'none');
  const failedReceipt = await merchant.lookup(t3.quoteId);
  assert.equal(failedReceipt.collateralLoss, '1750000');
  assert.equal(failedReceipt.point, null);

  // Negative: wrong observed output quantity at depth >= 3 fails order instead of confirming.
  obsMode = 'wrong-amount';
  const t4 = await merchant.quote(SCOPE, 'https://merchant.example/usdm-report', randomUUID());
  const fxWrongOut = buildSignedCardanoFixture({
    inputTxHex: 'ff'.repeat(32),
    lovelace: '1500000',
    token: { policy: USDM_POLICY, name: USDM_NAME, amount: 2500000 },
    previewQ: '2500000',
  });
  const wrongOutOp = await merchant.settle(t4.quoteId, fxWrongOut.draft, fxWrongOut.witness);
  assert.equal(wrongOutOp.status, 'failed');
  assert.equal(merchant.getDeliveredResource(t4.quoteId).resource, null);
});

test('C-WP-16 & C-INV-15: rollback removes confirmation only, preserves delivery history and bytes, withholds bytes until re-confirmed', async (t) => {
  const h = createHarness(t);
  const registry = createPreprodRegistry(GENESIS_HASH);
  const fac = await startMockFacilitator(h);
  const mStore = openMerchantStore(h.dbPath('m-rollback.sqlite'));
  h.track(() => mStore.close());
  const owner = makeOwnerKey();
  const accessToken = 'rollback-agent-token-0123456789abcdef';

  let now = BASE_NOW_MS;
  let obsState = {
    kind: 'included',
    point: POINT_A,
    depth: '3',
    success: true,
    outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
  };

  let serverOrigin = '';
  const serverMerchant = {
    get profile() {
      return merchant.profile;
    },
    quote: (...a) => merchant.quote(...a),
    settle: (...a) => merchant.settle(...a),
    lookup: (...a) => merchant.lookup(...a),
    payFromPaymentSignature: (...a) => merchant.payFromPaymentSignature(...a),
    submitMerchantOrder: (...a) => merchant.submitMerchantOrder(...a),
    settleDirect: (...a) => merchant.settleDirect(...a),
    reconcile: (...a) => merchant.reconcile(...a),
    getOrderStatus: (...a) => merchant.getOrderStatus(...a),
    getDeliveredResource: (...a) => merchant.getDeliveredResource(...a),
    issueOwnerReceiptChallenge: (...a) => merchant.issueOwnerReceiptChallenge(...a),
    lookupOwnerReceipt: (...a) => merchant.lookupOwnerReceipt(...a),
  };
  const server = createMerchantHttpServer(serverMerchant, {
    resourcePath: '/paid/rollback',
    accessToken,
    allowLoopbackHttp: true,
  });
  const bound = await listenLoopback(server, h);
  serverOrigin = bound.origin;
  const resourceUrl = `${serverOrigin}/paid/rollback`;

  const merchant = createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: createFacilitatorHttpClient({
      profile: 'x402-hosted',
      endpoint: fac.origin,
      expectedX402Network: 'cardano:preprod',
      allowLoopbackHttp: true,
    }),
    resolveVaultOwners: () => [owner.keyHash],
    allowLoopbackHttp: true,
    clock: () => now,
    observe: async () => structuredClone(obsState),
    catalog: [
      {
        url: resourceUrl,
        payTo: MERCHANT_ADDR,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => RESOURCE_BLOB,
      },
    ],
  });

  const client = createCommerceHttpClient({
    registry,
    genesisHash: GENESIS_HASH,
    accessToken,
    allowLoopbackHttp: true,
    clock: () => now,
  });

  const terms = await client.requestQuote(SCOPE, resourceUrl, randomUUID());
  const fx = buildSignedCardanoFixture({ lovelace: '2000000', fee: '5000', networkFee: '200000', collateral: '1500000' });
  const delivered = await client.payHttp402(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(delivered.status, 'delivered');
  const beforeRollback = merchant.getOrderStatus(terms.quoteId);
  assert.equal(beforeRollback.confirmed, true);
  assert.deepEqual(beforeRollback.point, POINT_A);
  assert.equal(beforeRollback.delivery, 'delivered');
  assert.equal(beforeRollback.deliveredOnce, true);
  assert.equal(beforeRollback.firstConfirmedAtMs, String(BASE_NOW_MS));

  // Chain rollback removes confirmation ONLY, sets delivery='disputed', keeps deliveredOnce & bytes & terms.
  now += 5000n;
  obsState = { kind: 'rolledBack', point: null, depth: '0', success: null, outputs: [] };
  const rolledBack = await merchant.reconcile(terms.quoteId);
  assert.equal(rolledBack.status, 'reconciliation-required');
  assert.equal(rolledBack.confirmed, false);
  assert.equal(rolledBack.point, null);
  assert.equal(rolledBack.delivery, 'disputed');
  assert.equal(rolledBack.deliveredOnce, true);
  assert.equal(rolledBack.firstConfirmedAtMs, beforeRollback.firstConfirmedAtMs);
  assert.equal(rolledBack.tx, beforeRollback.tx);
  assert.equal(rolledBack.opId, beforeRollback.opId);
  assert.equal(rolledBack.receiptId, beforeRollback.receiptId);
  assert.equal(rolledBack.q, beforeRollback.q);
  assert.equal(rolledBack.resourceHash, RESOURCE_HASH);
  assert.deepEqual(rolledBack.resource, RESOURCE_BLOB);

  // Delivered resource bytes withheld over HTTP and owner receipt while rolled back.
  const replayDuringRollback = await client.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(replayDuringRollback.status, 'pending');
  assert.equal(replayDuringRollback.operation.status, 'reconciliation-required');
  assert.equal(replayDuringRollback.operation.delivery, 'disputed');

  const ownerViewRolledBack = await client.fetchOwnerReceiptHttp({
    origin: serverOrigin,
    scope: SCOPE,
    ownerKeyHash: owner.keyHash,
    quoteId: terms.quoteId,
    signChallenge: async (messageHex, nonce) => ({
      scheme: 'ed25519',
      nonce,
      publicKeyHex: owner.publicKeyHex,
      signatureHex: signOwnerChallengeEd25519(messageHex, owner.privateKey),
    }),
  });
  assert.equal(ownerViewRolledBack.confirmed, false);
  assert.equal(ownerViewRolledBack.delivery, 'disputed');
  assert.equal(ownerViewRolledBack.deliveredHistoryPreserved, true);
  assert.equal(ownerViewRolledBack.receipt.point, null);
  assert.equal(ownerViewRolledBack.receipt.resourceHash, RESOURCE_HASH);
  assert.equal(ownerViewRolledBack.resource, null);

  // Re-inclusion on canonical chain restores delivery with identical immutable bytes & zero extra settlements.
  now += 10000n;
  obsState = {
    kind: 'included',
    point: POINT_B,
    depth: '3',
    success: true,
    outputs: [{ address: MERCHANT_ADDR, lovelace: '2000000', assets: {} }],
  };
  const restored = await client.replayByQuote(terms, fx.assembled.signedTxBase64, fx.inputRef, fx.txHash);
  assert.equal(restored.status, 'delivered');
  assert.equal(restored.resourceHash, RESOURCE_HASH);
  assert.deepEqual(restored.resource, RESOURCE_BLOB);
  const afterRestore = merchant.getOrderStatus(terms.quoteId);
  assert.equal(afterRestore.firstConfirmedAtMs, beforeRollback.firstConfirmedAtMs);
  assert.deepEqual(afterRestore.point, POINT_B);
  assert.deepEqual(fac.counts(), { supportedCalls: 0, verifyCalls: 1, settleCalls: 1 });
});

test('C-V2-08 & C-WP-16: parsePaymentSignature rejects tampered terms, bad CBOR, and invalid witness assembly', async () => {
  const registry = createPreprodRegistry(GENESIS_HASH);
  const fx = buildSignedCardanoFixture({ lovelace: '2000000' });
  const terms = {
    quoteId: randomUUID(),
    resource: 'https://merchant.example/paid',
    requirements: {
      scheme: 'exact',
      network: 'cardano:preprod',
      asset: 'lovelace',
      amount: '2000000',
      payTo: MERCHANT_ADDR,
      maxTimeoutSeconds: 120,
      extra: { assetTransferMethod: 'default', confirmationPolicy: { l1Confirmations: 1 } },
    },
    expiresAtMs: String(BASE_NOW_MS + 60_000n),
  };

  assert.throws(
    () =>
      assembleSignedTransaction(fx.draft, {
        bodyHash: '00'.repeat(32),
        witnessSetHex: fx.witness.witnessSetHex,
      }),
    { code: 'INVALID' }
  );

  // Tampered output address / amount caught by real @x402/cardano defaultTransactionInspector.
  const wrongPayTo = encodeCardanoEnterpriseAddress('addr_test', 0x60, '55'.repeat(28));
  const fxWrongAddr = buildSignedCardanoFixture({ payTo: wrongPayTo, lovelace: '2000000' });
  await assert.rejects(
    parsePaymentSignature(
      {
        x402Version: 2,
        accepted: terms.requirements,
        payload: { transaction: fxWrongAddr.assembled.signedTxBase64, nonce: fxWrongAddr.inputRef },
      },
      {
        expectedTerms: terms,
        registry,
        genesisHash: GENESIS_HASH,
        inspectTransaction: defaultTransactionInspector,
      }
    ),
    { code: 'POLICY' }
  );

  // Corrupted signature caught by defaultTransactionInspector (signaturesValid=false).
  const rawTx = Buffer.from(fx.assembled.signedTxBase64, 'base64');
  rawTx[rawTx.length - 5] ^= 0xff;
  await assert.rejects(
    parsePaymentSignature(
      {
        x402Version: 2,
        accepted: terms.requirements,
        payload: { transaction: rawTx.toString('base64'), nonce: fx.inputRef },
      },
      {
        expectedTerms: terms,
        registry,
        genesisHash: GENESIS_HASH,
        inspectTransaction: defaultTransactionInspector,
      }
    ),
    { code: 'POLICY' }
  );
});
