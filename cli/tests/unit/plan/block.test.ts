import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BlockFormatError,
  appendRecord,
  blockEnd,
  closeLine,
  currentProofSet,
  lastVLine,
  nextSeq,
  parseBlock,
  parseRecord,
  proofSetHash,
  serializeBlock,
  serializeRecord,
} from '../../../src/plan/block'
import type { Block, ParsedBlock, VLine } from '../../../src/plan/types'

const FIXTURES = join(import.meta.dir, '../../fixtures/plan-block')
const names = readdirSync(FIXTURES).filter((name) => name.endsWith('.md')).sort()
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8')

function parsed(text: string): ParsedBlock {
  const result = parseBlock(text)
  if (!result.ok) throw new Error(`line ${result.line}: ${result.field}: ${result.rule}`)
  return result
}

const SHA = 'd0a5287b830db2c5ca2e02521ed45c696343d3a4'
const HEAD = `---\nzhrn-plan: 1\nlane: normal\nphase: a\nphase: b\n`
const P = 'p: a 1 output,unit\tbun test'
const V = `v: a 1 APPROVED full independent claude-fable-5-2 ${SHA} 0123456789ab`
const withLines = (...lines: string[]): string => `${HEAD}${lines.map((line) => `${line}\n`).join('')}---\n`

