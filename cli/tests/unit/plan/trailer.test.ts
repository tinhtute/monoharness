import { describe, expect, test } from 'bun:test'
import { parseBlock, proofSetHash } from '../../../src/plan/block'
import { checkMessage, isConventionalSubject, phaseDone, prepareMessage, subjectOf, trailerLine, trailerPhase } from '../../../src/plan/trailer'
import type { Block } from '../../../src/plan/types'

const SHA = 'a'.repeat(40)
const H = proofSetHash({ classes: ['output'], proofs: ['bun test'] })
const HEAD = ['lane: normal', 'phase: build', 'phase: ship', 'p: build 1 output\tbun test', 'p: ship 1 output\tbun test']
const OK = (phase: string, seq = 1): string => 'v: ' + phase + ' ' + seq + ' APPROVED gate same-session m ' + SHA + ' ' + H

function block(...lines: string[]): Block {
  const parsed = parseBlock(['---', 'zhrn-plan: 1', ...lines, '---', ''].join('\n'))
  if (!parsed.ok) throw new Error(parsed.field + ': ' + parsed.rule)
  return parsed.block
}

describe('trailer line and phase', () => {
  test('the trailer reads Plan: <slug> phase: <phase>', () => {
    expect(trailerLine({ slug: 'zhrn-plan-state', phase: 'build' })).toBe('Plan: zhrn-plan-state phase: build')
  })

  test('a new plan names its first phase', () => {
    expect(trailerPhase(null, block(...HEAD))).toBe('build')
  })

  test('a gate names the phase of the v line it adds', () => {
    expect(trailerPhase(block(...HEAD, OK('build')), block(...HEAD, OK('build'), OK('ship')))).toBe('ship')
  })

  test('an amend names the phase of the p line it adds', () => {
    expect(trailerPhase(block(...HEAD), block(...HEAD, 'p: ship 2 output\tbun test tests'))).toBe('ship')
  })

  test('a close names "close"', () => {
    const done = [...HEAD, OK('build'), OK('ship')]
    expect(trailerPhase(block(...done), block(...done, 'close: ' + SHA))).toBe('close')
  })

  test('a body-only change names the first phase not done', () => {
    const lines = [...HEAD, OK('build')]
    expect(trailerPhase(block(...lines), block(...lines))).toBe('ship')
  })

  test('phaseDone needs an approvable last line on the current proof set', () => {
    expect(phaseDone(block(...HEAD, OK('build')), 'build')).toBe(true)
    expect(phaseDone(block(...HEAD), 'build')).toBe(false)
    expect(phaseDone(block(...HEAD, OK('build'), 'p: build 2 output\tbun test tests'), 'build')).toBe(false)
    expect(phaseDone(block(...HEAD, OK('build'), 'v: build 2 BLOCKED - - - - -'), 'build')).toBe(false)
  })
})

describe('prepareMessage', () => {
  const t = [{ slug: 'demo', phase: 'build' }]

  test('adds the trailer below the body, above git comment lines', () => {
    expect(prepareMessage('feat: x\n\nbody\n# Please enter the commit message\n', t)).toBe('feat: x\n\nbody\n\nPlan: demo phase: build\n# Please enter the commit message\n')
  })

  test('is idempotent', () => {
    const once = prepareMessage('feat: x\n', t)
    expect(once).toBe('feat: x\n\nPlan: demo phase: build\n')
    expect(prepareMessage(once, t)).toBe(once)
  })

  test('adds one line per staged plan and leaves the message alone when none is staged', () => {
    expect(prepareMessage('feat: x\n', [...t, { slug: 'other', phase: 'close' }])).toBe('feat: x\n\nPlan: demo phase: build\nPlan: other phase: close\n')
    expect(prepareMessage('feat: x\n', [])).toBe('feat: x\n')
  })

  test('keeps an empty template usable: the subject line stays blank above the trailer', () => {
    expect(prepareMessage('\n# comment\n', t)).toBe('\n\nPlan: demo phase: build\n\n# comment\n')
  })

  test('ignores text below the scissors line', () => {
    const scissors = '# ------------------------ >8 ------------------------'
    expect(prepareMessage('feat: x\n' + scissors + '\ndiff --git\n', t)).toBe('feat: x\n\nPlan: demo phase: build\n' + scissors + '\ndiff --git\n')
  })
})

describe('checkMessage', () => {
  const t = [{ slug: 'demo', phase: 'build' }]

  test('accepts a conventional subject with the matching trailer', () => {
    expect(checkMessage('feat(plan): x\n\nPlan: demo phase: build\n', t)).toEqual([])
  })

  test('rejects a missing trailer and names the fix', () => {
    const [refusal] = checkMessage('feat: x\n', t)
    expect(refusal).toEqual({ field: 'trailer', rule: 'missing "Plan: demo phase: build"', next: 'git commit --trailer "Plan: demo phase: build"' })
  })

  test('rejects a mismatched trailer', () => {
    const [refusal] = checkMessage('feat: x\n\nPlan: demo phase: ship\n', t)
    expect(refusal?.rule).toBe('"Plan: demo phase: ship" does not match the staged block, which calls for "Plan: demo phase: build"')
  })

  test('accepts no trailer when no plan is staged', () => {
    expect(checkMessage('fix: y\n', [])).toEqual([])
  })

  test('a trailer in a comment line does not count', () => {
    expect(checkMessage('feat: x\n# Plan: demo phase: build\n', t)).toHaveLength(1)
  })

  test('the conventional check reads the subject only: a conventional line in the body does not pass', () => {
    const [refusal] = checkMessage('update stuff\n\nfeat: hidden deeper\n', [])
    expect(refusal?.field).toBe('subject')
    expect(checkMessage('# comment first\n\nfix(cli): real subject\n\nnot: conventional body\n', [])).toEqual([])
  })

  test('subjects git writes itself pass', () => {
    expect(subjectOf('\n# c\nMerge branch x\n')).toBe('Merge branch x')
    for (const subject of ['Merge branch x', 'Revert "feat: x"', 'fixup! feat: x', 'feat!: breaking', 'chore(deps): bump']) {
      expect(isConventionalSubject(subject)).toBe(true)
    }
    for (const subject of ['Update x', 'feat:no space', 'wip: x', '']) {
      expect(isConventionalSubject(subject)).toBe(false)
    }
  })
})
