---
status: active
lane: high-risk
---
# Halve the codebase without breaking consumer behavior

## Goal
- outcome: master tracks at most half the lines it tracked at merge commit e443f51 (40,923 lines in 494 files, every tracked file counted), and a consumer sees no change: `zhrn` install/update/uninstall, `scripts/install-zhrn.sh`, `scripts/reinstall-all.sh`, and the installed skills and agents behave as they did at e443f51, under the names ADR 0025 gave them (`zharness` → `zhrn`, v0.41.0).
- success_signal: on master, `git ls-files -z | xargs -0 cat | wc -l` prints 20461 or less, and the consumer-behavior proof set the map fixes (at minimum the AGENTS.md Exercise recipe: `install` rc 0, `uninstall` rc 0, empty `git status --porcelain`) passes there as it passes at e443f51.
- actors: the owner (decides every cut, reviews always-review paths); consumers installing `zhrn`, the skills and the agents; contributor agents that read AGENTS.md, the gates and the plans.
- authority: owner decisions 2026-12-03 (unit is tracked lines over all tracked files; the bar is consumer behavior, so internal gates, fixtures, docs, site and plan history may be cut where the map decides); AGENTS.md (Gate Commands, Exercise, Unattended Shipping); README.md Goals and Non-goals.
- requirements: none until the map is decided
- non-goals:
  - NG1: adding features or changing consumer-visible behavior while cutting.

## Map
- Q1: Which tracked paths does a consumer receive or execute (the release build of `cli/`, `scripts/install-zhrn.sh`, `scripts/reinstall-all.sh`, `scripts/install-agents.sh`, `scripts/install-git-hooks.sh`, a `skills.sh` install, `.claude-plugin/`), listed as paths with their line counts? | type: research | by: AFK | blocked_by: none | status: open
- Q2: For each Gate Command in AGENTS.md and each job under `.github/workflows/`, does it protect consumer behavior or only internal process (plans, risk verdict, mutation, evals, doc links), and which fixtures and scripts does each one own, with line counts? | type: research | by: AFK | blocked_by: none | status: open
- Q3: Which files under `docs/`, `site/`, `evals/` and `.monows/plans/` are read by a gate, a workflow, a skill or the CLI, and which are cited by nothing outside their own directory, and does the APPEND-ONLY guard accept deleting a file under `.monows/plans/completed/`? | type: research | by: AFK | blocked_by: none | status: open
- Q4: Which lines in `cli/src`, `cli/tests`, `skills/` and `scripts/` are unreached or duplicated (dead exports, legacy-layout branches such as `.harness/` and `docs/plans/`, repeated fixture setup)? | type: research | by: AFK | blocked_by: none | status: open
- Q5: Does moving content to another repository (monoclaudian or an archive) count as deleting it, or must it be removed outright? | type: grill | by: HITL | blocked_by: none | status: open
- Q6: Do `.monows/plans/completed/` and `.monows/plans/parked/` (2,770 and 209 lines at e443f51) stay as tracked history, or is git history enough? | type: grill | by: HITL | blocked_by: Q3 | status: open
- Q7: Which areas are off-limits to any cut, whatever their size? | type: grill | by: HITL | blocked_by: Q1 | status: open
- Q8: Which commands form the consumer-behavior proof set that must pass before and after every cut? | type: grill | by: HITL | blocked_by: Q1, Q2 | status: open
- Q9: May a gate that protects only internal process be deleted with its fixtures, including a required status check in the master ruleset? | type: grill | by: HITL | blocked_by: Q2 | status: open
- Q10: Does `site/` (6,761 lines, 2,247 of them newline bytes in 2 PNG files) stay, shrink or go? | type: grill | by: HITL | blocked_by: Q3 | status: open
- Q11: Do the eval suites (`evals/risk-judge` 3,096 lines, `evals/plugin` 496 lines) stay, shrink or go? | type: grill | by: HITL | blocked_by: Q2, Q3 | status: open
- Q12: Which ADRs, research notes, audits and guides under `docs/` (2,828 lines) stay? | type: grill | by: HITL | blocked_by: Q3 | status: open
- Q13: Does shortening the text of an installed skill or agent (`skills/` 6,796 lines, `agents/` 100 lines) count as a change in consumer behavior? | type: grill | by: HITL | blocked_by: Q1 | status: open
- fog: whether the decided cuts add up to 20,462 lines, and what gives if they fall short
- fog: the order and size of the cut changes, and how the ruleset, always-review paths and AGENTS.md follow each deleted gate, and how many cuts need the owner-only `allow-test-weakening` or `owner-reviewed` label
- fog: what a cut does to the CHANGELOG, the version and the next release

## Phases and Verification
- approach: not-planned

## Log
- 2026-12-04T05:51:17Z — map — decision — resumed by the owner 2026-12-04 after issue-360-followups closed (#375); merged master 8a3564d into this branch, so the map no longer parks issue-360. The spec above ## Map is refreshed for the zharness → zhrn rename (ADR 0025): consumer behavior is compared with e443f51 under the new names. The target stays 20,461 lines (half of e443f51). Master 8a3564d tracks 42090 lines in 499 files, so the cut needs at least 21629 lines.

## Validation

## Current State and Next Action
- active_phase: none
- lifecycle_status: planned
- blockers: none
- open_items: 16 map lines
- exact_next_action: wayfinder
