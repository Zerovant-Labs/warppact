# WarpPact — SETUP.md

**Operator runbook and integration contract | Baseline revision WP-PLAN-R2 | V0.1 | Zerovant Labs**

This runbook accompanies the updated master `AGENTS.md`. It defines the required distributed-development procedure, not an assertion that the repository, dependencies, deployment or tests already exist. The principal planner must finalize this file in the same planning engagement, replacing scaffold-dependent assumptions with inspected paths, pinned versions, exact commands, actual gate deadlines and named owners. The lead must approve the finalized plan before implementation starts. Keep this document and the master directive outside the competition repository until the permitted scaffold-first commit exists. Do not create, push or deploy anything merely because this runbook contains commands.

## 1. Decision authority and immutable constraints

- One public GitHub monorepo, intended URL `https://github.com/Zerovant-Labs/warppact.git` (verify existence and access). Three hosts, seven execution agents, one master planning session, one human integration authority.
- P0 scope remains as defined in `AGENTS.md`: own Cardano script-controlled agent smart accounts, fixed lifetime spending policies, owner-controlled recovery, wallet engine, gateway, x402 purchase goal, SDK/MCP, web wallet and evidence-backed release. No browser extension, mainnet deployment or optional commercial features on the critical path.
- The human lead is the sole merge/release authority unless explicitly delegating that responsibility to a named human integrator. E07 operates CI and independent verification; it recommends merges, not automatically approves its own changes. Agents push only their assigned branches. No concurrent integrators.
- The original scaffold remains the first commit. Verify current competition rules, kickoff and submission before acting. The original 78-hour schedule is anchored at 10 Dec 2026 12:00 UTC / 17:30 IST; the stated code deadline is 13 Dec 18:00 UTC / 23:30 IST. Recheck these dates, AI-assisted development rules and remaining time. Do not assume a new 78-hour window from the moment of setup.
- Do not overwrite plans or shared interfaces locally and treat them as canonical. Canonical state is the approved, merged `develop` revision plus recorded decisions. `main` is the validated release branch, not the development scratchpad.
- A passed gate requires evidence, not a verbal claim. A pushed commit is not a merged integration. A fixture is not a real payment. A planned time is not a guarantee.

## 2. Before any executor starts: G0 and F0

### G0 — Event and repository origin (lead only)

1. Confirm eligibility, current event clock, human registrations and kickoff form requirements. Confirm AI coding tool use if organizer rules are unclear.
2. Confirm the new public repository and initial commit procedure. Generate the official cardano-init scaffold during the permitted window following its verified instructions. Do not auto-initialize an unrelated README, license or planning document first. If the scaffold already exists, inspect it; do not regenerate or rewrite it.
3. Inspect actual first commit, remote, branch and clean status; record the scaffold SHA and official source/version. Run the scaffold baseline checks and retain the real outputs, including failures. Submit the kickoff form at its required time; do not wait for all planning to finish if the form is due sooner.
4. Approve the initial setup and decide whether a fresh repository or an existing valid competition scaffold is being used. If origin is noncompliant, escalate; do not fabricate or rewrite history to conceal it.

Useful inspection commands (run inside the intended repository):

```bash
git remote -v
git status --short --branch
git rev-list --max-parents=0 HEAD
git log -1 --format='%H %s'
git branch -a
```

### F0 — Approved shared foundation (lead or named foundation executor)

The principal planner writes the complete planning bundle, including the finalized root `SETUP.md`, without implementing production code. After lead approval, the named foundation executor builds the small actual shared baseline. This is one serialized step, not an eighth continuously running engineering agent. Do not distribute seven implementation prompts until F0 passes.

F0 must include: approved `planning/` documents and plan revision; canonical financial schemas and interface declarations; package boundaries and exports; typed deterministic fixtures and consumer contract tests; workspace/package skeletons with a single verified package manager; root build/test commands, dependency pins and lockfile; `.gitignore` and sanitized `.env.example`; explicit ownership registry, branch names, gate records and CI foundation or a runnable local baseline gate until CI is merged. E06 must be able to compile/render fixture-backed UI without E01–E05 production implementations. E03/E04 must be able to compile against injected interfaces without circular package imports. E07 must be able to run baseline checks independently. No production success simulation is allowed.

