import { createRequire } from 'node:module';
import { amount as parseAmount, asset as parseAsset, pool as parsePool } from '@warppact/contracts-v2';
import type { Pool, Reward } from '@warppact/contracts-v2';
import {
  HASH28_RE,
  HASH32_RE,
  MAX_UINT,
  SIG64_RE,
  blake2b256Hex,
} from './crypto.ts';
import { RewardsError } from './errors.ts';

interface MeshPlutusList {
  add(item: MeshPlutusData): void;
  getLength(): number;
  get(index: number): MeshPlutusData;
}

interface MeshConstrPlutusData {
  getAlternative(): bigint;
  getData(): MeshPlutusList;
}

interface MeshPlutusData {
  getKind(): number;
  toCbor(): string;
  asConstrPlutusData(): MeshConstrPlutusData | undefined;
  asList(): MeshPlutusList | undefined;
  asInteger(): bigint | undefined;
  asBoundedBytes(): Uint8Array | undefined;
}

interface MeshCborReader {
  readEncodedValue(): Uint8Array;
  getBytesRemaining(): number;
}

interface MeshCst {
  readonly CborReader: new (bytes: Uint8Array) => MeshCborReader;
  readonly ConstrPlutusData: new (alternative: bigint, data: MeshPlutusList) => MeshConstrPlutusData;
  readonly PlutusData: {
    newConstrPlutusData(constr: MeshConstrPlutusData): MeshPlutusData;
    newList(list: MeshPlutusList): MeshPlutusData;
    newInteger(value: bigint): MeshPlutusData;
    newBytes(bytes: Uint8Array): MeshPlutusData;
    fromCbor(hex: string): MeshPlutusData;
  };
  readonly PlutusDataKind: {
    readonly ConstrPlutusData: number;
    readonly List: number;
    readonly Integer: number;
    readonly Bytes: number;
  };
  readonly PlutusList: new () => MeshPlutusList;
}

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst') as MeshCst;

export const MARKER_NAME_HEX = '575032';
export const MAX_REWARD_SLOTS = 32;

export const REWARD_CONSTRUCTORS = {
  Redeem: 0,
  Revoke: 1,
  Close: 2,
} as const;

export const MINT_CONSTRUCTORS = {
  CreatePool: 0,
  BurnPool: 1,
} as const;

export type MintAction = 'CreatePool' | 'BurnPool';

const HEX_EVEN_RE = /^(?:[a-f0-9]{2})*$/;
const HEX_NONEMPTY_RE = /^(?:[a-f0-9]{2})+$/;

function invalidCodec(reason: string, message: string): never {
  throw new RewardsError('INVALID', reason, message);
}

function constr(tag: number | bigint, fields: MeshPlutusData[]): MeshPlutusData {
  const list = new cst.PlutusList();
  for (const field of fields) {
    list.add(field);
  }
  return cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(BigInt(tag), list));
}

function pdList(items: MeshPlutusData[]): MeshPlutusData {
  const list = new cst.PlutusList();
  for (const item of items) {
    list.add(item);
  }
  return cst.PlutusData.newList(list);
}

function pdInt(value: string | bigint): MeshPlutusData {
  const n = typeof value === 'bigint' ? value : BigInt(parseAmount(value));
  if (n < 0n || n > MAX_UINT) {
    invalidCodec('INT_RANGE', 'Integer out of uint63 range');
  }
  return cst.PlutusData.newInteger(n);
}

function pdBytes(hex: string): MeshPlutusData {
  if (!HEX_EVEN_RE.test(hex)) {
    invalidCodec('INVALID_HEX', 'Invalid lowercase even hex byte string');
  }
  return cst.PlutusData.newBytes(Buffer.from(hex, 'hex'));
}

function parsePlutusCbor(cborHex: string): MeshPlutusData {
  if (typeof cborHex !== 'string' || !HEX_NONEMPTY_RE.test(cborHex)) {
    invalidCodec('INVALID_CBOR', 'Invalid lowercase CBOR hex string');
  }
  const bytes = Buffer.from(cborHex, 'hex');
  const reader = new cst.CborReader(bytes);
  try {
    reader.readEncodedValue();
  } catch {
    invalidCodec('MALFORMED_CBOR', 'Malformed CBOR payload');
  }
  if (reader.getBytesRemaining() !== 0) {
    invalidCodec('TRAILING_CBOR', 'Trailing bytes after CBOR PlutusData');
  }
  return cst.PlutusData.fromCbor(cborHex);
}

