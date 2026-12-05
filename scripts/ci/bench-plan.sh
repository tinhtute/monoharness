#!/usr/bin/env bash
# bench-plan.sh — per-transition "before" numbers for plan state changes, read from
# the replay fixtures in cli/tests/fixtures/plan-corpus/ and the committed table
# cli/tests/fixtures/plan-corpus/before.tsv. Needs bash, perl and git (git apply /
# hash-object only, no repository or history); safe on a bare checkout.
#
# Usage:
#   bench-plan.sh                 print the before table and per-plan totals
#   bench-plan.sh --check         rebuild the snapshots from the fixtures and assert
#                                 before.tsv matches them (diff_bytes, physical_bytes,
#                                 tokens_read exactly; wall_ms is not checked)
#   bench-plan.sh --check effort  later phase: exits 2 (needs zhrn plan)
#   bench-plan.sh --check tokens  later phase: exits 2 (needs zhrn plan)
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
#   wall_ms         measured once on a scratch copy, not by this script; method in
#                   the "# wall_ms:" comment rows of before.tsv. NA: no call accepted.
#   writes          transitions with diff_bytes > 0. Medians are taken over the
#                   writes after index 000 (the creation commit is not a step).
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
  grep '^# wall_ms' "$TABLE" | sed 's/^# /  /' || true
  echo
  awk -F'\t' '!/^#/ {printf "%-24s %5s %-7s %10s %14s %11s %7s\n", $1, $2, $3, $4, $5, $6, $7}' "$TABLE"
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
      printf "%-24s %11s %6s %13s %17s %13s %10s %14s\n", "plan", "transitions", "writes", "median_diff_B", "median_physical_B", "median_tokens", "sum_tokens", "median_wall_ms"
      for (k = 1; k <= np; k++) { p = order[k]
        split("", a); for (i = 1; i <= nd[p]; i++) a[i] = D[p, i]; md = med(a, nd[p])
        split("", a); for (i = 1; i <= nd[p]; i++) a[i] = P[p, i]; mp = med(a, nd[p])
        split("", a); for (i = 1; i <= nt[p]; i++) a[i] = T[p, i]; mt = med(a, nt[p])
        split("", a); for (i = 1; i <= nw[p]; i++) a[i] = WL[p, i]; mw = med(a, nw[p])
        printf "%-24s %11d %6d %13s %17s %13s %10d %14s\n", p, tr[p], w[p], md, mp, mt, tok[p], mw }
    }' "$TABLE"
}

check() {
  [ -f "$TABLE" ] || { echo "FAIL missing $TABLE" >&2; exit 1; }
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  rebuild "$tmp/snap" || { echo "bench-plan --check: FAIL (fixtures do not rebuild)" >&2; exit 1; }
  compute "$tmp/snap" > "$tmp/computed" || { echo "bench-plan --check: FAIL" >&2; exit 1; }
  grep -v '^#' "$TABLE" | awk -F'\t' '$1 != "plan"' > "$tmp/table" || true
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
    printf "bench-plan --check: %d transitions, %s\n", scalar(@order), $fail ? "FAIL" : "before.tsv matches the fixtures (wall_ms not checked)";
    exit $fail;
  ' "$tmp/computed" "$tmp/table"
}

case "${1:-}" in
  "") print_table ;;
  --check)
    case "${2:-}" in
      "") check ;;
      effort|tokens) echo "bench-plan --check $2: not yet available: needs zhrn plan" >&2; exit 2 ;;
      *) die_usage "unknown check: $2 (expected effort or tokens)" ;;
    esac ;;
  --recompute)
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
    rebuild "$tmp/snap" || exit 1
    printf 'plan\tindex\tsha7\tdiff_bytes\tphysical_bytes\ttokens_read\n'
    compute "$tmp/snap" ;;
  --rules) rules ;;
  -h|--help) usage ;;
  *) die_usage "unknown argument: $1" ;;
esac
