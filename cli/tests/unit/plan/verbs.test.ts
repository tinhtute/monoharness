import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBlock } from '../../../src/plan/block'
import { runVerbWith, type VerbDeps } from '../../../src/plan/verbs'
import { EXIT, WRITING_VERBS, type PlanContext, type VerbName, type WritingVerb } from '../../../src/plan/types'

const HEAD = 'c0ffee'.padEnd(40, '0')
const ACTIVE = '.monows/plans/active'
const REFUSAL = /^refused: [^:\n]+: [^;\n]+; next: (zhrn|git) [^\n]+\n$/

function fakeDeps(rcs: Record<string, number> = {}): VerbDeps & { ran: string[] } {
  const ran: string[] = []
  return {
    ran,
    resolveHead: async () => HEAD,
    runProof: async (cmd) => {
      ran.push(cmd)
      return rcs[cmd] ?? 0
    },
  }
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'zhrn-verbs-'))
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, ACTIVE), { recursive: true })
  return root
}

interface Run {
  code: number
  out: string
  err: string
}

async function run(root: string, verb: VerbName, args: string[], deps: VerbDeps = fakeDeps()): Promise<Run> {
  let out = ''
  let err = ''
  const ctx: PlanContext = { cwd: root, env: {}, stdout: (t) => (out += t), stderr: (t) => (err += t) }
  const code = await runVerbWith(verb, args, ctx, deps)
  return { code, out, err }
}

const plan = (root: string, slug = 'alpha'): string => join(root, ACTIVE, `${slug}.md`)
const bytes = (root: string, slug = 'alpha'): string => readFileSync(plan(root, slug), 'latin1')

const NEW_ARGS = (lane: string) => [
  'alpha', '--lane', lane,
  '--phase', 'build', '--classes', 'unit,output', '--proof', 'bun test', '--proof', 'true',
  '--phase', 'ship', '--after', 'build', '--classes', 'integration', '--proof', 'bash ci.sh',
]
const GATE = (phase: string, verdict = 'APPROVED', mode = 'full', judge = 'independent') => [
  phase, '--verdict', verdict, '--mode', mode, '--judge', judge, '--judge-model', 'claude-fable-5-2',
]

async function fresh(lane = 'high-risk'): Promise<string> {
  const root = repo()
  const r = await run(root, 'new', NEW_ARGS(lane))
  expect(r.code).toBe(EXIT.OK)
  return root
}

describe('new', () => {
  test('creates the plan: block with base from the proofs on HEAD, body "# <slug>"', async () => {
    const root = repo()
    const deps = fakeDeps({ 'bash ci.sh': 4 })
    const r = await run(root, 'new', NEW_ARGS('normal'), deps)
    expect(r).toEqual({ code: 0, out: 'base: c0ffee0 rc=4\n', err: '' })
    expect(deps.ran).toEqual(['bun test', 'true', 'bash ci.sh'])
    expect(bytes(root)).toBe(
      [
        '---', 'zhrn-plan: 1', 'lane: normal', `base: ${HEAD} rc=4`,
        'phase: build', 'phase: ship', 'after: ship build',
        'p: build 1 output,unit\tbun test\ttrue', 'p: ship 1 integration\tbash ci.sh',
        '---', '# alpha', '',
      ].join('\n'),
    )
  })
  test('prepends the block to a block-less plan, body bytes untouched', async () => {
    const root = repo()
    const body = '# alpha\n\n## Log\n- 2026 — café — ünïcode\n'
    writeFileSync(plan(root), body)
    expect((await run(root, 'new', NEW_ARGS('tiny'))).code).toBe(0)
    const after = readFileSync(plan(root))
    const parsed = parseBlock(after.toString('latin1'))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(after.subarray(parsed.end).equals(Buffer.from(body))).toBe(true)
  })
  test('refuses a plan that already has a block, file unchanged', async () => {
    const root = await fresh()
    const before = bytes(root)
    const r = await run(root, 'new', NEW_ARGS('tiny'))
    expect(r.code).toBe(EXIT.REFUSED)
    expect(r.err).toMatch(REFUSAL)
    expect(bytes(root)).toBe(before)
  })
  test('PLAN-SHAPE: a phase without a proof or classes is refused, nothing written', async () => {
    const root = repo()
    for (const args of [
      ['alpha', '--lane', 'normal', '--phase', 'build', '--classes', 'unit'],
      ['alpha', '--lane', 'normal', '--phase', 'build', '--proof', 'true'],
      ['alpha', '--lane', 'normal', '--phase', 'build', '--after', 'nope', '--classes', 'unit', '--proof', 'true'],
    ]) {
      const r = await run(root, 'new', args)
      expect(r.code).toBe(EXIT.REFUSED)
      expect(r.err).toMatch(REFUSAL)
    }
    expect(readdirSync(join(root, ACTIVE))).toEqual([])
  })
  test('usage errors exit 2', async () => {
    const root = repo()
    expect((await run(root, 'new', ['alpha', '--phase', 'b', '--classes', 'unit', '--proof', 'x'])).code).toBe(EXIT.USAGE)
    expect((await run(root, 'new', ['alpha', '--lane', 'huge'])).code).toBe(EXIT.USAGE)
    expect((await run(root, 'new', ['alpha', '--lane', 'tiny', '--proof', 'x'])).code).toBe(EXIT.USAGE)
  })
})

