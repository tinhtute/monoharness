# PROJECT — identity (answer inline; this is the single forced write step at
# brainstorm lock; keep the whole file at or under 50 lines)

## What is this project?
- mono-harness: the source repository for `zharness`, a TypeScript/Bun
  install/update/uninstall CLI, plus the independently installed SDLC skills,
  harness agents, workflow guards, evaluations, and public documentation site.
- `zharness` scaffolds and maintains a markdown-first workflow harness in a
  consumer git repository. It does not run the lifecycle, own a task database,
  or provide an orchestrator.

## Who is it for?
- The owner and contributor agents working in this repository, plus consumers
  who install the managed doc set and skills into their own repositories.

## Non-goals
- No lifecycle CLI, parallel control-plane state, application runtime, or
  orchestrator. Orchestrator and AI-DLC skill-system exploration is issue #329.
- No edits to consumer repositories beyond the managed set; no fabricated
  backfill of consumer history.

## What are the gate commands?
- run from: the repository root
- tests/types/package: `bash scripts/ci/test-zharness-ts.sh`
- release smoke: `bash scripts/ci/test-zharness-ts-release.sh`
- docs: `bash scripts/ci/verify-doc-links.sh`
- hooks/guards: `bash scripts/ci/test-guards.sh`
- agents: `bash scripts/ci/test-agent-models.sh`
- lint/format: no separate repository-wide command; TypeScript typecheck runs in
  `test-zharness-ts.sh`

## Architecture in one breath
- runtime shape: one Bun-compiled TypeScript binary whose entrypoint is
  `cli/src/cli.ts`, exposing exactly install / update / uninstall.
- implementation layout: command metadata in `cli/src/routes.ts`, installer
  behavior in `cli/src/installer/`, managed document projection in
  `cli/src/projection/`, and filesystem mutation through
  `cli/src/transaction/plan.ts`.
- state: `.monows/plans/` for lifecycle history and `.zharness/base/` in
  consumer repositories for installer bookkeeping. No SQLite or task database.
- workflow procedures live in `skills/stages/<stage>/references/`; the embedded
  router source is `cli/docs/embedded/WORKFLOW.md`, mirrored byte-identically to
  `.monows/WORKFLOW.md` by the CLI tests.
- fail-closed pre-commit guards are installed by `scripts/install-git-hooks.sh`;
  CI fixture gates live in `scripts/ci/`.

## What are we working on right now?
- plan: `.monows/plans/active/halve-codebase.md` (decision map: halve the tracked
  lines without changing consumer behavior).
- parked plan: `.monows/plans/parked/issue-360-followups.md` (issue #360: PR gates,
  required checks, release attestation, MCP skill mirror, paid plugin eval);
  orchestrator and skill-system follow-up stays in issue #329.
