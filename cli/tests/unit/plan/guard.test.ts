import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBlock, proofSetHash } from '../../../src/plan/block'
import { migrate } from '../../../src/plan/migrate'
import {
  checkBlock,
  checkOldShape,
  defaultGuardDeps,
  judgeModelAllowed,
  proofIsTrivial,
  raiseLane,
  reviewGlobs,
  runGuard,
  type JudgeRange,
  type RuleEnv,
} from '../../../src/plan/guard'
import type { Block, Lane, PlanContext, ProofClass } from '../../../src/plan/types'

const SHA = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)
const PATH = '.monows/plans/active/demo.md'

function hash(classes: string, ...proofs: string[]): string {
  return proofSetHash({ classes: classes.split(',') as ProofClass[], proofs })
}
const H = hash('output,unit', 'bun test')
const H3 = hash('output,unit,integration', 'bun test')

/** A block from its lines below the marker; throws when the grammar refuses it. */
function block(...lines: string[]): Block {
  const parsed = parseBlock(['---', 'zhrn-plan: 1', ...lines, '---', ''].join('\n'))
  if (!parsed.ok) throw new Error(parsed.field + ': ' + parsed.rule)
  return parsed.block
}

const HEAD = ['lane: normal', 'base: ' + SHA + ' rc=0', 'phase: build', 'phase: ship', 'after: ship build']
const P = ['p: build 1 output,unit\tbun test', 'p: ship 1 output,unit\tbun test']
const V_OK = 'v: build 1 APPROVED gate same-session claude-opus-5-5 ' + SHA + ' ' + H
const V_SHIP = 'v: ship 1 APPROVED gate same-session claude-opus-5-5 ' + SHA + ' ' + H

interface Probe {
  env: RuleEnv
  ran: string[]
}

function probe(over: Partial<RuleEnv> & { rc?: number; output?: string; raise?: Lane } = {}): Probe {
  const ran: string[] = []
  const range: JudgeRange = { lower: SHA2, upper: SHA, allow: ['fable', 'opus'], inRange: (sha) => sha === SHA }
  const env: RuleEnv = {
    path: PATH,
    effectiveLane: (declared) => over.raise ?? declared,
    judgeRange: () => range,
    runProof: (command) => {
      ran.push(command)
      return { code: over.rc ?? 0, output: over.output ?? '' }
    },
    known: new Set(),
    activeCopy: false,
    say: () => {},
    ...over,
  }
  return { env, ran }
}

function rules(old: Block | null, next: Block, p: Probe = probe()): string[] {
  return checkBlock(old, next, p.env).map((r) => r.field + ': ' + r.rule)
}