/**
 * Asserts the write: exactly one line added directly above the closing
 * delimiter, no line removed or changed, body bytes identical, no temp file.
 */
function expectOneAppendedLine(before: string, after: string): string {
  const pb = parseBlock(before)
  const pa = parseBlock(after)
  expect(pb.ok && pa.ok).toBe(true)
  if (!pb.ok || !pa.ok) return ''
  expect(after.slice(pa.end)).toBe(before.slice(pb.end))
  const b = before.slice(0, pb.end).split('\n')
  const a = after.slice(0, pa.end).split('\n')
  expect(a.length).toBe(b.length + 1)
  const k = b.length - 2 // index of the closing ---
  expect(a.slice(0, k)).toEqual(b.slice(0, k))
  expect(a.slice(k + 1)).toEqual(b.slice(k))
  return a[k] as string
}

// For each writing verb: a plan state where it is valid, the argv, the line it must append.
const WRITES: Record<WritingVerb, { setup: (root: string) => Promise<void>; args: string[]; line: RegExp }> = {
  gate: { setup: async () => {}, args: GATE('build'), line: new RegExp(`^v: build 1 APPROVED full independent claude-fable-5-2 ${HEAD} [0-9a-f]{12}$`) },
  amend: { setup: async () => {}, args: ['ship', '--classes', 'unit', '--proof', 'bash ci.sh --all'], line: /^p: ship 2 unit\tbash ci\.sh --all$/ },
  block: { setup: async () => {}, args: ['ship'], line: /^v: ship 1 BLOCKED - - - - -$/ },
  unblock: {
    setup: async (root) => void (await run(root, 'block', ['ship'])),
    args: ['ship'],
    line: /^v: ship 2 UNBLOCKED - - - - -$/,
  },
  close: {
    setup: async (root) => {
      await run(root, 'gate', GATE('build'))
      await run(root, 'gate', GATE('ship'))
    },
    args: [],
    line: new RegExp(`^close: ${HEAD}$`),
  },
}

describe('each writing verb appends exactly one block line (R5)', () => {
  test('the table covers WRITING_VERBS', () => {
    expect(Object.keys(WRITES).sort()).toEqual([...WRITING_VERBS].sort())
  })
  for (const verb of WRITING_VERBS) {
    test(verb, async () => {
      const root = await fresh()
      writeFileSync(plan(root), bytes(root) + 'body — keeps its bytes\n', 'latin1')
      const w = WRITES[verb]
      await w.setup(root)
      const before = bytes(root)
      const r = await run(root, verb, w.args)
      expect(r).toEqual({ code: 0, out: '', err: '' })
      expect(expectOneAppendedLine(before, bytes(root))).toMatch(w.line)
      expect(readdirSync(join(root, ACTIVE))).toEqual(['alpha.md'])
    })
  }
})

