# E05-T03 evidence

Live status: **NOT_RUN**. G5 is accepted for the direct ADA fallback only (ledger `G5-ACCEPTANCE`); P0-07 x402 is INCOMPLETE. E05 has made no Preprod payment, and G6 is not claimed. A live run needs a separate TL payment authorization (`AUTH-E05-T03…`), a pool rotation and a lead-run gateway and signer.

The default T03 test drives a real MCP client and server and the real gateway over E04's scripted wallet and a scripted merchant. All account state, transaction IDs, inclusion and delivery evidence are fabricated.

|Check|Fixture observation|
|---|---|
|Permission denial|Over-cap preview: POLICY_DENIED; read-only preview/payment: SCOPE_DENIED; wallet_sign: invalid tool|
|Submission ambiguity|Injected lost acknowledgement returns reconciliation_required with the original operation and key|
|MCP restart|A new MCP process queries that operation after gateway reconciliation|
|Replay|Same key returns the same operation and transaction; exactly one signature, submission, release and operation row|
|Receipt and resource|SDK and MCP agree; depth at least 2; delivery delivered; SHA-256 of the returned bytes equals the receipt hash|
|Redaction|Both scoped tokens, their paths, the fixture database path and the injected sentinel absent from MCP results, stderr and summary|

Corrupt-resource refusal remains a fixture check in E05-T02. Live evidence replaces this record only after an authorized run, keeping the fixture and live distinction.
