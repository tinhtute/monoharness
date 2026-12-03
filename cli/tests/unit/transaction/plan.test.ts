import { afterAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { executeTransaction, TransactionError } from '../../../src/transaction/plan'
import { removeTempDirs, tempDir } from '../../helpers/tmp'

afterAll(removeTempDirs)

function fixtureRoot(): string {
  return tempDir('zharness-transaction-test-')
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

describe('transaction filesystem core', () => {
  test('writes atomically inside the root', () => {
    const root = fixtureRoot()
    const result = executeTransaction(root, [
      { type: 'write', path: '.monows/WORKFLOW.md', content: 'managed\n', expectAbsent: true },
    ])
    expect(result.operationsApplied).toBe(1)
    expect(readFileSync(join(root, '.monows', 'WORKFLOW.md'), 'utf8')).toBe('managed\n')
  })

  test('copies and removes root-confined files', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'source.txt'), 'payload')
    executeTransaction(root, [
      { type: 'copy', source: 'source.txt', destination: 'copied.txt', expectAbsent: true },
      { type: 'remove', path: 'source.txt', expectedSha256: sha256('payload') },
    ])
    expect(readFileSync(join(root, 'copied.txt'), 'utf8')).toBe('payload')
  })

  test('rejects root escapes before mutation', () => {
    const root = fixtureRoot()
    expect(() => executeTransaction(root, [
      { type: 'write', path: '../outside.txt', content: 'bad' },
    ])).toThrow(TransactionError)
  })

  test('rejects symlink traversal before mutation', () => {
    const root = fixtureRoot()
    const outside = tempDir('zharness-transaction-outside-')
    symlinkSync(outside, join(root, 'link'), 'dir')
    expect(() => executeTransaction(root, [
      { type: 'write', path: 'link/pwned.txt', content: 'bad' },
    ])).toThrow(/symlink traversal/)
  })

  test('validates expected hashes before any mutation', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'target.txt'), 'current')
    expect(() => executeTransaction(root, [
      { type: 'write', path: 'other.txt', content: 'must not be written' },
      { type: 'write', path: 'target.txt', content: 'replacement', expectedSha256: sha256('wrong') },
    ])).toThrow(/expected sha256/)
    expect(readFileSync(join(root, 'target.txt'), 'utf8')).toBe('current')
    expect(() => readFileSync(join(root, 'other.txt'))).toThrow()
  })

  test('rolls back earlier writes when a later mutation fails and records evidence', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'blocked'), 'not a directory')
    expect(() => executeTransaction(root, [
      { type: 'write', path: 'first.txt', content: 'rolled back' },
      { type: 'write', path: 'blocked/child.txt', content: 'fails' },
    ])).toThrow(/recovery evidence recorded/)
    expect(() => readFileSync(join(root, 'first.txt'))).toThrow()
    const recovery = join(root, '.zharness', 'recovery')
    const dirs = readdirSync(recovery)
    expect(dirs.length).toBe(1)
    const evidence = JSON.parse(readFileSync(join(recovery, dirs[0] as string, 'recovery.json'), 'utf8')) as { rollback: string }
    expect(evidence.rollback).toBe('complete-or-not-needed')
  })


  test('refuses a symlinked state directory before writing lock metadata', () => {
    const root = fixtureRoot()
    const outside = fixtureRoot()
    symlinkSync(outside, join(root, '.zharness'))
    expect(() => executeTransaction(root, [{ type: 'write', path: 'target.txt', content: 'x' }])).toThrow(TransactionError)
    expect(readdirSync(outside)).toEqual([])
  })


  test('validation refusal removes a state directory created only for locking', () => {
    const root = fixtureRoot()
    const outside = join(fixtureRoot(), 'outside.txt')
    writeFileSync(outside, 'secret')
    symlinkSync(outside, join(root, 'target.txt'))
    expect(() => executeTransaction(root, [{ type: 'write', path: 'target.txt', content: 'x' }])).toThrow(TransactionError)
    expect(existsSync(join(root, '.zharness'))).toBe(false)
  })


  test('refuses a symlinked recovery directory before staging backups', () => {
    const root = fixtureRoot()
    const outside = fixtureRoot()
    mkdirSync(join(root, '.zharness'))
    symlinkSync(outside, join(root, '.zharness/recovery'))
    writeFileSync(join(root, 'target.txt'), 'before')
    expect(() => executeTransaction(root, [{ type: 'write', path: 'target.txt', content: 'after' }])).toThrow(TransactionError)
    expect(readdirSync(outside)).toEqual([])
    expect(readFileSync(join(root, 'target.txt'), 'utf8')).toBe('before')
  })

  test('refuses to mutate while the repository lock is held', () => {
    const root = fixtureRoot()
    mkdirSync(join(root, '.zharness', 'mutation.lock'), { recursive: true })
    expect(() => executeTransaction(root, [
      { type: 'write', path: 'file.txt', content: 'bad' },
    ])).toThrow(/lock is already held/)
    expect(() => readFileSync(join(root, 'file.txt'))).toThrow()
  })

  test('a successful transaction leaves no empty recovery directory', () => {
    const root = fixtureRoot()
    executeTransaction(root, [
      { type: 'write', path: 'a.txt', content: 'a\n', expectAbsent: true },
    ])
    expect(existsSync(join(root, '.zharness', 'recovery'))).toBe(false)
  })

  test('rejects duplicate targets in one operation plan', () => {
    const root = fixtureRoot()
    expect(() => executeTransaction(root, [
      { type: 'write', path: 'same.txt', content: 'one' },
      { type: 'write', path: 'same.txt', content: 'two' },
    ])).toThrow(/both target/)
  })
})