async function expectRefused(root: string, verb: VerbName, args: string[], field: string): Promise<void> {
  const before = bytes(root)
  const r = await run(root, verb, args)
  expect(r.code).toBe(EXIT.REFUSED)
  expect(r.out).toBe('')
  expect(r.err).toMatch(REFUSAL)
  expect(r.err.startsWith(`refused: ${field}: `)).toBe(true)
  expect(Math.ceil(r.err.length / 4)).toBeLessThanOrEqual(40)
  expect(bytes(root)).toBe(before)
  // The suggested next command must be runnable: not a usage error (exit 2).
  const next = r.err.slice(r.err.indexOf('; next: ') + 8).trim()
  if (next.startsWith('zhrn plan ') && !next.includes('<') && !next.includes('...')) {
    const [nv, ...nargs] = next.slice('zhrn plan '.length).split(' ')
    const probe = await run(root, nv as VerbName, nargs)
    expect(probe.code).not.toBe(EXIT.USAGE)
  }
}

describe('refusals leave the file byte-identical (R6)', () => {
  test('gate: unknown phase', async () => {
    expect.hasAssertions()
    await expectRefused(await fresh(), 'gate', GATE('nope'), 'phase')
  })
  test('gate honours after:', async () => {
    expect.hasAssertions()
    await expectRefused(await fresh(), 'gate', GATE('ship'), 'after')
  })
  test('gate: after: is not met by REQUEST_CHANGES', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await run(root, 'gate', GATE('build', 'REQUEST_CHANGES'))
    await expectRefused(root, 'gate', GATE('ship'), 'after')
  })
  test('gate: after: is met by APPROVE_WITH_REQUESTS', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await run(root, 'gate', GATE('build', 'APPROVE_WITH_REQUESTS'))
    expect((await run(root, 'gate', GATE('ship'))).code).toBe(0)
  })
  test('gate: blocked phase', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await run(root, 'block', ['build'])
    await expectRefused(root, 'gate', GATE('build'), 'verdict')
  })
  test('gate: no base line', async () => {
    expect.hasAssertions()
    const root = repo()
    writeFileSync(plan(root), '---\nzhrn-plan: 1\nlane: tiny\nphase: a\np: a 1 output\ttrue\n---\n')
    await expectRefused(root, 'gate', GATE('a'), 'base')
  })
  test('block twice, unblock when not blocked', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await expectRefused(root, 'unblock', ['build'], 'verdict')
    await run(root, 'block', ['build'])
    await expectRefused(root, 'block', ['build'], 'verdict')
  })
  test('amend with the same proof set', async () => {
    expect.hasAssertions()
    await expectRefused(await fresh(), 'amend', ['ship', '--classes', 'integration', '--proof', 'bash ci.sh'], 'proof')
  })
  test('close: a phase without an approvable v line', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await run(root, 'gate', GATE('build'))
    await expectRefused(root, 'close', [], 'verdict')
  })
  test('close: an approval made stale by amend', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await run(root, 'gate', GATE('build'))
    await run(root, 'gate', GATE('ship'))
    await run(root, 'amend', ['build', '--classes', 'unit', '--proof', 'bun test --all'])
    await expectRefused(root, 'close', [], 'proof_hash')
  })
  test('close high-risk: same-session judge refused (Q16)', async () => {
    expect.hasAssertions()
    const root = await fresh('high-risk')
    await run(root, 'gate', GATE('build'))
    await run(root, 'gate', GATE('ship', 'APPROVED', 'full', 'same-session'))
    await expectRefused(root, 'close', [], 'judge')
  })
  test('close high-risk: mode gate refused', async () => {
    expect.hasAssertions()
    const root = await fresh('high-risk')
    await run(root, 'gate', GATE('build', 'APPROVED', 'gate'))
    await run(root, 'gate', GATE('ship'))
    await expectRefused(root, 'close', [], 'judge')
  })
  test('close normal: same-session gate allowed, bounded refused', async () => {
    expect.hasAssertions()
    const root = await fresh('normal')
    await run(root, 'gate', GATE('build', 'APPROVED', 'gate', 'same-session'))
    await run(root, 'gate', GATE('ship', 'APPROVED', 'bounded', 'same-session'))
    await expectRefused(root, 'close', [], 'mode')
    await run(root, 'gate', GATE('ship', 'APPROVE_WITH_REQUESTS', 'gate', 'same-session'))
    expect((await run(root, 'close', [])).code).toBe(0)
  })
  test('close tiny: any approvable line', async () => {
    expect.hasAssertions()
    const root = await fresh('tiny')
    await run(root, 'gate', GATE('build', 'APPROVED', 'bounded', 'same-session'))
    await run(root, 'gate', GATE('ship', 'APPROVED', 'bounded', 'same-session'))
    expect((await run(root, 'close', [])).code).toBe(0)
  })
  test('every writing verb refuses on a closed plan', async () => {
    expect.hasAssertions()
    const root = await fresh()
    await run(root, 'gate', GATE('build'))
    await run(root, 'gate', GATE('ship'))
    expect((await run(root, 'close', [])).code).toBe(0)
    for (const verb of WRITING_VERBS) await expectRefused(root, verb, WRITES[verb].args, 'close')
  })
  test('old-shape plan: refused with migrate as next', async () => {
    expect.hasAssertions()
    const root = repo()
    writeFileSync(plan(root), '---\nstatus: active\nlane: normal\n---\n# alpha\n')
    await expectRefused(root, 'next', [], 'zhrn-plan')
  })
  test('malformed block: refused naming the field', async () => {
    expect.hasAssertions()
    const root = repo()
    writeFileSync(plan(root), '---\nzhrn-plan: 1\nlane: huge\n---\n')
    await expectRefused(root, 'status', [], 'lane')
  })
})

