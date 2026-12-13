import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import {
  ADA_ASSET,
  buildVaultReferenceScriptUtxo,
  createAssetRegistry,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
  runSettlementS1Probe,
} from '../../../off-chain/engine/src/v2/settlement/index.ts';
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
  const owner = generateEphemeralWallet(0);
  const delegate = generateEphemeralWallet(0);
  const holder = generateEphemeralWallet(0);
  const merchant = generateEphemeralWallet(0);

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

  // Register guard stake credential idempotently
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

  // Deploy v2/guard reference script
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

  const pickOwnerUtxos = async () => {
    const all = (await yaci.adapter.getUtxosAtAddress(owner.address))
      .filter((u) => u.ref !== seedUtxo.ref)
      .sort((a, b) => Number(BigInt(b.lovelace) - BigInt(a.lovelace)));
    return all;
  };
  const pickDelegateUtxos = async () =>
    (await yaci.adapter.getUtxosAtAddress(delegate.address)).sort((a, b) =>
      Number(BigInt(b.lovelace) - BigInt(a.lovelace))
    );

  const probe = await runSettlementS1Probe({
    engine: bundle.engine,
    scope,
    descriptor,
    initialState,
    configureAction: {
      name: 'Configure',
      settings: initialState.settings,
      grants: [grantRecord],
      paused: false,
    },
    seedUtxo,
    ownerSigner: owner.signer,
    ownerAddress: owner.address,
    ownerFeeUtxos: async () => (await pickOwnerUtxos()).slice(0, -1),
    ownerCollateralUtxo: async () => (await pickOwnerUtxos()).at(-1),
    delegateSigner: delegate.signer,
    delegateAddress: delegate.address,
    delegateFeeUtxos: async () => (await pickDelegateUtxos()).slice(0, -1),
    delegateCollateralUtxo: async () => (await pickDelegateUtxos()).at(-1),
    payAdaIntent: {
      org: scope.org,
      principal: scope.principal,
      merchant: merchantId,
      q: '2000000',
    },
    onConfirmedStep: (_step, built) => {
      for (const inp of built.draft.inputs ?? []) {
        yaci.consumedSet.add(inp.ref);
      }
    },
  });

  if (!probe.passed) {
    throw new Error('runSettlementS1Probe failed on Yaci DevKit');
  }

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
    gate: 'M06',
    owner: 'W03',
    caseIds: ctx.caseIds,
    txIds: yaci.txIds,
    consumedRefs,
    beforeUtxos,
    afterUtxos,
    units: { lovelace: totalOutLovelace },
    point,
    witnessed: true,
    notes: `Yaci S1 M06 verified ${probe.steps.length} settlement steps (${probe.steps.map((s) => s.action).join(' -> ')})`,
  };
}
