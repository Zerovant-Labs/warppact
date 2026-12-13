# Implementation graph and write ownership

WP-PLAN-R2. In this table each row is a tested increment with PR ID `PR-<task>`. Link the eventual GitHub number in the ledger. Windows are elapsed event hours. G0 and F0 apply transitively to **every** executor task. Later predecessors mean a verified merged increment before integration, with independent preparation allowed on the named earlier task. All edges into E07-T03, G8 and G9 are release prerequisites. A gate maps to exactly one producer below. Every node includes passing checks, merged SHA and artifact evidence before downstream use.

|Task|Predecessors|Window|Output|Direct consumer(s)|
|---|---|---|---|---|
|LEAD-ORIGIN|event + human eligibility|H0–H1|G0 scaffold root and public repo|LEAD-FOUNDATION|
|LEAD-FOUNDATION|G0 + lead approval|H1–H5|F0 schema, workspace, fixtures, lock, tested merge|all seven first increments|
|E01-T01|G0 F0|H5–H8|Aiken package and library probe|E01-T02|
|E01-T02|E01-T01|H8–H20|validator source, lifecycle cases|E01-T03|
|E01-T03|E01-T02 CI0|H20–H24|G1 / versioned CIP-57 and codec vectors|E02-T03, E07-D|
|E02-T01|G0 F0|H5–H14|engine V1 API and unit vectors|E02-T02|
|E02-T02|E02-T01|H14–H24|unsigned builder and owner service|E07-D, E02-P|
|E02-T03|E02-P G1|H29–H36|G2 / verified wallet engine|E03-T03, E04-T02, E06-T03|
|E03-T01|G0 F0|H5–H8|x402 profile and probe disposition|E03-P|
|E03-T02|F0|H8–H22|commerce adapter and merchant service|E03-T03, E03-P|
|E03-T03|E03-T02 E03-P G2|H36–H42|G4 / payment and resource evidence|E04-T03|
|E04-T01|G0 F0|H5–H24|G3 / verified gateway boundary and durable store|E04-T02, E02-P|
|E04-T02|G3 G2|H36–H40|real wallet with fixture commerce boundary|E04-T03|
|E04-T03|E04-T02 G4|H42–H47|G5 / real gateway purchase route|E05-T03, E06-T03|
|E05-T01|G0 F0|H5–H16|SDK exports|E05-T02, E06-T03|
|E05-T02|E05-T01|H16–H28|MCP package, client test and usage|E05-T03|
|E05-T03|E05-T02 G5|H47–H52|G6 / live MCP+SDK evidence|E07-T03|
|E06-T01|G0 F0|H5–H17|UI routes and component tests|E06-T02|
|E06-T02|E06-T01|H17–H36|owner forms and browser suite|E06-T03|
|E06-T03|E06-T02 G5 E05-T01 G2|H47–H54|G7 / live owner console|E07-T03|
|E07-T01|G0 F0|H5–H6|CI0 / green strict baseline|E01-T03, E07-T02|
|E07-T02|CI0|H6–H23|system harness and deployment preflight|E07-D|
|E07-T03|E07-Q G6 G7|H54–H60|pre-RC P0 acceptance record|E07-R|
|E07-D|G1 E02-T02 E07-T02|H24–H26|deployment-v1|E02-P, E07-Q|
|E02-P|E02-T02 E07-D E04-T01|H26–H29|script payer smoke|E02-T03, E03-P|
|E03-P|E03-T01 E03-T02 E02-P|H29–H32|probe disposition|E03-T03|
|E07-R|E07-T03|H60–H66|G8 / frozen candidate|LEAD-SUBMIT|
|E07-Q|E07-D|H26–H54|versioned system suite|E07-T03|
|LEAD-SUBMIT|G8 + clean tested final main SHA|H66–H76 ready, before H78 submit|G9 fresh-clone verification of exact final main SHA and form readiness by H76; archive submission acknowledgement before H78|human entrants|

Gate producer aliases: G0 = LEAD-ORIGIN, F0 = LEAD-FOUNDATION, CI0 = E07-T01, G1 = E01-T03, G2 = E02-T03, G3 = E04-T01, G4 = E03-T03, G5 = E04-T03, G6 = E05-T03, G7 = E06-T03, G8 = E07-R, G9 = LEAD-SUBMIT. Each executor owns `verification/<executor>/<task>.test.mjs`; run `node --test verification/<executor>/<task>.test.mjs` from repo root for every task and strict scaffold checks at the gates in [10](10-TEST-AND-ACCEPTANCE.md). Test files are planned deliverables. Checks must execute the corresponding implementation or report a blocked result. Missing test or fixture-only result cannot satisfy a live gate. Failure keeps that node open; follow its [blocker action](11-BLOCKERS-AND-FALLBACKS.md). Exact file and integration details follow each assignment.

**Optional integration handoff at G3.** The direct-consumer column records blocking edges. E04 also publishes the merged G3 endpoint/schema digest and boundary-test evidence to E05-T02 and E06-T02. They may exercise scoped reads, permissions and status against the actual gateway with its explicitly configured test adapter. Their independent fixture work starts earlier. Chain-backed reads qualify with E04-T02 and real commercial activity with G5.

## Mutually exclusive writer rules

