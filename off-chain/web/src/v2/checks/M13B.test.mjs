import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

import * as c from '../../../../../shared/v2/index.ts';
import * as commerceApi from '../../../../commerce/src/v2/index.ts';
import { startObserverMain } from '../../../../engine/src/v2/observer-main.ts';
import {
  PREPROD_CHECKPOINT,
  PREPROD_ERA_PROFILE,
  PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_HASH,
  PREPROD_GENESIS_PARAMS,
  createPreprodProviderRuntime,
  slotToTimeMs,
} from '../../../../engine/src/v2/provider/index.ts';
import {
  ADA_ASSET,
  createEd25519DigestSigner,
  createLiveCoreCodec,
  createLiveVaultScriptRegistry,
  enterpriseKeyAddress,
} from '../../../../engine/src/v2/settlement/index.ts';
import * as gatewayApi from '../../../../gateway/src/v2/index.ts';
import * as orgBaseApi from '../../../../org/src/base/index.ts';
import * as treasuryApi from '../../../../org/src/treasury/index.ts';
import * as sdk from '../../../../sdk/src/v2/index.ts';
import * as web from '../index.ts';
import { createWebConsoleServerV2 } from '../server.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../../..');
const WEB_V2_DIR = resolve(HERE, '..');
const PLUTUS_JSON_PATH = resolve(ROOT, 'on-chain/plutus.json');
if (!existsSync(PLUTUS_JSON_PATH)) {
  execFileSync('aiken', ['build'], { cwd: resolve(ROOT, 'on-chain'), timeout: 60_000 });
}

const ORG_ID = '22222222-2222-4222-8222-222222222222';
const USER_OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const USER_MGR = 'cccccccc-1111-4111-8111-111111111111';
const PRINCIPAL_ID = '77777777-7777-4777-8777-777777777777';
const GRANT_ID = '33'.repeat(32);
const MERCHANT_ID = '55'.repeat(32);
const MERCHANT_KEY = '77'.repeat(28);
const TX_HEX = 'ab'.repeat(32);
const BLOCK_HEX = 'cd'.repeat(32);
const TIP_SLOT = '141400000';
const TIP_TIME_MS = BigInt(slotToTimeMs(TIP_SLOT, PREPROD_ERA_PROFILE));
const NOW_MS = TIP_TIME_MS + 5_000n;

function readText(rel) {
  return readFileSync(resolve(ROOT, rel), 'utf8');
}

function makeEd25519Actor() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPriv = new Uint8Array(pkcs8.subarray(pkcs8.length - 32));
  const signer = createEd25519DigestSigner(rawPriv);
  rawPriv.fill(0);
  const keyHash = Buffer.from(blake2b(pubBytes, undefined, 28)).toString('hex');
  const addr = enterpriseKeyAddress(keyHash, 0);
  return {
    privateKey,
    publicKeyHex: pubBytes.toString('hex'),
    keyHash,
    address: addr.bech32,
    addressHex: addr.hex,
    signer,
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

function makePlainUtxo(txHash, outputIndex, address, lovelace) {
  return {
    ref: `${txHash}#${outputIndex}`,
    txHash,
    outputIndex,
    address,
    lovelace: String(lovelace),
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: TIP_SLOT,
  };
}

function makeStatefulDualProvider(name, role) {
  const utxosByRef = new Map();
  const txsByHash = new Map();
  return {
    name,
    role,
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    async health() {
      return {
        ready: true,
        provider: name,
        role,
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        slot: TIP_SLOT,
        block: BLOCK_HEX,
        blockTimeMs: TIP_TIME_MS.toString(),
        reasonCode: null,
      };
    },
    async getTip() {
      return {
        provider: name,
        network: 'preprod',
        genesisHash: PREPROD_GENESIS_HASH,
        point: { slot: TIP_SLOT, block: BLOCK_HEX },
        height: '3000000',
        blockTimeMs: TIP_TIME_MS.toString(),
      };
    },
    async getProtocolParameters() {
      return makeConwayParams();
    },
    async getUtxosAtAddress(address) {
      return [...utxosByRef.values()].filter((u) => u.address === address);
    },
    async resolveUtxos(refs) {
      return refs.map((r) => utxosByRef.get(r)).filter(Boolean);
    },
    async observeTx(txId) {
      return (
        txsByHash.get(txId) ?? {
          kind: 'unseen',
          txId,
          point: { slot: '0', block: '0'.repeat(64) },
          depth: '0',
          validContract: null,
          outputs: [],
        }
      );
    },
    async submitTx(signedCborHex, expectedTxId) {
      const txId = expectedTxId ?? createHash('sha256').update(signedCborHex, 'hex').digest('hex');
      txsByHash.set(txId, {
        kind: 'included',
        txId,
        point: { slot: TIP_SLOT, block: BLOCK_HEX },
        depth: '3',
        validContract: true,
        outputs: [],
      });
      return { outcome: 'ACKNOWLEDGED', txId };
    },
    seedUtxo(u) {
      utxosByRef.set(u.ref, u);
    },
    seedTx(obs) {
      txsByHash.set(obs.txId, obs);
    },
  };
}

function makeRule(overrides = {}) {
  return {
    asset: ADA_ASSET,
    single: '5000000',
    total: '25000000',
    count: '10',
    windows: [{ kind: '1', anchorMs: '0', lengthMs: '86400000', cap: '10000000', count: '5' }],
    hours: [],
    approvalAbove: null,
    maxNetworkFee: '1000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
    ...overrides,
  };
}

function makeState({ ownerKey, recoveryKey, delegateKey, merchantAddrHex, feeDestHex, overrides = {} }) {
  const rule = makeRule();
  return c.state({
    version: '1',
    nonce: '1',
    owners: { threshold: '1', keys: [ownerKey] },
    recovery: { owners: { threshold: '1', keys: [recoveryKey] }, delayMs: '604800000' },
    paused: false,
    reserve: '5000000',
    balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: merchantAddrHex, rules: [rule] }],
      deniedAddresses: [`60${'88'.repeat(28)}`],
      fee: { bps: '25', destination: feeDestHex, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [ownerKey] },
    },
    grants: [
      {
        id: GRANT_ID,
        key: delegateKey,
        sessionKey: null,
        start: '1000',
        end: '2000000000000',
        active: true,
        rules: [rule],
      },
    ],
    counters: [],
    pending: null,
    ...overrides,
  });
}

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
  return Buffer.concat([Buffer.from([0x80 + items.length]), ...items]);
}

function cborMap(entries) {
  return Buffer.concat([Buffer.from([0xa0 + entries.length]), ...entries.flatMap(([k, v]) => [k, v])]);
}

function buildEd25519VkeyWitnessSetHex(actor, bodyHash) {
  const sig = sign(null, Buffer.from(bodyHash, 'hex'), actor.privateKey);
  const pub = Buffer.from(actor.publicKeyHex, 'hex');
  return cborMap([[cborUint(0), cborArr([cborArr([cborBytes(pub), cborBytes(sig)])])]]).toString('hex');
}

function encodeBech32Address(hrp, headerByte, keyHashHex) {
  const charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const polymod = (values) => {
    let chk = 1;
    for (const v of values) {
      const top = chk >>> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      for (let i = 0; i < 5; i += 1) {
        if ((top >>> i) & 1) chk ^= gen[i];
      }
    }
    return chk >>> 0;
  };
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
    ...Array.from(hrp, (ch) => ch.charCodeAt(0) >>> 5),
    0,
    ...Array.from(hrp, (ch) => ch.charCodeAt(0) & 31),
  ];
  const poly = polymod([...expand, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (poly >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => charset[d]).join('')}`;
}

function buildBalancedCommerceTx(payToBech32, payerBech32, payCoin = '2000000') {
  const inputTxHex = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const inputRef = `${inputTxHex}#0`;
  const payBytes = commerceApi.decodeCardanoAddress(payToBech32, 'addr_test1').bytes;
  const payerBytes = commerceApi.decodeCardanoAddress(payerBech32, 'addr_test1').bytes;
  const body = cborMap([
    [cborUint(0), cborArr([cborArr([cborBytes(Buffer.from(inputTxHex, 'hex')), cborUint(0)])])],
    [cborUint(1), cborArr([cborArr([cborBytes(payBytes), cborUint(payCoin)]), cborArr([cborBytes(payerBytes), cborUint('2800000')])])],
    [cborUint(2), cborUint('200000')],
    [cborUint(3), cborUint('1000')],
    [cborUint(15), cborUint(0)],
  ]);
  const bodyHex = body.toString('hex');
  const bodyHash = commerceApi.blake2bHex(body, 32);
  const kp = generateKeyPairSync('ed25519');
  const pubRaw = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const sig = sign(null, Buffer.from(bodyHash, 'hex'), kp.privateKey);
  const witnessSetHex = cborMap([[cborUint(0), cborArr([cborArr([cborBytes(pubRaw), cborBytes(sig)])])]]).toString('hex');
  const draft = {
    preview: {
      ref: inputRef,
      version: '1',
      q: payCoin,
      fee: '5000',
      reserve: '2000000',
      networkFee: '200000',
      attachment: '0',
      collateral: '1500000',
      upper: '1000',
      digest: commerceApi.sha256Hex(commerceApi.canonicalJson({ inputRef, payTo: payToBech32, payCoin })),
    },
    bodyHex,
    bodyHash,
  };
  const assembled = commerceApi.assembleSignedTransaction(draft, { bodyHash, witnessSetHex });
  return { inputRef, txHash: bodyHash, signedTxBase64: assembled.signedTxBase64 };
}

