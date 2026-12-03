# Outdated techniques and value-adds (to Dec 2026)

Read-only research, 2026-12-03, against `c6fb712` (master, zharness v0.39.0). It answers the map question in `.monows/plans/completed/post-cutover-hardening.md`: which techniques or concepts here are outdated, and which proposals would add the most value. It updates [2026-10-12-agent-sdlc-practice.md](2026-10-12-agent-sdlc-practice.md) and does not repeat it. Three read-only sweeps fed it: inside the repository, the coding-agent ecosystem, and delivery practice and peer projects. Anything a sweep could not confirm is marked UNVERIFIED.

**Verdict:** the core design still holds. Proof re-execution, the deterministic risk facts that run before the judge, and the installer-only boundary are at or ahead of the peers checked (spec-kit, AI-DLC, superpowers, BMAD). Three kinds of staleness were found:
- leftovers from the Rust cutover that still give wrong instructions;
- docs and ADR status lines that describe an older repository;
- external changes the repository has not reacted to yet: GitHub Actions defaults, Bun 1.4, the Agent Skills spec, and Claude Code reading AGENTS.md natively.

## Outdated inside the repository

| # | Item | Evidence | Why stale | Severity |
|---|---|---|---|---|
| I1 | The cargo proof instruction for this repository | `skills/stages/check/references/check-validation.md:30` | `cli/` has no Cargo.toml since ec1246c | wrong instruction |
| I2 | R7 hollow-proof checks only `cargo test` and `#[test]` | `scripts/install-git-hooks.sh:346`, `:354` | the repository's own proofs are `bun test` | wrong instruction (already map Q4/Q5) |
| I3 | ADRs that still drive work cite deleted `.rs` files | 0022:40, 0013:9/:28, 0021:37, 0018:34, 0020:70 | ec1246c deleted them; for example, retirement now lives in `cli/src/installer/retirement.ts` | misleading |
| I4 | ADR status lines lag behind reality | `docs/decisions/README.md:27`, `:28`, `:32`; 0015:5; 0018:5 | 0020 is implemented (fb9baaa); 0015 retirement shipped in v0.28.0; the 0018 panel merge runs in CI; 0016's candidate text is live, but its evaluation harness was removed in d8ed43e | misleading |
| I5 | The pstack audit still reads as current | `docs/audits/pstack-concepts-audit.md:15`, `:17`, `:34`, `:87`, `:110` | it cites size-gate, projection_parity.rs and lean-trial, which have been removed; its "adopt (a)" and "adopt (b)" items are already done | misleading |
| I6 | The README and the site say Claude Code reads CLAUDE.md, not AGENTS.md | `README.md:20`, `site/docs/installation.html:70`, `:72` | see E1 below | misleading |
| I7 | The README says the release covers "Linux or macOS, amd64 or arm64" | `README.md:145`, `site/docs/installation.html:134` | the releases ship only darwin_arm64, linux_amd64 and linux_arm64 (`cli/scripts/release.ts:10-14`), so the installer fails on an Intel Mac; this predates the cutover | misleading |
| I8 | Old repository URL | 22 lines in `site/` use `therealtinhtute/mono-harness` | they still work, through GitHub's redirect | cosmetic |
| I9 | Model ids in examples | `check-validation.md:26`, `site/docs/workflow.html:207`, `docs/guides/prompt-engineering-principles.md:130` | example ids from an older generation; `models.json` and `agents/` use aliases and are fine | cosmetic |
| I10 | An always-review path in a fixture | `scripts/ci/test-risk-facts.sh:125` still names the removed Cargo manifest | it is now `cli/package.json` and `cli/bun.lock` | cosmetic |

Leads that turned out not to be stale:
- `skills/stages/watzup` is not tracked.
- `docs/WORKFLOW.md` survives only in frozen history and in intentional legacy handling.
- The doc links pass.
- The site does not describe a Rust binary.

## Outdated against outside changes

| # | Claim | Source (date) | Affects | Verdict |
|---|---|---|---|---|
| E1 | Claude Code reads AGENTS.md natively; an `@AGENTS.md` import is needed only next to an existing CLAUDE.md | https://code.claude.com/docs/en/memory (fetched 2026-12-03); v2.1.277 | I6 and the README bootstrap prompt | outdated |
| E2 | The Agent Skills spec (now under AAIF) allows six frontmatter keys; on claude.ai uploads and the Skills API, other keys are a hard error | https://agentskills.io/specification; https://code.claude.com/docs/en/skills; https://aaif.io/news/agentic-ai-foundation-announces-four-new-projects (2026-10-22) | 22 of 23 SKILL.md files use `version`, `argument-hint`, `tags` or `model`; `scripts/ci/validate-skill.sh:180` warns when `version` is missing; `AGENTS.md` and `CONTRIBUTING.md:54` cite "skills.sh standard" (skills.sh is a directory, not a spec) | outdated |
| E3 | GitHub blocks `pull_request_target` by default in public repositories from 2026-12-02 | https://blog.github.com/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2 (2026-11-02) | `pr-guards.yml:10`, `test-weakening.yml:9`, `risk-verdict.yml:10` (risk-verdict is a required check) | outdated; impact UNVERIFIED: the last `pull_request_target` runs were at 2026-12-02T15:58Z on a `devin/*` branch (PR #341's at 12:32Z), and no run has happened since |
| E4 | Bun 1.4 (2026-08-20) is a major release, and 1.4.5 (2026-11-19) carries security fixes | https://bun.com/blog/bun-v1.4 | `cli-ci.yml:46`, `:60` and `cli-release.yml:16` pin 1.3.4, while `skills-ci.yml:68` floats; the community Stryker Bun runner (@hughescr/stryker-bun-runner 1.8.3) needs Bun ≥1.4 | outdated, inconsistent |
| E5 | `actions/checkout@v4` declares node20 and is forced onto Node 24 | https://dev.to/marco_odev/github-actions-node-20-deprecation-what-broke-on-23-september-and-why-node20-isnt-the-problem-4lcc (secondary) | 17 uses across 8 workflows | aging, not broken |
| E6 | Bun disables tests through `test.todo`, `test.skipIf`, `test.if` and `test.failing`, not only `test.skip` | https://bun.com/docs/test/writing-tests | `skills/stages/check/scripts/risk-facts.sh:237` flagged only `test.skip` in a scratch reproduction, so the test-weakening gate misses the rest | gap, demonstrated |

