import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

function waitForJsonLine(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for startup JSON. stdout=${stdoutBuf} stderr=${stderrBuf}`));
    }, timeoutMs);

    const onData = (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const nl = stdoutBuf.indexOf('\n');
      if (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        try {
          const parsed = JSON.parse(line);
          cleanup();
          resolve(parsed);
        } catch {
          // Wait for full JSON line.
        }
      }
    };

    const onErrData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
    };

    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`Process exited early (code=${code}, signal=${signal}). stderr=${stderrBuf}`));
    };

    function cleanup() {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.stderr.off('data', onErrData);
      child.off('exit', onExit);
    }

    child.stdout.on('data', onData);
    child.stderr.on('data', onErrData);
    child.on('exit', onExit);
  });
}

function waitForExit(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Timed out waiting for process exit'));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

test('root LICENSE and all 9 workspace package.json files declare Apache-2.0', () => {
  const licenseText = read('LICENSE');
  assert.match(licenseText, /Apache License/);
  assert.match(licenseText, /Version 2\.0, January 2004/);
  assert.match(licenseText, /Copyright 2026 Zerovant Labs/);

  const packagePaths = [
    'package.json',
    'off-chain/package.json',
    'off-chain/commerce/package.json',
    'off-chain/engine/package.json',
    'off-chain/gateway/package.json',
    'off-chain/sdk/package.json',
    'off-chain/web/package.json',
    'shared/v1/package.json',
    'shared/v2/package.json',
  ];

  for (const pkgPath of packagePaths) {
    const pkg = readJson(pkgPath);
    assert.equal(pkg.license, 'Apache-2.0', `${pkgPath} must have Apache-2.0 license`);
  }
});

test('on-chain THIRD-PARTY-NOTICES.md documents all 8 V2 ContractsLibrary predicates', () => {
  const notices = read('on-chain/THIRD-PARTY-NOTICES.md');
  const expectedPredicates = [
    'contracts_library/event_triggered/vault_nft.{nft_of, validate}',
    'contracts_library/smart_wallet/mint.validate_burn',
    'contracts_library/smart_wallet/checks.members_signed',
    'contracts_library/smart_wallet/withdrawal_scripts/fee_cap_logic.{params_valid, fee_within_cap}',
    'contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic.{only_allowed_recipients, no_denied_recipients}',
    'contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic.no_hidden_outflows',
    'contracts_library/smart_wallet/withdrawal_scripts/asset_list_logic.only_allowed_assets_moved',
    'contracts_library/settings/utils.get_settings_datum',
  ];
  for (const pred of expectedPredicates) {
    assert(notices.includes(pred), `Missing V2 ContractsLibrary notice for ${pred}`);
  }
});

test('blueprint/v2/registry.json contains compiled V2 validator artifacts and passes M00B check', () => {
  const registry = readJson('blueprint/v2/registry.json');
  assert.equal(registry.status, 'COMPILED');
  assert.equal(registry.marker, '575032');
  assert.deepEqual(registry.parameters, ['genesis32', 'seed', 'initialOwnersHash32']);
  assert.equal(registry.constructors.length, 12);

  const byName = new Map(registry.artifacts.map((a) => [a.name, a]));
  for (const name of ['v2/core', 'v2/governance', 'v2/payroll', 'v2/rewards']) {
    const entry = byName.get(name);
    assert(entry, `Missing compiled artifact ${name}`);
    assert.match(entry.hash, /^[0-9a-f]{56}$/);
    assert(Number.isInteger(entry.sizeBytes) && entry.sizeBytes > 0);
    assert(Array.isArray(entry.titles) && entry.titles.length >= 3);
  }

  const out = execFileSync(process.execPath, ['tools/v2/check.mjs', 'M00B'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /M00 local schema, fixture, register and ownership checks passed/);
});

test('npm run build:v2 succeeds with exit 0', () => {
  const out = execSync('npm run build:v2', {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(out, /V2 build verified: 5 entrypoints/);
});

test('observer-main.ts boots, serves /health, loads secret files, and shuts down on SIGTERM', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp2-obs-'));
  const pgFile = join(tmpDir, 'pg_password.txt');
  const keyFile = join(tmpDir, 'provider_api_key.txt');
  writeFileSync(pgFile, 'test-pg-pass\n', 'utf8');
  writeFileSync(keyFile, 'test-koios-token\n', 'utf8');

  const child = spawn(process.execPath, ['off-chain/engine/src/v2/observer-main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NETWORK: 'preprod',
      WARPPACT_OBSERVER_PORT: '0',
      WARPPACT_OBSERVER_MODE: 'read-only',
      WARPPACT_PROVIDER_PROFILE: 'koios-preprod',
      WARPPACT_PG_PASSWORD_FILE: pgFile,
      WARPPACT_PROVIDER_KEY_FILE: keyFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const boot = await waitForJsonLine(child);
    assert.equal(boot.service, 'warppact-observer');
    assert.equal(boot.network, 'preprod');

    const res = await fetch(`${boot.origin}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'warppact-observer');
    assert.equal(body.mode, 'read-only');

    child.kill('SIGTERM');
    const exitInfo = await waitForExit(child);
    assert(
      exitInfo.code === 0 || exitInfo.signal === 'SIGTERM',
      `Unexpected exit info: ${JSON.stringify(exitInfo)}`
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('api-main.ts boots, serves /health and M08B/M09B router, loads secret files, and shuts down on SIGTERM', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'wp2-api-'));
  const pgFile = join(tmpDir, 'pg_password.txt');
  const hmacFile = join(tmpDir, 'api_hmac_key.txt');
  writeFileSync(pgFile, 'test-pg-pass\n', 'utf8');
  writeFileSync(hmacFile, 'test-hmac-secret-material-for-api-main\n', 'utf8');

  const child = spawn(process.execPath, ['off-chain/org/src/base/api-main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NETWORK: 'preprod',
      WARPPACT_API_PORT: '0',
      WARPPACT_PG_PASSWORD_FILE: pgFile,
      WARPPACT_AUTH_HMAC_FILE: hmacFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const boot = await waitForJsonLine(child);
    assert.equal(boot.service, 'warppact-api');
    assert.equal(boot.network, 'preprod');

    const healthRes = await fetch(`${boot.origin}/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.status, 'ok');
    assert.equal(healthBody.service, 'warppact-api');

    const routerRes = await fetch(`${boot.origin}/healthz`);
    assert.equal(routerRes.status, 200);

    child.kill('SIGTERM');
    const exitInfo = await waitForExit(child);
    assert(
      exitInfo.code === 0 || exitInfo.signal === 'SIGTERM',
      `Unexpected exit info: ${JSON.stringify(exitInfo)}`
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
