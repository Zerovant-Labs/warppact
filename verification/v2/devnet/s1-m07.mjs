import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADA_ASSET,
  buildVaultReferenceScriptUtxo,
  createAssetRegistry,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
} from '../../../off-chain/engine/src/v2/settlement/index.ts';
import {
  createCommerceHttpClient,
  createCommerceMerchant,
  createEngineCommerceBridge,
  createFacilitatorHttpClient,
  createFacilitatorHttpServer,
  createMerchantHttpServer,
  createPreprodRegistry,
  createProviderFacilitatorLedger,
  createProviderOutputResolver,
  createSelfHostedFacilitator,
  decodeCardanoAddress,
  openFacilitatorStore,
  openMerchantStore,
  openQuoteStore,
  sha256Hex,
} from '../../../off-chain/commerce/src/v2/index.ts';
import {
  buildDeployScriptTx,
  buildRegisterGuardTx,
  loadCoreGuard,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';
import { createYaciContext, generateEphemeralWallet, toCoreUtxo } from './yaci-helper.mjs';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');

async function listenLoopback(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const dir = mkdtempSync(join(tmpdir(), 'wp-yaci-m07-'));
  let fStore = null;
  let mStore = null;
  let qStore = null;
  let facServer = null;
  let mServer = null;

  try {
    const owner = generateEphemeralWallet(0);
    const delegate = generateEphemeralWallet(0);
    const holder = generateEphemeralWallet(0);
    const merchantKey = generateEphemeralWallet(0);

    await yaci.fundAndRecord(holder.address, 120);
    await yaci.fundAndRecord(owner.address, 80);
    await yaci.fundAndRecord(owner.address, 40);
    await yaci.fundAndRecord(owner.address, 10);
    await yaci.fundAndRecord(delegate.address, 25);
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
          if (!yaci.txIds.includes(txId)) yaci.txIds.push(txId);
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

    const pickDelegateUtxos = async () =>
      (await yaci.adapter.getUtxosAtAddress(delegate.address)).sort((a, b) =>
        Number(BigInt(b.lovelace) - BigInt(a.lovelace))
      );

    const bundle = createLiveSettlementEngine({
      network: 'devnet',
      genesisHash: yaci.genesisHash,
      genesisDigest: yaci.genesis32,
      genesis: yaci.genesisParams,
      era: { ...yaci.era, ttlSlots: '120' },
      provider: confirmingProvider,
      scripts,
      core: createLiveCoreCodec(),
      policy: createLivePolicyEvaluator(descriptor.account),
      assets: createAssetRegistry(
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
      ),
      referenceScriptUtxo: coreRefUtxo,
      defaultScope: scope,
      minConfirmations: 1n,
      clock: () => BigInt(yaci.nowTipTimeMs()),
      delegatePool: {
        async getFunds() {
          const all = await pickDelegateUtxos();
          return {
            feeUtxos: all.slice(0, -1),
            collateralUtxo: all.at(-1),
            changeAddress: delegate.address,
          };
        },
      },
    });

    const nowMs = BigInt(yaci.nowTipTimeMs());
    const merchantHash = sha256Hex(decodeCardanoAddress(merchantKey.address, 'addr_test1').bytes);
    const merchantId = merchantHash;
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
        merchants: [{ id: merchantId, addressData: merchantKey.addressHex, rules: [adaRule] }],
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

    const registry = createPreprodRegistry(yaci.genesis32);
    fStore = openFacilitatorStore(join(dir, 'fac.sqlite'));
    mStore = openMerchantStore(join(dir, 'merchant.sqlite'));
    qStore = openQuoteStore(join(dir, 'quote.sqlite'));

    const ledger = createProviderFacilitatorLedger({
      provider: confirmingProvider,
      supportedNetworks: ['cardano:preprod'],
      referenceScriptUtxo: coreRefUtxo,
    });
    const selfHosted = createSelfHostedFacilitator({
      registry,
      genesisHash: yaci.genesis32,
      ledger,
      store: fStore,
      allowScriptPayer: true,
      allowLoopbackHttp: true,
      nowMs: () => BigInt(yaci.nowTipTimeMs()),
    });
    facServer = createFacilitatorHttpServer(selfHosted, { allowLoopbackHttp: true });
    const facOrigin = await listenLoopback(facServer);
    const facClient = createFacilitatorHttpClient({
      profile: 'x402-self-hosted',
      endpoint: facOrigin,
      expectedX402Network: 'cardano:preprod',
      fullLedgerValidationHook: true,
      allowLoopbackHttp: true,
    });

    const bridge = createEngineCommerceBridge({
      engine: bundle.engine,
      provider: confirmingProvider,
      resolveOutputs: createProviderOutputResolver(confirmingProvider),
      minConfirmations: 1n,
    });

    const accessToken = 'yaci-m07-agent-token-0123456789abcdef';
    const holderRef = { merchant: null };
    const proxy = new Proxy({}, { get: (_t, prop) => holderRef.merchant[prop] });
    mServer = createMerchantHttpServer(proxy, {
      resourcePath: '/ada-item',
      accessToken,
      allowLoopbackHttp: true,
    });
    const mOrigin = await listenLoopback(mServer);
    const adaUrl = `${mOrigin}/ada-item`;
    const resourceBlob = {
      mediaType: 'application/json',
      bodyBase64: Buffer.from(JSON.stringify({ plan: 'warppact-pro', yaci: true }), 'utf8').toString('base64'),
    };

    holderRef.merchant = createCommerceMerchant({
      profile: 'x402-self-hosted',
      merchantStore: mStore,
      quoteStore: qStore,
      registry,
      facilitator: facClient,
      fullLedgerValidationHook: true,
      observe: bridge.observe,
      allowLoopbackHttp: true,
      clock: () => BigInt(yaci.nowTipTimeMs()),
      catalog: [
        {
          url: adaUrl,
          payTo: merchantKey.address,
          merchantHash,
          asset: ADA_ASSET,
          amount: '2000000',
          fetchResource: async () => resourceBlob,
        },
      ],
    });

    const client = createCommerceHttpClient({
      registry,
      genesisHash: yaci.genesis32,
      accessToken,
      allowLoopbackHttp: true,
      clock: () => BigInt(yaci.nowTipTimeMs()),
    });

    const terms = await client.requestQuote(scope, adaUrl, randomUUID(), {
      payTo: merchantKey.address,
      amount: '2000000',
      asset: 'lovelace',
    });
    const readPre = await bundle.engine.read(scope);
    const builtPay = await bundle.engine.buildPay(readPre, {
      key: randomUUID(),
      rail: 'direct',
      merchant: merchantId,
      asset: ADA_ASSET,
      q: '2000000',
      resource: null,
      quoteId: null,
    });
    for (const inp of builtPay.draft.inputs ?? []) yaci.consumedSet.add(inp.ref);
    const witPay = await bundle.engine.signDraft(builtPay.draft, { role: 'delegate', signer: delegate.signer });
    const signedTxHex = await bundle.engine.assembleSignedTransaction(builtPay.draft, witPay);
    const signedTxB64 = Buffer.from(signedTxHex, 'hex').toString('base64');

    const facCheck = await selfHosted.verify({
      x402Version: 2,
      paymentPayload: {
        x402Version: 2,
        accepted: terms.requirements,
        payload: { transaction: signedTxB64, nonce: builtPay.draft.preview.ref },
      },
      paymentRequirements: terms.requirements,
    });
    if (!facCheck.isValid) {
      throw new Error(`selfHosted.verify rejected: ${JSON.stringify(facCheck)}`);
    }

    let paid = await client.payHttp402(
      terms,
      signedTxB64,
      builtPay.draft.preview.ref,
      builtPay.draft.bodyHash
    );
    for (let i = 0; i < 15 && paid.status === 'pending'; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      paid = await client.replayByQuote(
        terms,
        signedTxB64,
        builtPay.draft.preview.ref,
        builtPay.draft.bodyHash
      );
    }
    if (paid.status !== 'delivered' || !paid.resourceHash) {
      throw new Error(`x402 purchase failed: ${JSON.stringify(paid)}`);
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
      merchantKey.address,
      descriptor.scriptAddress,
    ]);
    const point = await yaci.latestPoint();
    const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

    return {
      group: 'S1',
      gate: 'M07',
      owner: 'W04',
      caseIds: ctx.caseIds,
      txIds: yaci.txIds,
      consumedRefs,
      beforeUtxos,
      afterUtxos,
      units: { lovelace: totalOutLovelace },
      point,
      witnessed: true,
      notes: `Yaci S1 M07 verified self-hosted x402 script-payer ADA settlement (${builtPay.draft.bodyHash}) and resource delivery`,
    };
  } finally {
    mServer?.close();
    facServer?.close();
    qStore?.close();
    mStore?.close();
    fStore?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
