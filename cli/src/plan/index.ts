// `zhrn plan` entry point. cli.ts dispatches here before the installer is
// imported. No top-level await: the release build uses --bytecode.
//
// This is the contract-freeze stub: it settles argv handling, help and exit
// codes. The command modules (verbs.ts, guard.ts, merge.ts) are wired in here
// when they land, each behind a dynamic import so one verb loads one module.

import { EXIT, PLAN_COMMANDS, type PlanCommand } from './types'

export const PLAN_USAGE = `Usage:
  zhrn plan new|next|gate|amend|close|block|unblock|status|migrate [--plan <slug>] [args]
  zhrn plan guard [--staged]
  zhrn plan guard --range <base>..<head>
  zhrn plan guard --trailer prepare|check <msgfile>
  zhrn plan merge %O %A %B %P

--plan <slug> is required only when more than one plan is active.
Exit codes: 0 ok; 1 refusal; 2 usage error; 3 internal or git error.
`

function isPlanCommand(value: string): value is PlanCommand {
  return (PLAN_COMMANDS as readonly string[]).includes(value)
}

/** argv is what follows `zhrn plan`. Resolves the process exit code. */
export async function runPlan(argv: string[]): Promise<number> {
  const command = argv[0]
  if (command === '--help' || command === '-h') {
    process.stdout.write(PLAN_USAGE)
    return EXIT.OK
  }
  if (command === undefined || !isPlanCommand(command)) {
    process.stderr.write(command === undefined ? 'error: zhrn plan needs a command\n' : `error: unknown plan command '${command}'\n`)
    process.stderr.write(PLAN_USAGE)
    return EXIT.USAGE
  }
  process.stderr.write(`error: zhrn plan ${command} is not available in this build\n`)
  return EXIT.INTERNAL
}
