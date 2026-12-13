import { createRequire } from 'node:module';
import {
  action as parseAction,
  amount as parseAmount,
  asset as parseAsset,
  envelope as parseEnvelope,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, Core, State } from '@warppact/contracts-v2';

interface MeshCredential {
  readonly type: number;
  readonly hash: string;
}

interface MeshPointer {
  readonly slot: bigint;
  readonly txIndex: number;
  readonly certIndex: number;
}

interface MeshAddressProps {
  readonly type: number;
  readonly networkId?: number;
  readonly paymentPart?: MeshCredential;
  readonly delegationPart?: MeshCredential;
  readonly pointer?: MeshPointer;
}

interface MeshAddress {
  toBytes(): string;
  getProps(): MeshAddressProps;
}

interface MeshAddressConstructor {
  new (props: MeshAddressProps): MeshAddress;
  fromBytes(hex: string): MeshAddress;
}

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
  readonly Address: MeshAddressConstructor;
  readonly AddressType: {
    readonly BasePaymentKeyStakeKey: number;
    readonly EnterpriseScript: number;
    readonly PointerKey: number;
    readonly PointerScript: number;
  };
  readonly BaseAddress: {
    fromCredentials(networkId: number, payment: MeshCredential, stake: MeshCredential): { toAddress(): MeshAddress };
  };
  readonly CborReader: new (bytes: Uint8Array) => MeshCborReader;
  readonly ConstrPlutusData: new (alternative: bigint, data: MeshPlutusList) => MeshConstrPlutusData;
  readonly CredentialType: {
    readonly KeyHash: number;
    readonly ScriptHash: number;
  };
  readonly EnterpriseAddress: {
    fromCredentials(networkId: number, payment: MeshCredential): { toAddress(): MeshAddress };
  };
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
export const MAX_UINT = 9223372036854775807n;
export const MAX_FEE_BPS = 100n;

export const ACTION_CONSTRUCTORS = {
  Create: 0,
  Fund: 1,
  Configure: 2,
  Pay: 3,
  Withdraw: 4,
  Sweep: 5,
  Close: 6,
  Rotate: 7,
  Start: 8,
  Cancel: 9,
  Finish: 10,
  Allocate: 11,
} as const;

type Asset = State['balances'][number]['asset'];
type Owners = State['owners'];
type Recovery = NonNullable<State['recovery']>;
type Pending = NonNullable<State['pending']>;
type Balance = State['balances'][number];
type Window = State['settings']['vaultRules'][number]['windows'][number];
type HourSpan = State['settings']['vaultRules'][number]['hours'][number];
type Rule = State['settings']['vaultRules'][number];
type Merchant = State['settings']['merchants'][number];
type AssetThreshold = State['settings']['fee']['thresholdByAsset'][number];
type Fee = State['settings']['fee'];
type Settings = State['settings'];
type Grant = State['grants'][number];
type Counter = State['counters'][number];
export type Envelope = {
  ref: string;
  version: string;
  nonce: string;
  reserveIncrease: string;
  action: Action;
};

const HEX_EVEN_RE = /^(?:[0-9a-f]{2})*$/;
const HEX_NONEMPTY_RE = /^(?:[0-9a-f]{2})+$/;
const HASH28_RE = /^[0-9a-f]{56}$/;
const HASH32_RE = /^[0-9a-f]{64}$/;
const ADDRESS_HEX_RE = /^(?:[0-9a-f]{2}){29,128}$/;

function fail(message: string): never {
  throw new TypeError(message);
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
    fail('Integer out of uint63 range');
  }
  return cst.PlutusData.newInteger(n);
}

function pdBytes(hex: string): MeshPlutusData {
  if (!HEX_EVEN_RE.test(hex)) {
    fail('Invalid lowercase even hex byte string');
  }
  return cst.PlutusData.newBytes(Buffer.from(hex, 'hex'));
}

function pdBool(value: boolean): MeshPlutusData {
  if (typeof value !== 'boolean') {
    fail('Expected boolean');
  }
  return constr(value ? 1 : 0, []);
}

function pdOption<T>(value: T | null, encodeItem: (item: T) => MeshPlutusData): MeshPlutusData {
  return value === null ? constr(1, []) : constr(0, [encodeItem(value)]);
}

function pdCredential(type: number, hash: string): MeshPlutusData {
  if (!HASH28_RE.test(hash)) {
    fail('Invalid 28-byte credential hash');
  }
  return constr(type === cst.CredentialType.ScriptHash ? 1 : 0, [pdBytes(hash)]);
}