describe('transaction lock contention between live writers', () => {
  test('a second writer fails cleanly while the first holds the lock, and the first completes', async () => {
    const root = fixtureRoot()
    const scriptDir = tempDir('zharness-transaction-writer-')
    const script = join(scriptDir, 'writer.ts')
    const planModule = join(import.meta.dir, '..', '..', '..', 'src', 'transaction', 'plan.ts')
    const count = 2000
    writeFileSync(script, [
      `import { executeTransaction } from ${JSON.stringify(planModule)}`,
      `const operations = Array.from({ length: ${count} }, (_, index) => ({ type: 'write' as const, path: \`a/\${index}.txt\`, content: \`a\${index}\\n\`, expectAbsent: true }))`,
      'executeTransaction(process.argv[2] as string, operations)',
      '',
    ].join('\n'))
    const lock = join(root, '.zharness', 'mutation.lock')
    const first = Bun.spawn([process.execPath, script, root], { stdout: 'pipe', stderr: 'pipe' })
    const deadline = Date.now() + 15000
    while (!existsSync(lock) && Date.now() < deadline) {
      // Busy-wait: the first writer is a separate process.
    }
    first.kill('SIGSTOP')
    const held = existsSync(lock)
    let secondError: unknown
    try {
      executeTransaction(root, [{ type: 'write', path: 'b.txt', content: 'second\n', expectAbsent: true }])
    } catch (error) {
      secondError = error
    }
    first.kill('SIGCONT')
    const exitCode = await first.exited
    expect(held).toBe(true)
    expect(secondError).toBeInstanceOf(TransactionError)
    expect((secondError as Error).message).toMatch(/lock is already held/)
    expect(existsSync(join(root, 'b.txt'))).toBe(false)
    expect(exitCode).toBe(0)
    const written = readdirSync(join(root, 'a'))
    expect(written.length).toBe(count)
    expect(written.filter((name) => name.startsWith('.zharness-tmp-'))).toEqual([])
    expect(readFileSync(join(root, 'a', `${count - 1}.txt`), 'utf8')).toBe(`a${count - 1}\n`)
    expect(existsSync(lock)).toBe(false)
    expect(existsSync(join(root, '.zharness', 'recovery'))).toBe(false)
  }, 30000)
})
