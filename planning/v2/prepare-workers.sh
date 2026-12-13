#!/bin/sh
# Usage: sh planning/v2/prepare-workers.sh [--prepare ACCEPTED_M00_SHA]
set -eu
root=$(git rev-parse --show-toplevel)
cd "$root"
parent="$root-workers"
tasks='W01:M03A W02:M04A W03:M02A W04:M07A W05:M05A W06:M08A W09:M13A W10:M01A'
for pair in $tasks; do
    worker=${pair%:*}
    task=${pair#*:}
    printf '%s  %s  v2/%s  %s/%s\n' "$worker" "$task" "$task" "$parent" "$task"
done
[ "$#" -gt 0 ] || exit 0
stop() { echo "$1" >&2; exit 1; }
[ "$#" -eq 2 ] && [ "$1" = --prepare ] || stop 'Expected --prepare ACCEPTED_M00_SHA'
base=$(git rev-parse --verify refs/heads/v2/integration) || stop 'Missing local V2 integration branch'
[ "$base" = "$2" ] || stop 'Supply the full accepted M00 integration tip'
[ "$(git symbolic-ref -q HEAD)" = refs/heads/v2/integration ] || stop 'Use the isolated integration checkout'
[ -z "$(git status --porcelain)" ] || stop 'Integration checkout must be clean'
git show "$base:planning/v2/integration-ledger.md" | grep -Fxq 'M00B ACCEPTED FOR FIRST WAVE' || stop 'Missing lead acceptance'
for path in shared/v2 spec/v2 blueprint/v2 tools/v2/check.mjs; do
    git cat-file -e "$base:$path" || stop "Missing foundation: $path"
done
for pair in $tasks; do
    worker=${pair%:*}
    task=${pair#*:}
    git cat-file -e "$base:planning/v2/execution/$worker.md"
    if git show-ref --verify --quiet "refs/heads/v2/$task"; then
        tip=$(git rev-parse "refs/heads/v2/$task")
        git merge-base --is-ancestor "$tip" "$base" || stop "Branch diverged: v2/$task"
        if git worktree list --porcelain | grep -Fxq "branch refs/heads/v2/$task"; then
            stop "Branch in use: v2/$task"
        fi
    fi
    [ ! -e "$parent/$task" ] && [ ! -L "$parent/$task" ] || stop "Path occupied: $task"
done
mkdir -p "$parent"
for pair in $tasks; do
    task=${pair#*:}
    if git show-ref --verify --quiet "refs/heads/v2/$task"; then
        git worktree add "$parent/$task" "v2/$task"
        git -C "$parent/$task" merge --ff-only "$base"
    else
        git worktree add -b "v2/$task" "$parent/$task" "$base"
    fi
done
