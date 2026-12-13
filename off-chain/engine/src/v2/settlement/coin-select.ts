import { toUtxo, type Utxo } from '@meshsdk/transaction';
import type { ProviderProtocolParameters, ProviderUtxo } from '../provider/index.ts';
import {
  MAX_UINT63,
  assetUnit,
  isAdaAsset,
  measureOutputMinAda,
  normalizeAsset,
  parsePositiveUint63,
  parseUint63,
  type Asset,
} from './accounting.ts';
import { parseAddress, requirePaymentKeyAddress } from './address.ts';
import { SettlementError } from './errors.ts';

export const DEFAULT_MAX_INPUTS = 64;

export type CollateralSelectionResult = {
  readonly input: ProviderUtxo;
  readonly meshUtxo: Utxo;
  readonly lovelace: bigint;
  readonly requiredCollateral: bigint;
  readonly collateralAtRisk: bigint;
  readonly returnLovelace: bigint;
  readonly hasReturn: boolean;
};

export type CoinSelectionResult = {
  readonly selected: readonly ProviderUtxo[];
  readonly meshUtxos: readonly Utxo[];
  readonly totalLovelace: bigint;
  readonly totalTargetAsset: bigint;
  readonly changeLovelace: bigint;
  readonly changeAssets: Readonly<Record<string, bigint>>;
};

export function toSettlementMeshUtxo(utxo: ProviderUtxo): Utxo {
  const addr = parseAddress(utxo.address, 0).bech32;
  const value: Record<string, bigint> = {
    lovelace: parseUint63(utxo.lovelace, 'utxo.lovelace'),
  };
  for (const [unit, qty] of Object.entries(utxo.assets)) {
    const q = parsePositiveUint63(qty, `utxo.assets[${unit}]`);
    const compact = unit.includes('.') ? unit.replace('.', '') : unit;
    value[compact] = (value[compact] ?? 0n) + q;
  }
  return toUtxo({
    txHash: utxo.txHash,
    outputIndex: utxo.outputIndex,
    address: addr,
    value: value as { lovelace: bigint; [unit: string]: bigint },
    ...(utxo.inlineDatumHex
      ? { datum: { type: 'inline' as const, data: { type: 'CBOR' as const, content: utxo.inlineDatumHex } } }
      : utxo.datumHash
        ? { datum: { type: 'hash' as const, hash: utxo.datumHash } }
        : {}),
  });
}

function isPlainAdaKeyUtxo(utxo: ProviderUtxo, expectedSignerKeyHash: string): boolean {
  if (
    utxo.inlineDatumHex !== null ||
    utxo.datumHash !== null ||
    utxo.referenceScriptHash !== null ||
    Object.keys(utxo.assets).length > 0
  ) {
    return false;
  }
  try {
    return requirePaymentKeyAddress(utxo.address, 0) === expectedSignerKeyHash;
  } catch {
    return false;
  }
}

function isCleanKeyUtxo(utxo: ProviderUtxo, expectedSignerKeyHash: string): boolean {
  if (
    utxo.inlineDatumHex !== null ||
    utxo.datumHash !== null ||
    utxo.referenceScriptHash !== null
  ) {
    return false;
  }
  try {
    return requirePaymentKeyAddress(utxo.address, 0) === expectedSignerKeyHash;
  } catch {
    return false;
  }
}

export function validateExternalPlainInputs(
  inputs: readonly ProviderUtxo[],
  expectedSignerKeyHash: string,
  excludedRefs: ReadonlySet<string> = new Set()
): readonly ProviderUtxo[] {
  const seen = new Set<string>();
  for (const u of inputs) {
    if (seen.has(u.ref)) {
      throw new SettlementError('INVALID', 'COIN_SELECTION_FAILED', `Duplicate input ref ${u.ref}`);
    }
    if (excludedRefs.has(u.ref)) {
      throw new SettlementError(
        'POLICY',
        'COLLATERAL_SEPARATION_FAILED',
        `External input ${u.ref} collides with excluded or collateral UTxO`
      );
    }
    if (!isPlainAdaKeyUtxo(u, expectedSignerKeyHash)) {
      throw new SettlementError(
        'POLICY',
        'ROLE_BOUNDARY_VIOLATION',
        `External fee/collateral input ${u.ref} must be plain ADA controlled by required signer`
      );
    }
    parsePositiveUint63(u.lovelace, `utxo(${u.ref}).lovelace`);
    seen.add(u.ref);
  }
  return inputs;
}

