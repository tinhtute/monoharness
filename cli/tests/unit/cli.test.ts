import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { routes } from '../../src/routes'
import { testEnv } from '../helpers'

const root = resolve(import.meta.dir, '..', '..')
const cli = join(root, 'src', 'cli.ts')

function run(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env: testEnv() })
}

describe('cli skeleton', () => {
  test('prints the version', () => {
    const result = run(['--version'])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('zhrn version 0.0.0-dev\n')
  })

  test('help lists exactly the installer verbs', () => {
    const result = run(['--help'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('zhrn install')
    expect(result.stdout).toContain('zhrn update')
    expect(result.stdout).toContain('zhrn uninstall')
    expect(result.stdout).not.toContain('orchestrate')
  })

  test('uninstall rejects unknown arguments before resolving a repository', () => {
    const result = run(['uninstall', '--bogus'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("unknown uninstall argument '--bogus'")
  })

  test('unknown commands fail closed', () => {
    const result = run(['preflight'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("unknown command 'preflight'")
  })
})

describe('route metadata', () => {
  test('registers exactly the installer verbs', () => {
    expect(routes.map((route) => route.name)).toEqual(['install', 'update', 'uninstall'])
  })
})

test('package output is deterministic across independent temporary roots', () => {
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'package.ts'), '--check'], {
    cwd: root,
    encoding: 'utf8',
  })
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  expect(result.stdout).toContain('package output deterministic:')
})

test('release build does not enable Bun bytecode (ADR 0023 decision 6)', () => {
  const source = readFileSync(join(root, 'scripts', 'release.ts'), 'utf8')
  expect(source).toContain("'--compile'")
  const enabled = /['"]--bytecode['"]|bytecode\s*:/.test(source)
  expect(enabled, 'release.ts must not pass --bytecode (ADR 0023 decision 6)').toBe(false)
})