The planner must name actual files, generation commands and foundation owner in `planning/07-DEPENDENCIES-AND-OWNERSHIP.md`. The foundation owner—not each executor—writes root workspace configuration and initial shared definitions. If a scaffold-specific choice remains conditional, supply a narrow typed boundary that does not imply empirical compatibility, and a time-boxed validation gate. Record a root commit containing the foundation; all feature branches must originate from this same merged commit, called `F0_SHA`. Do not guess its value before it exists.

### Initialize integration and foundation branches

These commands assume an existing valid scaffold on `origin/main`, Git authentication and no existing `develop` or foundation branch. If branches exist, fetch and inspect rather than rerunning create commands. The human lead executes this only after G0 and the relevant authorization. Protect integration branches after initial creation and enable tested checks once the checks actually exist.

```bash
git fetch origin --prune
git switch main
git pull --ff-only origin main
git status --short --branch
git switch -c develop
git push -u origin develop
git switch -c foundation/f0 develop
```

Place the approved documents and foundation artifacts at the exact planner-designated paths. Review the entire staged diff and secret scan before committing; stage only intended files. Open `foundation/f0` → `develop` PR. The lead validates the full baseline and merges the foundation PR, then records the merged `develop` SHA. The foundation executor must not merge its own PR without authorization. If F0 needs multiple incremental PRs, merge them serially and record the final common base only after all mandatory baseline checks pass.

## 3. Create the seven branches from the same F0 commit

Default assignments (planner may change only by issuing one consistent revised matrix):

| Host | Executor | Branch | Execution Markdown |
|---|---|---|---|
| H1 | E01 | `feat/e01-smart-accounts` | `planning/execution/E01-SMART-ACCOUNTS.md` |
| H1 | E02 | `feat/e02-wallet-engine` | `planning/execution/E02-WALLET-ENGINE.md` |
| H2 | E03 | `feat/e03-x402-commerce` | `planning/execution/E03-X402-COMMERCE.md` |
| H2 | E04 | `feat/e04-agent-gateway` | `planning/execution/E04-AGENT-GATEWAY.md` |
| H2 | E05 | `feat/e05-sdk-mcp` | `planning/execution/E05-SDK-AND-MCP.md` |
| H3 | E06 | `feat/e06-web-wallet` | `planning/execution/E06-WEB-WALLET.md` |
| H3 | E07 | `feat/e07-verification-release` | `planning/execution/E07-VERIFICATION-AND-RELEASE.md` |

Lead runs once, after verifying the F0 gate and that no listed feature branch already exists. Record `F0_SHA` in the integration ledger. Never rerun branch-creation commands against existing work; verify their ancestry and ownership instead.

```bash
set -e
git fetch origin --prune
git switch develop
git pull --ff-only origin develop
F0_SHA=$(git rev-parse HEAD)
printf 'F0_SHA=%s\n' "$F0_SHA"
for branch in e01-smart-accounts e02-wallet-engine e03-x402-commerce e04-agent-gateway e05-sdk-mcp e06-web-wallet e07-verification-release
do
  git branch "feat/$branch" "$F0_SHA"
  git push origin "refs/heads/feat/$branch:refs/heads/feat/$branch"
done
```

If setup stops partway through, inspect every local and remote branch, keep existing branches with correct ownership and base, and create only missing branches. Do not delete or recreate a populated branch. Do not automatically launch agents on failed setup.

## 4. Per-host clone and isolated worktrees

Use Bash-compatible shells; the planner must provide platform-specific equivalents where required. All commands in this section assume clean, first-time setup in an available directory and the remote branches already created. Set the actual `REPO_URL` if different. Do not paste personal access tokens or seeds into the URL or agent prompt. Each host uses approved local Git credentials. On repeated setup, use `git worktree list` and `git branch -vv` to resume existing worktrees instead of creating duplicates.

