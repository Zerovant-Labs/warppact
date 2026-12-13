import test from 'node:test';
import assert from 'node:assert/strict';
import { TxBuilder, output } from '@meshsdk/transaction';
import { DEFAULT_PROTOCOL_PARAMETERS } from '@meshsdk/common';
import { createKoiosLiveFetch } from './koios-live-fetch.mjs';

const endpoint = 'https://preprod.koios.rest/api/v1/tx_info';
const address = 'addr_test1vzdg7yqym454lq3r8uj86zmwh33zg25pcse0km2fx94xujs6rk68n';
const block = '12'.repeat(32);
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

test('non-Koios requests pass through unchanged', async () => {
  const response = json({ unchanged: true });
  const options = { method: 'POST', body: '{"_outputs":true}' };
  const wrapped = createKoiosLiveFetch(async (url, opts) => { assert.equal(url, 'https://example.test/tx_info'); assert.equal(opts, options); return response; });
  assert.equal(await wrapped('https://example.test/tx_info', options), response);
});

test('supported flags and exact output address mapping preserve explicit failure', async () => {
  const wrapped = createKoiosLiveFetch(async (_url, opts) => {
    const request = JSON.parse(opts.body);
    assert.equal(Object.hasOwn(request, '_outputs'), false);
    assert.equal(request._assets, true);
    assert.equal(request._scripts, true);
    return json([{ valid_contract: false, outputs: [{ payment_addr: { bech32: address }, value: '1000000' }] }]);
  });
  const rows = await (await wrapped(endpoint, { method: 'POST', body: '{"_outputs":true}' })).json();
  assert.equal(rows[0].valid_contract, false);
  assert.equal(rows[0].outputs[0].address, address);
});

test('missing validity is obtained from same-source hash-verified included CBOR', async () => {
  const built = await new TxBuilder({ network: 'preprod', params: DEFAULT_PROTOCOL_PARAMETERS }).build(
    [output({ address, value: { lovelace: 1000000n } })],
    { payer: { changeAddress: address, utxos: [{ txHash: 'ab'.repeat(32), outputIndex: 0, address, value: { lovelace: 10000000n } }] } },
  );
  let calls = 0;
  const wrapped = createKoiosLiveFetch(async url => {
    calls++;
    return url === endpoint
      ? json([{ tx_hash: built.txHash, block_hash: block, block_height: 123, outputs: [] }])
      : json([{ tx_hash: built.txHash, block_hash: block, block_height: 123, cbor: built.tx }]);
  });
  const rows = await (await wrapped(endpoint, { method: 'POST', body: JSON.stringify({ _tx_hashes: [built.txHash] }) })).json();
  assert.equal(calls, 2);
  assert.equal(rows[0].valid_contract, true);
});

test('conflicting inclusion or output address fields fail closed', async () => {
  const mismatch = createKoiosLiveFetch(async url => url === endpoint
    ? json([{ tx_hash: 'ab'.repeat(32), block_hash: block, block_height: 123, outputs: [] }])
    : json([{ tx_hash: 'ab'.repeat(32), block_hash: '34'.repeat(32), block_height: 123, cbor: '00' }]));
  await assert.rejects(mismatch(endpoint, { method: 'POST', body: '{}' }), /inclusion identity mismatch/);
  const conflictingAddress = createKoiosLiveFetch(async () => json([{ valid_contract: true, outputs: [{ address: 'different', payment_addr: { bech32: address } }] }]));
  await assert.rejects(conflictingAddress(endpoint, { method: 'POST', body: '{}' }), /address fields disagree/);
});
