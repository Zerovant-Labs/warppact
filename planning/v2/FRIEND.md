# Provisional repository transfer

The local timing exception allows M00 implementation and preparation of branch refs only. No worker is released. Transfer WarpPact-M00.bundle privately. From the directory containing the file, use a new directory named wp2. This is a full repository snapshot with history. Its origin is a local file. Never point it at the judged remote.

```sh
git clone -b v2/integration ./WarpPact-M00.bundle wp2
cd wp2
git branch -r
node tools/v2/check.mjs M00B
shasum -a 256 -c spec/v2/MANIFEST.sha256
sh planning/v2/prepare-workers.sh
```

The eight provisional heads appear as remote-tracking refs. No push or checkout of a worker branch is needed. After lead acceptance use the reviewed integration clone per below. Existing local task branches must be unused ancestors of the accepted tip. The script fast-forwards those refs and creates missing ones. See [runner requirements](../../spec/v2/README.md).

# WarpPact V2 · one-machine handoff

**HOLD.** The lead approved the plan. M00 local fixtures and ports are present. Final acceptance is pending. This planning branch is based on a historical reference. Do not push to the release remote, enable automation, implement features or run agents yet.

## Review now

Read [operator index](README.md) and [foundation prerequisites](foundation/README.md). From a repository root containing this plan, preview assignments with `sh planning/v2/prepare-workers.sh`. No arguments means read-only. No remote or provider access is necessary.

## After the lead accepts M00

Use a dedicated clone of the separately approved V2 repository. The lead incorporates this directory, completes M00, reconciles active repository instructions with V2, records evidence and adds this exact standalone line to integration-ledger.md only after acceptance: `M00B ACCEPTED FOR FIRST WAVE`. The lead supplies the full SHA of that integration commit separately. Confirm the isolated origin, disabled automatic CI and host capacity manually. The script checks the local branch and marker but cannot verify authorization.

From a clean local v2/integration checkout at that SHA run the following. Set BASE to the lead-supplied full SHA first.

```sh
sh planning/v2/prepare-workers.sh --prepare "${BASE:?lead-approved M00 SHA required}"
```

This creates eight sibling worktrees under the clone path plus `-workers`. No Codex sessions start automatically. If interrupted, inspect `git worktree list` and preserve existing work. Lead reconciles missing rows individually using 11. Never rerun over existing branches.

|Slot|Assignment|TASK|Branch|
|---|---|---|---|
|1|[W01](execution/W01.md)|M03A|v2/M03A|
|2|[W02](execution/W02.md)|M04A|v2/M04A|
|3|[W03](execution/W03.md)|M02A|v2/M02A|
|4|[W04](execution/W04.md)|M07A|v2/M07A|
|5|[W05](execution/W05.md)|M05A|v2/M05A|
|6|[W06](execution/W06.md)|M08A|v2/M08A|
|7|[W09](execution/W09.md)|M13A|v2/M13A|
|8|[W10](execution/W10.md)|M01A|v2/M01A|

Open a separate terminal in each printed worktree. Use the matching row. Substitute the worker and task values below per terminal. Keep BASE exported in each terminal. Start only A tasks. No devnet, public writes or CI in this wave.

```sh
export WORKER=W01 TASK=M03A
test "$(git branch --show-current)" = "v2/$TASK" &&
test "$(git rev-parse HEAD)" = "${BASE:?accepted SHA required}" &&
codex "Read planning/v2/execution/$WORKER.md. Execute only $TASK using frozen fixtures. Stop at handoff."
```

Keep one writer per worktree. Follow [dependencies](09-DEPENDENCIES-AND-OWNERSHIP.md) for subsequent merges. W07 and W08 take freed slots per [schedule](10-HOST-EXECUTION-MATRIX.md). W10 reviews independently.