function expectConstr(pd: MeshPlutusData): { tag: number; fields: MeshPlutusData[] } {
  if (pd.getKind() !== cst.PlutusDataKind.ConstrPlutusData) {
    invalidCodec('EXPECTED_CONSTR', 'Expected Plutus Constr');
  }
  const c = pd.asConstrPlutusData();
  if (!c) {
    invalidCodec('EXPECTED_CONSTR', 'Expected Plutus Constr');
  }
  const alt = c.getAlternative();
  if (alt < 0n || alt > 127n) {
    invalidCodec('INVALID_TAG', 'Unsupported Plutus constructor tag');
  }
  const dataList = c.getData();
  const fields: MeshPlutusData[] = [];
  for (let i = 0; i < dataList.getLength(); i += 1) {
    fields.push(dataList.get(i));
  }
  return { tag: Number(alt), fields };
}

function expectExactConstr(pd: MeshPlutusData, expectedTag: number, expectedLen: number): MeshPlutusData[] {
  const { tag, fields } = expectConstr(pd);
  if (tag !== expectedTag || fields.length !== expectedLen) {
    invalidCodec(
      'UNEXPECTED_CONSTR',
      `Expected Constr(${expectedTag}) with ${expectedLen} fields, got Constr(${tag}) with ${fields.length}`,
    );
  }
  return fields;
}

function expectList(pd: MeshPlutusData): MeshPlutusData[] {
  if (pd.getKind() !== cst.PlutusDataKind.List) {
    invalidCodec('EXPECTED_LIST', 'Expected Plutus List');
  }
  const list = pd.asList();
  if (!list) {
    invalidCodec('EXPECTED_LIST', 'Expected Plutus List');
  }
  const out: MeshPlutusData[] = [];
  for (let i = 0; i < list.getLength(); i += 1) {
    out.push(list.get(i));
  }
  return out;
}

function decodeBigInt(pd: MeshPlutusData): bigint {
  if (pd.getKind() !== cst.PlutusDataKind.Integer) {
    invalidCodec('EXPECTED_INT', 'Expected Plutus Integer');
  }
  const n = pd.asInteger();
  if (n === undefined || n < 0n || n > MAX_UINT) {
    invalidCodec('INT_RANGE', 'Plutus Integer out of uint63 range');
  }
  return n;
}

function decodeAmount(pd: MeshPlutusData): string {
  return decodeBigInt(pd).toString();
}

function decodePositiveAmount(pd: MeshPlutusData): string {
  const n = decodeBigInt(pd);
  if (n <= 0n) {
    invalidCodec('EXPECTED_POSITIVE', 'Expected positive uint63');
  }
  return n.toString();
}

function decodeBytes(pd: MeshPlutusData): string {
  if (pd.getKind() !== cst.PlutusDataKind.Bytes) {
    invalidCodec('EXPECTED_BYTES', 'Expected Plutus Bytes');
  }
  const raw = pd.asBoundedBytes();
  if (!raw) {
    invalidCodec('EXPECTED_BYTES', 'Expected Plutus Bytes');
  }
  return Buffer.from(raw).toString('hex');
}

export function compareHexBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function isUniqueSorted(
  xs: readonly string[],
  valid: (item: string) => boolean,
): boolean {
  for (let i = 0; i < xs.length; i += 1) {
    if (!valid(xs[i])) return false;
    if (i > 0 && compareHexBytes(xs[i - 1], xs[i]) >= 0) return false;
  }
  return true;
}

export function isWellFormedOwners(owners: Pool['owners']): boolean {
  const threshold = BigInt(owners.threshold);
  return (
    owners.keys.length >= 1 &&
    owners.keys.length <= 5 &&
    threshold >= 1n &&
    threshold <= BigInt(owners.keys.length) &&
    isUniqueSorted(owners.keys, (k) => HASH28_RE.test(k))
  );
}

export function isWellFormedPool(input: Pool): boolean {
  let p: Pool;
  try {
    p = parsePool(input);
  } catch {
    return false;
  }
  if (!isWellFormedOwners(p.owners)) return false;
  if (!isUniqueSorted(p.usedHashes, (h) => HASH32_RE.test(h))) return false;
  if (!isUniqueSorted(p.revokedHashes, (h) => HASH32_RE.test(h))) return false;
  if (p.usedHashes.length + p.revokedHashes.length > MAX_REWARD_SLOTS) return false;
  const usedSet = new Set(p.usedHashes);
  if (p.revokedHashes.some((h) => usedSet.has(h))) return false;
  if (p.asset.policy === '' && p.asset.name === '') {
    if (BigInt(p.remaining) + BigInt(p.reserve) > MAX_UINT) return false;
  }
  return true;
}

