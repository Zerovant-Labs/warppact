import { createRequire } from 'node:module';
import {
  applyCoreBlueprintParams,
  buildDeployScriptTx,
  buildRegisterGuardTx,
  loadCoreGuard,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';
import { ownersHash } from '../../../on-chain/lib/v2/core/index.ts';
import { runS1PolicyProbe } from '../../../on-chain/lib/v2/policy/s1-probe.ts';
import { createYaciContext, seedHexToWallet, toCoreUtxo } from './yaci-helper.mjs';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const owner = seedHexToWallet('11'.repeat(32), 0);
  const payer = seedHexToWallet('22'.repeat(32), 0);
  const holder = seedHexToWallet('88'.repeat(32), 0);
  const merchant1 = seedHexToWallet('55'.repeat(32), 0);
  const merchant2 = seedHexToWallet('56'.repeat(32), 0);

  await yaci.fundAndRecord(owner.address, 20);
  await yaci.fundAndRecord(holder.address, 40);
  await yaci.fundAndRecord(payer.address, 150);
  await yaci.fundAndRecord(payer.address, 100);
  await yaci.fundAndRecord(payer.address, 100);

  const payerUtxos = (await ctx.helpers.getAddressUtxos(payer.address)).map(toCoreUtxo);
  payerUtxos.sort((a, b) => Number(b.value.lovelace - a.value.lovelace));
  const seedUtxo = payerUtxos[0];
  let gasUtxos = payerUtxos.slice(1);

  const genesis32 = yaci.genesisHash;
  const guard = loadCoreGuard();
  const applied = applyCoreBlueprintParams(
    {
      genesis32,
      seed: `${seedUtxo.txHash}#${seedUtxo.outputIndex}`,
      initialOwnersHash32: ownersHash({ threshold: '1', keys: [owner.keyHash] }),
    },
    { method: 'mesh-cst', verifyParity: true, network: yaci.meshNet }
  );

  // Register guard stake credential idempotently
  const regBuilt = await buildRegisterGuardTx({
    guard,
    payer: { changeAddress: payer.address, utxos: gasUtxos },
    config: { network: yaci.meshNet, params: yaci.coreParams, costModels: yaci.costModels },
  });
  const regSigned = await regBuilt.sign({ signers: [meshTx.keySigner(payer.seedHex)] });
  try {
    await yaci.submitAndWait(regSigned.signedTx, regBuilt.txHash);
    yaci.recordConsumedFromTx(regBuilt.inputs);
    gasUtxos = (await ctx.helpers.getAddressUtxos(payer.address))
      .map(toCoreUtxo)
      .filter((u) => !(u.txHash === seedUtxo.txHash && u.outputIndex === seedUtxo.outputIndex));
  } catch (err) {
    if (!String(err?.message ?? err).includes('StakeKeyRegistered')) {
      throw err;
    }
  }

  // Deploy v2/core reference script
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
  const probeReport = await runS1PolicyProbe({
    network: yaci.meshNet,
    params: yaci.coreParams,
    costModels: yaci.costModels,
    referenceScriptUtxo,
    genesis32,
    nowMs: yaci.nowTipTimeMs(),
    seedUtxo,
    payerUtxos: gasUtxos,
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

  if (!probeReport.passed) {
    throw new Error('runS1PolicyProbe returned passed=false on Yaci DevKit');
  }

  const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
    payer.address,
    owner.address,
    holder.address,
    vaultAddr,
    merchant1.address,
    merchant2.address,
  ]);
  const point = await yaci.latestPoint();
  const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

  return {
    group: 'S1',
    gate: 'M04',
    owner: 'W02',
    caseIds: ctx.caseIds,
    txIds: yaci.txIds,
    consumedRefs,
    beforeUtxos,
    afterUtxos,
    units: { lovelace: totalOutLovelace },
    point,
    witnessed: true,
    notes: `Yaci S1 M04 verified ${probeReport.steps.length} policy steps (${probeReport.steps.map((s) => s.action).join(' -> ')})`,
  };
}
