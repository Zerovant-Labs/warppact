# Three-host launch and resource allocation

After lead freeze, approved G0, and recorded F0_SHA, launch the following on separate feature worktrees. One Git clone at `$HOME/warppact-work/repo` per host and one worktree per executor. The lead works in the H1 clone; local services listen on 127.0.0.1. Use the [runbook commands](../SETUP.md). Paste the launch prompt at the end of the linked primary assignment. A linked child assignment is a task on the same writer and branch.

|Host|Executor and launch file|Branch|Worktree suffix under $HOME/warppact-work|web / owner / gateway / merchant|
|---|---|---|---|---|
|H1|[E01 SMART-ACCOUNTS](execution/E01-SMART-ACCOUNTS.md)|feat/e01-smart-accounts|wt/E01|8511 / 8512 / 8513 / 8514|
|H1|[E02 WALLET-ENGINE](execution/E02-WALLET-ENGINE.md)|feat/e02-wallet-engine|wt/E02|8521 / 8522 / 8523 / 8524|
|H2|[E03 X402-COMMERCE](execution/E03-X402-COMMERCE.md)|feat/e03-x402-commerce|wt/E03|8531 / 8532 / 8533 / 8534|
|H2|[E04 AGENT-GATEWAY](execution/E04-AGENT-GATEWAY.md)|feat/e04-agent-gateway|wt/E04|8541 / 8542 / 8543 / 8544|
|H2|[E05 SDK-AND-MCP](execution/E05-SDK-AND-MCP.md)|feat/e05-sdk-mcp|wt/E05|8551 / 8552 / 8553 / 8554|
|H3|[E06 WEB-WALLET](execution/E06-WEB-WALLET.md)|feat/e06-web-wallet|wt/E06|8561 / 8562 / 8563 / 8564|
|H3|[E07 VERIFICATION-AND-RELEASE](execution/E07-VERIFICATION-AND-RELEASE.md)|feat/e07-verification-release|wt/E07|8571 / 8572 / 8573 / 8574|

|Additional executable file|Host, executor and branch|Launch condition|
|---|---|---|
|[Foundation](execution/F0-FOUNDATION.md)|H1 lead, foundation/f0, $HOME/warppact-work/repo|After approval and G0; merge and verify F0 before creating feature branches|
|[Merchant](execution/E03/REFERENCE-MERCHANT.md)|H2 E03 feat/e03-x402-commerce|E03-T02 can start with F0; finish early profile read first on a single slot|
|[Deployment](execution/E07/PREPROD-DEPLOYMENT.md)|H3 E07 feat/e07-verification-release|G1 + E02-T02 + E07-T02, ahead of E02 public tests|

### H1 • financial protocol

Lead creates origin and foundation, operates merge queue. E01 starts library composition, E02 starts engine/codec fixtures. E01 publishes G1. E02 consumes H3's deployment then exercises the real payer seam for H2 and qualifies G2. H1 holds lead public repo authorization and owner wallet for its own test accounts. Protocol tests use local-only data. Give E02 separately funded owner, fee/delegate and collateral inputs for its own account. Source and manifests cross hosts through verified commits.

### H2 • commerce, gateway and SDK

E03 starts capability/profile and merchant. E04 starts persistence, authorization and retry tests. E05 starts SDK then MCP fixture client. Allocate three writers on three worktrees, no shared service state. E03 owns merchant receiver and a separate Preprod probe account; E04 owns test delegate signer process and gateway service account for its own demo identity; E05 pairs with operator-issued scoped token for its authorized test. E05 has no access to signer key files. For a live integrated run on one worktree, launch its private copies of merged services with that executor's port row. The final demonstration uses one intentionally paired account across components under one operator. Different simultaneous test runs always get distinct accounts and UTxOs.

### H3 • product and release

E06 starts route/forms/keyboard tests immediately on V1 fixtures. E07 starts strict devnet baseline and CI, independent of implementation authors, then owns all public deployment writes. E06 gets CIP-30 test wallet and separate owner funds; E07 gets release owner/delegate/merchant test identities and provider/deployment authorization. Distribute only public instance descriptors and manifest digests across hosts. Additional test instances use the same blueprint with their own seed and parameters; creation is an owner action, publication of the release manifest is E07's responsibility.

### Isolation and capacity

Set WP_EXECUTOR to E01…E07, WP_RUNTIME_DIR=$HOME/warppact-work/runtime/$WP_EXECUTOR, WP_DB=$WP_RUNTIME_DIR/gateway.sqlite, WP_MERCHANT_DB=$WP_RUNTIME_DIR/merchant.sqlite, WP_SIGNER_SOCKET=$WP_RUNTIME_DIR/signer.sock, npm_config_cache=$WP_RUNTIME_DIR/npm-cache, TMPDIR=$WP_RUNTIME_DIR/tmp and COMPOSE_PROJECT_NAME=wp-eNN (two-digit executor number). Build output stays in worktree-local dist/ and on-chain/build/. Assign independent operating-system identities or a VM to agent, gateway and signer for live runs. Each executor uses a mode-0600 environment file outside the checkout. Provider project_id is server-side only. Probe readiness at GET /health on local service ports for actual network/ready status and use the Yaci indexer and admin tip for devnet.

Yaci's fixed 8080 API and 10000 admin port and user PID files require dedicated loopback/OS isolation. Name per-run VM `wp-devnet-eNN`, use documented default ports inside it. Only one Yaci process per host without a VM; E07 schedules exclusive windows and stops the previous process cleanly before releasing the slot. A different compose project or worktree alone cannot isolate fixed native ports. A separate per-executor OS user + loopback network namespace is equivalent. Do not open services on a public interface to share devnets.

|Milestone|H1 ready / waiting work|H2 ready / waiting work|H3 ready / waiting work|
|---|---|---|---|
|Before G0 / before F0|Lead checks eligibility then scaffold/foundation; E01/E02 wait|Read assignments, no code|Read assignments, no code|
|F0–G1|E01 T01–T03, E02 T01/T02; no real account until artifact|E03 T01/T02; E04 T01; E05 T01/T02|E06 T01/T02; E07 T01/T02|
|G1–G2|E02-P after E07-D; E02-T03. E01 handoff defects only|E03-P after E02-P; otherwise merchant replay, gateway restart and MCP client tests|E07-D first, then E07-Q system cases; E06 owner forms pending G2|
|G2–G4|Owner recovery and engine fixes|E04-T02 and E03-T03 independently. SDK may use G3 for real gateway calls; live commerce waits for G5|E06 real owner checks; E07 independent devnet and evidence|
|G4–G6|Review matching tx and artifacts|E04-T03 → E05-T03; gateway receipt checks|E06-T03 after actual purchase route; E07 independent negative cases|
|G6–G9|Lead serializes merges and final submission|Reconcile unresolved operations, fix assigned defects|E07-T03 after G6/G7, E07-R then fresh main verification; E06 fixes only|

Hardware, accounts and quotas on H2/H3 are unmeasured. Under capacity pressure serialize H2 writers by pausing E05 after SDK handoff, finish E03 probe then resume E05 on its own tree. Reserve human review slots at H5, H24, H36, H42, H54, H60, H66 and H74; arrange named backup/overnight coverage before G0. Share provider request budgets across hosts. A host failure suspends its old writer; lead reassigns one branch to one replacement and updates this map/ledger before restart. No concurrent writers or assumed host-to-host LAN.
