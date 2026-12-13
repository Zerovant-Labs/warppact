import { createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { Lock } from '../../shared/v2/index.ts';
import {
  assertAmount,
  assertAsset,
  assertEvenHex,
  assertHex56,
  assertHex64,
  assertPlainObject,
  assertPositiveAmount,
  assertUuidV4,
  blake2bHex,
  canonicalJson,
  failPayroll,
  sha256Hex,
} from './errors.ts';
import type { Asset } from './errors.ts';
import { assetEqual, assertWellFormedLock } from './vesting.ts';

export const PAYROLL_CONSENT_DOMAIN = 'warppact-payroll-consent-v2' as const;
export const PAYROLL_REINVEST_DOMAIN = 'warppact-payroll-reinvest-v2' as const;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface ContractorConsentPayload {
  readonly domain: typeof PAYROLL_CONSENT_DOMAIN;
  readonly network: string;
  readonly lockId: string;
  readonly lockHash: string;
  readonly beneficiaryKey: string;
  readonly asset: Asset;
  readonly total: string;
  readonly start: string;
  readonly cliff: string;
  readonly end: string;
  readonly steps: Lock['steps'];
  readonly reserve: string;
  readonly stateVersion: string;
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
}

export type SignatureProof =
  | {
      readonly scheme: 'ed25519';
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };

export type CoseVerifier = (
  messageBytes: Uint8Array,
  coseKeyHex: string,
  coseSign1Hex: string,
  expectedKeyHash: string,
) => Promise<boolean>;

export interface VerifiedContractorConsent {
  readonly consentDigest: string;
  readonly lockHash: string;
  readonly lockId: string;
  readonly beneficiaryKey: string;
  readonly stateVersion: string;
  readonly nonce: string;
}

export interface ReinvestIntentPayload {
  readonly domain: typeof PAYROLL_REINVEST_DOMAIN;
  readonly network: string;
  readonly intentId: string;
  readonly sourceLockId: string;
  readonly claimOpId: string;
  readonly beneficiaryKey: string;
  readonly asset: Asset;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
}

export interface VerifiedReinvestIntent {
  readonly intentDigest: string;
  readonly intentId: string;
  readonly sourceLockId: string;
  readonly beneficiaryKey: string;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly nonce: string;
}

export function deriveCardanoKeyHash(publicKeyHex: string): string {
  const checked = assertEvenHex(publicKeyHex, 32, 'publicKeyHex');
  if (checked.length !== 64) {
    failPayroll('INVALID', 'INVALID_PUBKEY_LEN', 'Ed25519 public key must be 32 bytes');
  }
  return blake2bHex(Buffer.from(checked, 'hex'), 28);
}

export function verifyEd25519Signature(
  messageBytes: Uint8Array,
  publicKeyHex: string,
  signatureHex: string,
  expectedKeyHash: string,
): boolean {
  const pubHex = assertEvenHex(publicKeyHex, 32, 'publicKeyHex');
  const sigHex = assertEvenHex(signatureHex, 64, 'signatureHex');
  if (pubHex.length !== 64 || sigHex.length !== 128) {
    failPayroll('AUTH', 'MALFORMED_SIGNATURE', 'Malformed Ed25519 key or signature length');
  }
  if (deriveCardanoKeyHash(pubHex) !== expectedKeyHash) {
    return false;
  }
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pubHex, 'hex')]);
  const keyObj = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  return verify(null, messageBytes, keyObj, Buffer.from(sigHex, 'hex'));
}

export function signCanonicalEd25519(messageBytes: Uint8Array, privateKey: KeyObject): string {
  return sign(null, messageBytes, privateKey).toString('hex');
}

export function hashLockTerms(rawLock: Lock): string {
  const l = assertWellFormedLock(rawLock);
  const terms = {
    id: l.id,
    lockerOwners: l.lockerOwners,
    beneficiaryKey: l.beneficiaryKey,
    asset: l.asset,
    total: l.total,
    claimed: '0',
    start: l.start,
    cliff: l.cliff,
    end: l.end,
    steps: l.steps,
    reserve: l.reserve,
  };
  return sha256Hex(canonicalJson(terms));
}

