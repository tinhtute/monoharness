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
}

const LINE = /^refused: ([^:\n]+): ([^;\n]+); next: ((?:zhrn|git) [^\n]+)\n$/

describe('every refusal names field, rule and next (R6)', () => {
  test('the sample table covers every constructor', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(REFUSALS).sort())
  })
  for (const [name, make] of Object.entries(SAMPLES)) {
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