function encodeAddress(addressHex: string): MeshPlutusData {
  if (!ADDRESS_HEX_RE.test(addressHex)) {
    fail('Invalid raw address hex');
  }
  let addr: MeshAddress;
  try {
    addr = cst.Address.fromBytes(addressHex);
  } catch {
    fail('Malformed Shelley address bytes');
  }
  if (addr.toBytes().toLowerCase() !== addressHex) {
    fail('Non-canonical Shelley address bytes');
  }
  const props = addr.getProps();
  if (props.type < cst.AddressType.BasePaymentKeyStakeKey || props.type > cst.AddressType.EnterpriseScript) {
    fail('Unsupported address type for Plutus Address');
  }
  if (!props.paymentPart) {
    fail('Missing payment credential');
  }
  const payment = pdCredential(props.paymentPart.type, props.paymentPart.hash);
  let stake: MeshPlutusData;
  if (props.delegationPart) {
    stake = constr(0, [
      constr(0, [pdCredential(props.delegationPart.type, props.delegationPart.hash)]),
    ]);
  } else if (props.pointer) {
    const slot = BigInt(props.pointer.slot);
    const txIdx = BigInt(props.pointer.txIndex);
    const certIdx = BigInt(props.pointer.certIndex);
    if (slot < 0n || slot > MAX_UINT || txIdx < 0n || txIdx > MAX_UINT || certIdx < 0n || certIdx > MAX_UINT) {
      fail('Pointer coordinates out of uint63 range');
    }
    stake = constr(0, [
      constr(1, [pdInt(slot), pdInt(txIdx), pdInt(certIdx)]),
    ]);
  } else {
    stake = constr(1, []);
  }
  return constr(0, [payment, stake]);
}

function encodeAsset(a: Asset): MeshPlutusData {
  const checked = parseAsset(a);
  return constr(0, [pdBytes(checked.policy), pdBytes(checked.name)]);
}

function encodeOwnersData(o: Owners): MeshPlutusData {
  return constr(0, [pdInt(o.threshold), pdList(o.keys.map((k) => pdBytes(k)))]);
}

function encodeRecovery(r: Recovery): MeshPlutusData {
  return constr(0, [encodeOwnersData(r.owners), pdInt(r.delayMs)]);
}

function encodePending(p: Pending): MeshPlutusData {
  return constr(0, [encodeOwnersData(p.newOwners), pdInt(p.startMs)]);
}

function encodeBalance(b: Balance): MeshPlutusData {
  return constr(0, [encodeAsset(b.asset), pdInt(b.principal), pdInt(b.accrued)]);
}

function encodeWindow(w: Window): MeshPlutusData {
  return constr(0, [
    pdInt(w.kind),
    pdInt(w.anchorMs),
    pdInt(w.lengthMs),
    pdOption(w.cap, (v) => pdInt(v)),
    pdOption(w.count, (v) => pdInt(v)),
  ]);
}

function encodeHourSpan(h: HourSpan): MeshPlutusData {
  return constr(0, [pdInt(h.start), pdInt(h.end)]);
}

function encodeRule(r: Rule): MeshPlutusData {
  return constr(0, [
    encodeAsset(r.asset),
    pdOption(r.single, (v) => pdInt(v)),
    pdOption(r.total, (v) => pdInt(v)),
    pdOption(r.count, (v) => pdInt(v)),
    pdList(r.windows.map(encodeWindow)),
    pdList(r.hours.map(encodeHourSpan)),
    pdOption(r.approvalAbove, (v) => pdInt(v)),
    pdInt(r.maxNetworkFee),
    pdInt(r.maxAttachment),
    pdInt(r.maxCollateral),
  ]);
}

function encodeMerchant(m: Merchant): MeshPlutusData {
  return constr(0, [
    pdBytes(m.id),
    encodeAddress(m.addressData),
    pdList(m.rules.map(encodeRule)),
  ]);
}

function encodeAssetThreshold(t: AssetThreshold): MeshPlutusData {
  return constr(0, [encodeAsset(t.asset), pdInt(t.threshold)]);
}

function encodeFee(f: Fee): MeshPlutusData {
  return constr(0, [
    pdInt(f.bps),
    encodeAddress(f.destination),
    pdList(f.thresholdByAsset.map(encodeAssetThreshold)),
  ]);
}

function encodeSettings(s: Settings): MeshPlutusData {
  return constr(0, [
    pdList(s.vaultRules.map(encodeRule)),
    pdList(s.merchants.map(encodeMerchant)),
    pdList(s.deniedAddresses.map(encodeAddress)),
    encodeFee(s.fee),
    encodeOwnersData(s.approvalOwners),
  ]);
}

function encodeGrant(g: Grant): MeshPlutusData {
  return constr(0, [
    pdBytes(g.id),
    pdBytes(g.key),
    pdOption(g.sessionKey, (k) => pdBytes(k)),
    pdInt(g.start),
    pdInt(g.end),
    pdBool(g.active),
    pdList(g.rules.map(encodeRule)),
  ]);
}