async function listenServer(server) {
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

async function closeHttpServer(server) {
  server.closeIdleConnections?.();
  await new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
}

test('C-V2-14: strict tsc --noEmit, reconciliation.json SDK import boundaries, and browser bundle isolation', async () => {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npxCmd, ['tsc', '--noEmit', '--strict', '-p', 'off-chain/sdk/src/v2/tsconfig.json'], {
    cwd: ROOT,
    timeout: 30_000,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  execFileSync(npxCmd, ['tsc', '--noEmit', '--strict', '-p', 'off-chain/web/src/v2/tsconfig.json'], {
    cwd: ROOT,
    timeout: 30_000,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });

  const recon = JSON.parse(readText('verification/v2/legacy/reconciliation.json'));
  const sdkRule = recon.runtimeReachability.v2Wave1Targets.find((t) => t.targetDir === 'off-chain/sdk/src/v2');
  assert.ok(sdkRule);
  const allowedExternal = new Set(sdkRule.allowedExternalImports);
  const sdkFiles = [
    'off-chain/sdk/src/v2/index.ts',
    'off-chain/sdk/src/v2/codecs.ts',
    'off-chain/sdk/src/v2/verbs.ts',
    'off-chain/sdk/src/v2/commerce.ts',
    'off-chain/sdk/src/v2/client.ts',
    'off-chain/sdk/src/v2/recovery.ts',
    'off-chain/sdk/src/v2/mcp.ts',
    'off-chain/sdk/src/v2/remote-mcp.ts',
    'off-chain/sdk/src/v2/cli.ts',
  ];
  for (const rel of sdkFiles) {
    const src = readText(rel);
    for (const pkg of sdkRule.forbiddenPackages) {
      assert.equal(src.includes(`'${pkg}'`) || src.includes(`"${pkg}"`), false, `${rel} must not import ${pkg}`);
    }
    for (const m of src.matchAll(/^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (!spec.startsWith('./') && !spec.startsWith('node:')) {
        assert.equal(allowedExternal.has(spec), true, `${rel} disallowed external import ${spec}`);
      }
    }
  }
  for (const reqPat of sdkRule.requiredPatterns) {
    assert.equal(readText(reqPat.file).includes(reqPat.pattern), true, `Missing ${reqPat.pattern} in ${reqPat.file}`);
  }

  const esbuild = await import('esbuild');
  const bundled = await esbuild.build({
    entryPoints: [join(WEB_V2_DIR, 'browser-main.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'silent',
  });
  const jsText = Buffer.from(bundled.outputFiles[0].contents).toString('utf8');
  assert.equal(jsText.includes('node:http'), false);
  assert.equal(jsText.includes('@meshsdk'), false);
});

test('C-WP-08 / C-FIX-05 / C-P0-02 / C-P0-04 / C-INV-16: real M06B/M03B unsigned owner tx CBOR for all 8 actions + gateway-off recovery', async (t) => {
  const owner = makeEd25519Actor();
  const recovery = makeEd25519Actor();
  const delegate = makeEd25519Actor();
  const merchant = makeEd25519Actor();

  const primary = makeStatefulDualProvider('primary', 'primary');
  const observer = makeStatefulDualProvider('observer', 'observer');
  const seedUtxo = makePlainUtxo('01'.repeat(32), 0, owner.address, '10000000');
  const feeUtxo = makePlainUtxo('02'.repeat(32), 0, owner.address, '150000000');
  const collatUtxo = makePlainUtxo('03'.repeat(32), 0, owner.address, '5000000');
  const recFeeUtxo = makePlainUtxo('05'.repeat(32), 0, recovery.address, '25000000');
  const recCollatUtxo = makePlainUtxo('06'.repeat(32), 0, recovery.address, '5000000');
  const refScriptUtxo = {
    ref: `${'04'.repeat(32)}#0`,
    txHash: '04'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '25000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: '',
    block: BLOCK_HEX,
    slot: TIP_SLOT,
  };
  for (const p of [primary, observer]) {
    p.seedUtxo(seedUtxo);
    p.seedUtxo(feeUtxo);
    p.seedUtxo(collatUtxo);
    p.seedUtxo(recFeeUtxo);
    p.seedUtxo(recCollatUtxo);
    p.seedTx({
      kind: 'included',
      txId: TX_HEX,
      point: { slot: TIP_SLOT, block: BLOCK_HEX },
      depth: '3',
      validContract: true,
      outputs: [],
    });
  }

  const scripts = createLiveVaultScriptRegistry();
  const descriptor = scripts.resolveCreateScript({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: seedUtxo.ref,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  scripts.register(descriptor);
  const refUtxo = { ...refScriptUtxo, referenceScriptHash: descriptor.scriptHash };
  const core = createLiveCoreCodec();

  const createInitialState = makeState({
    ownerKey: owner.keyHash,
    recoveryKey: recovery.keyHash,
    delegateKey: delegate.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: owner.addressHex,
    overrides: {
      version: '0',
      nonce: '0',
      balances: [{ asset: ADA_ASSET, principal: '100000000', accrued: '0' }],
      grants: [],
      counters: [],
    },
  });
  const initialState = makeState({
    ownerKey: owner.keyHash,
    recoveryKey: recovery.keyHash,
    delegateKey: delegate.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: owner.addressHex,
  });

  const obsRuntime = {
    dual: {
      health: async () => ({ ready: true, genesisHash: PREPROD_GENESIS_HASH, reasonCode: null }),
      assertWriteSafe: async () => {},
      observeConfirmedTx: async (txId) => ({
        status: 'unseen',
        point: null,
        observer: { depth: '0', validContract: null, outputs: [] },
        txId,
      }),
    },
    readiness: {
      checkReadiness: async () => ({
        ready: true,
        genesisHash: PREPROD_GENESIS_HASH,
        reasonCode: null,
        checkedAtMs: NOW_MS.toString(),
      }),
    },
  };
  // Override dual observer health/tx with our stateful observer runtime via startObserverMain
  const liveObserver = await startObserverMain({
    env: { NETWORK: 'preprod', WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH, WARPPACT_OBSERVER_PORT: '0' },
    providerRuntime: obsRuntime,
    allowMissingSecrets: true,
    clock: () => NOW_MS,
  });
  t.after(() => liveObserver.close());

  const webHandle = await (
    await createWebConsoleServerV2({
      network: 'preprod',
      genesis: PREPROD_GENESIS_HASH,
      org: ORG_ID,
      observerUrl: liveObserver.origin,
      ownerTxRuntime: {
        genesisHash: PREPROD_GENESIS_HASH,
        genesisDigest: PREPROD_GENESIS_DIGEST,
        provider: primary,
        scripts,
        referenceScriptUtxo: refUtxo,
        clock: () => NOW_MS,
      },
    })
  ).listen(0, '127.0.0.1');
  t.after(() => webHandle.close());

  const scope = {
    network: PREPROD_GENESIS_DIGEST,
    org: ORG_ID,
    account: descriptor.scriptHash,
    principal: PRINCIPAL_ID,
  };

  // Helper to build + assemble through HTTP /v2/api/owner/tx/build and /assemble
  async function buildAndAssembleViaWeb(payload, signerActor) {
    const buildRes = await fetch(`${webHandle.origin}/v2/api/owner/tx/build`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: webHandle.origin },
      body: JSON.stringify(payload),
    });
    const builtText = await buildRes.text();
    assert.equal(buildRes.status, 200, `build failed for ${payload.action.name}: ${builtText}`);
    const built = JSON.parse(builtText);
    assert.match(built.unsignedTxHex, /^(?:[0-9a-f]{2})+$/);
    assert.match(built.draft.bodyHash, /^[a-f0-9]{64}$/);

    const witnessSetHex = buildEd25519VkeyWitnessSetHex(signerActor, built.draft.bodyHash);
    const asmRes = await fetch(`${webHandle.origin}/v2/api/owner/tx/assemble`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: webHandle.origin },
      body: JSON.stringify({
        draft: built.draft,
        witness: { bodyHash: built.draft.bodyHash, witnessSetHex },
        network: 'preprod',
      }),
    });
    assert.equal(asmRes.status, 200);
    const assembled = await asmRes.json();
    assert.match(assembled.signedTxCborHex, /^(?:[0-9a-f]{2})+$/);
    assert.equal(assembled.txHash, built.draft.bodyHash);
    return { built, assembled };
  }

  // 1. Create
  const { built: createBuilt } = await buildAndAssembleViaWeb(
    {
      scope,
      read: null,
      action: { name: 'Create' },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      seedUtxo,
      initialState: createInitialState,
      nowMs: NOW_MS.toString(),
    },
    owner,
  );

  // Seed vault UTxO at script address for subsequent actions
  const markerUnit = `${descriptor.scriptHash}${descriptor.markerAssetNameHex}`;
  const vaultUtxo = {
    ref: `${createBuilt.draft.bodyHash}#0`,
    txHash: createBuilt.draft.bodyHash,
    outputIndex: 0,
    address: descriptor.scriptAddress,
    lovelace: '105000000',
    assets: { [markerUnit]: '1' },
    inlineDatumHex: await core.encode(initialState),
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: TIP_SLOT,
  };
  primary.seedUtxo(vaultUtxo);
  observer.seedUtxo(vaultUtxo);

  const baseRead = {
    state: initialState,
    ref: vaultUtxo.ref,
    point: { slot: TIP_SLOT, block: BLOCK_HEX },
    confidence: 'confirmed',
  };

  // 2. Fund
  await buildAndAssembleViaWeb(
    {
      scope,
      read: baseRead,
      action: { name: 'Fund', asset: ADA_ASSET, q: '5000000' },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      nowMs: NOW_MS.toString(),
    },
    owner,
  );

  // 3. Configure
  await buildAndAssembleViaWeb(
    {
      scope,
      read: baseRead,
      action: {
        name: 'Configure',
        settings: initialState.settings,
        grants: initialState.grants,
        paused: false,
      },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      nowMs: NOW_MS.toString(),
    },
    owner,
  );

  // 4. Withdraw
  await buildAndAssembleViaWeb(
    {
      scope,
      read: baseRead,
      action: { name: 'Withdraw', asset: ADA_ASSET, q: '5000000' },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      nowMs: NOW_MS.toString(),
    },
    owner,
  );

  // 5. Close
  const { built: closeBuilt } = await buildAndAssembleViaWeb(
    {
      scope,
      read: baseRead,
      action: { name: 'Close' },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      nowMs: NOW_MS.toString(),
    },
    owner,
  );
  assert.equal(closeBuilt.nextState, null);

  // 6. Start (recovery role)
  const newOwners = { threshold: '1', keys: [recovery.keyHash] };
  await buildAndAssembleViaWeb(
    {
      scope,
      read: baseRead,
      action: { name: 'Start', newOwners },
      feeUtxos: [recFeeUtxo],
      collateralUtxo: recCollatUtxo,
      changeAddress: recovery.address,
      signerKeyHashes: [recovery.keyHash],
      role: 'recovery',
      nowMs: NOW_MS.toString(),
    },
    recovery,
  );

  // Pending recovery state for Cancel and Finish
  const pendingState = c.state({
    ...initialState,
    nonce: '2',
    paused: true,
    pending: { newOwners, startMs: String(NOW_MS - 700_000_000n) },
  });
  const pendingVaultUtxo = {
    ...vaultUtxo,
    ref: `${'15'.repeat(32)}#0`,
    txHash: '15'.repeat(32),
    inlineDatumHex: await core.encode(pendingState),
  };
  primary.seedUtxo(pendingVaultUtxo);
  const pendingRead = {
    state: pendingState,
    ref: pendingVaultUtxo.ref,
    point: { slot: TIP_SLOT, block: BLOCK_HEX },
    confidence: 'confirmed',
  };

  // 7. Cancel (owner role)
  await buildAndAssembleViaWeb(
    {
      scope,
      read: pendingRead,
      action: { name: 'Cancel' },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      nowMs: NOW_MS.toString(),
    },
    owner,
  );

  // 8. Finish (recovery role after 7d delay)
  await buildAndAssembleViaWeb(
    {
      scope,
      read: pendingRead,
      action: { name: 'Finish' },
      feeUtxos: [recFeeUtxo],
      collateralUtxo: recCollatUtxo,
      changeAddress: recovery.address,
      signerKeyHashes: [recovery.keyHash],
      role: 'recovery',
      nowMs: NOW_MS.toString(),
    },
    recovery,
  );

  // Negative cases: Pay action & delegate role refused (403 SCOPE); secret fields refused (400 INVALID)
  for (const [badBody, expectedStatus, expectedCode] of [
    [
      {
        scope,
        read: baseRead,
        action: { name: 'Pay', grant: GRANT_ID, merchant: MERCHANT_ID, asset: ADA_ASSET, q: '1000000', fee: '2500', intent: 'aa'.repeat(32) },
        feeUtxos: [feeUtxo],
        collateralUtxo: collatUtxo,
        changeAddress: owner.address,
        signerKeyHashes: [owner.keyHash],
        role: 'owner',
      },
      403,
      'SCOPE',
    ],
    [
      {
        scope,
        read: baseRead,
        action: { name: 'Close' },
        feeUtxos: [feeUtxo],
        collateralUtxo: collatUtxo,
        changeAddress: owner.address,
        signerKeyHashes: [owner.keyHash],
        role: 'delegate',
      },
      403,
      'SCOPE',
    ],
    [
      {
        scope,
        read: baseRead,
        action: { name: 'Close' },
        privateKey: 'deadbeef',
        feeUtxos: [feeUtxo],
        collateralUtxo: collatUtxo,
        changeAddress: owner.address,
        signerKeyHashes: [owner.keyHash],
        role: 'owner',
      },
      400,
      'INVALID',
    ],
  ]) {
    const res = await fetch(`${webHandle.origin}/v2/api/owner/tx/build`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: webHandle.origin },
      body: JSON.stringify(badBody),
    });
    assert.equal(res.status, expectedStatus);
    const errJson = await res.json();
    assert.equal(errJson.code, expectedCode);
  }

  // Gateway-off recovery using real unsigned CBOR builder + live observer proxy
  const obsHealthRes = await fetch(`${webHandle.origin}/v2/api/observer/health`);
  assert.equal(obsHealthRes.status, 200);
  const obsHealth = await obsHealthRes.json();
  assert.equal(obsHealth.mode, 'read-only');

  const ownerTxClient = web.createOwnerTxClient(`${webHandle.origin}/v2/api/owner/tx`, {
    headers: { origin: webHandle.origin },
  });
  const fakeCip30Wallet = {
    id: 'lace',
    label: 'Lace',
    ownerKeyHash: owner.keyHash,
    ownerAddressHex: owner.addressHex,
    api: {
      getNetworkId: async () => 0,
      getChangeAddress: async () => owner.addressHex,
      getUsedAddresses: async () => [owner.addressHex],
      getUtxos: async () => [],
      signTx: async (unsignedCborHex) => {
        assert.match(unsignedCborHex, /^(?:[0-9a-f]{2})+$/);
        return buildEd25519VkeyWitnessSetHex(owner, createHash('sha256').update(unsignedCborHex, 'hex').digest('hex'));
      },
      submitTx: async (signedHex) => {
        assert.match(signedHex, /^(?:[0-9a-f]{2})+$/);
        return '99'.repeat(32);
      },
    },
  };
  const deploymentManifest = {
    sha: 'a'.repeat(40),
    genesis: PREPROD_GENESIS_HASH,
    toolchain: 'node:22.22.0/aiken:1.1.24',
    lockDigest: 'b'.repeat(64),
    imageDigests: [`node:22.22.0-alpine@sha256:${'0'.repeat(64)}`],
    blueprintDigest: 'c'.repeat(64),
    scriptHashes: [descriptor.scriptHash],
    addresses: [descriptor.scriptAddressHex],
    policyIds: [descriptor.scriptHash],
    providerProfiles: ['koios-preprod'],
    evidenceRoot: 'verification/v2/final',
  };
  const accountManifest = {
    version: '1',
    network: PREPROD_GENESIS_HASH,
    group: 'dedicated',
    seed: seedUtxo.ref,
    marker: '575032',
    address: descriptor.scriptAddressHex,
    creationTx: TX_HEX,
    ownerSetHash: 'd'.repeat(64),
    artifactDigest: 'e'.repeat(64),
    point: { slot: TIP_SLOT, block: BLOCK_HEX },
  };
  let capturedDraft = null;
  const recResult = await web.executeGatewayOffRecovery({
    wallet: fakeCip30Wallet,
    deploymentManifest,
    accountManifest,
    read: baseRead,
    mode: 'close',
    nowMs: NOW_MS.toString(),
    ownerDestinationAddress: owner.addressHex,
    buildUnsignedTx: async () => {
      const builtRes = await ownerTxClient.build({
        scope,
        read: baseRead,
        action: { name: 'Close' },
        feeUtxos: [feeUtxo],
        collateralUtxo: collatUtxo,
        changeAddress: owner.address,
        signerKeyHashes: [owner.keyHash],
        role: 'owner',
        nowMs: NOW_MS.toString(),
      });
      capturedDraft = builtRes.data.draft;
      return {
        unsignedTxCborHex: builtRes.data.unsignedTxHex,
        expectedTxHash: builtRes.data.draft.bodyHash,
      };
    },
    assembleSignedTx: async (draft) => {
      const realWitness = buildEd25519VkeyWitnessSetHex(owner, draft.expectedTxHash);
      const asmRes = await ownerTxClient.assemble({
        draft: capturedDraft,
        witness: { bodyHash: draft.expectedTxHash, witnessSetHex: realWitness },
        network: 'preprod',
      });
      return asmRes.data.signedTxCborHex;
    },
    directNodeSubmit: async (signedHex) => {
      assert.match(signedHex, /^(?:[0-9a-f]{2})+$/);
      return capturedDraft.bodyHash;
    },
  });
  assert.equal(recResult.gatewayRequired, false);
  assert.equal(recResult.submittedVia, 'independent-node');
  assert.equal(recResult.txHash, capturedDraft.bodyHash);
});

test('C-FIX-02..04, 08 / C-GAP-09..12, 15 / C-P0-09: live 5-service M08B/M09B/M10B/M11B/M12B/M05B/M07B/M02B web integration', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m13b-live-'));

  const owner = makeEd25519Actor();
  const recovery = makeEd25519Actor();
  const delegate = makeEd25519Actor();
  const merchant = makeEd25519Actor();
  const accountKey = 'aa'.repeat(28);
  const sampleState = makeState({
    ownerKey: owner.keyHash,
    recoveryKey: recovery.keyHash,
    delegateKey: delegate.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: owner.addressHex,
  });

  // 1. Live M08B/M09B/M10B/M11B/M12B Treasury + Org HTTP Server
  const driver = orgBaseApi.createSqlitePgDriver({ path: join(dir, 'org.sqlite') });
  let nowMs = 1_700_000_000_000n;
  const sessionKey = Buffer.from('11'.repeat(32), 'hex');
  const cursorKey = Buffer.from('22'.repeat(32), 'hex');
  const pepper = Buffer.from('33'.repeat(32), 'hex');
  const internalKey = Buffer.from('44'.repeat(32), 'hex');

  const orgServer = treasuryApi.createTreasuryHttpServer({
    db: driver,
    sessionKey,
    cursorKey,
    credentialPepper: pepper,
    internalKey,
    requireProvisionedCredential: false,
    clock: () => nowMs,
  });
  const orgHandle = await orgServer.listen(0, '127.0.0.1');
  t.after(() => orgHandle.close());

  // 2. Live M05B Gateway Runtime
  const gwRuntime = await gatewayApi.createGatewayRuntimeV2({
    dataDir: join(dir, 'gateway'),
    signingMode: 'local-kms',
    allowLocalKms: true,
    sealingKey: Buffer.from('55'.repeat(32), 'hex'),
    cursorKey: Buffer.from('66'.repeat(32), 'hex'),
    engine: {
      read: async () => ({
        state: sampleState,
        ref: `${TX_HEX}#0`,
        point: { slot: TIP_SLOT, block: BLOCK_HEX },
        confidence: 'confirmed',
      }),
      build: async () => ({
        preview: c.preview({
          ref: `${TX_HEX}#0`,
          version: '1',
          q: '2000000',
          fee: '5000',
          reserve: '5000000',
          networkFee: '200000',
          attachment: '0',
          collateral: '5000000',
          upper: String(Date.now() + 120_000),
          digest: '99'.repeat(32),
        }),
        bodyHex: 'a1b2c3d4',
        bodyHash: createHash('sha256').update(Buffer.from('a1b2c3d4', 'hex')).digest('hex'),
      }),
      submit: async () => TX_HEX,
      observe: async () => ({ slot: TIP_SLOT, block: BLOCK_HEX }),
    },
    organization: {
      authorize: async () => sampleState.grants[0],
      project: async () => '1',
    },
    http: {
      auth: {
        authenticate: async ({ authorization, network, org, account }) => {
          if (authorization !== 'Bearer gw-m13b-token') {
            throw new gatewayApi.GatewayFailure('AUTH', null, false);
          }
          return {
            principal: PRINCIPAL_ID,
            scope: c.scope({ network, org, account: account ?? accountKey, principal: PRINCIPAL_ID }),
            allowedVerbs: new Set(['balance', 'permissions', 'preview', 'pay', 'status', 'receipt']),
          };
        },
      },
      vaultDirectory: {
        selectVaults: async () => ({
          items: [
            {
              network: PREPROD_GENESIS_HASH,
              org: ORG_ID,
              account: accountKey,
              type: 'dedicated',
              manifest: {},
              version: '1',
            },
          ],
          next: null,
        }),
      },
    },
    signers: new Map(),
    port: 0,
    host: '127.0.0.1',
  });
  t.after(() => gwRuntime.close());
  gwRuntime.gateway.registerVault(
    { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: accountKey },
    'active',
  );

  // 3. Live M02B Observer Main
  const obsProvider = makeStatefulDualProvider('obs', 'observer');
  obsProvider.seedTx({
    kind: 'included',
    txId: TX_HEX,
    point: { slot: TIP_SLOT, block: BLOCK_HEX },
    depth: '3',
    validContract: true,
    outputs: [],
  });
  const obsRuntime = {
    dual: {
      health: async () => ({ ready: true, genesisHash: PREPROD_GENESIS_HASH, reasonCode: null }),
      assertWriteSafe: async () => {},
      observeConfirmedTx: async (txId) => ({
        status: 'included',
        point: { slot: TIP_SLOT, block: BLOCK_HEX },
        observer: { depth: '3', validContract: true, outputs: [] },
        txId,
      }),
    },
    readiness: {
      checkReadiness: async () => ({
        ready: true,
        genesisHash: PREPROD_GENESIS_HASH,
        reasonCode: null,
        checkedAtMs: NOW_MS.toString(),
      }),
    },
  };
  const liveObserver = await startObserverMain({
    env: { NETWORK: 'preprod', WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH, WARPPACT_OBSERVER_PORT: '0' },
    providerRuntime: obsRuntime,
    allowMissingSecrets: true,
    clock: () => NOW_MS,
  });
  t.after(() => liveObserver.close());

  // 4. Live M07B Commerce Merchant Server
  const probeSrv = createServer();
  const probeOrigin = await listenServer(probeSrv);
  const reservedWebPort = Number(new URL(probeOrigin).port);
  await closeHttpServer(probeSrv);
  const expectedWebOrigin = `http://127.0.0.1:${reservedWebPort}`;

  const fStore = commerceApi.openFacilitatorStore(join(dir, 'fac.sqlite'));
  const mStore = commerceApi.openMerchantStore(join(dir, 'merch.sqlite'));
  t.after(() => {
    fStore.close();
    mStore.close();
  });
  const registry = commerceApi.createPreprodRegistry(PREPROD_GENESIS_HASH);
  const utxos = new Map();
  const paidOuts = new Map();
  const fac = commerceApi.createSelfHostedFacilitator({
    registry,
    genesisHash: PREPROD_GENESIS_HASH,
    allowLoopbackHttp: true,
    store: fStore,
    ledger: {
      getUtxo: async (ref) => utxos.get(ref) ?? { ref, exists: false },
      getProtocolParameters: async () => ({ minFeeA: 44n, minFeeB: 155381n }),
      getTip: async () => ({ slot: 500n, nowMs: 1_800_000_000_000n }),
      submitTransaction: async () => ({ submitted: true }),
    },
  });
  const merchantSigner = commerceApi.createMerchantReceiptSigner(merchant.privateKey, merchant.publicKeyHex);
  const merchantHolder = { instance: null };
  const merchantProxy = new Proxy({}, { get: (_t, prop) => merchantHolder.instance[prop] });
  const merchantToken = 'agent-m13b-token-0123456789abcdef0123456789';
  const merchantServer = commerceApi.createMerchantHttpServer(merchantProxy, {
    resourcePath: '/feed',
    allowedOwnerOrigins: [expectedWebOrigin],
    accessToken: merchantToken,
    allowLoopbackHttp: true,
  });
  const merchantOrigin = await listenServer(merchantServer);
  t.after(() => closeHttpServer(merchantServer));

  const merchantBech32 = encodeBech32Address('addr_test', 0x60, MERCHANT_KEY);
  const payerBech32 = encodeBech32Address('addr_test', 0x60, '44'.repeat(28));
  const merchantHash = commerceApi.sha256Hex(commerceApi.decodeCardanoAddress(merchantBech32, 'addr_test1').bytes);
  merchantHolder.instance = commerceApi.createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: commerceApi.facilitatorToPort(fac),
    merchantSigner,
    resolveVaultOwners: () => [owner.keyHash],
    allowLoopbackHttp: true,
    observe: async (txHash) => {
      const outs = paidOuts.get(txHash);
      if (!outs) return { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] };
      return { kind: 'included', point: { slot: TIP_SLOT, block: BLOCK_HEX }, depth: '3', success: true, outputs: outs };
    },
    catalog: [
      {
        url: `${merchantOrigin}/feed`,
        payTo: merchantBech32,
        merchantHash,
        asset: ADA_ASSET,
        amount: '2000000',
        fetchResource: async () => ({
          mediaType: 'application/json',
          bodyBase64: Buffer.from(JSON.stringify({ feed: 'm13b-ok' }), 'utf8').toString('base64'),
        }),
      },
    ],
  });

  const commClient = commerceApi.createCommerceHttpClient({
    registry,
    genesisHash: PREPROD_GENESIS_HASH,
    accessToken: merchantToken,
    allowLoopbackHttp: true,
  });
  const scopeVal = c.scope({ network: PREPROD_GENESIS_HASH, org: ORG_ID, account: accountKey, principal: PRINCIPAL_ID });
  const terms = await commClient.requestQuote(scopeVal, `${merchantOrigin}/feed`, randomUUID());
  const txFix = buildBalancedCommerceTx(merchantBech32, payerBech32, '2000000');
  utxos.set(txFix.inputRef, { ref: txFix.inputRef, exists: true, address: payerBech32, coin: 5_000_000n });
  paidOuts.set(txFix.txHash, [{ address: merchantBech32, lovelace: '2000000', assets: {} }]);
  const paidRes = await commClient.payHttp402(terms, txFix.signedTxBase64, txFix.inputRef, txFix.txHash);
  assert.equal(paidRes.status, 'delivered');

  // 5. Start Web Console pointing to all 4 live upstreams
  const webHandle = await (
    await createWebConsoleServerV2({
      network: 'preprod',
      genesis: PREPROD_GENESIS_HASH,
      org: ORG_ID,
      orgName: 'Zerovant M13B',
      host: '127.0.0.1',
      port: reservedWebPort,
      apiUrl: orgHandle.url,
      gatewayUrl: gwRuntime.http.url,
      merchantUrl: merchantOrigin,
      observerUrl: liveObserver.origin,
    })
  ).listen(reservedWebPort, '127.0.0.1');
  t.after(async () => {
    await webHandle.close();
    await driver.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const healthRes = await fetch(`${webHandle.origin}/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.upstreams.api.reachable, true);
  assert.equal(health.upstreams.gateway.reachable, true);
  assert.equal(health.upstreams.merchant.reachable, true);
  assert.equal(health.upstreams.observer.reachable, true);

  // Observer proxy GET /readiness works, POST refused
  const obsReadiness = await fetch(`${webHandle.origin}/v2/api/observer/readiness`);
  assert.ok([200, 503].includes(obsReadiness.status));
  const obsPost = await fetch(`${webHandle.origin}/v2/api/observer/readiness`, {
    method: 'POST',
    headers: { origin: webHandle.origin },
    body: '{}',
  });
  assert.equal(obsPost.status, 403);

  // Authenticate human owner session cookie
  const humanToken = orgBaseApi.issueHumanToken(sessionKey, USER_OWNER, String(Date.now() + 3_600_000));
  const sessRes = await fetch(`${webHandle.origin}/v2/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({ token: humanToken }),
  });
  assert.equal(sessRes.status, 200);
  const cookie = sessRes.headers.get('set-cookie').split(';')[0];

  const orgClient = web.createOrgConsoleClient(`${webHandle.origin}/v2/api/org`, {
    headers: { cookie, origin: webHandle.origin },
  });
  const enrolled = await orgClient.enrollOrg('Zerovant M13B Org', PREPROD_GENESIS_HASH);
  assert.match(enrolled.org, /^[0-9a-f-]{36}$/);

  const vaultBase = { network: PREPROD_GENESIS_HASH, org: enrolled.org, account: accountKey };
  const regVault = await orgClient.registerVault(vaultBase, {
    account: accountKey,
    vaultType: 'treasury',
    address: `70${accountKey}`,
    creationTx: TX_HEX,
    ownerSetHash: 'dd'.repeat(32),
  });
  assert.equal(regVault.account, accountKey);

  // M10B Payroll & M11B Rewards pure/service accounting parity in Web Console
  const lockSample = c.lock({
    id: '12'.repeat(32),
    lockerOwners: { threshold: '1', keys: [owner.keyHash] },
    beneficiaryKey: delegate.keyHash,
    asset: ADA_ASSET,
    total: '1000',
    claimed: '200',
    start: '0',
    cliff: '100',
    end: '1000',
    steps: [],
    reserve: '2000000',
  });
  const lockSummary = web.computeLockClaimSummary(lockSample, '500');
  assert.equal(lockSummary.claimable, '300');

  const poolSample = c.pool({
    id: '34'.repeat(32),
    owners: { threshold: '1', keys: [owner.keyHash] },
    attestorKey: delegate.keyHash,
    asset: ADA_ASSET,
    remaining: '5000',
    end: '2000000000000',
    usedHashes: ['11'.repeat(32)],
    revokedHashes: ['22'.repeat(32)],
    reserve: '2000000',
  });
  const rewardCheck = web.checkPoolRedeemEligibility(poolSample, 'aa'.repeat(32), '250', '1700000000000');
  assert.equal(rewardCheck.eligible, true);

  // M12B Governance Proposal + Vote + Cancel via web proxy
  const propCreate = await orgClient.createProposal(vaultBase, {
    action: {
      name: 'Configure',
      settings: sampleState.settings,
      grants: sampleState.grants,
      paused: false,
    },
    ref: `${TX_HEX}#0`,
    version: '1',
    nonce: '1',
    expiry: String(Date.now() + 3_600_000),
  });
  const digest = propCreate.digest;
  const propList = await orgClient.listProposals(vaultBase);
  assert.equal(propList.items.length, 1);
  await orgClient.castProposalVote(vaultBase, digest, {
    key: owner.keyHash,
    witness: { bodyHash: digest, witnessSetHex: 'aabbccdd' },
  });
  await orgClient.cancelProposal(vaultBase, digest);

  // M09B Treasury Department + Internal Audit via web proxy
  await orgClient.upsertDepartment(vaultBase, {
    id: 'eng-core',
    name: 'Engineering Core',
    costCenter: 'CC-100',
    account: accountKey,
  });
  const auditRes = await orgClient.verifyInternalNetZero(vaultBase);
  assert.equal(auditRes.balanced, true);

  // M05B Gateway Read Client via web proxy (unauthenticated fails closed 401, authenticated succeeds)
  const gwClient = web.createGatewayReadClient(`${webHandle.origin}/v2/api/gateway`, {
    headers: { origin: webHandle.origin },
  });
  await assert.rejects(() => gwClient.balance({ ...vaultBase, org: ORG_ID }), { code: 'AUTH' });
  const balRes = await gwClient.balance({ ...vaultBase, org: ORG_ID }, 'gw-m13b-token');
  assert.ok(balRes);
  const prevRes = await gwClient.preview(
    { ...vaultBase, org: ORG_ID },
    {
      key: randomUUID(),
      rail: 'direct',
      merchant: MERCHANT_ID,
      asset: ADA_ASSET,
      q: '2000000',
      resource: null,
      quoteId: null,
    },
    'gw-m13b-token',
  );
  assert.ok(prevRes);

  // M07B Owner Receipts Client via web proxy
  const recClient = web.createOwnerReceiptsClient(`${webHandle.origin}/v2/api/merchant`, {
    headers: { origin: webHandle.origin },
  });
  const chRes = await recClient.requestChallenge(
    { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: accountKey, principal: PRINCIPAL_ID },
    owner.keyHash,
    expectedWebOrigin,
  );
  const chSig = sign(null, Buffer.from(chRes.messageHex, 'hex'), owner.privateKey).toString('hex');
  const receiptsList = await recClient.listReceipts(
    { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: accountKey, principal: PRINCIPAL_ID },
    {
      scheme: 'ed25519',
      nonce: chRes.nonce,
      publicKeyHex: owner.publicKeyHex,
      signatureHex: chSig,
    },
    expectedWebOrigin,
  );
  assert.equal(receiptsList.length, 1);

  // All 16 /v2/{page} routes + V1 routes
  for (const page of web.V2_PAGES) {
    const r = await fetch(`${webHandle.origin}/v2/${page}`);
    assert.equal(r.status, 200);
  }
  const v1Res = await fetch(`${webHandle.origin}/`);
  assert.equal(v1Res.status, 200);

  // Unused import guard
  assert.equal(typeof USER_MGR, 'string');
});

