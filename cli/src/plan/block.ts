// The plan state block: parse and serialise (plan zhrn-plan-state, R5).
//
// A plan file opens with one frontmatter block. It is the only machine state;
// nothing here reads the body, and the parser stops at the closing delimiter.
//
// Grammar. One record per line, LF only, printable ASCII (tab only where shown
// as <TAB>), fields separated by exactly one space, no trailing whitespace, no
// blank or unknown line. One block has one spelling, so parse → serialise gives
// back the same bytes and the guard may compare lines byte for byte.
//
//   ---
//   zhrn-plan: 1                                   marker; always line 2
//   lane: tiny|normal|high-risk
//   base: <sha40> rc=<0-255>                       optional; written by `new` (Q20)
//   phase: <name>                                  one or more, in plan order
//   after: <name> <p1>,<p2>                        optional; directly after its phase line (Q17)
//   p: <phase> <seq> <classes><TAB><cmd>[<TAB><cmd>...]
//   v: <phase> <seq> <verdict> <mode> <judge> <judge-model> <judged-sha40> <proof-hash>
//   close: <sha40>                                 at most one, always the last record
//   ---
//
// Sections come in that order: marker, lane, base, every phase (each with its
// after line), then the records p, v and close in any order. A verb appends its
// one line directly above the closing delimiter; the merge driver may emit the
// records sorted by (phase, seq) instead. Both orders parse, and `records`
// keeps file order. Order of effect comes from seq, never from line position.
//
//   <name>         [a-z0-9][a-z0-9-]*, unique among phase lines
//   <seq>          1 or more, no leading zero; unique per (p|v, phase)
//   <classes>      output|unit|integration joined by ",", in that order, each once
//   <cmd>          a proof command: printable ASCII, no tab, no leading or trailing space
//   <verdict>      APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES|BLOCKED|UNBLOCKED
//   <mode>         gate|full|bounded
//   <judge>        independent|same-session
//   <judge-model>  [A-Za-z0-9][A-Za-z0-9._-]*
//   <proof-hash>   proofSetHash() of the phase's proof set that was judged
//
// A BLOCKED or UNBLOCKED line (`block`, `unblock`) writes "-" for the last five
// fields; a gate verdict writes none of them as "-". after, p and v name
// declared phases only.
//
// proofSetHash: the first 12 hex characters of SHA-256 over the p line's bytes
// after "<seq> ": <classes><TAB><cmd>[<TAB><cmd>...], no line break.
//
// A v line is about 100 bytes with its line break: 109 for
//   v: build 2 APPROVED full independent claude-fable-5-2 <40 hex> <12 hex>
// and 123 for the longest verdict, APPROVE_WITH_REQUESTS, on a phase named measure.

import { createHash } from 'node:crypto'
import {
  JUDGES,
  LANES,
  MODES,
  PROOF_CLASSES,
  VERDICTS,
  type Base,
  type Block,
  type BlockError,
  type BlockRecord,
  type CloseLine,
  type Lane,
  type ParseResult,
  type Phase,
  type ProofClass,
  type ProofSet,
  type VLine,
} from './types'

export const DELIMITER = '---'
export const MARKER = 'zhrn-plan: 1'
const OPENING = `${DELIMITER}\n${MARKER}\n`

const NAME = /^[a-z0-9][a-z0-9-]*$/
const SHA = /^[0-9a-f]{40}$/
const SEQ = /^[1-9][0-9]{0,8}$/
const RC = /^(0|[1-9][0-9]{0,2})$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const HASH = /^[0-9a-f]{12}$/
const PRINTABLE = /^[\x20-\x7e]*$/
const PRINTABLE_OR_TAB = /^[\x20-\x7e\t]*$/

/** Why a line is not a record: the field at fault and the rule it breaks. */
export interface LineFault {
  ok: false
  field: string
  rule: string
}
export type RecordResult = { ok: true; record: BlockRecord } | LineFault

export class BlockFormatError extends Error {
  constructor(
    readonly field: string,
    readonly rule: string,
  ) {
    super(`${field}: ${rule}`)
    this.name = 'BlockFormatError'
  }
}

function fault(field: string, rule: string): LineFault {
  return { ok: false, field, rule }
}

