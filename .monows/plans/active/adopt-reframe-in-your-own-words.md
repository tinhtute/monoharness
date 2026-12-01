---
status: active
lane: normal
---
# Adopt pstack's reframe and in-your-own-words skills

## Goal
- outcome: `reframe` and `in-your-own-words` ship as skills under `skills/reason/` with their upstream names and upstream body text, and `grill` uses both to understand the business problem before it asks for decisions
- success_signal: the `main` phase check exits 0: both skill bodies hash to the recorded upstream bodies, `skills/poteto/NOTICE.md` names their source commits, `grill.md` names both skills, and the skill, link and Rust contract gates pass
- actors: the owner; the main agent running `grill`; consumer repos that install the harness skills
- authority: owner decisions 2026-12-01 (this session: verbatim body with local frontmatter, no new playbook, wire into grill, drop nothing); upstream [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) at `9e278fe` (`reframe`) and `dbf4981` (`in-your-own-words`), MIT, Copyright 2026 Lauren Tan; `skills/poteto/NOTICE.md`; `docs/guides/prompt-engineering-principles.md`
- requirements:
  - R1: `skills/reason/reframe/SKILL.md` carries local `skills.sh` frontmatter (`name: reframe`) and a body byte-identical to upstream `pstack/skills/reframe/SKILL.md` at `9e278fe4d4ecd8bfe98b1b79bf4be662efb338cc` | acceptance: `test "$(awk 'f>=2;/^---$/{f++}' skills/reason/reframe/SKILL.md | sha256sum | cut -d' ' -f1)" = 6b38bc0123e0e08cf0ae98148811511fd07c6ddacb958eef754b49f5cd180c06` | source: owner 2026-12-01
  - R2: `skills/reason/in-your-own-words/SKILL.md` carries local `skills.sh` frontmatter (`name: in-your-own-words`) and a body byte-identical to upstream `pstack/skills/in-your-own-words/SKILL.md` at `dbf49813a39c1a5389c5e28cb8e4c1c2379e2454` | acceptance: `test "$(awk 'f>=2;/^---$/{f++}' skills/reason/in-your-own-words/SKILL.md | sha256sum | cut -d' ' -f1)" = 710dc1ea4834e7d8a12bc51cdd39eb0e7aa9424f5191fe86097b887bdc78531b` | source: owner 2026-12-01
  - R3: `skills/poteto/NOTICE.md` attributes both skills to cursor/plugins `pstack/` with their commit and the MIT notice | acceptance: `grep -q 'reframe.*9e278fe' skills/poteto/NOTICE.md && grep -q 'in-your-own-words.*dbf4981' skills/poteto/NOTICE.md` | source: `skills/poteto/NOTICE.md`
  - R4: `skills/stages/grill/references/grill.md` restates the user's goal through `in-your-own-words` before the first round and runs `reframe` when the description could name more than one problem, without breaking the pinned grill contract | acceptance: `grep -q 'in-your-own-words' skills/stages/grill/references/grill.md && grep -q 'reframe' skills/stages/grill/references/grill.md && (cd cli && cargo test)` | source: owner 2026-12-01
  - R5: both skills pass the skill frontmatter gate and `README.md` lists them in the `reason` group | acceptance: `git ls-files --error-unmatch skills/reason/reframe/SKILL.md skills/reason/in-your-own-words/SKILL.md >/dev/null && bash scripts/ci/validate-skills.sh && bash scripts/ci/verify-doc-links.sh && grep -q 'reframe' README.md && grep -q 'in-your-own-words' README.md` | source: AGENTS.md § Gate Commands
- non-goals:
  - NG1: a new poteto playbook for these skills; upstream has none
  - NG2: dropping or rewriting existing parts (`ambition` range lens, the canonical-term rule in `grill.md`); they overlap only in part
  - NG3: importing other pstack skills or bumping the rest of the pstack import past v0.15.36
  - NG4: changing the `acceptance:` rules in `brainstorm-lock.md` or the PLAN-SHAPE guard