function encodeCounter(c: Counter): MeshPlutusData {
  return constr(0, [
    pdInt(c.scope),
    pdBytes(c.id),
    encodeAsset(c.asset),
    pdInt(c.kind),
    pdInt(c.index),
    pdInt(c.spent),
    pdInt(c.count),
  ]);
}

function encodeStateData(input: State): MeshPlutusData {
  const s = parseState(input);
  return constr(0, [
    pdInt(s.version),
    pdInt(s.nonce),
    encodeOwnersData(s.owners),
    pdOption(s.recovery, encodeRecovery),
    pdBool(s.paused),
    pdInt(s.reserve),
    pdList(s.balances.map(encodeBalance)),
    encodeSettings(s.settings),
    pdList(s.grants.map(encodeGrant)),
    pdList(s.counters.map(encodeCounter)),
    pdOption(s.pending, encodePending),
  ]);
}

function encodeActionData(input: Action): MeshPlutusData {
  const a = parseAction(input);
  switch (a.name) {
    case 'Create':
      return constr(ACTION_CONSTRUCTORS.Create, []);
    case 'Fund':
      return constr(ACTION_CONSTRUCTORS.Fund, [encodeAsset(a.asset), pdInt(a.q)]);
    case 'Configure':
      return constr(ACTION_CONSTRUCTORS.Configure, [
        encodeSettings(a.settings),
        pdList(a.grants.map(encodeGrant)),
        pdBool(a.paused),
      ]);
    case 'Pay':
      return constr(ACTION_CONSTRUCTORS.Pay, [
        pdBytes(a.grant),
        pdBytes(a.merchant),
        encodeAsset(a.asset),
        pdInt(a.q),
        pdBytes(a.intent),
      ]);
    case 'Withdraw':
      return constr(ACTION_CONSTRUCTORS.Withdraw, [encodeAsset(a.asset), pdInt(a.q)]);
    case 'Sweep':
      return constr(ACTION_CONSTRUCTORS.Sweep, [encodeAsset(a.asset)]);
    case 'Close':
      return constr(ACTION_CONSTRUCTORS.Close, []);
    case 'Rotate':
      return constr(ACTION_CONSTRUCTORS.Rotate, [
        encodeOwnersData(a.owners),
        pdOption(a.recovery, encodeRecovery),
      ]);
    case 'Start':
      return constr(ACTION_CONSTRUCTORS.Start, [encodeOwnersData(a.newOwners)]);
    case 'Cancel':
      return constr(ACTION_CONSTRUCTORS.Cancel, []);
    case 'Finish':
      return constr(ACTION_CONSTRUCTORS.Finish, []);
    case 'Allocate':
      return constr(ACTION_CONSTRUCTORS.Allocate, [
        encodeAddress(a.targetAddress),
        pdBytes(a.datumHash),
        encodeAsset(a.asset),
        pdInt(a.q),
      ]);
  }
}

function encodeOutputRef(ref: string): MeshPlutusData {
  const parts = ref.split('#');
  if (parts.length !== 2) {
    fail('Invalid OutputReference');
  }
  return constr(0, [pdBytes(parts[0]), pdInt(parts[1])]);
}

function parsePlutusCbor(cborHex: string): MeshPlutusData {
  if (typeof cborHex !== 'string' || !HEX_NONEMPTY_RE.test(cborHex)) {
    fail('Invalid lowercase CBOR hex string');
  }
  const bytes = Buffer.from(cborHex, 'hex');
  const reader = new cst.CborReader(bytes);
  try {
    reader.readEncodedValue();
  } catch {
    fail('Malformed CBOR payload');
  }
  if (reader.getBytesRemaining() !== 0) {
    fail('Trailing bytes after CBOR PlutusData');
  }
  return cst.PlutusData.fromCbor(cborHex);
}

function expectConstr(pd: MeshPlutusData): { tag: number; fields: MeshPlutusData[] } {
  if (pd.getKind() !== cst.PlutusDataKind.ConstrPlutusData) {
    fail('Expected Plutus Constr');
  }
  const c = pd.asConstrPlutusData();
  if (!c) {
    fail('Expected Plutus Constr');
  }
  const alt = c.getAlternative();
  if (alt < 0n || alt > 127n) {
    fail('Unsupported Plutus constructor tag');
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
    fail(`Expected Constr(${expectedTag}) with ${expectedLen} fields, got Constr(${tag}) with ${fields.length}`);
  }
  return fields;
}

