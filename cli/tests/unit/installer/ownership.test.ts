import { afterAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadOwnershipWithLegacySeed, ORIGIN_CREATED, ORIGIN_PREEXISTING, ORIGIN_UNKNOWN, OwnershipLedger, KIND_FILE, KIND_GITIGNORE } from '../../../src/installer/ownership'
import { OWNERSHIP_FILE, originalFileNames, ORIGINAL_DIR, safePath } from '../../../src/installer/paths'
import { removeTempDirs, tempDir } from '../../helpers/tmp'

afterAll(removeTempDirs)

function root(): string {
  return tempDir('zharness-ownership-test-')
}

function sha(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

describe('ownership ledger', () => {
  test('records origins write-once and returns unknown for unseen keys', () => {
    const ledger = OwnershipLedger.empty()
    expect(ledger.record(KIND_FILE, 'a.md', ORIGIN_PREEXISTING)).toBe(ORIGIN_PREEXISTING)
    expect(ledger.record(KIND_FILE, 'a.md', ORIGIN_CREATED)).toBe(ORIGIN_PREEXISTING)
    expect(ledger.get(KIND_FILE, 'missing.md')).toBe(ORIGIN_UNKNOWN)
  })

  test('preserves malformed rows while updating parsed rows', () => {
    const ledger = OwnershipLedger.parse(`opaque row\nfile\ta.md\tpreexisting\n`)
    ledger.set(KIND_FILE, 'a.md', ORIGIN_CREATED)
    ledger.set(KIND_GITIGNORE, '/.zharness/', ORIGIN_CREATED)
    const serialized = ledger.serialize()
    expect(serialized).toContain('opaque row\n')
    expect(serialized).toContain('file\ta.md\tcreated_by_installer\n')
    expect(serialized).toContain('gitignore\t/.zharness/\tcreated_by_installer\n')
  })

  test('uses collision-free safe path encoding', () => {
    expect(safePath('.monows/WORKFLOW.md')).toBe('.monows_2FWORKFLOW.md')
    expect(safePath('a_b/c')).toBe('a__b_2Fc')
    expect(originalFileNames('a/b')[0]).toBe('a_2Fb.orig')
  })

  test('seeds legacy ownership from originals and base hashes', () => {
    const repo = root()
    mkdirSync(join(repo, '.monows'), { recursive: true })
    writeFileSync(join(repo, '.monows', 'WORKFLOW.md'), 'current')
    mkdirSync(join(repo, ORIGINAL_DIR), { recursive: true })
    writeFileSync(join(repo, ORIGINAL_DIR, `${safePath('.monows/WORKFLOW.md')}.orig`), 'consumer original')
    const base = new Map([['.monows/WORKFLOW.md', sha('installer base')]])
    const ledger = loadOwnershipWithLegacySeed(repo, ['.monows/WORKFLOW.md'], base)
    expect(ledger.get(KIND_FILE, '.monows/WORKFLOW.md')).toBe(ORIGIN_PREEXISTING)
  })

  test('does not seed legacy rows when a ledger already exists', () => {
    const repo = root()
    mkdirSync(join(repo, '.zharness', 'base'), { recursive: true })
    writeFileSync(join(repo, OWNERSHIP_FILE), '')
    writeFileSync(join(repo, 'AGENTS.md'), 'consumer')
    const ledger = loadOwnershipWithLegacySeed(repo, [], new Map([['x', 'y']]))
    expect(ledger.get(KIND_FILE, 'AGENTS.md')).toBe(ORIGIN_UNKNOWN)
  })
})


describe('ownership ledger ambiguity guard', () => {
  test('a row with an extra field for the path counts as ambiguous', () => {
    const ledger = OwnershipLedger.parse('file\tdocs/playbooks/check.md\tcreated_by_installer\textra\n')
    expect(ledger.hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/check.md')).toBe(true)
  })

  test('a row with an unknown origin for the path counts as ambiguous', () => {
    const ledger = OwnershipLedger.parse('file\tdocs/playbooks/check.md\tbogus\n')
    expect(ledger.hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/check.md')).toBe(true)
  })

  test('conflicting origins for the path count as ambiguous', () => {
    const ledger = OwnershipLedger.parse('file\tdocs/playbooks/check.md\tpreexisting\nfile\tdocs/playbooks/check.md\tcreated_by_installer\n')
    expect(ledger.hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/check.md')).toBe(true)
  })

  test('one well-formed row, or repeated identical rows, is not ambiguous', () => {
    expect(OwnershipLedger.parse('file\tdocs/playbooks/check.md\tcreated_by_installer\n').hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/check.md')).toBe(false)
    expect(OwnershipLedger.parse('file\tdocs/playbooks/check.md\tpreexisting\nfile\tdocs/playbooks/check.md\tpreexisting\n').hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/check.md')).toBe(false)
  })

  test('a malformed row for another path does not taint this path', () => {
    const ledger = OwnershipLedger.parse('file\tdocs/playbooks/other.md\tbogus\nfile\tdocs/playbooks/check.md\tcreated_by_installer\n')
    expect(ledger.hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/check.md')).toBe(false)
    expect(ledger.hasAmbiguousOrigin(KIND_FILE, 'docs/playbooks/other.md')).toBe(true)
  })
})
