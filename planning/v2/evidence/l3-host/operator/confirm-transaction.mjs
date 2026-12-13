import { writeFileSync } from 'node:fs';

const [hash, label] = process.argv.slice(2);
if (!/^[a-f0-9]{64}$/.test(hash ?? '') || !/^[a-z0-9-]+$/.test(label ?? '')) throw new Error('Expected public transaction hash and safe evidence label');
const base = 'https://preprod.koios.rest/api/v1';
async function query(path, body) {
  const response = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Koios returned HTTP ${response.status}`);
  return response.json();
}
const transactions = await query('/tx_info', { _tx_hashes: [hash] });
const tip = await query('/tip');
const tx = transactions.find(row => row.tx_hash === hash);
const tipHeight = tip[0]?.block_no;
const txHeight = tx?.block_height;
const depthBlocks = Number.isSafeInteger(tipHeight) && Number.isSafeInteger(txHeight) ? Math.max(0, tipHeight - txHeight + 1) : null;
const report = { checkedAt: new Date().toISOString(), network: 'preprod', source: base, hash, readOnly: true, depthDefinition: 'tip.block_no - tx.block_height + 1', depthBlocks, depthAtLeast2: depthBlocks !== null && depthBlocks >= 2, transactions, tip };
writeFileSync(new URL(`../${label}-confirmation.json`, import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ hash, depthBlocks, depthAtLeast2: report.depthAtLeast2 })}\n`);
if (!report.depthAtLeast2) process.exitCode = 1;
