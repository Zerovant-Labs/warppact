# Remaining gaps and verification limits

Inspection baseline: main `2e2ebe4`, 2026-12-13. The documentation now covers the V2 product surface, source interfaces, operational boundaries and evidence. The following unresolved items are explicitly documented instead of being presented as completed functionality.

| Area | Remaining gap | Where documented / next evidence needed |
|---|---|---|
| Hosted x402 | Script-funded Preprod facilitator settlement incomplete | [Commerce guide](developer/x402.md); verified compatible facilitator/payer transaction and delivery evidence |
| USDM | No verified Preprod policy/faucet/payment | [Accounting](protocol/accounting.md); exact network/policy and live token settlement evidence |
| Rewards / governance | Live Preprod transactions not run; governance parameterized publication size unmeasured | [Contracts](protocol/contracts.md); independent live drill and signed-size evidence |
| Browser signing | Local console tests do not establish a separately executed live CIP-30 Preprod lifecycle | [Release records](../../release/v2/known-limitations.md); actual wallet session evidence |
| Final release identity | Independent L4 clean-clone seal/final manifest SHA pending in release record | [Release status](../../release/v2/release-status.md); lead-owned immutable seal |
| Treasury runtime | Router supports injected chain execution, but API entrypoint supplies no executionDeps | [Treasury tutorial](tutorials/treasury.md); explicit adapter wiring/acceptance is implementation work outside this task |
| Extended SDK pages | Payroll/campaign and other extended-page URLs exist in client helpers but are not registered by the organization router | [SDK](developer/sdk.md); align routes/client before describing calls as operational |
| Governance API | Database execute is not ledger submission; database unsignedBody is JSON hex | [Governance](products/governance.md); callers must use actual coordinator/builder chain context |
| OAuth / remote MCP | Metadata/validation helpers and handler exist; advertised authorize/token paths are not served, no Compose MCP listener | [MCP](developer/mcp.md); authorization-server deployment/consent/code persistence needed |
| OpenAPI expressiveness | Route/source anchors and structural schemas validated; arbitrary callbacks/provider types/semantic signature rules retain source extensions | [API schemas](api/schemas.md); full runtime response-contract conformance across every route remains future validation |
| Observer surface | Web proxy allows read/tip/utxo/manifest paths, but standalone observer only registers health/readiness/tx | [API](api/reference.md); absent paths can return ABSENT |
| Persistence | PostgreSQL DDL/container present, live runtime SQLite WAL; automated backup/restore drill not complete | [Self-hosting](operations/self-hosting.md); independent restore/reconciliation drill |
| Production security | No external audit, mainnet support, completed public TLS deployment or production monitoring | [Security](security.md); independent review/deployment controls before any production claim |
| Business validation | No external interviews/pilots claimed; pricing remains hypothetical | [Operator report](../../release/v2/operator-validation-report.md); external validation rather than synthetic replay |

Tutorial fixtures are synthetic and deterministic, and example SDK requests use injected responses without network access. Build/link/browser validation does not send financial transactions or close release verification gaps. Historical evidence is retained unchanged. This overhaul does not change protocol architecture, signing authority, API behavior or business financial functionality.
