# 11 INTEGRATION AND GIT

Future commands only. After event clearance use separate approved private V2 repository with Actions disabled before import, preserve historical workflows and release protections. Require reviewed merges with no check contexts on v2/integration. Lead owns settings. Never force, rebase shared history or push judged origin. The friend uses dedicated clone at $HOME/wp2, PLAN absolute path to this bundle. Lead records reviewed BASE SHA on integration including all dependency merges and evidence hashes. Use [single-machine setup](FRIEND.md) for the first wave. For later increments only, run from clone per task with exported TASK BASE PLAN and WORKER e.g. M03A W01.
```sh
set -eu
cd "$HOME/wp2"
git fetch origin v2/integration
git merge-base --is-ancestor "$BASE" FETCH_HEAD
git worktree add -b "v2/$TASK" "$HOME/wp2-$TASK" "$BASE"
cd "$HOME/wp2-$TASK"
codex "Read $PLAN/execution/$WORKER.md and execute only $TASK"
```
Lead foundation uses same worktree commands TASK=M00B with README prompt instead of worker command. Submit scoped commits for ordinary PR merge to v2/integration. Resolve conflict via merge and affected evidence refresh. Lead logs merge SHA before release of successor.
