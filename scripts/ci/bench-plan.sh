#!/usr/bin/env bash
# bench-plan.sh — per-transition "before" numbers for plan state changes, read from
# the replay fixtures in cli/tests/fixtures/plan-corpus/ and the committed table
# cli/tests/fixtures/plan-corpus/before.tsv. Needs bash, perl and git (git apply /
# hash-object only, no repository or history); safe on a bare checkout.
#
# Usage:
#   bench-plan.sh                 print the before table, per-plan totals and the
#                                 corpus statistics (wall_ms is indicative)
#   bench-plan.sh --check         rebuild the snapshots from the fixtures and assert
#                                 before.tsv matches them (diff_bytes, physical_bytes,
#                                 tokens_read exactly; wall_ms is not checked), the
#                                 per-plan transition counts (pinned below), and
#                                 stats.tsv (totals, and the three replayed plans'
#                                 rows against their last snapshot)
#   bench-plan.sh --check effort  R2: one zhrn call per transition on a migrated replay plan,
#                                 each call at most 200 bytes of argv, diff bytes per writing
#                                 transition reported (not gated); builds zhrn from cli/ (needs
#                                 bun and git) or uses $ZHRN; exits 2 when zhrn has no plan verbs
#   bench-plan.sh --check tokens  R3: what zhrn prints per transition (next output plus any
#                                 refusal) is at most 40 tokens, ceil(bytes/4), same rule as
#                                 tokens_read; exits 2 like --check effort
#   bench-plan.sh --report        before table, then the after columns (writes, argv, diff,
#                                 tokens, wall_ms of one zhrn call) and the latency-before.tsv
#                                 rows beside bench-plan-latency.sh --report's after rows; the
#                                 after part says "needs zhrn plan" and exits 0 until zhrn
#                                 has plan verbs
#   bench-plan.sh --recompute     print the computed columns (no wall_ms), the
#                                 input used to regenerate before.tsv
#   bench-plan.sh --rules         print the counting rules
#
# Counting rules (also printed by --rules):
#   transition      one plan-touching commit in a replay series: one manifest.tsv row.
#   diff_bytes      index 000: the snapshot's size (every line added). Otherwise, in
#                   the commit's patch, every line after the first @@ that starts
#                   with + or -: its bytes without the marker, plus 1 for its newline
#                   (0 when the next line is "\ No newline at end of file").
#                   A zero-byte patch (rename only) is 0.
#   physical_bytes  size in bytes of the plan as of the commit: the whole file the
#                   work stage's write script rewrites (temp file + rename) per call.
#   tokens_read     ceil(bytes / 4) of what an agent reads today for a start/done
#                   transition: the work stage SKILL.md + references/work.md +
#                   references/work-full.md (sizes at 7c05f75, stored below as data,
#                   never read live) plus, from the plan before the transition
#                   (snapshot N-1; index 000 uses its own snapshot): the
#                   "## Current State and Next Action" section, the last 5 "- "
#                   lines of "## Log", and the phase block (from its
#                   "- phase_slug:" line to the next phase or "## " heading) of
#                   Current State's active_phase, or, when that is none or names no
#                   phase, of the first phase whose status is not done (none if all done).
#   wall_ms         INDICATIVE only: measured once on a scratch copy of a noisy host, not
#                   by this script; method in the "# wall_ms:" comment rows of before.tsv.
#                   NA: no call accepted; a plan's median over few samples (n is printed
#                   as wall_n) is a single reading, not a baseline.
#   writes          transitions with diff_bytes > 0. Medians are taken over the
#                   writes after index 000 (the creation commit is not a step).
#
#   after tokens    ceil(bytes/4) of what zhrn prints during one transition: the next output
#                   plus the refusal text of a refused call (stdout and stderr, both counted).
#   after argv_B    bytes of the command line the agent emits for one transition, "zhrn" and
#                   the spaces included. R2 gates it at 200 bytes, not the diff bytes.
#   after diff_B    same counting rule as diff_bytes, over the plan's git diff in a scratch
#                   repository, one writing transition (gate, close) at a time. Reported only.
#
# Exit codes: 0 ok; 1 check failed; 2 usage, or a check that needs zhrn plan.
set -euo pipefail
export LC_ALL=C

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CORPUS="$ROOT/cli/tests/fixtures/plan-corpus"
TABLE="$CORPUS/before.tsv"

