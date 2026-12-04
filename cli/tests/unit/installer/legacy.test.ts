import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  BLOCK_BEGIN,
  BLOCK_END,
  GITIGNORE_MARKER,
  LOCK_DIR,
  MANIFEST_FILE,
  MANIFEST_VERSION_KEY,
  RECOVERY_DIR,
  REGISTRY_DIR,
  STATE_DIR,
  STATE_IGNORE_LINE,
  TEMP_PREFIX,
  TOOL_NAME,
} from '../../../src/installer/paths'
import {
  LEGACY_BLOCK_BEGIN,
  LEGACY_BLOCK_END,
  LEGACY_GITIGNORE_MARKER,
  LEGACY_MANIFEST_VERSION_KEY,
  LEGACY_REGISTRY_DIR,
  LEGACY_STATE_DIR,
  LEGACY_STATE_IGNORE_LINE,
  relocateOperations,
} from '../../../src/installer/legacy'
import { removeTempDirs, tempDir } from '../../helpers/tmp'
import { testEnv } from '../../helpers/env'

afterAll(removeTempDirs)

const repoRoot = resolve(import.meta.dir, '..', '..', '..')
const cli = join(repoRoot, 'src', 'cli.ts')

function run(args: string[], config: string) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: testEnv({ XDG_CONFIG_HOME: config }),
  })
}

function git(root: string, ...args: string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: testEnv() })
  expect(result.status).toBe(0)
  return result.stdout
}

