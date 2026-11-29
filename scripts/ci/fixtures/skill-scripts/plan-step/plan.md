---
status: active
lane: normal
---
# Fixture plan for plan-step.sh

## Goal
- outcome: a hand-made plan that plan-step.sh moves through start, done, gate and close; this line quotes the headings `## Log` and ## Validation inline, and neither may be taken for its section
- success_signal: every fixture case in `scripts/ci/test-skill-scripts.sh` passes
- authority: scripts/ci/test-skill-scripts.sh
- requirements:
  - R1: the fixture phases move one transition per call | acceptance: `test -d .` | source: fixture
- non-goals:
  - NG1: a real plan's text

## Phases and Verification
- approach: three small phases in a chain
- phase_slug: `alpha`
  status: done
  - goal: R1 | depends_on: none
  - surfaces: `a.txt`
  - proof: unit `test -d .`
- phase_slug: `beta`
  status: planned
  - goal: R1 | depends_on: `alpha`
  - surfaces: `b.txt`
  - proof: unit `test -d .`
  - wave 1:
    - T1 write b.txt (owner: fixture) — check: `test -d .` — stop_if: never; status: not a phase status
- phase_slug: `gamma`
  status: planned
  - goal: R1 | depends_on: beta
  - surfaces: `c.txt`
  - proof: unit `test -d .`

## Log
- 2026-01-01T00:00:00Z — alpha — start — phase alpha started
- 2026-01-01T00:01:00Z — alpha — decision — baseline: 0123abcd test -d . rc=0
- 2026-01-01T00:02:00Z — alpha/T1 — done — check `test -d .` rc=0

## Validation

- 2026-01-01T00:03:00Z — phase `alpha` — verdict: APPROVED — mode: gate
  - `test -d .` — rc=0
  - scope: on target — fixture
  - proof_classes: output, unit
  - requirements: R1 partial (→ beta)
  - rollback_point: 0123abcd
  - requests: none
  - judge: same-session
  - judge_model: fixture
  - judged_sha: 0123abcd

## Current State and Next Action
- active_phase: alpha
- lifecycle_status: done
- blockers: none
- open_items: none
- exact_next_action: start phase beta
