#!/usr/bin/env bash
# Latency harness for zhrn plan verbs (plan zhrn-plan-state, requirement R4).
#
# Measures per-command p95 against the p95 of a Bun hello-world binary built and
# run on the same host, at the 17 KB and 100 KB replay plans reconstructed from
# cli/tests/fixtures/plan-corpus/ (no git history, no zhrn on PATH needed).
#
# Usage:
#   bash scripts/ci/bench-plan-latency.sh --report [-- CMD ARG...]
#       Markdown table (command | plan | p50 | p95 | p95 - hello p95), also
#       appended to $GITHUB_STEP_SUMMARY when set. Always exits 0 once measured.
#       Extra CMD is timed too; an argument {plan} becomes the plan path and the
#       plan is restored before every sample (treated as a writing command).
#   bash scripts/ci/bench-plan-latency.sh --gate
#       Times every PLAN_VERBS entry and applies the R4 rule: fail when any
#       p95 - hello p95 > 15 ms at either size, or p95(100 KB) - p95(17 KB)
#       > 3 ms; absolute numbers are reported, not gated.
#   bash scripts/ci/bench-plan-latency.sh --selftest
#       Checks the gate rule on synthetic p95 numbers; needs no Bun or fixtures.
#
# Method: one sample = one fork/exec of the command, timed by a single
# long-lived perl process (Time::HiRes), stdin/stdout/stderr on /dev/null. All
# (command, plan size) slots run round-robin in one loop; BENCH_WARMUP rounds
# (default 10) are discarded, then BENCH_SAMPLES rounds (default 100) are kept.
# Percentiles by nearest rank: value at rank ceil(p/100 * n) of the sorted
# samples. Writing commands get a fresh copy of the plan before each sample,
# outside the timed window. hello and zhrn are built with the same flags.
set -euo pipefail
export LC_ALL=C

# ---- zhrn plan verbs timed by --gate (and by --report once 'plan' exists) ----
# One entry per verb: "label|mode|args". mode is ro (reads the plan) or rw
# (writes it: the plan is restored before every sample). {plan} in args is the
# plan path; the working directory is a scratch git repository holding the plan
# at .monows/plans/active/bench.md. Phase block-verbs sets the exact arguments
# once the block format exists. migrate is excluded (outside the budget, Q15).
PLAN_VERBS=(
  "new|rw|plan new {plan}"
  "next|ro|plan next {plan}"
  "gate|rw|plan gate {plan}"
  "amend|rw|plan amend {plan}"
  "close|rw|plan close {plan}"
  "block|rw|plan block {plan}"
  "unblock|rw|plan unblock {plan}"
  "status|ro|plan status {plan}"
  "guard|ro|plan guard {plan}"
  "merge|rw|plan merge {plan}"
)
REL_LIMIT_MS=15   # p95 - hello p95, per verb, per plan size (R4, Q28)
SIZE_LIMIT_MS=3   # p95 at 100 KB - p95 at 17 KB, per verb (R4, Q28)
# ------------------------------------------------------------------------------

usage() {
  sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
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
  if [ "$fails" = 0 ]; then echo "selftest: gate rule OK"; else echo "selftest: FAILED"; exit 1; fi
}

MODE=
EXTRA=()
while [ $# -gt 0 ]; do
  case "$1" in
    --report|--gate|--selftest) MODE=${1#--}; shift ;;
    --) shift; EXTRA=("$@"); break ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done
