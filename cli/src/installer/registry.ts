import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { REGISTRY_DIR } from './paths'
import { LEGACY_REGISTRY_DIR } from './legacy'

function configHome(): string {
  const home = process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? '', '.config')
  if (!home) throw new Error('cannot determine the home directory')
  return home
}

export function registryPath(): string {
  return join(configHome(), REGISTRY_DIR, 'repos')
}

export function legacyRegistryPath(): string {
  return join(configHome(), LEGACY_REGISTRY_DIR, 'repos')
}

function readRows(path: string): string[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
}

export function canonicalRoot(root: string): string {
  try {
    return realpathSync(root)
  } catch {
    return resolve(root)
  }
}

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.repos-${process.pid}-${randomUUID()}`)
  writeFileSync(temporary, content, 'utf8')
  renameSync(temporary, path)
}

// Read-only: a legacy registry that has not been moved yet still counts.
export function registered(): string[] {
  return [...new Set([...readRows(registryPath()), ...readRows(legacyRegistryPath())])]
}

/** Folds the pre-rename registry into the current one; runs before any registry write. */
export function moveLegacyRegistry(): void {
  const legacy = legacyRegistryPath()
  if (!existsSync(legacy)) return
  writeRegistry(registered())
  unlinkSync(legacy)
  try {
    rmdirSync(dirname(legacy))
  } catch {
    // Other files live there; leave the directory.
  }
}

function writeRegistry(roots: readonly string[]): void {
  writeAtomic(registryPath(), roots.length === 0 ? '' : `${roots.join('\n')}\n`)
}

export function register(root: string): string | undefined {
  try {
    moveLegacyRegistry()
    const canonical = canonicalRoot(root)
    const roots = registered()
    if (!roots.includes(canonical)) writeRegistry([...roots, canonical])
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function unregister(root: string): string | undefined {
  try {
    moveLegacyRegistry()
    const canonical = canonicalRoot(root)
    const roots = registered()
    const kept = roots.filter((candidate) => candidate !== canonical)
    if (kept.length !== roots.length) writeRegistry(kept)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
