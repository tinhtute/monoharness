---
status: active
lane: low-risk
---
# Fixture plan for plan-turns

Hand-made fixture for scripts/ci/test-plan-turns.sh. Nothing here comes from a real session.

## Goal
- outcome: give the measuring script four phases to window

## Phases and Verification
- phase_slug: `alpha`
  status: checked
- phase_slug: `beta`
  status: in-progress
- phase_slug: `gamma`
  status: in-progress
- phase_slug: `delta`
  status: planned

## Log
- 2026-01-10T09:50:00Z — alpha — decision — scope agreed before the phase started
- 2026-01-10T10:00:00Z — alpha — start — phase alpha started
- 2026-01-10T10:05:00Z — alpha/T1 — done — first task landed
- 2026-01-10T12:00:00Z — beta/T1 — decision — first entry that names beta
- 2026-01-10T12:30:00Z — beta — done — beta work landed
- 2026-01-10T12:45:00Z — main — decision — an entry for no phase, gained inside the beta window
- 2026-01-10T13:30:00Z — gamma — start — phase gamma started

## Validation
- 2026-01-10T11:00:00Z — phase `alpha` — verdict: APPROVE — mode: full
- 2026-01-10T13:00:00Z — phase `beta` — verdict: REQUEST_CHANGES — mode: gate

## Current State and Next Action
- active_phase: gamma
- lifecycle_status: in-progress
- blockers: none
- exact_next_action: finish gamma
