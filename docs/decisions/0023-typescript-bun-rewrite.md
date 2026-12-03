# 0023 — Rewrite `zharness` in TypeScript/Bun without changing its installer boundary

## Status

Accepted owner decision, 2026-12-02; implemented through the cutover PR. Decision 6 amended 2026-12-03 (owner, Q25 of post-cutover-hardening). Recorded before implementation under the same owner-requested ADR-first exception as [0015](0015-skill-owned-procedures-and-safe-retirement.md), [0016](0016-lean-workflow-method-latitude.md), [0020](0020-orchestrate-and-autopilot.md), and [0021](0021-consumer-verification-generator.md).

## Context

`zharness` is deliberately installer-only: it registers exactly `install`, `update`, and `uninstall` (`cli/docs/CONTRACT.md:5`-`:12`, `:28`-`:36`). The repository is the system of record; the binary does not run the lifecycle (`README.md:5`-`:10`). Its non-goals still reject a task database, orchestrator, hosted state, network calls, and derived-fact documents (`README.md:67`-`:82`).

Before the cutover, the implementation was a Rust binary embedding the managed doc set at compile time (`cli/docs/CONTRACT.md:14`-`:26`). The owner has decided to move the implementation substrate to TypeScript/Bun. The owner also decided that the rewrite need not preserve the Rust implementation's internal design or byte-for-byte behavior when a cleaner design is better; the compatibility requirement is the public contract and safe treatment of repositories already managed by the Rust binary.

The release installer currently downloads a release archive without verifying the checksum file that the release workflow publishes (`scripts/install-zharness.sh:77`-`:86`). That is a supply-chain gap independent of implementation language.

AI-DLC (`awslabs/aidlc-workflows`) was reviewed as a reference implementation for TypeScript/Bun packaging, transaction filesystem mutation, ownership/projection policy, deterministic packaging checks, runtime environment isolation, and release verification. Its orchestrator, full state machine, hooks, audit runtime, skill system, plugin system, scopes, and agent roster are outside this decision.

## Decision

1. **Rewrite `zharness` in TypeScript/Bun.** The Rust implementation will be removed only after the TypeScript implementation passes the acceptance matrix in [`docs/audits/2026-12-02-zharness-ts-bun-acceptance.md`](../audits/2026-12-02-zharness-ts-bun-acceptance.md).
2. **The product boundary does not change.** The binary remains exactly an installer/updater/uninstaller with the three verbs in `cli/docs/CONTRACT.md:28`-`:36`. This decision does not authorize a lifecycle CLI, orchestrator, task database, plan router, background runtime, hosted state, or network use inside the binary. Any such expansion needs a separate ADR.
3. **Internal parity with Rust is not required.** The rewrite may follow AI-DLC or another standard framework when that is cleaner. Required compatibility is narrower: the public verb/flag contract, the managed-file layout, and safe install/update/uninstall behavior for a repository whose `.zharness/base/` state was written by the Rust implementation.
4. **Filesystem mutation goes through a transaction layer.** Operations are validated before mutation, use expected hashes and root confinement, refuse symlink traversal, write through atomic rename where possible, and preserve rollback or recovery evidence. This strengthens the ownership/recovery direction in [0008](0008-recorded-ownership-and-transactional-recovery.md) and [0011](0011-update-without-three-way-merge.md).
5. **Ownership and merge policy become typed.** Managed docs are classified at least as `whole-file`, `managed-block`, or `keep-unknown`; unknown bytes are retained. The migration must not overwrite consumer bytes merely because the rewrite uses a new implementation.
6. **Native Bun binaries are the primary release channel; copy-runtime is optional.** Builds must not enable Bun bytecode (`--bytecode`): the release ships readable, auditable source, so a reviewer can compare the shipped program with the repository. Reopen this only after the Bun 1.4 bump, and only with a measured startup gain and byte-identical compiled builds; `cli/tests/unit/package.test.ts` fails while `cli/scripts/release.ts` passes `--bytecode`. Builds must also prevent consumer-controlled `.env` or `bunfig.toml` files from being auto-loaded into the harness process.
7. **Installer supply-chain verification is required.** The installer must verify the published checksum for every downloaded asset before extraction or installation and fail closed when checksums are absent or mismatched. Attestation/provenance may be added after the checksum-first flow is stable.
8. **Implementation runs in parallel before cutover.** The initial implementation lived in `cli-ts/` while the Rust crate remained the release implementation. Rust CI and release wiring are removed only in the cutover PR after the TypeScript implementation is green against the acceptance matrix. At cutover `cli-ts/` moves to `cli/` and the Rust crate is removed.

Rejected alternatives:

- **Stay on Rust.** Rejected because the owner chose TypeScript/Bun as the implementation substrate.
- **Require byte parity with Rust.** Rejected by the owner; behavior compatibility is required at the contract and consumer-state boundaries, not inside the implementation.
- **Copy AI-DLC wholesale.** Rejected because its orchestrator/state/audit/skill/plugin systems conflict with the non-goals above and are being brainstormed separately in issue #329.
- **Replace the release implementation immediately.** Rejected; cutover happens only after the new implementation proves install/update/uninstall and migration behavior in fixtures.

## Consequences

This makes the implementation easier to evolve alongside the TypeScript/Bun skill tooling already present in the repository, and it lets the rewrite adopt deterministic packaging, transaction, isolation, and checksum practices without preserving accidental Rust design decisions.

Costs and risks:

- Bun-compiled binaries are expected to be larger than the current Rust binaries; size is no longer the primary optimization target, but release notes should record the regression honestly.
- Bun musl/Alpine artifacts may need system `libgcc` and `libstdc++`; target support must be proven in release smoke tests or documented.
- Consumer-state compatibility is still mandatory even though implementation parity is not. Migration fixtures for Rust-managed repositories are release blockers.
- A transaction layer cannot make every multi-file filesystem operation perfectly atomic. Recovery evidence must therefore remain durable and visible after partial failure.
- Keeping `cli/` and `cli-ts/` in parallel temporarily increased CI cost. The end state must remove one implementation rather than preserve two.
- The rewrite must not become a hidden expansion into orchestration. Issue #329 is the separate brainstorm for AI-DLC orchestrator and skill-system ideas.

## Authority

Decision 6 amended 2026-12-03 (owner, Q25 of post-cutover-hardening): reason and reopen condition recorded; `--bytecode` stays out of `cli/scripts/release.ts`. Owner approval on 2026-12-02 after reviewing the AI-DLC/monoharness adoption analysis: rewrite may follow AI-DLC or a standard framework; checksum verification stays in scope. Current boundaries and installer behavior: `README.md:5`-`:10`, `README.md:67`-`:82`, `cli/docs/CONTRACT.md:5`-`:36`, `docs/ARCHITECTURE.md:21`-`:30`, `docs/ARCHITECTURE.md:47`-`:63`, `scripts/install-zharness.sh:77`-`:86`. Ownership and recovery direction: [0008](0008-recorded-ownership-and-transactional-recovery.md), [0011](0011-update-without-three-way-merge.md), [0015](0015-skill-owned-procedures-and-safe-retirement.md).
