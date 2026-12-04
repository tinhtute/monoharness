import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MANIFEST_FILE, MANIFEST_VERSION_KEY } from './paths'
import { LEGACY_MANIFEST_VERSION_KEY, statePath } from './legacy'

export interface ManifestEntry {
  readonly path: string
  readonly sha256: string
}

export interface BaseManifest {
  readonly zhrnVersion: string
  readonly installedAt: string
  readonly files: ReadonlyMap<string, string>
}

interface RawManifest {
  [MANIFEST_VERSION_KEY]?: unknown
  [LEGACY_MANIFEST_VERSION_KEY]?: unknown
  installed_at?: unknown
  files?: unknown
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ManifestError'
  }
}

export function parseBaseManifest(bytes: Uint8Array): BaseManifest {
  let raw: RawManifest
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes)) as RawManifest
  } catch (error) {
    throw new ManifestError(`parse ${MANIFEST_FILE}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const version = raw[MANIFEST_VERSION_KEY] ?? raw[LEGACY_MANIFEST_VERSION_KEY]
  if (typeof version !== 'string' || typeof raw.installed_at !== 'string' || !Array.isArray(raw.files)) {
    throw new ManifestError(`parse ${MANIFEST_FILE}: expected ${MANIFEST_VERSION_KEY}, installed_at and files`)
  }
  const files = new Map<string, string>()
  for (const entry of raw.files) {
    if (typeof entry !== 'object' || entry === null) throw new ManifestError(`parse ${MANIFEST_FILE}: malformed file entry`)
    const candidate = entry as { path?: unknown; sha256?: unknown }
    if (typeof candidate.path !== 'string' || typeof candidate.sha256 !== 'string') {
      throw new ManifestError(`parse ${MANIFEST_FILE}: malformed file entry`)
    }
    files.set(candidate.path, candidate.sha256)
  }
  return { zhrnVersion: version, installedAt: raw.installed_at, files }
}

export function loadBaseManifest(root: string): BaseManifest {
  let bytes: Uint8Array
  try {
    bytes = readFileSync(statePath(root, MANIFEST_FILE))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { zhrnVersion: '', installedAt: '', files: new Map() }
    }
    throw error
  }
  return parseBaseManifest(bytes)
}

export function serializeBaseManifest(version: string, installedAt: string, files: ReadonlyMap<string, string>): string {
  const entries: ManifestEntry[] = [...files.keys()].sort().map((path) => ({ path, sha256: files.get(path) ?? '' }))
  return `${JSON.stringify({ [MANIFEST_VERSION_KEY]: version, installed_at: installedAt, files: entries })}\n`
}
