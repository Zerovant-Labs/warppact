import { createRequire } from 'node:module';
import {
  applyCoreBlueprintParams,
  buildCancelTx,
  buildCloseTx,
  buildCreateTx,
  buildDeployScriptTx,
  buildRegisterGuardTx,
  buildRotateTx,
  buildStartTx,
  loadCoreGuard,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';
import { ownersHash } from '../../../on-chain/lib/v2/core/index.ts';
import { createYaciContext, generateEphemeralWallet, toCoreUtxo } from './yaci-helper.mjs';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');

function sortKeys(keys) {
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const ownerA = generateEphemeralWallet(0);
  const ownerB = generateEphemeralWallet(0);
  const ownerC = generateEphemeralWallet(0);
  const recA = generateEphemeralWallet(0);
  const payer = generateEphemeralWallet(0);
  const holder = generateEphemeralWallet(0);
  const merchant = generateEphemeralWallet(0);

  await yaci.fundAndRecord(holder.address, 120);
  await yaci.fundAndRecord(payer.address, 120);
  await yaci.fundAndRecord(payer.address, 60);
  await yaci.fundAndRecord(payer.address, 40);

  const payerUtxos = (await yaci.adapter.getUtxosAtAddress(payer.address)).map(toCoreUtxo);
  payerUtxos.sort((a, b) => Number(b.value.lovelace - a.value.lovelace));
  const seedUtxo = payerUtxos[0];
  let gasUtxos = payerUtxos.slice(1);

  const sortedInitialOwners = sortKeys([ownerA.keyHash, ownerB.keyHash]);
  const owners = { threshold: '2', keys: sortedInitialOwners };
  const rotatedOwners = { threshold: '2', keys: sortKeys([ownerA.keyHash, ownerC.keyHash]) };
  const recovery = { owners: { threshold: '1', keys: [recA.keyHash] }, delayMs: '60000' };

  const genesis32 = yaci.genesisHash;
  const guard = loadCoreGuard();
  const applied = applyCoreBlueprintParams(
    {
      genesis32,
      seed: `${seedUtxo.txHash}#${seedUtxo.outputIndex}`,
      initialOwnersHash32: ownersHash(owners),
    },
    { method: 'mesh-cst', verifyParity: true, network: yaci.meshNet }
  );

  let holderGas = (await yaci.adapter.getUtxosAtAddress(holder.address)).map(toCoreUtxo);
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
    if (!String(err?.message ?? err).includes('StakeKeyRegistered')) throw err;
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
  const guardReferenceScriptUtxo = {
    txHash: guardDeployRes.txId,
    outputIndex: guardDeployBuilt.outputs[0]?.outputIndex ?? 0,
    address: holder.address,
    value: guardDeployBuilt.outputs[0].value,
    script: { type: 'plutus', version: 'V3', code: guard.compiledCode, hash: guard.scriptHash },
  };

  holderGas = (await yaci.adapter.getUtxosAtAddress(holder.address))
    .map(toCoreUtxo)
    .filter((u) => !(u.txHash === guardReferenceScriptUtxo.txHash && u.outputIndex === guardReferenceScriptUtxo.outputIndex));
  const coreDeployBuilt = await buildDeployScriptTx({
    compiledCode: applied.compiledCode,
    holderAddress: holder.address,
    payer: { changeAddress: holder.address, utxos: holderGas },
    config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
  });
  const coreDeploySigned = await coreDeployBuilt.sign({ signers: [meshTx.keySigner(holder.seedHex)] });
  const coreDeployRes = await yaci.submitAndWait(coreDeploySigned.signedTx, coreDeployBuilt.txHash);
  yaci.recordConsumedFromTx(coreDeployBuilt.inputs);
  const referenceScriptUtxo = {
    txHash: coreDeployRes.txId,
    outputIndex: coreDeployBuilt.outputs[0]?.outputIndex ?? 0,
    address: holder.address,
    value: coreDeployBuilt.outputs[0].value,
    script: { type: 'plutus', version: 'V3', code: applied.compiledCode, hash: applied.scriptHash },
  };

  const adaAsset = { policy: '', name: '' };
  const adaRule = {
    asset: adaAsset,
    single: '10000000',
    total: '30000000',
    count: '10',
    windows: [],
    hours: [],
    approvalAbove: null,
    maxNetworkFee: '3000000',
    maxAttachment: '2000000',
    maxCollateral: '5000000',
  };
  const s0 = {
    version: '0',
    nonce: '0',
    owners,
    recovery,
    paused: false,
    reserve: '8000000',
    balances: [{ asset: adaAsset, principal: '25000000', accrued: '0' }],
    settings: {
      vaultRules: [adaRule],
      merchants: [{ id: '61'.repeat(32), addressData: merchant.addressHex, rules: [adaRule] }],
      deniedAddresses: [],
      fee: { bps: '0', destination: ownerA.addressHex, thresholdByAsset: [] },
      approvalOwners: owners,
    },
    grants: [],
    counters: [],
    pending: null,
  };

  const baseConfig = {
    network: yaci.meshNet,
    params: yaci.coreParams,
    costModels: yaci.costModels,
    referenceScriptUtxo,
    guardReferenceScriptUtxo,
  };

  const refreshGas = async () =>
    (await yaci.adapter.getUtxosAtAddress(payer.address))
      .map(toCoreUtxo)
      .filter((u) => !(u.txHash === seedUtxo.txHash && u.outputIndex === seedUtxo.outputIndex));

  const settleStep = async (built, signSeeds) => {
    const signedHex = await built.signWithKeys(signSeeds);
    yaci.recordConsumedFromTx(built.built.inputs);
    const { txId } = await yaci.submitAndWait(signedHex, built.txHash);
    const vaultUtxos = (await yaci.adapter.getUtxosAtAddress(applied.enterpriseAddress)).map(toCoreUtxo);
    return {
      vaultUtxo: vaultUtxos.find((u) => u.txHash === txId),
      state: built.nextState,
    };
  };

  // 1. Create 2-of-2 vault with recovery configured
  const createBuilt = await buildCreateTx({
    applied,
    state: s0,
    seedUtxo,
    payer: { changeAddress: payer.address, utxos: gasUtxos },
    signerKeyHashes: sortedInitialOwners,
    config: baseConfig,
  });
  let cur = await settleStep(createBuilt, [payer.seedHex, ownerA.seedHex, ownerB.seedHex]);

  // 2. Start delayed recovery (signed by recovery + new owners)
  await yaci.adapter.getTip();
  const tipNowMs = yaci.nowTipTimeMs();
  const startBuilt = await buildStartTx({
    applied,
    vaultUtxo: cur.vaultUtxo,
    currentState: cur.state,
    newOwners: rotatedOwners,
    validityFromMs: tipNowMs - 2000,
    validityUntilMs: tipNowMs + 30_000,
    payer: { changeAddress: payer.address, utxos: await refreshGas() },
    config: baseConfig,
  });
  cur = await settleStep(startBuilt, [payer.seedHex, recA.seedHex, ownerA.seedHex, ownerC.seedHex]);

  // 3. Cancel pending recovery by 2-of-2 owners
  const cancelBuilt = await buildCancelTx({
    applied,
    vaultUtxo: cur.vaultUtxo,
    currentState: cur.state,
    payer: { changeAddress: payer.address, utxos: await refreshGas() },
    signerKeyHashes: sortedInitialOwners,
    config: baseConfig,
  });
  cur = await settleStep(cancelBuilt, [payer.seedHex, ownerA.seedHex, ownerB.seedHex]);

  // 4. Rotate 2-of-2 owners -> [ownerA, ownerC]
  const rotateSignerKeys = [...new Set([...sortedInitialOwners, ...rotatedOwners.keys, recA.keyHash])];
  const rotateBuilt = await buildRotateTx({
    applied,
    vaultUtxo: cur.vaultUtxo,
    currentState: cur.state,
    owners: rotatedOwners,
    recovery,
    payer: { changeAddress: payer.address, utxos: await refreshGas() },
    signerKeyHashes: rotateSignerKeys,
    config: baseConfig,
  });
  cur = await settleStep(rotateBuilt, [payer.seedHex, ownerA.seedHex, ownerB.seedHex, ownerC.seedHex, recA.seedHex]);

  // 5. Close with rotated 2-of-2 owners
  const closeBuilt = await buildCloseTx({
    applied,
    vaultUtxo: cur.vaultUtxo,
    currentState: cur.state,
    payer: { changeAddress: payer.address, utxos: await refreshGas() },
    signerKeyHashes: rotatedOwners.keys,
    config: baseConfig,
  });
  await settleStep(closeBuilt, [payer.seedHex, ownerA.seedHex, ownerC.seedHex]);

  const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
    holder.address,
    payer.address,
    ownerA.address,
    applied.enterpriseAddress,
  ]);
  const point = await yaci.latestPoint();
  const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

  return {
    group: 'S2',
    gate: 'M12',
    owner: 'W08',
    caseIds: ctx.caseIds,
    txIds: yaci.txIds,
    consumedRefs,
    beforeUtxos,
    afterUtxos,
    units: { lovelace: totalOutLovelace },
    point,
    witnessed: true,
    notes: 'Yaci S2 M12 verified 2-of-2 Create -> Start recovery -> Cancel -> Rotate -> Close',
  };
}