function sha(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function legacyNames(text: string): string {
  return text
    .replaceAll('<!-- ZHRN:BEGIN -->', '<!-- ZHARNESS:BEGIN -->')
    .replaceAll('<!-- ZHRN:END -->', '<!-- ZHARNESS:END -->')
    .replaceAll('# zhrn managed set', '# zharness v0.15 managed set')
    .replaceAll('/.zhrn/', '/.zharness/')
}

// Rewrites a fresh install into the layout a v0.40.x binary leaves behind.
function legacyInstall(root: string, config: string): void {
  expect(run(['install', '--root', root], config).status).toBe(0)
  renameSync(join(root, '.zhrn'), join(root, '.zharness'))
  for (const path of ['AGENTS.md', '.gitignore', '.zharness/base/ownership.tsv']) {
    writeFileSync(join(root, path), legacyNames(readFileSync(join(root, path), 'utf8')))
  }
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  const block = agents.slice(agents.indexOf('<!-- ZHARNESS:BEGIN -->'), agents.indexOf('<!-- ZHARNESS:END -->') + '<!-- ZHARNESS:END -->'.length)
  const manifestPath = join(root, '.zharness/base/manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { zhrn_version?: string; installed_at: string; files: Array<{ path: string; sha256: string }> }
  const files = manifest.files.map((entry) => (entry.path === 'AGENTS.md' ? { path: entry.path, sha256: sha(block) } : entry))
  writeFileSync(manifestPath, `${JSON.stringify({ zharness_version: '0.40.1', installed_at: manifest.installed_at, files })}\n`)
  mkdirSync(join(config, 'zharness'), { recursive: true })
  renameSync(join(config, 'zhrn/repos'), join(config, 'zharness/repos'))
  rmdirSync(join(config, 'zhrn'))
}

function snapshot(root: string, relative = ''): Record<string, string> {
  const result: Record<string, string> = {}
  for (const name of readdirSync(join(root, relative)).sort()) {
    const path = relative === '' ? name : `${relative}/${name}`
    if (path === '.git') continue
    if (statSync(join(root, path)).isDirectory()) Object.assign(result, snapshot(root, path), { [`${path}/`]: 'dir' })
    else result[path] = readFileSync(join(root, path), 'utf8')
  }
  return result
}

// Fails a real migration inside its transaction (the legacy ledger cannot be
// removed from a read-only directory), so the rollback leaves .zhrn/ residue.
function rollBackMigration(root: string, config: string): void {
  chmodSync(join(root, '.zharness/base'), 0o500)
  const failed = run(['update', '--root', root], config)
  chmodSync(join(root, '.zharness/base'), 0o700)
  expect(failed.status).toBe(1)
  expect(failed.stderr).toContain('recovery evidence recorded')
  const ids = readdirSync(join(root, '.zhrn/recovery'))
  expect(ids).toHaveLength(1)
  const record = JSON.parse(readFileSync(join(root, '.zhrn/recovery', ids[0] as string, 'recovery.json'), 'utf8')) as { rollback: string }
  expect(record.rollback).toBe('complete-or-not-needed')
}

function repo(): string {
  const root = tempDir('zhrn-legacy-repo-')
  git(root, 'init', '-q')
  return root
}

describe('renamed names', () => {
  test('pins every current and legacy name', () => {
    expect(TOOL_NAME).toBe('zhrn')
    expect(STATE_DIR).toBe('.zhrn')
    expect(MANIFEST_FILE).toBe('.zhrn/base/manifest.json')
    expect(RECOVERY_DIR).toBe('.zhrn/recovery')
    expect(LOCK_DIR).toBe('.zhrn/mutation.lock')
    expect(BLOCK_BEGIN).toBe('<!-- ZHRN:BEGIN -->')
    expect(BLOCK_END).toBe('<!-- ZHRN:END -->')
    expect(GITIGNORE_MARKER).toBe('# zhrn managed set')
    expect(STATE_IGNORE_LINE).toBe('/.zhrn/')
    expect(MANIFEST_VERSION_KEY).toBe('zhrn_version')
    expect(REGISTRY_DIR).toBe('zhrn')
    expect(TEMP_PREFIX).toBe('.zhrn-tmp-')
    expect(LEGACY_STATE_DIR).toBe('.zharness')
    expect(LEGACY_BLOCK_BEGIN).toBe('<!-- ZHARNESS:BEGIN -->')
    expect(LEGACY_BLOCK_END).toBe('<!-- ZHARNESS:END -->')
    expect(LEGACY_GITIGNORE_MARKER).toBe('# zharness v0.15 managed set')
    expect(LEGACY_STATE_IGNORE_LINE).toBe('/.zharness/')
    expect(LEGACY_MANIFEST_VERSION_KEY).toBe('zharness_version')
    expect(LEGACY_REGISTRY_DIR).toBe('zharness')
  })
})

describe('legacy layout', () => {
  test('update migrates every legacy item and check is clean', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    writeFileSync(join(root, 'AGENTS.md'), '# Consumer\n')
    legacyInstall(root, config)
    expect(existsSync(join(root, '.zharness/base/original/AGENTS.md.orig'))).toBe(true)

    const update = run(['update', '--root', root], config)
    expect(update.stderr).toBe('')
    expect(update.status).toBe(0)
    expect(existsSync(join(root, '.zharness'))).toBe(false)
    expect(readFileSync(join(root, '.zhrn/base/original/AGENTS.md.orig'), 'utf8')).toBe('# Consumer\n')
    const manifest = readFileSync(join(root, '.zhrn/base/manifest.json'), 'utf8')
    expect(manifest).toContain('"zhrn_version":"0.0.0-dev"')
    expect(manifest).not.toContain('zharness')
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
    expect(agents).toContain('<!-- ZHRN:BEGIN -->')
    expect(agents).toContain('<!-- ZHRN:END -->')
    expect(agents).not.toContain('ZHARNESS')
    expect(agents.split('<!-- ZHRN:BEGIN -->')).toHaveLength(2)
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('# zhrn managed set\n/.zhrn/\n')
    const ownership = readFileSync(join(root, '.zhrn/base/ownership.tsv'), 'utf8')
    expect(ownership).toContain('gitignore\t# zhrn managed set\tcreated_by_installer\n')
    expect(ownership).toContain('gitignore\t/.zhrn/\tcreated_by_installer\n')
    expect(ownership).not.toContain('zharness')

    const check = run(['update', '--root', root, '--check'], config)
    expect(check.stdout).toBe(`current  ${root}\n`)
    expect(check.status).toBe(0)

    const uninstall = run(['uninstall', '--root', root], config)
    expect(uninstall.status).toBe(0)
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Consumer\n')
    expect(existsSync(join(root, '.gitignore'))).toBe(false)
    expect(existsSync(join(root, '.zhrn'))).toBe(false)
  })

  test('check reports a legacy layout as drift', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    const check = run(['update', '--root', root, '--check'], config)
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('legacy   .zharness/ (pre-rename layout; run `zhrn update` to migrate)')
  })

  test('uninstall cleans a legacy layout fully', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    const uninstall = run(['uninstall', '--root', root], config)
    expect(uninstall.stderr).toBe('')
    expect(uninstall.status).toBe(0)
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(existsSync(join(root, '.zharness'))).toBe(false)
    expect(existsSync(join(root, '.zhrn'))).toBe(false)
    expect(existsSync(join(config, 'zharness'))).toBe(false)
    expect(readFileSync(join(config, 'zhrn/repos'), 'utf8')).toBe('')
  })

  test('both state directories present refuses and writes nothing', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    mkdirSync(join(root, '.zhrn/base'), { recursive: true })
    writeFileSync(join(root, '.zhrn/base/manifest.json'), '{}\n')
    const before = snapshot(root)
    const registryBefore = readFileSync(join(config, 'zharness/repos'), 'utf8')
    for (const args of [['update'], ['install'], ['uninstall']]) {
      const result = run([...args, '--root', root], config)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('both .zharness/ and .zhrn/ exist')
      expect(snapshot(root)).toEqual(before)
    }
    expect(readFileSync(join(config, 'zharness/repos'), 'utf8')).toBe(registryBefore)
    expect(existsSync(join(config, 'zhrn'))).toBe(false)
    const check = run(['update', '--root', root, '--check'], config)
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('conflict .zharness/ and .zhrn/ both exist')
  })

  test('a hand-edited legacy block refuses update and writes nothing', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    const agentsPath = join(root, 'AGENTS.md')
    const agents = readFileSync(agentsPath, 'utf8')
    const end = agents.indexOf('<!-- ZHARNESS:END -->')
    expect(end).toBeGreaterThan(0)
    writeFileSync(agentsPath, `${agents.slice(0, end)}Local note added by hand.\n${agents.slice(end)}`)
    const before = snapshot(root)
    const registryBefore = readFileSync(join(config, 'zharness/repos'), 'utf8')

    const result = run(['update', '--root', root], config)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('refused    AGENTS.md: the marked block was edited since zhrn last wrote it')
    expect(snapshot(root)).toEqual(before)
    expect(readFileSync(join(config, 'zharness/repos'), 'utf8')).toBe(registryBefore)
    expect(existsSync(join(config, 'zhrn'))).toBe(false)
  })

  test('a rolled-back migration leaves residue that the next update migrates over', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    mkdirSync(join(root, '.zhrn/base/original'), { recursive: true })
    mkdirSync(join(root, '.zhrn/recovery/r1'), { recursive: true })
    const record = `${JSON.stringify({ transactionId: 'r1', rollback: 'complete-or-not-needed', rollbackFailures: [] })}\n`
    writeFileSync(join(root, '.zhrn/recovery/r1/recovery.json'), record)
    const legacyFilesBefore = Object.keys(snapshot(root, '.zharness')).length
    expect(legacyFilesBefore).toBeGreaterThan(0)

    const result = run(['update', '--root', root], config)
    expect(result.status).toBe(0)
    expect(existsSync(join(root, '.zharness'))).toBe(false)
    expect(existsSync(join(root, '.zhrn/base/manifest.json'))).toBe(true)
    expect(readFileSync(join(root, '.zhrn/recovery/r1/recovery.json'), 'utf8')).toBe(record)
    expect(run(['update', '--root', root, '--check'], config).status).toBe(0)
  })

  for (const command of ['update', 'install', 'uninstall']) {
    test(`a real migration rollback leaves residue that ${command} settles`, () => {
      const root = repo()
      const config = tempDir('zhrn-legacy-config-')
      legacyInstall(root, config)
      const legacyBefore = snapshot(root, '.zharness')
      rollBackMigration(root, config)
      expect(snapshot(root, '.zharness')).toEqual(legacyBefore)

      const result = run([command, '--root', root], config)
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(existsSync(join(root, '.zharness'))).toBe(false)
      if (command === 'uninstall') {
        expect(existsSync(join(root, '.zhrn/base/manifest.json'))).toBe(false)
      } else {
        expect(existsSync(join(root, '.zhrn/base/manifest.json'))).toBe(true)
        expect(run(['update', '--root', root, '--check'], config).status).toBe(0)
      }
    })
  }

  const unsettled: Array<[string, (dir: string) => void]> = [
    ['a failed rollback', (dir) => writeFileSync(join(dir, 'recovery.json'), `${JSON.stringify({ transactionId: 'r1', rollback: 'failed', rollbackFailures: ['x: EACCES'] })}\n`)],
    ['an unparsable record', (dir) => writeFileSync(join(dir, 'recovery.json'), '{not json\n')],
    ['a missing record', (dir) => writeFileSync(join(dir, 'backup-0'), 'backup\n')],
  ]
  for (const [label, seed] of unsettled) {
    test(`${label} beside legacy state refuses every command and writes nothing`, () => {
      const root = repo()
      const config = tempDir('zhrn-legacy-config-')
      legacyInstall(root, config)
      mkdirSync(join(root, '.zhrn/recovery/r1'), { recursive: true })
      seed(join(root, '.zhrn/recovery/r1'))
      const before = snapshot(root)
      const registryBefore = readFileSync(join(config, 'zharness/repos'), 'utf8')
      for (const args of [['update'], ['install'], ['uninstall']]) {
        const result = run([...args, '--root', root], config)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('.zhrn/recovery/r1 does not record a completed rollback')
        expect(snapshot(root)).toEqual(before)
      }
      expect(readFileSync(join(config, 'zharness/repos'), 'utf8')).toBe(registryBefore)
      expect(existsSync(join(config, 'zhrn'))).toBe(false)
    })
  }

  test('check reports an unsettled recovery record beside legacy state as a conflict', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    mkdirSync(join(root, '.zhrn/recovery/r1'), { recursive: true })
    writeFileSync(join(root, '.zhrn/recovery/r1/recovery.json'), `${JSON.stringify({ transactionId: 'r1', rollback: 'failed', rollbackFailures: ['x: EACCES'] })}\n`)
    const before = snapshot(root)
    const check = run(['update', '--root', root, '--check'], config)
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('conflict .zharness/ and .zhrn/ both exist')
    expect(check.stdout).not.toContain('legacy   .zharness/')
    expect(snapshot(root)).toEqual(before)
  })

  test('a failed recovery record without legacy state does not block update', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    expect(run(['install', '--root', root], config).status).toBe(0)
    mkdirSync(join(root, '.zhrn/recovery/r1'), { recursive: true })
    const record = `${JSON.stringify({ transactionId: 'r1', rollback: 'failed', rollbackFailures: ['x: EACCES'] })}\n`
    writeFileSync(join(root, '.zhrn/recovery/r1/recovery.json'), record)
    const update = run(['update', '--root', root], config)
    expect(update.stderr).toBe('')
    expect(update.status).toBe(0)
    expect(readFileSync(join(root, '.zhrn/recovery/r1/recovery.json'), 'utf8')).toBe(record)
  })

  test('a held .zhrn/mutation.lock beside legacy state names the lock and writes nothing', () => {
    const root = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(root, config)
    mkdirSync(join(root, '.zhrn/mutation.lock'), { recursive: true })
    writeFileSync(join(root, '.zhrn/mutation.lock/owner'), 'tx\n')
    const before = snapshot(root)
    for (const args of [['update'], ['install'], ['uninstall']]) {
      const result = run([...args, '--root', root], config)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('.zhrn/mutation.lock exists: another zhrn run holds the mutation lock')
      expect(result.stderr).not.toContain('pre-rename binary ran')
      expect(snapshot(root)).toEqual(before)
    }
  })

  test('the legacy registry moves on the first registry write and is read before that', () => {
    const root = repo()
    const other = repo()
    const config = tempDir('zhrn-legacy-config-')
    legacyInstall(other, config)
    legacyInstall(root, config)
    expect(readFileSync(join(config, 'zharness/repos'), 'utf8')).toBe(`${other}\n${root}\n`)

    const all = spawnSync(process.execPath, [cli, 'update', '--check', '--all'], { cwd: root, encoding: 'utf8', env: testEnv({ XDG_CONFIG_HOME: config }) })
    expect(all.stdout).toContain(`drift    ${other}\n`)
    expect(all.stdout).toContain(`drift    ${root}\n`)
    expect(existsSync(join(config, 'zhrn'))).toBe(false)

    expect(run(['update', '--root', root], config).status).toBe(0)
    expect(existsSync(join(config, 'zharness'))).toBe(false)
    expect(readFileSync(join(config, 'zhrn/repos'), 'utf8')).toBe(`${other}\n${root}\n`)
  })
})

