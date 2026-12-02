import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dir, '../../../..')

test('embedded workflow remains byte-identical to the repository projection', () => {
  const embedded = readFileSync(join(repoRoot, 'cli/docs/embedded/WORKFLOW.md'))
  const projected = readFileSync(join(repoRoot, '.monows/WORKFLOW.md'))
  expect(projected).toEqual(embedded)
})
