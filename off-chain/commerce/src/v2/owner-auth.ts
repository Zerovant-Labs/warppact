import { createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import type { Receipt, Scope } from '../../../../shared/v2/index.ts';
import {
  assertAmount,
  assertEvenHex,
  assertHex56,
  assertHex64,
  assertOrigin,
  assertPositiveAmount,
  assertScope,
  assertUuid4,
  blake2bHex,
  canonicalJson,
  closedObject,
  fail,
  sha256Hex,
} from './errors.ts';
import type { MerchantOrderStore, ResourceBlob, StoredOrder } from './store.ts';

export const OWNER_CHALLENGE_TTL_MS = 300_000n;
export const MERCHANT_RECEIPT_DOMAIN = 'warppact-merchant-receipt-v2';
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

export type SignedReceiptPayload = {
  readonly domain: 'warppact-merchant-receipt-v2';
  readonly quoteId: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly receipt: Receipt;
  readonly confirmed: boolean;
  readonly deliveredHistoryPreserved: boolean;
  readonly issuedAtMs: string;
};

export type SignedReceiptArtifact = {
  readonly keyId: string;
  readonly algorithm: 'Ed25519';
  readonly publicKeyHex: string;
  readonly payload: SignedReceiptPayload;
  readonly payloadHash: string;
  readonly signatureHex: string;
};

export type MerchantReceiptSigner = {
  readonly keyId: string;
  readonly publicKeyHex: string;
  signPayload(payloadBytes: Uint8Array): string;
};

export type OwnerReceiptResponse = {
  readonly receipt: Receipt;
  readonly confirmed: boolean;
  readonly delivery: Receipt['delivery'];
  readonly resourceHash: string | null;
  readonly resource: ResourceBlob | null;
  readonly deliveredHistoryPreserved: boolean;
  readonly signedReceipt?: SignedReceiptArtifact;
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
        name === 'x-warppact-agent-key' ||
        name === 'x-api-key')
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

export function createMerchantReceiptSigner(privateKey: KeyObject, publicKeyHex: string): MerchantReceiptSigner {
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    fail('INVALID', 'Merchant receipt signer requires an Ed25519 private key');
  }
  const pubHex = assertEvenHex(publicKeyHex, 32, 'merchantPublicKeyHex');
  if (pubHex.length !== 64) {
    fail('INVALID', 'Merchant receipt public key must be exactly 32 bytes');
  }
  const keyId = deriveCardanoKeyHash(pubHex);
  return Object.freeze({
    keyId,
    publicKeyHex: pubHex,
    signPayload(payloadBytes: Uint8Array): string {
      return sign(null, payloadBytes, privateKey).toString('hex');
    },
  });
}

export function signMerchantReceipt(input: {
  readonly order: StoredOrder;
  readonly receipt: Receipt;
  readonly issuedAtMs: bigint;
  readonly signer: MerchantReceiptSigner;
}): SignedReceiptArtifact {
  const confirmed = input.order.confirmed && input.order.point !== null;
  const payload: SignedReceiptPayload = Object.freeze({
    domain: MERCHANT_RECEIPT_DOMAIN,
    quoteId: input.order.id,
    network: input.order.network,
    org: input.order.org,
    account: input.order.account,
    receipt: input.receipt,
    confirmed,
    deliveredHistoryPreserved: input.order.deliveredOnce,
    issuedAtMs: String(input.issuedAtMs),
  });
  const encoded = canonicalJson(payload);
  const bytes = Buffer.from(encoded, 'utf8');
  const payloadHash = sha256Hex(bytes);
  const signatureHex = assertEvenHex(input.signer.signPayload(bytes), 64, 'receipt.signatureHex');
  if (signatureHex.length !== 128) {
    fail('UNKNOWN', 'Merchant receipt signer returned malformed Ed25519 signature');
  }
  return Object.freeze({
    keyId: input.signer.keyId,
    algorithm: 'Ed25519' as const,
    publicKeyHex: input.signer.publicKeyHex,
    payload,
    payloadHash,
    signatureHex,
  });
}

