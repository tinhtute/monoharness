# PROJECT — identity (answer inline; this is the single forced write step at
# brainstorm lock; keep the whole file at or under 50 lines)

## What is this project?
- zhrn (formerly mono-harness): the source repository for `zhrn`, a
  TypeScript/Bun install/update/uninstall CLI with the `zhrn plan` state machine, plus the independently installed SDLC skills,
  harness agents and workflow guards.
- `zhrn` scaffolds and maintains a markdown-first workflow harness in a
  consumer git repository. It does not run the lifecycle, own a task database,
  or provide an orchestrator.

## Who is it for?
- The owner and contributor agents working in this repository, plus consumers
  who install the managed doc set and skills into their own repositories.

## Non-goals
- No task database, parallel control-plane state, application runtime, or
  orchestrator. `zhrn plan` owns only the plan's frontmatter state block. Orchestrator and AI-DLC skill-system exploration is issue #329.
- No edits to consumer repositories beyond the managed set; no fabricated
  backfill of consumer history.

## What are the gate commands?
- run from: the repository root
- tests/types/package: `bash scripts/ci/test-zhrn-ts.sh`
- release smoke: `bash scripts/ci/test-zhrn-ts.sh --release`
- hooks/guards: `bash scripts/ci/test-guards.sh`
- agents: `bash scripts/ci/test-agent-models.sh`
- lint/format: no separate repository-wide command; TypeScript typecheck runs in
  `test-zhrn-ts.sh`

## Architecture in one breath
- runtime shape: one Bun-compiled TypeScript binary whose entrypoint is
  `cli/src/cli.ts`, exposing install / update / uninstall and `plan` (the plan state machine).
- implementation layout: command metadata in `cli/src/routes.ts`, installer
  behavior in `cli/src/installer/`, managed document projection in
  `cli/src/projection/`, and filesystem mutation through
  `cli/src/transaction/plan.ts`.
- state: `.monows/plans/` for lifecycle history and `.zhrn/base/` in
  consumer repositories for installer bookkeeping. No SQLite or task database.
- workflow procedures live in `skills/stages/<stage>/references/`; the embedded
  router source is `cli/docs/embedded/WORKFLOW.md`, mirrored byte-identically to
  `.monows/WORKFLOW.md` by the CLI tests.
- fail-closed pre-commit guards are installed by `scripts/install-git-hooks.sh`;
  CI fixture gates live in `scripts/ci/`.

## What are we working on right now?
- plan: none active; zhrn-plan-state shipped as zhrn v0.43.0 on 2026-12-05
  (.monows/plans/completed/zhrn-plan-state.md); orchestrator and skill-system
  follow-up stays in issue #329, MCP probe follow-ups in issue #360.