function isOneOf<T extends string>(values: readonly T[], value: string): value is T {
  return (values as readonly string[]).includes(value)
}

/** The hash a `v` line carries for the proof set it judged. */
export function proofSetHash(set: Pick<ProofSet, 'classes' | 'proofs'>): string {
  return createHash('sha256').update(proofPayload(set)).digest('hex').slice(0, 12)
}

function proofPayload(set: Pick<ProofSet, 'classes' | 'proofs'>): string {
  return `${set.classes.join(',')}\t${set.proofs.join('\t')}`
}

function parseProofSet(rest: string): RecordResult {
  const tab = rest.indexOf('\t')
  if (tab === -1) return fault('p', 'needs <phase> <seq> <classes><TAB><cmd>')
  const head = rest.slice(0, tab).split(' ')
  const [phase, seq, classList] = head
  if (head.length !== 3 || phase === undefined || seq === undefined || classList === undefined) {
    return fault('p', 'needs <phase> <seq> <classes> before the first tab')
  }
  if (!NAME.test(phase)) return fault('p.phase', 'must match [a-z0-9][a-z0-9-]*')
  if (!SEQ.test(seq)) return fault('p.seq', 'must be a positive integer without a leading zero')
  const classes = classList.split(',')
  if (!classes.every((value): value is ProofClass => isOneOf(PROOF_CLASSES, value))) {
    return fault('p.classes', `must be drawn from ${PROOF_CLASSES.join(',')}`)
  }
  if (PROOF_CLASSES.filter((value) => classes.includes(value)).join(',') !== classList) {
    return fault('p.classes', `must list each class once, in the order ${PROOF_CLASSES.join(',')}`)
  }
  const proofs = rest.slice(tab + 1).split('\t')
  for (const proof of proofs) {
    if (proof === '') return fault('p.proofs', 'a proof command must not be empty')
    if (proof !== proof.trim()) return fault('p.proofs', 'a proof command must not start or end with a space')
    if (!PRINTABLE.test(proof)) return fault('p.proofs', 'a proof command must be printable ASCII without a tab or line break')
  }
  return { ok: true, record: { kind: 'p', phase, seq: Number(seq), classes, proofs } }
}

function parseVLine(rest: string): RecordResult {
  if (rest.includes('\t')) return fault('v', 'must not contain a tab')
  const fields = rest.split(' ')
  const [phase, seq, verdict, mode, judge, judgeModel, judgedSha, proofHash] = fields
  if (
    fields.length !== 8 ||
    phase === undefined ||
    seq === undefined ||
    verdict === undefined ||
    mode === undefined ||
    judge === undefined ||
    judgeModel === undefined ||
    judgedSha === undefined ||
    proofHash === undefined
  ) {
    return fault('v', 'needs <phase> <seq> <verdict> <mode> <judge> <judge-model> <judged-sha> <proof-hash>')
  }
  if (!NAME.test(phase)) return fault('v.phase', 'must match [a-z0-9][a-z0-9-]*')
  if (!SEQ.test(seq)) return fault('v.seq', 'must be a positive integer without a leading zero')
  if (!isOneOf(VERDICTS, verdict)) return fault('v.verdict', `must be one of ${VERDICTS.join('|')}`)
  const base = { kind: 'v' as const, phase, seq: Number(seq), verdict }
  if (verdict === 'BLOCKED' || verdict === 'UNBLOCKED') {
    if (mode !== '-' || judge !== '-' || judgeModel !== '-' || judgedSha !== '-' || proofHash !== '-') {
      return fault('v', `a ${verdict} line writes "-" for mode, judge, judge-model, judged-sha and proof-hash`)
    }
    return { ok: true, record: { ...base, mode: null, judge: null, judgeModel: null, judgedSha: null, proofHash: null } }
  }
  if (!isOneOf(MODES, mode)) return fault('v.mode', `must be one of ${MODES.join('|')}`)
  if (!isOneOf(JUDGES, judge)) return fault('v.judge', `must be one of ${JUDGES.join('|')}`)
  if (!MODEL.test(judgeModel)) return fault('v.judge-model', 'must match [A-Za-z0-9][A-Za-z0-9._-]*')
  if (!SHA.test(judgedSha)) return fault('v.judged-sha', 'must be 40 lowercase hex characters')
  if (!HASH.test(proofHash)) return fault('v.proof-hash', 'must be 12 lowercase hex characters')
  return { ok: true, record: { ...base, mode, judge, judgeModel, judgedSha, proofHash } }
}

