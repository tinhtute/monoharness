# Plan I/O turns

Research note for the plan `plan-io-turns`. The question: the harness felt slow where a session updates one plan file step by step, so where does that time go? The method was a transcript measurement on one machine on 2026-11-28, a read of the step text and its pins, and the skills CLI docs. Measured session lines follow in the last section, added separately.

## 1. Summary

- **The cost is turn count, not file size.** A plan turn re-reads about 100k context tokens and takes about 17 s whatever the edit size. Plan turns are at most 21% of generation time and output tokens, an upper bound.
- **The step text asks for many calls.** Taken one call per read and write, one phase costs about 13 plan reads and 11 plan writes. No pinned rule forbids one call that reads several sections or one write that sets several fields.
- **Code Mode already batches plan calls, but its effect per transition is unproven.** It makes 2.46 plan operations per plan turn against 1.05 with it off. The per-transition unit is not yet a reliable comparison.
- **A script reaches a consumer only inside the skill that owns it.** `npx skills add` copies a skill's `scripts/` with it, and nothing else ships a script.
- **A cross-skill lookup can rely on the skill layout.** Every skill sits at `<root>/<name>/`, so `check` and `handoff` can test for the work skill's script beside them and fall back to a hand-made write.
- **History gives no usable before number.** Transcripts on this machine cover 2 of 19 historical phase windows.

## 2. What plan I/O costs today

Sources: transcript measurement on this machine, 2026-11-28 (a scratch script; `Poll` calls excluded).

- **Share of turns.** Of 9,112 model turns in this machine's sessions that touched a plan, 1,068 (11.7%) touch the active plan.
- **Share of time and output.** Those turns take at most 21% of generation time and output tokens. This is an upper bound, because a Code Mode script mixes plan and other work in one turn.
- **Cost per turn.** Each such turn re-reads about 100k context tokens and takes about 17 s whatever the edit size, so the cost is turn count.
- **Runs.** There are 212 runs of two or more consecutive plan turns.
- **Writes.** 376 turns write, most often to `## Current State and Next Action`. This ranking is approximate: it counts regex hits on the call input, and the hits overlap.
- **No-write turns.** The other 692 are no-write turns: first loads, re-reads, and git commands that name the path. They are not all re-reads.
- **Limit: Code Mode.** This metric cannot tell whether Code Mode cuts turns. Plan turns took 36% and 8% of generation time in two sessions with it on, and 26% and 46% with it off.
- **Limit: the before figure.** The metric gives a share of turns. Plan turns per phase, the success signal's before figure, is still unmeasured.

## 3. What each step asks for and what is pinned

Sources: `cli/src/embedded.rs` lines 277 to 338, 365 to 368, 471, 472, 576; `skills/stages/work/references/work-full.md`; `skills/stages/to-plan/references/to-plan.md`; `skills/stages/wayfinder/references/wayfinder.md`; `skills/stages/check/references/check-durable.md`; `skills/stages/handoff/references/handoff.md`; a scout report, 2026-11-28.

- **Steps read.** work-full steps 1, 3, 6, 7, 8; check-durable steps 2, 8, 10, 11; handoff steps 2, 4, 5, 6, 7; recall step 2; wayfinder step 3; to-plan steps 7, 8.
- **Cost of the step text.** Taken one call per read and write, the text costs about 13 plan reads and 11 plan writes to carry one phase from start to close. By stage: work-full 4 and 4, the check-durable gate 3 and 2, the handoff close 6 and 5. This is a scout's count from the step text, not from transcripts.
- **Pins in `cli/src/embedded.rs`.** The pins that touch plan I/O say what to read and which status to hold, never how many calls.
  - work-full: the instruction to slice the active plan file by section, "set that phase's plan status to `in-progress`", and "A `blocked` entry is written immediately".
  - check-durable: "Read only its selected phase and `## Current State and Next Action`" and "re-reading after any compaction".
  - recall: "never the whole file".
- **Steps with no pin on calls.** to-plan step 7 is one write and step 8 one verify, with no read or call rule pinned. Wayfinder step 3 is one line edit with no pin on how it is written.
- **What may merge.** No pinned rule and no step forbids one call that reads several sections or one write that sets several fields. The re-read steps (work-full step 8, check-durable step 11, handoff steps 5 and 7) are not pinned. So each transition can merge into one sectioned read and one write.
- **Two limits stay.** A `blocked` entry is written at once, and a compaction forces a fresh read.

## 4. Code Mode and the unit

Sources: transcript measurement on this machine, 2026-11-28 (scratch scripts); `agents/scout.md` line 7; `agents/verifier.md` line 7; `docs/research/2026-11-23-code-mode-adoption.md` section 2.

- **Firm figure: plan operations per plan turn.** It is 2.46 with Code Mode on against 1.05 with it off. A script does batch plan calls.
- **Candidate unit: plan model turns per logged transition.** It counts every `## Log`-shaped entry or verdict line in a plan-touching call input, written or only quoted. `Poll` and in-script calls are left out.
- **Result on that unit.** 1.83 with Code Mode on (5 sessions, 145 matches, 0.98 to 10.6 per session) against 1.94 and 4.33 in the only two sessions with it off. Both off values are inside the on range.
- **Detector sensitivity.** A stricter detector that needs a literal timestamp gave 2.66 against 9.83, so the figure moves with the detector.
- **Small sample.** Only 7 of 134 main sessions have any match, because the unit does not see map records or Current State edits. Whether Code Mode cuts turns per transition stays unproven.
- **Sub-agents follow their parent session.** Since 2026-11-20, among `scout`, `verifier`, `worker`, `engineer` and `general-purpose` sessions, all 52 under a Code Mode parent called `REPL`, and 47 of 48 under a parent without it did not.
  - The 52 include 8 `scout` and 18 `verifier` sessions. Both agents list `Read, Grep, Glob, Bash` as tools.
  - The Code Mode docs say an agent whose `tools:` list lacks `REPL` does not run in Code Mode. That rule does not hold on this machine. The earlier probe in `docs/research/2026-11-23-code-mode-adoption.md` section 2 saw `scout` with `REPL`, which agrees with this count.