export function computeRequiredCollateral(fee: bigint, collateralPercent: number): bigint {
  if (fee < 0n || !Number.isSafeInteger(collateralPercent) || collateralPercent <= 0) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Invalid fee or collateralPercent');
  }
  return (fee * BigInt(collateralPercent) + 99n) / 100n;
}

export function evaluateCollateralSelection(
  collateralUtxo: ProviderUtxo,
  signerKeyHash: string,
  changeAddress: string,
  fee: bigint,
  params: Pick<ProviderProtocolParameters, 'collateralPercent' | 'coinsPerUtxoSize'>,
  maxCollateral: bigint,
  excludedRefs: ReadonlySet<string> = new Set()
): CollateralSelectionResult {
  if (excludedRefs.has(collateralUtxo.ref)) {
    throw new SettlementError(
      'POLICY',
      'COLLATERAL_SEPARATION_FAILED',
      'Collateral input must be disjoint from spent inputs'
    );
  }
  if (!isPlainAdaKeyUtxo(collateralUtxo, signerKeyHash)) {
    throw new SettlementError(
      'POLICY',
      'COLLATERAL_SEPARATION_FAILED',
      'Collateral input must be plain ADA controlled by required signer'
    );
  }
  const changeKey = requirePaymentKeyAddress(changeAddress, 0);
  if (changeKey !== signerKeyHash) {
    throw new SettlementError(
      'POLICY',
      'ROLE_BOUNDARY_VIOLATION',
      'Collateral return address must be controlled by required signer'
    );
  }
  const lovelace = parsePositiveUint63(collateralUtxo.lovelace, 'collateral.lovelace');
  const requiredCollateral = computeRequiredCollateral(fee, params.collateralPercent);
  if (lovelace < requiredCollateral) {
    throw new SettlementError(
      'POLICY',
      'INSUFFICIENT_COLLATERAL',
      `Collateral ${lovelace} is below required ${requiredCollateral}`
    );
  }
  const remainder = lovelace - requiredCollateral;
  let hasReturn = false;
  let returnLovelace = 0n;
  let collateralAtRisk = lovelace;
  if (remainder > 0n) {
    const minReturn = measureOutputMinAda(
      changeAddress,
      { lovelace: remainder },
      BigInt(params.coinsPerUtxoSize)
    );
    if (remainder >= minReturn) {
      hasReturn = true;
      returnLovelace = remainder;
      collateralAtRisk = requiredCollateral;
    }
  }
  if (collateralAtRisk > maxCollateral) {
    throw new SettlementError(
      'POLICY',
      'COLLATERAL_CEILING_EXCEEDED',
      `Effective collateral risk ${collateralAtRisk} exceeds maxCollateral ${maxCollateral}`
    );
  }
  return {
    input: collateralUtxo,
    meshUtxo: toSettlementMeshUtxo(collateralUtxo),
    lovelace,
    requiredCollateral,
    collateralAtRisk,
    returnLovelace,
    hasReturn,
  };
}

function sortPlainLargestFirst(a: ProviderUtxo, b: ProviderUtxo): number {
  const la = BigInt(a.lovelace);
  const lb = BigInt(b.lovelace);
  if (la !== lb) return la > lb ? -1 : 1;
  return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
}