/** Parses one `p`, `v` or `close` line, given without its line break. */
export function parseRecord(line: string): RecordResult {
  if (line.includes('\n') || line.includes('\r')) return fault('line', 'must not contain a line break')
  if (!PRINTABLE_OR_TAB.test(line)) return fault('line', 'must be printable ASCII')
  if (line.startsWith('p: ')) return parseProofSet(line.slice(3))
  if (line.startsWith('v: ')) return parseVLine(line.slice(3))
  if (line.startsWith('close: ')) {
    const sha = line.slice(7)
    if (!SHA.test(sha)) return fault('close', 'must be 40 lowercase hex characters')
    return { ok: true, record: { kind: 'close', sha } }
  }
  return fault('line', 'must be a p, v or close line')
}

function recordLine(record: BlockRecord): string {
  if (record.kind === 'close') return `close: ${record.sha}`
  if (record.kind === 'p') return `p: ${record.phase} ${record.seq} ${proofPayload(record)}`
  const dash = (value: string | null): string => value ?? '-'
  return [
    'v:',
    record.phase,
    String(record.seq),
    record.verdict,
    dash(record.mode),
    dash(record.judge),
    dash(record.judgeModel),
    dash(record.judgedSha),
    dash(record.proofHash),
  ].join(' ')
}

/** One record as its line, without the line break. Throws BlockFormatError on a value the grammar cannot hold. */
export function serializeRecord(record: BlockRecord): string {
  const line = recordLine(record)
  const parsed = parseRecord(line)
  if (!parsed.ok) throw new BlockFormatError(parsed.field, parsed.rule)
  // A tab inside a command would read back as two commands.
  if (record.kind === 'p' && parsed.record.kind === 'p' && parsed.record.proofs.length !== record.proofs.length) {
    throw new BlockFormatError('p.proofs', 'a proof command must be printable ASCII without a tab or line break')
  }
  return line
}

/**
 * Parses the block that opens `text`. Reads up to the closing delimiter line
 * and no further; whatever follows `end` is the body and is never inspected.
 */
