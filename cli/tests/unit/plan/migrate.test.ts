import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { currentProofSet, parseBlock, proofSetHash, serializeBlock } from '../../../src/plan/block'
import { MigrateError, migrate, migrateReport, planMigration } from '../../../src/plan/migrate'

const CLI = join(import.meta.dir, '../../..')
const CORPUS = join(CLI, 'tests/fixtures/plan-corpus')
const LIVE_PLAN = join(CLI, '../.monows/plans/active/zhrn-plan-state.md')
const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

/** Migrates the bytes and checks the round trip: the block parses, re-serialises to itself, and the rest is the input. */
function roundTrip(bytes: Uint8Array) {
  const original = decode(bytes)
  const migration = planMigration(original)
  const out = encode(migration.text)
  const parsed = parseBlock(migration.text)
  if (!parsed.ok) throw new Error(`migrated block does not parse: ${parsed.field}: ${parsed.rule}`)
  expect(serializeBlock(parsed.block)).toBe(migration.text.slice(0, parsed.end))
  expect(Buffer.from(out.subarray(parsed.end)).equals(Buffer.from(bytes))).toBe(true)
  for (const record of parsed.block.records) {
    if (record.kind === 'v') expect(record.proofHash).toBe(proofSetHash(currentProofSet(parsed.block, record.phase)!))
  }
  return { migration, block: parsed.block }
}

let dest = ''
let snapshots: string[] = []

