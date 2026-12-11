# WarpPact commerce

Owner E03, WP-PLAN-R2. T01 provides bounded profile parsing, immutable quote construction and a pinned SDK adapter. T02 adds a durable reference merchant, confirmation/replay, loopback HTTP and a canonical `CommercePort` client. See [profile and API behavior](PROFILE.md) and [actual compatibility observations](EVIDENCE.md).

Build with `npm run build --workspace @warppact/commerce`. Run `node --test verification/E03/E03-T01.test.mjs verification/E03/E03-T02.test.mjs` from the repository root. T02 uses ephemeral loopback HTTP ports and private temporary SQLite files; it starts no Yaci devnet and performs no public operation. Some sandboxes require permission for loopback listeners. Tests supply the explicit canonical wallet fixture and contracted local facilitator/chain adapters. The synthetic F0 CBOR is not ledger-valid evidence.

All T02 factories require explicit `mode:'fixture'`. `startLive` continues to fail closed. `createFacilitatorClient` accepts only an explicit HTTP `127.0.0.1` endpoint; hosted endpoints and redirects are refused. Actual script-funded verification/settlement remains gated by E03-P/T03 and separate operator approval. Root manifests, export maps, dependency pins and locks remain lead-owned.

## Reference merchant contract

`openMerchantStore(path)` requires an existing mode-0700 directory and creates a mode-0600 merchant-only SQLite database. Use the separate `WP_MERCHANT_DB` allocation, never the gateway DB. It holds one serving connection, WAL and FULL durability; a second serving handle fails closed. Schema v1 fixture stores migrate to v2 with preserved transaction claims. Confirmed or conclusively refused records retire signable bytes and checkpoint WAL while retaining transaction/input/validity/proof hashes and first-confirmation/delivery history. Startup also checkpoints interrupted retirement.

`createReferenceMerchant` receives this store, a canonical `WalletPort`, a `FacilitatorPort`, fixed merchant address/price/resource URL, a bounded protocol-parameter snapshot supplier and clock. It persists quote and exact resource bytes before issuing a 402. Stable intent keys always retrieve the original purchase and expiry; changing price or restarting never replaces an existing quote. A purchase and `(network,txId)` have one immutable proof claim. Transient verification and ambiguous settlement remain unknown. Once settlement begins, lookup observes the original transaction; it never signs or broadcasts a replacement. After rollback it withholds bytes and preserves history.

`createMerchantServer` returns a Node HTTP server; the operator binds it to `127.0.0.1` on the assigned merchant port (E03: 8534). It accepts one operator-paired bearer token, validates loopback peer/Host, rejects browser origins, duplicate sensitive headers and request bodies, and emits no-store JSON/resource responses. Keep the token outside agent-facing interfaces and logs. This is a single paired-client fixture topology, not a multi-tenant authentication service.

|Request|Response|
|---|---|
|GET `/reports/cardano-parameters`, Bearer token + UUIDv4 `Idempotency-Key`|402, standard `PAYMENT-REQUIRED` and JSON `{quote}`; quote/resource are already durable|
|Retry same GET with `PAYMENT-SIGNATURE` + `X-WarpPact-Purchase-Id`|200 exact resource bytes plus standard `PAYMENT-RESPONSE` and `X-WarpPact-Resource-Hash`, or 202 pending/unknown / 403 denied with JSON `{result}`|
|GET `/purchases/{purchaseId}`, paired token|JSON `{result}`; canonical `MerchantResult`, with verified bytes only when currently confirmed|

`createCommerceClient` implements canonical quote/pay/lookup for that fixed resource and paired session. Requirements are bounded and validated before SDK parsing, response bodies are streaming-bounded, and delivered bytes must match their SHA-256. A lost acknowledgement retains the same transaction ID. Replaying after quote expiry retrieves the original result rather than renewing the quote or constructing another proof.

The fixture facade translates the pinned facilitator `/verify` and `/settle` envelopes. HTTP 200 alone is insufficient; `isValid:false` evidence/provider failures remain unknown. Mempool evidence is accepted as pending but cannot release bytes: delivery requires successful canonical inclusion and one newer block, exact ADA amount and one matching merchant output. The store records verification and settlement intent before exposing bytes to the external adapter.
