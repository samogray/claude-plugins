#!/usr/bin/env bash
# Prove a release patch applies cleanly in a separate worktree at HEAD.
# Usage: scripts/check-patch.sh release.patch
set -euo pipefail
patch="$(cd "$(dirname "${1:?usage: check-patch.sh <patch>}")" && pwd)/$(basename "$1")"
[ -s "$patch" ] || { echo "Patch is empty: $patch" >&2; exit 1; }
wt="$(mktemp -d)/wt"
trap 'git worktree remove --force "$wt" >/dev/null 2>&1 || true' EXIT
git worktree add --quiet --detach "$wt" HEAD
git -C "$wt" apply --check "$patch"
git -C "$wt" apply "$patch"
echo "OK: $(basename "$patch") applies cleanly on $(git rev-parse --short HEAD)"
git -C "$wt" diff --stat
