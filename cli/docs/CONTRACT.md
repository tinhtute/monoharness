# zhrn contract — TypeScript/Bun CLI

## What the binary is

`zhrn` is an installer/updater binary. v0.15 deleted the lifecycle
command surface and the derived-database layer from source. v0.24 rewrote
the implementation from Go to Rust; ADR 0023 then moved the implementation
to TypeScript/Bun without changing that surface. The binary registers exactly
three verbs — `install`, `update`, and `uninstall` — as listed below and in
`cli/src/routes.ts`.

The command list in this contract therefore mirrors exactly what
`cli/src/routes.ts` registers, and vice versa.

## How it is built

The TypeScript/Bun implementation lives in `cli/` (`package.json`, `src/`,
`tests/`). The managed doc set is embedded at compile time from
`cli/docs/embedded/` through Bun text imports. `cli/tests/` keeps the
WORKFLOW router byte-identical to its projection at `.monows/WORKFLOW.md` and covers
install/update/uninstall lifecycle fixtures. Procedures belong to the six
independently installed workflow skills; the binary does not install skills.

The version string is compile-time: the release workflow passes the bare
version from the `cli/v...` tag to `cli/scripts/release.ts`, which defines
`process.env.ZHRN_VERSION` in the compiled binary. Native release binaries
are built with `bun build --compile`, without bytecode, and with consumer
`.env` and `bunfig.toml` autoloading disabled.

## Command surface (unchanged since v0.15)

| Verb | Behavior |
|---|---|
| `install` | Projects the managed doc set (WORKFLOW, AGENTS block, PROJECT identity scaffold, ignore entries), records upstream hashes under `.zhrn/base/`, and prints a deterministic read-only brownfield report. Idempotent; exits 0. |
| `update` | Overwrites `WORKFLOW.md`; conservatively retires allowlisted legacy procedures using recorded hashes, ownership and saved originals (ADR 0015); writes `.monows/PROJECT.md` only when absent; replaces the marked `AGENTS.md` block unless its sha256 differs from the one recorded in `.zhrn/base/manifest.json`, in which case it prints the diff, writes nothing, and exits non-zero (`--force` replaces it). `--check [--all]` reports drift read-only and exits 1 on drift. `install`, `update` and `uninstall` migrate a pre-rename (v0.40.x) layout in the same transaction: the old state directory moves to `.zhrn/`, the old AGENTS.md markers, `.gitignore` lines and manifest key are rewritten, and the old registry folds into `$XDG_CONFIG_HOME/zhrn/repos` on the first registry write; when both state directories exist they refuse and write nothing. Other consumer files are untouched; retained retired files stop being active targets (ADRs 0011/0015). |
| `uninstall` | Removes managed files only. A file locally modified beyond both its base and upstream is left in place with a warning; consumer-owned bytes are never deleted (R12). |

Shared flags: `--root <dir>` overrides the target repository (default: git toplevel of the working directory). The root command also registers `-v, --version`, which prints `zhrn version <v>` and exits 0.

## Where the guarantees live now

Fail-closed guarantees live in the repository's **pre-commit hook**, which
reads staged bytes and trusts no marker an agent writes:

1. **Proof re-execution** — a newly added `## Validation` entry whose verdict
   is `APPROVED` or `APPROVE_WITH_REQUESTS` must have every nested proof
   command re-executed by the hook (`sh -c`, 5-minute timeout each, exit 0);
   any failure rejects the commit naming the command and its output tail.
   Proof of a `REQUEST_CHANGES` entry is never re-executed.
2. **Independent judge (high-risk)** — a newly added entry carrying a
   same-session judge declaration into a plan whose frontmatter sets
   `lane: high-risk` is rejected; lane is read from plan frontmatter directly.
3. **Independent judge (full)** — a newly added Validation entry whose first
   line declares `mode: full` and which also carries a same-session judge is
   rejected, on every lane.
4. **At most one active plan** — more than one non-empty file under
   `.monows/plans/active/` is rejected; zero is a valid idle state.

Handoff absorb is playbook protocol, not a hook: close cannot `git mv`
without an `absorb:` line. Missing absorb is not a commit rejection.

These guards are implemented once in `scripts/install-git-hooks.sh` between
the `# ZGUARD-CORE-BEGIN` / `# ZGUARD-CORE-END` markers; the local hook and
the CI job both extract that block verbatim, so neither can drift from the
other. `.github/workflows/cli-ci.yml` re-runs them against pushed commits,
covering anyone who bypasses local hooks.

Tool allow/deny is the **host** agent runtime (Claude/Pi/Codex), not this
binary. Default shape the host should own: READ files allowed; RUN TESTS
inside a sandbox; WRITE inside the workspace; NETWORK scoped by task;
DEPLOY and DELETE DATA require approval. zhrn authorizes only
managed-doc `install`/`update`/`uninstall` and, via the hook, commits of
clean Validation entries.

Repository scripts:

- `scripts/install-git-hooks.sh` — installs the hooks (also embeds the guard core)
- `scripts/workflow/record-check.sh` — optional convenience runner for proof commands;
  it holds no guarantee
- `scripts/workflow/plan-slice.sh` — optional plan-section reader; holds no guarantee

## What carries the state

Git-committed markdown alone: plans under `.monows/plans/{active,completed}/*.md`
with Goal, Phases and Verification, append-only Log and Validation, and
Current State and Next Action sections; ADRs under
`docs/decisions/`; session memory as plain files under `docs/memory/`
(convention). The twelve canonical procedures live under
`skills/stages/<stage>/references/` and are independently installed into
the host. Consumer data stays in the consumer repository. Retained legacy
files are not a fallback for missing skills.

The previous derived database was an index whose only consumer — the CLI
lifecycle surface deleted above — is gone. What it was, why it was removed,
and where consumers should pin: see the v0.15 section of the root
`CHANGELOG.md`, the archive of record for this removal.

## Skill-owned procedure migration

ADR 0015 removes playbook distribution from the binary. Install the six workflow
skills independently before upgrade. Matching installer-created legacy copies
are removed; proven saved originals are restored. Edited, unknown or conflicting
files retain their recovery records. Failure returns nonzero with retry evidence;
missing base means keep, and corrupt base refuses before writes. The active base
manifest, ownership ledger and original payloads have distinct roles.
See the [migration guide](../../docs/guides/skill-procedure-migration.md)
for snapshots, supported hosts and required consumer verification.

## Historical breaking changes

v0.24 is a breaking release for the CLI's implementation and release
mechanics: help, usage and error text differs from cobra's, releases publish
under the `cli/v...` tag instead of the bare version, and darwin/amd64 is no
longer built (Apple discontinued x86_64 macOS and GitHub is retiring its
Intel runners; Intel Macs run the arm64 binary under Rosetta 2). The three
verbs, their flags, their exit codes, the bytes they write and the
`.zhrn/base/manifest.json` schema are unchanged — a manifest written by
Go v0.23.1 was read, updated and uninstalled by the Rust binary without a
forced reinstall; the current TypeScript/Bun implementation keeps that
Rust-era state compatibility. See the v0.24 section of the root `CHANGELOG.md`.

v0.15 is a breaking release. Consumers should pin the last 0.14.x release to
keep the previous lifecycle binary working; see the v0.15 section of the root
`CHANGELOG.md`.
