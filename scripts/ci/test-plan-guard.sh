#!/usr/bin/env bash
# Fixture test for "zhrn plan guard" in throwaway repositories (plan
# zhrn-plan-state, guard/T3; R7, R8, R13).
#
#   bash scripts/ci/test-plan-guard.sh             staged diffs: hand edits refused, verb-made diffs accepted, C1-C8
#   bash scripts/ci/test-plan-guard.sh --trailer   the commit trailer and the subject-only conventional check
#   bash scripts/ci/test-plan-guard.sh --range     guard --range <base>..<head>
#
# zhrn is built from cli/ on this checkout, never taken from PATH: no release
# carries "plan" (NG1). Every case prints PASS or FAIL; one FAIL exits 1.
#
# Q1 counterexamples, as decided (G4):
#   C1 close with a phase that has no verdict            refused
#   C2 same-session final close                          refused on high-risk; accepted on normal (Q16)
#   C3 copy to completed/ instead of git mv              refused
#   C4 Goal placeholders                                 dropped per Q20 (the body is prose); a phase without proofs is refused
#   C5 phase lines rewritten by hand                     refused
#   C6 APPROVED that skips the proofs                    refused: every new APPROVED line re-runs them
#   C7                                                   Q1 lists none
#   C8 close over only REQUEST_CHANGES                   refused
set -euo pipefail

MODE="default"
case "${1-}" in
  "") ;;
  --trailer) MODE="trailer" ;;
  --range) MODE="range" ;;
  -h | --help)
    sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    echo "usage: test-plan-guard.sh [--trailer|--range]" >&2
    exit 2
    ;;
esac

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
command -v bun >/dev/null 2>&1 || { echo "FAIL: bun is not on PATH" >&2; exit 1; }
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Nothing of the caller's git or zhrn setup leaks into the throwaway repositories.
export HOME="$WORK/home" XDG_CONFIG_HOME="$WORK/xdg" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE ZHRN_DEFAULT_BRANCH
mkdir -p "$HOME" "$XDG_CONFIG_HOME"

(cd "$ROOT/cli" && bun build src/cli.ts --target bun --outfile "$WORK/zhrn.js" >/dev/null) ||
  { echo "FAIL: cannot build zhrn from cli/" >&2; exit 1; }
zhrn() { bun "$WORK/zhrn.js" "$@"; }
printf '#!/bin/sh\nexec bun "%s/zhrn.js" plan guard "$@"\n' "$WORK" > "$WORK/zhrn-guard"
chmod +x "$WORK/zhrn-guard"
guard() { zhrn plan guard "$@"; }
# Never a skip: a build without the guard fails this script.
git init -q "$WORK/probe"
RC=0
OUT=$(cd "$WORK/probe" && guard --staged 2>&1) || RC=$?
if [ "$RC" -ne 0 ]; then
  echo "FAIL: the zhrn built from cli/ has no working plan guard (exit $RC): $OUT" >&2
  exit 1
fi

PASSED=0
FAILED=0
PLAN=.monows/plans/active/demo.md
CLASSES="output,unit,integration"
PROOF="test -f README.md"
EMPTY_TREE=4b825dc642cb6eb9a060e54bf8d69288fbee4904
SHA_C=$(printf 'c%.0s' {1..40})
SHA_D=$(printf 'd%.0s' {1..40})
TAB=$(printf '\t')

sha12() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -c1-12; else shasum -a 256 | cut -c1-12; fi
}
proof_hash() { printf '%s\t%s' "$CLASSES" "$1" | sha12; } # <command>

pass() {
  PASSED=$((PASSED + 1))
  echo "PASS: $1"
}
fail() {
  FAILED=$((FAILED + 1))
  echo "FAIL: $1"
  printf '%s\n' "$OUT" | sed 's/^/      /'
}
run() { # <command...>: sets OUT and RC, never exits
  RC=0
  OUT=$("$@" 2>&1) || RC=$?
}
expect() { # <name> <rc> <pattern or ""> <command...>
  local name="$1" want="$2" pattern="$3"
  shift 3
  run "$@"
  if [ "$RC" -ne "$want" ]; then
    fail "$name (exit $RC, want $want)"
  elif [ -n "$pattern" ] && ! grep -qE -- "$pattern" <<< "$OUT"; then
    fail "$name (output lacks: $pattern)"
  else
    pass "$name"
  fi
}
check() { # <name> <test command...>
  local name="$1"
  shift
  if "$@"; then pass "$name"; else fail "$name"; fi
}

