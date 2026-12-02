import { describe, expect, test } from 'bun:test'
import { parseBaseManifest, serializeBaseManifest } from '../../../src/installer/manifest'

describe('base manifest', () => {
  test('parses the Rust manifest shape', () => {
    const parsed = parseBaseManifest(new TextEncoder().encode(JSON.stringify({
      zharness_version: '0.24.0',
      installed_at: '2026-01-01T00:00:00Z',
      files: [{ path: '.monows/WORKFLOW.md', sha256: 'abc' }],
    })))
    expect(parsed.zharnessVersion).toBe('0.24.0')
    expect(parsed.files.get('.monows/WORKFLOW.md')).toBe('abc')
  })

  test('serializes files in sorted order', () => {
    const output = serializeBaseManifest('1', 'now', new Map([['z', '1'], ['a', '2']]))
    expect(output.indexOf('"path":"a"')).toBeLessThan(output.indexOf('"path":"z"'))
    expect(output.endsWith('\n')).toBe(true)
  })

  test('fails closed on malformed manifests', () => {
    expect(() => parseBaseManifest(new TextEncoder().encode('{"files":{}}'))).toThrow(/expected/)
  })
})
