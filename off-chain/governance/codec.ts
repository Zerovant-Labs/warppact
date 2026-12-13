import { createRequire } from 'node:module';
import {
  action as parseAction,
  amount as parseAmount,
  asset as parseAsset,
  envelope as parseSpendEnvelope,
  state as parseState,
} from '@warppact/contracts-v2';
import type { Action, State } from '@warppact/contracts-v2';
import {
  ADDRESS_HEX_RE,
  EVEN_HEX_RE,
  HEX56_RE,
  HEX64_RE,
  MAX_OWNERS,
  MAX_UINT,
  NONEMPTY_HEX_RE,
  assertAmount,
  assertHex56,
  assertHex64,
  assertOutRef,
  assertPlainObject,
  blake2b256Hex,
  failGovernance,
} from './errors.ts';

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
export const MAX_FEE_BPS = 100n;
export const DEFAULT_RECOVERY_DELAY_MS = 604_800_000n;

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

export type Asset = State['balances'][number]['asset'];
export type Owners = State['owners'];
export type Recovery = NonNullable<State['recovery']>;
export type Pending = NonNullable<State['pending']>;
export type Balance = State['balances'][number];
export type Window = State['settings']['vaultRules'][number]['windows'][number];
export type HourSpan = State['settings']['vaultRules'][number]['hours'][number];
export type Rule = State['settings']['vaultRules'][number];
export type Merchant = State['settings']['merchants'][number];
export type AssetThreshold = State['settings']['fee']['thresholdByAsset'][number];
export type Fee = State['settings']['fee'];
export type Settings = State['settings'];
export type Grant = State['grants'][number];
export type Counter = State['counters'][number];

export type SpendEnvelope = {
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease: string;
  readonly action: Action;
};

export type GovernanceEnvelope = {
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease: string;
  readonly expiry: string;
  readonly digest: string;
  readonly signers: readonly string[];
  readonly action: Action;
};

export type ProposalDigestInput = {
  readonly genesis: string;
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly action: Action;
  readonly expiry: string;
};

function codecError(reason: string, message: string): never {
  failGovernance('INVALID', reason, message);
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
    codecError('UINT63_OUT_OF_RANGE', 'Integer out of uint63 range');
  }
  return cst.PlutusData.newInteger(n);
}

function pdBytes(hex: string): MeshPlutusData {
  if (!EVEN_HEX_RE.test(hex)) {
    codecError('INVALID_HEX', 'Invalid lowercase even hex byte string');
  }
  return cst.PlutusData.newBytes(Buffer.from(hex, 'hex'));
}

function pdBool(value: boolean): MeshPlutusData {
  if (typeof value !== 'boolean') {
    codecError('EXPECTED_BOOL', 'Expected boolean');
  }
  return constr(value ? 1 : 0, []);
}

function pdOption<T>(value: T | null, encodeItem: (item: T) => MeshPlutusData): MeshPlutusData {
  return value === null ? constr(1, []) : constr(0, [encodeItem(value)]);
}

function pdCredential(type: number, hash: string): MeshPlutusData {
  if (!HEX56_RE.test(hash)) {
    codecError('INVALID_CREDENTIAL', 'Invalid 28-byte credential hash');
  }
  return constr(type === cst.CredentialType.ScriptHash ? 1 : 0, [pdBytes(hash)]);
}

function encodeAddressData(addressHex: string): MeshPlutusData {
  if (!ADDRESS_HEX_RE.test(addressHex)) {
    codecError('INVALID_ADDRESS', 'Invalid raw address hex');
  }
  let addr: MeshAddress;
  try {
    addr = cst.Address.fromBytes(addressHex);
  } catch {
    codecError('MALFORMED_ADDRESS', 'Malformed Shelley address bytes');
  }
  if (addr.toBytes().toLowerCase() !== addressHex) {
    codecError('NON_CANONICAL_ADDRESS', 'Non-canonical Shelley address bytes');
  }
  const props = addr.getProps();
  if (props.type < cst.AddressType.BasePaymentKeyStakeKey || props.type > cst.AddressType.EnterpriseScript) {
    codecError('UNSUPPORTED_ADDRESS', 'Unsupported address type for Plutus Address');
  }
  if (!props.paymentPart) {
    codecError('MISSING_PAYMENT_PART', 'Missing payment credential');
  }
  const payment = pdCredential(props.paymentPart.type, props.paymentPart.hash);
  let stake: MeshPlutusData;
  if (props.delegationPart) {
    stake = constr(0, [constr(0, [pdCredential(props.delegationPart.type, props.delegationPart.hash)])]);
  } else if (props.pointer) {
    const slot = BigInt(props.pointer.slot);
    const txIdx = BigInt(props.pointer.txIndex);
    const certIdx = BigInt(props.pointer.certIndex);
    if (slot < 0n || slot > MAX_UINT || txIdx < 0n || txIdx > MAX_UINT || certIdx < 0n || certIdx > MAX_UINT) {
      codecError('POINTER_OUT_OF_RANGE', 'Pointer coordinates out of uint63 range');
    }
    stake = constr(0, [constr(1, [pdInt(slot), pdInt(txIdx), pdInt(certIdx)])]);
  } else {
    stake = constr(1, []);
  }
  return constr(0, [payment, stake]);
}

