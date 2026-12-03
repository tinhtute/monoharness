import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BLOCK_BEGIN, BLOCK_END, ORIGINAL_DIR, originalFileNames } from '../../../src/installer/paths'
import { removeTempDirs, tempDir } from '../../helpers/tmp'
import { lstatSync } from 'node:fs'

afterAll(removeTempDirs)

const repoRoot = resolve(import.meta.dir, '..', '..', '..')
const cli = join(repoRoot, 'src', 'cli.ts')

function fixtureRoot(): string {
  return tempDir('zharness-ts-update-test-')
}

function configHome(): string {
  return tempDir('zharness-ts-config-')
}

function run(args: string[], config = configHome()) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: config },
  })
}

function install(root: string, config = configHome()) {
  const result = run(['install', '--root', root], config)
  expect(result.status).toBe(0)
  return config
}

function sha(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function addManifestEntry(root: string, path: string, hash: string): void {
  const manifestPath = join(root, '.zharness/base/manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: Array<{ path: string; sha256: string }> }
  manifest.files.push({ path, sha256: hash })
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`)
}

function replaceManifestPath(root: string, oldPath: string, newPath: string): void {
  const manifestPath = join(root, '.zharness/base/manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: Array<{ path: string; sha256: string }> }
  const entry = manifest.files.find((candidate) => candidate.path === oldPath)
  expect(entry).toBeDefined()
  entry!.path = newPath
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`)
}

describe('update and check', () => {
  test('check is clean after install and update remains current', () => {
    const root = fixtureRoot()
    install(root)
    const check = run(['update', '--root', root, '--check'])
    expect(check.status).toBe(0)
    expect(check.stdout).toContain(`current  ${root}`)
    const update = run(['update', '--root', root])
    expect(update.stderr).toBe('')
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('update complete.')
  })

  test('check reports workflow drift read-only and update refreshes it', () => {
    const root = fixtureRoot()
    install(root)
    const workflow = join(root, '.monows', 'WORKFLOW.md')
    writeFileSync(workflow, 'edited\n')
    const check = run(['update', '--root', root, '--check'])
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('stale    .monows/WORKFLOW.md')
    expect(readFileSync(workflow, 'utf8')).toBe('edited\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(readFileSync(workflow, 'utf8')).not.toBe('edited\n')
  })

  test('update leaves an identical workflow untouched and force says it rewrote it', () => {
    const root = fixtureRoot()
    const config = install(root)
    const path = join(root, '.monows/WORKFLOW.md')
    const before = statSync(path)
    const result = run(['update', '--root', root], config)
    expect(result.status).toBe(0)
    expect(result.stdout).not.toContain('refreshed')
    const after = statSync(path)
    expect(after.ino).toBe(before.ino)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    const forced = run(['update', '--root', root, '--force'], config)
    expect(forced.status).toBe(0)
    expect(forced.stdout).toContain('rewritten      .monows/WORKFLOW.md (--force; bytes unchanged)')
    expect(statSync(path).ino).not.toBe(before.ino)
  })

  test('update never overwrites project-owned PROJECT.md', () => {
    const root = fixtureRoot()
    install(root)
    const project = join(root, '.monows', 'PROJECT.md')
    writeFileSync(project, '# Project\n\n## What is this project?\ncustom\n\n## Who is it for?\ncustom\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(readFileSync(project, 'utf8')).toContain('custom')
  })

  test('edited AGENTS block refuses without force and force replaces it', () => {
    const root = fixtureRoot()
    install(root)
    const agents = join(root, 'AGENTS.md')
    writeFileSync(agents, `${BLOCK_BEGIN}\nhand edit\n${BLOCK_END}\n`)
    const refused = run(['update', '--root', root])
    expect(refused.status).toBe(1)
    expect(refused.stdout).toContain('block was edited')
    expect(readFileSync(agents, 'utf8')).toContain('hand edit')
    const forced = run(['update', '--root', root, '--force'])
    expect(forced.status).toBe(0)
    expect(readFileSync(agents, 'utf8')).not.toContain('hand edit')
  })


  test('AGENTS symlink refusal does not print external file content', () => {
    const root = fixtureRoot()
    install(root)
    const outside = join(fixtureRoot(), 'outside-agents.md')
    writeFileSync(outside, `${BLOCK_BEGIN}\nsecret external instructions\n${BLOCK_END}\n`)
    unlinkSync(join(root, 'AGENTS.md'))
    symlinkSync(outside, join(root, 'AGENTS.md'))
    const result = run(['update', '--root', root])
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('secret external instructions')
    expect(result.stderr).not.toContain('secret external instructions')
    expect(result.stdout).toContain('managed path is a symlink')
  })

  test('update refuses a symlinked WORKFLOW.md even when its bytes are current', () => {
    const root = fixtureRoot()
    install(root)
    const target = join(root, '.monows/WORKFLOW.md')
    const outside = join(fixtureRoot(), 'outside-workflow.md')
    writeFileSync(outside, readFileSync(target))
    unlinkSync(target)
    symlinkSync(outside, target)
    const result = run(['update', '--root', root])
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toContain('symlink')
  })

  test('update refuses a WORKFLOW.md behind a symlinked .monows directory', () => {
    const root = fixtureRoot()
    install(root)
    const outside = join(fixtureRoot(), 'outside-monows')
    renameSync(join(root, '.monows'), outside)
    symlinkSync(outside, join(root, '.monows'))
    const result = run(['update', '--root', root])
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toContain('symlink')
  })

  test('update re-asserts missing managed gitignore lines', () => {
    const root = fixtureRoot()
    install(root)
    writeFileSync(join(root, '.gitignore'), 'node_modules\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('/.zharness/')
  })

  test('retires a proven created legacy procedure', () => {
    const root = fixtureRoot()
    install(root)
    mkdirSync(join(root, 'docs/playbooks'), { recursive: true })
    writeFileSync(join(root, 'docs/playbooks/check.md'), 'legacy\n')
    addManifestEntry(root, 'docs/playbooks/check.md', sha('legacy\n'))
    const ownershipPath = join(root, '.zharness/base/ownership.tsv')
    writeFileSync(ownershipPath, `${readFileSync(ownershipPath, 'utf8')}file\tdocs/playbooks/check.md\tcreated_by_installer\n`)
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('docs/playbooks/check.md (legacy procedure retired)')
    expect(existsSync(join(root, 'docs/playbooks/check.md'))).toBe(false)
    expect(readFileSync(ownershipPath, 'utf8')).not.toContain('docs/playbooks/check.md')
  })


  test('conflicting legacy ownership rows are retained instead of deleted', () => {
    const root = fixtureRoot()
    install(root)
    mkdirSync(join(root, 'docs/playbooks'), { recursive: true })
    writeFileSync(join(root, 'docs/playbooks/check.md'), 'legacy\n')
    addManifestEntry(root, 'docs/playbooks/check.md', sha('legacy\n'))
    const ownershipPath = join(root, '.zharness/base/ownership.tsv')
    writeFileSync(ownershipPath, `${readFileSync(ownershipPath, 'utf8')}file\tdocs/playbooks/check.md\tpreexisting\nfile\tdocs/playbooks/check.md\tcreated_by_installer\n`)
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('malformed or conflicting ownership')
    expect(existsSync(join(root, 'docs/playbooks/check.md'))).toBe(true)
  })


  test('conflicting original backups are retained instead of choosing one', () => {
    const root = fixtureRoot()
    install(root)
    mkdirSync(join(root, 'docs/playbooks'), { recursive: true })
    writeFileSync(join(root, 'docs/playbooks/check.md'), 'legacy\n')
    addManifestEntry(root, 'docs/playbooks/check.md', sha('legacy\n'))
    const ownershipPath = join(root, '.zharness/base/ownership.tsv')
    writeFileSync(ownershipPath, `${readFileSync(ownershipPath, 'utf8')}file\tdocs/playbooks/check.md\tpreexisting\n`)
    const names = originalFileNames('docs/playbooks/check.md')
    mkdirSync(join(root, ORIGINAL_DIR), { recursive: true })
    writeFileSync(join(root, ORIGINAL_DIR, names[0] as string), 'original-one\n')
    writeFileSync(join(root, ORIGINAL_DIR, names[1] as string), 'original-two\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('conflicting saved originals')
    expect(readFileSync(join(root, 'docs/playbooks/check.md'), 'utf8')).toBe('legacy\n')
    expect(existsSync(join(root, ORIGINAL_DIR, names[0] as string))).toBe(true)
    expect(existsSync(join(root, ORIGINAL_DIR, names[1] as string))).toBe(true)
  })


  test('update refuses invalid UTF-8 instead of corrupting gitignore bytes', () => {
    const root = fixtureRoot()
    install(root)
    writeFileSync(join(root, '.gitignore'), Buffer.from([0xff, 0x00, 0x61]))
    const before = readFileSync(join(root, '.gitignore'))
    const result = run(['update', '--root', root])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('not valid UTF-8')
    expect(readFileSync(join(root, '.gitignore'))).toEqual(before)
  })


  test('legacy docs layout moves project identity and plans before update', () => {
    const root = fixtureRoot()
    install(root)
    writeFileSync(join(root, '.monows/PROJECT.md'), '# Legacy identity\n\n## Scope\nkeep me\n')
    mkdirSync(join(root, 'docs'), { recursive: true })
    renameSync(join(root, '.monows/WORKFLOW.md'), join(root, 'docs/WORKFLOW.md'))
    replaceManifestPath(root, '.monows/WORKFLOW.md', 'docs/WORKFLOW.md')
    renameSync(join(root, '.monows/PROJECT.md'), join(root, 'docs/PROJECT.md'))
    mkdirSync(join(root, 'docs/plans/active'), { recursive: true })
    writeFileSync(join(root, 'docs/plans/active/legacy.md'), '# legacy plan\n')
    rmSync(join(root, '.monows'), { recursive: true, force: true })
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('docs/PROJECT.md -> .monows/PROJECT.md')
    expect(readFileSync(join(root, '.monows/PROJECT.md'), 'utf8')).toContain('keep me')
    expect(readFileSync(join(root, '.monows/plans/active/legacy.md'), 'utf8')).toBe('# legacy plan\n')
    expect(existsSync(join(root, 'docs/WORKFLOW.md'))).toBe(false)
    expect(existsSync(join(root, 'docs/PROJECT.md'))).toBe(false)
    expect(existsSync(join(root, 'docs/plans'))).toBe(false)
  })

  test('legacy workflow without a recorded base refuses before writing', () => {
    const root = fixtureRoot()
    install(root)
    mkdirSync(join(root, 'docs'), { recursive: true })
    renameSync(join(root, '.monows/WORKFLOW.md'), join(root, 'docs/WORKFLOW.md'))
    writeFileSync(join(root, 'docs/WORKFLOW.md'), 'consumer legacy workflow\n')
    rmSync(join(root, '.monows'), { recursive: true, force: true })
    const update = run(['update', '--root', root])
    expect(update.status).toBe(1)
    expect(update.stdout).toContain('docs/WORKFLOW.md has no recorded base; move it aside outside .monows/WORKFLOW.md or remove it after review')
    expect(update.stdout).toContain('Nothing was written')
    expect(readFileSync(join(root, 'docs/WORKFLOW.md'), 'utf8')).toBe('consumer legacy workflow\n')
    expect(existsSync(join(root, '.monows/WORKFLOW.md'))).toBe(false)
  })


  test('a refused refresh leaves legacy layout moves unwritten', () => {
    const root = fixtureRoot()
    install(root)
    mkdirSync(join(root, 'docs'), { recursive: true })
    renameSync(join(root, '.monows/PROJECT.md'), join(root, 'docs/PROJECT.md'))
    rmSync(join(root, '.monows'), { recursive: true, force: true })
    const outside = join(fixtureRoot(), 'outside-gitignore')
    writeFileSync(outside, 'consumer/\n')
    unlinkSync(join(root, '.gitignore'))
    symlinkSync(outside, join(root, '.gitignore'))
    const update = run(['update', '--root', root])
    expect(update.status).toBe(1)
    expect(existsSync(join(root, 'docs/PROJECT.md'))).toBe(true)
    expect(existsSync(join(root, '.monows/PROJECT.md'))).toBe(false)
  })

  test('check --all reads the registry without mutating it', () => {
    const root = fixtureRoot()
    const config = configHome()
    install(root, config)
    const before = readFileSync(join(config, 'zharness/repos'), 'utf8')
    const result = run(['update', '--check', '--all'], config)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`current  ${root}`)
    expect(readFileSync(join(config, 'zharness/repos'), 'utf8')).toBe(before)
  })


  function seedLegacy(root: string, content: string, rows: string): string {
    mkdirSync(join(root, 'docs/playbooks'), { recursive: true })
    writeFileSync(join(root, 'docs/playbooks/check.md'), content)
    addManifestEntry(root, 'docs/playbooks/check.md', sha('legacy\n'))
    const ownershipPath = join(root, '.zharness/base/ownership.tsv')
    writeFileSync(ownershipPath, `${readFileSync(ownershipPath, 'utf8')}${rows}`)
    return ownershipPath
  }

  test('a ledger row with an extra field keeps the legacy file with the ownership warning', () => {
    const root = fixtureRoot()
    install(root)
    seedLegacy(root, 'legacy\n', 'file\tdocs/playbooks/check.md\tcreated_by_installer\nfile\tdocs/playbooks/check.md\tcreated_by_installer\textra\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('KEPT      docs/playbooks/check.md (malformed or conflicting ownership; provenance unknown)')
    expect(readFileSync(join(root, 'docs/playbooks/check.md'), 'utf8')).toBe('legacy\n')
  })

  test('a ledger row with an unknown origin keeps the legacy file with the ownership warning', () => {
    const root = fixtureRoot()
    install(root)
    seedLegacy(root, 'legacy\n', 'file\tdocs/playbooks/check.md\tbogus\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('KEPT      docs/playbooks/check.md (malformed or conflicting ownership; provenance unknown)')
    expect(readFileSync(join(root, 'docs/playbooks/check.md'), 'utf8')).toBe('legacy\n')
  })

  test('a ledger that is not valid UTF-8 refuses update before writing', () => {
    const root = fixtureRoot()
    install(root)
    mkdirSync(join(root, 'docs/playbooks'), { recursive: true })
    writeFileSync(join(root, 'docs/playbooks/check.md'), 'legacy\n')
    const ownershipPath = join(root, '.zharness/base/ownership.tsv')
    writeFileSync(ownershipPath, Buffer.from([0x66, 0x69, 0x6c, 0x65, 0x09, 0xff, 0x0a]))
    writeFileSync(join(root, '.monows/WORKFLOW.md'), 'edited\n')
    const ledgerBefore = readFileSync(ownershipPath)
    const update = run(['update', '--root', root])
    expect(update.status).toBe(1)
    expect(update.stderr).toContain('not valid UTF-8')
    expect(readFileSync(ownershipPath)).toEqual(ledgerBefore)
    expect(readFileSync(join(root, '.monows/WORKFLOW.md'), 'utf8')).toBe('edited\n')
    expect(readFileSync(join(root, 'docs/playbooks/check.md'), 'utf8')).toBe('legacy\n')
  })

  test('a symlinked legacy file is kept, not retired', () => {
    const root = fixtureRoot()
    install(root)
    const outside = join(fixtureRoot(), 'outside-check.md')
    writeFileSync(outside, 'legacy\n')
    const ownershipPath = seedLegacy(root, 'placeholder\n', 'file\tdocs/playbooks/check.md\tcreated_by_installer\n')
    unlinkSync(join(root, 'docs/playbooks/check.md'))
    symlinkSync(outside, join(root, 'docs/playbooks/check.md'))
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('KEPT      docs/playbooks/check.md (linked legacy path; retained with recovery)')
    expect(lstatSync(join(root, 'docs/playbooks/check.md')).isSymbolicLink()).toBe(true)
    expect(readFileSync(outside, 'utf8')).toBe('legacy\n')
    expect(readFileSync(ownershipPath, 'utf8')).toContain('file\tdocs/playbooks/check.md\tcreated_by_installer\n')
  })

  test('a legacy file behind a symlinked directory is kept, not retired', () => {
    const root = fixtureRoot()
    install(root)
    const outside = join(fixtureRoot(), 'outside-playbooks')
    mkdirSync(outside)
    writeFileSync(join(outside, 'check.md'), 'legacy\n')
    mkdirSync(join(root, 'docs'), { recursive: true })
    symlinkSync(outside, join(root, 'docs/playbooks'))
    addManifestEntry(root, 'docs/playbooks/check.md', sha('legacy\n'))
    const ownershipPath = join(root, '.zharness/base/ownership.tsv')
    writeFileSync(ownershipPath, `${readFileSync(ownershipPath, 'utf8')}file\tdocs/playbooks/check.md\tcreated_by_installer\n`)
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('KEPT      docs/playbooks/check.md (linked legacy path; retained with recovery)')
    expect(lstatSync(join(root, 'docs/playbooks')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(outside, 'check.md'), 'utf8')).toBe('legacy\n')
  })

  test('an edited legacy file whose bytes differ from the recorded hash is kept', () => {
    const root = fixtureRoot()
    install(root)
    seedLegacy(root, 'edited legacy\n', 'file\tdocs/playbooks/check.md\tcreated_by_installer\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('KEPT      docs/playbooks/check.md (locally modified; retained with recovery)')
    expect(readFileSync(join(root, 'docs/playbooks/check.md'), 'utf8')).toBe('edited legacy\n')
  })

  test('identical saved originals restore a preexisting legacy file', () => {
    const root = fixtureRoot()
    install(root)
    seedLegacy(root, 'legacy\n', 'file\tdocs/playbooks/check.md\tpreexisting\n')
    const names = originalFileNames('docs/playbooks/check.md')
    mkdirSync(join(root, ORIGINAL_DIR), { recursive: true })
    writeFileSync(join(root, ORIGINAL_DIR, names[0] as string), 'consumer original\n')
    writeFileSync(join(root, ORIGINAL_DIR, names[1] as string), 'consumer original\n')
    const update = run(['update', '--root', root])
    expect(update.status).toBe(0)
    expect(update.stdout).toContain('restored  docs/playbooks/check.md (legacy procedure retired)')
    expect(readFileSync(join(root, 'docs/playbooks/check.md'), 'utf8')).toBe('consumer original\n')
    expect(existsSync(join(root, ORIGINAL_DIR, names[0] as string))).toBe(false)
    expect(existsSync(join(root, ORIGINAL_DIR, names[1] as string))).toBe(false)
  })
})