export function issueContractorConsentPayload(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly stateVersion: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
  readonly nonce?: string;
}): ContractorConsentPayload {
  const l = assertWellFormedLock(options.lock);
  if (l.claimed !== '0') {
    failPayroll('POLICY', 'LOCK_ALREADY_CLAIMED', 'Pre-funding consent requires claimed == 0');
  }
  const network = assertHex64(options.network, 'network');
  const stateVersion = assertAmount(options.stateVersion, 'stateVersion');
  const issuedAtMs = assertAmount(options.issuedAtMs, 'issuedAtMs');
  const expiresAtMs = assertAmount(options.expiresAtMs, 'expiresAtMs');
  if (BigInt(expiresAtMs) <= BigInt(issuedAtMs)) {
    failPayroll('INVALID', 'INVALID_CONSENT_EXPIRY', 'expiresAtMs must exceed issuedAtMs');
  }
  const nonce =
    options.nonce === undefined
      ? randomBytes(32).toString('hex')
      : assertHex64(options.nonce, 'nonce');
  return {
    domain: PAYROLL_CONSENT_DOMAIN,
    network,
    lockId: l.id,
    lockHash: hashLockTerms(l),
    beneficiaryKey: l.beneficiaryKey,
    asset: l.asset,
    total: l.total,
    start: l.start,
    cliff: l.cliff,
    end: l.end,
    steps: l.steps,
    reserve: l.reserve,
    stateVersion,
    nonce,
    issuedAtMs,
    expiresAtMs,
  };
}

function parseSignatureProof(rawProof: unknown): SignatureProof {
  if (!rawProof || typeof rawProof !== 'object' || Array.isArray(rawProof)) {
    failPayroll('INVALID', 'INVALID_PROOF', 'Proof must be a plain object');
  }
  const rec = rawProof as Record<string, unknown>;
  if (rec.scheme === 'ed25519') {
    const obj = assertPlainObject(
      rawProof,
      ['scheme', 'publicKeyHex', 'signatureHex'],
      ['scheme', 'publicKeyHex', 'signatureHex'],
      'ed25519Proof',
    );
    return {
      scheme: 'ed25519',
      publicKeyHex: assertEvenHex(obj.publicKeyHex, 32, 'publicKeyHex'),
      signatureHex: assertEvenHex(obj.signatureHex, 64, 'signatureHex'),
    };
  }
  if (rec.scheme === 'cip30-cose') {
    const obj = assertPlainObject(
      rawProof,
      ['scheme', 'coseKeyHex', 'coseSign1Hex'],
      ['scheme', 'coseKeyHex', 'coseSign1Hex'],
      'coseProof',
    );
    return {
      scheme: 'cip30-cose',
      coseKeyHex: assertEvenHex(obj.coseKeyHex, 4096, 'coseKeyHex'),
      coseSign1Hex: assertEvenHex(obj.coseSign1Hex, 8192, 'coseSign1Hex'),
    };
  }
  failPayroll('INVALID', 'UNSUPPORTED_PROOF_SCHEME', 'Unsupported signature proof scheme');
}

function parseConsentPayload(raw: unknown): ContractorConsentPayload {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (Object.hasOwn(rec, 'domain') && rec.domain !== PAYROLL_CONSENT_DOMAIN) {
      failPayroll('POLICY', 'WRONG_CONSENT_DOMAIN', 'Unexpected consent domain');
    }
  }
  const obj = assertPlainObject(
    raw,
    [
      'domain',
      'network',
      'lockId',
      'lockHash',
      'beneficiaryKey',
      'asset',
      'total',
      'start',
      'cliff',
      'end',
      'steps',
      'reserve',
      'stateVersion',
      'nonce',
      'issuedAtMs',
      'expiresAtMs',
    ],
    undefined,
    'ContractorConsentPayload',
  );
  if (obj.domain !== PAYROLL_CONSENT_DOMAIN) {
    failPayroll('POLICY', 'WRONG_CONSENT_DOMAIN', 'Unexpected consent domain');
  }
  if (!Array.isArray(obj.steps) || obj.steps.length > 32) {
    failPayroll('INVALID', 'INVALID_CONSENT_STEPS', 'Consent steps must be list of <= 32');
  }
  const steps = obj.steps.map((item) => {
    const s = assertPlainObject(item, ['at', 'q'], ['at', 'q'], 'consentStep');
    return {
      at: assertAmount(s.at, 'step.at'),
      q: assertPositiveAmount(s.q, 'step.q'),
    };
  });
  return {
    domain: PAYROLL_CONSENT_DOMAIN,
    network: assertHex64(obj.network, 'network'),
    lockId: assertHex64(obj.lockId, 'lockId'),
    lockHash: assertHex64(obj.lockHash, 'lockHash'),
    beneficiaryKey: assertHex56(obj.beneficiaryKey, 'beneficiaryKey'),
    asset: assertAsset(obj.asset),
    total: assertPositiveAmount(obj.total, 'total'),
    start: assertAmount(obj.start, 'start'),
    cliff: assertAmount(obj.cliff, 'cliff'),
    end: assertAmount(obj.end, 'end'),
    steps,
    reserve: assertAmount(obj.reserve, 'reserve'),
    stateVersion: assertAmount(obj.stateVersion, 'stateVersion'),
    nonce: assertHex64(obj.nonce, 'nonce'),
    issuedAtMs: assertAmount(obj.issuedAtMs, 'issuedAtMs'),
    expiresAtMs: assertAmount(obj.expiresAtMs, 'expiresAtMs'),
  };
}

