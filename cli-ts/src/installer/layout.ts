import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { executeTransaction, type Operation } from '../transaction/plan'
import { sha256 } from '../projection/merge-policies'
import { loadBaseManifest, serializeBaseManifest } from './manifest'
import { KIND_FILE, loadOwnershipWithLegacySeed } from './ownership'
import { ORIGINAL_DIR, originalFileNames, PROJECT_TARGET, safePath, WORKFLOW_TARGET } from './paths'
import { retiredLegacyPaths } from './retirement'

export const PLANS_DIR = '.monows/plans'

const LEGACY_MOVES = [
  ['docs/WORKFLOW.md', WORKFLOW_TARGET],
  ['docs/PROJECT.md', PROJECT_TARGET],
  ['docs/plans', PLANS_DIR],
  ['.harness/WORKFLOW.md', WORKFLOW_TARGET],
  ['.harness/PROJECT.md', PROJECT_TARGET],
  ['.harness/plans', PLANS_DIR],
] as const

export class LayoutMigrationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LayoutMigrationError'
  }
}

function lexicalExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function originalBackup(root: string, path: string): string[] {
  return originalFileNames(path)
    .map((name) => `${ORIGINAL_DIR}/${name}`)
    .filter((relative) => lexicalExists(join(root, relative)))
}

function stateWrite(root: string, path: string, content: string): Operation {
  const absolute = join(root, path)
  if (!existsSync(absolute)) return { type: 'write', path, content, expectAbsent: true }
  return { type: 'write', path, content, expectedSha256: sha256(readFileSync(absolute)) }
}

export interface LayoutMigrationResult {
  readonly output: string
  readonly operationsApplied: number
}

export function migrateLegacyLayout(root: string, version: string): LayoutMigrationResult {
  const moves: Array<[string, string]> = []
  for (const [oldPath, newPath] of LEGACY_MOVES) {
    if (!lexicalExists(join(root, oldPath))) continue
    const previous = moves.find(([, candidate]) => candidate === newPath)?.[0]
    if (previous !== undefined) {
      throw new LayoutMigrationError(`both ${previous} and ${oldPath} exist; merge them into ${previous} and remove ${oldPath}`)
    }
    if (lexicalExists(join(root, newPath))) {
      throw new LayoutMigrationError(`both ${oldPath} and ${newPath} exist; merge them into ${newPath} and remove ${oldPath}`)
    }
    moves.push([oldPath, newPath])
  }
  if (moves.length === 0) return { output: '', operationsApplied: 0 }

  const files = new Map(loadBaseManifest(root).files)
  const ledger = loadOwnershipWithLegacySeed(root, [WORKFLOW_TARGET, PROJECT_TARGET, ...retiredLegacyPaths], files)
  const operations: Operation[] = []

  for (const [oldPath, newPath] of moves) {
    operations.push({ type: 'rename', source: oldPath, destination: newPath })
    const hash = files.get(oldPath)
    if (hash !== undefined) {
      files.delete(oldPath)
      files.set(newPath, hash)
    }
    if (ledger.has(KIND_FILE, oldPath)) {
      const origin = ledger.get(KIND_FILE, oldPath)
      ledger.remove(KIND_FILE, oldPath)
      ledger.set(KIND_FILE, newPath, origin)
    }
    const backups = originalBackup(root, oldPath)
    if (backups.length > 1) {
      throw new LayoutMigrationError(`conflicting saved originals for ${oldPath}; keep one backup and remove the other`)
    }
    const backup = backups[0]
    if (backup !== undefined) {
      operations.push({ type: 'rename', source: backup, destination: `${ORIGINAL_DIR}/${safePath(newPath)}.orig` })
    }
  }

  operations.push(stateWrite(root, '.zharness/base/ownership.tsv', ledger.serialize()))
  operations.push(stateWrite(root, '.zharness/base/manifest.json', serializeBaseManifest(version, new Date().toISOString(), files)))
  const result = executeTransaction(root, operations)
  let output = ''
  for (const [oldPath, newPath] of moves) output += `moved         ${oldPath} -> ${newPath}\n`
  return { output, operationsApplied: result.operationsApplied }
}