describe('relocateOperations', () => {
  test('re-points state reads at the legacy files and renames the rest', () => {
    const root = tempDir('zhrn-legacy-relocate-')
    mkdirSync(join(root, '.zharness/base/original'), { recursive: true })
    for (const name of ['a.orig', 'b.orig', 'c.orig']) writeFileSync(join(root, '.zharness/base/original', name), name)
    writeFileSync(join(root, '.zharness/base/manifest.json'), 'old')
    const relocated = relocateOperations(root, [
      { type: 'write', path: '.zhrn/base/manifest.json', content: 'new', expectedSha256: sha('old') },
      { type: 'remove', path: '.zhrn/base/original/a.orig', expectedSha256: sha('a.orig') },
      { type: 'rename', source: '.zhrn/base/original/b.orig', destination: '.zhrn/base/original/d.orig' },
      { type: 'write', path: 'AGENTS.md', content: 'x', expectAbsent: true },
    ])
    expect(relocated).toEqual([
      { type: 'write', path: '.zhrn/base/manifest.json', content: 'new', expectAbsent: true },
      { type: 'remove', path: '.zharness/base/manifest.json', expectedSha256: sha('old') },
      { type: 'remove', path: '.zharness/base/original/a.orig', expectedSha256: sha('a.orig') },
      { type: 'rename', source: '.zharness/base/original/b.orig', destination: '.zhrn/base/original/d.orig' },
      { type: 'write', path: 'AGENTS.md', content: 'x', expectAbsent: true },
      { type: 'rename', source: '.zharness/base/original/c.orig', destination: '.zhrn/base/original/c.orig' },
    ])
  })

  test('leaves operations alone without a legacy-only layout', () => {
    const root = tempDir('zhrn-legacy-relocate-')
    const operations = [{ type: 'remove' as const, path: '.zhrn/base/manifest.json' }]
    expect(relocateOperations(root, operations)).toEqual(operations)
  })
})