function expectList(pd: MeshPlutusData): MeshPlutusData[] {
  if (pd.getKind() !== cst.PlutusDataKind.List) {
    fail('Expected Plutus List');
  }
  const list = pd.asList();
  if (!list) {
    fail('Expected Plutus List');
  }
  const out: MeshPlutusData[] = [];
  for (let i = 0; i < list.getLength(); i += 1) {
    out.push(list.get(i));
  }
  return out;
}

function decodeBigInt(pd: MeshPlutusData): bigint {
  if (pd.getKind() !== cst.PlutusDataKind.Integer) {
    fail('Expected Plutus Integer');
  }
  const n = pd.asInteger();
  if (n === undefined || n < 0n || n > MAX_UINT) {
    fail('Plutus Integer out of uint63 range');
  }
  return n;
}

function decodeAmount(pd: MeshPlutusData): string {
  return decodeBigInt(pd).toString();
}

function decodePositiveAmount(pd: MeshPlutusData): string {
  const n = decodeBigInt(pd);
  if (n <= 0n) {
    fail('Expected positive uint63');
  }
  return n.toString();
}

function decodeBytes(pd: MeshPlutusData): string {
  if (pd.getKind() !== cst.PlutusDataKind.Bytes) {
    fail('Expected Plutus Bytes');
  }
  const raw = pd.asBoundedBytes();
  if (!raw) {
    fail('Expected Plutus Bytes');
  }
  return Buffer.from(raw).toString('hex');
}

function decodeBool(pd: MeshPlutusData): boolean {
  const { tag, fields } = expectConstr(pd);
  if (fields.length !== 0 || (tag !== 0 && tag !== 1)) {
    fail('Invalid Plutus Bool');
  }
  return tag === 1;
}

function decodeOption<T>(pd: MeshPlutusData, parseSome: (item: MeshPlutusData) => T): T | null {
  const { tag, fields } = expectConstr(pd);
  if (tag === 1 && fields.length === 0) {
    return null;
  }
  if (tag === 0 && fields.length === 1) {
    return parseSome(fields[0]);
  }
  fail('Invalid Plutus Option');
}

function decodeCredential(pd: MeshPlutusData): MeshCredential {
  const { tag, fields } = expectConstr(pd);
  if (fields.length !== 1 || (tag !== 0 && tag !== 1)) {
    fail('Invalid Plutus Credential');
  }
  const hash = decodeBytes(fields[0]);
  if (!HASH28_RE.test(hash)) {
    fail('Invalid credential hash length');
  }
  return {
    type: tag === 0 ? cst.CredentialType.KeyHash : cst.CredentialType.ScriptHash,
    hash,
  };
}

function decodeAddress(pd: MeshPlutusData, networkId: 0 | 1 = 0): string {
  const fields = expectExactConstr(pd, 0, 2);
  const paymentPart = decodeCredential(fields[0]);
  const stake = decodeOption(fields[1], (sc) => {
    const stakeConstr = expectConstr(sc);
    if (stakeConstr.tag === 0 && stakeConstr.fields.length === 1) {
      const cred = decodeCredential(stakeConstr.fields[0]);
      return { kind: 'inline' as const, cred };
    }
    if (stakeConstr.tag === 1 && stakeConstr.fields.length === 3) {
      const slot = decodeBigInt(stakeConstr.fields[0]);
      const txIndex = decodeBigInt(stakeConstr.fields[1]);
      const certIndex = decodeBigInt(stakeConstr.fields[2]);
      if (txIndex > BigInt(Number.MAX_SAFE_INTEGER) || certIndex > BigInt(Number.MAX_SAFE_INTEGER)) {
        fail('Pointer indices exceed JS safe integer');
      }
      return {
        kind: 'pointer' as const,
        slot,
        txIndex: Number(txIndex),
        certIndex: Number(certIndex),
      };
    }
    fail('Invalid Plutus StakeCredential');
  });

  let addr: MeshAddress;
  if (stake === null) {
    addr = cst.EnterpriseAddress.fromCredentials(networkId, paymentPart).toAddress();
  } else if (stake.kind === 'inline') {
    addr = cst.BaseAddress.fromCredentials(networkId, paymentPart, stake.cred).toAddress();
  } else {
    addr = new cst.Address({
      type:
        paymentPart.type === cst.CredentialType.ScriptHash
          ? cst.AddressType.PointerScript
          : cst.AddressType.PointerKey,
      networkId,
      paymentPart,
      pointer: {
        slot: stake.slot,
        txIndex: stake.txIndex,
        certIndex: stake.certIndex,
      },
    });
  }
  const hex = addr.toBytes().toLowerCase();
  if (!ADDRESS_HEX_RE.test(hex)) {
    fail('Decoded address exceeds 29..128 byte wire bound');
  }
  return hex;
}

