# Workflow Harness — Concept
The lifecycle skill chain (`recall, brainstorm, to-plan, work, check, git, handoff`; `git` lives in `tools/`) is a markdown-first lifecycle. The 6 spine skills are thin triggers that defer to references inside their installed skill directories. This doc locks the mental model.
## 4-Layer Model
- **harness** — gone as a runtime since v0.15. Markdown plus git is the system of record; the archive trail lives in git history (`git show 3bab3c0:docs/plans/completed/` for the pre-prune plans).
- **workflows** — the lifecycle contract itself: `Intent → Plan → Trace → Proof → Handoff/Resume`. Tool-independent; describes what must happen, not how.
- **skills** — the 9 `SKILL.md` files under `skills/stages/`. The 6 spine skills (`brainstorm`, `to-plan`, `work`, `check`, `handoff`, `recall`) route to their own `references/{stage}.md`. Companions resolve within that skill; cross-stage transitions use host metadata and repository data paths use the consumer root. The skill's reference is read once per session; each plan transition then goes through one `zhrn plan` call (`next` first), and `zhrn` also installs and updates the managed doc set.
- **cli** — `zhrn`, the TypeScript/Bun binary with install / update / uninstall for the managed doc set and `plan`, the plan state machine. Plan guards run as `zhrn plan guard` from the git hooks and CI.

## Lifecycle
### Intent → Intake — `brainstorm`
A raw idea, notes, or files enter through `brainstorm`. It classifies the request into a risk lane (tiny / normal / high-risk) persisted in the plan's frontmatter `lane:` field and locks the result into one evolving plan at `.monows/plans/active/{slug}.md`, owning that plan's Goal section. A tiny request creates no plan and goes straight to `work bounded`. The lane lives nowhere else — no separate store exists.
### Story/Plan — `to-plan`
On the high-risk lane, `to-plan` writes the locked plan's Phases and Verification (approach and risks, then phases, waves, tasks, checks) into that same file. A normal plan skips it: `brainstorm lock` writes one phase `main` whose check is the Goal's acceptance commands (ADR 0014).
### Trace — `work`
`work` executes the active phase wave-by-wave, verifying every task, and appends execution state to the plan's append-only Log section.
### Proof — `check`
`check` runs the automated gate, evaluates the required-proof matrix for the plan's lane (tiny/normal/high-risk), and appends a deterministic verdict with nested proof-command sub-bullets to the plan's Validation section; the pre-commit hook re-executes every cited proof itself at commit time and rejects false claims. Missing required proof always fails, naming the missing evidence.
### Handoff/Resume — `handoff`, `recall`
`handoff` updates the plan's Current State and Next Action directly and, on final clean closure, records an `absorb:` line then moves the plan from `.monows/plans/active/{slug}.md` to `.monows/plans/completed/{slug}.md`. `recall` rebuilds working context: `recall state` renders a session-start recap from Git state plus the plan alone; full `recall` adds recent transcripts and connected sources as leads labeled unverified, never written to the plan (ADR 0022).

`git`, `retro`, `hunt`, and `think` sit outside this spine — see mapping table below. `hunt` diagnoses a concrete symptom (and triages issue/PR queues); `think` reasons about a decision and writes nothing, handing a result worth keeping to `brainstorm lock`.
## SDLC Stage Coverage
The workflow chain covers plan → code → verify → commit/PR, and the core lifecycle ends there: at a committed change, or an opened PR when the work calls for one. Deployment, release management, and production monitoring are explicitly **out of scope** for the chain: `check`'s automated gate and manual review end at a clean local verdict — nothing in `work`, `check`, or `git` merges to a release line, ships a build artifact, runs a release, or watches one in production. This is a declared non-goal, not an ambient gap (G1 of the SDLC gap analysis).

"Ship" means one thing in this repository: the optional `poteto` [ship playbook](../poteto/playbooks/ship.md), which lands already-verified PRs and then tags, publishes, or deploys, each step only on the owner's explicit request, except that its land step merges a PR it judged low risk when `AGENTS.md` opts in with `Auto-merge: low-risk`. It is an add-on that composes the skills above by name, not a stage of the chain and not a skill; preparing a branch or PR is `git`, not shipping. A real deploy target still needs its own agreed scope before the playbook grows past tag-and-publish.

