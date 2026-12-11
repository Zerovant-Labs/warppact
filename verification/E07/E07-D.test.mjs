// E07-D deployment tooling, Aiken v1.1.24 script reconstruction, reference publish,
// Create builder, resumable state, independent confirmation checks, and owner recovery.
// Environment: local Aiken v1.1.24 + injected fake Preprod chain only; zero public txs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function createPreprodFakeChain({ genesisHash, systemStartSec = 1654041600, epochLength = 432000 } = {}) {
  const blocks = [];
  const txs = new Map();
  const mempool = new Set();
  const submittedHexes = [];
  let params = null;
  let evaluateFn = null;

  const hx = (n) => BigInt(n).toString(16).padStart(64, '0');
  const addBlock = (slot) => {
    const height = blocks.length;
    const epoch = Math.floor(slot / epochLength);
    const blk = { hash: hx((height + 1) * 9973), height, slot, epoch };
    blocks.push(blk);
    return blk;
  };
  // Genesis checkpoint + base Preprod Shelley start
  for (let h = 0; h < 25; h += 1) {
    addBlock(86400 + h * 20);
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
        network_magic: 1,
        system_start: systemStartSec,
        epoch_length: epochLength,
        slot_length: 1,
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
      const b = blocks[Number(m[1])];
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
    const genesisHash = 'ab'.repeat(32);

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
    const delegateKeyHash = '22'.repeat(28);
    const merchantAddress = v1.enterpriseAddress('33'.repeat(28));
    const sponsorChangeAddress = v1.enterpriseAddress('44'.repeat(28));
    const referenceHolderAddress = v1.enterpriseAddress('55'.repeat(28));
    const ownerAddress = v1.enterpriseAddress(ownerKeyHash);
    const genesisHash = 'cd'.repeat(32);

    const chain = createPreprodFakeChain({ genesisHash });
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

    const fundTxHash = 'aa'.repeat(32);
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

  await t.test('CLI --deploy-preprod and --recover-owner fail closed without secrets or repo manifest', () => {
    assert.equal(existsSync(resolve(ROOT, 'release/preprod/manifest-v1.json')), false);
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

    // --deploy-preprod --dry-run produces candidate descriptor without writing manifest-v1.json
    const tmpDryDir = mkdtempSync(join(tmpdir(), 'wp-e07-d-dry-'));
    t.after(() => rmSync(tmpDryDir, { recursive: true, force: true }));
    const dryStatePath = join(tmpDryDir, 'dry-state.json');
    const vec0 = JSON.parse(readFileSync(resolve(ROOT, 'blueprint/vectors-v1.json'), 'utf8')).instances[0];
    const dryRes = spawnSync(
      process.execPath,
      ['release/frontend.mjs', '--deploy-preprod', '--dry-run', '--json'],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          WP_NETWORK: 'preprod',
          WP_PREPROD_GENESIS_HASH: 'ab'.repeat(32),
          WP_OWNER_KEY_HASH: vec0.ownerKeyHash,
          WP_SEED_REF: vec0.seedRef,
          WP_DEPLOY_STATE_FILE: dryStatePath,
        },
        encoding: 'utf8',
      },
    );
    assert.equal(dryRes.status, 0, dryRes.stderr);
    const dryJson = JSON.parse(dryRes.stdout);
    assert.equal(dryJson.preflight.ready, false);
    assert.equal(dryJson.candidate.appliedScriptHash, vec0.scriptHash);
    assert.equal(dryJson.candidate.frozenSeedRef, vec0.seedRef);
    assert.equal(existsSync(resolve(ROOT, 'release/preprod/manifest-v1.json')), false);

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
});
