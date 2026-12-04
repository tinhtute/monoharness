# 0025 — Rename zharness to zhrn

## Status

Accepted, 2026-12-04. Owner decisions of 2026-12-04 recorded in [rename-zhrn](../../.monows/plans/active/rename-zhrn.md): name `zhrn`; scope "everything + migration"; compatibility "hard cut"; history "rewrite too".

## Context

The CLI, its package, release assets, installer, environment variables, consumer state directory and every document used the name `zharness`. The owner chose the short binary name `zhrn` and asked for the rename to cover everything, including a migration path for repositories installed by `zharness` v0.40.x. The change is breaking before 1.0, so it ships as v0.41.0.

## Decision

1. **Hard cut, no shim.** The binary is `zhrn`. No `zharness` command is installed or kept as an alias. `ZHARNESS_*` environment variables are never read; every one became `ZHRN_*`.
2. **Consumer migration.** `zhrn update` on a repository installed by `zharness` moves `.zharness/` to `.zhrn/` in one transaction. It also renames the `AGENTS.md` block markers, the `.gitignore` marker set, the manifest key and the repository registry, and it moves the legacy registry on first run. `zhrn uninstall` on a legacy layout leaves the tree clean.
3. **Refusal when both directories hold state.** When `.zharness/` and `.zhrn/` both hold state, `update` writes nothing and refuses. A `.zhrn/` left by a rolled-back migration (it holds no file outside `recovery/`) is residue and does not count, so the next `update` migrates from `.zharness/`.
4. **One-release guard bridge.** The guard scripts accept either core prefix during v0.41 so a base-revision core from before the rename and a head revision after it can run together (hook-guard.sh, pr-guards.sh, install-git-hooks.sh). Every bridge line carries the marker `BRIDGE-zhrn-0.41`. The bridge is removed by hand before the v0.41.0 tag is cut.
5. **History is rewritten, releases are not.** Documents, including ADRs, audits, research and past CHANGELOG sections, now say `zhrn`. Published releases up to `cli/v0.40.1` keep the title "zharness X.Y.Z" and the assets `zharness_<os>_<arch>.tar.gz`; they are immutable. Git history keeps the old names. `scripts/install-zhrn.sh` selects only `zhrn ` releases and refuses a pinned pre-rename tag with a message naming the rename.
6. **Paths that keep legacy names.** These name `zharness` on purpose:
   - `cli/src/installer/legacy.ts` and `cli/tests/unit/installer/legacy.test.ts`;
   - `scripts/install-zhrn.sh` and `scripts/ci/test-install-zhrn.sh` (the pre-rename tag refusal);
   - `scripts/reinstall-all.sh` and `scripts/ci/test-reinstall-all.sh` (the retired-binary check);
   - `scripts/ci/test-rust-migration.sh` (it downloads a published pre-rename release);
   - the `git show` paths of the v0.15 plans at `3bab3c0`;
   - `.monows/plans/completed/`, which is append-only.

   This ADR and the 0.41.0 CHANGELOG entry also say `zharness`.

Rejected alternatives:

- **A `zharness` shim or alias.** Rejected by the owner: a second name keeps both alive, an old binary run on a migrated repository would recreate `.zharness/`, and the shim would need its own removal date.
- **Hard rename of the guard functions without the bridge.** Rejected: the guard scripts call functions by name in the base-revision core and the shared pre-commit wrapper compares itself with the worktree installer, so a hard cut fails the rename PR's own `hook-guard` check. The bridge costs one release.

## Consequences

Consumers upgrade in two steps: install `zhrn`, then run `zhrn update` in each repository. `reinstall-all.sh` trashes a retired `zharness` binary on PATH only when its `--version` prints `zharness version`.

Costs and risks:

- Anything outside this repository that still calls `zharness` or reads `ZHARNESS_*` stops working with no fallback.
- Old releases and their asset names no longer match the docs; this ADR is the pointer.
- The bridge is a temporary mixed-name state; the release phase must remove it and add a test pinning the `update` refusal on an edited legacy block.
- Until v0.41.0 is published, `reinstall-all.sh --verify` fails closed on its CLI row.

## Authority

Owner decisions 2026-12-04 and the Log of [rename-zhrn](../../.monows/plans/active/rename-zhrn.md), including the bridge decision (owner chose "Bridge 1 release") and the independent verifier's review. Implementation: `cli/src/installer/legacy.ts`, `scripts/install-zhrn.sh`, `scripts/reinstall-all.sh`. Related: [0023](0023-typescript-bun-rewrite.md).
