import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const output = new URL('../account-observation.json', import.meta.url);
const accounts = JSON.parse(readFileSync(new URL('../public-accounts.json', import.meta.url), 'utf8')).accounts;
const base = 'https://preprod.koios.rest/api/v1';
const request = async (path, body) => {
  const response = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Koios ${path} returned HTTP ${response.status}`);
  return response.json();
};
const tipBefore = await request('/tip');
const observations = [];
for (const account of accounts) {
  const rows = await request('/address_utxos', { _addresses: [account.address], _extended: true });
  if (!Array.isArray(rows)) throw new Error('Invalid address UTxO response');
  const utxos = rows.map(row => {
    const lovelace = String(row.value);
    if (!/^[0-9]+$/.test(lovelace)) throw new Error('Non-integer ledger value');
    return { ref: `${row.tx_hash}#${row.tx_index}`, lovelace, assets: row.asset_list ?? [] };
  });
  observations.push({ ...account, funding: utxos.length ? 'OBSERVED' : 'UNFUNDED', balanceLovelace: utxos.reduce((a, u) => a + BigInt(u.lovelace), 0n).toString(), utxos });
}
const report = { observedAt: new Date().toISOString(), network: 'preprod', source: base, readOnly: true, dualObserverVerified: false, tipBefore, tipAfter: await request('/tip'), accounts: observations };
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ output: fileURLToPath(output), accounts: observations.map(a => ({ role: a.role, balanceLovelace: a.balanceLovelace, utxos: a.utxos.length })) })}\n`);
