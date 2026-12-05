#!/usr/bin/env bash
# test-plan-invariants.sh — run the proof of every row of the plan invariant table (R14).
#
# Usage:
#   bash scripts/ci/test-plan-invariants.sh          run every row's proof; PASS/FAIL per row
#   bash scripts/ci/test-plan-invariants.sh --list   print the table without running anything
#
# The table is scripts/ci/plan-invariants.tsv: one row per Q1 invariant, columns
# id, group, statement, proof, where enforced after. Groups and their Q1 counts:
# A commit-time guards 18, B hook integrity 5, C write-script preconditions 17,
# D prose-only rules 15. Both modes fail when a group count drifts from Q1.
# Each distinct proof command runs once, from the repository root, and its result
# is shared by every row that cites it. A proof that names a scripts/ci/*.sh or
# cli/tests/unit/plan/*.test.ts file that does not exist fails with "missing".
# Proofs build zhrn from cli/ themselves; nothing here reads zhrn from PATH.
#
# Exit codes: 0 every row passed (or --list printed a complete table);
# 1 a row failed or a group count is wrong; 2 usage error or unreadable table.

set -uo pipefail
LC_ALL=C
export LC_ALL

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
TABLE="$ROOT/scripts/ci/plan-invariants.tsv"
TAB=$(printf '\t')

usage() { sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

mode=run
case "${1:-}" in
  "") ;;
  --list) mode=list ;;
  -h|--help) usage; exit 0 ;;
  *) echo "test-plan-invariants: unknown argument: $1" >&2; usage >&2; exit 2 ;;
esac
[ $# -le 1 ] || { echo "test-plan-invariants: too many arguments" >&2; exit 2; }
[ -r "$TABLE" ] || { echo "test-plan-invariants: cannot read $TABLE" >&2; exit 2; }

# rows: the table without comments, blank lines or the header.
rows() { grep -v -e '^#' -e '^$' -e "^id${TAB}" "$TABLE"; }

check_counts() {
  local g want have ok=0
  for g in A:18 B:5 C:17 D:15; do
    want=${g#*:}
    have=$(rows | awk -F'\t' -v g="${g%%:*}" '$2 == g' | grep -c .)
    if [ "$have" != "$want" ]; then
      echo "FAIL count: group ${g%%:*} has $have rows, Q1 has $want" >&2
      ok=1
    fi
  done
  bad=$(rows | awk -F'\t' 'NF != 5' | grep -c .)
  if [ "$bad" != 0 ]; then echo "FAIL table: $bad row(s) without exactly 5 columns" >&2; ok=1; fi
  return "$ok"
}

total=$(rows | grep -c .)

if [ "$mode" = list ]; then
  echo "invariant | statement | proof or repro | where enforced after"
  rows | awk -F'\t' '{ printf "%s [%s] | %s | %s | %s\n", $1, $2, $3, $4, $5 }'
  echo "rows: $total (A 18 guards, B 5 hook integrity, C 17 write-script preconditions, D 15 prose rules)"
  check_counts || exit 1
  exit 0
fi

check_counts || counts_failed=1
cache=$(mktemp -d "${TMPDIR:-/tmp}/plan-invariants.XXXXXX") || exit 2
trap 'rm -rf "$cache"' EXIT

# missing_paths <proof>: files the proof names that this checkout lacks.
missing_paths() {
  local p out=""
  for p in $(printf '%s\n' "$1" | grep -oE 'scripts/ci/[A-Za-z0-9._-]+\.sh'); do
    [ -f "$ROOT/$p" ] || out="$out $p"
  done
  for p in $(printf '%s\n' "$1" | grep -oE 'tests/unit/plan/[A-Za-z0-9._-]+\.test\.ts'); do
    [ -f "$ROOT/cli/$p" ] || out="$out cli/$p"
  done
  printf '%s' "${out# }"
}

# run_proof <proof>: run once, leave rc and a one-line reason in the cache.
run_proof() {
  local key missing
  key=$(printf '%s' "$1" | cksum | awk '{print $1}')
  if [ ! -f "$cache/$key.rc" ]; then
    missing=$(missing_paths "$1")
    if [ -n "$missing" ]; then
      echo 127 > "$cache/$key.rc"
      echo "missing $missing (unit not landed)" > "$cache/$key.why"
    else
      echo "== running: $1" >&2
      (cd "$ROOT" && bash -c "$1") > "$cache/$key.out" 2>&1 < /dev/null
      echo "$?" > "$cache/$key.rc"
      echo "rc=$(cat "$cache/$key.rc"): $(grep -v '^[[:space:]]*$' "$cache/$key.out" | tail -n 1)" > "$cache/$key.why"
    fi
  fi
  printf '%s' "$key"
}

pass=0; fail=0; failed_ids=""
while IFS="$TAB" read -r id group _statement proof _after; do
  key=$(run_proof "$proof")
  if [ "$(cat "$cache/$key.rc")" = 0 ]; then
    echo "PASS $id [$group]: $proof"
    pass=$((pass + 1))
  else
    echo "FAIL $id [$group]: $proof — $(cat "$cache/$key.why")"
    fail=$((fail + 1)); failed_ids="$failed_ids $id"
  fi
done < <(rows)

echo "rows: $total, pass: $pass, fail: $fail"
[ -z "$failed_ids" ] || echo "failed:$failed_ids"
[ "$fail" = 0 ] && [ -z "${counts_failed:-}" ] || exit 1
exit 0
