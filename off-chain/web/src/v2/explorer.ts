export type NetworkKind = 'preprod' | 'devnet';

const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const ADDR_HEX_RE = /^(?:[a-f0-9]{2}){29,128}$/;

export function explorerTxUrl(network: NetworkKind, txHash: string, localBase?: string): string {
  const tx = txHash.toLowerCase();
  if (!HEX64_RE.test(tx)) throw new RangeError('Invalid transaction hash');
  if (network === 'preprod') {
    return `https://preprod.cardanoscan.io/transaction/${tx}`;
  }
  const base = localBase ? localBase.replace(/\/+$/, '') : '';
  return base ? `${base}/tx/${tx}` : `#devnet/tx/${tx}`;
}

export function explorerAddressUrl(
  network: NetworkKind,
  addressHex: string,
  localBase?: string,
): string {
  const addr = addressHex.toLowerCase();
  if (!ADDR_HEX_RE.test(addr)) throw new RangeError('Invalid address hex');
  if (network === 'preprod') {
    return `https://preprod.cardanoscan.io/address/${addr}`;
  }
  const base = localBase ? localBase.replace(/\/+$/, '') : '';
  return base ? `${base}/address/${addr}` : `#devnet/address/${addr}`;
}

export function explorerPolicyUrl(
  network: NetworkKind,
  policyId: string,
  localBase?: string,
): string {
  const policy = policyId.toLowerCase();
  if (!HEX56_RE.test(policy)) throw new RangeError('Invalid policy hash');
  if (network === 'preprod') {
    return `https://preprod.cardanoscan.io/tokenPolicy/${policy}`;
  }
  const base = localBase ? localBase.replace(/\/+$/, '') : '';
  return base ? `${base}/policy/${policy}` : `#devnet/policy/${policy}`;
}

const LOVELACE_PER_ADA = 1000000n;
const MAX_INTEGER_STR = /^(0|[1-9][0-9]{0,18})$/;

export function formatAssetQuantity(
  q: string,
  asset: { readonly policy: string; readonly name: string },
  decimals = 6,
): string {
  if (!MAX_INTEGER_STR.test(q)) throw new RangeError('Invalid quantity string');
  const val = BigInt(q);
  if (asset.policy === '' && asset.name === '') {
    const whole = val / LOVELACE_PER_ADA;
    const frac = (val % LOVELACE_PER_ADA).toString().padStart(6, '0');
    return `${whole}.${frac} ADA (${q} lovelace)`;
  }
  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 12 ? decimals : 0;
  if (safeDec === 0) {
    return `${q} units [${asset.policy}:${asset.name}]`;
  }
  const scale = 10n ** BigInt(safeDec);
  const whole = val / scale;
  const frac = (val % scale).toString().padStart(safeDec, '0');
  return `${whole}.${frac} [${asset.policy.slice(0, 8)}..:${asset.name || 'empty'}] (${q} base units)`;
}

export function parseDecimalToUnits(raw: string, decimals = 6): string {
  const trimmed = raw.trim();
  const re =
    decimals === 0
      ? /^(0|[1-9][0-9]*)$/
      : new RegExp(`^(0|[1-9][0-9]*)(?:\\.([0-9]{1,${decimals}}))?$`);
  const match = re.exec(trimmed);
  if (!match) throw new RangeError('Invalid decimal quantity');
  const whole = BigInt(match[1]);
  const frac = decimals === 0 ? 0n : BigInt((match[2] ?? '').padEnd(decimals, '0'));
  const total = whole * 10n ** BigInt(decimals) + frac;
  if (total > 9223372036854775807n) throw new RangeError('Quantity exceeds 2^63-1');
  return total.toString();
}

export function formatUtcMs(msStr: string): string {
  if (!MAX_INTEGER_STR.test(msStr)) return 'Invalid timestamp';
  const ms = Number(msStr);
  if (!Number.isFinite(ms)) return 'Out of range';
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