The following is the normative **partition**, evaluated on normalized repository-relative paths after F0. Apply the following rows in order, subtracting every previously assigned path before allocating the next row. Thus a nested JS manifest always has the central writer, including under verification. Directory allocations expressly exclude those prior assignments. The final residual set contains only paths already enumerated by `git ls-files` at F0. New unmapped files fail review until the lead assigns them. Materialize a literal path→one-owner registry for every tracked file. CI rejects zero or multiple matches, renames are a delete plus an add, generated files and existing scaffold files participate. No implicit permission to edit a parent directory.

|Class|Assigned paths|Writer|
|---|---|---|
|Central dependency and API files|All JS package.json files, root package-lock.json, root TS/base tooling config, package export maps in manifests, schema and fixtures under shared/v1/, tools/ownership/, .gitignore, spec/, planning/integration-ledger.md, planning/decisions/, AGENTS.md, SETUP.md, FREEZE-CHECKLIST.md, PLANNING-PROGRESS.md and planning bundle except individual progress files|lead|
|Individual checkpoints|planning/progress/E01.md … E07.md, verification/E01/ … E07/ (matching ID)|matching executor|
|Contract workspace|on-chain/ including aiken.toml and Aiken lock; blueprint/ including tracked compiled script, checksum and vectors|E01|
|Wallet|off-chain/engine/ including owner builder, provider, recovery, signer validation library|E02|
|Commerce|off-chain/commerce/ including merchant store and replay log within its own process|E03|
|Gateway|off-chain/gateway/ including privileged signer process, SQLite schema and **sole gateway migration writer**|E04|
|Client|off-chain/sdk/ including stdio server, example and SDK developer usage|E05|
|Console|off-chain/web/ including routes, components, browser tests and assets|E06|
|System and deployment|devnet/, .github/, verification/system/, release/, root Justfile, .env.example, README.md and off-chain/Justfile. E07 alone writes deployment manifests, release evidence, test harness and release recipes.|E07|
|Generated baseline remainder|All remaining inventoried scaffold paths, including generated docs and baseline off-chain example; new paths require review|lead|

All off-chain product subdirectories, shared/, verification/, release/ and operational planning records are proposed additions to upstream. G0 compares the actual tree with [01](01-SOURCE-VERIFICATION.md). H1 lead runs the [F0 assignment](execution/F0-FOUNDATION.md) in `$HOME/warppact-work/repo` on `foundation/f0`. The assignment and [root runbook](../SETUP.md) give the scoped commit, push, test and merge commands. During F0 the lead materializes root package.json/package-lock.json, nested workspace manifests and exports, shared/v1/ (including shared/v1/tests/contract.test.mjs), tools/ownership/check.mjs and its registry, .env.example, .gitignore, root and component build recipes, planning/integration-ledger.md and the seven progress files. The serialized F0 role is temporarily the sole writer of foundation files, including skeleton exports, progress headers and fixture setup. Handoff recorded in F0 ledger transfers paths to the partition above. No generated host-specific .env, user DB, key, cache, build output or temp checkout enters the ownership registry.

|Executor / branch owner|Host|Executable scope, detailed file intent and acceptance|
|---|---|---|
|E01 / feat/e01-smart-accounts|H1|[SMART-ACCOUNTS](execution/E01-SMART-ACCOUNTS.md)|
|E02 / feat/e02-wallet-engine|H1|[WALLET-ENGINE](execution/E02-WALLET-ENGINE.md)|
|E03 / feat/e03-x402-commerce|H2|[X402-COMMERCE](execution/E03-X402-COMMERCE.md)|
|E04 / feat/e04-agent-gateway|H2|[AGENT-GATEWAY](execution/E04-AGENT-GATEWAY.md)|
|E05 / feat/e05-sdk-mcp|H2|[SDK-AND-MCP](execution/E05-SDK-AND-MCP.md)|
|E06 / feat/e06-web-wallet|H3|[WEB-WALLET](execution/E06-WEB-WALLET.md)|
|E07 / feat/e07-verification-release|H3|[VERIFICATION-AND-RELEASE](execution/E07-VERIFICATION-AND-RELEASE.md)|

F0 lead provides `node tools/ownership/check.mjs --base <sha> --head <sha> --owner <id>` using git diff --name-status and a literal assigned registry plus disjoint new-path rules. F0 also implements --staged --owner <id> against the index, covering uncommitted new files. CI0 makes the base/head check required for feature PRs. Extract owner from the approved task/branch register, never from untrusted file claims. For a package/dependency or schema change, consumer submits a request with task IDs, field diff, fixtures and migration effect. Lead freezes only affected consumers, publishes a compatible version or intentionally bumped schema plus tests in a lead PR, records new hash, resumes affected owners after sync and revalidation. E01 is the only blueprint publisher. E07 alone publishes deployment references. A temporary combined PR records each constituent branch/diff and its owner.

Import direction (consumer → dependency): engine → shared; commerce → shared; gateway → engine, commerce, shared; sdk → shared; web → sdk and browser-safe engine codec exports; verification/system → public entry points. Neither merchant nor engine imports gateway. F0 injects ports through constructors, keeps runtime fixture exports out of production resolution. CI0 checks TS package/project references plus source imports, including dynamic imports across package boundaries, and rejects worker-local copies of canonical schemas.
