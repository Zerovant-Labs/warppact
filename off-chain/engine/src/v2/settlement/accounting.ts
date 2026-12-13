import { amount as parseAmount, asset as parseAsset } from '@warppact/contracts-v2';
import type { Action, State } from '@warppact/contracts-v2';
import { output, minCoin } from '@meshsdk/transaction';
import type { ProviderUtxo } from '../provider/index.ts';
import { enterpriseKeyAddress, parseAddress } from './address.ts';
import { SettlementError } from './errors.ts';

export const MAX_UINT63 = 9223372036854775807n;
export const MAX_FEE_BPS = 100n;
export const MAX_PAY_INTERVAL_MS = 120_000n;
export const MARKER_ASSET_NAME_HEX = '575032';

export type Asset = State['balances'][number]['asset'];
export type Balance = State['balances'][number];

export const ADA_ASSET: Asset = Object.freeze({ policy: '', name: '' });

const HEX_64_RE = /^[0-9a-f]{64}$/;
const HEX_56_RE = /^[0-9a-f]{56}$/;
const INTEGER_STR_RE = /^(0|[1-9][0-9]{0,18})$/;

export function parseWireAmount(value: unknown, field = 'amount'): bigint {
  if (typeof value !== 'string') {
    throw new SettlementError(
      'INVALID',
      'INVALID_INTEGER',
      `Expected canonical integer string for ${field}`
    );
  }
  try {
    return BigInt(parseAmount(value));
  } catch {
    throw new SettlementError(
      'INVALID',
      'INTEGER_OVERFLOW',
      `Invalid or out-of-range uint63 integer for ${field}`
    );
  }
}

export function parseUint63(value: string | bigint, field = 'amount'): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n || value > MAX_UINT63) {
      throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', `uint63 out of range for ${field}`);
    }
    return value;
  }
  return parseWireAmount(value, field);
}

export function parsePositiveUint63(value: string | bigint, field = 'amount'): bigint {
  const n = parseUint63(value, field);
  if (n <= 0n) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', `${field} must be positive`);
  }
  return n;
}

export function formatUint63(value: bigint, field = 'amount'): string {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_UINT63) {
    throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', `uint63 out of range for ${field}`);
  }
  const text = value.toString();
  if (!INTEGER_STR_RE.test(text)) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', `Non-canonical uint63 output for ${field}`);
  }
  return text;
}

export function normalizeAsset(input: unknown): Asset {
  try {
    return parseAsset(input);
  } catch {
    throw new SettlementError('INVALID', 'INVALID_ASSET', 'Invalid asset policy/name encoding');
  }
}

export function isAdaAsset(a: Asset): boolean {
  return a.policy === '' && a.name === '';
}

export function assetEqual(a: Asset, b: Asset): boolean {
  return a.policy === b.policy && a.name === b.name;
}

export function compareAsset(a: Asset, b: Asset): number {
  const pa = Buffer.from(a.policy, 'hex');
  const pb = Buffer.from(b.policy, 'hex');
  const p = Buffer.compare(pa, pb);
  if (p !== 0) return p;
  return Buffer.compare(Buffer.from(a.name, 'hex'), Buffer.from(b.name, 'hex'));
}

export function assetUnit(a: Asset): string {
  const checked = normalizeAsset(a);
  return isAdaAsset(checked) ? 'lovelace' : `${checked.policy}${checked.name}`;
}

export function assetDisplayUnit(a: Asset): string {
  const checked = normalizeAsset(a);
  return isAdaAsset(checked) ? 'lovelace' : `${checked.policy}.${checked.name}`;
}

export type RegisteredAsset = {
  readonly ticker: string;
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  readonly asset: Asset;
  readonly decimals: number;
  readonly issuerRef: string;
};

export interface AssetRegistry {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash: string;
  list(): readonly RegisteredAsset[];
  resolveByAsset(inputAsset: Asset, tickerHint?: string): RegisteredAsset;
  assertAssetRegistered(inputAsset: Asset, tickerHint?: string): RegisteredAsset;
}