export function buildContractorConsentMessage(payload: ContractorConsentPayload): {
  readonly text: string;
  readonly bytes: Buffer;
  readonly digest: string;
} {
  const checked = parseConsentPayload(payload);
  const text = canonicalJson(checked);
  const bytes = Buffer.from(text, 'utf8');
  return { text, bytes, digest: sha256Hex(bytes) };
}

export async function verifyContractorConsentBeforeFunding(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly consent: unknown;
  readonly proof: unknown;
  readonly nowMs: string;
  readonly expectedStateVersion?: string;
  readonly usedNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
}): Promise<VerifiedContractorConsent> {
  const l = assertWellFormedLock(options.lock);
  if (l.claimed !== '0') {
    failPayroll('POLICY', 'LOCK_ALREADY_CLAIMED', 'Pre-funding lock must have claimed == 0');
  }
  const network = assertHex64(options.network, 'network');
  const nowMs = BigInt(assertAmount(options.nowMs, 'nowMs'));
  const consent = parseConsentPayload(options.consent);
  const proof = parseSignatureProof(options.proof);

  if (consent.network !== network) {
    failPayroll('SCOPE', 'NETWORK_MISMATCH', 'Contractor consent network does not match');
  }
  if (consent.lockId !== l.id || consent.beneficiaryKey !== l.beneficiaryKey) {
    failPayroll('POLICY', 'CONSENT_LOCK_MISMATCH', 'Consent does not match lock id or beneficiary');
  }
  if (options.expectedStateVersion !== undefined) {
    const expectedVersion = assertAmount(options.expectedStateVersion, 'expectedStateVersion');
    if (consent.stateVersion !== expectedVersion) {
      failPayroll(
        'CONFLICT',
        'STALE_STATE_RELOAD_REQUIRED',
        'State version changed; reload lock state before requesting new contractor consent',
      );
    }
  }
  if (options.usedNonces?.has(consent.nonce)) {
    failPayroll('CONFLICT', 'CONSENT_NONCE_REPLAYED', 'Contractor consent nonce already consumed');
  }
  const expectedLockHash = hashLockTerms(l);
  if (consent.lockHash !== expectedLockHash) {
    failPayroll(
      'POLICY',
      'CONSENT_TERMS_DRIFT',
      'Lock terms changed after contractor consent signature',
    );
  }
  const issuedAt = BigInt(consent.issuedAtMs);
  const expiresAt = BigInt(consent.expiresAtMs);
  if (nowMs < issuedAt || nowMs > expiresAt) {
    failPayroll('POLICY', 'CONSENT_EXPIRED', 'Contractor consent is outside its validity window');
  }

  const encoded = buildContractorConsentMessage(consent);
  let valid = false;
  if (proof.scheme === 'ed25519') {
    valid = verifyEd25519Signature(
      encoded.bytes,
      proof.publicKeyHex,
      proof.signatureHex,
      l.beneficiaryKey,
    );
  } else {
    if (!options.verifyCose) {
      failPayroll('POLICY', 'COSE_VERIFIER_UNAVAILABLE', 'CIP-30 COSE verifier not configured');
    }
    valid = await options.verifyCose(
      encoded.bytes,
      proof.coseKeyHex,
      proof.coseSign1Hex,
      l.beneficiaryKey,
    );
  }
  if (!valid) {
    failPayroll('AUTH', 'INVALID_CONTRACTOR_SIGNATURE', 'Contractor signature failed verification');
  }
  return {
    consentDigest: encoded.digest,
    lockHash: expectedLockHash,
    lockId: l.id,
    beneficiaryKey: l.beneficiaryKey,
    stateVersion: consent.stateVersion,
    nonce: consent.nonce,
  };
}

export class ConsentConflictGuard {
  private readonly usedConsentNonces = new Set<string>();
  private readonly usedReinvestIntentIds = new Set<string>();
  private readonly seenFundingNonces = new Set<string>();

