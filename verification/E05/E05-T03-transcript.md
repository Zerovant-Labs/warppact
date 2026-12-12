# E05-T03 evidence

Live status: **PASSED on Preprod** (ledger `G6-ACCEPTANCE`). Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07).

## Live run (Preprod, 2026-12-12)

Run by the lead from develop 8091cb7682526a97571599eca4027f1c8f8941f5 as the agent OS user, against the gateway and signer from the G5 pin 1ea5aa620c4048169d9c6748f3ed72a4206b48a1, under `AUTH-E05-T03-G6-LIVE-MCP-PURCHASE`. Result: 2 pass, 0 fail, not resumed.

|Field|Observed|
|---|---|
|opId|92ef7aed-43bd-4b09-b7ac-878e9d3aa86c|
|txId|b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6|
|Amount|2000000 lovelace|
|Receipt depth at check|4|
|Delivery|delivered, report-v1|
|Resource hash (SHA-256 of returned bytes matches)|a6bd44ced34fc8a2731bb1b348da8288e9d0d5694a09356f251356bd9784d5f8|
|Payment phases|reconciliation_required, pending, confirmed; no resubmission|

MCP calls in order: balance; permissions; over-cap preview POLICY_DENIED; read-only principal balance, preview SCOPE_DENIED and pay SCOPE_DENIED; preview; pay (reconciliation_required, RECONCILE_REQUIRED); after an MCP restart, status until confirmed; same-key pay returning the same operation; receipt. SDK `getReceipt` agreed with the MCP receipt. The intent key is in the ledger record.

Chain check by the lead (Koios, independent of the gateway): block 5521200, fee 494061, merchant paid 2000000, new state output 0 of the txId with spent 8000000 of 10000000.

Operator-local log on H1, not in Git: `e05-t03.log` SHA-256 95c6b5b8a547458d285cefb3e6c0cff8309fa7345cb47bc2a5d862601b31723f.

Not covered by this run: x402, a live rollback, a concurrency race.

## Fixture run (default, not live evidence)

The default T03 test drives a real MCP client and server and the real gateway over E04's scripted wallet and a scripted merchant. All account state, transaction IDs, inclusion and delivery evidence are fabricated.

|Check|Fixture observation|
|---|---|
|Permission denial|Over-cap preview: POLICY_DENIED; read-only preview/payment: SCOPE_DENIED; wallet_sign: invalid tool|
|Submission ambiguity|Injected lost acknowledgement returns reconciliation_required with the original operation and key|
|MCP restart|A new MCP process queries that operation after gateway reconciliation|
|Replay|Same key returns the same operation and transaction; exactly one signature, submission, release and operation row|
|Receipt and resource|SDK and MCP agree; depth at least 2; delivery delivered; SHA-256 of the returned bytes equals the receipt hash|
|Redaction|Both scoped tokens, their paths, the fixture database path and the injected sentinel absent from MCP results, stderr and summary|

Corrupt-resource refusal remains a fixture check in E05-T02.