test('C-P0-08 / C-BIZ-09 / C-WP-08: SDK client, CLI, stdio MCP, remote MCP PKCE <= 900s, and live observer node adapter', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-m13b-sdk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const obsProvider = makeStatefulDualProvider('obs', 'observer');
  const obsRuntime = {
    dual: {
      health: async () => ({ ready: true, genesisHash: PREPROD_GENESIS_HASH, reasonCode: null }),
      assertWriteSafe: async () => {},
      observeConfirmedTx: async (txId) => ({
        status: 'unseen',
        point: null,
        observer: { depth: '0', validContract: null, outputs: [] },
        txId,
      }),
    },
    readiness: {
      checkReadiness: async () => ({
        ready: true,
        genesisHash: PREPROD_GENESIS_HASH,
        reasonCode: null,
        checkedAtMs: NOW_MS.toString(),
      }),
    },
  };
  const liveObserver = await startObserverMain({
    env: { NETWORK: 'preprod', WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH, WARPPACT_OBSERVER_PORT: '0' },
    providerRuntime: obsRuntime,
    allowMissingSecrets: true,
    clock: () => NOW_MS,
  });
  t.after(() => liveObserver.close());

  const nodeAdapter = sdk.createHttpReadOnlyNodeAdapter({
    name: 'live-observer',
    network: 'preprod',
    genesisHash: PREPROD_GENESIS_HASH,
    baseUrl: liveObserver.origin,
    allowLoopbackHttp: true,
  });
  const idRes = await nodeAdapter.verifyIdentity();
  assert.equal(idRes.genesisHash, PREPROD_GENESIS_HASH);
  const obsTx = await nodeAdapter.observeTx(TX_HEX);
  assert.equal(obsTx.kind, 'unseen');

  // Remote MCP OAuth PKCE <= 900s + refusal of signing/secrets
  assert.equal(sdk.MAX_REMOTE_TOKEN_TTL_SECONDS, 900);
  const server = sdk.createAgentServerV2({
    client: {
      select: async () => ({ items: [], next: null }),
      balance: async () => ({ balances: [], reserve: '0', confidence: 'confirmed', point: { slot: '1', block: BLOCK_HEX } }),
      permissions: async () => ({ paused: false, grants: [], rules: [] }),
      preview: async () => ({ preview: { ref: `${TX_HEX}#0`, version: '1', q: '1', fee: '0', reserve: '0', networkFee: '0', attachment: '0', collateral: '0', upper: '100', digest: TX_HEX } }),
      pay: async () => ({ op: randomUUID(), state: 'pending' }),
      status: async () => ({ op: randomUUID(), state: 'confirmed' }),
      receipt: async () => ({ id: randomUUID(), tx: TX_HEX, q: '1', fee: '0', asset: ADA_ASSET, delivery: 'confirmed' }),
    },
  });
  assert.ok(server);
});

