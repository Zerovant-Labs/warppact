import { createRequire } from 'node:module';
import { SettlementError } from './errors.ts';

interface CstCredential {
  readonly type: number;
  readonly hash: string;
}

interface CstPointer {
  readonly slot: bigint;
  readonly txIndex: number;
  readonly certIndex: number;
}

interface CstAddressProps {
  readonly type: number;
  readonly networkId?: number;
  readonly paymentPart?: CstCredential;
  readonly delegationPart?: CstCredential;
  readonly pointer?: CstPointer;
}

interface CstAddress {
  toBytes(): string;
  toBech32(): string;
  getNetworkId(): number;
  getProps(): CstAddressProps;
}

interface CstPlutusList {
  add(item: CstPlutusData): void;
  getLength(): number;
  get(index: number): CstPlutusData;
}

interface CstConstrPlutusData {
  getAlternative(): bigint;
  getData(): CstPlutusList;
}

interface CstPlutusData {
  getKind(): number;
  toCbor(): string;
  asConstrPlutusData(): CstConstrPlutusData | undefined;
  asInteger(): bigint | undefined;
  asBoundedBytes(): Uint8Array | undefined;
}

interface CstCoreModule {
  readonly Address: {
    new (props: CstAddressProps): CstAddress;
    fromBytes(hex: string): CstAddress;
    fromBech32(bech32: string): CstAddress;
  };
  readonly AddressType: {
    readonly BasePaymentKeyStakeKey: number;
    readonly BasePaymentScriptStakeKey: number;
    readonly BasePaymentKeyStakeScript: number;
    readonly BasePaymentScriptStakeScript: number;
    readonly PointerKey: number;
    readonly PointerScript: number;
    readonly EnterpriseKey: number;
    readonly EnterpriseScript: number;
  };
  readonly CredentialType: {
    readonly KeyHash: number;
    readonly ScriptHash: number;
  };
  readonly BaseAddress: {
    fromCredentials(networkId: number, payment: CstCredential, stake: CstCredential): { toAddress(): CstAddress };
  };
  readonly EnterpriseAddress: {
    fromCredentials(networkId: number, payment: CstCredential): { toAddress(): CstAddress };
  };
  readonly ConstrPlutusData: new (alternative: bigint, data: CstPlutusList) => CstConstrPlutusData;
  readonly PlutusData: {
    newConstrPlutusData(constr: CstConstrPlutusData): CstPlutusData;
    newInteger(value: bigint): CstPlutusData;
    newBytes(bytes: Uint8Array): CstPlutusData;
    fromCbor(hex: string): CstPlutusData;
  };
  readonly PlutusDataKind: {
    readonly ConstrPlutusData: number;
    readonly Integer: number;
    readonly Bytes: number;
  };
  readonly PlutusList: new () => CstPlutusList;
}

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst') as CstCoreModule;

const HEX_ADDRESS_RE = /^(?:[0-9a-f]{2}){29,128}$/;
const BECH32_ADDRESS_RE = /^(?:addr|addr_test)1[02-9ac-hj-np-z]{20,256}$/;
const HASH28_RE = /^[0-9a-f]{56}$/;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})+$/;
const MAX_UINT63 = 9223372036854775807n;

export type AddressCredential = {
  readonly type: 'key' | 'script';
  readonly hash: string;
};

export type CanonicalAddress = {
  readonly hex: string;
  readonly bech32: string;
  readonly networkId: 0 | 1;
  readonly type: number;
  readonly paymentCredential: AddressCredential;
  readonly stakeCredential: AddressCredential | null;
  readonly pointer: { readonly slot: string; readonly txIndex: number; readonly certIndex: number } | null;
};

export function expectedNetworkIdFor(network: 'preprod' | 'devnet'): 0 {
  if (network !== 'preprod' && network !== 'devnet') {
    throw new SettlementError('INVALID', 'NETWORK_MISMATCH', 'Only preprod and devnet networks are supported');
  }
  return 0;
}