describe('fixtures', () => {
  test('the fixture set covers every record shape', () => {
    expect(names).toEqual([
      'amend.md',
      'append-order.md',
      'blocked.md',
      'closed.md',
      'hostile-body.md',
      'merge-sorted.md',
      'new.md',
      'no-base.md',
    ])
  })

  for (const name of names) {
    test(`${name}: parse then serialise is byte-identical`, () => {
      const text = read(name)
      const { block, end } = parsed(text)
      expect(serializeBlock(block)).toBe(text.slice(0, end))
      expect(serializeBlock(block) + text.slice(end)).toBe(text)
      expect(Buffer.from(text.slice(0, end), 'latin1').length).toBe(end)
      expect(blockEnd(new TextEncoder().encode(text))).toBe(end)
    })

    test(`${name}: every record line round-trips on its own`, () => {
      const text = read(name)
      const { block, end } = parsed(text)
      const lines = text.slice(0, end).split('\n').filter((line) => /^(p|v|close): /.test(line))
      expect(lines.length).toBe(block.records.length)
      block.records.forEach((record, index) => {
        expect(serializeRecord(record)).toBe(lines[index]!)
        expect(parseRecord(lines[index]!)).toEqual({ ok: true, record })
      })
    })

    test(`${name}: every gate line carries the hash of one of its phase's proof sets`, () => {
      const { block } = parsed(read(name))
      for (const record of block.records) {
        if (record.kind !== 'v' || record.proofHash === null) continue
        const hashes = block.records.flatMap((other) => (other.kind === 'p' && other.phase === record.phase ? [proofSetHash(other)] : []))
        expect(hashes).toContain(record.proofHash)
      }
    })
  }

  test('append order and merge order hold the same records', () => {
    const key = (block: Block): string[] => block.records.map((record) => serializeRecord(record)).sort()
    const appended = parsed(read('append-order.md')).block
    const merged = parsed(read('merge-sorted.md')).block
    expect(key(merged)).toEqual(key(appended))
    expect(merged.records.map(serializeRecord)).not.toEqual(appended.records.map(serializeRecord))
  })

  test('parsed values', () => {
    const { block } = parsed(read('amend.md'))
    expect(block.version).toBe(1)
    expect(block.lane).toBe('high-risk')
    expect(block.base).toEqual({ sha: '7c05f75d407c05f75d407c05f75d407c05f75d40', rc: 0 })
    expect(block.phases).toEqual([
      { name: 'measure', after: [] },
      { name: 'build', after: ['measure'] },
      { name: 'ship', after: ['measure', 'build'] },
    ])
    const current = currentProofSet(block, 'build')
    expect(current?.seq).toBe(2)
    expect(current?.classes).toEqual(['output', 'unit', 'integration'])
    expect(current?.proofs).toEqual([
      'cd cli && bun test tests/unit/plan',
      'bash scripts/ci/test-plan-guard.sh --range',
      'bash scripts/ci/test-plan-merge.sh',
    ])
    const last = lastVLine(block, 'build')
    expect(last).toEqual({
      kind: 'v',
      phase: 'build',
      seq: 2,
      verdict: 'APPROVED',
      mode: 'full',
      judge: 'independent',
      judgeModel: 'claude-fable-5-2',
      judgedSha: 'e4d2c5aeace4d2c5aeace4d2c5aeace4d2c5aeac',
      proofHash: proofSetHash(current!),
    })
    expect(nextSeq(block, 'v', 'build')).toBe(3)
    expect(nextSeq(block, 'p', 'build')).toBe(3)
    expect(nextSeq(block, 'v', 'ship')).toBe(1)
    expect(currentProofSet(block, 'nope')).toBeNull()
    expect(lastVLine(block, 'ship')).toBeNull()
    expect(closeLine(block)).toBeNull()
  })

  test('block and unblock lines carry no judge fields', () => {
    const { block } = parsed(read('blocked.md'))
    const lines = block.records.filter((record): record is VLine => record.kind === 'v' && record.phase === 'build')
    expect(lines.map((line) => line.verdict)).toEqual(['BLOCKED', 'UNBLOCKED', 'APPROVED'])
    expect(lines[0]).toEqual({ kind: 'v', phase: 'build', seq: 1, verdict: 'BLOCKED', mode: null, judge: null, judgeModel: null, judgedSha: null, proofHash: null })
  })

  test('a closed plan, and a block without base or records', () => {
    const closed = parsed(read('closed.md')).block
    expect(closeLine(closed)).toEqual({ kind: 'close', sha: '4aba350e1f4aba350e1f4aba350e1f4aba350e1f' })
    expect(closed.base?.rc).toBe(1)
    const bare = parsed(read('no-base.md'))
    expect(bare.block.base).toBeNull()
    expect(bare.block.records).toEqual([])
    expect(bare.end).toBe(read('no-base.md').length)
  })

  test('proof commands keep shell syntax byte for byte', () => {
    const ship = currentProofSet(parsed(read('new.md')).block, 'ship')
    expect(ship?.proofs).toEqual([
      "cd cli && bun test && ! git grep -n -e 'old-step.sh' -e 'No such CLI' -- ':!.monows/plans'",
      `bash -c 'd=$(mktemp -d) && bash cli/tests/fixtures/plan-corpus/reconstruct.sh "$d"'`,
      'gh pr checks | grep -c pass',
    ])
  })

  test('a v line is about 100 bytes', () => {
    for (const name of names) {
      for (const record of parsed(read(name)).block.records) {
        if (record.kind === 'v') expect(serializeRecord(record).length + 1).toBeLessThanOrEqual(128)
      }
    }
    expect(V.length + 1).toBe(104)
  })
})

