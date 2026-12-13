import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as c from '../../../../../shared/v2/index.ts';
import * as commerceApi from '../../../../commerce/src/v2/index.ts';
import * as gatewayApi from '../../../../gateway/src/v2/index.ts';
import * as orgBaseApi from '../../../../org/src/base/index.ts';
import * as treasuryApi from '../../../../org/src/treasury/index.ts';
import * as web from '../index.ts';
import { createWebConsoleServerV2 } from '../server.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../../..');
const WEB_V2_DIR = resolve(HERE, '..');

const GENESIS = '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const USER_OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const PRINCIPAL_ID = '77777777-7777-4777-8777-777777777777';
const ACCOUNT_KEY = 'aa'.repeat(28);
const OWNER_KEY = 'bb'.repeat(28);
const RECOVERY_KEY = 'cc'.repeat(28);
const DELEGATE_KEY = 'dd'.repeat(28);
const GRANT_ID = '33'.repeat(32);
const REVOKED_GRANT_ID = '44'.repeat(32);
const MERCHANT_ID = '55'.repeat(32);
const MERCHANT_KEY = '77'.repeat(28);
const OWNER_ADDR = `60${OWNER_KEY}`;
const VAULT_ADDR = `70${ACCOUNT_KEY}`;
const DENIED_ADDR = `60${'88'.repeat(28)}`;
const TX_HEX = 'ab'.repeat(32);
const BLOCK_HEX = 'cd'.repeat(32);
const OP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RECEIPT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADA = { policy: '', name: '' };

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) {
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
    ...Array.from(hrp, (ch) => ch.charCodeAt(0) >>> 5),
    0,
    ...Array.from(hrp, (ch) => ch.charCodeAt(0) & 31),
  ];
  const poly = bech32Polymod([...expand, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (poly >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => BECH32_CHARSET[d]).join('')}`;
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

function encodePlainUtxoHex(txHex, index, addrHex, lovelace) {
  const inputRef = cborArr([cborBytes(Buffer.from(txHex, 'hex')), cborUint(index)]);
  const output = cborArr([cborBytes(Buffer.from(addrHex, 'hex')), cborUint(lovelace)]);
  return cborArr([inputRef, output]).toString('hex');
}

function makeEd25519Keypair() {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyHex = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
  return {
    privateKey: pair.privateKey,
    publicKeyHex,
    keyHash: commerceApi.blake2bHex(Buffer.from(publicKeyHex, 'hex'), 28),
  };
}

function buildBalancedCommerceTx(payToBech32, payerBech32, payCoin = '2000000') {
  const inputTxHex = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const inputRef = `${inputTxHex}#0`;
  const payBytes = commerceApi.decodeCardanoAddress(payToBech32, 'addr_test1').bytes;
  const payerBytes = commerceApi.decodeCardanoAddress(payerBech32, 'addr_test1').bytes;
  const outputs = [
    cborArr([cborBytes(payBytes), cborUint(payCoin)]),
    cborArr([cborBytes(payerBytes), cborUint('2800000')]),
  ];
  const entries = [
    [cborUint(0), cborArr([cborArr([cborBytes(Buffer.from(inputTxHex, 'hex')), cborUint(0)])])],
    [cborUint(1), cborArr(outputs)],
    [cborUint(2), cborUint('200000')],
    [cborUint(3), cborUint('1000')],
    [cborUint(15), cborUint(0)],
  ];
  const body = cborMap(entries);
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

function makeSampleRule(overrides = {}) {
  return {
    asset: ADA,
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

function makeSampleState(overrides = {}) {
  const rule = makeSampleRule();
  const merchantAddr = `60${MERCHANT_KEY}`;
  return c.state({
    version: '1',
    nonce: '2',
    owners: { threshold: '1', keys: [OWNER_KEY] },
    recovery: { owners: { threshold: '1', keys: [RECOVERY_KEY] }, delayMs: '604800000' },
    paused: false,
    reserve: '5000000',
    balances: [{ asset: ADA, principal: '100000000', accrued: '5000' }],
    settings: {
      vaultRules: [rule],
      merchants: [{ id: MERCHANT_ID, addressData: merchantAddr, rules: [rule] }],
      deniedAddresses: [DENIED_ADDR],
      fee: { bps: '25', destination: OWNER_ADDR, thresholdByAsset: [] },
      approvalOwners: { threshold: '1', keys: [OWNER_KEY] },
    },
    grants: [
      {
        id: GRANT_ID,
        key: DELEGATE_KEY,
        sessionKey: null,
        start: '1000',
        end: '2000000000000',
        active: true,
        rules: [rule],
      },
      {
        id: REVOKED_GRANT_ID,
        key: 'ee'.repeat(28),
        sessionKey: null,
        start: '1000',
        end: '2000000000000',
        active: false,
        rules: [rule],
      },
    ],
    counters: [
      {
        scope: '1',
        id: GRANT_ID,
        asset: ADA,
        kind: '0',
        index: '0',
        spent: '2005000',
        count: '1',
      },
    ],
    pending: null,
    ...overrides,
  });
}

function makeRead(confidence = 'confirmed', stateOverrides = {}) {
  return {
    state: makeSampleState(stateOverrides),
    ref: `${TX_HEX}#0`,
    point: { slot: '42000', block: BLOCK_HEX },
    confidence,
  };
}

function makeManifests() {
  return {
    deploymentManifest: {
      sha: 'a'.repeat(40),
      genesis: GENESIS,
      toolchain: 'node:22.22.0/aiken:1.1.24',
      lockDigest: 'b'.repeat(64),
      imageDigests: [`node:22.22.0-alpine@sha256:${'0'.repeat(64)}`],
      blueprintDigest: 'c'.repeat(64),
      scriptHashes: [ACCOUNT_KEY],
      addresses: [VAULT_ADDR],
      policyIds: [ACCOUNT_KEY],
      providerProfiles: ['koios-preprod'],
      evidenceRoot: 'verification/v2/final',
    },
    accountManifest: {
      version: '1',
      network: GENESIS,
      group: 'dedicated',
      seed: `${TX_HEX}#1`,
      marker: '575032',
      address: VAULT_ADDR,
      creationTx: TX_HEX,
      ownerSetHash: 'd'.repeat(64),
      artifactDigest: 'e'.repeat(64),
      point: { slot: '41000', block: BLOCK_HEX },
    },
  };
}

const CLEANUPS = new WeakMap();

function onCleanup(t, fn) {
  let stack = CLEANUPS.get(t);
  if (!stack) {
    stack = [];
    CLEANUPS.set(t, stack);
    t.after(async () => {
      while (stack.length > 0) {
        try {
          await stack.pop()();
        } catch {
          // ensure remaining cleanups run
        }
      }
    });
  }
  stack.push(fn);
}

async function closeHttpServer(server) {
  if (!server.listening) return;
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  await new Promise((resolveClose) => {
    server.close(() => resolveClose());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

async function listenServer(server) {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return `http://127.0.0.1:${addr.port}`;
}

test('C-V2-14: strict tsc --noEmit, NodeNext strict check, and browser bundle isolation', async () => {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npxCmd, ['tsc', '--noEmit', '--strict', '-p', 'off-chain/web/src/v2/tsconfig.json'], {
    cwd: ROOT,
    timeout: 30000,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });

  const tsFiles = readdirSync(WEB_V2_DIR)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => `off-chain/web/src/v2/${f}`);

  execFileSync(
    npxCmd,
    ['tsc', '--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--allowImportingTsExtensions', ...tsFiles],
    {
      cwd: ROOT,
      timeout: 30000,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    },
  );

  // Verify browser-main.ts bundles for browser platform without pulling node:* modules.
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
  const bundleText = Buffer.from(bundled.outputFiles[0].contents).toString('utf8');
  assert.equal(bundleText.length > 5000, true);
  assert.equal(bundleText.includes('node:http'), false);
  assert.equal(bundleText.includes('node:sqlite'), false);
});

test('C-FIX-02 / C-GAP-11 / C-P0-02: CIP-30 multi-wallet adapter, UTxO selection, and signing safety', async () => {
  const collateralUtxo = encodePlainUtxoHex('12'.repeat(32), 0, OWNER_ADDR, 5000000n);
  const spendUtxoSmall = encodePlainUtxoHex('34'.repeat(32), 1, OWNER_ADDR, 15000000n);
  const spendUtxoSeed = encodePlainUtxoHex('56'.repeat(32), 2, OWNER_ADDR, 120000000n);

  const mockCardano = {
    eternl: {
      name: 'Eternl',
      apiVersion: '0.1.0',
      enable: async () => ({
        getNetworkId: async () => 0,
        getChangeAddress: async () => OWNER_ADDR,
        getUtxos: async () => [collateralUtxo, spendUtxoSmall, spendUtxoSeed],
        getCollateral: async () => [collateralUtxo],
        signTx: async () => 'a10081825820' + '11'.repeat(32) + '5840' + '22'.repeat(64),
        submitTx: async () => TX_HEX,
        signData: async () => ({ key: 'a1'.repeat(16), signature: 'b2'.repeat(32) }),
      }),
    },
    lace: {
      name: 'Lace',
      apiVersion: '0.1.0',
      enable: async () => ({
        getNetworkId: async () => 0,
        getChangeAddress: async () => `60${RECOVERY_KEY}`,
        getUtxos: async () => [spendUtxoSmall],
        getCollateral: async () => [],
        signTx: async () => {
          throw { code: 2 };
        },
        submitTx: async () => {
          throw { code: 2 };
        },
      }),
    },
    mainnetWallet: {
      name: 'MainnetOnly',
      apiVersion: '0.1.0',
      enable: async () => ({
        getNetworkId: async () => 1,
        getChangeAddress: async () => `61${OWNER_KEY}`,
        getUtxos: async () => [],
        signTx: async () => '',
        submitTx: async () => '',
      }),
    },
    refusedWallet: {
      name: 'Refused',
      apiVersion: '0.1.0',
      enable: async () => {
        throw { code: -3 };
      },
    },
    scriptWallet: {
      name: 'ScriptAddr',
      apiVersion: '0.1.0',
      enable: async () => ({
        getNetworkId: async () => 0,
        getChangeAddress: async () => `70${OWNER_KEY}`,
        getUtxos: async () => [],
        signTx: async () => '',
        submitTx: async () => '',
      }),
    },
  };

  const wallets = web.discoverCip30Wallets(mockCardano);
  assert.equal(wallets.length, 5);

  let roster = web.emptyWalletRoster();
  const cEternl = await web.connectCip30Wallet(mockCardano, wallets.find((w) => w.key === 'eternl'), 'preprod');
  assert.equal(cEternl.kind, 'connected');
  roster = web.applyWalletConnection(roster, cEternl);

  const cLace = await web.connectCip30Wallet(mockCardano, wallets.find((w) => w.key === 'lace'), 'preprod');
  assert.equal(cLace.kind, 'connected');
  roster = web.applyWalletConnection(roster, cLace);
  assert.equal(roster.connected.length, 2);

  // Switch active wallet and match against vault owners.
  roster = web.switchActiveWallet(roster, 'eternl');
  assert.equal(web.findMatchingOwnerWallet(roster, [OWNER_KEY]).activeOwns, true);
  assert.equal(web.findMatchingOwnerWallet(roster, [RECOVERY_KEY]).activeOwns, false);
  assert.equal(web.findMatchingOwnerWallet(roster, [RECOVERY_KEY]).matchingWallet.wallet.key, 'lace');

  // Negative CIP-30 failure states: wrongNetwork, refused, unsupported script address.
  const cMainnet = await web.connectCip30Wallet(mockCardano, wallets.find((w) => w.key === 'mainnetWallet'), 'preprod');
  assert.equal(cMainnet.kind, 'wrongNetwork');
  const cRefused = await web.connectCip30Wallet(mockCardano, wallets.find((w) => w.key === 'refusedWallet'), 'preprod');
  assert.equal(cRefused.kind, 'refused');
  const cScript = await web.connectCip30Wallet(mockCardano, wallets.find((w) => w.key === 'scriptWallet'), 'preprod');
  assert.equal(cScript.kind, 'unsupported');

  // UTxO selection keeps collateral disjoint from spendable seed UTxOs.
  assert.equal(cEternl.kind, 'connected');
  const inputs = await web.selectWalletInputs(cEternl.api);
  assert.equal(inputs.collateral.length, 1);
  assert.equal(inputs.utxos.length, 2);
  assert.equal(inputs.seedRef, `${'56'.repeat(32)}#2`);
  assert.equal(inputs.seedLovelace, '120000000');

  // Signing & submit outcomes: explicit refusal vs ambiguous unknown (TxSendError 2).
  const okSign = await web.signTransactionWithCip30(cEternl.api, '84a400800180', true);
  assert.equal(okSign.ok, true);
  const declinedSign = await web.signTransactionWithCip30(cLace.api, '84a400800180', true);
  assert.equal(declinedSign.ok, false);
  assert.equal(declinedSign.code, 'DECLINED');

  const okSubmit = await web.submitTransactionWithCip30(cEternl.api, '84a400800180', TX_HEX);
  assert.equal(okSubmit.ok, true);
  const unknownSubmit = await web.submitTransactionWithCip30(cLace.api, '84a400800180', TX_HEX);
  assert.equal(unknownSubmit.ok, false);
  assert.equal(unknownSubmit.outcome, 'unknown');

  const coseProof = await web.signOwnerChallengeWithCip30(cEternl.api, OWNER_ADDR, 'abcd', '99'.repeat(32));
  assert.equal(coseProof.ok, true);
  assert.equal(coseProof.proof.scheme, 'cip30-cose');

  // Multi-vault wizard owner management & spec creation.
  let wiz = web.createWizardState(ORG_ID, GENESIS, 'eternl', [OWNER_KEY]);
  const added = web.addWizardOwnerKey(wiz, RECOVERY_KEY);
  assert.equal(added.error, null);
  wiz = added.state;
  assert.equal(wiz.ownerKeys.length, 2);
  const badSpec = web.buildVaultCreationSpec(wiz, 'bad-ref');
  assert.equal(badSpec.ok, false);
  const okSpec = web.buildVaultCreationSpec(wiz, inputs.seedRef);
  assert.equal(okSpec.ok, true);
  assert.equal(okSpec.spec.marker, '575032');
});

test('C-FIX-03 / C-FIX-04 / C-P0-04: policy counter preservation, tombstone enforcement, and expiry', () => {
  const prev = makeSampleState();

  const okUpdate = web.buildPolicyConfigureDraft(prev, {
    grantId: GRANT_ID,
    delegateKeyHash: DELEGATE_KEY,
    singleCapLovelace: '4000000',
    totalCapLovelace: '20000000',
    startMs: '1000',
    endMs: '2000000000000',
  });
  assert.equal(okUpdate.ok, true);
  assert.equal(okUpdate.check.countersPreserved, true);
  assert.equal(okUpdate.check.nextVersion, '2');
  assert.equal(okUpdate.confirmationStatus, 'pending-owner-signature');
  assert.equal(okUpdate.nextCounters[0].spent, '2005000');

  // Tombstoned revoked slot cannot be reactivated; owner key rejected as delegate; single > total rejected.
  const reactivate = web.buildPolicyConfigureDraft(prev, {
    grantId: REVOKED_GRANT_ID,
    delegateKeyHash: DELEGATE_KEY,
    singleCapLovelace: '1000000',
    totalCapLovelace: '5000000',
    startMs: '1000',
    endMs: '2000000000000',
  });
  assert.equal(reactivate.ok, false);

  const ownerAsDel = web.buildPolicyConfigureDraft(prev, {
    grantId: GRANT_ID,
    delegateKeyHash: OWNER_KEY,
    singleCapLovelace: '1000000',
    totalCapLovelace: '5000000',
    startMs: '1000',
    endMs: '2000000000000',
  });
  assert.equal(ownerAsDel.ok, false);

  const capInverted = web.buildPolicyConfigureDraft(prev, {
    grantId: GRANT_ID,
    delegateKeyHash: DELEGATE_KEY,
    singleCapLovelace: '6000000',
    totalCapLovelace: '5000000',
    startMs: '1000',
    endMs: '2000000000000',
  });
  assert.equal(capInverted.ok, false);

  // Revoke preserves counters & requires confirmation.
  const revokeDraft = web.buildGrantRevokeDraft(prev, GRANT_ID);
  assert.equal(revokeDraft.ok, true);
  assert.equal(revokeDraft.nextGrants[0].active, false);
  assert.equal(revokeDraft.nextCounters[0].spent, '2005000');

  // Expiry check without requiring transaction.
  assert.equal(web.evaluateGrantEffectiveStatus(prev.grants[0], '1500000000000'), 'confirmed-active');
  assert.equal(web.evaluateGrantEffectiveStatus(prev.grants[0], '2000000000000'), 'confirmed-expired');
  assert.equal(web.evaluateGrantEffectiveStatus(prev.grants[1], '1500000000000'), 'confirmed-revoked');
});

test('C-FIX-02 / C-FIX-05 / C-FIX-06 / C-FIX-08 / C-GAP-10 / C-WP-08 / C-INV-16: live HTTP web server + real M08B/M05/M07 integration & gateway-off recovery', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'wp-m13-web-int-'));
  onCleanup(t, () => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  // 1. Start real M08B + M09-prep Org & Treasury HTTP Server.
  const driver = orgBaseApi.createSqlitePgDriver({ path: join(tempDir, 'org.sqlite') });
  const pepper = Buffer.from('51'.repeat(32), 'hex');
  const cursorKey = Buffer.from('62'.repeat(32), 'hex');
  const sessionKey = Buffer.from('73'.repeat(32), 'hex');
  const orgServer = treasuryApi.createTreasuryHttpServer({
    db: driver,
    credentialPepper: pepper,
    cursorKey,
    sessionKey,
  });
  const orgHandle = await orgServer.listen(0, '127.0.0.1');
  onCleanup(t, async () => {
    await orgHandle.close();
    await driver.close();
  });

  // 2. Start real M05-prep Gateway Runtime (we will close it mid-test for gateway-off recovery).
  const gwDir = join(tempDir, 'gateway');
  const gwRuntime = await gatewayApi.createGatewayRuntimeV2({
    dataDir: gwDir,
    signingMode: 'local-kms',
    allowLocalKms: true,
    sealingKey: Buffer.from('84'.repeat(32), 'hex'),
    cursorKey: Buffer.from('85'.repeat(32), 'hex'),
    engine: {
      read: async () => makeRead('confirmed'),
      build: async () => ({
        preview: c.preview({
          ref: `${TX_HEX}#0`,
          version: '1',
          q: '2000000',
          fee: '5000',
          reserve: '5000000',
          networkFee: '220000',
          attachment: '0',
          collateral: '5000000',
          upper: '120000',
          digest: '99'.repeat(32),
        }),
        bodyHex: 'a1b2c3d4',
        bodyHash: createHash('sha256').update(Buffer.from('a1b2c3d4', 'hex')).digest('hex'),
      }),
      submit: async () => TX_HEX,
      observe: async () => ({ slot: '42000', block: BLOCK_HEX }),
    },
    organization: {
      authorize: async () => makeSampleState().grants[0],
      project: async () => '1',
    },
    signers: new Map(),
    port: 0,
    host: '127.0.0.1',
  });
  let gwClosed = false;
  onCleanup(t, async () => {
    if (!gwClosed) await gwRuntime.close();
  });

  // 3. Start mock Read-Only Independent Observer HTTP server.
  let observerConfidence = 'confirmed';
  const observerHttp = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: 'read-only' }));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/read') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(makeRead(observerConfidence)));
      return;
    }
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'SCOPE', op: null, retryable: false }));
  });
  const observerOrigin = await listenServer(observerHttp);
  onCleanup(t, () => closeHttpServer(observerHttp));

  // 4. Start real M07-prep Commerce Merchant HTTP Server (created after web origin known, so use dynamic origin check).
  const ownerA = makeEd25519Keypair();
  const merchantSignerKp = makeEd25519Keypair();
  const merchantSigner = commerceApi.createMerchantReceiptSigner(
    merchantSignerKp.privateKey,
    merchantSignerKp.publicKeyHex,
  );
  const registry = commerceApi.createPreprodRegistry(GENESIS);
  const fStore = commerceApi.openFacilitatorStore(join(tempDir, 'fac.sqlite'));
  const mStore = commerceApi.openMerchantStore(join(tempDir, 'merch.sqlite'));
  onCleanup(t, () => {
    fStore.close();
    mStore.close();
  });

  const utxos = new Map();
  const paidOuts = new Map();
  const fac = commerceApi.createSelfHostedFacilitator({
    registry,
    genesisHash: GENESIS,
    allowLoopbackHttp: true,
    store: fStore,
    ledger: {
      getUtxo: async (ref) => utxos.get(ref) ?? { ref, exists: false },
      getProtocolParameters: async () => ({ minFeeA: 44n, minFeeB: 155381n }),
      getTip: async () => ({ slot: 500n, nowMs: 1_800_000_000_000n }),
      submitTransaction: async () => ({ submitted: true }),
    },
  });

  // Start Web Console first on ephemeral port so we know exact web origin for merchant allowedOwnerOrigins.
  const merchHolder = { server: null, origin: '' };
  const webPortProbe = createServer();
  const probeOrigin = await listenServer(webPortProbe);
  const reservedWebPort = Number(new URL(probeOrigin).port);
  await closeHttpServer(webPortProbe);
  const expectedWebOrigin = `http://127.0.0.1:${reservedWebPort}`;

  const merchantHolder = { instance: null };
  const merchantProxy = new Proxy({}, { get: (_t, prop) => merchantHolder.instance[prop] });
  const merchantToken = 'agent-m13-test-token-0123456789abcdef012345';
  const merchantServer = commerceApi.createMerchantHttpServer(merchantProxy, {
    resourcePath: '/feed',
    allowedOwnerOrigins: [expectedWebOrigin],
    accessToken: merchantToken,
    allowLoopbackHttp: true,
  });
  merchHolder.server = merchantServer;
  merchHolder.origin = await listenServer(merchantServer);
  onCleanup(t, () => closeHttpServer(merchantServer));

  const merchantBech32 = encodeBech32Address('addr_test', 0x60, MERCHANT_KEY);
  const payerBech32 = encodeBech32Address('addr_test', 0x60, '44'.repeat(28));
  const merchantHash = commerceApi.sha256Hex(commerceApi.decodeCardanoAddress(merchantBech32, 'addr_test1').bytes);
  const resourceBytes = Buffer.from(JSON.stringify({ report: 'v2-live' }), 'utf8');
  const resourceBlob = { mediaType: 'application/json', bodyBase64: resourceBytes.toString('base64') };

  merchantHolder.instance = commerceApi.createCommerceMerchant({
    profile: 'x402-hosted',
    merchantStore: mStore,
    registry,
    facilitator: commerceApi.facilitatorToPort(fac),
    merchantSigner,
    resolveVaultOwners: () => [ownerA.keyHash],
    allowLoopbackHttp: true,
    observe: async (txHash) => {
      const outs = paidOuts.get(txHash);
      if (!outs) return { kind: 'unseen', point: null, depth: '0', success: null, outputs: [] };
      return { kind: 'included', point: { slot: '42000', block: BLOCK_HEX }, depth: '3', success: true, outputs: outs };
    },
    catalog: [
      {
        url: `${merchHolder.origin}/feed`,
        payTo: merchantBech32,
        merchantHash,
        asset: ADA,
        amount: '2000000',
        fetchResource: async () => resourceBlob,
      },
    ],
  });

  // Seed one real settled x402 purchase for FIX-06 owner receipt retrieval.
  const commClient = commerceApi.createCommerceHttpClient({
    registry,
    genesisHash: GENESIS,
    accessToken: merchantToken,
    allowLoopbackHttp: true,
  });
  const scopeVal = c.scope({ network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY, principal: PRINCIPAL_ID });
  const terms = await commClient.requestQuote(scopeVal, `${merchHolder.origin}/feed`, randomUUID());
  const txFixture = buildBalancedCommerceTx(merchantBech32, payerBech32, '2000000');
  utxos.set(txFixture.inputRef, { ref: txFixture.inputRef, exists: true, address: payerBech32, coin: 5_000_000n });
  paidOuts.set(txFixture.txHash, [{ address: merchantBech32, lovelace: '2000000', assets: {} }]);
  const paidRes = await commClient.payHttp402(terms, txFixture.signedTxBase64, txFixture.inputRef, txFixture.txHash);
  assert.equal(paidRes.status, 'delivered');

  // 5. Start Web Console HTTP Server pointing to all four real upstreams.
  const webHandle = await (
    await createWebConsoleServerV2({
      network: 'preprod',
      genesis: GENESIS,
      org: ORG_ID,
      orgName: 'Zerovant Live',
      host: '127.0.0.1',
      port: reservedWebPort,
      apiUrl: orgHandle.url,
      gatewayUrl: gwRuntime.http.url,
      merchantUrl: merchHolder.origin,
      observerUrl: observerOrigin,
    })
  ).listen(reservedWebPort, '127.0.0.1');
  onCleanup(t, async () => {
    await webHandle.close();
  });

  // A. Check /health and security headers + all 16 /v2/{page} + V1 routes.
  const healthRes = await fetch(`${webHandle.origin}/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.upstreams.api.reachable, true);
  assert.equal(healthJson.upstreams.gateway.reachable, true);
  assert.equal(healthJson.upstreams.merchant.reachable, true);
  assert.equal(healthJson.upstreams.observer.reachable, true);

  for (const page of web.V2_PAGES) {
    const r = await fetch(`${webHandle.origin}/v2/${page}`);
    assert.equal(r.status, 200, `/v2/${page} must return 200`);
    assert.match(r.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    const html = await r.text();
    assert.equal(html.includes('style='), false);
    assert.equal(html.includes('onclick='), false);
  }

  for (const v1Path of ['/', '/accounts/new', '/connect-agent', `/accounts/preprod:${ACCOUNT_KEY}.5750`]) {
    const r = await fetch(`${webHandle.origin}${v1Path}`);
    assert.equal(r.status, 200, `V1 route ${v1Path} preserved`);
  }
  const notFound = await fetch(`${webHandle.origin}/v2/bogus`);
  assert.equal(notFound.status, 404);

  const emptyOvHtml = await (await fetch(`${webHandle.origin}/v2/overview`)).text();
  assert.equal(emptyOvHtml.includes('wp-v2-unobserved-banner'), true);
  assert.equal(emptyOvHtml.includes('wp-v2-confirmed-banner'), false);

  const rewRedir = await fetch(`${webHandle.origin}/v2/rewards`, { redirect: 'manual' });
  assert.equal(rewRedir.status, 302);
  assert.equal(rewRedir.headers.get('location'), '/v2/campaigns');
  const recRedir = await fetch(`${webHandle.origin}/v2/recovery`, { redirect: 'manual' });
  assert.equal(recRedir.status, 302);
  assert.equal(recRedir.headers.get('location'), '/v2/vaults');

  const cssRes = await fetch(`${webHandle.origin}/v2/assets/styles.css`);
  assert.equal(cssRes.status, 200);
  const jsRes = await fetch(`${webHandle.origin}/v2/assets/app.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') ?? '', /javascript/);

  // B. Org self-enrollment through live web proxy -> real M08B server (C-GAP-10).
  const humanToken = orgBaseApi.issueHumanToken(sessionKey, USER_OWNER, String(Date.now() + 3_600_000));
  const sessRes = await fetch(`${webHandle.origin}/v2/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({ token: humanToken }),
  });
  assert.equal(sessRes.status, 200);
  const setCookie = sessRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookiePair = setCookie.split(';')[0];

  const orgClient = web.createOrgConsoleClient(`${webHandle.origin}/v2/api/org`, {
    headers: { cookie: cookiePair, origin: webHandle.origin },
  });
  const enrolled = await orgClient.enrollOrg('Zerovant Live Ops', GENESIS);
  assert.match(enrolled.org, /^[0-9a-f-]{36}$/);

  // Live M09-prep Treasury read hooks via /v2/api/org/{network}/orgs/{org}/treasury/*.
  const netAudit = await orgClient.verifyInternalNetZero({ network: GENESIS, org: enrolled.org });
  assert.equal(netAudit.balanced, true);
  assert.equal(netAudit.internalNetDelta, '0');
  const allocList = await orgClient.listAllocations({ network: GENESIS, org: enrolled.org });
  assert.deepEqual(allocList.items, []);
  const expList = await orgClient.listExpenses({ network: GENESIS, org: enrolled.org });
  assert.deepEqual(expList.items, []);

  // Live M05-prep Gateway HTTP boundary while Gateway is online (unauthenticated fails closed 401).
  const gwHealthProxy = await fetch(
    `${webHandle.origin}/v2/api/gateway/v2/${GENESIS}/orgs/${ORG_ID}/vaults`,
  );
  assert.equal(gwHealthProxy.status, 401);

  // Verify createGatewayReadClient retries GET on 503 STALE and never retries POST /preview.
  let gwBalCalls = 0;
  let gwPrevCalls = 0;
  const mockGw = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname.endsWith('/balance')) {
      gwBalCalls += 1;
      if (gwBalCalls === 1) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'STALE', op: null, retryable: true }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { state: makeSampleState() }, point: { slot: '42000', block: BLOCK_HEX }, confidence: 'confirmed' }));
      return;
    }
    if (req.method === 'POST' && u.pathname.endsWith('/preview')) {
      gwPrevCalls += 1;
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'UNKNOWN', op: null, retryable: true }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'ABSENT', op: null, retryable: false }));
  });
  const mockGwOrigin = await listenServer(mockGw);
  onCleanup(t, () => closeHttpServer(mockGw));

  const gwReadClient = web.createGatewayReadClient(mockGwOrigin, { retryDelayMs: 1 });
  const balRes = await gwReadClient.balance({ network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY });
  assert.equal(gwBalCalls, 2);
  assert.equal(balRes.confidence, 'confirmed');
  await assert.rejects(
    () =>
      gwReadClient.preview(
        { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY },
        c.intent({
          key: '11111111-1111-4111-8111-111111111111',
          rail: 'direct',
          merchant: MERCHANT_ID,
          asset: ADA,
          q: '2000000',
          resource: null,
          quoteId: null,
        }),
      ),
    (err) => err instanceof web.WebApiError && err.code === 'UNKNOWN',
  );
  assert.equal(gwPrevCalls, 1);

  // Negative: unauthenticated enrollment refused 401; internal route blocked 403; forbidden secret field blocked 400.
  const unauthEnroll = await fetch(`${webHandle.origin}/v2/api/org/v2/orgs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({ name: 'NoAuth', network: GENESIS }),
  });
  assert.equal(unauthEnroll.status, 401);

  const internalProxy = await fetch(`${webHandle.origin}/v2/api/org/internal/project`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: '{}',
  });
  assert.equal(internalProxy.status, 403);

  const secretPayload = await fetch(`${webHandle.origin}/v2/api/org/v2/orgs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({ name: 'Bad', network: GENESIS, privateKey: 'leak' }),
  });
  assert.equal(secretPayload.status, 400);

  // C. Owner-authorized merchant receipts via /v2/api/merchant/* -> real M07-prep server (C-FIX-06).
  // Even if caller supplies an Authorization header, web proxy strips agent credentials cleanly.
  const chRes = await fetch(`${webHandle.origin}/v2/api/merchant/owner/receipts/challenge`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: webHandle.origin,
      authorization: 'Bearer stray-agent-token-must-be-stripped',
    },
    body: JSON.stringify({
      origin: webHandle.origin,
      scope: scopeVal,
      ownerKeyHash: ownerA.keyHash,
    }),
  });
  assert.equal(chRes.status, 200);
  const challengeData = await chRes.json();
  const ownerProof = {
    scheme: 'ed25519',
    nonce: challengeData.nonce,
    publicKeyHex: ownerA.publicKeyHex,
    signatureHex: commerceApi.signOwnerChallengeEd25519(challengeData.messageHex, ownerA.privateKey),
  };

  const receiptsClient = web.createOwnerReceiptsClient(`${webHandle.origin}/v2/api/merchant`);
  const listedReceipts = await receiptsClient.listReceipts(scopeVal, ownerProof, webHandle.origin, 20);
  assert.equal(listedReceipts.length, 1);
  assert.equal(listedReceipts[0].confirmed, true);
  assert.equal(listedReceipts[0].delivery, 'delivered');

  // Fresh challenge for download.
  const chDl = await receiptsClient.requestChallenge(scopeVal, ownerA.keyHash, webHandle.origin);
  const dlProof = {
    scheme: 'ed25519',
    nonce: chDl.nonce,
    publicKeyHex: ownerA.publicKeyHex,
    signatureHex: commerceApi.signOwnerChallengeEd25519(chDl.messageHex, ownerA.privateKey),
  };
  const downloaded = await receiptsClient.downloadSignedReceipt(
    GENESIS,
    terms.quoteId,
    dlProof,
    webHandle.origin,
  );
  assert.equal(downloaded.payloadHashValid, true);
  assert.equal(downloaded.artifact.payload.confirmed, true);
  assert.ok(downloaded.signatureHeader);
  assert.equal(downloaded.rawJson.includes('privateKey'), false);

  // D. Stop Gateway completely -> verify gateway-off independent owner recovery & observer read-only (C-FIX-05 / C-WP-08 / C-INV-16).
  await gwRuntime.close();
  gwClosed = true;

  const healthAfterGwOff = await (await fetch(`${webHandle.origin}/health`)).json();
  assert.equal(healthAfterGwOff.ok, true);
  assert.equal(healthAfterGwOff.ready, false);
  assert.equal(healthAfterGwOff.upstreams.gateway.reachable, false);

  const gwCallWhenOff = await fetch(
    `${webHandle.origin}/v2/api/gateway/v2/${GENESIS}/orgs/${ORG_ID}/vaults/${ACCOUNT_KEY}/balance`,
  );
  assert.equal(gwCallWhenOff.status, 503);

  // Observer strictly forbids mutations (C-INV-16).
  const obsMutate = await fetch(`${webHandle.origin}/v2/api/observer/submit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: '{}',
  });
  assert.equal(obsMutate.status, 403);

  // Independent read-only observer + recovery plan + CIP-30 execution without gateway.
  const { read: obsRead, observerMode } = await web.fetchIndependentReadOnlyState(
    `${webHandle.origin}/v2/api/observer`,
    { network: GENESIS, org: ORG_ID, account: ACCOUNT_KEY },
  );
  assert.equal(observerMode, 'read-only');

  const manifests = makeManifests();
  const planRes = await fetch(`${webHandle.origin}/v2/api/recovery/plan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({
      ...manifests,
      read: obsRead,
      signerKeyHash: OWNER_KEY,
      ownerDestinationAddress: OWNER_ADDR,
      mode: 'close',
      nowMs: '50000',
    }),
  });
  assert.equal(planRes.status, 200);
  const planJson = await planRes.json();
  assert.equal(planJson.requiresGateway, false);
  assert.equal(planJson.gatewayRequired, false);
  assert.equal(planJson.observerMode, 'read-only');
  assert.equal(planJson.burnMarker, true);
  assert.equal(planJson.payouts[0].ownerPrincipalReturned, '100000000');
  assert.equal(planJson.payouts[0].accruedFeeSwept, '5000');
  assert.equal(planJson.payouts[0].reserveReturned, '5000000');

  const execRecovery = await web.executeGatewayOffRecovery({
    wallet: {
      wallet: { key: 'eternl', name: 'Eternl', apiVersion: '0.1.0' },
      api: {
        getNetworkId: async () => 0,
        getChangeAddress: async () => OWNER_ADDR,
        getUtxos: async () => [],
        signTx: async () => 'a10080',
        submitTx: async () => TX_HEX,
      },
      ownerKeyHash: OWNER_KEY,
      changeAddressHex: OWNER_ADDR,
      networkId: 0,
    },
    ...manifests,
    read: obsRead,
    mode: 'close',
    nowMs: '50000',
    ownerDestinationAddress: OWNER_ADDR,
    buildUnsignedTx: async () => ({ unsignedTxCborHex: '84a400800180', expectedTxHash: TX_HEX }),
    assembleSignedTx: async () => '84a400800180a10080',
  });
  assert.equal(execRecovery.gatewayRequired, false);
  assert.equal(execRecovery.txHash, TX_HEX);

  // Negative recovery checks: stale observer blocked, unpinned image rejected, premature recovery_finish rejected.
  observerConfidence = 'stale';
  await assert.rejects(
    web.fetchIndependentReadOnlyState(`${webHandle.origin}/v2/api/observer`, {
      network: GENESIS,
      org: ORG_ID,
      account: ACCOUNT_KEY,
    }),
    (err) => err.code === 'STALE',
  );
  observerConfidence = 'confirmed';

  const badManifestRes = await fetch(`${webHandle.origin}/v2/api/recovery/plan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({
      deploymentManifest: { ...manifests.deploymentManifest, imageDigests: ['node:22.22.0'] },
      accountManifest: manifests.accountManifest,
      read: obsRead,
      signerKeyHash: OWNER_KEY,
      ownerDestinationAddress: OWNER_ADDR,
      mode: 'close',
      nowMs: '50000',
    }),
  });
  assert.equal(badManifestRes.status, 400);

  const earlyFinish = await fetch(`${webHandle.origin}/v2/api/recovery/plan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webHandle.origin },
    body: JSON.stringify({
      ...manifests,
      read: makeRead('confirmed', {
        pending: { newOwners: { threshold: '1', keys: [RECOVERY_KEY] }, startMs: '10000' },
      }),
      signerKeyHash: RECOVERY_KEY,
      ownerDestinationAddress: OWNER_ADDR,
      mode: 'recovery_finish',
      nowMs: '50000',
    }),
  });
  assert.equal(earlyFinish.status, 422);
});

test('C-V2-11 / C-V2-12 / C-V2-13: payroll vesting math, campaign reward eligibility, and governance timelock', () => {
  const lock = c.lock({
    id: '12'.repeat(32),
    lockerOwners: { threshold: '1', keys: [OWNER_KEY] },
    beneficiaryKey: DELEGATE_KEY,
    asset: ADA,
    total: '101',
    claimed: '0',
    start: '0',
    cliff: '2000',
    end: '10000',
    steps: [],
    reserve: '2000000',
  });
  assert.equal(web.computeLockClaimSummary(lock, '1999').claimable, '0');
  assert.equal(web.computeLockClaimSummary(lock, '5000').claimable, '50');
  assert.equal(web.computeLockClaimSummary(lock, '10000').claimable, '101');

  const pool = c.pool({
    id: '34'.repeat(32),
    owners: { threshold: '1', keys: [OWNER_KEY] },
    attestorKey: DELEGATE_KEY,
    asset: ADA,
    remaining: '40',
    end: '100000',
    usedHashes: ['11'.repeat(32)],
    revokedHashes: ['22'.repeat(32)],
    reserve: '2000000',
  });
  assert.equal(web.checkPoolRedeemEligibility(pool, 'aa'.repeat(32), '10', '50000').eligible, true);
  assert.equal(web.checkPoolRedeemEligibility(pool, '11'.repeat(32), '10', '50000').eligible, false);
  assert.equal(web.checkPoolRedeemEligibility(pool, '22'.repeat(32), '10', '50000').eligible, false);
  assert.equal(web.checkPoolRedeemEligibility(pool, 'aa'.repeat(32), '41', '50000').eligible, false);
  assert.equal(web.checkPoolRedeemEligibility(pool, 'aa'.repeat(32), '10', '100000').eligible, false);

  const pendingState = makeSampleState({
    pending: { newOwners: { threshold: '1', keys: [RECOVERY_KEY] }, startMs: '10000' },
  });
  assert.equal(web.evaluateRecoveryTimelockV2(pendingState, '20000').status, 'pending_waiting');
  assert.equal(web.evaluateRecoveryTimelockV2(pendingState, '604810000').status, 'ready');
});

test('C-FIX-02 / C-FIX-03 / C-FIX-04 / C-FIX-05 / C-FIX-08 / C-GAP-09 / C-GAP-12 / C-BIZ-08: Playwright Chromium live console UI E2E', async (t) => {
  const { chromium } = await import('playwright');

  const state = makeSampleState();
  const manifests = makeManifests();
  const receipt = c.receipt({
    id: RECEIPT_ID,
    op: OP_ID,
    tx: TX_HEX,
    point: { slot: '42000', block: BLOCK_HEX },
    asset: ADA,
    q: '2000000',
    fee: '5000',
    networkFee: '220000',
    collateralLoss: '0',
    merchant: MERCHANT_ID,
    resourceHash: 'f'.repeat(64),
    delivery: 'delivered',
  });

  // Independent read-only observer for Playwright UI recovery check (with gateway intentionally absent).
  const observerHttp = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/read') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(makeRead('confirmed')));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const obsOrigin = await listenServer(observerHttp);
  onCleanup(t, () => closeHttpServer(observerHttp));

  const srv = await (
    await createWebConsoleServerV2({
      network: 'preprod',
      genesis: GENESIS,
      org: ORG_ID,
      orgName: 'Zerovant Browser E2E',
      host: '127.0.0.1',
      port: 0,
      gatewayUrl: null,
      observerUrl: obsOrigin,
      getBootstrapState: () => ({
        ...manifests,
        initialRead: makeRead('confirmed'),
        initialContext: {
          state,
          confidence: 'confirmed',
          point: { slot: '42000', block: BLOCK_HEX },
          selectedVaultAccount: ACCOUNT_KEY,
          vaults: [
            {
              account: ACCOUNT_KEY,
              label: 'Primary Agent Vault',
              vaultType: 'dedicated',
              address: VAULT_ADDR,
              creationTx: TX_HEX,
              version: '1',
            },
          ],
          receipts: [receipt],
          journalRows: [
            web.receiptToExportRow(receipt, {
              network: 'preprod',
              genesis: GENESIS,
              org: ORG_ID,
              account: ACCOUNT_KEY,
              confidence: 'confirmed',
            }),
          ],
        },
      }),
    })
  ).listen(0, '127.0.0.1');
  onCleanup(t, async () => {
    await srv.close();
  });

  const browser = await chromium.launch({ headless: true });
  onCleanup(t, async () => {
    await browser.close();
  });

  const context = await browser.newContext();
  const page = await context.newPage();

  const runtimeErrors = [];
  page.on('pageerror', (err) => runtimeErrors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') runtimeErrors.push(`console.error: ${msg.text()}`);
  });

  await page.addInitScript(
    ({ ownerAddr, recoveryAddr, txHex }) => {
      globalThis.cardano = {
        eternl: {
          name: 'Eternl',
          apiVersion: '0.1.0',
          enable: async () => ({
            getNetworkId: async () => 0,
            getChangeAddress: async () => ownerAddr,
            getUtxos: async () => [],
            getCollateral: async () => [],
            signTx: async () => 'a10080',
            submitTx: async () => txHex,
            signData: async () => ({ key: 'a1'.repeat(16), signature: 'b2'.repeat(32) }),
          }),
        },
        lace: {
          name: 'Lace',
          apiVersion: '0.1.0',
          enable: async () => ({
            getNetworkId: async () => 0,
            getChangeAddress: async () => recoveryAddr,
            getUtxos: async () => [],
            getCollateral: async () => [],
            signTx: async () => 'a10080',
            submitTx: async () => txHex,
          }),
        },
        mainnetBad: {
          name: 'MainnetBad',
          apiVersion: '0.1.0',
          enable: async () => ({
            getNetworkId: async () => 1,
            getChangeAddress: async () => `61${ownerAddr.slice(2)}`,
            getUtxos: async () => [],
            signTx: async () => '',
            submitTx: async () => '',
          }),
        },
      };
    },
    { ownerAddr: OWNER_ADDR, recoveryAddr: `60${RECOVERY_KEY}`, txHex: TX_HEX },
  );

  // 1. Load overview -> verify SVG chart, confirmed balances, skip-link keyboard focus.
  await page.goto(`${srv.origin}/v2/overview`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#wp-v2-confirmed-region svg[role="img"]');
  const h1Overview = await page.textContent('h1');
  assert.equal(h1Overview?.trim(), 'Overview');

  await page.keyboard.press('Tab');
  const skipFocused = await page.evaluate(() => document.activeElement?.className);
  assert.equal(skipFocused, 'skip-link');
  await page.keyboard.press('Enter');
  const mainFocused = await page.evaluate(() => document.activeElement?.id);
  assert.equal(mainFocused, 'main');

  // 2. Navigate to Vaults -> connect Eternl, reject mainnetBad, connect Lace, switch, step Multi-Vault Wizard.
  await page.click('a[href="/v2/vaults"]');
  await page.waitForSelector('[data-connect-wallet="eternl"]');
  await page.click('[data-connect-wallet="eternl"]');
  await page.waitForSelector('#wp-v2-wallet-badge');

  await page.click('[data-connect-wallet="mainnetBad"]');
  await page.waitForSelector('#wp-v2-wallet-notice');
  const mainnetText = await page.textContent('#wp-v2-wallet-notice');
  assert.match(mainnetText ?? '', /mainnet/i);

  await page.click('[data-connect-wallet="lace"]');
  await page.waitForSelector('[data-switch-wallet="eternl"]');
  await page.click('[data-switch-wallet="eternl"]');
  const badgeText = await page.textContent('#wp-v2-wallet-badge');
  assert.match(badgeText ?? '', /Eternl/);

  await page.fill('#wp-v2-wiz-label', 'Treasury Agent Alpha');
  await page.click('#wp-v2-wiz-next');
  await page.click('#wp-v2-wiz-next');
  await page.click('#wp-v2-wiz-next');
  const step4Text = await page.textContent('.wizard-step.current');
  assert.match(step4Text ?? '', /4\. Review/);

  // 3. Navigate to Policies -> run live Browser Policy Preview (allow 2000000, deny 6000000) & fail closed Configure when wallet lacks collateral.
  await page.click('a[href="/v2/policies"]');
  await page.waitForSelector('#wp-v2-preview-form');
  await page.fill('#wp-v2-prev-amount', '2000000');
  await page.click('#wp-v2-prev-submit');
  await page.waitForSelector('#wp-v2-browser-preview-result .notice-title');
  const okPreview = await page.textContent('#wp-v2-browser-preview-result');
  assert.match(okPreview ?? '', /Preview permitted/);
  assert.match(okPreview ?? '', /total debit=2005000/);

  await page.fill('#wp-v2-prev-amount', '6000000');
  await page.click('#wp-v2-prev-submit');
  await page.waitForFunction(() =>
    document.querySelector('#wp-v2-browser-preview-result .notice-title')?.textContent?.includes('denied'),
  );
  const badPreview = await page.textContent('#wp-v2-browser-preview-result');
  assert.match(badPreview ?? '', /Preview denied \(POLICY\)/);

  await page.click('#wp-v2-policy-revoke');
  await page.waitForSelector('#wp-v2-policy-draft-status');
  const revStatus = await page.textContent('#wp-v2-policy-draft-status');
  assert.match(revStatus ?? '', /Configure failed/);
  assert.match(revStatus ?? '', /collateral/i);

  // 4. Navigate to Security -> build Gateway-Off Independent Recovery Plan without gateway.
  await page.click('a[href="/v2/security"]');
  await page.waitForSelector('#wp-v2-recovery-build');
  await page.click('#wp-v2-recovery-build');
  await page.waitForSelector('#wp-v2-recovery-plan-summary');
  const recSummary = await page.textContent('#wp-v2-recovery-plan-summary');
  assert.match(recSummary ?? '', /gatewayRequired=false/);
  assert.match(recSummary ?? '', /observerMode=read-only/);

  // 5. Navigate to Reports & Activity -> check CSV/JSON previews and explorer link.
  await page.click('a[href="/v2/reports"]');
  await page.waitForSelector('#wp-v2-csv-preview');
  const csvPrev = await page.textContent('#wp-v2-csv-preview');
  assert.match(csvPrev ?? '', /receipt_id,op_id,tx/);

  await page.click('a[href="/v2/activity"]');
  await page.waitForSelector('#wp-v2-act-rec');
  const explorerHref = await page.getAttribute('a[href*="preprod.cardanoscan.io/transaction/"]', 'href');
  assert.equal(explorerHref, `https://preprod.cardanoscan.io/transaction/${TX_HEX}`);

  // 5b. Visit every single one of the 16 /v2/{page} routes via live SPA navigation.
  for (const pageName of web.V2_PAGES) {
    await page.click(`a[href="/v2/${pageName}"]`);
    const meta = web.V2_PAGE_CATALOG[pageName];
    const h1Text = (await page.textContent('h1'))?.trim();
    assert.equal(h1Text, meta.label);
    const currentHref = await page.getAttribute('.side-nav a[aria-current="page"]', 'href');
    assert.equal(currentHref, `/v2/${pageName}`);
    const bodyHtml = await page.innerHTML('#app');
    assert.equal(bodyHtml.includes('style='), false);
    assert.equal(bodyHtml.includes('onclick='), false);
  }

  // 6. Verify V1 root route renders intact.
  await page.goto(`${srv.origin}/`, { waitUntil: 'networkidle' });
  const v1Heading = await page.textContent('h1');
  assert.match(v1Heading ?? '', /Owner console/);

  assert.deepEqual(runtimeErrors, []);
});

test('C-GAP-21: server-main.ts CLI entrypoint boots, serves /health, and shuts down cleanly', async () => {
  const probe = createServer();
  const probeOrigin = await listenServer(probe);
  const port = new URL(probeOrigin).port;
  await new Promise((r) => probe.close(() => r()));

  const child = spawn(process.execPath, ['off-chain/web/src/v2/server-main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NETWORK: 'preprod',
      WARPPACT_GENESIS_HASH: GENESIS,
      WARPPACT_WEB_PORT: port,
      WARPPACT_WEB_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const line = await new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error('server-main startup timeout')), 10_000);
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

    const bootInfo = JSON.parse(line);
    assert.equal(bootInfo.service, 'warppact-web');
    assert.equal(bootInfo.network, 'preprod');

    const health = await fetch(`${bootInfo.origin}/health`);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.ok, true);
    assert.equal(body.genesis, GENESIS);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolveExit();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
  }
});