function toCredential(part: CstCredential): AddressCredential {
  const hash = part.hash.toLowerCase();
  if (!HASH28_RE.test(hash)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Invalid 28-byte address credential hash');
  }
  return {
    type: part.type === cst.CredentialType.ScriptHash ? 'script' : 'key',
    hash,
  };
}

function toCstAddress(input: string): CstAddress {
  if (typeof input !== 'string' || input.length === 0) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Cardano address must be a non-empty string');
  }
  if (HEX_ADDRESS_RE.test(input)) {
    let addr: CstAddress;
    try {
      addr = cst.Address.fromBytes(input);
    } catch {
      throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Malformed raw Shelley address bytes');
    }
    if (addr.toBytes().toLowerCase() !== input) {
      throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Non-canonical raw Shelley address bytes');
    }
    return addr;
  }
  if (BECH32_ADDRESS_RE.test(input)) {
    let addr: CstAddress;
    try {
      addr = cst.Address.fromBech32(input);
    } catch {
      throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Malformed Bech32 Cardano address');
    }
    if (addr.toBech32().toLowerCase() !== input) {
      throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Non-canonical Bech32 Cardano address');
    }
    return addr;
  }
  throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Address must be lowercase Bech32 or canonical raw hex');
}

/**
 * Canonical address parsing via @meshsdk/core-cst (FIX-10).
 * Rejects Byron, reward/stake, mixed-case, trailing-byte, and wrong-network addresses.
 */
export function parseAddress(input: string, expectedNetworkId?: 0 | 1): CanonicalAddress {
  const addr = toCstAddress(input);
  const props = addr.getProps();
  const netId = addr.getNetworkId();
  if (netId !== 0 && netId !== 1) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Unsupported Cardano address network id');
  }
  if (props.networkId !== undefined && props.networkId !== netId) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Inconsistent address header network id');
  }
  if (expectedNetworkId !== undefined && netId !== expectedNetworkId) {
    throw new SettlementError(
      'SCOPE',
      'NETWORK_MISMATCH',
      `Address network id ${netId} does not match expected ${expectedNetworkId}`
    );
  }
  if (
    props.type < cst.AddressType.BasePaymentKeyStakeKey ||
    props.type > cst.AddressType.EnterpriseScript ||
    !props.paymentPart
  ) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Only Shelley payment addresses are supported');
  }
  const hex = addr.toBytes().toLowerCase();
  const bech32 = addr.toBech32().toLowerCase();
  if (!HEX_ADDRESS_RE.test(hex)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Address byte length outside 29..128 bounds');
  }
  const expectedPrefix = netId === 0 ? 'addr_test1' : 'addr1';
  if (!bech32.startsWith(expectedPrefix)) {
    throw new SettlementError('SCOPE', 'NETWORK_MISMATCH', 'Bech32 prefix does not match address network header');
  }
  return {
    hex,
    bech32,
    networkId: netId,
    type: props.type,
    paymentCredential: toCredential(props.paymentPart),
    stakeCredential: props.delegationPart ? toCredential(props.delegationPart) : null,
    pointer: props.pointer
      ? {
          slot: props.pointer.slot.toString(),
          txIndex: props.pointer.txIndex,
          certIndex: props.pointer.certIndex,
        }
      : null,
  };
}

export function addressHexToBech32(addressHex: string, expectedNetworkId: 0 | 1 = 0): string {
  if (!HEX_ADDRESS_RE.test(addressHex)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected canonical lowercase raw address hex');
  }
  return parseAddress(addressHex, expectedNetworkId).bech32;
}

export function addressBech32ToHex(bech32: string, expectedNetworkId: 0 | 1 = 0): string {
  if (!BECH32_ADDRESS_RE.test(bech32)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected lowercase Bech32 payment address');
  }
  return parseAddress(bech32, expectedNetworkId).hex;
}

