#!/usr/bin/env bash
# Regenerates the plan-corpus fixture tree from commit 811a0f0.
# Usage (from the repository root): bash cli/tests/fixtures/plan-corpus/capture.sh [OUT_DIR]
# OUT_DIR defaults to cli/tests/fixtures/plan-corpus. Needs full git history.
set -euo pipefail
export LC_ALL=C

SRC=811a0f0
ARCHIVE=.monows/plans/completed
REPLAY="skills-to-monoclaudian:4 split-monoclaudian:5 post-cutover-hardening:61"
OUT=${1:-cli/tests/fixtures/plan-corpus}
SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")

git cat-file -e "$SRC^{commit}" 2>/dev/null || { echo "capture: $SRC not reachable" >&2; exit 1; }
SRC_FULL=$(git rev-parse "$SRC^{commit}")
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Pinned diff: no user or system config, fixed algorithm, prefix and context.
pdiff() {
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null HOME="$WORK" \
    git diff --no-index --no-color --no-ext-diff --full-index --no-prefix \
      --diff-algorithm=myers --indent-heuristic -U3 "$@"
}

reverse() { awk '{l[NR]=$0} END{for(i=NR;i>0;i--)print l[i]}'; }

# Prints "<sha> <path>" for every commit touching the plan, oldest first.
history() {
  git log --follow --format='C %H' --name-only "$SRC_FULL" -- "$ARCHIVE/$1.md" |
    awk '/^C /{c=$2; next} NF && c {print c, $0; c=""}' | reverse
}

