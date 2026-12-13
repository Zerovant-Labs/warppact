import type { Scope } from '@warppact/contracts-v2';
import { applyCoreBlueprintParams } from '../../../../on-chain/lib/v2/core/tx-builder.ts';
import type {
  ProviderAdapter,
  ProviderUtxo,
  createDualObserverProvider,
} from '../../../engine/src/v2/provider/index.ts';
import { MARKER_ASSET_NAME_HEX } from '../../../engine/src/v2/settlement/accounting.ts';
import { addressBech32ToHex } from '../../../engine/src/v2/settlement/address.ts';
import {
  SettlementError,
  createLiveVaultScriptRegistry,
  verifyVaultScriptDescriptor,
  type LiveVaultScriptRegistry,
  type VaultScriptDescriptor,
} from '../../../engine/src/v2/settlement/index.ts';
import type { DbAdapter } from '../../../org/src/base/index.ts';

const HEX64_RE = /^[0-9a-f]{64}$/;
const OUTREF_RE = /^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$/;

export type DbVaultScriptRegistryOptions = {
  readonly db: DbAdapter;
  readonly expectedGenesisHash: string;
  readonly expectedGenesisDigest: string;
  readonly network: 'preprod' | 'devnet';
  readonly dual?: ReturnType<typeof createDualObserverProvider> | null;
  readonly provider?: ProviderAdapter;
  readonly plutusJsonPath?: string;
  readonly clock?: () => bigint;
};

type ParsedVaultManifest = {
  readonly seedRef: string;
  readonly genesis32: string;
  readonly initialOwnersHash32: string;
  readonly referenceScriptRef: string;
};

