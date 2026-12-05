// Refusals of `zhrn plan` (plan zhrn-plan-state, block-verbs/T2; R6).
// Every refusal names the field at fault, the rule it broke and one valid next
// command, and prints as one stderr line:
//   refused: <field>: <rule>; next: <one valid command>
// Verbs build refusals only through REFUSALS, so a test can walk every one.

import { EXIT, type PlanContext, type Refusal } from './types'

/** Collapse anything that would break the one-line shape. */
function oneLine(s: string): string {
  return s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
}

/** ` --plan <slug>` when selection needed it, else empty (R15). */
export function planFlag(slug: string | null | undefined): string {
  return slug ? ` --plan ${slug}` : ''
}

export function formatRefusal(r: Refusal): string {
  return `refused: ${oneLine(r.field)}: ${oneLine(r.rule)}; next: ${oneLine(r.next)}\n`
}

/** R3: one refusal line is at most 40 tokens, tokens = ceil(bytes/4). */
const MAX_LINE_BYTES = 160

/** Clips the rule so the printed line fits MAX_LINE_BYTES; field and next stay whole. */
function fit(r: Refusal): Refusal {
  const room = MAX_LINE_BYTES - Buffer.byteLength(formatRefusal({ ...r, rule: '' }))
  let rule = oneLine(r.rule)
  if (Buffer.byteLength(rule) <= room) return r
  while (rule.length > 0 && Buffer.byteLength(rule) + 3 > room) rule = rule.slice(0, -1)
  return { ...r, rule: `${rule.trimEnd()}...` }
}