export function createAssetRegistry(
  entries: readonly RegisteredAsset[],
  expectedNetwork: 'preprod' | 'devnet',
  expectedGenesisHash: string
): AssetRegistry {
  if (!HEX_64_RE.test(expectedGenesisHash)) {
    throw new SettlementError('INVALID', 'GENESIS_MISMATCH', 'Expected 32-byte genesisHash for asset registry');
  }
  const byUnit = new Map<string, RegisteredAsset>();
  const byTicker = new Map<string, RegisteredAsset>();

  const addEntry = (entry: RegisteredAsset): void => {
    if (entry.network !== expectedNetwork) {
      throw new SettlementError('SCOPE', 'NETWORK_MISMATCH', `Asset ${entry.ticker} network mismatch`);
    }
    if (entry.genesisHash !== expectedGenesisHash) {
      throw new SettlementError('SCOPE', 'GENESIS_MISMATCH', `Asset ${entry.ticker} genesis mismatch`);
    }
    if (!Number.isSafeInteger(entry.decimals) || entry.decimals < 0 || entry.decimals > 18) {
      throw new SettlementError('INVALID', 'INVALID_ASSET', `Invalid display decimals for ${entry.ticker}`);
    }
    if (typeof entry.ticker !== 'string' || entry.ticker.trim().length === 0) {
      throw new SettlementError('INVALID', 'INVALID_ASSET', 'Asset ticker must be non-empty');
    }
    if (typeof entry.issuerRef !== 'string' || entry.issuerRef.trim().length === 0) {
      throw new SettlementError('INVALID', 'INVALID_ASSET', `Asset ${entry.ticker} requires issuer evidence`);
    }
    const normAsset = normalizeAsset(entry.asset);
    const unit = assetUnit(normAsset);
    if (byUnit.has(unit)) {
      throw new SettlementError('CONFLICT', 'INVALID_ASSET', `Duplicate registered asset unit ${unit}`);
    }
    const tickerKey = entry.ticker.trim().toUpperCase();
    if (byTicker.has(tickerKey)) {
      throw new SettlementError('CONFLICT', 'INVALID_ASSET', `Duplicate asset ticker ${entry.ticker}`);
    }
    const frozen: RegisteredAsset = {
      ticker: entry.ticker.trim(),
      network: entry.network,
      genesisHash: entry.genesisHash,
      asset: normAsset,
      decimals: entry.decimals,
      issuerRef: entry.issuerRef.trim(),
    };
    byUnit.set(unit, frozen);
    byTicker.set(tickerKey, frozen);
  };

  for (const entry of entries) {
    addEntry(entry);
  }
  if (!byUnit.has('lovelace')) {
    addEntry({
      ticker: 'ADA',
      network: expectedNetwork,
      genesisHash: expectedGenesisHash,
      asset: ADA_ASSET,
      decimals: 6,
      issuerRef: 'cardano-native-ada',
    });
  }

  function resolveByAsset(inputAsset: Asset, tickerHint?: string): RegisteredAsset {
    const norm = normalizeAsset(inputAsset);
    const unit = assetUnit(norm);
    const found = byUnit.get(unit);
    if (!found) {
      if (tickerHint) {
        const byHint = byTicker.get(tickerHint.trim().toUpperCase());
        if (byHint) {
          throw new SettlementError(
            'POLICY',
            'SAME_TICKER_WRONG_BYTES',
            `Asset bytes ${assetDisplayUnit(norm)} do not match registered ${byHint.ticker} policy/name`
          );
        }
      }
      for (const reg of byUnit.values()) {
        if (!isAdaAsset(reg.asset) && (reg.asset.name === norm.name || reg.asset.policy === norm.policy)) {
          throw new SettlementError(
            'POLICY',
            'SAME_TICKER_WRONG_BYTES',
            `Asset bytes ${assetDisplayUnit(norm)} clash with ${reg.ticker} metadata without exact policy+name match`
          );
        }
      }
      throw new SettlementError(
        'POLICY',
        'UNREGISTERED_ASSET',
        `Asset ${assetDisplayUnit(norm)} is not registered on ${expectedNetwork}`
      );
    }
    if (tickerHint && found.ticker.toUpperCase() !== tickerHint.trim().toUpperCase()) {
      throw new SettlementError(
        'POLICY',
        'SAME_TICKER_WRONG_BYTES',
        `Registered asset ${found.ticker} does not match expected ticker ${tickerHint}`
      );
    }
    return found;
  }

  return {
    network: expectedNetwork,
    genesisHash: expectedGenesisHash,
    list: () => [...byUnit.values()],
    resolveByAsset,
    assertAssetRegistered: resolveByAsset,
  };
}