export function insertSortedHash(xs: readonly string[], hash: string): string[] {
  if (!HASH32_RE.test(hash)) {
    invalidCodec('INVALID_HASH', 'Nullifier hash must be 64 lowercase hex chars');
  }
  const out: string[] = [];
  let inserted = false;
  for (const item of xs) {
    const cmp = compareHexBytes(hash, item);
    if (cmp === 0) {
      throw new RewardsError('CONFLICT', 'DUPLICATE_NULLIFIER', 'Nullifier hash already present');
    }
    if (!inserted && cmp < 0) {
      out.push(hash);
      inserted = true;
    }
    out.push(item);
  }
  if (!inserted) {
    out.push(hash);
  }
  return out;
}

export function poolIdFromPolicy(policyId: string): string {
  if (!HASH28_RE.test(policyId)) {
    invalidCodec('INVALID_POLICY_ID', 'Policy ID must be 56 lowercase hex chars');
  }
  return `${policyId}00000000`;
}

export function validateRewardAction(input: unknown): Reward {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    invalidCodec('INVALID_REWARD', 'Reward action must be a plain object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.name === 'Redeem') {
    const keys = Object.keys(obj);
    if (
      keys.length !== 6 ||
      !Object.hasOwn(obj, 'event') ||
      !Object.hasOwn(obj, 'key') ||
      !Object.hasOwn(obj, 'q') ||
      !Object.hasOwn(obj, 'expiry') ||
      !Object.hasOwn(obj, 'signature')
    ) {
      invalidCodec('INVALID_REWARD', 'Redeem requires exact fields (name, event, key, q, expiry, signature)');
    }
    if (typeof obj.event !== 'string' || !HASH32_RE.test(obj.event)) {
      invalidCodec('INVALID_EVENT', 'Redeem.event must be 64 lowercase hex chars');
    }
    if (typeof obj.key !== 'string' || !HASH28_RE.test(obj.key)) {
      invalidCodec('INVALID_KEY', 'Redeem.key must be 56 lowercase hex chars');
    }
    let q: string;
    let expiry: string;
    try {
      q = parseAmount(obj.q);
      expiry = parseAmount(obj.expiry);
    } catch {
      invalidCodec('INVALID_AMOUNT', 'Redeem.q and Redeem.expiry must be canonical uint63 strings');
    }
    if (BigInt(q) <= 0n) {
      invalidCodec('INVALID_AMOUNT', 'Redeem.q must be positive');
    }
    if (typeof obj.signature !== 'string' || !SIG64_RE.test(obj.signature)) {
      invalidCodec('INVALID_SIGNATURE', 'Redeem.signature must be 128 lowercase hex chars');
    }
    return {
      name: 'Redeem',
      event: obj.event,
      key: obj.key,
      q,
      expiry,
      signature: obj.signature,
    };
  }
  if (obj.name === 'Revoke') {
    const keys = Object.keys(obj);
    if (keys.length !== 2 || !Object.hasOwn(obj, 'hash')) {
      invalidCodec('INVALID_REWARD', 'Revoke requires exact fields (name, hash)');
    }
    if (typeof obj.hash !== 'string' || !HASH32_RE.test(obj.hash)) {
      invalidCodec('INVALID_HASH', 'Revoke.hash must be 64 lowercase hex chars');
    }
    return { name: 'Revoke', hash: obj.hash };
  }
  if (obj.name === 'Close') {
    if (Object.keys(obj).length !== 1) {
      invalidCodec('INVALID_REWARD', 'Close takes no extra fields');
    }
    return { name: 'Close' };
  }
  invalidCodec('INVALID_REWARD', 'Unknown Reward action');
}

export function encodePool(input: Pool): string {
  const p = parsePool(input);
  if (!isWellFormedPool(p)) {
    invalidCodec('MALFORMED_POOL', 'Pool fails structural or slot-capacity invariants');
  }
  const assetPd = constr(0, [pdBytes(parseAsset(p.asset).policy), pdBytes(p.asset.name)]);
  const ownersPd = constr(0, [pdInt(p.owners.threshold), pdList(p.owners.keys.map(pdBytes))]);
  return constr(0, [
    pdBytes(p.id),
    ownersPd,
    pdBytes(p.attestorKey),
    assetPd,
    pdInt(p.remaining),
    pdInt(p.end),
    pdList(p.usedHashes.map(pdBytes)),
    pdList(p.revokedHashes.map(pdBytes)),
    pdInt(p.reserve),
  ])
    .toCbor()
    .toLowerCase();
}

