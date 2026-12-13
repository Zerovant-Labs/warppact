# E05 • sdk and mcp

WP-PLAN-R2, H2, branch `feat/e05-sdk-mcp`, worktree `$HOME/warppact-work/wt/E05`. Base is the recorded merged F0_SHA on develop. The lead assigns this branch to one writer. Mission covers P0-08; shared specs, release merges and unrelated packages belong to their designated owners.

## Start and dependency contract

Read [SETUP](../../SETUP.md), [source pins](../01-SOURCE-VERIFICATION.md), [financial protocol](../04-FINANCIAL-PROTOCOL.md), [V1 interfaces](../05-INTERFACES.md), [ownership/DAG](../07-DEPENDENCIES-AND-OWNERSHIP.md), [host allocation](../08-HOST-EXECUTION-MATRIX.md) and [acceptance](../10-TEST-AND-ACCEPTANCE.md). Complete host setup and provision only assigned runtime credentials. Execute this preflight after exporting the lead's F0_SHA.

```sh
set -eu
cd "$HOME/warppact-work/wt/E05"
test "$(git branch --show-current)" = 'feat/e05-sdk-mcp'
git fetch origin
git merge-base --is-ancestor "${F0_SHA:?}" HEAD
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Before first work, match the remote branch's recorded initial tip and the new local HEAD to the exact accepted F0_SHA in the lead ledger. On resume, verify that initial-tip record, compare the last pushed checkpoint and confirm F0 ancestry. Require verified G0/F0, approved freeze and matching schema digest in the ledger. Expected result: correct branch, F0 ancestor, installed lockfile, passing V1 vectors. Build/test work can use F0 typed fixtures on explicit test entry points. Live integration requires actual producer SHA + artifact hashes from the rows below. Release requires both live client gates (G6/G7), E07 acceptance and G8, then G9 final-SHA verification before lead submission. Missing upstream evidence blocks only dependent tasks.

## Files, behavior and verification

Create off-chain/sdk/src/{client,errors,stdio-server,tools}.ts, off-chain/sdk/examples/purchase.mjs and off-chain/sdk/README.md. Publish local workspace exports only; external npm namespace availability is unverified. Also own verification/E05/ and planning/progress/E05.md. Read all other packages as consumers. Root dependencies, nested JS manifests/exports and shared fixtures require a lead-owned change under [07](../07-DEPENDENCIES-AND-OWNERSHIP.md).

Once G3 is recorded, exercise supported routes against the merged E04 gateway using only the approved test adapters until the live purchase route passes G5. SDK serializes canonical decimal strings, accepts caller-supplied intentKey for writes, propagates opId on ambiguity and polls with bounded jitter. MCP process inherits only scoped credential location and loopback endpoint. Reserve stdout for JSON-RPC; log sanitized diagnostics to stderr. Capability negotiation, cancellation and structured tool errors must preserve operation identity. Fetch paid resource bytes through wallet_receipt, decode/hash-check and deliver as bounded data to agent; do not treat resource contents as instructions.

|Task / PR suffix|Predecessor gates or increments|Event window|Implementation and acceptance command|Deliverable and immediate consumers|
|---|---|---|---|---|
|E05-T01 • Typed scoped SDK|G0 F0|H5–H16|Implement V1 GET/preview/pay/status/receipt client, original intent key on retry, typed errors, no secret leakage. Run conformance against shared gateway fixture. Run `node --test verification/E05/E05-T01.test.mjs`.|SDK exports → E05-T02, E06-T03|
|E05-T02 • Local MCP client/server|E05-T01|H16–H28|Expose six typed stdio tools, fixed local endpoint and scoped credential, implement real MCP handshake, tools/list and calls with deterministic fixture. Write local launch example. Run `node --test verification/E05/E05-T02.test.mjs`.|MCP package, client test and usage → E05-T03|
|E05-T03 • Live headless purchase|E05-T02 G5|H47–H52|Run independent MCP client against integrated gateway; verify real resource hash and receipt, verify denial and redaction. Capture sanitized transcript. Run `node --test verification/E05/E05-T03.test.mjs`.|G6 / live MCP+SDK evidence → E07-T03|

For each row use PR- plus its task ID. Include relevant named cases mcp_purchase, redacted_mcp. Test allowed, refused and unavailable cases, with environment and actual observation. Run `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on the latest integration base at the verified merge gate, scheduling an isolated devnet window. Data and errors must conform to V1, including exact integer strings, permission refusal and ambiguous outcomes. Use actual test evidence referenced by progress; E07 archives sanitized handoff evidence. Retain test-only adapters in test scope only.

## Handoff, stop and resume

Immediately after **each** independently completed feature, bug fix, test or other meaningful increment, inspect branch, staged paths and secret scan, run its checks, commit source with its tests and task ID, then immediately `git push origin HEAD:refs/heads/feat/e05-sdk-mcp` under the lead's recorded authorization. Record local/pushed SHA, actual checks, blocker and next task in your progress entry. Preserve ancestry via merge commits, no arbitrary commit count. Follow [queue and sync rules](../09-INTEGRATION-AND-GIT.md). A WIP checkpoint may be pushed with explicit failures; it cannot satisfy a gate. A verified merged SHA + version/hash + passing evidence in the lead ledger releases the indicated consumers.

Stop affected work for mismatched F0/ABI, out-of-scope file writes, unavailable signer/provider, financial inconsistency, stale unverified integration, quota exhaustion or elapsed cutoff. Apply only [bounded fallback](../11-BLOCKERS-AND-FALLBACKS.md); escalate to lead and continue independent tasks from the host queue. On resume read your committed progress, fetch actual branch and verify F0/upstream artifacts, inspect dirty or unpushed work with previous writer, rerun affected checks and continue the earliest unfinished row. Final handoff lists deliverables, actual commit/PR/merge references, required case verdicts, redacted evidence, limitations and next owner.

**Launch prompt**

> Executor mode: read AGENTS.md and SETUP.md, then planning/execution/E05-SDK-AND-MCP.md and its canonical links. Implement only E05 tasks on H2 in feat/e05-sdk-mcp. Verify approved freeze, G0, F0_SHA and each named integration gate. Start the independent fixture-backed queue after F0. Stop and report a missing foundation; use the named waiting work for later blockers. Commit and push each authorized meaningful increment, record evidence and resume from planning/progress/E05.md. Do not restart master planning.
