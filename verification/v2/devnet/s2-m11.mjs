import { randomBytes } from 'node:crypto';
import {
  buildClosePoolTx,
  buildCreatePoolTx,
  buildRedeemTx,
  deriveCampaignScript,
  generateAttestorKeyPair,
  signAttestation,
  signBuiltRewardsTx,
} from '../../../off-chain/rewards/src/index.ts';
import { createYaciContext, generateEphemeralWallet, toCoreUtxo } from './yaci-helper.mjs';

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const sponsor = generateEphemeralWallet(0);
  const recipient = generateEphemeralWallet(0);
  const attestor = generateAttestorKeyPair();

  await yaci.fundAndRecord(sponsor.address, 60);
  await yaci.fundAndRecord(sponsor.address, 20);
  await yaci.fundAndRecord(recipient.address, 25);
  await yaci.fundAndRecord(recipient.address, 10);

  const sponsorUtxos = (await yaci.adapter.getUtxosAtAddress(sponsor.address)).map(toCoreUtxo);
  sponsorUtxos.sort((a, b) => Number(b.value.lovelace - a.value.lovelace));
  const seedUtxo = sponsorUtxos[0];
  const sponsorCollat = sponsorUtxos[1];

  const txOptions = {
    network: {
      ...yaci.meshNet,
      slotConfig: {
        zeroTime: Number(yaci.era.zeroTimeMs),
        zeroSlot: 0,
        slotLength: Number(yaci.era.slotLengthMs),
      },
    },
    params: yaci.coreParams,
    costModels: yaci.costModels,
    evaluator: yaci.evaluator,
  };

  const script = deriveCampaignScript({
    genesis: yaci.genesisHash,
    seedRef: { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex },
    attestorVk: attestor.publicKeyHex,
    network: 'devnet',
  });

  const nowMs = BigInt(yaci.nowTipTimeMs());
  const poolEndMs = nowMs + 120_000n;
  const createBuilt = await buildCreatePoolTx({
    genesis: yaci.genesisHash,
    attestorVk: attestor.publicKeyHex,
    owners: { threshold: '1', keys: [sponsor.keyHash] },
    asset: { policy: '', name: '' },
    remaining: '10000000',
    end: poolEndMs.toString(),
    capacitySlots: 4,
    seedUtxo,
    fundingUtxos: [],
    collateralUtxo: sponsorCollat,
    changeAddress: sponsor.address,
    txOptions,
  });
  yaci.recordConsumedFromTx([seedUtxo]);
  const signedCreate = await signBuiltRewardsTx(createBuilt.builtTx, [sponsor.seedHex]);
  const createRes = await yaci.submitAndWait(signedCreate.signedTxHex, createBuilt.txHash);

  const poolUtxos = (await yaci.adapter.getUtxosAtAddress(script.scriptAddress)).map(toCoreUtxo);
  const poolUtxo = poolUtxos.find((u) => u.txHash === createRes.txId);
  if (!poolUtxo) {
    throw new Error(`Rewards pool UTxO not found at ${script.scriptAddress}`);
  }

  const eventId = randomBytes(32).toString('hex');
  const attExpiry = (nowMs + 90_000n).toString();
  const att = signAttestation(
    {
      genesis: yaci.genesisHash,
      poolId: script.poolId,
      event: eventId,
      key: recipient.keyHash,
      q: '4000000',
      expiry: attExpiry,
    },
    attestor.privateKeyHex
  );

  const recUtxos = (await yaci.adapter.getUtxosAtAddress(recipient.address))
    .map(toCoreUtxo)
    .sort((a, b) => Number(b.value.lovelace - a.value.lovelace));
  const recFee = recUtxos[0];
  const recCollat = recUtxos[1];

  const tipTimeNow = yaci.nowTipTimeMs();
  const redeemBuilt = await buildRedeemTx({
    script,
    currentPool: createBuilt.pool,
    poolUtxo,
    attestation: {
      event: eventId,
      key: recipient.keyHash,
      q: '4000000',
      expiry: attExpiry,
      signature: att.signature,
    },
    feeUtxos: [recFee],
    collateralUtxo: recCollat,
    changeAddress: recipient.address,
    validFromMs: tipTimeNow - 2000,
    validUntilMs: tipTimeNow + 30_000,
    txOptions,
  });
  yaci.recordConsumedFromTx([poolUtxo, recFee]);
  const signedRedeem = await signBuiltRewardsTx(redeemBuilt.builtTx, [recipient.seedHex]);
  await yaci.submitAndWait(signedRedeem.signedTxHex, redeemBuilt.txHash);

  const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
    sponsor.address,
    recipient.address,
    script.scriptAddress,
  ]);
  const point = await yaci.latestPoint();
  const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

  return {
    group: 'S2',
    gate: 'M11',
    owner: 'W08',
    caseIds: ctx.caseIds,
    txIds: yaci.txIds,
    consumedRefs,
    beforeUtxos,
    afterUtxos,
    units: { lovelace: totalOutLovelace },
    point,
    witnessed: true,
    notes: `Yaci S2 M11 verified v2/rewards CreatePool (${createBuilt.txHash}) and Redeem (${redeemBuilt.txHash})`,
  };
}
