# Documentation

Start here. Current architecture and operating guidance live under `docs/`; point-in-time evidence is labeled as research or audit history instead of pretending to be current.

## Where to go

| You want to | Read |
|---|---|
| Understand how the harness works | [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) |
| Know why something is built the way it is | [`docs/decisions/README.md`](decisions/README.md) |
| Run a workflow stage | [`.monows/WORKFLOW.md`](../.monows/WORKFLOW.md), then the installed skill it names |
| Adopt the harness on an existing project | [`docs/guides/skill-procedure-migration.md`](guides/skill-procedure-migration.md) |
| Write or edit a skill or a rule | [`docs/guides/prompt-engineering-principles.md`](guides/prompt-engineering-principles.md) |
| Turn an accepted rule into executable validation | [`docs/guides/patterns/encoding-invariants.md`](guides/patterns/encoding-invariants.md) |
| Understand repository and registry boundaries | [`docs/guides/workspace-boundaries.md`](guides/workspace-boundaries.md) |
| Read outside evidence and local investigations | [`docs/research/`](research/) |
| Read point-in-time audits of this repository | [`docs/audits/`](audits/) |
| See what is being built right now | the plans under [`.monows/plans/active/`](../.monows/plans/active/) — empty means nothing is in flight |
| See what was built before | [`docs/decisions/`](decisions/) for durable decisions and [`.monows/plans/completed/`](../.monows/plans/completed/) for completed run logs |
| Look up a CLI command, flag, or table | [`cli/docs/CONTRACT.md`](../cli/docs/CONTRACT.md) |

## Ownership

Three classes, and the class determines who is allowed to edit the file.

- **managed** — shipped in the installer's embedded doc set (`cli/docs/embedded/`) and hash-tracked under `.zhrn/base/` in consumer repositories. Edit the embedded source and cut a release. `.monows/WORKFLOW.md` is a pure mirror: the updater always overwrites it with upstream bytes. `.monows/PROJECT.md` is written only when absent and then belongs to the project.
- **authored** — written by hand, never embedded, never regenerated. Semantic correctness belongs to the author and the review process.
- **scaffold-once** — written by the installer only when absent, then owned by the consumer. The binary never refreshes, overwrites, or deletes one.

| Path | Class | Notes |
|---|---|---|
| `.monows/WORKFLOW.md` | managed | stage router; names the installed skill to resolve |
| `.monows/PROJECT.md` | authored here; scaffold-once in consumers | project identity and gate commands |
| `.monows/plans/` | authored | initiative records; `active/` is live work and `completed/` is history |
| `docs/README.md` | authored | this page |
| `docs/ARCHITECTURE.md` | authored | how the current system works |
| `docs/decisions/` | authored | numbered ADRs, an index, and `templates/decision.md` |
| `docs/specs/` | authored | implementation contracts: one spec for a decision that needs a grammar, a command surface, tests and acceptance criteria |
| `docs/guides/` | authored | current adoption, authoring, boundary, and invariant-encoding guidance |
| `docs/audits/2026-12-02-zhrn-ts-bun-acceptance.md` | authored | completed TypeScript/Bun acceptance matrix retained as migration evidence |
| `docs/research/` | authored | external evidence and read-only investigations; not current architecture |
| `docs/audits/` | authored | point-in-time internal audits; evidence records, not current architecture |

An existing path under `docs/` that is missing from this table is a defect in this table.

## Not under `docs/`

| Path | What it is |
|---|---|
| `cli/` | TypeScript/Bun implementation of `zhrn`; `cli/docs/embedded/` holds the managed doc set |
| `skills/` | independently installable agent skills; each has its own `SKILL.md` |
| `agents/` | harness agent definitions; `models.json` at the root is their model policy |
| `evals/` | evaluation harnesses and labeled fixtures |
| `scripts/` | installers, workflow helpers, and CI fixture gates |
| `site/` | hand-authored public site; it must be updated explicitly when architecture or commands change |
| `.zhrn/` | per-machine installer bookkeeping and scratch; gitignored |
