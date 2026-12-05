import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { HOOK_MARKER, INSTALL_COMMAND, MERGE_DRIVER_COMMAND, PLAN_ATTRIBUTE_LINE, PLAN_HOOKS } from '../../../src/installer/consumer'
import { removeTempDirs, tempDir } from '../../helpers/tmp'
import { testEnv } from '../../helpers/env'

afterAll(removeTempDirs)

const repoRoot = resolve(import.meta.dir, '..', '..', '..')
const cli = join(repoRoot, 'src', 'cli.ts')
const realGit = Bun.which('git') as string
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

interface Fixture {
  root: string
  home: string
  bin: string
  config: string
}

// Every spawn gets an explicit PATH (a temp bin holding git, then /usr/bin:/bin) and no
// global or system git config: the session's own zhrn and hooksPath must never leak in.
function env(fixture: Fixture, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return testEnv({
    PATH: `${fixture.bin}:/usr/bin:/bin`,
    HOME: fixture.home,
    XDG_CONFIG_HOME: fixture.config,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    ...extra,
  })
}

function git(fixture: Fixture, args: string[], cwd = fixture.root) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env: env(fixture) })
}

function ok(result: { status: number | null; stdout: string; stderr: string }): string {
  if (result.status !== 0) throw new Error(`exit ${result.status}: ${result.stderr}${result.stdout}`)
  return result.stdout
}

function zhrn(fixture: Fixture, command: 'install' | 'uninstall', extra: Record<string, string> = {}) {
  return spawnSync(process.execPath, [cli, command, '--root', fixture.root], { cwd: repoRoot, encoding: 'utf8', env: env(fixture, extra) })
}

function zhrnArgs(fixture: Fixture, args: string[], extra: Record<string, string> = {}) {
  return spawnSync(process.execPath, [cli, ...args, '--root', fixture.root], { cwd: repoRoot, encoding: 'utf8', env: env(fixture, extra) })
}

// Rewrites one installed hook as an older zhrn would have left it, hash recorded on the ledger at ledgerRoot.
function olderTemplate(f: Fixture, name: string, ledgerRoot = f.root): string {
  const path = join(hooksDir(f), name)
  const older = readFileSync(path, 'utf8').replace('exec zhrn plan guard', 'exec zhrn plan guard --older')
  writeFileSync(path, older)
  const hash = new Bun.CryptoHasher('sha256').update(older).digest('hex')
  const ownershipPath = join(ledgerRoot, '.zhrn/base/ownership.tsv')
  writeFileSync(ownershipPath, readFileSync(ownershipPath, 'utf8').replace(new RegExp(`^hook\t${name}\t[0-9a-f]+$`, 'm'), `hook\t${name}\t${hash}`))
  return path
}

function fixture(): Fixture {
  const f: Fixture = {
    root: tempDir('zhrn-consumer-repo-'),
    home: tempDir('zhrn-consumer-home-'),
    bin: tempDir('zhrn-consumer-bin-'),
    config: tempDir('zhrn-consumer-config-'),
  }
  symlinkSync(realGit, join(f.bin, 'git'))
  ok(git(f, ['init', '-q', '-b', 'main']))
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) ok(git(f, ['config', key as string, value as string]))
  writeFileSync(join(f.root, 'README.md'), 'consumer\n')
  ok(git(f, ['add', 'README.md']))
  ok(git(f, ['commit', '-q', '-m', 'init']))
  return f
}

function hooksDir(f: Fixture): string {
  return join(f.root, '.git', 'hooks')
}

function driverConfig(f: Fixture): string {
  return git(f, ['config', '--local', '--get-regexp', '^merge\\.zhrn-plan']).stdout
}