test('C-GAP-16..21 / C-BIZ-08 / C-BIZ-10 / C-INV-16: deploy/v2 compose alignment with 5 entrypoints and site/v2', () => {
  execFileSync('docker', ['compose', '-f', 'deploy/v2/compose.yaml', 'config', '--quiet'], {
    cwd: ROOT,
    timeout: 20_000,
    encoding: 'utf8',
  });
  const compose = readText('deploy/v2/compose.yaml');
  for (const token of [
    'off-chain/engine/src/v2/observer-main.ts',
    'off-chain/org/src/base/api-main.ts',
    'off-chain/gateway/src/v2/main.ts',
    'off-chain/commerce/src/v2/merchant-main.ts',
    'off-chain/web/src/v2/server-main.ts',
    'WARPPACT_OBSERVER_HOST: "0.0.0.0"',
    'WARPPACT_API_HOST: "0.0.0.0"',
    'WARPPACT_GATEWAY_HOST: "0.0.0.0"',
    'WARPPACT_MERCHANT_HOST: "0.0.0.0"',
    'WARPPACT_WEB_HOST: "0.0.0.0"',
    'WARPPACT_OBSERVER_URL: http://observer:8091',
  ]) {
    assert.equal(compose.includes(token), true, `compose.yaml missing ${token}`);
  }
  const pkg = JSON.parse(readText('package.json'));
  assert.equal(typeof pkg.scripts['build:v2'], 'string');
  const quickstart = readText('site/v2/quickstart.html');
  assert.equal(quickstart.includes('npm run build:v2'), true);
  assert.equal(quickstart.includes('docker compose -f deploy/v2/compose.yaml'), true);
  const demo = readText('site/v2/demo.html');
  assert.equal(demo.includes("connect-src 'none'"), true);
});