export function parseBlock(text: string): ParseResult {
  if (!text.startsWith(OPENING)) {
    // A marker behind a BOM, blank lines or CRLF is a block, not an old-shape plan:
    // never read it as absent, or migrate and new would add a second block.
    const lead = /^(\xEF\xBB\xBF|\u{FEFF})?((?:\r?\n)*)/u.exec(text) as RegExpExecArray
    if (/^---\r?\nzhrn-plan: 1\r?\n/.test(text.slice(lead[0].length, lead[0].length + 20))) {
      if (lead[1] !== undefined) return { ok: false, reason: 'malformed', line: 1, field: 'line', rule: 'must not start with a byte-order mark' }
      if (lead[2] !== '') return { ok: false, reason: 'malformed', line: 1, field: 'line', rule: 'the block must open the file on line 1' }
      return { ok: false, reason: 'malformed', line: text.startsWith('---\r') ? 1 : 2, field: 'line', rule: 'must use LF line endings' }
    }
    const line = text.startsWith(`${DELIMITER}\n`) ? 2 : 1
    return { ok: false, reason: 'absent', line, field: 'block', rule: `the plan must open with ${DELIMITER} and ${MARKER}` }
  }
  let pos = OPENING.length
  let lineNo = 2
  const bad = (field: string, rule: string): BlockError => ({ ok: false, reason: 'malformed', line: lineNo, field, rule })

  let lane: Lane | null = null
  let base: Base | null = null
  const phases: Phase[] = []
  const names = new Set<string>()
  const afterLines: { line: number; phase: Phase }[] = []
  const records: BlockRecord[] = []
  const seen = new Set<string>()
  let lastWasPhase = false
  let closed = false

  for (;;) {
    const eol = text.indexOf('\n', pos)
    lineNo += 1
    if (eol === -1) return bad('block', `missing the closing ${DELIMITER} line`)
    const line = text.slice(pos, eol)
    pos = eol + 1
    if (line === DELIMITER) break
    if (!PRINTABLE_OR_TAB.test(line)) return bad('line', 'must be printable ASCII, with LF line endings')
    const wasPhase = lastWasPhase
    lastWasPhase = false

    if (lane === null) {
      const value = line.startsWith('lane: ') ? line.slice(6) : ''
      if (!isOneOf(LANES, value)) return bad('lane', `line 3 must be lane: ${LANES.join('|')}`)
      lane = value
      continue
    }
    if (line.startsWith('base: ')) {
      if (base !== null || phases.length > 0) return bad('base', 'at most one base line, directly after lane')
      const fields = line.slice(6).split(' ')
      const [sha, rc] = fields
      if (fields.length !== 2 || sha === undefined || rc === undefined || !SHA.test(sha) || !rc.startsWith('rc=') || !RC.test(rc.slice(3)) || Number(rc.slice(3)) > 255) {
        return bad('base', 'must be base: <sha40> rc=<0-255>')
      }
      base = { sha, rc: Number(rc.slice(3)) }
      continue
    }
    if (line.startsWith('phase: ')) {
      if (records.length > 0) return bad('phase', 'phase lines come before every p, v and close line')
      const name = line.slice(7)
      if (!NAME.test(name)) return bad('phase', 'must match [a-z0-9][a-z0-9-]*')
      if (names.has(name)) return bad('phase', `${name} is declared twice`)
      names.add(name)
      phases.push({ name, after: [] })
      lastWasPhase = true
      continue
    }
    if (line.startsWith('after: ')) {
      const phase = phases[phases.length - 1]
      const fields = line.slice(7).split(' ')
      const [name, list] = fields
      if (!wasPhase || phase === undefined || fields.length !== 2 || name !== phase.name || list === undefined) {
        return bad('after', 'must be after: <phase> <p1>,<p2> directly below that phase line')
      }
      const after = list.split(',')
      if (!after.every((value) => NAME.test(value))) return bad('after', 'must list phase names joined by ","')
      if (new Set(after).size !== after.length || after.includes(name)) {
        return bad('after', 'must not repeat a phase or name its own')
      }
      phase.after = after
      afterLines.push({ line: lineNo, phase })
      continue
    }
    if (phases.length === 0) return bad('phase', 'at least one phase line must follow lane and base')
    if (closed) return bad('close', 'must be the last record')
    const parsed = parseRecord(line)
    if (!parsed.ok) return bad(parsed.field, parsed.rule)
    const record = parsed.record
    if (record.kind === 'close') {
      closed = true
    } else {
      if (!names.has(record.phase)) return bad(`${record.kind}.phase`, `${record.phase} is not a declared phase`)
      const key = `${record.kind} ${record.phase} ${record.seq}`
      if (seen.has(key)) return bad(`${record.kind}.seq`, `${record.phase} ${record.seq} appears twice`)
      seen.add(key)
    }
    records.push(record)
  }

  if (lane === null) return bad('lane', `line 3 must be lane: ${LANES.join('|')}`)
  if (phases.length === 0) return bad('phase', 'at least one phase line must follow lane and base')
  for (const entry of afterLines) {
    const unknown = entry.phase.after.find((name) => !names.has(name))
    if (unknown !== undefined) {
      return { ok: false, reason: 'malformed', line: entry.line, field: 'after', rule: `${unknown} is not a declared phase` }
    }
  }
  if (afterLines.length > 0) {
    const cycle = afterCycle(phases)
    if (cycle !== null) {
      const at = afterLines.find((entry) => entry.phase.name === cycle) ?? (afterLines[0] as { line: number })
      return { ok: false, reason: 'malformed', line: at.line, field: 'after', rule: `after: lines form a cycle through ${cycle}` }
    }
  }
  return { ok: true, block: { version: 1, lane, base, phases, records }, end: pos }
}

/** A phase on an after: cycle, or null when the after: graph is acyclic. */
export function afterCycle(phases: readonly Phase[]): string | null {
  const after = new Map(phases.map((phase) => [phase.name, phase.after]))
  const state = new Map<string, 'open' | 'done'>()
  const visit = (name: string): string | null => {
    const seen = state.get(name)
    if (seen === 'done') return null
    if (seen === 'open') return name
    state.set(name, 'open')
    for (const dep of after.get(name) ?? []) {
      const cycle = visit(dep)
      if (cycle !== null) return cycle
    }
    state.set(name, 'done')
    return null
  }
  for (const phase of phases) {
    const cycle = visit(phase.name)
    if (cycle !== null) return cycle
  }
  return null
}