beforeAll(() => {
  dest = mkdtempSync(join(tmpdir(), 'zhrn-migrate-'))
  const run = spawnSync('bash', [join(CORPUS, 'reconstruct.sh'), dest], { encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`reconstruct.sh failed: ${run.stderr}${run.stdout}`)
  snapshots = readdirSync(dest)
    .flatMap((slug) => readdirSync(join(dest, slug)).map((name) => join(dest, slug, name)))
    .sort()
})

afterAll(() => {
  if (dest !== '') rmSync(dest, { recursive: true, force: true })
})

describe('replay corpus', () => {
  test('every snapshot round-trips byte for byte', () => {
    expect(snapshots.length).toBe(70) // 61 + 4 + 5, per the fixture README
    for (const path of snapshots) {
      try {
        roundTrip(readFileSync(path))
      } catch (error) {
        throw new Error(`${path}: ${String(error)}`)
      }
    }
  })

  test('entries without a verdict are reported, not turned into v lines', () => {
    const noVerdict = snapshots.filter((path) => /(split-monoclaudian\/00[1-4]|skills-to-monoclaudian\/00[1-3])-/.test(path))
    expect(noVerdict.length).toBe(7)
    for (const path of noVerdict) {
      const { migration, block } = roundTrip(readFileSync(path))
      expect(migration.issues.some((issue) => issue.includes('no verdict: field'))).toBe(true)
      expect(block.records.filter((record) => record.kind === 'v')).toEqual([])
    }
  })

  test('a non-command phase-check span is written verbatim (known case: split-monoclaudian docs)', () => {
    const last = snapshots.filter((path) => path.includes('/split-monoclaudian/')).at(-1)!
    const { block } = roundTrip(readFileSync(last))
    expect(currentProofSet(block, 'docs')?.proofs).toEqual(['check full'])
  })

  test('the last post-cutover-hardening snapshot carries one v line per gated phase', () => {
    const last = snapshots.filter((path) => path.includes('/post-cutover-hardening/')).at(-1)!
    const { migration, block } = roundTrip(readFileSync(last))
    expect(block.lane).toBe('high-risk')
    expect(block.records.filter((record) => record.kind === 'v').length).toBe(9)
    expect(migration.issues).toContain('status: completed, but the close SHA is not in the file; no close line')
  })
})

const liveOldShape = existsSync(LIVE_PLAN) && !parseBlock(decode(readFileSync(LIVE_PLAN))).ok

describe('this plan', () => {
  test.skipIf(!liveOldShape)('zhrn-plan-state.md round-trips (skipped once it is migrated or moved)', () => {
    const { block } = roundTrip(readFileSync(LIVE_PLAN))
    expect(block.phases.map((phase) => phase.name)).toEqual(['measure', 'build', 'ship'])
  })
})

const plan = (lane: string, validation: string, log = ''): string =>
  `---
status: active
lane: ${lane}
---
# demo

## Phases and Verification

- phase_slug: \`one\`
  status: done
  - goal: R1 | depends_on: none
  - phase check: \`bash a.sh\` and then \`bash b.sh\`
- phase_slug: \`two\`
  status: planned
  - goal: R2 | depends_on: one, ghost
  - phase check: \`bash c.sh\`

## Log

${log}
## Validation

${validation}
## Current State and Next Action

- next: two
`

const ENTRY = `- 2026-12-05T00:00:00Z — phase \`one\` — verdict: APPROVED — mode: full (lane high-risk)
  - \`bash a.sh --strict\` — rc=0
  - proof_classes: output, unit
  - judge: independent
  - judge_model: claude-fable-5-2
  - judged_sha: ${'a'.repeat(40)}
`

describe('synthetic plans', () => {
  test('builds lane, after, proofs, classes and v lines from the old shape', () => {
    const text = plan('high-risk', ENTRY, `- 2026-12-05T00:00:00Z — one — decision — baseline: ${'b'.repeat(40)} bash a.sh rc=0\n- 2026-12-05T00:00:01Z — one — decision — baseline: ${'b'.repeat(40)} bash b.sh rc=2\n- x — baseline: ${'b'.repeat(40)} bash c.sh rc=3\n`)
    const { migration, block } = roundTrip(encode(text))
    expect(block.base).toEqual({ sha: 'b'.repeat(40), rc: 2 })
    expect(block.phases).toEqual([
      { name: 'one', after: [] },
      { name: 'two', after: ['one'] },
    ])
    expect(currentProofSet(block, 'one')).toMatchObject({ seq: 1, classes: ['output', 'unit'], proofs: ['bash a.sh --strict'] })
    expect(currentProofSet(block, 'two')).toMatchObject({ seq: 1, classes: ['output', 'unit', 'integration'], proofs: ['bash c.sh'] })
    const v = block.records.filter((record) => record.kind === 'v')
    expect(v).toEqual([
      {
        kind: 'v',
        phase: 'one',
        seq: 1,
        verdict: 'APPROVED',
        mode: 'full',
        judge: 'independent',
        judgeModel: 'claude-fable-5-2',
        judgedSha: 'a'.repeat(40),
        proofHash: proofSetHash(currentProofSet(block, 'one')!),
      },
    ])
    expect(migration.issues.some((issue) => issue.includes('depends_on ghost'))).toBe(true)
  })

  test('falls back to phase-check spans and the lane default classes', () => {
    const { block } = roundTrip(encode(plan('normal', '')))
    expect(currentProofSet(block, 'one')).toMatchObject({ classes: ['output', 'unit'], proofs: ['bash a.sh', 'bash b.sh'] })
    expect(block.base).toBeNull()
    expect(migrateReport(plan('normal', ''))).toContain('no baseline: line in ## Log; base left out')
  })

  test('baselines on several SHAs take the last line', () => {
    const log = `- baseline: ${'1'.repeat(40)} bash a.sh rc=4\n- baseline: ${'2'.repeat(40)} bash a.sh rc=0\n`
    expect(roundTrip(encode(plan('tiny', '', log))).block.base).toEqual({ sha: '2'.repeat(40), rc: 0 })
  })

  test('reports entries it cannot turn into a v line and numbers the rest per phase', () => {
    const noJudge = ENTRY.replace('  - judge: independent\n', '')
    const ghost = ENTRY.replace('phase \`one\`', 'phase \`ghost\`')
    const second = ENTRY.replace('verdict: APPROVED', 'verdict: REQUEST_CHANGES')
    const { migration, block } = roundTrip(encode(plan('high-risk', second + noJudge + ghost + ENTRY)))
    expect(block.records.filter((record) => record.kind === 'v').map((record) => record.kind === 'v' && `${record.seq} ${record.verdict}`)).toEqual([
      '1 REQUEST_CHANGES',
      '2 APPROVED',
    ])
    expect(migration.issues.some((issue) => issue.includes('no valid judge'))).toBe(true)
    expect(migration.issues.some((issue) => issue.includes('undeclared phase ghost'))).toBe(true)
  })

  test('refuses a depends_on cycle as MigrateError on after', () => {
    const cyclic = plan('tiny', '').replace('depends_on: none', 'depends_on: two')
    let caught: unknown = null
    try {
      migrate(cyclic)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(MigrateError)
    expect((caught as MigrateError).field).toBe('after')
  })

  test('refuses a plan that already has a block, or has no lane', () => {
    const migrated = migrate(plan('tiny', ''))
    expect(() => migrate(migrated)).toThrow(MigrateError)
    expect(() => migrate(plan('tiny', '').replace('lane: tiny\n', ''))).toThrow(MigrateError)
    expect(() => migrate('# no frontmatter\n')).toThrow(MigrateError)
  })
})