describe('next (R3: <= 40 tokens) and status', () => {
  test('walks a plan from new to close', async () => {
    const root = await fresh()
    const seen: string[] = []
    const next = async (): Promise<string> => {
      const r = await run(root, 'next', [])
      expect(r.code).toBe(0)
      expect(r.out.split('\n')).toHaveLength(2)
      expect(Math.ceil(Buffer.byteLength(r.out) / 4)).toBeLessThanOrEqual(40)
      seen.push(r.out)
      return r.out
    }
    expect(await next()).toBe('build open; next: zhrn plan gate build --verdict APPROVED --mode full --judge independent --judge-model <id>\n')
    await run(root, 'block', ['build'])
    expect(await next()).toBe('build BLOCKED; next: zhrn plan unblock build\n')
    await run(root, 'unblock', ['build'])
    await run(root, 'gate', GATE('build', 'REQUEST_CHANGES'))
    expect(await next()).toStartWith('build changes; next: zhrn plan gate build ')
    await run(root, 'gate', GATE('build'))
    expect(await next()).toStartWith('ship open; next: zhrn plan gate ship ')
    await run(root, 'gate', GATE('ship'))
    await run(root, 'amend', ['ship', '--classes', 'unit', '--proof', 'x'])
    expect(await next()).toStartWith('ship stale; next: zhrn plan gate ship ')
    await run(root, 'gate', GATE('ship'))
    expect(await next()).toBe('all phases done; next: zhrn plan close\n')
    await run(root, 'close', [])
    expect(await next()).toBe('closed c0ffee0; next: none\n')
  })
  test('a gate below the lane close rule is not done for next (agrees with close)', async () => {
    const root = await fresh('high-risk')
    await run(root, 'gate', GATE('build', 'APPROVED', 'gate', 'same-session'))
    await run(root, 'gate', GATE('ship'))
    const r = await run(root, 'next', [])
    expect(r.out).toBe('build lane; next: zhrn plan gate build --verdict APPROVED --mode full --judge independent --judge-model <id>\n')
    expect((await run(root, 'close', [])).code).toBe(EXIT.REFUSED)
    const n = await fresh('normal')
    await run(n, 'gate', GATE('build', 'APPROVED', 'bounded', 'same-session'))
    expect((await run(n, 'next', [])).out).toStartWith('build lane; next: zhrn plan gate build ')
  })
  test('next stays <= 40 tokens with the longest corpus slug and --plan', async () => {
    const root = repo()
    const slug = 'post-cutover-hardening'
    const args = [slug, '--lane', 'high-risk', '--phase', 'merge-migrate', '--classes', 'unit', '--proof', 'true']
    expect((await run(root, 'new', args)).code).toBe(0)
    writeFileSync(plan(root, 'zhrn-plan-state'), bytes(root, slug))
    const g = ['merge-migrate', '--verdict', 'REQUEST_CHANGES', '--mode', 'full', '--judge', 'independent', '--judge-model', 'claude-fable-5-2', '--plan', slug]
    for (const step of [null, g]) {
      if (step) expect((await run(root, 'gate', step)).code).toBe(0)
      const r = await run(root, 'next', ['--plan', slug])
      expect(Math.ceil(Buffer.byteLength(r.out) / 4)).toBeLessThanOrEqual(40)
    }
  })
  test('normal lane suggests a same-session gate', async () => {
    const r = await run(await fresh('normal'), 'next', [])
    expect(r.out).toContain('--mode gate --judge same-session')
  })
  test('status lists every phase', async () => {
    const root = await fresh()
    await run(root, 'gate', GATE('build'))
    const r = await run(root, 'status', [])
    expect(r).toEqual({ code: 0, err: '', out: 'plan alpha lane high-risk base c0ffee0 rc=0\nbuild done p1 v1\nship open p1 v0 after build\n' })
  })
  test('next and status read only the block: a body that is not text is fine', async () => {
    const root = await fresh()
    writeFileSync(plan(root), Buffer.concat([readFileSync(plan(root)), Buffer.from([0xff, 0x00, 0xfe, 0x0a])]))
    expect((await run(root, 'next', [])).code).toBe(0)
  })
})

