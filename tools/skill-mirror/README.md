# skill-mirror

A local stdio MCP server that serves this repository's skills through the MCP
Skills extension ([SEP-2640](https://modelcontextprotocol.io/seps/2640-skills-extension),
extension id `io.modelcontextprotocol/skills`). It serves every directory that
holds a `SKILL.md` under `skills/stages`, `skills/reason` and `skills/tools`.
The skills.sh install stays the canonical copy; this mirror is optional
([ADR 0024](../../docs/decisions/0024-local-mcp-skill-mirror.md)).

## Run

Needs Bun (the repository pins 1.4.5 in CI) and Claude Code 2.1.331 or later.
Register it for one project at local scope, with `<repo>` the absolute path of
this checkout:

```bash
claude mcp add --scope local monoharness-skills -- bun <repo>/tools/skill-mirror/server.ts
```

Run `/skills` and the served skills are listed as `monoharness-skills:<skill>`,
for example `monoharness-skills:brainstorm`. To remove it, run
`claude mcp remove --scope local monoharness-skills`.

## What it implements

- Newline-delimited JSON-RPC 2.0 on stdin/stdout. Logs go to stderr.
- `initialize` declares `resources: {}` and
  `extensions: {"io.modelcontextprotocol/skills": {}}`. There is no
  `directoryRead`, so `resources/directory/read` is not offered.
- The server speaks the legacy, `initialize`-handshake protocol versions
  (`2025-11-25` and earlier). `server/discover` answers `-32601`, which tells
  a client that supports both eras to fall back to `initialize`.
- `skills/list` and `skills/get` return each skill's `uri`
  (`skill://<name>/SKILL.md`), its frontmatter parsed from YAML unchanged, and a
  complete manifest of its files with a `sha256:<hex>` digest and byte size.
  Dotfiles, `__pycache__` and `node_modules` are left out.
- `resources/list` lists every served file, and `resources/read` returns one file
  by `skill://<name>/<path>`: `text` when the bytes are UTF-8, `blob` otherwise.
- A URI that escapes its skill directory (`..`, empty or absolute segments,
  encoded separators, or a symlink that resolves outside the skill) gets JSON-RPC
  error `-32602`, as does any unknown skill or file. Symlinks that escape are left
  out of the manifest.
- The repository root is resolved from the script's location, and skills are
  re-read on every request, so edits show up without a restart.

## Test

```bash
bash scripts/ci/test-skill-mirror.sh
```

This needs `bun` and `jq`. It checks the handshake, checks that the count and
names match `ls skills/{stages,reason,tools}/*/SKILL.md`, hashes every manifest
file with `sha256sum`/`shasum`, compares two reads byte for byte, and checks that
traversal URIs and symlink escapes in a temporary fixture tree are refused.