  async approveFunding(options: {
    readonly lock: Lock;
    readonly network: string;
    readonly consent: unknown;
    readonly proof: unknown;
    readonly nowMs: string;
    readonly expectedStateVersion: string;
    readonly verifyCose?: CoseVerifier;
  }): Promise<VerifiedContractorConsent> {
    const verified = await verifyContractorConsentBeforeFunding({
      ...options,
      usedNonces: this.usedConsentNonces,
    });
    this.usedConsentNonces.add(verified.nonce);
    this.seenFundingNonces.add(verified.nonce);
    return verified;
  }

  async authorizeReinvest(options: {
    readonly lock: Lock;
    readonly network: string;
    readonly claimedQ: string;
    readonly intent: unknown;
    readonly proof: unknown;
    readonly nowMs: string;
    readonly verifyCose?: CoseVerifier;
  }): Promise<VerifiedReinvestIntent> {
    const verified = await verifyReinvestIntent({
      ...options,
      usedIntentIds: this.usedReinvestIntentIds,
      forbiddenNonces: this.seenFundingNonces,
    });
    this.usedReinvestIntentIds.add(verified.intentId);
    return verified;
  }
}

export function issueReinvestIntentPayload(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly intentId: string;
  readonly claimOpId: string;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
  readonly nonce?: string;
}): ReinvestIntentPayload {
  const l = assertWellFormedLock(options.lock);
  const network = assertHex64(options.network, 'network');
  const intentId = assertUuidV4(options.intentId, 'intentId');
  const claimOpId = assertUuidV4(options.claimOpId, 'claimOpId');
  const q = assertPositiveAmount(options.q, 'q');
  const issuedAtMs = assertAmount(options.issuedAtMs, 'issuedAtMs');
  const expiresAtMs = assertAmount(options.expiresAtMs, 'expiresAtMs');
  if (BigInt(expiresAtMs) <= BigInt(issuedAtMs)) {
    failPayroll('INVALID', 'INVALID_REINVEST_EXPIRY', 'expiresAtMs must exceed issuedAtMs');
  }
  let target: string;
  if (options.targetKind === 'vault') {
    target = assertHex56(options.target, 'target');
  } else if (options.targetKind === 'lock') {
    target = assertHex64(options.target, 'target');
  } else if (options.targetKind === 'address') {
    target = assertEvenHex(options.target, 128, 'target');
    if (target.length < 58) {
      failPayroll('INVALID', 'INVALID_TARGET_ADDRESS', 'Target address must be 29..128 bytes');
    }
  } else {
    failPayroll('INVALID', 'INVALID_TARGET_KIND', 'Unsupported reinvest targetKind');
  }
  const nonce =
    options.nonce === undefined
      ? randomBytes(32).toString('hex')
      : assertHex64(options.nonce, 'nonce');
  return {
    domain: PAYROLL_REINVEST_DOMAIN,
    network,
    intentId,
    sourceLockId: l.id,
    claimOpId,
    beneficiaryKey: l.beneficiaryKey,
    asset: l.asset,
    q,
    target,
    targetKind: options.targetKind,
    nonce,
    issuedAtMs,
    expiresAtMs,
  };
}

function parseReinvestIntentPayload(raw: unknown): ReinvestIntentPayload {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (Object.hasOwn(rec, 'domain') && rec.domain !== PAYROLL_REINVEST_DOMAIN) {
      failPayroll('POLICY', 'WRONG_REINVEST_DOMAIN', 'Reinvest requires separate signed intent domain');
    }
  }
  const obj = assertPlainObject(
    raw,
    [
      'domain',
      'network',
      'intentId',
      'sourceLockId',
      'claimOpId',
      'beneficiaryKey',
      'asset',
      'q',
      'target',
      'targetKind',
      'nonce',
      'issuedAtMs',
      'expiresAtMs',
    ],
    undefined,
    'ReinvestIntentPayload',
  );
  if (obj.domain !== PAYROLL_REINVEST_DOMAIN) {
    failPayroll('POLICY', 'WRONG_REINVEST_DOMAIN', 'Reinvest requires separate signed intent domain');
  }
  const targetKind = obj.targetKind;
  if (targetKind !== 'vault' && targetKind !== 'lock' && targetKind !== 'address') {
    failPayroll('INVALID', 'INVALID_TARGET_KIND', 'Invalid targetKind');
  }
  let target: string;
  if (targetKind === 'vault') {
    target = assertHex56(obj.target, 'target');
  } else if (targetKind === 'lock') {
    target = assertHex64(obj.target, 'target');
  } else {
    target = assertEvenHex(obj.target, 128, 'target');
    if (target.length < 58) {
      failPayroll('INVALID', 'INVALID_TARGET_ADDRESS', 'Target address must be 29..128 bytes');
    }
  }
  return {
    domain: PAYROLL_REINVEST_DOMAIN,
    network: assertHex64(obj.network, 'network'),
    intentId: assertUuidV4(obj.intentId, 'intentId'),
    sourceLockId: assertHex64(obj.sourceLockId, 'sourceLockId'),
    claimOpId: assertUuidV4(obj.claimOpId, 'claimOpId'),
    beneficiaryKey: assertHex56(obj.beneficiaryKey, 'beneficiaryKey'),
    asset: assertAsset(obj.asset),
    q: assertPositiveAmount(obj.q, 'q'),
    target,
    targetKind,
    nonce: assertHex64(obj.nonce, 'nonce'),
    issuedAtMs: assertAmount(obj.issuedAtMs, 'issuedAtMs'),
    expiresAtMs: assertAmount(obj.expiresAtMs, 'expiresAtMs'),
  };
}