### Host 01 — E01 + E02

```bash
set -e
REPO_URL=https://github.com/Zerovant-Labs/warppact.git
git clone --branch develop "$REPO_URL" warppact
cd warppact
git fetch origin --prune
git worktree add --track -b feat/e01-smart-accounts ../wp-e01 origin/feat/e01-smart-accounts
git worktree add --track -b feat/e02-wallet-engine ../wp-e02 origin/feat/e02-wallet-engine
git worktree list
```

Run E01 from `wp-e01` and E02 from `wp-e02`. Keep `warppact` for human integration or read-only inspection. E01 publishes contract artifacts and tests; E02 consumes the approved handoff. Never have E02 modify E01's files to unblock itself.

### Host 02 — E03 + E04 + E05

```bash
set -e
REPO_URL=https://github.com/Zerovant-Labs/warppact.git
git clone --branch develop "$REPO_URL" warppact
cd warppact
git fetch origin --prune
git worktree add --track -b feat/e03-x402-commerce ../wp-e03 origin/feat/e03-x402-commerce
git worktree add --track -b feat/e04-agent-gateway ../wp-e04 origin/feat/e04-agent-gateway
git worktree add --track -b feat/e05-sdk-mcp ../wp-e05 origin/feat/e05-sdk-mcp
git worktree list
```

E03 and E04 start against shared wallet/commerce contracts; E05 starts against the gateway fixture. No cross-branch imports or local unpublished API assumptions. If machine capacity is limited, stagger noncritical E05 work rather than block the core payment path; reassignment requires a recorded updated matrix.

### Host 03 — E06 + E07

```bash
set -e
REPO_URL=https://github.com/Zerovant-Labs/warppact.git
git clone --branch develop "$REPO_URL" warppact
cd warppact
git fetch origin --prune
git worktree add --track -b feat/e06-web-wallet ../wp-e06 origin/feat/e06-web-wallet
git worktree add --track -b feat/e07-verification-release ../wp-e07 origin/feat/e07-verification-release
git worktree list
```

E06 runs the web wallet fixture mode from F0 and integrates live paths progressively. E07 runs independent test/devnet work and verifies merged changes from an isolated workspace. A separate clean clone at the release SHA is required for final reproducibility.

### Environment isolation checklist

The final planner-generated setup must enumerate exact install commands, working directories, versions, environment variable names, service startup and shutdown commands, health checks, per-executor ports, database/container names, cache locations, devnet topology and test funding allocation. No fabricated port requirements: reserve a distinct port range per concurrent worktree and verify it is unused; assign host-specific endpoints where real integration needs them. Do not share mutable build outputs or database files across worktrees. Isolate secrets and signing material; public `.env.example` contains placeholders only. Use separate test accounts/UTxOs and test collateral, with a single authorized Preprod deployment owner. Never default to mainnet. If providers share quotas, limit concurrent requests. Do not expose services publicly merely to communicate between hosts; prefer merged code/local runtime or an explicitly secured integration environment.

## 5. Parallel start vs real integration dependencies

After F0, all seven executors can start their **independent tasks**, not every task in their document. Each work package is divided into build-alone and live-integration tasks, with objective prerequisites. Use canonical fixture adapters, not improvised mock schemas. E01 may not claim library integration until verified; E03 begins compatibility research and authorized baseline probe immediately. E07 begins tests and CI early. The following table is a baseline for the planner to convert into exact task/PR IDs, artifacts and gate records.

