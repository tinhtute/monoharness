# Notice

`playbooks/ship.md` (landing steps), `refactoring.md`, `perf.md`, `babysit.md` and `prototype.md` adapt poteto-mode playbooks from [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude).

`playbooks/hillclimb.md` and `pause.md` adapt poteto-mode playbooks from [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) (v0.15.36, MIT, Copyright 2026 Lauren Tan).

`skills/reason/how` adapts the `how` skill from [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) (v0.15.36, MIT, Copyright 2026 Lauren Tan); the recurrence rule in `skills/stages/retro/references/retro.md` step 3 and the session mining, confidence grades and draft rules in `skills/stages/retro/references/codify.md` adapt its `automate-me` skill (`ce649c0`, v0.15.42); the count thresholds and the artifact table there are ours.

`skills/stages/recall` adapts the `recall` skill from [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) (v0.15.44, `e58dd04`, MIT, Copyright 2026 Lauren Tan); its `state` mode, the transcript path and the `lead (unverified)` rule are ours.

`skills/reason/reframe` (`9e278fe`, v0.15.48) and `skills/reason/in-your-own-words` (`dbf4981`, v0.15.23) copy the body of the `reframe` and `in-your-own-words` skills from [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) unchanged (MIT, Copyright 2026 Lauren Tan); only the frontmatter is ours. It drops upstream's `disable-model-invocation: true` so `grill` can call them, which also lets the model trigger them unasked. They keep their pstack names, so installing pstack beside them collides.

`playbooks/orchestrate.md` and `autopilot.md` adapt poteto-mode playbooks from [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) (v0.15.36, `6b03002`, MIT, Copyright 2026 Lauren Tan).

## Names that differ from pstack

Theirs is [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) v0.15.36. Since is the commit where our current name first appeared. Add a row in the commit that introduces a new divergence.

Kinds:
- `rename`: ours maps to theirs under another name; Why says where the two differ.
- `split`: one of ours maps to two of theirs.
- `homonym`: same name, different concept.
- `rewrite`: same name and concept, our own text.
- `parallel`: our name predates the pstack import; the concepts overlap.

| Ours | Theirs | Kind | Why | Since |
|---|---|---|---|---|
| skill `poteto` | `poteto-mode` | rename | `poteto-mode` would collide when pstack is installed beside it | `375862d` 2026-11-11 |
| playbook `perf` | `perf-issue` | rename | shorter and already unambiguous | `7b48396` 2026-10-23 |
| playbook `ship` | `shipping` | rename | ours lands one PR behind a risk verdict; theirs lands a verified stack bottom-up | `e83c556` 2026-10-23 |
| playbook `pause` | `pause-safely` | rename | shorter | `13b36da` 2026-11-09 |
| playbook `swarm` | skill `swarm` | rewrite | a playbook over `work-swarm.md` that runs on `work full`; theirs is one skill | `5ce7106` 2026-11-13 |
| playbook `autopilot` | `autopilot-full`, `autopilot-stack` | split | one file; the `full` mode decides whether it merges | `f5fdfd7` 2026-11-09 |
| skill `ambition` | `sharpen` | rename | adds lenses and a prompt linter | `0974b3e` 2026-10-30 |
| skill `technical-writing` | `unslop`, `technical-writing` | split | covers only research drafts and changelogs; shares the name of their broader skill, so installing pstack beside it collides | `32b85fe` 2026-11-16 |
| skill `arena` | `arena` | rewrite | six steps on `work-swarm.md`, plus an output template | `96d9318` 2026-10-23 |
| skill `how` | `how` | rewrite | the main agent explains; `scout`s explore only a complex question; theirs spawns an explainer every time | `b3f6075` 2026-11-13 |
| agent `architect` | skill `architect` | homonym | ours challenges a design read-only in one sealed report; theirs sketches types, then implements | `1cace0a` 2026-11-13 |
| skill `retro` | `reflect` | parallel | ours keeps a durable ledger and one gated fix; theirs keeps nothing | `5a25914` 2026-09-25 |
| skill `recall` | `recall` | rewrite | adapted from pstack 0.15.44 (`e58dd04`); adds `recall state`, the Git-and-plan recap that replaced `watzup`, reads Claude Code transcripts, and keeps transcript and source findings `lead (unverified)` until Git confirms them | `0f09ed7` 2026-11-19 |
| skill `handoff` | playbook `pause-safely` | parallel | ours writes the plan's Current State; theirs writes a `wip:` commit and a `/tmp` note | `ab26b38` 2026-05-02 |
