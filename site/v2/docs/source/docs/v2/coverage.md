# Feature-to-documentation coverage

This is documentation coverage, not a declaration that every feature is live verified. Actual statuses come from [release/v2](../../release/v2/release-status.md). All paths below were inspected against main `2e2ebe4`.

| Feature | Source authority | Product / technical documentation | Workflow / verification limit |
|---|---|---|---|
| Smart accounts | [Core](../../on-chain/validators/v2/core.ak) | [Accounts](products/accounts.md), [contracts](protocol/contracts.md) | Core lifecycle Preprod |
| Multi-asset vaults | [Accounting](../../off-chain/engine/src/v2/settlement/accounting.ts) | [Accounting semantics](protocol/accounting.md) | Exact synthetic token tests; live USDM not run |
| Organizations | [RBAC](../../off-chain/org/src/base/rbac.ts) | [Organizations](products/organizations.md), [API](api/reference.md) | Onboarding diagram; database roles separate from signatures |
| Treasury / departmental pools | [Treasury](../../off-chain/org/src/treasury/service.ts) | [Treasury](products/treasury.md), [tutorial](tutorials/treasury.md) | Owner Allocate; shipped API has no live executionDeps |
| Payroll / vesting | [Payroll](../../off-chain/payroll/index.ts) | [Payroll](products/payroll.md), [tutorial](tutorials/payroll.md) | CreateLock/Claim Preprod; other variants limited |
| Rewards / campaigns | [Rewards](../../off-chain/rewards/src/index.ts) | [Rewards](products/rewards.md), [tutorial](tutorials/rewards.md) | Local/devnet only; Preprod not run |
| Multisig governance | [Governance](../../off-chain/governance/index.ts) | [Governance](products/governance.md), [tutorial](tutorials/governance.md) | Database execute vs ledger execution explicit; Preprod not run |
| Agent financial identities | [Credentials](../../off-chain/org/src/base/credentials.ts) | [Organizations](products/organizations.md), [agents](products/agents.md) | Principal, bearer, delegate key and owner distinguished |
| Spending policies | [Evaluator](../../on-chain/lib/v2/policy/evaluator.ts) | [Agents](products/agents.md), [accounting](protocol/accounting.md) | Scope/counter/window/cost bounds |
| Merchant commerce | [Commerce](../../off-chain/commerce/src/v2/index.ts) | [Commerce](products/commerce.md), [x402](developer/x402.md) | Hosted x402 incomplete; direct ADA verified |
| Financial settlement | [Builder](../../off-chain/engine/src/v2/settlement/builder.ts) | [Accounting](protocol/accounting.md), [reconciliation](operations/recovery.md) | Payment vs delivery, ambiguity and rollback |
| Analytics / reports | [Reports](../../off-chain/org/src/treasury/reports.ts) | [Reporting](products/reporting.md), [API](api/reference.md) | Internal transfers eliminated; exact per-asset quantities |
| Security / recovery | [Recovery](../../off-chain/sdk/src/v2/recovery.ts) | [Security](security.md), [operations](operations/recovery.md) | Gateway-off owner exit Preprod; no audit/mainnet claim |
| Five validators | [Registry](../../blueprint/v2/registry.json) | [Contract reference](protocol/contracts.md) | Artifact vs parameterized tx size separated |
| SDK / CLI | [SDK exports](../../off-chain/sdk/src/v2/index.ts) | [SDK](developer/sdk.md), [CLI](developer/cli.md), [interfaces](developer/interfaces.md) | Unregistered extended page calls disclosed |
| Local / remote MCP / OAuth | [Remote handler](../../off-chain/sdk/src/v2/remote-mcp.ts) | [MCP](developer/mcp.md) | Local transport; remote adapter only; auth routes not shipped |
| API / schemas | [Runtime routers](api/reference.md) | [Reference](api/reference.md), [OpenAPI](api/openapi.json), [decoders](api/schemas.md) | Six service specs; structural validation scope explicit |
| Self-hosting / persistence | [Compose](../../deploy/v2/compose.yaml) | [Deployment](operations/self-hosting.md), [environment](operations/configuration.md) | SQLite WAL live; PostgreSQL reserved |
| Architecture / sequences | [Architecture](architecture.md) | Nine Mermaid diagrams (topology plus eight workflows) | Source-backed interfaces, no implied live demonstration |
| Documentation website | [Portal](../../site/v2/docs/index.html) | [Maintenance](../README.md) | Static search, code copy, SVG diagrams, version/source links |
| Historical V0.1 | [Archive](../legacy/index.md) | Preserved README, original runbook/planning/evidence | No in-place V1 → V2 upgrade |
