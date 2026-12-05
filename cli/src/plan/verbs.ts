// The `zhrn plan` verbs (plan zhrn-plan-state, block-verbs/T3; R5, R6, R15).
//
//   new <slug> --lane L --phase P [--after a,b] --classes C --proof CMD... [--phase ...]
//   next | status
//   gate <phase> --verdict V --mode M --judge J --judge-model ID [--sha SHA]
//   amend <phase> --classes C --proof CMD...
//   close | block <phase> | unblock <phase>
//   every verb but new takes --plan <slug>, needed only when >1 plan is active
//
// After `new`, each writing verb appends exactly one block line through one
// atomic rename (block.ts appendRecord, then write tmp + rename). Only the block
// is read; the body is carried over as bytes. `gate` never runs proofs: the
// guard re-runs them (Q7). `migrate` lives in its own module and reaches
// runVerb through the deps seam (VerbDeps.migrate).

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  appendRecord,
  BlockFormatError,
  closeLine,
  currentProofSet,
  lastVLine,
  nextSeq,
  parseBlock,
  proofSetHash,
  serializeBlock,
} from './block'
import { createGitReader } from './gitread'
import { migrate, MigrateError } from './migrate'
import { planFlag, REFUSALS, refuse } from './refuse'
import { findRoot, listActive, planPath, selectPlan, SLUG_RE, takePlanFlag } from './select'
import {
  EXIT,
  JUDGES,
  LANES,
  MODES,
  PLAN_VERBS,
  PROOF_CLASSES,
  type Block,
  type BlockRecord,
  type Judge,
  type Lane,
  type Mode,
  type Phase,
  type PlanContext,
  type ProofClass,
  type ProofSet,
  type Refusal,
  type Verdict,
  type VerbName,
} from './types'

/** Side effects a verb needs beyond the plan file; tests inject fakes. */
export interface VerbDeps {
  /** HEAD as 40 lowercase hex, or null when it does not resolve. */
  resolveHead(root: string): Promise<string | null>
  /** Runs one proof command in root; resolves its exit code. */
  runProof(cmd: string, root: string, env: Record<string, string | undefined>): Promise<number>
  /** Seam for migrate.ts (migrate(text): string); a test may leave it unset. */
  migrate?: (text: string) => string
}