describe('checkBlock: what a verb could have produced', () => {
  const base = block(...HEAD, ...P)

  test('a new plan with a proof set per phase is accepted', () => {
    expect(rules(null, base)).toEqual([])
  })

  test('an old v line edited in place is refused by (phase, seq) byte equality', () => {
    const old = block(...HEAD, ...P, 'v: build 1 REQUEST_CHANGES gate same-session claude-opus-5-5 ' + SHA + ' ' + H)
    const out = rules(old, block(...HEAD, ...P, V_OK))
    expect(out[0]).toContain('demo v build 1: line changed or removed')
  })

  test('an old v line removed is refused', () => {
    const out = rules(block(...HEAD, ...P, V_OK), base)
    expect(out).toEqual(['demo v build 1: line changed or removed; committed lines are append-only'])
  })

  test('lane changes only through new', () => {
    const out = rules(base, block('lane: tiny', ...HEAD.slice(1), ...P))
    expect(out[0]).toContain('demo lane: changed from normal to tiny')
  })

  test('base changes only through new', () => {
    const out = rules(base, block(HEAD[0]!, 'base: ' + SHA2 + ' rc=0', ...HEAD.slice(2), ...P))
    expect(out[0]).toContain('demo base: changed')
  })

  test('phase lines change only through new', () => {
    const out = rules(base, block(...HEAD, 'phase: extra', ...P, 'p: extra 1 output\tbun test'))
    expect(out[0]).toContain('demo phases: phase or after lines changed')
  })

  test('after lines change only through new', () => {
    const out = rules(base, block(...HEAD.slice(0, 4), ...P))
    expect(out[0]).toContain('demo phases: phase or after lines changed')
  })

  test('a proof set edited in place is refused; amend appends the next seq', () => {
    const edited = rules(base, block(...HEAD, 'p: build 1 output,unit\ttrue', P[1]!))
    expect(edited[0]).toContain('demo p build 1: line changed or removed; proof sets change only through amend')
    expect(rules(base, block(...HEAD, ...P, 'p: build 2 output,unit\tbun test tests/unit'))).toEqual([])
  })

  test('a phase without a proof set is refused (C4)', () => {
    expect(rules(null, block(...HEAD, P[0]!))).toEqual(['demo p ship: the phase declares no proof set'])
  })

  test('seqs run 1..n without a gap', () => {
    const out = rules(base, block(...HEAD, ...P, 'v: build 2 REQUEST_CHANGES gate same-session m ' + SHA + ' ' + H))
    expect(out).toEqual(['demo v build seq: seqs must run 1..n without a gap, found 2'])
  })

  test('a new APPROVED line re-runs that phase proofs and passes when they pass (C6)', () => {
    const p = probe()
    expect(rules(base, block(...HEAD, ...P, V_OK), p)).toEqual([])
    expect(p.ran).toEqual(['bun test'])
  })

  test('a new APPROVED line is refused when a proof fails', () => {
    const p = probe({ rc: 1, output: 'boom' })
    expect(rules(base, block(...HEAD, ...P, V_OK), p)).toEqual(['demo v build 1: proof exited 1: bun test (boom)'])
  })

  test('APPROVE_WITH_REQUESTS re-runs proofs; REQUEST_CHANGES never does', () => {
    const p = probe()
    rules(base, block(...HEAD, ...P, 'v: build 1 APPROVE_WITH_REQUESTS gate same-session m ' + SHA + ' ' + H), p)
    expect(p.ran).toEqual(['bun test'])
    const q = probe({ rc: 1 })
    expect(rules(base, block(...HEAD, ...P, 'v: build 1 REQUEST_CHANGES gate same-session m ' + SHA + ' ' + H), q)).toEqual([])
    expect(q.ran).toEqual([])
  })

  test('a v line already committed is not re-run', () => {
    const old = block(...HEAD, ...P, V_OK)
    const p = probe({ rc: 1 })
    expect(rules(old, block(...HEAD, ...P, V_OK, 'v: build 2 BLOCKED - - - - -'), p)).toEqual([])
    expect(p.ran).toEqual([])
  })

  test('a proof hash that names no proof set of the phase is refused', () => {
    const out = rules(base, block(...HEAD, ...P, 'v: build 1 APPROVED gate same-session m ' + SHA + ' 000000000000'))
    expect(out[0]).toContain('demo v build 1: proof hash 000000000000 names no proof set of phase build')
  })

  test('a gate needs base', () => {
    const noBase = [HEAD[0]!, ...HEAD.slice(2)]
    const out = rules(block(...noBase, ...P), block(...noBase, ...P, V_OK))
    expect(out[0]).toContain('demo base: a gate needs base')
  })

  test('after: an approvable line waits for the phases it names', () => {
    const out = rules(base, block(...HEAD, ...P, V_SHIP))
    expect(out[0]).toContain('demo v ship 1: after: phase build is not done')
    expect(rules(base, block(...HEAD, ...P, V_OK, V_SHIP))).toEqual([])
  })

  test('R7: a proof that cannot fail is refused and not run', () => {
    const lines = [...HEAD, 'p: build 1 output,unit\ttrue && echo ok', P[1]!]
    const p = probe()
    const out = rules(block(...lines), block(...lines, 'v: build 1 APPROVED gate same-session m ' + SHA + ' ' + hash('output,unit', 'true && echo ok')), p)
    expect(out[0]).toContain('proof cannot fail')
    expect(p.ran).toEqual([])
    expect(proofIsTrivial('echo x | grep -q y')).toBe(false)
    expect(proofIsTrivial(': ; exit 0')).toBe(true)
  })

  test('R7: a cargo test proof that passes 0 tests is refused', () => {
    const lines = [...HEAD, 'p: build 1 output,unit\tcargo test', P[1]!]
    const line = 'v: build 1 APPROVED gate same-session m ' + SHA + ' ' + hash('output,unit', 'cargo test')
    const zero = probe({ output: 'test result: ok. 0 passed; 0 failed' })
    expect(rules(block(...lines), block(...lines, line), zero)[0]).toContain('cargo test proof passed 0 tests')
    const three = probe({ output: 'test result: ok. 3 passed; 0 failed' })
    expect(rules(block(...lines), block(...lines, line), three)).toEqual([])
  })

  test('R4: the lane proof classes must all be declared', () => {
    const lines = [...HEAD, 'p: build 1 output\tbun test', P[1]!]
    const out = rules(block(...lines), block(...lines, 'v: build 1 APPROVED gate same-session m ' + SHA + ' ' + hash('output', 'bun test')))
    expect(out[0]).toContain('R4: lane normal requires proof classes output,unit; missing unit')
  })

  test('BLOCKED and UNBLOCKED lines need no judge and run nothing', () => {
    const p = probe({ rc: 1 })
    expect(rules(base, block(...HEAD, ...P, 'v: build 1 BLOCKED - - - - -', 'v: build 2 UNBLOCKED - - - - -'), p)).toEqual([])
    expect(p.ran).toEqual([])
  })
})

describe('checkBlock: lane and judge rules', () => {
  const HR = ['lane: high-risk', ...HEAD.slice(1)]
  const P3 = ['p: build 1 output,unit,integration\tbun test', 'p: ship 1 output,unit,integration\tbun test']
  const hr = block(...HR, ...P3)
  const v = (rest: string): string => 'v: build 1 ' + rest

  test('R3: high-risk refuses a same-session judge', () => {
    const out = rules(hr, block(...HR, ...P3, v('APPROVED gate same-session claude-opus-5-5 ' + SHA + ' ' + H3)))
    expect(out[0]).toContain('R3: the lane is high-risk')
  })

  test('H3: mode full refuses a same-session judge on any lane', () => {
    const base = block(...HEAD, ...P)
    const out = rules(base, block(...HEAD, ...P, v('APPROVED full same-session claude-opus-5-5 ' + SHA + ' ' + H)))
    expect(out[0]).toContain('H3: mode full needs an independent judge')
  })

  test('R6: an always-review path raises a normal plan to high-risk', () => {
    expect(raiseLane('normal', ['cli/package.json'], reviewGlobs([]))).toBe('high-risk')
    expect(raiseLane('normal', ['scripts/ci/x.sh'], reviewGlobs(['- Always-review paths: scripts/ci/**, .github/**']))).toBe('high-risk')
    expect(raiseLane('normal', ['docs/a.md'], reviewGlobs([]))).toBe('normal')
    expect(raiseLane('tiny', null, reviewGlobs([]))).toBe('high-risk')
    const base = block(...HEAD, ...P)
    const out = rules(base, block(...HEAD, ...P, V_OK), probe({ raise: 'high-risk' }))
    expect(out[0]).toContain('R3: the lane is high-risk')
  })

  test('R8: an allowlisted independent judge on a sha in range is accepted', () => {
    const p = probe()
    expect(rules(hr, block(...HR, ...P3, v('APPROVED full independent claude-fable-5-2 ' + SHA + ' ' + H3)), p)).toEqual([])
    expect(p.ran).toEqual(['bun test'])
  })

  test('R8: a judge model outside models.json is refused', () => {
    const out = rules(hr, block(...HR, ...P3, v('REQUEST_CHANGES full independent gpt-9 ' + SHA + ' ' + H3)))
    expect(out[0]).toContain('R8: judge model gpt-9 is not a judge in models.json: fable opus')
    expect(judgeModelAllowed('claude-opus-5-5', ['opus'])).toBe(true)
    expect(judgeModelAllowed('claude-opus-x', ['opus'])).toBe(false)
    expect(judgeModelAllowed('opusx', ['opus'])).toBe(false)
  })

  test('R8: a judged sha outside the range is refused', () => {
    const out = rules(hr, block(...HR, ...P3, v('APPROVED full independent opus ' + SHA2 + ' ' + H3)))
    expect(out[0]).toContain('R8: judged sha bbbbbbbbbbbb is not in the range')
  })

  test('R8: an unresolved range or an empty allowlist fails closed', () => {
    const next = block(...HR, ...P3, v('APPROVED full independent opus ' + SHA + ' ' + H3))
    expect(rules(hr, next, probe({ judgeRange: () => 'no judge range resolves for HEAD..index' }))[0]).toContain('(failed closed)')
    const empty: JudgeRange = { lower: SHA2, upper: SHA, allow: [], inRange: () => true }
    expect(rules(hr, next, probe({ judgeRange: () => empty }))[0]).toContain('lists no judges (failed closed)')
  })

  test('R8: a normal-lane mode-gate line needs no judge identity check', () => {
    const base = block(...HEAD, ...P)
    const p = probe({ judgeRange: () => 'unresolved' })
    expect(rules(base, block(...HEAD, ...P, 'v: build 1 APPROVED gate independent gpt-9 ' + SHA2 + ' ' + H), p)).toEqual([])
  })
})