function encodeOutputRefData(ref: string): MeshPlutusData {
  const checked = assertOutRef(ref, 'ref');
  const [txId, outIdx] = checked.split('#');
  return constr(0, [pdBytes(txId), pdInt(outIdx)]);
}

function encodeAssetData(a: Asset): MeshPlutusData {
  const checked = parseAsset(a);
  return constr(0, [pdBytes(checked.policy), pdBytes(checked.name)]);
}

function encodeOwnersData(o: Owners): MeshPlutusData {
  if (!isWellFormedOwners(o)) {
    codecError('MALFORMED_OWNERS', 'Owners must have 1..5 unique sorted 28-byte keys and 1 <= threshold <= len');
  }
  return constr(0, [pdInt(o.threshold), pdList(o.keys.map((k) => pdBytes(k)))]);
}

function encodeRecoveryData(r: Recovery): MeshPlutusData {
  if (!isWellFormedRecovery(r)) {
    codecError('MALFORMED_RECOVERY', 'Recovery requires well-formed owners and positive delayMs');
  }
  return constr(0, [encodeOwnersData(r.owners), pdInt(r.delayMs)]);
}

function encodePendingData(p: Pending): MeshPlutusData {
  if (!isWellFormedOwners(p.newOwners)) {
    codecError('MALFORMED_PENDING', 'Pending.newOwners must be well-formed');
  }
  return constr(0, [encodeOwnersData(p.newOwners), pdInt(p.startMs)]);
}

function encodeBalanceData(b: Balance): MeshPlutusData {
  return constr(0, [encodeAssetData(b.asset), pdInt(b.principal), pdInt(b.accrued)]);
}

function encodeWindowData(w: Window): MeshPlutusData {
  return constr(0, [
    pdInt(w.kind),
    pdInt(w.anchorMs),
    pdInt(w.lengthMs),
    pdOption(w.cap, (v) => pdInt(v)),
    pdOption(w.count, (v) => pdInt(v)),
  ]);
}

function encodeHourSpanData(h: HourSpan): MeshPlutusData {
  return constr(0, [pdInt(h.start), pdInt(h.end)]);
}

function encodeRuleData(r: Rule): MeshPlutusData {
  return constr(0, [
    encodeAssetData(r.asset),
    pdOption(r.single, (v) => pdInt(v)),
    pdOption(r.total, (v) => pdInt(v)),
    pdOption(r.count, (v) => pdInt(v)),
    pdList(r.windows.map(encodeWindowData)),
    pdList(r.hours.map(encodeHourSpanData)),
    pdOption(r.approvalAbove, (v) => pdInt(v)),
    pdInt(r.maxNetworkFee),
    pdInt(r.maxAttachment),
    pdInt(r.maxCollateral),
  ]);
}

function encodeMerchantData(m: Merchant): MeshPlutusData {
  return constr(0, [pdBytes(m.id), encodeAddressData(m.addressData), pdList(m.rules.map(encodeRuleData))]);
}

function encodeAssetThresholdData(t: AssetThreshold): MeshPlutusData {
  return constr(0, [encodeAssetData(t.asset), pdInt(t.threshold)]);
}

function encodeFeeData(f: Fee): MeshPlutusData {
  return constr(0, [
    pdInt(f.bps),
    encodeAddressData(f.destination),
    pdList(f.thresholdByAsset.map(encodeAssetThresholdData)),
  ]);
}

function encodeSettingsData(s: Settings): MeshPlutusData {
  if (!isWellFormedSettings(s)) {
    codecError('MALFORMED_SETTINGS', 'Settings fails structural or canonical ordering invariants');
  }
  return constr(0, [
    pdList(s.vaultRules.map(encodeRuleData)),
    pdList(s.merchants.map(encodeMerchantData)),
    pdList(s.deniedAddresses.map(encodeAddressData)),
    encodeFeeData(s.fee),
    encodeOwnersData(s.approvalOwners),
  ]);
}

function encodeGrantData(g: Grant): MeshPlutusData {
  return constr(0, [
    pdBytes(g.id),
    pdBytes(g.key),
    pdOption(g.sessionKey, (k) => pdBytes(k)),
    pdInt(g.start),
    pdInt(g.end),
    pdBool(g.active),
    pdList(g.rules.map(encodeRuleData)),
  ]);
}

function encodeCounterData(c: Counter): MeshPlutusData {
  return constr(0, [
    pdInt(c.scope),
    pdBytes(c.id),
    encodeAssetData(c.asset),
    pdInt(c.kind),
    pdInt(c.index),
    pdInt(c.spent),
    pdInt(c.count),
  ]);
}

