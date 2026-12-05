# Playbook: handoff
A handoff preserves session continuity; it does not imply business acceptance or deployment. Persist resumable state in the active plan's `## Current State and Next Action`, close every cleanly checked phase, and at final closure compact the plan and move `.monows/plans/active/{slug}.md` to `.monows/plans/completed/{slug}.md`.
## Owned Plan State
The closing phase's `status:` line (only to `done`), `## Current State and Next Action`, and the step 6 compaction. Preserve every phase/task definition. `## Log` is the sole task execution-status source. Re-read the plan after any compaction.
## Steps
This reference is read once per session, not per transition. Step 5 closes with `zhrn plan`: run `zhrn plan next` first (add `--plan <slug>` only when several plans are active); its output is the next action.

- **Exit 0** — the verb ran and wrote its one line.
- **Exit 1** — a refusal, printed as `refused: <field>: <rule>; next: <command>` → run the `next:` command or stop and report it; never hand-edit the plan's frontmatter block.
- **Exit 2** — a usage error → fix the call.
- **Exit 3** — an internal or git error → stop and report it.
- **`zhrn` not on PATH** (or `zhrn plan --help` exits non-zero) → report the missing dependency and stop; no hand-written fallback.

1. **Repository state** — `git status --short --branch`, recent `git log`, diff stats.
2. **Plan state** — by section, never the whole file (slice as in `work-full.md` step 1): Current State and the `## Log`/`## Validation` tails. On Claude Code in Code Mode (`REPL` and `Poll` tools) or on pi in codemode (the `codemode` tool), read the plan once and return Current State and the `## Log`/`## Validation` tails in one script, filtered to them; otherwise slice by section. Stop on any status disagreement.
3. **Continuity facts** — done, in progress, blockers with unblock conditions, proof gaps.
4. **Incomplete handoff** — update Current State: honest status, `blockers:`, `open_items:`, one exact next action. The plan stays active.
5. Close every cleanly checked phase:
   - Require: phase `checked`, prior phases `done`, latest Validation `APPROVED`/`APPROVE_WITH_REQUESTS` for this phase's work, and no open blocker or proof gap.
   - There is no per-phase close: the approving `zhrn plan gate <phase>` line already marks the phase `done` (`zhrn plan status` confirms it). `zhrn plan close` takes no phase and closes the whole plan (step 6).
   - IF a dependent phase remains → keep frontmatter `status: active` and the same active path; next action `work full phase {next-slug}`.
6. **Complete the initiative**:
   - Before closing the final phase, require every prior phase to be `done` and the final phase's latest verdict line to carry the mode and judge the plan's lane requires (`check.md` § Lane Matrix): `high-risk` → mode `full` and `judge: independent`; `normal` → mode `gate`, `same-session` allowed. No other path.
   - Only after `zhrn plan status` shows every phase `done`, close the plan with one call, `zhrn plan close` (it follows the plan's lane; its exit code and output confirm it), then set `active_phase: none`, `lifecycle_status: completed`, `blockers: none`, `open_items: none`.
   - **Absorb** — append exactly one `decision` entry: `absorb: none`, or any of `absorb: adr <path>`, `absorb: guard <path>`, `absorb: memory <id>`, each naming an existing artifact. A hard-to-reverse decision or failure class with no ADR or guard → stop and write it first.
   - **Compact** — in `## Log`, drop `start` and `done` entries (and legacy `task_status=` lines); keep `blocked` and `decision` byte-identical. In `## Validation`, keep the last entry per phase byte-identical and drop the rest. The APPEND-ONLY guard accepts these drops only in the commit that moves the plan to `completed/` with `status: completed`, `lifecycle_status: completed` and a new `absorb:` entry, and only for Validation entries whose first line names ``phase `<slug>` ``; any other removal or rewrite is rejected.
   - Set frontmatter `status: completed`, then `git mv .monows/plans/active/{slug}.md .monows/plans/completed/{slug}.md`. Never copy: exactly one file may represent the initiative afterwards. Commit through the hook; it must pass. Cite the ADR or guard, never the completed plan; never delete it in this close.
7. **Verify** — statuses match (after a close, its output is this check, unless a later write followed it), blockers are specific, one exact next action ("continue work" is not one), no secrets, no second continuity markdown.
