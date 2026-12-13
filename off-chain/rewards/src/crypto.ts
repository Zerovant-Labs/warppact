import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { createRequire } from 'node:module';
import { amount as parseAmount } from '@warppact/contracts-v2';
import { RewardsError } from './errors.ts';

interface MeshPlutusList {
  add(item: MeshPlutusData): void;
}

interface MeshPlutusData {
  toCbor(): string;
}

interface MeshCst {
  readonly PlutusData: {
    newList(list: MeshPlutusList): MeshPlutusData;
    newInteger(value: bigint): MeshPlutusData;
    newBytes(bytes: Uint8Array): MeshPlutusData;
  };
  readonly PlutusList: new () => MeshPlutusList;
}

interface BlakeJs {
  blake2b(input: Uint8Array, key?: Uint8Array, outlen?: number): Uint8Array;
  blake2bHex(input: Uint8Array, key?: Uint8Array, outlen?: number): string;
}

const require = createRequire(import.meta.url);
const cst = require('@meshsdk/core-cst') as MeshCst;
const blakejs = require('blakejs') as BlakeJs;

export const MAX_UINT = 9223372036854775807n;
export const HASH28_RE = /^[a-f0-9]{56}$/;
export const HASH32_RE = /^[a-f0-9]{64}$/;
export const SIG64_RE = /^[a-f0-9]{128}$/;

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export type AttestationFields = {
  readonly genesis: string;
  readonly poolId: string;
  readonly event: string;
  readonly key: string;
  readonly q: string;
  readonly expiry: string;
};

export type SignedAttestation = AttestationFields & {
  readonly signature: string;
  readonly messageHex: string;
  readonly nullifier: string;
  readonly publicKey: string;
  readonly attestorKey: string;
};

export type AttestorKeyPair = {
  readonly privateKeyHex: string;
  readonly publicKeyHex: string;
  readonly keyHash: string;
};

function assertHash32(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HASH32_RE.test(value)) {
    throw new RewardsError('INVALID', `INVALID_${field.toUpperCase()}`, `${field} must be 64 lowercase hex chars`);
  }
  return value;
}

function assertHash28(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HASH28_RE.test(value)) {
    throw new RewardsError('INVALID', `INVALID_${field.toUpperCase()}`, `${field} must be 56 lowercase hex chars`);
  }
  return value;
}

function assertUintString(value: unknown, field: string, positive: boolean): bigint {
  let normalized: string;
  try {
    normalized = parseAmount(value);
  } catch {
    throw new RewardsError('INVALID', `INVALID_${field.toUpperCase()}`, `${field} must be a canonical uint63 string`);
  }
  const n = BigInt(normalized);
  if (positive && n <= 0n) {
    throw new RewardsError('INVALID', `INVALID_${field.toUpperCase()}`, `${field} must be positive`);
  }
  return n;
}

export function blake2b224Hex(bytes: Uint8Array): string {
  return blakejs.blake2bHex(bytes, undefined, 28).toLowerCase();
}

export function blake2b256Hex(bytes: Uint8Array): string {
  return blakejs.blake2bHex(bytes, undefined, 32).toLowerCase();
}

/**
 * Canonical Plutus Data CBOR list matching Aiken `cbor.serialise([genesis, poolId, event, key, q, expiry])`.
 */
export function encodeAttestationMessage(fields: AttestationFields): Uint8Array {
  const genesis = assertHash32(fields.genesis, 'genesis');
  const poolId = assertHash32(fields.poolId, 'poolId');
  const event = assertHash32(fields.event, 'event');
  const key = assertHash28(fields.key, 'key');
  const q = assertUintString(fields.q, 'q', true);
  const expiry = assertUintString(fields.expiry, 'expiry', false);

  const list = new cst.PlutusList();
  list.add(cst.PlutusData.newBytes(Buffer.from(genesis, 'hex')));
  list.add(cst.PlutusData.newBytes(Buffer.from(poolId, 'hex')));
  list.add(cst.PlutusData.newBytes(Buffer.from(event, 'hex')));
  list.add(cst.PlutusData.newBytes(Buffer.from(key, 'hex')));
  list.add(cst.PlutusData.newInteger(q));
  list.add(cst.PlutusData.newInteger(expiry));
  const cborHex = cst.PlutusData.newList(list).toCbor().toLowerCase();
  return Uint8Array.from(Buffer.from(cborHex, 'hex'));
}