/** Display-only formatting; never used for financial state or ledger math. */
export function formatDisplayAmount(baseUnits: bigint, registered: RegisteredAsset): string {
  const q = parseUint63(baseUnits, 'displayAmount');
  if (registered.decimals === 0) {
    return q.toString();
  }
  const scale = 10n ** BigInt(registered.decimals);
  const whole = q / scale;
  const frac = (q % scale).toString().padStart(registered.decimals, '0');
  return `${whole.toString()}.${frac}`;
}

export function computeProtocolFee(
  qInput: string | bigint,
  bpsInput: string | bigint
): { readonly q: bigint; readonly fee: bigint; readonly debit: bigint } {
  const q = parsePositiveUint63(qInput, 'q');
  const bps = parseUint63(bpsInput, 'fee.bps');
  if (bps > MAX_FEE_BPS) {
    throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Fee bps exceeds 100 bps ceiling');
  }
  const fee = (q * bps) / 10_000n;
  const debit = q + fee;
  if (debit > MAX_UINT63) {
    throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Payment debit exceeds uint63');
  }
  return { q, fee, debit };
}

export type ExpectedVaultAssets = {
  readonly lovelace: bigint;
  readonly assets: Readonly<Record<string, bigint>>;
};

export function expectedVaultAssets(
  scriptHash: string,
  state: State,
  markerNameHex = MARKER_ASSET_NAME_HEX
): ExpectedVaultAssets {
  if (!HEX_56_RE.test(scriptHash)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Invalid 28-byte vault scriptHash');
  }
  let lovelace = parseUint63(state.reserve, 'state.reserve');
  const assets: Record<string, bigint> = {};
  const markerUnit = `${scriptHash}${markerNameHex}`;
  assets[markerUnit] = 1n;

  let sawAda = false;
  for (const b of state.balances) {
    const norm = normalizeAsset(b.asset);
    if (norm.policy === scriptHash) {
      throw new SettlementError(
        'POLICY',
        'SCRIPT_IDENTITY_MISMATCH',
        'Vault balances cannot track own marker policy'
      );
    }
    const principal = parseUint63(b.principal, 'balance.principal');
    const accrued = parseUint63(b.accrued, 'balance.accrued');
    const sum = principal + accrued;
    if (sum > MAX_UINT63) {
      throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Balance principal + accrued exceeds uint63');
    }
    if (isAdaAsset(norm)) {
      sawAda = true;
      lovelace += sum;
      if (lovelace > MAX_UINT63) {
        throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Total vault lovelace exceeds uint63');
      }
    } else if (sum > 0n) {
      const unit = assetUnit(norm);
      assets[unit] = (assets[unit] ?? 0n) + sum;
    }
  }
  if (!sawAda) {
    throw new SettlementError('POLICY', 'INSUFFICIENT_RESERVE', 'Vault state must include an ADA balance entry');
  }
  return { lovelace, assets };
}

export function verifyVaultUtxoValue(
  utxo: ProviderUtxo,
  scriptHash: string,
  state: State,
  markerNameHex = MARKER_ASSET_NAME_HEX
): ExpectedVaultAssets {
  const expected = expectedVaultAssets(scriptHash, state, markerNameHex);
  const actualLovelace = parseUint63(utxo.lovelace, 'utxo.lovelace');
  if (actualLovelace !== expected.lovelace) {
    throw new SettlementError(
      'POLICY',
      'CONSERVATION_VIOLATION',
      `Vault UTxO lovelace ${actualLovelace} differs from expected ${expected.lovelace}`
    );
  }
  const actualKeys = Object.keys(utxo.assets).sort();
  const expectedKeys = Object.keys(expected.assets).sort();
  if (actualKeys.length !== expectedKeys.length) {
    throw new SettlementError(
      'POLICY',
      'CONSERVATION_VIOLATION',
      'Vault UTxO contains unexpected or missing native assets'
    );
  }
  for (let i = 0; i < expectedKeys.length; i += 1) {
    const unit = expectedKeys[i];
    if (actualKeys[i] !== unit) {
      throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', `Unexpected native asset ${actualKeys[i]} in vault`);
    }
    const qty = parseUint63(utxo.assets[unit], `utxo.assets[${unit}]`);
    if (qty !== expected.assets[unit]) {
      throw new SettlementError(
        'POLICY',
        'CONSERVATION_VIOLATION',
        `Vault UTxO asset ${unit} quantity ${qty} differs from expected ${expected.assets[unit]}`
      );
    }
  }
  return expected;
}

