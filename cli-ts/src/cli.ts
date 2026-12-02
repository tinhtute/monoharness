#!/usr/bin/env bun
import { routes } from './routes'
import { installProject } from './installer/install'
import { spawnSync } from 'node:child_process'

const version = process.env.ZHARNESS_VERSION ?? '0.0.0-dev'

function gitTopLevel(cwd: string): string {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error('not inside a git repository; pass --root <dir>')
  }
  return result.stdout.trim()
}

function printHelp(): void {
  console.log(`zharness ${version}

Usage:
  zharness install [--root <dir>]
  zharness update [--root <dir>] [--check] [--all] [--force]
  zharness uninstall [--root <dir>]
  zharness --version

zharness is an installer/updater. It does not run the lifecycle.`)
}

const args = process.argv.slice(2)
const first = args[0]

if (first === '--version' || first === '-v') {
  console.log(`zharness version ${version}`)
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
      if (value === undefined) {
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

console.error(`error: '${route.name}' is not implemented in the TypeScript skeleton yet`)
process.exit(2)