/** One shell word: bare when it is plainly safe, else single-quoted. */
function shellQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`
}

/** The first n items joined by sep, then "+k more" for the rest. */
function some(items: string[], n: number, sep: string): string {
  const shown = items.slice(0, n)
  if (items.length > n) shown.push(`+${items.length - n} more`)
  return shown.join(sep)
}

/** Print one refusal on stderr and return the refusal exit code. */
export function refuse(ctx: PlanContext, r: Refusal): number {
  ctx.stderr(formatRefusal(r))
  return EXIT.REFUSED
}

/** p = ` --plan <slug>` or '' (see planFlag). */
export const REFUSALS = {
  noActivePlan: (): Refusal => ({
    field: 'plan',
    rule: 'no plan in .monows/plans/active',
    next: 'zhrn plan new <slug> --lane normal --phase <name> --classes unit --proof <cmd>',
  }),
  planAmbiguous: (active: string[]): Refusal => fit({
    field: '--plan',
    rule: `${active.length} plans are active (${some(active, 2, ', ')})`,
    next: `zhrn plan status --plan ${active[0] ?? '<slug>'}`,
  }),
  planUnknown: (slug: string, active: string[]): Refusal => ({
    field: '--plan',
    rule: `no active plan ${slug}`,
    next: active.length > 0 ? `zhrn plan status --plan ${active[0]}` : `zhrn plan new ${slug} --lane normal --phase <name> --classes unit --proof <cmd>`,
  }),
  planExists: (slug: string): Refusal => ({
    field: 'slug',
    rule: `plan ${slug} already exists`,
    next: `zhrn plan status --plan ${slug}`,
  }),
  blockAbsent: (p: string): Refusal => ({
    field: 'zhrn-plan',
    rule: 'plan has no block (old shape)',
    next: `zhrn plan migrate${p}`,
  }),
  // Stashing works whether the plan is tracked or not: back to HEAD, or out of the tree.
  // path: relative to the cwd, as git reads a pathspec.
  blockMalformed: (field: string, line: number, rule: string, path: string): Refusal =>
    fit({
      field,
      rule: `line ${line}: ${rule}`,
      next: `git stash push -u -- ${path}`,
    }),
  unknownPhase: (phase: string, phases: string[], p: string): Refusal =>
    fit({
      field: 'phase',
      rule: `no phase ${phase} (phases: ${some(phases, 3, ',')})`,
      next: `zhrn plan status${p}`,
    }),
  // retry: the caller's command line with the missing part filled in.
  noProofs: (phase: string, retry: string): Refusal => ({
    field: 'proof',
    rule: `${phase} has no --proof`,
    next: retry,
  }),
  noClasses: (phase: string, retry: string): Refusal => ({
    field: 'proof_classes',
    rule: `${phase} has no --classes`,
    next: retry,
  }),
  afterUnknown: (phase: string, dep: string, retry: string): Refusal => ({
    field: 'after',
    rule: `phase ${phase} is after undeclared phase ${dep}`,
    next: retry,
  }),
  noBase: (p: string): Refusal => ({
    field: 'base',
    rule: 'proofs never ran on HEAD (no base: line), gate needs one',
    next: `zhrn plan status${p}`,
  }),
  closed: (sha: string, p: string): Refusal => ({
    field: 'close',
    rule: `plan closed at ${sha.slice(0, 7)}`,
    next: `zhrn plan status${p}`,
  }),
  afterNotApproved: (phase: string, dep: string, p: string): Refusal => ({
    field: 'after',
    rule: `phase ${phase} needs an APPROVED v line on ${dep}`,
    next: `zhrn plan next${p}`,
  }),
  phaseBlocked: (phase: string, p: string): Refusal => ({
    field: 'verdict',
    rule: `phase ${phase} is BLOCKED`,
    next: `zhrn plan unblock ${phase}${p}`,
  }),
  phaseNotBlocked: (phase: string, p: string): Refusal => ({
    field: 'verdict',
    rule: `phase ${phase} is not BLOCKED`,
    next: `zhrn plan next${p}`,
  }),
  notApproved: (phase: string, p: string): Refusal => ({
    field: 'verdict',
    rule: `phase ${phase} has no current APPROVED v line`,
    next: `zhrn plan next${p}`,
  }),
  staleApproval: (phase: string, p: string): Refusal => ({
    field: 'proof_hash',
    rule: `phase ${phase} was amended after its APPROVED v line`,
    next: `zhrn plan next${p}`,
  }),
  highRiskClose: (phase: string, p: string): Refusal => ({
    field: 'judge',
    rule: `high-risk close needs ${phase} gated full, independent`,
    next: `zhrn plan next${p}`,
  }),
  normalCloseMode: (phase: string, p: string): Refusal => ({
    field: 'mode',
    rule: `close needs ${phase} gated in mode gate or full`,
    next: `zhrn plan next${p}`,
  }),
  sameProofs: (phase: string, p: string): Refusal => ({
    field: 'proof',
    rule: `phase ${phase} already has this proof set`,
    next: `zhrn plan next${p}`,
  }),
  headUnresolved: (): Refusal => ({
    field: 'HEAD',
    rule: 'HEAD does not resolve to a commit',
    next: 'git commit',
  }),
  alreadyMigrated: (p: string): Refusal => ({
    field: 'block',
    rule: 'the plan already has a zhrn-plan block',
    next: `zhrn plan next${p}`,
  }),
  // new on a block-less plan prepends a block and keeps the body (V-a).
  notMigratable: (field: string, rule: string, slug: string): Refusal =>
    fit({
      field,
      rule,
      next: `zhrn plan new ${slug} --lane normal --phase <name> --classes unit --proof <cmd>`,
    }),
  afterCycle: (phase: string, retry: string): Refusal =>
    fit({
      field: 'after',
      rule: `after: lines form a cycle through ${phase}`,
      next: retry,
    }),
  // target, relative to the cwd: the plan when the file is read-only, else the nearest
  // existing directory on its path (lock, temp file or plans directory not creatable).
  planUnwritable: (code: string, target: string): Refusal =>
    fit({
      field: 'plan',
      rule: `${code}: cannot write ${target}`,
      next: `chmod u+w ${target}`,
    }),
  // lock: relative to the cwd. A live writer releases it within a second and a lock
  // older than staleSeconds is taken over, so the next is the same command again;
  // never a removal, which would let two writers rename over each other.
  planLocked: (lock: string, staleSeconds: number, verb: string, args: string[]): Refusal => {
    const head = `held by another writer, expires ${staleSeconds}s after its mtime:`
    const same = `zhrn plan ${verb}${args.map((a) => ` ${shellQuote(a)}`).join('')}`
    const fits = Buffer.byteLength(formatRefusal({ field: 'lock', rule: head, next: same })) <= MAX_LINE_BYTES
    return fit({ field: 'lock', rule: `${head} ${lock}`, next: fits ? same : `zhrn plan ${verb} <same arguments>` })
  },
} as const

export type RefusalName = keyof typeof REFUSALS
