# E01 • smart accounts

WP-PLAN-R2, H1, branch `feat/e01-smart-accounts`, worktree `$HOME/warppact-work/wt/E01`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-01 P0-03 P0-04; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E01"
test "$(git branch --show-current)" = 'feat/e01-smart-accounts'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create on-chain/validators/account.ak, on-chain/lib/warppact/{state,identity,transition}.ak and team Aiken tests under on-chain/lib/warppact/. Publish blueprint/warppact-v1.json, blueprint/warppact-v1.sha256 and blueprint/vectors-v1.json. Preserve the generated example blueprint/recipe and its independent tests. Also own verification/E01/ and planning/progress/E01.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

Use V3 mint/spend handlers parameterized in exactly the order in 04. Derive payment credential from own input on Spend; match own_policy on Mint. Inline datum mandatory. Test direct calls to the team validator for all action constructors and reject other purposes. Publish canonical parameter application/golden CBOR including integer and optional fields and record actual serialization/hash algorithms. Compare deployed instance byte hash separately from file digest.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E01-T01 • Mint and burn composition|G0 F0|H5–H8|Compile the actual vault_nft mint predicate with owner and seed, exact singleton, output identity and matching burn; retain upstream notices and execute upstream plus team identity cases. Run `node --test verification/E01/E01-T01.test.mjs`.|Aiken package and library probe → E01-T02|
|E01-T02 • Account transitions|E01-T01|H8–H20|Encode V1 inline state/actions; enforce all Pay equations and shape restrictions, owner actions and interval bounds. Add direct validator unit/property cases with two instances. Run `node --test verification/E01/E01-T02.test.mjs`.|validator source, lifecycle cases → E01-T03|
|E01-T03 • Publish validator artifact|E01-T02 CI0|H20–H24|Build twice and compare blueprint/script hashes and golden datum/redeemers. Run Aiken lifecycle and refusal tests independently of the engine; E07 runs strict integrated devnet lifecycle at the H60 pre-RC check and G8. Run `node --test verification/E01/E01-T03.test.mjs`.|G1 / versioned CIP-57 and codec vectors → E02-T03, E07-D|

For each row use PR- plus its task ID. Include relevant named cases library_origin, restricted_delegate, mandate_lifecycle, owner_only, delegate_only, lifetime_limit, cap_bounds, fixed_output, no_self_grant, revoked_expired, distinct_instances, value_conservation, ledger_policy. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e01-smart-accounts` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E01-SMART-ACCOUNTS.md and its canonical links. Implement only E01 tasks on H1 in feat/e01-smart-accounts. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E01.md. Do not restart master planning.