function encodeStateData(input: State): MeshPlutusData {
  let s: State;
  try {
    s = parseState(input);
  } catch {
    codecError('INVALID_STATE', 'State fails shared/v2 schema validation');
  }
  if (!isWellFormedState(s)) {
    codecError('MALFORMED_STATE', 'State fails canonical ordering or bounds invariants');
  }
  return constr(0, [
    pdInt(s.version),
    pdInt(s.nonce),
    encodeOwnersData(s.owners),
    pdOption(s.recovery, encodeRecoveryData),
    pdBool(s.paused),
    pdInt(s.reserve),
    pdList(s.balances.map(encodeBalanceData)),
    encodeSettingsData(s.settings),
    pdList(s.grants.map(encodeGrantData)),
    pdList(s.counters.map(encodeCounterData)),
    pdOption(s.pending, encodePendingData),
  ]);
}

function encodeActionData(input: Action): MeshPlutusData {
  let a: Action;
  try {
    a = parseAction(input);
  } catch {
    codecError('INVALID_ACTION', 'Action fails shared/v2 schema validation');
  }
  switch (a.name) {
    case 'Create':
      return constr(ACTION_CONSTRUCTORS.Create, []);
    case 'Fund':
      return constr(ACTION_CONSTRUCTORS.Fund, [encodeAssetData(a.asset), pdInt(a.q)]);
    case 'Configure':
      if (!isWellFormedGrants(a.grants)) {
        codecError('MALFORMED_GRANTS', 'Configure.grants fails canonical ordering or bounds');
      }
      return constr(ACTION_CONSTRUCTORS.Configure, [
        encodeSettingsData(a.settings),
        pdList(a.grants.map(encodeGrantData)),
        pdBool(a.paused),
      ]);
    case 'Pay':
      return constr(ACTION_CONSTRUCTORS.Pay, [
        pdBytes(a.grant),
        pdBytes(a.merchant),
        encodeAssetData(a.asset),
        pdInt(a.q),
        pdBytes(a.intent),
      ]);
    case 'Withdraw':
      return constr(ACTION_CONSTRUCTORS.Withdraw, [encodeAssetData(a.asset), pdInt(a.q)]);
    case 'Sweep':
      return constr(ACTION_CONSTRUCTORS.Sweep, [encodeAssetData(a.asset)]);
    case 'Close':
      return constr(ACTION_CONSTRUCTORS.Close, []);
    case 'Rotate':
      if (a.recovery !== null && !isWellFormedRecovery(a.recovery)) {
        codecError('MALFORMED_RECOVERY', 'Rotate.recovery fails invariants');
      }
      return constr(ACTION_CONSTRUCTORS.Rotate, [
        encodeOwnersData(a.owners),
        pdOption(a.recovery, encodeRecoveryData),
      ]);
    case 'Start':
      return constr(ACTION_CONSTRUCTORS.Start, [encodeOwnersData(a.newOwners)]);
    case 'Cancel':
      return constr(ACTION_CONSTRUCTORS.Cancel, []);
    case 'Finish':
      return constr(ACTION_CONSTRUCTORS.Finish, []);
    case 'Allocate':
      return constr(ACTION_CONSTRUCTORS.Allocate, [
        encodeAddressData(a.targetAddress),
        pdBytes(a.datumHash),
        encodeAssetData(a.asset),
        pdInt(a.q),
      ]);
  }
}

function parsePlutusCbor(cborHex: string): MeshPlutusData {
  if (typeof cborHex !== 'string' || !NONEMPTY_HEX_RE.test(cborHex)) {
    codecError('INVALID_CBOR', 'Invalid lowercase CBOR hex string');
  }
  const bytes = Buffer.from(cborHex, 'hex');
  const reader = new cst.CborReader(bytes);
  try {
    reader.readEncodedValue();
  } catch {
    codecError('MALFORMED_CBOR', 'Malformed CBOR payload');
  }
  if (reader.getBytesRemaining() !== 0) {
    codecError('TRAILING_CBOR', 'Trailing bytes after CBOR PlutusData');
  }
  try {
    return cst.PlutusData.fromCbor(cborHex);
  } catch {
    codecError('MALFORMED_PLUTUS_DATA', 'CBOR payload is not valid PlutusData');
  }
}

function expectConstr(pd: MeshPlutusData): { tag: number; fields: MeshPlutusData[] } {
  if (pd.getKind() !== cst.PlutusDataKind.ConstrPlutusData) {
    codecError('EXPECTED_CONSTR', 'Expected Plutus Constr');
  }
  const c = pd.asConstrPlutusData();
  if (!c) {
    codecError('EXPECTED_CONSTR', 'Expected Plutus Constr');
  }
  const alt = c.getAlternative();
  if (alt < 0n || alt > 127n) {
    codecError('UNSUPPORTED_TAG', 'Unsupported Plutus constructor tag');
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
    codecError(
      'CONSTR_MISMATCH',
      `Expected Constr(${expectedTag}) with ${expectedLen} fields, got Constr(${tag}) with ${fields.length}`,
    );
  }
  return fields;
}

function expectList(pd: MeshPlutusData): MeshPlutusData[] {
  if (pd.getKind() !== cst.PlutusDataKind.List) {
    codecError('EXPECTED_LIST', 'Expected Plutus List');
  }
  const list = pd.asList();
  if (!list) {
    codecError('EXPECTED_LIST', 'Expected Plutus List');
  }
  const out: MeshPlutusData[] = [];
  for (let i = 0; i < list.getLength(); i += 1) {
    out.push(list.get(i));
  }
  return out;
}