# Reference sizes in bytes at 7c05f75 (data; the stage references are rewritten later).
REF_WORK_SKILL=979      # skills/stages/work/SKILL.md
REF_WORK_MD=1621        # skills/stages/work/references/work.md
REF_WORK_FULL=10320     # skills/stages/work/references/work-full.md
REF_BYTES=$((REF_WORK_SKILL + REF_WORK_MD + REF_WORK_FULL))
LOG_TAIL=5
EFFORT_MAX_B=200     # R2: bytes the agent emits per transition
TOKENS_MAX=40        # R3: tokens zhrn prints per transition
LATENCY_BEFORE="$CORPUS/latency-before.tsv"

# Pinned transition counts per replay plan (the one place; capture.sh REPLAY holds the same).
PINNED="skills-to-monoclaudian:4 split-monoclaudian:5 post-cutover-hardening:61"
# Pinned stats.tsv totals: plans, bytes, Log, Validation, phases, commits.
STATS="$CORPUS/stats.tsv"
EXP_STATS="23 622204 395 71 61 239"

usage() { awk 'NR > 1 && /^# Counting rules/ {exit} NR > 1 && /^#/' "$0" | sed 's/^# \{0,1\}//'; }
rules() { awk '/^# Counting rules/ {on = 1} on && !/^#/ {exit} on' "$0" | sed 's/^# \{0,1\}//'; }
die_usage() { echo "bench-plan: $1" >&2; echo "run bench-plan.sh --help for usage" >&2; exit 2; }

