import { deserializeTx } from '@meshsdk/core-cst';

// Compatibility for the observed live Koios API. Validity is read from that
// independent source's included transaction CBOR, never assumed from inclusion.
export function createKoiosLiveFetch(fetchImpl = globalThis.fetch) {
  return async (input, options = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === 'https://preprod.koios.rest' && url.pathname === '/api/v1/tx_info' && options.method === 'POST' && typeof options.body === 'string') {
      const body = JSON.parse(options.body);
      delete body._outputs;
      body._assets = true;
      body._scripts = true;
      const response = await fetchImpl(input, { ...options, body: JSON.stringify(body) });
      if (!response.ok) return response;
      const rows = await response.clone().json();
      if (!Array.isArray(rows)) return response;
      let cbors = [];
      if (rows.some(row => typeof row.valid_contract !== 'boolean')) {
        const cborResponse = await fetchImpl('https://preprod.koios.rest/api/v1/tx_cbor', { ...options, body: JSON.stringify({ _tx_hashes: rows.map(row => row.tx_hash) }) });
        if (!cborResponse.ok) throw new Error('Independent Koios CBOR validity lookup failed');
        cbors = await cborResponse.json();
        if (!Array.isArray(cbors)) throw new Error('Malformed independent CBOR response');
      }
      for (const row of rows) {
        for (const output of row.outputs ?? []) {
          if (output.address === undefined && typeof output.payment_addr?.bech32 === 'string') output.address = output.payment_addr.bech32;
          if (output.payment_addr?.bech32 && output.address !== output.payment_addr.bech32) throw new Error('Koios output address fields disagree');
        }
        if (typeof row.valid_contract === 'boolean') continue;
        const entry = cbors.find(candidate => candidate.tx_hash === row.tx_hash);
        if (!entry || entry.block_hash !== row.block_hash || String(entry.block_height) !== String(row.block_height)) throw new Error('Independent CBOR inclusion identity mismatch');
        const tx = deserializeTx(entry.cbor);
        if (tx.getId().toString().toLowerCase() !== row.tx_hash || typeof tx.isValid() !== 'boolean') throw new Error('Independent CBOR transaction identity or validity is invalid');
        row.valid_contract = tx.isValid();
      }
      return new Response(JSON.stringify(rows), { status: response.status, headers: { 'content-type': 'application/json' } });
    }
    return fetchImpl(input, options);
  };
}