function decodeBigInt(pd: MeshPlutusData): bigint {
  if (pd.getKind() !== cst.PlutusDataKind.Integer) {
    codecError('EXPECTED_INT', 'Expected Plutus Integer');
  }
  const n = pd.asInteger();
  if (n === undefined || n < 0n || n > MAX_UINT) {
    codecError('UINT63_OUT_OF_RANGE', 'Plutus Integer out of uint63 range');
  }
  return n;
}

function decodeAmount(pd: MeshPlutusData): string {
  return decodeBigInt(pd).toString();
}

function decodePositiveAmount(pd: MeshPlutusData): string {
  const n = decodeBigInt(pd);
  if (n <= 0n) {
    codecError('EXPECTED_POSITIVE', 'Expected positive uint63');
  }
  return n.toString();
}

function decodeBytes(pd: MeshPlutusData): string {
  if (pd.getKind() !== cst.PlutusDataKind.Bytes) {
    codecError('EXPECTED_BYTES', 'Expected Plutus Bytes');
  }
  const raw = pd.asBoundedBytes();
  if (!raw) {
    codecError('EXPECTED_BYTES', 'Expected Plutus Bytes');
  }
  return Buffer.from(raw).toString('hex');
}

function decodeBool(pd: MeshPlutusData): boolean {
  const { tag, fields } = expectConstr(pd);
  if (fields.length !== 0 || (tag !== 0 && tag !== 1)) {
    codecError('INVALID_BOOL', 'Invalid Plutus Bool');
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
  codecError('INVALID_OPTION', 'Invalid Plutus Option');
}

function decodeCredential(pd: MeshPlutusData): MeshCredential {
  const { tag, fields } = expectConstr(pd);
  if (fields.length !== 1 || (tag !== 0 && tag !== 1)) {
    codecError('INVALID_CREDENTIAL', 'Invalid Plutus Credential');
  }
  const hash = decodeBytes(fields[0]);
  if (!HEX56_RE.test(hash)) {
    codecError('INVALID_CREDENTIAL_HASH', 'Invalid credential hash length');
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
      return { kind: 'inline' as const, cred: decodeCredential(stakeConstr.fields[0]) };
    }
    if (stakeConstr.tag === 1 && stakeConstr.fields.length === 3) {
      const slot = decodeBigInt(stakeConstr.fields[0]);
      const txIndex = decodeBigInt(stakeConstr.fields[1]);
      const certIndex = decodeBigInt(stakeConstr.fields[2]);
      if (txIndex > BigInt(Number.MAX_SAFE_INTEGER) || certIndex > BigInt(Number.MAX_SAFE_INTEGER)) {
        codecError('POINTER_OVERFLOW', 'Pointer indices exceed JS safe integer');
      }
      return {
        kind: 'pointer' as const,
        slot,
        txIndex: Number(txIndex),
        certIndex: Number(certIndex),
      };
    }
    codecError('INVALID_STAKE_CRED', 'Invalid Plutus StakeCredential');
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
    codecError('ADDRESS_RANGE', 'Decoded address exceeds 29..128 byte wire bound');
  }
  return hex;
}

function decodeAssetData(pd: MeshPlutusData): Asset {
  const [p, n] = expectExactConstr(pd, 0, 2);
  try {
    return parseAsset({ policy: decodeBytes(p), name: decodeBytes(n) });
  } catch {
    codecError('INVALID_ASSET', 'Invalid Plutus AssetId');
  }
}

function decodeOwnersData(pd: MeshPlutusData): Owners {
  const [th, keysPd] = expectExactConstr(pd, 0, 2);
  const owners: Owners = {
    threshold: decodePositiveAmount(th),
    keys: expectList(keysPd).map(decodeBytes),
  };
  if (!isWellFormedOwners(owners)) {
    codecError('MALFORMED_OWNERS', 'Decoded Owners fails uniqueness, sorting, or threshold checks');
  }
  return owners;
}

function decodeRecoveryData(pd: MeshPlutusData): Recovery {
  const [ownersPd, delayPd] = expectExactConstr(pd, 0, 2);
  return {
    owners: decodeOwnersData(ownersPd),
    delayMs: decodePositiveAmount(delayPd),
  };
}

function decodePendingData(pd: MeshPlutusData): Pending {
  const [ownersPd, startPd] = expectExactConstr(pd, 0, 2);
  return {
    newOwners: decodeOwnersData(ownersPd),
    startMs: decodeAmount(startPd),
  };
}

function decodeBalanceData(pd: MeshPlutusData): Balance {
  const [assetPd, principalPd, accruedPd] = expectExactConstr(pd, 0, 3);
  return {
    asset: decodeAssetData(assetPd),
    principal: decodeAmount(principalPd),
    accrued: decodeAmount(accruedPd),
  };
}

