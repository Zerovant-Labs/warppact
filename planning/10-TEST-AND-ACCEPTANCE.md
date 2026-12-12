# Acceptance and evidence

Every case below is a planned test. For task X owned by E## the named case lives in `verification/E##/X.test.mjs` and runs with `node --test verification/E##/X.test.mjs`. A wrapper around Aiken, browser or devnet must execute the listed actual case and assert its result; print the command, exercised environment, number of cases, exit code and actual IDs. Never count a mock as public settlement. Each owner records its output, stderr and status in its own progress and references immutable CI run artifacts. E07 archives sanitized release evidence under `release/evidence/<gate>/<case>.md`. Trigger each case on changes to its owner, schema or upstream artifact, at the listed handoff, and again in E07's integrated candidate checks.

|Requirement|Accountable task|Named test|Environment|Pass condition|Gate|
|---|---|---|---|---|---|
|P0-01|E01-T01|library_origin|local + Aiken|verify event root, actual mint/burn composition and separate team tests|G1|
|P0-02|E02-T03|account_lifecycle|devnet|two identities, fund, inspect, withdraw, close and verify exact owner payouts|G2|
|P0-03|E01-T02|restricted_delegate|Aiken|fixed budget, cap, merchant, ADA and expiry enforced|G1|
|P0-04|E01-T02|mandate_lifecycle|Aiken|update, top-up and regrant keep spent; revoke and expiry disable Pay|G1|
|P0-05|E02-T03|real_operations|devnet + Preprod|preview equals signed body and actual outputs; catch stale ref and cost failure|G2|
|P0-06|E04-T02|gateway_restart|gateway + devnet|scope checks, private signer and one durable attempt across retries|G5|
|P0-07|E03-T03|script_x402|Preprod|same signed script spend, settled merchant output, verified delivered bytes|G4|
|P0-08|E05-T03|mcp_purchase|MCP + Preprod|external client calls tools, receives allowed resource and denied intent|G6|
|P0-09|E06-T03|live_owner_journey|browser + Preprod|connect, create, grant, query receipt, confirm revoke and recover|G7|
|P0-10|E04-T03|reconciled_receipt|integration + Preprod|canonical ref/delta, separate delivery; roll back synthetic observation then reconcile|G5|
|P0-11|E07-T03|system_acceptance|clean devnet + Preprod|mandatory strict runner and independent acceptance cases reproduce|G8|
|P0-12|E07-R|release_replay|fresh clone + human|manifest, checks, accessible public repo, verified final public SHA and form materials ready|G9|

|Invariant|Task|Named test|Environment|Expected result|Gate|
|---|---|---|---|---|---|
|WP-01|E01-T02|owner_only|unit|reject other signer at Set, Fund, Revoke, Withdraw and Close|G1|
|WP-02|E01-T02|delegate_only|unit|grant permits Pay only, all other actions refuse delegate|G1|
|WP-03|E01-T02|lifetime_limit|property|all valid Pay sequences and top-ups preserve inequality|G1|
|WP-04|E01-T02|cap_bounds|unit|cap accepted, zero and cap+1 rejected|G1|
|WP-05|E01-T02|fixed_output|unit|wrong address, alternate quantity or asset rejected|G1|
|WP-06|E01-T02|no_self_grant|unit|delegate cannot rewrite successor or replace ceiling|G1|
|WP-07|E01-T02|revoked_expired|unit|boundary/open-ended interval and post-revocation spend refuse|G1|
|WP-08|E02-T03|offline_gateway_recovery|devnet|stop gateway, recover full V with owner and external fee input|G2|
|WP-09|E01-T01|distinct_instances|unit|two accounts have distinct identities; mixed input/marker fails|G1|
|WP-10|E01-T02|value_conservation|property|ledger and output equations hold across all lifecycle actions|G1|
|WP-11|E02-T03|cost_separation|devnet|oversize fee/collateral refused, principal equals price delta|G2|
|WP-12|E04-T02|ambiguous_restart|devnet|lost ACK + restart returns same tx/operation, one merchant payment|G5|
|WP-13|E04-T02|concurrent_limit|devnet|simultaneous intents yield at most one canonical spend from ref|G5|
|WP-14|E01-T03|ledger_policy|unit|validator rejects forbidden purchase independently of client|G1|
|WP-15|E05-T03|redacted_mcp|integration|mock sensitive sentinel absent from MCP results/logs and unauthorized tool denied|G6|
|WP-16|E04-T03|rollback_receipt|integration|lost response and reorg preserve delivery history and reconcile tx|G5|

