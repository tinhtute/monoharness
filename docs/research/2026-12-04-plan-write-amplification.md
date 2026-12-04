# Plan write amplification, measured 2026-12-04

Point-in-time evidence for ADR [0026](../decisions/0026-plan-state-block.md) and its spec
[docs/specs/plan-state-block.md](../specs/plan-state-block.md). This is a measurement of the current
design, not a prediction of the next one.

## What was measured

The 23 completed plans under `.monows/plans/completed/` at commit `811a0f0` of
`tinhtute/monoharness`: per-plan byte size, surviving `## Log` entries, `## Validation` entries, and
phase count. Every entry is one whole-file rewrite through
`skills/stages/work/scripts/plan-step.ts:1`, which writes a temporary file, renames it, then reads
the file back to prove the write.

## Method

Run from the repository root with `bun`:

```ts
import { readFileSync, readdirSync } from 'node:fs'
const rows = []
for (const f of readdirSync('.monows/plans/completed')) {
  if (!f.endsWith('.md') || f === 'README.md') continue
  const t = readFileSync('.monows/plans/completed/' + f, 'utf8')
  const cut = (n) => {
    const i = t.indexOf('## ' + n)
    if (i < 0) return ''
    const j = t.indexOf('\n## ', i + 3)
    return t.slice(i, j < 0 ? undefined : j)
  }
  rows.push({
    name: f.replace(/\.md$/, ''),
    bytes: Buffer.byteLength(t),
    log: (cut('Log').match(/^- /gm) || []).length,
    val: (cut('Validation').match(/^- /gm) || []).length,
    ph: (t.match(/^- phase_slug:/gm) || []).length || 1,
  })
}
const sum = (k) => rows.reduce((a, r) => a + r[k], 0)
console.log(rows.length, sum('bytes'), sum('log'), sum('val'), sum('ph'))
```

## Result

| plan | bytes | Log entries | Validation entries | phases | writes (floor) |
|---|---|---|---|---|---|
| code-mode | 42244 | 40 | 3 | 2 | 43 |
| playbooks-to-skills | 55966 | 35 | 5 | 4 | 40 |
| issue-360-followups | 37464 | 35 | 2 | 2 | 37 |
| rename-zhrn | 41595 | 31 | 4 | 3 | 35 |
| supervisor-lead-peer | 35801 | 26 | 3 | 3 | 29 |
| post-cutover-hardening | 100828 | 10 | 9 | 9 | 19 |
| orchestrate-autopilot | 30685 | 5 | 14 | 3 | 19 |
| lean-sdlc-workflow | 50124 | 15 | 3 | 4 | 18 |
| tldraw-mcp | 12745 | 6 | 11 | 1 | 17 |
| split-monoclaudian | 16950 | 13 | 1 | 4 | 14 |
| risk-land | 17139 | 7 | 5 | 3 | 12 |
| repo-restructure | 20626 | 9 | 2 | 3 | 11 |
| outcome-spec | 10238 | 6 | 3 | 3 | 9 |
| verification-wins | 9131 | 7 | 1 | 1 | 8 |
| adopt-reframe-in-your-own-words | 9810 | 7 | 1 | 1 | 8 |
| monows-layout | 8087 | 6 | 1 | 3 | 7 |
| playbook-slim | 5536 | 5 | 1 | 1 | 6 |
| retro-shadow-and-sweep | 5233 | 4 | 1 | 1 | 5 |
| skills-to-monoclaudian | 4671 | 3 | 1 | 1 | 4 |
| pstack-lessons | 7737 | 2 | 1 | 1 | 3 |
| plan-io-turns | 86098 | 1 | 1 | 4 | 2 |
| multi-agent | 8490 | 1 | 1 | 1 | 2 |
| thin-skill-tools | 5006 | 0 | 0 | 3 | 0 |
| **total (23)** | **622204** | **274** | **74** | **61** | **348** |

## Derived figures

- `writes (floor) = Log entries + Validation entries`: each entry is one write. It is a floor,
  because closing a plan deletes `start` and `done` entries (ADR 0012, compaction), so those writes
  are invisible here.
- Bytes rewritten: each write replaces the whole file, and the file grows over its life, so this
  uses the final size times **0.6** as the average size at write time. That factor is an assumption,
  stated so it can be challenged. Result: **7.7 MB rewritten to produce 622 KB of documents**, a 12x
  amplification of the artifact by its own writes.
- Projection of the same plans under the spec's model: one `gate` per phase plus one `complete` per
  plan is **84 writes**; the projected document is 5,256 bytes median with a 209-byte state block,
  giving about **0.4 MB** rewritten under the same growth assumption. That is 4.1x fewer writes and
  19x fewer bytes.

## What this does not measure

- Wall-clock time per transition, or time from "check passed" to "plan closed" inside a real
  session. The claim that closing needs its own pull request comes from the `git mv` rule in ADR 0012
  and branch protection on `master`, not from a stopwatch.
- Token cost. The only external figure used anywhere is arXiv 2602.11988 (138 tasks: context files
  do not raise success and cost over 20% more inference), and it concerns context files, not plans.
- Anything outside this repository: one repository, 23 plans, one author.
- The projection is arithmetic over the old corpus, not a run of the new code. The runnable
  prototype and its tests were scratch work and are not part of this repository.