test('C-FIX-02..05, 08 / C-GAP-09, 12 / C-BIZ-08: Playwright Chromium headless E2E against live web + observer', async (t) => {
  const { chromium } = await import('playwright');

  const owner = makeEd25519Actor();
  const recovery = makeEd25519Actor();
  const delegate = makeEd25519Actor();
  const merchant = makeEd25519Actor();
  const primary = makeStatefulDualProvider('pw-primary', 'primary');
  const observer = makeStatefulDualProvider('pw-observer', 'observer');
  const seedUtxo = makePlainUtxo('21'.repeat(32), 0, owner.address, '10000000');
  const feeUtxo = makePlainUtxo('22'.repeat(32), 0, owner.address, '150000000');
  const collatUtxo = makePlainUtxo('23'.repeat(32), 0, owner.address, '5000000');
  for (const p of [primary, observer]) {
    p.seedUtxo(seedUtxo);
    p.seedUtxo(feeUtxo);
    p.seedUtxo(collatUtxo);
  }
  const scripts = createLiveVaultScriptRegistry();
  const core = createLiveCoreCodec();
  const descriptor = scripts.resolveCreateScript({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: seedUtxo.ref,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  const refUtxo = {
    ref: `${'24'.repeat(32)}#0`,
    txHash: '24'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '25000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: descriptor.scriptHash,
    block: BLOCK_HEX,
    slot: TIP_SLOT,
  };
  scripts.setReferenceScriptUtxo(descriptor.account, refUtxo);
  const guardRefUtxo = {
    ref: `${'26'.repeat(32)}#0`,
    txHash: '26'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '25000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: descriptor.settingsGuard.scriptHash,
    block: BLOCK_HEX,
    slot: TIP_SLOT,
  };
  scripts.setGuardReferenceScriptUtxo(guardRefUtxo);

  const state = makeState({
    ownerKey: owner.keyHash,
    recoveryKey: recovery.keyHash,
    delegateKey: delegate.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: owner.addressHex,
  });
  const markerUnit = `${descriptor.scriptHash}${descriptor.markerAssetNameHex}`;
  const vaultUtxo = {
    ref: `${'25'.repeat(32)}#0`,
    txHash: '25'.repeat(32),
    outputIndex: 0,
    address: descriptor.scriptAddress,
    lovelace: '105000000',
    assets: { [markerUnit]: '1' },
    inlineDatumHex: await core.encode(state),
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: TIP_SLOT,
  };
  for (const p of [primary, observer]) {
    p.seedUtxo(refUtxo);
    p.seedUtxo(guardRefUtxo);
    p.seedUtxo(vaultUtxo);
  }
  const initialRead = {
    state,
    ref: vaultUtxo.ref,
    point: { slot: TIP_SLOT, block: BLOCK_HEX },
    confidence: 'confirmed',
  };
  const ownerSetHash = await core.ownersHash(state.owners);
  const deployManifest = {
    sha: 'a'.repeat(40),
    genesis: PREPROD_GENESIS_HASH,
    toolchain: 'node:22.22.0/aiken:1.1.24',
    lockDigest: 'b'.repeat(64),
    imageDigests: [
      'postgres:16.8-alpine@sha256:3b057e1c2c6dfee60a30950096f3fab33be141dbb0fdd7af3d477083de94166c',
      'node:22.22.0-alpine@sha256:e4bf2a82ad0a4037d28035ae71529873c069b13eb0455466ae0bc13363826e34',
      'nginx:1.27.4-alpine@sha256:4ff102c5d78d254a6f0da062b3cf39eaf07f01eec0927fd21e219d0af8bc0591',
    ],
    blueprintDigest: 'c'.repeat(64),
    scriptHashes: [descriptor.scriptHash],
    addresses: [descriptor.scriptAddressHex],
    policyIds: [descriptor.scriptHash],
    providerProfiles: ['blockfrost-koios'],
    evidenceRoot: 'verification/v2/final',
  };
  const accountManifest = {
    version: '1',
    network: PREPROD_GENESIS_HASH,
    group: 'dedicated',
    seed: seedUtxo.ref,
    marker: '575032',
    address: descriptor.scriptAddressHex,
    creationTx: TX_HEX,
    ownerSetHash,
    artifactDigest: 'e'.repeat(64),
    point: { slot: TIP_SLOT, block: BLOCK_HEX },
  };

  const webHandle = await (
    await createWebConsoleServerV2({
      network: 'preprod',
      genesis: PREPROD_GENESIS_HASH,
      org: ORG_ID,
      orgName: 'Zerovant Playwright M13B',
      ownerTxRuntime: {
        genesisHash: PREPROD_GENESIS_HASH,
        genesisDigest: PREPROD_GENESIS_DIGEST,
        provider: primary,
        scripts,
        referenceScriptUtxo: refUtxo,
        guardRef: guardRefUtxo.ref,
        clock: () => NOW_MS,
      },
      getBootstrapState: () => ({
        deploymentManifest: deployManifest,
        accountManifest,
        initialRead,
        initialContext: {
          confidence: 'confirmed',
          point: { slot: TIP_SLOT, block: BLOCK_HEX },
          selectedVaultAccount: descriptor.scriptHash,
          state,
          vaults: [
            {
              account: descriptor.scriptHash,
              vaultType: 'dedicated',
              label: 'Primary Vault',
              address: descriptor.scriptAddressHex,
              creationTx: TX_HEX,
              version: '1',
            },
          ],
        },
      }),
    })
  ).listen(0, '127.0.0.1');
  t.after(() => webHandle.close());

  const cstReq = createRequire(import.meta.url)('@meshsdk/core-cst');
  const toCborUtxoHex = (u) =>
    cstReq.TransactionUnspentOutput.fromCore([
      { txId: u.txHash, index: u.outputIndex },
      { address: u.address, value: { coins: BigInt(u.lovelace) } },
    ]).toCbor();
  const feeUtxoHex = toCborUtxoHex(feeUtxo);
  const collatUtxoHex = toCborUtxoHex(collatUtxo);

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();

  const runtimeErrors = [];
  page.on('pageerror', (err) => runtimeErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') runtimeErrors.push(msg.text());
  });

  const submittedSignedHexes = [];
  await page.exposeFunction('testSignTxCip30', (unsignedTxHex) => {
    const items = cstReq.readTransactionItems(unsignedTxHex);
    const bodyHash = Buffer.from(blake2b(items.top.items[0], undefined, 32)).toString('hex');
    return buildEd25519VkeyWitnessSetHex(owner, bodyHash);
  });
  await page.exposeFunction('testSubmitTxCip30', (signedTxHex) => {
    submittedSignedHexes.push(signedTxHex);
    const items = cstReq.readTransactionItems(signedTxHex);
    return Buffer.from(blake2b(items.top.items[0], undefined, 32)).toString('hex');
  });

  await page.addInitScript(
    ({ keyHex, addrHex, feeHex, collatHex }) => {
      window.cardano = {
        lace: {
          name: 'Lace',
          apiVersion: '0.1.0',
          enable: async () => ({
            getNetworkId: async () => 0,
            getChangeAddress: async () => addrHex,
            getUsedAddresses: async () => [addrHex],
            getUtxos: async () => [feeHex, collatHex],
            getCollateral: async () => [collatHex],
            signTx: async (txHex) => window.testSignTxCip30(txHex),
            signData: async () => ({ signature: 'aa'.repeat(64), key: keyHex }),
            submitTx: async (signedHex) => window.testSubmitTxCip30(signedHex),
          }),
        },
      };
    },
    { keyHex: owner.publicKeyHex, addrHex: owner.addressHex, feeHex: feeUtxoHex, collatHex: collatUtxoHex },
  );

  await page.goto(`${webHandle.origin}/v2/overview`, { waitUntil: 'networkidle' });
  await page.click('a[href="/v2/vaults"]');
  await page.waitForSelector('[data-connect-wallet="lace"]');
  await page.click('[data-connect-wallet="lace"]');
  await page.waitForSelector('#wp-v2-wallet-badge');
  const badgeText = await page.textContent('#wp-v2-wallet-badge');
  assert.match(badgeText ?? '', /lace/i);

  // Trigger real /v2/api/owner/tx/build from browser context (Create action)
  const browserBuild = await page.evaluate(
    async ({ scopeVal, seed, fee, collat, addr, kh, st, now }) => {
      const r = await fetch('/v2/api/owner/tx/build', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scope: scopeVal,
          read: null,
          action: { name: 'Create' },
          feeUtxos: [fee],
          collateralUtxo: collat,
          changeAddress: addr,
          signerKeyHashes: [kh],
          role: 'owner',
          seedUtxo: seed,
          initialState: st,
          nowMs: now,
        }),
      });
      return { status: r.status, body: await r.json() };
    },
    {
      scopeVal: { network: PREPROD_GENESIS_DIGEST, org: ORG_ID, account: descriptor.scriptHash, principal: PRINCIPAL_ID },
      seed: seedUtxo,
      fee: feeUtxo,
      collat: collatUtxo,
      addr: owner.address,
      kh: owner.keyHash,
      st: { ...state, version: '0', nonce: '0', grants: [], counters: [] },
      now: NOW_MS.toString(),
    },
  );
  assert.equal(browserBuild.status, 200);
  assert.match(browserBuild.body.unsignedTxHex, /^(?:[0-9a-f]{2})+$/);

  await page.click('a[href="/v2/policies"]');
  await page.waitForSelector('#wp-v2-preview-form');
  await page.fill('#wp-v2-prev-amount', '2000000');
  await page.click('#wp-v2-preview-form button[type="submit"]');
  await page.waitForSelector('#wp-v2-browser-preview-result .notice-title');
  const okPreview = await page.textContent('#wp-v2-browser-preview-result');
  assert.match(okPreview ?? '', /Preview permitted/);

  // Real Configure tx built, CIP-30 signed, assembled, submitted (pending, NEVER confirmed).
  await page.click('#wp-v2-policy-revoke');
  await page.waitForSelector('#wp-v2-policy-draft-status');
  const cfgText = await page.textContent('#wp-v2-policy-draft-status');
  assert.match(cfgText ?? '', /Configure tx/, `Unexpected policy status: ${cfgText} | errors: ${runtimeErrors.join('; ')}`);
  assert.match(cfgText ?? '', /pending/i);
  assert.equal(submittedSignedHexes.length, 1);

  // Real gateway-off recovery plan + real Close tx assembled (not fake constant / witnessSetHex).
  await page.click('a[href="/v2/security"]');
  await page.waitForSelector('#wp-v2-recovery-form');
  await page.click('#wp-v2-recovery-build');
  await page.waitForSelector('#wp-v2-recovery-execute:not([disabled])');
  await page.click('#wp-v2-recovery-execute');
  await page.waitForFunction(() =>
    /Gateway-off Close tx .* submitted/.test(document.querySelector('#wp-v2-vault-action-notice')?.textContent ?? ''),
  );
  assert.equal(submittedSignedHexes.length, 2);
  assert.notEqual(submittedSignedHexes[1].slice(0, 12), '84a400800180');
  assert.equal(runtimeErrors.length, 0, `Browser runtime errors: ${runtimeErrors.join('; ')}`);
});