describe('--plan selection (R15)', () => {
  test('required only when more than one plan is active, and echoed in next', async () => {
    const root = await fresh()
    expect((await run(root, 'next', [])).code).toBe(0)
    writeFileSync(plan(root, 'beta'), bytes(root))
    const r = await run(root, 'next', [])
    expect(r.code).toBe(EXIT.REFUSED)
    expect(r.err).toBe('refused: --plan: 2 plans are active (alpha, beta); next: zhrn plan status --plan alpha\n')
    const before = bytes(root, 'beta')
    expect((await run(root, 'gate', [...GATE('build'), '--plan', 'alpha'])).code).toBe(0)
    expect(bytes(root, 'beta')).toBe(before)
    expect((await run(root, 'next', ['--plan', 'alpha'])).out).toEndWith(' --plan alpha\n')
  })
  test('unknown --plan is refused', async () => {
    const r = await run(await fresh(), 'status', ['--plan', 'zeta'])
    expect(r.code).toBe(EXIT.REFUSED)
    expect(r.err).toMatch(REFUSAL)
  })
})

describe('usage', () => {
  test('bad enum, missing flag, extra argument exit 2 and write nothing', async () => {
    const root = await fresh()
    const before = bytes(root)
    for (const [verb, args] of [
      ['gate', ['build', '--verdict', 'BLOCKED', '--mode', 'full', '--judge', 'independent', '--judge-model', 'm']],
      ['gate', ['build', '--verdict', 'APPROVED', '--mode', 'full', '--judge', 'independent']],
      ['gate', [...GATE('build'), '--sha', 'HEAD']],
      ['close', ['now']],
      ['next', ['x']],
      ['amend', ['build', '--proof', 'x']],
    ] as [VerbName, string[]][]) {
      const r = await run(root, verb, args)
      expect(r.code).toBe(EXIT.USAGE)
      expect(r.err).toStartWith('usage: ')
    }
    expect(bytes(root)).toBe(before)
  })
  test('values the block grammar cannot hold exit 2 and write nothing', async () => {
    const root = await fresh()
    const before = bytes(root)
    expect((await run(root, 'gate', ['build', '--verdict', 'APPROVED', '--mode', 'full', '--judge', 'independent', '--judge-model', 'a b'])).code).toBe(EXIT.USAGE)
    expect((await run(root, 'amend', ['build', '--classes', 'unit', '--proof', ' x'])).code).toBe(EXIT.USAGE)
    expect(bytes(root)).toBe(before)
    const empty = repo()
    expect((await run(empty, 'new', ['alpha', '--lane', 'tiny', '--phase', 'Bad Name', '--classes', 'unit', '--proof', 'x'])).code).toBe(EXIT.USAGE)
    expect(readdirSync(join(empty, ACTIVE))).toEqual([])
  })
  test('gate --sha overrides HEAD', async () => {
    const root = await fresh()
    const sha = 'b'.repeat(40)
    await run(root, 'gate', [...GATE('build'), '--sha', sha])
    expect(bytes(root)).toContain(`claude-fable-5-2 ${sha} `)
  })
})