# compute SNAPDIR: one row per manifest row: plan, index, sha7, diff_bytes, physical_bytes, tokens_read
compute() {
  perl -e '
    use strict; use warnings;
    my ($corpus, $snapdir, $ref, $tail) = @ARGV;
    sub slurp { my $f = shift; open(my $h, "<:raw", $f) or return undef; local $/; my $s = <$h>; close $h; return $s; }
    sub diff_bytes {
      my $p = shift; my @l = split /\n/, $p, -1; pop @l if @l && $l[-1] eq "";
      my ($in, $n) = (0, 0);
      for my $i (0..$#l) {
        if ($l[$i] =~ /^@@/) { $in = 1; next; }
        next unless $in;
        if ($l[$i] =~ /^[+-]/) {
          my $nl = ($i < $#l && $l[$i+1] =~ /^\\ No newline/) ? 0 : 1;
          $n += length($l[$i]) - 1 + $nl;
        }
      }
      return $n;
    }
    sub section { my ($t, $h) = @_; return $t =~ /^(## \Q$h\E\n.*?)(?=^## |\z)/ms ? $1 : ""; }
    sub read_bytes {
      my $t = shift;
      my $cs = section($t, "Current State and Next Action");
      my $log = section($t, "Log");
      my @e = grep { /^- / } split /\n/, $log;
      @e = @e[-$tail..-1] if @e > $tail;
      my $lt = join("", map { "$_\n" } @e);
      my ($ap) = $cs =~ /^- active_phase:\s*\x60?([^\s\x60]+)/m;
      my %blk; my @order; my %st;
      while ($t =~ /^(- phase_slug: \x60([^\x60]+)\x60.*?)(?=^- phase_slug:|^## |\z)/msg) {
        my ($b, $s) = ($1, $2); push @order, $s; $blk{$s} = $b;
        ($st{$s}) = $b =~ /^\s+status:\s*(\S+)/m; $st{$s} //= "";
      }
      my $ph = (defined $ap && exists $blk{$ap}) ? $ap : undef;
      if (!defined $ph) { for (@order) { if ($st{$_} ne "done") { $ph = $_; last; } } }
      my $pb = defined $ph ? $blk{$ph} : "";
      return length($cs) + length($lt) + length($pb);
    }
    for my $m (sort glob("$corpus/*/manifest.tsv")) {
      my ($slug) = $m =~ m{/([^/]+)/manifest\.tsv$};
      open(my $h, "<", $m) or die "bench-plan: cannot read $m\n";
      my $prev;
      while (my $row = <$h>) {
        chomp $row; my ($idx, $sha, undef, undef, undef, $file) = split /\t/, $row;
        next if $idx eq "index";
        my $sha7 = substr($sha, 0, 7);
        my $snap = "$snapdir/$slug/$idx-$sha7.md";
        my $cur = slurp($snap);
        die "FAIL $slug index $idx: snapshot not rebuilt ($snap missing)\n" unless defined $cur;
        my $pt = $file =~ /\.snapshot$/ ? undef : slurp("$corpus/$slug/$file");
        die "FAIL $slug index $idx: missing fixture $file\n" if $file !~ /\.snapshot$/ && !defined $pt;
        my $db = defined $pt ? diff_bytes($pt) : length($cur);
        my $before = defined $prev ? $prev : $cur;
        my $tok = int(($ref + read_bytes($before) + 3) / 4);
        print join("\t", $slug, $idx, $sha7, $db, length($cur), $tok), "\n";
        $prev = $cur;
      }
      close $h;
    }
  ' "$CORPUS" "$1" "$REF_BYTES" "$LOG_TAIL"
}

# rebuild DEST: runs reconstruct.sh; on failure names the plan and index it stopped at.
rebuild() {
  local dest=$1 out rc=0 m slug idx sha
  out=$(bash "$CORPUS/reconstruct.sh" "$dest" 2>&1) || rc=$?
  [ "$rc" -eq 0 ] && return 0
  printf '%s\n' "$out" | sed 's/^/  reconstruct: /' >&2
  printf '%s\n' "$out" | awk '/^MISMATCH /{printf "FAIL %s index %s: rebuilt snapshot does not match its manifest blob (%s)\n", $2, $3, substr($4,1,7)}' >&2
  for m in "$CORPUS"/*/manifest.tsv; do
    slug=$(basename "$(dirname "$m")")
    while IFS="$(printf '\t')" read -r idx sha _; do
      [ "$idx" = index ] && continue
      if [ ! -f "$dest/$slug/$idx-$(printf '%s' "$sha" | cut -c1-7).md" ]; then
        echo "FAIL $slug index $idx: patch does not apply, snapshot not rebuilt" >&2
        return 1
      fi
    done < "$m"
  done
  return 1
}

print_table() {
  [ -f "$TABLE" ] || { echo "bench-plan: missing $TABLE" >&2; exit 1; }
  echo "before: today's plan transitions, replay fixtures at 811a0f0 (counting rules: bench-plan.sh --rules)"
  echo "tokens_read rule: ceil(bytes/4); read set = $REF_BYTES B of work-stage SKILL.md + references at 7c05f75 + plan sections"
  echo "wall_ms is INDICATIVE: host-noisy, single run per row, some rows NA; do not read it as a baseline"
  grep '^# wall_ms' "$TABLE" | sed 's/^# /  /' || true
  echo
  awk -F'\t' '!/^#/ {printf "%-24s %5s %-7s %10s %14s %11s %7s\n", $1, $2, $3, $4, $5, $6, ($1 == "plan" ? "wall_ms(indicative)" : $7)}' "$TABLE"
  echo
  awk -F'\t' '
    function med(a, n,   i, j, t) { if (n == 0) return "NA"
      for (i = 2; i <= n; i++) { t = a[i]; for (j = i - 1; j >= 1 && a[j] > t; j--) a[j+1] = a[j]; a[j+1] = t }
      return (n % 2) ? a[(n+1)/2] : (a[n/2] + a[n/2+1]) / 2 }
    /^#/ || $1 == "plan" { next }
    { p = $1; if (!(p in seen)) { seen[p] = 1; order[++np] = p }
      tr[p]++; tok[p] += $6
      if ($4 > 0) w[p]++
      if ($2 != "000" && $4 > 0) { nd[p]++; D[p, nd[p]] = $4; P[p, nd[p]] = $5 }
      nt[p]++; T[p, nt[p]] = $6
      if ($7 != "NA") { nw[p]++; WL[p, nw[p]] = $7 } }
    END {
      printf "%-24s %11s %6s %13s %17s %13s %10s %6s %27s\n", "plan", "transitions", "writes", "median_diff_B", "median_physical_B", "median_tokens", "sum_tokens", "wall_n", "median_wall_ms(indicative)"
      for (k = 1; k <= np; k++) { p = order[k]
        split("", a); for (i = 1; i <= nd[p]; i++) a[i] = D[p, i]; md = med(a, nd[p])
        split("", a); for (i = 1; i <= nd[p]; i++) a[i] = P[p, i]; mp = med(a, nd[p])
        split("", a); for (i = 1; i <= nt[p]; i++) a[i] = T[p, i]; mt = med(a, nt[p])
        split("", a); for (i = 1; i <= nw[p]; i++) a[i] = WL[p, i]; mw = med(a, nw[p])
        printf "%-24s %11d %6d %13s %17s %13s %10d %6d %27s\n", p, tr[p], w[p], md, mp, mt, tok[p], nw[p], mw }
    }' "$TABLE"
  echo
  print_stats
}

# ---- after: zhrn plan, driven in a scratch repository --------------------------------------
# The one place that spells the verbs' flags. The surface file freezes the verb names, exit codes
# and the refusal line; the flags below follow the verbs' own --help and change here only.
# {phase} is the first phase of the migrated replay plan.
# label|writes|args      writes=1: the call appends one line to the block (gate, close)
AFTER_STEPS=(
  "gate|1|plan gate {phase} --verdict APPROVED --mode gate --judge same-session"
  "close|1|plan close {phase}"
)
# One refused call: closing the already closed phase must refuse with the R6 line.
AFTER_REFUSAL="plan close {phase}"
AFTER_PLAN=skills-to-monoclaudian

# zhrn_setup DIR: sets ZHRN_CMD; 2 when zhrn has no plan verbs.
zhrn_setup() {
  if [ -n "${ZHRN:-}" ]; then ZHRN_CMD=("$ZHRN")
  else
    command -v bun >/dev/null 2>&1 || { echo "bench-plan: bun not found; set ZHRN to a zhrn binary" >&2; return 2; }
    bun build "$ROOT/cli/src/cli.ts" --outfile "$1/zhrn.js" --target bun >/dev/null 2>&1 || { echo "bench-plan: bun build of cli/src/cli.ts failed" >&2; return 1; }
    ZHRN_CMD=(bun "$1/zhrn.js")
  fi
  "${ZHRN_CMD[@]}" plan --help >/dev/null 2>&1 || { echo "bench-plan: needs zhrn plan: 'zhrn plan --help' exits non-zero" >&2; return 2; }
}

# diff_bytes_of: stdin is a unified diff; prints bytes by the diff_bytes rule above.
diff_bytes_of() {
  awk 'BEGIN{n=0} /^@@/{on=1; next} on && /^\\ No newline/{next} on && /^[+-]/{n += length($0)} END{print n}'
}

# timed_in DIR OUTFILE ARGS...: runs ARGS in DIR with stdout and stderr merged into OUTFILE and appends the ms.
timed_in() {
  local d=$1 o=$2 t=$3; shift 3
  ( cd "$d" && T="$t" perl -MTime::HiRes=time -e '$s=time; $r=system(@ARGV); open F,">>",$ENV{T}; printf F "%.1f\n",(time-$s)*1000; exit($r>>8)' -- "$@" ) >"$o" 2>&1
}

# after_run DIR OUT: runs the scenario in a scratch repo; one TSV row per call in OUT:
# label rc writes argv_B next_B refusal_B diff_B wall_ms
after_run() {
  local dir=$1 out=$2 snap="$1/snap" repo="$1/repo" plan last phase label w args line i rc db rb
  rebuild "$snap" || return 1
  for last in "$snap/$AFTER_PLAN"/*.md; do :; done
  mkdir -p "$repo/.monows/plans/active"
  git -C "$repo" init -q
  git -C "$repo" config user.email bench@example.invalid
  git -C "$repo" config user.name bench
  plan=".monows/plans/active/$AFTER_PLAN.md"
  cp "$last" "$repo/$plan"
  git -C "$repo" add -A && git -C "$repo" commit -qm base
  phase=$(perl -ne 'print "$1\n" and exit if /^- phase_slug: `([^`]+)`/' "$repo/$plan")
  [ -n "$phase" ] || { echo "bench-plan: no phase_slug in the $AFTER_PLAN snapshot" >&2; return 1; }
  ( cd "$repo" && "${ZHRN_CMD[@]}" plan migrate >/dev/null 2>&1 ) || { echo "bench-plan: zhrn plan migrate failed on $AFTER_PLAN" >&2; return 1; }
  git -C "$repo" add -A && git -C "$repo" commit -q --allow-empty -m migrate
  : > "$out"
  i=0
  for line in "${AFTER_STEPS[@]}" "refusal|0|$AFTER_REFUSAL"; do
    i=$((i + 1)); label=${line%%|*}; w=${line#*|}; w=${w%%|*}; args=${line#*|*|}; args=${args//\{phase\}/$phase}
    : > "$dir/ms.$i"
    timed_in "$repo" "$dir/next.$i" "$dir/ms.$i" "${ZHRN_CMD[@]}" plan next || true
    : > "$dir/ms.$i"
    rc=0
    # shellcheck disable=SC2086
    timed_in "$repo" "$dir/res.$i" "$dir/ms.$i" "${ZHRN_CMD[@]}" $args || rc=$?
    db=0; rb=0
    [ "$rc" -ne 0 ] && rb=$(wc -c < "$dir/res.$i" | tr -d ' ')
    [ "$w" = 1 ] && db=$(git -C "$repo" diff --no-color -U0 -- "$plan" | diff_bytes_of)
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$label" "$rc" "$w" "$(printf 'zhrn %s' "$args" | wc -c | tr -d ' ')" \
      "$(wc -c < "$dir/next.$i" | tr -d ' ')" "$rb" "$db" "$(cat "$dir/ms.$i")" >> "$out"
    if [ "$w" = 1 ] && [ "$rc" -eq 0 ]; then git -C "$repo" add -A; git -C "$repo" commit -qm "$label"; fi
  done
}

# after_check MODE: effort | tokens
after_check() {
  local mode=$1 tmp fail=0 label rcx w argv nextb refb diffb ms tok med
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' RETURN
  zhrn_setup "$tmp" || return $?
  after_run "$tmp" "$tmp/after.tsv" || return 1
  [ -s "$tmp/after.tsv" ] || { echo "bench-plan --check $mode: FAIL (no calls ran)" >&2; return 1; }
  while IFS=$'\t' read -r label rcx w argv nextb refb diffb ms; do
    if [ "$label" = refusal ]; then
      [ "$rcx" -eq 1 ] || { echo "FAIL $label: want rc=1 (refusal), got rc=$rcx" >&2; fail=1; }
    elif [ "$rcx" -ne 0 ]; then echo "FAIL $label: rc=$rcx" >&2; fail=1; fi
    if [ "$mode" = effort ]; then
      [ "$argv" -le "$EFFORT_MAX_B" ] || { echo "FAIL $label: $argv B of argv, limit $EFFORT_MAX_B" >&2; fail=1; }
      printf '%-8s rc=%s argv_B=%s diff_B=%s wall_ms=%s\n' "$label" "$rcx" "$argv" "$diffb" "$ms"
    else
      tok=$(( (nextb + refb + 3) / 4 ))
      [ "$tok" -le "$TOKENS_MAX" ] || { echo "FAIL $label: $tok tokens printed (next $nextb B + refusal $refb B), limit $TOKENS_MAX" >&2; fail=1; }
      printf '%-8s next_B=%s refusal_B=%s tokens=%s\n' "$label" "$nextb" "$refb" "$tok"
    fi
  done < "$tmp/after.tsv"
  if [ "$mode" = effort ]; then
    med=$(awk -F'\t' '!/^#/ && $1 != "plan" {n++; a[n]=$5} END {for(i=2;i<=n;i++){t=a[i];for(j=i-1;j>=1&&a[j]+0>t+0;j--)a[j+1]=a[j];a[j+1]=t} print (n%2)?a[(n+1)/2]:(a[n/2]+a[n/2+1])/2}' "$TABLE")
    echo "reported, not gated: today's whole-file rewrite is a median $med B per transition; diff_B above is the added and removed bytes of the plan's git diff"
  fi
  [ "$fail" -eq 0 ] || { echo "bench-plan --check $mode: FAIL" >&2; return 1; }
  echo "bench-plan --check $mode: ok"
}

# report_after: the R1 after columns and the latency rows.
report_after() {
  local tmp rc=0 writes=0 label rcx w argv nextb refb diffb ms
  echo
  echo "after: zhrn plan on the migrated $AFTER_PLAN replay plan (counting rules: bench-plan.sh --rules)"
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' RETURN
  zhrn_setup "$tmp" || rc=$?
  if [ "$rc" -ne 0 ]; then echo "  after: not available: needs zhrn plan"; else
    after_run "$tmp" "$tmp/after.tsv" || return 1
    printf '%-8s %5s %7s %7s %10s %10s %8s\n' call rc writes argv_B next_B refusal_B diff_B
    while IFS=$'\t' read -r label rcx w argv nextb refb diffb ms; do
      printf '%-8s %5s %7s %7s %10s %10s %8s  wall_ms=%s tokens=%s\n' "$label" "$rcx" "$w" "$argv" "$nextb" "$refb" "$diffb" "$ms" "$(( (nextb + refb + 3) / 4 ))"
      writes=$((writes + w))
    done < "$tmp/after.tsv"
    echo "  writes per plan (one gate and one close for one phase): $writes"
  fi
  echo
  echo "latency, before (latency-before.tsv: p95 of one write-script call, bash fork/exec; hello is the Bun floor)"
  [ -f "$LATENCY_BEFORE" ] || { echo "bench-plan: missing $LATENCY_BEFORE" >&2; return 1; }
  grep -v '^#' "$LATENCY_BEFORE"
  echo "latency, after (bench-plan-latency.sh --report)"
  if [ "$rc" -ne 0 ]; then echo "  not available: needs zhrn plan"; else
    bash "$ROOT/scripts/ci/bench-plan-latency.sh" --report || return 1
  fi
}

print_stats() {
  [ -f "$STATS" ] || { echo "bench-plan: missing $STATS" >&2; exit 1; }
  echo "corpus statistics (stats.tsv: every archived plan at 811a0f0, expected totals checked by --check)"
  awk -F'\t' 'NR > 1 { n++; b += $2; l += $3; v += $4; p += $5; c += $6 }
    END { printf "  %d plans, %d bytes, %d Log, %d Validation, %d phases, %d commits (sum of per-plan counts)\n", n, b, l, v, p, c }' "$STATS"
}

# check_floor: per-plan transition counts must equal PINNED, in the manifests and in before.tsv.
check_floor() {
  local e slug want got rows fail=0 d
  for e in $PINNED; do
    slug=${e%%:*}; want=${e##*:}
    if [ -f "$CORPUS/$slug/manifest.tsv" ]; then
      got=$(awk -F'\t' 'NR > 1 && $1 != "index" && $1 != "" {n++} END {print n + 0}' "$CORPUS/$slug/manifest.tsv")
    else got=missing; fi
    if [ "$got" != "$want" ]; then if [ "$got" = missing ]; then echo "FAIL $slug: manifest.tsv missing (plan dir dropped), pinned $want transitions" >&2; else echo "FAIL $slug: manifest.tsv has $got transitions, pinned $want" >&2; fi; fail=1; fi
    rows=$(awk -F'\t' -v s="$slug" '!/^#/ && $1 == s {n++} END {print n + 0}' "$TABLE")
    if [ "$rows" != "$want" ]; then echo "FAIL $slug: before.tsv has $rows rows, pinned $want" >&2; fail=1; fi
  done
  for d in "$CORPUS"/*/; do
    [ -d "$d" ] || continue
    slug=$(basename "$d")
    case " $PINNED " in *" $slug:"*) ;; *) echo "FAIL $slug: plan dir is not in the pinned set" >&2; fail=1 ;; esac
  done
  return "$fail"
}

# check_stats SNAPDIR: stats.tsv totals equal EXP_STATS; each replayed plan's row equals
# its last snapshot (bytes, log, validation, phases) and its pinned transition count.
check_stats() {
  [ -f "$STATS" ] || { echo "FAIL missing $STATS" >&2; return 1; }
  perl -e '
    use strict; use warnings;
    my ($stats, $snapdir, $exp, $pinned) = @ARGV; my $fail = 0;
    my %pin = map { split /:/ } split / /, $pinned;
    my @tot = (0) x 6; my %seen;
    open(my $h, "<", $stats) or die; my $hdr = <$h>;
    while (<$h>) { chomp; my @f = split /\t/, $_, -1;
      if (@f != 6 || grep { !/^[0-9]+$/ } @f[1..5]) { print STDERR "FAIL stats.tsv row " . ($f[0] // "?") . ": expected plan and 5 integers\n"; $fail = 1; next; }
      if ($seen{$f[0]}++) { print STDERR "FAIL stats.tsv $f[0]: duplicate row\n"; $fail = 1; next; }
      $tot[0]++; $tot[$_] += $f[$_] for 1..5;
      next unless exists $pin{$f[0]};
      if ($f[5] != $pin{$f[0]}) { print STDERR "FAIL stats.tsv $f[0]: commits $f[5], pinned transitions $pin{$f[0]}\n"; $fail = 1; }
      my @s = sort glob("$snapdir/$f[0]/*.md");
      unless (@s) { print STDERR "FAIL stats.tsv $f[0]: no rebuilt snapshot to compare\n"; $fail = 1; next; }
      my $t = do { open(my $s, "<:raw", $s[-1]) or die; local $/; <$s> };
      my ($log) = $t =~ /^## Log\n(.*?)(?=^## |\z)/ms; my ($val) = $t =~ /^## Validation\n(.*?)(?=^## |\z)/ms;
      my $ph = () = $t =~ /^- phase_slug:/mg; $ph ||= 1;
      my @got = (length($t), scalar(() = ($log // "") =~ /^- /mg), scalar(() = ($val // "") =~ /^- /mg), $ph);
      my @nm = ("bytes", "log", "validation", "phases");
      for my $i (0..3) { if ($got[$i] != $f[$i+1]) { print STDERR "FAIL stats.tsv $f[0]: $nm[$i] stats.tsv=$f[$i+1] last snapshot=$got[$i]\n"; $fail = 1; } }
    }
    close $h;
    my @e = split / /, $exp; my @nm = ("plans", "bytes", "log", "validation", "phases", "commits");
    for my $i (0..5) { if ($tot[$i] != $e[$i]) { print STDERR "FAIL stats.tsv total $nm[$i]: $tot[$i], expected $e[$i] (a per-plan row changed, was dropped or added; replayed plans are named above when they differ)\n"; $fail = 1; } }
    exit $fail;
  ' "$STATS" "$1" "$EXP_STATS" "$PINNED"
}

check() {
  [ -f "$TABLE" ] || { echo "FAIL missing $TABLE" >&2; exit 1; }
  check_floor || { echo "bench-plan --check: FAIL (transition counts differ from the pinned set)" >&2; exit 1; }
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  rebuild "$tmp/snap" || { echo "bench-plan --check: FAIL (fixtures do not rebuild)" >&2; exit 1; }
  compute "$tmp/snap" > "$tmp/computed" || { echo "bench-plan --check: FAIL" >&2; exit 1; }
  grep -v '^#' "$TABLE" | awk -F'\t' '$1 != "plan"' > "$tmp/table" || true
  check_stats "$tmp/snap" || { echo "bench-plan --check: FAIL (stats.tsv)" >&2; exit 1; }
  perl -e '
    use strict; use warnings;
    my ($cf, $tf) = @ARGV; my (%c, %t, @order); my $fail = 0;
    open(my $c, "<", $cf) or die; while (<$c>) { chomp; my @f = split /\t/; my $k = "$f[0]\t$f[1]"; push @order, $k; $c{$k} = \@f; } close $c;
    open(my $t, "<", $tf) or die;
    while (<$t>) { chomp; next if $_ eq ""; my @f = split /\t/, $_, -1; my $k = "$f[0]\t" . ($f[1] // "");
      if (@f != 7) { print STDERR "FAIL $k: expected 7 columns, got " . scalar(@f) . "\n"; $fail = 1; next; }
      if (exists $t{$k}) { print STDERR "FAIL $f[0] index $f[1]: duplicate row in before.tsv\n"; $fail = 1; next; }
      $t{$k} = \@f; } close $t;
    my @n = ("sha7", "diff_bytes", "physical_bytes", "tokens_read");
    for my $k (@order) {
      my ($plan, $idx) = split /\t/, $k; my $cv = $c{$k};
      my $tv = $t{$k} or do { print STDERR "FAIL $plan index $idx: no row in before.tsv\n"; $fail = 1; next; };
      for my $i (2..5) { if ($cv->[$i] ne $tv->[$i]) { print STDERR "FAIL $plan index $idx: $n[$i-2] before.tsv=$tv->[$i] fixtures=$cv->[$i]\n"; $fail = 1; } }
      unless ($tv->[5] =~ /^[1-9][0-9]*$/) { print STDERR "FAIL $plan index $idx: tokens_read not a positive integer ($tv->[5])\n"; $fail = 1; }
      unless ($tv->[6] eq "NA" || $tv->[6] =~ /^[0-9]+(\.[0-9]+)?$/) { print STDERR "FAIL $plan index $idx: wall_ms is neither a number nor NA ($tv->[6])\n"; $fail = 1; }
    }
    for my $k (sort keys %t) { next if exists $c{$k}; my ($plan, $idx) = split /\t/, $k; print STDERR "FAIL $plan index $idx: row in before.tsv has no fixture transition\n"; $fail = 1; }
    printf "bench-plan --check: %d transitions, %s\n", scalar(@order), $fail ? "FAIL" : "before.tsv matches the fixtures, counts pinned, stats.tsv totals ok (wall_ms indicative, not checked)";
    exit $fail;
  ' "$tmp/computed" "$tmp/table"
}

case "${1:-}" in
  "") print_table ;;
  --check)
    case "${2:-}" in
      "") check ;;
      effort|tokens) after_check "$2" ;;
      *) die_usage "unknown check: $2 (expected effort or tokens)" ;;
    esac ;;
  --report) print_table; report_after ;;
  --recompute)
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
    rebuild "$tmp/snap" || exit 1
    printf 'plan\tindex\tsha7\tdiff_bytes\tphysical_bytes\ttokens_read\n'
    compute "$tmp/snap" ;;
  --rules) rules ;;
  -h|--help) usage ;;
  *) die_usage "unknown argument: $1" ;;
esac
