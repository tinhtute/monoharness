import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

export function registryPath(): string {
  const configHome = process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? '', '.config')
  if (!configHome) throw new Error('cannot determine the home directory')
  return join(configHome, 'zharness', 'repos')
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

export function registered(): string[] {
  const path = registryPath()
  if (!existsSync(path)) return []
  const rows = readFileSync(path, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
  return [...new Set(rows)]
}

function writeRegistry(roots: readonly string[]): void {
  writeAtomic(registryPath(), roots.length === 0 ? '' : `${roots.join('\n')}\n`)
}

export function register(root: string): string | undefined {
  try {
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
    const canonical = canonicalRoot(root)
    const roots = registered()
    const kept = roots.filter((candidate) => candidate !== canonical)
    if (kept.length !== roots.length) writeRegistry(kept)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
