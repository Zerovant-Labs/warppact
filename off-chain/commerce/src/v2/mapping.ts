import { asset } from '../../../../shared/v2/index.ts';
import { assertHex64, fail, sha256Hex } from './errors.ts';

export type CommerceProfile = 'x402-hosted' | 'x402-self-hosted' | 'merchant-operated' | 'direct';
export type CommerceRail = 'x402' | 'merchant' | 'direct';
export type X402NetworkId = 'cardano:preprod' | 'cardano:preview' | 'cardano:mainnet';
export type V2Asset = { readonly policy: string; readonly name: string };

export const LOCAL_MIN_CANONICAL_BLOCKS = 3n;

export function profileToRail(profile: CommerceProfile): CommerceRail {
  if (profile === 'x402-hosted' || profile === 'x402-self-hosted') return 'x402';
  if (profile === 'merchant-operated') return 'merchant';
  if (profile === 'direct') return 'direct';
  fail('INVALID', 'Unsupported commerce profile');
}

export function requiredCanonicalBlocks(l1Confirmations: number): bigint {
  if (!Number.isSafeInteger(l1Confirmations) || l1Confirmations < -1 || l1Confirmations > 20) {
    fail('INVALID', 'confirmationPolicy.l1Confirmations must be an integer in -1..20');
  }
  const merchantBlocks = l1Confirmations <= 0 ? 1n : BigInt(l1Confirmations) + 1n;
  return merchantBlocks > LOCAL_MIN_CANONICAL_BLOCKS ? merchantBlocks : LOCAL_MIN_CANONICAL_BLOCKS;
}

const BECH32_ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const;

function bech32Polymod(values: readonly number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) {
        chk ^= BECH32_GENERATORS[i];
      }
    }
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp: string): number[] {
  const high: number[] = [];
  const low: number[] = [];
  for (let i = 0; i < hrp.length; i++) {
    const code = hrp.charCodeAt(i);
    high.push(code >>> 5);
    low.push(code & 31);
  }
  return [...high, 0, ...low];
}

function convertBits(data: readonly number[], fromBits: number, toBits: number): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >>> bits) & maxv);
    }
  }
  if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    fail('INVALID', 'Invalid bech32 address bit padding');
  }
  return out;
}

export function decodeCardanoAddress(
  address: unknown,
  expectedPrefix: 'addr_test1' | 'addr1'
): { hrp: 'addr_test' | 'addr'; bytes: Uint8Array; networkId: 0 | 1 } {
  if (typeof address !== 'string' || address.length > 256 || !address.startsWith(expectedPrefix)) {
    fail('INVALID', `Expected Cardano ${expectedPrefix} address`);
  }
  const sep = address.indexOf('1');
  const hrp = address.slice(0, sep);
  const body = address.slice(sep + 1);
  if ((hrp !== 'addr_test' && hrp !== 'addr') || body.length < 6 || !/^[ac-hj-np-z02-9]+$/.test(body)) {
    fail('INVALID', 'Malformed Cardano bech32 address');
  }
  const words = Array.from(body, (ch) => BECH32_ALPHABET.indexOf(ch));
  if (words.some((w) => w < 0) || bech32Polymod([...bech32HrpExpand(hrp), ...words]) !== 1) {
    fail('INVALID', 'Invalid Cardano address checksum');
  }
  const bytes = new Uint8Array(convertBits(words.slice(0, -6), 5, 8));
  if (bytes.length < 29 || bytes.length > 57) {
    fail('INVALID', 'Invalid Cardano address payload length');
  }
  const kind = bytes[0] >>> 4;
  const netTag = bytes[0] & 0x0f;
  const expectedNetTag = expectedPrefix === 'addr1' ? 1 : 0;
  if (netTag !== expectedNetTag) {
    fail('POLICY', 'Cardano address network tag mismatch');
  }
  const validLen = (kind <= 3 && bytes.length === 57) || ((kind === 6 || kind === 7) && bytes.length === 29);
  if (!validLen) {
    fail('INVALID', 'Unsupported Cardano address header type');
  }
  return { hrp, bytes, networkId: expectedNetTag };
}

export function addressHashHex(address: string, expectedPrefix: 'addr_test1' | 'addr1'): string {
  const decoded = decodeCardanoAddress(address, expectedPrefix);
  return sha256Hex(decoded.bytes);
}

export type NetworkVector = {
  readonly genesisHash: string;
  readonly x402Network: X402NetworkId;
  readonly cardanoNetworkId: 0 | 1;
  readonly addressPrefix: 'addr_test1' | 'addr1';
  readonly approved: boolean;
};

export type AssetVector = {
  readonly asset: V2Asset;
  readonly x402Asset: string;
  readonly approved: boolean;
};

