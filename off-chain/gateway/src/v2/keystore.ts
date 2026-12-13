import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createEd25519DigestSigner } from '../../../engine/src/v2/settlement/index.ts';
import { GatewayFailure, type SealedKeyCustody } from './index.ts';

export const KEYSTORE_DOMAIN_LABEL = 'warppact-delegate-keystore-v1';

const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX56_RE = /^[a-f0-9]{56}$/;
const HEX24_RE = /^[a-f0-9]{24}$/;
const HEX32_RE = /^[a-f0-9]{32}$/;
const EVEN_HEX_RE = /^(?:[a-f0-9]{2})+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type DelegateKeystoreEntry = {
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly keyHex: string;
};

export type EncryptedDelegateKeystoreEnvelope = {
  readonly v: 1;
  readonly alg: 'aes-256-gcm';
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
};

export type RegisteredDelegateKeyInfo = {
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly keyHash: string;
  readonly publicKeyHex: string;
};

export function deriveKeystoreWrappingKey(sealingKey: Buffer): Buffer {
  if (!Buffer.isBuffer(sealingKey) || sealingKey.length !== 32) {
    throw new GatewayFailure('AUTH', null, false);
  }
  return createHmac('sha256', sealingKey).update(KEYSTORE_DOMAIN_LABEL, 'utf8').digest();
}

export function normalizeDelegateKeystoreEntry(raw: unknown): DelegateKeystoreEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GatewayFailure('AUTH', null, false);
  }
  const rec = raw as Record<string, unknown>;
  const network = typeof rec.network === 'string' ? rec.network.trim().toLowerCase() : '';
  const org = typeof rec.org === 'string' ? rec.org.trim().toLowerCase() : '';
  const account = typeof rec.account === 'string' ? rec.account.trim().toLowerCase() : '';
  const keyHex = typeof rec.keyHex === 'string' ? rec.keyHex.trim().toLowerCase() : '';

  if (!HEX64_RE.test(network) || !UUID_RE.test(org) || !HEX56_RE.test(account) || !HEX64_RE.test(keyHex)) {
    throw new GatewayFailure('AUTH', null, false);
  }
  return { network, org, account, keyHex };
}

export function encryptDelegateKeystore(
  sealingKey: Buffer,
  entries: readonly DelegateKeystoreEntry[],
): string {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new GatewayFailure('INVALID', null, false);
  }
  const normalized = entries.map(normalizeDelegateKeystoreEntry);
  const wrappingKey = deriveKeystoreWrappingKey(sealingKey);
  const iv = randomBytes(12);
  const plaintext = Buffer.from(JSON.stringify({ keys: normalized }), 'utf8');
  try {
    const cipher = createCipheriv('aes-256-gcm', wrappingKey, iv);
    cipher.setAAD(Buffer.from(KEYSTORE_DOMAIN_LABEL, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope: EncryptedDelegateKeystoreEnvelope = {
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      ciphertext: encrypted.toString('hex'),
    };
    return `${JSON.stringify(envelope, null, 2)}\n`;
  } finally {
    plaintext.fill(0);
    wrappingKey.fill(0);
  }
}

export function decryptDelegateKeystoreText(
  sealingKey: Buffer,
  rawEnvelopeText: string,
): readonly DelegateKeystoreEntry[] {
  let envelopeRaw: unknown;
  try {
    envelopeRaw = JSON.parse(rawEnvelopeText);
  } catch {
    throw new GatewayFailure('AUTH', null, false);
  }
  if (!envelopeRaw || typeof envelopeRaw !== 'object' || Array.isArray(envelopeRaw)) {
    throw new GatewayFailure('AUTH', null, false);
  }
  const env = envelopeRaw as Record<string, unknown>;
  const ivHex = typeof env.iv === 'string' ? env.iv.trim().toLowerCase() : '';
  const tagHex = typeof env.tag === 'string' ? env.tag.trim().toLowerCase() : '';
  const cipherHex = typeof env.ciphertext === 'string' ? env.ciphertext.trim().toLowerCase() : '';

  if (
    env.v !== 1 ||
    env.alg !== 'aes-256-gcm' ||
    !HEX24_RE.test(ivHex) ||
    !HEX32_RE.test(tagHex) ||
    !EVEN_HEX_RE.test(cipherHex)
  ) {
    throw new GatewayFailure('AUTH', null, false);
  }

  const wrappingKey = deriveKeystoreWrappingKey(sealingKey);
  let plaintext = Buffer.alloc(0);
  try {
    const decipher = createDecipheriv('aes-256-gcm', wrappingKey, Buffer.from(ivHex, 'hex'));
    decipher.setAAD(Buffer.from(KEYSTORE_DOMAIN_LABEL, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    plaintext = Buffer.concat([decipher.update(Buffer.from(cipherHex, 'hex')), decipher.final()]);
    const parsed = JSON.parse(plaintext.toString('utf8')) as { readonly keys?: unknown };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.keys) || parsed.keys.length === 0) {
      throw new GatewayFailure('AUTH', null, false);
    }
    return parsed.keys.map(normalizeDelegateKeystoreEntry);
  } catch (err) {
    if (err instanceof GatewayFailure) throw err;
    throw new GatewayFailure('AUTH', null, false);
  } finally {
    plaintext.fill(0);
    wrappingKey.fill(0);
  }
}

export function decryptAndRegisterDelegateKeystore(options: {
  readonly filePath: string;
  readonly sealingKey: Buffer;
  readonly custody: SealedKeyCustody;
  readonly expectedNetwork?: string;
}): readonly RegisteredDelegateKeyInfo[] {
  let rawText: string;
  try {
    rawText = readFileSync(options.filePath, 'utf8');
  } catch {
    throw new GatewayFailure('AUTH', null, false);
  }

  const entries = decryptDelegateKeystoreText(options.sealingKey, rawText);
  const registered: RegisteredDelegateKeyInfo[] = [];

  for (const entry of entries) {
    if (options.expectedNetwork && entry.network !== options.expectedNetwork) {
      throw new GatewayFailure('AUTH', null, false);
    }
    const keyBytes = Buffer.from(entry.keyHex, 'hex');
    try {
      const signer = createEd25519DigestSigner(keyBytes);
      options.custody.registerKey(
        {
          network: entry.network,
          org: entry.org,
          account: entry.account,
        },
        keyBytes,
      );
      registered.push({
        network: entry.network,
        org: entry.org,
        account: entry.account,
        keyHash: signer.keyHash,
        publicKeyHex: signer.publicKeyHex,
      });
    } catch (err) {
      if (err instanceof GatewayFailure) throw err;
      throw new GatewayFailure('AUTH', null, false);
    } finally {
      keyBytes.fill(0);
    }
  }

  return registered;
}
