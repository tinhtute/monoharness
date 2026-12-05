// The installer half of the zhrn CLI; cli.ts loads it for every command but `plan`.
import { routes } from './routes'
import { installProject } from './installer/install'
import { runCheck, ERR_DRIFT } from './installer/check'
import { updateProject, UpdateError } from './installer/update'
import { uninstallProject } from './installer/uninstall'
import { spawnSync } from 'node:child_process'
import { TOOL_NAME } from './installer/paths'

const version = process.env.ZHRN_VERSION ?? '0.0.0-dev'

function gitTopLevel(cwd: string): string {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error('not inside a git repository; pass --root <dir>')
  }
  return result.stdout.trim()
}

function printHelp(): void {
  console.log(`${TOOL_NAME} ${version}

Usage:
  ${TOOL_NAME} install [--root <dir>]
  ${TOOL_NAME} update [--root <dir>] [--check] [--all] [--force]
  ${TOOL_NAME} uninstall [--root <dir>]
  ${TOOL_NAME} plan <command> [--plan <slug>] [args]
  ${TOOL_NAME} --version

install, update and uninstall manage the harness files in a repository.
plan runs the plan state machine; see \`${TOOL_NAME} plan --help\`.`)
}

const args = process.argv.slice(2)
const first = args[0]

if (first === '--version' || first === '-v') {
  console.log(`${TOOL_NAME} version ${version}`)
  process.exit(0)
}

if (first === undefined || first === '--help' || first === '-h') {
  printHelp()
  process.exit(first === undefined ? 2 : 0)
}

const route = routes.find((candidate) => candidate.name === first)
if (!route) {
  console.error(`error: unknown command '${first}'`)
  printHelp()
  process.exit(2)
}

if (route.name === 'install') {
  let root: string | undefined
  const rest = args.slice(1)
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === '--root') {
      const value = rest[index + 1]
      if (value === undefined || value.startsWith('--')) {
        console.error('error: --root requires a directory')
        process.exit(2)
      }
      root = value
      index += 1
    } else {
      console.error(`error: unknown install argument '${arg}'`)
      process.exit(2)
    }
  }
  try {
    const result = installProject(root ?? gitTopLevel(process.cwd()), version)
    process.stdout.write(result.output)
    process.exit(0)
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}


if (route.name === 'update') {
  let root: string | undefined
  let check = false
  let all = false
  let force = false
  const rest = args.slice(1)
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === '--root') {
      const value = rest[index + 1]
      if (value === undefined || value.startsWith('--')) {
        console.error('error: --root requires a directory')
        process.exit(2)
      }
      root = value
      index += 1
    } else if (arg === '--check') {
      check = true
    } else if (arg === '--all') {
      all = true
    } else if (arg === '--force') {
      force = true
    } else {
      console.error(`error: unknown update argument '${arg}'`)
      process.exit(2)
    }
  }
  if (force && check) {
    console.error('error: --force cannot be combined with --check')
    process.exit(2)
  }
  if (all && !check) {
    console.error('error: --all requires --check')
    process.exit(2)
  }
  try {
    const target = root ?? (all ? process.cwd() : gitTopLevel(process.cwd()))
    if (check) {
      const result = runCheck(target, all)
      process.stdout.write(result.output)
      if (result.failed > 0) {
        console.error(`error: ${result.failed} repository(ies) could not be checked`)
        process.exit(1)
      }
      if (result.drifted > 0) {
        console.error(`error: ${ERR_DRIFT}`)
        process.exit(1)
      }
      process.exit(0)
    }
    const result = updateProject(target, version, force)
    process.stdout.write(result.output)
    process.exit(0)
  } catch (error) {
    if (error instanceof UpdateError && error.output.length > 0) process.stdout.write(error.output)
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}


if (route.name === 'uninstall') {
  let root: string | undefined
  const rest = args.slice(1)
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === '--root') {
      const value = rest[index + 1]
      if (value === undefined || value.startsWith('--')) {
        console.error('error: --root requires a directory')
        process.exit(2)
      }
      root = value
      index += 1
    } else {
      console.error(`error: unknown uninstall argument '${arg}'`)
      process.exit(2)
    }
  }
  try {
    const result = uninstallProject(root ?? gitTopLevel(process.cwd()), version)
    process.stdout.write(result.output)
    process.exit(0)
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
