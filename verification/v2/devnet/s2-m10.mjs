import { randomBytes } from 'node:crypto';
import {
  ADA_ASSET,
  buildClaimDraft,
  buildCreateLockDraft,
  createEd25519KeySigner,
  createPayrollChainEnv,
  derivePayrollScriptInstance,
  loadPayrollBlueprint,
  posixMsToSlot,
  signTxWithEd25519,
} from '../../../off-chain/payroll/index.ts';
import { createYaciContext, generateEphemeralWallet, toCoreUtxo } from './yaci-helper.mjs';

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const locker = generateEphemeralWallet(0);
  const beneficiary = generateEphemeralWallet(0);

  await yaci.fundAndRecord(locker.address, 60);
  await yaci.fundAndRecord(locker.address, 20);
  await yaci.fundAndRecord(beneficiary.address, 25);
  await yaci.fundAndRecord(beneficiary.address, 10);

  const lockerUtxos = (await yaci.adapter.getUtxosAtAddress(locker.address)).map(toCoreUtxo);
  lockerUtxos.sort((a, b) => Number(b.value.lovelace - a.value.lovelace));
  const seedUtxo = lockerUtxos[0];
  const lockerCollateral = lockerUtxos[1];

  const slotConfig = {
    zeroTime: Number(yaci.era.zeroTimeMs),
    zeroSlot: 0,
    slotLength: Number(yaci.era.slotLengthMs),
    startEpoch: 0,
    epochLength: yaci.genesisParams.epochLength,
  };
  const env = createPayrollChainEnv({
    networkName: 'devnet',
    networkConfig: yaci.meshNet,
    slotConfig,
    protocolParams: yaci.coreParams,
    costModels: yaci.costModels,
    evaluator: yaci.evaluator,
  });

  const blueprint = loadPayrollBlueprint();
  const script = derivePayrollScriptInstance({
    genesis32: yaci.genesisHash,
    seedTxHash: seedUtxo.txHash,
    seedOutputIndex: seedUtxo.outputIndex,
    networkId: 0,
    blueprint,
  });

  const nowMs = BigInt(yaci.nowTipTimeMs());
  const startMs = nowMs - 60_000n;
  const cliffMs = startMs;
  const endMs = nowMs + 60_000n;
  const lock = {
    id: randomBytes(32).toString('hex'),
    lockerOwners: { threshold: '1', keys: [locker.keyHash] },
    beneficiaryKey: beneficiary.keyHash,
    asset: ADA_ASSET,
    total: '10000000',
    claimed: '0',
    start: startMs.toString(),
    cliff: cliffMs.toString(),
    end: endMs.toString(),
    steps: [],
    reserve: '3000000',
  };

  const lockerKeySigner = createEd25519KeySigner(locker.privateKey, locker.publicKeyHex);
  const createDraft = await buildCreateLockDraft({
    script,
    lock,
    fundingUtxos: [seedUtxo],
    collateralUtxo: lockerCollateral,
    lockerSignerKeyHashes: [locker.keyHash],
    changeAddress: locker.address,
    env,
  });
  yaci.recordConsumedFromTx([seedUtxo]);
  const signedCreate = await signTxWithEd25519(createDraft.txHex, [lockerKeySigner]);
  const createRes = await yaci.submitAndWait(signedCreate, createDraft.txHash);

  const lockUtxos = (await yaci.adapter.getUtxosAtAddress(script.lockAddress)).map(toCoreUtxo);
  const lockUtxo = lockUtxos.find((u) => u.txHash === createRes.txId);
  if (!lockUtxo) {
    throw new Error(`Created payroll lock UTxO not found at ${script.lockAddress}`);
  }

  const benUtxos = (await yaci.adapter.getUtxosAtAddress(beneficiary.address))
    .map(toCoreUtxo)
    .sort((a, b) => Number(b.value.lovelace - a.value.lovelace));
  const benFee = benUtxos[0];
  const benCollat = benUtxos[1];

  const tipNow = await yaci.adapter.getTip();
  const validAfterSlot = Math.max(0, Number(tipNow.point.slot) - 2);
  const validUntilSlot = validAfterSlot + 40;
  const claimDraft = await buildClaimDraft({
    script,
    lock,
    lockUtxo,
    claimQ: '2000000',
    feeUtxos: [benFee],
    collateralUtxo: benCollat,
    changeAddress: beneficiary.address,
    validAfterSlot,
    validUntilSlot,
    env,
  });
  yaci.recordConsumedFromTx([lockUtxo, benFee]);
  const benKeySigner = createEd25519KeySigner(beneficiary.privateKey, beneficiary.publicKeyHex);
  const signedClaim = await signTxWithEd25519(claimDraft.txHex, [benKeySigner]);
  await yaci.submitAndWait(signedClaim, claimDraft.txHash);

  const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
    locker.address,
    beneficiary.address,
    script.lockAddress,
  ]);
  const point = await yaci.latestPoint();
  const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

  return {
    group: 'S2',
    gate: 'M10',
    owner: 'W07',
    caseIds: ctx.caseIds,
    txIds: yaci.txIds,
    consumedRefs,
    beforeUtxos,
    afterUtxos,
    units: { lovelace: totalOutLovelace },
    point,
    witnessed: true,
    notes: `Yaci S2 M10 verified v2/payroll CreateLock (${createDraft.txHash}) and Claim (${claimDraft.txHash})`,
  };
}
