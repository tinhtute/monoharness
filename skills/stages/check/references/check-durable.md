# Playbook: check (durable gate and full)
Loaded by [check.md](check.md) step 2 for `gate`/`full`; numbering follows it.
## Preflight
2. **Read-only preflight** — run `zhrn plan next`, adding `--plan <slug>` when several plans are active and the request names one; if the request names no plan and several are active, list them and stop. Read only the selected phase and `## Current State and Next Action`, re-reading after any compaction; both must read `in-progress`. On Claude Code in Code Mode (`REPL` and `Poll` tools) or on pi in codemode (the `codemode` tool), read the plan once and return those two sections in one script, filtered to them; otherwise read them by section. A missing or ambiguous phase, any other status (including unstarted, `checked`, or `done`), or a conflict → stop before checks or writes and report the exact mismatch. Never change phase status to pass preflight.

## Owned Plan State
Only gate/full may append to `## Validation` and update the phase `status:` line and `## Current State and Next Action`. `## Log` is the sole task execution-status source.

Steps 10 and 11 use `zhrn plan`; this reference is read once per session, not per transition. Before each transition run `zhrn plan next` (add `--plan <slug>` only when several plans are active); its output is the next action. With it, step 8 drafts the entry and step 10's call records the verdict.

- **Exit 0** — the verb ran and wrote its one line.
- **Exit 1** — a refusal, printed as `refused: <field>: <rule>; next: <command>` → run the `next:` command or stop and report it; never hand-edit the plan's frontmatter block.
- **Exit 2** — a usage error → fix the call.
- **Exit 3** — an internal or git error → stop and report it.
- **`zhrn` not on PATH** (or `zhrn plan --help` exits non-zero) → report the missing dependency and stop; no hand-written fallback.

## Durable Steps
4. **Plan alignment** — diff vs Goal, phase surfaces, task checks, Log `decision`s; missing planned proof is a finding. Judge each requirement the phase `goal:` names against its `acceptance:` (else its text) and record it in the entry's `requirements:` line as `met`, `not met`, or `partial (→ <phase>)` when a later phase also names it. `not met` is a material plan contradiction; `partial` is not a finding. `full` on the final phase also judges the Goal's `success_signal:`. Record `rollback_point:`.
8. **Draft evidence** — read [check-validation.md](check-validation.md), then write the entry in that format to a file for step 10. Cite only captured output. REQUEST_CHANGES entries may cite deliberately failing commands.
9. **Declare enforcement** — no verifier runs here. The repository's pre-commit hook is the sole proof guarantee where installed (`bash scripts/install-git-hooks.sh --force`); without it → `enforcement: local-only`. Never assert enforcement the repository does not have.
10. **Sync plan state** — append the entry from step 8 to `## Validation` (body text; no verb parses it), then one call, `zhrn plan gate <phase> --verdict … --mode … --judge … --judge-model … [--sha …]` (`zhrn plan --help`), appends the verdict line to the block:
    - `APPROVED`/`APPROVE_WITH_REQUESTS` → `zhrn plan status` shows the phase `done`; record a blocker in Current State only if one still holds; route to `handoff` or `git` (final phase after `full` → closing `handoff`).
    - `REQUEST_CHANGES` → the phase stays open; record the findings as blockers in Current State and route to `work`.
11. **Verify** — the call's exit code and printed state stand in for a re-read: statuses must match the verdict you gave; run `zhrn plan status` only if the output is missing. `check` never runs `zhrn plan close`.
