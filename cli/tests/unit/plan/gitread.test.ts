// Differential test for the in-process git reader (R10, Q22): every case either equals
// git's own bytes on the fast path or proves that the git CLI fallback was taken.

import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

import { createGitReader, type GitReadTrace } from '../../../src/plan/gitread'

const TIMEOUT = 60_000
const READER = resolve(import.meta.dir, '../../../src/plan/gitread.ts')
const ROOT = mkdtempSync(join(realpathSync(tmpdir()), 'zhrn-gitread-'))
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))

// This test may itself run inside a git hook: drop every inherited GIT_* variable.
const ENV: Record<string, string> = {}
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('GIT_')) ENV[k] = v
Object.assign(ENV, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
})

function git(cwd: string, ...args: string[]): Buffer {
  const r = spawnSync('git', args, { cwd, env: ENV, maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' failed: ' + r.stderr.toString())
  return r.stdout
}

/** git's own answer; null when git says there is no such thing. */
function oracle(cwd: string, env: Record<string, string>, ...args: string[]): Buffer | null {
  const r = spawnSync('git', args, { cwd, env, maxBuffer: 1 << 28 })
  return r.status === 0 ? r.stdout : null
}

/** `git show <spec>` when the spec names a blob (git show prints a listing for a tree), else null. */
function blobOracle(cwd: string, env: Record<string, string>, spec: string): Buffer | null {
  return oracle(cwd, env, 'cat-file', '-t', spec)?.toString().trim() === 'blob' ? oracle(cwd, env, 'show', spec) : null
}

let seq = 0
function mkdir(name: string): string {
  const dir = join(ROOT, name + '-' + seq++)
  mkdirSync(dir, { recursive: true })
  return dir
}

function repo(name: string, ...initArgs: string[]): string {
  const dir = mkdir(name)
  git(dir, 'init', '-q', '-b', 'main', ...initArgs)
  mkdirSync(join(dir, 'dir'))
  writeFileSync(join(dir, 'a.md'), 'a v0\n')
  writeFileSync(join(dir, 'b.md'), 'b v0\n')
  writeFileSync(join(dir, 'dir', 'nested.md'), 'nested v0\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

function traced(cwd: string, env: Record<string, string> = ENV) {
  const trace: GitReadTrace[] = []
  return { reader: createGitReader(cwd, { env, trace: (e) => trace.push(e) }), trace, last: () => trace[trace.length - 1] }
}

function bytes(value: Uint8Array | null): Buffer | null {
  return value === null ? null : Buffer.from(value)
}

/** readIndexFile, readAt and resolve against git, with the path each one must take. */
async function differential(cwd: string, paths: string[], revs: string[], via: 'fast' | 'cli', env: Record<string, string> = ENV): Promise<GitReadTrace[]> {
  const { reader, trace } = traced(cwd, env)
  for (const path of paths) {
    expect(bytes(await reader.readIndexFile(path))).toEqual(blobOracle(cwd, env, ':' + path))
    for (const rev of revs) expect(bytes(await reader.readAt(rev, path))).toEqual(blobOracle(cwd, env, rev + ':' + path))
  }
  for (const rev of revs) expect(await reader.resolve(rev)).toBe(oracle(cwd, env, 'rev-parse', '--verify', '-q', rev)?.toString().trim() ?? null)
  expect(trace.length).toBe(paths.length * (1 + revs.length) + revs.length)
  expect(trace.map((e) => e.via)).toEqual(trace.map(() => via))
  return trace
}

interface HookResult {
  env: { GIT_INDEX_FILE: string | null; GIT_DIR: string | null }
  cwd: string
  files: Record<string, { reader: string | null; git: string | null }>
  head: string | null
  gitHead: string | null
  trace: GitReadTrace[]
}

/** Installs a pre-commit hook that runs the reader and git side by side, inside the commit. */
function installHook(repoDir: string, paths: string[]): () => HookResult {
  const out = mkdir('hook-out')
  const script = join(out, 'hook.ts')
  writeFileSync(
    script,
    [
      'import { spawnSync } from "node:child_process"',
      'import { writeFileSync } from "node:fs"',
      'import { createGitReader } from ' + JSON.stringify(READER),
      'const paths: string[] = ' + JSON.stringify(paths),
      'const trace: unknown[] = []',
      'const reader = createGitReader(process.cwd(), { trace: (e) => trace.push(e) })',
      'const files: Record<string, unknown> = {}',
      'for (const p of paths) {',
      '  const mine = await reader.readIndexFile(p)',
      '  const theirs = spawnSync("git", ["show", ":" + p])',
      '  files[p] = { reader: mine === null ? null : Buffer.from(mine).toString("base64"), git: theirs.status === 0 ? theirs.stdout.toString("base64") : null }',
      '}',
      'const head = await reader.resolve("HEAD")',
      'const gitHead = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"])',
      'writeFileSync(' + JSON.stringify(join(out, 'result.json')) + ', JSON.stringify({',
      '  env: { GIT_INDEX_FILE: process.env.GIT_INDEX_FILE ?? null, GIT_DIR: process.env.GIT_DIR ?? null },',
      '  cwd: process.cwd(), files, head, gitHead: gitHead.status === 0 ? gitHead.stdout.toString().trim() : null, trace,',
      '}))',
      '',
    ].join('\n'),
  )
  const hooks = resolve(repoDir, git(repoDir, 'rev-parse', '--git-common-dir').toString().trim(), 'hooks')
  mkdirSync(hooks, { recursive: true })
  const hook = join(hooks, 'pre-commit')
  writeFileSync(hook, '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '"\n')
  chmodSync(hook, 0o755)
  return () => JSON.parse(readFileSync(join(out, 'result.json'), 'utf8')) as HookResult
}

function decode(value: string | null | undefined): string | null {
  return value == null ? null : Buffer.from(value, 'base64').toString()
}

function expectHookFast(result: HookResult, expected: Record<string, string>): void {
  for (const [path, content] of Object.entries(expected)) {
    expect(decode(result.files[path]?.git)).toBe(content)
    expect(decode(result.files[path]?.reader)).toBe(content)
  }
  expect(result.head).toBe(result.gitHead)
  expect(result.head).toMatch(/^[0-9a-f]{40}$/)
  expect(result.trace.length).toBe(Object.keys(expected).length + 1)
  expect(result.trace.filter((e) => e.via !== 'fast')).toEqual([])
}

describe('fast path equals git inside a commit', () => {
  test('plain commit reads the staged index', () => {
    const dir = repo('plain')
    const result = installHook(dir, ['a.md', 'b.md'])
    writeFileSync(join(dir, 'a.md'), 'a staged\n')
    git(dir, 'add', 'a.md')
    writeFileSync(join(dir, 'a.md'), 'a worktree only\n')
    git(dir, 'commit', '-q', '-m', 'plain')
    const r = result()
    expect(r.cwd).toBe(dir)
    expect(basename(r.env.GIT_INDEX_FILE ?? '')).toBe('index')
    expectHookFast(r, { 'a.md': 'a staged\n', 'b.md': 'b v0\n' })
  }, TIMEOUT)

  test('commit -a reads index.lock through GIT_INDEX_FILE', () => {
    const dir = repo('commit-a')
    const result = installHook(dir, ['a.md', 'b.md', 'dir/nested.md'])
    writeFileSync(join(dir, 'a.md'), 'a via commit -a\n')
    writeFileSync(join(dir, 'dir', 'nested.md'), 'nested via commit -a\n')
    // Nothing is staged: .git/index still holds v0, only index.lock has the new content.
    expect(git(dir, 'show', ':a.md').toString()).toBe('a v0\n')
    git(dir, 'commit', '-q', '-a', '-m', 'all')
    const r = result()
    expect(basename(r.env.GIT_INDEX_FILE ?? '')).toBe('index.lock')
    expectHookFast(r, { 'a.md': 'a via commit -a\n', 'b.md': 'b v0\n', 'dir/nested.md': 'nested via commit -a\n' })
  }, TIMEOUT)

  test('commit <path> reads next-index-*.lock through GIT_INDEX_FILE', () => {
    const dir = repo('commit-path')
    const result = installHook(dir, ['a.md', 'b.md'])
    // a.md is staged in .git/index but is not part of this commit: the temporary index
    // holds HEAD's a.md, so a reader that ignored GIT_INDEX_FILE would return 'a staged'.
    writeFileSync(join(dir, 'a.md'), 'a staged\n')
    git(dir, 'add', 'a.md')
    writeFileSync(join(dir, 'b.md'), 'b via commit path\n')
    git(dir, 'commit', '-q', '-m', 'partial', 'b.md')
    const r = result()
    expect(basename(r.env.GIT_INDEX_FILE ?? '')).toMatch(/^next-index-\d+\.lock$/)
    expectHookFast(r, { 'a.md': 'a v0\n', 'b.md': 'b via commit path\n' })
    expect(git(dir, 'show', ':a.md').toString()).toBe('a staged\n')
  }, TIMEOUT)

  test('relative GIT_INDEX_FILE is honoured at the worktree root and refused below it', async () => {
    const dir = repo('relative-index')
    writeFileSync(join(dir, 'a.md'), 'a in the alternate index\n')
    const env = { ...ENV, GIT_INDEX_FILE: '.git/alt-index' }
    git(dir, 'read-tree', '--index-output=.git/alt-index', 'HEAD')
    spawnSync('git', ['add', 'a.md'], { cwd: dir, env })
    expect(oracle(dir, env, 'show', ':a.md')?.toString()).toBe('a in the alternate index\n')
    expect(oracle(dir, ENV, 'show', ':a.md')?.toString()).toBe('a v0\n')
    await differential(dir, ['a.md'], [], 'fast', env)
    const trace = await differential(join(dir, 'dir'), ['a.md'], [], 'cli', env)
    expect(trace[0]?.reason).toContain('relative GIT_INDEX_FILE')
  }, TIMEOUT)
})

describe('fast path equals git on other layouts', () => {
  test('linked worktree (commondir), also inside commit -a', async () => {
    const dir = repo('main-wt')
    const wt = join(mkdir('linked'), 'wt')
    git(dir, 'worktree', 'add', '-q', '-b', 'side', wt)
    // extensions.worktreeConfig stays on the allowlist: it adds config.worktree and moves no file this reader opens.
    git(dir, 'config', 'extensions.worktreeConfig', 'true')
    git(wt, 'config', '--worktree', 'core.sparseCheckout', 'false')
    writeFileSync(join(wt, 'a.md'), 'a staged in the linked worktree\n')
    git(wt, 'add', 'a.md')
    // The main worktree's index and HEAD must not leak in.
    writeFileSync(join(dir, 'a.md'), 'a staged in the main worktree\n')
    git(dir, 'add', 'a.md')
    git(dir, 'commit', '-q', '-m', 'main moves on')
    expect(git(wt, 'show', ':a.md').toString()).toBe('a staged in the linked worktree\n')
    expect(git(wt, 'rev-parse', 'HEAD').toString()).not.toBe(git(dir, 'rev-parse', 'HEAD').toString())
    await differential(wt, ['a.md', 'dir/nested.md', 'missing.md'], ['HEAD', 'refs/heads/side', 'refs/heads/main'], 'fast')
    await differential(join(wt, 'dir'), ['a.md'], ['HEAD'], 'fast')

    const result = installHook(wt, ['a.md', 'b.md'])
    writeFileSync(join(wt, 'b.md'), 'b via commit -a in the linked worktree\n')
    git(wt, 'commit', '-q', '-a', '-m', 'linked')
    const r = result()
    expect(basename(r.env.GIT_INDEX_FILE ?? '')).toBe('index.lock')
    expect(r.env.GIT_INDEX_FILE).toContain('/worktrees/')
    expectHookFast(r, { 'a.md': 'a staged in the linked worktree\n', 'b.md': 'b via commit -a in the linked worktree\n' })
  }, TIMEOUT)

  test('submodule: inside it on the fast path, its gitlink through git', async () => {
    const sub = repo('sub-origin')
    const dir = repo('super')
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub')
    git(dir, 'commit', '-q', '-m', 'add submodule')
    const inside = join(dir, 'sub')
    expect(readFileSync(join(inside, '.git'), 'utf8')).toMatch(/^gitdir: /)
    writeFileSync(join(inside, 'a.md'), 'a staged in the submodule\n')
    git(inside, 'add', 'a.md')
    expect(git(inside, 'show', ':a.md').toString()).toBe('a staged in the submodule\n')
    await differential(inside, ['a.md', 'dir/nested.md'], ['HEAD'], 'fast')
    await differential(dir, ['.gitmodules', 'a.md'], ['HEAD'], 'fast')
    // The gitlink entry names a commit that lives in the submodule's object store.
    const { reader, last } = traced(dir)
    expect(await reader.readIndexFile('sub')).toBeNull()
    expect(oracle(dir, ENV, 'cat-file', 'blob', ':sub')).toBeNull()
    expect(last()).toEqual({ op: 'readIndexFile', via: 'cli', reason: 'unsupported: gitlink' })
    expect(await reader.readAt('HEAD', 'sub')).toBeNull()
    expect(last()).toEqual({ op: 'readAt', via: 'cli', reason: 'unsupported: gitlink' })
    expect(await reader.readAt('HEAD', 'sub/a.md')).toBeNull()
    expect(oracle(dir, ENV, 'cat-file', 'blob', 'HEAD:sub/a.md')).toBeNull()
    expect(last()).toEqual({ op: 'readAt', via: 'cli', reason: 'unsupported: gitlink' })
    expect(await reader.readIndexFile('sub/a.md')).toBeNull()
    expect(last()).toEqual({ op: 'readIndexFile', via: 'fast' })
  }, TIMEOUT)

  test('packed objects with deltas, packed-refs, tags and large blobs', async () => {
    const dir = repo('packed')
    const lines = Array.from({ length: 2000 }, (_, i) => 'line ' + i + ' ' + randomBytes(12).toString('hex'))
    const revs: string[] = []
    for (let v = 0; v < 6; v++) {
      lines[v * 300] = 'edit ' + v
      writeFileSync(join(dir, 'big.txt'), lines.join('\n') + '\n')
      if (v === 0) writeFileSync(join(dir, 'bin.dat'), randomBytes(300_000))
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'v' + v)
      revs.push(git(dir, 'rev-parse', 'HEAD').toString().trim())
    }
    git(dir, 'tag', '-a', '-m', 'annotated', 'v1', revs[1] ?? '')
    // Loose first: the incompressible blob crosses the pack reader's chunk bound either way.
    await differential(dir, ['big.txt', 'bin.dat'], [...revs, 'HEAD', 'refs/tags/v1'], 'fast')

    git(dir, 'repack', '-a', '-d', '-f', '-q', '--depth=50', '--window=10')
    git(dir, 'pack-refs', '--all', '--prune')
    git(dir, 'prune-packed')
    expect(readdirSync(join(dir, '.git', 'objects')).filter((n) => /^[0-9a-f]{2}$/.test(n))).toEqual([])
    expect(existsSync(join(dir, '.git', 'refs', 'heads', 'main'))).toBe(false)
    const idx = readdirSync(join(dir, '.git', 'objects', 'pack')).find((n) => n.endsWith('.idx')) ?? ''
    const verify = git(dir, 'verify-pack', '-v', join('.git', 'objects', 'pack', idx)).toString()
    expect(verify).toMatch(/^[0-9a-f]{40} blob +\d+ \d+ \d+ \d+ [0-9a-f]{40}$/m) // a deltified blob
    await differential(dir, ['big.txt', 'bin.dat', 'dir/nested.md', 'dir', 'missing.md', 'a.md/x'], [...revs, 'HEAD', 'refs/heads/main', 'refs/tags/v1'], 'fast')
  }, TIMEOUT)
})

describe('fallback to the git CLI is taken and equals git', () => {
  test('split index (link extension)', async () => {
    const dir = repo('split')
    git(dir, 'update-index', '--split-index')
    writeFileSync(join(dir, 'a.md'), 'a staged over a split index\n')
    git(dir, 'add', 'a.md')
    expect(readdirSync(join(dir, '.git')).some((n) => n.startsWith('sharedindex.'))).toBe(true)
    expect(readFileSync(join(dir, '.git', 'index')).includes('link')).toBe(true)
    expect(git(dir, 'show', ':a.md').toString()).toBe('a staged over a split index\n')
    const trace = await differential(dir, ['a.md', 'b.md', 'missing.md'], [], 'cli')
    for (const e of trace) expect(e.reason).toBe('unsupported: split index (link extension)')
    // Object and ref reads do not touch the index and stay fast.
    const { reader, last } = traced(dir)
    expect(bytes(await reader.readAt('HEAD', 'a.md'))).toEqual(git(dir, 'show', 'HEAD:a.md'))
    expect(last()?.via).toBe('fast')
  }, TIMEOUT)

  test('forced read error: a corrupt loose object that git still reads from a pack', async () => {
    const dir = repo('read-error')
    writeFileSync(join(dir, 'a.md'), 'a staged, then corrupted on disk\n')
    git(dir, 'add', 'a.md')
    const oid = git(dir, 'rev-parse', ':a.md').toString().trim()
    const loose = join(dir, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
    await differential(dir, ['a.md'], [], 'fast')
    spawnSync('git', ['pack-objects', '-q', join('.git', 'objects', 'pack', 'pack')], { cwd: dir, env: ENV, input: oid + '\n' })
    chmodSync(loose, 0o644)
    writeFileSync(loose, 'this is not zlib data')
    expect(git(dir, 'show', ':a.md').toString()).toBe('a staged, then corrupted on disk\n')
    const trace = await differential(dir, ['a.md'], [], 'cli')
    expect(trace[0]?.reason).toMatch(/^read error: /)

  }, TIMEOUT)

  test('layouts and revisions off the allowlist', async () => {
    const stage = (dir: string) => {
      writeFileSync(join(dir, 'a.md'), 'a staged\n')
      git(dir, 'add', 'a.md')
    }
    const reasonOf = async (dir: string, env: Record<string, string> = ENV) => (await differential(dir, ['a.md', 'missing.md'], ['HEAD'], 'cli', env))[0]?.reason

    const v4 = repo('index-v4')
    git(v4, 'update-index', '--index-version', '4')
    stage(v4)
    expect((await differential(v4, ['a.md'], [], 'cli'))[0]?.reason).toBe('unsupported: index version 4')

    const sha256 = repo('sha256', '--object-format=sha256')
    stage(sha256)
    expect(await reasonOf(sha256)).toBe('unsupported: extension objectformat=sha256')

    if (spawnSync('git', ['init', '-q', '--ref-format=reftable', mkdir('probe')], { env: ENV }).status === 0) {
      const reftable = repo('reftable', '--ref-format=reftable')
      stage(reftable)
      expect(await reasonOf(reftable)).toBe('unsupported: extension refstorage=reftable')
    }

    const alt = repo('alternates')
    stage(alt)
    writeFileSync(join(alt, '.git', 'objects', 'info', 'alternates'), join(v4, '.git', 'objects') + '\n')
    expect(await reasonOf(alt)).toBe('unsupported: alternates')
    expect(await reasonOf(v4, { ...ENV, GIT_OBJECT_DIRECTORY: join(v4, '.git', 'objects') })).toBe('unsupported: GIT_OBJECT_DIRECTORY is set')

    const replaced = repo('replace')
    stage(replaced)
    git(replaced, 'commit', '-q', '-m', 'second')
    git(replaced, 'replace', git(replaced, 'rev-parse', 'HEAD:a.md').toString().trim(), git(replaced, 'rev-parse', 'HEAD:b.md').toString().trim())
    expect(git(replaced, 'show', 'HEAD:a.md').toString()).toBe('b v0\n')
    expect(await reasonOf(replaced)).toBe('unsupported: replace refs')

    const plain = repo('revs')
    stage(plain)
    git(plain, 'commit', '-q', '-m', 'second')
    const { reader, trace } = traced(plain)
    for (const rev of ['HEAD~1', 'main', 'HEAD^{tree}', 'refs/heads/none', 'nope', '0000000000000000000000000000000000000000']) {
      expect(await reader.resolve(rev)).toBe(oracle(plain, ENV, 'rev-parse', '--verify', '-q', rev + '^{object}')?.toString().trim() ?? null)
      expect(bytes(await reader.readAt(rev, 'a.md'))).toEqual(blobOracle(plain, ENV, rev + ':a.md'))
    }
    expect(trace.filter((e) => e.via !== 'cli')).toEqual([])
    for (const path of ['./a.md', '/a.md', 'dir/../a.md', '']) {
      expect(bytes(await reader.readIndexFile(path))).toEqual(oracle(plain, ENV, 'cat-file', 'blob', ':0:' + path))
      expect(trace[trace.length - 1]?.reason).toBe('unsupported: path is not a clean root-relative path')
    }

    const unborn = mkdir('unborn')
    git(unborn, 'init', '-q', '-b', 'main')
    const u = traced(unborn)
    expect(await u.reader.resolve('HEAD')).toBeNull()
    expect(await u.reader.readIndexFile('a.md')).toBeNull()
    expect(u.trace.map((e) => e.via)).toEqual(['cli', 'cli']) // no ref and no index file yet

    const outside = traced(mkdir('not-a-repo'), { ...ENV, GIT_CEILING_DIRECTORIES: ROOT })
    await expect(outside.reader.readIndexFile('a.md')).rejects.toThrow(/git cat-file failed/)
  }, TIMEOUT)
})


describe('mergeBase', () => {
  const commit = (dir: string, file: string, text: string, msg: string, date: number) => {
    writeFileSync(join(dir, file), text)
    git(dir, 'add', file)
    const r = spawnSync('git', ['commit', '-q', '-m', msg], { cwd: dir, env: { ...ENV, GIT_COMMITTER_DATE: date + ' +0000', GIT_AUTHOR_DATE: date + ' +0000' } })
    if (r.status !== 0) throw new Error('commit failed: ' + r.stderr.toString())
    return git(dir, 'rev-parse', 'HEAD').toString().trim()
  }
  /** Every pair against `git merge-base`, with the path each one must take. */
  const against = async (dir: string, pairs: [string, string][], via: 'fast' | 'cli') => {
    const { reader, trace } = traced(dir)
    for (const [a, b] of pairs) {
      expect(await reader.mergeBase(a, b)).toBe(oracle(dir, ENV, 'merge-base', a, b)?.toString().trim() ?? null)
    }
    expect(trace.map((e) => e.op)).toEqual(pairs.map(() => 'mergeBase'))
    expect(trace.map((e) => e.via)).toEqual(pairs.map(() => via))
    return trace
  }
  // main: 1-2-3-M(4)   side: 2-s1-s2, merged into main at M; topic forks at 3.
  const history = () => {
    const dir = repo('merge-base')
    commit(dir, 'a.md', '1\n', 'one', 1_700_000_100)
    git(dir, 'branch', 'side')
    commit(dir, 'a.md', '2\n', 'two', 1_700_000_200)
    git(dir, 'checkout', '-q', 'side')
    commit(dir, 'b.md', 's1\n', 's1', 1_700_000_250)
    commit(dir, 'b.md', 's2\n', 's2', 1_700_000_260)
    git(dir, 'checkout', '-q', 'main')
    git(dir, 'branch', 'topic')
    spawnSync('git', ['merge', '-q', '--no-edit', 'side'], { cwd: dir, env: { ...ENV, GIT_COMMITTER_DATE: '1700000300 +0000' } })
    git(dir, 'checkout', '-q', 'topic')
    commit(dir, 'c.md', 't\n', 't1', 1_700_000_400)
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'main')
    return dir
  }
  const PAIRS: [string, string][] = [
    ['refs/remotes/origin/main', 'HEAD'],
    ['HEAD', 'refs/heads/main'],
    ['refs/heads/side', 'refs/heads/topic'],
    ['refs/heads/side', 'refs/heads/main'], // an ancestor: itself
    ['HEAD', 'HEAD'],
  ]

  test('loose and packed objects match git merge-base on the fast path', async () => {
    const dir = history()
    expect((await against(dir, PAIRS, 'fast')).length).toBe(PAIRS.length)
    // topic forks at commit two, below the merge on main.
    expect(await traced(dir).reader.mergeBase('refs/remotes/origin/main', 'HEAD')).toBe(git(dir, 'rev-parse', 'topic~1').toString().trim())
    git(dir, 'gc', '-q', '--aggressive')
    expect(existsSync(join(dir, '.git', 'packed-refs'))).toBe(true)
    expect((await against(dir, PAIRS, 'fast')).length).toBe(PAIRS.length)
  }, TIMEOUT)

  test('unrelated histories: null, as git merge-base exits 1', async () => {
    const dir = history()
    git(dir, 'checkout', '-q', '--orphan', 'lone')
    commit(dir, 'z.md', 'z\n', 'lone', 1_700_000_500)
    await against(dir, [['HEAD', 'refs/heads/main']], 'fast')
    expect(await traced(dir).reader.mergeBase('HEAD', 'refs/heads/main')).toBeNull()
  }, TIMEOUT)

  test('criss-cross: two merge bases go to the CLI, which picks as git does', async () => {
    const dir = repo('criss-cross')
    commit(dir, 'a.md', 'base\n', 'base', 1_700_000_100)
    git(dir, 'branch', 'b')
    commit(dir, 'x.md', 'x\n', 'x', 1_700_000_200)
    git(dir, 'checkout', '-q', 'b')
    commit(dir, 'y.md', 'y\n', 'y', 1_700_000_210)
    const env = { ...ENV, GIT_COMMITTER_DATE: '1700000300 +0000' }
    spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: dir, env })
    git(dir, 'checkout', '-q', 'main')
    spawnSync('git', ['merge', '-q', '--no-edit', 'b~1'], { cwd: dir, env })
    expect(oracle(dir, ENV, 'merge-base', '--all', 'main', 'b')?.toString().trim().split('\n').length).toBe(2)
    const trace = await against(dir, [['refs/heads/main', 'refs/heads/b']], 'cli')
    expect(trace[0]?.reason).toBe('unsupported: more than one merge base candidate')
  }, TIMEOUT)

  test('off the allowlist: shallow repositories and revision syntax go to the CLI', async () => {
    const dir = history()
    const rev = await against(dir, [['main~1', 'HEAD']], 'cli')
    expect(rev[0]?.reason).toBe('unsupported: revision syntax not on the allowlist')
    const shallow = mkdir('shallow')
    git(shallow, 'clone', '-q', '--depth', '2', 'file://' + dir, '.')
    const s = await against(shallow, [['HEAD', 'HEAD']], 'cli')
    expect(s[0]?.reason).toBe('unsupported: shallow')
    await expect(traced(dir).reader.mergeBase('HEAD', 'refs/heads/none')).rejects.toThrow(/git merge-base failed/)
  }, TIMEOUT)
})
