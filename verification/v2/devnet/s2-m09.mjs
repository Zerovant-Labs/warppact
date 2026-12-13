import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADA_ASSET,
  buildVaultReferenceScriptUtxo,
  createAssetRegistry,
  createLiveCoreCodec,
  createLivePolicyEvaluator,
  createLiveSettlementEngine,
  createLiveVaultScriptRegistry,
} from '../../../off-chain/engine/src/v2/settlement/index.ts';
import { hashDatumCborHex } from '../../../off-chain/engine/src/v2/provider/index.ts';
import {
  advanceCanonicalBlock,
  createSqlitePgDriver,
  enrollOrg,
  recordJournalLegs,
  registerVault,
} from '../../../off-chain/org/src/base/index.ts';
import {
  createLiveTreasuryExecutionDeps,
  createTreasuryGatewayWiring,
  createTreasuryService,
} from '../../../off-chain/org/src/treasury/index.ts';
import {
  buildDeployScriptTx,
  buildRegisterGuardTx,
  loadCoreGuard,
} from '../../../on-chain/lib/v2/core/tx-builder.ts';
import { createYaciContext, generateEphemeralWallet, toCoreUtxo } from './yaci-helper.mjs';

const require = createRequire(import.meta.url);
const meshTx = require('@meshsdk/transaction');
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../..');