A single bounded change needs one branch and one PR (or just a commit). Stack PRs only when a later change depends on an earlier unmerged one, or when the layers are independently reviewable; see the playbook's [Stacked or not](../poteto/playbooks/ship.md#stacked-or-not) section.
## No Version Gate
There is no version gate. The only binary a stage calls is `zhrn plan`, once per plan transition; it checks the plan block, not a version. Each spine skill reads its independently installed references. The host must expose all six workflow skills; a fresh repository clone alone does not supply that dependency. Missing required skills/references stop workflow execution with a dependency report, without a retained-procedure fallback.

The old `preflight` readiness call and its minimum-version documentation gate were deleted in v0.15. What `zhrn` still does — `install` / `update` / `uninstall` — is scaffold the managed docs, fresh-overwriting WORKFLOW.md and conservatively retiring recorded legacy procedures, replacing the hash-guarded AGENTS.md block, and writing PROJECT.md only when absent, which is a setup concern, not a per-stage one.
### Non-spine skills do not stop on a missing binary
`git` owns no plan sections, and `grill` writes nothing until a lock is approved. A missing `zhrn` binary is never a reason to refuse staging, committing, or grilling an intent. The 6 spine skills are the same: markdown plus git is the system of record.
## Thin-Trigger Template
Every one of the 6 spine skills follows this shape, ≤30 rendered lines including frontmatter:

```markdown
---
name: {skill-name}
description: {what the skill does and when to use it — skills.sh discovery and triggering read this line}
---

{Resolve the invocation mode when the stage has one, then} follow [references/{stage}.md](references/{stage}.md) inside this installed skill. Read `.monows/WORKFLOW.md` first if routing is unclear. Resolve cross-stage transitions through host skill metadata and repository data paths from the consumer root. Report a missing required skill or reference and stop; retained legacy procedures are not a fallback. Read the reference once per session, then call `zhrn plan next` before each plan transition; `zhrn` manages repository docs and plan state.

Defer to: {one line naming the skills this stage hands off to or resumes from}
```
## Skill ↔ Plan-Section Mapping
| Skill | Owns | Mechanism |
| :--- | :--- | :--- |
| `brainstorm` | Goal: outcome, success_signal, actors, requirements with `acceptance:`, non-goals (lane in frontmatter); locks a decided `wayfinder` map in place | skill reference + hand-edited markdown |
| `grill` | no plan sections, zero writes | non-spine; `skills/stages/grill/references/grill.md`; requires `in-your-own-words` and `reframe` (`skills/reason/`); hands off to `brainstorm lock` or `wayfinder` |
| `wayfinder` | partial Goal and `## Map` of one active plan until `brainstorm lock` | non-spine; `skills/stages/wayfinder/references/wayfinder.md`; one HITL decision per session |
| `to-plan` | Phases and Verification: approach, risks, tasks with `output:`/`check:`/`stop_if:`, `escalate_when:` on high-risk; every requirement traced to a check | skill reference + hand-edited markdown |
| `work` | Log (append-only); `zhrn plan next` per transition | skill reference + hand-edited markdown |
| `check` | Validation (append-only): proofs, `requirements:` coverage, `rollback_point:`; `zhrn plan gate` | skill reference + nested proof sub-bullets |
| `handoff` | Current State and Next Action, phase closure; `zhrn plan close` | skill reference + absorb line + `git mv` on completion |
| `recall` | console recap | `state`: git + plan reads only; full: also transcripts and connected sources, leads never written to the plan |
| `git` | no plan sections | enrichment optional, never blocking |
| `retro` | no plan sections, except an experiment-mode `.monows/plans/active/harness-improvement-{slug}.md` | non-spine; logic `skills/stages/retro/references/retro.md`, digest `skills/stages/retro/scripts/session-digest.py`, guard mode `skills/stages/retro/references/encoding-invariants.md`, experiment mode `skills/stages/retro/references/harness-improvement.md`, recurrence and new skill/rule/script `skills/stages/retro/references/codify.md`; never blocking on a missing binary |
| `hunt` | no plan sections | non-spine; loop and hypotheses in `skills/reason/hunt/SKILL.md`, fix/sweep `skills/reason/hunt/references/fix.md`, bisect/regression `skills/reason/hunt/references/bisect-regression.md`, triage mode `skills/reason/hunt/references/triage.md`; report-only unless a fix is requested |
| `think` | no plan sections, zero writes | non-spine; lenses `skills/reason/think/references/lenses.md`; hands off to `brainstorm lock`, `to-plan`, or `hunt` |
| `poteto` | no plan sections, zero writes | non-spine entry router; playbooks `skills/poteto/playbooks/*.md` compose the skills above by name |
