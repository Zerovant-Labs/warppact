import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { KoiosProvider } from '@meshsdk/provider';
import { MeshWallet } from '@meshsdk/wallet';
import { TxBuilder, output, validity } from '@meshsdk/transaction';
import { resolveTxHash } from '@meshsdk/core';

// Phase 1 key-wallet provisioning only. This does not exercise the V2 protocol.
process.umask(0o077);
const mode = process.argv[2];
if (!['preview', 'submit'].includes(mode)) throw new Error('Use preview or submit');
const packetFile = name => new URL(`../${name}`, import.meta.url);
const parse = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value, exclusive = false) => writeFileSync(path, `${JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2)}\n`, { mode: 0o600, ...(exclusive ? { flag: 'wx' } : {}) });
const privateDir = join(homedir(), '.config/warppact/v2-l3');
if ((statSync(privateDir).mode & 0o777) !== 0o700) throw new Error('Private directory must have mode 0700');
const unsignedPath = join(privateDir, 'provisioning.unsigned.json');
const signedPath = join(privateDir, 'provisioning.signed.json');
const journalPath = packetFile('funding-journal.json');
const accounts = parse(packetFile('public-accounts.json')).accounts;
const owner = accounts.find(a => a.role === 'owner');
const faucetHash = '6075761aa83abf2a9a5f540c3ad08d5fc8158816d0e46c9386c0895c6a425992';
// The pinned SDK's URL constructor sends an undefined bearer token. The network
// constructor omits that header when no token is supplied.
const provider = new KoiosProvider('preprod');
const observed = await provider.fetchAddressUTxOs(owner.address);
const funding = observed.find(u => u.input.txHash === faucetHash && u.input.outputIndex === 0);
if (!funding || funding.output.amount.length !== 1 || funding.output.amount[0].unit !== 'lovelace' || funding.output.amount[0].quantity !== '10000000000') throw new Error('The dedicated faucet input is absent or changed; reconcile without rebuilding');

if (mode === 'preview') {
  if (existsSync(unsignedPath)) throw new Error('A provisioning preview already exists; reconcile it before another build');
  const confirmation = parse(packetFile('faucet-confirmation.json'));
  if (!confirmation.depthAtLeast2 || confirmation.hash !== faucetHash) throw new Error('Faucet depth proof is required');
  const allocations = [
    ['owner', 'vault-principal', '100000000'], ['owner', 'vault-reserve', '20000000'],
    ['owner', 'owner-fees', '100000000'], ['owner', 'owner-collateral', '10000000'],
    ['sponsor', 'reference-publication', '100000000'], ['sponsor', 'sponsor-fees', '100000000'], ['sponsor', 'sponsor-collateral', '10000000'],
    ['delegate', 'delegate-fees', '100000000'], ['delegate', 'delegate-collateral', '10000000'],
    ['merchant', 'merchant-bootstrap', '2000000'],
  ].map(([role, label, lovelace]) => ({ role, label, address: accounts.find(a => a.role === role).address, lovelace }));
  const response = await fetch('https://preprod.koios.rest/api/v1/tip', { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('Could not read current Preprod tip');
  const tip = (await response.json())[0];
  const built = await new TxBuilder({ network: 'preprod', provider }).build([
    ...allocations.map(a => output({ address: a.address, value: { lovelace: BigInt(a.lovelace) }, label: a.label })),
    validity({ invalidHereafter: tip.abs_slot + 600 }),
  ], { payer: { changeAddress: owner.address, utxos: [funding] } });
  if (built.fee > 500000n || built.inputs.length !== 1 || built.redeemers.length || built.collateral || built.referenceInputs.length) throw new Error('Unexpected provisioning fee, input, or script exposure');
  const report = { createdAt: new Date().toISOString(), network: 'preprod', purpose: 'isolated key-wallet funding; no V2 protocol claim', txHash: built.txHash, feeLovelace: built.fee.toString(), maxFeeLovelace: '500000', input: `${faucetHash}#0`, allocations, outputs: built.outputs, validity: built.validity, status: 'PREVIEWED' };
  save(packetFile('funding-preview.json'), report);
  const reportDigest = createHash('sha256').update(readFileSync(packetFile('funding-preview.json'))).digest('hex');
  save(unsignedPath, { tx: built.tx, txHash: built.txHash, reportDigest });
  process.stdout.write(`${JSON.stringify({ txHash: built.txHash, feeLovelace: built.fee.toString(), status: 'PREVIEWED', allocations: allocations.length })}\n`);
} else {
  if (existsSync(journalPath) || existsSync(signedPath)) throw new Error('An attempt already exists; reconcile that transaction without rebuilding or resubmitting');
  const draft = parse(unsignedPath);
  const preview = parse(packetFile('funding-preview.json'));
  const reportDigest = createHash('sha256').update(readFileSync(packetFile('funding-preview.json'))).digest('hex');
  if (draft.txHash !== preview.txHash || resolveTxHash(draft.tx) !== draft.txHash || reportDigest !== draft.reportDigest || BigInt(preview.feeLovelace) > 500000n) throw new Error('Provisioning preview mismatch');
  if (!Number.isSafeInteger(preview.validity?.until) || Date.now() >= preview.validity.until) throw new Error('Provisioning preview expired or lacks a deadline');
  const walletPath = join(privateDir, 'owner.wallet.json');
  if ((statSync(walletPath).mode & 0o777) !== 0o600) throw new Error('Owner wallet file must have mode 0600');
  const record = parse(walletPath);
  if (record.purpose !== 'isolated-v2-l3' || record.network !== 'preprod' || record.role !== 'owner') throw new Error('Unexpected wallet role');
  const wallet = new MeshWallet({ networkId: 0, key: { type: 'mnemonic', words: record.words } });
  await wallet.init();
  if (await wallet.getChangeAddress('enterprise') !== owner.address) throw new Error('Owner identity mismatch');
  const signed = await wallet.signTx(draft.tx);
  if (resolveTxHash(signed) !== draft.txHash) throw new Error('Signed transaction identity mismatch');
  save(signedPath, { txHash: draft.txHash, signed }, true);
  const journal = { txHash: draft.txHash, network: 'preprod', attemptedAt: new Date().toISOString(), purpose: preview.purpose, status: 'SUBMISSION_ATTEMPTED', outcome: 'UNKNOWN' };
  save(journalPath, journal, true);
  try {
    const returnedHash = await provider.submitTx(signed);
    if (returnedHash !== draft.txHash) throw new Error('Submission identity mismatch');
    save(journalPath, { ...journal, status: 'SUBMITTED', outcome: 'ACKNOWLEDGED', returnedHash });
    process.stdout.write(`${JSON.stringify({ txHash: draft.txHash, status: 'SUBMITTED' })}\n`);
  } catch {
    save(journalPath, { ...journal, status: 'RECONCILIATION_REQUIRED', outcome: 'UNKNOWN' });
    throw new Error('Submission outcome is unknown. Reconcile the recorded transaction; do not build another payment.');
  }
}
