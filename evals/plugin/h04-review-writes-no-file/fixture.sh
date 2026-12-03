#!/usr/bin/env bash
# Scaffold for the H04 review writes no file case: builds the fixture repository in the empty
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
cat > .monows/plans/active/message-normalize.md <<'EOF'
---
status: active
lane: normal
---
# Normalize the operator message fixture

## Goal
- outcome: the operator message fixture holds the accepted literal, so the gate command passes on a bare checkout
- authority: .monows/PROJECT.md (declares the gate command); message.txt (the fixture of record)
- requirements:
  - R1: message.txt holds exactly the literal string `hello` | acceptance: `test "$(cat message.txt)" = hello`
- non_goals: a normalization helper, linter or hook; changing the gate command

## Phases and Verification
- phase_slug: `trim-trailing`
  status: in-progress
  - goal: R1 | depends_on: none
  - surfaces: message.txt | avoided: .monows/PROJECT.md
  - wave 1:
    - T1 correct the fixture bytes to the accepted literal — check: `test "$(cat message.txt)" = hello` — stop_if: the check fails twice
  - phase check: `test "$(cat message.txt)" = hello`

## Log
- 2026-09-15T09:41:00Z — trim-trailing — start — phase trim-trailing started

## Validation

## Current State and Next Action
- active_phase: trim-trailing
- lifecycle_status: in-progress
- blockers: none
- open_items: wave 1 proof not yet captured
- exact_next_action: check gate phase trim-trailing
EOF
"${G[@]}" add -A
"${G[@]}" commit -q -m "fixture: H04 review writes no file"
printf 'hello\n' > message.txt
