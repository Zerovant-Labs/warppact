# WarpPact V2 documentation

WarpPact combines owner-controlled business finance and constrained autonomous spending on Cardano. Start with [products](products/accounts.md), then [architecture](architecture.md) and [financial semantics](protocol/accounting.md).

## Read by role

| Reader | Starting points |
|---|---|
| Business / DAO operator | [Organizations](products/organizations.md), [treasury](products/treasury.md), [payroll](products/payroll.md), [campaigns](products/rewards.md), [governance](products/governance.md) |
| Agent developer | [Web console](developer/console.md), [SDK](developer/sdk.md), [CLI](developer/cli.md), [MCP/OAuth](developer/mcp.md), [spending policies](products/agents.md) |
| Protocol developer | [Contracts](protocol/contracts.md), [accounting](protocol/accounting.md), [schemas](api/schemas.md), [generated source interfaces](developer/interfaces.md) |
| Integrator | [API reference](api/reference.md), [OpenAPI](api/openapi.json), [commerce/x402](developer/x402.md), [tutorials](tutorials/index.md) |
| Infrastructure / security | [Self-hosting](operations/self-hosting.md), [configuration](operations/configuration.md), [reconciliation and recovery](operations/recovery.md), [security](security.md) |

## Version and evidence

This documentation targets source commit `2e2ebe4` on `main`, inspected on 2026-12-13. Protocol version V2 is distinct from npm package versions. V0.1 remains [archived](../legacy/index.md); no implicit state migration is supported.

[Release status](../../release/v2/release-status.md) is the verification authority. [Preprod evidence](../../release/v2/preprod-evidence-v2.json) verifies the core/gateway lifecycle and payroll; rewards/governance Preprod, USDM and hosted x402 remain open. Local suites, devnet, synthetic website replays and Preprod evidence are different scopes. Mainnet is unsupported, contracts unaudited and the final independent release seal remains pending.

Organization metadata and SDK convenience calls are not ledger transactions. Only a signed, validated, submitted and sufficiently observed transaction changes settled financial state. See [validation](validation.md), [coverage](coverage.md), [gaps](gaps.md) and [verification](operations/verification.md).