## Phases and Verification
- approach: copy the two upstream bodies under local frontmatter and add two lines to `grill.md`; rejected: a rewrite in the local voice, which could not be diffed against upstream
- phase_slug: `main`
  status: in-progress
  - goal: R1, R2, R3, R4, R5 | depends_on: none
  - surfaces: `skills/reason/reframe/`, `skills/reason/in-your-own-words/`, `skills/poteto/NOTICE.md`, `skills/stages/grill/references/grill.md`, `README.md`, `CHANGELOG.md` | avoided: `skills/reason/ambition/`, `skills/stages/brainstorm/`, `skills/poteto/playbooks/`, `cli/`, `scripts/`, `.github/`
  - phase check: `git ls-files --error-unmatch skills/reason/reframe/SKILL.md skills/reason/in-your-own-words/SKILL.md >/dev/null && test "$(awk 'f>=2;/^---$/{f++}' skills/reason/reframe/SKILL.md | sha256sum | cut -d' ' -f1)" = 6b38bc0123e0e08cf0ae98148811511fd07c6ddacb958eef754b49f5cd180c06 && test "$(awk 'f>=2;/^---$/{f++}' skills/reason/in-your-own-words/SKILL.md | sha256sum | cut -d' ' -f1)" = 710dc1ea4834e7d8a12bc51cdd39eb0e7aa9424f5191fe86097b887bdc78531b && grep -q 'reframe.*9e278fe' skills/poteto/NOTICE.md && grep -q 'in-your-own-words.*dbf4981' skills/poteto/NOTICE.md && grep -q 'in-your-own-words' skills/stages/grill/references/grill.md && grep -q 'reframe' skills/stages/grill/references/grill.md && grep -q 'reframe' README.md && grep -q 'in-your-own-words' README.md && bash scripts/ci/validate-skills.sh && bash scripts/ci/verify-doc-links.sh && (cd cli && cargo test)`

## Log
- 2026-12-01T08:37:50Z — main — start — phase main started
- 2026-12-01T08:37:50Z — main — decision — baseline: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1 cd cli && cargo test rc=0
- 2026-12-01T08:37:51Z — main — decision — baseline: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1 bash scripts/ci/validate-skills.sh rc=0
- 2026-12-01T08:37:52Z — main — decision — baseline: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1 bash scripts/ci/verify-doc-links.sh rc=0
- 2026-12-01T08:41:42Z — main/skills — done — R1+R2: both body sha256 tests true; changed skills/reason/reframe/SKILL.md, skills/reason/in-your-own-words/SKILL.md; worker (sonnet), branch worktree-agent-a661ca101a4694811, uncommitted (file sha256 cc383541…2343, f979271d…df98); combined-tree phase check rc=0; tested source HEAD 55f06ea5 + dirty diff sha256 0a8657de…7f0b89 on feat/adopt-reframe-in-your-own-words
- 2026-12-01T08:41:42Z — main/grill — done — R4: one bullet "Same problem" added to skills/stages/grill/references/grill.md; grep both names true, cd cli && cargo test rc=0; engineer (opus), branch worktree-agent-a904026eede3919e2, uncommitted (diff sha256 a428c569…2bde); combined-tree phase check rc=0; tested source HEAD 55f06ea5 + dirty diff sha256 0a8657de…7f0b89 on feat/adopt-reframe-in-your-own-words
- 2026-12-01T08:41:42Z — main/held — done — R3+R5: main agent (fable) edited held files skills/poteto/NOTICE.md, README.md, CHANGELOG.md and staged both skill files; NOTICE/README greps, validate-skills.sh, verify-doc-links.sh rc=0 inside the combined-tree phase check rc=0; tested source HEAD 55f06ea5 + dirty diff sha256 0a8657de…7f0b89 on feat/adopt-reframe-in-your-own-words
- 2026-12-01T08:41:42Z — main — decision — swarm shape: two units in isolated worktrees (skills: worker; grill wiring: engineer); NOTICE.md, README.md and CHANGELOG.md held for the main agent to avoid shared-file conflicts
- 2026-12-01T08:41:42Z — main — decision — grill.md treats `in-your-own-words` and `reframe` as optional aids (not installed → say so in one line and continue); the main agent's recommendation, not yet confirmed by the owner; names kept as upstream because the owner does not install pstack beside them (user 2026-12-01)
- 2026-12-01T08:45:44Z — main — decision — owner answers (user 2026-12-01): `in-your-own-words` and `reframe` are required by grill (unavailable → report the missing dependency and stop), replacing the optional-aid wording above; run `check full` with an independent judge and close the plan; remove both worker worktrees; open a PR to master. Phase main reopened by hand to in-progress and the uncommitted same-session gate entry of 2026-12-01T08:42:22Z withdrawn, because the bullet changed after it

## Validation

## Current State and Next Action
- active_phase: main
- lifecycle_status: in-progress
- blockers: none
- open_items: none
- exact_next_action: commit the phase work, then check full with an independent judge on that commit
