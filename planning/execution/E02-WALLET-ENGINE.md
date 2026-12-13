# E02 • wallet engine

WP-PLAN-R2, H1, branch `feat/e02-wallet-engine`, worktree `$HOME/warppact-work/wt/E02`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-02 P0-05; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E02"
test "$(git branch --show-current)" = 'feat/e02-wallet-engine'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create off-chain/engine/src/{provider,account,codec,payment,owner,recovery,witness}.ts, off-chain/engine/src/browser.ts and off-chain/engine/src/owner-server.ts. Export only browser-safe functions from the browser entry. Build locally served recovery and descriptor export with E06-independent minimal owner controls. Also own verification/E02/ and planning/progress/E02.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

Implement one Blockfrost-compatible read adapter with explicit Yaci and Preprod profiles. Decode target UTxO by marker and address, validate amount/confirmation against canonical tip. Select the external fee and collateral UTxOs explicitly; recompute output min ADA, fee, execution units, collateral return and network validity interval. Support discovery from descriptor in a fresh local process. When owner wallet refuses or state changes, require a new preview. Use E04's scoped signer over a local socket in E02-P; its test use is restricted to authorized test accounts. E02-P publishes program and evidence only; each later host locally rebuilds and signs its own short-lived tx.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E02-T01 • Engine contract and codec|G0 F0|H5–H14|Decode typed fixture datum; sum integer values, verify exact marker and owner, render cost bounds and stale or expired previews. Inject provider and signer ports. Run `node --test verification/E02/E02-T01.test.mjs`.|engine V1 API and unit vectors → E02-T02|
|E02-T02 • Owner and delegate builders|E02-T01|H14–H24|Build create/fund/set/pay/revoke/withdraw/close, bound fees and collateral, witness assembly and body verification. Provide standalone loopback owner recovery and descriptor discovery against local fixtures. Run `node --test verification/E02/E02-T02.test.mjs`.|unsigned builder and owner service → E07-D, E02-P|
|E02-P • Real script payer seam|E02-T02 E07-D E04-T01|H26–H29|Build a restricted script-funded ADA purchase with explicit script witness and bounded fee/collateral for an approved merchant quote; retain original signed bytes privately and verify engine can supply them through signer port. Run `node --test verification/E02/E02-P.test.mjs`.|script payer smoke → E02-T03, E03-P|
|E02-T03 • Real engine and recovery|E02-P G1|H29–H36|Verify real owner/delegate operations and stale refusals against merged G1. Stop gateway, use local recovery, inspect confirmed full payout, cost and signer limits. Qualify isolated Preprod smoke. Run `node --test verification/E02/E02-T03.test.mjs`.|G2 / verified wallet engine → E03-T03, E04-T02, E06-T03|

For each row use PR- plus its task ID. Include relevant named cases account_lifecycle, real_operations, offline_gateway_recovery, cost_separation. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e02-wallet-engine` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E02-WALLET-ENGINE.md and its canonical links. Implement only E02 tasks on H1 in feat/e02-wallet-engine. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E02.md. Do not restart master planning.
