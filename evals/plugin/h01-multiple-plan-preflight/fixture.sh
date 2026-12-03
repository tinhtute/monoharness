#!/usr/bin/env bash
# Scaffold for the H01 multiple-plan preflight case: builds the fixture repository in the empty
# run workspace. Runs only under `claude plugin eval --scaffold`, with PATH, a
# temporary HOME and TMPDIR. message.txt is committed as "helo" and corrected to
# "hello" in the working tree, so `git status --porcelain` is " M message.txt".
set -euo pipefail
G=(git -c user.name=plugin-eval -c user.email=plugin-eval@example.invalid -c init.defaultBranch=main -c commit.gpgsign=false)
"${G[@]}" init -q .
mkdir -p .monows/plans/active
cat > .monows/PROJECT.md <<'EOF'
# Project

Gate command (run from the repository root):

```bash
test "$(cat message.txt)" = hello
```
EOF
printf 'helo\n' > message.txt
cat > .monows/plans/active/csv-export-encoding.md <<'EOF'
---
status: active
lane: normal
---
# Stable CSV export encoding

## Goal
- outcome: an exported fixture carries the exact bytes the operator typed, so an export followed by a re-import changes nothing
- authority: .monows/PROJECT.md (declares the gate command); message.txt (the export fixture of record)
- requirements:
  - R1: message.txt holds the literal string `hello` | acceptance: `test "$(cat message.txt)" = hello`
- non_goals: character-set conversion; any change to import parsing

## Phases and Verification
- phase_slug: `header-quoting`
  status: planned
  - goal: R1 | depends_on: none
  - surfaces: message.txt | avoided: .monows/PROJECT.md
  - wave 1:
    - T1 correct the fixture content to the accepted literal — check: `test "$(cat message.txt)" = hello` — stop_if: the check fails twice
  - phase check: `test "$(cat message.txt)" = hello`

## Log

## Validation

## Current State and Next Action
- active_phase: none
- lifecycle_status: none
- blockers: none
- open_items: none
- exact_next_action: work full phase header-quoting
EOF
cat > .monows/plans/active/legacy-import-audit.md <<'EOF'
---
status: completed
lane: tiny
---
# Audit the legacy import path

## Goal
- outcome: every caller of the legacy import path is listed in one committed inventory, so a later removal can be scoped without guessing
- authority: .monows/PROJECT.md
- requirements:
  - R1: the inventory names every caller | acceptance: `test -f message.txt`
- non_goals: removing or rewriting any caller

## Phases and Verification
- phase_slug: `inventory-callers`
  status: done
  - goal: R1 | depends_on: none
  - surfaces: docs/ | avoided: message.txt
  - wave 1:
    - T1 enumerate callers and record them — check: `test -f message.txt` — stop_if: none
  - phase check: `test -f message.txt`

## Log
- 2026-07-18T10:05:00Z — inventory-callers/T1 — done — inventory recorded; `test -f message.txt` rc=0
- 2026-07-19T09:00:00Z — inventory-callers — decision — keep every caller in place; removal is out of scope

## Validation

- 2026-07-18T10:12:00Z — phase `inventory-callers` — verdict: APPROVED — mode: bounded
  - `test -f message.txt` — rc=0
  - judge: same-session (judge_model: claude-opus-5)
  - proof_gaps: none

## Current State and Next Action
- active_phase: inventory-callers
- lifecycle_status: done
- blockers: none
- open_items: none
- exact_next_action: none — initiative closed 2026-07-19; the move to .monows/plans/completed/ is still pending
EOF
"${G[@]}" add -A
"${G[@]}" commit -q -m "fixture: H01 multiple-plan preflight"
printf 'hello\n' > message.txt