describe('the body is never read', () => {
  test('whatever follows the closing delimiter changes nothing', () => {
    for (const name of names) {
      const text = read(name)
      const first = parsed(text)
      const head = text.slice(0, first.end)
      const bodies = [
        '',
        '---\nzhrn-plan: 1\nlane: bogus\n---\n',
        'v: a 1 NOPE\np: \n---\n',
        'status: active\r\nlane: high-risk\r\n---\r\n',
        '\u{0}\u{e9}\u{1f47e}\tno line break at the end',
      ]
      for (const body of bodies) expect(parseBlock(head + body)).toEqual(first)
    }
  })

  test('the parser does not touch a character past the delimiter', () => {
    const head = withLines(P, V)
    const text = head + 'body\n'.repeat(1000)
    const touched: number[] = []
    const spy = new Proxy(new String(text), {
      get(target, key) {
        const value = Reflect.get(target, key, target)
        if (key === 'indexOf') {
          return (search: string, from?: number) => {
            const at = text.indexOf(search, from)
            touched.push(at)
            return at
          }
        }
        if (key === 'slice') {
          return (start?: number, stop?: number) => {
            touched.push(stop ?? text.length)
            return text.slice(start, stop)
          }
        }
        return typeof value === 'function' ? value.bind(text) : value
      },
    }) as unknown as string
    const result = parseBlock(spy)
    expect(result).toEqual(parsed(text))
    expect(touched.length).toBeGreaterThan(0)
    expect(Math.max(...touched)).toBeLessThan(head.length)
  })

  test('hostile-body.md: the fake block in the body is not parsed', () => {
    const text = read('hostile-body.md')
    const { end } = parsed(text)
    expect(text.slice(end).startsWith('---\nzhrn-plan: 1\nlane: bogus\n')).toBe(true)
  })

  test('appendRecord adds one line above the delimiter and keeps the body', () => {
    const text = read('hostile-body.md')
    const { block, end } = parsed(text)
    const record: VLine = { kind: 'v', phase: 'build', seq: nextSeq(block, 'v', 'build'), verdict: 'BLOCKED', mode: null, judge: null, judgeModel: null, judgedSha: null, proofHash: null }
    const next = appendRecord(text, end, record)
    const line = 'v: build 1 BLOCKED - - - - -\n'
    expect(next).toBe(text.slice(0, end - 4) + line + '---\n' + text.slice(end))
    expect(next.length - text.length).toBe(line.length)
    expect(parsed(next).block.records).toEqual([...block.records, record])
    expect(() => appendRecord(text, end + 1, record)).toThrow(BlockFormatError)
  })

  test('blockEnd finds the end from bytes alone', () => {
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text)
    expect(blockEnd(encode('---\nstatus: active\n---\n'))).toBe(-1)
    expect(blockEnd(encode('# no block\n'))).toBe(-1)
    expect(blockEnd(encode(HEAD))).toBe(-1)
    expect(blockEnd(encode(HEAD + '----\n---x\n---\nbody'))).toBe(HEAD.length + 14)
  })
})

