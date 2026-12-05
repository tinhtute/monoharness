import { describe, expect, test } from 'bun:test'
import { formatRefusal, planFlag, REFUSALS, refuse, type RefusalName } from '../../../src/plan/refuse'
import { EXIT, type PlanContext, type Refusal } from '../../../src/plan/types'

// One sample per constructor. Record<RefusalName, ...> makes tsc fail when a
// refusal is added without a sample, so the checks below cover every refusal.
// Worst realistic case for the 40-token cap: --plan present, the longest corpus slug, a long phase name.
const p = planFlag('post-cutover-hardening')
const ph = 'merge-migrate'
const SAMPLES: Record<RefusalName, () => Refusal> = {
  noActivePlan: () => REFUSALS.noActivePlan(),
  planAmbiguous: () => REFUSALS.planAmbiguous(['post-cutover-hardening', 'zhrn-plan-state']),
  planUnknown: () => REFUSALS.planUnknown('post-cutover-hardenin', ['post-cutover-hardening']),
  planExists: () => REFUSALS.planExists('post-cutover-hardening'),
  blockAbsent: () => REFUSALS.blockAbsent(p),
  blockMalformed: () => REFUSALS.blockMalformed('v.seq', 17, 'must be a positive integer without a leading zero', '.monows/plans/active/post-cutover-hardening.md'),
  unknownPhase: () => REFUSALS.unknownPhase('shp', ['build', 'ship'], p),
  noProofs: () => REFUSALS.noProofs(ph, `zhrn plan amend ${ph} --classes unit --proof <cmd>${p}`),
  noClasses: () => REFUSALS.noClasses(ph, `zhrn plan new post-cutover-hardening ... --phase ${ph} --classes unit --proof <cmd>`),
  afterUnknown: () => REFUSALS.afterUnknown(ph, 'buld', 'zhrn plan new post-cutover-hardening ... --phase buld ...'),
  noBase: () => REFUSALS.noBase(p),
  closed: () => REFUSALS.closed('0123456789abcdef0123456789abcdef01234567', p),
  afterNotApproved: () => REFUSALS.afterNotApproved(ph, 'consumer', p),
  phaseBlocked: () => REFUSALS.phaseBlocked(ph, p),
  phaseNotBlocked: () => REFUSALS.phaseNotBlocked(ph, p),
  notApproved: () => REFUSALS.notApproved(ph, p),
  staleApproval: () => REFUSALS.staleApproval(ph, p),
  highRiskClose: () => REFUSALS.highRiskClose(ph, p),
  normalCloseMode: () => REFUSALS.normalCloseMode(ph, p),
  sameProofs: () => REFUSALS.sameProofs(ph, p),
  headUnresolved: () => REFUSALS.headUnresolved(),
  alreadyMigrated: () => REFUSALS.alreadyMigrated(p),
  notMigratable: () => REFUSALS.notMigratable('p.proofs', 'phase merge-migrate has no backticked proof', 'post-cutover-hardening'),
  afterCycle: () => REFUSALS.afterCycle(ph, `zhrn plan new post-cutover-hardening ... --phase ${ph} ...`),
  planUnwritable: () => REFUSALS.planUnwritable('EACCES', '.monows/plans/active/post-cutover-hardening.md'),
  planLocked: () => REFUSALS.planLocked('../../../.monows/plans/active/.post-cutover-hardening.md.lock', 30, 'gate', [ph, '--verdict', 'APPROVED', '--mode', 'full', '--plan', 'post-cutover-hardening']),
}

