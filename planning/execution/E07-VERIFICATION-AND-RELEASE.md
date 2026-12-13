# E07 • verification and release

WP-PLAN-R2, H3, branch `feat/e07-verification-release`, worktree `$HOME/warppact-work/wt/E07`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-11 P0-12; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E07"
test "$(git branch --show-current)" = 'feat/e07-verification-release'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create verification/system/, release/preprod/manifest-v1.json, release/evidence/, .github/workflows/verify.yml; maintain root Justfile, devnet/ harness, off-chain/Justfile, README.md and .env.example after F0. Keep scaffold build and strict Yaci behaviors, add deployment and owner-recovery recipes via public entry points. See [deployment child assignment](E07/PREPROD-DEPLOYMENT.md). Also own verification/E07/ and planning/progress/E07.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

Keep each devnet in its assigned namespace, require advancing tip and real team transactions. CI runs unprivileged fixture tests on PRs, real public smoke only in an approved operator environment; never expose keys to contributed code. Add fail-closed recipes for yet-unavailable live tools without breaking the green baseline. Merge only runnable checks. Validate owner diff/secret scan and exact imports. Read the actual generated tree before extending recipes. At E07-T03 independently rerun the final mandate and paid-resource walk, with separate VM/checkout and actual Preprod test account. Inspect all P0/WP case IDs and record the empirical verdict individually.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E07-T01 • Strict CI and isolation|G0 F0|H5–H6|Retain scaffold recipes, wire strict local chain E2E, diff ownership and schema/import checks, CI artifacts and single-command frontend. Demonstrate baseline requiring real blocks and no credentials. Configure required checks to the D11 tiers in [10](../10-TEST-AND-ACCEPTANCE.md#test-tiers-and-evidence-reuse-d11). Run `node --test verification/E07/E07-T01.test.mjs`.|CI0 / green strict baseline → E01-T03, E07-T02|
|E07-T02 • Deployment and independent system checks|CI0|H6–H23|Implement independent system test harness, deterministic rollback fixture and deployment preflight from frozen ports. Merge working harness before deployment; live scenarios follow under E07-Q. Run `node --test verification/E07/E07-T02.test.mjs`.|system harness and deployment preflight → E07-D|
|E07-D • Publish Preprod references|G1 E02-T02 E07-T02|H24–H26|Publish and confirm reference script/instance deployment manifest with actual tx, address, policy, genesis, blueprint digest and parameters; E07 alone deploys, keyed to a dedicated smoke account. Run `node --test verification/E07/E07-D.test.mjs`.|deployment-v1 → E02-P, E07-Q|
|E07-Q • Independent system cases|E07-D|H26–H54|Exercise merged artifacts as available; publish independent lifecycle, negative, rollback, wallet and release evidence checks. Final public integration verdict belongs to E07-T03. Run `node --test verification/E07/E07-Q.test.mjs`.|versioned system suite → E07-T03|
|E07-T03 • Audit integrated candidate|E07-Q G6 G7|H54–H60|Re-run strict build/test including authored validators and system tests, real MCP/UI smoke and recovery, ledger rollback/restart and no-fixture check; reconcile P0 and record missing results. Run `node --test verification/E07/E07-T03.test.mjs`.|pre-RC P0 acceptance record → E07-R|
|E07-R • Release candidate|E07-T03|H60–H66|Build candidate from clean checkout, replay deployment and cost evidence, verify licenses/origin/history and every mandatory result. Record candidate SHA and reachability. Lead closes freeze at H66. Run `node --test verification/E07/E07-R.test.mjs`.|G8 / frozen candidate → LEAD-SUBMIT|

For each row use PR- plus its task ID. Include relevant named cases system_acceptance, release_replay. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e07-verification-release` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E07-VERIFICATION-AND-RELEASE.md and its canonical links. Implement only E07 tasks on H3 in feat/e07-verification-release. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E07.md. Do not restart master planning.