export function enterpriseKeyAddress(keyHash: string, networkId: 0 | 1 = 0): CanonicalAddress {
  if (!HASH28_RE.test(keyHash)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected 28-byte lowercase hex key hash');
  }
  const addr = cst.EnterpriseAddress.fromCredentials(networkId, {
    type: cst.CredentialType.KeyHash,
    hash: keyHash,
  }).toAddress();
  return parseAddress(addr.toBytes().toLowerCase(), networkId);
}

export function enterpriseScriptAddress(scriptHash: string, networkId: 0 | 1 = 0): CanonicalAddress {
  if (!HASH28_RE.test(scriptHash)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected 28-byte lowercase hex script hash');
  }
  const addr = cst.EnterpriseAddress.fromCredentials(networkId, {
    type: cst.CredentialType.ScriptHash,
    hash: scriptHash,
  }).toAddress();
  return parseAddress(addr.toBytes().toLowerCase(), networkId);
}

/** Bech32 reward address of a script stake credential (header nibble 1111). */
export function scriptRewardAddress(scriptHash: string, networkId: 0 | 1 = 0): string {
  if (!HASH28_RE.test(scriptHash)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected 28-byte lowercase hex script hash');
  }
  return cst.Address.fromBytes(`f${networkId}${scriptHash}`).toBech32();
}

export function requirePaymentKeyAddress(address: string, expectedNetworkId: 0 | 1 = 0): string {
  const parsed = parseAddress(address, expectedNetworkId);
  if (parsed.paymentCredential.type !== 'key') {
    throw new SettlementError('POLICY', 'ROLE_BOUNDARY_VIOLATION', 'Expected a payment-key controlled address');
  }
  return parsed.paymentCredential.hash;
}

export function requireVaultScriptAddress(
  address: string,
  expectedScriptHash: string,
  expectedNetworkId: 0 | 1 = 0
): CanonicalAddress {
  if (!HASH28_RE.test(expectedScriptHash)) {
    throw new SettlementError('INVALID', 'SCRIPT_IDENTITY_MISMATCH', 'Invalid expected script hash');
  }
  const parsed = parseAddress(address, expectedNetworkId);
  if (
    parsed.type !== cst.AddressType.EnterpriseScript ||
    parsed.paymentCredential.type !== 'script' ||
    parsed.paymentCredential.hash !== expectedScriptHash ||
    parsed.stakeCredential !== null ||
    parsed.pointer !== null
  ) {
    throw new SettlementError('SCOPE', 'SCRIPT_IDENTITY_MISMATCH', 'Address is not the unstaked vault script address');
  }
  return parsed;
}

function makeConstr(tag: number, fields: CstPlutusData[]): CstPlutusData {
  const list = new cst.PlutusList();
  for (const field of fields) {
    list.add(field);
  }
  return cst.PlutusData.newConstrPlutusData(new cst.ConstrPlutusData(BigInt(tag), list));
}

function makeCredentialData(cred: AddressCredential): CstPlutusData {
  return makeConstr(cred.type === 'script' ? 1 : 0, [
    cst.PlutusData.newBytes(Buffer.from(cred.hash, 'hex')),
  ]);
}

export function addressToPlutusDataCbor(address: string, expectedNetworkId: 0 | 1 = 0): string {
  const parsed = parseAddress(address, expectedNetworkId);
  const payment = makeCredentialData(parsed.paymentCredential);
  let stake: CstPlutusData;
  if (parsed.stakeCredential) {
    stake = makeConstr(0, [makeConstr(0, [makeCredentialData(parsed.stakeCredential)])]);
  } else if (parsed.pointer) {
    stake = makeConstr(0, [
      makeConstr(1, [
        cst.PlutusData.newInteger(BigInt(parsed.pointer.slot)),
        cst.PlutusData.newInteger(BigInt(parsed.pointer.txIndex)),
        cst.PlutusData.newInteger(BigInt(parsed.pointer.certIndex)),
      ]),
    ]);
  } else {
    stake = makeConstr(1, []);
  }
  return makeConstr(0, [payment, stake]).toCbor().toLowerCase();
}

