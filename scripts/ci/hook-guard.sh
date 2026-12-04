#!/usr/bin/env bash
# CI hook-guard (issue #210): enforce ZGUARD-CORE from the trusted base
# revision, not from the commit under test, so a commit cannot neuter its own
# guard. When the range edits scripts/install-git-hooks.sh, the head guard runs
# as well and both must pass.
#
# Usage: bash scripts/ci/hook-guard.sh <push|pr>
# Env:   ZHRN_HEAD_SHA, ZHRN_BEFORE_SHA (push), ZHRN_BASE_REF (pr),
#        ZHRN_DEFAULT_BRANCH (fallback base, default origin/master)
set -uo pipefail

event="${1:-}"
installer=scripts/install-git-hooks.sh
head="${ZHRN_HEAD_SHA:-HEAD}"
zero=0000000000000000000000000000000000000000

# The trust anchor is chosen here, not by the guard's own revspec: a head guard
# could otherwise report its own commit as the base.
case "$event" in
  pr) anchor="${ZHRN_BASE_REF:-}" ;;
  push) anchor="${ZHRN_BEFORE_SHA:-}" ;;
  *) echo "usage: hook-guard.sh <push|pr>" >&2; exit 2 ;;
esac
[ "$anchor" = "$zero" ] && anchor=""
if [ -z "$anchor" ] || ! git rev-parse --verify --quiet "${anchor}^{commit}" >/dev/null 2>&1; then
  anchor=$(git merge-base "${ZHRN_DEFAULT_BRANCH:-origin/master}" "$head" 2>/dev/null) || anchor=""
fi
if [ -z "$anchor" ]; then
  echo "❌ HOOK-GUARD FAILED CLOSED: no trusted base revision resolves for event '$event'." >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# BRIDGE-zhrn-0.41 BEGIN
# One release of mixed revisions: a base core from before the rename uses the # BRIDGE-zhrn-0.41
# old function prefix and env names. Alias its functions to zhrn_* and hand it
# the ZHRN_* values; old env names are never read as input.
zhrn_bridge_old_core() { # BRIDGE-zhrn-0.41
  local v f # BRIDGE-zhrn-0.41
  for v in $(compgen -e); do case "$v" in ZHARNESS_*) unset "$v" ;; esac; done # BRIDGE-zhrn-0.41
  for v in $(compgen -e); do case "$v" in ZHRN_*) export "ZHARNESS_${v#ZHRN_}=${!v}" ;; esac; done # BRIDGE-zhrn-0.41
  for f in $(compgen -A function); do case "$f" in zharness_*) eval "zhrn_${f#zharness_}() { $f \"\$@\"; }" ;; esac; done # BRIDGE-zhrn-0.41
} # BRIDGE-zhrn-0.41
# BRIDGE-zhrn-0.41 END

extract() { # <rev> <out-file>
  git show "$1:$installer" 2>/dev/null |
    awk '$0=="# ZGUARD-CORE-BEGIN"{on=1;next} $0=="# ZGUARD-CORE-END"{on=0} on' > "$2"
  local fn p=zhrn
  grep -q '^zhrn_guard_revspec()' "$2" || p=zharness # BRIDGE-zhrn-0.41
  for fn in guard_entries_of_file guard_at_most_one_active_plan \
    guard_completed_plan_phases_done guard_revspec guard_plan_paths; do
    grep -q "^${p}_$fn()" "$2" || return 1
  done
}

run_guard() ( # <guard-file> <label>
  # shellcheck disable=SC1090
  source "$1"
  declare -F zhrn_guard_revspec >/dev/null || zhrn_bridge_old_core # BRIDGE-zhrn-0.41
  echo "== $2 guard"
  failed=0
  zhrn_guard_at_most_one_active_plan "$(git rev-parse --show-toplevel)" || failed=1
  revspec=$(zhrn_guard_revspec "$event") || exit 1
  gbase=$(printf '%s' "$revspec" | cut -f1)
  ghead=$(printf '%s' "$revspec" | cut -f2)
  echo "guarding range $gbase..$ghead"
  # R7 for Bun is a property of the range, not of a plan; a base core that
  # predates it has no such function.
  if declare -F zhrn_guard_bun_hollow_tests >/dev/null &&
    ! zhrn_guard_bun_hollow_tests "$gbase" "$ghead"; then failed=1; fi
  plans=$(zhrn_guard_plan_paths "$gbase" "$ghead")
  if [ -z "$plans" ]; then echo "no plan changes in range"; exit $failed; fi
  printf 'plans in range:\n%s\n' "$plans"
  mkdir -p "$tmp/$2"
  zhuards_guard_plans "$plans" "$gbase" "$ghead" "$tmp/$2" || failed=1
  while IFS= read -r f; do
    case "$f" in .monows/plans/completed/*) ;; *) continue ;; esac
    git show "$ghead:$f" > "$tmp/$2/completed.md"
    zhrn_guard_completed_plan_phases_done "$f" "$tmp/$2/completed.md" || failed=1
  done <<< "$plans"
  exit $failed
)

if ! extract "$anchor" "$tmp/base.sh"; then
  echo "❌ HOOK-GUARD FAILED CLOSED: $anchor carries no complete ZGUARD-CORE in $installer." >&2
  exit 1
fi
echo "guard source: $anchor (base)"
rc=0
run_guard "$tmp/base.sh" base || rc=1

if ! git diff --quiet "$anchor" "$head" -- "$installer"; then
  echo "guard source: $head (head; $installer changed in range)"
  if extract "$head" "$tmp/head.sh"; then
    run_guard "$tmp/head.sh" head || rc=1
  else
    echo "❌ HOOK-GUARD: the head $installer carries no complete ZGUARD-CORE." >&2
    rc=1
  fi
fi
exit $rc