**Location correction (lead, 2026-12-12, from the E07-Q increment 1 finding).** Six named cases already exist, as earlier contract-level coverage, in a different task file than the accountable task above:

|Requirement|Accountable task (unchanged)|Named case currently in|
|---|---|---|
|WP-08|E02-T03|`verification/E02/E02-T02.test.mjs` (`offline_gateway_recovery`)|
|WP-11|E02-T03|`verification/E02/E02-T02.test.mjs` (`cost_separation`)|
|WP-12|E04-T02|`verification/E04/E04-T01.test.mjs` (`ambiguous_restart`)|
|WP-13|E04-T02|`verification/E04/E04-T01.test.mjs` (`concurrent_limit`)|
|WP-15|E05-T03|`verification/E05/E05-T02.test.mjs` (`redacted_mcp`)|
|WP-16|E04-T03|`verification/E04/E04-T01.test.mjs` (`rollback_receipt`)|

These earlier cases count as precursor evidence only. The accountable task, environment, pass condition and gate in the table above are unchanged. Each requirement still passes only when the case runs in the stated environment (devnet or integration) in the accountable task's file. Verifiers must search both locations when checking that a case exists, and must not treat the earlier fixture-level run as the gate verdict.

## Baseline and integrated checks

Execute from repo root with pinned toolchain, isolated services and installed lockfile. F0 implements the shared contract test; task files are delivered incrementally with their implementations. CI must reject missing required cases, no-op runners and any case skipped for a gate it is meant to pass.

```sh
set -eu
npm ci
node --test shared/v1/tests/contract.test.mjs
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

Run these at the frequency set in [Test tiers and evidence reuse](#test-tiers-and-evidence-reuse-d11).

All default task wrappers, pre-commit commands, CI and strict just test are deterministic/local and never start a public payment. The Preprod portion of a gate is a distinct operator invocation: set WP_NETWORK=preprod and WP_SMOKE_MODE=authorized in a private operator shell, then invoke the relevant task wrapper with explicit human approval, account and fresh intent. Default wrappers can verify sanitized saved public evidence and must distinguish that from a newly run public smoke. A release with no actual matching Preprod evidence stays blocked. No replay of financial side effects on clone, rebuild, PR update or routine test.

At G1 also run `just build-on-chain` and `just test-on-chain` including team-authored Aiken valid/rejected traces. CI0 wires generated root recipes to execute merged team tests without deleting scaffold checks. At E07-T03 and G8 require the complete test inventory, not whatever tests happen to exist. Real E2E exercises account creation, grant, Pay, stale duplicate, revoke, owner withdrawal/close and asset/cost reconciliation against a running devnet; evidence includes advancing local tip and actual transaction/ref IDs. Separate devnet rejection cases from P0-07 public commerce. At G4/G5/G6/G7 run corresponding task wrappers on explicitly authorized network with isolated accounts, allow interactive CIP-30 approval for owner portions; record whether manual or automated. E07 runs the E07-T03 system suite and E07-R fresh-checkout replay. Preserve public smoke evidence through the final SHA without re-paying an existing purchase.

Independent cases also cover fake/unmarked outputs, duplicate marker or continuation, invalid mint/burn, account mixing, large integer boundaries, min-output changes, empty or unbounded validity intervals, collateral return, replacement mandates, signer/body mismatch, timeout before and after broadcast, concurrent duplicate, delayed indexing, conflicting inputs, DB restart, delivered-then-reorg and eventual resolution. Use an isolated forkable fixture provider for deterministic rollback; record its environment alongside actual ledger confirmations. E07 compares claimed settlement to canonical valid transaction and resource body.

## Test tiers and evidence reuse (D11)

Lead decision D11 sets how often each check runs. It removes repeated strict devnet runs where nothing they exercise has changed. It does not remove any named case above, any P0 requirement or invariant, any real-transaction case or any Preprod evidence requirement.

|Tier|When|Required checks|
|---|---|---|
|Docs|Every changed path is under `planning/` or ends in `.md`|Scoped diff review, `git diff --cached --check`, staged gitleaks scan and ownership check. Record "docs-only: no build or tests run".|
|Commit|Any other meaningful commit|The Docs checks, plus V1 conformance, the task's own `verification/E##/<task>.test.mjs` and the tests of each package the commit changes.|
|Sync|After merging `origin/develop` into a feature branch|Ownership base/head check, task test and `just build`. Re-run the tests of anything the incoming changes affect: implementation the task uses, `shared/v1/`, dependency manifests or locks, blueprint or deployment artifacts. Run strict devnet only if the incoming changes touch a strict trigger path.|
|Strict|Listed below|`just build`, then `CARDANO_INIT_REQUIRE_DEVNET=1 just test`, consecutively and stopping on failure, on the latest integration base.|

