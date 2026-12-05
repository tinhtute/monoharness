import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { agentsBlockOf, applyAgentsBlock, ensureLines } from '../../../src/projection/documents'
import { BLOCK_BEGIN, BLOCK_END } from '../../../src/installer/paths'

describe('managed document projection', () => {
  test('replaces only the marked AGENTS block', () => {
    const original = `# Intro\n\n${BLOCK_BEGIN}\nold\n${BLOCK_END}\n\n# Outro\n`
    const result = applyAgentsBlock(original, 'new\n')
    expect(result.changed).toBe(true)
    expect(result.content).toBe(`# Intro\n\n${BLOCK_BEGIN}\nnew\n${BLOCK_END}\n\n# Outro\n`)
    expect(agentsBlockOf(result.content)).toBe(`${BLOCK_BEGIN}\nnew\n${BLOCK_END}`)
  })

  test('appends a marked AGENTS block without rewriting consumer prose', () => {
    const result = applyAgentsBlock('# Consumer\n', 'body')
    expect(result.content).toBe(`# Consumer\n\n${BLOCK_BEGIN}\nbody\n${BLOCK_END}\n`)
  })

  test('adds exact managed ignore lines', () => {
    const withLines = ensureLines('node_modules\n', ['# zhrn managed set', '/.zhrn/'])
    expect(withLines).toBe('node_modules\n# zhrn managed set\n/.zhrn/\n')
  })
})

const repoRoot = resolve(import.meta.dir, '../../../..')

test('embedded workflow remains byte-identical to the repository projection', () => {
  const embedded = readFileSync(join(repoRoot, 'cli/docs/embedded/WORKFLOW.md'))
  const projected = readFileSync(join(repoRoot, '.monows/WORKFLOW.md'))
  expect(projected).toEqual(embedded)
})