describe('checkBlock: done, stale and close', () => {
  const done = [...HEAD, ...P, V_OK, V_SHIP]
  const close = 'close: ' + SHA

  test('close is accepted when every phase has a current approvable line; normal lane allows same-session (C2)', () => {
    expect(rules(block(...done), block(...done, close))).toEqual([])
  })

  test('close with a phase that has no v line is refused (C1)', () => {
    const lines = [...HEAD, ...P, V_OK]
    const out = rules(block(...lines), block(...lines, close))
    expect(out).toEqual(['demo close: phase ship has no v line; close needs a current APPROVED line for every phase'])
  })

  test('close over only REQUEST_CHANGES is refused (C8)', () => {
    const lines = [...HEAD, ...P, V_OK, 'v: ship 1 REQUEST_CHANGES gate same-session m ' + SHA + ' ' + H]
    expect(rules(block(...lines), block(...lines, close))[0]).toContain('phase ship ends on REQUEST_CHANGES')
  })

  test('an APPROVED line is stale once the proof set is amended, so the phase is not done', () => {
    const lines = [...done, 'p: build 2 output,unit\tbun test tests/unit']
    expect(rules(block(...lines), block(...lines, close))[0]).toContain('phase build was approved on a proof set that has since been amended (stale)')
  })

  test('a later REQUEST_CHANGES outranks an earlier APPROVED by seq', () => {
    const lines = [...done, 'v: build 2 REQUEST_CHANGES gate same-session m ' + SHA + ' ' + H]
    expect(rules(block(...lines), block(...lines, close))[0]).toContain('phase build ends on REQUEST_CHANGES')
  })

  test('high-risk close needs mode full and an independent judge on every last line', () => {
    const HR = ['lane: high-risk', ...HEAD.slice(1)]
    const P3 = ['p: build 1 output,unit,integration\tbun test', 'p: ship 1 output,unit,integration\tbun test']
    const gate = [...HR, ...P3, 'v: build 1 APPROVED gate independent opus ' + SHA + ' ' + H3, 'v: ship 1 APPROVED full independent opus ' + SHA + ' ' + H3]
    expect(rules(block(...gate), block(...gate, close))).toEqual(['demo close: lane high-risk: the last line of phase build must be mode full with an independent judge'])
    const full = [...HR, ...P3, 'v: build 1 APPROVED full independent opus ' + SHA + ' ' + H3, 'v: ship 1 APPROVED full independent opus ' + SHA + ' ' + H3]
    expect(rules(block(...full), block(...full, close))).toEqual([])
  })

  test('normal close refuses a bounded last line; tiny accepts it', () => {
    const bounded = (lane: string): string[] => [
      'lane: ' + lane, ...HEAD.slice(1), ...P,
      'v: build 1 APPROVED bounded same-session m ' + SHA + ' ' + H,
      'v: ship 1 APPROVED bounded same-session m ' + SHA + ' ' + H,
    ]
    expect(rules(block(...bounded('normal')), block(...bounded('normal'), close))[0]).toContain('lane normal: the last line of phase build must be mode gate or full')
    expect(rules(block(...bounded('tiny')), block(...bounded('tiny'), close))).toEqual([])
  })

  test('nothing follows close', () => {
    const closed = [...done, close]
    const parsedOld = block(...closed)
    const reopened = block(...done, 'v: build 2 BLOCKED - - - - -', close)
    expect(rules(parsedOld, reopened)).toEqual(['demo close: the plan is closed; no line may follow close'])
  })

  test('a plan under completed/ needs a close line, and a copy beside active/ is refused (C3)', () => {
    const path = '.monows/plans/completed/demo.md'
    expect(rules(block(...done), block(...done), probe({ path }))).toEqual(['demo close: a plan under completed/ needs a close line'])
    const copy = rules(block(...done, close), block(...done, close), probe({ path, activeCopy: true }))
    expect(copy[0]).toContain('demo path: the plan exists under active/ and completed/')
    expect(rules(block(...done, close), block(...done, close), probe({ path }))).toEqual([])
  })

  test('after: waits for the phase to be done, not for any approvable line ever (finding 3)', () => {
    const rc = 'v: build 2 REQUEST_CHANGES gate same-session m ' + SHA + ' ' + H
    const old = block(...HEAD, ...P, V_OK, rc)
    expect(rules(old, block(...HEAD, ...P, V_OK, rc, V_SHIP))[0]).toContain('demo v ship 1: after: phase build is not done')
    const amended = [...HEAD, ...P, V_OK, 'p: build 2 output,unit\tbun test tests/unit']
    expect(rules(block(...amended), block(...amended, V_SHIP))[0]).toContain('demo v ship 1: after: phase build is not done')
  })

  test('a new approvable line must cite the current proof set, not a superseded one (finding 5)', () => {
    const amended = [...HEAD, ...P, 'p: build 2 output,unit\ttest -f never.txt']
    const p = probe()
    const out = rules(block(...amended), block(...amended, V_OK), p)
    expect(out).toEqual(['demo v build 1: proof hash ' + H + ' names proof set build 1, superseded by build 2; an approvable line judges the current set'])
    expect(p.ran).toEqual([])
    const rc = 'v: build 1 REQUEST_CHANGES gate same-session m ' + SHA + ' ' + H
    expect(rules(block(...amended), block(...amended, rc))).toEqual([])
  })

  test('a line a merge parent already holds is old: not re-judged, not re-run', () => {
    const p = probe({ rc: 1, known: new Set([V_OK]) })
    expect(rules(block(...HEAD, ...P), block(...HEAD, ...P, V_OK), p)).toEqual([])
    expect(p.ran).toEqual([])
  })

})

