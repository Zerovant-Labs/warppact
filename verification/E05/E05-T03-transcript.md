# E05-T03 preparation evidence

Live status: **BLOCKED / NOT_RUN**. G5 has not been formally accepted. No devnet or Preprod payment, merchant delivery or G6 acceptance is recorded here. Direct ADA fallback only; x402 remains incomplete.

The default T03 test drives a real MCP client/server and the real gateway over E04's scripted wallet, with commerce disabled. All account state, transaction IDs and inclusion evidence are fabricated.

|Check|Fixture observation|
|---|---|
|Permission denial|Over-cap preview: POLICY_DENIED; read-only preview/payment: SCOPE_DENIED; wallet_sign: invalid tool|
|Submission ambiguity|Injected lost acknowledgement returns reconciliation_required with the original operation/key|
|MCP restart|New MCP process queries that operation after scripted gateway reconciliation|
|Replay|Same key returns the same operation and transaction; exactly one signature, submission and operation row|
|Receipt|SDK and MCP agree on amount, destination, txId and depth of at least 2|
|Direct resource semantics|delivery none; resource, resourceId and resourceHash null; no delivery claim|
|Redaction|Both scoped tokens, their paths, fixture database path and injected sentinel absent from MCP results/stderr and summary|

Positive merchant-resource hash and corrupt-resource refusal remain fixture checks in E05-T02. Real direct resource bytes/hash and live reconciliation need the E04/Lead handoff. Replace this preparation record with sanitized actual network evidence only after G5 release; preserve the fixture/live distinction.
