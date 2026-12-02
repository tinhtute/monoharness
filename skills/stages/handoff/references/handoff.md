# Playbook: handoff

A handoff preserves session continuity; it does not imply business acceptance or deployment. Persist resumable state in the active plan's `## Current State and Next Action`, close every cleanly checked phase, and at final closure compact the plan and move `.monows/plans/active/{slug}.md` to `.monows/plans/completed/{slug}.md`.

## Owned Plan State

The closing phase's `status:` line (only to `done`), `## Current State and Next Action`, and the step 6 compaction. Preserve every phase/task definition. `## Log` is the sole task execution-status source. Re-read the plan after any compaction.

## Steps

Step 5 closes with the work skill's `scripts/plan-step.sh` — a TypeScript port, `scripts/plan-step.ts` run with `bun`, ships beside it and is preferred when `bun` is on PATH and `scripts/plan-step.ts` exists, with identical arguments and output: its path from the host's skill metadata, else `../../work/scripts/plan-step.sh` from this file's directory, IF that file exists. Resolve it to a full path before testing it: the `../../` form is relative to this file's directory, not the working directory. Run it from the repository root with `<plan>` relative to the root; `…/plan-step.sh` below stands for the resolved path, swapped for `…/plan-step.ts` under `bun`.

- **Exit 0** — written and read back.
- **Exit 1** — a refusal or a read-back mismatch that left the plan unchanged → stop and report it; never hand-edit around it.
- **Exit 2** — a usage error → fix the call.
- **Not found** — only IF `test -f` on the resolved path fails; an exit 127 or "No such file" from a relative call is a wrong path, never "not found".
- **Only IF the file is not found**, the same condition as the bullet above — make the edit by hand in one write that prints Current State and the phase `status:` lines in the same call, and in that write add `plan-step.sh not found at <path>` to Current State `open_items:`.

1. **Repository state** — `git status --short --branch`, recent `git log`, diff stats.
2. **Plan state** — by section, never the whole file (slice as in `work-full.md` step 1): Current State and the `## Log`/`## Validation` tails. On Claude Code in Code Mode (`REPL` and `Poll` tools) or on pi in codemode (the `codemode` tool), read the plan once and return Current State and the `## Log`/`## Validation` tails in one script, filtered to them; otherwise slice by section. Stop on any status disagreement.
3. **Continuity facts** — done, in progress, blockers with unblock conditions, proof gaps.
4. **Incomplete handoff** — update Current State: honest status, `blockers:`, `open_items:`, one exact next action. The plan stays active.
5. Close every cleanly checked phase:
   - Require: phase `checked`, prior phases `done`, latest Validation `APPROVED`/`APPROVE_WITH_REQUESTS` for this phase's work, and no open blocker or proof gap. One exception: the `plan-step.sh not found at <path>` mark that check-durable's gate records in `proof_gaps:` is not a proof class, does not block the verdict, and never covers another gap beside it.
   - Set the phase and Current State to `done` with one call, `bun …/plan-step.ts close <phase> --next <action> <plan>` (or `bash …/plan-step.sh close <phase> --next <action> <plan>` when `bun` or `plan-step.ts` is unavailable), adding `--blockers none` only when the Require bullet holds but a stale blocker line remains; its exit code and output confirm it. When Current State names another phase, only this phase's `status:` line changes: leave out `--next` and `--blockers`.
   - IF a dependent phase remains → keep frontmatter `status: active` and the same active path; next action `work full phase {next-slug}`.
6. **Complete the initiative**:
   - Before closing the final phase, require every prior phase to be `done` and the final phase's latest Validation entry to carry mode `full` and `judge: independent`. No other path.
   - Close it via step 5. Only after the plan shows every phase `done`, set `active_phase: none`, `lifecycle_status: completed`, `blockers: none`, `open_items: none`.
   - **Absorb** — append exactly one `decision` entry: `absorb: none`, or any of `absorb: adr <path>`, `absorb: guard <path>`, `absorb: memory <id>`, each naming an existing artifact. A hard-to-reverse decision or failure class with no ADR or guard → stop and write it first.
   - **Compact** — in `## Log`, drop `start` and `done` entries (and legacy `task_status=` lines); keep `blocked` and `decision` byte-identical. In `## Validation`, keep the last entry per phase byte-identical and drop the rest. The APPEND-ONLY guard accepts these drops only in the commit that moves the plan to `completed/` with `status: completed`, `lifecycle_status: completed` and a new `absorb:` entry, and only for Validation entries whose first line names ``phase `<slug>` ``; any other removal or rewrite is rejected.
   - Set frontmatter `status: completed`, then `git mv .monows/plans/active/{slug}.md .monows/plans/completed/{slug}.md`. Never copy: exactly one file may represent the initiative afterwards. Commit through the hook; it must pass. Cite the ADR or guard, never the completed plan; never delete it in this close.
7. **Verify** — statuses match (after a close, its output is this check, unless a later write followed it), blockers are specific, one exact next action ("continue work" is not one), no secrets, no second continuity markdown.