| Executor | Starts after F0 | Must wait for | While waiting | Handoff produced |
|---|---|---|---|---|
| E01 | Validator/core account design implementation, library build, tests | Verified library/compatibility constraints for relevant operations | Other independent validator/unit tasks | G1: versioned contract artifacts, schema mapping, passing tests |
| E02 | Provider, codecs, builders against F0 fixtures | G1 for real contract-dependent operations | Pure serialization, chain queries, unit tests | G2: real account/transaction/recovery path and typed API |
| E03 | Scheme inspection, merchant, isolated reference payment/fixtures | G1/G2 for script-funded payments; compatible G3 gateway boundary for full flow | Merchant verification, response parsing, independent integration tests | G4: real supported payment evidence or explicit blocker |
| E04 | Gateway, scoped identity, operation store, reconciliation against fixtures | G2 for actual wallet; G4 for actual commerce adapter | Auth, persistence, idempotency, typed routes | G3: tested gateway boundary; G5: integrated payment operations |
| E05 | SDK and MCP schemas, client fixture tests | G3 for real gateway calls; G5 for real payment flow | SDK docs/examples, tests against exact fixture | G6: SDK/MCP live evidence |
| E06 | Landing, layout, wallet views and policy forms against F0 | G2 for real owner operations; G3 for reads; G6/G5 for actual agent commerce as selected | Accessibility, state handling, form checks, component tests | G7: web owner/agent live paths |
| E07 | CI, acceptance tests, local devnet setup, independently testable properties | Each corresponding provider gate for integrated tests; all mandatory gates for release | Baseline CI, harness, fixtures, defect triage | G8/G9: independently validated release evidence |

`START` edges block starting a task. `INTEGRATE` edges block enabling the real provider or declaring live completion. `RELEASE` edges block final success/release claims. A fixture-backed PR may merge early if it preserves build/test baseline, cannot be mistaken for live functionality and does not weaken financial restrictions. An implementation branch alone is not a usable handoff: consumers must wait for the approved merged SHA and actual gate record. Source changes must flow through Git, not through private ZIPs or copied patches between machines.

### Avoid circular integration between E03 and E04

F0 contains one canonical commerce interface and one operation/status contract. E03 provides the commerce adapter; E04 owns orchestration and reconciliation. E03 does not import E04 service implementation; E04 consumes the commerce boundary through the chosen dependency direction or injection. G3 gateway boundary can be verified with a deterministic commerce fixture before G4; G4 script-funded payment can be verified through E02 and the reference merchant without waiting for the whole gateway. G5 joins the real adapters. The planner must validate this order against actual APIs, record the package dependency DAG, and choose a different acyclic boundary if required. No separate wallet or policy enforcement in merchant, SDK or frontend.

## 6. Milestone and merge queue

Time estimates are **event hours**, not promises. Planner must convert every target to actual UTC/IST and mark elapsed targets. Targets below preserve the master schedule; earlier tested increments may merge if independent. Core gates can overlap; the merge authority serializes PR merges but coding continues. A gate is marked passed only with exact merged SHA, checks, artifacts and review. The final 12 event hours remain feature freeze. If time is short, remove optional work and presentation extras, not financial checks.

| Gate | Target | Merge / evidence required | Unblocks |
|---|---|---|---|
| G0 | H0 / event origin | Valid cardano-init first commit, rules, access | F0 |
| F0 | H5–H6 | `foundation/f0` merged; canonical schemas, skeletons, fixtures, baseline commands, ownership | All independent executor tasks |
| CI0 | H6–H12 | E07's early CI/test harness increment; require actual named checks after they exist | Automated gate checks; not a reason to delay independent development |
| G1 | H24 | E01 contract schema/artifacts, meaningful library usage, local tests; independent evidence | E02 real smart-account operations |
| G2 | H36 | E02 real wallet flow, owner recovery path, verified ledger serialization; contract/engine integration tests | E03 real script-funded probe, E04 actual wallet, E06 owner paths |
| G3 | H24–H36 | E04 gateway interface, persistence/auth tests, deterministic commerce fixture or tested actual adapter | E05 gateway integration; E06 supported read/operation paths |
| G4 | As early as possible, target H42 | E03 actual supported script-funded x402 purchase on Preprod; official scheme/compatibility evidence | E04 real commerce adapter; E05/E06 real commerce |
| G5 | H42–H48 | E04 integration with real wallet and commerce; reconciliation checks | Live SDK/MCP and commerce UI |
| G6 | H54 | E05 SDK and actual MCP client purchase evidence | Full developer experience / web consumer paths as planned |
| G7 | H60 | E06 real wallet workflows; no fixture fallback for live balances/payments | Feature completion, final E2E |
| G8 | H66 | E07 independent mandatory acceptance evidence, integration tests, `just build/test`, Preprod smoke, release manifest | Release candidate PR to `main` |
| G9 | H76 | Fresh clone verification of candidate final SHA, submission materials, no unresolved mandatory failure concealed | Lead submits exact SHA before H78 |