function decodeAsset(pd: MeshPlutusData): Asset {
  const [p, n] = expectExactConstr(pd, 0, 2);
  return parseAsset({ policy: decodeBytes(p), name: decodeBytes(n) });
}

function decodeOwnersData(pd: MeshPlutusData): Owners {
  const [th, keysPd] = expectExactConstr(pd, 0, 2);
  return {
    threshold: decodePositiveAmount(th),
    keys: expectList(keysPd).map(decodeBytes),
  };
}

function decodeRecovery(pd: MeshPlutusData): Recovery {
  const [ownersPd, delayPd] = expectExactConstr(pd, 0, 2);
  return {
    owners: decodeOwnersData(ownersPd),
    delayMs: decodePositiveAmount(delayPd),
  };
}

function decodePending(pd: MeshPlutusData): Pending {
  const [ownersPd, startPd] = expectExactConstr(pd, 0, 2);
  return {
    newOwners: decodeOwnersData(ownersPd),
    startMs: decodeAmount(startPd),
  };
}

function decodeBalance(pd: MeshPlutusData): Balance {
  const [assetPd, principalPd, accruedPd] = expectExactConstr(pd, 0, 3);
  return {
    asset: decodeAsset(assetPd),
    principal: decodeAmount(principalPd),
    accrued: decodeAmount(accruedPd),
  };
}

function decodeWindow(pd: MeshPlutusData): Window {
  const [kindPd, anchorPd, lengthPd, capPd, countPd] = expectExactConstr(pd, 0, 5);
  const kind = decodeAmount(kindPd);
  if (kind !== '1' && kind !== '2' && kind !== '3' && kind !== '4') {
    fail('Invalid Window kind');
  }
  return {
    kind,
    anchorMs: decodeAmount(anchorPd),
    lengthMs: decodeAmount(lengthPd),
    cap: decodeOption(capPd, decodeAmount),
    count: decodeOption(countPd, decodeAmount),
  };
}

function decodeHourSpan(pd: MeshPlutusData): HourSpan {
  const [startPd, endPd] = expectExactConstr(pd, 0, 2);
  return {
    start: decodeAmount(startPd),
    end: decodeAmount(endPd),
  };
}

function decodeRule(pd: MeshPlutusData): Rule {
  const fields = expectExactConstr(pd, 0, 10);
  return {
    asset: decodeAsset(fields[0]),
    single: decodeOption(fields[1], decodeAmount),
    total: decodeOption(fields[2], decodeAmount),
    count: decodeOption(fields[3], decodeAmount),
    windows: expectList(fields[4]).map(decodeWindow),
    hours: expectList(fields[5]).map(decodeHourSpan),
    approvalAbove: decodeOption(fields[6], decodeAmount),
    maxNetworkFee: decodeAmount(fields[7]),
    maxAttachment: decodeAmount(fields[8]),
    maxCollateral: decodeAmount(fields[9]),
  };
}

function decodeMerchant(pd: MeshPlutusData, networkId: 0 | 1): Merchant {
  const [idPd, addrPd, rulesPd] = expectExactConstr(pd, 0, 3);
  return {
    id: decodeBytes(idPd),
    addressData: decodeAddress(addrPd, networkId),
    rules: expectList(rulesPd).map(decodeRule),
  };
}

function decodeAssetThreshold(pd: MeshPlutusData): AssetThreshold {
  const [assetPd, thPd] = expectExactConstr(pd, 0, 2);
  return {
    asset: decodeAsset(assetPd),
    threshold: decodePositiveAmount(thPd),
  };
}

function decodeFee(pd: MeshPlutusData, networkId: 0 | 1): Fee {
  const [bpsPd, destPd, thresholdsPd] = expectExactConstr(pd, 0, 3);
  return {
    bps: decodeAmount(bpsPd),
    destination: decodeAddress(destPd, networkId),
    thresholdByAsset: expectList(thresholdsPd).map(decodeAssetThreshold),
  };
}

function decodeSettings(pd: MeshPlutusData, networkId: 0 | 1): Settings {
  const [rulesPd, merchantsPd, deniedPd, feePd, approvalPd] = expectExactConstr(pd, 0, 5);
  return {
    vaultRules: expectList(rulesPd).map(decodeRule),
    merchants: expectList(merchantsPd).map((m) => decodeMerchant(m, networkId)),
    deniedAddresses: expectList(deniedPd).map((a) => decodeAddress(a, networkId)),
    fee: decodeFee(feePd, networkId),
    approvalOwners: decodeOwnersData(approvalPd),
  };
}

function decodeGrant(pd: MeshPlutusData): Grant {
  const fields = expectExactConstr(pd, 0, 7);
  return {
    id: decodeBytes(fields[0]),
    key: decodeBytes(fields[1]),
    sessionKey: decodeOption(fields[2], decodeBytes),
    start: decodeAmount(fields[3]),
    end: decodeAmount(fields[4]),
    active: decodeBool(fields[5]),
    rules: expectList(fields[6]).map(decodeRule),
  };
}

