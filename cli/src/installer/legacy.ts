// The pre-rename (v0.40.x and older) layout. Only this module spells its names;
// every caller migrates or cleans it, never writes it.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Operation } from '../transaction/plan'
import { BLOCK_BEGIN, BLOCK_END, GITIGNORE_MARKER, LOCK_DIR, RECOVERY_DIR, STATE_DIR, STATE_IGNORE_LINE, TOOL_NAME } from './paths'
import { KIND_GITIGNORE, ORIGIN_CREATED, ORIGIN_PREEXISTING, type OwnershipLedger } from './ownership'

export const LEGACY_STATE_DIR = '.zharness'
export const LEGACY_CONFLICTS_FILE = `${LEGACY_STATE_DIR}/conflicts.json`
export const LEGACY_UPDATE_STASH_DIR = `${LEGACY_STATE_DIR}/update-stash/`
export const LEGACY_LOCK_DIR = `${LEGACY_STATE_DIR}/mutation.lock`
export const LEGACY_BLOCK_BEGIN = '<!-- ZHARNESS:BEGIN -->'
export const LEGACY_BLOCK_END = '<!-- ZHARNESS:END -->'
export const LEGACY_GITIGNORE_MARKER = '# zharness v0.15 managed set'
export const LEGACY_STATE_IGNORE_LINE = `/${LEGACY_STATE_DIR}/`
export const LEGACY_GITIGNORE_WANTS = [LEGACY_GITIGNORE_MARKER, LEGACY_STATE_IGNORE_LINE] as const
export const LEGACY_MANIFEST_VERSION_KEY = 'zharness_version'
export const LEGACY_REGISTRY_DIR = 'zharness'

const GITIGNORE_RENAMES = [
  [LEGACY_GITIGNORE_MARKER, GITIGNORE_MARKER],
  [LEGACY_STATE_IGNORE_LINE, STATE_IGNORE_LINE],
] as const

export class LegacyStateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LegacyStateError'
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

function inState(path: string): boolean {
  return path === STATE_DIR || path.startsWith(`${STATE_DIR}/`)
}

function toLegacy(path: string): string {
  return `${LEGACY_STATE_DIR}${path.slice(STATE_DIR.length)}`
}

function fromLegacy(path: string): string {
  return `${STATE_DIR}${path.slice(LEGACY_STATE_DIR.length)}`
}

export function hasLegacyState(root: string): boolean {
  return lexicalExists(join(root, LEGACY_STATE_DIR))
}

// The value executeTransaction records when every backup was restored.
const SETTLED_ROLLBACK = 'complete-or-not-needed'

/** recovery/<tx>/ entries whose recovery.json is absent, unparsable, or records a rollback that did not complete. */
function unsettledRecoveries(root: string): string[] {
  const recovery = join(root, RECOVERY_DIR)
  if (!lexicalExists(recovery) || !lstatSync(recovery).isDirectory()) return []
  return readdirSync(recovery).sort().map((name) => `${RECOVERY_DIR}/${name}`).filter((relative) => {
    try {
      if (!lstatSync(join(root, relative)).isDirectory()) return true
      const record = JSON.parse(readFileSync(join(root, relative, 'recovery.json'), 'utf8')) as { rollback?: unknown }
      return record.rollback !== SETTLED_ROLLBACK
    } catch {
      return true
    }
  })
}

/**
 * True when a state directory holds only what a rolled-back migration leaves
 * behind: empty directories and settled recovery records, not new state.
 */
function residueOnly(root: string, relative: string): boolean {
  const stat = lstatSync(join(root, relative))
  if (!stat.isDirectory()) return false
  if (relative === RECOVERY_DIR) return unsettledRecoveries(root).length === 0
  return readdirSync(join(root, relative)).every((name) => residueOnly(root, `${relative}/${name}`))
}

function hasNewState(root: string): boolean {
  return lexicalExists(join(root, STATE_DIR)) && !residueOnly(root, STATE_DIR)
}

export function legacyStateOnly(root: string): boolean {
  return hasLegacyState(root) && !hasNewState(root)
}

export function bothStateDirs(root: string): boolean {
  return hasLegacyState(root) && hasNewState(root)
}

/** Refuses, before anything is written, a layout the migration cannot settle. */
export function assertMigratable(root: string): void {
  if (hasLegacyState(root)) {
    if (lexicalExists(join(root, LOCK_DIR))) {
      throw new LegacyStateError(`${LOCK_DIR} exists: another ${TOOL_NAME} run holds the mutation lock. Wait for it or remove the stale lock, then rerun. Nothing was written`)
    }
    const unsettled = unsettledRecoveries(root)
    if (unsettled.length > 0) {
      throw new LegacyStateError(
        `${unsettled[0]} does not record a completed rollback beside ${LEGACY_STATE_DIR}/ (a migration may be half applied). Restore the files its recovery.json lists, remove that directory, then rerun. Nothing was written`,
      )
    }
  }
  if (bothStateDirs(root)) {
    throw new LegacyStateError(
      `both ${LEGACY_STATE_DIR}/ and ${STATE_DIR}/ exist (a pre-rename binary ran after the migration). Keep one: move the other out of the repository, then rerun. Nothing was written`,
    )
  }
  if (lexicalExists(join(root, LEGACY_LOCK_DIR))) {
    throw new LegacyStateError(`${LEGACY_LOCK_DIR} exists: a pre-rename binary holds the mutation lock. Wait for it or remove the stale lock, then rerun. Nothing was written`)
  }
}

/** Absolute path to read a state file from: the legacy directory while it is the only state. */
export function statePath(root: string, path: string): string {
  return inState(path) && legacyStateOnly(root) ? join(root, toLegacy(path)) : join(root, path)
}

