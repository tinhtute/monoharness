import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBlock, serializeBlock, serializeRecord } from '../../../src/plan/block'
import { mergeBlocks, mergeBody, recordKey, runMerge, runMergeWith, sortRecords } from '../../../src/plan/merge'
import type { BlockCodec } from '../../../src/plan/merge'
import type { Block, BlockRecord, Phase, ProofSet, VLine } from '../../../src/plan/types'

// ── Generators (seeded, so a failure names its seed) ────────────────────────

function prng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PHASES: Phase[] = [
  { name: 'build', after: [] },
  { name: 'alpha', after: ['build'] },
  { name: 'ship', after: ['build', 'alpha'] },
]
const sha = (n: number) => n.toString(16).padStart(40, '0')

function vLine(phase: string, seq: number, salt = 0): VLine {
  if ((seq + salt) % 3 === 0) {
    return { kind: 'v', phase, seq, verdict: 'BLOCKED', mode: null, judge: null, judgeModel: null, judgedSha: null, proofHash: null }
  }
  return {
    kind: 'v',
    phase,
    seq,
    verdict: salt === 0 ? 'APPROVED' : 'REQUEST_CHANGES',
    mode: 'gate',
    judge: 'independent',
    judgeModel: 'model-x',
    judgedSha: sha(seq * 7 + salt),
    proofHash: sha(seq + 1000).slice(28),
  }
}
function pLine(phase: string, seq: number, salt = 0): ProofSet {
  return { kind: 'p', phase, seq, classes: ['output', 'unit'], proofs: [`cmd ${phase} ${seq} ${salt}`] }
}

/** Every record that can exist, one per key, so two blocks drawn from it never clash. */
const UNIVERSE: BlockRecord[] = [
  ...PHASES.flatMap((p) => [1, 2, 3, 4].flatMap((seq) => [pLine(p.name, seq), vLine(p.name, seq)])),
  { kind: 'close', sha: sha(99) },
]

function shuffled<T>(items: T[], rnd: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[out[i], out[j]] = [out[j] as T, out[i] as T]
  }
  return out
}
/** A block as a verb leaves it: lines in the order given, `close` last as the grammar wants. */
function block(given: BlockRecord[]): Block {
  const records = [...given.filter((r) => r.kind !== 'close'), ...given.filter((r) => r.kind === 'close')]
  return { version: 1, lane: 'normal', base: { sha: sha(1), rc: 0 }, phases: PHASES, records }
}
/** An ancestor and three descendants, each the ancestor plus its own lines in append order. */
function family(seed: number): { o: Block; a: Block; b: Block; c: Block } {
  const rnd = prng(seed)
  const base = shuffled(UNIVERSE, rnd).filter(() => rnd() < 0.3)
  const grow = () => block([...base, ...shuffled(UNIVERSE, rnd).filter((r) => !base.includes(r) && rnd() < 0.3)])
  return { o: block(base), a: grow(), b: grow(), c: grow() }
}
function merged(o: Block | null, a: Block, b: Block): Block {
  const m = mergeBlocks(o, a, b)
  if (!m.ok) throw new Error(`unexpected conflict: ${m.field}: ${m.rule}`)
  return m.block
}
const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1)

const OPEN = '---\nzhrn-plan: 1\n'
const CLOSE = '---\n'
const codec: BlockCodec = { parseBlock, serializeBlock }