function decodeCounter(pd: MeshPlutusData): Counter {
  const fields = expectExactConstr(pd, 0, 7);
  const scope = decodeAmount(fields[0]);
  const kind = decodeAmount(fields[3]);
  if (scope !== '0' && scope !== '1' && scope !== '2') {
    fail('Invalid Counter scope');
  }
  if (kind !== '0' && kind !== '1' && kind !== '2' && kind !== '3' && kind !== '4') {
    fail('Invalid Counter kind');
  }
  return {
    scope,
    id: decodeBytes(fields[1]),
    asset: decodeAsset(fields[2]),
    kind,
    index: decodeAmount(fields[4]),
    spent: decodeAmount(fields[5]),
    count: decodeAmount(fields[6]),
  };
}

function decodeStateData(pd: MeshPlutusData, networkId: 0 | 1): State {
  const fields = expectExactConstr(pd, 0, 11);
  const decoded = {
    version: decodeAmount(fields[0]),
    nonce: decodeAmount(fields[1]),
    owners: decodeOwnersData(fields[2]),
    recovery: decodeOption(fields[3], decodeRecovery),
    paused: decodeBool(fields[4]),
    reserve: decodeAmount(fields[5]),
    balances: expectList(fields[6]).map(decodeBalance),
    settings: decodeSettings(fields[7], networkId),
    grants: expectList(fields[8]).map(decodeGrant),
    counters: expectList(fields[9]).map(decodeCounter),
    pending: decodeOption(fields[10], decodePending),
  };
  return parseState(decoded);
}

function decodeActionData(pd: MeshPlutusData, networkId: 0 | 1): Action {
  const { tag, fields } = expectConstr(pd);
  switch (tag) {
    case ACTION_CONSTRUCTORS.Create:
      if (fields.length !== 0) fail('Create expects 0 fields');
      return parseAction({ name: 'Create' });
    case ACTION_CONSTRUCTORS.Fund:
      if (fields.length !== 2) fail('Fund expects 2 fields');
      return parseAction({
        name: 'Fund',
        asset: decodeAsset(fields[0]),
        q: decodePositiveAmount(fields[1]),
      });
    case ACTION_CONSTRUCTORS.Configure:
      if (fields.length !== 3) fail('Configure expects 3 fields');
      return parseAction({
        name: 'Configure',
        settings: decodeSettings(fields[0], networkId),
        grants: expectList(fields[1]).map(decodeGrant),
        paused: decodeBool(fields[2]),
      });
    case ACTION_CONSTRUCTORS.Pay:
      if (fields.length !== 5) fail('Pay expects 5 fields');
      return parseAction({
        name: 'Pay',
        grant: decodeBytes(fields[0]),
        merchant: decodeBytes(fields[1]),
        asset: decodeAsset(fields[2]),
        q: decodePositiveAmount(fields[3]),
        intent: decodeBytes(fields[4]),
      });
    case ACTION_CONSTRUCTORS.Withdraw:
      if (fields.length !== 2) fail('Withdraw expects 2 fields');
      return parseAction({
        name: 'Withdraw',
        asset: decodeAsset(fields[0]),
        q: decodePositiveAmount(fields[1]),
      });
    case ACTION_CONSTRUCTORS.Sweep:
      if (fields.length !== 1) fail('Sweep expects 1 field');
      return parseAction({
        name: 'Sweep',
        asset: decodeAsset(fields[0]),
      });
    case ACTION_CONSTRUCTORS.Close:
      if (fields.length !== 0) fail('Close expects 0 fields');
      return parseAction({ name: 'Close' });
    case ACTION_CONSTRUCTORS.Rotate:
      if (fields.length !== 2) fail('Rotate expects 2 fields');
      return parseAction({
        name: 'Rotate',
        owners: decodeOwnersData(fields[0]),
        recovery: decodeOption(fields[1], decodeRecovery),
      });
    case ACTION_CONSTRUCTORS.Start:
      if (fields.length !== 1) fail('Start expects 1 field');
      return parseAction({
        name: 'Start',
        newOwners: decodeOwnersData(fields[0]),
      });
    case ACTION_CONSTRUCTORS.Cancel:
      if (fields.length !== 0) fail('Cancel expects 0 fields');
      return parseAction({ name: 'Cancel' });
    case ACTION_CONSTRUCTORS.Finish:
      if (fields.length !== 0) fail('Finish expects 0 fields');
      return parseAction({ name: 'Finish' });
    case ACTION_CONSTRUCTORS.Allocate:
      if (fields.length !== 4) fail('Allocate expects 4 fields');
      return parseAction({
        name: 'Allocate',
        targetAddress: decodeAddress(fields[0], networkId),
        datumHash: decodeBytes(fields[1]),
        asset: decodeAsset(fields[2]),
        q: decodePositiveAmount(fields[3]),
      });
    default:
      fail(`Unsupported Action constructor index ${tag}`);
  }
}