export function availablePrincipal(state: State, targetAsset: Asset, pendingReserved = 0n): bigint {
  const norm = normalizeAsset(targetAsset);
  const reserved = parseUint63(pendingReserved, 'pendingReserved');
  const bal = state.balances.find(b => assetEqual(b.asset, norm));
  if (!bal) {
    return 0n;
  }
  const principal = parseUint63(bal.principal, 'balance.principal');
  return principal > reserved ? principal - reserved : 0n;
}

export type AssetAccountingSummary = {
  readonly asset: Asset;
  readonly principal: bigint;
  readonly accrued: bigint;
  readonly reserved: bigint;
  readonly available: bigint;
  readonly reserveExcluded: bigint;
};

export function summarizeVaultBalances(
  state: State,
  pendingByUnit: Readonly<Record<string, bigint>> = {}
): readonly AssetAccountingSummary[] {
  const reserve = parseUint63(state.reserve, 'state.reserve');
  return state.balances.map(b => {
    const unit = assetUnit(b.asset);
    const principal = parseUint63(b.principal, 'balance.principal');
    const accrued = parseUint63(b.accrued, 'balance.accrued');
    const reserved = parseUint63(pendingByUnit[unit] ?? 0n, `pending[${unit}]`);
    const available = principal > reserved ? principal - reserved : 0n;
    return {
      asset: b.asset,
      principal,
      accrued,
      reserved,
      available,
      reserveExcluded: isAdaAsset(b.asset) ? reserve : 0n,
    };
  });
}

export type EffectiveCostCeilings = {
  readonly maxNetworkFee: bigint;
  readonly maxAttachment: bigint;
  readonly maxCollateral: bigint;
  readonly approvalAbove: bigint | null;
};

function minBig(a: bigint, b: bigint): bigint {
  return a <= b ? a : b;
}

function minOptBig(a: bigint | null, b: bigint | null): bigint | null {
  if (a === null) return b;
  if (b === null) return a;
  return minBig(a, b);
}

export function effectivePayCeilings(
  state: State,
  grantId: string,
  merchantId: string,
  targetAsset: Asset
): EffectiveCostCeilings {
  const norm = normalizeAsset(targetAsset);
  const vr = state.settings.vaultRules.find(r => assetEqual(r.asset, norm));
  const grant = state.grants.find(g => g.id === grantId);
  const merchant = state.settings.merchants.find(m => m.id === merchantId);
  if (!vr || !grant || !merchant) {
    throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Missing vault rule, grant, or merchant');
  }
  const gr = grant.rules.find(r => assetEqual(r.asset, norm));
  const mr = merchant.rules.find(r => assetEqual(r.asset, norm));
  if (!gr || !mr) {
    throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Missing grant or merchant rule for asset');
  }
  return {
    maxNetworkFee: minBig(
      parseUint63(vr.maxNetworkFee, 'vr.maxNetworkFee'),
      minBig(parseUint63(gr.maxNetworkFee, 'gr.maxNetworkFee'), parseUint63(mr.maxNetworkFee, 'mr.maxNetworkFee'))
    ),
    maxAttachment: minBig(
      parseUint63(vr.maxAttachment, 'vr.maxAttachment'),
      minBig(parseUint63(gr.maxAttachment, 'gr.maxAttachment'), parseUint63(mr.maxAttachment, 'mr.maxAttachment'))
    ),
    maxCollateral: minBig(
      parseUint63(vr.maxCollateral, 'vr.maxCollateral'),
      minBig(parseUint63(gr.maxCollateral, 'gr.maxCollateral'), parseUint63(mr.maxCollateral, 'mr.maxCollateral'))
    ),
    approvalAbove: minOptBig(
      vr.approvalAbove === null ? null : parseUint63(vr.approvalAbove, 'vr.approvalAbove'),
      minOptBig(
        gr.approvalAbove === null ? null : parseUint63(gr.approvalAbove, 'gr.approvalAbove'),
        mr.approvalAbove === null ? null : parseUint63(mr.approvalAbove, 'mr.approvalAbove')
      )
    ),
  };
}

