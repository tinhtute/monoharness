#!/usr/bin/env bun
// Entry point. `zhrn plan` is dispatched before the installer modules load, so
// a hook's guard call pays only for the plan code (R4 latency budget).
// No top-level await: the compiled --bytecode build does not support it.

if (process.argv[2] === 'plan') {
  import('./plan/index')
    .then(({ runPlan }) => runPlan(process.argv.slice(3)))
    .then(
      (code) => process.exit(code),
      (error) => {
        process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(3)
      },
    )
} else {
  import('./cli-installer')
}