function compareHexBytes(a: string, b: string): number {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return Buffer.compare(ba, bb);
}

function compareAsset(a: Asset, b: Asset): number {
  const p = compareHexBytes(a.policy, b.policy);
  return p !== 0 ? p : compareHexBytes(a.name, b.name);
}

function compareAddress(aHex: string, bHex: string): number {
  const pa = cst.Address.fromBytes(aHex).getProps();
  const pb = cst.Address.fromBytes(bHex).getProps();
  if (!pa.paymentPart || !pb.paymentPart) {
    fail('Missing payment credential during address comparison');
  }
  const cmpCred = (c1: MeshCredential, c2: MeshCredential): number => {
    const t1 = c1.type === cst.CredentialType.ScriptHash ? 1 : 0;
    const t2 = c2.type === cst.CredentialType.ScriptHash ? 1 : 0;
    return t1 !== t2 ? t1 - t2 : compareHexBytes(c1.hash, c2.hash);
  };
  const pay = cmpCred(pa.paymentPart, pb.paymentPart);
  if (pay !== 0) return pay;

  const hasStakeA = Boolean(pa.delegationPart || pa.pointer);
  const hasStakeB = Boolean(pb.delegationPart || pb.pointer);
  if (hasStakeA && !hasStakeB) return -1;
  if (!hasStakeA && hasStakeB) return 1;
  if (!hasStakeA && !hasStakeB) return 0;
  if (pa.delegationPart && pb.pointer) return -1;
  if (pa.pointer && pb.delegationPart) return 1;
  if (pa.delegationPart && pb.delegationPart) {
    return cmpCred(pa.delegationPart, pb.delegationPart);
  }
  if (!pa.pointer || !pb.pointer) {
    fail('Invalid stake credential comparison');
  }
  const s1 = BigInt(pa.pointer.slot);
  const s2 = BigInt(pb.pointer.slot);
  if (s1 !== s2) return s1 < s2 ? -1 : 1;
  if (pa.pointer.txIndex !== pb.pointer.txIndex) {
    return pa.pointer.txIndex - pb.pointer.txIndex;
  }
  return pa.pointer.certIndex - pb.pointer.certIndex;
}

function isUniqueSorted<T>(xs: readonly T[], valid: (item: T) => boolean, cmp: (a: T, b: T) => number): boolean {
  for (let i = 0; i < xs.length; i += 1) {
    if (!valid(xs[i])) return false;
    if (i > 0 && cmp(xs[i - 1], xs[i]) >= 0) return false;
  }
  return true;
}

function isWellFormedOwners(o: Owners): boolean {
  const th = BigInt(o.threshold);
  return (
    o.keys.length >= 1 &&
    o.keys.length <= 5 &&
    th >= 1n &&
    th <= BigInt(o.keys.length) &&
    isUniqueSorted(o.keys, (k) => HASH28_RE.test(k), compareHexBytes)
  );
}

function isWellFormedRule(r: Rule): boolean {
  return (
    r.windows.length <= 4 &&
    isUniqueSorted(r.windows, () => true, (a, b) => Number(a.kind) - Number(b.kind)) &&
    r.hours.length <= 4 &&
    isUniqueSorted(
      r.hours,
      (h) => BigInt(h.start) <= BigInt(h.end),
      (a, b) => {
        const s1 = BigInt(a.start);
        const s2 = BigInt(b.start);
        if (s1 !== s2) return s1 < s2 ? -1 : 1;
        const e1 = BigInt(a.end);
        const e2 = BigInt(b.end);
        return e1 === e2 ? 0 : e1 < e2 ? -1 : 1;
      },
    )
  );
}

function isWellFormedRules(rs: readonly Rule[]): boolean {
  return rs.length <= 2 && isUniqueSorted(rs, isWellFormedRule, (a, b) => compareAsset(a.asset, b.asset));
}

