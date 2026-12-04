import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { removeTempDirs, tempDir } from '../../helpers/tmp'
import { testEnv } from '../../helpers/env'

afterAll(removeTempDirs)

const repoRoot = resolve(import.meta.dir, '..', '..', '..')
const cli = join(repoRoot, 'src', 'cli.ts')

function fixtureRoot(): string {
  return tempDir('zhrn-ts-uninstall-test-')
}

function configHome(): string {
  return tempDir('zhrn-ts-config-')
}

function run(args: string[], config = configHome()) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: testEnv({ XDG_CONFIG_HOME: config }),
  })
}

function install(root: string, config = configHome()) {
  const result = run(['install', '--root', root], config)
  expect(result.status).toBe(0)
  return config
}

function uninstall(root: string, config: string) {
  return run(['uninstall', '--root', root], config)
}

describe('uninstall', () => {
  test('removes a clean install and unregisters the repository', () => {
    const root = fixtureRoot()
    const config = install(root)
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('uninstall complete')
    for (const path of ['.monows/WORKFLOW.md', '.monows/PROJECT.md', 'AGENTS.md', '.gitignore', '.zhrn/base/manifest.json', '.zhrn/base/ownership.tsv']) {
      expect(existsSync(join(root, path))).toBe(false)
    }
    const registry = join(config, 'zhrn/repos')
    expect(existsSync(registry)).toBe(true)
    expect(readFileSync(registry, 'utf8')).toBe('')
  })

  test('restores pre-install originals and preserves consumer prose', () => {
    const root = fixtureRoot()
    mkdirSync(join(root, '.monows'), { recursive: true })
    writeFileSync(join(root, '.monows/WORKFLOW.md'), 'mine\n')
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n\ntext\n')
    const config = install(root)
    writeFileSync(join(root, 'AGENTS.md'), `${readFileSync(join(root, 'AGENTS.md'), 'utf8')}\nconsumer prose\n`)
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(readFileSync(join(root, '.monows/WORKFLOW.md'), 'utf8')).toBe('mine\n')
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
    expect(agents).toContain('consumer prose')
    expect(agents).not.toContain('ZHRN:BEGIN')
    expect(result.stdout).toContain('unmarked')
  })

  test('keeps a locally modified managed file instead of deleting it', () => {
    const root = fixtureRoot()
    const config = install(root)
    writeFileSync(join(root, '.monows/WORKFLOW.md'), 'local edit\n')
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('locally modified')
    expect(readFileSync(join(root, '.monows/WORKFLOW.md'), 'utf8')).toBe('local edit\n')
  })


  test('refuses a symlinked managed file without reading through it', () => {
    const root = fixtureRoot()
    const config = install(root)
    const outside = join(fixtureRoot(), 'outside-workflow')
    writeFileSync(outside, 'external\n')
    unlinkSync(join(root, '.monows/WORKFLOW.md'))
    symlinkSync(outside, join(root, '.monows/WORKFLOW.md'))
    const result = uninstall(root, config)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('refusing symlinked managed input')
    expect(existsSync(join(root, '.monows/WORKFLOW.md'))).toBe(true)
  })


  test('keeps an edited managed AGENTS block instead of discarding the edit', () => {
    const root = fixtureRoot()
    const config = install(root)
    const path = join(root, 'AGENTS.md')
    const before = readFileSync(path, 'utf8')
    writeFileSync(path, before.replace('<!-- ZHRN:END', 'local edit\n<!-- ZHRN:END'))
    const edited = readFileSync(path, 'utf8')
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('managed block edited or unrecorded')
    expect(readFileSync(path, 'utf8')).toBe(edited)
  })


  test('preserves a consumer duplicate of an installer gitignore line', () => {
    const root = fixtureRoot()
    const config = install(root)
    writeFileSync(join(root, '.gitignore'), `${readFileSync(join(root, '.gitignore'), 'utf8')}/.zhrn/\n`)
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('/.zhrn/\n')
  })


  test('fails instead of treating unreadable metadata as absent', () => {
    const root = fixtureRoot()
    const config = install(root)
    const baseDir = join(root, '.zhrn/base')
    chmodSync(baseDir, 0o000)
    let result
    try {
      result = uninstall(root, config)
    } finally {
      chmodSync(baseDir, 0o755)
    }
    expect(result?.status).toBe(1)
    expect(existsSync(join(root, '.monows/WORKFLOW.md'))).toBe(true)
  })

  test('removes only installer-created gitignore lines', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, '.gitignore'), 'keep/\n/.zhrn/\n')
    const config = install(root)
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('keep/\n/.zhrn/\n')
  })

  test('one uninstall restores a byte-equal preexisting AGENTS.md and drops its backup and state', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n\ntext\n')
    const config = install(root)
    expect(existsSync(join(root, '.zhrn/base/original/AGENTS.md.orig'))).toBe(true)
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Mine\n\ntext\n')
    expect(existsSync(join(root, '.zhrn'))).toBe(false)
    expect(result.stdout).not.toContain('KEPT')
  })

  test('keeps the AGENTS.md backup and warns on every run when the unmarked text differs', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n\ntext\n')
    const config = install(root)
    writeFileSync(join(root, 'AGENTS.md'), `${readFileSync(join(root, 'AGENTS.md'), 'utf8')}\nconsumer prose\n`)
    const backup = join(root, '.zhrn/base/original/AGENTS.md.orig')
    for (const _run of [1, 2]) {
      const result = uninstall(root, config)
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('.zhrn/base/original/AGENTS.md.orig')
      expect(result.stdout).toContain('differs from the pre-install original')
      expect(readFileSync(backup, 'utf8')).toBe('# Mine\n\ntext\n')
    }
  })

  test('removing the block leaves no extra blank line before text that follows it', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n\ntext\n')
    const config = install(root)
    writeFileSync(join(root, 'AGENTS.md'), `${readFileSync(join(root, 'AGENTS.md'), 'utf8')}\nconsumer prose\n`)
    expect(uninstall(root, config).status).toBe(0)
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Mine\n\ntext\n\nconsumer prose\n')
  })

  test('keeps the missing final newline of a preexisting AGENTS.md', () => {
    const root = fixtureRoot()
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n\ntext')
    const config = install(root)
    const result = uninstall(root, config)
    expect(result.status).toBe(0)
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Mine\n\ntext')
    expect(existsSync(join(root, '.zhrn'))).toBe(false)
  })

  test('prunes the empty state directories it leaves', () => {
    const root = fixtureRoot()
    const config = install(root)
    expect(uninstall(root, config).status).toBe(0)
    expect(existsSync(join(root, '.zhrn'))).toBe(false)
  })

  test('never prunes through a symlinked state directory', () => {
    const root = fixtureRoot()
    const config = install(root)
    const outside = fixtureRoot()
    mkdirSync(join(outside, 'original'))
    renameSync(join(root, '.zhrn/base'), join(fixtureRoot(), 'moved-base'))
    symlinkSync(outside, join(root, '.zhrn/base'))
    uninstall(root, config)
    expect(existsSync(join(outside, 'original'))).toBe(true)
  })

  test('never prunes a state directory that still holds other files', () => {
    const root = fixtureRoot()
    const config = install(root)
    writeFileSync(join(root, '.zhrn/base/mine.txt'), 'keep\n')
    expect(uninstall(root, config).status).toBe(0)
    expect(readFileSync(join(root, '.zhrn/base/mine.txt'), 'utf8')).toBe('keep\n')
    expect(existsSync(join(root, '.zhrn/base/original'))).toBe(false)
    expect(existsSync(join(root, '.zhrn/recovery'))).toBe(false)
  })
})
