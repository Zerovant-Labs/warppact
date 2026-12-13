import {
  applyCoreBlueprintParams,
  buildDeployScriptTx,
  buildRegisterGuardTx,
  loadCoreGuard,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';
import { runS1CoreVerification } from '../../../on-chain/lib/v2/core/s1-harness.ts';
import { createYaciContext, seedHexToWallet, toCoreUtxo } from './yaci-helper.mjs';

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const owner = seedHexToWallet('11'.repeat(32), 0);
  const payer = seedHexToWallet('22'.repeat(32), 0);
  const holder = seedHexToWallet('88'.repeat(32), 0);

  await yaci.fundAndRecord(owner.address, 20);
  await yaci.fundAndRecord(holder.address, 40);
  await yaci.fundAndRecord(payer.address, 300);
  await yaci.fundAndRecord(payer.address, 100);
  await yaci.fundAndRecord(payer.address, 100);

  let payerUtxos = (await ctx.helpers.getAddressUtxos(payer.address)).map(toCoreUtxo);
  if (payerUtxos.length < 3) {
    throw new Error(`Expected >=3 payer UTxOs from Yaci faucet, got ${payerUtxos.length}`);
  }
  payerUtxos.sort((a, b) => Number(b.value.lovelace - a.value.lovelace));

  const seedUtxo = payerUtxos[0];
  let gasUtxos = payerUtxos.slice(1);
  const genesis32 = yaci.genesisHash;
  const guard = loadCoreGuard();

  const applied = applyCoreBlueprintParams(
    {
      genesis32,
      seed: `${seedUtxo.txHash}#${seedUtxo.outputIndex}`,
      initialOwnersHash32: (await import('../../../on-chain/lib/v2/core/index.ts')).ownersHash({
        threshold: '1',
        keys: [owner.keyHash],
      }),
    },
    { method: 'mesh-cst', verifyParity: true, network: yaci.meshNet }
  );

  // 1. Register v2/guard stake credential if not yet registered
  const regBuilt = await buildRegisterGuardTx({
    guard,
    payer: { changeAddress: payer.address, utxos: gasUtxos },
    config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
  });
  const meshTx = (await import('node:module')).createRequire(import.meta.url)('@meshsdk/transaction');
  const regSigned = await regBuilt.sign({ signers: [meshTx.keySigner(payer.seedHex)] });
  try {
    await yaci.submitAndWait(regSigned.signedTx, regBuilt.txHash);
    yaci.recordConsumedFromTx(regBuilt.inputs);
    gasUtxos = (await ctx.helpers.getAddressUtxos(payer.address))
      .map(toCoreUtxo)
      .filter((u) => !(u.txHash === seedUtxo.txHash && u.outputIndex === seedUtxo.outputIndex));
  } catch (err) {
    // Ignore if stake credential is already registered on reused Yaci instance
    if (!String(err?.message ?? err).includes('StakeKeyRegistered')) {
      throw err;
    }
  }

  // 2. Deploy v2/guard reference script
  const guardDeployBuilt = await buildDeployScriptTx({
    compiledCode: guard.compiledCode,
    holderAddress: holder.address,
    payer: { changeAddress: payer.address, utxos: gasUtxos },
    config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
  });
  const guardDeploySigned = await guardDeployBuilt.sign({ signers: [meshTx.keySigner(payer.seedHex)] });
  const guardDeployRes = await yaci.submitAndWait(guardDeploySigned.signedTx, guardDeployBuilt.txHash);
  yaci.recordConsumedFromTx(guardDeployBuilt.inputs);
  const guardRefOut = guardDeployBuilt.outputs[0];
  const guardReferenceScriptUtxo = {
    txHash: guardDeployRes.txId,
    outputIndex: guardRefOut?.outputIndex ?? 0,
    address: holder.address,
    value: guardRefOut.value,
    script: { type: 'plutus', version: 'V3', code: guard.compiledCode, hash: guard.scriptHash },
  };

  gasUtxos = (await ctx.helpers.getAddressUtxos(payer.address))
    .map(toCoreUtxo)
    .filter((u) => !(u.txHash === seedUtxo.txHash && u.outputIndex === seedUtxo.outputIndex));

  // 3. Deploy v2/core reference script
  const coreDeployBuilt = await buildDeployScriptTx({
    compiledCode: applied.compiledCode,
    holderAddress: holder.address,
    payer: { changeAddress: payer.address, utxos: gasUtxos },
    config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
  });
  const coreDeploySigned = await coreDeployBuilt.sign({ signers: [meshTx.keySigner(payer.seedHex)] });
  const coreDeployRes = await yaci.submitAndWait(coreDeploySigned.signedTx, coreDeployBuilt.txHash);
  yaci.recordConsumedFromTx(coreDeployBuilt.inputs);
  const coreRefOut = coreDeployBuilt.outputs[0];
  const referenceScriptUtxo = {
    txHash: coreDeployRes.txId,
    outputIndex: coreRefOut?.outputIndex ?? 0,
    address: holder.address,
    value: coreRefOut.value,
    script: { type: 'plutus', version: 'V3', code: applied.compiledCode, hash: applied.scriptHash },
  };

  gasUtxos = (await ctx.helpers.getAddressUtxos(payer.address))
    .map(toCoreUtxo)
    .filter((u) => !(u.txHash === seedUtxo.txHash && u.outputIndex === seedUtxo.outputIndex));

  const vaultAddr = applied.enterpriseAddress;
  const merchant = seedHexToWallet('55'.repeat(32), 0);
  const feeWallet = seedHexToWallet('66'.repeat(32), 0);

  const s1Report = await runS1CoreVerification({
    network: yaci.meshNet,
    params: yaci.coreParams,
    costModels: yaci.costModels,
    genesis32,
    nowMs: yaci.nowTipTimeMs(),
    seedUtxo,
    payerUtxos: gasUtxos,
    referenceScriptUtxo,
    guardReferenceScriptUtxo,
    runNegativeChecks: false,
    submitAndConfirm: async (built, signedTxHex) => {
      yaci.recordConsumedFromTx(built.built.inputs);
      const { txId } = await yaci.submitAndWait(signedTxHex, built.txHash);
      const vaultUtxos = (await yaci.adapter.getUtxosAtAddress(vaultAddr)).map(toCoreUtxo);
      const nextVault = vaultUtxos.find((u) => u.txHash === txId);
      const changeUtxos = (await yaci.adapter.getUtxosAtAddress(payer.address))
        .map(toCoreUtxo)
        .filter((u) => !(u.txHash === seedUtxo.txHash && u.outputIndex === seedUtxo.outputIndex));
      return {
        txHash: txId,
        nextVaultUtxo: nextVault,
        changeUtxos,
      };
    },
  });

  if (!s1Report.passed) {
    throw new Error('runS1CoreVerification returned passed=false on Yaci DevKit');
  }

  const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
    payer.address,
    owner.address,
    holder.address,
    vaultAddr,
    merchant.address,
    feeWallet.address,
  ]);
  const point = await yaci.latestPoint();
  const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

  return {
    group: 'S1',
    gate: 'M03',
    owner: 'W01',
    caseIds: ctx.caseIds,
    txIds: yaci.txIds,
    consumedRefs,
    beforeUtxos,
    afterUtxos,
    units: { lovelace: totalOutLovelace },
    point,
    witnessed: true,
    notes: `Yaci S1 M03 verified ${s1Report.steps.length} core lifecycle steps (${s1Report.steps.map((s) => s.action).join(' -> ')})`,
  };
}