function expectConstr(pd: CstPlutusData): { tag: number; fields: CstPlutusData[] } {
  if (pd.getKind() !== cst.PlutusDataKind.ConstrPlutusData) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected Plutus Address Constr');
  }
  const c = pd.asConstrPlutusData();
  if (!c) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected Plutus Address Constr');
  }
  const fields: CstPlutusData[] = [];
  const data = c.getData();
  for (let i = 0; i < data.getLength(); i += 1) {
    fields.push(data.get(i));
  }
  return { tag: Number(c.getAlternative()), fields };
}

function decodeCredData(pd: CstPlutusData): CstCredential {
  const { tag, fields } = expectConstr(pd);
  if (fields.length !== 1 || (tag !== 0 && tag !== 1)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Invalid Plutus Credential');
  }
  if (fields[0].getKind() !== cst.PlutusDataKind.Bytes) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected credential bytes');
  }
  const raw = fields[0].asBoundedBytes();
  if (!raw || raw.length !== 28) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Credential hash must be 28 bytes');
  }
  return {
    type: tag === 1 ? cst.CredentialType.ScriptHash : cst.CredentialType.KeyHash,
    hash: Buffer.from(raw).toString('hex'),
  };
}

function decodeUintData(pd: CstPlutusData): bigint {
  if (pd.getKind() !== cst.PlutusDataKind.Integer) {
    throw new SettlementError('INVALID', 'INVALID_INTEGER', 'Expected Plutus Integer');
  }
  const value = pd.asInteger();
  if (value === undefined || value < 0n || value > MAX_UINT63) {
    throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Plutus Integer out of uint63 range');
  }
  return value;
}

export function plutusDataCborToAddress(cborHex: string, networkId: 0 | 1 = 0): CanonicalAddress {
  if (typeof cborHex !== 'string' || !EVEN_HEX_RE.test(cborHex)) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Expected non-empty even lowercase CBOR hex');
  }
  let pd: CstPlutusData;
  try {
    pd = cst.PlutusData.fromCbor(cborHex);
  } catch {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Malformed Plutus Address CBOR');
  }
  const { tag, fields } = expectConstr(pd);
  if (tag !== 0 || fields.length !== 2) {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Plutus Address must be Constr(0) with 2 fields');
  }
  const payment = decodeCredData(fields[0]);
  const stakeOpt = expectConstr(fields[1]);
  let addr: CstAddress;
  if (stakeOpt.tag === 1 && stakeOpt.fields.length === 0) {
    addr = cst.EnterpriseAddress.fromCredentials(networkId, payment).toAddress();
  } else if (stakeOpt.tag === 0 && stakeOpt.fields.length === 1) {
    const inner = expectConstr(stakeOpt.fields[0]);
    if (inner.tag === 0 && inner.fields.length === 1) {
      const stake = decodeCredData(inner.fields[0]);
      addr = cst.BaseAddress.fromCredentials(networkId, payment, stake).toAddress();
    } else if (inner.tag === 1 && inner.fields.length === 3) {
      const slot = decodeUintData(inner.fields[0]);
      const txIndex = decodeUintData(inner.fields[1]);
      const certIndex = decodeUintData(inner.fields[2]);
      if (txIndex > BigInt(Number.MAX_SAFE_INTEGER) || certIndex > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new SettlementError('INVALID', 'INTEGER_OVERFLOW', 'Pointer indices exceed safe integer range');
      }
      addr = new cst.Address({
        type:
          payment.type === cst.CredentialType.ScriptHash
            ? cst.AddressType.PointerScript
            : cst.AddressType.PointerKey,
        networkId,
        paymentPart: payment,
        pointer: { slot, txIndex: Number(txIndex), certIndex: Number(certIndex) },
      });
    } else {
      throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Invalid Plutus StakeCredential variant');
    }
  } else {
    throw new SettlementError('INVALID', 'INVALID_ADDRESS', 'Invalid Plutus StakeCredential option');
  }
  return parseAddress(addr.toBytes().toLowerCase(), networkId);
}