function stub(path: string, body: string): void {
  mkdirSync(resolve(path, '..'), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

// A zhrn new enough to have `plan`: logs every call, guard always passes.
function recordingZhrn(path: string, log: string): void {
  stub(path, `printf '%s\\n' "$*" >> '${log}'\nexit 0`)
}

function commit(f: Fixture, path: string, content: string) {
  mkdirSync(resolve(f.root, path, '..'), { recursive: true })
  writeFileSync(join(f.root, path), content)
  ok(git(f, ['add', path]))
  return git(f, ['commit', '-q', '-m', `chore: ${path}`])
}

describe('consumer wiring: install and uninstall', () => {
  test('no zhrn on the fixture PATH', () => {
    expect(Bun.which('zhrn', { PATH: '/usr/bin:/bin' })).toBeNull()
  })

  test('install writes five hooks, the attribute and the driver; uninstall removes them and leaves git status clean', () => {
    const f = fixture()
    const installed = zhrn(f, 'install')
    expect(installed.stderr).toBe('')
    expect(installed.status).toBe(0)
    for (const name of PLAN_HOOKS) {
      const path = join(hooksDir(f), name)
      expect(existsSync(path), name).toBe(true)
      expect(statSync(path).mode & 0o111, name).not.toBe(0)
      const body = readFileSync(path, 'utf8')
      expect(body.startsWith('#!/bin/sh\n')).toBe(true)
      expect(body).toContain(HOOK_MARKER)
      expect(body).toContain('zhrn plan guard')
      expect(installed.stdout).toContain(`installed  .git/hooks/${name} (plan hook)`)
    }
    expect(readFileSync(join(f.root, '.gitattributes'), 'utf8')).toBe(`${PLAN_ATTRIBUTE_LINE}\n`)
    expect(driverConfig(f)).toBe(`merge.zhrn-plan.name zhrn plan merge driver\nmerge.zhrn-plan.driver ${MERGE_DRIVER_COMMAND}\n`)
    expect(git(f, ['check-attr', 'merge', '--', '.monows/plans/active/x.md']).stdout).toBe('.monows/plans/active/x.md: merge: zhrn-plan\n')

    const again = zhrn(f, 'install')
    expect(again.status).toBe(0)
    expect(again.stdout).toContain('current    .git/hooks/pre-commit (plan hook)')
    expect(again.stdout).toContain('current    .gitattributes (plan merge attribute present)')

    const removed = zhrn(f, 'uninstall')
    expect(removed.stderr).toBe('')
    expect(removed.status).toBe(0)
    for (const name of PLAN_HOOKS) expect(existsSync(join(hooksDir(f), name)), name).toBe(false)
    expect(existsSync(join(f.root, '.gitattributes'))).toBe(false)
    expect(driverConfig(f)).toBe('')
    expect(readFileSync(join(f.root, '.git', 'config'), 'utf8')).not.toContain('zhrn-plan')
    expect(git(f, ['status', '--porcelain']).stdout).toBe('')
  })

  test('a consumer .gitattributes keeps its own lines and comes back byte-identical', () => {
    const f = fixture()
    writeFileSync(join(f.root, '.gitattributes'), '*.png binary')
    ok(git(f, ['add', '.gitattributes']))
    ok(git(f, ['commit', '-q', '-m', 'attrs']))
    expect(zhrn(f, 'install').status).toBe(0)
    expect(readFileSync(join(f.root, '.gitattributes'), 'utf8')).toBe(`*.png binary\n${PLAN_ATTRIBUTE_LINE}\n`)
    expect(zhrn(f, 'uninstall').status).toBe(0)
    expect(readFileSync(join(f.root, '.gitattributes'), 'utf8')).toBe('*.png binary')
    expect(existsSync(join(f.root, '.zhrn'))).toBe(false)
    expect(git(f, ['status', '--porcelain']).stdout).toBe('')
  })

  test('a consumer .gitattributes ending in a blank line comes back byte-identical', () => {
    const f = fixture()
    writeFileSync(join(f.root, '.gitattributes'), '*.png binary\n\n')
    ok(git(f, ['add', '.gitattributes']))
    ok(git(f, ['commit', '-q', '-m', 'attrs']))
    expect(zhrn(f, 'install').status).toBe(0)
    expect(readFileSync(join(f.root, '.gitattributes'), 'utf8')).toContain(PLAN_ATTRIBUTE_LINE)
    expect(zhrn(f, 'uninstall').status).toBe(0)
    expect(readFileSync(join(f.root, '.gitattributes'), 'utf8')).toBe('*.png binary\n\n')
    expect(git(f, ['status', '--porcelain']).stdout).toBe('')
  })

  test('an existing foreign hook is never clobbered: install refuses before any mutation', () => {
    const f = fixture()
    const foreign = '#!/bin/sh\necho consumer hook\n'
    writeFileSync(join(hooksDir(f), 'commit-msg'), foreign)
    chmodSync(join(hooksDir(f), 'commit-msg'), 0o755)
    const result = zhrn(f, 'install')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('error: refused: git hooks: .git/hooks/commit-msg exists and was not written by zhrn; zhrn never overwrites or chains a foreign hook, and nothing after `exec zhrn plan guard` runs; next: mv .git/hooks/commit-msg .git/hooks/commit-msg.pre-zhrn, then rerun zhrn install (the moved hook no longer runs)\n')
    expect(readFileSync(join(hooksDir(f), 'commit-msg'), 'utf8')).toBe(foreign)
    for (const name of PLAN_HOOKS.filter((name) => name !== 'commit-msg')) expect(existsSync(join(hooksDir(f), name)), name).toBe(false)
    for (const path of ['AGENTS.md', '.gitattributes', '.zhrn']) expect(existsSync(join(f.root, path)), path).toBe(false)
    expect(driverConfig(f)).toBe('')
  })

  test('uninstall removes only zhrn hooks and reports a foreign one as kept', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    writeFileSync(join(hooksDir(f), 'pre-push'), '#!/bin/sh\nexit 0\n')
    const result = zhrn(f, 'uninstall')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('KEPT      .git/hooks/pre-push (not written by zhrn)')
    expect(readFileSync(join(hooksDir(f), 'pre-push'), 'utf8')).toBe('#!/bin/sh\nexit 0\n')
    expect(existsSync(join(hooksDir(f), 'pre-commit'))).toBe(false)
  })

  test('the hooks land where git looks for them (core.hooksPath)', () => {
    const f = fixture()
    ok(git(f, ['config', 'core.hooksPath', '.githooks']))
    expect(zhrn(f, 'install').status).toBe(0)
    for (const name of PLAN_HOOKS) expect(existsSync(join(f.root, '.githooks', name)), name).toBe(true)
    expect(existsSync(join(hooksDir(f), 'pre-commit'))).toBe(false)
    expect(zhrn(f, 'uninstall').status).toBe(0)
    for (const name of PLAN_HOOKS) expect(existsSync(join(f.root, '.githooks', name)), name).toBe(false)
  })

  test('a marker-carrying hook edited after install is neither overwritten by install nor deleted by uninstall', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    const path = join(hooksDir(f), 'pre-commit')
    const edited = readFileSync(path, 'utf8').replace('  exec zhrn plan guard --staged', '  echo my check\n  exec zhrn plan guard --staged')
    expect(edited).toContain('echo my check')
    writeFileSync(path, edited)
    const reinstall = zhrn(f, 'install')
    expect(reinstall.status).toBe(1)
    expect(reinstall.stderr).toBe('error: refused: git hooks: .git/hooks/pre-commit carries the zhrn marker but differs from the hook zhrn wrote; zhrn never overwrites an edited hook; next: mv .git/hooks/pre-commit .git/hooks/pre-commit.edited, then rerun zhrn install\n')
    expect(readFileSync(path, 'utf8')).toBe(edited)
    const ownership = readFileSync(join(f.root, '.zhrn/base/ownership.tsv'), 'utf8')
    const removed = zhrn(f, 'uninstall')
    expect(removed.status).toBe(1)
    expect(removed.stderr).toBe('error: refused: git hooks: .git/hooks/pre-commit carries the zhrn marker but differs from the hook zhrn wrote; zhrn never deletes an edited hook; next: mv .git/hooks/pre-commit .git/hooks/pre-commit.edited, then rerun zhrn uninstall\n')
    expect(readFileSync(path, 'utf8')).toBe(edited)
    // Refused before any mutation: the ledger, the attribute and the other hooks are all still there.
    expect(readFileSync(join(f.root, '.zhrn/base/ownership.tsv'), 'utf8')).toBe(ownership)
    expect(readFileSync(join(f.root, '.gitattributes'), 'utf8')).toBe(`${PLAN_ATTRIBUTE_LINE}\n`)
    expect(existsSync(join(hooksDir(f), 'commit-msg'))).toBe(true)
    expect(driverConfig(f)).not.toBe('')
  })

  test('install records the hash of each hook it writes, so a hook from an older template is updated', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    const ownershipPath = join(f.root, '.zhrn/base/ownership.tsv')
    for (const name of PLAN_HOOKS) {
      const hash = new Bun.CryptoHasher('sha256').update(readFileSync(join(hooksDir(f), name))).digest('hex')
      expect(readFileSync(ownershipPath, 'utf8')).toContain(`hook\t${name}\t${hash}\n`)
    }
    // Simulate an older zhrn: other hook bytes, with their hash on the ledger.
    const path = join(hooksDir(f), 'commit-msg')
    const older = readFileSync(path, 'utf8').replace('exec zhrn plan guard', 'exec zhrn plan guard --older')
    writeFileSync(path, older)
    const olderHash = new Bun.CryptoHasher('sha256').update(older).digest('hex')
    writeFileSync(ownershipPath, readFileSync(ownershipPath, 'utf8').replace(/^hook\tcommit-msg\t[0-9a-f]+$/m, `hook\tcommit-msg\t${olderHash}`))
    const again = zhrn(f, 'install')
    expect(again.stderr).toBe('')
    expect(again.status).toBe(0)
    expect(again.stdout).toContain('updated    .git/hooks/commit-msg (plan hook)')
    expect(readFileSync(path, 'utf8')).not.toContain('--older')
    expect(zhrn(f, 'uninstall').status).toBe(0)
    expect(existsSync(join(f.root, '.zhrn'))).toBe(false)
    expect(git(f, ['status', '--porcelain']).stdout).toBe('')
  })

  test('a core.hooksPath outside the repository (a global one) is refused before any mutation', () => {
    const f = fixture()
    const shared = realpathSync(tempDir('zhrn-consumer-shared-hooks-'))
    const globalConfig = join(f.config, 'gitconfig')
    writeFileSync(globalConfig, `[core]\n\thooksPath = ${shared}\n`)
    const result = zhrn(f, 'install', { GIT_CONFIG_GLOBAL: globalConfig })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`error: refused: core.hooksPath: ${shared} is outside this repository, so plan hooks there would run in every repository that shares it; next: git config --local core.hooksPath "$(git rev-parse --path-format=absolute --git-common-dir)/hooks", then rerun zhrn install\n`)
    for (const name of PLAN_HOOKS) expect(existsSync(join(shared, name)), name).toBe(false)
    for (const path of ['AGENTS.md', '.gitattributes', '.zhrn']) expect(existsSync(join(f.root, path)), path).toBe(false)
    expect(driverConfig(f)).toBe('')
  })

  test('uninstall after a global core.hooksPath appeared still removes the hooks zhrn wrote in the git dir', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    const shared = realpathSync(tempDir('zhrn-consumer-shared-hooks-'))
    const globalConfig = join(f.config, 'gitconfig')
    writeFileSync(globalConfig, `[core]\n\thooksPath = ${shared}\n`)
    const result = zhrn(f, 'uninstall', { GIT_CONFIG_GLOBAL: globalConfig })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    for (const name of PLAN_HOOKS) {
      expect(result.stdout).toContain(`removed    .git/hooks/${name} (plan hook)`)
      expect(existsSync(join(hooksDir(f), name)), name).toBe(false)
    }
    expect(git(f, ['status', '--porcelain']).stdout).toBe('')
  })

  test('a linked worktree recognises a hook whose hash only the main worktree recorded', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    ok(git(f, ['add', '-A']))
    ok(git(f, ['commit', '-q', '--no-verify', '-m', 'chore: install zhrn']))
    const path = olderTemplate(f, 'commit-msg')
    const linked = join(tempDir('zhrn-consumer-linked-'), 'wt')
    ok(git(f, ['worktree', 'add', '-q', '-b', 'side', linked]))
    const again = zhrn({ ...f, root: linked }, 'install')
    expect(again.stderr).toBe('')
    expect(again.status).toBe(0)
    expect(readFileSync(path, 'utf8')).not.toContain('--older')
  })

  test('update --check reports an older-template hook as stale and update rewrites it', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    expect(zhrnArgs(f, ['update', '--check']).status).toBe(0)
    const path = olderTemplate(f, 'commit-msg')
    const check = zhrnArgs(f, ['update', '--check'])
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('stale    .git/hooks/commit-msg (plan hook)')
    const update = zhrnArgs(f, ['update'])
    expect(update.stderr).toBe('')
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('updated    .git/hooks/commit-msg (plan hook)')
    expect(readFileSync(path, 'utf8')).not.toContain('--older')
    const hash = new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex')
    expect(readFileSync(join(f.root, '.zhrn/base/ownership.tsv'), 'utf8')).toContain(`hook\tcommit-msg\t${hash}\n`)
    expect(zhrnArgs(f, ['update', '--check']).status).toBe(0)
  })

  test('a root that is not a git work tree gets no wiring', () => {
    const f = fixture()
    const plain = tempDir('zhrn-consumer-plain-')
    const result = spawnSync(process.execPath, [cli, 'install', '--root', plain], { cwd: repoRoot, encoding: 'utf8', env: env(f) })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('skipped    plan hooks, .gitattributes and merge driver (not the top level of a git work tree)')
    expect(existsSync(join(plain, '.gitattributes'))).toBe(false)
  })
})

