# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, etc.) working in this repository.

## Repository Overview

This is the personal zhrn repository (formerly mono-harness) for `therealtinhtute`: a `skills.sh`-compatible agent skill set for the SDLC, plus `zhrn`, the TypeScript/Bun CLI/protocol that keeps that lifecycle legible and portable across coding agents. See `.monows/PROJECT.md` for scope and non-goals.

## Layout and Pipeline

Skills live in `skills/poteto/` and `skills/{stages,reason,tools}/<name>/`; the TypeScript/Bun `zhrn` CLI in `cli/`; the harness agents (`scout`, `worker`, `engineer`, `verifier`, `architect`) in `agents/`, their model policy in `models.json`, installed by `bash scripts/install-agents.sh`; pull and reinstall everything on this machine (skills, agents, hooks, `zhrn`) with `bash scripts/reinstall-all.sh`, which ends in a ✓/✗ table (`--verify` prints only the table); machine setup (global CLAUDE.md, rules, settings, mods, installer, statusline) lives in the separate repo https://github.com/tinhtute/monoclaudian; plans in `.monows/plans/`; workflow procedures in each owning skill's `references/`. The workflow chain and its stage contracts: `skills/stages/README.md`.

Plans are committed markdown (`.monows/plans/active/{slug}.md`); pre-commit guards (`scripts/install-git-hooks.sh`) enforce proof re-execution and an independent judge on high-risk and `full` checks; several plans may be active, and `zhrn plan` needs `--plan <slug>` only when more than one is. A stage reads its reference once per session and calls `zhrn plan next` before each plan transition. Edit procedures in `skills/stages/<stage>/references/`. For the managed router, change `cli/docs/embedded/WORKFLOW.md` and copy the same bytes to `.monows/WORKFLOW.md`; `cd cli && bun test` checks this mirror. Editing a file under `skills/stages/*/references/` → run `cd cli && bun test`: the TypeScript test suite covers embedded document projection and companion files, which `validate-skill.sh` does not check. Repo-wide find/replace or rename sweeps exclude `.monows/plans/completed/`: the APPEND-ONLY guard keeps their Validation entries and Log blocked/decision entries immutable, so they stay as history.

## Gate Commands

`check` runs these at a phase gate or before a PR; a plain commit needs only the
pre-commit hook. They sit at two different levels of the
ladder in `skills/stages/retro/references/encoding-invariants.md` — declare the level, do not
assert enforcement the repository does not have.

```bash
# [CI] TypeScript/Bun CLI: typecheck, tests, deterministic packaging — .github/workflows/cli-ci.yml, job `build-test`
bash scripts/ci/test-zhrn-ts.sh

# [CI] TypeScript/Bun release dry-run — .github/workflows/cli-ci.yml, job `typescript-bun-release`
bash scripts/ci/test-zhrn-ts.sh --release

# [CI] Agent model policy (agents/*.md vs models.json) — .github/workflows/cli-ci.yml, job `agent-models`
bash scripts/ci/test-agent-models.sh

# [CI] zhrn installer and reinstall-all script fixtures — .github/workflows/cli-ci.yml, job `install-script`
bash scripts/ci/test-install-zhrn.sh && bash scripts/ci/test-reinstall-all.sh

# [CI] Guard fixture tests for the pre-commit hook's ZGUARD-CORE block — .github/workflows/cli-ci.yml, job `hook-guard`
bash scripts/ci/test-guards.sh

# [CI] Skill frontmatter (every tracked SKILL.md; warnings never fail) — .github/workflows/skills-ci.yml, job `validate-skills`, on any SKILL.md change.
bash scripts/ci/validate-skills.sh

# [CI] Skill script and check-panel tests — .github/workflows/skills-ci.yml, jobs `skill-scripts`, `risk-facts`, `panel-merge`
bash scripts/ci/test-skill-scripts.sh && bash scripts/ci/test-risk-facts.sh && python3 -I scripts/ci/test-panel-merge.py

# zhrn plan state machine: the unit tests run in [CI] through `build-test` (test-zhrn-ts.sh runs `bun test`); the scripts below are [local] (no workflow runs them yet; promote to [CI] when cli-ci.yml invokes them)
(cd cli && bun test tests/unit/plan)
bash scripts/ci/test-plan-guard.sh && bash scripts/ci/test-plan-guard.sh --trailer && bash scripts/ci/test-plan-guard.sh --range
bash scripts/ci/test-plan-consumer.sh && bash scripts/ci/test-plan-merge.sh && bash scripts/ci/test-plan-invariants.sh

# [local] Before/after measurement: bench-plan.sh --check covers the replay fixtures, `--check effort` and `--check tokens` build zhrn from cli/
bash scripts/ci/bench-plan.sh --check && bash scripts/ci/bench-plan.sh --check effort && bash scripts/ci/bench-plan.sh --check tokens

# [CI] Runner-relative latency gate (R4) — .github/workflows/cli-ci.yml, job `plan-latency-gate` (report-only on ubuntu-latest: a miss does not fail the job; macOS is gated locally); the plan guard over the PR range (R13) — job `plan-guard-range`
bash scripts/ci/bench-plan-latency.sh --gate
```

