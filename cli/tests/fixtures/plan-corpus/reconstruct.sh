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
