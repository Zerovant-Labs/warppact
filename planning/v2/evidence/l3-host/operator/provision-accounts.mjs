import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { MeshWallet } from '@meshsdk/wallet';
import { resolvePaymentKeyHash } from '@meshsdk/core-cst';

// Operator-only offline preparation. This script never signs or submits a transaction.
process.umask(0o077);
const privateDir = resolve(process.env.WARPPACT_L3_PRIVATE_DIR ?? join(homedir(), '.config/warppact/v2-l3'));
mkdirSync(privateDir, { recursive: true, mode: 0o700 });
chmodSync(privateDir, 0o700);
const accounts = [];
for (const role of ['owner', 'delegate', 'sponsor', 'merchant']) {
  const path = join(privateDir, `${role}.wallet.json`);
  let record;
  if (existsSync(path)) {
    if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('Existing wallet file must have mode 0600');
    record = JSON.parse(readFileSync(path, 'utf8'));
    if (record.network !== 'preprod' || record.role !== role || record.purpose !== 'isolated-v2-l3') {
      throw new Error('Existing wallet identity does not match isolated V2 L3 role');
    }
  } else {
    record = { purpose: 'isolated-v2-l3', network: 'preprod', role, words: MeshWallet.brew() };
    writeFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
  }
  const wallet = new MeshWallet({ networkId: 0, key: { type: 'mnemonic', words: record.words } });
  await wallet.init();
  const address = await wallet.getChangeAddress('enterprise');
  accounts.push({ role, network: 'preprod', address, paymentKeyHash: resolvePaymentKeyHash(address), funding: 'NOT_RUN', utxos: null });
}
if (new Set(accounts.map(a => a.paymentKeyHash)).size !== accounts.length) throw new Error('Role keys must be distinct');
for (const name of ['api_hmac_key.txt', 'gateway_sealing_key.txt', 'merchant_hmac_key.txt']) {
  const path = join(privateDir, name);
  if (!existsSync(path)) writeFileSync(path, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('Local service secret must have mode 0600');
}
process.stdout.write(`${JSON.stringify({ generatedAt: new Date().toISOString(), network: 'preprod', purpose: 'isolated-v2-l3', submittedTransactions: [], accounts }, null, 2)}\n`);
