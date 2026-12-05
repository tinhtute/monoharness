// zhrn plan guard: accepts only plan diffs a verb could have produced (plan
// zhrn-plan-state, R7, R8, R12). Three modes: the staged index (pre-commit,
// pre-merge-commit), a revision range (CI, pre-push) and the commit trailer.
//
// New-shape plans (a "zhrn-plan: 1" block) are judged on the block alone; the
// body is never read. Old-shape plans (five sections, no block) go through the
// old-shape reader for one release: Validation and Log append-only, proof
// re-execution, and the R3/H3/R4/R8-presence judge rules of the shell hook
// this module replaces.
//
// Rule names, as the hook had them:
//   R2  a new approvable line re-runs its proofs      R3  high-risk forbids a same-session judge
//   R4  the lane's proof classes are all declared     R6  an always-review path raises the lane
//   R7  a proof that cannot fail is refused           R8  high-risk or mode full names its judge
//   H3  mode full forbids a same-session judge
// Nothing read from the environment relaxes a rule. ZHRN_DEFAULT_BRANCH only
// names the branch a range forks from, as it did in the hook.

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve as resolvePath } from 'node:path'
import { closeLine, currentProofSet, lastVLine, parseBlock, proofSetHash, serializeRecord } from './block'
import { createGitReader } from './gitread'
import { findRoot } from './select'
import { checkMessage, phaseDone, prepareMessage, trailerPhase, type PlanTrailer } from './trailer'
import {
  ACTIVE_PLANS_DIR,
  COMPLETED_PLANS_DIR,
  EXIT,
  FLAG_RANGE,
  FLAG_STAGED,
  FLAG_TRAILER,
  PLANS_DIR,
  type Block,
  type BlockRecord,
  type GitReader,
  type Lane,
  type PlanContext,
  type ProofClass,
  type ProofSet,
  type Refusal,
  type VLine,
} from './types'

// ── Seams ───────────────────────────────────────────────────────────────────

export interface GitResult {
  code: number
  stdout: string
}

export interface ProofResult {
  code: number
  output: string
}

/** Everything the guard touches outside its arguments; tests pass fakes. */
export interface GuardDeps {
  /** Runs git in ctx.cwd; never throws on a non-zero exit. */
  git(args: string[], input?: string): GitResult
  /** In-process reads (gitread.ts); without one, blobs come from git show. */
  reader?: GitReader
  /** The git dir of this worktree, found without a spawn; null when it cannot be. */
  gitDir?(): string | null
  /** Whether a full ref name exists, read from disk; null when only git can tell. */
  hasRef?(ref: string): boolean | null
  /** Runs one proof command through sh -c at the repository root. */
  runProof(command: string): ProofResult
  readFile(path: string): string | null
  writeFile(path: string, text: string): void
}

/** The revision range a judged line must name, or why none resolves (fail closed). */
export interface JudgeRange {
  /** Null when the range has no lower commit (no default branch, or an empty-tree base). */
  lower: string | null
  upper: string
  /** judges names from models.json at the lower bound. */
  allow: string[]
  inRange(sha: string): boolean
}

export interface RuleEnv {
  /** Repository-relative plan path. */
  path: string
  /** The declared lane, raised to high-risk by an always-review path (R6). */
  effectiveLane(declared: Lane): Lane
  judgeRange(): JudgeRange | string
  runProof(command: string): ProofResult
  /** Record lines (new shape) or entry texts (old shape) a merge parent already holds. */
  known: Set<string>
  /** completed/<slug>.md while active/<slug>.md still exists: a copy, not a move. */
  activeCopy: boolean
  say(text: string): void
  /** True when no default branch resolved, so a lane below high-risk was judged high-risk (fail closed). */
  noDefaultBranch?: boolean
}

// ── Shared rules ────────────────────────────────────────────────────────────

const REQUIRED_CLASSES: Record<Lane, ProofClass[]> = {
  tiny: ['output'],
  normal: ['output', 'unit'],
  'high-risk': ['output', 'unit', 'integration'],
}

/** check-risk.md "Always-review paths": the built-in list; AGENTS.md adds its own. */
const RISKY_GLOBS = [
  'AGENTS.md', '.github/*', '.gitlab-ci.yml', '*Cargo.toml', '*Cargo.lock', '*package.json', '*package-lock.json',
  '*bun.lock', '*pnpm-lock.yaml', '*yarn.lock', '*go.mod', '*go.sum', '*migrations/*', '*schema*',
]

function approvable(verdict: string): boolean {
  return verdict === 'APPROVED' || verdict === 'APPROVE_WITH_REQUESTS'
}

