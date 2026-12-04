# 0026 — Plan state lives in one typed block, not in prose

## Status

Proposed, 2026-12-04. The owner asked for this record before implementation, on the
precedent of ADRs 0015, 0016, 0020, 0021 and 0023. The implementation spec is
`docs/specs/plan-state-block.md`.

## Context

A plan stores the same fact in three places: the phase `status:` line, `lifecycle_status` in
`## Current State and Next Action`, and the matching entry in `## Log`
(`skills/stages/work/scripts/plan-step.ts:1`, 881 lines, does the writes). Every transition
rewrites the whole file through a temporary file and a rename, then reads the file back to prove
the write stuck. Closing a plan is a `git mv` from `.monows/plans/active/` to
`.monows/plans/completed/`, so on a protected branch closing a plan is a pull request of its own.

Measured over the 23 completed plans in `.monows/plans/completed/`, 61 phases:

- 274 `## Log` entries and 74 `## Validation` entries survive compaction; each was one whole-file
  rewrite. Lower bound 348 writes and 7.7 MB rewritten to produce 622 KB of documents. The bound is
  low because compaction deletes `start` and `done` entries at close. Method and per-plan table:
  `docs/research/2026-12-04-plan-write-amplification.md`.
- Median plan 16.9 KB; the machine-readable facts fit in a 209-byte block.
- Duplicate paths for the same write: `skills/stages/work/scripts/plan-step.sh:1` (395 lines, the
  same four subcommands) and about 600 plan-parsing lines inside
  `scripts/install-git-hooks.sh:1` (1,465 lines in the file). `scripts/plan-turns.py` was deleted
  on 2026-12-04 in `d2406dc`, so the write path no longer has a third reader.

Context files are not free: a 138-task study found that repository context files do not raise
task success and add more than 20% inference cost (arXiv 2602.11988). The stage references an
agent must read to run one plan are 104 lines on the direct path (`work.md` 19, `check.md` 52,
`handoff.md` 33) and 429 across every reference under `work/`, `check/` and `handoff/`
(`skills/stages/work/references/work.md:1`, `skills/stages/check/references/check.md:1`,
`skills/stages/handoff/references/handoff.md:1`).

## Decision

1. **One line-oriented state block.** Keys `plan`, `lane`, `status`, `updated`, `phases`,
   `validation`, `next`, `blockers`, two-space list indentation, no quoting. Bash and TypeScript
   parse it without a YAML dependency, because a shipped hook must run where `bun` is absent
   (`scripts/install-git-hooks.sh:1`).
2. **The body is prose and is never parsed.** `## Goal`, `## Decisions`, `## Notes`. `## Log`,
   `## Validation` and `## Current State and Next Action` leave the write path.
3. **Two transitions per plan.** `gate` records the verdict and marks the phase done; `complete`
   flips the plan to `completed`. `start`, `done` and phase-level `close` remain as no-op shims
   for one release so installed skills keep running unchanged.
4. **Lifecycle is a field, not a path.** No rename on close, so closing rides in the delivery PR.
   `.monows/plans/completed/` stays a read-only archive of plans closed before this change.
5. **Merge is a pure function, installed as a git driver.** Canonical ordering makes it
   commutative, idempotent and convergent, so two clones or two machines reconcile without a
   conflict.
6. **More than one active plan is allowed.** Selection is explicit path, then `ZPLAN_FILE`, then
   the only file present. The "several → stop" branch goes.
7. **One rule table, two implementations.** `plan-step guard` in TypeScript for CI, an awk reader
   in the hook for repos without `bun`; both run the same fixtures, so drift fails CI instead of
   production.
8. **The duplicate paths go in the same change.** Net ≈ −1,260 shipped lines, +~190: `plan-step.ts`
   881 → ≤220, `plan-step.sh` deleted, about 600 hook lines replaced by ~120, and the per-task
   logging removed from the three stage references.

Rejected:

- **An event log with replay.** That is the deleted `.kit/changesets` layer this repository already
  paid for once (ADR 0001), and it reintroduces a second source of truth.
- **State in Dolt, SQLite or a service.** Beads moved from git-tracked JSONL to Dolt and its own
  users now report three checkouts of one repository disagreeing (beads issue #3135). Markdown
  authority is this repository's most expensive decision and it stays.
- **A file per session.** It removes conflicts by multiplying files and forces the guard to
  special-case a compaction step.
- **Putting the lifecycle in `zhrn`.** `README.md:1` states the binary does not run the lifecycle;
  the write path belongs to the skill that owns it.

## Consequences

- A five-phase plan is five `gate` calls plus one `complete`: no write per task, no rewrite per
  check. Measured projection over the same 23 plans: 84 writes and about 0.4 MB rewritten, 4.1x fewer
  writes and 19x fewer bytes.
- Closing a plan no longer needs its own pull request, and plan-only commits can leave the full
  check set through `paths-ignore`.
- Two clones reconcile a plan without a human, which is the case that currently breaks: one laptop
  returning after a week.
- Costs. The format is consumer-visible, so `zhrn update` must migrate an active plan and the
  reader must accept both shapes for one release. The merge driver has to be installed per clone;
  without it a plan merges as text and conflicts loudly rather than silently. An old hook meeting a
  new file has to be handled by the release note, because the installed hook is byte-frozen.
- Kill condition: revert if, after one release, plan merges conflict in more than 1 in 50 merges, or
  a consumer repository cannot validate a plan without `bun` on `PATH`.

## Authority

- Measurement over `.monows/plans/completed/` at commit `811a0f0`: 23 plans, 61 phases, 274 Log
  entries, 74 Validation entries, 622,204 bytes of documents, 16,950-byte median, 209-byte block.
- `docs/research/2026-12-04-plan-write-amplification.md` — the per-plan table, the script that
  reproduces it, and the assumptions this record relies on.
- `skills/stages/work/scripts/plan-step.ts:1`, `skills/stages/work/scripts/plan-step.sh:1` and
  `scripts/install-git-hooks.sh:1` — the write path and its duplicates. `scripts/plan-turns.py`
  was deleted at `d2406dc` (gates/T1), before this record.
- `docs/decisions/0001-markdown-as-source-of-truth.md:1` — the deleted changeset layer and the
  markdown-authority rule this record keeps.
- `docs/decisions/0012-five-section-plan-and-update-migration.md:1` — the current five-section
  format, its compaction rule and the frozen guard core.
- arXiv 2602.11988, *Evaluating AGENTS.md* — 138 tasks, no success gain, over 20% more inference
  cost from context files.
- Owner decisions of 2026-12-04: architecture change accepted; no second binary and no new command
  group; scope "all three rollout steps"; deliverable is this record plus
  `docs/specs/plan-state-block.md`.
