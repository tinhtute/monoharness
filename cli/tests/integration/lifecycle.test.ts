import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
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


function snapshotTree(dir: string): Map<string, string> {
  const entries = new Map<string, string>()
  const walk = (path: string, label: string) => {
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      entries.set(label, `dir ${stat.mode} ${stat.mtimeMs}`)
      for (const name of readdirSync(path).sort()) walk(join(path, name), `${label}/${name}`)
    } else if (stat.isSymbolicLink()) {
      entries.set(label, `link ${readlinkSync(path)} ${stat.mtimeMs}`)
    } else {
      entries.set(label, `file ${stat.mode} ${stat.ino} ${stat.mtimeMs} ${readFileSync(path).toString('base64')}`)
    }
  }
  walk(dir, '.')
  return entries
}

describe('lifecycle evidence for lock, check and recovery', () => {
  test('update --check writes nothing in a current or drifted repository', () => {
    const root = fixtureRoot()
    const config = configHome()
    install(root, config)
    const cleanRoot = snapshotTree(root)
    const cleanConfig = snapshotTree(config)
    const clean = run(['update', '--root', root, '--check'], config)
    expect(clean.status).toBe(0)
    expect(snapshotTree(root)).toEqual(cleanRoot)
    expect(snapshotTree(config)).toEqual(cleanConfig)

    writeFileSync(join(root, '.monows/WORKFLOW.md'), 'edited\n')
    writeFileSync(join(root, 'AGENTS.md'), '# Agents\n')
    const driftRoot = snapshotTree(root)
    const driftConfig = snapshotTree(config)
    const drifted = run(['update', '--root', root, '--check'], config)
    expect(drifted.status).toBe(1)
    expect(drifted.stdout).toContain('stale    .monows/WORKFLOW.md')
    expect(snapshotTree(root)).toEqual(driftRoot)
    expect(snapshotTree(config)).toEqual(driftConfig)

    const all = run(['update', '--check', '--all'], config)
    expect(all.status).toBe(1)
    expect(snapshotTree(root)).toEqual(driftRoot)
    expect(snapshotTree(config)).toEqual(driftConfig)
  })

  test('a failed install leaves recovery evidence and no partial managed state', () => {
    const root = fixtureRoot()
    const config = configHome()
    // The managed writes land first; the later ledger write fails in the read-only state directory, forcing a rollback.
    mkdirSync(join(root, '.zharness/base'), { recursive: true })
    chmodSync(join(root, '.zharness/base'), 0o500)
    const result = run(['install', '--root', root], config)
    chmodSync(join(root, '.zharness/base'), 0o700)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('recovery evidence recorded')
    const recovery = join(root, '.zharness', 'recovery')
    const ids = readdirSync(recovery)
    expect(ids.length).toBe(1)
    const id = ids[0] as string
    expect(result.stderr).toContain(join(recovery, id))
    const evidence = JSON.parse(readFileSync(join(recovery, id, 'recovery.json'), 'utf8')) as { transactionId: string; error: string; rollback: string; operations: Array<{ path: string }> }
    expect(evidence.transactionId).toBe(id)
    expect(evidence.rollback).toBe('complete-or-not-needed')
    expect(evidence.error.length).toBeGreaterThan(0)
    const paths = evidence.operations.map((operation) => operation.path)
    expect(paths.indexOf('.monows/WORKFLOW.md')).toBeLessThan(paths.indexOf('.zharness/base/ownership.tsv'))
    expect(existsSync(join(root, '.monows/WORKFLOW.md'))).toBe(false)
    expect(existsSync(join(root, '.monows/PROJECT.md'))).toBe(false)
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(false)
    expect(existsSync(join(root, '.gitignore'))).toBe(false)
    expect(readdirSync(join(root, '.zharness/base'))).toEqual([])
    expect(existsSync(join(root, '.zharness/mutation.lock'))).toBe(false)
  })

  test('install and update output is byte-identical across two fresh runs', () => {
    const results = [fixtureRoot(), fixtureRoot()].map((root) => {
      const config = configHome()
      const installed = run(['install', '--root', root], config)
      const current = run(['update', '--root', root], config)
      writeFileSync(join(root, '.monows/WORKFLOW.md'), 'edited\n')
      const refreshed = run(['update', '--root', root], config)
      const managed = ['.monows/WORKFLOW.md', '.monows/PROJECT.md', 'AGENTS.md', '.gitignore', '.zharness/base/ownership.tsv'].map((path) => readFileSync(join(root, path)).toString('base64'))
      return { installed, current, refreshed, managed }
    })
    const [first, second] = results as [typeof results[0], typeof results[0]]
    for (const run of [first, second]) {
      expect(run.installed.status).toBe(0)
      expect(run.current.status).toBe(0)
      expect(run.refreshed.status).toBe(0)
    }
    expect(first.refreshed.stdout).toContain('refreshed')
    expect(second.installed.stdout).toBe(first.installed.stdout)
    expect(second.installed.stderr).toBe(first.installed.stderr)
    expect(second.current.stdout).toBe(first.current.stdout)
    expect(second.current.stderr).toBe(first.current.stderr)
    expect(second.refreshed.stdout).toBe(first.refreshed.stdout)
    expect(second.refreshed.stderr).toBe(first.refreshed.stderr)
    expect(second.managed).toEqual(first.managed)
  })
})