export function measureOutputMinAda(
  address: string,
  value: Readonly<Record<string, bigint>>,
  coinsPerUtxoSize: bigint | number,
  options: { readonly inlineDatumHex?: string | null; readonly datumHash?: string | null } = {}
): bigint {
  const coinsPerByte = Number(coinsPerUtxoSize);
  if (!Number.isSafeInteger(coinsPerByte) || coinsPerByte <= 0) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Invalid coinsPerUtxoSize protocol parameter');
  }
  const normalizedAddr = parseAddress(address, 0).bech32;
  const coin = value.lovelace && value.lovelace > 0n ? value.lovelace : 2_000_000n;
  const meshValue: Record<string, bigint> = { lovelace: coin };
  for (const [unit, qty] of Object.entries(value)) {
    if (unit !== 'lovelace' && qty > 0n) {
      meshValue[unit] = qty;
    }
  }
  const part = output({
    address: normalizedAddr,
    value: meshValue as { lovelace: bigint; [unit: string]: bigint },
    ...(options.inlineDatumHex
      ? { datum: { type: 'inline' as const, data: { type: 'CBOR' as const, content: options.inlineDatumHex } } }
      : options.datumHash
        ? { datum: { type: 'hash' as const, hash: options.datumHash } }
        : {}),
  });
  return minCoin(part, { coinsPerUtxoSize: coinsPerByte });
}

export function assertVaultReserveFloor(
  state: State,
  scriptAddress: string,
  scriptHash: string,
  coinsPerUtxoSize: bigint | number,
  inlineDatumHex: string,
  markerNameHex = MARKER_ASSET_NAME_HEX
): { readonly actualReserve: bigint; readonly minVaultAda: bigint } {
  const expected = expectedVaultAssets(scriptHash, state, markerNameHex);
  const actualReserve = parseUint63(state.reserve, 'state.reserve');
  const minVaultAda = measureOutputMinAda(scriptAddress, expected.assets, coinsPerUtxoSize, {
    inlineDatumHex,
  });
  if (actualReserve < minVaultAda) {
    throw new SettlementError(
      'POLICY',
      'INSUFFICIENT_RESERVE',
      `Vault reserve ${actualReserve} is below measured minimum ADA ${minVaultAda}`
    );
  }
  if (expected.lovelace < minVaultAda) {
    throw new SettlementError(
      'POLICY',
      'MIN_ADA_VIOLATION',
      `Vault UTxO lovelace ${expected.lovelace} is below measured minimum ADA ${minVaultAda}`
    );
  }
  return { actualReserve, minVaultAda };
}

export type DirectPayout = {
  readonly kind: 'merchant' | 'owner' | 'fee' | 'allocate';
  readonly addressHex: string;
  readonly addressBech32: string;
  readonly asset: Asset;
  readonly quantity: bigint;
  readonly datumHash?: string;
};

export type AccountingTransitionResult = {
  readonly nextBalances: readonly Balance[];
  readonly nextReserve: bigint;
  readonly feeAccrued: bigint;
  readonly sweptAmount: bigint;
  readonly payouts: readonly DirectPayout[];
};

function mergePayoutsToSameAddress(payouts: readonly DirectPayout[]): DirectPayout[] {
  const out: DirectPayout[] = [];
  for (const p of payouts) {
    const existing = out.find(
      item =>
        item.addressHex === p.addressHex &&
        assetEqual(item.asset, p.asset) &&
        item.datumHash === p.datumHash
    );
    if (existing) {
      const idx = out.indexOf(existing);
      out[idx] = { ...existing, quantity: existing.quantity + p.quantity };
    } else {
      out.push(p);
    }
  }
  return out;
}

