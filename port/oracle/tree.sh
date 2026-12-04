#!/usr/bin/env bash
# Print the directory holding the last Laravel version of the panel, building it on
# first use. The PHP app is no longer in the working tree; the oracle runs from a
# `git archive` of the commit in port/oracle/LARAVEL_COMMIT (the last commit that had
# it), with vendor/, .env and public/build added once:
#   port/oracle/tree.sh            # -> port/oracle/.cache/laravel/<sha>
# Env: LARAVEL_COMMIT=<rev> to use another commit.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
rev="${LARAVEL_COMMIT:-$(tr -d '[:space:]' < "$here/LARAVEL_COMMIT")}"
sha="$(git -C "$repo" rev-parse --verify --quiet "$rev^{commit}")" || {
    echo "tree.sh: commit $rev is not in this clone (fetch the full history: git fetch --unshallow)" >&2
    exit 1
}
tree="$here/.cache/laravel/$sha"

if [ ! -f "$tree/artisan" ]; then
    echo "tree.sh: extracting $sha into $tree" >&2
    rm -rf "$tree.tmp"
    mkdir -p "$tree.tmp"
    git -C "$repo" archive "$sha" | tar -x -C "$tree.tmp"
    rm -rf "$tree"
    mv "$tree.tmp" "$tree"
fi
echo "$tree"
