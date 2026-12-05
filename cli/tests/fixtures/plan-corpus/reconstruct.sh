#!/usr/bin/env bash
# Rebuilds every per-commit snapshot of each replay plan from this directory alone
# (no git history needed) and checks each against its manifest blob id.
# Usage: bash reconstruct.sh [DEST_DIR]   DEST_DIR receives <slug>/<index>-<sha7>.md
set -euo pipefail
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
DEST=${1:-}
fail=0
for manifest in "$HERE"/*/manifest.tsv; do
  slug=$(basename "$(dirname "$manifest")")
  rm -f "$WORK/plan.md"
  ok=0; total=0
  while IFS="$(printf '\t')" read -r idx sha path bytes blob file; do
    [ "$idx" = index ] && continue
    total=$((total + 1))
    case "$file" in
      *.snapshot) cp "$HERE/$slug/$file" "$WORK/plan.md" ;;
      *.patch) if [ -s "$HERE/$slug/$file" ]; then
                 (cd "$WORK" && git apply -p1 "$HERE/$slug/$file")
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