export function computeAccountingTransition(
  prevState: State,
  action: Action,
  reserveIncrease: bigint = 0n
): AccountingTransitionResult {
  const prevReserve = parseUint63(prevState.reserve, 'state.reserve');
  if (reserveIncrease < 0n || reserveIncrease > MAX_UINT63) {
    throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Invalid reserveIncrease');
  }
  if (action.name !== 'Fund' && reserveIncrease !== 0n) {
    throw new SettlementError(
      'POLICY',
      'INSUFFICIENT_RESERVE',
      `Action ${action.name} cannot modify reserve directly`
    );
  }

  switch (action.name) {
    case 'Create': {
      for (const b of prevState.balances) {
        if (b.accrued !== '0') {
          throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Create requires zero initial accrued fees');
        }
      }
      return {
        nextBalances: prevState.balances.map(b => ({ ...b })),
        nextReserve: prevReserve,
        feeAccrued: 0n,
        sweptAmount: 0n,
        payouts: [],
      };
    }
    case 'Configure':
    case 'Rotate':
    case 'Start':
    case 'Cancel':
    case 'Finish': {
      return {
        nextBalances: prevState.balances.map(b => ({ ...b })),
        nextReserve: prevReserve,
        feeAccrued: 0n,
        sweptAmount: 0n,
        payouts: [],
      };
    }
    case 'Fund': {
      const norm = normalizeAsset(action.asset);
      const q = parsePositiveUint63(action.q, 'Fund.q');
      if (!isAdaAsset(norm) && reserveIncrease !== 0n) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_RESERVE', 'Non-ADA Fund cannot increase ADA reserve');
      }
      const nextReserve = prevReserve + reserveIncrease;
      if (nextReserve > MAX_UINT63) {
        throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Reserve overflow');
      }
      const existing = prevState.balances.find(b => assetEqual(b.asset, norm));
      let nextBalances: Balance[];
      if (existing) {
        const nextPrincipal = parseUint63(existing.principal) + q;
        if (nextPrincipal > MAX_UINT63) {
          throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Principal overflow');
        }
        nextBalances = prevState.balances.map(b =>
          assetEqual(b.asset, norm) ? { asset: b.asset, principal: formatUint63(nextPrincipal), accrued: b.accrued } : b
        );
      } else {
        if (prevState.balances.length >= 2) {
          throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Vault tracks at most 2 asset balances');
        }
        nextBalances = [
          ...prevState.balances,
          { asset: norm, principal: formatUint63(q), accrued: '0' },
        ].sort((a, b) => compareAsset(a.asset, b.asset));
      }
      return {
        nextBalances,
        nextReserve,
        feeAccrued: 0n,
        sweptAmount: 0n,
        payouts: [],
      };
    }
    case 'Pay': {
      const norm = normalizeAsset(action.asset);
      const { q, fee, debit } = computeProtocolFee(action.q, prevState.settings.fee.bps);
      const merchant = prevState.settings.merchants.find(m => m.id === action.merchant);
      if (!merchant) {
        throw new SettlementError('POLICY', 'POLICY_VIOLATION', 'Merchant not found in vault settings');
      }
      const existing = prevState.balances.find(b => assetEqual(b.asset, norm));
      if (!existing) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_BALANCE', 'Vault has no balance for requested asset');
      }
      const prevPrincipal = parseUint63(existing.principal);
      const prevAccrued = parseUint63(existing.accrued);
      if (prevPrincipal < debit) {
        throw new SettlementError(
          'POLICY',
          'INSUFFICIENT_BALANCE',
          `Principal ${prevPrincipal} insufficient for debit ${debit} (q=${q} + fee=${fee})`
        );
      }
      const nextPrincipal = prevPrincipal - debit;
      const nextAccrued = prevAccrued + fee;
      if (nextAccrued > MAX_UINT63) {
        throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Accrued fee overflow');
      }
      const mAddr = parseAddress(merchant.addressData, 0);
      const nextBalances = prevState.balances.map(b =>
        assetEqual(b.asset, norm)
          ? { asset: b.asset, principal: formatUint63(nextPrincipal), accrued: formatUint63(nextAccrued) }
          : b
      );
      return {
        nextBalances,
        nextReserve: prevReserve,
        feeAccrued: fee,
        sweptAmount: 0n,
        payouts: [
          {
            kind: 'merchant',
            addressHex: mAddr.hex,
            addressBech32: mAddr.bech32,
            asset: norm,
            quantity: q,
          },
        ],
      };
    }
    case 'Withdraw': {
      const norm = normalizeAsset(action.asset);
      const q = parsePositiveUint63(action.q, 'Withdraw.q');
      const existing = prevState.balances.find(b => assetEqual(b.asset, norm));
      if (!existing) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_BALANCE', 'Asset balance missing');
      }
      const prevPrincipal = parseUint63(existing.principal);
      if (prevPrincipal < q) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_BALANCE', 'Withdrawal exceeds available principal');
      }
      const ownerAddr = enterpriseKeyAddress(prevState.owners.keys[0], 0);
      const nextBalances = prevState.balances.map(b =>
        assetEqual(b.asset, norm)
          ? { asset: b.asset, principal: formatUint63(prevPrincipal - q), accrued: b.accrued }
          : b
      );
      return {
        nextBalances,
        nextReserve: prevReserve,
        feeAccrued: 0n,
        sweptAmount: 0n,
        payouts: [
          {
            kind: 'owner',
            addressHex: ownerAddr.hex,
            addressBech32: ownerAddr.bech32,
            asset: norm,
            quantity: q,
          },
        ],
      };
    }
    case 'Sweep': {
      const norm = normalizeAsset(action.asset);
      const existing = prevState.balances.find(b => assetEqual(b.asset, norm));
      if (!existing) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_BALANCE', 'Asset balance missing');
      }
      const accrued = parseUint63(existing.accrued);
      if (accrued <= 0n) {
        throw new SettlementError('POLICY', 'SWEEP_BELOW_THRESHOLD', 'No accrued fee available to sweep');
      }
      const thresholdEntry = prevState.settings.fee.thresholdByAsset.find(t => assetEqual(t.asset, norm));
      if (thresholdEntry) {
        const threshold = parsePositiveUint63(thresholdEntry.threshold, 'fee.threshold');
        if (accrued < threshold) {
          throw new SettlementError(
            'POLICY',
            'SWEEP_BELOW_THRESHOLD',
            `Accrued fee ${accrued} is below sweep threshold ${threshold}`
          );
        }
      }
      const feeDest = parseAddress(prevState.settings.fee.destination, 0);
      const nextBalances = prevState.balances.map(b =>
        assetEqual(b.asset, norm) ? { asset: b.asset, principal: b.principal, accrued: '0' } : b
      );
      return {
        nextBalances,
        nextReserve: prevReserve,
        feeAccrued: 0n,
        sweptAmount: accrued,
        payouts: [
          {
            kind: 'fee',
            addressHex: feeDest.hex,
            addressBech32: feeDest.bech32,
            asset: norm,
            quantity: accrued,
          },
        ],
      };
    }
    case 'Close': {
      const ownerAddr = enterpriseKeyAddress(prevState.owners.keys[0], 0);
      const feeDest = parseAddress(prevState.settings.fee.destination, 0);
      const rawPayouts: DirectPayout[] = [];
      if (prevReserve > 0n) {
        rawPayouts.push({
          kind: 'owner',
          addressHex: ownerAddr.hex,
          addressBech32: ownerAddr.bech32,
          asset: ADA_ASSET,
          quantity: prevReserve,
        });
      }
      for (const b of prevState.balances) {
        const p = parseUint63(b.principal);
        const a = parseUint63(b.accrued);
        if (p > 0n) {
          rawPayouts.push({
            kind: 'owner',
            addressHex: ownerAddr.hex,
            addressBech32: ownerAddr.bech32,
            asset: b.asset,
            quantity: p,
          });
        }
        if (a > 0n) {
          rawPayouts.push({
            kind: 'fee',
            addressHex: feeDest.hex,
            addressBech32: feeDest.bech32,
            asset: b.asset,
            quantity: a,
          });
        }
      }
      return {
        nextBalances: prevState.balances.map(b => ({ asset: b.asset, principal: '0', accrued: '0' })),
        nextReserve: 0n,
        feeAccrued: 0n,
        sweptAmount: 0n,
        payouts: mergePayoutsToSameAddress(rawPayouts),
      };
    }
    case 'Allocate': {
      const norm = normalizeAsset(action.asset);
      const q = parsePositiveUint63(action.q, 'Allocate.q');
      const existing = prevState.balances.find(b => assetEqual(b.asset, norm));
      if (!existing) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_BALANCE', 'Asset balance missing');
      }
      const prevPrincipal = parseUint63(existing.principal);
      if (prevPrincipal < q) {
        throw new SettlementError('POLICY', 'INSUFFICIENT_BALANCE', 'Allocation exceeds principal');
      }
      const targetAddr = parseAddress(action.targetAddress, 0);
      const nextBalances = prevState.balances.map(b =>
        assetEqual(b.asset, norm)
          ? { asset: b.asset, principal: formatUint63(prevPrincipal - q), accrued: b.accrued }
          : b
      );
      return {
        nextBalances,
        nextReserve: prevReserve,
        feeAccrued: 0n,
        sweptAmount: 0n,
        payouts: [
          {
            kind: 'allocate',
            addressHex: targetAddr.hex,
            addressBech32: targetAddr.bech32,
            asset: norm,
            quantity: q,
            datumHash: action.datumHash,
          },
        ],
      };
    }
  }
}

