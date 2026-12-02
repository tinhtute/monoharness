#!/usr/bin/env bun
import { routes } from './routes'

const version = process.env.ZHARNESS_VERSION ?? '0.0.0-dev'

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

console.error(`error: '${route.name}' is not implemented in the TypeScript skeleton yet`)
process.exit(2)
