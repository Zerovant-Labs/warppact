// E07-D deployment tooling, Aiken v1.1.24 script reconstruction, reference publish,
// Create builder, resumable state, independent confirmation checks, and owner recovery.
// Environment: local Aiken v1.1.24 + injected fake Preprod chain only; zero public txs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function buildWorkspacesIfNeeded() {
  if (!existsSync(resolve(ROOT, 'shared/v1/dist/index.js'))) {
    execFileSync('npm', ['run', '--silent', 'build', '--workspace', '@warppact/v1'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
  if (!existsSync(resolve(ROOT, 'off-chain/engine/dist/index.js'))) {
    execFileSync('npm', ['run', '--silent', 'build:packages'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
}

buildWorkspacesIfNeeded();

const v1 = await import('@warppact/v1');
const deploy = await import('../../release/frontend.mjs');

// The Preprod deployment manifest is committed (E07-D). It must exist, equal the committed file, validate
// against the repo pins and the deployed identity, and never be modified by any test run.
const MANIFEST_PATH = resolve(ROOT, 'release/preprod/manifest-v1.json');
const DEPLOYED_OWNER_PAYMENT_HASH = 'd565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a';
const DEPLOYED_SEED_REF = '41eaf9ff13c48ea87cdd8739a256e6b1b92a68f503f665dab325ae84f04320b8#0';
function readCommittedManifestBytes() {
  assert.equal(existsSync(MANIFEST_PATH), true, 'release/preprod/manifest-v1.json must exist after the authorized E07-D deployment');
  const bytes = readFileSync(MANIFEST_PATH);
  let committed = null;
  try {
    committed = execFileSync('git', ['show', 'HEAD:release/preprod/manifest-v1.json'], { cwd: ROOT, maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    committed = null; // not yet tracked (pre-commit local run only)
  }
  if (committed !== null) assert.ok(bytes.equals(committed), 'manifest on disk must equal the committed file');
  return bytes;
}
function assertCommittedManifestValid(deployModule = deploy) {
  const bytes = readCommittedManifestBytes();
  const blueprint = deployModule.validateBlueprintArtifact({ repoRoot: ROOT });
  const summary = deployModule.validateExpectedManifest(JSON.parse(bytes.toString('utf8')), {
    expectedBlueprintSha256: blueprint.blueprintSha256,
    expectedGenesisHash: deployModule.PREPROD_DEFAULTS.shelleyGenesisHash,
    expectedOwnerKeyHash: DEPLOYED_OWNER_PAYMENT_HASH,
    expectedSeedRef: DEPLOYED_SEED_REF,
  });
  return { bytes, summary };
}
const COMMITTED_MANIFEST = { bytes: null };
function assertManifestUnchanged() {
  COMMITTED_MANIFEST.bytes ??= readCommittedManifestBytes();
  assert.ok(readFileSync(MANIFEST_PATH).equals(COMMITTED_MANIFEST.bytes), 'a test run must not modify the committed manifest');
}

const randomHex = (bytes) => randomBytes(bytes).toString('hex');

function createPreprodFakeChain({
  genesisHash,
  systemStartSec = 1654041600,
  epochLength = 432000,
  slotLength = 1,
  networkMagic = 1,
  checkpointHash = deploy.PREPROD_DEFAULTS.checkpoint.hash,
  checkpointSlot = Number(deploy.PREPROD_DEFAULTS.checkpoint.slot),
  baseHeight = Number(deploy.PREPROD_DEFAULTS.checkpoint.height),
} = {}) {
  const blocks = [];
  const txs = new Map();
  const mempool = new Set();
  const submittedHexes = [];
  let params = null;
  let evaluateFn = null;

  const hx = (n) => BigInt(n).toString(16).padStart(64, '0');
  // Heights start at the pinned Preprod checkpoint so the fixed checkpoint block is served by height.
  const addBlock = (slot) => {
    const height = baseHeight + blocks.length;
    const epoch = Math.floor(slot / epochLength);
    const hash = blocks.length === 0 ? checkpointHash : hx((height + 1) * 9973);
    const blk = { hash, height, slot, epoch };
    blocks.push(blk);
    return blk;
  };
  for (let h = 0; h < 25; h += 1) {
    addBlock(checkpointSlot + h * 20);
  }
  const tip = () => blocks.at(-1);

  function addTx({ hash, inputs = [], outputs = [], valid = true, mintCount = 0, at = tip() }) {
    const normalizedOutputs = outputs.map((o, i) => ({
      output_index: i,
      address: o.address,
      amount: o.amount,
      collateral: Boolean(o.collateral),
      reference_script_hash: o.reference_script_hash ?? null,
      data_hash: o.data_hash ?? null,
      inline_datum: o.inline_datum ?? null,
      consumed_by_tx: null,
    }));
    for (const inp of inputs) {
      const [srcHash, srcIx] = inp.ref.split('#');
      const srcOut = txs.get(srcHash)?.outputs[Number(srcIx)];
      if (srcOut && !inp.collateral) {
        srcOut.consumed_by_tx = hash;
      }
    }
    const row = {
      hash,
      block: at.hash,
      block_height: at.height,
      slot: at.slot,
      valid_contract: valid,
      asset_mint_or_burn_count: mintCount,
      inputs,
      outputs: normalizedOutputs,
    };
    txs.set(hash, row);
    return row;
  }

  const jsonResp = (value, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  async function fetch(url, init = {}) {
    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname.replace(/^\/api\/v0/, '');
    const query = parsedUrl.searchParams;
    let m;

    if (path === '/genesis') {
      return jsonResp({
        network_magic: networkMagic,
        system_start: systemStartSec,
        epoch_length: epochLength,
        slot_length: slotLength,
      });
    }
    if (path === '/blocks/latest') {
      return jsonResp(tip());
    }
    if ((m = /^\/blocks\/([0-9a-f]{64})\/previous$/.exec(path))) {
      const idx = blocks.findIndex((b) => b.hash === m[1]);
      const count = Number(query.get('count') ?? 100);
      return jsonResp(blocks.slice(Math.max(0, idx - count), idx));
    }
    if ((m = /^\/blocks\/([0-9]+)$/.exec(path))) {
      const b = blocks[Number(m[1]) - baseHeight];
      return b ? jsonResp(b) : jsonResp({}, 404);
    }
    if ((m = /^\/txs\/([0-9a-f]{64})$/.exec(path))) {
      const t = txs.get(m[1]);
      return t
        ? jsonResp({
            hash: t.hash,
            block: t.block,
            block_height: t.block_height,
            slot: t.slot,
            valid_contract: t.valid_contract,
            asset_mint_or_burn_count: t.asset_mint_or_burn_count,
          })
        : jsonResp({}, 404);
    }
    if ((m = /^\/txs\/([0-9a-f]{64})\/utxos$/.exec(path))) {
      const t = txs.get(m[1]);
      if (!t) return jsonResp({}, 404);
      return jsonResp({
        hash: t.hash,
        inputs: t.inputs.map((i) => {
          const [h, x] = i.ref.split('#');
          const src = txs.get(h)?.outputs[Number(x)];
          return {
            tx_hash: h,
            output_index: Number(x),
            address: src?.address ?? i.address,
            amount: src?.amount ?? i.amount ?? [],
            collateral: Boolean(i.collateral),
            reference: false,
          };
        }),
        outputs: t.outputs,
      });
    }
    if ((m = /^\/addresses\/([^/]+)\/utxos(?:\/([0-9a-f]+))?$/.exec(path))) {
      const address = decodeURIComponent(m[1]);
      const page = Number(query.get('page') ?? 1);
      const asset = m[2];
      const rows = [];
      for (const t of txs.values()) {
        for (const o of t.outputs) {
          if (
            o.address === address &&
            o.consumed_by_tx === null &&
            !o.collateral === t.valid_contract &&
            (!asset || o.amount.some((a) => a.unit === asset))
          ) {
            rows.push({
              tx_hash: t.hash,
              output_index: o.output_index,
              address,
              amount: o.amount,
              block: t.block,
              data_hash: o.data_hash,
              inline_datum: o.inline_datum,
              reference_script_hash: o.reference_script_hash,
            });
          }
        }
      }
      return page === 1 && rows.length ? jsonResp(rows) : jsonResp([], 404);
    }
    if ((m = /^\/mempool\/([0-9a-f]{64})$/.exec(path))) {
      return mempool.has(m[1]) ? jsonResp({ tx: { hash: m[1] } }) : jsonResp({}, 404);
    }
    if (path === '/epochs/latest/parameters') {
      return params ? jsonResp({ ...params, epoch: tip().epoch }) : jsonResp({}, 503);
    }
    if (path === '/utils/txs/evaluate' && init.method === 'POST') {
      return evaluateFn ? jsonResp(await evaluateFn(init.body)) : jsonResp({}, 503);
    }
    if (path === '/tx/submit' && init.method === 'POST') {
      const cborHex =
        typeof init.body === 'string'
          ? init.body
          : Buffer.from(init.body).toString('hex');
      const { TxBuilder } = await import('@meshsdk/transaction');
      const { networkConfig } = await import('@meshsdk/common');
      const { deserializeTx } = await import('@meshsdk/core-cst');

      const knownUtxos = [];
      for (const t of txs.values()) {
        for (const o of t.outputs) {
          if (o.consumed_by_tx === null) {
            const val = {};
            for (const a of o.amount) val[a.unit] = BigInt(a.quantity);
            knownUtxos.push({
              txHash: t.hash,
              outputIndex: o.output_index,
              address: o.address,
              value: val,
              ...(o.inline_datum ? { datum: { type: 'inline', data: { type: 'CBOR', content: o.inline_datum } } } : {}),
            });
          }
        }
      }
      const decoded = await new TxBuilder({ network: networkConfig('preprod') }).fromCbor(cborHex, {
        knownUtxos,
      });
      const txId = String(deserializeTx(cborHex).getId());
      const mintBody = decoded.prototype.body.mint;
      const mintCount = mintBody ? Object.keys(mintBody).length : 0;

      addBlock(tip().slot + 20);
      addTx({
        hash: txId,
        mintCount,
        inputs: decoded.inputs.map((i) => ({ ref: `${i.txHash}#${i.outputIndex}` })),
        outputs: decoded.outputs.map((o) => ({
          address: o.address,
          amount: Object.entries(o.value).map(([unit, qty]) => ({ unit, quantity: String(qty) })),
          reference_script_hash: o.script?.hash ?? null,
          inline_datum: o.datum?.type === 'inline' ? o.datum.data.content : null,
        })),
      });
      submittedHexes.push({ txId, cborHex });
      return jsonResp(txId);
    }
    return jsonResp({}, 404);
  }

  return {
    genesisHash,
    fetch,
    addBlock,
    addTx,
    tip,
    submittedHexes,
    setParams(p) {
      params = p;
    },
    setEvaluate(fn) {
      evaluateFn = fn;
    },
  };
}

function configureFakePreprodChain(chain, common, cst) {
  const p = common.DEFAULT_PROTOCOL_PARAMETERS;
  chain.setParams({
    coins_per_utxo_size: String(p.coinsPerUtxoSize),
    collateral_percent: p.collateralPercent,
    decentralisation_param: 0,
    key_deposit: String(p.keyDeposit),
    pool_deposit: String(p.poolDeposit),
    min_pool_cost: p.minPoolCost,
    min_fee_a: p.minFeeA,
    min_fee_b: p.minFeeB,
    max_block_size: p.maxBlockSize,
    max_block_header_size: p.maxBlockHeaderSize,
    max_tx_size: p.maxTxSize,
    max_collateral_inputs: p.maxCollateralInputs,
    max_val_size: String(p.maxValSize),
    price_mem: p.priceMem,
    price_step: p.priceStep,
    max_tx_ex_mem: p.maxTxExMem,
    max_tx_ex_steps: p.maxTxExSteps,
    max_block_ex_mem: p.maxBlockExMem,
    max_block_ex_steps: p.maxBlockExSteps,
    min_fee_ref_script_cost_per_byte: p.minFeeRefScriptCostPerByte,
    cost_models_raw: {
      PlutusV1: common.DEFAULT_V1_COST_MODEL_LIST,
      PlutusV2: common.DEFAULT_V2_COST_MODEL_LIST,
      PlutusV3: common.DEFAULT_V3_COST_MODEL_LIST,
    },
  });
  chain.setEvaluate((bodyHex) => ({
    result: {
      EvaluationResult: Object.fromEntries(
        (cst.transactionPrototypeFromHex(String(bodyHex)).witness_set.redeemers ?? []).map((r) => [
          `${r.tag.type.toLowerCase()}:${Number(r.index)}`,
          { memory: 120000, steps: 120000000 },
        ]),
      ),
    },
  }));
}

async function createOwnerWebCryptoKey() {
  const { blake2b } = await import('blakejs');
  const { Cbor, CborArray, CborBytes, CborMap, CborUInt } = await import('@harmoniclabs/cbor');
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const keyHash = Buffer.from(blake2b(pub, undefined, 28)).toString('hex');
  return {
    keyHash,
    async witnessSet(bodyHex) {
      const sig = new Uint8Array(
        await crypto.subtle.sign('Ed25519', pair.privateKey, blake2b(Buffer.from(bodyHex, 'hex'), undefined, 32)),
      );
      const witness = new CborArray([new CborBytes(pub), new CborBytes(sig)]);
      return Buffer.from(
        Cbor.encode(new CborMap([{ k: new CborUInt(0), v: new CborArray([witness]) }])).toBuffer(),
      ).toString('hex');
    },
  };
}

test('E07-D suite: Aiken v1.1.24 G1 reconstruction, Preprod reference publish, Creation, resume, and confirmation checks', async (t) => {
  await t.test('prepareCandidateDescriptor verifies pinned Aiken v1.1.24, reproduces G1 vectors read-only, and locks seedRef', async () => {
    const aikenVer = deploy.ensurePinnedAiken();
    assert.match(aikenVer, /^aiken v1\.1\.24\+/);

    const bpShaBefore = readFileSync(resolve(ROOT, 'blueprint/warppact-v1.sha256'), 'utf8');
    const vectors = JSON.parse(readFileSync(resolve(ROOT, 'blueprint/vectors-v1.json'), 'utf8'));
    const genesisHash = deploy.PREPROD_DEFAULTS.shelleyGenesisHash;

    // R1: the official Preprod genesis pin cannot be overridden; unset resolves to the pin.
    assert.equal(deploy.resolvePinnedGenesisHash('preprod', undefined), genesisHash);
    assert.equal(deploy.resolvePinnedGenesisHash('preprod', ''), genesisHash);
    assert.equal(deploy.resolvePinnedGenesisHash('preprod', genesisHash), genesisHash);
    assert.throws(() => deploy.resolvePinnedGenesisHash('preprod', 'ab'.repeat(32)), { code: 'NETWORK_MISMATCH' });
    await assert.rejects(
      deploy.prepareCandidateDescriptor({
        repoRoot: ROOT,
        network: 'preprod',
        ownerKeyHash: vectors.instances[0].ownerKeyHash,
        seedRef: vectors.instances[0].seedRef,
        genesisHash: 'ab'.repeat(32),
      }),
      { code: 'NETWORK_MISMATCH' },
    );
    assert.equal(
      deploy.PREPROD_DEFAULTS.genesisSourceUrl,
      'https://book.world.dev.cardano.org/environments/preprod/config.json',
    );
    assert.deepEqual(
      { height: deploy.PREPROD_DEFAULTS.checkpoint.height, slot: deploy.PREPROD_DEFAULTS.checkpoint.slot, hash: deploy.PREPROD_DEFAULTS.checkpoint.hash },
      { height: '5215715', slot: '134598619', hash: 'a31c9616f0eb18b62f738b160c0bff1036f2713a7ca5ab00108773d995bcf5d4' },
    );

    const tmpStateDir = mkdtempSync(join(tmpdir(), 'wp-e07-d-cand-'));
    t.after(() => rmSync(tmpStateDir, { recursive: true, force: true }));
    const stateFile = join(tmpStateDir, 'deploy-state.json');

    for (const vec of vectors.instances) {
      const perStateFile = join(tmpStateDir, `${vec.name}-state.json`);
      const res = await deploy.prepareCandidateDescriptor({
        repoRoot: ROOT,
        network: 'preprod',
        ownerKeyHash: vec.ownerKeyHash,
        seedRef: vec.seedRef,
        genesisHash,
        deployStatePath: perStateFile,
      });
      assert.equal(res.candidate.status, 'unsigned_candidate');
      assert.equal(res.candidate.blueprintSha256, vectors.blueprint.sha256);
      assert.equal(res.candidate.unappliedScriptHash, vectors.unapplied.scriptHash);
      assert.equal(res.candidate.appliedScriptHash, vec.scriptHash);
      assert.equal(res.candidate.markerPolicyId, vec.markerPolicyId);
      assert.equal(res.candidate.accountId, vec.accountId);
      assert.equal(res.candidate.frozenSeedRef, vec.seedRef);
      assert.match(res.candidate.scriptAddress, /^addr_test1/);
    }

    // Attempting to regenerate a different seed against existing state fails closed
    const first = vectors.instances[0];
    await deploy.prepareCandidateDescriptor({
      repoRoot: ROOT,
      network: 'preprod',
      ownerKeyHash: first.ownerKeyHash,
      seedRef: first.seedRef,
      genesisHash,
      deployStatePath: stateFile,
    });
    await assert.rejects(
      deploy.prepareCandidateDescriptor({
        repoRoot: ROOT,
        network: 'preprod',
        ownerKeyHash: first.ownerKeyHash,
        seedRef: `${'55'.repeat(32)}#0`,
        genesisHash,
        deployStatePath: stateFile,
      }),
      { code: 'STALE_STATE' },
    );

    // State path inside repo checkout is rejected
    await assert.rejects(
      deploy.prepareCandidateDescriptor({
        repoRoot: ROOT,
        network: 'preprod',
        ownerKeyHash: first.ownerKeyHash,
        seedRef: first.seedRef,
        genesisHash,
        deployStatePath: resolve(ROOT, 'release/preprod/state-should-fail.json'),
      }),
      { code: 'INVALID_INPUT' },
    );

    // G1 blueprint artifacts remain untouched (not regenerated)
    assert.equal(readFileSync(resolve(ROOT, 'blueprint/warppact-v1.sha256'), 'utf8'), bpShaBefore);
  });

  await t.test('runPreprodDeployment publishes reference output, creates account via E02 runtime, verifies depth >= 2, supports resume and recovery', async () => {
    const common = await import('@meshsdk/common');
    const cst = await import('@meshsdk/core-cst');
    const tx = await import('@meshsdk/transaction');
    const ownerKey = await createOwnerWebCryptoKey();
    const ownerKeyHash = ownerKey.keyHash;
    const delegateKeyHash = randomHex(28);
    const merchantAddress = v1.enterpriseAddress(randomHex(28));
    const sponsorChangeAddress = v1.enterpriseAddress(randomHex(28));
    const referenceHolderAddress = v1.enterpriseAddress(randomHex(28));
    const ownerAddress = v1.enterpriseAddress(ownerKeyHash);
    const genesisHash = deploy.PREPROD_DEFAULTS.shelleyGenesisHash;

    const chain = createPreprodFakeChain({ genesisHash });
    configureFakePreprodChain(chain, common, cst);

    const fundTxHash = randomHex(32);
    chain.addTx({
      hash: fundTxHash,
      outputs: [
        { address: ownerAddress, amount: [{ unit: 'lovelace', quantity: '110000000' }] },
        { address: ownerAddress, amount: [{ unit: 'lovelace', quantity: '10000000' }] },
        { address: ownerAddress, amount: [{ unit: 'lovelace', quantity: '5000000' }] },
        { address: ownerAddress, amount: [{ unit: 'lovelace', quantity: '45000000' }] },
      ],
    });
    chain.addBlock(chain.tip().slot + 20);

    const accounts = {
      ownerKeyHash,
      delegateKeyHash,
      merchantAddress,
      sponsorChangeAddress,
      seedRef: `${fundTxHash}#0`,
      feeUtxoRef: `${fundTxHash}#1`,
      collateralUtxoRef: `${fundTxHash}#2`,
      referenceFeeUtxoRef: `${fundTxHash}#3`,
      principal: '100000000',
      reserve: '5000000',
      sponsorFloatLovelace: '10000000',
    };

    const tempOutDir = mkdtempSync(join(tmpdir(), 'wp-e07-d-run-'));
    t.after(() => rmSync(tempOutDir, { recursive: true, force: true }));
    const statePath = join(tempOutDir, 'deploy-state.json');

    const preprodEnv = {
      WP_NETWORK: 'preprod',
      WP_SMOKE_MODE: 'authorized',
      WP_PROVIDER_URL: deploy.PREPROD_DEFAULTS.providerUrl,
      BLOCKFROST_PROJECT_ID: 'preprod_mock_key_sentinel',
      WP_PREPROD_GENESIS_HASH: genesisHash,
    };
    const clockNow = () => BigInt(1655769600000) + BigInt(chain.tip().slot - 86400) * 1000n;
    const approvals = [];

    // R2: the authorization dry run builds both unsigned bodies from the actual UTxOs without any key.
    const dryOptions = {
      repoRoot: ROOT,
      env: { ...preprodEnv, WP_SMOKE_MODE: '' },
      accounts,
      referenceHolderAddress,
      referenceChangeAddress: ownerAddress,
      ownerChangeAddress: ownerAddress,
      probeProvider: true,
      fetchImpl: chain.fetch,
      clock: clockNow,
    };
    const dry = await deploy.computeDeploymentDryRun(dryOptions);
    assert.equal(dry.status, 'TRANSACTIONS_BUILT', JSON.stringify(dry.incompleteReasons));
    assert.equal(dry.complete, true);
    assert.equal(dry.signingPath.keyMaterialRead, false);
    assert.equal(dry.chainObservedAt.checkpoint.hash, deploy.PREPROD_DEFAULTS.checkpoint.hash);
    const refPreview = dry.transactions.publishReference;
    const createPreview = dry.transactions.createAccount;
    for (const preview of [refPreview, createPreview]) {
      assert.equal(preview.network, 'preprod');
      assert.equal(preview.networkId, 0);
      assert.equal(preview.networkMagic, 1);
      assert.equal(preview.genesisHash, genesisHash);
      assert.equal(preview.txId, preview.bodyHash);
      assert.match(preview.reviewDigest, /^[0-9a-f]{64}$/);
      assert.ok(preview.requiredSigners.includes(ownerKeyHash));
      assert.ok(BigInt(preview.fee) > 0n);
      for (const i of [...preview.inputs, ...preview.collateral]) {
        assert.equal(i.address, ownerAddress);
        assert.match(i.value.lovelace, /^[0-9]+$/);
      }
      for (const o of preview.outputs) {
        assert.match(o.address, /^addr_test1/);
        assert.ok('datum' in o && 'scriptRef' in o && o.value.lovelace);
      }
      assert.ok('totalCollateral' in preview && 'collateralReturn' in preview && 'validityInterval' in preview);
    }
    assert.deepEqual(refPreview.inputs.map((i) => i.ref), [accounts.referenceFeeUtxoRef]);
    assert.equal(refPreview.inputs[0].value.lovelace, '45000000');
    assert.equal(refPreview.outputs[0].address, referenceHolderAddress);
    assert.equal(refPreview.outputs[0].scriptRef.hash, dry.candidate.appliedScriptHash);
    assert.deepEqual(refPreview.collateral, []);
    assert.deepEqual(refPreview.validityInterval, { invalidBefore: null, invalidHereafter: null });
    assert.equal(refPreview.reviewDigest, refPreview.bodyHash, 'No validity interval: digest binds the exact body');
    assert.ok(createPreview.inputs.some((i) => i.ref === accounts.seedRef));
    assert.ok(createPreview.inputs.every((i) => [accounts.seedRef, accounts.feeUtxoRef].includes(i.ref)));
    assert.deepEqual(createPreview.collateral.map((c) => c.ref), [accounts.collateralUtxoRef]);
    assert.notEqual(createPreview.validityInterval.invalidHereafter, null);
    const accountOut = createPreview.outputs.find((o) => o.address === dry.candidate.scriptAddress);
    assert.ok(accountOut?.datum?.inline, 'Account output carries the inline datum');
    assert.deepEqual(createPreview.mint, { [`${dry.candidate.appliedScriptHash}5750`]: '1' });
    assert.ok(BigInt(createPreview.totalCollateral) > 0n);
    assert.equal(createPreview.collateralReturn.address, ownerAddress);
    assert.equal(accountOut.value[`${dry.candidate.appliedScriptHash}5750`], '1');
    assert.equal(createPreview.creationTxId, createPreview.txId);
    const reviewedDigests = {
      publishReference: dry.reviewedDigests.WP_REVIEWED_REFERENCE_DIGEST,
      createAccount: dry.reviewedDigests.WP_REVIEWED_CREATE_DIGEST,
    };
    assert.equal(reviewedDigests.publishReference, refPreview.reviewDigest);
    assert.equal(reviewedDigests.createAccount, createPreview.reviewDigest);
    assert.equal(JSON.stringify(dry).includes(preprodEnv.BLOCKFROST_PROJECT_ID), false);

    // Lead condition on the review digest: the validity interval is outside the digest, so the live path
    // bounds it separately against the current chain slot, before any approval prompt.
    {
      const cst2 = await import('@meshsdk/core-cst');
      const era = (await deploy.buildPreprodProfile({
        network: 'preprod',
        providerUrl: deploy.PREPROD_DEFAULTS.providerUrl,
        projectId: preprodEnv.BLOCKFROST_PROJECT_ID,
        fetchImpl: chain.fetch,
      })).profile.era;
      const ttlSlots = BigInt(era.ttlSlots);
      assert.notEqual(createPreview.validityInterval.invalidBefore, null, 'E07D-4: real Create body reports its key-8 start');
      const upper = BigInt(createPreview.validityInterval.invalidHereafter);
      // The engine builds from = max(tip, clock slot); a real body's invalid_before is that slot, and the
      // current slot at check time is at least that.
      const current = BigInt(createPreview.validityInterval.invalidBefore);
      const limit = current + ttlSlots + 1n;
      const winArgs = { currentSlot: current, ttlSlots, stage: 'create_account' };
      assert.doesNotThrow(() => deploy.assertValidityWindow(createPreview, winArgs));
      assert.ok(upper > current && upper <= limit);

      // E07D-4 regression: the preview must report the real body's key-8 (invalid_before) value. Read it
      // straight from the raw body CBOR, independent of the Mesh prototype field names.
      {
        const { Cbor, CborMap, CborUInt } = await import('@harmoniclabs/cbor');
        const bodyMap = Cbor.parse(Buffer.from(createPreview.bodyCborHex, 'hex'));
        assert.ok(bodyMap instanceof CborMap);
        const keyed = new Map(bodyMap.map.map(({ k, v }) => [Number(k.num), v]));
        assert.ok(keyed.get(8) instanceof CborUInt, 'real Create body carries key 8 (invalid_before)');
        assert.ok(keyed.get(3) instanceof CborUInt, 'real Create body carries key 3 (invalid_hereafter)');
        const rawBefore = String(keyed.get(8).num);
        const rawAfter = String(keyed.get(3).num);
        assert.equal(createPreview.validityInterval.invalidBefore, rawBefore, 'preview invalidBefore equals body key 8');
        assert.notEqual(createPreview.validityInterval.invalidBefore, null);
        assert.equal(createPreview.validityInterval.invalidHereafter, rawAfter, 'preview invalidHereafter equals body key 3');
        // The dry run's own validity check ran with a non-null invalid_before: refuse a real built Create
        // preview whose invalid_before is later than the current slot, before any prompt.
        const before = BigInt(rawBefore);
        assert.equal(before, current);
        assert.throws(
          () => deploy.assertValidityWindow(createPreview, { ...winArgs, currentSlot: before - 1n }),
          { code: 'STALE_STATE' },
        );
        assert.doesNotThrow(() => deploy.assertValidityWindow(createPreview, { ...winArgs, currentSlot: before }));
        assert.doesNotThrow(() => deploy.assertValidityWindow(createPreview, { ...winArgs, currentSlot: before + 1n }));
      }

      // (a) Same body with only invalid_hereafter changed: identical review digest, refused by the window.
      const ttlHex = `031a${Number(upper).toString(16).padStart(8, '0')}`;
      assert.equal(createPreview.bodyCborHex.split(ttlHex).length, 2, 'ttl entry found exactly once');
      const farUpper = upper + 100_000n;
      const farBody = createPreview.bodyCborHex.replace(ttlHex, `031a${Number(farUpper).toString(16).padStart(8, '0')}`);
      assert.equal(deploy.reviewDigestOfBody(farBody), createPreview.reviewDigest, 'digest ignores the interval');
      assert.notEqual(farBody, createPreview.bodyCborHex);
      const farPreview = { ...createPreview, validityInterval: { ...createPreview.validityInterval, invalidHereafter: String(farUpper) } };
      assert.throws(() => deploy.assertValidityWindow(farPreview, winArgs), { code: 'STALE_STATE' });
      // One slot beyond current + ttl + 1 is refused; exactly current + ttl + 1 is accepted.
      const edge = (n) => ({ ...createPreview, validityInterval: { invalidBefore: null, invalidHereafter: String(n) } });
      assert.doesNotThrow(() => deploy.assertValidityWindow(edge(limit), winArgs));
      assert.throws(() => deploy.assertValidityWindow(edge(limit + 1n), winArgs), { code: 'STALE_STATE' });
      // Already expired upper bound is refused.
      assert.throws(() => deploy.assertValidityWindow(edge(current), winArgs), { code: 'STALE_STATE' });
      // invalid_before later than the current slot is refused; one at or before it is accepted.
      const withBefore = (n) => ({ ...createPreview, validityInterval: { invalidBefore: String(n), invalidHereafter: String(upper) } });
      assert.doesNotThrow(() => deploy.assertValidityWindow(withBefore(current), winArgs));
      assert.throws(() => deploy.assertValidityWindow(withBefore(current + 1n), winArgs), { code: 'STALE_STATE' });

      // (b) A Create body with no ttl is refused (and the digest cannot tell the difference).
      const noTtlBody = createPreview.bodyCborHex.replace(ttlHex, '');
      assert.notEqual(noTtlBody, createPreview.bodyCborHex);
      assert.equal(deploy.reviewDigestOfBody(noTtlBody.replace(/^a(.)/, (_m, n) => `a${(parseInt(n, 16) - 1).toString(16)}`)), createPreview.reviewDigest);
      const noTtlPreview = { ...createPreview, validityInterval: { invalidBefore: null, invalidHereafter: null } };
      assert.throws(() => deploy.assertValidityWindow(noTtlPreview, winArgs), { code: 'INVALID_INPUT' });
      // Reference publish must carry no interval at all (its digest is its exact body hash).
      assert.doesNotThrow(() => deploy.assertValidityWindow(refPreview, { stage: 'publish_reference', currentSlot: 0, ttlSlots: 0 }));
      assert.throws(
        () => deploy.assertValidityWindow({ ...refPreview, validityInterval: { invalidBefore: null, invalidHereafter: '1' } }, { stage: 'publish_reference', currentSlot: 0, ttlSlots: 0 }),
        { code: 'INVALID_INPUT' },
      );
      void cst2;
    }

    // Re-running the dry run on a later tip yields the same review digests (validity interval excluded).
    chain.addBlock(chain.tip().slot + 20);
    const dryAgain = await deploy.computeDeploymentDryRun(dryOptions);
    assert.deepEqual(dryAgain.reviewedDigests, dry.reviewedDigests);

    // R1 negatives on the dry-run path: genesis override, era parameters, checkpoint pin.
    await assert.rejects(
      deploy.computeDeploymentDryRun({ ...dryOptions, env: { ...dryOptions.env, WP_PREPROD_GENESIS_HASH: 'cd'.repeat(32) } }),
      { code: 'NETWORK_MISMATCH' },
    );
    for (const tamper of [{ epochLength: 86400 }, { slotLength: 2 }, { systemStartSec: 1654041601 }]) {
      const badChain = createPreprodFakeChain({ genesisHash, ...tamper });
      await assert.rejects(
        deploy.probeProviderReadiness({
          network: 'preprod',
          providerUrl: deploy.PREPROD_DEFAULTS.providerUrl,
          projectId: preprodEnv.BLOCKFROST_PROJECT_ID,
          fetchImpl: badChain.fetch,
        }),
        { code: 'NETWORK_MISMATCH' },
        JSON.stringify(tamper),
      );
      await assert.rejects(deploy.computeDeploymentDryRun({ ...dryOptions, fetchImpl: badChain.fetch }), {
        code: 'NETWORK_MISMATCH',
      });
    }
    const profileArgs = {
      network: 'preprod',
      providerUrl: deploy.PREPROD_DEFAULTS.providerUrl,
      projectId: preprodEnv.BLOCKFROST_PROJECT_ID,
    };
    await assert.rejects(
      deploy.buildPreprodProfile({ ...profileArgs, genesisHash: 'cd'.repeat(32), fetchImpl: chain.fetch }),
      { code: 'NETWORK_MISMATCH' },
    );
    await assert.rejects(
      deploy.buildPreprodProfile({ ...profileArgs, fetchImpl: createPreprodFakeChain({ checkpointHash: randomHex(32) }).fetch }),
      { code: 'NETWORK_MISMATCH' },
    );
    await assert.rejects(
      deploy.buildPreprodProfile({ ...profileArgs, fetchImpl: createPreprodFakeChain({ checkpointSlot: 134598620 }).fetch }),
      { code: 'NETWORK_MISMATCH' },
    );
    await assert.rejects(
      deploy.buildPreprodProfile({ ...profileArgs, fetchImpl: createPreprodFakeChain({ baseHeight: 100 }).fetch }),
      { code: 'NETWORK_MISMATCH' },
    );
    await assert.rejects(
      deploy.buildPreprodProfile({ ...profileArgs, checkpointHeight: '5215700', fetchImpl: chain.fetch }),
      { code: 'NETWORK_MISMATCH' },
    );
    const pinnedProfile = await deploy.buildPreprodProfile({ ...profileArgs, fetchImpl: chain.fetch });
    assert.deepEqual(pinnedProfile.profile.checkpoint, { height: '5215715', hash: deploy.PREPROD_DEFAULTS.checkpoint.hash });
    assert.equal(pinnedProfile.profile.genesisHash, genesisHash);

    // R2 negatives: placeholders, incomplete inputs, foreign seed/collateral, non-ADA collateral.
    for (const placeholder of [
      { delegateKeyHash: '22'.repeat(28) },
      { seedRef: `${'44'.repeat(32)}#0` },
      { merchantAddress: v1.enterpriseAddress('33'.repeat(28)) },
    ]) {
      await assert.rejects(deploy.computeDeploymentDryRun({ ...dryOptions, accounts: { ...accounts, ...placeholder } }), {
        code: 'INVALID_INPUT',
      });
    }
    const { referenceFeeUtxoRef: _omitRefFee, ...withoutRefFee } = accounts;
    const incomplete = await deploy.computeDeploymentDryRun({ ...dryOptions, accounts: withoutRefFee });
    assert.equal(incomplete.status, 'INCOMPLETE');
    assert.equal(incomplete.complete, false);
    assert.equal(incomplete.candidate, null);
    assert.equal(incomplete.transactions, null);
    assert.match(incomplete.incompleteReasons.join(' '), /WP_REFERENCE_FEE_UTXO_REF/);
    const noProbe = await deploy.computeDeploymentDryRun({ ...dryOptions, probeProvider: false });
    assert.equal(noProbe.status, 'INCOMPLETE');
    assert.equal(noProbe.transactions, null);
    assert.match(noProbe.incompleteReasons.join(' '), /--probe/);

    const strayTxHash = randomHex(32);
    const foreignAddress = v1.enterpriseAddress(randomHex(28));
    chain.addTx({
      hash: strayTxHash,
      outputs: [
        { address: foreignAddress, amount: [{ unit: 'lovelace', quantity: '110000000' }] },
        { address: foreignAddress, amount: [{ unit: 'lovelace', quantity: '5000000' }] },
        {
          address: ownerAddress,
          amount: [
            { unit: 'lovelace', quantity: '5000000' },
            { unit: `${randomHex(28)}74657374`, quantity: '1' },
          ],
        },
      ],
    });
    chain.addBlock(chain.tip().slot + 20);
    for (const foreign of [
      { seedRef: `${strayTxHash}#0` },
      { collateralUtxoRef: `${strayTxHash}#1` },
      { collateralUtxoRef: `${strayTxHash}#2` },
      { referenceFeeUtxoRef: `${strayTxHash}#1` },
    ]) {
      await assert.rejects(
        deploy.computeDeploymentDryRun({ ...dryOptions, accounts: { ...accounts, ...foreign } }),
        { code: 'INVALID_INPUT' },
        JSON.stringify(foreign),
      );
    }

    // R2 live binding: missing or mismatched reviewed digest stops before any approval prompt.
    let promptedOnMismatch = false;
    for (const [digests, code] of [
      [{}, 'SCOPE_DENIED'],
      [{ ...reviewedDigests, publishReference: randomHex(32) }, 'STALE_STATE'],
    ]) {
      await assert.rejects(
        deploy.runPreprodDeployment({
          repoRoot: ROOT,
          env: preprodEnv,
          accounts,
          referenceHolderAddress,
          referenceChangeAddress: ownerAddress,
          ownerChangeAddress: ownerAddress,
          deployStatePath: join(tempOutDir, `digest-${code}.json`),
          reviewedDigests: digests,
          fetchImpl: chain.fetch,
          clock: clockNow,
          approveSubmit: async () => {
            promptedOnMismatch = true;
            return true;
          },
          signReferenceTx: async () => '00',
          signCreationTx: async () => '00',
        }),
        { code },
      );
    }
    assert.equal(promptedOnMismatch, false, 'No approval prompt is reached without the reviewed body');
    assert.equal(chain.submittedHexes.length, 0);

    // 1. Refuse unauthorized / rejected submissions fail-closed
    await assert.rejects(
      deploy.runPreprodDeployment({
        repoRoot: ROOT,
        env: { ...preprodEnv, WP_SMOKE_MODE: '' },
        accounts,
        referenceHolderAddress,
        referenceChangeAddress: ownerAddress,
        ownerChangeAddress: ownerAddress,
        deployStatePath: statePath,
        reviewedDigests,
        fetchImpl: chain.fetch,
        approveSubmit: async () => true,
        signReferenceTx: async () => '00',
        signCreationTx: async () => '00',
      }),
      { code: 'SCOPE_DENIED' },
    );
    await assert.rejects(
      deploy.runPreprodDeployment({
        repoRoot: ROOT,
        env: preprodEnv,
        accounts,
        referenceHolderAddress,
        referenceChangeAddress: ownerAddress,
        ownerChangeAddress: ownerAddress,
        deployStatePath: statePath,
        reviewedDigests,
        fetchImpl: chain.fetch,
        approveSubmit: async () => false,
        signReferenceTx: async () => '00',
        signCreationTx: async () => '00',
      }),
      { code: 'SCOPE_DENIED' },
    );

    // Fresh state file after negative check above
    rmSync(statePath, { force: true });

    // 2. Simulate interruption right after Create submission fails before confirmation, then verify resume
    let interrupted = true;
    const signRef = async (refBuilt) => {
      const w = await ownerKey.witnessSet(refBuilt.bodyCborHex);
      return tx.addWitnesses(refBuilt.unsignedTxCborHex, w);
    };
    const signCreate = async (created) => {
      const w = await ownerKey.witnessSet(created.draft.bodyCborHex);
      return created.assemble(w);
    };

    const firstRun = await deploy.runPreprodDeployment({
      repoRoot: ROOT,
      env: preprodEnv,
      accounts,
      referenceHolderAddress,
      referenceChangeAddress: ownerAddress,
      ownerChangeAddress: ownerAddress,
      deployStatePath: statePath,
      reviewedDigests,
      fetchImpl: chain.fetch,
      clock: clockNow,
      minConfirmations: '2',
      pollIntervalMs: 0,
      onWaitConfirmation: async () => {
        chain.addBlock(chain.tip().slot + 20);
      },
      approveSubmit: async (stage, detail) => {
        approvals.push({ stage, id: detail.txId ?? detail.creationTxId });
        // The approval prompt receives the full preview bound to the reviewed dry-run digest.
        assert.equal(
          detail.preview.reviewDigest,
          stage === 'publish_reference' ? reviewedDigests.publishReference : reviewedDigests.createAccount,
        );
        assert.equal(detail.preview.txId, detail.txId ?? detail.creationTxId);
        return true;
      },
      signReferenceTx: signRef,
      signCreationTx: async (created) => {
        if (interrupted) {
          interrupted = false;
          throw new v1.ContractError('PROVIDER_UNAVAILABLE', 'Simulated interrupt before Creation broadcast');
        }
        return signCreate(created);
      },
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      tooling: { node: process.version, npm: '10.9.4', aiken: 'v1.1.24' },
    }).catch((e) => ({ error: e }));

    assert.equal(firstRun.error?.code, 'PROVIDER_UNAVAILABLE');
    assert.equal(chain.submittedHexes.length, 1, 'Only PublishReference was submitted before interrupt');

    // On resume after Create signing was recorded as prospective creationTxId without broadcast,
    // verify fail-closed RECONCILE_REQUIRED blocks blind double-spend!
    await assert.rejects(
      deploy.runPreprodDeployment({
        repoRoot: ROOT,
        env: preprodEnv,
        accounts,
        referenceHolderAddress,
        referenceChangeAddress: ownerAddress,
        ownerChangeAddress: ownerAddress,
        deployStatePath: statePath,
        reviewedDigests,
        fetchImpl: chain.fetch,
        clock: clockNow,
        approveSubmit: async () => true,
        signReferenceTx: signRef,
        signCreationTx: signCreate,
      }),
      { code: 'RECONCILE_REQUIRED' },
    );

    // Clear ONLY unresolved prospectiveCreate from state (preserving confirmed referenceTxOutRef),
    // then resume cleanly: verifies reference is NOT republished and Creation completes + confirms!
    const savedState = JSON.parse(readFileSync(statePath, 'utf8'));
    delete savedState.descriptor;
    delete savedState.prospectiveCreationTxId;
    writeFileSync(statePath, `${JSON.stringify(savedState, null, 2)}\n`);

    const resumed = await deploy.runPreprodDeployment({
      repoRoot: ROOT,
      env: preprodEnv,
      accounts,
      referenceHolderAddress,
      referenceChangeAddress: ownerAddress,
      ownerChangeAddress: ownerAddress,
      deployStatePath: statePath,
      reviewedDigests,
      fetchImpl: chain.fetch,
      clock: clockNow,
      minConfirmations: '2',
      pollIntervalMs: 0,
      onWaitConfirmation: async () => {
        chain.addBlock(chain.tip().slot + 20);
      },
      approveSubmit: async (stage, detail) => {
        approvals.push({ stage, id: detail.txId ?? detail.creationTxId });
        return true;
      },
      signReferenceTx: signRef,
      signCreationTx: signCreate,
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      tooling: { node: process.version, npm: '10.9.4', aiken: 'v1.1.24' },
      writeManifest: false,
    });

    assert.equal(chain.submittedHexes.length, 2, 'Resumed deployment never republished reference output');
    assert.equal(resumed.manifest.network, 'preprod');
    assert.equal(resumed.manifest.appliedScriptHash, resumed.descriptor.scriptHash);
    assert.equal(resumed.manifest.referenceTxOutRef, savedState.referenceTxOutRef);
    assert.equal(resumed.manifest.creationTxId, resumed.descriptor.creationTxId);
    assert.equal(BigInt(resumed.manifest.confirmation.depth) >= 2n, true);
    deploy.validateExpectedManifest(resumed.manifest, {
      expectedGenesisHash: genesisHash,
      expectedOwnerKeyHash: ownerKeyHash,
      expectedSeedRef: accounts.seedRef,
    });

    // Rejects insufficient confirmation depth (< 2)
    await assert.rejects(
      deploy.verifyPreprodDeployment({
        repoRoot: ROOT,
        network: 'preprod',
        providerUrl: deploy.PREPROD_DEFAULTS.providerUrl,
        projectId: preprodEnv.BLOCKFROST_PROJECT_ID,
        fetchImpl: chain.fetch,
        descriptor: resumed.descriptor,
        referenceTxOutRef: resumed.referenceTxOutRef,
        referenceHolderAddress,
        provider: {
          async verifyCreation() { return true; },
          async snapshot() { return { outputs: [{}] }; },
        },
        minConfirmations: '1',
        sourceSha: resumed.manifest.sourceSha,
      }),
      { code: 'INVALID_INPUT' },
    );

    // Rejects putting reference script on owner address (blockfrost.ts lists owner UTxOs cleanly otherwise)
    await assert.rejects(
      deploy.runPreprodDeployment({
        repoRoot: ROOT,
        env: preprodEnv,
        accounts,
        referenceHolderAddress: ownerAddress,
        referenceChangeAddress: ownerAddress,
        ownerChangeAddress: ownerAddress,
        deployStatePath: join(tempOutDir, 'owner-holder-fail.json'),
        reviewedDigests,
        fetchImpl: chain.fetch,
        approveSubmit: async () => true,
        signReferenceTx: signRef,
        signCreationTx: signCreate,
      }),
      { code: 'INVALID_INPUT' },
    );

    // Verify startOwnerRecovery pairs and reads the confirmed Preprod account with pinned Aiken
    const manifestTmp = join(tempOutDir, 'manifest.json');
    const descriptorTmp = join(tempOutDir, 'descriptor.json');
    const pairingTmp = join(tempOutDir, 'pairing.json');
    const operatorCode = 'ef'.repeat(32);
    writeFileSync(manifestTmp, JSON.stringify(resumed.manifest));
    writeFileSync(descriptorTmp, JSON.stringify(resumed.descriptor));
    writeFileSync(pairingTmp, JSON.stringify({ operatorCode }));
    const bundle = readFileSync(resolve(ROOT, 'off-chain/engine/dist/browser.bundle.js'), 'utf8');

    const recovery = await deploy.startOwnerRecovery({
      repoRoot: ROOT,
      port: 0,
      env: {
        WP_NETWORK: 'preprod',
        WP_PROVIDER_URL: deploy.PREPROD_DEFAULTS.providerUrl,
        BLOCKFROST_PROJECT_ID: preprodEnv.BLOCKFROST_PROJECT_ID,
        WP_MANIFEST: manifestTmp,
        WP_OWNER_DESCRIPTOR: descriptorTmp,
        WP_PAIRING_FILE: pairingTmp,
      },
      fetchImpl: chain.fetch,
      browserBundle: bundle,
      clock: clockNow,
    });
    try {
      const healthRes = await fetch(`${recovery.origin}/health`);
      assert.equal((await healthRes.json()).ready, true);
      const pairRes = await fetch(`${recovery.origin}/owner/v1/session`, {
        method: 'POST',
        headers: { origin: recovery.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: operatorCode }),
      });
      assert.equal(pairRes.status, 200);
      const cookie = pairRes.headers.get('set-cookie').split(';')[0];
      const acctRes = await fetch(
        `${recovery.origin}/owner/v1/accounts/${encodeURIComponent(resumed.descriptor.accountId)}`,
        { headers: { cookie } },
      );
      assert.equal(acctRes.status, 200);
      const acct = await acctRes.json();
      assert.equal(acct.principal, '100000000');
      assert.equal(acct.reserve, '5000000');
      assert.equal(acct.confidence, 'confirmed');
    } finally {
      await recovery.close();
    }
  });

  await t.test('CLI --deploy-preprod and --recover-owner fail closed without secrets and leave the committed manifest untouched', () => {
    assertCommittedManifestValid();
    const sentinel = 'preprod_secret_key_sentinel_987';
    for (const flag of ['--deploy-preprod', '--recover-owner']) {
      const res = spawnSync(process.execPath, ['release/frontend.mjs', flag], {
        cwd: ROOT,
        env: { ...process.env, WP_NETWORK: 'preprod', BLOCKFROST_PROJECT_ID: sentinel },
        encoding: 'utf8',
      });
      assert.notEqual(res.status, 0, `${flag} must fail closed`);
      assert.ok(!res.stdout.includes(sentinel));
      assert.ok(!res.stderr.includes(sentinel));
    }

    // R1: a non-official WP_PREPROD_GENESIS_HASH is refused on both the dry-run and live CLI paths.
    const vec0 = JSON.parse(readFileSync(resolve(ROOT, 'blueprint/vectors-v1.json'), 'utf8')).instances[0];
    for (const args of [['--deploy-preprod', '--dry-run', '--json'], ['--deploy-preprod', '--confirm-submit']]) {
      const badGenesis = spawnSync(process.execPath, ['release/frontend.mjs', ...args], {
        cwd: ROOT,
        env: { ...process.env, WP_NETWORK: 'preprod', WP_PREPROD_GENESIS_HASH: 'ab'.repeat(32) },
        encoding: 'utf8',
      });
      assert.equal(badGenesis.status, 2, badGenesis.stderr);
      assert.match(badGenesis.stderr, /NETWORK_MISMATCH/);
    }

    // R2: without configured accounts the dry run reports INCOMPLETE, exits non-zero and never
    // substitutes placeholder identities or estimates.
    const tmpDryDir = mkdtempSync(join(tmpdir(), 'wp-e07-d-dry-'));
    t.after(() => rmSync(tmpDryDir, { recursive: true, force: true }));
    const dryStatePath = join(tmpDryDir, 'dry-state.json');
    const dryRes = spawnSync(
      process.execPath,
      ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          WP_NETWORK: 'preprod',
          WP_OWNER_KEY_HASH: vec0.ownerKeyHash,
          WP_SEED_REF: vec0.seedRef,
          WP_DEPLOY_STATE_FILE: dryStatePath,
        },
        encoding: 'utf8',
      },
    );
    assert.equal(dryRes.status, 1, dryRes.stderr);
    const dryJson = JSON.parse(dryRes.stdout);
    assert.equal(dryJson.status, 'INCOMPLETE');
    assert.equal(dryJson.complete, false);
    assert.equal(dryJson.candidate, null);
    assert.equal(dryJson.transactions, null);
    assert.equal(dryJson.reviewedDigests, null);
    assert.match(dryJson.incompleteReasons.join(' '), /WP_DELEGATE_KEY_HASH/);
    assert.equal(existsSync(dryStatePath), false, 'Incomplete dry run must not freeze a seed');
    assert.equal(dryJson.preflight.ready, false);
    assert.equal(dryJson.officialPreprodConfig.networkMagic, 1);
    assert.equal(dryJson.officialPreprodConfig.networkId, 0);
    assert.equal(dryJson.officialPreprodConfig.systemStart, '2022-06-01T00:00:00Z');
    assert.equal(dryJson.officialPreprodConfig.epochLength, 432000);
    assert.equal(dryJson.officialPreprodConfig.slotLength, 1);
    assert.equal(
      dryJson.officialPreprodConfig.shelleyGenesisHash,
      '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',
    );
    assert.equal(
      dryJson.officialPreprodConfig.byronGenesisHash,
      'd4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937',
    );
    assert.equal(
      dryJson.officialPreprodConfig.genesisSourceUrl,
      'https://book.world.dev.cardano.org/environments/preprod/config.json',
    );
    assert.equal(dryJson.officialPreprodConfig.checkpoint.height, '5215715');
    assert.equal(dryJson.officialPreprodConfig.checkpoint.slot, '134598619');
    assert.equal(
      dryJson.officialPreprodConfig.checkpoint.hash,
      'a31c9616f0eb18b62f738b160c0bff1036f2713a7ca5ab00108773d995bcf5d4',
    );
    assert.equal(
      dryJson.officialPreprodConfig.facilitatorUrl,
      'https://x402.preprod.cardanofoundation.org',
    );
    assert.equal(dryJson.officialPreprodConfig.minConfirmations, '2');
    assert.equal(dryJson.signingPath.keyMaterialRead, false);
    assert.match(dryJson.signingPath.envLoader, /WP_OPERATOR_ENV/);
    assert.match(dryJson.signingPath.keyLoader, /WP_OWNER_KEY_FILE/);
    assertManifestUnchanged();

    // Pinned Aiken v1.1.24 prerequisite is enforced fail-closed and documented in README + release/README
    const noAikenRes = spawnSync(
      process.execPath,
      ['-e', "import('./release/frontend.mjs').then((m) => m.ensurePinnedAiken()).catch((e) => { console.error(e.code); process.exit(1); });"],
      {
        cwd: ROOT,
        env: { PATH: '' },
        encoding: 'utf8',
      },
    );
    assert.notEqual(noAikenRes.status, 0);
    assert.match(noAikenRes.stderr, /PROVIDER_UNAVAILABLE/);
    assert.match(readFileSync(resolve(ROOT, 'README.md'), 'utf8'), /aiken v1\.1\.24|Aiken `v1\.1\.24`/i);
    assert.match(readFileSync(resolve(ROOT, 'release/README.md'), 'utf8'), /aiken v1\.1\.24|Aiken `v1\.1\.24`/i);
  });

  await t.test('external WP_OPERATOR_ENV and 0600 WP_OWNER_KEY_FILE sign PublishReference + Create via Mesh keySigner', async () => {
    const { blake2b } = await import('blakejs');
    const common = await import('@meshsdk/common');
    const cst = await import('@meshsdk/core-cst');
    const tx = await import('@meshsdk/transaction');
    const extDir = mkdtempSync(join(tmpdir(), 'wp-e07-d-extop-'));
    t.after(() => rmSync(extDir, { recursive: true, force: true }));

    // Generate disposable Ed25519 owner keypair outside repo in Shelley JSON format (cborHex 5820+seed)
    const ownerPair = generateKeyPairSync('ed25519');
    const ownerPub = ownerPair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    const ownerPriv = ownerPair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
    const ownerKeyHash = Buffer.from(blake2b(ownerPub, undefined, 28)).toString('hex');
    const ownerKeyFile = join(extDir, 'owner.skey');
    writeFileSync(
      ownerKeyFile,
      `${JSON.stringify({ type: 'PaymentSigningKeyShelley_ed25519', description: 'Disposable Preprod owner test key', cborHex: `5820${ownerPriv.toString('hex')}` }, null, 2)}\n`,
      { mode: 0o600 },
    );

    if (process.platform !== 'win32') {
      chmodSync(ownerKeyFile, 0o644);
      assert.throws(() => deploy.loadExternalSigningKey(ownerKeyFile, ROOT), { code: 'INVALID_INPUT' });
      chmodSync(ownerKeyFile, 0o600);
    }
    assert.throws(() => deploy.loadExternalSigningKey(resolve(ROOT, 'README.md'), ROOT), { code: 'INVALID_INPUT' });
    assert.throws(() => deploy.loadExternalSigningKey('README.md', ROOT), { code: 'INVALID_INPUT' });

    const delegateHash = randomHex(28);
    const merchantHash = randomHex(28);
    const sponsorHash = randomHex(28);
    const refHolderHash = randomHex(28);
    const ownerAddr = v1.enterpriseAddress(ownerKeyHash);
    const merchantAddr = v1.enterpriseAddress(merchantHash);
    const sponsorAddr = v1.enterpriseAddress(sponsorHash);
    const refHolderAddr = v1.enterpriseAddress(refHolderHash);

    const genesisHash = deploy.PREPROD_DEFAULTS.shelleyGenesisHash;
    const chain = createPreprodFakeChain({ genesisHash });
    configureFakePreprodChain(chain, common, cst);
    const refFeeTx = randomHex(32);
    const seedTx = randomHex(32);
    const feeTx = randomHex(32);
    const colTx = randomHex(32);
    chain.addBlock(chain.tip().slot + 20);
    chain.addTx({ hash: refFeeTx, inputs: [], outputs: [{ address: ownerAddr, amount: [{ unit: 'lovelace', quantity: '35000000' }] }] });
    chain.addTx({ hash: seedTx, inputs: [], outputs: [{ address: ownerAddr, amount: [{ unit: 'lovelace', quantity: '30000000' }] }] });
    chain.addTx({ hash: feeTx, inputs: [], outputs: [{ address: ownerAddr, amount: [{ unit: 'lovelace', quantity: '5000000' }] }] });
    chain.addTx({ hash: colTx, inputs: [], outputs: [{ address: ownerAddr, amount: [{ unit: 'lovelace', quantity: '5000000' }] }] });
    chain.addBlock(chain.tip().slot + 20);
    chain.addBlock(chain.tip().slot + 20);

    const extEnvFile = join(extDir, 'operator.env');
    const extStateFile = join(extDir, 'deploy-state.json');
    const projId = 'preprod_dummy_ext_operator_test_id';
    writeFileSync(
      extEnvFile,
      [
        'WP_NETWORK=preprod',
        `BLOCKFROST_PROJECT_ID=${projId}`,
        `WP_PREPROD_GENESIS_HASH=${genesisHash}`,
        `WP_OWNER_KEY_HASH=${ownerKeyHash}`,
        `WP_OWNER_KEY_FILE=${ownerKeyFile}`,
        `WP_DELEGATE_KEY_HASH=${delegateHash}`,
        `WP_MERCHANT_ADDRESS=${merchantAddr}`,
        `WP_SPONSOR_CHANGE_ADDRESS=${sponsorAddr}`,
        `WP_REFERENCE_ADDRESS=${refHolderAddr}`,
        `WP_SEED_REF=${seedTx}#0`,
        `WP_FEE_UTXO_REF=${feeTx}#0`,
        `WP_REFERENCE_FEE_UTXO_REF=${refFeeTx}#0`,
        `WP_COLLATERAL_UTXO_REF=${colTx}#0`,
        'WP_PRINCIPAL=25000000',
        'WP_RESERVE=5000000',
        'WP_SPONSOR_FLOAT=10000000',
        'WP_DEPLOYMENT_CONFIRMATIONS=2',
        `WP_DEPLOY_STATE_FILE=${extStateFile}`,
      ].join('\n') + '\n',
      { mode: 0o600 },
    );

    // Inside-repo WP_OPERATOR_ENV must fail closed
    const badEnvRes = spawnSync(
      process.execPath,
      ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
      { cwd: ROOT, env: { ...process.env, WP_OPERATOR_ENV: resolve(ROOT, '.env.example') }, encoding: 'utf8' },
    );
    assert.notEqual(badEnvRes.status, 0);
    assert.match(badEnvRes.stderr, /INVALID_INPUT/);

    // External WP_OPERATOR_ENV feeds --deploy-preprod --dry-run; without --probe it derives the
    // configured candidate but reports INCOMPLETE (no transaction bodies) and exits non-zero.
    const extDryRes = spawnSync(
      process.execPath,
      ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
      { cwd: ROOT, env: { ...process.env, WP_OPERATOR_ENV: extEnvFile }, encoding: 'utf8' },
    );
    assert.equal(extDryRes.status, 1, extDryRes.stderr);
    assert.ok(!extDryRes.stdout.includes(projId), 'dry-run JSON must not expose BLOCKFROST_PROJECT_ID');
    const extDry = JSON.parse(extDryRes.stdout);
    assert.equal(extDry.status, 'INCOMPLETE');
    assert.match(extDry.incompleteReasons.join(' '), /--probe/);
    assert.equal(extDry.candidate.identitySource, 'configured_accounts');
    assert.equal(extDry.candidate.parameters.ownerKeyHash, ownerKeyHash);
    assert.equal(extDry.signingPath.keyMaterialRead, false);

    // With --probe semantics (injected fake chain) the operator-env dry run builds both bodies.
    const extClock = () => BigInt(1655769600000) + BigInt(chain.tip().slot - 86400) * 1000n;
    const extDryProbe = await deploy.computeDeploymentDryRun({
      repoRoot: ROOT,
      env: { WP_OPERATOR_ENV: extEnvFile },
      probeProvider: true,
      fetchImpl: chain.fetch,
      clock: extClock,
    });
    assert.equal(extDryProbe.status, 'TRANSACTIONS_BUILT', JSON.stringify(extDryProbe.incompleteReasons));
    assert.equal(extDryProbe.creationBounds.principalLovelace, '25000000');
    assert.equal(extDryProbe.creationBounds.reserveLovelace, '5000000');
    assert.equal(extDryProbe.creationBounds.accountOutputLovelace, '30000000');
    assert.equal(extDryProbe.signingPath.keyMaterialRead, false);
    assert.ok(!JSON.stringify(extDryProbe).includes(projId));

    // Owner key hash verification fails closed when WP_OWNER_KEY_FILE disagrees with WP_OWNER_KEY_HASH
    const wrongPair = generateKeyPairSync('ed25519');
    const wrongPriv = wrongPair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
    const wrongKeyFile = join(extDir, 'wrong-owner.skey');
    writeFileSync(
      wrongKeyFile,
      `${JSON.stringify({ type: 'PaymentSigningKeyShelley_ed25519', cborHex: `5820${wrongPriv.toString('hex')}` })}\n`,
      { mode: 0o600 },
    );
    assert.throws(
      () => deploy.loadExternalSigningKey(wrongKeyFile, ROOT, ownerKeyHash),
      { code: 'INVALID_INPUT' },
    );
    // The dry run never reads key material, so even a mismatched key file is not opened there;
    // the live path and preflight still refuse it.
    const wrongKeyDry = await deploy.computeDeploymentDryRun({
      repoRoot: ROOT,
      env: { WP_OPERATOR_ENV: extEnvFile, WP_OWNER_KEY_FILE: wrongKeyFile },
    });
    assert.equal(wrongKeyDry.signingPath.keyMaterialRead, false);
    assert.ok(!wrongKeyDry.preflight.blockers.some((b) => b.area === 'ownerKey'));
    const wrongPreflight = await deploy.resolveDeploymentPreflight({
      repoRoot: ROOT,
      env: { WP_OPERATOR_ENV: extEnvFile, WP_OWNER_KEY_FILE: wrongKeyFile, WP_SMOKE_MODE: 'authorized' },
      accounts: {
        ownerKeyHash,
        delegateKeyHash: delegateHash,
        merchantAddress: merchantAddr,
        sponsorChangeAddress: sponsorAddr,
        seedRef: `${seedTx}#0`,
        feeUtxoRef: `${feeTx}#0`,
        referenceFeeUtxoRef: `${refFeeTx}#0`,
        collateralUtxoRef: `${colTx}#0`,
        principal: '25000000',
        reserve: '5000000',
      },
    });
    assert.equal(wrongPreflight.ready, false);
    assert.ok(wrongPreflight.blockers.some((b) => b.area === 'ownerKey' && b.code === 'INVALID_INPUT'));

    // Symlink rejection (directory symlink/junction everywhere + direct/dangling file symlinks where OS allows)
    const symDir = join(tmpdir(), `wp-e07-d-sym-${process.pid}-${Date.now()}`);
    t.after(() => rmSync(symDir, { recursive: true, force: true }));
    symlinkSync(extDir, symDir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () => deploy.loadExternalSigningKey(join(symDir, 'owner.skey'), ROOT, ownerKeyHash),
      { code: 'INVALID_INPUT' },
    );
    const symEnvRes = spawnSync(
      process.execPath,
      ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
      { cwd: ROOT, env: { ...process.env, WP_OPERATOR_ENV: join(symDir, 'operator.env') }, encoding: 'utf8' },
    );
    assert.notEqual(symEnvRes.status, 0);
    assert.match(symEnvRes.stderr, /INVALID_INPUT/);
    await assert.rejects(
      deploy.runPreprodDeployment({
        repoRoot: ROOT,
        env: { WP_NETWORK: 'preprod', WP_SMOKE_MODE: 'authorized', WP_DEPLOY_STATE_FILE: join(symDir, 'deploy-state.json') },
        accounts: {
          ownerKeyHash,
          delegateKeyHash: delegateHash,
          merchantAddress: merchantAddr,
          sponsorChangeAddress: sponsorAddr,
          seedRef: `${seedTx}#0`,
          feeUtxoRef: `${feeTx}#0`,
          referenceFeeUtxoRef: `${refFeeTx}#0`,
          collateralUtxoRef: `${colTx}#0`,
          principal: '25000000',
          reserve: '5000000',
        },
        referenceHolderAddress: refHolderAddr,
        approveSubmit: async () => true,
      }),
      { code: 'INVALID_INPUT' },
    );

    if (process.platform !== 'win32') {
      const symKeyFile = join(extDir, 'link-owner.skey');
      const danglingKeyFile = join(extDir, 'dangling-owner.skey');
      const symEnvFile = join(extDir, 'link-operator.env');
      symlinkSync(ownerKeyFile, symKeyFile);
      symlinkSync(join(extDir, 'nonexistent.skey'), danglingKeyFile);
      symlinkSync(extEnvFile, symEnvFile);
      assert.throws(() => deploy.loadExternalSigningKey(symKeyFile, ROOT, ownerKeyHash), { code: 'INVALID_INPUT' });
      assert.throws(() => deploy.loadExternalSigningKey(danglingKeyFile, ROOT, ownerKeyHash), { code: 'INVALID_INPUT' });

      // Restrictive mode-0600 check on WP_OPERATOR_ENV on POSIX
      chmodSync(extEnvFile, 0o644);
      const openEnvRes = spawnSync(
        process.execPath,
        ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
        { cwd: ROOT, env: { ...process.env, WP_OPERATOR_ENV: extEnvFile }, encoding: 'utf8' },
      );
      chmodSync(extEnvFile, 0o600);
      assert.notEqual(openEnvRes.status, 0);
      assert.match(openEnvRes.stderr, /INVALID_INPUT/);

      const symEnvLinkRes = spawnSync(
        process.execPath,
        ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
        { cwd: ROOT, env: { ...process.env, WP_OPERATOR_ENV: symEnvFile }, encoding: 'utf8' },
      );
      assert.notEqual(symEnvLinkRes.status, 0);
      assert.match(symEnvLinkRes.stderr, /INVALID_INPUT/);
    }

    // Missing --confirm-submit fails closed with SCOPE_DENIED even when WP_SMOKE_MODE=authorized
    const noConfirmRes = spawnSync(
      process.execPath,
      ['release/frontend.mjs', '--deploy-preprod'],
      { cwd: ROOT, env: { ...process.env, WP_OPERATOR_ENV: extEnvFile, WP_SMOKE_MODE: 'authorized' }, encoding: 'utf8' },
    );
    assert.notEqual(noConfirmRes.status, 0);
    assert.match(noConfirmRes.stderr, /SCOPE_DENIED/);

    // Verify keySigner + signWitnesses + addWitnesses + created.assemble signing path matches ownerKeyHash
    const ownerSigner = tx.keySigner(deploy.loadExternalSigningKey(ownerKeyFile, ROOT, ownerKeyHash));
    const deployRes = await deploy.runPreprodDeployment({
      repoRoot: ROOT,
      env: { WP_OPERATOR_ENV: extEnvFile, WP_SMOKE_MODE: 'authorized' },
      accounts: {
        ownerKeyHash,
        delegateKeyHash: delegateHash,
        merchantAddress: merchantAddr,
        sponsorChangeAddress: sponsorAddr,
        seedRef: `${seedTx}#0`,
        feeUtxoRef: `${feeTx}#0`,
        referenceFeeUtxoRef: `${refFeeTx}#0`,
        collateralUtxoRef: `${colTx}#0`,
        principal: '25000000',
        reserve: '5000000',
        sponsorFloatLovelace: '10000000',
      },
      referenceHolderAddress: refHolderAddr,
      referenceChangeAddress: ownerAddr,
      ownerChangeAddress: ownerAddr,
      reviewedDigests: {
        publishReference: extDryProbe.reviewedDigests.WP_REVIEWED_REFERENCE_DIGEST,
        createAccount: extDryProbe.reviewedDigests.WP_REVIEWED_CREATE_DIGEST,
      },
      fetchImpl: chain.fetch,
      clock: extClock,
      minConfirmations: '2',
      pollIntervalMs: 0,
      onWaitConfirmation: async () => chain.addBlock(chain.tip().slot + 20),
      approveSubmit: async () => true,
      signReferenceTx: async (refBuilt) => {
        await deploy.verifySignerMatchesKeyHash(
          ownerSigner,
          refBuilt.txId,
          refBuilt.unsignedTxCborHex,
          ownerKeyHash,
        );
        await assert.rejects(
          deploy.verifySignerMatchesKeyHash(
            tx.keySigner(deploy.loadExternalSigningKey(wrongKeyFile, ROOT)),
            refBuilt.txId,
            refBuilt.unsignedTxCborHex,
            ownerKeyHash,
          ),
          { code: 'INVALID_INPUT' },
        );
        const w = await tx.signWitnesses(ownerSigner, refBuilt.unsignedTxCborHex);
        return tx.addWitnesses(refBuilt.unsignedTxCborHex, w);
      },
      signCreationTx: async (created) => {
        const w = await tx.signWitnesses(ownerSigner, created.draft.unsignedTxCborHex);
        return created.assemble(w);
      },
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      tooling: { node: process.version, npm: '10.9.4', aiken: 'v1.1.24' },
      writeManifest: false,
    });
    assert.equal(chain.submittedHexes.length, 2);
    assert.equal(deployRes.manifest.network, 'preprod');
    assert.equal(deployRes.manifest.genesisHash, genesisHash);
    assert.deepEqual(deployRes.manifest.parameters, { ownerKeyHash, seedRef: `${seedTx}#0` });
    assertManifestUnchanged();
  });

  await t.test('E07D-5 provider diagnostics: sanitized request lines and bounded read-only retries', async () => {
    const BASE = deploy.PREPROD_DEFAULTS.providerUrl;
    const noSleep = async () => {};
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    const scripted = (steps) => {
      const calls = [];
      const fn = async (url, init = {}) => {
        const call = { path: String(url).slice(BASE.length), method: init.method ?? 'GET' };
        calls.push(call);
        const step = steps.shift() ?? { status: 200 };
        if (step.throws) throw step.throws;
        return json(step.body ?? {}, step.status ?? 200);
      };
      return { fn, calls };
    };
    const run = async (steps, path, init = {}, extra = {}) => {
      const stub = scripted(steps);
      const events = [];
      const diag = deploy.createProviderDiagnostics({
        fetchImpl: stub.fn, baseUrl: BASE, sleep: noSleep, onEvent: (l) => events.push(l), ...extra,
      });
      let response = null;
      let error = null;
      try { response = await diag.fetch(`${BASE}${path}`, init); } catch (e) { error = e; }
      return { stub, events, diag, response, error };
    };
    const hash64 = 'ab'.repeat(32);

    // Newest-block lag: 404 on /blocks/{number|hash} is retried and then succeeds.
    for (const path of ['/blocks/5518029', `/blocks/${hash64}`]) {
      const r = await run([{ status: 404 }, { status: 404 }, { status: 200 }], path);
      assert.equal(r.response.status, 200);
      assert.equal(r.stub.calls.length, 3);
      assert.equal(r.events.length, 2);
      assert.match(r.events[0], /^\[provider\] GET \/blocks\/\S+ -> 404 \(attempt 1\/4, \d+ms\); retrying in 400ms$/);
    }
    // Bounded: exhausted after the fixed attempt count, last response returned unchanged.
    const exhausted = await run(Array(10).fill({ status: 404 }), '/blocks/5518029');
    assert.equal(exhausted.stub.calls.length, 4);
    assert.equal(exhausted.response.status, 404);
    // 429, 5xx and network errors on GET are retried.
    for (const first of [{ status: 429 }, { status: 503 }, { status: 500 }, { throws: new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }) }]) {
      const r = await run([first, { status: 200 }], '/addresses/addr_test1x/utxos');
      assert.equal(r.response?.status, 200);
      assert.equal(r.stub.calls.length, 2);
    }
    const dead = await run(Array(4).fill({ throws: new TypeError('fetch failed', { cause: { code: 'ETIMEDOUT' } }) }), '/genesis');
    assert.equal(dead.stub.calls.length, 4);
    assert.ok(dead.error instanceof TypeError);
    assert.match(dead.diag.lastLines(1)[0], /^GET \/genesis -> TypeError\/ETIMEDOUT \(attempt 4\/4, \d+ms\)$/);
    // Optional-404 semantics are untouched: these 404s are returned at once, never retried.
    for (const path of [`/txs/${hash64}`, '/addresses/addr_test1x/utxos', '/blocks/latest', `/blocks/${hash64}/previous`, '/txs/x/utxos']) {
      const r = await run([{ status: 404 }, { status: 200 }], path);
      assert.equal(r.response.status, 404, path);
      assert.equal(r.stub.calls.length, 1, path);
    }
    // Other 4xx are not retried.
    assert.equal((await run([{ status: 403 }, { status: 200 }], '/blocks/5')).stub.calls.length, 1);
    // POST is never retried (submit and evaluate), even on 5xx or network errors.
    for (const path of ['/tx/submit', '/utils/txs/evaluate']) {
      for (const first of [{ status: 500 }, { status: 429 }, { throws: new TypeError('fetch failed') }]) {
        const r = await run([first, { status: 200 }], path, { method: 'POST', body: '00' });
        assert.equal(r.stub.calls.length, 1, `${path} ${JSON.stringify(first.status)}`);
        assert.equal(r.stub.calls[0].method, 'POST');
      }
    }
    // A caller-aborted signal ends retrying.
    const ac = new AbortController();
    ac.abort();
    assert.equal((await run([{ status: 503 }, { status: 200 }], '/genesis', { signal: ac.signal })).stub.calls.length, 1);

    // Redaction: no header, key or body text beyond Blockfrost's short message ever appears in lines.
    const secret = 'preprodSECRETproject1234';
    const red = await run(
      [{ status: 500, body: { message: `invalid project token ${secret}` } }],
      '/genesis',
      { headers: { project_id: secret } },
      { attempts: 1, redact: [secret] },
    );
    const lines = red.diag.lastLines(5).join('\n');
    assert.ok(!lines.includes(secret) && !/project_id/i.test(lines));
    assert.match(lines, /GET \/genesis -> 500 \(attempt 1\/1, \d+ms, "invalid project token \[REDACTED\]"\)/);
    // Payload-shape rejections on HTTP 200 become visible as a value-free field-type summary.
    const shape = await run([{ status: 200, body: { hash: hash64, height: 5518029, slot: 1, epoch: null, secret } }], '/blocks/5518029');
    assert.match(shape.diag.lastLines(1)[0], /-> 200 .*fields hash:string,height:number,slot:number,epoch:null/);
    assert.ok(!shape.diag.lastLines(1)[0].includes(secret));

    // ---- Integration against the fake Preprod chain -------------------------------------------------
    const common = await import('@meshsdk/common');
    const cst = await import('@meshsdk/core-cst');
    const tx = await import('@meshsdk/transaction');
    const genesisHash = deploy.PREPROD_DEFAULTS.shelleyGenesisHash;

    async function fixture(name) {
      const ownerKey = await createOwnerWebCryptoKey();
      const ownerAddress = v1.enterpriseAddress(ownerKey.keyHash);
      const chain = createPreprodFakeChain({ genesisHash });
      configureFakePreprodChain(chain, common, cst);
      const fund = randomHex(32);
      chain.addTx({
        hash: fund,
        outputs: [110_000_000, 10_000_000, 5_000_000, 45_000_000].map((q) => ({
          address: ownerAddress, amount: [{ unit: 'lovelace', quantity: String(q) }],
        })),
      });
      chain.addBlock(chain.tip().slot + 20);
      const accounts = {
        ownerKeyHash: ownerKey.keyHash,
        delegateKeyHash: randomHex(28),
        merchantAddress: v1.enterpriseAddress(randomHex(28)),
        sponsorChangeAddress: v1.enterpriseAddress(randomHex(28)),
        seedRef: `${fund}#0`, feeUtxoRef: `${fund}#1`, collateralUtxoRef: `${fund}#2`, referenceFeeUtxoRef: `${fund}#3`,
        principal: '100000000', reserve: '5000000', sponsorFloatLovelace: '10000000',
      };
      const referenceHolderAddress = v1.enterpriseAddress(randomHex(28));
      const dir = mkdtempSync(join(tmpdir(), `wp-e07-d-${name}-`));
      const env = { WP_NETWORK: 'preprod', WP_SMOKE_MODE: 'authorized', WP_PROVIDER_URL: BASE, BLOCKFROST_PROJECT_ID: 'preprod_mock_key_sentinel' };
      const clock = () => BigInt(1655769600000) + BigInt(chain.tip().slot - 86400) * 1000n;
      const dry = await deploy.computeDeploymentDryRun({
        repoRoot: ROOT, env: { ...env, WP_SMOKE_MODE: '' }, accounts, referenceHolderAddress,
        referenceChangeAddress: ownerAddress, ownerChangeAddress: ownerAddress, probeProvider: true, fetchImpl: chain.fetch, clock,
      });
      assert.equal(dry.status, 'TRANSACTIONS_BUILT');
      return {
        chain, accounts, ownerKey, ownerAddress, referenceHolderAddress, dir, env, clock,
        statePath: join(dir, 'deploy-state.json'),
        reviewedDigests: { publishReference: dry.reviewedDigests.WP_REVIEWED_REFERENCE_DIGEST, createAccount: dry.reviewedDigests.WP_REVIEWED_CREATE_DIGEST },
        deploy(fetchImpl, extra = {}) {
          return deploy.runPreprodDeployment({
            repoRoot: ROOT, env, accounts, referenceHolderAddress, referenceChangeAddress: ownerAddress, ownerChangeAddress: ownerAddress,
            deployStatePath: join(dir, 'deploy-state.json'), reviewedDigests: this.reviewedDigests, fetchImpl, clock,
            minConfirmations: '2', pollIntervalMs: 0, onWaitConfirmation: async () => { chain.addBlock(chain.tip().slot + 20); },
            providerRetry: { sleep: noSleep },
            approveSubmit: async () => true,
            signReferenceTx: async (b) => tx.addWitnesses(b.unsignedTxCborHex, await ownerKey.witnessSet(b.bodyCborHex)),
            signCreationTx: async (c) => c.assemble(await ownerKey.witnessSet(c.draft.bodyCborHex)),
            sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
            tooling: { node: process.version, npm: '10.9.4', aiken: 'v1.1.24' },
            ...extra,
          });
        },
      };
    }
    const counting = (chain, rule) => {
      const log = [];
      const fetchImpl = async (url, init = {}) => {
        const path = new URL(url).pathname.replace(/^\/api\/v0/, '');
        const method = init.method ?? 'GET';
        log.push(`${method} ${path}`);
        const injected = rule?.({ path, method, log });
        return injected ?? chain.fetch(url, init);
      };
      return { fetchImpl, log, count: (m, p) => log.filter((l) => l === `${m} ${p}`).length };
    };

    // (1) Persistent failure at the Create build: evaluate is POST, so it is called exactly once, and the
    //     operator-visible error names method, path and status. The reference is already published.
    const f = await fixture('resilience');
    t.after(() => rmSync(f.dir, { recursive: true, force: true }));
    const evalFail = counting(f.chain, ({ path, method }) =>
      method === 'POST' && path === '/utils/txs/evaluate' ? new Response('{"message":"evaluation backend down"}', { status: 500 }) : undefined);
    const failure = await f.deploy(evalFail.fetchImpl).catch((e) => e);
    assert.equal(failure.code, 'PROVIDER_UNAVAILABLE', String(failure.message));
    assert.match(failure.message, /is unavailable \| last provider requests: /);
    assert.match(failure.message, /POST \/utils\/txs\/evaluate -> 500 \(attempt 1\/1, \d+ms, "evaluation backend down"\)/);
    assert.ok(!failure.message.includes('preprod_mock_key_sentinel'));
    assert.equal(evalFail.count('POST', '/utils/txs/evaluate'), 1, 'evaluate is never retried');
    assert.equal(evalFail.count('POST', '/tx/submit'), 1, 'only the reference publish was submitted');
    const partial = JSON.parse(readFileSync(f.statePath, 'utf8'));
    assert.ok(partial.referenceTxOutRef && partial.prospectiveReferenceTxId);
    assert.ok(!partial.prospectiveCreationTxId && !partial.descriptor, 'Create was not prepared');
    assert.equal(f.chain.submittedHexes.length, 1);

    // (2) Partial-deployment resume with a transient 404 on the first lookup of every block (including the
    //     newest block during the engine's begin/finish and during confirmation-depth checks): it completes,
    //     the reference is not republished, and there is exactly one Create submission.
    const seen = new Set();
    const events = [];
    const lag = counting(f.chain, ({ path }) => {
      if (/^\/blocks\/[0-9]+$/.test(path) && !seen.has(path)) {
        seen.add(path);
        return new Response('{"message":"The requested component has not been found."}', { status: 404 });
      }
      return undefined;
    });
    const tipPathAtStart = `/blocks/${f.chain.tip().height}`;
    const resumed = await f.deploy(lag.fetchImpl, { onProviderEvent: (l) => events.push(l) });
    assert.equal(resumed.manifest.network, 'preprod');
    assert.equal(lag.count('POST', '/tx/submit'), 1, 'exactly one Create submission');
    assert.equal(f.chain.submittedHexes.length, 2, 'reference was not republished');
    assert.equal(resumed.referenceTxOutRef, partial.referenceTxOutRef);
    assert.ok(events.some((l) => l.includes(`GET ${tipPathAtStart} -> 404`)), 'newest-block 404 was retried');
    assert.ok(events.every((l) => l.startsWith('[provider] GET /blocks/')), 'only block lookups were retried');
    assert.ok(lag.count('GET', tipPathAtStart) >= 2);

    // (3) Submission failure: /tx/submit is called exactly once and the error names it. Nothing is retried,
    //     and the prospective transaction was persisted before the call.
    const g = await fixture('submit');
    t.after(() => rmSync(g.dir, { recursive: true, force: true }));
    const submitFail = counting(g.chain, ({ path, method }) =>
      method === 'POST' && path === '/tx/submit' ? new Response('{"message":"mempool full"}', { status: 500 }) : undefined);
    const submitError = await g.deploy(submitFail.fetchImpl).catch((e) => e);
    assert.equal(submitError.code, 'PROVIDER_UNAVAILABLE', String(submitError.message));
    assert.match(submitError.message, /POST \/tx\/submit -> 500 \(attempt 1\/1, \d+ms, "mempool full"\)/);
    assert.equal(submitFail.count('POST', '/tx/submit'), 1, 'submit is never retried');
    assert.equal(g.chain.submittedHexes.length, 0);
    assert.ok(JSON.parse(readFileSync(g.statePath, 'utf8')).prospectiveReferenceTxId);

    // (4) Retry layers do not multiply: a persistently failing read is attempted exactly the wrapper's 4 times
    //     (not 4 x the engine's own 4), and nothing was submitted.
    const h = await fixture('retry-layers');
    t.after(() => rmSync(h.dir, { recursive: true, force: true }));
    const readFail = counting(h.chain, ({ path, method }) =>
      method === 'GET' && path === '/epochs/latest/parameters' ? new Response('{"message":"upstream down"}', { status: 500 }) : undefined);
    const readError = await h.deploy(readFail.fetchImpl).catch((e) => e);
    assert.equal(readError.code, 'PROVIDER_UNAVAILABLE', String(readError.message));
    assert.equal(readFail.count('GET', '/epochs/latest/parameters'), 4, 'one retry layer: 4 attempts, not 16');
    assert.equal(readFail.count('POST', '/tx/submit'), 0);
  });
});