Strict devnet is mandatory for:

- the PR of every gate-producing task in [07](07-DEPENDENCIES-AND-OWNERSHIP.md) (CI0 and G1–G8), and the G9 fresh-clone replay;
- any PR whose diff against the latest `develop` touches a strict trigger path, before it merges;
- the financial and on-chain acceptance checkpoints E01-T02, E01-T03, E02-T02, E02-P, E02-T03, E03-P, E03-T03, E04-T02 and E04-T03;
- CI0's required validation, configured as below;
- E07-T03, E07-R and the release acceptance in [SETUP §5](../SETUP.md#5-release-from-the-verified-sha).

Strict trigger paths are defined once, here. A non-empty result from the check means strict is required:

```sh
WP_STRICT_PATHS=(on-chain blueprint devnet shared/v1 off-chain/src off-chain/scripts off-chain/engine off-chain/commerce off-chain/gateway verification/system .github package-lock.json .nvmrc .npmrc ':(glob)**/Justfile' ':(glob)**/package.json')
git diff --name-only "$BASE" "$HEAD" -- "${WP_STRICT_PATHS[@]}"
```

Changes to `off-chain/sdk/` or `off-chain/web/` stay at the Commit and Sync tiers until their gate (G6, G7), unless they also touch a trigger path.

**Evidence reuse.** The lead may reuse a passing Sync or Strict run for a different commit, instead of repeating it only because the SHA changed, when all of these hold:

- the two commits have identical trees (`git rev-parse A^{tree}` equals `git rev-parse B^{tree}`);
- the run used the same pinned Node, npm, Aiken, just and Yaci versions on a supported isolated host;
- nothing outside the tree that the run depends on has changed, such as the toolchain, a deployment manifest or a provider profile.

The usual case is a merge commit whose tree equals its tested PR head. Record both SHAs, both trees, the toolchain versions and the log hash or CI run in the ledger. Do not reuse evidence once any prerequisite has changed. Reuse never replaces the SETUP §5 fresh clone of the final main SHA, and saved Preprod evidence keeps the rules above.

**Reporting.** Record each mandatory check as PASSED, FAILED or NOT_RUN with the reason. A check its tier did not require is NOT_RUN, never PASSED, and cannot satisfy a gate that requires it.

**CI0.** E07-T01 configures CI to match this section. Run the fast checks (`npm ci`, V1 conformance, ownership, import and artifact checks, `just build` and unit tests) on every PR to `develop`. Run the strict job whenever this section requires it. Configure required checks so a PR that needs strict cannot merge without a passing strict run, and a PR that does not need it is not blocked. A strict job that did not run reports why, and the ledger records it as NOT_RUN.

Browser acceptance: desktop and 375px phone width, keyboard-only focus/dialog return, labelled exact amounts, contrast and status announcements, reduced motion, loading/empty/disconnected/stale/error states, no horizontal clipping, clean console/network apart from expected deliberate failures. Test wrong network, wallet refusal, stale preview and cancellation, pending revoke, actual confirmed state and recovery with gateway stopped. Use provider-blocked tests to confirm live mode fails closed. Document real wallet/version/network used. No live key automation in browser screenshots.