export function verifyAccountingConservation(
  prevState: State,
  action: Action,
  nextState: State,
  reserveIncrease: bigint = 0n
): AccountingTransitionResult {
  const expected = computeAccountingTransition(prevState, action, reserveIncrease);
  const actualNextReserve = parseUint63(nextState.reserve, 'nextState.reserve');
  if (actualNextReserve !== expected.nextReserve) {
    throw new SettlementError(
      'POLICY',
      'CONSERVATION_VIOLATION',
      `Next reserve ${actualNextReserve} violates expected ${expected.nextReserve}`
    );
  }
  if (nextState.balances.length !== expected.nextBalances.length) {
    throw new SettlementError('POLICY', 'CONSERVATION_VIOLATION', 'Balance count mismatch after transition');
  }
  for (let i = 0; i < expected.nextBalances.length; i += 1) {
    const exp = expected.nextBalances[i];
    const act = nextState.balances[i];
    if (!assetEqual(exp.asset, act.asset) || exp.principal !== act.principal || exp.accrued !== act.accrued) {
      throw new SettlementError(
        'POLICY',
        'CONSERVATION_VIOLATION',
        `Balance mismatch for ${assetDisplayUnit(exp.asset)}`
      );
    }
  }

  // Cross-check per-asset conservation invariant:
  // priorPrincipal + funding == nextPrincipal + merchantQ + fee + withdrawnOrAllocated
  const allAssets: Asset[] = [];
  for (const b of [...prevState.balances, ...nextState.balances]) {
    if (!allAssets.some(a => assetEqual(a, b.asset))) {
      allAssets.push(b.asset);
    }
  }
  for (const a of allAssets) {
    const prevBal = prevState.balances.find(b => assetEqual(b.asset, a));
    const nextBal = nextState.balances.find(b => assetEqual(b.asset, a));
    const p0 = prevBal ? parseUint63(prevBal.principal) : 0n;
    const a0 = prevBal ? parseUint63(prevBal.accrued) : 0n;
    const p1 = nextBal ? parseUint63(nextBal.principal) : 0n;
    const a1 = nextBal ? parseUint63(nextBal.accrued) : 0n;
    const funded = action.name === 'Fund' && assetEqual(action.asset, a) ? parsePositiveUint63(action.q) : 0n;
    const fee = action.name === 'Pay' && assetEqual(action.asset, a) ? expected.feeAccrued : 0n;
    const swept = action.name === 'Sweep' && assetEqual(action.asset, a) ? expected.sweptAmount : 0n;
    const closeOwnerOut = action.name === 'Close' ? p0 : 0n;
    const closeFeeOut = action.name === 'Close' ? a0 : 0n;
    const directOut =
      action.name === 'Pay' || action.name === 'Withdraw' || action.name === 'Allocate'
        ? assetEqual(action.asset, a)
          ? parsePositiveUint63(action.q)
          : 0n
        : 0n;
    if (p0 + funded !== p1 + directOut + fee + closeOwnerOut) {
      throw new SettlementError(
        'POLICY',
        'CONSERVATION_VIOLATION',
        `Principal conservation failed for ${assetDisplayUnit(a)}`
      );
    }
    if (a1 !== a0 + fee - swept - closeFeeOut) {
      throw new SettlementError(
        'POLICY',
        'CONSERVATION_VIOLATION',
        `Accrual conservation failed for ${assetDisplayUnit(a)}`
      );
    }
  }
  return expected;
}
