# zhrn TypeScript/Bun migration acceptance

Completed acceptance record for [ADR 0023](../decisions/0023-typescript-bun-rewrite.md). The cutover landed in PR #340; this file is retained as migration evidence, not as a current implementation plan. For the current command contract read [`cli/docs/CONTRACT.md`](../../cli/docs/CONTRACT.md).

## Invariants

These must hold in every implementation PR:

1. `zhrn` exposes exactly `install`, `update`, and `uninstall` plus root-level version/help behavior already in the contract.
2. No orchestrator, lifecycle router, task database, background runtime, hosted state, or network use inside the binary.
3. `--check` is read-only. `--all` does not mutate outside the registry behavior described by the contract.
4. Unknown or consumer-owned bytes are never deleted or overwritten.
5. A repository already managed by the Rust implementation remains safe to update and uninstall.
6. Generated runtime/packaging output is reproducible; a deterministic double-build byte-compares clean.
7. Release assets are verified against published checksums before extraction or installation.

## Resulting shape

```text
cli/                    # TypeScript/Bun implementation after cutover
  src/
    cli.ts              # argv parsing and route dispatch
    routes.ts           # verb metadata: mutation scope, network policy, output mode
    installer/          # install/update/uninstall/registry/retirement/ownership
    projection/         # managed document projection and merge policies
    transaction/        # operation plans, atomic writes, rollback, locks
  scripts/
    package.ts          # deterministic package check
    release.ts          # compile/package/smoke release binaries
  tests/
    unit/
    integration/
```

The cutover moved the TypeScript implementation into `cli/` and removed the Rust implementation.

## Route metadata acceptance

Every command route must declare at least:

- `name`: public verb name;
- `mutationScope`: `none`, `project`, or `registry-read`;
- `networkPolicy`: always `forbidden` for the binary;
- `projectRequirement`: whether a git project root is required;
- `outputModes`: human output first; machine output only if explicitly added by contract;
- `visibility`: public/internal.

A test must fail if an undeclared command is registered or if any route permits network access.

## Filesystem transaction acceptance

The transaction layer must provide:

- root-confined normalized paths;
- rejection of `..` and absolute-path escapes;
- symlink traversal refusal inside managed paths;
- expected-content or expected-absent hashes before mutation;
- temp-file-plus-rename writes where the filesystem permits;
- validation of the whole operation plan before the first mutation;
- rollback of completed operations when possible;
- durable recovery evidence when rollback cannot complete;
- a lock or equivalent serialization for concurrent mutation of one repository.

Required negative fixtures:

| Fixture | Expected result |
|---|---|
| managed path escapes repo root | reject before mutation |
| managed path traverses symlink outside root | reject before mutation |
| expected hash mismatch | reject before mutation |
| failure injected after first write | rollback or named recovery evidence |
| concurrent mutation attempt | second writer fails or waits without corrupting state |

## Ownership and migration acceptance

The implementation must read or migrate the Rust-era `base/` state (under the pre-0.41 state directory; see ADR 0025) safely. Required behavior:

| Scenario | Expected result |
|---|---|
| clean Rust-managed install | TS `update` and `uninstall` operate normally |
| consumer edited a managed file | edit is preserved or reported according to the contract; never silently overwritten |
| unknown ownership | file is kept and reported |
| preexisting file captured by Rust install | uninstall restores the captured original when the proof chain is intact |
| corrupt manifest or ownership ledger | fail closed before mutation with recovery instructions |
| legacy managed copy eligible for retirement | retirement preserves consumer recovery data |

Merge policies must be explicit data, at minimum `whole-file`, `managed-block`, and `keep-unknown`. A policy may not infer ownership from path alone.

## Verb acceptance matrix

| Behavior | Acceptance proof |
|---|---|
| `install` on empty throwaway repo | managed files created, base/ownership recorded, brownfield report deterministic, exit 0 |
| repeated `install` | idempotent within the contract; no duplicate blocks or ownership rows |
| `install` on brownfield repo | preexisting consumer files preserved and reported |
| failed `install` | no partial unmanaged mutation; rollback/recovery evidence present |
| `update` on clean repo | refreshes only files permitted by policy; deterministic result |
| `update --check` | read-only, exit non-zero on drift, zero when clean |
| `update --check --all` | reads registry inventory without mutating consumer repos |
| edited AGENTS managed block | update refuses with actionable diff unless an explicit force path is contractually allowed |
| legacy retirement | only recorded/proven bytes retired; edited and unknown files retained |
| `uninstall` after clean install | managed files removed and working tree clean in the fixture |
| `uninstall` with preexisting originals | proven originals restored |
| `uninstall` with edited/unknown files | files retained with warning/report |
| migration from Rust-written `base/` state | all rows above pass in the migration fixture |

## Packaging and runtime acceptance

- `bun install` and strict TypeScript checks pass.
- Unit, integration, and fixture tests run with Bun and do not require Rust.
- `package:check` builds twice in independent temporary roots and byte-compares output.
- Generated output is either uncommitted or protected by a parity test if intentionally committed.
- Native binaries are built with Bun compile, without bytecode.
- Binary and copy-runtime paths do not auto-load consumer-controlled `.env` or `bunfig.toml`.
- A fixture repo containing hostile or noisy `.env`/`bunfig.toml` proves runtime isolation.
- Smoke gates cover `--version`, `install`, `update`, `uninstall`, artifact format inspection, and execution without relying on an accidental PATH.

## Release and installer acceptance

Initial targets are the current support set: macOS arm64, Linux amd64, and Linux arm64. Windows or musl expansion is separate unless the owner asks for it here.

The installer must:

1. download the release asset and checksum metadata;
2. verify the asset checksum before extraction or installation;
3. fail closed on missing checksum metadata, a missing asset entry, or checksum mismatch;
4. print the verified version after installation;
5. avoid any network access from the installed `zhrn` binary itself.

Attestation/provenance is optional follow-up hardening. It does not replace checksum verification.

## Completed PR sequence

| PR | Scope | Required gate |
|---|---|---|
| 0 | this ADR/spec and acceptance matrix | docs review only |
| 1 | Bun/TS skeleton, route metadata, deterministic package check | typecheck, unit smoke, package double-build |
| 2 | transaction filesystem core | unit and fault-injection fixtures |
| 3 | ownership/projection/merge-policy migration adapter | ownership matrix fixtures |
| 4 | `install` end-to-end | install fixtures |
| 5 | `update` and `--check` end-to-end | update/drift/retirement fixtures |
| 6 | `uninstall` end-to-end | uninstall/restore/retention fixtures |
| 7 | integration fixtures and CI in parallel with Rust | TS CI green beside Rust CI |
| 8 | release binaries, runtime isolation, smoke gates | artifact smoke |
| 9 | checksum-first installer rewrite | tampered/missing checksum fixtures |
| 10 | cutover and Rust removal | owner review, full CI, release candidate |

This sequence is complete: PR 10 cut over `cli/` to TypeScript/Bun and removed the Rust implementation.

## Explicit exclusions

- no orchestrator, engine, typed directive runtime, or state machine;
- no AI-DLC skill system, plugin system, hook mesh, scopes, or agent roster;
- no expansion of `zhrn` beyond exactly three verbs;
- no lifecycle database or parallel control-plane state;
- no changes to Land/merge authority or playbook behavior.

Those topics belong to issue #329 or a separate ADR.
