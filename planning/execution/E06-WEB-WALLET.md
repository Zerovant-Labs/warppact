# E06 • web wallet

WP-PLAN-R2, H3, branch `feat/e06-web-wallet`, worktree `$HOME/warppact-work/wt/E06`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-09; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E06"
test "$(git branch --show-current)" = 'feat/e06-web-wallet'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create off-chain/web/src/{main,routes,owner,activity,policy}.ts, off-chain/web/src/styles.css, off-chain/web/index.html and off-chain/web/tests/. Use native semantic HTML and TypeScript/esbuild with separate browser and server bundles. Request manifest changes through lead. Also own verification/E06/ and planning/progress/E06.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

After G3 exercise supported read/status routes against the merged gateway in test mode. Enable chain-backed reads after E04-T02 and real commerce after G5. Routes: / for product entry, connection and account discovery; /accounts/new for creation; /accounts/:id for confirmed principal, reserve, spending authority, receive/fund instructions and permitted payment preview; /accounts/:id/policy for grant/change/revoke; /accounts/:id/activity for status/receipt detail; /connect-agent for scoped SDK/MCP setup. Owner recovery dialog uses the local owner service and shows full payout plus external costs. Grant fields are delegate key, lifetime limit, cap, merchant enterprise address, ADA and future expiration. Show exact decimal ADA with integral lovelace on review; parse user input with exact six fractional digits maximum. Require explicit review of owner signature and confirmation before displaying policy as effective. Activity has separate payment and delivery states. Policy forms detect stale sequence and force fresh review. Support owner-only operations without an agent bearer token; payment request is separately scoped and authenticated. Use neutral light/dark surfaces, restrained violet, persistent Preprod label, keyboard focus restoration, aria-live status and reduced motion. Gate browser output against 10.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E06-T01 • Wallet routes and states|G0 F0|H5–H17|Implement responsive account/receipt views, network banner, CIP-30 discovery/connection, empty, loading, stale, denied and pending states with shared fixtures; keyboard and mobile checks. Run `node --test verification/E06/E06-T01.test.mjs`.|UI routes and component tests → E06-T02|
|E06-T02 • Owner lifecycle forms|E06-T01|H17–H36|Add creation, fund/receive, policy change, preview, revoke, closure and developer connection. Test refusal, context changes and no optimistic balance; integrate real owner service as soon as G2 passes. Run `node --test verification/E06/E06-T02.test.mjs`.|owner forms and browser suite → E06-T03|
|E06-T03 • Live wallet walkthrough|E06-T02 G5 E05-T01 G2|H47–H54|Use E02 owner operations and E05 SDK exports with actual E04 purchase, query activity, revoke and recover; verify missing provider fails closed. Capture desktop/mobile Preprod evidence. Run `node --test verification/E06/E06-T03.test.mjs`.|G7 / live owner console → E07-T03|

For each row use PR- plus its task ID. Include relevant named cases live_owner_journey. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e06-web-wallet` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E06-WEB-WALLET.md and its canonical links. Implement only E06 tasks on H3 in feat/e06-web-wallet. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E06.md. Do not restart master planning.