const dir = mkdtempSync(join(tmpdir(), 'zhrn-merge-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let run = 0
/** Runs the driver on three texts the way git does; returns the exit code, %A afterwards and stderr. */
function drive(o: string, a: string, b: string): { code: number; out: string; err: string } {
  const [O, A, B] = ['o', 'a', 'b'].map((n) => join(dir, `${run}-${n}`)) as [string, string, string]
  run++
  writeFileSync(O, o, 'latin1')
  writeFileSync(A, a, 'latin1')
  writeFileSync(B, b, 'latin1')
  let err = ''
  const code = runMergeWith({ codec, stderr: (t) => void (err += t) }, O, A, B, '.monows/plans/active/x.md')
  return { code, out: readFileSync(A, 'latin1'), err }
}
const BODY = '# Plan\n\n## Goal\n- one\n\n## Map\n- two\n\n## Log\n- three\n'

// ── Block union ─────────────────────────────────────────────────────────────

describe('mergeBlocks', () => {
  test('is the union by (kind, phase, seq)', () => {
    for (const seed of SEEDS) {
      const { o, a, b } = family(seed)
      const m = merged(o, a, b)
      const want = new Set([...o.records, ...a.records, ...b.records].map(recordKey))
      expect(new Set(m.records.map(recordKey))).toEqual(want)
      expect(m.records.length).toBe(want.size)
      for (const r of [...a.records, ...b.records]) expect(m.records).toContainEqual(r)
    }
  })

  test('commutative: swapping the sides gives the same block', () => {
    for (const seed of SEEDS) {
      const { o, a, b } = family(seed)
      expect(codec.serializeBlock(merged(o, b, a))).toBe(codec.serializeBlock(merged(o, a, b)))
      expect(codec.serializeBlock(merged(null, b, a))).toBe(codec.serializeBlock(merged(null, a, b)))
    }
  })

  test('idempotent: merging a side in again changes nothing', () => {
    for (const seed of SEEDS) {
      const { o, a, b } = family(seed)
      const m = merged(o, a, b)
      expect(merged(o, m, b)).toEqual(m)
      expect(merged(o, a, m)).toEqual(m)
      expect(merged(o, m, m)).toEqual(m)
      expect(merged(m, m, m)).toEqual(m)
      expect(merged(a, a, a)).toEqual({ ...a, records: sortRecords(a.records) })
    }
  })

  test('convergent: three sides reach one block in any merge order', () => {
    for (const seed of SEEDS) {
      const { o, a, b, c } = family(seed)
      const want = codec.serializeBlock(merged(o, merged(o, a, b), c))
      expect(codec.serializeBlock(merged(o, a, merged(o, b, c)))).toBe(want)
      expect(codec.serializeBlock(merged(o, merged(o, c, a), b))).toBe(want)
      expect(codec.serializeBlock(merged(o, merged(o, b, c), a))).toBe(want)
      // A criss-cross: each side already holds the other's first merge.
      expect(codec.serializeBlock(merged(a, merged(o, a, b), merged(o, a, c)))).toBe(want)
    }
  })

  test('the result does not depend on the order of lines in the inputs', () => {
    for (const seed of SEEDS) {
      const { o, a, b } = family(seed)
      const rnd = prng(seed + 7)
      const mixed = (x: Block) => ({ ...x, records: shuffled(x.records, rnd) })
      expect(merged(mixed(o), mixed(a), mixed(b))).toEqual(merged(o, a, b))
    }
  })

  test('orders by phase name, then seq, then p before v, close last', () => {
    const records: BlockRecord[] = [
      { kind: 'close', sha: sha(5) },
      vLine('ship', 1),
      vLine('build', 2),
      pLine('alpha', 1),
      vLine('build', 1),
      pLine('build', 2),
      pLine('build', 1),
    ]
    expect(merged(null, block(records), block([])).records.map(recordKey)).toEqual([
      'p\talpha\t1',
      'p\tbuild\t1',
      'v\tbuild\t1',
      'p\tbuild\t2',
      'v\tbuild\t2',
      'v\tship\t1',
      'close',
    ])
  })

  test('conflict: one v seq written differently on the two sides', () => {
    const o = block([pLine('build', 1)])
    const a = block([...o.records, vLine('build', 1)])
    const b = block([...o.records, vLine('build', 1, 1)])
    for (const m of [mergeBlocks(o, a, b), mergeBlocks(o, b, a), mergeBlocks(null, a, b)]) {
      expect(m).toEqual({ ok: false, field: 'build v seq 1', rule: 'duplicate seq with different bytes' })
    }
  })

  test('conflict: one p seq written differently on the two sides', () => {
    const a = block([pLine('ship', 2)])
    const b = block([pLine('ship', 2, 1)])
    expect(mergeBlocks(block([]), a, b)).toMatchObject({ ok: false, field: 'ship p seq 2' })
  })

  test('conflict: every generated clash of one key is refused, whatever else merges', () => {
    for (const seed of SEEDS) {
      const { o, a, b } = family(seed)
      const rnd = prng(seed + 13)
      const phase = (PHASES[Math.floor(rnd() * PHASES.length)] as Phase).name
      const fresh = { ...a, records: a.records.filter((r) => recordKey(r) !== `v\t${phase}\t9`) }
      const left = { ...fresh, records: [...fresh.records, vLine(phase, 9)] }
      const right = { ...b, records: [...b.records, { ...vLine(phase, 9), judgedSha: sha(seed + 5000), verdict: 'APPROVED' as const, mode: 'full' as const, judge: 'independent' as const, judgeModel: 'm', proofHash: sha(1).slice(28) }] }
      expect(mergeBlocks(o, left, right).ok).toBe(false)
      expect(mergeBlocks(o, right, left).ok).toBe(false)
    }
  })

  test('the same seq with the same bytes on both sides is not a conflict', () => {
    const a = block([vLine('build', 1), vLine('alpha', 1)])
    const b = block([vLine('build', 1), vLine('ship', 1)])
    expect(merged(block([]), a, b).records).toHaveLength(3)
  })

  test('a p line and a v line of one phase share a seq without conflict', () => {
    expect(merged(null, block([pLine('build', 1)]), block([vLine('build', 1)])).records).toHaveLength(2)
  })

  test('close: one side or the same sha merges, two shas conflict', () => {
    const closed = (n: number) => block([{ kind: 'close', sha: sha(n) }])
    expect(merged(block([]), closed(1), block([vLine('build', 1)])).records).toHaveLength(2)
    expect(merged(block([]), closed(1), closed(1)).records).toHaveLength(1)
    expect(mergeBlocks(block([]), closed(1), closed(2))).toMatchObject({ ok: false, field: 'close' })
  })

  test('header fields: the changed side wins, two different changes conflict', () => {
    const o = block([])
    const high: Block = { ...o, lane: 'high-risk' }
    expect(merged(o, high, o).lane).toBe('high-risk')
    expect(merged(o, o, high).lane).toBe('high-risk')
    expect(mergeBlocks(o, high, { ...o, lane: 'tiny' })).toMatchObject({ ok: false, field: 'lane' })
    expect(mergeBlocks(null, high, o)).toMatchObject({ ok: false, field: 'lane' })
    expect(mergeBlocks(o, { ...o, base: { sha: sha(2), rc: 0 } }, { ...o, base: { sha: sha(3), rc: 0 } })).toMatchObject({ ok: false, field: 'base' })
    expect(mergeBlocks(o, { ...o, phases: PHASES.slice(0, 2) }, { ...o, phases: PHASES.slice(1) })).toMatchObject({ ok: false, field: 'phase' })
  })
})

// ── Body ────────────────────────────────────────────────────────────────────

describe('mergeBody', () => {
  test('merges changes to different lines through git merge-file', () => {
    const a = BODY.replace('- one', '- ONE')
    const b = BODY.replace('- three', '- THREE')
    const want = BODY.replace('- one', '- ONE').replace('- three', '- THREE')
    expect(mergeBody(BODY, a, b)).toEqual({ text: want, clean: true })
    expect(mergeBody(BODY, b, a)).toEqual({ text: want, clean: true })
  })

  test('leaves conflict markers when both sides change one line', () => {
    const m = mergeBody(BODY, BODY.replace('- two', '- ours'), BODY.replace('- two', '- theirs'))
    expect(m?.clean).toBe(false)
    expect(m?.text).toContain('<<<<<<< ours\n- ours\n')
    expect(m?.text).toContain('>>>>>>> theirs\n')
  })

  test('keeps bytes that are not UTF-8', () => {
    const odd = 'caf\xe9 \xff\xfe\n'
    expect(mergeBody(BODY, BODY + odd, BODY.replace('- one', '- 1'))?.text).toBe(BODY.replace('- one', '- 1') + odd)
  })
})

// ── Driver ──────────────────────────────────────────────────────────────────

describe('runMergeWith', () => {
  const file = (b: Block, body = BODY) => codec.serializeBlock(b) + body

  test('writes the union and the merged body into %A, the same bytes in both orders', () => {
    for (const seed of SEEDS.slice(0, 12)) {
      const { o, a, b } = family(seed)
      const ours = file(a, BODY.replace('- one', `- one ${seed}`))
      const theirs = file(b, BODY.replace('- three', `- three ${seed}`))
      const ab = drive(file(o), ours, theirs)
      const ba = drive(file(o), theirs, ours)
      expect(ab.code).toBe(0)
      expect(ba.code).toBe(0)
      expect(ba.out).toBe(ab.out)
      expect(ab.out).toBe(file(merged(o, a, b), BODY.replace('- one', `- one ${seed}`).replace('- three', `- three ${seed}`)))
      // Idempotent and convergent on bytes: merging a side into the result again is a no-op.
      expect(drive(file(o), ab.out, theirs).out).toBe(ab.out)
      expect(drive(ours, ab.out, ab.out).out).toBe(ab.out)
    }
  }, 60_000)

  test('every line of both sides is in the result byte for byte', () => {
    const { o, a, b } = family(4)
    const out = drive(file(o), file(a), file(b)).out
    for (const r of [...a.records, ...b.records]) expect(out).toContain('\n' + serializeRecord(r) + '\n')
  })

  test('duplicate seq: exit 1, one refusal line, %A untouched', () => {
    const o = block([pLine('build', 1)])
    const ours = file(block([...o.records, vLine('build', 1)]))
    const theirs = file(block([...o.records, vLine('build', 1, 1)]))
    const r = drive(file(o), ours, theirs)
    expect(r.code).toBe(1)
    expect(r.out).toBe(ours)
    expect(r.err).toBe(
      'refused: build v seq 1: duplicate seq with different bytes; next: resolve .monows/plans/active/x.md by hand, then git add .monows/plans/active/x.md\n',
    )
  })

  test('body conflict: exit 1, the block is merged and the body carries markers', () => {
    const o = block([])
    const r = drive(
      file(o),
      file(block([vLine('build', 1)]), BODY.replace('- two', '- ours')),
      file(block([vLine('ship', 1)]), BODY.replace('- two', '- theirs')),
    )
    expect(r.code).toBe(1)
    expect(r.out.startsWith(codec.serializeBlock(merged(o, block([vLine('build', 1)]), block([vLine('ship', 1)]))))).toBe(true)
    expect(r.out).toContain('<<<<<<< ours\n')
    expect(r.err).toStartWith('refused: body: ')
  })

  test('no ancestor (both sides added the plan): union when the headers agree', () => {
    const r = drive('', file(block([vLine('build', 1)])), file(block([vLine('alpha', 1)])))
    expect(r.code).toBe(0)
    expect(r.out).toBe(file(merged(null, block([vLine('build', 1)]), block([vLine('alpha', 1)]))))
  })

  test('no block anywhere (old shape): the whole file goes through git merge-file', () => {
    const old = '---\nstatus: active\n---\n' + BODY
    const r = drive(old, old.replace('- one', '- ONE'), old.replace('- three', '- THREE'))
    expect(r.code).toBe(0)
    expect(r.out).toBe(old.replace('- one', '- ONE').replace('- three', '- THREE'))
  })

  test('a block on one side only, or a malformed block: exit 1, %A untouched', () => {
    const old = '---\nstatus: active\n---\n' + BODY
    const one = drive(old, file(block([])), old + 'x\n')
    expect(one.code).toBe(1)
    expect(one.out).toBe(file(block([])))
    expect(one.err).toStartWith('refused: zhrn-plan: the block is on one side')
    const bad = drive(file(block([])), file(block([vLine('build', 1)])), OPEN + 'lane: normal\nphase: build\nv: build 0 nonsense\n' + CLOSE + BODY)
    expect(bad.code).toBe(1)
    expect(bad.out).toBe(file(block([vLine('build', 1)])))
    expect(bad.err).toStartWith('refused: v: theirs line 5: ')
  })

  test('an unreadable file: exit 3', () => {
    let err = ''
    const code = runMergeWith({ codec, stderr: (t) => void (err += t) }, join(dir, 'missing'), join(dir, 'missing'), join(dir, 'missing'), 'p.md')
    expect(code).toBe(3)
    expect(err).toStartWith('zhrn plan merge: ')
  })
})

describe('runMerge (block.ts, as git calls it)', () => {
  const fixture = (name: string) => readFileSync(join(import.meta.dir, '..', '..', 'fixtures', 'plan-block', name), 'latin1')

  test('merges two appends over the ancestor to the same bytes in both orders', async () => {
    const o = fixture('new.md')
    const parsed = parseBlock(o)
    if (!parsed.ok) throw new Error('fixture does not parse')
    const phase = (parsed.block.phases[0] as Phase).name
    const other = (parsed.block.phases[1] as Phase).name
    const add = (line: string, text = o) => text.slice(0, parsed.end - CLOSE.length) + line + '\n' + text.slice(parsed.end - CLOSE.length)
    const ours = add(serializeRecord(vLine(phase, 1)))
    const theirs = add(serializeRecord(vLine(other, 1)))
    const outs: string[] = []
    for (const [x, y] of [[ours, theirs], [theirs, ours]] as const) {
      const [O, A, B] = ['o', 'a', 'b'].map((n) => join(dir, `real-${outs.length}-${n}`)) as [string, string, string]
      writeFileSync(O, o, 'latin1')
      writeFileSync(A, x, 'latin1')
      writeFileSync(B, y, 'latin1')
      expect(await runMerge(O, A, B, 'plan.md')).toBe(0)
      outs.push(readFileSync(A, 'latin1'))
    }
    expect(outs[1]).toBe(outs[0] as string)
    const out = parseBlock(outs[0] as string)
    if (!out.ok) throw new Error('result does not parse')
    expect((outs[0] as string).slice(out.end)).toBe(o.slice(parsed.end))
    expect(outs[0]).toContain('\n' + serializeRecord(vLine(phase, 1)) + '\n')
    expect(outs[0]).toContain('\n' + serializeRecord(vLine(other, 1)) + '\n')
    for (const r of parsed.block.records) expect(outs[0]).toContain('\n' + serializeRecord(r) + '\n')
  })

  test('a file already in merge order comes back unchanged', async () => {
    const text = fixture('merge-sorted.md')
    const [O, A, B] = ['o', 'a', 'b'].map((n) => join(dir, `sorted-${n}`)) as [string, string, string]
    for (const path of [O, A, B]) writeFileSync(path, text, 'latin1')
    expect(await runMerge(O, A, B, 'plan.md')).toBe(0)
    expect(readFileSync(A, 'latin1')).toBe(text)
  })
})