new_repo() { # <dir>: one commit, models.json, origin/master at it
  mkdir -p "$1"
  cd "$1"
  git init -q -b master
  echo x > README.md
  printf '{"judges": ["opus"]}\n' > models.json
  git add .
  git commit -q -m "chore: init"
  git update-ref refs/remotes/origin/master HEAD
  BASE=$(git rev-parse HEAD)
  H=$(proof_hash "$PROOF")
}
block() { # <lane> [<record line>...]: a plan with phases build and ship
  local lane="$1"
  shift
  printf -- '---\nzhrn-plan: 1\nlane: %s\nbase: %s rc=0\nphase: build\nphase: ship\nafter: ship build\n' "$lane" "$BASE"
  printf 'p: build 1 %s\t%s\np: ship 1 %s\t%s\n' "$CLASSES" "$PROOF" "$CLASSES" "$PROOF"
  [ $# -eq 0 ] || printf '%s\n' "$@"
  printf -- '---\n# demo\n\n## Goal\n- outcome: <placeholder>\n'
}
stage() { # plan text on stdin -> $PLAN, staged
  mkdir -p "$(dirname "$PLAN")"
  cat > "$PLAN"
  git add "$PLAN"
}
commit() { git commit -q -m "docs(plan): $1"; }
vline() { # <phase> <seq> <verdict> <mode> <judge> [<hash>]
  printf 'v: %s %s %s %s %s opus %s %s' "$1" "$2" "$3" "$4" "$5" "$(git rev-parse HEAD)" "${6-$H}"
}

# ── default: staged diffs ───────────────────────────────────────────────────
mode_default() {
  new_repo "$WORK/staged"
  expect "nothing staged under .monows/plans passes" 0 "" guard

  block normal | stage
  expect "new plan accepted" 0 "" guard --staged
  commit new

  local rc1 ok1
  rc1=$(vline build 1 REQUEST_CHANGES gate same-session)
  block normal "$rc1" | stage
  expect "REQUEST_CHANGES line accepted" 0 "" guard
  check "REQUEST_CHANGES runs no proof" test -z "$OUT"
  commit "gate build"

  block normal "${rc1/REQUEST_CHANGES/APPROVED}" | stage
  expect "verdict upgraded by editing the committed line refused" 1 "^refused: demo v build 1: .*; next: " guard
  block normal | stage
  expect "committed v line removed refused" 1 "^refused: demo v build 1: " guard

  block tiny "$rc1" | stage
  expect "lane edited by hand refused" 1 "^refused: demo lane: " guard
  block normal "$rc1" | sed "s/^base: .*/base: $SHA_C rc=0/" | stage
  expect "base edited by hand refused" 1 "^refused: demo base: " guard
  block normal "$rc1" | grep -v '^after: ' | stage
  expect "C5 phase lines rewritten by hand refused" 1 "^refused: demo (phases|after)" guard
  block normal "$rc1" | sed "s/^p: build 1 .*/p: build 1 output${TAB}true/" | stage
  expect "proof set edited in place refused" 1 "^refused: demo p build 1: " guard
  block normal "$rc1" "$(vline build 3 APPROVED gate same-session)" | stage
  expect "seq gap refused" 1 "^refused: demo v" guard
  block normal "$rc1" "$(vline build 2 APPROVED gate same-session 000000000000)" | stage
  expect "proof hash naming no proof set refused" 1 "^refused: demo v build 2: " guard
  block normal "$rc1" "v: build 2 APPROVED gate same-session" | stage
  expect "malformed line refused" 1 "^refused: demo " guard
  block normal "$rc1" "$(vline ship 1 APPROVED gate same-session)" | stage
  expect "after: ship waits for build" 1 "^refused: demo v ship 1: .*build" guard
  block normal "$rc1" "$(vline build 2 APPROVED full same-session)" | stage
  expect "H3 mode full with a same-session judge refused" 1 "^refused: demo v build 2: H3" guard

  ok1=$(vline build 2 APPROVED gate same-session)
  block normal "$rc1" "$ok1" | stage
  expect "new APPROVED line re-runs the phase proofs" 0 "$PROOF" guard
  commit "gate build approved"

  # C6: an APPROVED line cannot skip its proofs.
  local bad="test -f never.txt" badh s2
  badh=$(proof_hash "$bad")
  s2="p: ship 2 $CLASSES$TAB$bad"
  block normal "$rc1" "$ok1" "$s2" | stage
  expect "amend-shaped p line accepted" 0 "" guard
  commit "amend ship"
  block normal "$rc1" "$ok1" "$s2" "$(vline ship 1 APPROVED gate same-session "$badh")" | stage
  expect "C6 APPROVED over a failing proof refused" 1 "^refused: demo v ship 1: .*$bad" guard
  block normal "$rc1" "$ok1" "$s2" "p: ship 3 $CLASSES${TAB}true" \
    "$(vline ship 1 APPROVED gate same-session "$(proof_hash true)")" | stage
  expect "R7 proof that cannot fail refused" 1 "^refused: demo v ship 1: proof cannot fail" guard

  # C1, C8, a stale approval, then a valid close.
  local rc2 s3 ok3 b2 close
  close="close: $(git rev-parse HEAD)"
  block normal "$rc1" "$ok1" "$s2" "$close" | stage
  expect "C1 close with a phase that has no verdict refused" 1 "^refused: demo close: .*ship" guard
  rc2=$(vline ship 1 REQUEST_CHANGES gate same-session "$badh")
  block normal "$rc1" "$ok1" "$s2" "$rc2" | stage
  expect "REQUEST_CHANGES on ship accepted" 0 "" guard
  commit "gate ship"
  block normal "$rc1" "$ok1" "$s2" "$rc2" "$close" | stage
  expect "C8 close over only REQUEST_CHANGES refused" 1 "^refused: demo close: .*ship.*REQUEST_CHANGES" guard
  s3="p: ship 3 $CLASSES$TAB$PROOF"
  ok3=$(vline ship 2 APPROVED gate same-session)
  block normal "$rc1" "$ok1" "$s2" "$rc2" "$s3" "$ok3" | stage
  expect "amend then APPROVED on ship accepted" 0 "$PROOF" guard
  commit "gate ship approved"
  b2="p: build 2 $CLASSES${TAB}test -f models.json"
  block normal "$rc1" "$ok1" "$s2" "$rc2" "$s3" "$ok3" "$b2" "$close" | stage
  expect "close over a stale approval (proof set amended since) refused" 1 "^refused: demo close: .*build" guard
  block normal "$rc1" "$ok1" "$s2" "$rc2" "$s3" "$ok3" "$close" | stage
  expect "C2 close on the normal lane with same-session gates accepted (Q16)" 0 "" guard
  commit close
  block normal "$rc1" "$ok1" "$s2" "$rc2" "$s3" "$ok3" "$close" "v: build 3 BLOCKED - - - - -" | stage
  expect "a line after close refused" 1 "^refused: demo " guard
  git checkout -q HEAD -- "$PLAN"

  # C3: a close shows a move, never a copy.
  mkdir -p .monows/plans/completed
  cp "$PLAN" .monows/plans/completed/demo.md
  git add .monows/plans/completed/demo.md
  expect "C3 copy to completed/ refused" 1 "^refused: demo path: " guard
  git rm -q -f --cached .monows/plans/completed/demo.md
  rm .monows/plans/completed/demo.md
  git mv "$PLAN" .monows/plans/completed/demo.md
  expect "git mv to completed/ accepted" 0 "" guard
  git mv .monows/plans/completed/demo.md "$PLAN"

  # C4: the Goal is prose (dropped per Q20); a phase without proofs is refused.
  PLAN=.monows/plans/active/c4.md
  block normal | grep -v '^p: ship ' | stage
  expect "C4 phase without a proof set refused" 1 "^refused: c4 p ship: " guard
  block normal | stage
  expect "C4 Goal placeholders are prose the guard does not read (dropped per Q20)" 0 "" guard
  git rm -q -f --cached "$PLAN"
  rm "$PLAN"
  OUT=""
  pass "C7 (Q1 lists no C7)"

  # High-risk lane: R3, R8, the close rule of the lane (C2), and the R6 raise.
  PLAN=.monows/plans/active/risky.md
  block high-risk | stage
  commit "new risky"
  block high-risk "$(vline build 1 APPROVED gate same-session)" | stage
  expect "R3 high-risk with a same-session judge refused" 1 "^refused: risky v build 1: R3" guard
  block high-risk "$(vline build 1 APPROVED full independent | sed 's/ opus / gpt-9 /')" | stage
  expect "R8 judge model outside models.json refused" 1 "^refused: risky v build 1: R8: .*gpt-9" guard
  block high-risk "$(vline build 1 APPROVED full independent | sed "s/ $(git rev-parse HEAD) / $SHA_D /")" | stage
  expect "R8 judged sha outside the range refused" 1 "^refused: risky v build 1: R8: .*dddddddddddd" guard
  local g1 g2
  g1=$(vline build 1 APPROVED gate independent)
  g2=$(vline ship 1 APPROVED full independent)
  block high-risk "$g1" "$g2" | stage
  expect "high-risk independent gates accepted" 0 "$PROOF" guard
  commit "gate risky"
  block high-risk "$g1" "$g2" "close: $(git rev-parse HEAD)" | stage
  expect "C2 high-risk close without mode full + independent on every phase refused" 1 "^refused: risky close: .*build.*full" guard
  git checkout -q HEAD -- "$PLAN"

  PLAN=.monows/plans/active/raised.md
  block normal | stage
  commit "new raised"
  echo '{}' > package.json
  git add package.json
  block normal "$(vline build 1 APPROVED gate same-session)" | stage
  expect "R6 an always-review path raises the lane, so R3 applies" 1 "^refused: raised v build 1: R3" guard
  git rm -q -f --cached package.json
  rm package.json
  git checkout -q HEAD -- "$PLAN"

  # Old shape (R12): an unmigrated five-section plan is still guarded.
  PLAN=.monows/plans/active/old.md
  old_plan APPROVED "test -f never.txt" | stage
  expect "old shape: APPROVED entry over a failing proof refused" 1 "^refused: old .*never.txt" guard
  old_plan REQUEST_CHANGES "$PROOF" | stage
  expect "old shape: REQUEST_CHANGES entry accepted" 0 "" guard
  commit "old shape"
  old_plan APPROVED "$PROOF" | stage
  expect "old shape: verdict upgraded by editing refused" 1 "^refused: old Validation: " guard
  old_plan REQUEST_CHANGES "$PROOF" | grep -v ' decision ' | stage
  expect "old shape: Log decision entry removed refused" 1 "^refused: old Log: " guard
  { block normal; old_plan APPROVED "$PROOF"; } | stage
  expect "finding 1: a block over a rewritten old body refused" 1 "^refused: old block: a block was added over a changed plan body" guard
  git checkout -q HEAD -- "$PLAN"

  judge_findings
  round3_findings

  # Verb-made diffs: what the verbs write, the guard accepts.
  PLAN=.monows/plans/active/demo.md
  new_repo "$WORK/verbs"
  expect "verb: new" 0 "" zhrn plan new demo --lane normal --phase build --classes output,unit --proof "$PROOF"
  add_plans
  expect "verb-made new accepted" 0 "" guard
  git commit -q -m "docs(plan): new" >/dev/null 2>&1 || true
  expect "verb: amend" 0 "" zhrn plan amend build --classes output,unit --proof "test -f models.json"
  add_plans
  expect "verb-made amend accepted" 0 "" guard
  git commit -q -m "docs(plan): amend" >/dev/null 2>&1 || true
  expect "verb: gate" 0 "" zhrn plan gate build --verdict APPROVED --mode gate --judge same-session --judge-model opus
  add_plans
  expect "verb-made gate accepted, proofs re-run" 0 "test -f models.json" guard
  git commit -q -m "docs(plan): gate" >/dev/null 2>&1 || true
  expect "verb: close" 0 "" zhrn plan close
  add_plans
  expect "verb-made close accepted" 0 "" guard
}
add_plans() { git add .monows/plans 2>/dev/null || true; }

# The GUARD judge's findings 1-5 (REQUEST_CHANGES on the build gate): one negative case each.
judge_findings() {
  local bad="test -f never.txt" badh tick='`'
  badh=$(proof_hash "$bad")

  # 1: the migrate exemption covers exactly what migrate writes, never a hand-written block.
  new_repo "$WORK/f1"
  PLAN=.monows/plans/active/mig.md
  {
    printf -- '---\nstatus: active\nlane: high-risk\n---\n# mig\n\n## Phases\n- phase_slug: %sbuild%s\n  - phase check: %s%s%s\n\n' "$tick" "$tick" "$tick" "$PROOF" "$tick"
    printf -- '## Log\n- 2026-01-01T00:00:00Z — build — baseline: %s rc=0\n\n## Validation\n\n' "$BASE"
    printf -- '- 2026-01-01T00:00:00Z — phase %sbuild%s — verdict: APPROVED — mode: gate\n  - %s%s%s — rc=0\n' "$tick" "$tick" "$tick" "$PROOF" "$tick"
    printf -- '  - proof_classes: output, unit, integration\n  - judge: independent\n  - judge_model: opus\n  - judged_sha: %s\n' "$BASE"
    printf -- '- 2026-01-02T00:00:00Z — phase %sbuild%s — verdict: REQUEST_CHANGES — mode: full\n  - judge: independent\n  - judge_model: opus\n  - judged_sha: %s\n' "$tick" "$tick" "$BASE"
  } > "$WORK/f1-old.md"
  stage < "$WORK/f1-old.md"
  commit "old shape"
  expect "finding 1: verb migrate" 0 "" zhrn plan migrate --plan mig
  add_plans
  expect "finding 1: verb-made migrate accepted" 0 "" guard
  {
    printf -- '---\nzhrn-plan: 1\nlane: high-risk\nphase: build\np: build 1 %s\t%s\n' "$CLASSES" "$bad"
    printf 'v: build 1 APPROVED full independent bogus-model %s %s\nclose: %s\n---\n' "$SHA_D" "$badh" "$SHA_D"
    cat "$WORK/f1-old.md"
  } | stage
  expect "finding 1: hand-written block over the byte-identical old body refused" 1 "^refused: mig (base|p build 1|close)" guard

  # 2: no default branch fails closed (the hook's merge-base || return 1), unless ZHRN_DEFAULT_BRANCH names one.
  new_repo "$WORK/f2"
  git update-ref -d refs/remotes/origin/master
  PLAN=.monows/plans/active/demo.md
  block normal | stage
  commit new
  block normal "$(vline build 1 APPROVED gate same-session)" | stage
  expect "finding 2: no origin, same-session gate on a normal plan refused (high-risk)" 1 "^refused: demo v build 1: R3" guard
  expect "add-on: the no-origin R3 refusal names the cause and the fix" 1 "^refused: demo v build 1: R3: no default branch resolves.*; next: git push -u origin HEAD, or set ZHRN_DEFAULT_BRANCH=" guard
  block normal "$(vline build 1 APPROVED full independent)" | stage
  expect "finding 2: no origin, mode full gate refused (no judge range)" 1 "^refused: demo v build 1: R8: no default branch resolves" guard
  block normal "$(vline build 1 APPROVED gate same-session)" | stage
  expect "finding 2: ZHRN_DEFAULT_BRANCH=master names the fork" 0 "$PROOF" env ZHRN_DEFAULT_BRANCH=master "$WORK/zhrn-guard"

  # 3 and 5: after: needs the phase done; an approvable line cites the current proof set.
  new_repo "$WORK/f3"
  block normal | stage
  commit new
  local ok1 rc2 b2
  ok1=$(vline build 1 APPROVED gate same-session)
  rc2=$(vline build 2 REQUEST_CHANGES gate same-session)
  block normal "$ok1" "$rc2" | stage
  commit gates
  block normal "$ok1" "$rc2" "$(vline ship 1 APPROVED gate same-session)" | stage
  expect "finding 3: ship APPROVED while build ends on REQUEST_CHANGES refused" 1 "^refused: demo v ship 1: after: phase build is not done" guard
  b2="p: build 2 $CLASSES$TAB$bad"
  block normal "$ok1" "$rc2" "$b2" | stage
  commit amend
  block normal "$ok1" "$rc2" "$b2" "$(vline build 3 APPROVED gate same-session "$H")" | stage
  expect "finding 5: APPROVED citing the superseded proof set refused" 1 "^refused: demo v build 3: proof hash $H names proof set build 1, superseded by build 2" guard

  # 4: an emptied or deleted plan is a removed block, not a skip.
  new_repo "$WORK/f4"
  block high-risk "$(vline build 1 REQUEST_CHANGES full independent)" | stage
  commit new
  : > "$PLAN"
  git add "$PLAN"
  expect "finding 4: plan truncated to 0 bytes refused" 1 "^refused: demo block: the zhrn-plan block was removed" guard
  git rm -q -f "$PLAN"
  expect "finding 4: plan deleted refused" 1 "^refused: demo block: the plan was deleted" guard
  git reset -q --hard
  mkdir -p docs
  git mv "$PLAN" docs/demo.md
  expect "finding 4: plan renamed out of the plans refused" 1 "^refused: demo block: the plan was deleted" guard
  git reset -q --hard
  PLAN=.monows/plans/active/demo.md
}
round3_findings() {
  # 1: a typechange (plan -> symlink -> forged regular file) is judged, never read through the link.
  new_repo "$WORK/r3-1"
  PLAN=.monows/plans/active/demo.md
  block normal | stage
  commit new
  rm "$PLAN" && ln -s ../../../README.md "$PLAN" && git add "$PLAN"
  expect "round 3, 1: plan replaced by a symlink refused" 1 "^refused: demo block: a plan is a regular file" guard
  commit symlink
  expect "round 3, 1: --range over the symlink commit refused" 1 "^refused: demo block: a plan is a regular file" guard --range HEAD~1..HEAD
  rm "$PLAN"
  block tiny "close: $SHA_D" | stage
  expect "round 3, 1: symlink replaced by a forged closed block refused" 1 "^refused: demo block: a plan is a regular file" guard
  commit forged
  expect "round 3, 1: --range over the forged commit refused" 1 "^refused: demo block: a plan is a regular file" guard --range HEAD~1..HEAD
  git reset -q --hard HEAD~2

  # 3: the printed next for a deleted or renamed-out plan runs, and the guard then passes.
  local next
  git rm -q "$PLAN"
  run guard
  next=$(sed -n 's/^refused: demo block: the plan was deleted.*; next: //p' <<< "$OUT")
  expect "round 3, 3: deletion next runs" 0 "" sh -c "$next"
  expect "round 3, 3: guard passes after the deletion next" 0 "" guard
  mkdir -p docs
  git mv "$PLAN" docs/demo.md
  run guard
  next=$(sed -n 's/^refused: demo block: the plan was deleted.*; next: //p' <<< "$OUT")
  expect "round 3, 3: rename-out next runs" 0 "" sh -c "$next"
  expect "round 3, 3: guard passes after the rename-out next" 0 "" guard
  git reset -q --hard

  # 4: the close move is exempt only when completed/<slug>.md arrives in the same diff.
  mkdir -p .monows/plans/completed
  git mv "$PLAN" .monows/plans/completed/demo.md
  git commit -q --no-verify -m "docs(plan): moved"
  block normal | stage
  commit again
  git rm -q "$PLAN"
  expect "round 3, 4: deleting a re-created active plan refused though completed/ holds the slug" 1 "^refused: demo block: the plan was deleted" guard
  git reset -q --hard

  # 2: a block over a byte-identical old body that migrate refuses fails closed.
  PLAN=.monows/plans/active/old.md
  old_plan REQUEST_CHANGES "$PROOF" > "$WORK/r3-old.md"
  stage < "$WORK/r3-old.md"
  commit "old shape"
  { printf -- '---\nzhrn-plan: 1\nlane: tiny\nbase: %s rc=0\nphase: build\np: build 1 output\t%s\nclose: %s\n---\n' "$BASE" "$PROOF" "$SHA_D"; cat "$WORK/r3-old.md"; } | stage
  expect "round 3, 2: block over an old body migrate refuses fails closed" 1 "^refused: old block: a block was added over an old-shape plan that zhrn plan migrate refuses" guard
  git reset -q --hard
  PLAN=.monows/plans/active/demo.md
}
old_plan() { # <verdict> <command>: the five-section shape, one Validation entry
  local tick='`'
  printf -- '---\nstatus: active\nlane: normal\n---\n# old\n\n## Log\n- 2026-01-01T00:00:00Z — build — decision — keep\n\n## Validation\n\n'
  printf -- '- 2026-01-01T00:00:00Z — phase %sbuild%s — verdict: %s — mode: gate\n' "$tick" "$tick" "$1"
  printf -- '  - %s%s%s — rc=0\n  - proof_classes: output, unit\n  - judge: same-session\n' "$tick" "$2" "$tick"
}

# ── --trailer ───────────────────────────────────────────────────────────────
mode_trailer() {
  new_repo "$WORK/trailer"
  local msg="$WORK/MSG"
  printf 'fix: no plan staged\n' > "$msg"
  expect "no plan staged: prepare leaves the message alone" 0 "" guard --trailer prepare "$msg"
  check "message unchanged" test "$(cat "$msg")" = "fix: no plan staged"
  expect "no plan staged: check accepts a conventional subject" 0 "" guard --trailer check "$msg"
  printf 'update things\n\nfeat: a conventional line in the body\n' > "$msg"
  expect "the conventional check reads the subject only" 1 "^refused: subject: " guard --trailer check "$msg"

  block normal | stage
  printf 'docs(plan): new\n' > "$msg"
  expect "missing trailer rejected" 1 '^refused: trailer: missing "Plan: demo phase: build"' guard --trailer check "$msg"
  expect "prepare adds the trailer" 0 "" guard --trailer prepare "$msg"
  check "the message ends with Plan: demo phase: build" test "$(cat "$msg")" = "$(printf 'docs(plan): new\n\nPlan: demo phase: build')"
  expect "prepared message accepted" 0 "" guard --trailer check "$msg"
  expect "prepare is idempotent" 0 "" guard --trailer prepare "$msg"
  check "one trailer line" test "$(grep -c '^Plan: ' "$msg")" -eq 1
  printf 'docs(plan): new\n\nPlan: demo phase: ship\n' > "$msg"
  expect "mismatched trailer rejected" 1 "^refused: trailer: .*does not match the staged block" guard --trailer check "$msg"
  commit new

  block normal "$(vline build 1 APPROVED gate same-session)" "$(vline ship 1 REQUEST_CHANGES gate same-session)" | stage
  printf 'docs(plan): gate\n' > "$msg"
  expect "prepare on a gate commit" 0 "" guard --trailer prepare "$msg"
  expect "the trailer names the phase of the last line the commit adds" 0 "^Plan: demo phase: ship$" cat "$msg"
}

# ── --range ─────────────────────────────────────────────────────────────────
mode_range() {
  new_repo "$WORK/range"
  local c0="$BASE" c1 c2 c3 ok
  block normal | stage
  commit new
  c1=$(git rev-parse HEAD)
  ok=$(vline build 1 APPROVED gate same-session)
  block normal "$ok" | stage
  commit gate
  c2=$(git rev-parse HEAD)
  block normal "${ok/ gate / bounded }" | stage
  commit "hand edit"
  c3=$(git rev-parse HEAD)

  expect "range with a new plan accepted" 0 "" guard --range "$c0..$c1"
  expect "range with a gate line accepted, proofs re-run" 0 "$PROOF" guard --range "$c1..$c2"
  expect "range over both commits accepted" 0 "" guard --range "$c0..$c2"
  expect "range holding a hand-edited line refused" 1 "^refused: demo v build 1: " guard --range "$c2..$c3"
  expect "range from the empty tree (a new ref) accepted" 0 "" guard --range "$EMPTY_TREE..$c1"
  expect "range without a plan change passes" 0 "" guard --range "$c0..$c0"
  expect "range with an unknown base exits 3" 3 "^error: zhrn plan guard: " guard --range "nope..$c1"
  expect "range without .. is a usage error" 2 "^usage: " guard --range "$c1"
}

"mode_$MODE"
echo "test-plan-guard ($MODE): $PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