/** A phase name the grammar can hold. */
export function isPhaseName(name: string): boolean {
  return NAME.test(name)
}

/**
 * The block as bytes, from the opening delimiter through the closing one and its
 * line break. Throws BlockFormatError when the block breaks the grammar.
 */
export function serializeBlock(block: Block): string {
  const lines: string[] = [DELIMITER, MARKER, `lane: ${block.lane}`]
  if (block.base !== null) lines.push(`base: ${block.base.sha} rc=${block.base.rc}`)
  for (const phase of block.phases) {
    lines.push(`phase: ${phase.name}`)
    if (phase.after.length > 0) lines.push(`after: ${phase.name} ${phase.after.join(',')}`)
  }
  for (const record of block.records) lines.push(serializeRecord(record))
  lines.push(DELIMITER, '')
  const text = lines.join('\n')
  const parsed = parseBlock(text)
  if (!parsed.ok) throw new BlockFormatError(parsed.field, `line ${parsed.line}: ${parsed.rule}`)
  // The text must read back as the block it was built from, not merely parse.
  const same =
    parsed.end === text.length &&
    parsed.block.records.length === block.records.length &&
    parsed.block.phases.length === block.phases.length &&
    parsed.block.phases.every((phase, index) => {
      const given = block.phases[index]
      return given !== undefined && phase.name === given.name && phase.after.length === given.after.length
    })
  if (!same) throw new BlockFormatError('block', 'a value contains a separator or a line break')
  return text
}

/**
 * The plan text with one record appended directly above the closing delimiter:
 * the single write of gate, amend, close, block and unblock. `end` is the
 * offset parseBlock returned for `text`; the body is carried over untouched.
 */
export function appendRecord(text: string, end: number, record: BlockRecord): string {
  const closing = `${DELIMITER}\n`
  const cut = end - closing.length
  if (cut < OPENING.length || text.slice(cut, end) !== closing) {
    throw new BlockFormatError('block', 'end is not the offset just past the closing delimiter')
  }
  return `${text.slice(0, cut)}${serializeRecord(record)}\n${closing}${text.slice(end)}`
}

/**
 * Byte offset just past the block's closing delimiter line, or -1 when the
 * bytes do not open with a block. Lets a reader decode the block and skip the body.
 */
export function blockEnd(bytes: Uint8Array): number {
  for (let index = 0; index < OPENING.length; index += 1) {
    if (bytes[index] !== OPENING.charCodeAt(index)) return -1
  }
  // Each line starts at `start`; the closing delimiter is a line that is exactly "---".
  let start = OPENING.length
  while (start < bytes.length) {
    const eol = bytes.indexOf(10, start)
    if (eol === -1) return -1
    if (eol - start === 3 && bytes[start] === 45 && bytes[start + 1] === 45 && bytes[start + 2] === 45) return eol + 1
    start = eol + 1
  }
  return -1
}

/** The phase's proof set with the highest seq, or null when it has none. */
export function currentProofSet(block: Block, phase: string): ProofSet | null {
  let current: ProofSet | null = null
  for (const record of block.records) {
    if (record.kind === 'p' && record.phase === phase && (current === null || record.seq > current.seq)) current = record
  }
  return current
}

/** The phase's `v` line with the highest seq, or null when it has none. */
export function lastVLine(block: Block, phase: string): VLine | null {
  let last: VLine | null = null
  for (const record of block.records) {
    if (record.kind === 'v' && record.phase === phase && (last === null || record.seq > last.seq)) last = record
  }
  return last
}

/** The seq the next `p` or `v` line of the phase takes. */
export function nextSeq(block: Block, kind: 'p' | 'v', phase: string): number {
  let highest = 0
  for (const record of block.records) {
    if (record.kind === kind && record.phase === phase && record.seq > highest) highest = record.seq
  }
  return highest + 1
}

/** The `close` line, or null while the plan is open. */
export function closeLine(block: Block): CloseLine | null {
  const last = block.records[block.records.length - 1]
  return last !== undefined && last.kind === 'close' ? last : null
}
