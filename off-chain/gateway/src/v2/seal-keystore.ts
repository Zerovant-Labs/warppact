import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEd25519DigestSigner } from '../../../engine/src/v2/settlement/index.ts';
import { GatewayFailure } from './index.ts';
import { encryptDelegateKeystore } from './keystore.ts';

const HEX64_RE = /^[a-f0-9]{64}$/;

export function deriveSealingKeyFromSecretMaterial(secret: string): Buffer {
  const clean = secret.trim();
  if (!clean) {
    throw new GatewayFailure('AUTH', null, false);
  }
  if (/^[a-f0-9]{64}$/i.test(clean)) {
    return Buffer.from(clean, 'hex');
  }
  return createHash('sha256').update(clean, 'utf8').digest();
}

export function parseRawEd25519KeyHex(rawText: string): string {
  const trimmed = rawText.trim();
  if (trimmed.startsWith('{')) {
    let parsed: { readonly cborHex?: unknown; readonly type?: unknown };
    try {
      parsed = JSON.parse(trimmed) as { readonly cborHex?: unknown; readonly type?: unknown };
    } catch {
      throw new GatewayFailure('INVALID', null, false);
    }
    const cbor = typeof parsed.cborHex === 'string' ? parsed.cborHex.trim().toLowerCase() : '';
    if (cbor.startsWith('5820') && cbor.length === 68 && HEX64_RE.test(cbor.slice(4))) {
      return cbor.slice(4);
    }
    throw new GatewayFailure('INVALID', null, false);
  }
  const lower = trimmed.toLowerCase();
  const hex = lower.startsWith('5820') && lower.length === 68 ? lower.slice(4) : lower;
  if (!HEX64_RE.test(hex)) {
    throw new GatewayFailure('INVALID', null, false);
  }
  return hex;
}

export function sealDelegateKeyFile(options: {
  readonly inputKeyFile: string;
  readonly outputKeystoreFile: string;
  readonly sealingKeyFile: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
}): {
  readonly outputPath: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly keyHash: string;
  readonly publicKeyHex: string;
} {
  const outPath = resolve(options.outputKeystoreFile);
  if (existsSync(outPath)) {
    throw new GatewayFailure('CONFLICT', null, false);
  }
  const sealingSecret = readFileSync(resolve(options.sealingKeyFile), 'utf8');
  const sealingKey = deriveSealingKeyFromSecretMaterial(sealingSecret);
  const rawKeyText = readFileSync(resolve(options.inputKeyFile), 'utf8');
  const keyHex = parseRawEd25519KeyHex(rawKeyText);
  const keyBytes = Buffer.from(keyHex, 'hex');

  try {
    const signer = createEd25519DigestSigner(keyBytes);
    const encryptedText = encryptDelegateKeystore(sealingKey, [
      {
        network: options.network,
        org: options.org,
        account: options.account,
        keyHex,
      },
    ]);
    writeFileSync(outPath, encryptedText, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return {
      outputPath: outPath,
      network: options.network,
      org: options.org,
      account: options.account,
      keyHash: signer.keyHash,
      publicKeyHex: signer.publicKeyHex,
    };
  } finally {
    keyBytes.fill(0);
    sealingKey.fill(0);
  }
}

function parseCliFlags(argv: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      throw new GatewayFailure('INVALID', null, false);
    }
    const key = token.slice(2);
    const val = argv[i + 1];
    if (!val || val.startsWith('--')) {
      throw new GatewayFailure('INVALID', null, false);
    }
    out[key] = val;
    i += 1;
  }
  return out;
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainEntrypoint()) {
  try {
    const flags = parseCliFlags(process.argv.slice(2));
    const result = sealDelegateKeyFile({
      inputKeyFile: flags.input ?? '',
      outputKeystoreFile: flags.output ?? '',
      sealingKeyFile: flags['sealing-key-file'] ?? '',
      network: flags.network ?? '',
      org: flags.org ?? '',
      account: flags.account ?? '',
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    const code = err instanceof GatewayFailure ? err.code : 'INVALID';
    process.stderr.write(`${JSON.stringify({ error: { code } })}\n`);
    process.exitCode = 1;
  }
}