function decodeWindowData(pd: MeshPlutusData): Window {
  const [kindPd, anchorPd, lengthPd, capPd, countPd] = expectExactConstr(pd, 0, 5);
  const kind = decodeAmount(kindPd);
  if (kind !== '1' && kind !== '2' && kind !== '3' && kind !== '4') {
    codecError('INVALID_WINDOW_KIND', 'Invalid Window kind');
  }
  return {
    kind,
    anchorMs: decodeAmount(anchorPd),
    lengthMs: decodeAmount(lengthPd),
    cap: decodeOption(capPd, decodeAmount),
    count: decodeOption(countPd, decodeAmount),
  };
}

function decodeHourSpanData(pd: MeshPlutusData): HourSpan {
  const [startPd, endPd] = expectExactConstr(pd, 0, 2);
  return {
    start: decodeAmount(startPd),
    end: decodeAmount(endPd),
  };
}

function decodeRuleData(pd: MeshPlutusData): Rule {
  const fields = expectExactConstr(pd, 0, 10);
  return {
    asset: decodeAssetData(fields[0]),
    single: decodeOption(fields[1], decodeAmount),
    total: decodeOption(fields[2], decodeAmount),
    count: decodeOption(fields[3], decodeAmount),
    windows: expectList(fields[4]).map(decodeWindowData),
    hours: expectList(fields[5]).map(decodeHourSpanData),
    approvalAbove: decodeOption(fields[6], decodeAmount),
    maxNetworkFee: decodeAmount(fields[7]),
    maxAttachment: decodeAmount(fields[8]),
    maxCollateral: decodeAmount(fields[9]),
  };
}

function decodeMerchantData(pd: MeshPlutusData, networkId: 0 | 1): Merchant {
  const [idPd, addrPd, rulesPd] = expectExactConstr(pd, 0, 3);
  return {
    id: decodeBytes(idPd),
    addressData: decodeAddress(addrPd, networkId),
    rules: expectList(rulesPd).map(decodeRuleData),
  };
}

function decodeAssetThresholdData(pd: MeshPlutusData): AssetThreshold {
  const [assetPd, thPd] = expectExactConstr(pd, 0, 2);
  return {
    asset: decodeAssetData(assetPd),
    threshold: decodePositiveAmount(thPd),
  };
}

function decodeFeeData(pd: MeshPlutusData, networkId: 0 | 1): Fee {
  const [bpsPd, destPd, thresholdsPd] = expectExactConstr(pd, 0, 3);
  return {
    bps: decodeAmount(bpsPd),
    destination: decodeAddress(destPd, networkId),
    thresholdByAsset: expectList(thresholdsPd).map(decodeAssetThresholdData),
  };
}

function decodeSettingsData(pd: MeshPlutusData, networkId: 0 | 1): Settings {
  const [rulesPd, merchantsPd, deniedPd, feePd, approvalPd] = expectExactConstr(pd, 0, 5);
  return {
    vaultRules: expectList(rulesPd).map(decodeRuleData),
    merchants: expectList(merchantsPd).map((m) => decodeMerchantData(m, networkId)),
    deniedAddresses: expectList(deniedPd).map((a) => decodeAddress(a, networkId)),
    fee: decodeFeeData(feePd, networkId),
    approvalOwners: decodeOwnersData(approvalPd),
  };
}

function decodeGrantData(pd: MeshPlutusData): Grant {
  const fields = expectExactConstr(pd, 0, 7);
  return {
    id: decodeBytes(fields[0]),
    key: decodeBytes(fields[1]),
    sessionKey: decodeOption(fields[2], decodeBytes),
    start: decodeAmount(fields[3]),
    end: decodeAmount(fields[4]),
    active: decodeBool(fields[5]),
    rules: expectList(fields[6]).map(decodeRuleData),
  };
}

function decodeCounterData(pd: MeshPlutusData): Counter {
  const fields = expectExactConstr(pd, 0, 7);
  const scope = decodeAmount(fields[0]);
  const kind = decodeAmount(fields[3]);
  if (scope !== '0' && scope !== '1' && scope !== '2') {
    codecError('INVALID_COUNTER_SCOPE', 'Invalid Counter scope');
  }
  if (kind !== '0' && kind !== '1' && kind !== '2' && kind !== '3' && kind !== '4') {
    codecError('INVALID_COUNTER_KIND', 'Invalid Counter kind');
  }
  return {
    scope,
    id: decodeBytes(fields[1]),
    asset: decodeAssetData(fields[2]),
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
    recovery: decodeOption(fields[3], decodeRecoveryData),
    paused: decodeBool(fields[4]),
    reserve: decodeAmount(fields[5]),
    balances: expectList(fields[6]).map(decodeBalanceData),
    settings: decodeSettingsData(fields[7], networkId),
    grants: expectList(fields[8]).map(decodeGrantData),
    counters: expectList(fields[9]).map(decodeCounterData),
    pending: decodeOption(fields[10], decodePendingData),
  };
  let checked: State;
  try {
    checked = parseState(decoded);
  } catch {
    codecError('INVALID_STATE', 'Decoded State fails shared/v2 schema');
  }
  if (!isWellFormedState(checked)) {
    codecError('MALFORMED_STATE', 'Decoded State fails structural invariants');
  }
  return checked;
}