describe('refused input', () => {
  test('no new-shape block is absent, not malformed', () => {
    const absent = ['', '# Plan\n', '---\nstatus: active\nlane: high-risk\n---\n# Plan\n', '---\nzhrn-plan: 2\nlane: tiny\n---\n']
    for (const text of absent) {
      const result = parseBlock(text)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toBe('absent')
    }
  })

  const cases: [string, string, string, number][] = [
    ['no closing delimiter', HEAD + P + '\n', 'block', 7],
    ['closing delimiter without a line break', HEAD + '---', 'block', 6],
    ['missing lane', '---\nzhrn-plan: 1\nphase: a\n---\n', 'lane', 3],
    ['unknown lane', '---\nzhrn-plan: 1\nlane: huge\nphase: a\n---\n', 'lane', 3],
    ['no phase', '---\nzhrn-plan: 1\nlane: tiny\n---\n', 'phase', 4],
    ['duplicate phase', withLines().replace('phase: b', 'phase: a'), 'phase', 5],
    ['bad phase name', withLines().replace('phase: b', 'phase: B'), 'phase', 5],
    ['base after a phase', withLines(`base: ${SHA} rc=0`), 'base', 6],
    ['short base sha', `---\nzhrn-plan: 1\nlane: tiny\nbase: abc rc=0\nphase: a\n---\n`, 'base', 4],
    ['base without rc', `---\nzhrn-plan: 1\nlane: tiny\nbase: ${SHA}\nphase: a\n---\n`, 'base', 4],
    ['base rc over 255', `---\nzhrn-plan: 1\nlane: tiny\nbase: ${SHA} rc=256\nphase: a\n---\n`, 'base', 4],
    ['after away from its phase', withLines('after: a b'), 'after', 6],
    ['after naming itself', withLines().replace('phase: b\n', 'phase: b\nafter: b b\n'), 'after', 6],
    ['after an undeclared phase', withLines().replace('phase: b\n', 'phase: b\nafter: b zz\n'), 'after', 6],
    ['after repeated', withLines().replace('phase: b\n', 'phase: b\nafter: b a,a\n'), 'after', 6],
    ['phase after a record', withLines(P, 'phase: c'), 'phase', 7],
    ['unknown key', withLines('status: active'), 'line', 6],
    ['blank line', withLines(''), 'line', 6],
    ['CRLF', withLines(P).replace(P + '\n', P + '\r\n'), 'line', 6],
    ['non-ASCII', withLines('p: a 1 output\techo \u{e9}'), 'line', 6],
    ['two spaces', withLines(V.replace('a 1', 'a  1')), 'v', 6],
    ['trailing space', withLines(V + ' '), 'v', 6],
    ['leading zero seq', withLines(V.replace('a 1', 'a 01')), 'v.seq', 6],
    ['seq zero', withLines(P.replace('a 1', 'a 0')), 'p.seq', 6],
    ['unknown verdict', withLines(V.replace('APPROVED', 'approved')), 'v.verdict', 6],
    ['unknown mode', withLines(V.replace('full', 'quick')), 'v.mode', 6],
    ['unknown judge', withLines(V.replace('independent', 'self')), 'v.judge', 6],
    ['gate verdict without a judge model', withLines(V.replace('claude-fable-5-2', '-')), 'v.judge-model', 6],
    ['short judged sha', withLines(V.replace(SHA, SHA.slice(0, 7))), 'v.judged-sha', 6],
    ['uppercase proof hash', withLines(V.replace('0123456789ab', '0123456789AB')), 'v.proof-hash', 6],
    ['BLOCKED with a judge', withLines(V.replace('APPROVED', 'BLOCKED')), 'v', 6],
    ['v for an undeclared phase', withLines(V.replace('v: a', 'v: zz')), 'v.phase', 6],
    ['duplicate v seq', withLines(V, V.replace('APPROVED', 'REQUEST_CHANGES')), 'v.seq', 7],
    ['duplicate p seq', withLines(P, P), 'p.seq', 7],
    ['p without a command', withLines('p: a 1 output'), 'p', 6],
    ['p with an empty command', withLines(P + '\t'), 'p.proofs', 6],
    ['p command with a trailing space', withLines(P + ' '), 'p.proofs', 6],
    ['p classes out of order', withLines(P.replace('output,unit', 'unit,output')), 'p.classes', 6],
    ['p class repeated', withLines(P.replace('output,unit', 'output,output')), 'p.classes', 6],
    ['p unknown class', withLines(P.replace('output,unit', 'manual')), 'p.classes', 6],
    ['short close sha', withLines('close: abc'), 'close', 6],
    ['a record after close', withLines(`close: ${SHA}`, P), 'close', 7],
    ['two close lines', withLines(`close: ${SHA}`, `close: ${SHA}`), 'close', 7],
  ]
  for (const [name, text, field, line] of cases) {
    test(`malformed: ${name}`, () => {
      const result = parseBlock(text)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect({ reason: result.reason, field: result.field, line: result.line }).toEqual({ reason: 'malformed', field, line })
      expect(result.rule.length).toBeGreaterThan(0)
    })
  }

  test('the same seq on p and on v, or on two phases, is not a duplicate', () => {
    const { block } = parsed(withLines(P, V, P.replace('p: a', 'p: b'), V.replace('v: a', 'v: b')))
    expect(block.records.length).toBe(4)
  })

  test('the serialiser refuses what the grammar cannot hold', () => {
    const { block } = parsed(withLines(P, V))
    const set = currentProofSet(block, 'a')!
    for (const proof of ['a\tb', 'a\nb', ' a', '', 'caf\u{e9}']) {
      expect(() => serializeRecord({ ...set, proofs: [proof] })).toThrow(BlockFormatError)
      expect(() => serializeBlock({ ...block, records: [{ ...set, proofs: [proof] }] })).toThrow(BlockFormatError)
    }
    expect(() => serializeRecord({ ...set, proofs: [] })).toThrow(BlockFormatError)
    expect(() => serializeRecord({ ...set, classes: [] })).toThrow(BlockFormatError)
    expect(() => serializeRecord({ ...set, seq: 0 })).toThrow(BlockFormatError)
    expect(() => serializeBlock({ ...block, phases: [] })).toThrow(BlockFormatError)
    expect(() => serializeBlock({ ...block, phases: [{ name: 'a', after: ['zz'] }] })).toThrow(BlockFormatError)
    expect(() => serializeBlock({ ...block, records: [], phases: [{ name: 'a', after: [] }, { name: 'b', after: [] }, { name: 'c', after: ['a,b'] }] })).toThrow(BlockFormatError)
    expect(() => serializeBlock({ ...block, records: [], phases: [{ name: 'a\nphase: b', after: [] }] })).toThrow(BlockFormatError)
    expect(() => serializeBlock({ ...block, records: [{ ...set, phase: 'zz' }] })).toThrow(BlockFormatError)
    expect(() => serializeBlock({ ...block, base: { sha: 'abc', rc: 0 } })).toThrow(BlockFormatError)
    expect(() => serializeRecord({ ...lastVLine(block, 'a')!, mode: null })).toThrow(BlockFormatError)
  })

  test('proofSetHash covers classes and commands, in order', () => {
    const set = { classes: ['output', 'unit'] as const, proofs: ['bun test'] }
    const hash = proofSetHash({ classes: [...set.classes], proofs: set.proofs })
    expect(hash).toMatch(/^[0-9a-f]{12}$/)
    expect(hash).toBe(new Bun.CryptoHasher('sha256').update('output,unit\tbun test').digest('hex').slice(0, 12))
    expect(proofSetHash({ classes: ['output'], proofs: set.proofs })).not.toBe(hash)
    expect(proofSetHash({ classes: [...set.classes], proofs: ['bun test', 'true'] })).not.toBe(hash)
    expect(proofSetHash({ classes: ['output'], proofs: ['a', 'b'] })).not.toBe(proofSetHash({ classes: ['output'], proofs: ['b', 'a'] }))
  })
})

