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
- Q1: Which tracked paths does a consumer receive or execute (the release build of `cli/`, `scripts/install-zhrn.sh`, `scripts/reinstall-all.sh`, `scripts/install-agents.sh`, `scripts/install-git-hooks.sh`, a `skills.sh` install, `.claude-plugin/`), listed as paths with their line counts? | type: research | by: AFK | blocked_by: none | status: decided → 11,557 consumer-facing lines: `cli/src` 2,386, `cli/docs/embedded` 64, CLI build inputs 246 (not shipped), `skills/` 6,796 (the plugin loads stages, reason and tools, not poteto), `agents/` 100, `.claude-plugin/` 12, `install-zhrn.sh` 187, `reinstall-all.sh` 241, `install-agents.sh` 60, `install-git-hooks.sh` 1,465; the other 30,534 lines are internal. Hidden coupling: `install-git-hooks.sh` calls `scripts/workflow/bun-hollow-tests.ts` and `scripts/ci/validate-skill.sh` and points at `scripts/workflow/baseline.sh` | evidence: measured at c341668 with `git ls-files -z <paths> | xargs -0 cat | wc -l` (repo 42091)
- Q2: For each Gate Command in AGENTS.md and each job under `.github/workflows/`, does it protect consumer behavior or only internal process (plans, risk verdict, mutation, evals, doc links), and which fixtures and scripts does each one own, with line counts? | type: research | by: AFK | blocked_by: none | status: decided → ruleset 28667805 requires 18 checks: 4 protect consumers (build-test, typescript-bun-release, rust-migration, install-script), 3 test shipped skill content (validate-skills, panel-merge, skill-scripts), 2 are mixed (agent-models, risk-facts), and 9 guard only internal process (action-pins, release-guard, hook-guard, mutation-gate, doc-links, pr-guards, risk-verdict, test-weakening, plan-turns), owning 5,143 gate-only lines plus 145 workflow lines. Shared, not cuttable per gate: `risk-facts.sh`, `install-git-hooks.sh`, `validate-skill.sh`, `verify-doc-links.sh`, `models.json`, `scripts/workflow/`. Consumer touch points of internal gates: `reinstall-all.sh` installs the pre-commit hook, `docs/guides/consumer-ci-guards.md` tells consumers to fetch `pr-guards.sh` and `install-git-hooks.sh`, and `parity.test.ts` ties `.monows/WORKFLOW.md` to build-test | evidence: measured at c341668 with `git ls-files -z <paths> | xargs -0 cat | wc -l` (repo 42091); `gh api repos/tinhtute/monoharness/rulesets/28667805`
- Q3: Which files under `docs/`, `site/`, `evals/` and `.monows/plans/` are read by a gate, a workflow, a skill or the CLI, and which are cited by nothing outside their own directory, and does the APPEND-ONLY guard accept deleting a file under `.monows/plans/completed/`? | type: research | by: AFK | blocked_by: none | status: decided → the four directories hold 16,570 lines (docs 2,877, site 6,761, evals 3,592, plans 3,340), less than the 21,581 needed. Read by something: `evals/risk-judge` (skills-ci), `evals/plugin` (plugin.json), `site/**` (pages.yml), `docs/guides/consumer-ci-guards.md` and `prompt-engineering-principles.md`, and plan paths as CI triggers and hook inputs; the CLI reads none of them. About 8.7k of the 16.6k lines are cited by nothing outside their own directory; deleting a cited ADR means editing `.claimignore`. Deleting a completed plan passes the pre-commit hook and `hook-guard.sh` (rc 0, tested in a throwaway clone) | evidence: measured at c341668; guard run in a throwaway clone
- Q4: Which lines in `cli/src`, `cli/tests`, `skills/` and `scripts/` are unreached or duplicated (dead exports, legacy-layout branches such as `.harness/` and `docs/plans/`, repeated fixture setup)? | type: research | by: AFK | blocked_by: none | status: decided → 217 dead lines are safe to cut (test-only exports in `merge-policies.ts`, `routes.ts`, `documents.ts` with their tests, and unused imports; tsc rc 0 and `bun test` 114 pass after the cut in a scratch copy; deleting the tests likely trips test-weakening), about 125 more go by de-duplicating `--root` parsing and test setup, and about 2.1k–2.8k lines need an owner call (Q14). Q4 cannot carry the halving | evidence: measured at c341668; `tsc --noEmit --noUnusedLocals` flags `manifest.ts:2` and `uninstall.ts:4`
- Q5: Does moving content to another repository (monoclaudian or an archive) count as deleting it, or must it be removed outright? | type: grill | by: HITL | blocked_by: none | status: decided → it does not count; the cut removes content outright | evidence: user 2026-12-04 ("Không tính, xoá hẳn")
- Q6: Do `.monows/plans/completed/` and `.monows/plans/parked/` (2,770 and 209 lines at e443f51) stay as tracked history, or is git history enough? | type: grill | by: HITL | blocked_by: Q3 | status: open
- Q7: Which areas are off-limits to any cut, whatever their size? | type: grill | by: HITL | blocked_by: Q1 | status: open
- Q8: Which commands form the consumer-behavior proof set that must pass before and after every cut? | type: grill | by: HITL | blocked_by: Q1, Q2 | status: open
- Q9: May a gate that protects only internal process be deleted with its fixtures, including a required status check in the master ruleset? | type: grill | by: HITL | blocked_by: Q2 | status: open
- Q10: Does `site/` (6,761 lines, 2,247 of them newline bytes in 2 PNG files) stay, shrink or go? | type: grill | by: HITL | blocked_by: Q3 | status: open
- Q11: Do the eval suites (`evals/risk-judge` 3,096 lines, `evals/plugin` 496 lines) stay, shrink or go? | type: grill | by: HITL | blocked_by: Q2, Q3 | status: open
- Q12: Which ADRs, research notes, audits and guides under `docs/` (2,828 lines at e443f51) stay? | type: grill | by: HITL | blocked_by: Q3 | status: open
- Q13: Does shortening the text of an installed skill or agent (`skills/` 6,796 lines, `agents/` 100 lines) count as a change in consumer behavior? | type: grill | by: HITL | blocked_by: Q1 | status: open
- Q14: Which of these go: the old `docs/` and `.harness/` layout migration in `cli/src/installer/layout.ts` (100 lines, 74 test lines) and the `conflicts.json` refusal, the shipped `plan-step.sh` (395) and `plan-step.ts` (881) pair, `scripts/plan-turns.py` with its gate (772), `tools/skill-mirror` with its test (444), and the two `docs/guides` files that duplicate skill files byte for byte (112)? | type: grill | by: HITL | blocked_by: Q9, Q13 | status: open
- fog: whether the decided cuts add up to 21,581 lines: internal paths hold 30,534 (Q1), so the cut must take about 71% of them unless Q13 opens skill text; dead code gives only about 342 (Q4), and what gives if the cuts fall short
- fog: the order and size of the cut changes, and how the ruleset, always-review paths and AGENTS.md follow each deleted gate, and how many cuts need the owner-only `allow-test-weakening` or `owner-reviewed` label
- fog: what a cut does to the CHANGELOG, the version and the next release

