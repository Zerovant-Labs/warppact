# WarpPact V0.1 planning archive

This index preserves the original implementation plan. See the [release index](../release/README.md) for current evidence and startup instructions.

**WP-PLAN-R2 • READY_WITH_CONDITIONAL_GATES • lead freeze pending.** The planning workspace contains the master directive and a proposed execution contract. There is no competition repo or F0_SHA here. Read [the freeze checklist](../FREEZE-CHECKLIST.md), [the validation result](15-PLAN-VALIDATION.md), then [the root runbook](../SETUP.md). The current [planning checkpoint](../PLANNING-PROGRESS.md) includes the completed inventory and execution dependencies.

**Immediate action.** The human lead confirms entrant eligibility, AI and pre-event planning conditions, provider/faucet access, approval and per-host capacity. Observe the Dec 10 12:00 UTC opening. Create a new public repository with the generated scaffold as its first commit; submit kickoff by Dec 10 23:59 UTC. On H1 run the [F0 assignment](execution/F0-FOUNDATION.md) on `foundation/f0`. A merged foundation with actual schema, lock, fixtures, private configuration and passing strict baseline is the first execution handoff. Initial source/host checks on the planning directory:

```sh
pwd
ls planning/execution
cat PLANNING-PROGRESS.md
```

|Host|Open this assignment|Assigned branch|
|---|---|---|
|H1|[E01 SMART-ACCOUNTS](execution/E01-SMART-ACCOUNTS.md)|feat/e01-smart-accounts|
|H1|[E02 WALLET-ENGINE](execution/E02-WALLET-ENGINE.md)|feat/e02-wallet-engine|
|H2|[E03 X402-COMMERCE](execution/E03-X402-COMMERCE.md)|feat/e03-x402-commerce|
|H2|[E04 AGENT-GATEWAY](execution/E04-AGENT-GATEWAY.md)|feat/e04-agent-gateway|
|H2|[E05 SDK-AND-MCP](execution/E05-SDK-AND-MCP.md)|feat/e05-sdk-mcp|
|H3|[E06 WEB-WALLET](execution/E06-WEB-WALLET.md)|feat/e06-web-wallet|
|H3|[E07 VERIFICATION-AND-RELEASE](execution/E07-VERIFICATION-AND-RELEASE.md)|feat/e07-verification-release|

After G0/F0 all seven owners may start independent work. E03's [merchant increment](execution/E03/REFERENCE-MERCHANT.md) also uses F0 fixtures. E07's [deployment increment](execution/E07/PREPROD-DEPLOYMENT.md) waits for G1, the E02 owner builder and E07 preflight. Real payer verification starts at the first merged restricted signer/payer seam, before the full wallet gate. G3 gateway and G4 commerce qualify separately. The merged real gateway purchase route releases live MCP and UI work. G6 and G7 qualify live MCP and web flows respectively. G8 requires independent release evidence. G9 qualifies the exact fresh-clone submission SHA before the lead submits it. Optional packages are deferred. All live gates are open; fixture success alone grants no public payment claim.

### Canonical documents

|Subject|Planning documents|
|---|---|
|Product and upstream evidence|[01 Sources](01-SOURCE-VERIFICATION.md), [02 Scope](02-PRODUCT-SCOPE.md), [03 Architecture](03-ARCHITECTURE.md)|
|Ledger, APIs and trust|[04 Financial protocol](04-FINANCIAL-PROTOCOL.md), [05 Interfaces](05-INTERFACES.md), [06 Security](06-SECURITY-AND-INVARIANTS.md)|
|Execution and Git|[07 Dependency and ownership graph](07-DEPENDENCIES-AND-OWNERSHIP.md), [08 Hosts](08-HOST-EXECUTION-MATRIX.md), [09 Integration](09-INTEGRATION-AND-GIT.md)|
|Evidence and delivery|[10 Tests](10-TEST-AND-ACCEPTANCE.md), [11 Blockers](11-BLOCKERS-AND-FALLBACKS.md), [12 Deployment](12-DEPLOYMENT-AND-SUBMISSION.md), [13 Schedule](13-IMPLEMENTATION-SCHEDULE.md)|
|Governance and deferred work|[14 Decisions](14-DECISION-REGISTER.md), [15 Validation](15-PLAN-VALIDATION.md), [16 Roadmap](16-FUTURE-ROADMAP.md), [optional package policy](optional/README.md)|
