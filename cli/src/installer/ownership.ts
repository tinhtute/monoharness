import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { GITIGNORE_TARGET, originalFileNames, ORIGINAL_DIR, OWNERSHIP_FILE } from './paths'
import { LEGACY_GITIGNORE_WANTS, statePath } from './legacy'

export const ORIGIN_CREATED = 'created_by_installer'
export const ORIGIN_PREEXISTING = 'preexisting'
export const ORIGIN_UNKNOWN = 'unknown'
export const KIND_FILE = 'file'
export const KIND_GITIGNORE = 'gitignore'

export type Origin = typeof ORIGIN_CREATED | typeof ORIGIN_PREEXISTING | typeof ORIGIN_UNKNOWN

function key(kind: string, name: string): string {
  return `${kind}\t${name}`
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function readOriginal(root: string, path: string): Uint8Array | undefined {
  for (const name of originalFileNames(path)) {
    const candidate = statePath(root, `${ORIGINAL_DIR}/${name}`)
    if (existsSync(candidate)) return readFileSync(candidate)
  }
  return undefined
}

function containsLine(blob: string, want: string): boolean {
  return blob.split('\n').some((line) => line.trim() === want.trim())
}

export function decodeUtf8Fatal(path: string, bytesValue: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytesValue)
  } catch {
    throw new Error(`${path} is not valid UTF-8; repair or remove it before mutating managed state`)
  }
}

export class OwnershipLedger {
  private readonly origins = new Map<string, string>()
  private readonly loadedOrigins = new Map<string, string>()
  private readonly order: string[] = []
  private readonly raw: string

  private constructor(raw: string) {
    this.raw = raw
    for (const line of raw.replace(/\n$/, '').split('\n')) {
      const parts = line.split('\t')
      if (parts.length !== 3) continue
      const [kind, name, origin] = parts as [string, string, string]
      this.set(kind, name, origin)
    }
    for (const [row, origin] of this.origins) this.loadedOrigins.set(row, origin)
  }

  static empty(): OwnershipLedger {
    return new OwnershipLedger('')
  }

  static parse(raw: string): OwnershipLedger {
    return new OwnershipLedger(raw)
  }

  static load(root: string): OwnershipLedger {
    try {
      return OwnershipLedger.parse(decodeUtf8Fatal(OWNERSHIP_FILE, readFileSync(statePath(root, OWNERSHIP_FILE))))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return OwnershipLedger.empty()
      throw error
    }
  }

  static exists(root: string): boolean {
    return existsSync(statePath(root, OWNERSHIP_FILE))
  }

  set(kind: string, name: string, origin: string): void {
    const row = key(kind, name)
    if (!this.origins.has(row)) this.order.push(row)
    this.origins.set(row, origin)
  }

  has(kind: string, name: string): boolean {
    return this.origins.has(key(kind, name))
  }

  record(kind: string, name: string, origin: string): string {
    const row = key(kind, name)
    return this.origins.get(row) ?? (this.set(kind, name, origin), origin)
  }

  get(kind: string, name: string): Origin {
    return (this.origins.get(key(kind, name)) ?? ORIGIN_UNKNOWN) as Origin
  }

  hasAmbiguousOrigin(kind: string, name: string): boolean {
    let seen: string | undefined
    for (const line of this.raw.split('\n')) {
      const parts = line.split('\t')
      if (parts[0] !== kind || parts[1] !== name) continue
      if (parts.length !== 3 || ![ORIGIN_CREATED, ORIGIN_PREEXISTING, ORIGIN_UNKNOWN].includes(parts[2] as Origin)) return true
      const origin = parts[2] as string
      if (seen !== undefined && seen !== origin) return true
      seen = origin
    }
    return false
  }

  isEmpty(): boolean {
    return this.serialize().trim().length === 0
  }

  ownedGitignoreLines(wants: readonly string[]): string[] {
    return wants.filter((want) => this.get(KIND_GITIGNORE, want) === ORIGIN_CREATED)
  }

  remove(kind: string, name: string): void {
    const row = key(kind, name)
    this.origins.delete(row)
    const index = this.order.indexOf(row)
    if (index >= 0) this.order.splice(index, 1)
  }

  serialize(): string {
    let output = ''
    const seen = new Set<string>()
    for (const line of this.raw.split(/(?<=\n)/)) {
      if (line.length === 0) continue
      const parts = line.replace(/\n$/, '').split('\t')
      if (parts.length !== 3) {
        output += line
        continue
      }
      const row = key(parts[0] as string, parts[1] as string)
      seen.add(row)
      const origin = this.origins.get(row)
      if (origin === undefined) continue
      output += this.loadedOrigins.get(row) === origin ? line : `${row}\t${origin}\n`
    }
    for (const row of this.order) {
      if (seen.has(row)) continue
      const origin = this.origins.get(row)
      if (origin === undefined) continue
      if (output.length > 0 && !output.endsWith('\n')) output += '\n'
      output += `${row}\t${origin}\n`
    }
    return output
  }

  seedLegacyFile(root: string, path: string, upstreamSha256: string): void {
    if (this.has(KIND_FILE, path) || !existsSync(join(root, path))) return
    const original = readOriginal(root, path)
    if (original === undefined) {
      this.set(KIND_FILE, path, ORIGIN_CREATED)
    } else if (upstreamSha256.length > 0 && sha256(original) === upstreamSha256) {
      this.set(KIND_FILE, path, ORIGIN_CREATED)
    } else {
      this.set(KIND_FILE, path, ORIGIN_PREEXISTING)
    }
  }

  // Ledgerless installs predate the rename, so their ignore lines carry the legacy names.
  seedLegacyGitignore(root: string, wants: readonly string[] = LEGACY_GITIGNORE_WANTS): void {
    const original = readOriginal(root, GITIGNORE_TARGET)
    const text = original === undefined ? '' : new TextDecoder().decode(original)
    for (const want of wants) {
      if (this.has(KIND_GITIGNORE, want)) continue
      this.set(KIND_GITIGNORE, want, containsLine(text, want) ? ORIGIN_PREEXISTING : ORIGIN_CREATED)
    }
  }
}

export function loadOwnershipWithLegacySeed(root: string, managedPaths: readonly string[], base: ReadonlyMap<string, string>): OwnershipLedger {
  const ledger = OwnershipLedger.load(root)
  if (OwnershipLedger.exists(root) || base.size === 0) return ledger
  for (const path of managedPaths) ledger.seedLegacyFile(root, path, base.get(path) ?? '')
  ledger.seedLegacyFile(root, 'AGENTS.md', '')
  ledger.seedLegacyGitignore(root)
  return ledger
}
