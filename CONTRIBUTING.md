# Contributing

Thanks for your interest in contributing.

## Getting set up

List skills without installing anything:

```bash
npx skills add git@github.com:tinhtute/monoharness.git --list
```

To iterate on a skill locally before publishing, point Claude Code at your
local checkout:

```bash
claude-code add-dir /path/to/your/local/skill
```

## Repository layout

- `skills/` — installable agent skills: `poteto/` playbooks plus groups
  `stages/` (lifecycle chain), `reason/` (think, hunt), and `tools/`. Each skill
  directory has a required `SKILL.md` and optional `references/` and `scripts/`
  subdirectories.
- Machine setup (`CLAUDE.md`, `rules/`, `settings.json`, `statusline/`, `install.sh`) lives in the separate repo [monoclaudian](https://github.com/tinhtute/monoclaudian).
- `scripts/` — repository scripts: `install-git-hooks.sh` (pre-commit, pre-push and pre-merge-commit
  guards; run `bash scripts/install-git-hooks.sh --force`), `install-agents.sh` (copies
  `agents/*.md` to `~/.claude/agents/`), and the CI gates under `scripts/ci/`.
- `agents/` — the harness agents `scout`, `worker`, `engineer`, `verifier`, `architect`;
  `models.json` holds their model policy, checked by `scripts/ci/test-agent-models.sh`.
- `cli/` — the TypeScript/Bun CLI (`zharness`) that backs the workflow harness.
- `docs/` — repo-wide reference docs: current architecture and guides,
  decisions, research, and point-in-time audits.

See `AGENTS.md` for the full structure and architecture notes.

## Before you commit

Both gates below must pass — they run automatically as part of the `check`
skill, but you can run them directly:

```bash
# Doc link integrity — fails on broken repo-relative cross-references.
# Exceptions live in .claimignore and each one requires a `# reason`.
bash scripts/ci/verify-doc-links.sh

# TypeScript/Bun CLI typecheck, tests, and deterministic package check.
bash scripts/ci/test-zharness-ts.sh
```

## Writing or editing a skill

- Follow the `skills.sh` standard: YAML frontmatter with `name` and
  `description`, imperative instructions, optional `references/` and
  `scripts/` directories.
- Read `docs/guides/prompt-engineering-principles.md` before writing or editing a
  `SKILL.md`, a rule, or any other agent instruction file. It covers context
  engineering, formatting conventions, and cross-model considerations.
- Run `bash scripts/ci/validate-skill.sh` against new or changed skills if
  applicable.

## Submitting changes

- Use clear, descriptive commit messages.
- Open a pull request describing the change and why it's needed.
- Once the `pr-gates` ruleset is applied, `master` requires `risk-verdict`, `test-weakening`, `pr-guards` and every CI job that reports on every pull request, with no bypass actor. The `owner-reviewed` and `allow-test-weakening` labels, applied only by the owner, are the only overrides. See `AGENTS.md` § Unattended Shipping.
- Do not commit secrets, tokens, or internal configuration — see
  `SECURITY.md` if you find any in the repository's history.
