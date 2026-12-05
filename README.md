# zhrn

Turn a git repository into a legible, agent-ready workspace.

`zhrn` installs a small repository protocol and a safe updater, and
`zhrn plan` moves a plan through its phases one call per transition. The
repository remains the system of record: product documents, decisions, plans,
code, tests, CI, and runtime evidence define the work. It is not a task
database, story tracker, agent orchestrator, or application runtime. This
repository also ships the SDLC skills and harness agents that read that protocol.

Start with [`AGENTS.md`](AGENTS.md), then [`.monows/WORKFLOW.md`](.monows/WORKFLOW.md).

## Give this to a coding agent

Copy the block into the consumer repository chat when you want the agent to
install, refresh, or work with zhrn.

```text
Work in this git repository. Read https://github.com/tinhtute/zhrn/blob/master/README.md and, once they exist, this repo's AGENTS.md and .monows/WORKFLOW.md. If zhrn is not on PATH or outdated, install/upgrade it with scripts/install-zhrn.sh. Before upgrading, independently install the six workflow skills (brainstorm, to-plan, work, check, handoff, recall) using the skills instructions below. If a required skill or reference is missing, report the dependency and stop workflow execution. If this repo has no .monows/WORKFLOW.md, run zhrn install. If the repo is initialized, has the pre-0.41 .zharness/base, or zhrn install reports drifted files, run zhrn update to refresh WORKFLOW and conservatively retire recorded legacy procedures (edited/unknown files and recovery data are retained; PROJECT.md is never overwritten, and an edited AGENTS.md block makes update refuse with a diff). Plans live only in .monows/plans/ — multi-session or complex work uses exactly one file at .monows/plans/active/{slug}.md, moved to .monows/plans/completed/ upon verified handoff. Small changes need no plan. zhrn manages the doc set (install/update/uninstall) and records plan transitions with zhrn plan; it does not run the lifecycle. Missing AGENTS.md: zhrn install, do not invent the file. Claude Code reads AGENTS.md natively; only if the consumer already has a CLAUDE.md, add the line @AGENTS.md to it.
```

## Install zhrn

Get the binary once per machine (`gh` + `tar`; Linux amd64 or arm64, macOS arm64):

```bash
bash scripts/install-zhrn.sh
zhrn --version
```

From a target repository:

```bash
zhrn install
```

`install` is idempotent. It records upstream hashes, prints a read-only
brownfield report, and exits 0. Use `--root <dir>` when cwd is not the
consumer repo. It writes:

- a compact `AGENTS.md` entrypoint (marked `ZHRN` block only);
- `.monows/WORKFLOW.md`, the stage router;
- a `.monows/PROJECT.md` identity scaffold;
- `.zhrn/base/` for update tracking (a sha256 manifest and the ownership ledger).

It does not write `CLAUDE.md`, skills, git hooks, credentials, a database, or
background processes.

## Maintain an installation

```bash
zhrn update
zhrn update --force
zhrn update --check [--all]
zhrn uninstall
```

`update` always overwrites `.monows/WORKFLOW.md` with the latest bytes and
retires legacy procedures only by recorded hashes and ownership; edited or
uncertain files keep their recovery data. `.monows/PROJECT.md` is written only
when absent. The marked `AGENTS.md` block is replaced between its markers; if it
was edited since zhrn last wrote it, update prints the diff, writes nothing, and
exits non-zero until you move the edit outside the markers or pass `--force`.
A pre-0.41 install moves its `.zharness/` state to `.zhrn/` on the first
`update`. `--check` reports drift without writing (`--all`: every repository
in `~/.config/zhrn/repos`). `uninstall` removes managed files only.

## Install the skills and agents

Install **brainstorm, to-plan, work, check, handoff and recall**; other skills
are optional, except that `grill` requires `in-your-own-words` and `reframe`.
Skills are not part of `zhrn install`; installing over SSH needs local SSH keys:

```bash
npx skills add git@github.com:tinhtute/zhrn.git --list   # list without installing
npx skills add git@github.com:tinhtute/zhrn.git -a claude-code pi -g -y
```

The harness agents (`scout`, `worker`, `engineer`, `verifier`, `architect`)
install from a clone of this repository:

```bash
bash scripts/install-agents.sh
```

The Claude Code setup (global `CLAUDE.md`, rules, settings, statusline) and the
general-purpose skills live in [monoclaudian](https://github.com/tinhtute/monoclaudian):

```bash
git clone https://github.com/tinhtute/monoclaudian ~/monoclaudian && bash ~/monoclaudian/install.sh
```

On this machine, `bash scripts/reinstall-all.sh` pulls `master`, trashes retired
skills, reinstalls the skills, harness agents, git hooks and `zhrn`, and prints a
✓/✗ table comparing every installed file with the checkout (`--verify` prints
only the table).

## Usage

Start a task with `/poteto <task>`. The router matches one playbook in
`skills/poteto`, copies its steps into a todo list, and calls the skill each
step names. A typo does not need a plan; work spanning sessions gets one
`.monows/plans/active/<plan>.md`, moved to `.monows/plans/completed/` after
validation.

![poteto routes a task to one of seventeen playbooks, each a chain of skills](site/assets/workflow.png)

![zhrn installs the doc set and moves plan state; skills are installed separately and read it](site/assets/architecture.png)

Both diagrams are drawn in tldraw offline; their sources are
[`site/assets/workflow.tldraw`](site/assets/workflow.tldraw) and
[`site/assets/architecture.tldraw`](site/assets/architecture.tldraw).

## Versions

Current release: v0.43.0. Since v0.15 the binary has no SQLite and no
task database; `zhrn plan` keeps plan state in the plan's own frontmatter block. Pin `v0.14.x` for the old binary. The CLI contract is
[`cli/docs/CONTRACT.md`](cli/docs/CONTRACT.md).

## Development

See [`AGENTS.md`](AGENTS.md) for the gate commands. Edit workflow procedures in
`skills/stages/<stage>/references/` and the managed router in
`cli/docs/embedded/WORKFLOW.md`, then copy it to `.monows/WORKFLOW.md`.

## License

MIT