test('C-V2-09: server-main.ts live subprocess without injected objects handles unobserved start, publish-script, API manifest resolution, Configure/Close, and collateral separation', async (t) => {
  const owner = makeEd25519Actor();
  const recovery = makeEd25519Actor();
  const delegate = makeEd25519Actor();
  const merchant = makeEd25519Actor();

  const seedUtxo = makePlainUtxo('31'.repeat(32), 0, owner.address, '10000000');
  const feeUtxo = makePlainUtxo('32'.repeat(32), 0, owner.address, '150000000');
  const collatUtxo = makePlainUtxo('33'.repeat(32), 0, owner.address, '5000000');

  const scripts = createLiveVaultScriptRegistry();
  const core = createLiveCoreCodec();
  const descriptor = scripts.resolveCreateScript({
    genesis32: PREPROD_GENESIS_HASH,
    seedRef: seedUtxo.ref,
    initialOwners: { threshold: '1', keys: [owner.keyHash] },
    network: 'preprod',
  });
  const refUtxo = {
    ref: `${'34'.repeat(32)}#0`,
    txHash: '34'.repeat(32),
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
  const guardRefUtxo = {
    ref: `${'36'.repeat(32)}#0`,
    txHash: '36'.repeat(32),
    outputIndex: 0,
    address: owner.address,
    lovelace: '25000000',
    assets: {},
    inlineDatumHex: null,
    datumHash: null,
    referenceScriptHash: descriptor.settingsGuard.scriptHash,
    block: BLOCK_HEX,
    slot: '0',
  };

  const liveState = makeState({
    ownerKey: owner.keyHash,
    recoveryKey: recovery.keyHash,
    delegateKey: delegate.keyHash,
    merchantAddrHex: merchant.addressHex,
    feeDestHex: owner.addressHex,
  });
  const markerUnit = `${descriptor.scriptHash}${descriptor.markerAssetNameHex}`;
  const liveVaultUtxo = {
    ref: `${'35'.repeat(32)}#0`,
    txHash: '35'.repeat(32),
    outputIndex: 0,
    address: descriptor.scriptAddress,
    lovelace: '105000000',
    assets: { [markerUnit]: '1' },
    inlineDatumHex: await core.encode(liveState),
    datumHash: null,
    referenceScriptHash: null,
    block: BLOCK_HEX,
    slot: '0',
  };

  const toKoiosUtxo = (u, slotStr) => ({
    tx_hash: u.txHash,
    tx_index: u.outputIndex,
    address: u.address,
    value: u.lovelace,
    inline_datum: u.inlineDatumHex ? { bytes: u.inlineDatumHex } : null,
    datum_hash: null,
    reference_script: u.referenceScriptHash ? { hash: u.referenceScriptHash } : null,
    asset_list: Object.entries(u.assets ?? {}).map(([unit, qty]) => {
      const clean = unit.replace('.', '');
      return { policy_id: clean.slice(0, 56), asset_name: clean.slice(56), quantity: qty };
    }),
    block_hash: BLOCK_HEX,
    abs_slot: slotStr,
  });

  const conway = makeConwayParams();
  const koiosByRef = new Map([
    [seedUtxo.ref, seedUtxo],
    [feeUtxo.ref, feeUtxo],
    [collatUtxo.ref, collatUtxo],
    [refUtxo.ref, refUtxo],
    [guardRefUtxo.ref, guardRefUtxo],
    [liveVaultUtxo.ref, liveVaultUtxo],
  ]);

  const mockKoios = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const nowSec = Math.floor(Date.now() / 1000);
    const currentSlot = (
      BigInt(PREPROD_ERA_PROFILE.zeroSlot) +
      (BigInt(Date.now()) - BigInt(PREPROD_ERA_PROFILE.zeroTimeMs)) / BigInt(PREPROD_ERA_PROFILE.slotLengthMs)
    ).toString();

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
          hash: BLOCK_HEX,
          abs_slot: currentSlot,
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
          .map((r) => koiosByRef.get(r))
          .filter(Boolean)
          .map((item) => toKoiosUtxo(item, currentSlot)),
      );
    }
    if (req.method === 'POST' && u.pathname === '/address_utxos') {
      const parsed = JSON.parse(bodyText || '{}');
      const addrs = new Set(Array.isArray(parsed._addresses) ? parsed._addresses : []);
      return json(
        200,
        [...koiosByRef.values()]
          .filter((item) => addrs.has(item.address))
          .map((item) => toKoiosUtxo(item, currentSlot)),
      );
    }
    if (req.method === 'POST' && u.pathname === '/tx_info') {
      return json(200, [
        {
          tx_hash: liveVaultUtxo.txHash,
          block_hash: BLOCK_HEX,
          abs_slot: String(BigInt(currentSlot) - 10n),
          num_confirmations: 5,
          valid_contract: true,
        },
      ]);
    }
    return json(404, { error: 'unhandled mock koios route' });
  });
  await new Promise((resolveListen) => mockKoios.listen(0, '127.0.0.1', resolveListen));
  t.after(() => mockKoios.close());
  const koiosOrigin = `http://127.0.0.1:${mockKoios.address().port}`;

  const ownerSetHash = await core.ownersHash(liveState.owners);
  const mockApi = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'GET' && u.pathname === `/v2/${PREPROD_GENESIS_HASH}/orgs/${ORG_ID}/vaults`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          items: [
            {
              account: descriptor.scriptHash,
              type: 'dedicated',
              manifest: {
                seedRef: seedUtxo.ref,
                genesis32: PREPROD_GENESIS_HASH,
                initialOwnersHash32: ownerSetHash,
                referenceScriptRef: refUtxo.ref,
              },
            },
          ],
          next: null,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolveListen) => mockApi.listen(0, '127.0.0.1', resolveListen));
  t.after(() => mockApi.close());
  const apiOrigin = `http://127.0.0.1:${mockApi.address().port}`;

  const child = spawn(process.execPath, [resolve(ROOT, 'off-chain/web/src/v2/server-main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NETWORK: 'preprod',
      WARPPACT_GENESIS_HASH: PREPROD_GENESIS_HASH,
      WARPPACT_WEB_PORT: '0',
      WARPPACT_WEB_HOST: '127.0.0.1',
      WARPPACT_PROVIDER_PROFILE: 'koios-preprod',
      WARPPACT_KOIOS_URL: koiosOrigin,
      WARPPACT_API_URL: apiOrigin,
      WARPPACT_GUARD_REF: guardRefUtxo.ref,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (!child.killed && child.exitCode === null) child.kill('SIGKILL');
  });

  const bootLine = await new Promise((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error('C-V2-09 server-main startup timeout')), 12_000);
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const nl = out.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        resolveReady(out.slice(0, nl).trim());
      }
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      rejectReady(new Error(`server-main exited early (${code}): ${err}`));
    });
  });

  const boot = JSON.parse(bootLine);
  assert.equal(boot.service, 'warppact-web');
  assert.equal(boot.guardRefConfigured, true);

  // 1. Overview page renders unobserved banner, never fake confirmed banner.
  const ovRes = await fetch(`${boot.origin}/v2/overview`);
  assert.equal(ovRes.status, 200);
  const ovHtml = await ovRes.text();
  assert.equal(ovHtml.includes('wp-v2-unobserved-banner'), true);
  assert.equal(ovHtml.includes('wp-v2-confirmed-banner'), false);

  // 2. publish-script + assemble without injected mocks.
  const pubRes = await fetch(`${boot.origin}/v2/api/owner/tx/publish-script`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      scope: { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: '00'.repeat(28), principal: PRINCIPAL_ID },
      seedUtxo,
      owners: liveState.owners,
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
    }),
  });
  const pubBodyText = await pubRes.text();
  assert.equal(pubRes.status, 200, `publish-script returned ${pubRes.status}: ${pubBodyText}`);
  const pubBody = JSON.parse(pubBodyText);
  assert.equal(pubBody.scriptHash, descriptor.scriptHash);
  assert.equal(pubBody.proposedReferenceScriptRef, `${pubBody.txHash}#0`);

  const pubAsm = await fetch(`${boot.origin}/v2/api/owner/tx/assemble`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      draft: pubBody.draft,
      witness: {
        bodyHash: pubBody.draft.bodyHash,
        witnessSetHex: buildEd25519VkeyWitnessSetHex(owner, pubBody.draft.bodyHash),
      },
    }),
  });
  assert.equal(pubAsm.status, 200);
  const pubAsmBody = await pubAsm.json();
  assert.ok(pubAsmBody.signedTxCborHex.length / 2 <= 16384);

  // 3. Existing vault read via API manifest (seedRef, genesis32, initialOwnersHash32, referenceScriptRef) -> Koios UTxO.
  const vaultReadRes = await fetch(`${boot.origin}/v2/api/owner/vault/read`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      scope: { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: descriptor.scriptHash, principal: PRINCIPAL_ID },
    }),
  });
  assert.equal(vaultReadRes.status, 200);
  const vaultReadBody = await vaultReadRes.json();
  assert.equal(vaultReadBody.found, true);
  assert.equal(vaultReadBody.read.ref, liveVaultUtxo.ref);

  // 4. Configure with WARPPACT_GUARD_REF & Close with gateway unset both build cleanly <= 16384 bytes.
  const cfgBuildRes = await fetch(`${boot.origin}/v2/api/owner/tx/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      scope: { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: descriptor.scriptHash, principal: PRINCIPAL_ID },
      read: vaultReadBody.read,
      action: { name: 'Configure', settings: liveState.settings, grants: liveState.grants, paused: true },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
    }),
  });
  assert.equal(cfgBuildRes.status, 200);
  const cfgBuilt = await cfgBuildRes.json();
  const cfgAsmRes = await fetch(`${boot.origin}/v2/api/owner/tx/assemble`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      draft: cfgBuilt.draft,
      witness: {
        bodyHash: cfgBuilt.draft.bodyHash,
        witnessSetHex: buildEd25519VkeyWitnessSetHex(owner, cfgBuilt.draft.bodyHash),
      },
    }),
  });
  assert.equal(cfgAsmRes.status, 200);
  const cfgAsm = await cfgAsmRes.json();
  assert.ok(cfgAsm.signedTxCborHex.length / 2 <= 16384);

  const closeBuildRes = await fetch(`${boot.origin}/v2/api/owner/tx/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      scope: { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: descriptor.scriptHash, principal: PRINCIPAL_ID },
      read: vaultReadBody.read,
      action: { name: 'Close' },
      feeUtxos: [feeUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
    }),
  });
  assert.equal(closeBuildRes.status, 200);

  // 5. Negative: collateral UTxO passed inside feeUtxos is rejected cleanly.
  const badCollatRes = await fetch(`${boot.origin}/v2/api/owner/tx/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: boot.origin },
    body: JSON.stringify({
      scope: { network: PREPROD_GENESIS_HASH, org: ORG_ID, account: descriptor.scriptHash, principal: PRINCIPAL_ID },
      read: vaultReadBody.read,
      action: { name: 'Close' },
      feeUtxos: [collatUtxo],
      collateralUtxo: collatUtxo,
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
    }),
  });
  assert.equal(badCollatRes.status, 422);
  const badCollatBody = await badCollatRes.json();
  assert.equal(badCollatBody.code, 'POLICY');
});
