// E07-T02 independent system verification harness, deterministic forkable rollback fixture,
// and E07-D deployment preflight verification against frozen V1 ports and public packages.
// Environment: local fixtures and loopback HTTP only. Never submits public Preprod transactions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
const fixtures = await import('@warppact/v1/testing');
const engine = await import('@warppact/engine');
const commerce = await import('@warppact/commerce');
const gatewayPkg = await import('@warppact/gateway');
const sdk = await import('@warppact/sdk');
const web = await import('@warppact/web');
const preflight = await import('../../release/frontend.mjs');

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
function assertCommittedManifestValid(deployModule = preflight) {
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

const { ContractError, HTTP_STATUS, parseJson, parseQuantity, schemas, sha256, verifyReceipt } = v1;

const BECH32_ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_HRP = [
  ...Array.from('addr_test', (c) => c.charCodeAt(0) >>> 5),
  0,
  ...Array.from('addr_test', (c) => c.charCodeAt(0) & 31),
];

function bech32Polymod(values) {
  let c = 1;
  for (const value of values) {
    const top = c >>> 25;
    c = ((c & 0x1ffffff) << 5) ^ value;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => {
      if ((top >>> i) & 1) c ^= g;
    });
  }
  return c >>> 0;
}

function convertBits(values, from, to, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  for (const x of values) {
    acc = (acc << from) | x;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >>> bits) & ((1 << to) - 1));
    }
  }
  if (pad && bits) out.push((acc << (to - bits)) & ((1 << to) - 1));
  return out;
}

