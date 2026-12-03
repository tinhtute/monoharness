#!/usr/bin/env bash
# R14/R15: every `uses:` is pinned by full commit SHA with the tag in a trailing
# comment; actions/checkout is on node24 (v5 or later); every setup-bun step sets
# the same Bun 1.4.x; Dependabot updates the github-actions ecosystem.
# Usage: test-action-pins.sh [repo-root]   (default: this repository)
# A fixture self-test first proves the checker rejects an unpinned `uses:`.
set -euo pipefail

check() {
  local root="$1" rc=0 f line v
  local files=("$root"/.github/workflows/*.yml "$root/docs/guides/consumer-ci-guards.md")
  local bun=()
  for f in "${files[@]}"; do
    [ -f "$f" ] || { echo "FAIL missing $f"; rc=1; continue; }
    while IFS= read -r line; do
      case "$line" in *"uses: ./"*) continue ;; esac
      if ! printf '%s\n' "$line" | grep -Eq 'uses: *[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40} +# *v[0-9]+[0-9A-Za-z._-]*[[:space:]]*$'; then
        echo "FAIL unpinned: ${f#"$root"/}: ${line#"${line%%[![:space:]]*}"}"; rc=1; continue
      fi
      if printf '%s\n' "$line" | grep -Eq 'actions/checkout@'; then
        v=$(printf '%s\n' "$line" | sed -E 's/.*# *v([0-9]+).*/\1/')
        [ "$v" -ge 5 ] || { echo "FAIL checkout below node24 (v5+): ${f#"$root"/}"; rc=1; }
      fi
    done < <(grep -E '^[[:space:]-]*uses:' "$f" || true)
    case "$f" in *.yml)
      while IFS= read -r v; do bun+=("$v"); done < <(grep -E 'bun-version:' "$f" | sed -E 's/.*bun-version: *//; s/["'"'"']//g' || true)
      local n_setup n_ver
      n_setup=$(grep -c 'oven-sh/setup-bun@' "$f" || true); n_ver=$(grep -c 'bun-version:' "$f" || true)
      [ "$n_setup" -eq "$n_ver" ] || { echo "FAIL setup-bun without bun-version: ${f#"$root"/}"; rc=1; } ;;
    esac
  done
  if [ "${#bun[@]}" -gt 0 ]; then
    [ "$(printf '%s\n' "${bun[@]}" | sort -u | wc -l)" -eq 1 ] || { echo "FAIL differing bun-version: ${bun[*]}"; rc=1; }
    printf '%s\n' "${bun[0]}" | grep -Eq '^1\.4\.[0-9]+$' || { echo "FAIL bun-version is not 1.4.x: ${bun[0]}"; rc=1; }
  fi
  grep -Eq 'package-ecosystem: *"?github-actions"?' "$root/.github/dependabot.yml" || { echo "FAIL dependabot lacks github-actions"; rc=1; }
  return "$rc"
}

root="${1:-$(cd "$(dirname "$0")/../.." && pwd)}"

if [ "$#" -eq 0 ]; then
  fx=$(mktemp -d); trap 'rm -rf "$fx"' EXIT
  mkdir -p "$fx/.github/workflows" "$fx/docs/guides"
  printf 'version: 2\nupdates:\n  - package-ecosystem: "github-actions"\n' > "$fx/.github/dependabot.yml"
  s=0123456789abcdef0123456789abcdef01234567
  printf 'steps:\n  - uses: actions/checkout@%s # v5.0.0\n' "$s" > "$fx/.github/workflows/a.yml"
  : > "$fx/docs/guides/consumer-ci-guards.md"
  check "$fx" >/dev/null || { echo "self-test: pinned fixture rejected"; exit 1; }
  printf 'steps:\n  - uses: actions/checkout@v4\n' > "$fx/.github/workflows/a.yml"
  if check "$fx" >/dev/null; then echo "self-test: unpinned fixture accepted"; exit 1; fi
  printf 'steps:\n  - uses: actions/checkout@%s # v4.4.0\n' "$s" > "$fx/.github/workflows/a.yml"
  if check "$fx" >/dev/null; then echo "self-test: node20 checkout accepted"; exit 1; fi
fi

check "$root" && echo "action pins ok"
