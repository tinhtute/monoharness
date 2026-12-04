# Spec — Plan state as one typed block

Implements ADR [0026](../decisions/0026-plan-state-block.md). This file is the implementation contract; the ADR records why.

Status: draft for implementation. Target repo: `tinhtute/monoharness`. Owner: the repository owner.
Supersedes the plan-state parts of ADR 0002 and ADR 0012 (items 3–4); keeps ADR 0001 (markdown stays authoritative).

## 1. Problem, measured

Over the 23 completed plans under `.monows/plans/completed/` (61 phases):

- 274 `## Log` entries and 74 `## Validation` entries survive compaction; each was one whole-file
  rewrite through `plan-step`, each followed by a read-back to prove the write.
- Lower bound 348 whole-file writes and 7.7 MB rewritten to produce 622 KB of documents.
  The bound is low because compaction deletes `start`/`done` entries at close. Method, per-plan
  table and assumptions: `docs/research/2026-12-04-plan-write-amplification.md`.
- Median plan 16.9 KB. A 209-byte state block carries the same machine-readable facts.
- Closing a plan is a `git mv` from `active/` to `completed/`: a rename, hence a commit, hence a
  pull request on a protected branch.
- Write path at `908f3be`: `skills/stages/work/scripts/plan-step.ts` 881 lines, `plan-step.sh` 395,
  and about 600 plan-parsing lines inside `scripts/install-git-hooks.sh` (1,465 lines in the file).
  `scripts/plan-turns.py` and its CI gate were already deleted at `d2406dc` (2026-12-04), before
  this spec.

## 2. Goals

- G1 One write per phase and one per plan close; no write per task.
- G2 Closing a plan is a status change, not a rename; it rides in the delivery PR.
- G3 Two clones, or one laptop returning after a week, merge a plan without conflict.
- G4 An agent learns the next action from one line of output, not from prose.
- G5 The state is checkable by a machine: guard in the hook, validator in CI, both from one schema.

## 3. Non-goals

- No new binary, no new command group in `zhrn`. `zhrn` keeps "does not run the lifecycle".
- No database, no event log, no replay, no second source of truth (ADR 0001 stands).
- No network, no daemon, no hosted state.
- No change to lanes, playbooks, or the review model.

## 4. Decisions

D1 — One line-oriented state block in frontmatter. Parsed by bash and by TypeScript with no YAML
dependency, because the shipped hook must work in a consumer repo where `bun` may be absent.

D2 — The body is prose and is never parsed. Sections: `## Goal`, `## Decisions`, `## Notes`.
`## Log`, `## Validation`, `## Current State and Next Action` are removed from the write path.

D3 — Two transitions per plan: `gate` (records the verdict, marks the phase done) and `complete`
(marks the plan completed). `start` and `done` survive as no-op shims that print the next action,
so installed skills keep working for one release without edits.

D4 — Lifecycle is a field, not a path. No `active/` to `completed/` move. `completed/` may remain as
a read-only archive of plans closed before this change; nothing writes to it.

D5 — Merge is a pure function over two states, installed as a git merge driver. Canonical output
ordering makes it commutative, idempotent and convergent.

D6 — More than one active plan is allowed. The "several → stop" branch is removed; `plan-step`
selects by explicit path, then `ZPLAN_FILE`, then the only file present.

D7 — The guard is one rule list, implemented twice from one table: `plan-step guard` in TypeScript
for CI and pre-commit, and an awk reader in the hook for repos without `bun`. Both run the same
fixtures; divergence fails CI.

D8 — Deleting the duplicate paths is part of the work, not a follow-up: `plan-step.sh`, the hook's
plan parser, and the compaction procedure. The turn counter `scripts/plan-turns.py` is already gone
(`d2406dc`), so the write path is two readers instead of three.

## 5. File format

```
---
plan: booking-v2
lane: normal
status: active
updated: 2026-12-04T09:12:44Z
phases:
  p1-schema done
  p2-api done
  p3-ui planned
validation:
  p1-schema APPROVED 4f2a1c9
  p2-api APPROVE_WITH_REQUESTS 8b1d003
next: wire retry into the new client
blockers: none
---
## Goal
- Replace the booking flow without changing the public API.
```

Grammar rules:

- Block opens with `---` on line 1 and closes with `---`; nothing before it.
- Known keys in this order: `plan`, `lane`, `status`, `updated`, `phases`, `validation`, `next`, `blockers`.
- `phases` and `validation` are lists; each item is two spaces of indent then space-separated fields.
- `plan` matches `^[a-z0-9][a-z0-9-]{2,60}$`. `lane` is `tiny|normal|high-risk`.
  `status` is `active|completed|abandoned`. `updated` is ISO-8601 UTC with `Z`.
- A phase slug matches `^[a-z0-9][a-z0-9-]{0,40}$` and is unique. Phase status is `planned|done`.
- A validation line is `<phase> <verdict> <sha>`; verdict is `APPROVED|APPROVE_WITH_REQUESTS`;
  sha is a hex commit prefix of 4–40 characters.
- `next` is one line, 1–200 characters. `blockers` is `none` or one line.
- Values are never quoted; the parser splits a key line on the first `:`.

## 6. Command surface

File: `skills/stages/work/scripts/plan-step.ts` (rewritten in place; same path, same invocation).

| Command | Writes | Behaviour |
|---|---|---|
| `gate <phase> --verdict V --sha S [plan]` | yes | Refuses if the plan is not `active`, V or S invalid, the phase unknown or already done, or an earlier phase is not done. Marks the phase done, appends validation, sets `next`. Prints the next action. |
| `complete <sha> [plan]` | yes | Refuses while a phase is open, `blockers` is not `none`, or no validation carries that sha. Sets `status: completed`, `next: none`. |
| `block <reason> [plan]` | yes | Sets `blockers` to one line. |
| `next [plan]` | no | Prints one line: `nothing: plan completed`, `blocked: ...`, `work <phase>`, or `close: plan-step complete <sha>`. |
| `status [plan]` | no | One line: id, status, `done/total` phases, blockers. |
| `guard [plan]` | no | Runs the rules in §7; exit 1 with one finding per line. |
| `merge [<base>] <ours> <theirs>` | yes (ours) | Merge driver entry point. Accepts two or three positional paths; a three-argument call ignores the base. |
| `start <phase>`, `done <phase> ...`, `close <phase>` | no | Deprecated shims: exit 0, print `no state change; the commit is the record`, print the next action. |

Exit codes: `0` success; `1` refused or guard findings; `2` usage; `3` merge refused because the plan ids differ.
Every refusal names the offending field, the rule, and the next valid action.

## 7. Guard rules

G1 plan id matches the kebab pattern. G2 lane in set. G3 status in set.
G4 phases non-empty, slugs unique, each status in set. G5 every done phase has a validation entry.
G6 every validation phase exists. G7 no unknown top-level key. G8 `completed` implies every phase done.
G9 `next` non-empty. G10 (hook only, needs git) validation is append-only against `HEAD`.

Message format: `plan-state: <rule> <item>: <what to do>`, for example
`plan-state: G5 p1-schema: phase is done but has no validation entry; run plan-step gate p1-schema`.

## 8. Merge

M1 Different `plan` ids → exit 3, no write.
M2 Phases: union by slug; `done` wins over `planned`; order is ours first, then theirs-only slugs in their order.
M3 Validation: union by `(phase, sha)`; output sorted by `(phase, sha)`.
M4 Status: rank `active < abandoned < completed`; the higher rank wins.
M5 `next` and `blockers`: the side with the greater `updated` wins; equal timestamps compare `next`
lexicographically so the result does not depend on argument order.
M6 Output is canonical: both sides produce identical bytes. Properties to test: idempotent,
commutative, convergent, and monotonic (a merge never lowers a phase status).

Installation: `.gitattributes` gets `.monows/plans/active/*.md merge=zplan` (plus
`.monows/plans/completed/*.md`, so an archived plan merged from an old branch also reconciles in one
shot); the clone gets `git config merge.zplan.driver "<path>/plan-step.ts merge %A %B"` (via `bun` or
the shebang). `zhrn install` adds both idempotently; `zhrn uninstall` removes them. Missing driver =
plain text merge, which the guard still accepts but which conflicts loudly; `plan-step status` warns
when the driver is absent.

## 9. Integration, with line budget

Line counts are from `908f3be`.