export const defaultDeps: VerbDeps = {
  async resolveHead(root) {
    // In-process on the allowlisted layout, git CLI otherwise (gitread.ts, R10).
    const sha = await createGitReader(root).resolve('HEAD')
    return sha !== null && /^[0-9a-f]{40}$/.test(sha) ? sha : null
  },
  async runProof(cmd, root, env) {
    const p = Bun.spawn(['sh', '-c', cmd], { cwd: root, env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
    return Math.min(await p.exited, 255)
  },
  migrate,
}

const GATE_VERDICTS = ['APPROVED', 'APPROVE_WITH_REQUESTS', 'REQUEST_CHANGES'] as const satisfies readonly Verdict[]
const APPROVABLE: readonly Verdict[] = ['APPROVED', 'APPROVE_WITH_REQUESTS']

class Usage extends Error {}

function usage(ctx: PlanContext, message: string): number {
  ctx.stderr(`usage: ${message}\n`)
  return EXIT.USAGE
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined, flag: string): T {
  if (value === undefined || !(values as readonly string[]).includes(value)) throw new Usage(`${flag} must be one of ${values.join('|')}`)
  return value as T
}

function parseClasses(value: string): ProofClass[] {
  const given = value.split(',')
  for (const c of given) oneOf(PROOF_CLASSES, c, '--classes')
  return PROOF_CLASSES.filter((c) => given.includes(c))
}

/** Flags with one value each; a flag may repeat only when listed in repeatable. */
function parseFlags(args: string[], allowed: string[], repeatable: string[] = []): { positional: string[]; flags: Map<string, string[]> } {
  const positional: string[] = []
  const flags = new Map<string, string[]>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (!a.startsWith('--')) {
      positional.push(a)
      continue
    }
    if (!allowed.includes(a)) throw new Usage(`unknown flag ${a}`)
    const v = args[++i]
    if (v === undefined) throw new Usage(`${a} needs a value`)
    const list = flags.get(a) ?? []
    if (list.length > 0 && !repeatable.includes(a)) throw new Usage(`${a} given twice`)
    list.push(v)
    flags.set(a, list)
  }
  return { positional, flags }
}

function one(flags: Map<string, string[]>, flag: string): string {
  const v = flags.get(flag)?.[0]
  if (v === undefined) throw new Usage(`${flag} is required`)
  return v
}

// ── Block state ─────────────────────────────────────────────────────────────

/** Effective v line approvable and judged on the phase's current proof set. */
export function isDone(block: Block, phase: string): boolean {
  const v = lastVLine(block, phase)
  const set = currentProofSet(block, phase)
  return v !== null && set !== null && APPROVABLE.includes(v.verdict) && v.proofHash === proofSetHash(set)
}

export function isBlocked(block: Block, phase: string): boolean {
  return lastVLine(block, phase)?.verdict === 'BLOCKED'
}

/** The phase's effective v line satisfies the lane's close rule (Q16, V-b); assumes isDone. */
export function laneOk(block: Block, phase: string): boolean {
  const v = lastVLine(block, phase)
  if (v === null) return false
  if (block.lane === 'high-risk') return v.mode === 'full' && v.judge === 'independent'
  if (block.lane === 'normal') return v.mode === 'gate' || v.mode === 'full'
  return true
}

/** The default gate a lane needs at close (Q16). */
function laneGate(lane: Lane): string {
  return lane === 'high-risk' ? '--mode full --judge independent' : '--mode gate --judge same-session'
}

/** One line, at most 40 tokens (R3): the next valid command and why. */
export function nextLine(block: Block, p: string): string {
  const closed = closeLine(block)
  if (closed !== null) return `closed ${closed.sha.slice(0, 7)}; next: none\n`
  const open = block.phases.filter((ph) => !isDone(block, ph.name) || !laneOk(block, ph.name))
  if (open.length === 0) return `all phases done; next: zhrn plan close${p}\n`
  const ready = open.find((ph) => ph.after.every((d) => isDone(block, d))) ?? (open[0] as Phase)
  const name = ready.name
  if (isBlocked(block, name)) return `${name} BLOCKED; next: zhrn plan unblock ${name}${p}\n`
  const v = lastVLine(block, name)
  const why = isDone(block, name) ? 'lane' : v !== null && APPROVABLE.includes(v.verdict) ? 'stale' : v === null || v.verdict === 'UNBLOCKED' ? 'open' : 'changes'
  return `${name} ${why}; next: zhrn plan gate ${name} --verdict APPROVED ${laneGate(block.lane)} --judge-model <id>${p}\n`
}

function statusText(block: Block, slug: string): string {
  const out = [`plan ${slug} lane ${block.lane} base ${block.base ? `${block.base.sha.slice(0, 7)} rc=${block.base.rc}` : '-'}`]
  for (const ph of block.phases) {
    const v = lastVLine(block, ph.name)
    const state = isDone(block, ph.name) ? 'done' : isBlocked(block, ph.name) ? 'blocked' : v === null ? 'open' : APPROVABLE.includes(v.verdict) ? 'stale' : v.verdict
    const set = currentProofSet(block, ph.name)
    out.push(`${ph.name} ${state} p${set?.seq ?? 0} v${v?.seq ?? 0}${ph.after.length > 0 ? ` after ${ph.after.join(',')}` : ''}`)
  }
  const closed = closeLine(block)
  if (closed !== null) out.push(`closed ${closed.sha.slice(0, 7)}`)
  return `${out.join('\n')}\n`
}

// ── File ────────────────────────────────────────────────────────────────────

/**
 * One write: tmp file in the same directory, then rename over the plan. Plans
 * are read and written as latin1 so every body byte (UTF-8 included) survives.
 */
export function atomicWrite(path: string, text: string | Buffer): void {
  const tmp = join(dirname(path), `.${basename(path)}.zhrn-${process.pid}.tmp`)
  try {
    writeFileSync(tmp, typeof text === 'string' ? Buffer.from(text, 'latin1') : text)
    renameSync(tmp, path)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw error
  }
}

interface Loaded {
  root: string
  slug: string
  path: string
  p: string
  text: string
  block: Block
  end: number
}

type Load = { ok: true; plan: Loaded; rest: string[] } | { ok: false; code: number }

function load(args: string[], ctx: PlanContext): Load {
  const flag = takePlanFlag(args)
  if (!flag.ok) return { ok: false, code: usage(ctx, flag.usage) }
  const root = findRoot(ctx.cwd)
  if (root === null) {
    ctx.stderr('error: not inside a git repository\n')
    return { ok: false, code: EXIT.INTERNAL }
  }
  const sel = selectPlan(listActive(root), flag.plan)
  if (!sel.ok) return { ok: false, code: refuse(ctx, sel.refusal) }
  const p = planFlag(sel.flagNeeded || flag.plan !== null ? sel.slug : null)
  const path = planPath(root, sel.slug)
  const text = readFileSync(path, 'latin1')
  const parsed = parseBlock(text)
  if (!parsed.ok) {
    const rel = path.slice(root.length + 1)
    const r = parsed.reason === 'absent' ? REFUSALS.blockAbsent(p) : REFUSALS.blockMalformed(parsed.field, parsed.line, parsed.rule, rel)
    return { ok: false, code: refuse(ctx, r) }
  }
  return { ok: true, plan: { root, slug: sel.slug, path, p, text, block: parsed.block, end: parsed.end }, rest: flag.rest }
}

function append(plan: Loaded, record: BlockRecord): number {
  atomicWrite(plan.path, appendRecord(plan.text, plan.end, record))
  return EXIT.OK
}

function phaseOf(plan: Loaded, name: string | undefined, verb: string): string | Refusal {
  if (name === undefined) throw new Usage(`zhrn plan ${verb} <phase>`)
  const names = plan.block.phases.map((ph) => ph.name)
  return names.includes(name) ? name : REFUSALS.unknownPhase(name, names, plan.p)
}

// ── Verbs ───────────────────────────────────────────────────────────────────

async function verbNew(args: string[], ctx: PlanContext, deps: VerbDeps): Promise<number> {
  const slug = args[0]
  if (slug === undefined || slug.startsWith('--')) throw new Usage('zhrn plan new <slug> --lane <lane> --phase <name> --classes <c> --proof <cmd>')
  if (!SLUG_RE.test(slug)) throw new Usage(`${slug}: not a slug`)
  let lane: Lane | null = null
  const phases: Phase[] = []
  const sets: { classes: ProofClass[] | null; proofs: string[] }[] = []
  for (let i = 1; i < args.length; i++) {
    const flag = args[i] as string
    const value = args[++i]
    if (value === undefined) throw new Usage(`${flag} needs a value`)
    const cur = sets[sets.length - 1]
    const ph = phases[phases.length - 1]
    if (flag === '--lane') {
      if (lane !== null) throw new Usage('--lane given twice')
      lane = oneOf(LANES, value, '--lane')
    } else if (flag === '--phase') {
      phases.push({ name: value, after: [] })
      sets.push({ classes: null, proofs: [] })
    } else if (ph === undefined || cur === undefined) {
      throw new Usage(`${flag} must follow a --phase`)
    } else if (flag === '--after') {
      ph.after = value.split(',')
    } else if (flag === '--classes') {
      cur.classes = parseClasses(value)
    } else if (flag === '--proof') {
      cur.proofs.push(value)
    } else {
      throw new Usage(`unknown flag ${flag}`)
    }
  }
  if (lane === null) throw new Usage('--lane is required')
  if (phases.length === 0) throw new Usage('at least one --phase is required')
  const retry = (ph: string): string => `zhrn plan new ${slug} ... --phase ${ph} --classes unit --proof <cmd>`
  const names = phases.map((ph) => ph.name)
  for (const [i, ph] of phases.entries()) {
    const set = sets[i] as { classes: ProofClass[] | null; proofs: string[] }
    if (set.proofs.length === 0) return refuse(ctx, REFUSALS.noProofs(ph.name, retry(ph.name)))
    if (set.classes === null) return refuse(ctx, REFUSALS.noClasses(ph.name, retry(ph.name)))
    const dep = ph.after.find((d) => !names.includes(d))
    if (dep !== undefined) return refuse(ctx, REFUSALS.afterUnknown(ph.name, dep, `zhrn plan new ${slug} ... --phase ${dep} ...`))
  }

  const root = findRoot(ctx.cwd)
  if (root === null) throw new Error('not inside a git repository')
  const path = planPath(root, slug)
  let body = `# ${slug}\n`
  if (existsSync(path)) {
    body = readFileSync(path, 'latin1')
    const existing = parseBlock(body)
    if (existing.ok || existing.reason !== 'absent') return refuse(ctx, REFUSALS.planExists(slug))
  }
  const head = await deps.resolveHead(root)
  if (head === null) return refuse(ctx, REFUSALS.headUnresolved())
  let rc = 0
  for (const set of sets) for (const cmd of set.proofs) rc = Math.max(rc, await deps.runProof(cmd, root, ctx.env))
  const records: ProofSet[] = phases.map((ph, i) => {
    const set = sets[i] as { classes: ProofClass[]; proofs: string[] }
    return { kind: 'p', phase: ph.name, seq: 1, classes: set.classes, proofs: set.proofs }
  })
  const block: Block = { version: 1, lane, base: { sha: head, rc }, phases, records }
  const text = serializeBlock(block) // throws BlockFormatError on a name or command the grammar cannot hold
  mkdirSync(dirname(path), { recursive: true })
  atomicWrite(path, text + body)
  ctx.stdout(`base: ${head.slice(0, 7)} rc=${rc}\n`)
  return EXIT.OK
}

async function verbGate(plan: Loaded, rest: string[], ctx: PlanContext, deps: VerbDeps): Promise<number> {
  const { positional, flags } = parseFlags(rest, ['--verdict', '--mode', '--judge', '--judge-model', '--sha'])
  if (positional.length > 1) throw new Usage('zhrn plan gate takes one phase')
  const verdict = oneOf(GATE_VERDICTS, flags.get('--verdict')?.[0], '--verdict')
  const mode: Mode = oneOf(MODES, flags.get('--mode')?.[0], '--mode')
  const judge: Judge = oneOf(JUDGES, flags.get('--judge')?.[0], '--judge')
  const judgeModel = one(flags, '--judge-model')
  const shaArg = flags.get('--sha')?.[0]
  if (shaArg !== undefined && !/^[0-9a-f]{40}$/.test(shaArg)) throw new Usage('--sha must be 40 lowercase hex characters')
  const { block, p } = plan
  const closed = closeLine(block)
  if (closed !== null) return refuse(ctx, REFUSALS.closed(closed.sha, p))
  const phase = phaseOf(plan, positional[0], 'gate')
  if (typeof phase !== 'string') return refuse(ctx, phase)
  if (block.base === null) return refuse(ctx, REFUSALS.noBase(p))
  if (isBlocked(block, phase)) return refuse(ctx, REFUSALS.phaseBlocked(phase, p))
  const dep = block.phases.find((ph) => ph.name === phase)?.after.find((d) => !isDone(block, d))
  if (dep !== undefined) return refuse(ctx, REFUSALS.afterNotApproved(phase, dep, p))
  const set = currentProofSet(block, phase)
  if (set === null) return refuse(ctx, REFUSALS.noProofs(phase, `zhrn plan amend ${phase} --classes unit --proof <cmd>${p}`))
  const sha = shaArg ?? (await deps.resolveHead(plan.root))
  if (sha === null) return refuse(ctx, REFUSALS.headUnresolved())
  return append(plan, {
    kind: 'v',
    phase,
    seq: nextSeq(block, 'v', phase),
    verdict,
    mode,
    judge,
    judgeModel,
    judgedSha: sha,
    proofHash: proofSetHash(set),
  })
}

function verbAmend(plan: Loaded, rest: string[], ctx: PlanContext): number {
  const { positional, flags } = parseFlags(rest, ['--classes', '--proof'], ['--proof'])
  if (positional.length > 1) throw new Usage('zhrn plan amend takes one phase')
  const classes = parseClasses(one(flags, '--classes'))
  const proofs = flags.get('--proof') ?? []
  const { block, p } = plan
  const closed = closeLine(block)
  if (closed !== null) return refuse(ctx, REFUSALS.closed(closed.sha, p))
  const phase = phaseOf(plan, positional[0], 'amend')
  if (typeof phase !== 'string') return refuse(ctx, phase)
  if (proofs.length === 0) return refuse(ctx, REFUSALS.noProofs(phase, `zhrn plan amend ${phase} --classes ${classes.join(',')} --proof <cmd>${p}`))
  const set: ProofSet = { kind: 'p', phase, seq: nextSeq(block, 'p', phase), classes, proofs }
  const cur = currentProofSet(block, phase)
  if (cur !== null && proofSetHash(cur) === proofSetHash(set)) return refuse(ctx, REFUSALS.sameProofs(phase, p))
  return append(plan, set)
}

async function verbClose(plan: Loaded, rest: string[], ctx: PlanContext, deps: VerbDeps): Promise<number> {
  if (rest.length > 0) throw new Usage('zhrn plan close takes no arguments besides --plan')
  const { block, p } = plan
  const closed = closeLine(block)
  if (closed !== null) return refuse(ctx, REFUSALS.closed(closed.sha, p))
  for (const ph of block.phases) {
    const v = lastVLine(block, ph.name)
    if (v === null || !APPROVABLE.includes(v.verdict)) return refuse(ctx, REFUSALS.notApproved(ph.name, p))
    if (!isDone(block, ph.name)) return refuse(ctx, REFUSALS.staleApproval(ph.name, p))
    if (!laneOk(block, ph.name)) return refuse(ctx, block.lane === 'high-risk' ? REFUSALS.highRiskClose(ph.name, p) : REFUSALS.normalCloseMode(ph.name, p))
  }
  const sha = await deps.resolveHead(plan.root)
  if (sha === null) return refuse(ctx, REFUSALS.headUnresolved())
  return append(plan, { kind: 'close', sha })
}

function verbBlock(plan: Loaded, rest: string[], ctx: PlanContext, verdict: 'BLOCKED' | 'UNBLOCKED'): number {
  const verb = verdict === 'BLOCKED' ? 'block' : 'unblock'
  if (rest.length !== 1) throw new Usage(`zhrn plan ${verb} <phase>`)
  const { block, p } = plan
  const closed = closeLine(block)
  if (closed !== null) return refuse(ctx, REFUSALS.closed(closed.sha, p))
  const phase = phaseOf(plan, rest[0], verb)
  if (typeof phase !== 'string') return refuse(ctx, phase)
  const blocked = isBlocked(block, phase)
  if (verdict === 'BLOCKED' && blocked) return refuse(ctx, REFUSALS.phaseBlocked(phase, p))
  if (verdict === 'UNBLOCKED' && !blocked) return refuse(ctx, REFUSALS.phaseNotBlocked(phase, p))
  return append(plan, {
    kind: 'v',
    phase,
    seq: nextSeq(block, 'v', phase),
    verdict,
    mode: null,
    judge: null,
    judgeModel: null,
    judgedSha: null,
    proofHash: null,
  })
}

/** runVerb with injected side effects; runVerb uses defaultDeps. */
export async function runVerbWith(verb: VerbName, args: string[], ctx: PlanContext, deps: VerbDeps): Promise<number> {
  try {
    if (!(PLAN_VERBS as readonly string[]).includes(verb)) return usage(ctx, `unknown plan verb ${verb}`)
    if (verb === 'new') return await verbNew(args, ctx, deps)
    if (verb === 'migrate' && deps.migrate === undefined) {
      ctx.stderr('error: zhrn plan migrate is not available in this build\n')
      return EXIT.INTERNAL
    }
    if (verb === 'migrate') return runMigrate(args, ctx, deps.migrate as (text: string) => string)
    const loaded = load(args, ctx)
    if (!loaded.ok) return loaded.code
    const { plan, rest } = loaded
    switch (verb) {
      case 'next':
        if (rest.length > 0) throw new Usage('zhrn plan next takes no arguments besides --plan')
        ctx.stdout(nextLine(plan.block, plan.p))
        return EXIT.OK
      case 'status':
        if (rest.length > 0) throw new Usage('zhrn plan status takes no arguments besides --plan')
        ctx.stdout(statusText(plan.block, plan.slug))
        return EXIT.OK
      case 'gate':
        return await verbGate(plan, rest, ctx, deps)
      case 'amend':
        return verbAmend(plan, rest, ctx)
      case 'close':
        return await verbClose(plan, rest, ctx, deps)
      case 'block':
        return verbBlock(plan, rest, ctx, 'BLOCKED')
      case 'unblock':
        return verbBlock(plan, rest, ctx, 'UNBLOCKED')
    }
  } catch (error) {
    if (error instanceof Usage) return usage(ctx, error.message)
    if (error instanceof MigrateError) {
      return refuse(ctx, { field: error.field, rule: error.rule, next: 'edit the plan by hand, then zhrn plan migrate' })
    }
    // A value the block grammar cannot hold (phase name, judge model, proof command).
    if (error instanceof BlockFormatError) return usage(ctx, `${error.field}: ${error.rule}`)
    ctx.stderr(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    return EXIT.INTERNAL
  }
}

/** migrate seam: selects the block-less plan and rewrites it as block + original bytes. */
function runMigrate(args: string[], ctx: PlanContext, migrate: (text: string) => string): number {
  const flag = takePlanFlag(args)
  if (!flag.ok) return usage(ctx, flag.usage)
  if (flag.rest.length > 0) throw new Usage('zhrn plan migrate takes no arguments besides --plan')
  const root = findRoot(ctx.cwd)
  if (root === null) throw new Error('not inside a git repository')
  const sel = selectPlan(listActive(root), flag.plan)
  if (!sel.ok) return refuse(ctx, sel.refusal)
  const path = planPath(root, sel.slug)
  // migrate.ts works on decoded text (old Log lines use " — "), so this path is UTF-8.
  atomicWrite(path, Buffer.from(migrate(readFileSync(path, 'utf8')), 'utf8'))
  return EXIT.OK
}

/** Frozen entry point (types.ts): runs one verb against the real git and shell. */
export function runVerb(verb: VerbName, args: string[], ctx: PlanContext): Promise<number> {
  return runVerbWith(verb, args, ctx, defaultDeps)
}