function decodeActionData(pd: MeshPlutusData, networkId: 0 | 1): Action {
  const { tag, fields } = expectConstr(pd);
  let candidate: unknown;
  switch (tag) {
    case ACTION_CONSTRUCTORS.Create:
      if (fields.length !== 0) codecError('INVALID_ACTION_FIELDS', 'Create expects 0 fields');
      candidate = { name: 'Create' };
      break;
    case ACTION_CONSTRUCTORS.Fund:
      if (fields.length !== 2) codecError('INVALID_ACTION_FIELDS', 'Fund expects 2 fields');
      candidate = { name: 'Fund', asset: decodeAssetData(fields[0]), q: decodePositiveAmount(fields[1]) };
      break;
    case ACTION_CONSTRUCTORS.Configure:
      if (fields.length !== 3) codecError('INVALID_ACTION_FIELDS', 'Configure expects 3 fields');
      candidate = {
        name: 'Configure',
        settings: decodeSettingsData(fields[0], networkId),
        grants: expectList(fields[1]).map(decodeGrantData),
        paused: decodeBool(fields[2]),
      };
      break;
    case ACTION_CONSTRUCTORS.Pay:
      if (fields.length !== 5) codecError('INVALID_ACTION_FIELDS', 'Pay expects 5 fields');
      candidate = {
        name: 'Pay',
        grant: decodeBytes(fields[0]),
        merchant: decodeBytes(fields[1]),
        asset: decodeAssetData(fields[2]),
        q: decodePositiveAmount(fields[3]),
        intent: decodeBytes(fields[4]),
      };
      break;
    case ACTION_CONSTRUCTORS.Withdraw:
      if (fields.length !== 2) codecError('INVALID_ACTION_FIELDS', 'Withdraw expects 2 fields');
      candidate = { name: 'Withdraw', asset: decodeAssetData(fields[0]), q: decodePositiveAmount(fields[1]) };
      break;
    case ACTION_CONSTRUCTORS.Sweep:
      if (fields.length !== 1) codecError('INVALID_ACTION_FIELDS', 'Sweep expects 1 field');
      candidate = { name: 'Sweep', asset: decodeAssetData(fields[0]) };
      break;
    case ACTION_CONSTRUCTORS.Close:
      if (fields.length !== 0) codecError('INVALID_ACTION_FIELDS', 'Close expects 0 fields');
      candidate = { name: 'Close' };
      break;
    case ACTION_CONSTRUCTORS.Rotate:
      if (fields.length !== 2) codecError('INVALID_ACTION_FIELDS', 'Rotate expects 2 fields');
      candidate = {
        name: 'Rotate',
        owners: decodeOwnersData(fields[0]),
        recovery: decodeOption(fields[1], decodeRecoveryData),
      };
      break;
    case ACTION_CONSTRUCTORS.Start:
      if (fields.length !== 1) codecError('INVALID_ACTION_FIELDS', 'Start expects 1 field');
      candidate = { name: 'Start', newOwners: decodeOwnersData(fields[0]) };
      break;
    case ACTION_CONSTRUCTORS.Cancel:
      if (fields.length !== 0) codecError('INVALID_ACTION_FIELDS', 'Cancel expects 0 fields');
      candidate = { name: 'Cancel' };
      break;
    case ACTION_CONSTRUCTORS.Finish:
      if (fields.length !== 0) codecError('INVALID_ACTION_FIELDS', 'Finish expects 0 fields');
      candidate = { name: 'Finish' };
      break;
    case ACTION_CONSTRUCTORS.Allocate:
      if (fields.length !== 4) codecError('INVALID_ACTION_FIELDS', 'Allocate expects 4 fields');
      candidate = {
        name: 'Allocate',
        targetAddress: decodeAddress(fields[0], networkId),
        datumHash: decodeBytes(fields[1]),
        asset: decodeAssetData(fields[2]),
        q: decodePositiveAmount(fields[3]),
      };
      break;
    default:
      codecError('UNSUPPORTED_ACTION_TAG', `Unsupported Action constructor index ${tag}`);
  }
  try {
    return parseAction(candidate);
  } catch {
    codecError('INVALID_ACTION', 'Decoded Action fails shared/v2 schema');
  }
}

function decodeOutRefData(pd: MeshPlutusData): string {
  const [txIdPd, idxPd] = expectExactConstr(pd, 0, 2);
  return assertOutRef(`${decodeBytes(txIdPd)}#${decodeAmount(idxPd)}`, 'ref');
}

export function compareHexBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function compareAsset(a: Asset, b: Asset): number {
  const p = compareHexBytes(a.policy, b.policy);
  return p !== 0 ? p : compareHexBytes(a.name, b.name);
}