## Value-adds

Ranked by value for cost. A row that contradicts an ADR or a README non-goal is marked as needing a new ADR, not recommended.

| # | Proposal | Source | Cost | Conflict |
|---|---|---|---|---|
| V1 | Verify, and if needed restore, the three PR gates under the `pull_request_target` default (E3) | E3 | a settings check on the next PR | none |
| V2 | Teach `risk-facts.sh` the Bun skip forms (E6) | E6 | small; fixtures exist | none |
| V3 | Fix the wrong-instruction leftovers I1 and I2, and correct I6 and I7 | rows above | small | none |
| V4 | Bump Bun to one pinned 1.4.x everywhere and re-check ADR 0023 decision 6 (no bytecode, env isolation) on 1.4 | E4 | medium; touches always-review `.github/**` | none |
| V5 | Bring SKILL.md frontmatter to the Agent Skills spec (move extra keys under `metadata`) and point the validator at the spec | E2 | medium; touches all skills | none, but it renames a cited standard |
| V6 | Immutable releases plus attestations, verified by the installer | https://blog.github.com/changelog/2025-10-28-immutable-releases-are-now-generally-available/ (2025-10-28); AI-DLC ships an in-toto attestation | medium; the installer needs a gh version with `release verify` | allowed by ADR 0023 decision 7 |
| V7 | Workflow lockfiles or SHA pins; `docs/guides/consumer-ci-guards.md:18` argues for SHAs, but `:36` uses `checkout@v4` | https://blog.github.com/changelog/2026-10-14-github-actions-workflow-lockfiles-in-public-preview/ (2026-10-14) | small | none |
| V8 | Add dated status notes to ADRs 0013/0015/0016/0018/0020/0021/0022 and a "point-in-time" banner to the pstack audit (I3–I5) | rows above | small | none |
| V9 | Add one caveat line each for the stricter worktree isolation: no `git bisect run`, branch rewrites blocked, isolation branches from the default branch | Claude Code 2.1.325–2.1.326; https://code.claude.com/docs/en/sub-agents | small | none |
| V10 | Re-measure routing cases H04/H01 with `claude plugin eval` | secondary source only | paid runs | the owner removed lean-eval (d8ed43e) and put evals out of scope: owner decision |
| V11 | Claude Approvals instead of the `owner-reviewed` label | https://code.claude.com/docs/en/approvals.md (availability date UNVERIFIED) | — | changes merge authority: **needs new ADR** |
| V12 | Skills served from MCP servers, and plugin dependencies | Claude Code 2.1.331–2.1.332 | — | hosted state and `server:skill` names break composition by bare name: **needs new ADR / out of scope** |
| V13 | Bun bytecode now supports ESM | https://bun.com/blog/bun-v1.4 | — | ADR 0023 decision 6 forbids bytecode: **needs new ADR** |

Already covered, no action:
- Models and effort: `models.json` uses aliases, and the agents set effort.
- The `maxTurns` reset on continuation: covered by the timebox rule and the "never resume a worker" rule.
- Reward hacking: R2 re-executes proofs.
- LLM monitors missing novel exploits: the deterministic risk facts already run before the judge.

## Peers

| Project | Has what this repository lacks | This repository does better |
|---|---|---|
| spec-kit 1.0.x | pins extensions to an exact release; artifact introspection (https://github.com/github/spec-kit/blob/main/newsletters/2026-September.md) | re-executes proofs; spec-kit's test gating lives only in community extensions |
| AI-DLC 2.11.5 | ships an in-toto release attestation | an installer-only boundary, and an installer that fails closed on checksums |
| superpowers 7.0.2 | blind-graded eval numbers in its release notes (https://github.com/obra/superpowers/releases) | R8 enforces the judge's model and SHA |
| BMAD 7.1.0 | a verdict and evidence for each review finding; a CI review mode | an append-only guard on Validation entries |

## Unverified

- Whether the three `pull_request_target` gates run on the next PR (E3).
- Whether extra SKILL.md keys break Codex or Pi.
- The date Claude Approvals became available.
- Whether a Code Mode subagent needs `REPL` in its `tools:` list: the docs and the repository's own probe (`docs/research/2026-11-23-code-mode-adoption.md:29`) disagree.
