import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { testEnv } from '../helpers/env'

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