function validateReceiptFields(rawReceipt: unknown): Receipt {
  const obj = closedObject(rawReceipt, [
    'id',
    'op',
    'tx',
    'point',
    'asset',
    'q',
    'fee',
    'networkFee',
    'collateralLoss',
    'merchant',
    'resourceHash',
    'delivery',
  ]);
  const id = assertUuid4(obj.id, 'receipt.id');
  const op = assertUuid4(obj.op, 'receipt.op');
  const tx = assertHex64(obj.tx, 'receipt.tx');
  let point: Receipt['point'] = null;
  if (obj.point !== null) {
    const pObj = closedObject(obj.point, ['slot', 'block']);
    point = Object.freeze({
      slot: assertAmount(pObj.slot, 'receipt.point.slot'),
      block: assertHex64(pObj.block, 'receipt.point.block'),
    });
  }
  const assetObj = closedObject(obj.asset, ['policy', 'name']);
  if (typeof assetObj.policy !== 'string' || typeof assetObj.name !== 'string') {
    fail('INVALID', 'Invalid receipt asset fields');
  }
  const q = assertPositiveAmount(obj.q, 'receipt.q');
  const fee = assertAmount(obj.fee, 'receipt.fee');
  const networkFee = assertAmount(obj.networkFee, 'receipt.networkFee');
  const collateralLoss = assertAmount(obj.collateralLoss, 'receipt.collateralLoss');
  const merchant = assertHex64(obj.merchant, 'receipt.merchant');
  const resourceHash = obj.resourceHash === null ? null : assertHex64(obj.resourceHash, 'receipt.resourceHash');
  if (
    obj.delivery !== 'none' &&
    obj.delivery !== 'waiting' &&
    obj.delivery !== 'delivered' &&
    obj.delivery !== 'disputed'
  ) {
    fail('INVALID', 'Invalid receipt delivery state');
  }
  return Object.freeze({
    id,
    op,
    tx,
    point,
    asset: Object.freeze({ policy: assetObj.policy, name: assetObj.name }),
    q,
    fee,
    networkFee,
    collateralLoss,
    merchant,
    resourceHash,
    delivery: obj.delivery,
  });
}

export function verifySignedReceipt(
  rawArtifact: unknown,
  expectedPublicKeyHex?: string
): { readonly valid: boolean; readonly artifact: SignedReceiptArtifact } {
  const obj = closedObject(rawArtifact, [
    'keyId',
    'algorithm',
    'publicKeyHex',
    'payload',
    'payloadHash',
    'signatureHex',
  ]);
  if (obj.algorithm !== 'Ed25519') {
    fail('INVALID', 'Unsupported signed receipt algorithm');
  }
  const keyId = assertHex56(obj.keyId, 'signedReceipt.keyId');
  const publicKeyHex = assertEvenHex(obj.publicKeyHex, 32, 'signedReceipt.publicKeyHex');
  if (publicKeyHex.length !== 64) {
    fail('INVALID', 'Invalid signed receipt publicKeyHex length');
  }
  if (expectedPublicKeyHex !== undefined && publicKeyHex !== assertEvenHex(expectedPublicKeyHex, 32, 'expectedPublicKeyHex')) {
    return {
      valid: false,
      artifact: obj as SignedReceiptArtifact,
    };
  }
  if (deriveCardanoKeyHash(publicKeyHex) !== keyId) {
    return {
      valid: false,
      artifact: obj as SignedReceiptArtifact,
    };
  }
  const payloadObj = closedObject(obj.payload, [
    'domain',
    'quoteId',
    'network',
    'org',
    'account',
    'receipt',
    'confirmed',
    'deliveredHistoryPreserved',
    'issuedAtMs',
  ]);
  if (payloadObj.domain !== MERCHANT_RECEIPT_DOMAIN) {
    fail('INVALID', 'Invalid signed receipt domain');
  }
  const payload: SignedReceiptPayload = Object.freeze({
    domain: MERCHANT_RECEIPT_DOMAIN,
    quoteId: assertUuid4(payloadObj.quoteId, 'payload.quoteId'),
    network: assertHex64(payloadObj.network, 'payload.network'),
    org: assertUuid4(payloadObj.org, 'payload.org'),
    account: assertHex56(payloadObj.account, 'payload.account'),
    receipt: validateReceiptFields(payloadObj.receipt),
    confirmed: typeof payloadObj.confirmed === 'boolean' ? payloadObj.confirmed : fail('INVALID', 'Invalid payload.confirmed'),
    deliveredHistoryPreserved:
      typeof payloadObj.deliveredHistoryPreserved === 'boolean'
        ? payloadObj.deliveredHistoryPreserved
        : fail('INVALID', 'Invalid payload.deliveredHistoryPreserved'),
    issuedAtMs: assertPositiveAmount(payloadObj.issuedAtMs, 'payload.issuedAtMs'),
  });
  const payloadHash = assertHex64(obj.payloadHash, 'signedReceipt.payloadHash');
  const signatureHex = assertEvenHex(obj.signatureHex, 64, 'signedReceipt.signatureHex');
  if (signatureHex.length !== 128) {
    fail('INVALID', 'Invalid signed receipt signatureHex length');
  }
  const canonicalBytes = Buffer.from(canonicalJson(payload), 'utf8');
  if (sha256Hex(canonicalBytes) !== payloadHash) {
    return {
      valid: false,
      artifact: Object.freeze({
        keyId,
        algorithm: 'Ed25519',
        publicKeyHex,
        payload,
        payloadHash,
        signatureHex,
      }),
    };
  }
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]);
  const keyObj = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  const valid = verify(null, canonicalBytes, keyObj, Buffer.from(signatureHex, 'hex'));
  return {
    valid,
    artifact: Object.freeze({
      keyId,
      algorithm: 'Ed25519',
      publicKeyHex,
      payload,
      payloadHash,
      signatureHex,
    }),
  };
}

export type VerifyOwnerReceiptOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly network: string;
  readonly quoteId: string;
  readonly proof: unknown;
  readonly resolveVaultOwners: (org: string, network: string, account: string) => readonly string[] | Promise<readonly string[]>;
  readonly toReceipt: (order: StoredOrder) => Receipt;
  readonly reconcile?: (quoteId: string) => Promise<StoredOrder>;
  readonly merchantSigner?: MerchantReceiptSigner;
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

  let order =
    options.store.getOrder(quoteId) ??
    options.store.getOrderByOpId(quoteId) ??
    options.store.getOrderByReceiptId(quoteId);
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
  const owners = await options.resolveVaultOwners(order.org, order.network, order.account);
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
    order = await options.reconcile(order.id);
  }
  const receipt = options.toReceipt(order);
  const confirmed = order.confirmed && order.point !== null;
  const resource = confirmed && order.delivery === 'delivered' ? order.resource : null;
  const signedReceipt = options.merchantSigner
    ? signMerchantReceipt({ order, receipt, issuedAtMs: nowMs, signer: options.merchantSigner })
    : undefined;
  return {
    receipt,
    confirmed,
    delivery: receipt.delivery,
    resourceHash: receipt.resourceHash,
    resource,
    deliveredHistoryPreserved: order.deliveredOnce,
    ...(signedReceipt ? { signedReceipt } : {}),
  };
}

export type ListOwnerReceiptsOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly scope: Scope;
  readonly proof: unknown;
  readonly resolveVaultOwners: (org: string, network: string, account: string) => readonly string[] | Promise<readonly string[]>;
  readonly toReceipt: (order: StoredOrder) => Receipt;
  readonly reconcile?: (quoteId: string) => Promise<StoredOrder>;
  readonly merchantSigner?: MerchantReceiptSigner;
  readonly limit?: number;
  readonly allowLoopbackHttp?: boolean;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly clock?: () => bigint;
  readonly verifyCose?: OwnerCoseVerifier;
};

export async function authorizeOwnerReceiptList(
  options: ListOwnerReceiptsOptions
): Promise<readonly OwnerReceiptResponse[]> {
  assertNoAgentCredentials(options.headers);
  const origin = assertOrigin(options.origin, options.allowLoopbackHttp === true);
  const checkedScope = assertScope(options.scope);
  const proof = parseOwnerProof(options.proof);

  const nowMs = (options.clock ?? (() => BigInt(Date.now())))();
  const consumed = options.store.consumeChallenge({
    nonce: proof.nonce,
    origin,
    network: checkedScope.network,
    org: checkedScope.org,
    account: checkedScope.account,
    nowMs,
  });

  if (BigInt(consumed.expiresAtMs) - BigInt(consumed.issuedAtMs) !== OWNER_CHALLENGE_TTL_MS) {
    fail('POLICY', 'Stored challenge lifetime violates 5-minute owner policy');
  }
  const owners = await options.resolveVaultOwners(checkedScope.org, checkedScope.network, checkedScope.account);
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

  const orders = options.store.listOrdersByVault(
    checkedScope.org,
    checkedScope.network,
    checkedScope.account,
    options.limit ?? 100
  );
  const responses: OwnerReceiptResponse[] = [];
  for (const item of orders) {
    if (item.tx === null) continue;
    const latest = options.reconcile ? await options.reconcile(item.id) : item;
    const receipt = options.toReceipt(latest);
    const confirmed = latest.confirmed && latest.point !== null;
    const resource = confirmed && latest.delivery === 'delivered' ? latest.resource : null;
    const signedReceipt = options.merchantSigner
      ? signMerchantReceipt({ order: latest, receipt, issuedAtMs: nowMs, signer: options.merchantSigner })
      : undefined;
    responses.push({
      receipt,
      confirmed,
      delivery: receipt.delivery,
      resourceHash: receipt.resourceHash,
      resource,
      deliveredHistoryPreserved: latest.deliveredOnce,
      ...(signedReceipt ? { signedReceipt } : {}),
    });
  }
  return responses;
}
