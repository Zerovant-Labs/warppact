import { createServer, createConnection } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, unlinkSync, chmodSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { MeshWallet } from '@meshsdk/wallet';
import { TxBuilder, output, validity, keySigner, signedKeyHashes } from '@meshsdk/transaction';
import { deserializeTx } from '@meshsdk/core-cst';
import {
  createPreprodProviderRuntime, PREPROD_GENESIS_HASH, PREPROD_GENESIS_DIGEST,
  PREPROD_GENESIS_PARAMS, PREPROD_ERA_PROFILE,
} from '../../../../../off-chain/engine/src/v2/provider/index.ts';
import {
  createLiveSettlementEngine, createLiveVaultScriptRegistry, createEd25519DigestSigner,
  enterpriseKeyAddress, scriptRewardAddress, ADA_ASSET, toSettlementMeshUtxo, toMeshProtocolParams,
} from '../../../../../off-chain/engine/src/v2/settlement/index.ts';
import { buildDeployScriptTx, buildRegisterGuardTx, loadCoreGuard } from '../../../../../on-chain/lib/v2/core/tx-builder.ts';
import { createKoiosLiveFetch } from './koios-live-fetch.mjs';

process.umask(0o077);
const [mode, step, expectedHash] = process.argv.slice(2);
const allowedSteps = ['provision-signers', 'publish-guard', 'register-guard', 'publish-core', 'create', 'fund', 'configure', 'pay', 'reject-six', 'revoke', 'reject-revoked', 'withdraw', 'close'];
const privateRoot = join(homedir(), '.config/warppact/v2-l3');
const privateDir = join(privateRoot, 'live');
const socketPath = join(privateDir, 'active.sock');
const packet = resolve('planning/v2/evidence/l3-host');
const runDir = join(packet, 'runs/live-preprod');
const statePath = join(runDir, 'state.json');
const sensitive = [];
const stringify = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n';
const scrub = text => sensitive.reduce((s, secret) => secret ? s.split(secret).join('[REDACTED]') : s, String(text));
const save = (path, value, exclusive = false) => {
  const text = stringify(value);
  if (sensitive.some(s => s && text.includes(s))) throw new Error('Sensitive value in output; write refused');
  writeFileSync(path, text, { mode: 0o600, ...(exclusive ? { flag: 'wx' } : {}) });
};
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const privateRead = path => {
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('Private file must have mode 0600');
  try { return read(path); } catch { throw new Error('Invalid private JSON file'); }
};
const hash = text => createHash('sha256').update(text).digest('hex');
const txIdOf = tx => deserializeTx(tx).getId().toString().toLowerCase();
const pause = ms => new Promise(ok => setTimeout(ok, ms));

async function submitClient() {
  if (!allowedSteps.includes(step) || !/^[a-f0-9]{64}$/.test(expectedHash ?? '')) throw new Error('submit requires the previewed step and transaction hash');
  await new Promise((ok, fail) => {
    const socket = createConnection(socketPath);
    let result = '';
    socket.setTimeout(60000, () => socket.destroy(new Error('Submission response timeout; reconcile the recorded hash')));
    socket.once('error', fail);
    socket.once('connect', () => socket.write(JSON.stringify({ command: 'submit', step, expectedHash }) + '\n'));
    socket.on('data', chunk => { result += chunk; });
    socket.once('end', () => {
      try {
        const response = JSON.parse(result);
        process.stdout.write(stringify(response));
        response.ok ? ok() : fail(new Error(response.error ?? 'Submit was refused'));
      } catch (error) { fail(error); }
    });
  });
}