export function legacyAgentsSpan(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(LEGACY_BLOCK_BEGIN)
  if (start < 0) return undefined
  const endOffset = content.slice(start).indexOf(LEGACY_BLOCK_END)
  if (endOffset < 0) return undefined
  return { start, end: start + endOffset + LEGACY_BLOCK_END.length }
}

/** Rewrites legacy block markers in memory; legacyBlock is the block as recorded by the old binary. */
export function migrateAgentsText(content: string): { text: string; legacyBlock?: string } {
  if (content.includes(BLOCK_BEGIN)) return { text: content }
  const span = legacyAgentsSpan(content)
  if (span === undefined) return { text: content }
  const legacyBlock = content.slice(span.start, span.end)
  const inner = legacyBlock.slice(LEGACY_BLOCK_BEGIN.length, legacyBlock.length - LEGACY_BLOCK_END.length)
  return { text: `${content.slice(0, span.start)}${BLOCK_BEGIN}${inner}${BLOCK_END}${content.slice(span.end)}`, legacyBlock }
}

function lineIndex(rows: readonly string[], want: string): number {
  return rows.findIndex((row) => row.trim() === want.trim())
}

/**
 * Renames installer-created legacy ignore lines in place and re-keys their ownership rows.
 * A preexisting legacy line stays (it was the consumer's); the new line is then added as created.
 */
export function migrateGitignore(text: string | undefined, ledger: OwnershipLedger): string | undefined {
  let rows = text === undefined ? undefined : text.split('\n')
  for (const [oldLine, newLine] of GITIGNORE_RENAMES) {
    const present = rows !== undefined && lineIndex(rows, oldLine) >= 0
    if (!ledger.has(KIND_GITIGNORE, oldLine) && !present) continue
    const origin = ledger.get(KIND_GITIGNORE, oldLine)
    ledger.remove(KIND_GITIGNORE, oldLine)
    if (rows === undefined) continue
    const hasNew = lineIndex(rows, newLine) >= 0
    if (origin === ORIGIN_CREATED && present) {
      const index = lineIndex(rows, oldLine)
      if (hasNew) rows.splice(index, 1)
      else rows[index] = newLine
      if (!ledger.has(KIND_GITIGNORE, newLine)) ledger.set(KIND_GITIGNORE, newLine, hasNew ? ORIGIN_PREEXISTING : ORIGIN_CREATED)
    } else if (!ledger.has(KIND_GITIGNORE, newLine)) {
      ledger.set(KIND_GITIGNORE, newLine, hasNew ? ORIGIN_PREEXISTING : ORIGIN_CREATED)
    }
  }
  return rows === undefined ? undefined : rows.join('\n')
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function legacyFiles(root: string, relative: string, found: string[]): void {
  const stat = lstatSync(join(root, relative))
  if (stat.isSymbolicLink()) throw new LegacyStateError(`refusing symlink in legacy state: ${relative}`)
  if (stat.isDirectory()) {
    for (const name of readdirSync(join(root, relative)).sort()) legacyFiles(root, `${relative}/${name}`, found)
  } else if (stat.isFile()) {
    found.push(relative)
  } else {
    throw new LegacyStateError(`unexpected entry in legacy state: ${relative}`)
  }
}

/**
 * Plans the move of a legacy-only state directory into the same transaction:
 * operations planned against .zhrn/ paths (read through statePath) are re-pointed
 * at the legacy files they read, and every other legacy file is renamed across.
 */
export function relocateOperations(root: string, operations: readonly Operation[]): Operation[] {
  if (!legacyStateOnly(root)) return [...operations]
  const consumed = new Set<string>()
  const relocated: Operation[] = []
  for (const operation of operations) {
    if (operation.type === 'write' && inState(operation.path)) {
      const legacy = toLegacy(operation.path)
      const write: Operation = operation.mode === undefined
        ? { type: 'write', path: operation.path, content: operation.content, expectAbsent: true }
        : { type: 'write', path: operation.path, content: operation.content, expectAbsent: true, mode: operation.mode }
      relocated.push(write)
      if (lexicalExists(join(root, legacy))) {
        consumed.add(legacy)
        relocated.push({ type: 'remove', path: legacy, expectedSha256: operation.expectedSha256 ?? sha256(readFileSync(join(root, legacy))) })
      }
    } else if (operation.type === 'remove' && inState(operation.path)) {
      const legacy = toLegacy(operation.path)
      consumed.add(legacy)
      relocated.push({ ...operation, path: legacy })
    } else if (operation.type === 'rename' && inState(operation.source)) {
      const legacy = toLegacy(operation.source)
      consumed.add(legacy)
      relocated.push({ ...operation, source: legacy })
    } else if (operation.type === 'copy' && inState(operation.source)) {
      relocated.push({ ...operation, source: toLegacy(operation.source) })
    } else {
      relocated.push(operation)
    }
  }
  const found: string[] = []
  legacyFiles(root, LEGACY_STATE_DIR, found)
  for (const legacy of found) {
    if (!consumed.has(legacy)) relocated.push({ type: 'rename', source: legacy, destination: fromLegacy(legacy) })
  }
  return relocated
}

/** Best effort after a committed transaction: remove the emptied legacy directories. */
export function pruneLegacyState(root: string): void {
  const prune = (relative: string): void => {
    const absolute = join(root, relative)
    try {
      if (!lstatSync(absolute).isDirectory()) return
      for (const name of readdirSync(absolute)) prune(`${relative}/${name}`)
      rmdirSync(absolute)
    } catch {
      // Not empty or not ours to remove: leave it.
    }
  }
  prune(LEGACY_STATE_DIR)
}