const CANONICAL_NATIVE_UNIT_RE = /^[a-f0-9]{56}\.(?:[a-f0-9]{2}){0,32}$/;

export function formatX402Asset(input: V2Asset): string {
  let checked: V2Asset;
  try {
    checked = asset(input);
  } catch {
    fail('INVALID', 'Invalid V2 asset descriptor');
  }
  if (!checked.policy && !checked.name) {
    return 'lovelace';
  }
  return `${checked.policy}.${checked.name}`;
}

export function parseX402Asset(unit: unknown): V2Asset {
  if (unit === 'lovelace') {
    return { policy: '', name: '' };
  }
  if (typeof unit !== 'string' || !CANONICAL_NATIVE_UNIT_RE.test(unit)) {
    fail('INVALID', 'Expected canonical lovelace or policyId.assetNameHex asset unit');
  }
  const dot = unit.indexOf('.');
  const parsed = { policy: unit.slice(0, dot), name: unit.slice(dot + 1) };
  try {
    return asset(parsed);
  } catch {
    fail('INVALID', 'Invalid Cardano native asset unit');
  }
}

export class CodecVectorRegistry {
  readonly #networksByGenesis = new Map<string, NetworkVector>();
  readonly #assetsByUnit = new Map<string, AssetVector>();

  constructor(options?: {
    networks?: readonly NetworkVector[];
    assets?: readonly AssetVector[];
  }) {
    for (const n of options?.networks ?? []) {
      this.registerNetwork(n);
    }
    for (const a of options?.assets ?? []) {
      this.registerAsset(a);
    }
  }

  registerNetwork(vector: NetworkVector): void {
    const genesisHash = assertHex64(vector.genesisHash, 'genesisHash');
    const expectedNetId = vector.x402Network === 'cardano:mainnet' ? 1 : 0;
    const expectedPrefix = vector.x402Network === 'cardano:mainnet' ? 'addr1' : 'addr_test1';
    if (vector.cardanoNetworkId !== expectedNetId || vector.addressPrefix !== expectedPrefix) {
      fail('INVALID', 'Inconsistent Cardano network vector parameters');
    }
    this.#networksByGenesis.set(genesisHash, Object.freeze({ ...vector, genesisHash }));
  }

  registerAsset(vector: AssetVector): void {
    const canonicalUnit = formatX402Asset(vector.asset);
    if (vector.x402Asset !== canonicalUnit) {
      fail('INVALID', 'Asset vector x402 unit must match canonical V2 asset bytes');
    }
    const frozenAsset = Object.freeze({ policy: vector.asset.policy, name: vector.asset.name });
    this.#assetsByUnit.set(
      canonicalUnit,
      Object.freeze({ asset: frozenAsset, x402Asset: canonicalUnit, approved: vector.approved })
    );
  }

  resolveNetwork(genesisHash: string): NetworkVector {
    const key = assertHex64(genesisHash, 'Scope.network');
    const found = this.#networksByGenesis.get(key);
    if (!found || !found.approved) {
      fail('POLICY', 'Network genesis vector is unapproved or unregistered');
    }
    return found;
  }

  approvedVectors(): readonly NetworkVector[] {
    return Array.from(this.#networksByGenesis.values()).filter((v) => v.approved);
  }

  verifyX402Network(genesisHash: string, x402Network: unknown): NetworkVector {
    const vec = this.resolveNetwork(genesisHash);
    if (x402Network !== vec.x402Network) {
      fail('POLICY', 'x402 network does not match approved genesis mapping');
    }
    return vec;
  }

  encodeAsset(input: V2Asset): string {
    const unit = formatX402Asset(input);
    const vec = this.#assetsByUnit.get(unit);
    if (!vec || !vec.approved) {
      fail('POLICY', 'Asset vector is unapproved or unregistered');
    }
    return vec.x402Asset;
  }

  decodeAsset(x402Asset: unknown): V2Asset {
    const parsed = parseX402Asset(x402Asset);
    const unit = formatX402Asset(parsed);
    const vec = this.#assetsByUnit.get(unit);
    if (!vec || !vec.approved) {
      fail('POLICY', 'x402 asset vector is unapproved or unregistered');
    }
    return vec.asset;
  }
}

export const ADA_ASSET: V2Asset = Object.freeze({ policy: '', name: '' });

export function createPreprodRegistry(
  genesisHash: string,
  extraAssets: readonly AssetVector[] = []
): CodecVectorRegistry {
  return new CodecVectorRegistry({
    networks: [
      {
        genesisHash,
        x402Network: 'cardano:preprod',
        cardanoNetworkId: 0,
        addressPrefix: 'addr_test1',
        approved: true,
      },
    ],
    assets: [{ asset: ADA_ASSET, x402Asset: 'lovelace', approved: true }, ...extraAssets],
  });
}
