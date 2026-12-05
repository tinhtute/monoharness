# plan-corpus fixtures

Captured from commit `811a0f0d2b337800e34e253bbd754b1c0464dbae` (`811a0f0`) by `capture.sh`, so a checkout without git history can replay the archived plans byte-exactly. Do not edit by hand: rerun `bash cli/tests/fixtures/plan-corpus/capture.sh` from the repository root.

## Layout

- `<slug>/` for each replay plan: skills-to-monoclaudian (4 commits), split-monoclaudian (5), post-cutover-hardening (61). Each commit that touched the plan, followed across the `.harness/plans/` and `.monows/plans/` renames with `git log --follow`, is one transition.
  - `000-<sha7>.snapshot`: the plan as of its first commit.
  - `NNN-<sha7>.patch`: the change from snapshot NNN-1 to snapshot NNN, applied with `git apply -p1` to a file named `plan.md`. A zero-byte patch is a commit that only renamed the plan.
  - `manifest.tsv`: index, full commit SHA, path at that commit, bytes, blob id, fixture file.
- `reconstruct.sh [DEST]`: rebuilds every snapshot from the fixtures alone, checks each against its manifest blob id with `git hash-object`, and optionally writes them to DEST.
- `stats.tsv`: one row per archived plan in `.monows/plans/completed/` at the source commit (README.md excluded): plan, bytes, log, validation, phases, commits.
- `capture.sh [OUT]`: regenerates this whole tree (README.md, reconstruct.sh and a copy of itself included).

Snapshots use the `.snapshot` extension so documentation and link checks do not scan them as Markdown.

## Counting rule

- log: lines starting `- ` inside the `## Log` section (the section runs to the next `## ` heading).
- validation: lines starting `- ` inside the `## Validation` section.
- phases: lines starting `- phase_slug:`, or 1 when there are none.
- commits: commits listed by `git log --follow` from the source commit for that plan's path.

Totals: 23 plans, 622204 bytes, 395 Log, 71 Validation, 61 phases, 239 commits (sum of per-plan counts); 210 distinct commits.
