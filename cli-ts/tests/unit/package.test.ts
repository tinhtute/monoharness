import { expect, test } from 'bun:test'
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
