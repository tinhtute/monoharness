#!/usr/bin/env bash
# Latency harness for zhrn plan verbs (plan zhrn-plan-state, requirement R4).
#
# Measures per-command p95 against the p95 of a Bun hello-world binary built and
# run on the same host, at the 17 KB and 100 KB replay plans reconstructed from
# cli/tests/fixtures/plan-corpus/ (no git history, no zhrn on PATH needed).
#
# Usage:
#   bash scripts/ci/bench-plan-latency.sh --report [-- CMD ARG...]
#       Markdown table (command | plan | p50 | p95 | p95 - hello p95 | exit≠0),
#       also appended to $GITHUB_STEP_SUMMARY when set. Exits 1 when any sample
#       of any measured command exits non-zero, else 0. Extra CMD is timed too;
#       an argument {plan} becomes the plan path and the plan is restored
#       before every sample (treated as a writing command).
#   bash scripts/ci/bench-plan-latency.sh --gate
#       Times every PLAN_VERBS entry and applies the R4 rule: fail when any
#       p95 - hello p95 > 15 ms at either size, or p95(100 KB) - p95(17 KB)
#       > 3 ms, or any sample exits non-zero; absolute numbers are reported,
#       not gated.
#   bash scripts/ci/bench-plan-latency.sh --before SCRIPT
#       Times the work stage's write script (SCRIPT, a copy of it) beside
#       hello: one "bash SCRIPT start <last phase> <plan>" per sample, on each
#       plan with its last phase reopened as planned. Prints the TSV kept in
#       cli/tests/fixtures/plan-corpus/latency-before.tsv on stdout and the
#       table on stderr; exits 1 when any sample exits non-zero. BENCH_NOTE,
#       when set, adds a "# note:" line (host load, say).
#   bash scripts/ci/bench-plan-latency.sh --selftest
#       Checks the gate rule, the sample-count floor, the slot order and the
#       exit≠0 rule; needs perl, not Bun or fixtures (with Bun on PATH it also
#       runs --report on a failing command end to end).
#
# Method: one sample = one fork/exec of the command, timed by a single
# long-lived perl process (Time::HiRes), stdin/stdout/stderr on /dev/null. All
# (command, plan size) slots run round-robin in one loop; BENCH_WARMUP rounds
# (default 10, integer >= 0) are discarded, then BENCH_SAMPLES rounds (default
# 100, integer >= 20) are kept. Each command's 17 KB and 100 KB slots swap
# places every round, so half the kept samples of each size run first.
# Percentiles by nearest rank: value at rank ceil(p/100 * n) of the sorted
# samples; 20 is the smallest n whose p95 rank is below n, so fewer samples
# would report the maximum as p95. Writing commands get a fresh copy of the
# plan before each sample, outside the timed window. hello and zhrn are built
# with the same flags.
set -euo pipefail
export LC_ALL=C

# ---- zhrn plan verbs timed by --gate (and by --report once 'plan' exists) ----
# One entry per verb: "label|source|args", args split on spaces. Each call runs
# in a scratch git repository (one per plan size) holding the plan at
# .monows/plans/active/bench.md; every verb shares that file, so the source is
# copied over it before every sample, outside the timed window. Sources, built
# once per size by block_setup before timing:
#   old      the corpus plan as is (no block)
#   block    the setup snapshot, committed as HEAD: the corpus body under a
#            high-risk block whose one phase (bench) is approved (mode full,
#            judge independent) on the proof set BENCH_PROOF
#   blocked  block plus "plan block bench"
#   merge    %A of the merge (block plus one gate line); the work file is
#            {merge}/A.md, not bench.md
#   guard-none, guard-block, guard-gate
#            the block snapshot in a copy of the repository of its own, whose
#            index holds a staged non-plan file, the snapshot plus one BLOCKED
#            line (no proof re-run), or the snapshot plus one gate line (guard
#            re-runs BENCH_PROOF)
# R4 counts in-process time only: "guard + proofs (gate line)" is gated on
# p95 - hello p95 - proof floor p95, where "proof floor" times sh -c BENCH_PROOF
# (reported, not gated). {merge} is the size's merge directory. Every call is meant to
# exit 0. migrate is excluded (outside the budget, Q15).
BENCH_PHASE=bench
BENCH_JUDGE=opus
# The cheapest proof the guard runs: it refuses true, :, exit 0, echo and printf
# as proofs that cannot fail (R7), so true would time a refusal.
BENCH_PROOF='test -d .git'
PLAN_VERBS=(
  "new|old|plan new bench --lane tiny --phase $BENCH_PHASE --classes output --proof true"
  "next|block|plan next"
  "gate|block|plan gate $BENCH_PHASE --verdict APPROVED --mode full --judge independent --judge-model $BENCH_JUDGE"
  "amend|block|plan amend $BENCH_PHASE --classes output,unit,integration --proof true"
  "close|block|plan close"
  "block|block|plan block $BENCH_PHASE"
  "unblock|blocked|plan unblock $BENCH_PHASE"
  "status|block|plan status"
  "guard (no plan staged)|guard-none|plan guard --staged"
  "guard (block line)|guard-block|plan guard --staged"
  "guard + proofs (gate line)|guard-gate|plan guard --staged"
  "merge|merge|plan merge {merge}/O.md {merge}/A.md {merge}/B.md .monows/plans/active/bench.md"
)
REL_LIMIT_MS=15   # p95 - hello p95, per verb, per plan size (R4, Q28)
SIZE_LIMIT_MS=3   # p95 at 100 KB - p95 at 17 KB, per verb (R4, Q28)
# ------------------------------------------------------------------------------