## 5. How a script reaches consumer repositories

Sources: `skills/stages/check/references/check-risk.md` line 7; `skills/stages/retro/references/retro.md` line 18; `cli/docs/CONTRACT.md` lines 76 to 78; `cli/tests/skill_reference_resolution.rs` line 73; `skills/stages/work/references/work-swarm.md` line 64; installed skill directories listed and transcripts searched on this machine, 2026-11-28 (a scratch script); a scout report, 2026-11-28.

- **A script ships inside its skill.** `npx skills add` copies a skill's `scripts/` with it. The installed `check` holds `panel-merge.py` and `risk-facts.sh`, the installed `retro` holds `session-digest.py`, and the installed `work` and `handoff` hold none. A reference calls it as "this skill's `scripts/...`".
- **Repository scripts stay here.** `scripts/workflow/*.sh` stay in this repository, and `cli/docs/CONTRACT.md` calls them optional with no guarantee. `zharness install` ships no script.
- **References stay inside the skill.** `cli/tests/skill_reference_resolution.rs` keeps every reference inside its installed skill.
- **One cross-skill call exists.** `skills/stages/work/references/work-swarm.md` line 64 runs the retro skill's `scripts/session-digest.py`. On this machine 8 shell calls ran it at the installed retro skill's path under `~/.claude/skills/` and returned no error. The match was on the command text and its result, and exit codes were not recorded. Other hosts are unchecked.
- **Three routes when `work`, `check` and `handoff` all need one script.**
  - One copy in each skill's `scripts/`.
  - A repository script with an inline fallback, the form work-full step 1 already uses (`plan-slice.sh` if it exists, else `awk`). Consumers stay on the fallback.
  - One owner skill that the other two call by name, the work-swarm form. It depends on the owner skill being installed and found.

## 6. How check and handoff find the work skill's script

Sources: https://vercel-labs-skills.mintlify.app/guides/installation-methods; https://developers.openai.com/codex/skills.md; `scripts/reinstall-all.sh` lines 95 to 107; `diff -rq` of the two installed roots on this machine, 2026-11-28.

- **Layout.** The skills CLI puts every skill at `<root>/<name>/`. There is a canonical copy under `~/.agents/skills/` (or `.agents/skills/` in a project) and, per agent, a symlink or copy in that agent's own directory. So the work skill sits beside `check` and `handoff` under whichever root the host loaded them from, whenever it was installed.
- **This machine.** `~/.claude/skills/` and `~/.agents/skills/` hold byte-identical copies.
- **Lookup.** A step can run `../work/scripts/<script>` relative to its own skill's base directory if that file exists, and otherwise make the write by hand. The existence test relies on no assumed parent. The shipped wording uses the form ../../work/scripts/plan-step.sh from the reference file's directory (written here as plain text), which is the same file as the ../work/scripts form from the skill's base directory.
- **Consumers without work.** A consumer that installed `check` or `handoff` without `work` lands on the fallback.
- **Host support.** Claude Code names a skill's base directory when it loads it. Codex reads `.agents/skills` and `~/.codex/skills` per its docs; this was not run here.
- **Existing calls state no lookup.** The two cross-skill calls today, `skills/stages/work/references/work-swarm.md` line 64 and `skills/poteto/playbooks/orchestrate.md` line 21, state no lookup.

## 7. Historical windows

Sources: a trial run over the completed plans on this machine, 2026-11-28; the plan's Log entry for the checked-in script `scripts/plan-turns.py`.

Context only. These windows are not a proof and not a before number. A window runs from the first Log entry that names a phase (its `start` entry where one exists) to its first verdict entry.

- **How many windows exist.** 19 of 28 phases with a verdict give a window, and 5 of them start from a `start` entry. Only 2 plans carry any `start` entry.
- **How many have transcripts.** This machine's transcripts hold plan turns for only 2 of the 19 windows. No transcript here covers the other 17.
- **`code-mode`, phase `notes`.** The checked-in script gives 28 main turns and 19 sub-agent turns, over two session families (Code Mode off, then on), with 24 entries gained: 1.96 plan turns per entry. The trial gave 30 and 19.
- **`monows-layout`, phase `repo`.** The checked-in script gives 4 main turns and 1 sub-agent turn, Code Mode off, with 4 entries gained: 1.25 plan turns per entry. The trial gave 4 and 2.
- **Why the trial differed.** The trial's rule was not the checked-in rule.
  - In `code-mode`, 5 main turns name the slug without the plan path. 3 name the plans directory and the bare slug, and 2 name another file whose name starts with the slug.
  - In `monows-layout`, 1 sub-agent hand-back names the directory and the slug apart.
  - The script's path rule drops those 6. Its in-script rule adds 3 main turns in `code-mode`, so 30 - 5 + 3 = 28.
  - No turn sat in the trial's 120 s padding.
- **Another window.** Phase `tooling` of `code-mode` has a window and no plan turn.
- **Why history gives no before number.** 17 of 19 windows have no transcript here, and the 2 that do are one phase each, in mixed Code Mode states. The before number comes from the first phase of the plan itself, run under today's step wording on this machine and repository.
