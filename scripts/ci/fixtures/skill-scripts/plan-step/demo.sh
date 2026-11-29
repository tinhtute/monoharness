#!/usr/bin/env bash
# demo.sh — run plan-step.sh start, done, gate and close on a temp copy of the
# fixture plan and print each resulting state. Leaves the checkout untouched.
# Run from anywhere: bash scripts/ci/fixtures/skill-scripts/plan-step/demo.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
step="$root/skills/stages/work/scripts/plan-step.sh"
d=$(mktemp -d)
cleanup() { if command -v trash >/dev/null 2>&1; then trash "$d" 2>/dev/null || true; else rm -rf "${d:?}"; fi; }
trap cleanup EXIT
p="$d/plan.md"
cp "$here/plan.md" "$p"
chmod u+w "$p" # a read-only checkout carries 0444 into the copy

echo "== start beta"
bash "$step" start beta --next "write b.txt, then log task T1" "$p"
echo
echo "== done beta/T1"
# shellcheck disable=SC2016 # literal backticks in the entry text
printf '%s\n' 'check `test -d .` rc=0 (demo)' | bash "$step" "done" beta --task T1 --entry - --next "gate phase beta" "$p"
echo
echo "== gate beta (APPROVED)"
bash "$step" gate beta --entry "$here/gate-approved.md" --next "close phase beta" "$p"
echo
echo "== close beta"
bash "$step" close beta --next "start phase gamma" "$p"