export async function runGate(ctx) {
  const yaci = await createYaciContext(ctx);
  const dir = mkdtempSync(join(tmpdir(), 'wp-yaci-m09-'));
  let db = null;

  try {
    const owner = generateEphemeralWallet(0);
    const delegate = generateEphemeralWallet(0);
    const holder = generateEphemeralWallet(0);
    const merchant = generateEphemeralWallet(0);

    await yaci.fundAndRecord(holder.address, 120);
    await yaci.fundAndRecord(owner.address, 100);
    await yaci.fundAndRecord(owner.address, 40);
    await yaci.fundAndRecord(owner.address, 10);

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
    const childDescriptor = scripts.deriveDescriptor({
      genesis32: yaci.genesisHash,
      seedRef: `${'07'.repeat(32)}#0`,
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

    db = createSqlitePgDriver({
      path: join(dir, 'org.sqlite'),
      migrationsDir: resolve(ROOT, 'off-chain/org/db'),
    });
    const ownerId = randomUUID();
    const enrolled = await enrollOrg(db, { name: 'Yaci M09 Org', network: yaci.genesis32 }, ownerId);
    const tenant = { org: enrolled.org, network: yaci.genesis32 };
    const scope = {
      network: yaci.genesis32,
      org: enrolled.org,
      account: descriptor.scriptHash,
      principal: randomUUID(),
    };

    const settlement = createLiveSettlementEngine({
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
        [{ ticker: 'ADA', network: 'devnet', genesisHash: yaci.genesisHash, asset: ADA_ASSET, decimals: 6, issuerRef: 'ada' }],
        'devnet',
        yaci.genesisHash
      ),
      referenceScriptUtxo: coreRefUtxo,
      defaultScope: scope,
      minConfirmations: 1n,
      clock: () => BigInt(yaci.nowTipTimeMs()),
    });

    const adaRule = {
      asset: ADA_ASSET,
      single: '20000000',
      total: '50000000',
      count: '10',
      windows: [],
      hours: [],
      approvalAbove: null,
      maxNetworkFee: '3000000',
      maxAttachment: '5000000',
      maxCollateral: '5000000',
    };
    const initialState = {
      version: '0',
      nonce: '0',
      owners: { threshold: '1', keys: [owner.keyHash] },
      recovery: null,
      paused: false,
      reserve: '8000000',
      balances: [{ asset: ADA_ASSET, principal: '50000000', accrued: '0' }],
      settings: {
        vaultRules: [adaRule],
        merchants: [{ id: 'bb'.repeat(32), addressData: merchant.addressHex, rules: [adaRule] }],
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

    const createBuilt = await settlement.engine.buildAction({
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
    const createWit = await settlement.engine.signDraft(createBuilt.draft, { role: 'owner', signer: owner.signer });
    const createTxId = await settlement.engine.submit(createBuilt.draft, createWit);

    const pepper = randomBytes(32);
    const cursorKey = randomBytes(32);
    await registerVault(db, tenant, ownerId, {
      account: descriptor.scriptHash,
      type: 'treasury',
      manifest: {
        address: descriptor.scriptAddressHex,
        version: '0',
        marker: '575032',
        ownerSetHash: descriptor.initialOwnersHash32,
        creationTx: createTxId,
        point: { slot: yaci.tip.point.slot, block: yaci.tip.point.block },
      },
    });
    await registerVault(db, tenant, ownerId, {
      account: childDescriptor.scriptHash,
      type: 'child',
      manifest: { address: childDescriptor.scriptAddressHex },
    });

    const curPoint = await yaci.latestPoint();
    await advanceCanonicalBlock(db, {
      network: yaci.genesis32,
      block: curPoint.block,
      parent: 'ff'.repeat(32),
      slot: curPoint.slot,
    });
    await recordJournalLegs(db, tenant, ownerId, [
      {
        account: descriptor.scriptHash,
        tx: createTxId,
        outputIndex: '0',
        asset: ADA_ASSET,
        leg: 'principal',
        block: curPoint.block,
        q: '50000000',
        direction: 'credit',
        category: 'fund',
      },
    ]);

    createTreasuryGatewayWiring({
      org: { db, pepper, cursorKey, clock: () => BigInt(yaci.nowTipTimeMs()) },
    });

    const allocateDatumHex = await settlement.core.encode(initialState);
    const allocateDatumHash = hashDatumCborHex(allocateDatumHex);
    const allocOwnerUtxos = await pickOwnerUtxos();
    let allocNowMs = BigInt(yaci.nowTipTimeMs());

    const { deps } = createLiveTreasuryExecutionDeps({
      settlement,
      independentObserver: {
        read: (s) => settlement.engine.read(s),
        observe: (txId, s) => settlement.engine.observe(txId, s),
      },
      allocate: {
        scope,
        resolveBuildContext: async () => ({
          feeUtxos: allocOwnerUtxos.slice(0, -1),
          collateralUtxo: allocOwnerUtxos.at(-1),
          changeAddress: owner.address,
          signerKeyHashes: [owner.keyHash],
          referenceScriptUtxo: coreRefUtxo,
          allocateDatumInlineHex: allocateDatumHex,
          nowMs: allocNowMs,
        }),
      },
      clock: () => BigInt(yaci.nowTipTimeMs()),
      scopePrincipal: scope.principal,
    });

    const treasuryService = createTreasuryService({
      db,
      cursorKey,
      clock: () => BigInt(yaci.nowTipTimeMs()),
      executionDeps: deps,
    });
    await treasuryService.upsertDepartment(tenant, ownerId, {
      id: 'dept-ops',
      name: 'Ops',
      costCenter: 'CC-OPS',
      account: childDescriptor.scriptHash,
      parentAccount: descriptor.scriptHash,
    });
    await treasuryService.upsertBudgetPool(tenant, ownerId, {
      id: 'pool-ops-ada',
      account: descriptor.scriptHash,
      departmentId: 'dept-ops',
      asset: ADA_ASSET,
      allocatedCap: '30000000',
    });

    const allocKey = randomUUID();
    const reserved = await treasuryService.requestAllocation(tenant, ownerId, descriptor.scriptHash, {
      idempotencyKey: allocKey,
      child: childDescriptor.scriptHash,
      targetAddress: childDescriptor.scriptAddressHex,
      datumHash: allocateDatumHash,
      asset: ADA_ASSET,
      q: '10000000',
      departmentId: 'dept-ops',
      poolId: 'pool-ops-ada',
    });
    let submittedAlloc = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      await yaci.adapter.getTip();
      allocNowMs = BigInt(yaci.nowTipTimeMs());
      const readLive = await settlement.engine.read(scope);
      const allocDraft = await deps.allocateBuilder.buildAllocate(
        readLive,
        {
          name: 'Allocate',
          targetAddress: reserved.allocation.targetAddress,
          datumHash: reserved.allocation.datumHash,
          asset: ADA_ASSET,
          q: '10000000',
        },
        childDescriptor.scriptHash
      );
      const allocWit = await settlement.engine.signDraft(allocDraft, { role: 'owner', signer: owner.signer });
      try {
        submittedAlloc = await treasuryService.submitAllocation(
          tenant,
          ownerId,
          descriptor.scriptHash,
          allocKey,
          allocWit
        );
        for (const inp of allocDraft.inputs ?? []) yaci.consumedSet.add(inp.ref);
        break;
      } catch (err) {
        const msg = String(err?.message ?? err);
        if (attempt < 4 && msg.includes('Witness bodyHash does not match')) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        throw err;
      }
    }
    if (!submittedAlloc || submittedAlloc.status !== 'submitted') {
      throw new Error(`Unexpected allocation status: ${submittedAlloc?.status}`);
    }

    const rec = await treasuryService.reconcileTreasury(tenant, ownerId, descriptor.scriptHash);
    if (!rec.internalAudit.balanced) {
      throw new Error('Treasury internal audit was not balanced');
    }

    // Close parent vault cleanly
    const readClose = await settlement.engine.read(scope);
    const closeBuilt = await settlement.engine.buildAction({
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
    const closeWit = await settlement.engine.signDraft(closeBuilt.draft, { role: 'owner', signer: owner.signer });
    await settlement.engine.submit(closeBuilt.draft, closeWit);

    const { beforeUtxos, afterUtxos, consumedRefs } = await yaci.snapshotBeforeAndAfter([
      holder.address,
      owner.address,
      descriptor.scriptAddress,
      childDescriptor.scriptAddress,
    ]);
    const point = await yaci.latestPoint();
    const totalOutLovelace = afterUtxos.reduce((acc, u) => acc + BigInt(u.lovelace), 0n).toString();

    return {
      group: 'S2',
      gate: 'M09',
      owner: 'W06',
      caseIds: ctx.caseIds,
      txIds: yaci.txIds,
      consumedRefs,
      beforeUtxos,
      afterUtxos,
      units: { lovelace: totalOutLovelace },
      point,
      witnessed: true,
      notes: `Yaci S2 M09 verified Treasury Allocate (${submittedAlloc.tx}), reconciliation, and owner Close`,
    };
  } finally {
    await db?.close?.().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}
