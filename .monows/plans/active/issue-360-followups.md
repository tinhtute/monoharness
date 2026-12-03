---
status: active
lane: high-risk
---
# Issue #360 follow-ups: PR gates, required checks, release attestation, MCP skill mirror, paid plugin eval

## Goal
- outcome: the three PR gates (risk-verdict, test-weakening, pr-guards) start on every PR again and master requires them; zharness releases are immutable and the installer verifies the release attestation; an ADR and a local stdio MCP server mirror this repository's skills; the plugin eval suite has had one capped paid run. Each item closes in issue #360.
- success_signal: on the first PR after the change, `gh run list --workflow risk-verdict.yml --limit 1 --json conclusion --jq '.[0].conclusion'` is not `startup_failure` and the PR cannot merge while a required gate is red; `gh release view cli/v0.40.1 --json isImmutable --jq .isImmutable` prints `true`; `bash scripts/install-zharness.sh` with gh >= 2.76 installs that release; `bash scripts/ci/test-skill-mirror.sh` passes; issue #360 is closed.
- actors: the owner (merges PRs, approves settings changes and paid runs, runs the interactive MCP probe); contributor agents opening PRs; consumers installing zharness with `scripts/install-zharness.sh`.
- authority: issue #360 (deferred R13, R16, R19, R20-T3 from `.monows/plans/completed/post-cutover-hardening.md`, decisions Q21, Q23, Q24, Q29, Q37, Q38); owner decisions 2026-12-03 in this lock: allow pull_request_target with a repository Actions policy that tui applies through the API, add a master ruleset that requires the gates, refuse mutable releases on gh >= 2.76 as #350 did, keep R19 as the last phase; GitHub changelog 2026-11-02 and 2026-12-02 (pull_request_target blocked by default in public repositories from 2026-12-02 unless an Actions event policy allows it); docs.github.com REST "Actions policies" (`POST /repos/{owner}/{repo}/actions/policies`, rule `restrict_action_events`, condition `workflow_path`); code.claude.com/docs/en/mcp "Use skills from MCP servers" (Claude Code >= 2.1.331, names `<server>:<skill>`, not in `claude -p`); AGENTS.md Unattended Shipping.
- requirements:
  - R1: a repository Actions policy allows the `pull_request_target` event for exactly `.github/workflows/risk-verdict.yml`, `.github/workflows/test-weakening.yml` and `.github/workflows/pr-guards.yml`; no workflow file changes; the three gates keep checking out `base.sha`, a read-only token and no secrets | acceptance: `gh api repos/tinhtute/monoharness/actions/policies --jq '.total_count'` is at least 1, the policy's `workflow_path.include` lists exactly those three files, and on the next PR `gh run list --workflow risk-verdict.yml --limit 1 --json conclusion --jq '.[0].conclusion'`, and the same for test-weakening.yml and pr-guards.yml, are not `startup_failure` | source: owner 2026-12-03 (R13 fix: policy, tui applies), Q21, Q23
  - R2: a ruleset on master requires risk-verdict, test-weakening, pr-guards and only those CI checks that run on every PR (a check skipped by a path filter would block merges forever); no bypass actor; the `owner-reviewed` and `allow-test-weakening` labels stay the only overrides; AGENTS.md and CONTRIBUTING.md describe the enforcement the repository then has | acceptance: `gh api repos/tinhtute/monoharness/rules/branches/master` lists a `required_status_checks` rule naming risk-verdict, test-weakening and pr-guards; a PR whose risk-verdict check fails shows `mergeStateStatus` `BLOCKED` in `gh pr view N --json mergeStateStatus`; `bash scripts/ci/verify-doc-links.sh` | source: owner 2026-12-03 (Enforce: add a ruleset), AGENTS.md Unattended Shipping
  - R3: immutable releases are enabled before the installer change lands; `cli-release.yml` still publishes a release with its assets and checksums under immutability; release v0.40.1 is immutable; then the #350 change (f749272, ab476ce; reverted by #362) is re-applied: keep the checksums.txt check, with gh >= 2.76.0 also require `gh release verify-asset` and `isImmutable`, refuse a mutable release (including an explicitly pinned tag up to v0.40.0), with an older gh warn and fall back to the checksum unless `ZHARNESS_REQUIRE_ATTESTATION=1` | acceptance: `gh api repos/tinhtute/monoharness/immutable-releases --jq .enabled` prints `true`; `gh release view cli/v0.40.1 --json isImmutable --jq .isImmutable` prints `true`; `bash scripts/ci/test-install-zharness.sh`; `ZHARNESS_INSTALL_DIR=$(mktemp -d) bash scripts/install-zharness.sh` with gh >= 2.76 exits 0 and prints `verified release attestation` | source: Q29, Q38, owner 2026-12-03 (R16 old tag: refuse like #350)
  - R4: a new ADR records an optional local stdio MCP server that serves this repository's skills through the MCP Skills extension (`skills/list`, `skills/get`, `skill://` resources with digests, every `references/` file listed in the manifest); skills.sh stays the canonical install, Pi keeps the skills.sh copy, served names are `<server>:<skill>` so bare-name composition still resolves to the skills.sh copy; path traversal is refused; the owner's interactive Claude Code probe (served skill listed and one reference read, bare name still the skills.sh copy) is recorded before the ADR is accepted | acceptance: `bash scripts/ci/test-skill-mirror.sh` (lists every skill, reads one SKILL.md and one references/ file, refuses a traversal path) and `bash scripts/ci/validate-skills.sh` | source: Q24, Q37, owner 2026-12-03 (R19: keep, last phase)
  - R5: one capped paid run of the plugin eval suite runs only after the owner approves the spend at run time, and its report is recorded; whether to pass `--no-publish` is decided by the owner at the same approval | acceptance: `bun evals/plugin/check-suite.ts` passes before the run, and `claude plugin eval . --scaffold --trust-plugin --max-cost-usd 5 --allow-tools Write Edit --json` exits with a JSON report whose cost is at most 5 USD | source: issue #360 R20 T3, AGENTS.md (paid evals need owner approval per run)
