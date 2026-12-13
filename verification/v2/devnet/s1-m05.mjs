import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADA_ASSET,
  buildVaultReferenceScriptUtxo,
  createAssetRegistry,
  createEd25519DigestSigner,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
} from '../../../off-chain/engine/src/v2/settlement/index.ts';
import { createPolicyForVault } from '../../../on-chain/lib/v2/policy/index.ts';
import {
  createGatewayRuntimeV2,
  createIsolatedSignerAdapter,
  createSealedKeyCustody,
} from '../../../off-chain/gateway/src/v2/index.ts';
import { createLiveDelegatePool } from '../../../off-chain/gateway/src/v2/delegate-pool.ts';
import {
  buildDeployScriptTx,
  buildRegisterGuardTx,
  loadCoreGuard,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';
import { createYaciContext, generateEphemeralWallet, toCoreUtxo } from './yaci-helper.mjs';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const dir = mkdtempSync(join(tmpdir(), 'wp-yaci-m05-'));
  let runtime = null;
  let custody = null;

  try {
    const owner = generateEphemeralWallet(0);
    const delegate = generateEphemeralWallet(0);
    const holder = generateEphemeralWallet(0);
    const merchant = generateEphemeralWallet(0);

    await yaci.fundAndRecord(holder.address, 120);
    await yaci.fundAndRecord(owner.address, 80);
    await yaci.fundAndRecord(owner.address, 40);
    await yaci.fundAndRecord(owner.address, 10);
    await yaci.fundAndRecord(delegate.address, 25);
    await yaci.fundAndRecord(delegate.address, 15);
    await yaci.fundAndRecord(delegate.address, 10);

    const ownerInitial = await yaci.adapter.getUtxosAtAddress(owner.address);
    ownerInitial.sort((a, b) => Number(BigInt(b.lovelace) - BigInt(a.lovelace)));
    const seedUtxo = ownerInitial[0];

    let holderGas = (await yaci.adapter.getUtxosAtAddress(holder.address)).map(toCoreUtxo);
    const guard = loadCoreGuard();

    const regBuilt = await buildRegisterGuardTx({
      guard,
      payer: { changeAddress: holder.address, utxos: holderGas },
      config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
    });
    const regSigned = await regBuilt.sign({ signers: [meshTx.keySigner(holder.seedHex)] });
    try {
      await yaci.submitAndWait(regSigned.signedTx, regBuilt.txHash);
      yaci.recordConsumedFromTx(regBuilt.inputs);
      holderGas = (await yaci.adapter.getUtxosAtAddress(holder.address)).map(toCoreUtxo);
    } catch (err) {
      if (!String(err?.message ?? err).includes('StakeKeyRegistered')) {
        throw err;
      }
    }

    const guardDeployBuilt = await buildDeployScriptTx({
      compiledCode: guard.compiledCode,
      holderAddress: holder.address,
      payer: { changeAddress: holder.address, utxos: holderGas },
      config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
    });
    const guardDeploySigned = await guardDeployBuilt.sign({ signers: [meshTx.keySigner(holder.seedHex)] });
    const guardDeployRes = await yaci.submitAndWait(guardDeploySigned.signedTx, guardDeployBuilt.txHash);
    yaci.recordConsumedFromTx(guardDeployBuilt.inputs);
    const guardRefUtxo = buildVaultReferenceScriptUtxo({
      txHash: guardDeployRes.txId,
      outputIndex: guardDeployBuilt.outputs[0]?.outputIndex ?? 0,
      address: holder.address,
      lovelace: guardDeployBuilt.outputs[0].value.lovelace.toString(),
      scriptHash: guard.scriptHash,
    });

    const scripts = createLiveVaultScriptRegistry({ method: 'mesh-cst', verifyParity: false });
    scripts.setGuardReferenceScriptUtxo(guardRefUtxo);
    const descriptor = scripts.deriveDescriptor({
      genesis32: yaci.genesisHash,
      seedRef: seedUtxo.ref,
      initialOwners: { threshold: '1', keys: [owner.keyHash] },
      network: 'devnet',
    });

    holderGas = (await yaci.adapter.getUtxosAtAddress(holder.address))
      .map(toCoreUtxo)
      .filter((u) => !(u.txHash === guardRefUtxo.txHash && u.outputIndex === guardRefUtxo.outputIndex));
    const coreDeployBuilt = await buildDeployScriptTx({
      compiledCode: descriptor.code,
      holderAddress: holder.address,
      payer: { changeAddress: holder.address, utxos: holderGas },
      config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
    });
    const coreDeploySigned = await coreDeployBuilt.sign({ signers: [meshTx.keySigner(holder.seedHex)] });
    const coreDeployRes = await yaci.submitAndWait(coreDeploySigned.signedTx, coreDeployBuilt.txHash);
    yaci.recordConsumedFromTx(coreDeployBuilt.inputs);
    const coreRefUtxo = buildVaultReferenceScriptUtxo({
      txHash: coreDeployRes.txId,
      outputIndex: coreDeployBuilt.outputs[0]?.outputIndex ?? 0,
      address: holder.address,
      lovelace: coreDeployBuilt.outputs[0].value.lovelace.toString(),
      scriptHash: descriptor.scriptHash,
    });
    scripts.setReferenceScriptUtxo(descriptor.account, coreRefUtxo);

    const confirmingProvider = {
      ...yaci.adapter,
      async submitTx(signedCborHex, expectedTxId) {
        const res = await yaci.adapter.submitTx(signedCborHex, expectedTxId);
        if (res.outcome === 'ACKNOWLEDGED') {
          const txId = res.txId ?? expectedTxId;
          yaci.txIds.push(txId);
          await yaci.waitForTx(txId);
        }
        return res;
      },
    };

    const scope = {
      network: yaci.genesis32,
      org: randomUUID(),
      account: descriptor.scriptHash,
      principal: randomUUID(),
    };

    const assets = createAssetRegistry(
      [
        {
          ticker: 'ADA',
          network: 'devnet',
          genesisHash: yaci.genesisHash,
          asset: ADA_ASSET,
          decimals: 6,
          issuerRef: 'cardano-devnet-ada',
        },
      ],
      'devnet',
      yaci.genesisHash
    );

    const delegatePool = createLiveDelegatePool({
      provider: confirmingProvider,
      address: delegate.address,
      minCollateralLovelace: 5_000_000n,
    });

    const bundle = createLiveSettlementEngine({
      network: 'devnet',
      genesisHash: yaci.genesisHash,
      genesisDigest: yaci.genesis32,
      genesis: yaci.genesisParams,
      era: { ...yaci.era, ttlSlots: '120' },
      provider: confirmingProvider,
      assets,
      scripts,
      referenceScriptUtxo: coreRefUtxo,
      defaultScope: scope,
      minConfirmations: 1n,
      delegatePool,
      clock: () => BigInt(yaci.nowTipTimeMs()),
    });

    const nowMs = BigInt(yaci.nowTipTimeMs());
    const merchantId = 'bb'.repeat(32);
    const grantId = 'aa'.repeat(32);
    const adaRule = {
      asset: ADA_ASSET,
      single: '5000000',
      total: '15000000',
      count: '10',
      windows: [],
      hours: [],
      approvalAbove: null,
      maxNetworkFee: '3000000',
      maxAttachment: '2000000',
      maxCollateral: '5000000',
    };
    const grantRecord = {
      id: grantId,
      key: delegate.keyHash,
      sessionKey: null,
      start: '0',
      end: (nowMs + 3_600_000n).toString(),
      active: true,
      rules: [adaRule],
    };
    const initialState = {
      version: '0',
      nonce: '0',
      owners: { threshold: '1', keys: [owner.keyHash] },
      recovery: null,
      paused: false,
      reserve: '8000000',
      balances: [{ asset: ADA_ASSET, principal: '20000000', accrued: '0' }],
      settings: {
        vaultRules: [adaRule],
        merchants: [{ id: merchantId, addressData: merchant.addressHex, rules: [adaRule] }],
        deniedAddresses: [],
        fee: { bps: '100', destination: owner.addressHex, thresholdByAsset: [] },
        approvalOwners: { threshold: '1', keys: [owner.keyHash] },
      },
      grants: [],
      counters: [],
      pending: null,
    };

    const pickOwnerUtxos = async () =>
      (await yaci.adapter.getUtxosAtAddress(owner.address))
        .filter((u) => u.ref !== seedUtxo.ref)
        .sort((a, b) => Number(BigInt(b.lovelace) - BigInt(a.lovelace)));

    const createBuilt = await bundle.engine.buildAction({
      scope,
      read: null,
      action: { name: 'Create' },
      feeUtxos: (await pickOwnerUtxos()).slice(0, -1),
      collateralUtxo: (await pickOwnerUtxos()).at(-1),
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
      seedUtxo,
      initialState,
    });
    for (const inp of createBuilt.draft.inputs ?? []) yaci.consumedSet.add(inp.ref);
    const createWit = await bundle.engine.signDraft(createBuilt.draft, { role: 'owner', signer: owner.signer });
    await bundle.engine.submit(createBuilt.draft, createWit);

    const readAfterCreate = await bundle.engine.read(scope);
    const cfgBuilt = await bundle.engine.buildAction({
      scope,
      read: readAfterCreate,
      action: { name: 'Configure', settings: initialState.settings, grants: [grantRecord], paused: false },
      feeUtxos: (await pickOwnerUtxos()).slice(0, -1),
      collateralUtxo: (await pickOwnerUtxos()).at(-1),
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
    });
    for (const inp of cfgBuilt.draft.inputs ?? []) yaci.consumedSet.add(inp.ref);
    const cfgWit = await bundle.engine.signDraft(cfgBuilt.draft, { role: 'owner', signer: owner.signer });
    await bundle.engine.submit(cfgBuilt.draft, cfgWit);

    custody = createSealedKeyCustody(randomBytes(32));
    custody.registerKey(scope, Buffer.from(delegate.seedHex, 'hex'));
    const signer = createIsolatedSignerAdapter({
      custody,
      expectedNetwork: yaci.genesis32,
      clock: () => BigInt(yaci.nowTipTimeMs()),
      signWithKey: (_s, keyBytes, draft) =>
        bundle.engine.signDraft(draft, {
          role: 'delegate',
          signer: createEd25519DigestSigner(keyBytes),
        }),
    });
    const policyWiring = createPolicyForVault();

    runtime = await createGatewayRuntimeV2({
      dataDir: join(dir, 'gw'),
      engine: bundle.engine,
      organization: {
        async authorize() {
          return grantRecord;
        },
        async project(_s, _event, version) {
          return String(version);
        },
      },
      signer,
      policyForVault: (s) => policyWiring({ account: s.account }),
      strictPolicyRequired: true,
      requireRegisteredVault: false,
      requireRegisteredCredential: false,
      minConfirmBlocks: 1,
      custody,
      clock: () => BigInt(yaci.nowTipTimeMs()),
      http: {
        auth: {
          async authenticate() {
            return {
              callerId: 'yaci-m05-agent',
              scope,
              verbs: [
                'wallet.select',
                'wallet.balance',
                'wallet.permissions',
                'wallet.preview',
                'wallet.pay',
                'wallet.status',
                'wallet.receipt',
              ],
            };
          },
        },
      },
      port: 0,
      host: '127.0.0.1',
    });

    const vaultBase = `${runtime.http.url}/v2/${scope.network}/orgs/${scope.org}/vaults/${scope.account}`;
    const authHeaders = {
      'content-type': 'application/json',
      authorization: 'Bearer yaci-m05',
    };
    const intentOk = {
      key: randomUUID(),
      rail: 'direct',
      merchant: merchantId,
      asset: ADA_ASSET,
      q: '2000000',
      resource: null,
      quoteId: null,
    };
    const prevRes = await fetch(`${vaultBase}/preview`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(intentOk),
    });
    const prevBody = await prevRes.json();
    if (prevRes.status !== 200 || typeof prevBody.digest !== 'string') {
      throw new Error(`Gateway preview failed: status=${prevRes.status} body=${JSON.stringify(prevBody)}`);
    }

    const payRes = await fetch(`${vaultBase}/operations`, {
      method: 'POST',
      headers: { ...authHeaders, 'idempotency-key': intentOk.key },
      body: JSON.stringify({ intent: intentOk, digest: prevBody.digest }),
    });
    const payBody = await payRes.json();
    if ((payRes.status !== 200 && payRes.status !== 202) || !payBody.tx) {
      throw new Error(`Gateway pay failed: status=${payRes.status} body=${JSON.stringify(payBody)}`);
    }

    // Idempotent replay with same key must return same operation/tx without submitting a second tx
    const replayRes = await fetch(`${vaultBase}/operations`, {
      method: 'POST',
      headers: { ...authHeaders, 'idempotency-key': intentOk.key },
      body: JSON.stringify({ intent: intentOk, digest: prevBody.digest }),
    });
    const replayBody = await replayRes.json();
    if (
      (replayRes.status !== 200 && replayRes.status !== 202) ||
      replayBody.id !== payBody.id ||
      replayBody.tx !== payBody.tx
    ) {
      throw new Error(`Gateway idempotent replay mismatch: ${JSON.stringify(replayBody)}`);
    }

    let opState = payBody;
    for (let i = 0; i < 10 && opState.status !== 'confirmed'; i++) {
      await runtime.gateway.reconcileVault(scope);
      const opRes = await fetch(`${vaultBase}/operations/${payBody.id}`, {
        headers: { authorization: 'Bearer yaci-m05' },
      });
      opState = await opRes.json();
      if (opState.status === 'confirmed') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (opState.status !== 'confirmed') {
      throw new Error(`Gateway operation did not confirm: ${JSON.stringify(opState)}`);
    }

    // Over-cap refusal on POST /operations must fail closed with 422 POLICY
    const overCapIntent = { ...intentOk, key: randomUUID(), q: '6000000' };
    const overCapRes = await fetch(`${vaultBase}/operations`, {
      method: 'POST',
      headers: { ...authHeaders, 'idempotency-key': overCapIntent.key },
      body: JSON.stringify({ intent: overCapIntent, digest: '00'.repeat(32) }),
    });
    const overCapBody = await overCapRes.json();
    if (overCapRes.status !== 422 || overCapBody.code !== 'POLICY') {
      throw new Error(`Expected 422 POLICY over-cap refusal, got ${overCapRes.status} ${JSON.stringify(overCapBody)}`);
    }

    // Close vault cleanly
    const readClose = await bundle.engine.read(scope);
    const closeBuilt = await bundle.engine.buildAction({
      scope,
      read: readClose,
      action: { name: 'Close' },
      feeUtxos: (await pickOwnerUtxos()).slice(0, -1),
      collateralUtxo: (await pickOwnerUtxos()).at(-1),
      changeAddress: owner.address,
      signerKeyHashes: [owner.keyHash],
      role: 'owner',
    });
    for (const inp of closeBuilt.draft.inputs ?? []) yaci.consumedSet.add(inp.ref);
    const closeWit = await bundle.engine.signDraft(closeBuilt.draft, { role: 'owner', signer: owner.signer });
    await bundle.engine.submit(closeBuilt.draft, closeWit);

    const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
      holder.address,
      owner.address,
      delegate.address,
      merchant.address,
      descriptor.scriptAddress,
    ]);
    const point = await yaci.latestPoint();
    const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

    return {
      group: 'S1',
      gate: 'M05',
      owner: 'W05',
      caseIds: ctx.caseIds,
      txIds: yaci.txIds,
      consumedRefs,
      beforeUtxos,
      afterUtxos,
      units: { lovelace: totalOutLovelace },
      point,
      witnessed: true,
      notes: `Yaci S1 M05 verified Gateway HTTP Pay (${payBody.tx}), idempotent replay, 422 over-cap refusal, and owner Close`,
    };
  } finally {
    await runtime?.close().catch(() => {});
    custody?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