usage() {
  sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}

MIN_SAMPLES=20
# check_counts: BENCH_SAMPLES and BENCH_WARMUP are integers, samples at least
# MIN_SAMPLES; runs before any tool check so a bad count fails fast.
check_counts() {
  SAMPLES=${BENCH_SAMPLES:-100}
  WARMUP=${BENCH_WARMUP:-10}
  case "$SAMPLES" in ''|*[!0-9]*) echo "BENCH_SAMPLES must be an integer >= $MIN_SAMPLES, got '$SAMPLES'" >&2; return 2 ;; esac
  case "$WARMUP" in ''|*[!0-9]*) echo "BENCH_WARMUP must be an integer >= 0, got '$WARMUP'" >&2; return 2 ;; esac
  SAMPLES=$((10#$SAMPLES)); WARMUP=$((10#$WARMUP))
  if [ "$SAMPLES" -lt "$MIN_SAMPLES" ]; then
    echo "BENCH_SAMPLES must be >= $MIN_SAMPLES (nearest-rank p95 of fewer samples is the maximum), got $SAMPLES" >&2
    return 2
  fi
}

# run_timer SLOTS WARMUP KEEP [ORDER_LOG]: one perl process spawns every sample;
# prints label, size, n, p50, p95, non-zero exits per slot. SLOTS holds pairs of
# lines (the 17 KB then the 100 KB slot of one command); on every second round
# each pair runs in swapped order. ORDER_LOG, when given, gets "round TAB label
# TAB size" per kept sample, in run order.
run_timer() {
  perl -MTime::HiRes=time -MFile::Copy=copy -e '
    my ($slots, $warm, $keep, $olog) = @ARGV;
    open my $fh, "<", $slots or die "$slots: $!";
    my @s;
    while (<$fh>) { chomp; my @f = split /\t/, $_, 7; $f[6] = [split /\x1f/, $f[6]]; push @s, {f => \@f, t => [], bad => 0} }
    die "run_timer: slots must come in (17KB, 100KB) pairs\n" if @s % 2;
    my $oh; if (defined $olog && $olog ne "") { open $oh, ">", $olog or die "$olog: $!" }
    for my $x (@s) { my $f = $x->{f}; copy($f->[3], $f->[4]) or die "copy: $!" }
    for my $round (1 .. $warm + $keep) {
      my $flip = ($round - $warm) % 2 == 0;
      for my $i (0 .. $#s) {
        my $x = $s[$flip ? $i ^ 1 : $i];
        my $f = $x->{f};
        if ($f->[2]) { copy($f->[3], $f->[4]) or die "copy: $!" }
        my $t0 = time;
        my $pid = fork; die "fork: $!" unless defined $pid;
        if ($pid == 0) {
          chdir $f->[5] or exit 127;
          open STDIN, "<", "/dev/null"; open STDOUT, ">", "/dev/null"; open STDERR, ">", "/dev/null";
          exec { $f->[6][0] } @{$f->[6]} or exit 127;
        }
        waitpid $pid, 0;
        my $dt = (time - $t0) * 1000;
        next if $round <= $warm;
        push @{$x->{t}}, $dt;
        $x->{bad}++ if $?;
        print $oh "$round\t$f->[0]\t$f->[1]\n" if $oh;
      }
    }
    sub rank { my ($p, @v) = @_; my $r = int($p / 100 * @v); $r++ if $r < $p / 100 * @v; $r = 1 if $r < 1; return $v[$r - 1] }
    for my $x (@s) {
      my @v = sort { $a <=> $b } @{$x->{t}};
      printf "%s\t%s\t%d\t%.2f\t%.2f\t%d\n", $x->{f}[0], $x->{f}[1], scalar @v, rank(50, @v), rank(95, @v), $x->{bad};
    }
  ' "$@"
}

# exit_rule: reads run_timer output on stdin, prints one FAIL line per slot with
# a sample that exited non-zero, exits 1 on any.
exit_rule() {
  awk -F '\t' '$6 > 0 { print "FAIL " $1 " at " $2 ": " $6 " of " $3 " samples exited non-zero"; bad = 1 } END { exit bad }'
}

# gate_rule: reads "label<TAB>size<TAB>p95_ms" lines (size is 17KB or 100KB,
# label hello is the floor) on stdin, prints one line per breach, exits 1 on any.
gate_rule() {
  awk -F '\t' -v rel="$REL_LIMIT_MS" -v sz="$SIZE_LIMIT_MS" '
    { p[$1, $2] = $3 + 0; if ($1 != "hello" && !($1 in seen)) { seen[$1] = 1; order[++n] = $1 } }
    END {
      bad = 0
      for (s = 1; s <= 2; s++) {
        size = (s == 1) ? "17KB" : "100KB"
        if (!(("hello", size) in p)) { print "FAIL hello p95 missing at " size; bad = 1 }
      }
      for (i = 1; i <= n; i++) {
        c = order[i]
        for (s = 1; s <= 2; s++) {
          size = (s == 1) ? "17KB" : "100KB"
          if (!((c, size) in p)) { print "FAIL " c ": p95 missing at " size; bad = 1; continue }
          d = p[c, size] - p["hello", size]
          if (d > rel + 1e-9) { printf "FAIL %s at %s: p95 - hello p95 = %.2f ms > %d ms\n", c, size, d, rel; bad = 1 }
        }
        if (((c, "17KB") in p) && ((c, "100KB") in p)) {
          d = p[c, "100KB"] - p[c, "17KB"]
          if (d > sz + 1e-9) { printf "FAIL %s: p95(100KB) - p95(17KB) = %.2f ms > %d ms\n", c, d, sz; bad = 1 }
        }
      }
      exit bad
    }'
}

selftest() {
  local fails=0
  check() { # name expected_rc data
    local out rc
    set +e; out=$(printf '%b' "$3" | gate_rule); rc=$?; set -e
    if [ "$rc" = "$2" ]; then echo "ok   $1 (rc=$rc)"; else echo "FAIL $1: rc=$rc, want $2"; fails=1; fi
    if [ -n "$out" ]; then printf '%s\n' "$out" | sed 's/^/       /'; fi
    return 0
  }
  check "pass" 0 'hello\t17KB\t5\nhello\t100KB\t5.2\nnext\t17KB\t9\nnext\t100KB\t10.5\n'
  check "pass at both limits (15 ms, 3 ms)" 0 'hello\t17KB\t5\nhello\t100KB\t5\nnext\t17KB\t17\nnext\t100KB\t20\n'
  check "relative fail (17KB, 15.5 ms)" 1 'hello\t17KB\t5\nhello\t100KB\t5\nnext\t17KB\t20.5\nnext\t100KB\t20.5\n'
  check "relative fail (100KB, 16 ms)" 1 'hello\t17KB\t5\nhello\t100KB\t5\ngate\t17KB\t18.5\ngate\t100KB\t21\n'
  check "size delta fail (3.5 ms)" 1 'hello\t17KB\t5\nhello\t100KB\t5\nclose\t17KB\t8\nclose\t100KB\t11.5\n'
  check "missing size fails" 1 'hello\t17KB\t5\nhello\t100KB\t5\nnext\t17KB\t8\n'

  # want NAME EXPECTED_RC ACTUAL_RC [OUTPUT]
  want() {
    if [ "$3" = "$2" ]; then echo "ok   $1 (rc=$3)"; else echo "FAIL $1: rc=$3, want $2"; fails=1; fi
    if [ -n "${4:-}" ]; then printf '%s\n' "$4" | sed 's/^/       /'; fi
  }
  local out rc v
  # sample-count floor: the real entry point rejects these before needing Bun
  for v in 0 1 19 abc; do
    set +e; out=$(BENCH_SAMPLES=$v bash "$0" --report 2>&1); rc=$?; set -e
    want "BENCH_SAMPLES=$v rejected by --report" 2 "$rc" "$out"
  done
  set +e; out=$(BENCH_WARMUP=-1 bash "$0" --report 2>&1); rc=$?; set -e
  want "BENCH_WARMUP=-1 rejected by --report" 2 "$rc" "$out"
  want "BENCH_SAMPLES=20 accepted" 0 "$( (BENCH_SAMPLES=20 check_counts) >/dev/null 2>&1; echo $?)"

  # timer: slot order alternates, exit≠0 counted and failing
  local d=$T/selftest
  mkdir -p "$d"
  printf 'p\t17KB\t0\t/dev/null\t%s/w\t%s\ttrue\np\t100KB\t0\t/dev/null\t%s/w\t%s\ttrue\n' "$d" "$d" "$d" "$d" >"$d/ok.tsv"
  set +e; run_timer "$d/ok.tsv" 1 20 "$d/order" >"$d/ok.out" 2>&1; rc=$?; set -e
  want "timer runs true 20 times per slot" 0 "$rc"
  out=$(awk -F '\t' 'NR == 1 && $3 == "17KB" { a = 1 } NR == 3 && $3 == "100KB" { b = 1 } $3 == "17KB" { f17 += (NR % 2) } $3 == "100KB" { f100 += (NR % 2) } END { printf "first-in-round 17KB=%d 100KB=%d", f17, f100; exit !(a && b && f17 == 10 && f100 == 10) }' "$d/order"); rc=$?
  want "slot order alternates per round (each size first in half the rounds)" 0 "$rc" "$out"
  set +e; out=$(exit_rule <"$d/ok.out"); rc=$?; set -e
  want "exit rule passes when every sample exits 0" 0 "$rc" "$out"
  printf 'f\t17KB\t0\t/dev/null\t%s/w\t%s\tfalse\nf\t100KB\t0\t/dev/null\t%s/w\t%s\ttrue\n' "$d" "$d" "$d" "$d" >"$d/bad.tsv"
  run_timer "$d/bad.tsv" 0 20 >"$d/bad.out"
  set +e; out=$(exit_rule <"$d/bad.out"); rc=$?; set -e
  want "exit rule fails when a measured command exits non-zero" 1 "$rc" "$out"

  # end to end: --report on a failing extra command exits non-zero (needs Bun)
  if command -v bun >/dev/null; then
    set +e; out=$(GITHUB_STEP_SUMMARY='' BENCH_SAMPLES=20 BENCH_WARMUP=0 bash "$0" --report -- false 2>&1); rc=$?; set -e
    want "--report -- false exits 1" 1 "$rc" "$(printf '%s\n' "$out" | grep -E '^\| false|^FAIL')"
  else
    echo "skip --report -- false end to end: bun not on PATH"
  fi
  if [ "$fails" = 0 ]; then echo "selftest: OK"; else echo "selftest: FAILED"; exit 1; fi
}

MODE=
EXTRA=()
WSCRIPT=
while [ $# -gt 0 ]; do
  case "$1" in
    --report|--gate|--selftest) MODE=${1#--}; shift ;;
    --before)
      MODE=before
      [ $# -ge 2 ] || { echo "--before needs SCRIPT, a copy of the work stage's write script" >&2; exit 2; }
      WSCRIPT=$2; shift 2 ;;
    --) shift; EXTRA=("$@"); break ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done
[ -n "$MODE" ] || usage

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
if [ "$MODE" = selftest ]; then selftest; exit 0; fi
check_counts || exit 2
if [ "$MODE" != report ] && [ ${#EXTRA[@]} -gt 0 ]; then echo "--$MODE takes no extra command" >&2; exit 2; fi
if [ "$MODE" = before ]; then
  [ -f "$WSCRIPT" ] && [ -r "$WSCRIPT" ] || { echo "--before: no readable script at '$WSCRIPT'" >&2; exit 2; }
  WSCRIPT=$(cd "$(dirname "$WSCRIPT")" && pwd)/$(basename "$WSCRIPT")
fi

cd "$(dirname "$0")/../.."
ROOT=$PWD
# Run from inside a Git hook, the caller's GIT_DIR/GIT_INDEX_FILE/... would
# steer the fixture's git commands into the calling repository.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
# The scratch repos name their fork as origin/master (block_setup); a branch
# name here would override it and make guard --staged fail closed.
unset ZHRN_DEFAULT_BRANCH
command -v bun >/dev/null || { echo "bun not found on PATH" >&2; exit 2; }
command -v perl >/dev/null || { echo "perl not found on PATH" >&2; exit 2; }

# Build hello and zhrn with the same flags; --bytecode when this Bun supports it.
printf 'console.log("hello")\n' >"$T/hello.ts"
FLAGS=(--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig)
BUILD_MODE="--compile --bytecode"
if ! (cd "$T" && bun build "$T/hello.ts" "${FLAGS[@]}" --bytecode --outfile "$T/hello" >"$T/build.log" 2>&1); then
  BUILD_MODE="--compile"
  (cd "$T" && bun build "$T/hello.ts" "${FLAGS[@]}" --outfile "$T/hello" >"$T/build.log" 2>&1) || { cat "$T/build.log" >&2; exit 2; }
fi
if [ "$BUILD_MODE" = "--compile" ]; then BC=(); else BC=(--bytecode); fi
PLAN_OK=0
if [ "$MODE" != before ]; then
  (cd "$T" && bun build "$ROOT/cli/src/cli.ts" "${FLAGS[@]}" ${BC[@]+"${BC[@]}"} --outfile "$T/zhrn" >"$T/build.log" 2>&1) || { cat "$T/build.log" >&2; exit 2; }
  ZHRN=$T/zhrn
  # zhrn plan exists when 'zhrn plan' is not rejected as an unknown command.
  PLAN_OK=1
  plan_probe=$("$ZHRN" plan --help 2>&1 || true)
  case "$plan_probe" in *"unknown command 'plan'"*) PLAN_OK=0 ;; esac
  if [ "$MODE" = gate ] && [ "$PLAN_OK" = 0 ]; then
    echo "zhrn plan not available: build from cli/ after phase block-verbs" >&2
    exit 1
  fi
fi

# Plans: the last snapshot of split-monoclaudian (17 KB) and post-cutover-hardening (100 KB).
bash "$ROOT/cli/tests/fixtures/plan-corpus/reconstruct.sh" "$T/snap" >"$T/reconstruct.log" 2>&1 || { cat "$T/reconstruct.log" >&2; exit 2; }
last_snapshot() { find "$T/snap/$1" -name '*.md' | sort | tail -n 1; }
PLAN_17=$(last_snapshot split-monoclaudian)
PLAN_100=$(last_snapshot post-cutover-hardening)
# reopen: the plan with its last phase's status set to planned, so the write
# script's start accepts it (every other phase is done, Current State completed).
reopen() { # plan -> stdout
  awk '
    /^## / { sec = substr($0, 4) }
    sec == "Phases and Verification" && /^- phase_slug:/ { last = NR }
    { line[NR] = $0 }
    END {
      for (i = 1; i <= NR; i++) {
        l = line[i]
        if (last && i > last && !st && l ~ /^[[:space:]]+status:/) { sub(/status:.*/, "status: planned", l); st = 1 }
        print l
      }
    }' "$1"
}
last_phase() { awk '/^- phase_slug:/ { s = $0 } END { sub(/^- phase_slug:[[:space:]]*/, "", s); gsub(/`/, "", s); print s }' "$1"; }
for size in 17KB 100KB; do
  repo=$T/repo-$size
  mkdir -p "$repo/.monows/plans/active"
  git -C "$repo" init -q
  if [ "$size" = 17KB ]; then src=$PLAN_17; else src=$PLAN_100; fi
  cp "$src" "$T/src-$size.md"
  if [ "$MODE" = before ]; then reopen "$src" >"$T/src-reopened-$size.md"; fi
done
bytes() { wc -c <"$1" | tr -d ' '; }
phase_of() { last_phase "$T/src-$1.md"; }

# block_setup SIZE: the sources the plan verbs restore (see PLAN_VERBS), built
# with the verbs themselves; any failing step exits 2 with its output.
SG=(git -c core.hooksPath=/dev/null -c user.name=bench -c user.email=bench@localhost -c commit.gpgsign=false)
# staged_one VERDICT-ERE ROW: the staged plan diff adds exactly one line, a v line of that verdict,
# so the guard row measures what its label says.
staged_one() {
  local added
  added=$("${SG[@]}" diff --cached -U0 -- .monows/plans/active/bench.md | grep '^+' | grep -v '^+++' || true)
  if [ "$(printf '%s\n' "$added" | grep -c .)" != 1 ] || ! printf '%s\n' "$added" | grep -Eq "^\+v: $BENCH_PHASE [0-9]+ $1( |$)"; then
    echo "setup: guard ($2) must stage exactly one v line ($1); staged:" >&2
    printf '%s\n' "$added" >&2
    exit 2
  fi
}
block_setup() {
  local size=$1 repo=$T/repo-$1 plan=.monows/plans/active/bench.md m=$T/merge-$1
  local gate=(--verdict APPROVED --mode full --judge independent --judge-model "$BENCH_JUDGE")
  step() { "$@" >"$T/setup.log" 2>&1 || { echo "setup at $size failed: $*" >&2; cat "$T/setup.log" >&2; exit 2; }; }
  (
    cd "$repo"
    cp "$T/src-$size.md" "$plan"
    printf '{"judges":["%s"]}\n' "$BENCH_JUDGE" >models.json
    step "${SG[@]}" add -A
    step "${SG[@]}" commit -qm "bench: corpus plan"
    # The fork point: guard --staged fails closed without a default branch (R7).
    step "${SG[@]}" update-ref refs/remotes/origin/master HEAD
    step "$ZHRN" plan new bench --lane high-risk --phase "$BENCH_PHASE" --classes output,unit,integration --proof "$BENCH_PROOF"
    step "$ZHRN" plan gate "$BENCH_PHASE" "${gate[@]}"
    step "${SG[@]}" add -A
    step "${SG[@]}" commit -qm "bench: setup snapshot"
    cp "$plan" "$T/src-block-$size.md"
    step "$ZHRN" plan block "$BENCH_PHASE"
    cp "$plan" "$T/src-blocked-$size.md"
    cp "$T/src-block-$size.md" "$plan"
    step "$ZHRN" plan amend "$BENCH_PHASE" --classes output,unit,integration --proof true
    mkdir -p "$m"
    cp "$plan" "$m/B.md"
    cp "$T/src-block-$size.md" "$plan"
    step "$ZHRN" plan gate "$BENCH_PHASE" "${gate[@]}"
    cp "$plan" "$T/src-merge-$size.md"
    cp "$T/src-block-$size.md" "$m/O.md"
    # Leave the work tree at the snapshot: the guard copies below stage from it.
    cp "$T/src-block-$size.md" "$plan"
  )
  # guard: one repository copy per staged state, the work tree the snapshot.
  local g
  for g in none block gate; do
    cp -R "$repo" "$repo-guard-$g"
    cp "$T/src-block-$size.md" "$T/src-guard-$g-$size.md"
  done
  (
    cd "$repo-guard-none"
    printf 'bench\n' >notes.txt
    step "${SG[@]}" add notes.txt
    step "$ZHRN" plan guard --staged
    cd "$repo-guard-block"
    step "$ZHRN" plan block "$BENCH_PHASE"
    step "${SG[@]}" add "$plan"
    cp "$T/src-block-$size.md" "$plan"
    staged_one 'BLOCKED' "block line"
    step "$ZHRN" plan guard --staged
    cd "$repo-guard-gate"
    cp "$T/src-merge-$size.md" "$plan"
    step "${SG[@]}" add "$plan"
    cp "$T/src-block-$size.md" "$plan"
    staged_one '(APPROVED|APPROVE_WITH_REQUESTS)' "gate line"
    step "$ZHRN" plan guard --staged
  )
}
if [ "$PLAN_OK" = 1 ]; then
  for size in 17KB 100KB; do block_setup "$size"; done
fi

# Slot spec, one line per (command, size), fields separated by TAB:
# label, size, rw (0|1), source plan, work plan, cwd, argv joined by \x1f.
# In argv, {plan} becomes the work plan, {phase} the plan's last phase (old
# shape) and {merge} the size's merge directory.
US=$(printf '\037')
add_slot() { # label rw source-tag argv...  (source plan: $T/src<tag>-<size>.md)
  local label=$1 rw=$2 tag=$3 size repo work argv a ph
  shift 3
  for size in 17KB 100KB; do
    repo=$T/repo-$size
    if [ -n "$tag" ] && [ -d "$repo$tag" ]; then repo=$repo$tag; fi
    work=$repo/.monows/plans/active/bench.md
    if [ "$tag" = -merge ]; then work=$T/merge-$size/A.md; fi
    ph=$(phase_of "$size")
    argv=
    for a in "$@"; do a=${a//\{plan\}/$work}; a=${a//\{phase\}/$ph}; a=${a//\{merge\}/$T/merge-$size}; argv=$argv${argv:+$US}$a; done
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$label" "$size" "$rw" "$T/src$tag-$size.md" "$work" "$repo" "$argv" >>"$T/slots.tsv"
  done
}
: >"$T/slots.tsv"
add_slot hello 0 "" "$T/hello" "{plan}"
WS_LABEL="write-script start"
if [ "$MODE" = before ]; then
  add_slot "$WS_LABEL" 1 -reopened bash "$WSCRIPT" start "{phase}" "{plan}"
else
  add_slot "zhrn --version" 0 "" "$ZHRN" --version
  add_slot "proof floor" 0 "" sh -c "$BENCH_PROOF"
fi
if [ "$PLAN_OK" = 1 ]; then
  for entry in "${PLAN_VERBS[@]}"; do
    label=${entry%%|*}; rest=${entry#*|}; source=${rest%%|*}; args=${rest#*|}
    tag=-$source; if [ "$source" = old ]; then tag=; fi
    set -f   # split args on spaces without globbing
    # shellcheck disable=SC2086
    add_slot "plan $label" 1 "$tag" "$ZHRN" $args
    set +f
  done
fi
if [ ${#EXTRA[@]} -gt 0 ]; then
  add_slot "$(basename "${EXTRA[0]}")" 1 "" "${EXTRA[@]}"
fi

run_timer "$T/slots.tsv" "$WARMUP" "$SAMPLES" >"$T/results.tsv"

# Table.
{
  echo "### zhrn plan latency ($MODE)"
  echo
  echo "Host: $(uname -srm); Bun $(bun --version); builds: bun build $BUILD_MODE; $SAMPLES samples per row after $WARMUP warm-up rounds, round-robin with the 17KB/100KB order swapped every round, p95 by nearest rank."
  echo "Plans: 17KB = split-monoclaudian last snapshot ($(bytes "$PLAN_17") B), 100KB = post-cutover-hardening last snapshot ($(bytes "$PLAN_100") B)."
  if [ "$MODE" != before ] && [ "$PLAN_OK" = 1 ]; then
    echo "plan verbs: each sample restores its source plan first (see PLAN_VERBS); setup per size: corpus plan committed with models.json, then plan new --lane high-risk (one phase, proof '$BENCH_PROOF') and one APPROVED gate (mode full, judge independent) committed as HEAD; guard --staged re-runs that proof over one staged gate line; merge unions a gate line (%A) with an amend line (%B). guard rows: a staged non-plan file; one staged BLOCKED line (no proof re-run); one staged gate line, which re-runs the proof (guard + proofs). proof floor = sh -c '$BENCH_PROOF', reported, not gated. --gate (R4, in-process time only) gates guard + proofs on p95 − hello p95 − proof floor p95 ≤ $REL_LIMIT_MS ms; the table column shows p95 − hello p95."
  fi
  if [ "$MODE" = before ]; then
    echo "$WS_LABEL: bash SCRIPT start <last phase> <plan> on the plan with its last phase reopened as planned (17KB: $(phase_of 17KB), $(bytes "$T/src-reopened-17KB.md") B; 100KB: $(phase_of 100KB), $(bytes "$T/src-reopened-100KB.md") B), fresh copy before each sample."
  fi
  echo
  echo "| command | plan | p50 ms | p95 ms | p95 − hello p95 ms | exit≠0 |"
  echo "|---|---|---:|---:|---:|---:|"
  awk -F '\t' '
    { r[NR] = $0; if ($1 == "hello") h[$2] = $5 }
    END { for (i = 1; i <= NR; i++) { split(r[i], f, "\t"); printf "| %s | %s | %.2f | %.2f | %+.2f | %d |\n", f[1], f[2], f[4], f[5], f[5] - h[f[2]], f[6] } }' "$T/results.tsv"
  echo
  if [ "$MODE" != before ] && [ "$PLAN_OK" = 0 ]; then
    echo "zhrn plan not available yet (this build rejects 'plan' as an unknown command): only hello and zhrn --version are timed."
  fi
} >"$T/table.md"

RC=0
exit_rule <"$T/results.tsv" >"$T/exit.txt" || RC=1
if [ "$MODE" = gate ]; then
  # "+ proofs" rows: in-process time only, the proof floor of the same size subtracted (R4).
  awk -F '\t' '
    $1 == "proof floor" { pf[$2] = $5 }
    { lab[NR] = $1; sz[NR] = $2; p95[NR] = $5 }
    END {
      for (i = 1; i <= NR; i++) {
        if (lab[i] == "hello") print "hello\t" sz[i] "\t" p95[i]
        if (lab[i] !~ /^plan /) continue
        l = lab[i]; sub(/^plan /, "", l); v = p95[i]
        if (l ~ /\+ proofs/) { v -= pf[sz[i]]; l = l " - proof floor" }
        print l "\t" sz[i] "\t" v
      }
    }' "$T/results.tsv" \
    | gate_rule >"$T/gate.txt" || RC=1
  cat "$T/exit.txt" >>"$T/gate.txt"
  if [ "$RC" = 0 ]; then echo "Gate (R4): PASS" >>"$T/gate.txt"; else echo "Gate (R4): FAIL" >>"$T/gate.txt"; fi
  { echo; echo '~~~'; cat "$T/gate.txt"; echo '~~~'; } >>"$T/table.md"
elif [ "$RC" = 1 ]; then
  { echo '~~~'; cat "$T/exit.txt"; echo "--$MODE: FAIL (a measured command exited non-zero)"; echo '~~~'; } >>"$T/table.md"
fi

if [ "$MODE" = before ]; then
  cat "$T/table.md" >&2
  ws_blob=$(git hash-object "$WSCRIPT")
  host=$(uname -sm); bunv=$(bun --version); bashv=$(bash -c 'echo "$BASH_VERSION"'); day=$(date -u +%Y-%m-%d)
  echo "# latency-before.tsv: p95 of one call of the work stage's write script (removed at cutover), the before row for the zhrn plan verbs; hello is the Bun floor timed in the same loop."
  echo "# write script: git blob $ws_blob (find it: git log --all --find-object=$ws_blob; it lives under skills/stages/work/scripts/ until cutover)."
  echo "# regenerate: git cat-file -p $ws_blob >ws.sh && bash scripts/ci/bench-plan-latency.sh --before ws.sh >lb.tmp && mv lb.tmp cli/tests/fixtures/plan-corpus/latency-before.tsv"
  echo "# method: one sample = one fork/exec of 'bash SCRIPT start <last phase> <plan>' timed by one perl process (Time::HiRes), stdio on /dev/null, a fresh copy of the plan (last phase reopened as planned) written before each sample outside the timed window; slots round-robin with the 17KB/100KB order swapped every round; $WARMUP warm-up rounds dropped; p50/p95 by nearest rank; build: bun build $BUILD_MODE for hello."
  echo "# plans: 17KB = split-monoclaudian last snapshot reopened, 100KB = post-cutover-hardening last snapshot reopened (cli/tests/fixtures/plan-corpus/)."
  if [ -n "${BENCH_NOTE:-}" ]; then echo "# note: $BENCH_NOTE"; fi
  printf 'command\tplan\tplan_bytes\tsamples\tp50_ms\tp95_ms\thello_p95_ms\tp95_minus_hello_ms\texit_nonzero\thost\tbun\tbash\tdate\n'
  for size in 17KB 100KB; do
    awk -F '\t' -v ws="$WS_LABEL" -v size="$size" -v cmd="bash {write-script} start $(phase_of "$size") {plan}" \
      -v pb="$(bytes "$T/src-reopened-$size.md")" -v host="$host" -v bunv="$bunv" -v bashv="$bashv" -v day="$day" '
      $1 == "hello" && $2 == size { h = $5 }
      $1 == ws && $2 == size { n = $3; p50 = $4; p95 = $5; bad = $6 }
      END { printf "%s\t%s\t%s\t%d\t%.2f\t%.2f\t%.2f\t%.2f\t%d\t%s\t%s\t%s\t%s\n", cmd, size, pb, n, p50, p95, h, p95 - h, bad, host, bunv, bashv, day }' "$T/results.tsv"
  done
else
  cat "$T/table.md"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat "$T/table.md" >>"$GITHUB_STEP_SUMMARY"; fi
fi
exit "$RC"
