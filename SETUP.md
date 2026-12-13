# WarpPact V0.1 implementation runbook

For the released wallet, start with the [V2 deployment runbook](deploy/v2/README.md) and [V2 release verification](release/v2/README.md#verify-the-release). The WP-PLAN-R2 instructions below document the original V0.1 implementation and handoff.

**READY_WITH_CONDITIONAL_GATES.** Human authorization and empirical gate evidence are outstanding. Use the [freeze checklist](FREEZE-CHECKLIST.md) for sign-off and launch order. The [original operator baseline](planning/sources/SETUP-original.md) is retained for comparison. This file supplies the execution commands. All commands that create a repository, branch, build, deployment or transaction below belong to the authorized execution period.

## 1. G0 • lead establishes the scaffold origin

Review the current official rules with every human entrant. Register each permitted entrant during the hackathon period. The lead confirms organizer guidance on AI and pre-event planning where needed. The project must start during the period, with a new GitHub repository public from creation after opening. Keep the planning workspace separate until the original scaffold commit exists and planning import is authorized. The lead alone merges and submits unless a single named human integrator has explicit delegation. [Official rules](https://alwaystrue.io/terms-hackathon)

Use Bash, set -euo pipefail in each operator shell, and stop on failed checks. Provision authenticated Git/gh, nvm, a compatible Rust/Cargo compiler and build prerequisites. Use a supported macOS arm64 or Linux x64 devnet environment, sufficient disk and an isolated user/VM. Check installed tools first and install missing pins in that environment. Record versions, including the npm bundled with the selected Node release.

Install gitleaks 8.24.3 from the verified upstream platform binary or use `go install github.com/zricethezav/gitleaks/v8@v8.24.3` with compatible Go and its binary directory on PATH. Require a working redacted staged scan. See [pin provenance](planning/01-SOURCE-VERIFICATION.md).

```bash
set -euo pipefail
nvm install 22.22.0
nvm use 22.22.0
npm install --global @bloxbean/yaci-devkit@0.12.0
cargo install --locked just --version 1.46.0
cargo install --locked --git https://github.com/aiken-lang/aiken --tag v1.1.24 aiken
cargo install --locked --git https://github.com/input-output-hk/cardano-init --rev d2f47310b528a7e3818a5527cd1198009b8ad359 cardano-init
git --version
gh --version
node --version
npm --version
npm ls --global @bloxbean/yaci-devkit
aiken --version
just --version
cardano-init --version
gitleaks version
```

After opening (Dec 10 12:00 UTC / 17:30 IST), confirm the intended slug, permission to create a public repo and actual event clock. For an existing valid competition origin inspect its creation time, visibility, remote, root and working tree before resuming. For a new project, run on H1:

```bash
set -euo pipefail
export WP_SLUG=Zerovant-Labs/warppact WP_WORK="$HOME/warppact-work"
mkdir -p "$WP_WORK/origin-stage"
cd "$WP_WORK/origin-stage"
test ! -e warppact
date -u
cardano-init --name warppact --on-chain aiken --off-chain meshjs --devnet yaci --contracts-library
cd warppact
test "$(git rev-list --count HEAD)" = 1
git ls-tree -r --name-only HEAD
git status --short --branch
gitleaks git --redact .
WP_G0_SHA=$(git rev-parse HEAD)
export WP_G0_SHA
git branch -M main
gh repo create "$WP_SLUG" --public
git remote add origin "https://github.com/$WP_SLUG.git"
git push -u origin main
test "$(git ls-remote origin refs/heads/main | cut -f1)" = "$WP_G0_SHA"
gh repo view "$WP_SLUG" --json createdAt,visibility,url,defaultBranchRef
```

Inspect the generated commit before publishing. Record actual root SHA, permitted origin, visibility, generator version and eligibility evidence. Submit kickoff with repo URL, team name and all member names/emails by Dec 10 23:59 UTC (Dec 11 05:29 IST), separately from registration. Keep form details private. Do not wait for feature work to complete.

```bash
set -euo pipefail
git switch -c develop "$WP_G0_SHA"
git push -u origin develop
git clone --branch develop "https://github.com/$WP_SLUG.git" "$WP_WORK/repo"
cd "$WP_WORK/repo"
git switch -c foundation/f0 "$WP_G0_SHA"
cardano-init doctor
just --list
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

Save the real baseline logs. A failed check requires B02 triage before parallel launch. If interrupted anywhere in bootstrap, inspect `git worktree list --porcelain`, `git status --short --branch`, `git branch -avv`, `git ls-remote --heads origin`, `git rev-list --max-parents=0 HEAD` and `gh pr list --state all`. Resume at the first missing action with matching origin/ancestry. Preserve an existing checkout and valid root.

## 2. F0 • serialized foundation

Launch [F0-FOUNDATION.md](planning/execution/F0-FOUNDATION.md) on H1, in `$HOME/warppact-work/repo`, on `foundation/f0`. The lead or a named foundation writer owns this step until acceptance. Apply the [V1 contracts](planning/05-INTERFACES.md) and [path partition](planning/07-DEPENDENCIES-AND-OWNERSHIP.md). Retain generated scaffold instructions when importing the approved plan and runbook. Keep the archived original identified as a source. Record plan revision/digest and lead decision. Align Node/npm workspaces, one JS lock, independent Aiken lock, ContractsLibrary 0.2.0 on both sides, Mesh core/core-cst 2.0.1, TypeScript 5.9.3, esbuild 0.27.3 and Playwright 1.58.2. Resolve from verified manifests, inspect peer compatibility and keep the scaffold example and strict tests.

The foundation writer implements actual schemas, skeleton exports, deterministic fixtures, consumer conformance tests, environment template, ownership checker and ledger. Compile E03 and E04 independently with injected ports, run E05 against the gateway fixture and render an E06 fixture view without E01–E05 implementations. Test that live startup with no real provider fails closed. Record the actual files, lock digest, fixture/ABI manifest digest and strict devnet results. These outputs must exist before feature execution.

For every independently completed feature, bug fix, test or meaningful increment (including F0), immediately review owned paths, run relevant checks, commit and push the scoped change. Use Bash array WP_FILES with explicitly reviewed paths and a truthful WP_MESSAGE including its task ID. Combine related implementation and tests when needed for a working increment.

```bash
set -euo pipefail
test "$(git branch --show-current)" = foundation/f0
git status --short
git add -- "${WP_FILES[@]:?}"
git diff --cached --name-status
git diff --cached --check
gitleaks git --pre-commit --staged --redact .
git diff --cached
git commit -m "${WP_MESSAGE:?}"
git push -u origin HEAD:refs/heads/foundation/f0
test "$(git rev-parse HEAD)" = "$(git ls-remote origin refs/heads/foundation/f0 | cut -f1)"
```

Use `npm install --package-lock-only` when resolving the initial workspace, then run the F0 exit checks and commit the verified lockfile. From the clean final foundation head:

```bash
set -euo pipefail
npm ci
node --test shared/v1/tests/contract.test.mjs
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
test -z "$(git status --porcelain)"
gh pr create --base develop --head foundation/f0 --title 'F0 shared foundation' --body-file "${WP_PR_BODY:?}"
```

If the PR already exists, inspect it and continue under the same scope. The lead applies §4's reviewed latest-base merge with local evidence during bootstrap. Multiple foundation PRs can land serially. Record the final accepted PR only after the complete baseline passes. On every host, use its recorded number, real approved slug and origin. Resolve the **merged PR OID** even if develop has moved.

```bash
set -euo pipefail
git fetch origin
test "$(gh pr view "${WP_FOUNDATION_PR:?}" --repo "${WP_SLUG:?}" --json state,baseRefName,headRefName --jq '[.state,.baseRefName,.headRefName] | join(" ")')" = "MERGED develop foundation/f0"
F0_SHA=$(gh pr view "$WP_FOUNDATION_PR" --repo "$WP_SLUG" --json mergeCommit --jq .mergeCommit.oid)
export F0_SHA
git cat-file -e "$F0_SHA^{commit}"
git merge-base --is-ancestor "$F0_SHA" origin/develop
git show --stat --oneline "$F0_SHA"
```

## 3. Lead creates the seven refs, then hosts launch isolated writers

Only the lead creates the feature refs, at the verified F0 merge. Keep all seven writers held during bootstrap. The following creates only missing refs and verifies every first tip. On interrupted setup retain the existing correct refs. A populated branch requires its original creation record and the separate resume procedure; stop bootstrap if any tip differs. Do not move or recreate populated refs.

```bash
set -euo pipefail
test "$(git remote get-url origin)" = "https://github.com/$WP_SLUG.git"
branches=(feat/e01-smart-accounts feat/e02-wallet-engine feat/e03-x402-commerce
          feat/e04-agent-gateway feat/e05-sdk-mcp feat/e06-web-wallet feat/e07-verification-release)
missing=()
for branch in "${branches[@]}"; do
  ref="refs/heads/$branch"
  tip=$(git ls-remote --heads origin "$ref" | cut -f1)
  if [ -z "$tip" ]; then missing+=("$F0_SHA:$ref"); else test "$tip" = "$F0_SHA"; fi
done
if [ "${#missing[@]}" -gt 0 ]; then git push --atomic origin "${missing[@]}"; fi
for branch in "${branches[@]}"; do
  tip=$(git ls-remote --heads origin "refs/heads/$branch" | cut -f1)
  test "$tip" = "$F0_SHA"
  printf '%s %s\n' "$branch" "$tip"
done
```

Lead records the actual seven name/OID pairs, origin, PR, acceptance and artifact hashes in `planning/integration-ledger.md` via a subsequent reviewed lead-owned change. These initial-tip records distinguish branch creation from later ancestry. Distribute the verified launch record and branch-specific push authorization.

|Host|Separate executor terminals and prompts|
|---|---|
|H1|[E01](planning/execution/E01-SMART-ACCOUNTS.md), [E02](planning/execution/E02-WALLET-ENGINE.md)|
|H2|[E03](planning/execution/E03-X402-COMMERCE.md), [E04](planning/execution/E04-AGENT-GATEWAY.md), [E05](planning/execution/E05-SDK-AND-MCP.md)|
|H3|[E06](planning/execution/E06-WEB-WALLET.md), [E07](planning/execution/E07-VERIFICATION-AND-RELEASE.md)|

Each host clones once. Set WP_SLUG, F0_SHA, WP_FOUNDATION_PR and WP_EXECUTOR from the lead handoff. One worktree per terminal. Use the following on each of the three hosts, including H1 where the lead clone already exists:

```bash
set -euo pipefail
export WP_WORK="$HOME/warppact-work"
mkdir -p "$WP_WORK/wt"
if [ ! -d "$WP_WORK/repo/.git" ]; then git clone --branch develop "https://github.com/${WP_SLUG:?}.git" "$WP_WORK/repo"; fi
cd "$WP_WORK/repo"
test "$(git remote get-url origin)" = "https://github.com/$WP_SLUG.git"
git fetch origin
test "$(gh pr view "${WP_FOUNDATION_PR:?}" --repo "$WP_SLUG" --json mergeCommit --jq .mergeCommit.oid)" = "${F0_SHA:?}"
git merge-base --is-ancestor "$F0_SHA" origin/develop
case "${WP_EXECUTOR:?}" in
  E01) WP_BRANCH=feat/e01-smart-accounts ;;
  E02) WP_BRANCH=feat/e02-wallet-engine ;;
  E03) WP_BRANCH=feat/e03-x402-commerce ;;
  E04) WP_BRANCH=feat/e04-agent-gateway ;;
  E05) WP_BRANCH=feat/e05-sdk-mcp ;;
  E06) WP_BRANCH=feat/e06-web-wallet ;;
  E07) WP_BRANCH=feat/e07-verification-release ;;
  *) exit 2 ;;
