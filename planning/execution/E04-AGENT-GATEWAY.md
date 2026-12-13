# E04 • agent gateway

WP-PLAN-R2, H2, branch `feat/e04-agent-gateway`, worktree `$HOME/warppact-work/wt/E04`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-06 P0-10; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E04"
test "$(git branch --show-current)" = 'feat/e04-agent-gateway'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create off-chain/gateway/src/{server,auth,signer-ipc,signer-worker,store,reconcile,owner-activity}.ts and off-chain/gateway/migrations/001-initial.sql. Keep migrations append-only and execute transactional schema-version checks on startup. Signer process uses E02 body verification. Also own verification/E04/ and planning/progress/E04.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

Use a single SQLite writer per instance, BEGIN IMMEDIATE for reservation, unique(account,principal,intentKey), unique(txId) and a partial unique index for open account attempts. Commit normalized request, signed hash and private bytes before handing them over. At crash boundaries before/after sign or merchant send, a persisted attempt resumes with the same bytes. Include a signer-side account lock and body recomputation; use the process credentials defined in 06. Scope all status and receipt lookups. Maintain rollback-aware chain checkpoint and release reservations only after conclusive evidence. Merchant dispute never rewrites delivery history.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E04-T01 • Gateway and reconciliation fixture|G0 F0|H5–H24|Create SQLite migrations, scoped auth, per-account lock, unique intent and transaction identities, durable operation machine, signer OS isolation and bounded IPC. Test duplicate, restart, conflicting intent, lag and rollback with injected ports. Run `node --test verification/E04/E04-T01.test.mjs`.|G3 / verified gateway boundary and durable store → E04-T02, E02-P|
|E04-T02 • Real wallet boundary|G3 G2|H36–H40|Integrate G2 in gateway, use fixture merchant only in tests. Verify direct confirmed payment, out-of-policy refusal and durable ambiguous submission; exercise scoped routes. Run `node --test verification/E04/E04-T02.test.mjs`.|real wallet with fixture commerce boundary → E04-T03|
|E04-T03 • Real commerce reconciliation|E04-T02 G4|H42–H47|Inject merged G4 adapter, exercise lost response/status query and genuine receipt through gateway, verify distinct delivery/payment and reservation recovery. Run `node --test verification/E04/E04-T03.test.mjs`.|G5 / real gateway purchase route → E05-T03, E06-T03|

For each row use PR- plus its task ID. Include relevant named cases gateway_restart, reconciled_receipt, ambiguous_restart, concurrent_limit, rollback_receipt. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e04-agent-gateway` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E04-AGENT-GATEWAY.md and its canonical links. Implement only E04 tasks on H2 in feat/e04-agent-gateway. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E04.md. Do not restart master planning.