/** Encode a Cardano testnet script enterprise address (0x70 header) from a 28-byte script hash. */
export function scriptEnterpriseAddress(scriptHashHex) {
  if (!/^[0-9a-f]{56}$/.test(scriptHashHex)) {
    throw new ContractError('INVALID_INPUT', 'Expected 56-hex script hash');
  }
  const bytes = [0x70, ...scriptHashHex.match(/../g).map((b) => parseInt(b, 16))];
  const data = convertBits(bytes, 8, 5, true);
  const check = bech32Polymod([...BECH32_HRP, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (check >>> (5 * (5 - i))) & 31);
  return 'addr_test1' + [...data, ...checksum].map((x) => BECH32_ALPHABET[x]).join('');
}

function deterministicHex(seed, tag, bytes) {
  let out = '';
  let counter = 0;
  while (out.length < bytes * 2) {
    out += createHash('sha256').update(`${seed}:${tag}:${counter++}`).digest('hex');
  }
  return out.slice(0, bytes * 2);
}

/**
 * Deterministic forkable rollback fixture provider.
 * Tracks canonical blocks, mempool visibility, tx inclusion, branch rollbacks, conflicting spends,
 * and Blockfrost-compatible JSON views for independent system tests.
 */
export function createForkableRollbackProvider(options = {}) {
  const seed = options.seed ?? 'warppact-e07-t02-seed-v1';
  const network = options.network ?? 'devnet';
  const genesisHash = options.genesisHash ?? deterministicHex(seed, 'genesis', 32);
  const checkpointHeight = '10';
  const scriptHash = options.scriptHash ?? '55'.repeat(28);
  const accountId = `${network}:${scriptHash}.5750`;
  const scriptAddress = scriptEnterpriseAddress(scriptHash);
  const markerUnit = `${scriptHash}5750`;
  const ownerAddr = v1.enterpriseAddress(fixtures.ownerKeyHash);
  const merchantAddr = v1.enterpriseAddress(fixtures.merchantKeyHash);

  const genesis = {
    network_magic: network === 'preprod' ? 1 : 42,
    system_start: 1700000000,
    epoch_length: 86400,
    slot_length: 1,
  };
  const era = {
    zeroTimeMs: '1700000000000',
    zeroSlot: '0',
    slotLengthMs: '1000',
    ttlSlots: '120',
  };

  const makeBlock = (heightNum, slotNum, branchTag = 'main') => ({
    height: heightNum,
    slot: slotNum,
    epoch: Math.floor(heightNum / 100),
    hash: deterministicHex(seed, `block:${branchTag}:${heightNum}:${slotNum}`, 32),
  });

  const blocks = [];
  for (let h = 1; h <= 12; h++) {
    blocks.push(makeBlock(h, h * 10, 'main'));
  }

  const initialSeedTxHash = fixtures.seedRef.split('#')[0];
  const initialCreateTxHash = fixtures.stateRef.split('#')[0];
  let clockMs = BigInt(options.clockMs ?? fixtures.fixtureClock);
  let unavailable = false;
  let simulateLostAck = false;
  let disputeReceiptOnRollback = true;
  let nextTxCounter = 1;

  const txs = new Map();
  const txUtxos = new Map();
  const mempool = new Map();
  const addressUtxos = new Map();
  const snapshots = [];

  const initialAccount = schemas.account.parse({
    ...structuredClone(fixtures.account),
    accountId,
    stateRef: `${initialCreateTxHash}#0`,
    point: { slot: String(blocks[blocks.length - 1].slot), blockHash: blocks[blocks.length - 1].hash },
  });
  const initialDatum = structuredClone(fixtures.datum);
  const createBlock = blocks[9]; // height 10
  txs.set(initialCreateTxHash, {
    hash: initialCreateTxHash,
    block: createBlock.hash,
    block_height: createBlock.height,
    slot: createBlock.slot,
    valid_contract: true,
    asset_mint_or_burn_count: 1,
  });
  const initialDatumHex = v1.dataToCbor(v1.datumData(initialDatum));
  const initialAccountOutput = {
    tx_hash: initialCreateTxHash,
    output_index: 0,
    address: scriptAddress,
    amount: [
      { unit: 'lovelace', quantity: String(BigInt(initialAccount.principal) + BigInt(initialAccount.reserve)) },
      { unit: markerUnit, quantity: '1' },
    ],
    block: createBlock.hash,
    data_hash: null,
    inline_datum: initialDatumHex,
    reference_script_hash: null,
    collateral: false,
    consumed_by_tx: null,
  };
  txUtxos.set(initialCreateTxHash, {
    hash: initialCreateTxHash,
    inputs: [
      {
        tx_hash: initialSeedTxHash,
        output_index: 0,
        address: ownerAddr,
        amount: [{ unit: 'lovelace', quantity: '120000000' }],
        collateral: false,
        reference: false,
      },
    ],
    outputs: [initialAccountOutput],
  });
  addressUtxos.set(scriptAddress, [initialAccountOutput]);

  let currentAccount = structuredClone(initialAccount);
  let currentDatum = structuredClone(initialDatum);
  const operations = new Map();

  function tipBlock() {
    return blocks[blocks.length - 1];
  }

  function currentPoint() {
    const tip = tipBlock();
    return { slot: String(tip.slot), blockHash: tip.hash };
  }

  function cloneState() {
    return {
      blocks: structuredClone(blocks),
      txs: new Map(structuredClone([...txs.entries()])),
      txUtxos: new Map(structuredClone([...txUtxos.entries()])),
      mempool: new Map(structuredClone([...mempool.entries()])),
      addressUtxos: new Map(structuredClone([...addressUtxos.entries()])),
      currentAccount: structuredClone(currentAccount),
      currentDatum: structuredClone(currentDatum),
    };
  }

  function saveForkSnapshot() {
    snapshots.push(cloneState());
  }

  function restoreForkSnapshot(conflictTxId = null) {
    const snap = snapshots.pop();
    if (!snap) throw new ContractError('INVALID_INPUT', 'No fork snapshot available to roll back');
    blocks.length = 0;
    blocks.push(...snap.blocks);
    txs.clear();
    for (const [k, v] of snap.txs.entries()) txs.set(k, v);
    txUtxos.clear();
    for (const [k, v] of snap.txUtxos.entries()) txUtxos.set(k, v);
    mempool.clear();
    addressUtxos.clear();
    for (const [k, v] of snap.addressUtxos.entries()) addressUtxos.set(k, v);
    currentAccount = snap.currentAccount;
    currentDatum = snap.currentDatum;

    const tip = tipBlock();
    const forkBlock = makeBlock(tip.height + 1, tip.slot + 10, 'reorg');
    blocks.push(forkBlock);
    currentAccount.point = currentPoint();

    if (conflictTxId) {
      const priorRef = currentAccount.stateRef;
      const [prevHash, prevIdx] = priorRef.split('#');
      const prevRow = txUtxos.get(prevHash)?.outputs.find((o) => String(o.output_index) === prevIdx);
      if (prevRow) prevRow.consumed_by_tx = conflictTxId;
      txs.set(conflictTxId, {
        hash: conflictTxId,
        block: forkBlock.hash,
        block_height: forkBlock.height,
        slot: forkBlock.slot,
        valid_contract: true,
        asset_mint_or_burn_count: 0,
      });
      txUtxos.set(conflictTxId, {
        hash: conflictTxId,
        inputs: prevRow ? [prevRow] : [],
        outputs: [
          {
            tx_hash: conflictTxId,
            output_index: 0,
            address: ownerAddr,
            amount: [{ unit: 'lovelace', quantity: currentAccount.principal }],
            block: forkBlock.hash,
            data_hash: null,
            inline_datum: null,
            reference_script_hash: null,
            collateral: false,
            consumed_by_tx: null,
          },
        ],
      });
    }

    if (disputeReceiptOnRollback) {
      for (const op of operations.values()) {
        if (op.operation.phase === 'confirmed') {
          op.operation = {
            ...op.operation,
            phase: 'reconciliation_required',
            delivery: 'disputed',
            error: new ContractError(
              'RECONCILE_REQUIRED',
              'Canonical branch rollback reopened settlement reconciliation',
              op.operation.opId,
              true,
            ).toJSON(),
            updatedAt: new Date(Number(clockMs)).toISOString(),
          };
          if (op.receipt) {
            op.receipt = {
              ...op.receipt,
              delivery: 'disputed',
              point: currentPoint(),
            };
          }
        }
      }
    }
    return currentPoint();
  }

  function advanceBlocks(count = 1, branchTag = 'main') {
    for (let i = 0; i < count; i++) {
      const prev = tipBlock();
      blocks.push(makeBlock(prev.height + 1, prev.slot + 10, branchTag));
    }
    currentAccount.point = currentPoint();
    for (const op of operations.values()) {
      const tx = op.operation.txId ? txs.get(op.operation.txId) : null;
      if (tx && op.operation.phase === 'pending') {
        const depth = BigInt(tipBlock().height - tx.block_height + 1);
        if (depth >= 2n) {
          op.operation = {
            ...op.operation,
            phase: 'confirmed',
            error: null,
            delivery: op.receipt?.resource ? 'delivered' : op.operation.delivery,
            updatedAt: new Date(Number(clockMs)).toISOString(),
          };
          if (op.receipt) {
            op.receipt = {
              ...op.receipt,
              point: currentPoint(),
              depth: depth.toString(),
              delivery: op.receipt.resource ? 'delivered' : op.receipt.delivery,
            };
          }
        }
      }
    }
    return tipBlock();
  }

  function recordConfirmedPay({
    txId,
    amount,
    payTo = merchantAddr,
    resourcePayload = fixtures.resource,
    intentKeyValue = fixtures.intentKey,
    opIdValue = fixtures.opId,
  }) {
    saveForkSnapshot();
    const prevTip = tipBlock();
    const includeBlock = makeBlock(prevTip.height + 1, prevTip.slot + 10, 'main');
    blocks.push(includeBlock);

    const priorRef = currentAccount.stateRef;
    const [prevHash, prevIdx] = priorRef.split('#');
    const prevTxUtxo = txUtxos.get(prevHash);
    const prevAccountOutput = prevTxUtxo?.outputs.find((o) => String(o.output_index) === prevIdx);
    if (prevAccountOutput) prevAccountOutput.consumed_by_tx = txId;

    const newSeq = (BigInt(currentAccount.seq) + 1n).toString();
    const newPrincipal = (BigInt(currentAccount.principal) - BigInt(amount)).toString();
    const newSpent = (BigInt(currentAccount.policy.spent) + BigInt(amount)).toString();
    const newSpendable = currentAccount.policy.enabled
      ? (BigInt(currentAccount.policy.ceiling) - BigInt(newSpent) < BigInt(newPrincipal)
          ? BigInt(currentAccount.policy.ceiling) - BigInt(newSpent)
          : BigInt(newPrincipal)
        ).toString()
      : '0';

    currentDatum = {
      ...currentDatum,
      seq: newSeq,
      spent: newSpent,
    };
    const nextDatumHex = v1.dataToCbor(v1.datumData(currentDatum));
    const nextTotalLovelace = (BigInt(newPrincipal) + BigInt(currentAccount.reserve)).toString();

    const nextAccountOutput = {
      tx_hash: txId,
      output_index: 0,
      address: scriptAddress,
      amount: [
        { unit: 'lovelace', quantity: nextTotalLovelace },
        { unit: markerUnit, quantity: '1' },
      ],
      block: includeBlock.hash,
      data_hash: null,
      inline_datum: nextDatumHex,
      reference_script_hash: null,
      collateral: false,
      consumed_by_tx: null,
    };
    const merchantOutput = {
      tx_hash: txId,
      output_index: 1,
      address: payTo,
      amount: [{ unit: 'lovelace', quantity: amount }],
      block: includeBlock.hash,
      data_hash: null,
      inline_datum: null,
      reference_script_hash: null,
      collateral: false,
      consumed_by_tx: null,
    };

    txs.set(txId, {
      hash: txId,
      block: includeBlock.hash,
      block_height: includeBlock.height,
      slot: includeBlock.slot,
      valid_contract: true,
      asset_mint_or_burn_count: 0,
    });
    txUtxos.set(txId, {
      hash: txId,
      inputs: prevAccountOutput ? [prevAccountOutput] : [],
      outputs: [nextAccountOutput, merchantOutput],
    });
    addressUtxos.set(scriptAddress, [nextAccountOutput]);
    addressUtxos.set(payTo, [...(addressUtxos.get(payTo) ?? []), merchantOutput]);

    // Inclusion + one newer block establishes depth 2 on canonical chain.
    const confirmBlock = makeBlock(includeBlock.height + 1, includeBlock.slot + 10, 'main');
    blocks.push(confirmBlock);
    currentAccount = {
      ...currentAccount,
      stateRef: `${txId}#0`,
      seq: newSeq,
      principal: newPrincipal,
      policy: { ...currentAccount.policy, spent: newSpent },
      spendable: newSpendable,
      point: currentPoint(),
    };

    const decodedBytes = Buffer.from(resourcePayload.bodyBase64, 'base64');
    const resourceHash = createHash('sha256').update(decodedBytes).digest('hex');
    const receipt = schemas.receipt.parse({
      opId: opIdValue,
      accountId,
      network,
      stateRef: priorRef,
      txId,
      outputIndex: '1',
      amount,
      asset: 'lovelace',
      payTo,
      point: currentPoint(),
      depth: '2',
      delivery: 'delivered',
      resourceId: 'report-v1',
      resourceHash,
      resource: resourcePayload,
    });
    const op = schemas.operation.parse({
      opId: opIdValue,
      accountId,
      intentKey: intentKeyValue,
      phase: 'confirmed',
      txId,
      error: null,
      delivery: 'delivered',
      updatedAt: new Date(Number(clockMs)).toISOString(),
    });
    operations.set(opIdValue, { operation: op, receipt });
    return { op, receipt };
  }

  /** Build a V1 WalletPort bound to this deterministic forkable ledger. */
  const walletPort = {
    async read(id) {
      if (unavailable) throw new ContractError('PROVIDER_UNAVAILABLE', 'Fixture provider offline');
      if (id !== accountId) throw new ContractError('NOT_FOUND', 'Unknown fixture account');
      return structuredClone(currentAccount);
    },
    async preview(id, rawIntent, terms) {
      const acc = await walletPort.read(id);
      const parsedIntent = schemas.intent.parse(rawIntent);
      if (!acc.policy.enabled || clockMs >= BigInt(acc.policy.expiryMs)) {
        throw new ContractError('POLICY_DENIED', 'Mandate is inactive or expired');
      }
      const amount = parsedIntent.kind === 'direct' ? parsedIntent.amount : terms?.amount ?? fixtures.quote.amount;
      const payTo = parsedIntent.kind === 'direct' ? parsedIntent.payTo : terms?.payTo ?? fixtures.quote.payTo;
      if (
        parseQuantity(amount) > parseQuantity(acc.policy.cap) ||
        parseQuantity(amount) > parseQuantity(acc.spendable) ||
        payTo !== acc.policy.payTo ||
        (parsedIntent.kind === 'x402' && parseQuantity(amount) > parseQuantity(parsedIntent.maxAmount))
      ) {
        throw new ContractError('POLICY_DENIED', 'Purchase exceeds mandate limits');
      }
      return schemas.preview.parse({
        accountId: id,
        stateRef: acc.stateRef,
        intent: parsedIntent,
        amount,
        payTo,
        asset: 'lovelace',
        feeUpper: '2000000',
        collateralUpper: '5000000',
        expiresAtMs: acc.policy.expiryMs,
        point: acc.point,
      });
    },
    async buildPay(previewInput, expectedRef) {
      const parsedPreview = schemas.preview.parse(previewInput);
      const acc = await walletPort.read(parsedPreview.accountId);
      if (expectedRef !== acc.stateRef || parsedPreview.stateRef !== acc.stateRef) {
        throw new ContractError('STALE_STATE', 'Account state UTxO changed since preview');
      }
      return {
        bodyCborHex: '80',
        unsignedTxCborHex: '80',
        inputRef: acc.stateRef,
        validToSlot: String(tipBlock().slot + 100),
        fee: '2000000',
        collateralAtRisk: '5000000',
      };
    },
    async authorizePay(draftInput, previewInput) {
      const draftParsed = schemas.draft.parse(draftInput);
      schemas.preview.parse(previewInput);
      const txId = deterministicHex(seed, `tx:${nextTxCounter++}`, 32);
      return {
        txId,
        signedCborHex: '80',
        inputRef: draftParsed.inputRef,
        validToSlot: draftParsed.validToSlot,
      };
    },
    async submitDirect(attemptInput) {
      const attempt = schemas.signedAttempt.parse(attemptInput);
      if (simulateLostAck) {
        mempool.set(attempt.txId, { txId: attempt.txId, validToSlot: attempt.validToSlot });
        throw new ContractError('RECONCILE_REQUIRED', 'Simulated transport ACK timeout', attempt.txId, true);
      }
      return attempt.txId;
    },
    async observe(txId, inputRef) {
      if (unavailable) throw new ContractError('PROVIDER_UNAVAILABLE', 'Fixture provider offline');
      const tx = txs.get(txId);
      const tip = tipBlock();
      if (tx) {
        const depth = String(tip.height - tx.block_height + 1);
        const rawOutputs = (txUtxos.get(txId)?.outputs ?? []).map((o) => ({
          index: String(o.output_index),
          address: o.address,
          lovelace: o.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0',
          assets: Object.fromEntries(
            o.amount
              .filter((a) => a.unit !== 'lovelace')
              .map((a) => [`${a.unit.slice(0, 56)}.${a.unit.slice(56)}`, a.quantity]),
          ),
          datumHash: o.data_hash ?? null,
        }));
        return schemas.observation.parse({
          kind: 'included',
          point: currentPoint(),
          depth,
          success: tx.valid_contract,
          outputs: rawOutputs,
        });
      }
      const [srcHash, srcIdx] = inputRef.split('#');
      const srcRow = txUtxos.get(srcHash)?.outputs.find((o) => String(o.output_index) === srcIdx);
      if (srcRow?.consumed_by_tx && srcRow.consumed_by_tx !== txId) {
        const conflict = txs.get(srcRow.consumed_by_tx);
        const depth = conflict ? String(tip.height - conflict.block_height + 1) : '1';
        return schemas.observation.parse({
          kind: 'conflicting',
          point: currentPoint(),
          depth,
          success: null,
          outputs: [],
        });
      }
      if (mempool.has(txId)) {
        return schemas.observation.parse({
          kind: 'inMempool',
          point: currentPoint(),
          depth: '0',
          success: null,
          outputs: [],
        });
      }
      return schemas.observation.parse({
        kind: 'unseen',
        point: currentPoint(),
        depth: '0',
        success: null,
        outputs: [],
      });
    },
  };

  function replayDigest() {
    return createHash('sha256')
      .update(
        JSON.stringify({
          blocks: blocks.map((b) => ({ height: b.height, slot: b.slot, hash: b.hash })),
          account: currentAccount,
          datum: currentDatum,
          operations: [...operations.entries()],
        }),
      )
      .digest('hex');
  }

  /** Start a loopback Blockfrost-compatible HTTP server for real E02 Blockfrost provider verification. */
  async function startBlockfrostServer() {
    const server = createServer((req, res) => {
      if (unavailable) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Service Unavailable' }));
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      const json = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (path === '/genesis') return json(200, genesis);
      if (path === '/blocks/latest') return json(200, tipBlock());
      const prevMatch = /^\/blocks\/([0-9a-f]{64})\/previous$/.exec(path);
      if (prevMatch) {
        const idx = blocks.findIndex((b) => b.hash === prevMatch[1]);
        if (idx < 0) return json(404, { error: 'Not Found' });
        return json(200, blocks.slice(0, idx));
      }
      const blockMatch = /^\/blocks\/(\d+)$/.exec(path);
      if (blockMatch) {
        const h = Number(blockMatch[1]);
        const found = blocks.find((b) => b.height === h);
        return found ? json(200, found) : json(404, { error: 'Not Found' });
      }
      if (path === '/epochs/latest/parameters') {
        return json(200, {
          epoch: tipBlock().epoch,
          coins_per_utxo_size: '4310',
          collateral_percent: 150,
          decentralisation_param: 0,
          key_deposit: '2000000',
          pool_deposit: '500000000',
          min_pool_cost: '170000000',
          min_fee_a: 44,
          min_fee_b: 155381,
          max_block_size: 90112,
          max_block_header_size: 1100,
          max_tx_size: 16384,
          max_collateral_inputs: 3,
          max_val_size: 5000,
          price_mem: 0.0577,
          price_step: 0.0000721,
          max_tx_ex_mem: '14000000',
          max_tx_ex_steps: '10000000000',
          max_block_ex_mem: '62000000',
          max_block_ex_steps: '20000000000',
          min_fee_ref_script_cost_per_byte: 15,
          cost_models_raw: { PlutusV1: [1], PlutusV2: [1], PlutusV3: [1] },
        });
      }
      const addrAssetMatch = /^\/addresses\/([^/]+)\/utxos\/([^/]+)$/.exec(path);
      if (addrAssetMatch) {
        const addr = decodeURIComponent(addrAssetMatch[1]);
        const asset = addrAssetMatch[2];
        const rows = (addressUtxos.get(addr) ?? []).filter((u) =>
          u.amount.some((a) => a.unit === asset),
        );
        return rows.length ? json(200, rows) : json(404, { error: 'Not Found' });
      }
      const addrMatch = /^\/addresses\/([^/]+)\/utxos$/.exec(path);
      if (addrMatch) {
        const addr = decodeURIComponent(addrMatch[1]);
        const rows = addressUtxos.get(addr) ?? [];
        return rows.length ? json(200, rows) : json(404, { error: 'Not Found' });
      }
      const txUtxoMatch = /^\/txs\/([0-9a-f]{64})\/utxos$/.exec(path);
      if (txUtxoMatch) {
        const row = txUtxos.get(txUtxoMatch[1]);
        return row ? json(200, row) : json(404, { error: 'Not Found' });
      }
      const txMatch = /^\/txs\/([0-9a-f]{64})$/.exec(path);
      if (txMatch) {
        const row = txs.get(txMatch[1]);
        return row ? json(200, row) : json(404, { error: 'Not Found' });
      }
      const mpMatch = /^\/mempool\/([0-9a-f]{64})$/.exec(path);
      if (mpMatch) {
        const row = mempool.get(mpMatch[1]);
        return row ? json(200, row) : json(404, { error: 'Not Found' });
      }
      return json(404, { error: 'Not Found' });
    });

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const descriptor = schemas.descriptor.parse({
      accountId,
      ownerKeyHash: fixtures.ownerKeyHash,
      seedRef: fixtures.seedRef,
      scriptHash,
      blueprintHash: deterministicHex(seed, 'blueprint', 32),
      creationTxId: initialCreateTxHash,
      genesisHash,
    });
    const profile = {
      network,
      baseUrl,
      genesisHash,
      checkpoint: { height: checkpointHeight, hash: createBlock.hash },
      genesis: {
        networkMagic: genesis.network_magic,
        systemStartMs: '1700000000000',
        epochLength: genesis.epoch_length,
        slotLengthMs: '1000',
      },
      era,
      genesisEndpoint: true,
    };
    return {
      baseUrl,
      descriptor,
      profile,
      close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
    };
  }

  return {
    accountId,
    genesisHash,
    scriptHash,
    scriptAddress,
    walletPort,
    operations,
    setClockMs(nextMs) {
      clockMs = BigInt(nextMs);
    },
    setUnavailable(flag) {
      unavailable = Boolean(flag);
    },
    setLostAck(flag) {
      simulateLostAck = Boolean(flag);
    },
    revokePolicy() {
      currentAccount = {
        ...currentAccount,
        policy: {
          ...currentAccount.policy,
          enabled: false,
          delegateKeyHash: null,
          cap: '0',
          payTo: null,
          expiryMs: '0',
        },
        spendable: '0',
      };
    },
    advanceBlocks,
    recordConfirmedPay,
    restoreForkSnapshot,
    replayDigest,
    startBlockfrostServer,
  };
}

/**
 * Start an independent loopback HTTP Gateway + Commerce harness backed by the frozen V1 contracts.
 * Exercises real @warppact/sdk HTTP client calls without touching on-disk SQLite chmod modes.
 */
export async function startSystemHarness(options = {}) {
  const provider = createForkableRollbackProvider(options);
  const bearerToken = options.token ?? 'wp1.0123456789abcdef.abcdefghijklmnopqrstuvwxyzABCDEF0123456';
  const intentsByKey = new Map();
  let opCounter = 10;

  const commercePort = {
    async quote(resourceId, key) {
      if (resourceId !== 'report-v1') {
        throw new ContractError('INVALID_INPUT', 'Unsupported resource');
      }
      const report = commerce.createParameterReport({
        network: 'preprod',
        point: { slot: '120', blockHash: '77'.repeat(32) },
        parameters: {
          maxTxSize: '16384',
          minFeeCoefficient: '44',
          minFeeConstant: '155381',
          coinsPerUtxoByte: '4310',
        },
      });
      const built = commerce.createQuote(
        key,
        { payTo: v1.enterpriseAddress(fixtures.merchantKeyHash), amount: fixtures.quote.amount },
        fixtures.fixtureClock,
      );
      commerce.validateQuote(built, fixtures.fixtureClock);
      return { built, resource: report.resource };
    },
  };

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store',
      });
      res.end(text);
    };
    const fail = (err, opId = null) => {
      const code = err instanceof ContractError ? err.code : 'PROVIDER_UNAVAILABLE';
      const status = HTTP_STATUS[code] ?? 503;
      const env = {
        code,
        message: err instanceof Error ? err.message : String(err),
        opId: err instanceof ContractError && err.opId ? err.opId : opId,
        retryable: ['PROVIDER_UNAVAILABLE', 'COMMERCE_UNAVAILABLE', 'BUSY', 'RECONCILE_REQUIRED'].includes(code),
      };
      return send(status, env);
    };

    try {
      if (req.headers.origin !== undefined) {
        return fail(new ContractError('SCOPE_DENIED', 'Cross-origin requests prohibited on agent API'));
      }
      if (req.headers.authorization !== `Bearer ${bearerToken}`) {
        return fail(new ContractError('UNAUTHENTICATED', 'Missing or invalid bearer credential'));
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const match = /^\/v1\/accounts\/([^/]+)(?:\/(permissions|previews|operations)(?:\/([^/]+)(?:\/(receipt))?)?)?$/.exec(
        url.pathname,
      );
      if (!match) return fail(new ContractError('NOT_FOUND', 'Unknown endpoint'));
      const [, rawId, section, opId, receiptFlag] = match;
      const id = decodeURIComponent(rawId);

      const readBody = async () => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        return parseJson(Buffer.concat(chunks).toString('utf8'));
      };

      if (req.method === 'GET' && !section) {
        return send(200, await provider.walletPort.read(id));
      }
      if (req.method === 'GET' && section === 'permissions') {
        const acc = await provider.walletPort.read(id);
        return send(
          200,
          schemas.permissions.parse({
            policy: acc.policy,
            allowedKinds: acc.policy.enabled ? ['direct', 'x402'] : [],
          }),
        );
      }
      if (req.method === 'POST' && section === 'previews') {
        const parsedIntent = schemas.intent.parse(await readBody());
        return send(200, await provider.walletPort.preview(id, parsedIntent, null));
      }
      if (req.method === 'POST' && section === 'operations' && !opId) {
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key)) {
          return fail(new ContractError('INVALID_INPUT', 'Expected UUIDv4 Idempotency-Key'));
        }
        const parsedIntent = schemas.intent.parse(await readBody());
        const digest = await v1.intentDigest(id, parsedIntent);
        const prior = intentsByKey.get(key);
        if (prior) {
          if (prior.digest !== digest) {
            return fail(new ContractError('IDEMPOTENCY_CONFLICT', 'Intent mismatch for Idempotency-Key', prior.opId));
          }
          return send(200, provider.operations.get(prior.opId).operation);
        }

        const acc = await provider.walletPort.read(id);
        let quoteTerms = null;
        let reportResource = fixtures.resource;
        if (parsedIntent.kind === 'x402') {
          const qRes = await commercePort.quote(parsedIntent.resourceId, key);
          quoteTerms = qRes.built;
          reportResource = qRes.resource;
        }
        const prev = await provider.walletPort.preview(id, parsedIntent, quoteTerms);
        const draft = await provider.walletPort.buildPay(prev, acc.stateRef);
        const attempt = await provider.walletPort.authorizePay(draft, prev);
        const assignedOpId = `10000000-0000-4000-8000-${String(opCounter++).padStart(12, '0')}`;

        try {
          await provider.walletPort.submitDirect(attempt);
          const { op } = provider.recordConfirmedPay({
            txId: attempt.txId,
            amount: prev.amount,
            payTo: prev.payTo,
            resourcePayload: reportResource,
            intentKeyValue: key,
            opIdValue: assignedOpId,
          });
          intentsByKey.set(key, { digest, opId: assignedOpId });
          return send(202, op);
        } catch (submitErr) {
          const code = submitErr instanceof ContractError ? submitErr.code : 'RECONCILE_REQUIRED';
          if (code === 'RECONCILE_REQUIRED') {
            const reconciledOp = schemas.operation.parse({
              opId: assignedOpId,
              accountId: id,
              intentKey: key,
              phase: 'reconciliation_required',
              txId: attempt.txId,
              error: new ContractError('RECONCILE_REQUIRED', 'Submission ACK lost', assignedOpId, true).toJSON(),
              delivery: 'waiting',
              updatedAt: new Date(Number(fixtures.fixtureClock)).toISOString(),
            });
            provider.operations.set(assignedOpId, { operation: reconciledOp, receipt: null });
            intentsByKey.set(key, { digest, opId: assignedOpId });
            return send(202, reconciledOp);
          }
          throw submitErr;
        }
      }
      if (req.method === 'GET' && section === 'operations' && opId) {
        const entry = provider.operations.get(opId);
        if (!entry) return fail(new ContractError('NOT_FOUND', 'Unknown operation'));
        if (!receiptFlag) return send(200, entry.operation);
        if (!entry.receipt) {
          return fail(new ContractError('NOT_CONFIRMED', 'Receipt not confirmed yet', opId, true));
        }
        return send(200, entry.receipt);
      }
      return fail(new ContractError('NOT_FOUND', 'Unsupported method or route'));
    } catch (err) {
      return fail(err);
    }
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const client = sdk.createClient({ baseUrl, token: bearerToken, readRetries: 0 });
  return {
    baseUrl,
    token: bearerToken,
    provider,
    client,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

function writeValidG1Blueprint(dir, seedTag = 'valid') {
  const spendHex = '01'.repeat(32);
  const blueprintObj = {
    preamble: { title: 'warppact/account', version: '0.1.0', plutusVersion: 'v3' },
    validators: [
      {
        title: 'account.account.spend',
        compiledCode: spendHex,
        hash: deterministicHex(seedTag, 'unapplied', 28),
        parameters: [{ title: 'owner' }, { title: 'seed' }],
      },
      {
        title: 'account.account.mint',
        compiledCode: spendHex,
        hash: deterministicHex(seedTag, 'unapplied', 28),
        parameters: [{ title: 'owner' }, { title: 'seed' }],
      },
    ],
  };
  const blueprintJson = JSON.stringify(blueprintObj, null, 2);
  const blueprintSha = createHash('sha256').update(blueprintJson, 'utf8').digest('hex');
  mkdirSync(join(dir, 'blueprint'), { recursive: true });
  writeFileSync(join(dir, 'blueprint/warppact-v1.json'), blueprintJson);
  writeFileSync(join(dir, 'blueprint/warppact-v1.sha256'), `${blueprintSha}  blueprint/warppact-v1.json\n`);
  return { blueprintSha, unappliedScriptHash: blueprintObj.validators[0].hash };
}

function isMainExecution() {
  if (!process.argv[1] || !existsSync(process.argv[1])) return false;
  return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
}

if (isMainExecution()) {
  test('system_acceptance: multi-component lifecycle via frozen V1 ports, SDK loopback HTTP, and engine Blockfrost reader', async (t) => {
    const harness = await startSystemHarness({ network: 'devnet' });
    t.after(() => harness.close());

    const bf = await harness.provider.startBlockfrostServer();
    t.after(() => bf.close());

    // 1. Real @warppact/engine Blockfrost provider + wallet engine reads real inline datum CBOR
    const bfProvider = engine.createBlockfrostProvider(bf.profile);
    const health = await bfProvider.health();
    assert.equal(health.ready, true);
    assert.equal(health.genesisHash, bf.descriptor.genesisHash);

    const walletEngine = engine.createWalletEngine({
      provider: bfProvider,
      signer: null,
      descriptors: [bf.descriptor],
      clock: () => fixtures.fixtureClock,
    });
    const engineAcc = await walletEngine.read(harness.provider.accountId);
    assert.equal(engineAcc.principal, '100000000');
    assert.equal(engineAcc.spendable, '25000000');
    const enginePreview = await walletEngine.preview(harness.provider.accountId, fixtures.intent, null);
    assert.equal(enginePreview.amount, '3000000');
    await assert.rejects(
      walletEngine.preview(harness.provider.accountId, { ...fixtures.intent, amount: '5000001' }, null),
      { code: 'POLICY_DENIED' },
    );
    const wrongNetEngine = engine.createWalletEngine({
      provider: { ...bfProvider, network: 'preprod' },
      signer: null,
      descriptors: [],
      clock: () => fixtures.fixtureClock,
    });
    await assert.rejects(wrongNetEngine.read(harness.provider.accountId), { code: 'NETWORK_MISMATCH' });

    // 2. Real @warppact/sdk client over loopback HTTP exercises x402 quote + settlement + verified receipt
    const acct = await harness.client.getAccount(harness.provider.accountId);
    assert.equal(acct.principal, '100000000');
    const perms = await harness.client.getPermissions(harness.provider.accountId);
    assert.deepEqual(perms.allowedKinds, ['direct', 'x402']);

    const x402Intent = { kind: 'x402', resourceId: 'report-v1', maxAmount: '5000000' };
    const x402Preview = await harness.client.preview(harness.provider.accountId, x402Intent);
    assert.equal(x402Preview.amount, '3000000');

    const op = await harness.client.requestPayment(harness.provider.accountId, x402Intent, fixtures.intentKey);
    assert.equal(op.phase, 'confirmed');
    assert.equal(op.delivery, 'delivered');
    assert.equal(sdk.isSettled(op), true);

    const sameRetry = await harness.client.requestPayment(harness.provider.accountId, x402Intent, fixtures.intentKey);
    assert.equal(sameRetry.opId, op.opId);
    assert.equal(sameRetry.txId, op.txId);

    await assert.rejects(
      harness.client.requestPayment(
        harness.provider.accountId,
        { kind: 'x402', resourceId: 'report-v1', maxAmount: '4000000' },
        fixtures.intentKey,
      ),
      { code: 'IDEMPOTENCY_CONFLICT' },
    );

    const rcv = await harness.client.getReceipt(harness.provider.accountId, op.opId);
    await verifyReceipt(rcv);
    assert.equal(rcv.delivery, 'delivered');
    const afterAcc = await harness.client.getAccount(harness.provider.accountId);
    assert.equal(afterAcc.principal, '97000000');
    assert.equal(afterAcc.policy.spent, '3000000');
    assert.equal(afterAcc.spendable, '22000000');

    // 3. Unauthorized HTTP / origin / token rejection + over-cap + inactive mandate
    const badOrigin = await fetch(`${harness.baseUrl}/v1/accounts/${encodeURIComponent(harness.provider.accountId)}`, {
      headers: {
        authorization: `Bearer ${harness.token}`,
        origin: 'https://evil.example',
      },
    });
    assert.equal(badOrigin.status, 403);
    const badOriginJson = await badOrigin.json();
    assert.equal(badOriginJson.code, 'SCOPE_DENIED');

    const wrongTokenClient = sdk.createClient({
      baseUrl: harness.baseUrl,
      token: 'wp1.fedcba9876543210.0123456789abcdefghijklmnopqrstuvwxyzABCDEF0',
      readRetries: 0,
    });
    await assert.rejects(wrongTokenClient.getAccount(harness.provider.accountId), { code: 'UNAUTHENTICATED' });

    await assert.rejects(
      harness.client.preview(harness.provider.accountId, { ...fixtures.intent, amount: '5000001' }),
      { code: 'POLICY_DENIED' },
    );
    harness.provider.revokePolicy();
    const revokedPerms = await harness.client.getPermissions(harness.provider.accountId);
    assert.deepEqual(revokedPerms.allowedKinds, []);
    await assert.rejects(harness.client.preview(harness.provider.accountId, fixtures.intent), {
      code: 'POLICY_DENIED',
    });

    // 4. Engine accountTransition + validityWindow + commerce quote invariants
    const quoteCheck = commerce.createQuote(
      fixtures.intentKey,
      { payTo: v1.enterpriseAddress(fixtures.merchantKeyHash), amount: '3000000' },
      fixtures.fixtureClock,
    );
    commerce.validateQuote(quoteCheck, fixtures.fixtureClock);
    const settledObs = await harness.provider.walletPort.observe(op.txId, acct.stateRef);
    assert.equal(settledObs.kind, 'included');
    assert.equal(settledObs.success, true);
    assert.ok(BigInt(settledObs.depth) >= 2n);
    assert.ok(
      settledObs.outputs.some(
        (out) =>
          out.address === quoteCheck.payTo &&
          out.lovelace === quoteCheck.amount &&
          Object.keys(out.assets).length === 0,
      ),
    );

    const vw = engine.validityWindow(
      { zeroTimeMs: '1700000000000', zeroSlot: '0', slotLengthMs: '1000', ttlSlots: '60' },
      { slot: '100', blockHash: '77'.repeat(32) },
      1700000100000n,
      BigInt(fixtures.account.policy.expiryMs),
    );
    assert.ok(BigInt(vw.upperTimeMs) <= BigInt(fixtures.account.policy.expiryMs));

    const payTx = engine.accountTransition(
      engineAcc,
      { kind: 'Pay', amount: '3000000' },
      {
        ownerKeyHash: fixtures.ownerKeyHash,
        signerKeyHash: fixtures.delegateKeyHash,
        upperTimeMs: BigInt(vw.upperTimeMs),
      },
    );
    assert.equal(payTx.datum.spent, '3000000');
    assert.equal(payTx.lovelace, '102000000');
    assert.throws(
      () =>
        engine.accountTransition(
          engineAcc,
          { kind: 'Pay', amount: '3000000' },
          {
            ownerKeyHash: fixtures.ownerKeyHash,
            signerKeyHash: fixtures.ownerKeyHash,
            upperTimeMs: BigInt(vw.upperTimeMs),
          },
        ),
      { code: 'SIGN_DENIED' },
    );
    assert.throws(
      () =>
        engine.accountTransition(
          afterAcc,
          {
            kind: 'Set',
            limit: '26000000',
            delegate: fixtures.delegateKeyHash,
            cap: '5000000',
            merchant: fixtures.account.policy.payTo,
            expiryMs: fixtures.account.policy.expiryMs,
          },
          {
            ownerKeyHash: fixtures.ownerKeyHash,
            signerKeyHash: fixtures.ownerKeyHash,
            upperTimeMs: BigInt(vw.upperTimeMs),
          },
        ),
      { code: 'POLICY_DENIED' },
    );
    const ownerClose = engine.accountTransition(
      afterAcc,
      { kind: 'Close' },
      {
        ownerKeyHash: fixtures.ownerKeyHash,
        signerKeyHash: fixtures.ownerKeyHash,
        upperTimeMs: BigInt(vw.upperTimeMs),
      },
    );
    assert.equal(ownerClose.mint, -1);
    assert.equal(ownerClose.payout.lovelace, '102000000');

    // 5. All five product packages fail closed on startLive
    for (const pkg of [engine, commerce, gatewayPkg, sdk, web]) {
      assert.equal(typeof pkg.inject, 'function');
      await assert.rejects(pkg.startLive({}), { code: 'PROVIDER_UNAVAILABLE' });
    }
  });

  test('deterministic_rollback_fixture: forkable rollback after delivery, lost ACK reconciliation, and replay determinism', async (t) => {
    // 1. Two independent fixture runs with the same seed produce byte-identical replay digests
    const runReplay = async () => {
      const p = createForkableRollbackProvider({ seed: 'deterministic-replay-42', network: 'devnet' });
      const { op } = p.recordConfirmedPay({
        txId: deterministicHex('deterministic-replay-42', 'tx-a', 32),
        amount: '3000000',
      });
      const beforeRb = p.replayDigest();
      p.restoreForkSnapshot();
      const afterRb = p.replayDigest();
      return { beforeRb, afterRb, opAfter: p.operations.get(op.opId) };
    };
    const r1 = await runReplay();
    const r2 = await runReplay();
    assert.equal(r1.beforeRb, r2.beforeRb);
    assert.equal(r1.afterRb, r2.afterRb);
    assert.equal(r1.opAfter.operation.phase, 'reconciliation_required');
    assert.equal(r1.opAfter.operation.error.code, 'RECONCILE_REQUIRED');
    assert.equal(r1.opAfter.operation.delivery, 'disputed');
    assert.equal(r1.opAfter.receipt.delivery, 'disputed');

    // 2. Real @warppact/engine Blockfrost observe() sees inclusion -> rollback -> conflict cleanly
    const p = createForkableRollbackProvider({ seed: 'blockfrost-reorg', network: 'devnet' });
    const bf = await p.startBlockfrostServer();
    t.after(() => bf.close());
    const bfProvider = engine.createBlockfrostProvider(bf.profile);

    const priorRef = (await bfProvider.snapshot(bf.descriptor)).outputs[0].stateRef;
    const spendTxId = deterministicHex('blockfrost-reorg', 'spend-1', 32);
    const { op } = p.recordConfirmedPay({ txId: spendTxId, amount: '3000000' });
    const includedObs = await bfProvider.observe(spendTxId, priorRef, '200');
    assert.equal(includedObs.kind, 'included');
    assert.equal(includedObs.success, true);
    assert.equal(includedObs.depth, '2');

    // Reorg without conflicting spend restores pre-spend UTxO; observe returns unseen and op stays disputed
    p.restoreForkSnapshot();
    const afterUnseen = await bfProvider.observe(spendTxId, priorRef, '500');
    assert.equal(afterUnseen.kind, 'unseen');
    assert.equal(p.operations.get(op.opId).operation.phase, 'reconciliation_required');
    assert.equal(p.operations.get(op.opId).receipt.delivery, 'disputed');

    // Conflicting owner spend on winning fork marks observation conflicting
    const pConflict = createForkableRollbackProvider({ seed: 'blockfrost-conflict', network: 'devnet' });
    const bfConflict = await pConflict.startBlockfrostServer();
    t.after(() => bfConflict.close());
    const conflictProvider = engine.createBlockfrostProvider(bfConflict.profile);
    const preRef = (await conflictProvider.snapshot(bfConflict.descriptor)).outputs[0].stateRef;
    const victimTx = deterministicHex('blockfrost-conflict', 'victim', 32);
    const winnerTx = deterministicHex('blockfrost-conflict', 'winner', 32);
    pConflict.recordConfirmedPay({ txId: victimTx, amount: '3000000' });
    pConflict.restoreForkSnapshot(winnerTx);
    const conflictObs = await conflictProvider.observe(victimTx, preRef, '500');
    assert.equal(conflictObs.kind, 'conflicting');

    // 3. Lost ACK + provider unavailable through SDK loopback HTTP
    const harness = await startSystemHarness({ seed: 'lost-ack-harness', network: 'devnet' });
    t.after(() => harness.close());
    harness.provider.setLostAck(true);
    const lostKey = '20000000-0000-4000-8000-000000000001';
    const pendingOp = await harness.client.requestPayment(harness.provider.accountId, fixtures.intent, lostKey);
    assert.equal(pendingOp.phase, 'reconciliation_required');
    assert.equal(pendingOp.error.code, 'RECONCILE_REQUIRED');
    assert.ok(pendingOp.txId);
    await assert.rejects(harness.client.getReceipt(harness.provider.accountId, pendingOp.opId), {
      code: 'NOT_CONFIRMED',
    });

    harness.provider.setUnavailable(true);
    await assert.rejects(harness.client.getAccount(harness.provider.accountId), {
      code: 'PROVIDER_UNAVAILABLE',
    });
  });

  test('deployment_preflight: validates G1 blueprint, isolated accounts, provider readiness, expected manifest, and live repo blockers', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-e07-t02-preflight-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    // 1. Repo baseline verifies published G1 blueprint + vectors read-only and reports remaining E07-D blockers
    const repoPreflight = await preflight.resolveDeploymentPreflight({ repoRoot: ROOT, env: {} });
    assert.equal(repoPreflight.ready, false);
    assert.equal(repoPreflight.ledgerStates.CI0, 'PASSED');
    assert.equal(repoPreflight.ledgerStates.E02T02, 'PASSED');
    assert.equal(repoPreflight.blockers.some((b) => b.area === 'blueprint'), false);
    assert.ok(repoPreflight.blueprint);
    const expectedBpSha = readFileSync(resolve(ROOT, 'blueprint/warppact-v1.sha256'), 'utf8').trim().split(/\s+/)[0];
    assert.equal(repoPreflight.blueprint.blueprintSha256, expectedBpSha);
    assert.equal(
      repoPreflight.blueprint.unappliedScriptHash,
      '3bbd037136e1af0fbd0030e893fdfc4836196711f30d0f472f835ba1',
    );
    assert.deepEqual(repoPreflight.blueprint.parameterOrder, ['owner', 'seed']);

    // Verify published G1 vectors consistency against blueprint and frozen V1 ABI without regenerating them
    const g1Blueprint = JSON.parse(readFileSync(resolve(ROOT, 'blueprint/warppact-v1.json'), 'utf8'));
    const g1Vectors = JSON.parse(readFileSync(resolve(ROOT, 'blueprint/vectors-v1.json'), 'utf8'));
    const g1AccountMint = g1Blueprint.validators.find((v) => v.title === 'account.account.mint');
    assert.ok(g1AccountMint);
    assert.equal(g1Vectors.gate, 'G1');
    assert.equal(g1Vectors.producer, 'E01-T03');
    assert.equal(g1Vectors.blueprint.sha256, expectedBpSha);
    assert.equal(g1Vectors.unapplied.scriptHash, repoPreflight.blueprint.unappliedScriptHash);
    assert.equal(
      g1Vectors.unapplied.compiledCodeSha256,
      createHash('sha256').update(Buffer.from(g1AccountMint.compiledCode, 'hex')).digest('hex'),
    );
    assert.equal(g1Vectors.unapplied.sizeBytes, g1AccountMint.compiledCode.length / 2);
    assert.equal(
      g1Vectors.abi.sha256,
      createHash('sha256').update(readFileSync(resolve(ROOT, 'shared/v1/fixtures/abi-v1.json'))).digest('hex'),
    );
    assert.equal(g1Vectors.instances.length >= 2, true);
    assert.equal(
      g1Vectors.instances[0].appliedCompiledCodeSha256,
      createHash('sha256').update(Buffer.from(g1Vectors.instances[0].appliedCompiledCode, 'hex')).digest('hex'),
    );
    assert.notEqual(g1Vectors.instances[0].scriptHash, g1Vectors.instances[1].scriptHash);
    for (const inst of g1Vectors.instances) {
      assert.equal(inst.testnetEnterpriseAddressHex, `70${inst.scriptHash}`);
      assert.equal(inst.accountId, `preprod:${inst.markerPolicyId}.5750`);
    }
    assert.ok(g1Vectors.vectors?.datum && g1Vectors.vectors?.spend && g1Vectors.vectors?.mint);

    if (repoPreflight.ledgerStates.G1 !== 'PASSED') {
      assert.ok(repoPreflight.blockers.some((b) => b.area === 'ledger' && b.detail.includes('G1')));
    }
    assert.ok(repoPreflight.blockers.some((b) => b.area === 'authorization'));
    assert.ok(repoPreflight.blockers.some((b) => b.area === 'network'));
    assert.ok(repoPreflight.blockers.some((b) => b.area === 'provider'));
    assert.ok(repoPreflight.blockers.some((b) => b.area === 'accounts'));

    // 2. CLI --deploy-preflight fails closed and never leaks secret sentinels
    const secretSentinel = 'preprod_secret_do_not_expose_12345';
    const cliFail = spawnSync(process.execPath, ['release/frontend.mjs', '--deploy-preflight'], {
      cwd: ROOT,
      env: { ...process.env, WP_NETWORK: 'preprod', BLOCKFROST_PROJECT_ID: secretSentinel },
      encoding: 'utf8',
    });
    assert.notEqual(cliFail.status, 0);
    assert.ok(!cliFail.stdout.includes(secretSentinel));
    assert.ok(!cliFail.stderr.includes(secretSentinel));

    // 3. Complete valid mocked E07-D deployment preflight passes every check cleanly
    const { blueprintSha } = writeValidG1Blueprint(dir, 'preprod-ok');
    const appliedHash = '55'.repeat(28);
    // PR #46 R1: Preprod genesis and era parameters are pinned to the official values.
    const genesisHash = preflight.PREPROD_DEFAULTS.shelleyGenesisHash;
    const seedRef = `${'44'.repeat(32)}#0`;
    const manifestObj = {
      schemaVersion: '1.0.0',
      network: 'preprod',
      genesisHash,
      blueprintSha256: blueprintSha,
      appliedScriptHash: appliedHash,
      plutusVersion: 'PlutusV3',
      parameterSchema: ['ownerKeyHash', 'seedRef'],
      parameters: { ownerKeyHash: fixtures.ownerKeyHash, seedRef },
      scriptAddress: scriptEnterpriseAddress(appliedHash),
      markerPolicyId: appliedHash,
      markerAssetName: '5750',
      referenceTxOutRef: `${'ab'.repeat(32)}#0`,
      creationTxId: 'cd'.repeat(32),
      confirmation: { slot: '50000', blockHash: 'ef'.repeat(32), depth: '2' },
      sourceSha: '0123456789abcdef0123456789abcdef01234567',
      verifiedBy: 'E07-T02 preflight harness',
      tooling: { node: 'v22.22.0', npm: '10.9.4', aiken: 'v1.1.24' },
    };
    const manifestFile = join(dir, 'manifest-v1.json');
    writeFileSync(manifestFile, JSON.stringify(manifestObj, null, 2));

    const accounts = {
      ownerKeyHash: '11'.repeat(28),
      delegateKeyHash: '22'.repeat(28),
      merchantAddress: v1.enterpriseAddress('33'.repeat(28)),
      sponsorChangeAddress: v1.enterpriseAddress('44'.repeat(28)),
      seedRef,
      feeUtxoRef: `${'55'.repeat(32)}#0`,
      collateralUtxoRef: `${'66'.repeat(32)}#0`,
      referenceFeeUtxoRef: `${'77'.repeat(32)}#0`,
      principal: '100000000',
      reserve: '5000000',
      sponsorFloatLovelace: '10000000',
    };

    const mockFetch = async (url) => {
      if (url.endsWith('/genesis')) {
        return new Response(
          JSON.stringify({ network_magic: 1, system_start: 1654041600, epoch_length: 432000, slot_length: 1 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/blocks/latest')) {
        return new Response(
          JSON.stringify({ hash: '99'.repeat(32), height: 2800000, slot: 75000000, epoch: 170 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const readyReport = await preflight.resolveDeploymentPreflight({
      repoRoot: dir,
      env: {
        WP_NETWORK: 'preprod',
        WP_SMOKE_MODE: 'authorized',
        WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
        BLOCKFROST_PROJECT_ID: secretSentinel,
        WP_MANIFEST: 'manifest-v1.json',
      },
      ledgerStates: { CI0: 'PASSED', 'E02-T02': 'PASSED', G1: 'PASSED', 'E07-T02': 'PASSED' },
      accounts,
      expectedGenesisHash: genesisHash,
      probeProvider: true,
      fetchImpl: mockFetch,
    });
    assert.equal(readyReport.ready, true, JSON.stringify(readyReport.blockers));
    assert.equal(readyReport.providerProbe.networkMagic, 1);
    assert.equal(readyReport.manifestSummary.accountId, `preprod:${appliedHash}.5750`);

    // 4. Negative preflight rejections: missing blueprint, tampered blueprint, key reuse, excess float, mainnet, wrong magic, secret in manifest
    const missingDir = mkdtempSync(join(tmpdir(), 'wp-e07-t02-missing-bp-'));
    t.after(() => rmSync(missingDir, { recursive: true, force: true }));
    assert.throws(() => preflight.validateBlueprintArtifact({ repoRoot: missingDir }), {
      code: 'PROVIDER_UNAVAILABLE',
    });
    const missingBpReport = await preflight.resolveDeploymentPreflight({ repoRoot: missingDir, env: {} });
    assert.ok(missingBpReport.blockers.some((b) => b.area === 'blueprint'));

    writeFileSync(join(dir, 'blueprint/warppact-v1.sha256'), `${'00'.repeat(32)}\n`);
    assert.throws(() => preflight.validateBlueprintArtifact({ repoRoot: dir }), { code: 'INVALID_INPUT' });

    assert.throws(
      () => preflight.checkDedicatedAccounts({ ...accounts, delegateKeyHash: accounts.ownerKeyHash }),
      { code: 'INVALID_INPUT' },
    );
    assert.throws(
      () => preflight.checkDedicatedAccounts({ ...accounts, collateralUtxoRef: accounts.feeUtxoRef }),
      { code: 'INVALID_INPUT' },
    );
    assert.throws(
      () => preflight.checkDedicatedAccounts({ ...accounts, sponsorFloatLovelace: '10000001' }),
      { code: 'COST_LIMIT' },
    );
    assert.throws(
      () => preflight.validateExpectedManifest({ ...manifestObj, network: 'mainnet' }),
      { code: 'NETWORK_MISMATCH' },
    );
    assert.throws(
      () => preflight.validateExpectedManifest({ ...manifestObj, BLOCKFROST_PROJECT_ID: secretSentinel }),
      { code: 'INVALID_INPUT' },
    );
    assert.throws(
      () => preflight.validateExpectedManifest({ ...manifestObj, markerPolicyId: 'aa'.repeat(28) }),
      { code: 'INVALID_INPUT' },
    );

    const mismatchManifestReport = await preflight.resolveDeploymentPreflight({
      repoRoot: dir,
      env: {
        WP_NETWORK: 'preprod',
        WP_SMOKE_MODE: 'authorized',
        WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
        WP_FACILITATOR_URL: 'http://insecure.local',
        BLOCKFROST_PROJECT_ID: secretSentinel,
        WP_MANIFEST: 'manifest-v1.json',
      },
      ledgerStates: { CI0: 'PASSED', 'E02-T02': 'PASSED', G1: 'PASSED', 'E07-T02': 'PASSED' },
      accounts: { ...accounts, ownerKeyHash: '99'.repeat(28) },
      expectedGenesisHash: genesisHash,
    });
    assert.equal(mismatchManifestReport.ready, false);
    assert.ok(mismatchManifestReport.blockers.some((b) => b.area === 'facilitator'));
    assert.ok(mismatchManifestReport.blockers.some((b) => b.area === 'manifest'));

    const jsonCliFail = spawnSync(process.execPath, ['release/frontend.mjs', '--deploy-preflight', '--json'], {
      cwd: ROOT,
      env: { ...process.env, WP_NETWORK: 'preprod', BLOCKFROST_PROJECT_ID: secretSentinel },
      encoding: 'utf8',
    });
    assert.notEqual(jsonCliFail.status, 0);
    assert.ok(!jsonCliFail.stdout.includes(secretSentinel));
    const parsedCliReport = JSON.parse(jsonCliFail.stdout);
    assert.equal(parsedCliReport.ready, false);
    assert.ok(Array.isArray(parsedCliReport.blockers) && parsedCliReport.blockers.length > 0);

    await assert.rejects(
      preflight.probeProviderReadiness({
        network: 'preprod',
        providerUrl: preflight.PREPROD_DEFAULTS.providerUrl,
        projectId: secretSentinel,
        fetchImpl: async () =>
          new Response(JSON.stringify({ network_magic: 764824073, system_start: 1, epoch_length: 1, slot_length: 1 }), {
            status: 200,
          }),
      }),
      { code: 'NETWORK_MISMATCH' },
    );
  });

  test('release_replay: committed deployment manifest, env template isolation, import guard, and fail-closed recipes', () => {
    assertCommittedManifestValid();
    const envExample = readFileSync(resolve(ROOT, '.env.example'), 'utf8');
    for (const requiredKey of [
      'WP_NETWORK=',
      'WP_PROVIDER_URL=',
      'BLOCKFROST_PROJECT_ID=',
      'WP_FACILITATOR_URL=',
      'WP_MANIFEST=',
      'WP_OWNER_DESCRIPTOR=',
      'WP_SMOKE_MODE=',
    ]) {
      assert.ok(envExample.includes(requiredKey), `Missing .env.example key: ${requiredKey}`);
    }
    const justfile = readFileSync(resolve(ROOT, 'Justfile'), 'utf8');
    assert.match(justfile, /deploy-preprod:/);
    assert.match(justfile, /recover-owner:/);

    const importGuard = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import * as t from './verification/E07/E07-T02.test.mjs'; const p = t.createForkableRollbackProvider(); console.log(p.accountId);",
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(importGuard.status, 0, importGuard.stderr);
    assert.match(importGuard.stdout, /^devnet:[0-9a-f]{56}\.5750\r?\n$/);
    assert.ok(!importGuard.stdout.includes('TAP version'), 'Importing E07-T02 harness must not trigger test suite');
  });

  test('first_account_launcher_config_and_process_separation: validates first-account bootstrap without descriptor and isolates owner child env', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-e07-t02-first-acct-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ownerKeyHash = '11'.repeat(28);
    const otherKeyHash = '22'.repeat(28);
    const pairingPath = join(dir, 'pairing.json');
    const badPairingInsideRepo = resolve(ROOT, '.pairing-inside-repo-test.json');
    const manifestPath = join(dir, 'manifest.json');
    const descriptorPath = join(dir, 'descriptor.json');
    const secretSentinel = 'bf_first_account_secret_sentinel_771';
    const genesisHash = preflight.PREPROD_DEFAULTS.shelleyGenesisHash;

    writeFileSync(pairingPath, JSON.stringify({ operatorCode: 'ab'.repeat(32) }));
    writeFileSync(manifestPath, JSON.stringify({ network: 'preprod', genesisHash }));
    writeFileSync(
      descriptorPath,
      JSON.stringify({
        accountId: `preprod:${'33'.repeat(28)}.5750`,
        ownerKeyHash,
        seedRef: `${'44'.repeat(32)}#0`,
        genesisHash,
      }),
    );

    // 1. Fresh preprod config without descriptor, fundedInput, or ownerKeyHash stays fail-closed.
    assert.throws(
      () =>
        preflight.resolveFrontendConfig(
          {
            WP_NETWORK: 'preprod',
            WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
            BLOCKFROST_PROJECT_ID: secretSentinel,
          },
          ROOT,
        ),
      { code: 'PROVIDER_UNAVAILABLE' },
    );

    // 2. Non-official Preprod genesis override and conflicting owner scope fail closed.
    assert.throws(
      () =>
        preflight.resolveFrontendConfig(
          {
            WP_NETWORK: 'preprod',
            WP_OWNER_KEY_HASH: ownerKeyHash,
            WP_PREPROD_GENESIS_HASH: 'ff'.repeat(32),
            WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
            BLOCKFROST_PROJECT_ID: secretSentinel,
          },
          ROOT,
        ),
      { code: 'NETWORK_MISMATCH' },
    );
    assert.throws(
      () =>
        preflight.resolveFrontendConfig(
          {
            WP_NETWORK: 'preprod',
            WP_MANIFEST: manifestPath,
            WP_OWNER_DESCRIPTOR: descriptorPath,
            WP_OWNER_KEY_HASH: otherKeyHash,
            WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
            BLOCKFROST_PROJECT_ID: secretSentinel,
          },
          ROOT,
        ),
      { code: 'SCOPE_DENIED' },
    );

    // 3. Fresh owner with WP_OWNER_KEY_HASH (no WP_OWNER_DESCRIPTOR, no WP_FUNDED_INPUT, no WP_MANIFEST) resolves cleanly.
    const freshEnv = {
      WP_NETWORK: 'preprod',
      WP_OWNER_KEY_HASH: ownerKeyHash,
      WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
      BLOCKFROST_PROJECT_ID: secretSentinel,
      WP_PAIRING_FILE: pairingPath,
      WP_WEB_PORT: '8581',
      WP_OWNER_PORT: '8582',
      WP_GATEWAY_PORT: '8583',
    };
    const cfg = preflight.resolveFrontendConfig(freshEnv, ROOT);
    assert.equal(cfg.network, 'preprod');
    assert.equal(cfg.bootstrapMode, 'first-account');
    assert.equal(cfg.descriptorCount, 0);
    assert.equal(cfg.fundedInput, null);
    assert.equal(cfg.ownerKeyHash, ownerKeyHash);
    assert.equal(cfg.manifest.genesisHash, genesisHash);
    assert.ok(!JSON.stringify(cfg).includes(secretSentinel), 'Config JSON must never carry secret values');

    // 4. CLI --check and --with-owner --check succeed cleanly without secrets; bad/missing pairing fails closed.
    const checkRes = spawnSync(process.execPath, ['release/frontend.mjs', '--check', '--with-owner'], {
      cwd: ROOT,
      env: { ...process.env, ...freshEnv },
      encoding: 'utf8',
    });
    assert.equal(checkRes.status, 0, checkRes.stderr);
    assert.match(checkRes.stdout, /first-account, 0 descriptor\(s\)/);
    assert.ok(!checkRes.stdout.includes(secretSentinel));
    assert.ok(!checkRes.stderr.includes(secretSentinel));

    const missingPairingRes = spawnSync(process.execPath, ['release/frontend.mjs', '--check', '--with-owner'], {
      cwd: ROOT,
      env: { ...process.env, ...freshEnv, WP_PAIRING_FILE: '' },
      encoding: 'utf8',
    });
    assert.notEqual(missingPairingRes.status, 0);
    assert.match(missingPairingRes.stderr, /PROVIDER_UNAVAILABLE/);

    await assert.rejects(
      preflight.startFrontend({
        env: { ...freshEnv, WP_PAIRING_FILE: badPairingInsideRepo },
        repoRoot: ROOT,
        launchOwner: true,
      }),
      { code: 'INVALID_INPUT' },
    );

    // 5. buildOwnerChildEnv strictly excludes signer, gateway DB, owner keyfile, and mnemonic secrets.
    const childEnv = preflight.buildOwnerChildEnv({
      ...freshEnv,
      WP_DELEGATE_KEY_FILE: '/tmp/delegate.skey',
      WP_AGENT_TOKEN_FILE: '/tmp/agent.token',
      WP_OWNER_KEY_FILE: '/tmp/owner.skey',
      WP_SIGNER_SOCKET: '/tmp/signer.sock',
      WP_DB: '/tmp/gateway.sqlite',
      WP_MERCHANT_DB: '/tmp/merchant.sqlite',
      WP_OPERATOR_ENV: '/tmp/operator.env',
      MNEMONIC: 'abandon abandon abandon',
    });
    for (const forbidden of [
      'WP_DELEGATE_KEY_FILE',
      'WP_AGENT_TOKEN_FILE',
      'WP_OWNER_KEY_FILE',
      'WP_SIGNER_SOCKET',
      'WP_DB',
      'WP_MERCHANT_DB',
      'WP_OPERATOR_ENV',
      'MNEMONIC',
    ]) {
      assert.equal(Object.hasOwn(childEnv, forbidden), false, `Owner child env must strip ${forbidden}`);
    }
    assert.equal(childEnv.WP_OWNER_KEY_HASH, ownerKeyHash);

    // 6. startOwnerRecovery works on preprod with WP_OWNER_KEY_HASH and 0 descriptors (pinned Shelley genesis + checkpoint).
    const preprodOwner = await preflight.startOwnerRecovery({
      repoRoot: ROOT,
      port: 0,
      env: {
        WP_NETWORK: 'preprod',
        WP_OWNER_KEY_HASH: ownerKeyHash,
        WP_PAIRING_FILE: pairingPath,
        WP_PROVIDER_URL: preflight.PREPROD_DEFAULTS.providerUrl,
        BLOCKFROST_PROJECT_ID: secretSentinel,
      },
      browserBundle: 'export {};',
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/genesis')) {
          return Response.json({
            network_magic: 1,
            epoch_length: preflight.PREPROD_DEFAULTS.epochLength,
            slot_length: preflight.PREPROD_DEFAULTS.slotLength,
            system_start: preflight.PREPROD_DEFAULTS.systemStartSec,
          });
        }
        if (path.endsWith('/blocks/latest')) {
          return Response.json({
            hash: 'ee'.repeat(32),
            height: Number(preflight.PREPROD_DEFAULTS.checkpoint.height) + 10,
            slot: Number(preflight.PREPROD_DEFAULTS.checkpoint.slot) + 10,
            epoch: 200,
          });
        }
        if (path.endsWith(`/blocks/${preflight.PREPROD_DEFAULTS.checkpoint.height}`)) {
          return Response.json({
            hash: preflight.PREPROD_DEFAULTS.checkpoint.hash,
            height: Number(preflight.PREPROD_DEFAULTS.checkpoint.height),
            slot: Number(preflight.PREPROD_DEFAULTS.checkpoint.slot),
            epoch: 199,
          });
        }
        return Response.json({}, { status: 404 });
      },
    });
    try {
      assert.equal(preprodOwner.bootstrapMode, 'first-account');
      assert.equal(preprodOwner.descriptorsCount, 0);
      assert.equal(preprodOwner.ownerKeyHash, ownerKeyHash);
      const pairRes = await fetch(`${preprodOwner.origin}/owner/v1/session`, {
        method: 'POST',
        headers: { origin: preprodOwner.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'ab'.repeat(32) }),
      });
      assert.equal(pairRes.status, 200);
      const cookie = pairRes.headers.get('set-cookie').split(';')[0];
      const acctsRes = await fetch(`${preprodOwner.origin}/owner/v1/accounts`, { headers: { cookie } });
      assert.equal(acctsRes.status, 200);
      assert.deepEqual(await acctsRes.json(), []);
    } finally {
      await preprodOwner.close();
    }
  });

  test('first_account_and_recovery_browser_journey: fresh owner with 0 descriptors reaches Create and recovers independently across separated OS processes', { timeout: 180000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-e07-t02-first-browser-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const [{ chromium }, e02Fixtures, ownerKeyfile, meshCst] = await Promise.all([
      import('playwright'),
      import('../E02/fixtures.mjs'),
      import('../E02/owner-keyfile.mjs'),
      import('@meshsdk/core-cst'),
    ]);

    const ADA = 1_000_000n;
    const ownerKey = await e02Fixtures.fixtureOwnerKey();
    const ownerAddress = v1.enterpriseAddress(ownerKey.keyHash);
    const genesisHash = 'dd'.repeat(32);
    // Anchor tip slightly behind wall-clock (clockSlot ~ 600 vs tip <= 598) so mining up to 8 test blocks
    // never advances tip ahead of Date.now() (`tip <= clockSlot + 1`) even on fast Linux CI runners.
    const systemStartMs = BigInt(Math.floor(Date.now() / 1000) - 600) * 1000n;
    const chain = e02Fixtures.fakeChain({ genesisHash, systemStartMs });
    chain.profile.era.ttlSlots = '120';
    await e02Fixtures.fixtureChainParams(chain);
    chain.setEvaluate(async (body) => ({
      result: {
        EvaluationResult: Object.fromEntries(
          (await e02Fixtures.aikenSimulate(chain, String(body), { dir })).map((u) => [
            `${u.tag}:${u.index}`,
            { memory: u.mem, steps: u.steps },
          ]),
        ),
      },
    }));
    chain.block(60);
    chain.block(590);

    let fundedSeq = 0;
    const fundAddress = (address, lovelace) => {
      const hash = (++fundedSeq).toString(16).padStart(64, 'e');
      chain.addTx({ hash, outputs: [{ address, amount: [{ unit: 'lovelace', quantity: String(lovelace) }] }] });
      chain.block(chain.tip().slot + 1);
      return `${hash}#0`;
    };
    const settle = () => {
      for (let i = 0; i < 3; i++) chain.block(chain.tip().slot + 1);
    };
    const submitTx = (hex) => {
      const tx = meshCst.deserializeTx(hex);
      const body = tx.body();
      const id = String(tx.getId());
      chain.addTx({
        hash: id,
        mint: body.mint()?.size ? 1 : 0,
        inputs: body.inputs().values().map((inp) => ({ ref: `${inp.transactionId()}#${Number(inp.index())}` })),
        outputs: body.outputs().map((out) => ({
          address: out.address().toBech32(),
          amount: [
            { unit: 'lovelace', quantity: out.amount().coin().toString() },
            ...[...(out.amount().multiasset()?.entries() ?? [])].map(([u, q]) => ({
              unit: String(u),
              quantity: q.toString(),
            })),
          ],
          inline_datum: out.datum()?.asInlineData()?.toCbor() ?? null,
        })),
      });
      return id;
    };
    const unspentFor = (address) =>
      [...chain.txs.values()].flatMap((txRec) =>
        txRec.outputs
          .filter((out) => out.address === address && out.consumed_by_tx === null)
          .map((out) => ({
            txHash: txRec.hash,
            outputIndex: out.output_index,
            address,
            value: Object.fromEntries(out.amount.map((a) => [a.unit, BigInt(a.quantity)])),
          })),
      );

    fundAddress(ownerAddress, 200n * ADA);
    const collateralRef = fundAddress(ownerAddress, 5n * ADA);

    const chainServer = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const targetUrl = `http://127.0.0.1${req.url ?? '/'}`;
      const upstream =
        req.url === '/tx/submit' && req.method === 'POST'
          ? Response.json(submitTx(rawBody))
          : await chain.fetch(targetUrl, {
              method: req.method,
              headers: req.headers,
              ...(chunks.length > 0 ? { body: rawBody } : {}),
            });
      res.writeHead(upstream.status, { 'content-type': 'application/json' });
      res.end(Buffer.from(await upstream.arrayBuffer()));
    });
    await new Promise((resolveListen) => chainServer.listen(0, '127.0.0.1', resolveListen));
    t.after(() => new Promise((resolveClose) => chainServer.close(() => resolveClose())));
    const chainPort = chainServer.address().port;

    const freePort = () =>
      new Promise((resolvePort, rejectPort) => {
        const srv = createServer();
        srv.once('error', rejectPort);
        srv.listen(0, '127.0.0.1', () => {
          const { port } = srv.address();
          srv.close(() => resolvePort(port));
        });
      });

    const operatorCode = 'cd'.repeat(32);
    const pairingPath = join(dir, 'owner-pairing.json');
    writeFileSync(pairingPath, JSON.stringify({ operatorCode }), { mode: 0o600 });

    const [webPort, ownerPort, gatewayPort] = [await freePort(), await freePort(), await freePort()];
    const firstAccountEnv = {
      ...process.env,
      WP_NETWORK: 'devnet',
      WP_GENESIS_HASH: genesisHash,
      WP_OWNER_KEY_HASH: ownerKey.keyHash,
      WP_OWNER_DESCRIPTOR: '',
      WP_FUNDED_INPUT: '',
      WP_MANIFEST: '',
      WP_PAIRING_FILE: pairingPath,
      WP_PROVIDER_URL: `http://127.0.0.1:${chainPort}`,
      WP_WEB_PORT: String(webPort),
      WP_OWNER_PORT: String(ownerPort),
      WP_GATEWAY_PORT: String(gatewayPort),
      // Deliberate signer/gateway paths: isolated owner/console processes must ignore and never require them.
      WP_DELEGATE_KEY_FILE: join(dir, 'nonexistent-delegate.skey'),
      WP_AGENT_TOKEN_FILE: join(dir, 'nonexistent-agent.tok'),
      WP_OWNER_KEY_FILE: join(dir, 'nonexistent-owner.skey'),
    };

    const browser = await chromium.launch();
    t.after(() => browser.close());

    // Step A: launch via `launchOwner: true` (--with-owner equivalent) with zero existing accounts and create first account via CIP-30 UI.
    const stack1 = await preflight.startFrontend({ env: firstAccountEnv, repoRoot: ROOT, launchOwner: true });
    let downloadedDescriptor = null;
    try {
      const ownerHealth = await (await fetch(`http://127.0.0.1:${ownerPort}/health`)).json();
      assert.equal(ownerHealth.service, 'warppact-owner');
      assert.equal(ownerHealth.network, 'devnet');
      assert.equal(ownerHealth.ready, true);
      assert.equal(stack1.bootstrapMode, 'first-account');
      assert.equal(stack1.descriptorCount, 0);

      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
      try {
        const refOf = (u) => `${u.txHash}#${u.outputIndex}`;
        const toCbor = (u) => ownerKeyfile.utxoCbor(u, ownerAddress);
        await context.exposeFunction('wpTestWallet', async (method, arg) => {
          const mine = unspentFor(ownerAddress);
          if (method === 'utxos') return mine.map(toCbor);
          if (method === 'collateral') return mine.filter((u) => refOf(u) === collateralRef).map(toCbor);
          if (method === 'sign') return ownerKey.witnessSet(Buffer.from(meshCst.deserializeTx(arg).body().toCbor(), 'hex').toString('hex'));
          return submitTx(arg);
        });
        await context.addInitScript({
          content: `window.cardano={testwallet:{name:'Test Wallet',apiVersion:'1',enable:async()=>({getNetworkId:async()=>0,getChangeAddress:async()=>'60${ownerKey.keyHash}',getUtxos:()=>wpTestWallet('utxos'),getCollateral:()=>wpTestWallet('collateral'),signTx:tx=>wpTestWallet('sign',tx),submitTx:tx=>wpTestWallet('submit',tx)})}};`,
        });

        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.goto(`${stack1.origin}/`);
        await page.waitForSelector('#wp-pair-form[data-target="owner"]');
        assert.equal(await page.locator('#wp-network').innerText(), 'Local devnet');

        await page.fill('#wp-pair-code', operatorCode);
        await page.keyboard.press('Enter');
        await page.waitForSelector('.notice:has-text("No accounts yet")');

        const bundleText = await (await fetch(`${stack1.origin}/assets/app.js`)).text();
        assert.ok(!bundleText.includes(operatorCode), 'Operator pairing code must never enter browser bundle');
        assert.doesNotMatch(bundleText, /WP_DELEGATE_KEY_FILE|BLOCKFROST|createOwnerFixture/);

        await page.click('#wp-connect');
        await page.click('[data-wallet="testwallet"]');
        await page.waitForSelector('#wp-wallet-state.ok');

        await page.click('#wp-nav a[href="/accounts/new"]');
        await page.fill('#wp-principal-input', '25');
        await page.click('button:text("Review transaction")');
        await page.waitForSelector('#wp-review-title, .notice.error');
        assert.equal(await page.locator('#wp-review-title').count(), 1, await page.locator('main').innerText());
        const accountId = await page.locator('#wp-review-account').innerText();
        assert.match(accountId, /^devnet:[0-9a-f]{56}\.5750$/);
        assert.ok((await page.locator('.outputs li').count()) >= 1);

        await page.click('#wp-sign');
        await page.waitForSelector('#wp-done');
        const [download] = await Promise.all([page.waitForEvent('download'), page.click('#wp-save-descriptor')]);
        downloadedDescriptor = JSON.parse(readFileSync(await download.path(), 'utf8'));
        assert.equal(downloadedDescriptor.accountId, accountId);
        assert.equal(downloadedDescriptor.creationTxId, await page.locator('#wp-submitted-tx').innerText());

        await page.click('#wp-done');
        settle();
        await page.click(`a[href="/accounts/${encodeURIComponent(accountId)}"]`);
        await page.waitForSelector('#wp-principal');
        assert.match(await page.locator('#wp-principal').innerText(), /25\.000000 ADA/);
        assert.deepEqual(pageErrors, []);
      } finally {
        await context.close();
      }
    } finally {
      await stack1.close();
    }

    await assert.rejects(fetch(stack1.origin));
    await assert.rejects(fetch(`http://127.0.0.1:${ownerPort}/health`));

    // Step B: reproduce the documented two-terminal independent recovery flow (`just recover-owner` -> `just frontend`).
    const descPath = join(dir, 'downloaded-descriptor.json');
    writeFileSync(descPath, JSON.stringify(downloadedDescriptor, null, 2));
    const [webPort2, ownerPort2, gatewayPort2] = [await freePort(), await freePort(), await freePort()];

    const { spawn } = await import('node:child_process');
    const recoveryChild = spawn(process.execPath, ['release/frontend.mjs', '--recover-owner'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: tmpdir(),
        TMP: tmpdir(),
        TEMP: tmpdir(),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
        WP_NETWORK: 'devnet',
        WP_GENESIS_HASH: genesisHash,
        WP_OWNER_DESCRIPTOR: descPath,
        WP_PAIRING_FILE: pairingPath,
        WP_PROVIDER_URL: `http://127.0.0.1:${chainPort}`,
        WP_OWNER_PORT: String(ownerPort2),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const childLogs = [];
    recoveryChild.stdout.on('data', (d) => childLogs.push(d.toString('utf8')));
    recoveryChild.stderr.on('data', (d) => childLogs.push(d.toString('utf8')));
    t.after(() => {
      if (recoveryChild.exitCode === null) recoveryChild.kill('SIGKILL');
    });

    const waitDeadline = Date.now() + 15000;
    while (Date.now() < waitDeadline) {
      assert.equal(recoveryChild.exitCode, null, `Recovery child exited early: ${childLogs.join('')}`);
      try {
        const res = await fetch(`http://127.0.0.1:${ownerPort2}/health`);
        if (res.ok) break;
      } catch {
        // Wait for loopback listener.
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    const stack2 = await preflight.startFrontend({
      repoRoot: ROOT,
      env: {
        WP_NETWORK: 'devnet',
        WP_GENESIS_HASH: genesisHash,
        WP_OWNER_DESCRIPTOR: descPath,
        WP_PROVIDER_URL: `http://127.0.0.1:${chainPort}`,
        WP_WEB_PORT: String(webPort2),
        WP_OWNER_PORT: String(ownerPort2),
        WP_GATEWAY_PORT: String(gatewayPort2),
      },
    });
    try {
      assert.equal(stack2.bootstrapMode, 'existing-account');
      assert.equal(stack2.descriptorCount, 1);

      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const refOf = (u) => `${u.txHash}#${u.outputIndex}`;
        const toCbor = (u) => ownerKeyfile.utxoCbor(u, ownerAddress);
        await context.exposeFunction('wpRecoverWallet', async (method, arg) => {
          const mine = unspentFor(ownerAddress);
          if (method === 'utxos') return mine.map(toCbor);
          if (method === 'collateral') return mine.filter((u) => refOf(u) === collateralRef).map(toCbor);
          if (method === 'sign') return ownerKey.witnessSet(Buffer.from(meshCst.deserializeTx(arg).body().toCbor(), 'hex').toString('hex'));
          return submitTx(arg);
        });
        await context.addInitScript({
          content: `window.cardano={testwallet:{name:'Test Wallet',apiVersion:'1',enable:async()=>({getNetworkId:async()=>0,getChangeAddress:async()=>'60${ownerKey.keyHash}',getUtxos:()=>wpRecoverWallet('utxos'),getCollateral:()=>wpRecoverWallet('collateral'),signTx:tx=>wpRecoverWallet('sign',tx),submitTx:tx=>wpRecoverWallet('submit',tx)})}};`,
        });

        const page = await context.newPage();
        await page.goto(`${stack2.origin}/`);
        await page.waitForSelector('#wp-pair-form[data-target="owner"]');
        await page.fill('#wp-pair-code', operatorCode);
        await page.keyboard.press('Enter');
        await page.waitForSelector(`a[href="/accounts/${encodeURIComponent(downloadedDescriptor.accountId)}"]`);

        await page.click('#wp-connect');
        await page.click('[data-wallet="testwallet"]');
        await page.waitForSelector('#wp-wallet-state.ok');

        await page.click(`a[href="/accounts/${encodeURIComponent(downloadedDescriptor.accountId)}"]`);
        await page.waitForSelector('#wp-action-close');
        await page.click('#wp-action-close');
        assert.match(await page.locator('#wp-close-payout').innerText(), /30\.000000 ADA/);
        await page.check('#wp-close-confirm');
        await page.click('#wp-action-dialog button[type="submit"]');
        await page.waitForSelector('#wp-action-dialog #wp-review-title, #wp-action-dialog .notice.error, #wp-action-dialog .notice.warn');
        assert.equal(
          await page.locator('#wp-action-dialog #wp-review-title').count(),
          1,
          await page.locator('#wp-action-dialog').innerText(),
        );
        await page.click('#wp-sign');
        await page.waitForSelector('#wp-done');
        const closeTxId = await page.locator('#wp-submitted-tx').innerText();
        await page.click('#wp-done');
        settle();

        const recovered = chain.txs
          .get(closeTxId)
          .outputs.filter((out) => out.address === ownerAddress)
          .reduce((sum, out) => sum + BigInt(out.amount[0].quantity), 0n);
        assert.ok(recovered >= 30n * ADA, `Expected >= 30 ADA recovered, got ${recovered}`);

        await page.click('#wp-refresh');
        await page.waitForSelector('.notice:has-text("No account output on chain")');
      } finally {
        await context.close();
      }
    } finally {
      await stack2.close();
      if (recoveryChild.exitCode === null) recoveryChild.kill('SIGTERM');
    }
  });
}