// ── Old shape (R12) ─────────────────────────────────────────────────────────

function oldPlan(lane: string, validation: string[], log: string[] = []): string {
  return ['---', 'status: active', 'lane: ' + lane, '---', '# demo', '', '## Log', ...log, '', '## Validation', '', ...validation, ''].join('\n')
}
const ENTRY = '- 2026-01-01T00:00:00Z — phase `build` — verdict: APPROVED — mode: gate\n  - `bun test` — rc=0\n  - proof_classes: output, unit\n  - judge: same-session'

function oldRules(before: string, after: string, p: Probe = probe()): string[] {
  return checkOldShape(before, after, p.env).map((r) => r.field + ': ' + r.rule)
}

describe('checkOldShape: an unmigrated five-section plan is still guarded', () => {
  test('a new approvable entry re-runs its proof commands', () => {
    const p = probe()
    expect(oldRules(oldPlan('normal', []), oldPlan('normal', [ENTRY]), p)).toEqual([])
    expect(p.ran).toEqual(['bun test'])
    expect(oldRules(oldPlan('normal', []), oldPlan('normal', [ENTRY]), probe({ rc: 2 }))).toEqual(['demo Validation build: proof exited 2: bun test'])
  })

  test('an untouched entry is not re-run', () => {
    const p = probe({ rc: 1 })
    expect(oldRules(oldPlan('normal', [ENTRY]), oldPlan('normal', [ENTRY]), p)).toEqual([])
    expect(p.ran).toEqual([])
  })

  test('Validation is append-only: a rewritten verdict is refused', () => {
    const changes = ENTRY.replace('APPROVED', 'REQUEST_CHANGES')
    const out = oldRules(oldPlan('normal', [changes]), oldPlan('normal', [ENTRY]))
    expect(out[0]).toContain('demo Validation: entry removed or rewritten (append-only)')
  })

  test('Log blocked and decision entries are append-only; other Log entries are free', () => {
    const log = ['- 2026-01-01T00:00:00Z — build — decision — keep the reader', '- 2026-01-01T00:00:01Z — build — start — phase build started']
    expect(oldRules(oldPlan('normal', [], log), oldPlan('normal', [], [log[0]!]))).toEqual([])
    const out = oldRules(oldPlan('normal', [], log), oldPlan('normal', [], [log[1]!]))
    expect(out[0]).toContain('demo Log: blocked or decision entry removed or rewritten')
  })

  test('an approvable entry without proof commands is refused', () => {
    const bare = '- 2026-01-01 — phase `build` — verdict: APPROVED — mode: gate'
    expect(oldRules(oldPlan('normal', []), oldPlan('normal', [bare]))[0]).toContain('R2: verdict APPROVED cites no proof commands')
  })

  test('R3: high-risk refuses a same-session judge', () => {
    expect(oldRules(oldPlan('high-risk', []), oldPlan('high-risk', [ENTRY]))[0]).toContain('R3: the lane is high-risk')
  })

  test('H3: mode full refuses a same-session judge', () => {
    const out = oldRules(oldPlan('normal', []), oldPlan('normal', [ENTRY.replace('mode: gate', 'mode: full')]))
    expect(out[0]).toContain('H3: mode full needs an independent judge')
  })

  test('R4: the lane proof classes must all be declared', () => {
    const out = oldRules(oldPlan('normal', []), oldPlan('normal', [ENTRY.replace('output, unit', 'output')]))
    expect(out[0]).toContain('R4: lane normal requires proof classes output,unit; missing unit')
  })

  test('R8: a high-risk entry must carry judge, judge_model and judged_sha', () => {
    const independent = ENTRY.replace('same-session', 'independent').replace('output, unit', 'output, unit, integration')
    const out = oldRules(oldPlan('high-risk', []), oldPlan('high-risk', [independent]))
    expect(out[0]).toContain('R8: no judge_model: sub-bullet; no judged_sha: sub-bullet')
    const named = independent + '\n  - judge_model: claude-opus-5-5\n  - judged_sha: ' + SHA
    expect(oldRules(oldPlan('high-risk', []), oldPlan('high-risk', [named]))).toEqual([])
  })
})

// ── runGuard against real throwaway repositories ────────────────────────────

interface Repo {
  dir: string
  env: Record<string, string | undefined>
  git(...args: string[]): string
  guard(...args: string[]): Promise<{ code: number; err: string; out: string }>
  /** The git commands one guard run spawns. */
  spawns(...args: string[]): Promise<string[]>
  plan(text: string, path?: string): void
}