E03's early compatibility check is separate from the final G4 evidence. Do not postpone the first probe until H42. The planner must name the owner, actual probe time limit (target within the first execution window), evidence and fallback in `planning/11-BLOCKERS-AND-FALLBACKS.md`. If G4 fails, mark it `BLOCKED`; do not allow G5/G6 full-x402 acceptance to pass by substituting a direct payment. The approved reduced demonstration may continue with explicit incomplete P0-07 status and corresponding incomplete downstream acceptance. Preserve authorization, recovery and exact accounting. The lead decides honest submission viability under the rules.

### Merge-order example, not a serial development order

1. Foundation and E07 baseline checks.
2. Independent increments from any of E01–E07 that build/test against frozen contracts (UI fixture pages, SDK schema tests, gateway store, merchant, etc.).
3. E01 artifact producer handoff, then E02 real wallet handoff. E04 boundary can merge independently before G2; no need to wait for E03 completion.
4. E03 real payment adapter and E04 actual gateway binding in dependency order; integrate E05 live client and E06 live paths progressively.
5. E07 full acceptance and release candidate. Merge `develop` to `main` only on lead approval.

There is no requirement to merge all E01 commits before any E06 commit. The required order is between specific **artifacts and gates**, not entire agents. Each milestone may have several PRs; planner assigns IDs such as `E02-T03`, `E02-PR02`, exact files and test commands to each. The lead maintains one queue, not seven competing merge decisions.

## 7. Commit and PR protocol for every executor

At startup, confirm the correct worktree and branch, clean or expected prior state, approved plan revision, F0 ancestry and latest integrated gate status. Do not switch to another executor branch. Read the assigned Markdown and its referenced specifications. Do not rerun planning. Sync only at safe task boundaries after saving local work. Before any changes, check latest upstream changes and gate handoffs. When a task or independent increment is complete, run its exact planned tests, inspect all changed paths against ownership, and commit and promptly push under section 7.1. Do not batch unrelated completed work until an entire assignment ends.

Example for E01. The planner must fill in actual owned paths and test commands; do not run an example commit message for work not actually completed.

```bash
git branch --show-current
git status --short --branch
git fetch origin --prune
git diff --name-status origin/develop...HEAD
git diff --check
```

Stage explicit owned files only. Never blindly use `git add -A` in a shared workflow. Use `git diff --cached --name-status` and `git diff --cached --check` to confirm changes; run actual acceptance commands. Commit and push only when the staged changes reflect the actual task and contain no secrets. Example after staging reviewed owned paths:

```bash
git diff --cached --name-status
git diff --cached --check
git commit -m "feat(e01): implement account lifecycle [E01-T03]"
git push origin HEAD:refs/heads/feat/e01-smart-accounts
```

Other agents use their exact own branch and task ID. No force push, destructive reset, history rewrite, blind conflict acceptance or direct push to `main`/`develop`. Partial work can be pushed to the feature branch with truthful status; do not mark a PR ready with failing mandatory checks. Open incremental PRs to `develop`, not `main`. Use the GitHub UI or approved CLI. Do not commit generated secrets, local DBs, node_modules, build caches or unapproved contract artifacts.

Every PR description must contain:

| Field | Required value |
|---|---|
| Owner / task | Executor, task and requirement/invariant IDs |
| Base | Approved plan revision, F0 SHA, latest integrated upstream SHA |
| Scope | Exact owned files changed, shared-file approvals if any |
| Gate | Intended handoff, predecessor gate evidence, fixture/live distinction |
| Verification | Actual commands, results, environment and sanitized evidence links |
| Dependencies | Required merged PRs/artifact versions, consumer notification |
| Status | Ready / draft / blocked; known failures and limitations |

