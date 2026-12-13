import { readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runPreprodProbe } from '../../../../../off-chain/engine/src/v2/provider/preprod-probe.ts';

const credentialPath = join(homedir(), '.config/warppact/v2-l3/provider_api_key.txt');
if ((statSync(credentialPath).mode & 0o777) !== 0o600) throw new Error('Provider credential must have mode 0600');
const key = readFileSync(credentialPath, 'utf8').trim();
if (!key) throw new Error('Provider credential is empty');
const publicAccounts = JSON.parse(readFileSync(new URL('../public-accounts.json', import.meta.url), 'utf8'));
const address = publicAccounts.accounts.find(a => a.role === 'owner').address;
const report = await runPreprodProbe({
  env: { BLOCKFROST_PROJECT_ID: key },
  blockfrostUrl: 'https://cardano-preprod.blockfrost.io/api/v0',
  probeAddress: address,
});
const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const serialized = `${JSON.stringify({ sourceSha, credentialIssuer: 'Blockfrost.io', ...report }, null, 2)}\n`;
if (serialized.includes(key)) throw new Error('Credential appeared in probe report; evidence not saved');
const dir = resolve('planning/v2/evidence/l3-host/runs/phase2-80f6273');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'M02-live.json'), serialized);
process.stdout.write(`${JSON.stringify({ ok: report.ok, genesisMatch: report.identity.genesisMatch, tipAgreed: report.tipComparison.agreed, utxosAgreed: report.utxoComparison.agreed, readiness: report.readiness, errors: report.errors })}\n`);
if (!report.ok || report.readiness?.writeAllowed !== true) process.exitCode = 1;
