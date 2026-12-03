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
- approach: not-planned

## Log

## Validation

## Current State and Next Action
- active_phase: none
- lifecycle_status: planned
- blockers: none
- open_items: none
- exact_next_action: to-plan