/** A shell case pattern: "*" also crosses "/", so dir/** covers the subtree. */
function globMatches(glob: string, path: string): boolean {
  const source = glob.replace(/[.+^$(){}|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + source + '$').test(path)
}

/** R6: globs from every "- Always-review paths:" line of the given AGENTS.md texts. */
export function reviewGlobs(policies: string[]): string[] {
  const globs = [...RISKY_GLOBS]
  for (const text of policies) {
    for (const line of text.split('\n')) {
      const match = /^- Always-review paths:\s*(.*)$/.exec(line)
      if (match?.[1] !== undefined) globs.push(...match[1].split(/[,\s]+/).filter((g) => g !== ''))
    }
  }
  return globs
}

/** R6 LANE-RAISE: null paths means no range resolved, which judges at high-risk. */
export function raiseLane(declared: Lane, paths: string[] | null, globs: string[]): Lane {
  if (declared === 'high-risk' || paths === null) return 'high-risk'
  return paths.some((p) => globs.some((g) => globMatches(g, p))) ? 'high-risk' : declared
}

/** R8: "opus" allows opus, claude-opus and claude-opus-5-5; never claude-opus-x. */
export function judgeModelAllowed(model: string, allow: string[]): boolean {
  return allow.some((name) => new RegExp('^(claude-)?' + name.replace(/\./g, '\\.') + '(-[0-9]+([.-][0-9]+)*)?$').test(model))
}

/** R7: every &&, || or ; segment is true, :, exit 0, echo or printf. A pipe makes a segment real. */
export function proofIsTrivial(command: string): boolean {
  for (const raw of command.split(/&&|\|\||;/)) {
    const segment = raw.trim()
    if (segment === '') continue
    if (segment.includes('|')) return false
    if (/^(true|:|\/(usr\/)?bin\/true|exit|exit[ \t]+0)$/.test(segment)) continue
    if (/^(echo|printf)([ \t]|$)/.test(segment)) continue
    return false
  }
  return true
}

function runsCargoTest(command: string): boolean {
  return /(^|[^A-Za-z0-9_-])cargo(\s+\+\S+)?\s+test(\s|$)/.test(command)
}

function cargoTestsPassed(output: string): number {
  let passed = 0
  for (const line of output.split('\n')) {
    if (!line.startsWith('test result: ')) continue
    const words = line.split(/\s+/)
    words.forEach((word, i) => {
      if (/^passed;?$/.test(word)) passed += Number(words[i - 1] ?? 0) || 0
    })
  }
  return passed
}

/** R7 then R2 over a proof list; one refusal per proof that is trivial, fails or tests nothing. */
function proofRefusals(label: string, proofs: string[], env: RuleEnv, next: string): Refusal[] {
  const refusals: Refusal[] = []
  for (const command of proofs) {
    if (proofIsTrivial(command)) {
      refusals.push({ field: label, rule: 'proof cannot fail (only true, :, exit 0, echo or printf): ' + command, next })
      continue
    }
    env.say('re-executing proof [' + label + ']: ' + command + '\n')
    const result = env.runProof(command)
    if (result.code !== 0) {
      const tail = result.output.trimEnd().split('\n').slice(-3).join(' | ').slice(0, 300)
      refusals.push({ field: label, rule: 'proof exited ' + result.code + ': ' + command + (tail === '' ? '' : ' (' + tail + ')'), next })
    } else if (runsCargoTest(command) && cargoTestsPassed(result.output) === 0) {
      refusals.push({ field: label, rule: 'cargo test proof passed 0 tests: ' + command, next })
    }
  }
  return refusals
}

// ── New shape: the block ────────────────────────────────────────────────────

/** Undoes the plan change: back to HEAD when tracked, out of the index and tree when newly added. */
function restore(path: string): string {
  return 'git stash push -u -- ' + path
}

function gateCommand(phase: string, lane: Lane): string {
  const strict = lane === 'high-risk'
  return 'zhrn plan gate ' + phase + ' --verdict APPROVED --mode ' + (strict ? 'full' : 'gate') + ' --judge ' + (strict ? 'independent' : 'same-session') + ' --judge-model <id>'
}

function recordLabel(record: BlockRecord): string {
  return record.kind === 'close' ? 'close' : record.kind + ' ' + record.phase + ' ' + record.seq
}

/** R3, H3, R8 on one new gate line; the first problem only, as the hook did. */
/** The R3 refusal when the lane is high-risk only because no default branch resolves: name that cause and its fix. */
const noDefaultR3 = { rule: 'R3: no default branch resolves, so the lane is judged high-risk', next: 'git push -u origin HEAD, or set ZHRN_DEFAULT_BRANCH=<branch>' }

function judgeRefusal(line: VLine, lane: Lane, env: RuleEnv, declared: Lane = lane): Refusal | null {
  const field = recordLabel(line)
  const next = gateCommand(line.phase, 'high-risk')
  if (lane === 'high-risk' && line.judge === 'same-session' && declared !== 'high-risk' && env.noDefaultBranch === true) {
    return { field, ...noDefaultR3 }
  }
  if (lane === 'high-risk' && line.judge === 'same-session') {
    return { field, rule: 'R3: the lane is high-risk (declared, or raised for an always-review path) and the judge is same-session', next }
  }
  if (line.mode === 'full' && line.judge === 'same-session') {
    return { field, rule: 'H3: mode full needs an independent judge', next }
  }
  if (lane !== 'high-risk' && line.mode !== 'full') return null
  if (line.judge !== 'independent') return { field, rule: 'R8: a high-risk or mode-full line needs judge independent', next }
  const range = env.judgeRange()
  if (typeof range === 'string') return { field, rule: 'R8: ' + range + ' (failed closed)', next: range.startsWith('no default branch') ? noDefaultR3.next : 'git fetch origin' }
  if (range.allow.length === 0) {
    return { field, rule: 'R8: models.json at ' + (range.lower ?? range.upper).slice(0, 12) + ' lists no judges (failed closed)', next: 'git fetch origin' }
  }
  if (!judgeModelAllowed(line.judgeModel ?? '', range.allow)) {
    return { field, rule: 'R8: judge model ' + line.judgeModel + ' is not a judge in models.json: ' + range.allow.join(' '), next }
  }
  if (!range.inRange(line.judgedSha ?? '')) {
    return { field, rule: 'R8: judged sha ' + (line.judgedSha ?? '').slice(0, 12) + ' is not in the range ' + (range.lower ?? '').slice(0, 12) + '..' + range.upper.slice(0, 12), next }
  }
  return null
}

function closeRefusals(next: Block): Refusal[] {
  const refusals: Refusal[] = []
  for (const phase of next.phases) {
    const command = gateCommand(phase.name, next.lane)
    if (!phaseDone(next, phase.name)) {
      const last = lastVLine(next, phase.name)
      const why = last === null ? 'has no v line' : !approvable(last.verdict) ? 'ends on ' + last.verdict : 'was approved on a proof set that has since been amended (stale)'
      refusals.push({ field: 'close', rule: 'phase ' + phase.name + ' ' + why + '; close needs a current APPROVED line for every phase', next: command })
      continue
    }
    const last = lastVLine(next, phase.name)
    if (last === null) continue
    if (next.lane === 'high-risk' && (last.mode !== 'full' || last.judge !== 'independent')) {
      refusals.push({ field: 'close', rule: 'lane high-risk: the last line of phase ' + phase.name + ' must be mode full with an independent judge', next: command })
    } else if (next.lane === 'normal' && last.mode !== 'gate' && last.mode !== 'full') {
      refusals.push({ field: 'close', rule: 'lane normal: the last line of phase ' + phase.name + ' must be mode gate or full', next: command })
    }
  }
  return refusals
}

/**
 * Refusals for a block against the block it replaces (null: the plan is new).
 * Old lines are compared as serialised bytes; the grammar has one spelling per
 * block, so equal bytes and equal records are the same thing.
 */
export function checkBlock(old: Block | null, next: Block, env: RuleEnv): Refusal[] {
  const refusals: Refusal[] = []
  const slug = env.path.slice(env.path.lastIndexOf('/') + 1).replace(/\.md$/, '')
  const undo = restore(env.path)
  const oldLines = new Set<string>()

  if (old !== null) {
    if (old.lane !== next.lane) refusals.push({ field: 'lane', rule: 'changed from ' + old.lane + ' to ' + next.lane + '; no verb changes the lane after new', next: undo })
    if (JSON.stringify(old.base) !== JSON.stringify(next.base)) refusals.push({ field: 'base', rule: 'changed; only new writes base', next: undo })
    if (JSON.stringify(old.phases) !== JSON.stringify(next.phases)) refusals.push({ field: 'phases', rule: 'phase or after lines changed; only new declares them', next: undo })
    const nextLines = new Set(next.records.map((r) => serializeRecord(r)))
    for (const record of old.records) {
      const line = serializeRecord(record)
      oldLines.add(line)
      if (nextLines.has(line)) continue
      const how = record.kind === 'p' ? 'proof sets change only through amend, which appends' : 'committed lines are append-only'
      refusals.push({ field: recordLabel(record), rule: 'line changed or removed; ' + how, next: undo })
    }
  }

  // Structure every verb keeps: a proof set per phase, seqs 1..n without a gap.
  for (const phase of next.phases) {
    if (currentProofSet(next, phase.name) === null) {
      refusals.push({ field: 'p ' + phase.name, rule: 'the phase declares no proof set', next: 'zhrn plan amend ' + phase.name + " --classes output --proof '<cmd>'" })
    }
    for (const kind of ['p', 'v'] as const) {
      const seqs = next.records.flatMap((r) => (r.kind === kind && r.phase === phase.name ? [r.seq] : [])).sort((a, b) => a - b)
      if (seqs.some((seq, i) => seq !== i + 1)) {
        refusals.push({ field: kind + ' ' + phase.name + ' seq', rule: 'seqs must run 1..n without a gap, found ' + seqs.join(','), next: undo })
      }
    }
  }

  const added = next.records.filter((r) => {
    const line = serializeRecord(r)
    return !oldLines.has(line) && !env.known.has(line)
  })
  if (old !== null && closeLine(old) !== null && added.length > 0) {
    refusals.push({ field: 'close', rule: 'the plan is closed; no line may follow close', next: undo })
  }
  const ran = new Set<string>()

  for (const record of added) {
    if (record.kind === 'close') {
      refusals.push(...closeRefusals(next))
      continue
    }
    if (record.kind !== 'v' || record.verdict === 'BLOCKED' || record.verdict === 'UNBLOCKED') continue
    const field = recordLabel(record)
    if (next.base === null) {
      refusals.push({ field: 'base', rule: 'a gate needs base: <sha> rc=<n>, which new writes after running the proofs on HEAD', next: 'zhrn plan new ' + slug })
      continue
    }
    const set = next.records.find((r): r is ProofSet => r.kind === 'p' && r.phase === record.phase && proofSetHash(r) === record.proofHash)
    if (set === undefined) {
      refusals.push({ field, rule: 'proof hash ' + record.proofHash + ' names no proof set of phase ' + record.phase, next: gateCommand(record.phase, next.lane) })
      continue
    }
    // A verb gates the current proof set only: an approvable line naming a superseded one is stale on arrival.
    const current = currentProofSet(next, record.phase)
    if (approvable(record.verdict) && current !== null && proofSetHash(current) !== record.proofHash) {
      refusals.push({
        field,
        rule: 'proof hash ' + record.proofHash + ' names proof set ' + record.phase + ' ' + set.seq + ', superseded by ' + record.phase + ' ' + current.seq + '; an approvable line judges the current set',
        next: gateCommand(record.phase, next.lane),
      })
      continue
    }
    const lane = env.effectiveLane(next.lane)
    const judged = judgeRefusal(record, lane, env, next.lane)
    if (judged !== null) {
      refusals.push(judged)
      continue
    }
    if (!approvable(record.verdict)) continue
    // after: the verb's done rule (G1) on the new state, so a later REQUEST_CHANGES or an amend reopens the phase.
    const waiting = (next.phases.find((p) => p.name === record.phase)?.after ?? []).find((name) => !phaseDone(next, name))
    if (waiting !== undefined) {
      refusals.push({ field, rule: 'after: phase ' + waiting + ' is not done (its last v line must be approvable on its current proof set)', next: gateCommand(waiting, next.lane) })
      continue
    }
    const missing = REQUIRED_CLASSES[lane].filter((c) => !set.classes.includes(c))
    if (missing.length > 0) {
      refusals.push({
        field,
        rule: 'R4: lane ' + lane + ' requires proof classes ' + REQUIRED_CLASSES[lane].join(',') + '; missing ' + missing.join(','),
        next: 'zhrn plan amend ' + record.phase + ' --classes ' + REQUIRED_CLASSES[lane].join(',') + " --proof '<cmd>'",
      })
      continue
    }
    const key = record.phase + ' ' + record.proofHash
    if (ran.has(key)) continue
    ran.add(key)
    refusals.push(...proofRefusals(field, set.proofs, env, 'fix what the proof shows, then git commit'))
  }

  if (env.path.startsWith(COMPLETED_PLANS_DIR + '/')) {
    if (closeLine(next) === null) refusals.push({ field: 'close', rule: 'a plan under completed/ needs a close line', next: 'zhrn plan close --plan ' + slug })
    if (env.activeCopy) {
      refusals.push({ field: 'path', rule: 'the plan exists under active/ and completed/; a close is a move, not a copy', next: 'git rm --cached ' + ACTIVE_PLANS_DIR + '/' + slug + '.md' })
    }
  }
  return refusals.map((r) => ({ ...r, field: slug + ' ' + r.field }))
}

// ── Old shape: the five-section reader (R12, one release) ───────────────────

/** Entries of one "## " section: each starts at an unindented "- " line; trailing whitespace trimmed. */
export function oldShapeEntries(text: string, heading: string): string[] {
  const entries: string[] = []
  let inside = false
  let current: string | null = null
  const flush = (): void => {
    if (current !== null) entries.push(current.replace(/\s+$/, ''))
    current = null
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      if (inside) flush()
      inside = line === heading
      continue
    }
    if (!inside) continue
    if (line.startsWith('- ')) {
      flush()
      current = line
    } else if (current !== null) {
      current += '\n' + line
    }
  }
  flush()
  return entries
}

