#!/bin/bash
# validate-skills.sh - run validate-skill.sh over every tracked SKILL.md.
#
# CI entrypoint for .github/workflows/skills-ci.yml. With no arguments it checks
# every `git ls-files '*SKILL.md'` except the committed bad fixture under
# scripts/ci/fixtures/, after the metadata fixtures in scripts/ci/fixtures/skills.bundle; with arguments it checks exactly those files (the
# workflow uses that to prove a bad fixture fails). Exit 1 if any skill has an
# error; warnings print but never fail.

set -euo pipefail
cd "$(dirname "$0")/../.."

fixture_failed=()
if [ "$#" -gt 0 ]; then
  files=("$@")
else
  # Pin the metadata policy: every committed bad fixture must fail, every good one pass.
  fx_tmp=$(mktemp -d)
  trap 'rm -rf "$fx_tmp"' EXIT
  perl scripts/ci/bundle.pl unpack scripts/ci/fixtures/skills.bundle "$fx_tmp/src"
  for d in "$fx_tmp"/src/bad-skill-metadata-* "$fx_tmp"/src/bad-skill-toplevel-* "$fx_tmp"/src/bad-skill-link-*; do
    mkdir -p "$fx_tmp/$(basename "$d")"
    cp "$d/SKILL.bad.md" "$fx_tmp/$(basename "$d")/SKILL.md"
    if bash scripts/ci/validate-skill.sh "$fx_tmp/$(basename "$d")/SKILL.md" >/dev/null 2>&1; then
      echo "❌ fixture accepted but must fail: $(basename "$d")"; fixture_failed+=("$d")
    fi
  done
  for d in "$fx_tmp"/src/good-skill-metadata-*; do
    if ! bash scripts/ci/validate-skill.sh "$d/SKILL.md" >/dev/null 2>&1; then
      echo "❌ fixture rejected but must pass: $(basename "$d")"; fixture_failed+=("$d")
    fi
  done
  files=()
  while IFS= read -r f; do files+=("$f"); done < <(git ls-files '*SKILL.md' | grep -v '^scripts/ci/fixtures/')
fi

if [ "${#files[@]}" -eq 0 ]; then
  echo "❌ no SKILL.md files to validate"
  exit 1
fi

failed=()
for f in "${files[@]}"; do
  bash scripts/ci/validate-skill.sh "$f" || failed+=("$f")
done

echo ""
if [ "${#fixture_failed[@]}" -gt 0 ]; then
  echo "❌ ${#fixture_failed[@]} metadata fixture(s) gave the wrong result"
  exit 1
fi
if [ "${#failed[@]}" -gt 0 ]; then
  echo "❌ ${#failed[@]} of ${#files[@]} skill(s) failed:"
  printf '  %s\n' "${failed[@]}"
  exit 1
fi
echo "✅ ${#files[@]} skill(s) valid"
