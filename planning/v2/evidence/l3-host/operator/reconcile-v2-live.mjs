import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { deserializeTx } from '@meshsdk/core-cst';
import { createPreprodProviderRuntime } from '../../../../../off-chain/engine/src/v2/provider/index.ts';
import { createKoiosLiveFetch } from './koios-live-fetch.mjs';

const dir = resolve('planning/v2/evidence/l3-host/runs/live-preprod');
const privateDir = join(homedir(), '.config/warppact/v2-l3/live');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const state = read(join(dir, 'state.json'));
if (!state.pending) throw new Error('There is no pending operator transaction');
const { step, txHash } = state.pending;
const signedPath = join(privateDir, `${step}-${txHash}-signed.json`);
if ((statSync(signedPath).mode & 0o777) !== 0o600) throw new Error('Signed transaction file must have mode 0600');
const signed = read(signedPath);
if (deserializeTx(signed.signed).getId().toString().toLowerCase() !== txHash) throw new Error('Private signed transaction hash mismatch');
const keyPath = join(homedir(), '.config/warppact/v2-l3/provider_api_key.txt');
if ((statSync(keyPath).mode & 0o777) !== 0o600) throw new Error('Provider file must have mode 0600');
const key = readFileSync(keyPath, 'utf8').trim();
const runtime = createPreprodProviderRuntime({ blockfrost: { baseUrl: 'https://cardano-preprod.blockfrost.io/api/v0', projectId: key }, koios: { baseUrl: 'https://preprod.koios.rest/api/v1', fetch: createKoiosLiveFetch() }, minConfirmations: '3' });
const result = await runtime.dual.observeConfirmedTx(txHash);
const evidence = { observedAt: new Date().toISOString(), readOnlyReconciliation: true, step, txHash, ...result };
const serialized = JSON.stringify(evidence, null, 2) + '\n';
if (serialized.includes(key)) throw new Error('Sensitive output refused');
writeFileSync(join(dir, `${step}-${txHash}-confirmation.json`), serialized);
if (result.status !== 'confirmed' || !result.agreed || BigInt(result.depth) < 3n) {
  process.stdout.write(JSON.stringify({ status: result.status, depth: result.depth, agreed: result.agreed, reasonCode: result.reasonCode }) + '\n');
  process.exitCode = 1;
} else {
  const preview = read(join(dir, `${step}-${txHash}-preview.json`));
  for (let index = 0; index < preview.outputs.length; index++) {
    const expected = preview.outputs[index];
    const actual = result.primary.outputs.find(o => o.index === index);
    if (!actual || actual.address !== expected.address || actual.lovelace !== expected.lovelace || JSON.stringify(actual.assets) !== JSON.stringify(expected.assets)) throw new Error('Confirmed output differs from the approved transaction');
  }
  if (step === 'provision-signers') {
    for (let index = 0; index < preview.allocations.length; index++) {
      const allocation = preview.allocations[index];
      if (['seed', 'owner-collateral', 'sponsor-collateral', 'delegate-collateral'].includes(allocation.label)) state.refs[allocation.label] = `${txHash}#${index}`;
    }
  }
  if (step === 'publish-guard' || step === 'publish-core') {
    const publication = preview.outputs.find(o => o.hasReferenceScript);
    if (!publication) throw new Error('Script publication output was not found');
    state.refs[step === 'publish-guard' ? 'guard' : 'core'] = publication.ref;
  }
  state.completed[step] = { txHash, status: 'CONFIRMED', depth: result.depth, confirmedAt: new Date().toISOString(), reconciledWithoutResubmission: true };
  state.pending = null;
  save(join(dir, 'state.json'), state);
  const journalPath = join(dir, `${step}-${txHash}-journal.json`);
  save(journalPath, { ...read(journalPath), ...state.completed[step] });
  process.stdout.write(JSON.stringify({ step, txHash, status: 'CONFIRMED', depth: result.depth, primaryDepth: result.primary.depth, observerDepth: result.observer.depth, resubmitted: false }) + '\n');
}
