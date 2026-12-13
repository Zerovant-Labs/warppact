# E03 • x402 commerce

WP-PLAN-R2, H2, branch `feat/e03-x402-commerce`, worktree `$HOME/warppact-work/wt/E03`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-07; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E03"
test "$(git branch --show-current)" = 'feat/e03-x402-commerce'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create off-chain/commerce/src/{profile,quote,client,merchant,delivery,probe}.ts plus local merchant persistence, tests and profile documentation in off-chain/commerce/. Declare npm dependencies via lead. See the [merchant child assignment](E03/REFERENCE-MERCHANT.md). Also own verification/E03/ and planning/progress/E03.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

Treat the supported profile, merchant wallet address and price as immutable quote terms. Start E03-T01 with a read-only support check; do not infer full script funding from an advertised network. The real E03-P utility uses merged E02/E04 components locally and a fresh short-lived signed attempt with an inline script witness; /verify never broadcasts. Log semantic rejection or success with redacted evidence. E03-T03 uses a new purchase intent after conclusively retiring any prior verify-only attempt. No transmission of signable payloads through Git. Map provider/merchant timeout to unknown and reconcile by original hash.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E03-T01 • Compatibility and merchant quote|G0 F0|H5–H8|Read supported profile; test SDK build/sign adapter and local merchant immutable quote binding, TTL, exact asset and refusal; record hosted validation hook availability or unknown. Run `node --test verification/E03/E03-T01.test.mjs`.|x402 profile and probe disposition → E03-P|
|E03-T02 • Merchant verification and delivery|F0|H8–H22|Implement durable reference merchant with immutable quote, unique proof/tx binding, confirmation and replay of paid resource bytes. Exercise actual x402 adaptation against the wallet port fixture. Run `node --test verification/E03/E03-T02.test.mjs`.|commerce adapter and merchant service → E03-T03, E03-P|
|E03-P • Earliest Preprod script verification|E03-T01 E03-T02 E02-P|H29–H32|Invoke pinned hosted /verify with the registered quote and real signed attempt. Log success or rejection and capability evidence. A recorded no-go legitimately completes investigation only; use allowed fallback before G4. Run `node --test verification/E03/E03-P.test.mjs`.|probe disposition → E03-T03|
|E03-T03 • Preprod script-funded purchase|E03-T02 E03-P G2|H36–H42|Run restricted purchase through merchant and facilitator, compare tx and output with resource receipt; try only bounded complete-validation fallback before H42. Run `node --test verification/E03/E03-T03.test.mjs`.|G4 / payment and resource evidence → E04-T03|

For each row use PR- plus its task ID. Include relevant named cases script_x402. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e03-x402-commerce` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E03-X402-COMMERCE.md and its canonical links. Implement only E03 tasks on H2 in feat/e03-x402-commerce. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E03.md. Do not restart master planning.
