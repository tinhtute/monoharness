#!/usr/bin/env bash
# R14/R15: every `uses:` is pinned by full commit SHA with the tag in a trailing
# comment; actions/checkout is on node24 (v5 or later), upload-artifact on v6+,
# download-artifact on v7+ (their first node24 majors); every setup-bun step sets
# the same Bun 1.4.x; Dependabot updates the github-actions ecosystem.
# Usage: test-action-pins.sh [repo-root]   (default: this repository)
# A fixture self-test first proves each rejection branch fires (unpinned, flow form,
# .yaml, node20 checkout, node20 upload/download-artifact, bun-version, setup-bun without version, Dependabot).
set -euo pipefail
shopt -s nullglob

check() {
  local root="$1" rc=0 f line v
  local files=("$root"/.github/workflows/*.yml "$root"/.github/workflows/*.yaml "$root/docs/guides/consumer-ci-guards.md")
  local bun=()
  for f in "${files[@]}"; do
    [ -f "$f" ] || { echo "FAIL missing $f"; rc=1; continue; }
    while IFS= read -r line; do
      case "$line" in *"uses: ./"*) continue ;; esac
      if ! printf '%s\n' "$line" | grep -Eq '["'"'"']?uses["'"'"']?: *[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40}[ ,}]([^#]*[ ])?# *v[0-9]+[0-9A-Za-z._-]*[[:space:]]*$|["'"'"']?uses["'"'"']?: *[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40} +# *v[0-9]+[0-9A-Za-z._-]*[[:space:]]*$'; then
        echo "FAIL unpinned: ${f#"$root"/}: ${line#"${line%%[![:space:]]*}"}"; rc=1; continue
      fi
      if printf '%s\n' "$line" | grep -Eq 'actions/checkout@'; then
        v=$(printf '%s\n' "$line" | sed -E 's/.*# *v([0-9]+).*/\1/')
        [ "$v" -ge 5 ] || { echo "FAIL checkout below node24 (v5+): ${f#"$root"/}"; rc=1; }
      fi
      if printf '%s\n' "$line" | grep -Eq 'actions/upload-artifact@'; then
        v=$(printf '%s\n' "$line" | sed -E 's/.*# *v([0-9]+).*/\1/')
        [ "$v" -ge 6 ] || { echo "FAIL upload-artifact below node24 (v6+): ${f#"$root"/}"; rc=1; }
      fi
      if printf '%s\n' "$line" | grep -Eq 'actions/download-artifact@'; then
        v=$(printf '%s\n' "$line" | sed -E 's/.*# *v([0-9]+).*/\1/')
        [ "$v" -ge 7 ] || { echo "FAIL download-artifact below node24 (v7+): ${f#"$root"/}"; rc=1; }
      fi
    done < <(grep -E '^[^#]*(^|[[:space:]{,-])["'"'"']?uses["'"'"']?:' "$f" || true)
    case "$f" in *.yml|*.yaml)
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
  s=0123456789abcdef0123456789abcdef01234567
  good="  - uses: actions/checkout@$s # v5.0.0"
  # fixture <workflow-line> <bun-version|-> <dependabot-ecosystem> [workflow-file]
  fixture() {
    rm -rf "$fx/r"; mkdir -p "$fx/r/.github/workflows" "$fx/r/docs/guides"
    printf 'steps:\n%s\n' "$1" > "$fx/r/.github/workflows/${4:-a.yml}"
    [ "$2" = - ] || printf '  - uses: oven-sh/setup-bun@%s # v2.2.0\n    with:\n      bun-version: %s\n' "$s" "$2" >> "$fx/r/.github/workflows/${4:-a.yml}"
    printf 'updates:\n  - package-ecosystem: "%s"\n' "$3" > "$fx/r/.github/dependabot.yml"
    : > "$fx/r/docs/guides/consumer-ci-guards.md"
  }
  accept() { fixture "$@"; check "$fx/r" >/dev/null || { echo "self-test: $T rejected"; exit 1; }; }
  reject() { fixture "$@"; if check "$fx/r" >/dev/null; then echo "self-test: $T accepted"; exit 1; fi; }
  T="pinned fixture";                accept "$good" 1.4.5 github-actions
  T="flow form pinned";             accept "  - { uses: actions/checkout@$s } # v5.0.0" - github-actions
  T="unpinned checkout";            reject "  - uses: actions/checkout@v4" - github-actions
  T="unpinned non-checkout";        reject "  - uses: actions/cache@v4" - github-actions
  T="tag with version comment";     reject "  - uses: actions/cache@v4 # v2.2.0" - github-actions
  T="sha without comment";     reject "  - uses: actions/cache@$s" - github-actions
  T="flow form unpinned";           reject "  - { uses: actions/checkout@v4 }" - github-actions
  T="unpinned in .yaml";            reject "  - uses: actions/cache@v4" - github-actions b.yaml
  T="node20 checkout";              reject "  - uses: actions/checkout@$s # v4.4.0" - github-actions
  T="node20 upload-artifact";       reject "  - uses: actions/upload-artifact@$s # v4.6.2" - github-actions
  T="node24 upload-artifact";       accept "  - uses: actions/upload-artifact@$s # v7.0.2" - github-actions
  T="node20 download-artifact";     reject "  - uses: actions/download-artifact@$s # v6.0.0" - github-actions
  T="node24 download-artifact";     accept "  - uses: actions/download-artifact@$s # v8.0.2" - github-actions
  T="bun-version 1.3.4";            reject "$good" 1.3.4 github-actions
  T="bun-version floating";         reject "$good" latest github-actions
  T="quoted key unpinned";          reject '  - "uses": actions/checkout@v4' - github-actions
  T="single-quoted key unpinned";   reject "  - 'uses': actions/checkout@v4" - github-actions
  T="quoted key pinned";            accept "  - \"uses\": actions/checkout@$s # v5.0.0" - github-actions
  T="two bun versions";             reject "$good
  - uses: oven-sh/setup-bun@$s # v2.2.0
    with:
      bun-version: 1.4.6" 1.4.5 github-actions
  T="setup-bun without version";    reject "$good
  - uses: oven-sh/setup-bun@$s # v2.2.0" - github-actions
  T="dependabot lacks github-actions"; reject "$good" 1.4.5 bun
fi

check "$root" && echo "action pins ok"