export function decodePool(cborHex: string): Pool {
  const pd = parsePlutusCbor(cborHex);
  const fields = expectExactConstr(pd, 0, 9);
  const [thresholdPd, keysPd] = expectExactConstr(fields[1], 0, 2);
  const [policyPd, namePd] = expectExactConstr(fields[3], 0, 2);

  const decoded = {
    id: decodeBytes(fields[0]),
    owners: {
      threshold: decodePositiveAmount(thresholdPd),
      keys: expectList(keysPd).map(decodeBytes),
    },
    attestorKey: decodeBytes(fields[2]),
    asset: {
      policy: decodeBytes(policyPd),
      name: decodeBytes(namePd),
    },
    remaining: decodeAmount(fields[4]),
    end: decodeAmount(fields[5]),
    usedHashes: expectList(fields[6]).map(decodeBytes),
    revokedHashes: expectList(fields[7]).map(decodeBytes),
    reserve: decodeAmount(fields[8]),
  };
  const checked = parsePool(decoded);
  if (!isWellFormedPool(checked)) {
    invalidCodec('MALFORMED_POOL', 'Decoded Pool fails structural or slot-capacity invariants');
  }
  return checked;
}

export function poolDatumHash(input: Pool): string {
  return blake2b256Hex(Buffer.from(encodePool(input), 'hex'));
}

export function encodeReward(input: Reward): string {
  const r = validateRewardAction(input);
  switch (r.name) {
    case 'Redeem':
      return constr(REWARD_CONSTRUCTORS.Redeem, [
        pdBytes(r.event),
        pdBytes(r.key),
        pdInt(r.q),
        pdInt(r.expiry),
        pdBytes(r.signature),
      ])
        .toCbor()
        .toLowerCase();
    case 'Revoke':
      return constr(REWARD_CONSTRUCTORS.Revoke, [pdBytes(r.hash)]).toCbor().toLowerCase();
    case 'Close':
      return constr(REWARD_CONSTRUCTORS.Close, []).toCbor().toLowerCase();
  }
}

export function decodeReward(cborHex: string): Reward {
  const pd = parsePlutusCbor(cborHex);
  const { tag, fields } = expectConstr(pd);
  switch (tag) {
    case REWARD_CONSTRUCTORS.Redeem:
      if (fields.length !== 5) invalidCodec('UNEXPECTED_CONSTR', 'Redeem expects 5 fields');
      return validateRewardAction({
        name: 'Redeem',
        event: decodeBytes(fields[0]),
        key: decodeBytes(fields[1]),
        q: decodePositiveAmount(fields[2]),
        expiry: decodeAmount(fields[3]),
        signature: decodeBytes(fields[4]),
      });
    case REWARD_CONSTRUCTORS.Revoke:
      if (fields.length !== 1) invalidCodec('UNEXPECTED_CONSTR', 'Revoke expects 1 field');
      return validateRewardAction({
        name: 'Revoke',
        hash: decodeBytes(fields[0]),
      });
    case REWARD_CONSTRUCTORS.Close:
      if (fields.length !== 0) invalidCodec('UNEXPECTED_CONSTR', 'Close expects 0 fields');
      return validateRewardAction({ name: 'Close' });
    default:
      invalidCodec('INVALID_TAG', `Unsupported Reward constructor index ${tag}`);
  }
}

export function encodeMintAction(action: MintAction): string {
  if (action !== 'CreatePool' && action !== 'BurnPool') {
    invalidCodec('INVALID_MINT_ACTION', 'MintAction must be CreatePool or BurnPool');
  }
  return constr(MINT_CONSTRUCTORS[action], []).toCbor().toLowerCase();
}

export function decodeMintAction(cborHex: string): MintAction {
  const pd = parsePlutusCbor(cborHex);
  const { tag, fields } = expectConstr(pd);
  if (fields.length !== 0) {
    invalidCodec('UNEXPECTED_CONSTR', 'MintAction expects 0 fields');
  }
  if (tag === MINT_CONSTRUCTORS.CreatePool) return 'CreatePool';
  if (tag === MINT_CONSTRUCTORS.BurnPool) return 'BurnPool';
  invalidCodec('INVALID_TAG', `Unsupported MintAction constructor index ${tag}`);
}