The pre-commit hook also runs `scripts/ci/validate-skill.sh` on changed skills
once installed with `bash scripts/install-git-hooks.sh --force`.

Run one Bun test file: `cd cli && bun test tests/unit/installer/install.test.ts`.

## Exercise

The recipe `skills/stages/check/references/check-exercise.md` starts from. Run `zhrn` against a throwaway repository, never this one:

```bash
cd cli && bun build src/cli.ts --outfile dist/zhrn-dev --target bun >/dev/null && BIN=$PWD/dist/zhrn-dev
export XDG_CONFIG_HOME=$(mktemp -d)   # keep the real repo registry untouched
T=$(mktemp -d) && cd "$T" && git init -q
"$BIN" install     # expect rc=0; .monows/WORKFLOW.md, .monows/PROJECT.md, AGENTS.md, .gitignore created
"$BIN" uninstall   # expect rc=0; `git status --porcelain` is empty afterwards
```

## Architecture Notes

- **Skill format:** All skills follow the `skills.sh` standard — YAML frontmatter with `name` and `description`, imperative instructions, optional `references/` and `scripts/` directories.
- **Rules live in monoclaudian:** `~/.claude/rules/` is installed from the monoclaudian repo; edit rules there, not here.

<!-- ZHRN:BEGIN -->
## Harness

Start from the requested outcome; the repository is the system of record. Read `.monows/WORKFLOW.md` and only the material the task needs.

- Answers, reviews, diagnoses, plans, and status reports are read-only.
- A bounded change needs no plan: implement and validate.
- Use one `.monows/plans/active/` file when work spans sessions, has dependencies, or needs recovery; move it to `.monows/plans/completed/` only after validation.
- Before adding an externally observable policy, find its repository authority; IF materially different choices remain open → stop before edits (a configurable default is not authority).
- Claim completion only with executable or observable evidence.

`zhrn` installs, updates, and uninstalls the harness; `zhrn plan` moves a plan one appended block line per transition. There is no task database. There is no parallel control-plane state.
<!-- ZHRN:END -->

## Unattended Shipping

Read by the land step of `skills/poteto/playbooks/ship.md` and the rubric in `skills/stages/check/references/check-risk.md`.

- Auto-merge: low-risk
- Auto-merge is advisory: the landing session judges the risk in-session per `skills/stages/check/references/check-risk.md`; no CI check enforces the verdict
- Always-review paths: scripts/install-git-hooks.sh, scripts/ci/**, .github/**, cli/src/installer/**, cli/package.json, cli/bun.lock
- Review-exempt paths: cli/package.json, cli/bun.lock, .github/dependabot.yml
- Why exempt: the owner labelled version bumps and Dependabot config low in the #221 risk-judge eval; every other CI path still needs review
- Merge method: merge (the repo disables GitHub auto-merge, so wait for green with `gh pr checks --watch`, never `gh pr merge --auto`)
