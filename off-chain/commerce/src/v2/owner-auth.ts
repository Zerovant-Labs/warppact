import { createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import type { Receipt, Scope } from '../../../../shared/v2/index.ts';
import {
  assertEvenHex,
  assertHex56,
  assertHex64,
  assertOrigin,
  assertScope,
  assertUuid4,
  blake2bHex,
  canonicalJson,
  closedObject,
  fail,
} from './errors.ts';
import type { MerchantOrderStore, ResourceBlob, StoredOrder } from './store.ts';

export const OWNER_CHALLENGE_TTL_MS = 300_000n;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export type OwnerChallengePayload = {
  readonly domain: 'warppact-owner-receipt-v2';
  readonly origin: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly ownerKeyHash: string;
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
};

export type OwnerChallengeProof =
  | {
      readonly scheme: 'ed25519';
      readonly nonce: string;
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly nonce: string;
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };

export type OwnerCoseVerifier = (
  message: Uint8Array,
  coseKeyHex: string,
  coseSign1Hex: string,
  expectedOwnerKeyHash: string
) => Promise<boolean>;

export type OwnerReceiptResponse = {
  readonly receipt: Receipt;
  readonly confirmed: boolean;
  readonly delivery: Receipt['delivery'];
  readonly resourceHash: string | null;
  readonly resource: ResourceBlob | null;
  readonly deliveredHistoryPreserved: boolean;
};

export function assertNoAgentCredentials(
  headers?: Readonly<Record<string, string | string[] | undefined>>
): void {
  if (!headers) return;
  for (const [rawName, val] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (
      val !== undefined &&
      (name === 'authorization' ||
        name === 'x-agent-token' ||
        name === 'x-principal-token' ||
        name === 'x-warppact-agent-key')
    ) {
      fail('AUTH', 'Agent credentials cannot authorize owner receipt retrieval');
    }
  }
}

export function buildOwnerChallengeMessage(challenge: OwnerChallengePayload): {
  readonly text: string;
  readonly bytes: Buffer;
  readonly hex: string;
} {
  const text = canonicalJson(challenge);
  const bytes = Buffer.from(text, 'utf8');
  return { text, bytes, hex: bytes.toString('hex') };
}

export function deriveCardanoKeyHash(publicKeyHex: string): string {
  const checked = assertEvenHex(publicKeyHex, 32, 'ownerPublicKeyHex');
  if (checked.length !== 64) {
    fail('INVALID', 'Ed25519 public key must be exactly 32 bytes');
  }
  return blake2bHex(Buffer.from(checked, 'hex'), 28);
}

export function signOwnerChallengeEd25519(messageHex: string, privateKey: KeyObject): string {
  const checked = assertEvenHex(messageHex, 8192, 'challengeHex');
  return sign(null, Buffer.from(checked, 'hex'), privateKey).toString('hex');
}

export function verifyEd25519OwnerSignature(
  messageBytes: Uint8Array,
  publicKeyHex: string,
  signatureHex: string,
  expectedOwnerKeyHash: string
): boolean {
  const pubHex = assertEvenHex(publicKeyHex, 32, 'publicKeyHex');
  const sigHex = assertEvenHex(signatureHex, 64, 'signatureHex');
  if (pubHex.length !== 64 || sigHex.length !== 128) {
    fail('AUTH', 'Malformed Ed25519 key or signature length');
  }
  const derivedHash = deriveCardanoKeyHash(pubHex);
  if (derivedHash !== expectedOwnerKeyHash) {
    return false;
  }
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pubHex, 'hex')]);
  const keyObj = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  return verify(null, messageBytes, keyObj, Buffer.from(sigHex, 'hex'));
}

export type IssueChallengeOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly scope: Scope;
  readonly ownerKeyHash: string;
  readonly registeredOwners: readonly string[];
  readonly allowLoopbackHttp?: boolean;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly clock?: () => bigint;
};

export function issueOwnerReceiptChallenge(options: IssueChallengeOptions): {
  readonly challenge: OwnerChallengePayload;
  readonly messageText: string;
  readonly messageHex: string;
  readonly nonce: string;
  readonly expiresAtMs: string;
} {
  assertNoAgentCredentials(options.headers);
  const origin = assertOrigin(options.origin, options.allowLoopbackHttp === true);
  const checkedScope = assertScope(options.scope);
  const ownerKeyHash = assertHex56(options.ownerKeyHash, 'ownerKeyHash');
  if (!options.registeredOwners.includes(ownerKeyHash)) {
    fail('SCOPE', 'Signer key hash is not an authorized owner of this vault');
  }
  const nowMs = (options.clock ?? (() => BigInt(Date.now())))();
  const expiresAtMs = nowMs + OWNER_CHALLENGE_TTL_MS;
  const nonce = randomBytes(32).toString('hex');
  options.store.issueChallenge({
    nonce,
    origin,
    network: checkedScope.network,
    org: checkedScope.org,
    account: checkedScope.account,
    ownerKeyHash,
    issuedAtMs: nowMs,
    expiresAtMs,
  });
  const challenge: OwnerChallengePayload = Object.freeze({
    domain: 'warppact-owner-receipt-v2',
    origin,
    network: checkedScope.network,
    org: checkedScope.org,
    account: checkedScope.account,
    ownerKeyHash,
    nonce,
    issuedAtMs: String(nowMs),
    expiresAtMs: String(expiresAtMs),
  });
  const encoded = buildOwnerChallengeMessage(challenge);
  return {
    challenge,
    messageText: encoded.text,
    messageHex: encoded.hex,
    nonce,
    expiresAtMs: challenge.expiresAtMs,
  };
}

export type VerifyOwnerReceiptOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly network: string;
  readonly quoteId: string;
  readonly proof: unknown;
  readonly resolveVaultOwners: (org: string, network: string, account: string) => readonly string[];
  readonly toReceipt: (order: StoredOrder) => Receipt;
  readonly reconcile?: (quoteId: string) => Promise<StoredOrder>;
  readonly allowLoopbackHttp?: boolean;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly clock?: () => bigint;
  readonly verifyCose?: OwnerCoseVerifier;
};

function parseOwnerProof(value: unknown): OwnerChallengeProof {
  const obj = closedObject(
    value,
    ['scheme', 'nonce'],
    ['publicKeyHex', 'signatureHex', 'coseKeyHex', 'coseSign1Hex']
  );
  const nonce = assertHex64(obj.nonce, 'proof.nonce');
  if (obj.scheme === 'ed25519') {
    if (obj.coseKeyHex !== undefined || obj.coseSign1Hex !== undefined) {
      fail('INVALID', 'Unexpected COSE fields in ed25519 owner proof');
    }
    return {
      scheme: 'ed25519',
      nonce,
      publicKeyHex: assertEvenHex(obj.publicKeyHex, 32, 'publicKeyHex'),
      signatureHex: assertEvenHex(obj.signatureHex, 64, 'signatureHex'),
    };
  }
  if (obj.scheme === 'cip30-cose') {
    if (obj.publicKeyHex !== undefined || obj.signatureHex !== undefined) {
      fail('INVALID', 'Unexpected ed25519 fields in CIP-30 owner proof');
    }
    return {
      scheme: 'cip30-cose',
      nonce,
      coseKeyHex: assertEvenHex(obj.coseKeyHex, 4096, 'coseKeyHex'),
      coseSign1Hex: assertEvenHex(obj.coseSign1Hex, 8192, 'coseSign1Hex'),
    };
  }
  fail('INVALID', 'Unsupported owner challenge signature scheme');
}

export async function authorizeOwnerReceiptLookup(
  options: VerifyOwnerReceiptOptions
): Promise<OwnerReceiptResponse> {
  assertNoAgentCredentials(options.headers);
  const origin = assertOrigin(options.origin, options.allowLoopbackHttp === true);
  const network = assertHex64(options.network, 'network');
  const quoteId = assertUuid4(options.quoteId, 'quoteId');
  const proof = parseOwnerProof(options.proof);

  let order = options.store.getOrder(quoteId);
  if (!order) {
    fail('ABSENT', 'Unknown quote or order');
  }
  if (order.network !== network) {
    fail('SCOPE', 'Order does not belong to requested network');
  }
  if (order.tx === null) {
    fail('ABSENT', 'No settlement transaction recorded for this order');
  }

  const nowMs = (options.clock ?? (() => BigInt(Date.now())))();
  const consumed = options.store.consumeChallenge({
    nonce: proof.nonce,
    origin,
    network,
    org: order.org,
    account: order.account,
    nowMs,
  });

  if (BigInt(consumed.expiresAtMs) - BigInt(consumed.issuedAtMs) !== OWNER_CHALLENGE_TTL_MS) {
    fail('POLICY', 'Stored challenge lifetime violates 5-minute owner policy');
  }
  const owners = options.resolveVaultOwners(order.org, order.network, order.account);
  if (!owners.includes(consumed.ownerKeyHash)) {
    fail('SCOPE', 'Challenge key hash is no longer an authorized vault owner');
  }

  const expectedPayload: OwnerChallengePayload = {
    domain: 'warppact-owner-receipt-v2',
    origin: consumed.origin,
    network: consumed.network,
    org: consumed.org,
    account: consumed.account,
    ownerKeyHash: consumed.ownerKeyHash,
    nonce: consumed.nonce,
    issuedAtMs: consumed.issuedAtMs,
    expiresAtMs: consumed.expiresAtMs,
  };
  const { bytes } = buildOwnerChallengeMessage(expectedPayload);

  let signatureValid = false;
  if (proof.scheme === 'ed25519') {
    signatureValid = verifyEd25519OwnerSignature(
      bytes,
      proof.publicKeyHex,
      proof.signatureHex,
      consumed.ownerKeyHash
    );
  } else {
    if (!options.verifyCose) {
      fail('POLICY', 'CIP-30 COSE verifier not configured');
    }
    signatureValid = await options.verifyCose(
      bytes,
      proof.coseKeyHex,
      proof.coseSign1Hex,
      consumed.ownerKeyHash
    );
  }

  if (!signatureValid) {
    fail('AUTH', 'Invalid owner challenge signature');
  }

  if (options.reconcile) {
    order = await options.reconcile(quoteId);
  }
  const receipt = options.toReceipt(order);
  const confirmed = order.confirmed && order.point !== null;
  const resource = confirmed && order.delivery === 'delivered' ? order.resource : null;
  return {
    receipt,
    confirmed,
    delivery: receipt.delivery,
    resourceHash: receipt.resourceHash,
    resource,
    deliveredHistoryPreserved: order.deliveredOnce,
  };
}