// Worst cases: unbounded lists and the longest rules must still fit one 40-token line.
const LONG = Array.from({ length: 400 }, (_, i) => `phase-with-a-long-name-${i}`)
const SLUGS = ['post-cutover-hardening', 'zhrn-plan-state', 'split-monoclaudian', 'skills-to-monoclaudian']
const PATH = '.monows/plans/active/post-cutover-hardening.md'
const WORST: [string, () => Refusal][] = [
  ['planAmbiguous 4 slugs', () => REFUSALS.planAmbiguous(SLUGS)],
  ['planAmbiguous 50 slugs', () => REFUSALS.planAmbiguous(Array.from({ length: 50 }, (_, i) => `${SLUGS[i % 4]}-${i}`))],
  ['unknownPhase 400 phases', () => REFUSALS.unknownPhase('phase-with-a-long-name', LONG, p)],
  ['blockMalformed v rule', () => REFUSALS.blockMalformed('v', 17, 'needs <phase> <seq> <verdict> <mode> <judge> <judge-model> <judged-sha> <proof-hash>', PATH)],
  ['blockMalformed BLOCKED rule', () => REFUSALS.blockMalformed('v', 123, 'a UNBLOCKED line writes "-" for mode, judge, judge-model, judged-sha and proof-hash', PATH)],
  ['blockMalformed p.proofs rule', () => REFUSALS.blockMalformed('p.proofs', 123, 'a proof command must be printable ASCII without a tab or line break', PATH)],
  ['blockMalformed 300-char rule', () => REFUSALS.blockMalformed('v.judge-model', 99999, 'x'.repeat(300), PATH)],
  ['blockMalformed from 4 levels down', () => REFUSALS.blockMalformed('v.judge-model', 99999, 'x'.repeat(300), `../../../../${PATH}`)],
  ['planUnwritable from 4 levels down', () => REFUSALS.planUnwritable('EACCES', `../../../../${PATH}`)],
  ['planLocked with a 300-char proof', () => REFUSALS.planLocked(`../../../../${PATH}.lock`, 30, 'amend', [ph, '--classes', 'unit', '--proof', 'x'.repeat(300)])],
  ['notMigratable long rule', () => REFUSALS.notMigratable('p.proofs', `phase ${'x'.repeat(200)} has no backticked proof`, 'post-cutover-hardening')],
]

const LINE = /^refused: ([^:\n]+): ([^;\n]+); next: ((?:zhrn|git|chmod) [^\n]+)\n$/

describe('every refusal names field, rule and next (R6)', () => {
  test('the sample table covers every constructor', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(REFUSALS).sort())
  })
  for (const [name, make] of [...Object.entries(SAMPLES), ...WORST]) {
    test(name, () => {
      const r = make()
      expect(r.field.trim()).not.toBe('')
      expect(r.rule.trim()).not.toBe('')
      expect(r.next.trim()).not.toBe('')
      const line = formatRefusal(r)
      const m = LINE.exec(line)
      expect(m).not.toBeNull()
      expect(m?.[1]).toBe(r.field)
      expect(m?.[2]).toBe(r.rule)
      expect(m?.[3]).toBe(r.next)
      // R3: what zhrn prints per transition stays <= 40 tokens, tokens = ceil(bytes/4) (bench-plan.sh rule).
      expect(Math.ceil(Buffer.byteLength(line) / 4)).toBeLessThanOrEqual(40)
    })
  }
})

describe('formatRefusal and refuse', () => {
  test('control characters cannot split the line', () => {
    const line = formatRefusal({ field: 'a\nb', rule: 'x\r\ny', next: 'zhrn plan\tnext' })
    expect(line).toBe('refused: a b: x y; next: zhrn plan next\n')
  })
  test('refuse writes one stderr line, nothing on stdout, and returns 1', () => {
    const out: string[] = []
    const err: string[] = []
    const ctx: PlanContext = { cwd: '/', env: {}, stdout: (t) => out.push(t), stderr: (t) => err.push(t) }
    expect(refuse(ctx, REFUSALS.noActivePlan())).toBe(EXIT.REFUSED)
    expect(out).toEqual([])
    expect(err.join('').split('\n')).toHaveLength(2)
  })
  test('planFlag is empty without a slug', () => {
    expect(planFlag(null)).toBe('')
    expect(planFlag('a')).toBe(' --plan a')
  })
})
