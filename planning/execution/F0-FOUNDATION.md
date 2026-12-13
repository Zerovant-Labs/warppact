# F0 • shared foundation

**LEAD-FOUNDATION · WP-PLAN-R2 · H1 · `foundation/f0` · `$HOME/warppact-work/repo`.** This is the serialized assignment for the technical lead or one explicitly assigned foundation writer. The lead alone accepts the handoff. Target H1–H5. Read the [operator runbook](../../SETUP.md), [freeze checklist](../../FREEZE-CHECKLIST.md), [protocol](../04-FINANCIAL-PROTOCOL.md), [wire contract](../05-INTERFACES.md) and [ownership register](../07-DEPENDENCIES-AND-OWNERSHIP.md). Before plan import, read these from the approved planning directory.

## Entry

Require lead freeze, G0 evidence, approved planning import, assigned-branch push permission and recorded scaffold baseline results. A failed baseline invokes B02; the F0 handoff requires a passing strict run. SETUP §1 provisions the tools, creates the single scaffold root, publishes it and checks out the foundation branch. At first entry require both the foundation HEAD and origin/develop to equal the G0 root recorded by the lead. On resume match the saved checkpoint to the same remote and branch and reconcile any unpushed work first.

```bash
set -euo pipefail
cd "$HOME/warppact-work/repo"
test "$(git branch --show-current)" = foundation/f0
git fetch origin
test "$(git rev-list --max-parents=0 HEAD)" = "${WP_G0_SHA:?}"
case "${WP_F0_MODE:-first}" in
  first)
    test "$(git rev-parse HEAD)" = "$WP_G0_SHA"
    test "$(git rev-parse origin/develop)" = "$WP_G0_SHA"
    ;;
  resume)
    test "$(git rev-parse HEAD)" = "${WP_SAVED_FOUNDATION_HEAD:?}"
    git merge-base --is-ancestor "$WP_G0_SHA" origin/develop
    ;;
  *) exit 2 ;;
esac
git status --short --branch
git ls-files
cardano-init doctor
just --list
```

## Deliver in order

|Checkpoint|Owned change and objective acceptance|
|---|---|
|Scaffold and workspace|Preserve the original root and generated instructions. Import the approved planning files. Inventory tracked paths. Align the Aiken/ContractsLibrary/Mesh pins specified in SETUP §2 and plan 01. Make the root npm workspace and single JS lockfile reproducible, preserve generated recipes and Aiken lock, and verify the generated example still builds and runs strict devnet tests.|
|V1 consumer contracts|Materialize the 04/05 schemas, parameter/redeemer order, integer units, errors, public exports and injectable ports in `shared/v1/`. Include a compiled fixture view for E06, a working fixture SDK client for E05 and independently compiling injected ports for E03/E04. The shared contract test must exercise each consumer without upstream product implementations. Supply positive and rejection fixtures, including stale state, ambiguous submission and unavailable service. Validate E02/E03/E04/E05/E06 consumers can load their test ports independently, with no implementation imports from another feature. Live entry points reject unavailable providers.|
|Operator controls|Provide package skeletons, sanitized `.env.example`, local runtime ignores, per-executor progress files, versioned fixtures, SHA-256 manifest, `planning/integration-ledger.md` and indexed/PR ownership checks from 07. Exercise the checker with one allowed owned file, one forbidden shared dependency and an unassigned path. Record the actual result and a baseline CI run or local strict log pending CI0.|

After each independently completed feature, fix, test or meaningful increment, immediately run the relevant checks and use the exact scoped stage, secret scan, commit, push and remote-SHA confirmation block in SETUP §2. Commit source and its tests together. If a push fails, record the local SHA as unpushed and retry the same branch on recovery. Keep the integrated baseline green. Record blockers and the next unfinished checkpoint; preserve published commits on resume.

## Exit and handoff

From a clean checkout of the proposed foundation head run the following. Require an actual local-chain run, including confirmed sample transactions, plus passing V1 conformance checks. Check the lock and generated artifacts agree with the reviewed tree.

```bash
set -euo pipefail
npm ci
node --test shared/v1/tests/contract.test.mjs
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
git diff --exit-code
test -z "$(git status --porcelain)"
```

Open the scoped foundation PR to develop using SETUP §2. The lead reviews the latest base and test evidence, uses the §4 merge-commit procedure with the bootstrap local checks, and verifies the exact merged tree. Record G0 root, foundation PR/head/base, actual merge OID (`F0_SHA`), lock and fixture/ABI digests, strict test evidence, revision and named consumers E01–E07. Publish that ledger entry on a lead-owned reviewed increment after the merge. SETUP §3 records the seven branch origins and releases the writers. If the scaffold, conformance, ownership check or devnet fails, record the specific B02/B09/B10 blocker and withhold the F0 handoff. The task ends at the verified handoff.

**Launch prompt**

> Run LEAD-FOUNDATION from this file on H1 after the lead's G0 and freeze authorizations. Execute its three checkpoints on foundation/f0, push each verified increment under the assigned authorization, and return the exact merge and artifact evidence to the lead. Resume from the latest recorded checkpoint if interrupted.
