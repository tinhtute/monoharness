// Active-plan selection (plan zhrn-plan-state, block-verbs/T2; R15).
// Several plans may be active; `--plan <slug>` is required only when more than
// one is. A slug is a file name under .monows/plans/active/ without `.md`.

import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { REFUSALS } from './refuse'
import { ACTIVE_PLANS_DIR, FLAG_PLAN, type Refusal } from './types'

export const SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/

/** Walk up from cwd to the directory holding `.git` (directory or worktree file). */
export function findRoot(cwd: string): string | null {
  let dir = cwd
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/** Sorted slugs of the active plans; README.md is not a plan. */
export function listActive(root: string): string[] {
  let names: string[]
  try {
    names = readdirSync(join(root, ACTIVE_PLANS_DIR))
  } catch {
    return []
  }
  return names
    .filter((n) => n.endsWith('.md') && n !== 'README.md')
    .map((n) => n.slice(0, -3))
    .sort()
}

export function planPath(root: string, slug: string): string {
  return join(root, ACTIVE_PLANS_DIR, `${slug}.md`)
}

export type PlanFlag = { ok: true; plan: string | null; rest: string[] } | { ok: false; usage: string }

/** Take `--plan <slug>` or `--plan=<slug>` out of args, at most once. */
export function takePlanFlag(args: string[]): PlanFlag {
  let plan: string | null = null
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    let value: string | undefined
    if (a === FLAG_PLAN) {
      value = args[++i]
      if (value === undefined) return { ok: false, usage: `${FLAG_PLAN} needs a slug` }
    } else if (a.startsWith(`${FLAG_PLAN}=`)) {
      value = a.slice(FLAG_PLAN.length + 1)
    } else {
      rest.push(a)
      continue
    }
    if (plan !== null) return { ok: false, usage: `${FLAG_PLAN} given twice` }
    if (!SLUG_RE.test(value)) return { ok: false, usage: `${FLAG_PLAN} ${value}: not a slug` }
    plan = value
  }
  return { ok: true, plan, rest }
}

export type Selection = { ok: true; slug: string; flagNeeded: boolean } | { ok: false; refusal: Refusal }

/** Pick the plan a verb acts on from the active slugs and the --plan value. */
export function selectPlan(active: string[], wanted: string | null): Selection {
  const flagNeeded = active.length > 1
  if (wanted !== null) {
    return active.includes(wanted)
      ? { ok: true, slug: wanted, flagNeeded }
      : { ok: false, refusal: REFUSALS.planUnknown(wanted, active) }
  }
  if (active.length === 0) return { ok: false, refusal: REFUSALS.noActivePlan() }
  if (active.length > 1) return { ok: false, refusal: REFUSALS.planAmbiguous(active) }
  return { ok: true, slug: active[0] as string, flagNeeded }
}
