# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, etc.) working in this repository.

## Repository Overview

This is the personal mono-harness repository for `therealtinhtute`: a `skills.sh`-compatible agent skill set for the SDLC, plus `zharness`, the TypeScript/Bun CLI/protocol that keeps that lifecycle legible and portable across coding agents. See README.md's Goals/Non-goals for the full scope.

## Layout and Pipeline

Skills live in `skills/poteto/` and `skills/{stages,reason,tools}/<name>/`; the TypeScript/Bun `zharness` CLI in `cli/`; the harness agents (`scout`, `worker`, `engineer`, `verifier`, `architect`) in `agents/`, their model policy in `models.json`, installed by `bash scripts/install-agents.sh`; the on-demand plugin eval suite (paid; owner approves each run) in `evals/plugin/`, checked without a model call by `bun evals/plugin/check-suite.ts`; pull and reinstall everything on this machine (skills, agents, hooks, `zharness`) with `bash scripts/reinstall-all.sh`, which ends in a ✓/✗ table (`--verify` prints only the table); machine setup (global CLAUDE.md, rules, settings, mods, installer, statusline) lives in the separate repo https://github.com/tinhtute/monoclaudian; protocol, ADRs, and plans in `docs/`; workflow procedures in each owning skill's `references/`. The workflow chain and its stage contracts: `skills/stages/README.md`.

Plans are committed markdown (`.monows/plans/active/{slug}.md`); pre-commit guards (`scripts/install-git-hooks.sh`) enforce proof re-execution, an independent judge on high-risk and `full` checks, and at most one active plan. Edit procedures in `skills/stages/<stage>/references/`. For the managed router, change `cli/docs/embedded/WORKFLOW.md` and copy the same bytes to `.monows/WORKFLOW.md`; `cd cli && bun test` checks this mirror. Editing a file under `skills/stages/*/references/` → run `cd cli && bun test`: the TypeScript test suite covers embedded document projection and companion files, which `validate-skill.sh` does not check. Repo-wide find/replace or rename sweeps exclude `.monows/plans/completed/`: the APPEND-ONLY guard keeps their Validation entries and Log blocked/decision entries immutable, so they stay as history.

## Gate Commands

`check` runs these at a phase gate or before a PR; a plain commit needs only the
pre-commit hook. They sit at two different levels of the
ladder in `docs/guides/patterns/encoding-invariants.md` — declare the level, do not
assert enforcement the repository does not have.

```bash
# [CI] TypeScript/Bun CLI: typecheck, tests, deterministic packaging — .github/workflows/cli-ci.yml, job `build-test`
bash scripts/ci/test-zharness-ts.sh

# [CI] TypeScript/Bun release dry-run — .github/workflows/cli-ci.yml, job `typescript-bun-release`
bash scripts/ci/test-zharness-ts-release.sh

# [CI] Agent model policy (agents/*.md vs models.json) — .github/workflows/cli-ci.yml, job `agent-models`
bash scripts/ci/test-agent-models.sh

# [CI] Action pins and Bun version — .github/workflows/cli-ci.yml, job `action-pins`
bash scripts/ci/test-action-pins.sh

# [CI] Diff-scoped mutation gate for cli/src (PRs only) and its fixtures — .github/workflows/cli-ci.yml, job `mutation-gate`
# Setup once: (cd cli/mutation && bun install --frozen-lockfile); needs Bun >= 1.4 and Node >= 22.
bash scripts/ci/test-mutation-gate.sh && bash scripts/ci/mutation-gate.sh origin/master HEAD

# [CI] Release surfaces: README names the package version; on a release cut the CHANGELOG section cites every PR merged since the last tag, or .changelogignore exempts it with a reason — .github/workflows/cli-ci.yml, job `release-guard`
bash scripts/ci/test-release-guard.sh && bash scripts/ci/release-guard.sh

# [CI] zharness installer and reinstall-all script fixtures — .github/workflows/cli-ci.yml, job `install-script`
bash scripts/ci/test-install-zharness.sh && bash scripts/ci/test-reinstall-all.sh

# [CI] Guard fixture tests for the pre-commit hook's ZGUARD-CORE block — .github/workflows/cli-ci.yml, job `hook-guard`
bash scripts/ci/test-guards.sh

# [CI] PR-range secret scan + commit-msg check, and the consumer CI template (docs/guides/consumer-ci-guards.md) — gate: .github/workflows/pr-guards.yml (PRs only, runs from the base branch); fixtures: .github/workflows/cli-ci.yml, job `hook-guard`
bash scripts/ci/test-pr-guards.sh && bash scripts/ci/pr-guards.sh origin/master HEAD

# [CI] Doc link integrity (broken repo-relative cross-references) — .github/workflows/docs-ci.yml, job `doc-links`, on any tracked *.md change.
# Exceptions live in .claimignore, each one requires a `# reason`.
bash scripts/ci/verify-doc-links.sh

# [CI] Skill frontmatter (every tracked SKILL.md; warnings never fail) — .github/workflows/skills-ci.yml, job `validate-skills`, on any SKILL.md change.
bash scripts/ci/validate-skills.sh