function firstLine(entry: string): string {
  const eol = entry.indexOf('\n')
  return eol === -1 ? entry : entry.slice(0, eol)
}

/** The verdict on the entry's first line only; a quoted verdict deeper down never counts. */
function entryVerdict(entry: string): string {
  const match = /`?verdict`?[ \t]*[:`][ \t]*`?(APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES)/.exec(firstLine(entry))
  return match?.[1] ?? ''
}

function entryPhase(entry: string): string {
  const match = /phase (\S+)/.exec(firstLine(entry).replace(/`/g, ''))
  return match?.[1] ?? ''
}

function entryProofs(entry: string): string[] {
  const proofs: string[] = []
  for (const line of entry.split('\n')) {
    const match = /^\s{2,}- `([^`]+)`/.exec(line)
    if (match?.[1] !== undefined && match[1].trim() !== '') proofs.push(match[1])
  }
  return proofs
}

function entryField(plain: string, field: string): string {
  const match = new RegExp('^\\s{2,}- ' + field + ':[ \\t]*(\\S+)', 'm').exec(plain)
  return match?.[1] ?? ''
}

function oldShapeLane(text: string): Lane | null {
  const lines = text.split('\n')
  if (lines[0] !== '---') return null
  for (const line of lines.slice(1)) {
    if (line === '---') return null
    const match = /^lane:[ \t]*(\S+)/.exec(line)
    if (match !== null) return match[1] === 'tiny' || match[1] === 'normal' || match[1] === 'high-risk' ? match[1] : null
  }
  return null
}

function isKeptLogEntry(entry: string): boolean {
  return /(^- \S+ | — )(blocked|decision)([\s:(]|$)/.test(firstLine(entry))
}

/** Refusals for an unmigrated five-section plan against its old text ("" when new). */
export function checkOldShape(oldText: string, newText: string, env: RuleEnv): Refusal[] {
  const refusals: Refusal[] = []
  const slug = env.path.slice(env.path.lastIndexOf('/') + 1).replace(/\.md$/, '')
  const migrate = 'zhrn plan migrate --plan ' + slug
  const oldV = oldShapeEntries(oldText, '## Validation')
  const newV = oldShapeEntries(newText, '## Validation')
  const newL = new Set(oldShapeEntries(newText, '## Log'))
  const have = new Set(newV)
  for (const entry of oldV) {
    if (!have.has(entry)) refusals.push({ field: 'Validation', rule: 'entry removed or rewritten (append-only): ' + firstLine(entry).slice(0, 120), next: restore(env.path) })
  }
  for (const entry of oldShapeEntries(oldText, '## Log')) {
    if (isKeptLogEntry(entry) && !newL.has(entry)) {
      refusals.push({ field: 'Log', rule: 'blocked or decision entry removed or rewritten (append-only): ' + firstLine(entry).slice(0, 120), next: restore(env.path) })
    }
  }

  const seen = new Set(oldV)
  const declared = oldShapeLane(newText)
  for (const entry of newV) {
    if (seen.has(entry) || env.known.has(entry)) continue
    const head = firstLine(entry)
    const field = 'Validation ' + (entryPhase(entry) || head.slice(0, 40))
    const plain = entry.replace(/`/g, '')
    const lane = declared === null ? null : env.effectiveLane(declared)
    const sameSession = /judge:[ \t]*same-session/.test(plain)
    const full = /mode:[ \t]*full|\smode[ \t]+full/.test(firstLine(plain))
    if (lane === 'high-risk' && sameSession && declared !== 'high-risk' && env.noDefaultBranch === true) {
      refusals.push({ field, ...noDefaultR3 })
      continue
    }
    if (lane === 'high-risk' && sameSession) {
      refusals.push({ field, rule: 'R3: the lane is high-risk and the entry declares a same-session judge', next: migrate })
      continue
    }
    if (full && sameSession) {
      refusals.push({ field, rule: 'H3: mode full needs an independent judge', next: migrate })
      continue
    }
    const verdict = entryVerdict(entry)
    if (verdict !== '' && (lane === 'high-risk' || full)) {
      const problems: string[] = []
      if (!/^\s{2,}- judge:[ \t]*independent(\s|$)/m.test(plain)) problems.push('no judge: independent sub-bullet')
      if (entryField(plain, 'judge_model') === '') problems.push('no judge_model: sub-bullet')
      const sha = entryField(plain, 'judged_sha')
      if (sha === '') problems.push('no judged_sha: sub-bullet')
      else if (!/^[0-9a-f]{7,40}$/.test(sha)) problems.push('judged_sha ' + sha + ' is not a commit SHA')
      if (problems.length > 0) {
        refusals.push({ field, rule: 'R8: ' + problems.join('; '), next: migrate })
        continue
      }
    }
    if (!approvable(verdict)) continue
    const proofs = entryProofs(entry)
    if (proofs.length === 0) {
      refusals.push({ field, rule: 'R2: verdict ' + verdict + ' cites no proof commands', next: migrate })
      continue
    }
    if (lane !== null) {
      const line = plain.split('\n').find((l) => /^\s{2,}- proof_classes:/.test(l)) ?? ''
      const classes = line.replace(/^.*proof_classes:\s*/, '').replace(/\(.*/, '').split(/[,\s]+/)
      const missing = REQUIRED_CLASSES[lane].filter((c) => !classes.includes(c))
      if (missing.length > 0) {
        refusals.push({ field, rule: 'R4: lane ' + lane + ' requires proof classes ' + REQUIRED_CLASSES[lane].join(',') + '; missing ' + missing.join(','), next: migrate })
        continue
      }
    }
    refusals.push(...proofRefusals(field, proofs, env, 'fix what the proof shows, then git commit'))
  }
  return refusals.map((r) => ({ ...r, field: slug + ' ' + r.field }))
}

// ── Git side ────────────────────────────────────────────────────────────────

const PLAN_PATH = new RegExp('^' + PLANS_DIR.replace(/\./g, '\\.') + '/(active|completed)/[^/]+\\.md$')
const INDEX = ':'

interface ChangedPlan {
  path: string
  /** Rename source, when git detected one. */
  from: string | null
  /** git's status letter: A, C, M, R or T. */
  status: string
  /** Not a regular file on one side (a symlink or a gitlink): never followed. */
  special: boolean
}

class GitFailure extends Error {}

function gitOut(deps: GuardDeps, args: string[]): string {
  const result = deps.git(args)
  if (result.code !== 0) throw new GitFailure('git ' + args.join(' ') + ' exited ' + result.code)
  return result.stdout
}

function resolves(deps: GuardDeps, rev: string): string | null {
  const result = deps.git(['rev-parse', '--verify', '--quiet', rev])
  return result.code === 0 ? result.stdout.trim() : null
}

interface Changes {
  /** Plans added, copied, modified or renamed. */
  plans: ChangedPlan[]
  /** Plans deleted. */
  deleted: string[]
  /** Every path the diff touches, both sides of a rename. */
  paths: string[]
}

/** One git diff between base and head (":" is the index): the changed plans and all touched paths. */
function changes(deps: GuardDeps, base: string, head: string): Changes {
  const range = head === INDEX ? ['--cached'] : [base, head]
  // --raw: the modes as well, so a typechange (T) or a symlink plan is never read through.
  const out = gitOut(deps, ['diff', ...range, '--raw', '-z', '-M'])
  const fields = out.split('\0')
  const plans: ChangedPlan[] = []
  const deleted: string[] = []
  const paths: string[] = []
  for (let i = 0; i + 1 < fields.length; ) {
    // ":<old mode> <new mode> <old sha> <new sha> <status>"
    const head = (fields[i] ?? '').replace(/^:/, '').split(' ')
    const status = head[4] ?? ''
    const regular = (mode: string | undefined): boolean => mode === '000000' || mode === '100644' || mode === '100755'
    const renamed = status.startsWith('R') || status.startsWith('C')
    const source = fields[i + 1] ?? ''
    const path = fields[i + (renamed ? 2 : 1)] ?? ''
    paths.push(source)
    if (renamed) paths.push(path)
    if (/^[ACMRT]/.test(status) && PLAN_PATH.test(path)) {
      plans.push({ path, from: status.startsWith('R') && source.startsWith(PLANS_DIR + '/') ? source : null, status: status.slice(0, 1), special: !regular(head[0]) || !regular(head[1]) })
    } else if (status.startsWith('D') && PLAN_PATH.test(path)) {
      deleted.push(path)
    } else if (status.startsWith('R') && PLAN_PATH.test(source)) {
      // Renamed out of the plans: the plan is gone from where the guard reads it, so it is a deletion.
      deleted.push(source)
    }
    i += renamed ? 3 : 2
  }
  return { plans, deleted, paths }
}

async function readBlob(deps: GuardDeps, rev: string, path: string): Promise<string | null> {
  if (deps.reader !== undefined) {
    const bytes = rev === INDEX ? await deps.reader.readIndexFile(path) : await deps.reader.readAt(rev, path)
    return bytes === null ? null : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
  }
  const result = deps.git(['show', (rev === INDEX ? '' : rev) + ':' + path])
  return result.code === 0 ? result.stdout : null
}

/** The plan's text on the old side: same path, else its rename source, else its active/ predecessor. */
async function readOld(deps: GuardDeps, base: string, plan: ChangedPlan): Promise<string | null> {
  const same = await readBlob(deps, base, plan.path)
  if (same !== null) return same
  if (plan.from !== null) {
    const source = await readBlob(deps, base, plan.from)
    if (source !== null) return source
  }
  if (plan.path.startsWith(COMPLETED_PLANS_DIR + '/')) {
    return readBlob(deps, base, ACTIVE_PLANS_DIR + '/' + plan.path.slice(COMPLETED_PLANS_DIR.length + 1))
  }
  return null
}

/**
 * The branch a staged commit forks from: ZHRN_DEFAULT_BRANCH, else origin/HEAD,
 * origin/master or origin/main; null when none resolves (the caller fails closed).
 */
async function defaultBranch(deps: GuardDeps, ctx: PlanContext): Promise<string | null> {
  const named = ctx.env['ZHRN_DEFAULT_BRANCH']
  if (named !== undefined && named !== '') return resolves(deps, named + '^{commit}') === null ? null : named
  for (const name of ['HEAD', 'master', 'main']) {
    if (deps.reader === undefined) {
      if (resolves(deps, 'origin/' + name + '^{commit}') !== null) return 'origin/' + name
      continue
    }
    const ref = 'refs/remotes/origin/' + name
    // A ref the disk shows absent is not asked for: the reader would spawn git to confirm it.
    if (deps.hasRef?.(ref) === false) continue
    if ((await deps.reader.resolve(ref)) !== null) return ref
  }
  return null
}

const FULL_SHA = /^[0-9a-f]{40}$/

/** lowerIsFork: lower is merge-base(default, upper), so an ancestor of upper. */
function judgedShaInRange(deps: GuardDeps, given: string, lower: string | null, upper: string, lowerIsFork: boolean): boolean {
  // A full sha goes straight to merge-base, which fails on anything that is not a commit.
  const sha = FULL_SHA.test(given) ? given : resolves(deps, given + '^{commit}')
  if (sha === null) return false
  // upper itself: an ancestor of the fork below it only when it is the fork.
  if (lowerIsFork && sha === upper && sha !== lower) return true
  const ancestor = (a: string, b: string): boolean => a === b || deps.git(['merge-base', '--is-ancestor', a, b]).code === 0
  if (ancestor(sha, upper)) {
    if (lower === null || sha === lower || !ancestor(sha, lower)) return true
  }
  if (lower === null) return false
  // A rebase rewrites the judged commit; the verdict carries over on an equal patch-id.
  const patchId = (diff: string): string[] =>
    deps.git(['patch-id', '--stable'], diff).stdout.split('\n').map((l) => l.split(' ')[0] ?? '').filter((id) => id !== '')
  const own = patchId(deps.git(['show', '--no-color', '--no-ext-diff', sha]).stdout)[0]
  if (own === undefined) return false
  return patchId(deps.git(['log', '-p', '--no-merges', '--no-color', '--no-ext-diff', lower + '..' + upper]).stdout).includes(own)
}

function judgesOf(models: string | null): string[] {
  if (models === null) return []
  try {
    const judges: unknown = (JSON.parse(models) as { judges?: unknown }).judges
    return Array.isArray(judges) ? judges.filter((j): j is string => typeof j === 'string' && /^[A-Za-z0-9._-]+$/.test(j)) : []
  } catch {
    return []
  }
}

function lazy<T>(make: () => T): () => T {
  let made = false
  let value: T | undefined
  return () => {
    if (!made) {
      value = make()
      made = true
    }
    return value as T
  }
}

function printRefusals(ctx: PlanContext, refusals: Refusal[]): void {
  for (const r of refusals) ctx.stderr('refused: ' + r.field + ': ' + r.rule + '; next: ' + r.next + '\n')
}

/**
 * What the lane and judge rules read from git; built once, and only when a plan adds a judged line.
 * Each read waits for the rule that needs it: the changed paths for a lane below high-risk, the
 * judge range for a high-risk or mode-full line (prepare runs before the rules ask for it).
 */
interface Gate {
  /** Null: no range resolves, which judges at high-risk (R6, fail closed). */
  lanePaths(): string[] | null
  /** No default branch resolved (staged only): the lane is raised for that, not for a path. */
  noDefault: boolean
  globs: string[]
  prepare(): Promise<void>
  judgeRange(): JudgeRange | string
}

async function guardDiff(base: string, head: string, parents: string[], ctx: PlanContext, deps: GuardDeps): Promise<number> {
  const changed = changes(deps, base, head)
  const plans = changed.plans
  if (plans.length === 0 && changed.deleted.length === 0) return EXIT.OK
  const staged = head === INDEX
  const none = 'no judge range resolves for ' + base + '..' + (staged ? 'index' : head)
  const noFork = 'no default branch resolves (origin/HEAD, origin/master, origin/main; or name one in ZHRN_DEFAULT_BRANCH), so no judge range for HEAD..index'

  const buildGate = async (): Promise<Gate> => {
    const globs = reviewGlobs([(await readBlob(deps, base, 'AGENTS.md')) ?? '', (await readBlob(deps, head, 'AGENTS.md')) ?? ''])
    if (!staged) {
      const models = await readBlob(deps, base, 'models.json')
      const judgeRange = lazy((): JudgeRange | string => {
        const upper = resolves(deps, head + '^{commit}')
        if (upper === null) return none
        const lower = resolves(deps, base + '^{commit}')
        if (lower === null && resolves(deps, base + '^{tree}') === null) return none
        return { lower, upper, allow: judgesOf(models), inRange: (sha) => judgedShaInRange(deps, sha, lower, upper, false) }
      })
      return { lanePaths: () => changed.paths, noDefault: false, globs, prepare: async () => {}, judgeRange }
    }
    // As in the hook (merge-base || return 1): no default branch or no fork point means
    // no range, so the lane is high-risk and the judge range is unresolved.
    const from = await defaultBranch(deps, ctx)
    const lanePaths = lazy((): string[] | null => {
      // R6: staged paths plus every path since the fork; A...HEAD diffs from merge-base(A, HEAD).
      const since = from === null ? null : deps.git(['diff', '--name-only', from + '...HEAD'])
      if (since !== null && since.code === 0) return [...changed.paths, ...since.stdout.split('\n').filter((p) => p !== '')]
      ctx.stderr(from === null ? 'warning: R6: no default branch resolves (push to origin, or set ZHRN_DEFAULT_BRANCH); judging at high-risk (fail closed)\n' : 'warning: R6: no changed-path range since the default branch; judging at high-risk (fail closed)\n')
      return null
    })
    let range: JudgeRange | string = from === null ? noFork : none
    const prepare = lazy(async (): Promise<void> => {
      if (from === null) return
      const upper = deps.reader === undefined ? resolves(deps, 'HEAD^{commit}') : await deps.reader.resolve('HEAD')
      let lower: string | null = null
      if (deps.reader !== undefined) {
        try {
          lower = await deps.reader.mergeBase(from, 'HEAD')
        } catch {
          lower = null // git failed: no fork point, as merge-base || return 1
        }
      } else {
        const fork = deps.git(['merge-base', from, 'HEAD'])
        lower = fork.code === 0 ? fork.stdout.trim() : null
      }
      if (upper === null || lower === null) return
      const allow = judgesOf(await readBlob(deps, lower, 'models.json'))
      range = { lower, upper, allow, inRange: (sha) => judgedShaInRange(deps, sha, lower, upper, true) }
    })
    return { lanePaths, noDefault: from === null, globs, prepare, judgeRange: () => range }
  }
  let gate: Gate | null = null

  // MERGE: lines a merge parent already holds were guarded on that side.
  const mergeParents = lazy((): string[] => {
    if (!staged) return []
    if (parents.length > 0) return parents
    let file: string
    const dir = deps.gitDir?.() ?? null
    if (dir !== null) file = join(dir, 'MERGE_HEAD')
    else {
      const path = deps.git(['rev-parse', '--git-path', 'MERGE_HEAD'])
      if (path.code !== 0) return []
      file = isAbsolute(path.stdout.trim()) ? path.stdout.trim() : join(ctx.cwd, path.stdout.trim())
    }
    const text = deps.readFile(file)
    return text === null ? [] : text.split('\n').filter((l) => l.trim() !== '')
  })

  const refusals: Refusal[] = []
  // A deleted plan with history is a removed block; the close move (completed/<slug>.md on the new side) is not.
  for (const path of changed.deleted) {
    const slug = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
    // The close move only: completed/<slug>.md arrives in this same diff, added or renamed from this
    // very path; a rename from another plan would carry that plan's lines in place of these.
    const completed = COMPLETED_PLANS_DIR + '/' + slug + '.md'
    if (path.startsWith(ACTIVE_PLANS_DIR + '/') && plans.some((p) => p.path === completed && (p.status === 'A' || (p.status === 'R' && p.from === path)))) continue
    const oldText = await readBlob(deps, base, path)
    if (oldText === null) continue
    const oldParsed = parseBlock(oldText)
    if (oldParsed.ok || (oldParsed.reason === 'absent' && oldShapeEntries(oldText, '## Validation').length > 0)) {
      // git stash refuses a path git rm or git mv already took out of the index; checkout puts it back.
      refusals.push({ field: slug + ' block', rule: 'the plan was deleted; its committed lines are append-only', next: 'git checkout HEAD -- ' + path })
    }
  }
  for (const plan of plans) {
    if (plan.special) {
      const slug = plan.path.slice(plan.path.lastIndexOf('/') + 1).replace(/\.md$/, '')
      refusals.push({ field: slug + ' block', rule: 'a plan is a regular file; this diff makes it, or changes it from, a symlink or gitlink (status ' + plan.status + ')', next: restore(plan.path) })
      continue
    }
    // An emptied plan is judged, not skipped: against a block or Validation entries it is a removal.
    const text = await readBlob(deps, head, plan.path)
    if (text === null) continue
    const oldText = await readOld(deps, base, plan)
    const parsed = parseBlock(text)
    let oldParsed = oldText === null ? null : parseBlock(oldText)
    const slug = plan.path.slice(plan.path.lastIndexOf('/') + 1).replace(/\.md$/, '')
    // migrate in place: the block migrate builds from the old text stands in as the old side, so a
    // byte-identical migrate adds nothing and any other line, field or close is judged as usual.
    const gainsBlock = parsed.ok && oldText !== null && oldText !== '' && oldParsed !== null && !oldParsed.ok && oldParsed.reason === 'absent'
    if (gainsBlock && text.slice(parsed.end) !== oldText) {
      // The old body keeps its history (Validation entries included): a block goes on top of it unchanged.
      refusals.push({ field: slug + ' block', rule: 'a block was added over a changed plan body; the old text stays byte-identical under it (append-only)', next: restore(plan.path) })
      continue
    }
    if (gainsBlock) {
      const { planMigration } = await import('./migrate')
      try {
        oldParsed = { ok: true, block: planMigration(oldText).block, end: 0 }
      } catch (e) {
        // Fail closed: a block migrate would not write is not judged as a new plan over old history.
        refusals.push({
          field: slug + ' block',
          rule: 'a block was added over an old-shape plan that zhrn plan migrate refuses (' + (e instanceof Error ? e.message : String(e)) + ')',
          next: restore(plan.path) + ', fix the old plan by hand, then zhrn plan migrate --plan ' + slug,
        })
        continue
      }
    }
    const known = new Set<string>()
    for (const parent of mergeParents()) {
      const theirs = await readOld(deps, parent, plan)
      if (theirs === null) continue
      const block = parseBlock(theirs)
      if (block.ok) for (const record of block.block.records) known.add(serializeRecord(record))
      else for (const entry of oldShapeEntries(theirs, '## Validation')) known.add(entry)
    }
    // The lane and judge rules apply to judged lines only: a plan that adds none costs no further git read.
    const oldRecords = new Set(oldParsed !== null && oldParsed.ok ? oldParsed.block.records.map((r) => serializeRecord(r)) : [])
    const judged = !parsed.ok || parsed.block.records.some((r) => r.kind === 'v' && r.verdict !== 'BLOCKED' && r.verdict !== 'UNBLOCKED' && !oldRecords.has(serializeRecord(r)) && !known.has(serializeRecord(r)))
    if (judged && gate === null) gate = await buildGate()
    const built = gate
    // R8 reads the judge range for a high-risk lane or a mode-full line only.
    const laneOf = (declared: Lane): Lane => (built === null || declared === 'high-risk' ? 'high-risk' : raiseLane(declared, built.lanePaths(), built.globs))
    if (built !== null && parsed.ok && (laneOf(parsed.block.lane) === 'high-risk' || parsed.block.records.some((r) => r.kind === 'v' && r.mode === 'full'))) {
      await built.prepare()
    }
    const env: RuleEnv = {
      path: plan.path,
      // Not built means no judged line was seen; both fail closed should a rule ask anyway.
      effectiveLane: laneOf,
      noDefaultBranch: built !== null && built.noDefault,
      judgeRange: () => (built === null ? none : built.judgeRange()),
      runProof: deps.runProof,
      known,
      activeCopy: false,
      say: ctx.stdout,
    }
    if (!parsed.ok) {
      if (parsed.reason === 'malformed') {
        refusals.push({ field: slug + ' ' + parsed.field, rule: 'line ' + parsed.line + ': ' + parsed.rule, next: restore(plan.path) })
      } else if (oldParsed !== null && oldParsed.ok) {
        refusals.push({ field: slug + ' block', rule: 'the zhrn-plan block was removed', next: restore(plan.path) })
      } else {
        refusals.push(...checkOldShape(oldText ?? '', text, env))
      }
      continue
    }
    if (plan.path.startsWith(COMPLETED_PLANS_DIR + '/')) {
      env.activeCopy = (await readBlob(deps, head, ACTIVE_PLANS_DIR + '/' + slug + '.md')) !== null
    }
    refusals.push(...checkBlock(oldParsed !== null && oldParsed.ok ? oldParsed.block : null, parsed.block, env))
  }
  printRefusals(ctx, refusals)
  return refusals.length === 0 ? EXIT.OK : EXIT.REFUSED
}

async function guardTrailer(mode: string, file: string, ctx: PlanContext, deps: GuardDeps): Promise<number> {
  const path = isAbsolute(file) ? file : join(ctx.cwd, file)
  const message = deps.readFile(path)
  if (message === null) {
    ctx.stderr('error: cannot read the commit message file ' + file + '\n')
    return EXIT.INTERNAL
  }
  const trailers: PlanTrailer[] = []
  for (const plan of changes(deps, 'HEAD', INDEX).plans) {
    const text = await readBlob(deps, INDEX, plan.path)
    const parsed = text === null ? null : parseBlock(text)
    if (parsed === null || !parsed.ok) continue
    const oldText = await readOld(deps, 'HEAD', plan)
    const old = oldText === null ? null : parseBlock(oldText)
    const slug = plan.path.slice(plan.path.lastIndexOf('/') + 1).replace(/\.md$/, '')
    trailers.push({ slug, phase: trailerPhase(old !== null && old.ok ? old.block : null, parsed.block) })
  }
  if (mode === 'prepare') {
    const prepared = prepareMessage(message, trailers)
    if (prepared !== message) deps.writeFile(path, prepared)
    return EXIT.OK
  }
  const refusals = checkMessage(message, trailers)
  printRefusals(ctx, refusals)
  return refusals.length === 0 ? EXIT.OK : EXIT.REFUSED
}

/** The seams bound to the real git, shell and file system. */
export function defaultGuardDeps(ctx: PlanContext): GuardDeps {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(ctx.env)) if (value !== undefined) env[key] = value
  const git = (args: string[], input?: string): GitResult => {
    const result = Bun.spawnSync(['git', ...args], { cwd: ctx.cwd, env, stdin: input === undefined ? 'ignore' : Buffer.from(input), stdout: 'pipe', stderr: 'ignore' })
    return { code: result.exitCode, stdout: result.stdout.toString() }
  }
  const readFile = (path: string): string | null => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  }
  // The worktree root and git dir come from the file system; git is asked only when they do not.
  const root = lazy((): string => {
    const found = env['GIT_DIR'] || env['GIT_WORK_TREE'] ? null : findRoot(ctx.cwd)
    if (found !== null) return found
    const top = git(['rev-parse', '--show-toplevel'])
    return top.code === 0 ? top.stdout.trim() : ctx.cwd
  })
  const gitDir = lazy((): string | null => {
    if (env['GIT_DIR']) return resolvePath(ctx.cwd, env['GIT_DIR'])
    const dotGit = join(root(), '.git')
    try {
      if (statSync(dotGit).isDirectory()) return dotGit
    } catch {
      return null
    }
    const link = /^gitdir: (.+)\n?$/.exec(readFile(dotGit) ?? '')
    return link?.[1] === undefined ? null : resolvePath(root(), link[1])
  })
  return {
    git,
    reader: createGitReader(root(), { env: ctx.env }),
    gitDir,
    hasRef(ref) {
      const dir = gitDir()
      if (dir === null || env['GIT_COMMON_DIR'] || env['GIT_NAMESPACE']) return null
      const shared = readFile(join(dir, 'commondir'))
      const common = shared === null ? dir : resolvePath(dir, shared.trim())
      // Loose and packed refs are the files backend; any other backend is git's to answer.
      if (existsSync(join(common, 'reftable'))) return null
      if (existsSync(join(common, ref))) return true
      return (readFile(join(common, 'packed-refs')) ?? '').split('\n').some((line) => line.endsWith(' ' + ref))
    },
    runProof(command) {
      // The 300 s bound is defensive: a hung proof must not hold the commit forever.
      const result = Bun.spawnSync(['sh', '-c', command], { cwd: root(), env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 300_000 })
      return { code: result.exitCode ?? 124, output: result.stdout.toString() + result.stderr.toString() }
    },
    readFile,
    writeFile(path, text) {
      writeFileSync(path, text)
    },
  }
}

const USAGE = 'usage: zhrn plan guard [--staged [<merge-parent>...]] | --range <base>..<head> | --trailer prepare|check <msgfile>\n'

/** args is what follows "zhrn plan guard". Resolves the exit code: 0 ok, 1 refused, 2 usage, 3 git or internal error. */
export async function runGuard(args: string[], ctx: PlanContext, deps: GuardDeps = defaultGuardDeps(ctx)): Promise<number> {
  try {
    const [flag, ...rest] = args
    if (flag === undefined || flag === FLAG_STAGED) {
      if (rest.some((arg) => arg.startsWith('-'))) {
        ctx.stderr(USAGE)
        return EXIT.USAGE
      }
      return await guardDiff('HEAD', INDEX, rest, ctx, deps)
    }
    if (flag === FLAG_RANGE) {
      const match = rest.length === 1 ? /^([^.\s][^\s]*?)\.\.([^.\s][^\s]*)$/.exec(rest[0] ?? '') : null
      if (match?.[1] === undefined || match[2] === undefined) {
        ctx.stderr(USAGE)
        return EXIT.USAGE
      }
      return await guardDiff(match[1], match[2], [], ctx, deps)
    }
    if (flag === FLAG_TRAILER && rest.length === 2 && (rest[0] === 'prepare' || rest[0] === 'check') && rest[1] !== undefined) {
      return await guardTrailer(rest[0], rest[1], ctx, deps)
    }
    ctx.stderr(USAGE)
    return EXIT.USAGE
  } catch (error) {
    ctx.stderr('error: zhrn plan guard: ' + (error instanceof Error ? error.message : String(error)) + '\n')
    return EXIT.INTERNAL
  }
}
