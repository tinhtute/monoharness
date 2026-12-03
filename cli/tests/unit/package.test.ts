import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..', '..')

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
