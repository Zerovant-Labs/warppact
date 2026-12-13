import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function verifyFileSha256(filePath, expectedHex) {
  const actual = createHash('sha256').update(readFileSync(filePath)).digest('hex');
  if (actual !== expectedHex) {
    throw new Error(`SHA-256 mismatch for ${filePath}: got ${actual}, expected ${expectedHex}`);
  }
  return actual;
}

export function verifyFileSriSha512(filePath, expectedSri) {
  const actual = `sha512-${createHash('sha512').update(readFileSync(filePath)).digest('base64')}`;
  if (actual !== expectedSri) {
    throw new Error(`SHA-512 integrity mismatch for ${filePath}: got ${actual}, expected ${expectedSri}`);
  }
  return actual;
}

function collectTests(dir) {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTests(full));
    } else if (entry.name.endsWith('.test.mjs')) {
      files.push(full.replace(/\\/g, '/'));
    }
  }
  return files;
}

function main() {
  const verifyFlagIdx = process.argv.indexOf('--verify-sha256');
  if (verifyFlagIdx !== -1) {
    const filePath = process.argv[verifyFlagIdx + 1];
    const expected = process.argv[verifyFlagIdx + 2];
    if (!filePath || !expected) {
      throw new Error('Usage: --verify-sha256 <file> <hex>');
    }
    const digest = verifyFileSha256(filePath, expected);
    console.log(`Verified sha256 ${filePath}: ${digest}`);
    return;
  }

  const sriFlagIdx = process.argv.indexOf('--verify-sri-sha512');
  if (sriFlagIdx !== -1) {
    const filePath = process.argv[sriFlagIdx + 1];
    const expected = process.argv[sriFlagIdx + 2];
    if (!filePath || !expected) {
      throw new Error('Usage: --verify-sri-sha512 <file> <sri>');
    }
    const digest = verifyFileSriSha512(filePath, expected);
    console.log(`Verified ${filePath}: ${digest}`);
    return;
  }

  const required = 'verification/E07/E07-T01.test.mjs';
  if (!existsSync(required)) {
    console.error(`Missing mandatory verification test: ${required}`);
    process.exit(1);
  }

  const files = [
    ...collectTests('verification/system'),
    ...['E01', 'E02', 'E03', 'E04', 'E05', 'E06', 'E07'].flatMap((id) =>
      collectTests(`verification/${id}`),
    ),
    ...readdirSync('off-chain').sort().flatMap((name) =>
      collectTests(join('off-chain', name, 'src', 'v2')),
    ),
    ...collectTests('verification/v2/final'),
  ];

  console.log(`Running ${files.length} verification test file(s): ${files.join(', ')}`);
  const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main();
}