function parseLiveVaultManifest(raw: unknown): ParsedVaultManifest {
  let obj: Record<string, unknown>;
  if (typeof raw === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest contains invalid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest must be a JSON object');
    }
    obj = parsed as Record<string, unknown>;
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else {
    throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest missing from organization store');
  }

  const readField = (key: 'seedRef' | 'genesis32' | 'initialOwnersHash32' | 'referenceScriptRef'): string => {
    const val = obj[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Vault manifest missing required field: ${key}`);
    }
    return val.trim().toLowerCase();
  };

  const seedRef = readField('seedRef');
  const genesis32 = readField('genesis32');
  const initialOwnersHash32 = readField('initialOwnersHash32');
  const referenceScriptRef = readField('referenceScriptRef');

  if (!OUTREF_RE.test(seedRef)) {
    throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest field seedRef must be txHash#index');
  }
  if (!HEX64_RE.test(genesis32)) {
    throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest field genesis32 must be 64-hex');
  }
  if (!HEX64_RE.test(initialOwnersHash32)) {
    throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest field initialOwnersHash32 must be 64-hex');
  }
  if (!OUTREF_RE.test(referenceScriptRef)) {
    throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', 'Vault manifest field referenceScriptRef must be txHash#index');
  }

  return {
    seedRef,
    genesis32,
    initialOwnersHash32,
    referenceScriptRef,
  };
}

export function createDbVaultScriptRegistry(options: DbVaultScriptRegistryOptions): LiveVaultScriptRegistry {
  const base = createLiveVaultScriptRegistry({
    plutusJsonPath: options.plutusJsonPath,
    method: 'mesh-cst',
    verifyParity: false,
  });
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const byAccountRef = new Map<string, string>();

  async function resolveReferenceUtxo(ref: string): Promise<ProviderUtxo> {
    const utxos = options.dual
      ? await options.dual.resolveVerifiedUtxos([ref], { strictWrite: true, nowMs: clock() })
      : options.provider
        ? await options.provider.resolveUtxos([ref])
        : (() => {
            throw new SettlementError('UNKNOWN', 'PROVIDER_UNAVAILABLE', 'No provider configured to resolve vault reference script');
          })();
    if (utxos.length !== 1 || utxos[0].ref !== ref) {
      throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Vault reference script UTxO ${ref} not found on chain`);
    }
    return utxos[0];
  }

  return {
    deriveDescriptor: base.deriveDescriptor,
    register: base.register,
    setReferenceScriptUtxo: base.setReferenceScriptUtxo,
    setGuardReferenceScriptUtxo: base.setGuardReferenceScriptUtxo,
    resolveCreateScript: base.resolveCreateScript,

    async resolveVaultScript(scope: Scope): Promise<VaultScriptDescriptor> {
      if (scope.network !== options.expectedGenesisDigest) {
        throw new SettlementError(
          'SCOPE',
          'NETWORK_MISMATCH',
          `Vault scope network ${scope.network} differs from runtime ${options.expectedGenesisDigest}`,
        );
      }

      const row = await options.db.withTenantTx({ org: scope.org, network: scope.network }, (tx) =>
        tx.queryOne<{ readonly manifest: string | Record<string, unknown> }>(
          `SELECT manifest FROM vault WHERE org_id = $1 AND network = $2 AND account = $3`,
          [scope.org, scope.network, scope.account],
        ),
      );
      if (!row) {
        throw new SettlementError('ABSENT', 'VAULT_NOT_FOUND', `Vault ${scope.account} not registered in organization DB`);
      }

      const manifest = parseLiveVaultManifest(row.manifest);
      if (manifest.genesis32 !== options.expectedGenesisHash) {
        throw new SettlementError(
          'SCOPE',
          'GENESIS_MISMATCH',
          `Vault manifest genesis32 ${manifest.genesis32} differs from runtime ${options.expectedGenesisHash}`,
        );
      }

      const applied = applyCoreBlueprintParams(
        {
          genesis32: manifest.genesis32,
          seed: manifest.seedRef,
          initialOwnersHash32: manifest.initialOwnersHash32,
        },
        {
          plutusJsonPath: options.plutusJsonPath,
          method: 'mesh-cst',
          verifyParity: false,
          network: options.network === 'preprod' ? 'preprod' : 'preview',
        },
      );

      if (applied.scriptHash !== scope.account) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          `Derived vault scriptHash ${applied.scriptHash} mismatches account ${scope.account}`,
        );
      }

      let cached: VaultScriptDescriptor | null = null;
      if (byAccountRef.get(scope.account) === manifest.referenceScriptRef) {
        try {
          cached = await base.resolveVaultScript(scope);
        } catch {
          cached = null;
        }
      }
      if (cached?.referenceScriptUtxo?.ref === manifest.referenceScriptRef) {
        return cached;
      }

      const referenceScriptUtxo = await resolveReferenceUtxo(manifest.referenceScriptRef);
      if (referenceScriptUtxo.referenceScriptHash !== applied.scriptHash) {
        throw new SettlementError(
          'POLICY',
          'SCRIPT_IDENTITY_MISMATCH',
          `Reference script UTxO ${manifest.referenceScriptRef} hash mismatches vault ${applied.scriptHash}`,
        );
      }

      const descriptor = verifyVaultScriptDescriptor(
        {
          account: applied.scriptHash,
          scriptHash: applied.scriptHash,
          scriptAddress: applied.enterpriseAddress,
          scriptAddressHex: addressBech32ToHex(applied.enterpriseAddress),
          markerAssetNameHex: MARKER_ASSET_NAME_HEX,
          code: applied.compiledCode,
          version: 'V3',
          genesis32: manifest.genesis32,
          seedRef: manifest.seedRef,
          initialOwnersHash32: manifest.initialOwnersHash32,
          referenceScriptUtxo,
          settingsGuard: {
            scriptHash: applied.guard.scriptHash,
            code: applied.guard.compiledCode,
            version: 'V3',
          },
        },
        scope.account,
        options.expectedGenesisHash,
      );

      base.register(descriptor);
      byAccountRef.set(scope.account, manifest.referenceScriptRef);
      return await base.resolveVaultScript(scope);
    },
  };
}