When a PR is ready, stop adding unrelated commits to that branch until merged or returned for changes. Continue safe local research/test work without polluting the pending PR, or wait for review; do not create extra parallel write branches without approval. Use merge commits for long-lived feature branches with repeated incremental PRs. Keep GitHub's linear-history requirement disabled for this policy and enable merge commits. Do not squash/rebase-merge long-lived branches and then keep using their old history; if the lead changes strategy, require fresh branches and recorded ancestry instead. Disable automatic deletion of active head branches until their final handoff. Prefer one merge authority and one active PR per long-lived executor branch.

### 7.1 Required commit cadence and history preservation

All executors must follow AGENTS.md section 9.1. Treat a completed independent work unit as a checkpoint, not as something to save for the end of the assignment. The planner maps each task and substantial subtask to its commit boundary, relevant tests, expected PR/gate and owner. This applies equally to foundation, contracts, wallet engine, commerce, gateway, SDK/MCP, web, verification, documentation, and authorized bug-fix or release work.

| Trigger | Required action |
|---|---|
| Independent task, coherent feature increment or bug fix completed | Run scoped checks, review owned paths, commit the real change and promptly push to its assigned remote branch. |
| New regression tests, substantive refactor, configuration or documentation change completed | Commit as a coherent unit, with related implementation when necessary for correctness. Push promptly. |
| Milestone completed | Confirm all constituent work is committed and pushed; record the actual SHA and evidence; request the appropriate PR/handoff. Do not manufacture a milestone commit if nothing changed. |
| Upstream gate blocks a check or work must pause | Save a safe meaningful partial checkpoint on the feature branch with truthful blocked/WIP status and actual test limitations; do not mark the milestone passed. |
| Model switch, quota exhaustion or planned shutdown | Preserve safe uncommitted work in a truthful checkpoint where possible, push, and record the exact resume state. |
| Remote push fails | Keep local commit; mark unpushed, record error and retry when access returns. Do not announce a remote handoff until verified. |

Use the scoped staging, check, commit and push commands in section 7. After pushing, compare the remote branch tip with the expected local commit and record the resulting SHA and status. Do not expose credentials in command outputs or records. The progress ledger must distinguish locally committed, remotely pushed, merged and verified work. Use the task ID and truthful conventional commit message; example messages in this runbook are not commands to execute before the corresponding work exists.

The lead preserves individual development commits using the established merge-commit strategy, including the final `develop` to `main` release PR. Check that relevant merged task SHAs are reachable from the final submission SHA; an authorized revert remains visible and is not proof the reverted functionality still exists. Do not set numerical commit targets or create empty, duplicate, cosmetic-only filler, fabricated or backdated commits. A larger count is not a substitute for meaningful verified contributions. Never weaken CI, review, ownership, competition rules or financial safeguards for commit frequency.

Respect the one-active-PR rule for long-lived branches. Commit and push same-scope increments before declaring a PR ready; unrelated work must not be appended to a ready PR. If independent work needs to continue while review is pending, the lead may authorize an isolated task branch/worktree with a recorded base, ownership and merge target. Otherwise wait for the current PR's disposition or continue non-mutating research and checks. Preserve the serialized merge queue.

## 8. Synchronize and resolve conflicts without damaging others' work

At a safe boundary with clean worktree, inspect remote changes and merge `origin/develop` into the assigned feature branch. Do not use a sibling feature branch as an integration baseline. Verify approved base ancestry and gate evidence first. Example E01:

```bash
set -e
test "$(git branch --show-current)" = feat/e01-smart-accounts
test -z "$(git status --porcelain)"
git fetch origin --prune
git merge --ff-only origin/feat/e01-smart-accounts
git merge --no-edit origin/develop
```

If branch fast-forward or merge fails, stop; do not run the remaining operations or start a second merge. A divergent remote branch may indicate another session is writing it; escalate. For an in-progress conflicting merge, inspect:

