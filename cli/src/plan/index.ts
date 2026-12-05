import { runGuard } from './guard'
import { runMerge } from './merge'
import { runVerb } from './verbs'
import { EXIT, PLAN_VERBS, type PlanContext, type VerbName } from './types'

export const PLAN_HELP = `usage: zhrn plan <command> [--plan <slug>] [args]

  new <slug> --lane tiny|normal|high-risk --phase <name> [--after <p1,p2>]
      --classes <output,unit,integration> --proof '<cmd>'... [--phase <name> ...]
  next | status
  gate <phase> --verdict APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES
      --mode gate|full|bounded --judge independent|same-session --judge-model <id> [--sha <40hex>]
  amend <phase> --classes <c> --proof '<cmd>'...
  close
  block | unblock <phase>
  migrate
  guard [--staged] | --range <base>..<head> | --trailer prepare|check <msgfile>
  merge %O %A %B %P

--plan <slug> is needed only when more than one plan is active.
exit: 0 ok, 1 refused, 2 usage, 3 internal or git error
`

/** `zhrn plan <argv>`; resolves the exit code. */
export async function runPlan(argv: string[]): Promise<number> {
  const ctx: PlanContext = {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  }
  const [command, ...rest] = argv
  if (command === '--help' || command === '-h') {
    ctx.stdout(PLAN_HELP)
    return EXIT.OK
  }
  try {
    if (command !== undefined && (PLAN_VERBS as readonly string[]).includes(command)) {
      return await runVerb(command as VerbName, rest, ctx)
    }
    if (command === 'guard') return await runGuard(rest, ctx)
    if (command === 'merge') {
      const [o, a, b, p] = rest
      if (rest.length !== 4 || o === undefined || a === undefined || b === undefined || p === undefined) {
        ctx.stderr('usage: zhrn plan merge %O %A %B %P\n')
        return EXIT.USAGE
      }
      return await runMerge(o, a, b, p)
    }
  } catch (error) {
    ctx.stderr(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    return EXIT.INTERNAL
  }
  ctx.stderr(command === undefined ? PLAN_HELP : `usage: unknown plan command '${command}'\n${PLAN_HELP}`)
  return EXIT.USAGE
}
