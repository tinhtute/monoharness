#!/usr/bin/env bash
# release-guard.sh — keep the release surfaces in step with cli/Cargo.toml.
#
# Always:
#   README.md "Current release: v<version>" names the version in cli/Cargo.toml.
# Only on a release cut (cli/Cargo.toml is not the version of the newest cli/v* tag
# reachable from HEAD):
#   CHANGELOG.md has a dated "## [v<version>] — YYYY-MM-DD" section, and every pull
#   request merged since that tag is cited in it as #N, or is listed in
#   .changelogignore as "N # reason". The release PR itself (title starting
#   "chore(release)") needs no entry.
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

ver="$(sed -n 's/^version = "\(.*\)"$/\1/p' cli/Cargo.toml | head -n 1)"
[ -n "$ver" ] || { echo "release-guard: no version in cli/Cargo.toml" >&2; exit 1; }

readme="$(sed -n 's/.*Current release: v\([0-9][^;[:space:]]*\);.*/\1/p' README.md | head -n 1)"
[ "$readme" = "$ver" ] ||
  bad "README.md says \"Current release: v${readme:-?}\", cli/Cargo.toml says $ver"

tag="$(git describe --tags --match 'cli/v*' --abbrev=0 HEAD 2>/dev/null || true)"
if [ -z "$tag" ]; then
  bad "no cli/v* tag reachable from HEAD (shallow clone? fetch full history and tags)"
elif [ "${tag#cli/v}" = "$ver" ]; then
  echo "release-guard: $ver is the tagged release; no release cut to check"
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
    n="$(git log -1 --format=%s "$sha" | grep -oiE 'pull request #[0-9]+' | grep -oE '[0-9]+$' | head -n 1 || true)"
    [ -n "$n" ] || continue
    title="$(git log -1 --format=%b "$sha" | sed -n '/[^[:space:]]/{p;q;}')"
    case "$title" in 'chore(release)'*) continue ;; esac
    total=$((total + 1))
    case " $exempt " in *" $n "*) continue ;; esac
    printf '%s\n' "$section" | grep -qE "#$n([^0-9]|\$)" || missing="$missing #$n"
  done <<EOF
$(git log --merges --format=%H "$tag..HEAD")
EOF
  if [ -n "$missing" ]; then
    bad "CHANGELOG.md [v$ver] cites none of:$missing (merged since $tag). Cite each as #N in an entry, or add \"N # reason\" to .changelogignore"
  fi
  echo "release-guard: release cut $tag -> $ver, $total merged pull request(s) checked"
fi

[ "$fail" -eq 0 ] && echo "release-guard OK ($ver)"
exit "$fail"
