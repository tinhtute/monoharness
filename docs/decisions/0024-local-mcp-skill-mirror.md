# 0024 — Offer an optional local MCP mirror of the skills for Claude Code

## Status

Proposed, 2026-12-03. Owner decision to build the mirror recorded as Q24 of [post-cutover-hardening](../../.monows/plans/completed/post-cutover-hardening.md), reconfirmed after Q37. This ADR becomes Accepted only when the owner's interactive probe passes (see Decision 7); until then the mirror is unproven in a real Claude Code session.

## Context

Claude Code 2.1.331 and later load skills served by MCP servers ("Use skills from MCP servers", https://code.claude.com/docs/en/mcp). Q22 of the same plan flagged two conflicts: served names are `<server>:<skill>`, and the README forbids hosted or shared state (`README.md:74`-`:75`).

Q37 of the completed plan (`.monows/plans/completed/post-cutover-hardening.md:67`) recorded what a served skill can and cannot do:

- Skills are served through the MCP Skills extension: `skills/list`, `skills/get`, and `skill://<name>/SKILL.md` resources.
- The served name is always `<server>:<skill>`. It never takes the bare name.
- `references/` files work only when the manifest lists each one with its digest and size.
- `allowed-tools`, `model`, `hooks`, bang-commands and `@` references do not work in a served skill.
- Served skills are not available in `claude -p` (headless mode).

The workflow composes stages by bare skill name (`skills/stages/README.md:35`). Same-name precedence between a served skill and an installed one is unverified.

Skills install through skills.sh and own their procedures ([0015](0015-skill-owned-procedures-and-safe-retirement.md)).

## Decision

1. **The mirror is optional and secondary.** An optional local stdio MCP server at `tools/skill-mirror/` serves the skills under `skills/stages`, `skills/reason` and `skills/tools` to Claude Code. Nothing in the workflow requires it.
2. **skills.sh stays canonical.** Install and retirement behavior in [0015](0015-skill-owned-procedures-and-safe-retirement.md) is unchanged. A served skill is a secondary copy of the same files.
3. **Bare-name composition is unaffected.** Because the served name is always `<server>:<skill>`, `/brainstorm` and every cross-stage reference by bare name keep resolving to the skills.sh copy. The mirror is registered under a server name of its own (`monoharness-skills`), so a skill appears as `monoharness-skills:brainstorm`.
4. **Pi and Codex keep the skills.sh copy.** Serving them through MCP is a non-goal.
5. **The README non-goal on hosted state holds.** The server is local, stdio-only, stateless, and makes no network calls. It reads the working copy on each request and stores nothing.
6. **The limits are accepted, not worked around.** The server lists every file with digest and size so `references/` reads work. It does not emulate `allowed-tools`, `model`, hooks, bang-commands or `@` references; a served skill that relies on them degrades, which is why the canonical copy stays skills.sh. It is not usable in `claude -p`.
7. **Acceptance condition.** This ADR moves to Accepted when the owner runs an interactive probe in a throwaway project and records that (a) `/skills` lists a served skill, (b) Claude reads one of its references, and (c) bare `/brainstorm` still loads the skills.sh copy. If (c) fails, or (a) or (b) fails, the mirror is not adopted.

Rejected alternatives:

- **Replace skills.sh with MCP-served skills.** Rejected: names become `<server>:<skill>`, which breaks bare-name composition, and Pi, Codex and `claude -p` cannot use them.
- **Host the server remotely.** Rejected: it would breach the README non-goal on hosted state.
- **Do nothing.** Rejected by the owner (Q24); the mirror is cheap and optional.

## Consequences

Claude Code users who add the server get a second, namespaced entry point to the same skill text with no change to the canonical install.

Costs and risks:

- Two copies of each skill exist at runtime; they cannot diverge in content because both read `skills/`, but they differ in behavior (no `allowed-tools`, `model`, hooks, bang-commands, `@` references).
- Same-name precedence is unverified; probe step (c) is the check. Pi support through MCP is also unverified and out of scope.
- The server is new code to maintain. Its smoke test is `scripts/ci/test-skill-mirror.sh`.
- The Claude Code feature is documented as beta in places; a format change could break the server without touching the canonical install.

## Authority

Owner call 2026-12-03 (Q24, reconfirmed after Q37) and Q22, Q37 in `.monows/plans/completed/post-cutover-hardening.md:67`. External: https://code.claude.com/docs/en/mcp, "Use skills from MCP servers" (Claude Code 2.1.331 and later). Boundaries: `README.md:74`-`:75`, `skills/stages/README.md:35`, [0015](0015-skill-owned-procedures-and-safe-retirement.md). Implementation: `tools/skill-mirror/` and `scripts/ci/test-skill-mirror.sh`, built in a parallel change and not yet on this branch.