esac
export WP_BRANCH
WP_TREE="$WP_WORK/wt/$WP_EXECUTOR"
remote_ref="refs/remotes/origin/$WP_BRANCH"
git show-ref --verify --quiet "$remote_ref"
if [ -e "$WP_TREE" ]; then
  test "$(git -C "$WP_TREE" rev-parse --show-toplevel)" = "$WP_TREE"
elif git show-ref --verify --quiet "refs/heads/$WP_BRANCH"; then
  git worktree add "$WP_TREE" "$WP_BRANCH"
else
  git worktree add --track -b "$WP_BRANCH" "$WP_TREE" "origin/$WP_BRANCH"
fi
cd "$WP_TREE"
test "$(git branch --show-current)" = "$WP_BRANCH"
expected=${WP_EXPECTED_TIP:-$F0_SHA}
test "$(git rev-parse "$remote_ref")" = "$expected"
test "$(git rev-parse HEAD)" = "$expected"
git merge-base --is-ancestor "$F0_SHA" HEAD
test -z "$(git status --porcelain)"
git worktree list
umask 077
export WP_RUNTIME_DIR="$WP_WORK/runtime/$WP_EXECUTOR"
mkdir -p "$WP_RUNTIME_DIR/tmp" "$WP_RUNTIME_DIR/npm-cache"
export TMPDIR="$WP_RUNTIME_DIR/tmp" npm_config_cache="$WP_RUNTIME_DIR/npm-cache"
export WP_DB="$WP_RUNTIME_DIR/gateway.sqlite" WP_MERCHANT_DB="$WP_RUNTIME_DIR/merchant.sqlite"
export WP_SIGNER_SOCKET="$WP_RUNTIME_DIR/signer.sock" COMPOSE_PROJECT_NAME="wp-e${WP_EXECUTOR#E}"
WP_PORT_BASE=$((8500 + 10 * 10#${WP_EXECUTOR#E}))
export WP_WEB_PORT=$((WP_PORT_BASE+1)) WP_OWNER_PORT=$((WP_PORT_BASE+2))
export WP_GATEWAY_PORT=$((WP_PORT_BASE+3)) WP_MERCHANT_PORT=$((WP_PORT_BASE+4))
if [ ! -f "$WP_RUNTIME_DIR/operator.env" ]; then cp .env.example "$WP_RUNTIME_DIR/operator.env"; fi
npm ci
node --test shared/v1/tests/contract.test.mjs
```

Leave WP_EXPECTED_TIP unset at first launch. On resume use the actual last remotely confirmed SHA from that writer's progress and verify its original branch receipt. If dirty, behind, divergent or holding unpushed work, preserve it and reconcile with the previous writer before continuing. Read the latest ledger directly with `git show origin/develop:planning/integration-ledger.md`. Use the exact prompt at the end of the assigned Markdown.

Use [08](planning/08-HOST-EXECUTION-MATRIX.md) for per-host VM, test-account, funding and cache allocation, [12](planning/12-DEPLOYMENT-AND-SUBMISSION.md) for private role-specific env variables. Reserve the listed loopback ports before starting; with `lsof` installed inspect each via `lsof -nP -iTCP:"$WP_WEB_PORT" -sTCP:LISTEN`, substituting owner/gateway/merchant ports in turn. Resolve collisions with the assigned owner before launch. Do not source signer credentials into an agent environment.

From the assigned worktree, `just -f devnet/Justfile dev` starts the generated persistent local devnet where supported by the inspected scaffold; prefer `CARDANO_INIT_REQUIRE_DEVNET=1 just test` for the isolated, runner-managed test cycle. Stop that foreground devnet with Ctrl-C. In the same dedicated devnet VM/user, run `just -f devnet/Justfile clean` to stop residual Yaci processes and clear its local env entries. Check actual recipes at G0 with `just -f devnet/Justfile --list`. Require an advancing `curl -fsS http://127.0.0.1:10000/local-cluster/api/admin/devnet/tip` and matching `curl -fsS http://127.0.0.1:8080/api/v1/blocks/latest`. One devnet per isolated VM or one serial run per physical host. On H3 install the pinned browser with `npm exec -- playwright install chromium`. Once delivered, `just frontend` starts the loopback application stack, `just recover-owner` starts the separate owner-only service. Run each in its assigned foreground terminal; Ctrl-C requests graceful shutdown of its process group. E07 checks children close, tracked operations remain durable and ports are released. Check local readiness using `curl -fsS "http://127.0.0.1:$WP_GATEWAY_PORT/health"` and require expected network and ready=true. Deployment requires separate human testnet approval.

## 4. Commit, merge and hand off each increment

The [graph](planning/07-DEPENDENCIES-AND-OWNERSHIP.md) and each executor file give the 26 predecessor sets, windows, checked outputs, task commands and consumers. Use one active PR per long-lived branch and `PR-<task>` as the review unit. Every independently completed feature, fix, test, meaningful refactor, configuration/documentation change or milestone increment triggers an immediate scoped commit and push, including foundation and release. A milestone with no new change needs a ledger update only. Test frequency follows the D11 tiers in [10](planning/10-TEST-AND-ACCEPTANCE.md#test-tiers-and-evidence-reuse-d11): set WP_TIER to docs or commit. After scoping the staged files, check and push:

```bash
set -euo pipefail
test "$(git branch --show-current)" = "${WP_BRANCH:?}"
test "$PWD" = "$WP_WORK/wt/$WP_EXECUTOR"
git status --short
git add -- "${WP_FILES[@]:?}"
git diff --cached --name-status
git diff --cached --check
gitleaks git --pre-commit --staged --redact .
git diff --cached
node tools/ownership/check.mjs --staged --owner "$WP_EXECUTOR"
case "${WP_TIER:?}" in
  commit)
    node --test shared/v1/tests/contract.test.mjs
    node --test "verification/$WP_EXECUTOR/${WP_TASK:?}.test.mjs" ;;
  docs) echo "docs-only: no build or tests run" ;;
  *) exit 2 ;;
esac
git commit -m "${WP_MESSAGE:?}"
git push -u origin "HEAD:refs/heads/$WP_BRANCH"
test "$(git rev-parse HEAD)" = "$(git ls-remote origin "refs/heads/$WP_BRANCH" | cut -f1)"
```

If an upstream dependency prevents complete checks, a meaningful WIP checkpoint may record the exact unrun/failing checks. It cannot pass a gate. Preserve local commits after a failed push, mark them unpushed and retry on recovery. No empty/filler commits, quota, backdating, published rebases, force pushes or history rewriting. Record task + requirement IDs, branch, local/pushed commit, test evidence and next action in the writer's progress. A pushed change alone releases no consumer.

Before ready review, after upstream handoff and after any interface revision, sync from a clean worktree. Define WP_STRICT_PATHS exactly as in [10](planning/10-TEST-AND-ACCEPTANCE.md#test-tiers-and-evidence-reuse-d11). Also run the tests of anything the incoming changes affect. A gate PR or checkpoint listed there still needs its strict run before ready review:

```bash
set -euo pipefail
test -z "$(git status --porcelain)"
test "$(git branch --show-current)" = "$WP_BRANCH"
git fetch origin
git merge --ff-only "origin/$WP_BRANCH"
before=$(git rev-parse HEAD)
git merge --no-edit origin/develop
node tools/ownership/check.mjs --base origin/develop --head HEAD --owner "$WP_EXECUTOR"
node --test "verification/$WP_EXECUTOR/$WP_TASK.test.mjs"
just build
if [ -n "$(git diff --name-only "$before" HEAD -- "${WP_STRICT_PATHS[@]:?}")" ]; then
  CARDANO_INIT_REQUIRE_DEVNET=1 just test
else
  echo "strict devnet NOT_RUN: incoming changes touch no strict trigger path (D11)"
fi
git push origin "HEAD:refs/heads/$WP_BRANCH"
```

On conflict, stop and inspect `git diff --name-only --diff-filter=U`. Refer shared or foreign paths to the sole owner. A merge started clean can be cancelled with `git merge --abort`. Interface or dependency changes require lead approval, one writer, synced fixtures/lock and revalidation of affected consumers. A coupled change goes through one reviewed temporary integration branch from latest develop with recorded input SHAs. Exclude arbitrary sibling imports and duplicate cherry-picks. [Detailed policy and record fields](planning/09-INTEGRATION-AND-GIT.md)

Open the PR with `gh pr create --base develop --head "$WP_BRANCH" --title "$WP_TASK $WP_MESSAGE" --body-file "$WP_PR_BODY"`. If already open, update the same scope. Include owner/task/requirement, WP-PLAN-R2/F0/latest upstream SHA, exact paths and shared approvals, fixture or live gate and predecessor evidence, actual commands/environment/results, dependencies/consumers, draft/ready/blocked status and limitations. Keep unrelated changes out of a ready PR. Require independent evidence review for financial and security changes. Only the lead merges. Require PRs, resolved conversations, unique named checks after CI0, strict latest-base validation, preserved merge commits and protection against deletion/force push on main/develop. Disable automatic deletion of active branches. Avoid solo self-approval deadlock. Feature agents receive no admin merge credentials.

Lead queue, one PR at a time. Set WP_PR to the actual number and WP_CI0 to pending or passed from the verified ledger. Verify the candidate against the exact current base. Until the required CI checks actually exist, WP_LOCAL_VERIFIED_HEAD is the head that passed the local checks its D11 tier requires, strict included where [10](planning/10-TEST-AND-ACCEPTANCE.md#test-tiers-and-evidence-reuse-d11) requires it.

```bash
set -euo pipefail
git fetch origin
test "$(gh pr view "${WP_PR:?}" --json baseRefName --jq .baseRefName)" = develop
head_oid=$(gh pr view "$WP_PR" --json headRefOid --jq .headRefOid)
git merge-base --is-ancestor origin/develop "$head_oid"
gh pr diff "$WP_PR" --name-only
case "${WP_CI0:?}" in
  passed) gh pr checks "$WP_PR" --required --watch ;;
  pending) test "${WP_LOCAL_VERIFIED_HEAD:?}" = "$head_oid" ;;
  *) exit 2 ;;
esac
gh pr merge "$WP_PR" --merge --match-head-commit "$head_oid"
git fetch origin
merged_oid=$(gh pr view "$WP_PR" --json mergeCommit --jq .mergeCommit.oid)
git merge-base --is-ancestor "$head_oid" "$merged_oid"
git merge-base --is-ancestor "$merged_oid" origin/develop
git rev-parse "$head_oid^{tree}" "$merged_oid^{tree}"
```

If the two trees are equal and the other D11 reuse conditions hold, record the reused evidence with both SHAs and trees. Otherwise retest the actual integrated result at its required tier. Then lead records PR, merged SHA, version/digest, tests, UTC/IST, consumers, deadline and next action. Gates transition to PASSED only on that evidence. On failed integration hold dependent merges; fix or revert by reviewed PR after verifying the correct merge parent. Restore green and retest; Git reverts do not reverse ledger transactions. On host/model loss stop the old writer and signer, preserve safe work, keep outstanding signed attempts fenced until reconciled, then assign one replacement from the saved progress. Follow [09](planning/09-INTEGRATION-AND-GIT.md) for status vocabulary and handoff records.

## 5. Release from the verified SHA

E07 independently verifies mandatory outcomes against the [test matrix](planning/10-TEST-AND-ACCEPTANCE.md) and [deployment manifest](planning/12-DEPLOYMENT-AND-SUBMISSION.md). H60 ends feature work; H66 starts the final 12-hour freeze. Record incomplete mandatory outcomes and keep failed gates open. Obtain the lead's decision on an honest partial submission if needed. Reserve H76 for G9 submission readiness. Consult the [absolute UTC/IST schedule](planning/13-IMPLEMENTATION-SCHEDULE.md) and [compatibility decisions](planning/11-BLOCKERS-AND-FALLBACKS.md).

Open the lead-owned release PR with `gh pr create --base main --head develop --title 'WarpPact V0.1 release' --body-file "$WP_PR_BODY"`, or resume its existing PR. On G8 and lead authorization:

```bash
set -euo pipefail
git fetch origin
test "$(gh pr view "${WP_RELEASE_PR:?}" --json baseRefName,headRefName --jq '[.baseRefName,.headRefName] | join(" ")')" = "main develop"
WP_RC_HEAD=$(gh pr view "$WP_RELEASE_PR" --json headRefOid --jq .headRefOid)
git merge-base --is-ancestor origin/main "$WP_RC_HEAD"
gh pr checks "$WP_RELEASE_PR" --required --watch
gh pr merge "$WP_RELEASE_PR" --merge --match-head-commit "$WP_RC_HEAD"
git fetch origin
WP_SUBMISSION_SHA=$(gh pr view "$WP_RELEASE_PR" --json mergeCommit --jq .mergeCommit.oid)
test "$WP_SUBMISSION_SHA" = "$(git rev-parse origin/main)"
git merge-base --is-ancestor "$WP_RC_HEAD" "$WP_SUBMISSION_SHA"
WP_FRESH=$(mktemp -d)
git clone "https://github.com/$WP_SLUG.git" "$WP_FRESH/warppact"
cd "$WP_FRESH/warppact"
git checkout --detach "$WP_SUBMISSION_SHA"
npm ci
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
node --test verification/E07/E07-R.test.mjs
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$WP_SUBMISSION_SHA"
test "$(git ls-remote origin refs/heads/main | cut -f1)" = "$WP_SUBMISSION_SHA"
```

Verify each accepted increment with `git merge-base --is-ancestor "$WP_INCREMENT_SHA" "$WP_SUBMISSION_SHA"`. Inspect the actual feature state as well as ancestry, including reverts. Reproduce documented `just frontend` with external provider configuration, verify deployment IDs, licenses, limits, and canonical Preprod evidence. Routine release checks replay evidence without creating another payment. Any late fix gets a scoped branch, reviewed PR and fresh verification of the resulting main SHA. Optional tag only on verified SHA. Preserve branches and evidence through organizer verification.

At G9 the clean final SHA and form materials are ready. Lead separately confirms remote head, submits the exact SHA and URL **before Dec 13 18:00 UTC / 23:30 IST**, and privately retains the form receipt. The H76 buffer precedes that cutoff by two hours. Follow the organizer's later pitch/interview instructions and PDF exception. [Official rules](https://alwaystrue.io/terms-hackathon)