export function encodeAttestationMessageHex(fields: AttestationFields): string {
  return Buffer.from(encodeAttestationMessage(fields)).toString('hex');
}

/**
 * Canonical Plutus Data CBOR list matching Aiken `cbor.serialise([poolId, event, key])`.
 */
export function encodeNullifierInput(poolId: string, event: string, key: string): Uint8Array {
  const p = assertHash32(poolId, 'poolId');
  const e = assertHash32(event, 'event');
  const k = assertHash28(key, 'key');

  const list = new cst.PlutusList();
  list.add(cst.PlutusData.newBytes(Buffer.from(p, 'hex')));
  list.add(cst.PlutusData.newBytes(Buffer.from(e, 'hex')));
  list.add(cst.PlutusData.newBytes(Buffer.from(k, 'hex')));
  const cborHex = cst.PlutusData.newList(list).toCbor().toLowerCase();
  return Uint8Array.from(Buffer.from(cborHex, 'hex'));
}

/**
 * Canonical nullifier matching Aiken `blake2b_256(cbor.serialise([poolId, event, key]))`.
 */
export function computeNullifier(poolId: string, event: string, key: string): string {
  return blake2b256Hex(encodeNullifierInput(poolId, event, key));
}

export function deriveAttestorKeyHash(publicKeyHex: string): string {
  const vk = assertHash32(publicKeyHex, 'publicKey');
  return blake2b224Hex(Buffer.from(vk, 'hex'));
}

export function publicKeyFromPrivateKey(privateKeyHex: string): string {
  const seed = assertHash32(privateKeyHex, 'privateKey');
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed, 'hex')]);
  const privKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const pubKey = createPublicKey(privKey);
  const spki = pubKey.export({ type: 'spki', format: 'der' });
  return spki.subarray(-32).toString('hex').toLowerCase();
}

export function generateAttestorKeyPair(): AttestorKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  const publicKeyHex = spki.subarray(-32).toString('hex').toLowerCase();
  const privateKeyHex = pkcs8.subarray(-32).toString('hex').toLowerCase();
  return {
    privateKeyHex,
    publicKeyHex,
    keyHash: deriveAttestorKeyHash(publicKeyHex),
  };
}

export function signAttestation(
  fields: AttestationFields,
  privateKeyHex: string,
): SignedAttestation {
  const seed = assertHash32(privateKeyHex, 'privateKey');
  const message = encodeAttestationMessage(fields);
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed, 'hex')]);
  const privKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const pubKey = createPublicKey(privKey);
  const publicKey = pubKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex').toLowerCase();
  const signature = cryptoSign(null, message, privKey).toString('hex').toLowerCase();
  return {
    genesis: fields.genesis,
    poolId: fields.poolId,
    event: fields.event,
    key: fields.key,
    q: fields.q,
    expiry: fields.expiry,
    signature,
    messageHex: Buffer.from(message).toString('hex'),
    nullifier: computeNullifier(fields.poolId, fields.event, fields.key),
    publicKey,
    attestorKey: deriveAttestorKeyHash(publicKey),
  };
}

export function verifyAttestation(
  fields: AttestationFields & { readonly signature: string },
  publicKeyHex: string,
): boolean {
  const vk = assertHash32(publicKeyHex, 'publicKey');
  const message = encodeAttestationMessage(fields);
  if (typeof fields.signature !== 'string' || !SIG64_RE.test(fields.signature)) {
    return false;
  }
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(vk, 'hex')]);
  try {
    const pubKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return cryptoVerify(null, message, pubKey, Buffer.from(fields.signature, 'hex'));
  } catch {
    return false;
  }
}