export function compareAddress(aHex: string, bHex: string): number {
  const pa = cst.Address.fromBytes(aHex).getProps();
  const pb = cst.Address.fromBytes(bHex).getProps();
  if (!pa.paymentPart || !pb.paymentPart) {
    codecError('MISSING_PAYMENT_PART', 'Missing payment credential during address comparison');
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
    codecError('INVALID_POINTER', 'Invalid stake credential comparison');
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

export function isUniqueSortedKeys(keys: readonly string[]): boolean {
  return isUniqueSorted(keys, (k) => HEX56_RE.test(k), compareHexBytes);
}

export function isWellFormedOwners(o: Owners): boolean {
  try {
    const th = BigInt(parseAmount(o.threshold));
    return (
      o.keys.length >= 1 &&
      o.keys.length <= MAX_OWNERS &&
      th >= 1n &&
      th <= BigInt(o.keys.length) &&
      isUniqueSortedKeys(o.keys)
    );
  } catch {
    return false;
  }
}

export function isWellFormedRecovery(r: Recovery): boolean {
  try {
    return isWellFormedOwners(r.owners) && BigInt(parseAmount(r.delayMs)) > 0n;
  } catch {
    return false;
  }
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

export function isWellFormedSettings(s: Settings): boolean {
  try {
    if (!isWellFormedRules(s.vaultRules)) return false;
    if (
      s.merchants.length > 3 ||
      !isUniqueSorted(
        s.merchants,
        (m) => HEX64_RE.test(m.id) && isWellFormedRules(m.rules),
        (a, b) => compareHexBytes(a.id, b.id),
      )
    ) {
      return false;
    }
    if (
      s.deniedAddresses.length > 8 ||
      !isUniqueSorted(s.deniedAddresses, (a) => ADDRESS_HEX_RE.test(a), compareAddress)
    ) {
      return false;
    }
    if (
      BigInt(s.fee.bps) > MAX_FEE_BPS ||
      s.fee.thresholdByAsset.length > 2 ||
      !isUniqueSorted(s.fee.thresholdByAsset, () => true, (a, b) => compareAsset(a.asset, b.asset))
    ) {
      return false;
    }
    if (!isWellFormedOwners(s.approvalOwners)) return false;
    return true;
  } catch {
    return false;
  }
}

export function isWellFormedGrants(grants: readonly Grant[]): boolean {
  return (
    grants.length <= 2 &&
    isUniqueSorted(
      grants,
      (g) => BigInt(g.start) <= BigInt(g.end) && isWellFormedRules(g.rules),
      (a, b) => compareHexBytes(a.id, b.id),
    )
  );
}

export function isWellFormedState(input: State): boolean {
  try {
    const s = parseState(input);
    if (!isWellFormedOwners(s.owners)) return false;
    if (s.recovery !== null && !isWellFormedRecovery(s.recovery)) return false;
    if (
      s.balances.length < 1 ||
      s.balances.length > 2 ||
      !isUniqueSorted(s.balances, () => true, (a, b) => compareAsset(a.asset, b.asset))
    ) {
      return false;
    }
    if (!isWellFormedSettings(s.settings)) return false;
    if (!isWellFormedGrants(s.grants)) return false;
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
    if (s.pending !== null && !isWellFormedOwners(s.pending.newOwners)) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseGovernanceEnvelope(input: unknown): GovernanceEnvelope {
  const obj = assertPlainObject(
    input,
    ['ref', 'version', 'nonce', 'reserveIncrease', 'expiry', 'digest', 'signers', 'action'],
    ['ref', 'version', 'nonce', 'reserveIncrease', 'expiry', 'digest', 'signers', 'action'],
    'GovernanceEnvelope',
  );
  const ref = assertOutRef(obj.ref, 'ref');
  const version = assertAmount(obj.version, 'version');
  const nonce = assertAmount(obj.nonce, 'nonce');
  const reserveIncrease = assertAmount(obj.reserveIncrease, 'reserveIncrease');
  const expiry = assertAmount(obj.expiry, 'expiry');
  const digest = assertHex64(obj.digest, 'digest');
  if (!Array.isArray(obj.signers) || obj.signers.length < 1 || obj.signers.length > MAX_OWNERS) {
    codecError('INVALID_SIGNERS', 'GovernanceEnvelope.signers must contain 1..5 key hashes');
  }
  const signers = obj.signers.map((s) => assertHex56(s, 'signer'));
  if (!isUniqueSortedKeys(signers)) {
    codecError('NON_UNIQUE_OR_UNSORTED_SIGNERS', 'GovernanceEnvelope.signers must be unique and strictly sorted');
  }
  let checkedAction: Action;
  try {
    checkedAction = parseAction(obj.action);
  } catch {
    codecError('INVALID_ACTION', 'GovernanceEnvelope.action fails shared/v2 schema');
  }
  if (checkedAction.name !== 'Fund' && reserveIncrease !== '0') {
    codecError('NON_ZERO_RESERVE_INCREASE', 'Only Fund action may specify positive reserveIncrease');
  }
  return {
    ref,
    version,
    nonce,
    reserveIncrease,
    expiry,
    digest,
    signers,
    action: checkedAction,
  };
}

export function encodeOwners(owners: Owners): string {
  return encodeOwnersData(owners).toCbor().toLowerCase();
}

export function decodeOwners(cborHex: string): Owners {
  return decodeOwnersData(parsePlutusCbor(cborHex));
}

export function ownersHash(owners: Owners): string {
  return blake2b256Hex(Uint8Array.from(Buffer.from(encodeOwners(owners), 'hex')));
}

export function encodeRecovery(recovery: Recovery): string {
  return encodeRecoveryData(recovery).toCbor().toLowerCase();
}

export function decodeRecovery(cborHex: string): Recovery {
  return decodeRecoveryData(parsePlutusCbor(cborHex));
}

export function encodePending(pending: Pending): string {
  return encodePendingData(pending).toCbor().toLowerCase();
}

export function decodePending(cborHex: string): Pending {
  return decodePendingData(parsePlutusCbor(cborHex));
}

export function encodeState(state: State): string {
  return encodeStateData(state).toCbor().toLowerCase();
}

export function decodeState(cborHex: string, networkId: 0 | 1 = 0): State {
  return decodeStateData(parsePlutusCbor(cborHex), networkId);
}

export function stateDatumHash(state: State): string {
  return blake2b256Hex(Uint8Array.from(Buffer.from(encodeState(state), 'hex')));
}

export function encodeAction(action: Action): string {
  return encodeActionData(action).toCbor().toLowerCase();
}

export function decodeAction(cborHex: string, networkId: 0 | 1 = 0): Action {
  return decodeActionData(parsePlutusCbor(cborHex), networkId);
}

export function encodeSpendEnvelope(env: SpendEnvelope): string {
  let checked: ReturnType<typeof parseSpendEnvelope>;
  try {
    checked = parseSpendEnvelope(env);
  } catch {
    codecError('INVALID_SPEND_ENVELOPE', 'SpendEnvelope fails shared/v2 schema');
  }
  return constr(0, [
    encodeOutputRefData(checked.ref),
    pdInt(checked.version),
    pdInt(checked.nonce),
    pdInt(checked.reserveIncrease),
    encodeActionData(checked.action),
  ])
    .toCbor()
    .toLowerCase();
}

export function decodeSpendEnvelope(cborHex: string, networkId: 0 | 1 = 0): SpendEnvelope {
  const pd = parsePlutusCbor(cborHex);
  const [refPd, verPd, noncePd, resPd, actPd] = expectExactConstr(pd, 0, 5);
  try {
    return parseSpendEnvelope({
      ref: decodeOutRefData(refPd),
      version: decodeAmount(verPd),
      nonce: decodeAmount(noncePd),
      reserveIncrease: decodeAmount(resPd),
      action: decodeActionData(actPd, networkId),
    });
  } catch {
    codecError('INVALID_SPEND_ENVELOPE', 'Decoded SpendEnvelope fails shared/v2 schema');
  }
}

export function encodeGovernanceEnvelope(input: GovernanceEnvelope): string {
  const env = parseGovernanceEnvelope(input);
  return constr(0, [
    encodeOutputRefData(env.ref),
    pdInt(env.version),
    pdInt(env.nonce),
    pdInt(env.reserveIncrease),
    pdInt(env.expiry),
    pdBytes(env.digest),
    pdList(env.signers.map(pdBytes)),
    encodeActionData(env.action),
  ])
    .toCbor()
    .toLowerCase();
}

export function decodeGovernanceEnvelope(cborHex: string, networkId: 0 | 1 = 0): GovernanceEnvelope {
  const pd = parsePlutusCbor(cborHex);
  const fields = expectExactConstr(pd, 0, 8);
  return parseGovernanceEnvelope({
    ref: decodeOutRefData(fields[0]),
    version: decodeAmount(fields[1]),
    nonce: decodeAmount(fields[2]),
    reserveIncrease: decodeAmount(fields[3]),
    expiry: decodeAmount(fields[4]),
    digest: decodeBytes(fields[5]),
    signers: expectList(fields[6]).map(decodeBytes),
    action: decodeActionData(fields[7], networkId),
  });
}

/**
 * Canonical Plutus Data CBOR list matching Aiken `proposal_digest`:
 * cbor.serialise([genesis32, ref, version, nonce, action, expiry]).
 */
export function encodeProposalDigestInput(input: ProposalDigestInput): Uint8Array {
  const obj = assertPlainObject(
    input,
    ['genesis', 'ref', 'version', 'nonce', 'action', 'expiry'],
    ['genesis', 'ref', 'version', 'nonce', 'action', 'expiry'],
    'ProposalDigestInput',
  );
  const genesis = assertHex64(obj.genesis, 'genesis');
  const ref = assertOutRef(obj.ref, 'ref');
  const version = assertAmount(obj.version, 'version');
  const nonce = assertAmount(obj.nonce, 'nonce');
  const expiry = assertAmount(obj.expiry, 'expiry');
  const cborHex = pdList([
    pdBytes(genesis),
    encodeOutputRefData(ref),
    pdInt(version),
    pdInt(nonce),
    encodeActionData(obj.action as Action),
    pdInt(expiry),
  ])
    .toCbor()
    .toLowerCase();
  return Uint8Array.from(Buffer.from(cborHex, 'hex'));
}

export function encodeProposalDigestInputHex(input: ProposalDigestInput): string {
  return Buffer.from(encodeProposalDigestInput(input)).toString('hex');
}

export function computeProposalDigest(input: ProposalDigestInput): string {
  return blake2b256Hex(encodeProposalDigestInput(input));
}

export function vaultIdFromPolicy(policyId: string): string {
  return `${assertHex56(policyId, 'policyId')}00000000`;
}