export function buildReinvestIntentMessage(payload: ReinvestIntentPayload): {
  readonly text: string;
  readonly bytes: Buffer;
  readonly digest: string;
} {
  const checked = parseReinvestIntentPayload(payload);
  const text = canonicalJson(checked);
  const bytes = Buffer.from(text, 'utf8');
  return { text, bytes, digest: sha256Hex(bytes) };
}

export async function verifyReinvestIntent(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly claimedQ: string;
  readonly intent: unknown;
  readonly proof: unknown;
  readonly nowMs: string;
  readonly usedIntentIds?: ReadonlySet<string>;
  readonly forbiddenNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
}): Promise<VerifiedReinvestIntent> {
  const l = assertWellFormedLock(options.lock);
  const network = assertHex64(options.network, 'network');
  const claimedQ = BigInt(assertPositiveAmount(options.claimedQ, 'claimedQ'));
  const nowMs = BigInt(assertAmount(options.nowMs, 'nowMs'));
  const intent = parseReinvestIntentPayload(options.intent);
  const proof = parseSignatureProof(options.proof);

  if (intent.network !== network) {
    failPayroll('SCOPE', 'NETWORK_MISMATCH', 'Reinvest intent network mismatch');
  }
  if (intent.sourceLockId !== l.id || intent.beneficiaryKey !== l.beneficiaryKey) {
    failPayroll('POLICY', 'REINVEST_LOCK_MISMATCH', 'Reinvest source lock or beneficiary mismatch');
  }
  if (!assetEqual(intent.asset, l.asset)) {
    failPayroll('POLICY', 'REINVEST_ASSET_MISMATCH', 'Reinvest asset must match claimed lock asset');
  }
  const reinvestQ = BigInt(intent.q);
  if (reinvestQ > claimedQ) {
    failPayroll(
      'POLICY',
      'REINVEST_EXCEEDS_CLAIMED',
      'Reinvest amount cannot exceed claimed payout',
    );
  }
  if (options.usedIntentIds?.has(intent.intentId)) {
    failPayroll('CONFLICT', 'REINVEST_INTENT_REPLAYED', 'Reinvest intent ID already used');
  }
  if (options.forbiddenNonces?.has(intent.nonce)) {
    failPayroll(
      'POLICY',
      'CONSENT_SUBSTITUTION_DENIED',
      'Reinvest requires a separate signed intent distinct from funding consent',
    );
  }
  const issuedAt = BigInt(intent.issuedAtMs);
  const expiresAt = BigInt(intent.expiresAtMs);
  if (nowMs < issuedAt || nowMs > expiresAt) {
    failPayroll('POLICY', 'REINVEST_INTENT_EXPIRED', 'Reinvest intent expired or not yet active');
  }

  const encoded = buildReinvestIntentMessage(intent);
  let valid = false;
  if (proof.scheme === 'ed25519') {
    valid = verifyEd25519Signature(
      encoded.bytes,
      proof.publicKeyHex,
      proof.signatureHex,
      l.beneficiaryKey,
    );
  } else {
    if (!options.verifyCose) {
      failPayroll('POLICY', 'COSE_VERIFIER_UNAVAILABLE', 'CIP-30 COSE verifier not configured');
    }
    valid = await options.verifyCose(
      encoded.bytes,
      proof.coseKeyHex,
      proof.coseSign1Hex,
      l.beneficiaryKey,
    );
  }
  if (!valid) {
    failPayroll('AUTH', 'INVALID_REINVEST_SIGNATURE', 'Reinvest intent signature failed');
  }
  return {
    intentDigest: encoded.digest,
    intentId: intent.intentId,
    sourceLockId: intent.sourceLockId,
    beneficiaryKey: intent.beneficiaryKey,
    q: intent.q,
    target: intent.target,
    targetKind: intent.targetKind,
    nonce: intent.nonce,
  };
}
