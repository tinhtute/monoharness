#!/usr/bin/env bash
# release-guard.sh — keep the release surfaces in step with cli/package.json.
#
# Always:
#   README.md "Current release: v<version>" names the version in cli/package.json.
# Only on a release cut (cli/package.json is ahead of the highest cli/v* tag merged
# into HEAD, prerelease tags aside):
#   CHANGELOG.md has a dated "## [v<version>] — YYYY-MM-DD" section, and every pull
#   request merged since that tag is cited in it as #N, or is listed in
#   .changelogignore as "N # reason". A pull request is a first-parent commit whose
#   subject says "pull request #N" (a merge) or ends in "(#N)" (a squash). The one
#   that changes the version line of cli/package.json is the release PR and needs no
#   entry.
# A version behind that tag fails. Between the release PR's merge and the tag push,
# another merged pull request fails the guard until it is cited: push the tag first.
#
# Usage: bash scripts/ci/release-guard.sh
# Env:   RELEASE_GUARD_ROOT (default: this repository), for the fixtures.
# Needs full history and tags: with no cli/v* tag reachable it fails instead of
# passing on an empty range (a shallow CI checkout).
# Exit: 0 ok; 1 a check failed.
set -euo pipefail

root="${RELEASE_GUARD_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$root"
fail=0
bad() { echo "release-guard: $*" >&2; fail=1; }

ver="$(awk -F'"' '/^  "version":/ { print $4 }' cli/package.json | head -n 1)"
[ -n "$ver" ] || { echo "release-guard: no version in cli/package.json" >&2; exit 1; }

readme="$(sed -n 's/.*Current release: v\([0-9][^;[:space:]]*\);.*/\1/p' README.md | head -n 1)"
[ "$readme" = "$ver" ] ||
  bad "README.md says \"Current release: v${readme:-?}\", cli/package.json says $ver"

# A prerelease tag (cli/v0.2.0-rc.1) is not a release baseline.
tag="$(git tag --merged HEAD --list 'cli/v*' --sort=-v:refname | grep -vE '^cli/v.*-' | head -n 1 || true)"
if [ -z "$tag" ]; then
  bad "no cli/v* tag reachable from HEAD (shallow clone? fetch full history and tags)"
elif [ "${tag#cli/v}" = "$ver" ]; then
  echo "release-guard: $ver is the tagged release; no release cut to check"
elif [ "$(printf '%s\n%s\n' "${tag#cli/v}" "$ver" | sort -V | tail -n 1)" != "$ver" ]; then
  bad "cli/package.json says $ver, behind the tag $tag"
else
  section="$(awk -v h="## [v$ver] — " '
    index($0, h) == 1 && $0 ~ /— [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ { on = 1; next }
    on && /^## / { exit }
    on { print }' CHANGELOG.md)"
  if [ -z "$section" ]; then
    bad "CHANGELOG.md has no dated \"## [v$ver] — YYYY-MM-DD\" section with entries"
  fi
  exempt=""
  if [ -f .changelogignore ]; then
    while IFS= read -r line; do
      case "$line" in ''|'#'*) continue ;; esac
      n="${line%%[!0-9]*}"
      reason="$(printf '%s' "${line#"$n"}" | sed -n 's/^[[:space:]]*#[[:space:]]*\(.*[^[:space:]]\)[[:space:]]*$/\1/p')"
      if [ -z "$n" ] || [ -z "$reason" ]; then
        bad ".changelogignore: \"$line\" is not \"N # reason\""
      else
        exempt="$exempt $n"
      fi
    done < .changelogignore
  fi
  missing=""
  total=0
  while IFS= read -r sha; do
    [ -n "$sha" ] || continue
    subject="$(git log -1 --format=%s "$sha")"
    n="$(printf '%s\n' "$subject" | grep -oiE 'pull request #[0-9]+' | grep -oE '[0-9]+$' | head -n 1 || true)"
    [ -n "$n" ] || n="$(printf '%s\n' "$subject" | sed -n 's/.*(#\([0-9][0-9]*\))$/\1/p')"
    [ -n "$n" ] || continue
    # The release PR: the one whose change sets the version line.
    if git diff "$sha^1" "$sha" -- cli/package.json | grep -q '^+  "version":'; then continue; fi
    total=$((total + 1))
    case " $exempt " in *" $n "*) continue ;; esac
    printf '%s\n' "$section" | grep -qE "#$n([^0-9]|\$)" || missing="$missing #$n"
  done <<EOF
$(git log --first-parent --format=%H "$tag..HEAD")
EOF
  if [ -n "$missing" ]; then
    bad "CHANGELOG.md [v$ver] cites none of:$missing (merged since $tag). Cite each as #N in an entry, or add \"N # reason\" to .changelogignore"
  fi
  echo "release-guard: release cut $tag -> $ver, $total merged pull request(s) checked"
fi

[ "$fail" -eq 0 ] && echo "release-guard OK ($ver)"
exit "$fail"