describe('consumer wiring: hooks at commit and push time', () => {
  test('without zhrn on PATH only commits touching .monows/plans/ are refused, with the install command', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    expect(commit(f, 'src/a.txt', 'a\n').status).toBe(0)
    const refused = commit(f, '.monows/plans/active/p.md', '# p\n')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toBe(`refused: .monows/plans/: zhrn is not on PATH, so plan changes cannot be guarded; next: ${INSTALL_COMMAND}\n`)
    expect(git(f, ['log', '--format=%s']).stdout).toBe('chore: src/a.txt\ninit\n')
  })

  test('zhrn installed but off PATH: the refusal names the PATH fix', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    recordingZhrn(join(f.home, '.local', 'bin', 'zhrn'), join(f.home, 'calls.log'))
    const refused = commit(f, '.monows/plans/active/p.md', '# p\n')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toBe('refused: .monows/plans/: zhrn is not on PATH, so plan changes cannot be guarded; next: export PATH="$HOME/.local/bin:$PATH"\n')
  })

  test('a zhrn too old to have plan refuses only plan commits, with the upgrade command', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    stub(join(f.bin, 'zhrn'), "echo \"error: unknown command '$1'\" >&2\nexit 2")
    expect(commit(f, 'src/a.txt', 'a\n').status).toBe(0)
    const refused = commit(f, '.monows/plans/active/p.md', '# p\n')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toBe(`refused: .monows/plans/: the zhrn on PATH is too old to have the plan command, so plan changes cannot be guarded; next: ${INSTALL_COMMAND}\n`)
  })

  test('with zhrn on PATH each hook calls zhrn plan guard with its arguments', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    const log = join(f.home, 'calls.log')
    recordingZhrn(join(f.bin, 'zhrn'), log)
    expect(commit(f, '.monows/plans/active/p.md', '# p\n').status).toBe(0)
    expect(readFileSync(log, 'utf8')).toBe([
      'plan --help', 'plan guard --staged',
      'plan --help', 'plan guard --trailer prepare .git/COMMIT_EDITMSG',
      'plan --help', 'plan guard --trailer check .git/COMMIT_EDITMSG',
      '',
    ].join('\n'))
  })

  test('pre-merge-commit guards a merge commit', () => {
    const f = fixture()
    expect(zhrn(f, 'install').status).toBe(0)
    const log = join(f.home, 'calls.log')
    ok(git(f, ['checkout', '-q', '-b', 'side']))
    expect(commit(f, 'side.txt', 's\n').status).toBe(0)
    ok(git(f, ['checkout', '-q', 'main']))
    expect(commit(f, 'main.txt', 'm\n').status).toBe(0)
    recordingZhrn(join(f.bin, 'zhrn'), log)
    ok(git(f, ['merge', '-q', '--no-edit', 'side']))
    expect(readFileSync(log, 'utf8').split('\n').filter((line) => line === 'plan guard --staged')).toHaveLength(1)
  })

  test('pre-push passes the pushed range: empty-tree base for a new root branch, the remote sha after', () => {
    const f = fixture()
    const remote = tempDir('zhrn-consumer-remote-')
    ok(git(f, ['init', '-q', '--bare', remote], remote))
    ok(git(f, ['remote', 'add', 'origin', remote]))
    expect(zhrn(f, 'install').status).toBe(0)
    const log = join(f.home, 'calls.log')
    recordingZhrn(join(f.bin, 'zhrn'), log)
    const first = ok(git(f, ['rev-parse', 'HEAD'])).trim()
    ok(git(f, ['push', '-q', 'origin', 'main']))
    expect(readFileSync(log, 'utf8')).toContain(`plan guard --range ${EMPTY_TREE}..${first}\n`)
    expect(commit(f, 'b.txt', 'b\n').status).toBe(0)
    const second = ok(git(f, ['rev-parse', 'HEAD'])).trim()
    ok(git(f, ['push', '-q', 'origin', 'main']))
    expect(readFileSync(log, 'utf8')).toContain(`plan guard --range ${first}..${second}\n`)
    ok(git(f, ['checkout', '-q', '-b', 'topic']))
    expect(commit(f, 'c.txt', 'c\n').status).toBe(0)
    const third = ok(git(f, ['rev-parse', 'HEAD'])).trim()
    ok(git(f, ['push', '-q', 'origin', 'topic']))
    expect(readFileSync(log, 'utf8')).toContain(`plan guard --range ${second}..${third}\n`)
  })

  test('pre-push guards every ref of a multi-ref push', () => {
    const f = fixture()
    const remote = tempDir('zhrn-consumer-remote-')
    ok(git(f, ['init', '-q', '--bare', remote], remote))
    ok(git(f, ['remote', 'add', 'origin', remote]))
    ok(git(f, ['push', '-q', 'origin', 'main']))
    expect(zhrn(f, 'install').status).toBe(0)
    const base = ok(git(f, ['rev-parse', 'HEAD'])).trim()
    ok(git(f, ['branch', 'two']))
    expect(commit(f, 'a.txt', 'a\n').status).toBe(0)
    const main = ok(git(f, ['rev-parse', 'HEAD'])).trim()
    ok(git(f, ['checkout', '-q', 'two']))
    expect(commit(f, 'b.txt', 'b\n').status).toBe(0)
    const two = ok(git(f, ['rev-parse', 'HEAD'])).trim()
    const log = join(f.home, 'calls.log')
    // A guard that drains stdin must not swallow the remaining refs.
    stub(join(f.bin, 'zhrn'), `cat >/dev/null\nprintf '%s\\n' "$*" >> '${log}'\nexit 0`)
    ok(git(f, ['push', '-q', 'origin', 'main', 'two']))
    const ranges = readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('plan guard --range'))
    expect(ranges.sort()).toEqual([`plan guard --range ${base}..${main}`, `plan guard --range ${base}..${two}`].sort())
  })

  test('pre-push behind an unfetched remote tip refuses with git fetch as next, without calling the guard', () => {
    const f = fixture()
    const remote = tempDir('zhrn-consumer-remote-')
    ok(git(f, ['init', '-q', '--bare', remote], remote))
    ok(git(f, ['remote', 'add', 'origin', remote]))
    ok(git(f, ['push', '-q', 'origin', 'main']))
    const other = tempDir('zhrn-consumer-other-')
    ok(git(f, ['clone', '-q', '-b', 'main', remote, other], other))
    for (const [key, value] of [['user.name', 'o'], ['user.email', 'o@o'], ['commit.gpgsign', 'false']]) ok(git(f, ['config', key as string, value as string], other))
    writeFileSync(join(other, 'theirs.txt'), 'theirs\n')
    ok(git(f, ['add', 'theirs.txt'], other))
    ok(git(f, ['commit', '-q', '-m', 'theirs'], other))
    ok(git(f, ['push', '-q', 'origin', 'main'], other))
    const theirs = ok(git(f, ['rev-parse', 'HEAD'], other)).trim()
    expect(zhrn(f, 'install').status).toBe(0)
    const log = join(f.home, 'calls.log')
    recordingZhrn(join(f.bin, 'zhrn'), log)
    expect(commit(f, 'mine.txt', 'mine\n').status).toBe(0)
    for (const args of [['push', '-q', 'origin', 'main'], ['push', '-q', '--force', 'origin', 'main']]) {
      const refused = git(f, args)
      expect(refused.status, args.join(' ')).not.toBe(0)
      expect(refused.stderr, args.join(' ')).toContain(`refused: refs/heads/main: the remote tip ${theirs} is not in this repository, so the pushed range cannot be guarded; next: git fetch origin\n`)
      expect(refused.stderr, args.join(' ')).not.toContain('exited 128')
    }
    expect(readFileSync(log, 'utf8')).not.toContain('plan guard --range')
    expect(ok(git(f, ['rev-parse', 'main'], remote)).trim()).toBe(theirs)
  })

  test('pre-push --force over an unfetched remote tip without zhrn fails closed, then names the install command once fetched', () => {
    const f = fixture()
    const remote = tempDir('zhrn-consumer-remote-')
    ok(git(f, ['init', '-q', '--bare', remote], remote))
    ok(git(f, ['remote', 'add', 'origin', remote]))
    ok(git(f, ['push', '-q', 'origin', 'main']))
    const other = tempDir('zhrn-consumer-other-')
    ok(git(f, ['clone', '-q', '-b', 'main', remote, other], other))
    for (const [key, value] of [['user.name', 'o'], ['user.email', 'o@o'], ['commit.gpgsign', 'false']]) ok(git(f, ['config', key as string, value as string], other))
    writeFileSync(join(other, 'theirs.txt'), 'theirs\n')
    ok(git(f, ['add', 'theirs.txt'], other))
    ok(git(f, ['commit', '-q', '-m', 'theirs'], other))
    ok(git(f, ['push', '-q', 'origin', 'main'], other))
    const theirs = ok(git(f, ['rev-parse', 'HEAD'], other)).trim()
    expect(zhrn(f, 'install').status).toBe(0)
    mkdirSync(join(f.root, '.monows/plans/active'), { recursive: true })
    writeFileSync(join(f.root, '.monows/plans/active/p.md'), '# p\n')
    ok(git(f, ['add', '.monows/plans/active/p.md']))
    expect(git(f, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'plan']).status).toBe(0)
    const refused = git(f, ['push', '-q', '--force', 'origin', 'main'])
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain(`refused: refs/heads/main: the remote tip ${theirs} is not in this repository, so the pushed range cannot be guarded; next: git fetch origin\n`)
    expect(refused.stderr).not.toContain('bad object')
    expect(ok(git(f, ['rev-parse', 'main'], remote)).trim()).toBe(theirs)
    ok(git(f, ['fetch', '-q', 'origin']))
    const fetched = git(f, ['push', '-q', '--force', 'origin', 'main'])
    expect(fetched.status).not.toBe(0)
    expect(fetched.stderr).toContain(`refused: .monows/plans/: zhrn is not on PATH, so plan changes cannot be guarded; next: ${INSTALL_COMMAND}\n`)
    expect(ok(git(f, ['rev-parse', 'main'], remote)).trim()).toBe(theirs)
  })

  test('pre-push without zhrn refuses only a push carrying plan changes', () => {
    const f = fixture()
    const remote = tempDir('zhrn-consumer-remote-')
    ok(git(f, ['init', '-q', '--bare', remote], remote))
    ok(git(f, ['remote', 'add', 'origin', remote]))
    ok(git(f, ['push', '-q', 'origin', 'main']))
    expect(zhrn(f, 'install').status).toBe(0)
    expect(commit(f, 'src/a.txt', 'a\n').status).toBe(0)
    expect(git(f, ['push', '-q', 'origin', 'main']).status).toBe(0)
    mkdirSync(join(f.root, '.monows/plans/active'), { recursive: true })
    writeFileSync(join(f.root, '.monows/plans/active/p.md'), '# p\n')
    ok(git(f, ['add', '.monows/plans/active/p.md']))
    // --no-verify skips pre-commit and commit-msg, not prepare-commit-msg; bypass it with an empty hooks path.
    expect(git(f, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'plan']).status).toBe(0)
    const refused = git(f, ['push', '-q', 'origin', 'main'])
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain(`refused: .monows/plans/: zhrn is not on PATH, so plan changes cannot be guarded; next: ${INSTALL_COMMAND}\n`)
  })
})
