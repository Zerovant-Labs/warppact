import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Read-only process diagnostics. No requests to financial or signing endpoints.
process.umask(0o077);
const root = process.cwd();
const acceptedSourceSha = 'b7cf6cda50f889d87c8a5a1e02c47e509ca95193';
const sourceCheck = spawnSync('git', ['diff', '--quiet', acceptedSourceSha, '--', 'off-chain', 'on-chain', 'shared', 'tools', 'site', 'deploy', 'package.json', 'package-lock.json']);
if (sourceCheck.status !== 0) throw new Error('This diagnostic is bound to the accepted b7cf6cd source; record a new run for changed application code');
const outputDir = resolve('planning/v2/evidence/l3-host/runs/b7cf6cd');
const runtimeDir = '/private/tmp/warppact-v2-l3-runtime/native-services-b7cf6cd';
const privateDir = join(homedir(), '.config/warppact/v2-l3');
mkdirSync(outputDir, { recursive: true });
mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
mkdirSync(join(runtimeDir, 'merchant'), { recursive: true, mode: 0o700 });
mkdirSync(join(runtimeDir, 'gateway'), { recursive: true, mode: 0o700 });
const secretNames = ['api_hmac_key.txt', 'gateway_sealing_key.txt', 'merchant_hmac_key.txt'];
const secrets = secretNames.map(n => readFileSync(join(privateDir, n), 'utf8').trim());
const redact = text => secrets.reduce((s, secret) => s.split(secret).join('[REDACTED]'), text);
const common = {
  PATH: `${join(homedir(), '.nvm/versions/node/v22.22.0/bin')}:${process.env.PATH ?? ''}`,
  HOME: homedir(), TMPDIR: runtimeDir,
  NETWORK: 'preprod',
  WARPPACT_GENESIS_HASH: '162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',
  WARPPACT_PROVIDER_PROFILE: 'koios-preprod',
  WARPPACT_OBSERVER_PORT: '18091', WARPPACT_API_PORT: '18082',
  WARPPACT_GATEWAY_PORT: '18083', WARPPACT_MERCHANT_PORT: '18084', WARPPACT_WEB_PORT: '18080',
  WARPPACT_OBSERVER_URL: 'http://127.0.0.1:18091', WARPPACT_API_URL: 'http://127.0.0.1:18082',
  WARPPACT_GATEWAY_URL: 'http://127.0.0.1:18083', WARPPACT_MERCHANT_URL: 'http://127.0.0.1:18084',
  WARPPACT_API_SQLITE_PATH: join(runtimeDir, 'organization.sqlite'),
  WARPPACT_SQLITE_DIR: join(runtimeDir, 'gateway'), WARPPACT_MERCHANT_DATA_DIR: join(runtimeDir, 'merchant'),
  WARPPACT_AUTH_HMAC_FILE: join(privateDir, 'api_hmac_key.txt'),
  WARPPACT_SEALING_KEY_FILE: join(privateDir, 'gateway_sealing_key.txt'),
  WARPPACT_MERCHANT_HMAC_FILE: join(privateDir, 'merchant_hmac_key.txt'),
  WARPPACT_ALLOW_LOOPBACK_HTTP: 'true', WARPPACT_MIN_CONFIRM_BLOCKS: '3',
};
const specs = [
  ['observer', 'off-chain/engine/src/v2/observer-main.ts', 18091, '/health'],
  ['api', 'off-chain/org/src/base/api-main.ts', 18082, '/health'],
  ['gateway', 'off-chain/gateway/src/v2/main.ts', 18083, '/health'],
  ['merchant', 'off-chain/commerce/src/v2/merchant-main.ts', 18084, '/health'],
  ['web', 'off-chain/web/src/v2/server-main.ts', 18080, '/health'],
  ['site', null, 18081, '/index.html'],
];
const report = { recordedAt: new Date().toISOString(), sourceSha: acceptedSourceSha, mode: 'native-host-read-only-diagnostic', financialRequests: 0, fullStackAccepted: false, postgres: { installed: spawnSync('which', ['postgres']).status === 0, started: false, reason: 'Current API CLI uses its SQLite driver; PostgreSQL wiring remains unresolved.' }, services: [] };
const children = [];
try {
  for (const [name, entry, port, path] of specs) {
    // Never treat an already-running process as the service started by this check.
    const occupied = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(500) }).then(() => true).catch(() => false);
    if (occupied) throw new Error(`Port ${port} is already occupied; no process was replaced`);
    const args = entry ? [entry] : ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', 'site/v2'];
    const child = spawn(entry ? process.execPath : 'python3', args, { cwd: root, env: common, stdio: ['ignore', 'pipe', 'pipe'] });
    const record = { name, port, command: [entry ? 'node' : 'python3', ...args], health: null, exitCode: null, signal: null, stdout: '', stderr: '' };
    child.stdout.on('data', b => { record.stdout = (record.stdout + b).slice(-65536); });
    child.stderr.on('data', b => { record.stderr = (record.stderr + b).slice(-65536); });
    child.on('error', e => { record.stderr += e.message; });
    child.once('exit', (code, signal) => { record.exitCode = code; record.signal = signal; });
    children.push({ child, record, path });
    report.services.push(record);
  }
  await Promise.all(children.map(async ({ child, record, path }) => {
    for (let n = 0; n < 40; n++) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        const response = await fetch(`http://127.0.0.1:${record.port}${path}`, { signal: AbortSignal.timeout(2000) });
        record.health = { status: response.status, body: record.name === 'site' ? 'HTML document served' : await response.json() };
        return;
      } catch { await new Promise(ok => setTimeout(ok, 250)); }
    }
  }));
  const observer = children.find(x => x.record.name === 'observer');
  if (observer.record.health) {
    const response = await fetch('http://127.0.0.1:18091/readiness', { signal: AbortSignal.timeout(15000) });
    report.observerReadiness = { status: response.status, body: await response.json(), writeReadinessVerified: false };
  }
} finally {
  await Promise.all(children.map(async ({ child }) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = new Promise(ok => child.once('exit', ok));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
    await stopped;
    clearTimeout(timer);
  }));
  for (const record of report.services) {
    record.stdout = redact(record.stdout);
    record.stderr = redact(record.stderr);
  }
  writeFileSync(join(outputDir, 'native-services.json'), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify({ services: report.services.map(s => ({ name: s.name, healthStatus: s.health?.status ?? null, exitCode: s.exitCode })), fullStackAccepted: false, financialRequests: 0 })}\n`);
