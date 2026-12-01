---
status: completed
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
  status: done
  - goal: R1, R2, R3, R4, R5 | depends_on: none
  - surfaces: `skills/reason/reframe/`, `skills/reason/in-your-own-words/`, `skills/poteto/NOTICE.md`, `skills/stages/grill/references/grill.md`, `README.md`, `CHANGELOG.md` | avoided: `skills/reason/ambition/`, `skills/stages/brainstorm/`, `skills/poteto/playbooks/`, `cli/`, `scripts/`, `.github/`
  - phase check: `git ls-files --error-unmatch skills/reason/reframe/SKILL.md skills/reason/in-your-own-words/SKILL.md >/dev/null && test "$(awk 'f>=2;/^---$/{f++}' skills/reason/reframe/SKILL.md | sha256sum | cut -d' ' -f1)" = 6b38bc0123e0e08cf0ae98148811511fd07c6ddacb958eef754b49f5cd180c06 && test "$(awk 'f>=2;/^---$/{f++}' skills/reason/in-your-own-words/SKILL.md | sha256sum | cut -d' ' -f1)" = 710dc1ea4834e7d8a12bc51cdd39eb0e7aa9424f5191fe86097b887bdc78531b && grep -q 'reframe.*9e278fe' skills/poteto/NOTICE.md && grep -q 'in-your-own-words.*dbf4981' skills/poteto/NOTICE.md && grep -q 'in-your-own-words' skills/stages/grill/references/grill.md && grep -q 'reframe' skills/stages/grill/references/grill.md && grep -q 'reframe' README.md && grep -q 'in-your-own-words' README.md && bash scripts/ci/validate-skills.sh && bash scripts/ci/verify-doc-links.sh && (cd cli && cargo test)`

## Log
- 2026-12-01T08:37:50Z — main — decision — baseline: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1 cd cli && cargo test rc=0
- 2026-12-01T08:37:51Z — main — decision — baseline: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1 bash scripts/ci/validate-skills.sh rc=0
- 2026-12-01T08:37:52Z — main — decision — baseline: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1 bash scripts/ci/verify-doc-links.sh rc=0
- 2026-12-01T08:41:42Z — main — decision — swarm shape: two units in isolated worktrees (skills: worker; grill wiring: engineer); NOTICE.md, README.md and CHANGELOG.md held for the main agent to avoid shared-file conflicts
- 2026-12-01T08:41:42Z — main — decision — grill.md treats `in-your-own-words` and `reframe` as optional aids (not installed → say so in one line and continue); the main agent's recommendation, not yet confirmed by the owner; names kept as upstream because the owner does not install pstack beside them (user 2026-12-01)
- 2026-12-01T08:45:44Z — main — decision — owner answers (user 2026-12-01): `in-your-own-words` and `reframe` are required by grill (unavailable → report the missing dependency and stop), replacing the optional-aid wording above; run `check full` with an independent judge and close the plan; remove both worker worktrees; open a PR to master. Phase main reopened by hand to in-progress and the uncommitted same-session gate entry of 2026-12-01T08:42:22Z withdrawn, because the bullet changed after it
- 2026-12-01T08:50:36Z — main — decision — absorb: none

## Validation

- 2026-12-01T08:50:36Z — phase `main` — verdict: APPROVE_WITH_REQUESTS — mode: full
  - `test "$(awk 'f>=2;/^---$/{f++}' skills/reason/reframe/SKILL.md | sha256sum | cut -d' ' -f1)" = 6b38bc0123e0e08cf0ae98148811511fd07c6ddacb958eef754b49f5cd180c06` — rc=0; upstream reframe body hash matches
  - `test "$(awk 'f>=2;/^---$/{f++}' skills/reason/in-your-own-words/SKILL.md | sha256sum | cut -d' ' -f1)" = 710dc1ea4834e7d8a12bc51cdd39eb0e7aa9424f5191fe86097b887bdc78531b` — rc=0; upstream in-your-own-words body hash matches
  - `grep -q 'reframe.*9e278fe' skills/poteto/NOTICE.md && grep -q 'in-your-own-words.*dbf4981' skills/poteto/NOTICE.md` — rc=0; both source commits named
  - `grep -q 'in-your-own-words' skills/stages/grill/references/grill.md && grep -q 'reframe' skills/stages/grill/references/grill.md` — rc=0; both skill names present
  - `git ls-files --error-unmatch skills/reason/reframe/SKILL.md skills/reason/in-your-own-words/SKILL.md >/dev/null && bash scripts/ci/validate-skills.sh && bash scripts/ci/verify-doc-links.sh && grep -q 'reframe' README.md && grep -q 'in-your-own-words' README.md` — rc=0; 22 skill(s) valid; doc links OK (0 findings)
  - `cd cli && cargo test` — rc=0; all result lines ok, 0 failed
  - scope: on target — diff stays inside the phase surfaces; the drift-guards plan move to parked/ is the owner-ordered slot swap
  - proof_classes: output, unit
  - requirements: R1 met (body hash, diff against upstream 9e278fe empty) | R2 met (body hash, diff against upstream dbf4981 empty) | R3 met (NOTICE greps; versions and licence confirmed in the upstream clone) | R4 met (grill greps, cargo test) | R5 met (ls-files, validate-skills, verify-doc-links, README greps)
  - success_signal: met — the main phase check exits 0 on the judged commit
  - rollback_point: 55f06ea5c123fc63eb4a58a9fedd2d0e7abc81f1
  - requests: (1) minor, skills/stages/grill/references/grill.md:16 — the required-dependency stop reads as applying to raw and One question, which do not run both skills; scope it to the skills the mode runs (2) minor, grill.md:16 — running reframe in full is unbounded for a first round; grill needs only its list of candidate problems (3) minor, README.md:184 and skills/stages/README.md:69 — the first stages-to-reason hard dependency is not documented (4) minor, CHANGELOG.md:11 — says grill uses both in every case; reframe runs only on an ambiguous description (5) minor, skills/reason/in-your-own-words/SKILL.md:4 — dropping upstream disable-model-invocation lets the model trigger it unasked; the trade-off is not in the Log (6) minor, grill.md:16 — four instructions in one bullet
  - mode_reason: full (explicit, owner 2026-12-01)
  - proof_gaps: the judge reviewed the text only, no grill run was exercised (not exercised: no runtime change); the upstream clone was not re-fetched during judging; judge: independent is testimony
  - judge: independent
  - judge_model: claude-opus-5-5
  - judged_sha: 67a502ff6e498d26bf13486c97e6ff24313200b9

## Current State and Next Action
- active_phase: none
- lifecycle_status: completed
- blockers: none
- open_items: none
- exact_next_action: none: plan completed; the six minor requests in the Validation entry are follow-ups for the owner
