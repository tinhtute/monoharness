import { lstatSync, readFileSync, rmdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { executeTransaction, type Operation } from '../transaction/plan'
import { agentsSpan, gitignoreWants } from '../projection/documents'
import { sha256 } from '../projection/merge-policies'
import { parseBaseManifest, serializeBaseManifest } from './manifest'
import {
  AGENTS_TARGET,
  GITIGNORE_TARGET,
  MANIFEST_FILE,
  originalFileNames,
  ORIGINAL_DIR,
  OWNERSHIP_FILE,
  BASE_DIR,
  PROJECT_TARGET,
  RECOVERY_DIR,
  STATE_DIR,
  TOOL_NAME,
  WORKFLOW_TARGET,
} from './paths'
import {
  decodeUtf8Fatal,
  KIND_FILE,
  KIND_GITIGNORE,
  ORIGIN_CREATED,
  ORIGIN_PREEXISTING,
  OwnershipLedger,
} from './ownership'
import { planRetirement, retiredLegacyPaths } from './retirement'
import { unregister } from './registry'
import { assertMigratable, LEGACY_GITIGNORE_WANTS, legacyAgentsSpan, pruneLegacyState, relocateOperations, statePath } from './legacy'
import { assertHooksRemovable, attributeUninstallOperations, forgetHookHashes, probeGit, recordedHookHashes, removeHooks, uninstallWiring, unsetMergeDriver } from './consumer'

const AGENTS_CREATED_HEADER = '# Agents'

export interface UninstallResult {
  readonly output: string
  readonly operationsApplied: number
}

function readRegularFile(root: string, path: string): Uint8Array {
  const absolute = statePath(root, path)
  const stat = lstatSync(absolute)
  if (stat.isSymbolicLink()) throw new Error(`refusing symlinked managed input: ${path}`)
  if (!stat.isFile()) throw new Error(`expected a regular file at managed input: ${path}`)
  return readFileSync(absolute)
}

function lexicalExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

function readIfExists(root: string, path: string): Uint8Array | undefined {
  const absolute = statePath(root, path)
  return lexicalExists(absolute) ? readRegularFile(root, path) : undefined
}

function stateWrite(path: string, content: string, current: Uint8Array | undefined): Operation {
  if (current === undefined) return { type: 'write', path, content, expectAbsent: true }
  return { type: 'write', path, content, expectedSha256: sha256(current) }
}

function removeFileOperation(path: string, current: Uint8Array | undefined): Operation | undefined {
  if (current === undefined) return undefined
  return { type: 'remove', path, expectedSha256: sha256(current) }
}

function same(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0
}

interface OriginalEvidence {
  readonly bytes: Uint8Array | undefined
  readonly paths: string[]
  readonly conflicting: boolean
}

function readOriginal(root: string, path: string): OriginalEvidence {
  const found: { bytes: Uint8Array; relativePath: string }[] = []
  for (const name of originalFileNames(path)) {
    const relativePath = `${ORIGINAL_DIR}/${name}`
    const absolute = statePath(root, relativePath)
    if (lexicalExists(absolute)) found.push({ bytes: readRegularFile(root, relativePath), relativePath })
  }
  if (found.length === 0) return { bytes: undefined, paths: [], conflicting: false }
  const first = found[0] as { bytes: Uint8Array; relativePath: string }
  const conflicting = found.some((entry) => !same(first.bytes, entry.bytes))
  return { bytes: conflicting ? undefined : first.bytes, paths: found.map((entry) => entry.relativePath), conflicting }
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function dropLines(blob: string, lines: readonly string[]): string {
  const rows = blob.split('\n')
  for (const line of lines) {
    const index = rows.findIndex((candidate) => candidate.trim() === line.trim())
    if (index >= 0) rows.splice(index, 1)
  }
  let output = rows.join('\n')
  while (output.includes('\n\n\n')) output = output.replaceAll('\n\n\n', '\n\n')
  output = `${output.replace(/\n+$/, '')}\n`
  return output === '\n' ? '' : output
}

// Best effort after the commit: skip any path with a symlinked or missing
// component, and leave a directory that cannot be removed.
function pruneEmptyStateDirectories(root: string): void {
  for (const path of [ORIGINAL_DIR, BASE_DIR, RECOVERY_DIR, STATE_DIR]) {
    const parts = path.split('/')
    try {
      const real = parts.every((_, index) => lstatSync(join(root, ...parts.slice(0, index + 1))).isDirectory())
      if (real) rmdirSync(join(root, path))
    } catch {
      continue
    }
  }
}

function originalDiffers(paths: readonly string[]): string {
  return `differs from the pre-install original; compare with ${paths.join(', ')} and delete it manually`
}

function keep(output: string, kept: string[], path: string, reason: string): string {
  output += `KEPT      ${path} (${reason})\n`
  kept.push(`${path} — ${reason}`)
  return output
}

export function uninstallProject(inputRoot: string, version = '0.0.0-dev'): UninstallResult {
  const root = resolve(inputRoot)
  assertMigratable(root)
  const manifestBytes = readIfExists(root, MANIFEST_FILE)
  const base = manifestBytes === undefined
    ? { zhrnVersion: '', installedAt: '', files: new Map<string, string>() }
    : parseBaseManifest(manifestBytes)
  const ownershipBytes = readIfExists(root, OWNERSHIP_FILE)
  const ledger = OwnershipLedger.parse(ownershipBytes === undefined ? '' : decodeUtf8Fatal(OWNERSHIP_FILE, ownershipBytes))
  if (ownershipBytes !== undefined || base.files.size === 0) {
    // A present ledger or a first-ever install needs no compatibility seeding.
  } else {
    for (const path of [WORKFLOW_TARGET, PROJECT_TARGET, ...retiredLegacyPaths]) {
      ledger.seedLegacyFile(root, path, base.files.get(path) ?? '')
    }
    ledger.seedLegacyFile(root, AGENTS_TARGET, '')
    ledger.seedLegacyGitignore(root)
  }
  // An edited zhrn hook refuses the whole uninstall before anything changes.
  const probed = probeGit(root)
  const wiring = probed === undefined ? undefined : uninstallWiring(probed)
  const recordedHooks = recordedHookHashes(root, ledger)
  if (wiring !== undefined) assertHooksRemovable(root, wiring, recordedHooks)
  const retirement = planRetirement(root, base.files, ledger)
  const operations: Operation[] = [...retirement.operations]
  const files = new Map(retirement.baseFiles)
  const nextLedger = retirement.ledger
  forgetHookHashes(nextLedger)
  const kept: string[] = []
  const resolved = new Set<string>()
  let bodyOutput = ''
  let removed = 0

  for (const path of [WORKFLOW_TARGET, PROJECT_TARGET]) {
    const current = readIfExists(root, path)
    const original = readOriginal(root, path)
    const baseHash = files.get(path)
    if (current === undefined) {
      if (original.bytes === undefined && !original.conflicting) {
        resolved.add(path)
      } else {
        bodyOutput = keep(bodyOutput, kept, path, 'missing file; original recovery retained')
      }
      continue
    }
    if (baseHash === undefined) {
      bodyOutput = keep(bodyOutput, kept, path, 'no recorded base; provenance unknown, delete manually if intended')
      continue
    }
    if (sha256(current) === baseHash) {
      const origin = nextLedger.get(KIND_FILE, path)
      if (origin === ORIGIN_PREEXISTING && original.bytes !== undefined) {
        operations.push({ type: 'write', path, content: original.bytes, expectedSha256: sha256(current) })
        bodyOutput += `restored   ${path} (pre-install original)\n`
        resolved.add(path)
      } else if (origin === ORIGIN_CREATED && original.bytes === undefined && !original.conflicting && original.paths.length === 0) {
        operations.push({ type: 'remove', path, expectedSha256: sha256(current) })
        bodyOutput += `removed    ${path}\n`
        removed += 1
        resolved.add(path)
      } else {
        bodyOutput = keep(bodyOutput, kept, path, 'provenance unknown; delete manually if intended')
      }
      continue
    }
    if (original.bytes !== undefined && same(current, original.bytes)) {
      bodyOutput += `restored   ${path} (already at pre-install original)\n`
      resolved.add(path)
    } else {
      bodyOutput = keep(bodyOutput, kept, path, 'locally modified; delete manually if intended')
    }
  }

  const agentsBytes = readIfExists(root, AGENTS_TARGET)
  const agentsOriginal = readOriginal(root, AGENTS_TARGET)
  if (agentsBytes === undefined) {
    if (agentsOriginal.paths.length === 0) {
      resolved.add(AGENTS_TARGET)
    } else {
      bodyOutput = keep(bodyOutput, kept, AGENTS_TARGET, 'missing file; original recovery retained')
    }
  } else {
    const agentsText = decodeUtf8(agentsBytes)
    const span = agentsText === undefined ? undefined : agentsSpan(agentsText) ?? legacyAgentsSpan(agentsText)
    if (agentsText === undefined) {
      bodyOutput = keep(bodyOutput, kept, AGENTS_TARGET, 'not valid UTF-8; remove the managed block manually')
    } else if (span === undefined) {
      if (agentsOriginal.paths.length === 0 || (agentsOriginal.bytes !== undefined && same(agentsBytes, agentsOriginal.bytes))) {
        resolved.add(AGENTS_TARGET)
      } else {
        bodyOutput = keep(bodyOutput, kept, AGENTS_TARGET, originalDiffers(agentsOriginal.paths))
      }
    } else {
      const currentBlock = agentsText.slice(span.start, span.end).replaceAll('\r\n', '\n')
      const recordedBlockHash = files.get(AGENTS_TARGET)
      const blockEdited = currentBlock !== undefined && recordedBlockHash !== undefined && sha256(new TextEncoder().encode(currentBlock)) !== recordedBlockHash
      if (blockEdited || recordedBlockHash === undefined) {
        bodyOutput = keep(bodyOutput, kept, AGENTS_TARGET, 'managed block edited or unrecorded; remove it manually after review')
      } else {
      let before = agentsText.slice(0, span.start)
      let after = agentsText.slice(span.end)
      if (after.startsWith('\n')) after = after.slice(1)
      if (before.endsWith('\n\n')) before = before.slice(0, -1)
      const outside = `${before}${after}`
      const remainder = outside.trim()
      const generatedOnly = nextLedger.get(KIND_FILE, AGENTS_TARGET) === ORIGIN_CREATED && remainder === AGENTS_CREATED_HEADER
      if (remainder.length === 0 || generatedOnly) {
        operations.push({ type: 'remove', path: AGENTS_TARGET, expectedSha256: sha256(agentsBytes) })
        bodyOutput += `removed    ${AGENTS_TARGET} (${remainder.length === 0 ? 'nothing outside the block' : 'created by install; only generated boilerplate outside the block'})\n`
        removed += 1
        resolved.add(AGENTS_TARGET)
      } else {
        const unmarked = new TextEncoder().encode(outside)
        const original = agentsOriginal.bytes
        const restoresOriginal = original !== undefined && (same(unmarked, original)
          || (original.at(-1) !== 0x0a && same(unmarked, Buffer.concat([original, Buffer.from('\n')]))))
        if (restoresOriginal) {
          operations.push({ type: 'write', path: AGENTS_TARGET, content: original, expectedSha256: sha256(agentsBytes) })
          bodyOutput += `restored   ${AGENTS_TARGET} (block removed; pre-install original)\n`
          resolved.add(AGENTS_TARGET)
        } else {
          operations.push({ type: 'write', path: AGENTS_TARGET, content: unmarked, expectedSha256: sha256(agentsBytes) })
          bodyOutput += `unmarked   ${AGENTS_TARGET} (block removed, surrounding text preserved)\n`
          if (agentsOriginal.paths.length === 0) {
            kept.push(`${AGENTS_TARGET} — text outside the block preserved`)
            resolved.add(AGENTS_TARGET)
          } else {
            bodyOutput = keep(bodyOutput, kept, AGENTS_TARGET, originalDiffers(agentsOriginal.paths))
          }
        }
      }
      }
    }
  }

  const gitignoreBytes = readIfExists(root, GITIGNORE_TARGET)
  if (gitignoreBytes === undefined) {
    resolved.add(GITIGNORE_TARGET)
  } else {
    const gitignoreText = decodeUtf8(gitignoreBytes)
    if (gitignoreText === undefined) {
      bodyOutput = keep(bodyOutput, kept, GITIGNORE_TARGET, `not valid UTF-8; remove ${TOOL_NAME} entries manually`)
    } else {
      const ownedLines = nextLedger.ownedGitignoreLines([...gitignoreWants, ...LEGACY_GITIGNORE_WANTS])
      const cleaned = dropLines(gitignoreText, ownedLines)
      if (cleaned !== gitignoreText) {
        if (cleaned.trim().length === 0 && nextLedger.get(KIND_FILE, GITIGNORE_TARGET) === ORIGIN_CREATED) {
          operations.push({ type: 'remove', path: GITIGNORE_TARGET, expectedSha256: sha256(gitignoreBytes) })
          bodyOutput += `removed    ${GITIGNORE_TARGET}\n`
          removed += 1
        } else {
          operations.push({ type: 'write', path: GITIGNORE_TARGET, content: cleaned, expectedSha256: sha256(gitignoreBytes) })
          bodyOutput += `restored   ${GITIGNORE_TARGET} (${TOOL_NAME} entries removed)\n`
        }
      }
      resolved.add(GITIGNORE_TARGET)
    }
  }

  for (const path of resolved) {
    nextLedger.remove(KIND_FILE, path)
    files.delete(path)
    const original = readOriginal(root, path)
    for (const backupPath of original.paths) {
      const backupBytes = readRegularFile(root, backupPath)
      operations.push({ type: 'remove', path: backupPath, expectedSha256: sha256(backupBytes) })
    }
  }
  if (resolved.has(GITIGNORE_TARGET)) {
    for (const line of [...gitignoreWants, ...LEGACY_GITIGNORE_WANTS]) nextLedger.remove(KIND_GITIGNORE, line)
  }

  const attribute = attributeUninstallOperations(root, nextLedger)
  operations.push(...attribute.operations)
  bodyOutput += attribute.output

  const manifestOperation = files.size === 0
    ? removeFileOperation(MANIFEST_FILE, manifestBytes)
    : stateWrite(MANIFEST_FILE, serializeBaseManifest(version, new Date().toISOString(), files), manifestBytes)
  if (manifestOperation !== undefined) operations.push(manifestOperation)
  const ownershipOperation = nextLedger.isEmpty()
    ? removeFileOperation(OWNERSHIP_FILE, ownershipBytes)
    : stateWrite(OWNERSHIP_FILE, nextLedger.serialize(), ownershipBytes)
  if (ownershipOperation !== undefined) operations.push(ownershipOperation)

  const result = executeTransaction(root, relocateOperations(root, operations))
  pruneEmptyStateDirectories(root)
  pruneLegacyState(root)
  let output = retirement.output + bodyOutput
  if (wiring !== undefined) output += removeHooks(root, wiring, recordedHooks) + unsetMergeDriver(root)
  const registryWarning = unregister(root)
  if (registryWarning !== undefined) output += `warning    repo registry not updated: ${registryWarning}\n`
  if (kept.length === 0) {
    output += `uninstall complete — ${removed} managed file(s) removed; nothing else was touched.\n`
  } else {
    output += `uninstall complete — ${removed} managed file(s) removed, ${kept.length} kept:\n`
    for (const entry of kept) output += `  ${entry}\n`
  }
  return { output, operationsApplied: result.operationsApplied }
}