# [CI] Skill script and check-panel tests — .github/workflows/skills-ci.yml, jobs `skill-scripts`, `risk-facts`, `panel-merge`
bash scripts/ci/test-skill-scripts.sh && bash scripts/ci/test-risk-facts.sh && python3 -I scripts/ci/test-panel-merge.py

# [CI] Risk-judge eval report tests — .github/workflows/skills-ci.yml, job `risk-facts`
python3 -I -B evals/risk-judge/test_report.py

# [CI] plan-turns measuring script fixtures — .github/workflows/skills-ci.yml, job `plan-turns`
bash scripts/ci/test-plan-turns.sh

# [CI] Test-weakening gate (PRs only; the `allow-test-weakening` label overrides) — .github/workflows/test-weakening.yml, job `test-weakening`
bash scripts/ci/test-weakening.sh origin/master HEAD

# [CI] Risk-verdict gate (PRs only; the `owner-reviewed` label overrides) — .github/workflows/risk-verdict.yml, job `risk-verdict`; fixtures run in skills-ci job `risk-facts`
bash scripts/ci/test-risk-verdict.sh
```

The pre-commit hook also runs `scripts/ci/validate-skill.sh` on changed skills
once installed with `bash scripts/install-git-hooks.sh --force`.

Run one Bun test file: `cd cli && bun test tests/unit/installer/install.test.ts`.

## Exercise

The recipe `skills/stages/check/references/check-exercise.md` starts from. Run `zharness` against a throwaway repository, never this one:

```bash
cd cli && bun build src/cli.ts --outfile dist/zharness-dev --target bun >/dev/null && BIN=$PWD/dist/zharness-dev
export XDG_CONFIG_HOME=$(mktemp -d)   # keep the real repo registry untouched
T=$(mktemp -d) && cd "$T" && git init -q
"$BIN" install     # expect rc=0; .monows/WORKFLOW.md, .monows/PROJECT.md, AGENTS.md, .gitignore created
"$BIN" uninstall   # expect rc=0; `git status --porcelain` is empty afterwards
```

## Architecture Notes

- **Prompt engineering:** before writing or editing skills (SKILL.md), rules (`rules/*.md` in the monoclaudian repo), or any agent instruction file, read `docs/guides/prompt-engineering-principles.md` — context engineering, formatting syntax, language rules, interfaces before examples, anti-patterns, cross-model awareness.
- **Skill format:** All skills follow the `skills.sh` standard — YAML frontmatter with `name` and `description`, imperative instructions, optional `references/` and `scripts/` directories.
- **Rules live in monoclaudian:** `~/.claude/rules/` is installed from the monoclaudian repo; edit rules there, not here.
- **`site/` is hand-authored, not generated.** A static GitHub Pages site (`.github/workflows/pages.yml` deploys on push to `site/**`) that narrates the same architecture/workflow story as `docs/`; it does not regenerate from `docs/*.md` and must be updated explicitly when architecture, layout, or commands change.

<!-- ZHARNESS:BEGIN -->
## Harness

Start from the requested outcome; the repository is the system of record. Read `.monows/WORKFLOW.md` and only the material the task needs.

- Answers, reviews, diagnoses, plans, and status reports are read-only.
- A bounded change needs no plan: implement and validate.
- Use one `.monows/plans/active/` file when work spans sessions, has dependencies, or needs recovery; move it to `.monows/plans/completed/` only after validation.
- Before adding an externally observable policy, find its repository authority; IF materially different choices remain open → stop before edits (a configurable default is not authority).
- Claim completion only with executable or observable evidence.

`zharness` only installs, updates, and uninstalls. There is no task database. There is no parallel control-plane state.
<!-- ZHARNESS:END -->

## Unattended Shipping

Read by the land step of `skills/poteto/playbooks/ship.md` and the rubric in `skills/stages/check/references/check-risk.md`.

- Auto-merge: low-risk
- Always-review paths: scripts/install-git-hooks.sh, scripts/ci/**, .github/**, cli/src/installer/**, cli/mutation/**, cli/package.json, cli/bun.lock
- Review-exempt paths: cli/package.json, cli/bun.lock, .github/dependabot.yml
- Why exempt: the owner labelled version bumps and Dependabot config low in the #221 risk-judge eval; every other CI path still needs review
- Test-weakening override: the `allow-test-weakening` label, applied only by the owner after reading the weakened tests; agents never apply it
- Review override: the `owner-reviewed` label, applied only by the owner after reading the PR; it satisfies the required `risk-verdict` check for a PR without a valid low-risk verdict; agents never apply it
- Enforcement (branch-protection level, set by phase `pr-gates` of the issue-360 plan; unverified until `gh api repos/tinhtute/monoharness/rules/branches/master --jq '[.[].type]'` lists `required_status_checks`): a ruleset on master requires `risk-verdict`, `test-weakening`, `pr-guards` and every CI job that reports on every pull request, with no bypass actor; the `owner-reviewed` and `allow-test-weakening` labels are the only overrides. The three gate workflows use `pull_request_target`, which GitHub blocks by default in public repos since 2026-12-02; a repository Actions policy scoped to those three workflow files allows it.
- Merge method: merge (the repo disables GitHub auto-merge, so wait for green with `gh pr checks --watch`, never `gh pr merge --auto`)
