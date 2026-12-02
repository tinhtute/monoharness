import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Operation } from '../transaction/plan'
import { sha256 } from '../projection/merge-policies'
import { KIND_FILE, OwnershipLedger } from './ownership'
import { ORIGINAL_DIR, originalFileNames, PROJECT_TARGET, safePath, WORKFLOW_TARGET } from './paths'

export const PLANS_DIR = '.monows/plans'

export const LEGACY_MOVES = [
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

export interface LayoutPlan {
  readonly operations: Operation[]
  readonly output: string
  readonly moves: Array<[string, string]>
  readonly baseFiles: Map<string, string>
  readonly ledger: OwnershipLedger
}

export function planLegacyLayout(root: string, baseFiles: ReadonlyMap<string, string>, ledger: OwnershipLedger): LayoutPlan {
  const moves: Array<[string, string]> = []
  const keptWorkflows: string[] = []
  for (const [oldPath, newPath] of LEGACY_MOVES) {
    if (!lexicalExists(join(root, oldPath))) continue
    const previous = moves.find(([, candidate]) => candidate === newPath)?.[0]
    if (previous !== undefined) {
      throw new LayoutMigrationError(`both ${previous} and ${oldPath} exist; merge them into ${previous} and remove ${oldPath}`)
    }
    if (lexicalExists(join(root, newPath))) {
      throw new LayoutMigrationError(`both ${oldPath} and ${newPath} exist; merge them into ${newPath} and remove ${oldPath}`)
    }
    if (newPath === WORKFLOW_TARGET && !baseFiles.has(oldPath)) {
      keptWorkflows.push(oldPath)
      continue
    }
    moves.push([oldPath, newPath])
  }

  const files = new Map(baseFiles)
  const nextLedger = OwnershipLedger.parse(ledger.serialize())
  const operations: Operation[] = []
  let output = ''
  for (const path of keptWorkflows) {
    output += `kept          ${path}: no recorded base; unknown workflow bytes are not migrated\n`
  }

  for (const [oldPath, newPath] of moves) {
    if (newPath === WORKFLOW_TARGET) {
      operations.push({ type: 'remove', path: oldPath, expectedSha256: sha256(readFileSync(join(root, oldPath))) })
    } else {
      operations.push({ type: 'rename', source: oldPath, destination: newPath })
    }
    const hash = files.get(oldPath)
    if (hash !== undefined) {
      files.delete(oldPath)
      files.set(newPath, hash)
    }
    if (nextLedger.has(KIND_FILE, oldPath)) {
      const origin = nextLedger.get(KIND_FILE, oldPath)
      nextLedger.remove(KIND_FILE, oldPath)
      nextLedger.set(KIND_FILE, newPath, origin)
    }
    const backups = originalBackup(root, oldPath)
    if (backups.length > 1) {
      throw new LayoutMigrationError(`conflicting saved originals for ${oldPath}; keep one backup and remove the other`)
    }
    const backup = backups[0]
    if (backup !== undefined) {
      operations.push({ type: 'rename', source: backup, destination: `${ORIGINAL_DIR}/${safePath(newPath)}.orig` })
    }
    output += `moved         ${oldPath} -> ${newPath}\n`
  }

  return { operations, output, moves, baseFiles: files, ledger: nextLedger }
}
