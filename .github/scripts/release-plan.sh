#!/usr/bin/env bash
# Decides whether main is worth a release, which version it is, and writes its
# notes. Used by .github/workflows/release.yml.
#
#   REPO      owner/name
#   BUMP      major, minor or patch
#   REF_NAME  the branch the workflow runs on
#   GH_TOKEN  a token that can read the repository and its checks
set -euo pipefail

out="${GITHUB_OUTPUT:-/dev/stdout}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
notes="${RUNNER_TEMP:-/tmp}/notes.md"
sha="${GITHUB_SHA:-$(git rev-parse HEAD)}"

skip() {
    echo "$1" | tee -a "$summary"
    echo "release=false" >> "$out"
    exit 0
}

if [ "${REF_NAME:-main}" != "main" ]; then
    echo "::error::Releases are cut from main, not ${REF_NAME}."
    exit 1
fi

previous="$(git tag --list 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"
if [ -z "$previous" ]; then
    echo "::error::No release tag to count up from."
    exit 1
fi
if ! git merge-base --is-ancestor "$previous" "$sha"; then
    echo "::error::$previous isn't part of main's history."
    exit 1
fi

# Only what a running panel is made of counts as something to release.
if git diff --quiet "$previous" "$sha" -- . ':(exclude).github' ':(exclude)tests' ':(exclude)docs' ':(exclude,glob)**/*.md'; then
    skip "Nothing a panel would run has changed since $previous."
fi

ci="$(gh api "repos/$REPO/commits/$sha/check-runs?check_name=ci-ok&per_page=100" --jq '[.check_runs[].conclusion] | if length == 0 then "missing" elif all(. == "success") then "success" else "failed" end')"
if [ "$ci" != "success" ]; then
    echo "::error::CI on main (${sha:0:7}) is $ci, so nothing was released. Run this again once it's green."
    exit 1
fi

IFS=. read -r major minor patch <<< "${previous#v}"
case "$BUMP" in
    major) version="$((major + 1)).0.0" ;;
    minor) version="$major.$((minor + 1)).0" ;;
    patch) version="$major.$minor.$((patch + 1))" ;;
    *) echo "::error::Unknown bump: $BUMP"; exit 1 ;;
esac

changes=""
dependencies=""
while IFS=$'\t' read -r subject login; do
    [ -n "$subject" ] || continue
    case "$login" in
        'dependabot[bot]') dependencies+="- $subject"$'\n' ;;
        '') changes+="- $subject"$'\n' ;;
        *) changes+="- $subject, by @$login"$'\n' ;;
    esac
done < <(gh api "repos/$REPO/compare/$previous...$sha" --paginate --jq '.commits[] | [(.commit.message | split("\n")[0]), (.author.login // "")] | @tsv')

{
    if [ -n "$changes" ]; then
        printf '## Changes\n\n%s\n' "$changes"
    fi
    if [ -n "$dependencies" ]; then
        printf '## Dependencies\n\n%s\n' "$dependencies"
    fi
    cat << UPGRADING
## Upgrading

Click Update in Settings › General, or run this on the server:

\`\`\`sh
serveros-panel upgrade
\`\`\`

Everything in this release: https://github.com/$REPO/compare/$previous...v$version
UPGRADING
} > "$notes"

{
    echo "release=true"
    echo "version=$version"
} >> "$out"
{
    echo "### v$version, after $previous"
    echo
    cat "$notes"
} >> "$summary"
