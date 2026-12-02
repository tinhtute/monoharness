import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..', '..')
const cli = join(root, 'src', 'cli.ts')

function run(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
}

describe('cli skeleton', () => {
  test('prints the version', () => {
    const result = run(['--version'])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('zharness version 0.0.0-dev\n')
  })

  test('help lists exactly the installer verbs', () => {
    const result = run(['--help'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('zharness install')
    expect(result.stdout).toContain('zharness update')
    expect(result.stdout).toContain('zharness uninstall')
    expect(result.stdout).not.toContain('orchestrate')
  })

  test('registered verbs fail closed before implementation', () => {
    for (const verb of ['install', 'update', 'uninstall']) {
      const result = run([verb])
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('not implemented')
    }
  })

  test('unknown commands fail closed', () => {
    const result = run(['preflight'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("unknown command 'preflight'")
  })
})