async function main() {
  if (mode === 'submit') return submitClient();
  if (mode !== 'preview' || !allowedSteps.includes(step)) throw new Error('Use preview STEP or submit STEP EXPECTED_TX_HASH');
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  chmodSync(privateDir, 0o700);
  mkdirSync(runDir, { recursive: true });
  if (existsSync(socketPath)) throw new Error('A live preview already owns the operator socket; finish or cancel it before another preview');
  const keyPath = join(privateRoot, 'provider_api_key.txt');
  if ((statSync(keyPath).mode & 0o777) !== 0o600) throw new Error('Provider key file must have mode 0600');
  const providerKey = readFileSync(keyPath, 'utf8').trim();
  if (!providerKey) throw new Error('Provider key is empty');
  sensitive.push(providerKey);
  const runtime = createPreprodProviderRuntime({
    blockfrost: { baseUrl: 'https://cardano-preprod.blockfrost.io/api/v0', projectId: providerKey },
    koios: { baseUrl: 'https://preprod.koios.rest/api/v1', fetch: createKoiosLiveFetch() },
    minConfirmations: '3',
  });
  const ready = await runtime.readiness.checkReadiness();
  if (!ready.ready || !ready.writeAllowed) {
    save(join(runDir, `readiness-${Date.now()}.json`), { recordedAt: new Date().toISOString(), step, ...ready });
    throw new Error(`Both independent sources must allow writes (${ready.reasonCode ?? 'unknown'})`);
  }
  const originalAccounts = read(join(packet, 'public-accounts.json')).accounts;
  let state = existsSync(statePath) ? read(statePath) : {
    version: 1, network: 'preprod', org: randomUUID(), principal: randomUUID(),
    grantId: randomBytes(32).toString('hex'), merchantId: randomBytes(32).toString('hex'),
    merchant: originalAccounts.find(a => a.role === 'merchant'), completed: {}, pending: null,
    refs: {}, descriptor: null, gatewayPaymentConfirmed: false,
  };
  if (state.pending) throw new Error(`Reconcile pending transaction ${state.pending.txHash}; no new transaction will be built`);
  for (const name of readdirSync(privateDir).filter(n => n.endsWith('-signed.json'))) {
    const previous = privateRead(join(privateDir, name));
    if (!Object.values(state.completed).some(s => s.txHash === previous.txHash && s.status === 'CONFIRMED')) throw new Error(`An unreconciled signed transaction exists: ${previous.txHash}`);
  }
  if (state.completed[step]) throw new Error('This chain step already completed; no duplicate transaction will be built');
  const actors = {};
  for (const role of ['owner', 'sponsor', 'delegate']) {
    const path = join(privateDir, `${role}.skey`);
    if (!existsSync(path)) {
      if (state.actors) throw new Error('An existing actor key is missing; do not replace it');
      const seed = randomBytes(32);
      writeFileSync(path, stringify({ type: 'PaymentSigningKeyShelley_ed25519', description: `Isolated V2 L3 ${role}`, cborHex: `5820${seed.toString('hex')}` }), { mode: 0o600, flag: 'wx' });
      seed.fill(0);
    }
    const record = privateRead(path);
    sensitive.push(record.cborHex, record.cborHex.slice(4));
    const signer = createEd25519DigestSigner(record.cborHex);
    const address = enterpriseKeyAddress(signer.keyHash, 0);
    actors[role] = { role, address: address.bech32, addressHex: address.hex, hash: signer.keyHash };
    if (state.actors && state.actors[role].hash !== signer.keyHash) throw new Error('Actor signing identity changed');
  }
  state.actors = actors;
  save(statePath, state);
  const signerFor = role => createEd25519DigestSigner(privateRead(join(privateDir, `${role}.skey`)).cborHex);
  const requireDone = names => { for (const name of names) if (!state.completed[name]) throw new Error(`Required confirmed predecessor: ${name}`); };
  const verifiedAt = async address => {
    const result = await runtime.dual.getVerifiedUtxos(address, undefined, { strictWrite: true });
    if (!result.agreed || result.confidence !== 'confirmed') throw new Error('UTxO views are not independently confirmed');
    return result.utxos;
  };
  const resolveRef = async ref => {
    const rows = await runtime.dual.resolveVerifiedUtxos([ref]);
    if (rows.length !== 1) throw new Error(`Required unspent output missing: ${ref}`);
    return rows[0];
  };
  const excluded = () => new Set(Object.values(state.refs).filter(Boolean));
  const feeFunds = async role => (await verifiedAt(actors[role].address)).filter(u => !excluded().has(u.ref) && !Object.keys(u.assets).length && u.inlineDatumHex === null && u.referenceScriptHash === null);
  const protocol = await runtime.primary.getProtocolParameters();
  const mesh = toMeshProtocolParams(protocol);
  const config = { network: 'preprod', params: mesh.params, costModels: mesh.costModels };
  const guardScript = loadCoreGuard();
  if (guardScript.scriptHash !== '4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003') throw new Error('Guard blueprint differs from the accepted handoff');
  let built;
  let settlement;
  let engine;
  let signRole = 'sponsor';
  let originalSigner = false;
  let descriptor;
  let beforeRead = null;
  let allocations = [];

  if (step === 'provision-signers') {
    const source = originalAccounts.find(a => a.role === 'owner');
    const input = await resolveRef('e4a92d7b7b81d8b7c18db8d06aea62390f9d9c0837338b97add164c1823cf0cc#10');
    if (input.address !== source.address || input.lovelace !== '9447819231') throw new Error('Original isolated funding output changed');
    allocations = [
      ['owner', 'seed', '25000000'], ['owner', 'owner-principal', '100000000'], ['owner', 'owner-fees', '50000000'], ['owner', 'owner-collateral', '5000000'],
      ['sponsor', 'script-publication', '150000000'], ['sponsor', 'sponsor-fees', '30000000'], ['sponsor', 'sponsor-collateral', '5000000'],
      ['delegate', 'delegate-fees', '25000000'], ['delegate', 'delegate-collateral', '5000000'],
    ].map(([role, label, lovelace]) => ({ role, label, lovelace, address: actors[role].address }));
    const tip = await runtime.primary.getTip();
    built = await new TxBuilder(config).build([
      ...allocations.map(a => output({ address: a.address, value: { lovelace: BigInt(a.lovelace) }, label: a.label })),
      validity({ invalidHereafter: Number(tip.point.slot) + 600 }),
    ], { payer: { changeAddress: source.address, utxos: [toSettlementMeshUtxo(input)] } });
    originalSigner = true;
    signRole = 'funding-owner';
  } else if (step === 'publish-guard' || step === 'register-guard' || step === 'publish-core') {
    requireDone(['provision-signers']);
    if (step !== 'publish-guard') requireDone(['publish-guard']);
    if (step === 'publish-core') requireDone(['register-guard']);
    const payer = { changeAddress: actors.sponsor.address, utxos: (await feeFunds('sponsor')).map(toSettlementMeshUtxo) };
    if (step === 'register-guard') {
      const rewardAddress = scriptRewardAddress(guardScript.scriptHash, 0);
      const response = await fetch(`https://cardano-preprod.blockfrost.io/api/v0/accounts/${rewardAddress}/registrations?order=desc&count=1`, { headers: { project_id: providerKey }, signal: AbortSignal.timeout(20000) });
      if (response.status !== 404 && !response.ok) throw new Error(`Guard registration lookup returned HTTP ${response.status}`);
      const history = response.ok ? await response.json() : [];
      save(join(runDir, 'guard-registration-before.json'), { observedAt: new Date().toISOString(), rewardAddress, status: response.status, history });
      if (history[0]?.action === 'registered') {
        const observation = await runtime.dual.observeConfirmedTx(history[0].tx_hash);
        if (observation.status !== 'confirmed' || !observation.agreed || BigInt(observation.depth) < 3n) throw new Error('Existing guard registration is not independently confirmed');
        state.completed[step] = { txHash: history[0].tx_hash, status: 'CONFIRMED_EXISTING', depth: observation.depth, submittedByThisOperator: false };
        save(statePath, state);
        save(join(runDir, 'guard-registration-existing-confirmation.json'), observation);
        process.stdout.write(stringify({ step, ...state.completed[step] })); return;
      }
      built = await buildRegisterGuardTx({ guard: guardScript, payer, config });
    } else {
      if (step === 'publish-core') {
        const scripts = createLiveVaultScriptRegistry({ method: 'mesh-cst', verifyParity: false });
        descriptor = scripts.deriveDescriptor({ genesis32: PREPROD_GENESIS_HASH, seedRef: state.refs.seed, initialOwners: { threshold: '1', keys: [actors.owner.hash] }, network: 'preprod' });
        state.descriptor = descriptor;
        save(statePath, state);
      }
      built = await buildDeployScriptTx({ compiledCode: descriptor?.code ?? guardScript.compiledCode, holderAddress: actors.sponsor.address, payer, config });
    }
  } else {
    requireDone(['publish-core', 'register-guard']);
    if (step !== 'create') requireDone(['create']);
    if (['configure', 'pay', 'reject-six', 'revoke', 'reject-revoked', 'withdraw', 'close'].includes(step)) requireDone(['fund']);
    if (['pay', 'reject-six', 'revoke', 'reject-revoked'].includes(step)) requireDone(['configure']);
    if (step === 'reject-revoked') requireDone(['revoke']);
    if (step === 'close' && !state.gatewayPaymentConfirmed) throw new Error('Keep the vault open until the new gateway payment is confirmed');
    const scripts = createLiveVaultScriptRegistry({ method: 'mesh-cst', verifyParity: false });
    descriptor = scripts.deriveDescriptor({ genesis32: PREPROD_GENESIS_HASH, seedRef: state.refs.seed, initialOwners: { threshold: '1', keys: [actors.owner.hash] }, network: 'preprod' });
    const coreReferenceUtxo = await resolveRef(state.refs.core);
    scripts.setReferenceScriptUtxo(descriptor.account, coreReferenceUtxo);
    scripts.setGuardReferenceScriptUtxo(await resolveRef(state.refs.guard));
    const scope = { network: PREPROD_GENESIS_DIGEST, org: state.org, account: descriptor.account, principal: state.principal };
    const bundle = createLiveSettlementEngine({ network: 'preprod', genesisHash: PREPROD_GENESIS_HASH, genesisDigest: PREPROD_GENESIS_DIGEST, genesis: PREPROD_GENESIS_PARAMS, era: PREPROD_ERA_PROFILE, provider: runtime.primary, dual: runtime.dual, scripts, referenceScriptUtxo: coreReferenceUtxo, minConfirmations: 3n, maxOwnerFee: 2000000n, maxOwnerCollateral: 5000000n });
    engine = bundle.engine;
    const rule = { asset: ADA_ASSET, single: '5000000', total: '25000000', count: null, windows: [], hours: [], approvalAbove: null, maxNetworkFee: '2000000', maxAttachment: '2000000', maxCollateral: '5000000' };
    const settings = { vaultRules: [rule], merchants: [{ id: state.merchantId, addressData: enterpriseKeyAddress(state.merchant.paymentKeyHash, 0).hex, rules: [rule] }], deniedAddresses: [], fee: { bps: '0', destination: actors.owner.addressHex, thresholdByAsset: [] }, approvalOwners: { threshold: '1', keys: [actors.owner.hash] } };
    const grant = { id: state.grantId, key: actors.delegate.hash, sessionKey: null, start: '0', end: String(Date.parse('2026-12-13T17:00:00Z')), active: true, rules: [rule] };
    if (step !== 'create') beforeRead = (await engine.readVault(scope)).read;
    if (['pay', 'reject-six', 'reject-revoked'].includes(step)) {
      signRole = 'delegate';
      const intent = { key: randomUUID(), rail: 'direct', merchant: state.merchantId, asset: ADA_ASSET, q: step === 'reject-six' ? '6000000' : '2000000', resource: null, quoteId: null };
      const funds = { feeUtxos: await feeFunds('delegate'), collateralUtxo: await resolveRef(state.refs['delegate-collateral']), changeAddress: actors.delegate.address };
      if (step !== 'pay') {
        try { await engine.buildPay(beforeRead, intent, { grantId: state.grantId, delegateFunds: funds }); }
        catch (error) {
          if (!['POLICY', 'SCOPE'].includes(error.code)) throw error;
          const evidence = { observedAt: new Date().toISOString(), step, enforcement: 'OFF_CHAIN_REFUSAL', code: error.code, reason: error.reason, message: scrub(error.message), submitted: false };
          save(join(runDir, `${step}.json`), evidence);
          state.completed[step] = evidence; save(statePath, state);
          process.stdout.write(stringify(evidence)); return;
        }
        throw new Error('A prohibited payment was unexpectedly accepted for construction; nothing submitted');
      }
      settlement = await engine.buildPay(beforeRead, intent, { grantId: state.grantId, delegateFunds: funds });
    } else {
      signRole = 'owner';
      let action;
      if (step === 'create') action = { name: 'Create' };
      if (step === 'fund') action = { name: 'Fund', asset: ADA_ASSET, q: '100000000' };
      if (step === 'configure') action = { name: 'Configure', settings, grants: [grant], paused: false };
      if (step === 'revoke') action = { name: 'Configure', settings: beforeRead.state.settings, grants: beforeRead.state.grants.map(g => ({ ...g, active: false })), paused: false };
      if (step === 'withdraw') action = { name: 'Withdraw', asset: ADA_ASSET, q: beforeRead.state.balances.find(b => !b.asset.policy && !b.asset.name).principal };
      if (step === 'close') action = { name: 'Close' };
      const initialState = { version: '0', nonce: '0', owners: { threshold: '1', keys: [actors.owner.hash] }, recovery: null, paused: false, reserve: '20000000', balances: [{ asset: ADA_ASSET, principal: '0', accrued: '0' }], settings, grants: [], counters: [], pending: null };
      settlement = await engine.buildAction({ scope, read: beforeRead, action, feeUtxos: await feeFunds('owner'), collateralUtxo: await resolveRef(state.refs['owner-collateral']), changeAddress: actors.owner.address, signerKeyHashes: [actors.owner.hash], role: 'owner', referenceScriptUtxo: coreReferenceUtxo, ...(step === 'create' ? { seedUtxo: await resolveRef(state.refs.seed), initialState } : {}) });
    }
    save(join(runDir, `${step}-state-before.json`), { scope, read: beforeRead, nextState: settlement.nextState });
  }

  const unsigned = settlement?.unsignedTxHex ?? built.tx;
  const txHash = settlement?.draft.bodyHash ?? built.txHash;
  if (txIdOf(unsigned) !== txHash) throw new Error('Unsigned transaction identity mismatch');
  const fee = settlement?.draft.preview.networkFee ?? built.fee.toString();
  if (BigInt(fee) > 2000000n) throw new Error('Network fee exceeds the 2 ADA operator cap');
  const parsed = deserializeTx(unsigned).body().toCore();
  const outputs = (parsed.outputs ?? []).map((o, index) => ({ ref: `${txHash}#${index}`, address: o.address, lovelace: String(o.value.coins), assets: Object.fromEntries([...(o.value.assets ?? [])].map(([a, q]) => [a, q.toString()])), hasDatum: Boolean(o.datum || o.datumHash), hasReferenceScript: Boolean(o.scriptReference) }));
  const inputRefs = parsed.inputs.map(i => `${i.txId}#${i.index}`);
  const collateralRefs = (parsed.collaterals ?? []).map(i => `${i.txId}#${i.index}`);
  const upperMs = settlement ? Number(settlement.upperMs) : Date.now() + 600000;
  const preview = { createdAt: new Date().toISOString(), sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), step, action: settlement?.action ?? step, signerRole: signRole, txHash, inputs: inputRefs, outputs, feeLovelace: fee, collateralRefs, collateralLovelace: settlement?.draft.preview.collateral ?? '0', unsignedBytes: unsigned.length / 2, estimatedSignedBytes: unsigned.length / 2 + 112, maxTxBytes: protocol.maxTxSize, approvalExpiresAt: new Date(upperMs).toISOString(), allocations, onChainSubmission: false };
  if (preview.estimatedSignedBytes > protocol.maxTxSize) throw new Error('Estimated signed transaction exceeds the ledger size limit');
  if (inputRefs.some(ref => collateralRefs.includes(ref))) throw new Error('Collateral input overlaps a normal input');
  if (step !== 'create' && state.refs.seed && inputRefs.includes(state.refs.seed)) throw new Error('Seed output selected as a fee input');
  const previewPath = join(runDir, `${step}-${txHash}-preview.json`);
  save(previewPath, preview, true);
  save(join(privateDir, `${step}-${txHash}-unsigned.json`), { tx: unsigned, txHash, previewDigest: hash(readFileSync(previewPath)) }, true);
  const journalPath = join(runDir, `${step}-${txHash}-journal.json`);
  let used = false;
  let server;
  let expiry;
  const cleanup = () => { clearTimeout(expiry); server?.close(); if (existsSync(socketPath)) unlinkSync(socketPath); };
  const serverDone = new Promise((finish, reject) => {
    server = createServer(socket => {
      socket.setTimeout(5000, () => socket.destroy());
      let requestText = '';
      socket.on('data', async chunk => {
        requestText += chunk;
        if (requestText.length > 4096) return socket.destroy();
        if (!requestText.includes('\n')) return;
        socket.setTimeout(0);
        try {
          const request = JSON.parse(requestText);
          if (used || request.command !== 'submit' || request.step !== step || request.expectedHash !== txHash) throw new Error('Submit request does not match the one-use preview');
          if (Date.now() >= upperMs - 3000) throw new Error('Preview expired; no transaction was signed');
          if (hash(readFileSync(previewPath)) !== hash(stringify(preview))) throw new Error('Public preview changed after construction');
          used = true;
          clearTimeout(expiry);
          await runtime.dual.assertWriteSafe();
          const resolvedInputs = await runtime.dual.resolveVerifiedUtxos([...inputRefs, ...collateralRefs]);
          if (resolvedInputs.length !== inputRefs.length + collateralRefs.length) throw new Error('An approved input or collateral output is no longer unspent');
          let signed;
          let engineWitness;
          if (settlement) {
            engineWitness = await engine.signDraft(settlement.draft, { role: signRole, signer: signerFor(signRole) });
            signed = await engine.assembleSignedTransaction(settlement.draft, engineWitness);
          } else if (originalSigner) {
            const record = privateRead(join(privateRoot, 'owner.wallet.json'));
            const wallet = new MeshWallet({ networkId: 0, key: { type: 'mnemonic', words: record.words } });
            await wallet.init();
            if (await wallet.getChangeAddress('enterprise') !== originalAccounts.find(a => a.role === 'owner').address) throw new Error('Funding wallet identity mismatch');
            signed = await wallet.signTx(unsigned);
          } else {
            await built.sign({ signers: [keySigner(privateRead(join(privateDir, `${signRole}.skey`)).cborHex.slice(4))] });
            signed = built.signedTx;
          }
          if (!signed || txIdOf(signed) !== txHash || signed.length / 2 > protocol.maxTxSize) throw new Error('Signed transaction identity or size check failed');
          if (!(await signedKeyHashes(signed)).length) throw new Error('Signed transaction has no valid key witness');
          writeFileSync(join(privateDir, `${step}-${txHash}-signed.json`), stringify({ txHash, signed }), { mode: 0o600, flag: 'wx' });
          state.pending = { step, txHash, status: 'SUBMISSION_ATTEMPTED' }; save(statePath, state);
          save(journalPath, { ...state.pending, attemptedAt: new Date().toISOString() }, true);
          const result = settlement
            ? { outcome: 'ACKNOWLEDGED', txId: await engine.submit(settlement.draft, engineWitness) }
            : await runtime.dual.submitVerifiedTx(signed, txHash);
          if (result.txId && result.txId !== txHash) throw new Error('Submitted transaction identity mismatch');
          if (result.outcome !== 'ACKNOWLEDGED') throw new Error(`Submission ${result.outcome}; reconcile this exact hash before any new build`);
          state.pending.status = 'SUBMITTED'; save(statePath, state);
          save(journalPath, { ...state.pending, acknowledgedAt: new Date().toISOString() });
          socket.end(JSON.stringify({ ok: true, step, txHash, status: 'SUBMITTED', signedBytes: signed.length / 2 }));
          cleanup();
          for (let n = 0; n < 120; n++) {
            let observation;
            try { observation = await runtime.dual.observeConfirmedTx(txHash); }
            catch (error) {
              save(join(runDir, `${step}-${txHash}-observation-error.json`), { observedAt: new Date().toISOString(), readOnly: true, txHash, code: error.code ?? null, reasonCode: error.reasonCode ?? null, error: scrub(error.message) });
              await pause(5000); continue;
            }
            save(join(runDir, `${step}-${txHash}-confirmation.json`), { observedAt: new Date().toISOString(), ...observation });
            if (observation.status === 'failed' || observation.status === 'reconciliation-required') throw new Error(`Transaction ${observation.status}; do not create another transaction`);
            if (observation.status === 'confirmed' && observation.agreed && BigInt(observation.depth) >= 3n) {
              if (step === 'provision-signers') {
                for (const o of built.outputs) if (['seed', 'owner-collateral', 'sponsor-collateral', 'delegate-collateral'].includes(o.label)) state.refs[o.label] = `${txHash}#${o.outputIndex}`;
              }
              if (step === 'publish-guard') state.refs.guard = `${txHash}#${built.outputs.find(o => o.label === 'script').outputIndex}`;
              if (step === 'publish-core') state.refs.core = `${txHash}#${built.outputs.find(o => o.label === 'script').outputIndex}`;
              if (descriptor) state.descriptor = descriptor;
              state.completed[step] = { txHash, status: 'CONFIRMED', depth: observation.depth, confirmedAt: new Date().toISOString() };
              state.pending = null; save(statePath, state);
              save(journalPath, { step, ...state.completed[step] });
              if (step === 'create') save(join(runDir, 'public-vault-handoff.json'), { account: descriptor.account, seedRef: state.refs.seed, genesis32: PREPROD_GENESIS_HASH, initialOwnersHash32: descriptor.initialOwnersHash32, referenceScriptRef: state.refs.core, guardReferenceScriptRef: state.refs.guard, creationTx: txHash, ownerAddress: actors.owner.address, ownerHash: actors.owner.hash, delegateAddress: actors.delegate.address, delegateHash: actors.delegate.hash, merchantAddress: state.merchant.address, merchantHash: state.merchant.paymentKeyHash, org: state.org, principal: state.principal, grantId: state.grantId, merchantId: state.merchantId });
              process.stdout.write(stringify({ step, txHash, status: 'CONFIRMED', depth: observation.depth }));
              finish(); return;
            }
            await pause(5000);
          }
          throw new Error('Confirmation timeout; reconcile the recorded transaction hash before proceeding');
        } catch (error) {
          const detail = scrub(error.message);
          if (state.pending) { state.pending.status = 'RECONCILIATION_REQUIRED'; save(statePath, state); }
          if (!socket.writableEnded) socket.end(JSON.stringify({ ok: false, step, txHash, error: detail }));
          cleanup(); reject(error);
        }
      });
    });
    server.once('error', reject);
    server.listen(socketPath, () => { chmodSync(socketPath, 0o600); process.stdout.write(stringify({ ...preview, approvalRequired: true, submitCommand: `node planning/v2/evidence/l3-host/operator/v2-live-drill.mjs submit ${step} ${txHash}` })); });
    expiry = setTimeout(() => { cleanup(); process.stdout.write(stringify({ step, txHash, status: 'PREVIEW_EXPIRED', submitted: false })); finish(); }, Math.max(1, upperMs - Date.now()));
  });
  process.once('SIGTERM', () => { cleanup(); process.exit(0); });
  process.once('SIGINT', () => { cleanup(); process.exit(0); });
  await serverDone;
}

main().catch(error => {
  process.stderr.write(stringify({ ok: false, code: error.code ?? null, reason: error.reason ?? null, error: scrub(error.message) }));
  process.exitCode = 1;
});