## Phases and Verification
- approach: not-planned

## Log
- 2026-12-04T05:51:17Z — map — decision — resumed by the owner 2026-12-04 after issue-360-followups closed (#375); merged master 8a3564d into this branch, so the map no longer parks issue-360. The spec above ## Map is refreshed for the zharness → zhrn rename (ADR 0025): consumer behavior is compared with e443f51 under the new names. The target stays 20,461 lines (half of e443f51). Master 8a3564d tracks 42090 lines in 499 files, so the cut needs at least 21629 lines.

- 2026-12-04T06:01:15Z — map — decision — wayfinder wave 1: research Q1–Q4 decided by four sub-agents and spot-checked (repo 42091 at c341668; ruleset 28667805 lists 18 checks; plan-turns 772; the tsc unused-import findings reproduce); the owner decided Q5; Q4's owner-call items became Q14. The Q3 agent ran part of its clone test in this repository (branch `t`, commit f6d1d54, hooks force-reinstalled, local git identity unset); the agent removed the branch, the hooks match `install-git-hooks.sh` output, and the identity was restored.

- 2026-12-04T06:04:32Z — map — decision — correction to the 05:51:17Z entry, found by the #376 risk judge and re-measured: master 8a3564d tracks 42,042 lines in 498 files (42,090 and 499 were branch counts), so the cut needs at least 21,581 lines, not 21,629; and this branch was rebuilt on 8a3564d as two plain commits, not merged with it. The 20,461 target is unchanged.

## Validation

## Current State and Next Action
- active_phase: none
- lifecycle_status: planned
- blockers: none
- open_items: 9 open Q lines (Q6–Q14), 3 fog lines
- exact_next_action: wayfinder