/** A throwaway repository; origin/master sits at the first commit unless origin is false. */
function repo(origin = true): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'zhrn-guard-'))
  const env: Record<string, string | undefined> = { PATH: process.env['PATH'], HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
  const git = (...args: string[]): string => {
    const result = Bun.spawnSync(['git', ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' })
    if (result.exitCode !== 0) throw new Error('git ' + args.join(' ') + ': ' + result.stderr.toString())
    return result.stdout.toString().trim()
  }
  git('init', '-q', '-b', 'master')
  writeFileSync(join(dir, 'README.md'), 'x\n')
  git('add', '.')
  git('commit', '-q', '-m', 'chore: init')
  if (origin) git('update-ref', 'refs/remotes/origin/master', 'HEAD')
  return {
    dir,
    env,
    git,
    plan(text, path = PATH) {
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), text)
      git('add', path)
    },
    async guard(...args) {
      let err = ''
      let out = ''
      const ctx: PlanContext = { cwd: dir, env, stdout: (t) => { out += t }, stderr: (t) => { err += t } }
      return { code: await runGuard(args, ctx), err, out }
    },
    async spawns(...args) {
      const ctx: PlanContext = { cwd: dir, env, stdout: () => {}, stderr: () => {} }
      const deps = defaultGuardDeps(ctx)
      const seen: string[] = []
      const code = await runGuard(args, ctx, { ...deps, git: (a, input) => (seen.push(a.slice(0, 2).join(' ')), deps.git(a, input)) })
      if (code !== 0) throw new Error('guard exited ' + code)
      return seen
    },
  }
}

/** An old-shape high-risk plan that migrate accepts: one phase, a baseline, an APPROVED and a REQUEST_CHANGES entry. */
function migrateBody(base: string): string {
  return [
    '---', 'status: active', 'lane: high-risk', '---', '# demo', '',
    '## Phases', '- phase_slug: `build`', '  - phase check: `test -f README.md`', '',
    '## Log', '- 2026-01-01T00:00:00Z — build — baseline: ' + base + ' rc=0', '',
    '## Validation', '',
    '- 2026-01-01T00:00:00Z — phase `build` — verdict: APPROVED — mode: gate',
    '  - `test -f README.md` — rc=0', '  - proof_classes: output, unit, integration', '  - judge: independent', '  - judge_model: opus', '  - judged_sha: ' + base,
    '- 2026-01-02T00:00:00Z — phase `build` — verdict: REQUEST_CHANGES — mode: full', '  - judge: independent', '  - judge_model: opus', '  - judged_sha: ' + base, '',
  ].join('\n')
}

function planText(...lines: string[]): string {
  return ['---', 'zhrn-plan: 1', ...lines, '---', '# demo', ''].join('\n')
}

