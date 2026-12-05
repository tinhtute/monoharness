import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatRefusal } from '../../../src/plan/refuse'
import { findRoot, listActive, planPath, selectPlan, takePlanFlag } from '../../../src/plan/select'

function repo(slugs: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'zhrn-select-'))
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, '.monows/plans/active'), { recursive: true })
  for (const s of slugs) writeFileSync(join(root, '.monows/plans/active', `${s}.md`), '')
  writeFileSync(join(root, '.monows/plans/active/README.md'), '')
  return root
}

describe('selectPlan (R15)', () => {
  test('one active plan: no --plan needed', () => {
    expect(selectPlan(['a'], null)).toEqual({ ok: true, slug: 'a', flagNeeded: false })
  })
  test('one active plan: --plan naming it also works', () => {
    expect(selectPlan(['a'], 'a')).toEqual({ ok: true, slug: 'a', flagNeeded: false })
  })
  test('several active plans: --plan required', () => {
    const s = selectPlan(['a', 'b'], null)
    expect(s.ok).toBe(false)
    if (!s.ok) expect(formatRefusal(s.refusal)).toBe('refused: --plan: 2 plans are active (a, b); next: zhrn plan status --plan a\n')
  })
  test('several active plans: --plan picks one', () => {
    expect(selectPlan(['a', 'b'], 'b')).toEqual({ ok: true, slug: 'b', flagNeeded: true })
  })
  test('no active plan: refused, next is new', () => {
    const s = selectPlan([], null)
    expect(s.ok).toBe(false)
    if (!s.ok) expect(s.refusal.next.startsWith('zhrn plan new ')).toBe(true)
  })
  test('unknown slug: refused, names it', () => {
    const s = selectPlan(['a'], 'z')
    expect(s.ok).toBe(false)
    if (!s.ok) {
      expect(s.refusal.field).toBe('--plan')
      expect(s.refusal.rule).toContain('z')
    }
  })
})

describe('takePlanFlag', () => {
  test('both spellings, anywhere in args', () => {
    expect(takePlanFlag(['gate', '--plan', 'a', 'x'])).toEqual({ ok: true, plan: 'a', rest: ['gate', 'x'] })
    expect(takePlanFlag(['--plan=a'])).toEqual({ ok: true, plan: 'a', rest: [] })
    expect(takePlanFlag(['x'])).toEqual({ ok: true, plan: null, rest: ['x'] })
  })
  test('usage errors', () => {
    expect(takePlanFlag(['--plan']).ok).toBe(false)
    expect(takePlanFlag(['--plan', 'a', '--plan', 'b']).ok).toBe(false)
    expect(takePlanFlag(['--plan', '../x']).ok).toBe(false)
  })
})

describe('filesystem', () => {
  test('listActive lists sorted slugs, skips README.md', () => {
    expect(listActive(repo(['b', 'a']))).toEqual(['a', 'b'])
  })
  test('listActive on a repo without plans is empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'zhrn-select-'))
    expect(listActive(root)).toEqual([])
  })
  test('findRoot walks up to .git', () => {
    const root = repo(['a'])
    expect(findRoot(join(root, '.monows/plans/active'))).toBe(root)
    expect(planPath(root, 'a')).toBe(join(root, '.monows/plans/active/a.md'))
  })
})