| Path | Change |
|---|---|
| `skills/stages/work/scripts/plan-step.ts` | rewrite 881 → ≤ 220 lines |
| `skills/stages/work/scripts/plan-step.sh` | delete (395) |
| `scripts/install-git-hooks.sh` | replace the plan parser and its guards (~600) with the block reader plus the append-only check (~120) |
| `scripts/ci/test-guards.sh` | run both parsers over the same fixtures |
| `cli/src/installer/{install,uninstall,manifest}.ts` | write/remove the merge driver and the `.gitattributes` lines |
| `skills/stages/handoff/references/handoff.md` | delete the close, compact and move steps (file is 33 lines) |
| `skills/stages/check/references/check-durable.md` | replace the Validation write with `plan-step gate` (file is 29 lines) |
| `skills/stages/work/references/work-full.md` | delete per-task logging (file is 33 lines) |
| `docs/decisions/0026-plan-state-block.md` | this decision (proposed at the owner's request) |
| `docs/ARCHITECTURE.md`, `README.md` | describe the block; remove "compaction" |

Net: ≈ −1,260 shipped lines, +~190.

## 10. Migration

Release N: reader accepts the five-section plan and the block; writer always writes the block.
`zhrn update` converts an active plan in place — `## Log` entries of kind `decision` move to
`## Decisions`, the last `## Validation` entry per phase becomes a validation line, `Current State`
becomes `next`/`blockers`. Deleted sections survive in git history; nothing is archived to a new path.
Shims in §6 stay for this release.

Release N+1: remove the shims, the five-section reader, and the prose that describes them.

Consumer repos pinned to an older hook keep working; the block reads as prose to them, so their guard
sees no `## Validation` heading and must not fail closed. That case is explicit: an old guard rejects
the new file, so the release notes must say "reinstall the hook before the next plan write".

## 11. Test plan

T1 Roundtrip: `parse(render(x)) === x` over 200 random states.
T2 Lifecycle: `next` advances after each `gate`; `complete` refuses with an open phase, a blocker, or an unknown sha.
T3 Order: `gate` on a later phase refuses and names the earlier one.
T4 Corruption: hand-edit a verdict → `guard` exits 1 with G5.
T5 Merge properties: 500 random pairs, commutative and idempotent, plus convergence of both sides.
T6 Two clones against a bare remote: concurrent `gate` on different phases merges exit 0, both clones byte-identical. Same scenario with the driver unset must conflict.
T7 Hook parity: one fixture set, run through `plan-step guard` and through the awk reader; identical verdicts. This test fails when the two diverge.
T8 Consumer exercise: `zhrn install` rc 0, `zhrn uninstall` rc 0, empty `git status --porcelain`.

## 12. Acceptance criteria

AC1 `bash scripts/ci/test-zhrn-ts.sh` green, including T1–T7.
AC2 T6 passes: merge exit 0 and `cmp` reports identical files.
AC3 A five-phase plan reaches `completed` with five `gate` calls plus one `complete`; no write per task.
AC4 State block ≤ 400 bytes for a plan with ten phases and ten validation entries.
AC5 `plan-step guard` on a hand-edited verdict exits 1 without `bun` on PATH (awk path).
AC6 T8 passes in a scratch clone.
AC7 The benchmark script committed by the change prints writes and bytes per plan and reproduces a ≥4× drop in writes against the measured baseline in `docs/research/2026-12-04-plan-write-amplification.md`.
AC8 No file is renamed when a plan closes: `git status --porcelain` shows a modification, no `R`.

## 13. Rollout

1. Land the format + `gate`/`complete` + guard + driver behind the shims; keep old plans readable.
2. Land the deletions (`plan-step.sh`, the hook's plan parser) with the hook revision bump.
3. Next minor: remove shims and the old reader; update `CHANGELOG` and the release notes with the
   reinstall instruction.

## 14. Risks

R1 Two parsers drift → T7 is the control; a mismatch fails CI, not production.
R2 The driver is missing in a clone → conflict instead of silent loss; `status` warns.
R3 Old hook, new file → old guard fails closed on a valid plan. Mitigation: release note plus a
`zhrn update` that reinstalls hooks.
R4 YAML habits leak into the block (quotes, nesting) → parser rejects them; the guard message names
the line.

Kill condition: revert if, after one release, plan merges conflict in more than 1 in 50 merges, or a
consumer repo cannot validate a plan without `bun` on PATH.

## 15. Out of scope

Playbooks, lanes, review panels, `zhrn` route metadata, the site, the evals, and anything under
the legacy plan history. No change to how work is planned, only to where its state lives.