[ -n "$MODE" ] || usage
if [ "$MODE" = selftest ]; then selftest; exit 0; fi
if [ "$MODE" = gate ] && [ ${#EXTRA[@]} -gt 0 ]; then echo "--gate takes no extra command" >&2; exit 2; fi

cd "$(dirname "$0")/../.."
ROOT=$PWD
# Run from inside a Git hook, the caller's GIT_DIR/GIT_INDEX_FILE/... would
# steer the fixture's git commands into the calling repository.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
command -v bun >/dev/null || { echo "bun not found on PATH" >&2; exit 2; }
command -v perl >/dev/null || { echo "perl not found on PATH" >&2; exit 2; }
SAMPLES=${BENCH_SAMPLES:-100}
WARMUP=${BENCH_WARMUP:-10}

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

# Build hello and zhrn with the same flags; --bytecode when this Bun supports it.
printf 'console.log("hello")\n' >"$T/hello.ts"
FLAGS=(--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig)
BUILD_MODE="--compile --bytecode"
if ! (cd "$T" && bun build "$T/hello.ts" "${FLAGS[@]}" --bytecode --outfile "$T/hello" >"$T/build.log" 2>&1); then
  BUILD_MODE="--compile"
  (cd "$T" && bun build "$T/hello.ts" "${FLAGS[@]}" --outfile "$T/hello" >"$T/build.log" 2>&1) || { cat "$T/build.log" >&2; exit 2; }
fi
if [ "$BUILD_MODE" = "--compile" ]; then BC=(); else BC=(--bytecode); fi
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

# Plans: the last snapshot of split-monoclaudian (17 KB) and post-cutover-hardening (100 KB).
bash "$ROOT/cli/tests/fixtures/plan-corpus/reconstruct.sh" "$T/snap" >"$T/reconstruct.log" 2>&1 || { cat "$T/reconstruct.log" >&2; exit 2; }
last_snapshot() { find "$T/snap/$1" -name '*.md' | sort | tail -n 1; }
PLAN_17=$(last_snapshot split-monoclaudian)
PLAN_100=$(last_snapshot post-cutover-hardening)
for size in 17KB 100KB; do
  repo=$T/repo-$size
  mkdir -p "$repo/.monows/plans/active"
  git -C "$repo" init -q
  if [ "$size" = 17KB ]; then src=$PLAN_17; else src=$PLAN_100; fi
  cp "$src" "$T/src-$size.md"
done
bytes() { wc -c <"$1" | tr -d ' '; }

# Slot spec, one line per (command, size), fields separated by TAB:
# label, size, rw (0|1), source plan, work plan, cwd, argv joined by \x1f.
US=$(printf '\037')
add_slot() { # label rw argv...
  local label=$1 rw=$2 size work argv a
  shift 2
  for size in 17KB 100KB; do
    work=$T/repo-$size/.monows/plans/active/bench.md
    argv=
    for a in "$@"; do a=${a//\{plan\}/$work}; argv=$argv${argv:+$US}$a; done
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$label" "$size" "$rw" "$T/src-$size.md" "$work" "$T/repo-$size" "$argv" >>"$T/slots.tsv"
  done
}
: >"$T/slots.tsv"
add_slot hello 0 "$T/hello" "{plan}"
add_slot "zhrn --version" 0 "$ZHRN" --version
if [ "$PLAN_OK" = 1 ]; then
  for entry in "${PLAN_VERBS[@]}"; do
    label=${entry%%|*}; rest=${entry#*|}; mode=${rest%%|*}; args=${rest#*|}
    rw=0; if [ "$mode" = rw ]; then rw=1; fi
    set -f   # split args on spaces without globbing
    # shellcheck disable=SC2086
    add_slot "plan $label" "$rw" "$ZHRN" $args
    set +f
  done
fi
if [ ${#EXTRA[@]} -gt 0 ]; then
  add_slot "$(basename "${EXTRA[0]}")" 1 "${EXTRA[@]}"
fi

# Timer: one perl process spawns every sample; prints label, size, n, p50, p95, non-zero exits.
perl -MTime::HiRes=time -MFile::Copy=copy -e '
  my ($slots, $warm, $keep) = @ARGV;
  open my $fh, "<", $slots or die "$slots: $!";
  my @s;
  while (<$fh>) { chomp; my @f = split /\t/, $_, 7; $f[6] = [split /\x1f/, $f[6]]; push @s, {f => \@f, t => [], bad => 0} }
  for my $x (@s) { my $f = $x->{f}; copy($f->[3], $f->[4]) or die "copy: $!" }
  for my $round (1 .. $warm + $keep) {
    for my $x (@s) {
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
    }
  }
  sub rank { my ($p, @v) = @_; my $r = int($p / 100 * @v); $r++ if $r < $p / 100 * @v; $r = 1 if $r < 1; return $v[$r - 1] }
  for my $x (@s) {
    my @v = sort { $a <=> $b } @{$x->{t}};
    printf "%s\t%s\t%d\t%.2f\t%.2f\t%d\n", $x->{f}[0], $x->{f}[1], scalar @v, rank(50, @v), rank(95, @v), $x->{bad};
  }
' "$T/slots.tsv" "$WARMUP" "$SAMPLES" >"$T/results.tsv"

# Table.
{
  echo "### zhrn plan latency ($MODE)"
  echo
  echo "Host: $(uname -srm); Bun $(bun --version); builds: bun build $BUILD_MODE; $SAMPLES samples per row after $WARMUP warm-up rounds, round-robin, p95 by nearest rank."
  echo "Plans: 17KB = split-monoclaudian last snapshot ($(bytes "$PLAN_17") B), 100KB = post-cutover-hardening last snapshot ($(bytes "$PLAN_100") B)."
  echo
  echo "| command | plan | p50 ms | p95 ms | p95 − hello p95 ms | exit≠0 |"
  echo "|---|---|---:|---:|---:|---:|"
  awk -F '\t' '
    { r[NR] = $0; if ($1 == "hello") h[$2] = $5 }
    END { for (i = 1; i <= NR; i++) { split(r[i], f, "\t"); printf "| %s | %s | %.2f | %.2f | %+.2f | %d |\n", f[1], f[2], f[4], f[5], f[5] - h[f[2]], f[6] } }' "$T/results.tsv"
  echo
  if [ "$PLAN_OK" = 0 ]; then
    echo "zhrn plan not available yet (this build rejects 'plan' as an unknown command): only hello and zhrn --version are timed."
  fi
  if awk -F '\t' '$6 > 0 { found = 1 } END { exit !found }' "$T/results.tsv"; then
    echo "Warning: some samples exited non-zero (exit≠0 column); their latency may not reflect real work."
  fi
} >"$T/table.md"

GATE_RC=0
if [ "$MODE" = gate ]; then
  awk -F '\t' '$1 ~ /^plan / { l = $1; sub(/^plan /, "", l); print l "\t" $2 "\t" $5 } $1 == "hello" { print $1 "\t" $2 "\t" $5 }' "$T/results.tsv" \
    | gate_rule >"$T/gate.txt" || GATE_RC=1
  if awk -F '\t' '$1 ~ /^plan / && $6 > 0 { print "FAIL " $1 " at " $2 ": " $6 " samples exited non-zero"; found = 1 } END { exit !found }' "$T/results.tsv" >>"$T/gate.txt"; then
    GATE_RC=1
  fi
  if [ "$GATE_RC" = 0 ]; then echo "Gate (R4): PASS" >>"$T/gate.txt"; else echo "Gate (R4): FAIL" >>"$T/gate.txt"; fi
  { echo; echo '~~~'; cat "$T/gate.txt"; echo '~~~'; } >>"$T/table.md"
fi

cat "$T/table.md"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat "$T/table.md" >>"$GITHUB_STEP_SUMMARY"; fi
exit "$GATE_RC"