export function selectPlainAdaInputs(options: {
  readonly candidates: readonly ProviderUtxo[];
  readonly signerKeyHash: string;
  readonly changeAddress: string;
  readonly requiredLovelace: bigint;
  readonly coinsPerUtxoSize: bigint | number;
  readonly excludedRefs?: ReadonlySet<string>;
  readonly maxInputs?: number;
}): CoinSelectionResult {
  const excluded = options.excludedRefs ?? new Set<string>();
  const maxInputs = options.maxInputs ?? DEFAULT_MAX_INPUTS;
  if (options.requiredLovelace < 0n || options.requiredLovelace > MAX_UINT63) {
    throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Invalid requiredLovelace');
  }
  if (requirePaymentKeyAddress(options.changeAddress, 0) !== options.signerKeyHash) {
    throw new SettlementError('POLICY', 'ROLE_BOUNDARY_VIOLATION', 'Change address must belong to signer');
  }

  const seen = new Set<string>();
  const eligible: ProviderUtxo[] = [];
  for (const u of options.candidates) {
    if (seen.has(u.ref) || excluded.has(u.ref)) continue;
    seen.add(u.ref);
    if (isPlainAdaKeyUtxo(u, options.signerKeyHash) && BigInt(u.lovelace) > 0n) {
      eligible.push(u);
    }
  }
  eligible.sort(sortPlainLargestFirst);

  const selected: ProviderUtxo[] = [];
  let total = 0n;
  for (const u of eligible) {
    if (selected.length >= maxInputs) break;
    selected.push(u);
    total += BigInt(u.lovelace);
    if (total < options.requiredLovelace) {
      continue;
    }
    const change = total - options.requiredLovelace;
    if (change === 0n) {
      return {
        selected,
        meshUtxos: selected.map(toSettlementMeshUtxo),
        totalLovelace: total,
        totalTargetAsset: 0n,
        changeLovelace: 0n,
        changeAssets: {},
      };
    }
    const minChange = measureOutputMinAda(
      options.changeAddress,
      { lovelace: change },
      options.coinsPerUtxoSize
    );
    if (change >= minChange) {
      return {
        selected,
        meshUtxos: selected.map(toSettlementMeshUtxo),
        totalLovelace: total,
        totalTargetAsset: 0n,
        changeLovelace: change,
        changeAssets: {},
      };
    }
  }

  throw new SettlementError(
    'POLICY',
    total < options.requiredLovelace ? 'COIN_SELECTION_FAILED' : 'MIN_ADA_VIOLATION',
    total < options.requiredLovelace
      ? `Insufficient plain ADA inputs: need ${options.requiredLovelace}, available ${total}`
      : 'Remaining ADA change is below output minimum ADA'
  );
}

