import { describe, expect, test } from 'bun:test'
import { agentsBlockOf, applyAgentsBlock, ensureLines, managedDocuments, removeLines } from '../../../src/projection/documents'
import { AGENTS_TARGET, BLOCK_BEGIN, BLOCK_END } from '../../../src/installer/paths'

describe('managed document projection', () => {
  test('declares only the managed document surface', () => {
    expect(managedDocuments.map((doc) => doc.destination)).toEqual([
      '.monows/WORKFLOW.md',
      '.monows/PROJECT.md',
      AGENTS_TARGET,
      '.gitignore',
    ])
  })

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

  test('adds and removes exact managed ignore lines', () => {
    const withLines = ensureLines('node_modules\n', ['# zharness v0.15 managed set', '/.zharness/'])
    expect(withLines).toBe('node_modules\n# zharness v0.15 managed set\n/.zharness/\n')
    expect(removeLines(withLines, ['/.zharness/'])).toBe('node_modules\n# zharness v0.15 managed set\n')
  })
})
