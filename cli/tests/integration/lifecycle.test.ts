import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { removeTempDirs, tempDir } from '../helpers/tmp'

afterAll(removeTempDirs)

const repoRoot = resolve(import.meta.dir, '..', '..')
const cli = join(repoRoot, 'src', 'cli.ts')

function fixtureRoot(): string {
  return tempDir('zharness-ts-lifecycle-')
}

function configHome(): string {
  return tempDir('zharness-ts-config-')
}

function run(args: string[], config: string) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: config },
  })
}

function git(root: string, args: string[]) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' })
}

function install(root: string, config: string) {
  const result = run(['install', '--root', root], config)
  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
}

function replaceManifestPath(root: string, oldPath: string, newPath: string): void {
  const manifestPath = join(root, '.zharness/base/manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: Array<{ path: string; sha256: string }> }
  const entry = manifest.files.find((candidate) => candidate.path === oldPath)
  expect(entry).toBeDefined()
  entry!.path = newPath
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`)
}

describe('install update uninstall lifecycle fixtures', () => {
  test('empty repository round-trip leaves the git worktree clean', () => {
    const root = fixtureRoot()
    const config = configHome()
    expect(git(root, ['init', '-q']).status).toBe(0)

    install(root, config)
    expect(run(['update', '--root', root], config).status).toBe(0)
    expect(run(['update', '--root', root, '--check'], config).status).toBe(0)
    expect(run(['uninstall', '--root', root], config).status).toBe(0)

    const status = git(root, ['status', '--porcelain'])
    expect(status.status).toBe(0)
    expect(status.stdout).toBe('')
  })

  test('brownfield AGENTS.md: one uninstall leaves the git worktree clean', () => {
    const root = fixtureRoot()
    const config = configHome()
    expect(git(root, ['init', '-q']).status).toBe(0)
    writeFileSync(join(root, 'AGENTS.md'), '# Mine\n\ntext\n')
    expect(git(root, ['add', 'AGENTS.md']).status).toBe(0)
    expect(git(root, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base']).status).toBe(0)

    install(root, config)
    expect(run(['uninstall', '--root', root], config).status).toBe(0)

    const status = git(root, ['status', '--porcelain', '--ignored', '--untracked-files=all'])
    expect(status.status).toBe(0)
    expect(status.stdout).toBe('')
  })

  test('brownfield originals survive the full lifecycle', () => {
    const root = fixtureRoot()
    const config = configHome()
    mkdirSync(join(root, '.monows'), { recursive: true })
    writeFileSync(join(root, '.monows/WORKFLOW.md'), 'my workflow\n')
    writeFileSync(join(root, '.gitignore'), 'keep/\n')

    install(root, config)
    expect(readFileSync(join(root, '.monows/WORKFLOW.md'), 'utf8')).not.toBe('my workflow\n')
    expect(run(['update', '--root', root], config).status).toBe(0)
    expect(run(['uninstall', '--root', root], config).status).toBe(0)

    expect(readFileSync(join(root, '.monows/WORKFLOW.md'), 'utf8')).toBe('my workflow\n')
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('keep/\n')
  })

  test('legacy dot-harness layout migrates and uninstall preserves edited project identity', () => {
    const root = fixtureRoot()
    const config = configHome()
    install(root, config)
    mkdirSync(join(root, '.harness'), { recursive: true })
    writeFileSync(join(root, '.monows/PROJECT.md'), '# Legacy identity\n\n## Scope\nkeep\n')
    spawnSync('mv', [join(root, '.monows/PROJECT.md'), join(root, '.harness/PROJECT.md')])
    spawnSync('mv', [join(root, '.monows/WORKFLOW.md'), join(root, '.harness/WORKFLOW.md')])
    replaceManifestPath(root, '.monows/WORKFLOW.md', '.harness/WORKFLOW.md')
    spawnSync('rm', ['-rf', join(root, '.monows')])

    const update = run(['update', '--root', root], config)
    expect(update.status).toBe(0)
    expect(readFileSync(join(root, '.monows/PROJECT.md'), 'utf8')).toContain('keep')
    expect(existsSync(join(root, '.harness/PROJECT.md'))).toBe(false)

    const uninstall = run(['uninstall', '--root', root], config)
    expect(uninstall.status).toBe(0)
    expect(readFileSync(join(root, '.monows/PROJECT.md'), 'utf8')).toContain('keep')
  })

  test('corrupt base manifest refuses update before touching managed files', () => {
    const root = fixtureRoot()
    const config = configHome()
    install(root, config)
    const workflow = join(root, '.monows/WORKFLOW.md')
    const before = readFileSync(workflow)
    writeFileSync(join(root, '.zharness/base/manifest.json'), '{not json\n')

    const update = run(['update', '--root', root], config)
    expect(update.status).toBe(1)
    expect(update.stderr).toContain('parse .zharness/base/manifest.json')
    expect(readFileSync(workflow)).toEqual(before)
  })

  test('unknown unmanaged bytes are never removed', () => {
    const root = fixtureRoot()
    const config = configHome()
    install(root, config)
    mkdirSync(join(root, 'docs/playbooks'), { recursive: true })
    writeFileSync(join(root, 'docs/playbooks/consumer.md'), 'consumer-owned\n')
    writeFileSync(join(root, 'harness.db'), 'foreign state\n')

    expect(run(['uninstall', '--root', root], config).status).toBe(0)
    expect(readFileSync(join(root, 'docs/playbooks/consumer.md'), 'utf8')).toBe('consumer-owned\n')
    expect(readFileSync(join(root, 'harness.db'), 'utf8')).toBe('foreign state\n')
  })
})