describe('runGuard', () => {
  const OKP = ['p: build 1 output,unit\ttest -f README.md', 'p: ship 1 output,unit\ttest -f README.md']
  const HOK = hash('output,unit', 'test -f README.md')

  test('the restore next works for a newly added plan that was never committed', async () => {
    const r = repo()
    r.plan('---\nzhrn-plan: 1\nlane: huge\n---\n# demo\n')
    const g = await r.guard('--staged')
    expect(g.code).toBe(1)
    const next = g.err.slice(g.err.indexOf('; next: ') + 8).trim()
    expect(next.startsWith('git ')).toBe(true)
    const sh = Bun.spawnSync(['sh', '-c', next], { cwd: r.dir, env: r.env, stdout: 'pipe', stderr: 'pipe' })
    expect(sh.exitCode).toBe(0)
    expect(r.git('status', '--porcelain')).toBe('')
    expect((await r.guard('--staged')).code).toBe(0)
  })

  test('nothing staged under .monows/plans exits 0', async () => {
    expect((await repo().guard()).code).toBe(0)
  })

  test('--staged accepts a verb-made gate, runs its proof, and refuses a hand edit of the committed line', async () => {
    const r = repo()
    r.plan(planText(...HEAD, ...OKP))
    expect((await r.guard('--staged')).code).toBe(0)
    r.git('commit', '-q', '-m', 'docs(plan): new')
    const head = r.git('rev-parse', 'HEAD')
    const line = 'v: build 1 REQUEST_CHANGES gate same-session m ' + head + ' ' + HOK
    r.plan(planText(...HEAD, ...OKP, line))
    expect((await r.guard()).code).toBe(0)
    r.git('commit', '-q', '-m', 'docs(plan): gate')
    r.plan(planText(...HEAD, ...OKP, line.replace('REQUEST_CHANGES', 'APPROVED')))
    const edited = await r.guard('--staged')
    expect(edited.code).toBe(1)
    expect(edited.err).toMatch(/^refused: demo v build 1: line changed or removed; committed lines are append-only; next: git stash push -u -- \.monows\/plans\/active\/demo\.md\n$/)
    r.plan(planText(...HEAD, ...OKP, line, 'v: build 2 APPROVED gate same-session m ' + head + ' ' + HOK))
    const gated = await r.guard('--staged')
    expect(gated.code).toBe(0)
    expect(gated.out).toContain('re-executing proof [v build 2]: test -f README.md')
  })

  test('R4 latency: one git spawn when no v line is added, at most two on the gate path', async () => {
    const r = repo()
    expect(await r.spawns('--staged')).toEqual(['diff --cached'])
    r.plan(planText(...HEAD, ...OKP))
    expect(await r.spawns('--staged')).toEqual(['diff --cached'])
    r.git('commit', '-q', '-m', 'docs(plan): new')
    const judged = r.git('rev-parse', 'HEAD')
    r.plan(planText(...HEAD, ...OKP, 'p: ship 2 output,unit\ttest -f README.md'))
    expect(await r.spawns('--staged')).toEqual(['diff --cached'])
    r.git('commit', '-q', '-m', 'docs(plan): amend')
    r.plan(planText(...HEAD, ...OKP, 'p: ship 2 output,unit\ttest -f README.md', 'v: build 1 APPROVED gate same-session m ' + judged + ' ' + HOK))
    const gate = await r.spawns('--staged')
    expect(gate[0]).toBe('diff --cached')
    expect(gate.length).toBeLessThanOrEqual(2)
  })

  test('--staged refuses a new APPROVED line whose proof fails at the repository root', async () => {
    const r = repo()
    const proofs = ['p: build 1 output,unit\ttest -f missing.txt', OKP[1]!]
    r.plan(planText(...HEAD, ...proofs, 'v: build 1 APPROVED gate same-session m ' + r.git('rev-parse', 'HEAD') + ' ' + hash('output,unit', 'test -f missing.txt')))
    const out = await r.guard('--staged')
    expect(out.code).toBe(1)
    expect(out.err).toContain('refused: demo v build 1: proof exited 1: test -f missing.txt')
  })

  test('--staged raises the lane when the commit touches an always-review path (R6)', async () => {
    const r = repo()
    writeFileSync(join(r.dir, 'package.json'), '{}\n')
    r.git('add', 'package.json')
    r.plan(planText(...HEAD, ...OKP, 'v: build 1 APPROVED gate same-session m ' + r.git('rev-parse', 'HEAD') + ' ' + HOK))
    const out = await r.guard('--staged')
    expect(out.code).toBe(1)
    expect(out.err).toContain('R3: the lane is high-risk')
  })

  test('--staged checks R8 against models.json and the range since the default branch', async () => {
    const r = repo()
    writeFileSync(join(r.dir, 'models.json'), '{"judges": ["opus"]}\n')
    r.git('add', '.')
    r.git('commit', '-q', '-m', 'chore: models')
    r.git('update-ref', 'refs/remotes/origin/master', 'HEAD')
    const fork = r.git('rev-parse', 'HEAD')
    writeFileSync(join(r.dir, 'work.txt'), 'w\n')
    r.git('add', '.')
    r.git('commit', '-q', '-m', 'feat: work')
    const head = r.git('rev-parse', 'HEAD')
    const HR = ['lane: high-risk', ...HEAD.slice(1)]
    const P3 = ['p: build 1 output,unit,integration\ttest -f work.txt', 'p: ship 1 output,unit,integration\ttest -f work.txt']
    const h = hash('output,unit,integration', 'test -f work.txt')
    r.plan(planText(...HR, ...P3, 'v: build 1 APPROVED full independent claude-opus-5-5 ' + head + ' ' + h))
    expect((await r.guard('--staged')).code).toBe(0)
    r.plan(planText(...HR, ...P3, 'v: build 1 APPROVED full independent claude-sonnet-5-5 ' + head + ' ' + h))
    expect((await r.guard('--staged')).err).toContain('R8: judge model claude-sonnet-5-5 is not a judge in models.json: opus')
    const stale = r.git('rev-parse', fork + '~1')
    r.plan(planText(...HR, ...P3, 'v: build 1 APPROVED full independent opus ' + stale + ' ' + h))
    expect((await r.guard('--staged')).err).toContain('R8: judged sha ' + stale.slice(0, 12) + ' is not in the range')
  })

  test('--staged takes merge parents as trailing arguments: their lines are old', async () => {
    const r = repo()
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): new')
    const base = r.git('rev-parse', 'HEAD')
    const failing = ['p: build 1 output,unit\ttest -f gone.txt', OKP[1]!]
    const line = 'v: build 1 APPROVED gate same-session m ' + base + ' ' + hash('output,unit', 'test -f gone.txt')
    r.git('checkout', '-q', '-b', 'side')
    r.plan(planText(...HEAD, ...failing))
    r.git('commit', '-q', '-m', 'docs(plan): side')
    r.plan(planText(...HEAD, ...failing, line))
    r.git('commit', '-q', '-m', 'docs(plan): side gate')
    const side = r.git('rev-parse', 'HEAD')
    r.git('checkout', '-q', 'master')
    r.git('checkout', '-q', side, '--', PATH)
    // The staged copy is the parent's: the p edit is still refused, the v line is not re-run.
    const out = await r.guard('--staged', side)
    expect(out.out).toBe('')
    expect(out.err).toBe('refused: demo p build 1: line changed or removed; proof sets change only through amend, which appends; next: git stash push -u -- ' + PATH + '\n')
  })

  test('--range guards the plan between two commits, and an empty-tree base works', async () => {
    const r = repo()
    const base = r.git('rev-parse', 'HEAD')
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): new')
    const mid = r.git('rev-parse', 'HEAD')
    r.plan(planText('lane: tiny', ...HEAD.slice(1), ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): edit')
    expect((await r.guard('--range', base + '..' + mid)).code).toBe(0)
    const out = await r.guard('--range', mid + '..HEAD')
    expect(out.code).toBe(1)
    expect(out.err).toContain('refused: demo lane: changed from normal to tiny')
    expect((await r.guard('--range', '4b825dc642cb6eb9a060e54bf8d69288fbee4904..' + mid)).code).toBe(0)
  })

  test('a malformed block and a removed block are refused', async () => {
    const r = repo()
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): new')
    r.plan(planText(...HEAD, ...OKP, 'v: build one'))
    expect((await r.guard()).err).toContain('refused: demo v: line 10: needs <phase> <seq>')
    r.plan('# demo\n')
    expect((await r.guard()).err).toContain('refused: demo block: the zhrn-plan block was removed')
  })

  test('an unmigrated five-section plan is still guarded through the staged path (R12)', async () => {
    const r = repo()
    r.plan(oldPlan('normal', [ENTRY.replace('bun test', 'test -f README.md')]))
    expect((await r.guard()).code).toBe(0)
    r.git('commit', '-q', '-m', 'docs(plan): old shape')
    r.plan(oldPlan('normal', [ENTRY.replace('bun test', 'test -f README.md').replace('APPROVED', 'REQUEST_CHANGES')]))
    const out = await r.guard()
    expect(out.code).toBe(1)
    expect(out.err).toContain('refused: demo Validation: entry removed or rewritten (append-only)')
  })

  test('migrate in place: exactly what migrate writes is accepted without re-running old verdicts', async () => {
    const r = repo()
    const body = migrateBody(r.git('rev-parse', 'HEAD'))
    r.plan(body)
    r.git('commit', '-q', '-m', 'docs(plan): old shape')
    r.plan(migrate(body))
    expect(await r.guard()).toEqual({ code: 0, err: '', out: '' })
  })

  test('migrate in place: a hand-written block over the same body goes through every rule (finding 1)', async () => {
    const r = repo()
    const body = migrateBody(r.git('rev-parse', 'HEAD'))
    r.plan(body)
    r.git('commit', '-q', '-m', 'docs(plan): old shape')
    const bad = 'test -f never.txt'
    const h = hash('output,unit,integration', bad)
    const forged = (lane: string, line: string): string =>
      ['---', 'zhrn-plan: 1', 'lane: ' + lane, 'phase: build', 'p: build 1 output,unit,integration\t' + bad, line, 'close: ' + SHA2, '---', ''].join('\n') + body
    r.plan(forged('high-risk', 'v: build 1 APPROVED full independent bogus-model ' + SHA2 + ' ' + h))
    const out = await r.guard()
    expect(out.code).toBe(1)
    expect(out.err).toContain('refused: demo base: changed')
    expect(out.err).toContain('refused: demo p build 1: line changed or removed')
    expect(out.err).toContain('refused: demo v build 1: line changed or removed')
    r.plan(forged('tiny', 'v: build 1 APPROVED bounded same-session x ' + SHA2 + ' ' + hash('output', bad)))
    expect((await r.guard()).err).toContain('refused: demo lane: changed from high-risk to tiny')
  })

  test('no default branch fails closed: lane high-risk, judge range unresolved, unless ZHRN_DEFAULT_BRANCH names one (finding 2)', async () => {
    const r = repo(false)
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): new')
    r.plan(planText(...HEAD, ...OKP, 'v: build 1 APPROVED gate same-session m ' + r.git('rev-parse', 'HEAD') + ' ' + HOK))
    const out = await r.guard('--staged')
    expect(out.code).toBe(1)
    // The refusal names the cause (no default branch) and its fix, within the 40-token line cap.
    const r3 = out.err.split('\n').find(l => l.startsWith('refused: '))
    expect(r3).toBe('refused: demo v build 1: R3: no default branch resolves, so the lane is judged high-risk; next: git push -u origin HEAD, or set ZHRN_DEFAULT_BRANCH=<branch>')
    expect(Buffer.byteLength(r3 ?? '')).toBeLessThanOrEqual(160)
    r.plan(planText(...HEAD, ...OKP, 'v: build 1 APPROVED full independent opus ' + r.git('rev-parse', 'HEAD') + ' ' + HOK))
    expect((await r.guard('--staged')).err).toContain('no default branch resolves')
    r.plan(planText(...HEAD, ...OKP, 'v: build 1 APPROVED gate same-session m ' + r.git('rev-parse', 'HEAD') + ' ' + HOK))
    r.env['ZHRN_DEFAULT_BRANCH'] = 'master'
    expect((await r.guard('--staged')).code).toBe(0)
  })

  test('a plan emptied to 0 bytes or deleted is refused like a removed block; the close move is not (finding 4)', async () => {
    const r = repo()
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): new')
    r.plan('')
    const empty = await r.guard()
    expect(empty.code).toBe(1)
    expect(empty.err).toContain('refused: demo block: the zhrn-plan block was removed')
    r.git('rm', '-q', '-f', PATH)
    const gone = await r.guard()
    expect(gone.code).toBe(1)
    expect(gone.err).toContain('refused: demo block: the plan was deleted')
    r.git('reset', '-q', '--hard')
    mkdirSync(join(r.dir, 'docs'), { recursive: true })
    r.git('mv', PATH, 'docs/demo.md')
    const moved = await r.guard()
    expect(moved.code).toBe(1)
    expect(moved.err).toContain('refused: demo block: the plan was deleted')
    r.git('reset', '-q', '--hard')
    r.plan(oldPlan('normal', [ENTRY.replace('bun test', 'test -f README.md')]), '.monows/plans/active/old.md')
    r.git('commit', '-q', '-m', 'docs(plan): old shape')
    r.plan('', '.monows/plans/active/old.md')
    expect((await r.guard()).err).toContain('refused: old Validation: entry removed or rewritten')
    // A block on top of a rewritten old body would hide the rewrite from the old-shape rule.
    const oldBody = oldPlan('normal', [ENTRY.replace('bun test', 'test -f README.md')])
    r.plan(planText(...HEAD, ...OKP).replace(/\n*$/, '\n') + oldBody.replace('APPROVED', 'REQUEST_CHANGES'), '.monows/plans/active/old.md')
    const hidden = await r.guard()
    expect(hidden.code).toBe(1)
    expect(hidden.err).toContain('refused: old block: a block was added over a changed plan body')
  })

  test('round 3: typechange, unmigratable old body, runnable deletion next, close-move exemption', async () => {
    const r = repo()
    const sh = (cmd: string): void => {
      const res = Bun.spawnSync(['sh', '-c', cmd], { cwd: r.dir, env: r.env, stdout: 'pipe', stderr: 'pipe' })
      if (res.exitCode !== 0) throw new Error(cmd + ': ' + res.stderr.toString())
    }
    const nextOf = (err: string): string => /; next: (.*)$/m.exec(err)?.[1] ?? ''
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): new')

    // 1: plan -> symlink (T) is refused, staged and in --range, and so is symlink -> a forged closed block.
    sh('rm ' + PATH + ' && ln -s ../../../README.md ' + PATH + ' && git add ' + PATH)
    const link = await r.guard()
    expect(link.code).toBe(1)
    expect(link.err).toContain('refused: demo block: a plan is a regular file')
    r.git('commit', '-q', '-m', 'docs(plan): symlink')
    expect((await r.guard('--range', 'HEAD~1..HEAD')).err).toContain('refused: demo block: a plan is a regular file')
    sh('rm ' + PATH)
    r.plan(planText('lane: tiny', 'base: ' + SHA + ' rc=0', 'phase: build', 'p: build 1 output\ttest -f README.md', 'v: build 1 APPROVED gate same-session m ' + SHA2 + ' ' + hash('output', 'test -f README.md'), 'close: ' + SHA2))
    const forged = await r.guard()
    expect(forged.code).toBe(1)
    expect(forged.err).toContain('refused: demo block: a plan is a regular file')
    r.git('commit', '-q', '-m', 'docs(plan): forged')
    expect((await r.guard('--range', 'HEAD~1..HEAD')).err).toContain('refused: demo block: a plan is a regular file')
    r.git('reset', '-q', '--hard', 'HEAD~2')

    // 3: the deletion next runs after git rm and after git mv, and the guard then passes.
    r.git('rm', '-q', PATH)
    const gone = await r.guard()
    expect(gone.code).toBe(1)
    sh(nextOf(gone.err))
    expect((await r.guard()).code).toBe(0)
    mkdirSync(join(r.dir, 'docs'), { recursive: true })
    r.git('mv', PATH, 'docs/demo.md')
    const moved = await r.guard()
    expect(moved.code).toBe(1)
    sh(nextOf(moved.err))
    expect((await r.guard()).code).toBe(0)
    r.git('reset', '-q', '--hard')

    // 4: the close move is exempt only when completed/<slug>.md arrives in the same diff.
    const COMPLETED = '.monows/plans/completed/demo.md'
    mkdirSync(join(r.dir, '.monows/plans/completed'), { recursive: true })
    r.git('mv', PATH, COMPLETED)
    expect((await r.guard()).err).not.toContain('the plan was deleted')
    r.git('commit', '-q', '-m', 'docs(plan): moved', '--no-verify')
    r.plan(planText(...HEAD, ...OKP))
    r.git('commit', '-q', '-m', 'docs(plan): again')
    r.git('rm', '-q', PATH)
    const again = await r.guard()
    expect(again.code).toBe(1)
    expect(again.err).toContain('refused: demo block: the plan was deleted')
    r.git('reset', '-q', '--hard')
    // 4b: a rename onto completed/<slug>.md from another plan is not the close move (judge-guard round 3).
    const DECOY = '.monows/plans/completed/decoy.md'
    r.plan(planText('lane: tiny', 'base: ' + SHA + ' rc=0', 'phase: build', 'p: build 1 output\ttest -f README.md', 'v: build 1 APPROVED gate same-session m ' + SHA2 + ' ' + hash('output', 'test -f README.md'), 'close: ' + SHA2), DECOY)
    r.git('commit', '-q', '-m', 'docs(plan): decoy')
    r.git('rm', '-q', COMPLETED)
    r.git('commit', '-q', '-m', 'docs(plan): free the name', '--no-verify')
    r.git('rm', '-q', PATH)
    r.git('mv', DECOY, COMPLETED)
    const swap = await r.guard()
    expect(swap.code).toBe(1)
    expect(swap.err).toContain('refused: demo block: the plan was deleted')
    r.git('commit', '-q', '-m', 'docs(plan): swap', '--no-verify')
    expect((await r.guard('--range', 'HEAD~1..HEAD')).err).toContain('refused: demo block: the plan was deleted')
    r.git('reset', '-q', '--hard', 'HEAD~3')

    // 2: a block over a byte-identical old body that migrate refuses fails closed.
    const OLD = '.monows/plans/active/old.md'
    const body = oldPlan('normal', [ENTRY.replace('bun test', 'test -f README.md')])
    r.plan(body, OLD)
    r.git('commit', '-q', '-m', 'docs(plan): old shape')
    r.plan(planText('lane: tiny', 'base: ' + SHA + ' rc=0', 'phase: build', 'p: build 1 output\ttest -f README.md', 'close: ' + SHA2).replace(/# demo\n$/, '') + body, OLD)
    const unmig = await r.guard()
    expect(unmig.code).toBe(1)
    expect(unmig.err).toContain('refused: old block: a block was added over an old-shape plan that zhrn plan migrate refuses')
    expect(unmig.err).toContain('then zhrn plan migrate --plan old')
  })

  test('usage errors exit 2 and a git failure exits 3', async () => {
    const r = repo()
    expect((await r.guard('--range', 'nodots')).code).toBe(2)
    expect((await r.guard('--bogus')).code).toBe(2)
    expect((await r.guard('--trailer', 'check')).code).toBe(2)
    const bad = await r.guard('--range', 'nope..HEAD')
    expect(bad.code).toBe(3)
    expect(bad.err).toStartWith('error: zhrn plan guard: git diff')
  })

  test('--trailer prepare adds the trailer from the staged block and check enforces it', async () => {
    const r = repo()
    r.plan(planText(...HEAD, ...OKP))
    const msg = join(r.dir, 'MSG')
    writeFileSync(msg, 'docs(plan): new\n')
    expect((await r.guard('--trailer', 'check', msg)).err).toContain('refused: trailer: missing "Plan: demo phase: build"')
    expect((await r.guard('--trailer', 'prepare', msg)).code).toBe(0)
    expect(readFileSync(msg, 'utf8')).toBe('docs(plan): new\n\nPlan: demo phase: build\n')
    expect((await r.guard('--trailer', 'check', msg)).code).toBe(0)
    writeFileSync(msg, 'docs(plan): new\n\nPlan: demo phase: ship\n')
    const wrong = await r.guard('--trailer', 'check', msg)
    expect(wrong.code).toBe(1)
    expect(wrong.err).toContain('does not match the staged block')
  })
})
