import { createRequire } from 'node:module';
import type { Claim, Lock } from '../../shared/v2/index.ts';
import {
  assertAsset,
  assertHex56,
  assertHex64,
  blake2bHex,
  failPayroll,
} from './errors.ts';
import {
  MAX_UINT,
  assertWellFormedLock,
  parseClaimAction,
} from './vesting.ts';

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
  hash(): { toString(): string };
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

export const CLAIM_ACTION_CONSTRUCTORS = {
  Claim: 0,
  Complete: 1,
} as const;

export const MINT_LOCK_CONSTRUCTORS = {
  CreateLock: 0,
  BurnLock: 1,
} as const;

const HEX_EVEN_RE = /^(?:[0-9a-f]{2})*$/;
const HEX_NONEMPTY_RE = /^(?:[0-9a-f]{2})+$/;

function constr(tag: number | bigint, fields: MeshPlutusData[]): MeshPlutusData {
  const list = new cst.PlutusList();
  for (const f of fields) {
    list.add(f);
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
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n || n > MAX_UINT) {
    failPayroll('INVALID', 'UINT63_OUT_OF_RANGE', 'Integer out of uint63 range');
  }
  return cst.PlutusData.newInteger(n);
}

function pdBytes(hex: string): MeshPlutusData {
  if (!HEX_EVEN_RE.test(hex)) {
    failPayroll('INVALID', 'INVALID_HEX_BYTES', 'Invalid lowercase even hex byte string');
  }
  return cst.PlutusData.newBytes(Buffer.from(hex, 'hex'));
}

function parsePlutusCbor(cborHex: string): MeshPlutusData {
  if (typeof cborHex !== 'string' || !HEX_NONEMPTY_RE.test(cborHex)) {
    failPayroll('INVALID', 'INVALID_CBOR_HEX', 'Invalid lowercase CBOR hex string');
  }
  const bytes = Buffer.from(cborHex, 'hex');
  const reader = new cst.CborReader(bytes);
  try {
    reader.readEncodedValue();
  } catch {
    failPayroll('INVALID', 'MALFORMED_CBOR', 'Malformed CBOR payload');
  }
  if (reader.getBytesRemaining() !== 0) {
    failPayroll('INVALID', 'TRAILING_CBOR_BYTES', 'Trailing bytes after CBOR PlutusData');
  }
  return cst.PlutusData.fromCbor(cborHex);
}

function expectConstr(pd: MeshPlutusData): { tag: number; fields: MeshPlutusData[] } {
  if (pd.getKind() !== cst.PlutusDataKind.ConstrPlutusData) {
    failPayroll('INVALID', 'EXPECTED_CONSTR', 'Expected Plutus Constr');
  }
  const c = pd.asConstrPlutusData();
  if (!c) {
    failPayroll('INVALID', 'EXPECTED_CONSTR', 'Expected Plutus Constr');
  }
  const alt = c.getAlternative();
  if (alt < 0n || alt > 127n) {
    failPayroll('INVALID', 'UNSUPPORTED_TAG', 'Unsupported Plutus constructor tag');
  }
  const dataList = c.getData();
  const fields: MeshPlutusData[] = [];
  for (let i = 0; i < dataList.getLength(); i += 1) {
    fields.push(dataList.get(i));
  }
  return { tag: Number(alt), fields };
}

function expectExactConstr(pd: MeshPlutusData, tag: number, len: number): MeshPlutusData[] {
  const res = expectConstr(pd);
  if (res.tag !== tag || res.fields.length !== len) {
    failPayroll(
      'INVALID',
      'CONSTR_MISMATCH',
      `Expected Constr(${tag}) with ${len} fields, got Constr(${res.tag}) with ${res.fields.length}`,
    );
  }
  return res.fields;
}

function expectList(pd: MeshPlutusData): MeshPlutusData[] {
  if (pd.getKind() !== cst.PlutusDataKind.List) {
    failPayroll('INVALID', 'EXPECTED_LIST', 'Expected Plutus List');
  }
  const list = pd.asList();
  if (!list) {
    failPayroll('INVALID', 'EXPECTED_LIST', 'Expected Plutus List');
  }
  const items: MeshPlutusData[] = [];
  for (let i = 0; i < list.getLength(); i += 1) {
    items.push(list.get(i));
  }
  return items;
}

function decodeUint(pd: MeshPlutusData): string {
  if (pd.getKind() !== cst.PlutusDataKind.Integer) {
    failPayroll('INVALID', 'EXPECTED_INT', 'Expected Plutus Integer');
  }
  const n = pd.asInteger();
  if (n === undefined || n < 0n || n > MAX_UINT) {
    failPayroll('INVALID', 'UINT63_OUT_OF_RANGE', 'Plutus Integer out of uint63 range');
  }
  return n.toString();
}

function decodePositiveUint(pd: MeshPlutusData): string {
  const s = decodeUint(pd);
  if (s === '0') {
    failPayroll('INVALID', 'NON_POSITIVE_INT', 'Expected positive uint63');
  }
  return s;
}