describe('outside a repository', () => {
  test('exit 3 (git error), nothing written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhrn-norepo-'))
    expect((await run(dir, 'next', [])).code).toBe(EXIT.INTERNAL)
    expect((await run(dir, 'new', ['alpha', '--lane', 'tiny', '--phase', 'a', '--classes', 'unit', '--proof', 'true'])).code).toBe(EXIT.INTERNAL)
    expect(readdirSync(dir)).toEqual([])
  })
})

describe('migrate seam', () => {
  test('without migrate.ts wired in: exit 3', async () => {
    const r = await run(await fresh(), 'migrate', [])
    expect(r.code).toBe(EXIT.INTERNAL)
  })
  test('with a migrate function: the selected plan is rewritten', async () => {
    const root = repo()
    const old = '# old\n- 2026-12-05T07:10:45Z — measure — start\n'
    writeFileSync(plan(root), old)
    let seen = ''
    const r = await run(root, 'migrate', [], { ...fakeDeps(), migrate: (t) => ((seen = t), `X${t}`) })
    expect(r.code).toBe(0)
    expect(seen).toBe(old) // decoded as UTF-8, so " — " matches
    expect(readFileSync(plan(root), 'utf8')).toBe(`X${old}`)
  })
})

describe('default deps against real git', () => {
  test('new runs the proofs on HEAD: base is HEAD and the highest rc', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhrn-verbs-git-'))
    // Strip GIT_* so a run from inside a git hook cannot touch the outer repository.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
    const git = (...a: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, env, stdout: 'pipe' })
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const head = git('rev-parse', 'HEAD').stdout.toString().trim()
    const { defaultDeps } = await import('../../../src/plan/verbs')
    let out = ''
    let err = ''
    const ctx: PlanContext = { cwd: root, env, stdout: (t) => (out += t), stderr: (t) => (err += t) }
    const saved = { ...process.env }
    for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]
    let code: number
    try {
      code = await runVerbWith('new', ['alpha', '--lane', 'tiny', '--phase', 'a', '--classes', 'output', '--proof', 'test -d .git', '--proof', 'exit 3'], ctx, defaultDeps)
    } finally {
      Object.assign(process.env, saved)
    }
    const r = { code, out, err }
    expect(r.code).toBe(0)
    expect(bytes(root)).toContain(`base: ${head} rc=3\n`)
  })
})
