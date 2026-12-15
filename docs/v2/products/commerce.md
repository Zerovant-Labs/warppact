# Merchant commerce and financial settlement

The engine reads exact ledger state, constructs a transaction with fees/reserve/collateral bounds, submits it and observes inclusion. The gateway durably connects those steps to a scoped commercial intent. Merchant integration adds price discovery, order identity, payment verification, resource delivery and receipts.

Three intent rails exist: `direct`, `x402` and `merchant`. Direct intents have null resource/quote ID. Commerce intents require both. Rail names in a schema do not establish hosted facilitator compatibility.

The merchant runtime provides configured priced resources, owner receipt challenge/proof retrieval and merchant-operated order submission/readback. It checks the selected network, asset, recipient and amount. Resource hashes bind delivered content; settlement does not guarantee service quality. Owner receipt retrieval uses a wallet proof distinct from agent credentials.

## Current verification boundary

Preprod direct ADA gateway payment is verified. Hosted x402 settlement with the script-controlled account as payer remains incomplete; `x402Available` is false without a configured facilitator, and setting a URL is not verification. Local simulated/merchant-operated x402 suites do not prove hosted Preprod compatibility. Live USDM payment is not run. Mainnet is unsupported.

A self-hosted facilitator adapter requires a full ledger-validation hook. A partial custom signature check cannot be advertised as compatible settlement. Keep direct fallback visibly labeled direct Cardano payment.

See [x402 integration](../developer/x402.md), [API](../api/reference.md), [observation sequence](../architecture.md#observation-and-reconciliation), [release limitations](../../../release/v2/known-limitations.md).
