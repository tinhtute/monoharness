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
# is shared by every row that cites it. A row passes when its command exits 0 and
# the output holds every " # expect: <line>" the row appends. A proof that could
# pass whether its rule is tested fails as "unselective": each "&&" segment must be
# "cd cli", a bun test naming its test with -t, a scripts/ci/*.sh run with an
# expect, or a grep -q; anything else (true, echo, ...) is a hollow segment. A
# bun test proof whose output lacks a non-zero "N pass" per bun test ran no test.
# A row whose proof is "-" and whose
# enforced_after starts "proof gap:" is GAP: listed and counted, never PASS.
# A proof that names a scripts/ci/*.sh or cli/tests/unit/*/*.test.ts file that
# does not exist fails with "missing".
# Proofs build zhrn from cli/ themselves; nothing here reads zhrn from PATH.
# cli/node_modules must be installed: without TypeScript the R7 bun fixtures in
# test-guards.sh skip, so the runner refuses before any row instead.
#
# Exit codes: 0 every row passed (or --list printed a complete table);
# 1 a row failed or a group count is wrong; 2 usage error, unreadable table or
# cli/node_modules not installed.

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

if [ ! -f "$ROOT/cli/node_modules/typescript/package.json" ]; then
  echo "refused: cli/node_modules: not installed, so bun tests cannot run and the R7 bun fixtures in test-guards.sh skip; next: cd cli && bun install --frozen-lockfile" >&2
  exit 2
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
  for p in $(printf '%s\n' "$1" | grep -oE 'tests/unit/[a-z]+/[A-Za-z0-9._-]+\.test\.ts'); do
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
      (cd "$ROOT" && bash -c "$1") > "$cache/$key.raw" 2>&1 < /dev/null
      echo "$?" > "$cache/$key.rc"
      sed 's/^[[:space:]]*//' "$cache/$key.raw" > "$cache/$key.out"
      echo "rc=$(cat "$cache/$key.rc"): $(grep -v '^[[:space:]]*$' "$cache/$key.out" | tail -n 1)" > "$cache/$key.why"
    fi
  fi
  printf '%s' "$key"
}

EXPECT=' # expect: '

# unselective <command> <expect count>: why the proof could pass without its rule, or nothing.
unselective() {
  local rest=$1 seg
  while :; do
    seg=${rest%%" && "*}
    case "$seg" in
      "cd cli") ;;
      "bun test "*" -t '"*"'") ;;
      "bun test"*) echo "bun test without a -t filter naming the test: '$seg'"; return ;;
      "bash scripts/ci/"*.sh|"bash scripts/ci/"*".sh --range")
        [ "$2" -gt 0 ] || { echo "a scripts/ci run without an expect line naming the case"; return; } ;;
      "grep -q '"*"' "*) ;;
      *) echo "hollow segment '$seg': not a named bun test, an expected scripts/ci line or a grep -q"; return ;;
    esac
    [ "$seg" != "$rest" ] || return 0
    rest=${rest#*" && "}
  done
}

# ran_tests <command> <output>: nothing when every bun test in the command passed at least one test.
ran_tests() {
  local want have
  want=$(printf '%s\n' "$1" | grep -o 'bun test ' | grep -c .)
  [ "$want" -gt 0 ] || return 0
  have=$(grep -cE '^[1-9][0-9]* pass$' "$2")
  if grep -qxF '0 pass' "$2" || [ "$have" -lt "$want" ]; then
    echo "ran no test: $have of $want bun test run(s) report a non-zero pass count"
  fi
}

pass=0; fail=0; gap=0; failed_ids=""; gap_ids=""
while IFS="$TAB" read -r id group _statement proof after; do
  if [ "$proof" = - ]; then
    case "$after" in
      "proof gap:"*)
        echo "GAP  $id [$group]: ${after#proof gap: }"
        gap=$((gap + 1)); gap_ids="$gap_ids $id"
        ;;
      *)
        echo "FAIL $id [$group]: proof \"-\" without a \"proof gap:\" note"
        fail=$((fail + 1)); failed_ids="$failed_ids $id"
        ;;
    esac
    continue
  fi
  command=${proof%%"$EXPECT"*}
  expects=()
  rest=${proof#"$command"}
  while [ -n "$rest" ]; do
    rest=${rest#"$EXPECT"}
    expects+=("${rest%%"$EXPECT"*}")
    case "$rest" in *"$EXPECT"*) rest=$EXPECT${rest#*"$EXPECT"} ;; *) rest="" ;; esac
  done
  why=$(unselective "$command" "${#expects[@]}")
  if [ -n "$why" ]; then
    echo "FAIL $id [$group]: $proof — unselective: $why"
    fail=$((fail + 1)); failed_ids="$failed_ids $id"
    continue
  fi
  key=$(run_proof "$command")
  why=""
  if [ "$(cat "$cache/$key.rc")" != 0 ]; then
    why=$(cat "$cache/$key.why")
  else
    why=$(ran_tests "$command" "$cache/$key.out")
    for want in "${expects[@]+"${expects[@]}"}"; do
      [ -z "$why" ] || break
      grep -qxF -- "$want" "$cache/$key.out" || { why="output lacks the line '$want'"; break; }
    done
  fi
  if [ -z "$why" ]; then
    echo "PASS $id [$group]: $proof"
    pass=$((pass + 1))
  else
    echo "FAIL $id [$group]: $proof — $why"
    fail=$((fail + 1)); failed_ids="$failed_ids $id"
  fi
done < <(rows)

echo "rows: $total, pass: $pass, fail: $fail, gap: $gap"
[ -z "$failed_ids" ] || echo "failed:$failed_ids"
[ -z "$gap_ids" ] || echo "proof gaps (no test yet):$gap_ids"
[ "$fail" = 0 ] && [ -z "${counts_failed:-}" ] || exit 1
exit 0