export function selectFundingInputs(options: {
  readonly candidates: readonly ProviderUtxo[];
  readonly signerKeyHash: string;
  readonly changeAddress: string;
  readonly asset: Asset;
  readonly assetQuantity: bigint;
  readonly extraLovelaceNeeded: bigint;
  readonly coinsPerUtxoSize: bigint | number;
  readonly excludedRefs?: ReadonlySet<string>;
  readonly maxInputs?: number;
}): CoinSelectionResult {
  const norm = normalizeAsset(options.asset);
  const q = parseUint63(options.assetQuantity, 'assetQuantity');
  const extraAda = parseUint63(options.extraLovelaceNeeded, 'extraLovelaceNeeded');
  if (isAdaAsset(norm)) {
    const totalNeeded = q + extraAda;
    if (totalNeeded > MAX_UINT63) {
      throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Total ADA funding overflow');
    }
    return selectPlainAdaInputs({
      candidates: options.candidates,
      signerKeyHash: options.signerKeyHash,
      changeAddress: options.changeAddress,
      requiredLovelace: totalNeeded,
      coinsPerUtxoSize: options.coinsPerUtxoSize,
      excludedRefs: options.excludedRefs,
      maxInputs: options.maxInputs,
    });
  }

  const excluded = options.excludedRefs ?? new Set<string>();
  const maxInputs = options.maxInputs ?? DEFAULT_MAX_INPUTS;
  if (requirePaymentKeyAddress(options.changeAddress, 0) !== options.signerKeyHash) {
    throw new SettlementError('POLICY', 'ROLE_BOUNDARY_VIOLATION', 'Change address must belong to signer');
  }
  const targetUnit = assetUnit(norm);
  const seen = new Set<string>();
  const tokenUtxos: ProviderUtxo[] = [];
  const plainUtxos: ProviderUtxo[] = [];

  for (const u of options.candidates) {
    if (seen.has(u.ref) || excluded.has(u.ref)) continue;
    seen.add(u.ref);
    if (!isCleanKeyUtxo(u, options.signerKeyHash)) continue;
    const assetKeys = Object.keys(u.assets);
    if (assetKeys.length === 0 && BigInt(u.lovelace) > 0n) {
      plainUtxos.push(u);
    } else if (Object.hasOwn(u.assets, targetUnit) && BigInt(u.assets[targetUnit]) > 0n) {
      tokenUtxos.push(u);
    }
  }

  tokenUtxos.sort((a, b) => {
    const pureA = Object.keys(a.assets).length === 1 ? 0 : 1;
    const pureB = Object.keys(b.assets).length === 1 ? 0 : 1;
    if (pureA !== pureB) return pureA - pureB;
    const qa = BigInt(a.assets[targetUnit]);
    const qb = BigInt(b.assets[targetUnit]);
    if (qa !== qb) return qa > qb ? -1 : 1;
    return sortPlainLargestFirst(a, b);
  });
  plainUtxos.sort(sortPlainLargestFirst);

  const selected: ProviderUtxo[] = [];
  let totalLovelace = 0n;
  let totalTarget = 0n;
  const assetTotals: Record<string, bigint> = {};

  const addUtxo = (u: ProviderUtxo): void => {
    selected.push(u);
    totalLovelace += parseUint63(u.lovelace, `utxo(${u.ref}).lovelace`);
    for (const [unit, rawQty] of Object.entries(u.assets)) {
      const qty = parsePositiveUint63(rawQty, `utxo(${u.ref}).assets[${unit}]`);
      assetTotals[unit] = (assetTotals[unit] ?? 0n) + qty;
      if (unit === targetUnit) {
        totalTarget += qty;
      }
    }
  };

  for (const u of tokenUtxos) {
    if (selected.length >= maxInputs || totalTarget >= q) break;
    addUtxo(u);
  }
  if (totalTarget < q) {
    throw new SettlementError(
      'POLICY',
      'COIN_SELECTION_FAILED',
      `Insufficient ${targetUnit} balance: need ${q}, available ${totalTarget}`
    );
  }

  const buildChangeAssets = (): Record<string, bigint> => {
    const out: Record<string, bigint> = {};
    for (const [unit, qty] of Object.entries(assetTotals)) {
      const rem = unit === targetUnit ? qty - q : qty;
      if (rem > 0n) {
        out[unit] = rem;
      }
    }
    return out;
  };

  const checkSatisfied = (): { ok: boolean; changeLovelace: bigint; changeAssets: Record<string, bigint> } => {
    const changeAssets = buildChangeAssets();
    const hasLeftoverAssets = Object.keys(changeAssets).length > 0;
    const remAda = totalLovelace - extraAda;
    if (remAda < 0n) {
      return { ok: false, changeLovelace: 0n, changeAssets };
    }
    if (!hasLeftoverAssets && remAda === 0n) {
      return { ok: true, changeLovelace: 0n, changeAssets };
    }
    if (!hasLeftoverAssets && remAda > 0n) {
      const minAda = measureOutputMinAda(options.changeAddress, { lovelace: remAda }, options.coinsPerUtxoSize);
      return { ok: remAda >= minAda, changeLovelace: remAda, changeAssets };
    }
    const minTokenChangeAda = measureOutputMinAda(
      options.changeAddress,
      { lovelace: remAda, ...changeAssets },
      options.coinsPerUtxoSize
    );
    return { ok: remAda >= minTokenChangeAda, changeLovelace: remAda, changeAssets };
  };

  let state = checkSatisfied();
  for (const u of plainUtxos) {
    if (state.ok || selected.length >= maxInputs) break;
    addUtxo(u);
    state = checkSatisfied();
  }

  if (!state.ok) {
    throw new SettlementError(
      'POLICY',
      totalLovelace < extraAda ? 'COIN_SELECTION_FAILED' : 'MIN_ADA_VIOLATION',
      'Selected funding inputs cannot satisfy fee and native-asset change minimum ADA'
    );
  }

  return {
    selected,
    meshUtxos: selected.map(toSettlementMeshUtxo),
    totalLovelace,
    totalTargetAsset: totalTarget,
    changeLovelace: state.changeLovelace,
    changeAssets: state.changeAssets,
  };
}