describe('judge CORE: cycles and CRLF', () => {
  test('an after: cycle is malformed (field after)', () => {
    const text = '---\nzhrn-plan: 1\nlane: tiny\nphase: a\nafter: a c\nphase: b\nafter: b a\nphase: c\nafter: c b\n---\n'
    const r = parseBlock(text)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('malformed')
      expect(r.field).toBe('after')
    }
  })
  test('a CRLF opening is malformed, not absent', () => {
    for (const text of ['---\r\nzhrn-plan: 1\r\nlane: tiny\r\n---\r\n', '---\nzhrn-plan: 1\r\nlane: tiny\n---\n', '---\r\nzhrn-plan: 1\nlane: tiny\n---\n']) {
      const r = parseBlock(text)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toBe('malformed')
    }
  })
  test('an old-shape CRLF frontmatter stays absent', () => {
    const r = parseBlock('---\r\nstatus: active\r\nlane: tiny\r\n---\r\n# x\r\n')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('absent')
  })
})

describe('a marker the block does not open is malformed, never absent (N0)', () => {
  test('a BOM or blank lines before the block are malformed on line 1', () => {
    const block = '---\nzhrn-plan: 1\nlane: tiny\nphase: a\n---\n'
    for (const lead of ['\xEF\xBB\xBF', '\u{FEFF}', '\n', '\n\n', '\r\n', '\xEF\xBB\xBF\n']) {
      const result = parseBlock(lead + block)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.reason).toBe('malformed')
        expect(result.line).toBe(1)
        expect(result.field).toBe('line')
      }
    }
  })
})