- non-goals:
  - NG1: moving the gates off `pull_request_target` (workflow_run or another trigger); revisit only if the Actions policy cannot be created
  - NG2: Claude Approvals beside or instead of the current gates (carried from the completed plan's NG5)
  - NG3: a warn-and-fall-back path for mutable releases on gh >= 2.76; older tags stay refused
  - NG4: Pi, Codex or skills.sh support for the MCP mirror, and any change to skill content
  - NG5: issue #329 (orchestrator and skill-system exploration)

## Phases and Verification
- approach: four independent phases, one per #360 item, so a swarm runs them at once: settings changes (Actions policy, immutable releases, ruleset) are applied by the lead through `gh api` as approved in the lock; code goes to engineer and worker peers in separate worktrees. Three PRs: PR A (this branch) carries the plan, the enforcement docs and the MCP mirror, and is the tracer that proves the gates start; PR B is the v0.40.1 release (plus any cli-release.yml fix); PR C re-applies #350 and merges only after v0.40.1 is published immutable. Rejected: moving the gates to workflow_run (NG1), and one combined PR (R3 needs the immutable release between the release workflow and the installer change).
- risks: the ruleset blocks every PR on risk-verdict, including PR A → apply it last in pr-gates, after PR A shows all three gates reporting; the owner then merges with `owner-reviewed`. `gh release create` may not publish assets atomically under immutability → T2 of attestation checks it before the tag; a failed v0.40.1 is not reused: fix and cut v0.40.2. PR C merged before an immutable release exists blocks installs on gh >= 2.76 (the #350 regression) → wave 3 only, after `isImmutable` is true. `test-install-zharness.sh` S5/S6 fail on macOS and the phase check re-runs locally → fixed in attestation T3. Recovery for every setting: `gh api -X DELETE` the policy or ruleset, `gh api -X DELETE repos/tinhtute/monoharness/immutable-releases`.
- seams: `scripts/ci/test-install-zharness.sh` (installer fixtures, existing); `scripts/ci/verify-doc-links.sh` (existing); `bun evals/plugin/check-suite.ts` (existing); new `scripts/ci/test-skill-mirror.sh` over the stdio server; GitHub settings read back through `gh api`.
- phase_slug: `pr-gates`
  status: planned
  - goal: R1, R2 | depends_on: none
  - surfaces: GitHub Actions policies and rulesets (settings), AGENTS.md § Unattended Shipping and Gate Commands, CONTRIBUTING.md | avoided: .github/workflows/**, scripts/ci/**
  - escalate_when: the policy API returns 403 or 422; a gate still ends `startup_failure` with the policy in place; a required check does not report on PR A
  - wave 1:
    - T1 create the repository Actions policy: `restrict_action_events` allowing `pull_request_target`, `workflow_path.include` = the three gate files, enforcement active (owner: lead, writes no repository file) — output: policy id — check: `gh api repos/tinhtute/monoharness/actions/policies --jq '.total_count'` prints at least 1 — stop_if: 403 or 422
    - T2 state the enforcement in AGENTS.md (Unattended Shipping, the risk-verdict and test-weakening lines) and CONTRIBUTING.md: master ruleset, required checks, no bypass, the two labels as the only overrides (owner: worker, writes AGENTS.md, CONTRIBUTING.md only) — output: diff — check: `bash scripts/ci/verify-doc-links.sh` — stop_if: the text would claim enforcement before T4 lands
  - wave 2:
    - T3 open PR A from this branch and read the three gate runs (owner: lead, writes no repository file) — output: run ids and conclusions — check: `gh run list --workflow risk-verdict.yml --limit 1 --json conclusion --jq '.[0].conclusion'`, the same for test-weakening.yml and pr-guards.yml, none `startup_failure` — stop_if: any `startup_failure`
    - T4 create the master ruleset: required status checks risk-verdict, test-weakening, pr-guards, build-test, typescript-bun-release, rust-migration, action-pins, release-guard, agent-models, install-script, hook-guard, mutation-gate, validate-skills, panel-merge, skill-scripts, risk-facts, plan-turns, doc-links (every job that reports on every pull_request); no bypass actor (owner: lead, writes no repository file) — output: ruleset id — check: `gh api repos/tinhtute/monoharness/rules/branches/master --jq '[.[].type]'` includes `required_status_checks`, and `gh pr view <PR A> --json mergeStateStatus` is `BLOCKED` while risk-verdict is red — stop_if: a listed check never reports on PR A
  - phase check: `bash scripts/ci/verify-doc-links.sh`
- phase_slug: `attestation`
  status: planned
  - goal: R3 | depends_on: none
  - surfaces: GitHub immutable-releases setting, .github/workflows/cli-release.yml (only if T2 finds a gap), cli/package.json, README.md and CHANGELOG.md version lines, scripts/install-zharness.sh, scripts/ci/test-install-zharness.sh | avoided: cli/src/**, scripts/reinstall-all.sh
  - escalate_when: the v0.40.1 release job fails or publishes `isImmutable:false`; `gh release verify-asset` fails on an immutable release; the re-land would change the checksum path for gh < 2.76.0 beyond the warning
  - wave 1:
    - T1 enable immutable releases (owner: lead, writes no repository file) — output: setting read back — check: `gh api repos/tinhtute/monoharness/immutable-releases --jq .enabled` prints `true` — stop_if: 403
    - T2 confirm `gh release create` with asset arguments drafts, uploads and then publishes, so an immutable release gets every archive and checksums.txt; if not, change the release step to create a draft, upload, then publish (owner: engineer, writes .github/workflows/cli-release.yml only) — output: cited gh source or docs, plus the diff if any — check: `bash scripts/ci/test-action-pins.sh` — stop_if: no source settles it
    - T3 re-apply #350 on branch fix/installer-attestation-reland with `git revert 7245872`, add a CHANGELOG [Unreleased] entry, and make S5/S6 of the installer fixtures pass on macOS (owner: engineer, writes scripts/install-zharness.sh, scripts/ci/test-install-zharness.sh, CHANGELOG.md only) — output: PR C opened, not merged — check: `bash scripts/ci/test-install-zharness.sh` — stop_if: the gh < 2.76.0 path changes beyond the warning
  - wave 2:
    - T4 cut v0.40.1 through the ship playbook: release PR B (version in cli/package.json and README.md, dated CHANGELOG section citing every PR since cli/v0.40.0, T2's workflow change if any), merge after green, push tag `cli/v0.40.1` (owner: lead, writes cli/package.json, README.md, CHANGELOG.md, .github/workflows/cli-release.yml only) — output: release URL — check: `gh release view cli/v0.40.1 --json isImmutable --jq .isImmutable` prints `true` — stop_if: the release job fails (cut v0.40.2 after the fix; never reuse the tag)
  - wave 3:
    - T5 rebase PR C on master, merge after green, then install live (owner: lead, writes no repository file) — output: install log — check: `ZHARNESS_INSTALL_DIR=$(mktemp -d) bash scripts/install-zharness.sh` exits 0 and prints `verified release attestation` — stop_if: the install refuses v0.40.1
  - phase check: `bash scripts/ci/test-install-zharness.sh && bash scripts/ci/test-reinstall-all.sh`
- phase_slug: `mcp-mirror`
  status: planned
  - goal: R4 | depends_on: none
  - surfaces: tools/skill-mirror/ (new, Bun TypeScript, no dependencies), scripts/ci/test-skill-mirror.sh (new), docs/decisions/0024-local-mcp-skill-mirror.md (new), docs/decisions/README.md index | avoided: skills/** content, scripts/reinstall-all.sh, .github/**
  - escalate_when: the owner probe does not list the served skill or cannot read its reference; the bare name resolves to the served copy instead of the skills.sh copy
  - wave 1:
    - T1 stdio server implementing the MCP Skills extension (`skills/list` with frontmatter and a manifest of every file with digest and size, `skills/get`, `resources/read` for `skill://<name>/<path>`, traversal refused) over skills/stages, skills/reason, skills/tools, plus its smoke test (owner: engineer, writes tools/skill-mirror/**, scripts/ci/test-skill-mirror.sh only) — output: server and passing test — check: `bash scripts/ci/test-skill-mirror.sh` — stop_if: the extension's wire format cannot be pinned from SEP-2640 or the Claude Code docs
    - T2 ADR 0024, status proposed: the optional local mirror, skills.sh canonical, `<server>:<skill>` naming, unsupported frontmatter in served skills, the owner probe as the acceptance condition; index it in docs/decisions/README.md (owner: worker, writes docs/decisions/0024-local-mcp-skill-mirror.md, docs/decisions/README.md only) — output: ADR — check: `bash scripts/ci/verify-doc-links.sh` — stop_if: none
  - wave 2:
    - T3 owner probe in an interactive Claude Code session in a throwaway project: `claude mcp add --scope local monoharness-skills -- bun <repo>/tools/skill-mirror/server.ts`, `/skills` lists `monoharness-skills:brainstorm`, Claude reads one of its references, and `/brainstorm` still loads the skills.sh copy; the lead records the result in the ADR and sets it accepted (owner: owner, then lead writes docs/decisions/0024-local-mcp-skill-mirror.md only) — output: probe transcript excerpt — check: `bash scripts/ci/verify-doc-links.sh` — stop_if: either outcome fails
  - phase check: `bash scripts/ci/test-skill-mirror.sh && bash scripts/ci/validate-skills.sh && bash scripts/ci/verify-doc-links.sh`
- phase_slug: `paid-eval`
  status: planned
  - goal: R5 | depends_on: none
  - surfaces: none in the repository; the report is recorded in this plan's Log | avoided: evals/plugin/** content
  - escalate_when: the owner declines the spend; the run exceeds the cap or errors before a report
  - wave 1:
    - T1 ask the owner to approve one run capped at 5 USD and to decide `--no-publish`; on approval run `claude plugin eval . --scaffold --trust-plugin --max-cost-usd 5 --allow-tools Write Edit --json` and record cost and per-case results (owner: lead, writes no repository file) — output: JSON report summary — check: `bun evals/plugin/check-suite.ts` — stop_if: no approval
  - phase check: `bun evals/plugin/check-suite.ts`

## Log

## Validation

## Current State and Next Action
- active_phase: none
- lifecycle_status: planned
- blockers: none
- open_items: none
- exact_next_action: work full phase pr-gates (swarm: pr-gates, attestation, mcp-mirror and paid-eval wave 1 run at once)