```bash
git status --short
git diff --name-only --diff-filter=U
```

Only resolve conflicts within own files and with the intended upstream behavior understood. Shared or foreign-path conflicts go to the canonical owner and lead. Do not resolve by wholesale choosing `ours`/`theirs` or regenerating a competing lockfile/schema. If unable to safely continue, use `git merge --abort` only for the in-progress merge begun from a clean worktree, then record the conflict and request a reviewed change. Never delete worktrees or branches to conceal a conflict. After a successful sync, rerun impacted tests, verify scope, push the assigned branch and refresh PR status. Recheck on every upstream handoff, before real integration, before opening a ready PR and after any shared contract revision.

### Shared-path change request (mandatory)

One shared-file owner at a time. A feature executor files a request with paths, rationale, proposed interface/manifest change, affected consumers, migration/compatibility impact and test evidence. The lead approves/rejects and assigns a short foundation or change-control PR. Freeze only affected tasks while unaffected work continues. The canonical owner updates shared types, fixtures, tests, generator inputs and lockfile in a coordinated change; merge to `develop` first. Publish the new version/SHA and impacted task list. Each consumer syncs and reruns its contract tests before resuming. Do not let all seven agents independently add package dependencies to the root manifest/lockfile. Batch dependency requests when possible; one lockfile producer applies them using the verified package manager. Apply the same rule to database migrations, generated validator outputs, CI workflow names and deployment configuration. No duplicate generated files with competing sources of truth.

If two providers genuinely require a coupled change, lead creates a named temporary `integration/<gate>-<id>` branch from current `develop`, records exact input SHAs, assigns one integrator, tests the combined state, and merges one reviewed PR. Consumers never use arbitrary unreviewed integration branches; no duplicate cherry-picked copies of the same commits. Preserve original ownership and evidence. This is an exception, not the default merge strategy.

## 9. Lead-only merge checklist and rollback

1. Verify PR target `develop`, approved revision, owned paths, dependency gates, actual evidence and no secrets; require independent review for financial/security-sensitive changes.
2. Ensure candidate is tested with latest `develop` (strict up-to-date checks or an explicitly verified merge candidate). Refresh after previous merges; serialize merges. A green check from an old base is insufficient for integration correctness.
3. Use the approved merge-commit method. Record merged SHA, artifact version/hash, relevant tests, time, consumer IDs, open limitations and next gate. Announce handoff to all affected consumers via the shared ledger/PR/issue. A gate only becomes `PASSED` after the required check on integrated state.
4. If post-merge checks fail, mark dependent gates blocked. Pause affected merges, preserve logs, fix through the original owner or revert the offending merge in a reviewed PR if appropriate. Do not force-reset `develop`. A revert of a merge requires choosing the correct parent and checking downstream dependencies; the lead validates the exact command before use. Restore green baseline before resuming. Do not revert a financial transaction by reverting Git code; ledger state requires its own verified procedure.
5. Enable branch protections on public `main`/`develop`: PR required, unique named build/test checks once configured, no force push/deletion, resolve conversations, enforce review as feasible. Do not require self-approval when there is only one human maintainer. Never bypass a required gate merely to meet the deadline. Agents should not hold administrative merge credentials.

## 10. Integration ledger and session recovery

Use one canonical lead-owned integration ledger (final path chosen by planner, suggested `planning/INTEGRATION-LEDGER.md` on `develop` or a designated GitHub issue). Agent progress belongs in separate `planning/progress/E01.md` through `E07.md`, or one issue per executor if planner selects that instead. A progress record is owned by exactly one executor. Do not have seven agents edit the same status Markdown file.

| Field | Meaning |
|---|---|
| Gate/task/PR ID | Stable cross-document identifier |
| State | `NOT_STARTED`, `IN_PROGRESS`, `WAITING`, `READY_FOR_REVIEW`, `PASSED`, `BLOCKED`, `DEFERRED` |
| Input | Required plan version, upstream merged SHA, artifact version |
| Output | Producer PR, integrated SHA, artifact hash/path |
| Verification | Actual test command/result and evidence location |
| Consumers | IDs and tasks newly unblocked or invalidated |
| Deadline/owner | UTC/IST, human or executor responsible |
| Next action | Specific resume step or approved fallback |

