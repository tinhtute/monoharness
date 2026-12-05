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
  planAmbiguous: (active: string[]): Refusal => ({
    field: '--plan',
    rule: `${active.length} plans are active (${active.join(', ')})`,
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
  blockMalformed: (field: string, line: number, rule: string, path: string): Refusal => ({
    field,
    rule: `line ${line}: ${rule}`,
    next: `git restore ${path}`,
  }),
  unknownPhase: (phase: string, phases: string[], p: string): Refusal => ({
    field: 'phase',
    rule: `no phase ${phase} (phases: ${phases.join(',')})`,
    next: `zhrn plan status${p}`,
  }),
  // retry: the caller's command line with the missing part filled in.
  noProofs: (phase: string, retry: string): Refusal => ({
    field: 'proof',
    rule: `phase ${phase} declares no proof`,
    next: retry,
  }),
  noClasses: (phase: string, retry: string): Refusal => ({
    field: 'proof_classes',
    rule: `phase ${phase} declares no proof class`,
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
    next: `zhrn plan gate ${phase} --verdict APPROVED${p}`,
  }),
  staleApproval: (phase: string, p: string): Refusal => ({
    field: 'proof_hash',
    rule: `phase ${phase} was amended after its APPROVED v line`,
    next: `zhrn plan gate ${phase} --verdict APPROVED${p}`,
  }),
  highRiskClose: (phase: string, p: string): Refusal => ({
    field: 'judge',
    rule: `high-risk close needs ${phase} gated full, independent`,
    next: `zhrn plan gate ${phase} --verdict APPROVED --mode full --judge independent${p}`,
  }),
  normalCloseMode: (phase: string, p: string): Refusal => ({
    field: 'mode',
    rule: `close needs ${phase} gated in mode gate or full`,
    next: `zhrn plan gate ${phase} --verdict APPROVED --mode gate${p}`,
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
} as const

export type RefusalName = keyof typeof REFUSALS