for entry in $REPLAY; do
  slug=${entry%%:*}; want=${entry##*:}
  dir="$WORK/tree/$slug"
  mkdir -p "$dir"
  history "$slug" > "$WORK/hist"
  got=$(grep -c . "$WORK/hist" || true)
  [ "$got" = "$want" ] || { echo "capture: $slug has $got commits, expected $want" >&2; exit 1; }
  printf 'index\tcommit\tpath\tbytes\tblob\tfile\n' > "$dir/manifest.tsv"
  mkdir -p "$WORK/a" "$WORK/b"
  i=0
  while read -r sha path; do
    idx=$(printf '%03d' "$i")
    short=$(printf '%s' "$sha" | cut -c1-7)
    git show "$sha:$path" > "$WORK/b/plan.md"
    bytes=$(wc -c < "$WORK/b/plan.md" | tr -d ' ')
    blob=$(git rev-parse "$sha:$path")
    if [ "$i" -eq 0 ]; then
      file="$idx-$short.snapshot"
      cp "$WORK/b/plan.md" "$dir/$file"
    else
      file="$idx-$short.patch"
      rc=0
      (cd "$WORK" && pdiff a/plan.md b/plan.md) > "$dir/$file" || rc=$?
      [ "$rc" -le 1 ] || { echo "capture: diff failed for $slug $sha" >&2; exit 1; }
    fi
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$idx" "$sha" "$path" "$bytes" "$blob" "$file" >> "$dir/manifest.tsv"
    mv "$WORK/b/plan.md" "$WORK/a/plan.md"
    i=$((i + 1))
  done < "$WORK/hist"
done
perl "$(git rev-parse --show-toplevel)/scripts/ci/bundle.pl" pack "$WORK/tree" > "$OUT/corpus.bundle"

# Corpus statistics: one row per archived plan at the source commit.
: > "$WORK/all-commits"
{
  printf 'plan\tbytes\tlog\tvalidation\tphases\tcommits\n'
  git ls-tree --name-only "$SRC_FULL" "$ARCHIVE/" | grep '\.md$' | grep -v '/README\.md$' | sort |
  while read -r path; do
    git show "$SRC_FULL:$path" > "$WORK/plan.md"
    bytes=$(wc -c < "$WORK/plan.md" | tr -d ' ')
    counts=$(awk '
      /^## /{sec=$0}
      sec=="## Log" && /^- /{lg++}
      sec=="## Validation" && /^- /{val++}
      /^- phase_slug:/{ph++}
      END{printf "%d\t%d\t%d", lg, val, (ph ? ph : 1)}' "$WORK/plan.md")
    git log --follow --format=%H "$SRC_FULL" -- "$path" > "$WORK/commits"
    commits=$(grep -c . "$WORK/commits" || true)
    cat "$WORK/commits" >> "$WORK/all-commits"
    printf '%s\t%s\t%s\t%s\n' "$(basename "$path" .md)" "$bytes" "$counts" "$commits"
  done
} > "$OUT/stats.tsv"
distinct=$(sort -u "$WORK/all-commits" | grep -c .)
totals=$(awk -F'\t' 'NR>1{n++; b+=$2; l+=$3; v+=$4; p+=$5; c+=$6} END{printf "%d plans, %d bytes, %d Log, %d Validation, %d phases, %d commits (sum of per-plan counts)", n, b, l, v, p, c}' "$OUT/stats.tsv")

cat > "$OUT/reconstruct.sh" <<'RECON'
#!/usr/bin/env bash
# Rebuilds every per-commit snapshot of each replay plan from corpus.bundle alone
# (no git history needed) and checks each against its manifest blob id.
# Usage: bash reconstruct.sh [DEST_DIR]   DEST_DIR receives <slug>/<index>-<sha7>.md
#        bash reconstruct.sh --unpack DIR  writes the raw fixture tree (<slug>/manifest.tsv,
#                                          snapshots, patches) to DIR and checks nothing
set -euo pipefail
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
BUNDLE="$HERE/../../../../scripts/ci/bundle.pl"
if [ "${1:-}" = --unpack ]; then
  perl "$BUNDLE" unpack "$HERE/corpus.bundle" "${2:?reconstruct.sh --unpack DIR}"
  exit 0
fi
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
perl "$BUNDLE" unpack "$HERE/corpus.bundle" "$WORK/tree"
TREE="$WORK/tree"
DEST=${1:-}
fail=0
for manifest in "$TREE"/*/manifest.tsv; do
  slug=$(basename "$(dirname "$manifest")")
  rm -f "$WORK/plan.md"
  ok=0; total=0
  while IFS="$(printf '\t')" read -r idx sha _ _ blob file; do
    [ "$idx" = index ] && continue
    total=$((total + 1))
    case "$file" in
      *.snapshot) cp "$TREE/$slug/$file" "$WORK/plan.md" ;;
      *.patch) if [ -s "$TREE/$slug/$file" ]; then
                 (cd "$WORK" && git apply -p1 "$TREE/$slug/$file")
               fi ;;
    esac
    got=$(git hash-object "$WORK/plan.md")
    if [ "$got" = "$blob" ]; then ok=$((ok + 1)); else
      echo "MISMATCH $slug $idx $sha" >&2; fail=1; fi
    if [ -n "$DEST" ]; then
      mkdir -p "$DEST/$slug"
      cp "$WORK/plan.md" "$DEST/$slug/$idx-$(printf '%s' "$sha" | cut -c1-7).md"
    fi
  done < "$manifest"
  echo "$slug: $ok/$total snapshots match"
done
exit "$fail"
RECON

cat > "$OUT/README.md" <<README
# plan-corpus fixtures

Captured from commit \`$SRC_FULL\` (\`$SRC\`) by \`capture.sh\`, so a checkout without git history can replay the archived plans byte-exactly. Do not edit the captured tree by hand: rerun \`bash cli/tests/fixtures/plan-corpus/capture.sh\` from the repository root. That regenerates \`corpus.bundle\`, \`stats.tsv\`, \`reconstruct.sh\` and this README, but not \`before.tsv\` or \`latency-before.tsv\`, which are measurements.

## Layout

- \`corpus.bundle\`: the per-plan fixture trees in one text file (\`scripts/ci/bundle.pl\` format; \`bash reconstruct.sh --unpack DIR\` writes them out). Inside it, \`<slug>/\` for each replay plan: skills-to-monoclaudian (4 commits), split-monoclaudian (5), post-cutover-hardening (61). Each commit that touched the plan, followed across the \`.harness/plans/\` and \`.monows/plans/\` renames with \`git log --follow\`, is one transition.
  - \`000-<sha7>.snapshot\`: the plan as of its first commit.
  - \`NNN-<sha7>.patch\`: the change from snapshot NNN-1 to snapshot NNN, applied with \`git apply -p1\` to a file named \`plan.md\`. A zero-byte patch is a commit that only renamed the plan.
  - \`manifest.tsv\`: index, full commit SHA, path at that commit, bytes, blob id, fixture file.
- \`reconstruct.sh [DEST]\`: rebuilds every snapshot from \`corpus.bundle\` alone, checks each against its manifest blob id with \`git hash-object\`, and optionally writes them to DEST.
- \`stats.tsv\`: one row per archived plan in \`.monows/plans/completed/\` at the source commit (README.md excluded): plan, bytes, log, validation, phases, commits. \`bench-plan.sh\` prints its totals and \`--check\` verifies them (and the three replayed plans' rows against their last snapshot). The other 20 rows are checked by totals only: a compensating edit between two of them passes, and only a \`capture.sh\` rerun with history (\`diff -r\`) catches it.
- \`capture.sh [OUT]\`: regenerates the captured tree above (README.md, reconstruct.sh and a copy of itself included); it does not write \`before.tsv\` or \`latency-before.tsv\`.
- \`before.tsv\`: per-transition numbers for today's plan writes (diff_bytes, physical_bytes, tokens_read, wall_ms). Produced by \`bash scripts/ci/bench-plan.sh --recompute\` for the computed columns, with wall_ms measured once by hand. \`bash scripts/ci/bench-plan.sh --check\` asserts the computed columns and the per-plan counts 4/5/61 against the fixtures. wall_ms is indicative only: host-noisy, 8 NA rows, and two plans' medians rest on one sample.
- \`latency-before.tsv\`: the work stage's write-script latency baseline. Produced by \`scripts/ci/bench-plan-latency.sh\`, not by \`capture.sh\` or \`bench-plan.sh\`. Also indicative.

Snapshots use the \`.snapshot\` extension so documentation and link checks do not scan them as Markdown.

## Counting rule

- log: lines starting \`- \` inside the \`## Log\` section (the section runs to the next \`## \` heading).
- validation: lines starting \`- \` inside the \`## Validation\` section.
- phases: lines starting \`- phase_slug:\`, or 1 when there are none.
- commits: commits listed by \`git log --follow\` from the source commit for that plan's path.

Totals: $totals; $distinct distinct commits.
README

if [ "$SELF" != "$OUT/capture.sh" ]; then cp "$SELF" "$OUT/capture.sh"; fi
echo "capture: wrote $OUT"