No gate starts passed. Progress statuses must distinguish implemented on branch, merged, and independently verified. If model quota expires or a machine fails, commit safe owned work with truthful status, record branch SHA/dirty state and stop old executor before assigning a replacement. New executor uses the same remote branch in a fresh isolated worktree, checks latest committed progress and tests, and resumes from the first unfinished task. Do not run two writers on the same branch, repeat completed tasks or start another master planning session. Uncommitted local state may be lost if the machine fails; checkpoint small meaningful increments regularly. Keep testnet keys and funds under authorized human control, not in logs.

## 11. Final integration, freeze and release

At H60, stop optional work; explicitly mark any incomplete P0 features. At H66, freeze features and run independent release candidate checks. From a fresh clone of the candidate, verify the exact toolchain, dependencies, `just build`, `just test`, actual local devnet E2E, team validator tests, supported Preprod smoke, recovery and reconciliation evidence, real SDK/MCP/web integration, deployed validator IDs, and documented setup. The planner must supply the precise reproducible commands and check list in `planning/10-TEST-AND-ACCEPTANCE.md` and `planning/12-DEPLOYMENT-AND-SUBMISSION.md`. No fake live UI or automatic fixture fallback in the release. Record explicit limitations if any mandatory integration fails; the lead decides whether submission is viable. Do not call an incomplete feature complete.

Open lead-owned `develop` → `main` release PR, review combined changes, merge and record actual candidate commit. Any late fix uses a scoped branch from the current integration base, reviewed/tested and merged; retest the resulting final `main` commit. Tag only the verified SHA, if a tag is desired. Submit the exact final SHA before the official deadline. The final form SHA, README and deployed artifacts must correspond to the same verified release. Preserve branches and evidence until submission and any organizer verification have concluded.

```bash
git fetch origin --prune
git rev-parse origin/main
git log -1 --format='%H %s' origin/main
```

This command only prints the current remote-tracking SHA; it does not prove tests have passed. The lead must match it to the release record and fresh-clone evidence.

## 12. Planner completion checklist for this runbook

Before calling the planning bundle ready, the planner must finalize this root file, link it from `planning/README.md`, `08-HOST-EXECUTION-MATRIX.md`, `09-INTEGRATION-AND-GIT.md` and all executor launch files, and validate that the same IDs, branches, ownership, paths, gate times, prerequisites and commands appear everywhere. Root `SETUP.md` is the operational sequence; architecture/interfaces/test documents hold detailed normative specifications; do not duplicate contradictory tables. Provide exact setup commands for each host, including tool prerequisites and version pins; explicit foundation owner and F0 contents; per-task `START` / `INTEGRATE` / `RELEASE` edges; exact PR ordering and merge prerequisites; environment isolation; contract-change control; resume/rollback; deadline conversion; conditional fallbacks and an independent plan-consistency report. Make the document usable by a human operator without needing to infer which executor to launch or what to wait for. If the repository cannot be inspected yet, state that and label the setup `READY_WITH_CONDITIONAL_GATES` or `BLOCKED` as appropriate. No unsupported claims about successful setup or compatibility.

## Official references

- Git worktree: https://git-scm.com/docs/git-worktree
- Git merge: https://git-scm.com/docs/git-merge
- GitHub protected branches: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
- Competition rules to recheck: https://alwaystrue.io/terms-hackathon
- Official scaffold to recheck: https://github.com/input-output-hk/cardano-init
- ContractsLibrary to recheck: https://github.com/input-output-hk/contracts-library

Git workflow references were checked for the baseline runbook. Event-specific requirements and product assumptions derive from the supplied master directive and must be reverified by the planner; actual GitHub settings, repository existence and toolchain are not established by this file.