function decodeBytes(pd: MeshPlutusData): string {
  if (pd.getKind() !== cst.PlutusDataKind.Bytes) {
    failPayroll('INVALID', 'EXPECTED_BYTES', 'Expected Plutus Bytes');
  }
  const raw = pd.asBoundedBytes();
  if (!raw) {
    failPayroll('INVALID', 'EXPECTED_BYTES', 'Expected Plutus Bytes');
  }
  return Buffer.from(raw).toString('hex');
}

export function encodeLockPlutusDataHex(rawLock: Lock): string {
  const l = assertWellFormedLock(rawLock);
  const ownersPd = constr(0, [
    pdInt(l.lockerOwners.threshold),
    pdList(l.lockerOwners.keys.map((k) => pdBytes(k))),
  ]);
  const assetPd = constr(0, [pdBytes(l.asset.policy), pdBytes(l.asset.name)]);
  const stepsPd = pdList(
    l.steps.map((s) => constr(0, [pdInt(s.at), pdInt(s.q)])),
  );
  return constr(0, [
    pdBytes(l.id),
    ownersPd,
    pdBytes(l.beneficiaryKey),
    assetPd,
    pdInt(l.total),
    pdInt(l.claimed),
    pdInt(l.start),
    pdInt(l.cliff),
    pdInt(l.end),
    stepsPd,
    pdInt(l.reserve),
  ])
    .toCbor()
    .toLowerCase();
}

export function decodeLockPlutusDataHex(cborHex: string): Lock {
  const pd = parsePlutusCbor(cborHex);
  const fields = expectExactConstr(pd, 0, 11);
  const [thPd, keysPd] = expectExactConstr(fields[1], 0, 2);
  const [policyPd, namePd] = expectExactConstr(fields[3], 0, 2);
  const steps = expectList(fields[9]).map((stepPd) => {
    const [atPd, qPd] = expectExactConstr(stepPd, 0, 2);
    return {
      at: decodeUint(atPd),
      q: decodePositiveUint(qPd),
    };
  });
  const candidate: Lock = {
    id: assertHex64(decodeBytes(fields[0]), 'lock.id'),
    lockerOwners: {
      threshold: decodePositiveUint(thPd),
      keys: expectList(keysPd).map((k) => assertHex56(decodeBytes(k), 'lockerOwners.key')),
    },
    beneficiaryKey: assertHex56(decodeBytes(fields[2]), 'lock.beneficiaryKey'),
    asset: assertAsset({
      policy: decodeBytes(policyPd),
      name: decodeBytes(namePd),
    }),
    total: decodePositiveUint(fields[4]),
    claimed: decodeUint(fields[5]),
    start: decodeUint(fields[6]),
    cliff: decodeUint(fields[7]),
    end: decodeUint(fields[8]),
    steps,
    reserve: decodeUint(fields[10]),
  };
  return assertWellFormedLock(candidate);
}

export function encodeClaimActionPlutusDataHex(rawAction: Claim): string {
  const act = parseClaimAction(rawAction);
  if (act.name === 'Claim') {
    return constr(CLAIM_ACTION_CONSTRUCTORS.Claim, [pdInt(act.q)])
      .toCbor()
      .toLowerCase();
  }
  return constr(CLAIM_ACTION_CONSTRUCTORS.Complete, []).toCbor().toLowerCase();
}

export function decodeClaimActionPlutusDataHex(cborHex: string): Claim {
  const pd = parsePlutusCbor(cborHex);
  const { tag, fields } = expectConstr(pd);
  if (tag === CLAIM_ACTION_CONSTRUCTORS.Claim) {
    if (fields.length !== 1) {
      failPayroll('INVALID', 'INVALID_CLAIM_FIELDS', 'Claim requires 1 field');
    }
    return { name: 'Claim', q: decodePositiveUint(fields[0]) };
  }
  if (tag === CLAIM_ACTION_CONSTRUCTORS.Complete) {
    if (fields.length !== 0) {
      failPayroll('INVALID', 'INVALID_COMPLETE_FIELDS', 'Complete requires 0 fields');
    }
    return { name: 'Complete' };
  }
  failPayroll(
    'POLICY',
    'UNSUPPORTED_CLAIM_CONSTRUCTOR',
    `Unsupported ClaimAction constructor ${tag}`,
  );
}

export function encodeMintLockActionPlutusDataHex(action: 'CreateLock' | 'BurnLock'): string {
  const tag =
    action === 'CreateLock'
      ? MINT_LOCK_CONSTRUCTORS.CreateLock
      : MINT_LOCK_CONSTRUCTORS.BurnLock;
  return constr(tag, []).toCbor().toLowerCase();
}

export function lockDatumHash(rawLock: Lock): string {
  const cborHex = encodeLockPlutusDataHex(rawLock);
  return blake2bHex(Buffer.from(cborHex, 'hex'), 32);
}