export function isWellFormedState(input: State): boolean {
  try {
    const s = parseState(input);
    if (!isWellFormedOwners(s.owners)) return false;
    if (s.recovery !== null && (!isWellFormedOwners(s.recovery.owners) || BigInt(s.recovery.delayMs) <= 0n)) {
      return false;
    }
    if (
      s.balances.length < 1 ||
      s.balances.length > 2 ||
      !isUniqueSorted(s.balances, () => true, (a, b) => compareAsset(a.asset, b.asset))
    ) {
      return false;
    }
    if (!isWellFormedRules(s.settings.vaultRules)) return false;
    if (
      s.settings.merchants.length > 3 ||
      !isUniqueSorted(
        s.settings.merchants,
        (m) => HASH32_RE.test(m.id) && isWellFormedRules(m.rules),
        (a, b) => compareHexBytes(a.id, b.id),
      )
    ) {
      return false;
    }
    if (
      s.settings.deniedAddresses.length > 8 ||
      !isUniqueSorted(s.settings.deniedAddresses, () => true, compareAddress)
    ) {
      return false;
    }
    if (
      BigInt(s.settings.fee.bps) > MAX_FEE_BPS ||
      s.settings.fee.thresholdByAsset.length > 2 ||
      !isUniqueSorted(s.settings.fee.thresholdByAsset, () => true, (a, b) => compareAsset(a.asset, b.asset))
    ) {
      return false;
    }
    if (!isWellFormedOwners(s.settings.approvalOwners)) return false;
    if (
      s.grants.length > 2 ||
      !isUniqueSorted(
        s.grants,
        (g) => BigInt(g.start) <= BigInt(g.end) && isWellFormedRules(g.rules),
        (a, b) => compareHexBytes(a.id, b.id),
      )
    ) {
      return false;
    }
    if (
      s.counters.length > 60 ||
      !isUniqueSorted(s.counters, () => true, (a, b) => {
        if (a.scope !== b.scope) return Number(a.scope) - Number(b.scope);
        const idCmp = compareHexBytes(a.id, b.id);
        if (idCmp !== 0) return idCmp;
        const assetCmp = compareAsset(a.asset, b.asset);
        if (assetCmp !== 0) return assetCmp;
        if (a.kind !== b.kind) return Number(a.kind) - Number(b.kind);
        const i1 = BigInt(a.index);
        const i2 = BigInt(b.index);
        return i1 === i2 ? 0 : i1 < i2 ? -1 : 1;
      })
    ) {
      return false;
    }
    if (s.pending !== null && !isWellFormedOwners(s.pending.newOwners)) {
      return false;
    }
    encodeStateData(s);
    return true;
  } catch {
    return false;
  }
}

export async function encodeState(state: State): Promise<string> {
  return encodeStateData(state).toCbor().toLowerCase();
}

export async function decodeState(datumHex: string): Promise<State> {
  const pd = parsePlutusCbor(datumHex);
  return decodeStateData(pd, 0);
}

export function encodeAction(action: Action): string {
  return encodeActionData(action).toCbor().toLowerCase();
}

export function decodeAction(cborHex: string): Action {
  const pd = parsePlutusCbor(cborHex);
  return decodeActionData(pd, 0);
}

export function encodeEnvelope(input: Envelope): string {
  const env = parseEnvelope(input);
  return constr(0, [
    encodeOutputRef(env.ref),
    pdInt(env.version),
    pdInt(env.nonce),
    pdInt(env.reserveIncrease),
    encodeActionData(env.action),
  ])
    .toCbor()
    .toLowerCase();
}

export function decodeEnvelope(cborHex: string): Envelope {
  const pd = parsePlutusCbor(cborHex);
  const [refPd, verPd, noncePd, resPd, actPd] = expectExactConstr(pd, 0, 5);
  const [txIdPd, outIdxPd] = expectExactConstr(refPd, 0, 2);
  const ref = `${decodeBytes(txIdPd)}#${decodeAmount(outIdxPd)}`;
  return parseEnvelope({
    ref,
    version: decodeAmount(verPd),
    nonce: decodeAmount(noncePd),
    reserveIncrease: decodeAmount(resPd),
    action: decodeActionData(actPd, 0),
  });
}

export function encodeOwners(owners: Owners): string {
  if (!isWellFormedOwners(owners)) {
    fail('Invalid or unsorted Owners');
  }
  return encodeOwnersData(owners).toCbor().toLowerCase();
}

export function ownersHash(owners: Owners): string {
  const cborHex = encodeOwners(owners);
  return cst.PlutusData.fromCbor(cborHex).hash().toString().toLowerCase();
}

export function vaultId(policyId: string): string {
  if (!HASH28_RE.test(policyId)) {
    fail('Invalid 28-byte policy id');
  }
  return `${policyId}00000000`;
}

export class VaultCore implements Core {
  async encode(state: State): Promise<string> {
    return encodeState(state);
  }

  async decode(datumHex: string): Promise<State> {
    return decodeState(datumHex);
  }
}

export const core: Core = new VaultCore();

export function createCore(): Core {
  return new VaultCore();
}

export * from './tx-builder.ts';
export * from './s1-harness.ts';
