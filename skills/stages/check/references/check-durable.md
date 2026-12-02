# Playbook: check (durable gate and full)

Loaded by [check.md](check.md) step 2 for `gate`/`full`; numbering follows it.

## Preflight

2. **Read-only preflight** — count every non-empty markdown plan under `.monows/plans/active/` before matching the requested initiative. Require exactly one active plan in total, matching the request; IF several → list them and stop even when only one matches the request. Read only its selected phase and `## Current State and Next Action`, re-reading after any compaction; both must read `in-progress`. On Claude Code in Code Mode (`REPL` and `Poll` tools) or on pi in codemode (the `codemode` tool), read the plan once and return those two sections in one script, filtered to them; otherwise read them by section. A missing or ambiguous phase, any other status (including unstarted, `checked`, or `done`), or a conflict → stop before checks or writes and report the exact mismatch. Never change phase status to pass preflight.

## Owned Plan State

Only gate/full may append to `## Validation` and update the phase `status:` line and `## Current State and Next Action`. `## Log` is the sole task execution-status source.

Steps 10 and 11 use the work skill's `scripts/plan-step.sh` — a TypeScript port, `scripts/plan-step.ts` run with `bun`, ships beside it and is preferred when `bun` is on PATH and `scripts/plan-step.ts` exists, with identical arguments and output: its path from the host's skill metadata, else `../../work/scripts/plan-step.sh` from this file's directory, IF that file exists. Resolve it to a full path before testing it: the `../../` form is relative to this file's directory, not the working directory. Run it from the repository root with `<plan>` relative to the root; `…/plan-step.sh` below stands for the resolved path, swapped for `…/plan-step.ts` under `bun`. With it, step 8 drafts the entry and step 10's call appends it.

- **Exit 0** — written and read back.
- **Exit 1** — a refusal or a read-back mismatch that left the plan unchanged → stop and report it; never hand-edit around it.
- **Exit 2** — a usage error → fix the call.
- **Not found** — only IF `test -f` on the resolved path fails; an exit 127 or "No such file" from a relative call is a wrong path, never "not found".
- **Only IF the file is not found**, the same condition as the bullet above — step 10 appends the entry and makes its edits by hand in one write that prints Current State, the phase `status:` lines and the Validation tail in the same call; its entry's `proof_gaps:` names `plan-step.sh not found at <path>`, which is not a proof class and does not block the verdict.

## Durable Steps

4. **Plan alignment** — diff vs Goal, phase surfaces, task checks, Log `decision`s; missing planned proof is a finding. Judge each requirement the phase `goal:` names against its `acceptance:` (else its text) and record it in the entry's `requirements:` line as `met`, `not met`, or `partial (→ <phase>)` when a later phase also names it. `not met` is a material plan contradiction; `partial` is not a finding. `full` on the final phase also judges the Goal's `success_signal:`. Record `rollback_point:`.
8. **Draft evidence** — read [check-validation.md](check-validation.md), then write the entry in that format to a file for step 10. Cite only captured output. REQUEST_CHANGES entries may cite deliberately failing commands.
9. **Declare enforcement** — no verifier runs here. The repository's pre-commit hook is the sole proof guarantee where installed (`bash scripts/install-git-hooks.sh --force`); without it → `enforcement: local-only`. Never assert enforcement the repository does not have.
10. **Sync plan state** — one call, `bun …/plan-step.ts gate <phase> --entry <entry-file> --blockers <b> --next <action> <plan>` (or `bash …/plan-step.sh gate <phase> --entry <entry-file> --blockers <b> --next <action> <plan>` when `bun` or `plan-step.ts` is unavailable), appends step 8's entry and syncs the statuses:
    - `APPROVED`/`APPROVE_WITH_REQUESTS` → set the phase status and Current State lifecycle status to `checked`; `--blockers none` unless a blocker still holds; route to `handoff` or `git` (final phase after `full` → closing `handoff`).
    - `REQUEST_CHANGES` → keep the phase and Current State lifecycle status `in-progress`, record findings as blockers (`--blockers` is required), route to `work`.
11. **Verify** — the call's exit code and printed state stand in for a re-read: statuses must match what you wrote, and Current State must agree with the Validation tail. `check` never marks a phase `done`.
