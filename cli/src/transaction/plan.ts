import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { LOCK_DIR, RECOVERY_DIR, STATE_DIR, TEMP_PREFIX } from '../installer/paths'

export type Operation =
  | {
      readonly type: 'write'
      readonly path: string
      readonly content: string | Uint8Array
      readonly expectedSha256?: string
      readonly expectAbsent?: boolean
      readonly mode?: number
    }
  | {
      readonly type: 'copy'
      readonly source: string
      readonly destination: string
      readonly expectedSha256?: string
      readonly expectAbsent?: boolean
    }
  | {
      readonly type: 'rename'
      readonly source: string
      readonly destination: string
    }
  | {
      readonly type: 'remove'
      readonly path: string
      readonly expectedSha256?: string
      readonly expectAbsent?: boolean
    }
  | {
      readonly type: 'mkdir'
      readonly path: string
    }

export interface TransactionResult {
  readonly transactionId: string
  readonly operationsApplied: number
}

export class TransactionError extends Error {
  readonly transactionId?: string

  constructor(message: string, transactionId?: string) {
    super(message)
    this.name = 'TransactionError'
    if (transactionId !== undefined) this.transactionId = transactionId
  }
}

interface Backup {
  readonly operationIndex: number
  readonly target: string
  readonly existed: boolean
  readonly kind: 'file' | 'mkdir' | 'rename'
  readonly backupPath?: string
  readonly renameDestination?: string
  readonly mode?: number
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function normalizeRelative(path: string, label: string): string {
  if (path.length === 0) throw new TransactionError(`${label} must not be empty`)
  if (isAbsolute(path)) throw new TransactionError(`${label} must be relative: ${path}`)
  const normalized = normalize(path)
  if (normalized === '.' || normalized === '') throw new TransactionError(`${label} must name a file or directory`)
  if (normalized === '..' || normalized.startsWith(`..${sep}`) || normalized.includes(`${sep}..${sep}`)) {
    throw new TransactionError(`${label} escapes repository root: ${path}`)
  }
  return normalized
}

export function resolveInsideRoot(root: string, relativePath: string, label = 'path'): string {
  const normalized = normalizeRelative(relativePath, label)
  const resolvedRoot = resolve(root)
  const resolved = resolve(resolvedRoot, normalized)
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${sep}`)) {
    throw new TransactionError(`${label} escapes repository root: ${relativePath}`)
  }
  return resolved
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

function assertNoSymlinkInPath(root: string, relativePath: string): void {
  const normalized = normalizeRelative(relativePath, 'path')
  const parts = normalized.split(sep)
  let current = resolve(root)
  for (const part of parts) {
    current = join(current, part)
    if (!lexicalExists(current)) continue
    if (lstatSync(current).isSymbolicLink()) {
      throw new TransactionError(`refusing symlink traversal at ${normalized}: ${part}`)
    }
  }
}

function targetPath(root: string, relativePath: string): string {
  assertNoSymlinkInPath(root, relativePath)
  return resolveInsideRoot(root, relativePath)
}

function operationTarget(operation: Operation): string {
  return operation.type === 'copy' || operation.type === 'rename' ? operation.destination : operation.path
}

function expectedState(operation: Operation): { sha256?: string; absent: boolean } {
  if ('expectedSha256' in operation && operation.expectedSha256 !== undefined) {
    if ('expectAbsent' in operation && operation.expectAbsent === true) {
      throw new TransactionError(`operation ${operation.type} cannot declare both expectedSha256 and expectAbsent`)
    }
    return { sha256: operation.expectedSha256, absent: false }
  }
  return { absent: 'expectAbsent' in operation && operation.expectAbsent === true }
}

function readIfFile(path: string): Uint8Array | undefined {
  if (!lexicalExists(path)) return undefined
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) throw new TransactionError(`refusing symlink target: ${path}`)
  if (!stat.isFile()) throw new TransactionError(`expected a file: ${path}`)
  return readFileSync(path)
}

function validateExpectation(root: string, operation: Operation, index: number): void {
  if (operation.type === 'mkdir' || operation.type === 'rename') return
  const relativeTarget = operationTarget(operation)
  const absoluteTarget = targetPath(root, relativeTarget)
  const state = expectedState(operation)
  const bytes = readIfFile(absoluteTarget)
  if (state.absent && bytes !== undefined) {
    throw new TransactionError(`operation ${index} expected absent but file exists: ${relativeTarget}`)
  }
  if (state.sha256 !== undefined) {
    if (bytes === undefined) throw new TransactionError(`operation ${index} expected existing file but it is absent: ${relativeTarget}`)
    const actual = sha256(bytes)
    if (actual !== state.sha256) {
      throw new TransactionError(`operation ${index} expected sha256 ${state.sha256} but found ${actual}: ${relativeTarget}`)
    }
  }
}

function validateOperation(root: string, operation: Operation, index: number): void {
  const relativeTarget = operationTarget(operation)
  targetPath(root, relativeTarget)
  if (operation.type === 'copy') {
    const source = targetPath(root, operation.source)
    const bytes = readIfFile(source)
    if (bytes === undefined) throw new TransactionError(`operation ${index} copy source is absent: ${operation.source}`)
  }
  if (operation.type === 'rename') {
    const source = targetPath(root, operation.source)
    const destination = targetPath(root, operation.destination)
    if (!lexicalExists(source)) throw new TransactionError(`operation ${index} rename source is absent: ${operation.source}`)
    if (lexicalExists(destination)) throw new TransactionError(`operation ${index} rename destination exists: ${operation.destination}`)
  }
  validateExpectation(root, operation, index)
}

function validatePlan(root: string, operations: readonly Operation[]): void {
  const seen = new Map<string, number>()
  operations.forEach((operation, index) => {
    validateOperation(root, operation, index)
    const target = normalizeRelative(operationTarget(operation), 'operation target')
    const previous = seen.get(target)
    if (previous !== undefined) {
      throw new TransactionError(`operations ${previous} and ${index} both target ${target}; split dependent mutations into separate transactions`)
    }
    seen.set(target, index)
  })
}

function ensureParent(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
}

function atomicWrite(path: string, content: string | Uint8Array, mode?: number): void {
  ensureParent(path)
  const temporary = join(dirname(path), `${TEMP_PREFIX}${process.pid}-${randomUUID()}`)
  try {
    writeFileSync(temporary, content, mode === undefined ? {} : { mode })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function backupPath(recoveryDir: string, index: number): string {
  return join(recoveryDir, `backup-${index}`)
}

function backupTargets(root: string, operations: readonly Operation[], recoveryDir: string): Backup[] {
  const backups: Backup[] = []
  operations.forEach((operation, index) => {
    const relativeTarget = operationTarget(operation)
    const absoluteTarget = targetPath(root, relativeTarget)
    if (operation.type === 'mkdir') {
      backups.push({ operationIndex: index, target: absoluteTarget, existed: lexicalExists(absoluteTarget), kind: 'mkdir' })
      return
    }
    if (operation.type === 'rename') {
      backups.push({
        operationIndex: index,
        target: targetPath(root, operation.source),
        existed: true,
        kind: 'rename',
        renameDestination: absoluteTarget,
      })
      return
    }
    if (!lexicalExists(absoluteTarget)) {
      backups.push({ operationIndex: index, target: absoluteTarget, existed: false, kind: 'file' })
      return
    }
    const stat = lstatSync(absoluteTarget)
    if (!stat.isFile()) throw new TransactionError(`cannot back up non-file target: ${relativeTarget}`)
    const destination = backupPath(recoveryDir, index)
    copyFileSync(absoluteTarget, destination)
    backups.push({ operationIndex: index, target: absoluteTarget, existed: true, kind: 'file', backupPath: destination, mode: stat.mode })
  })
  return backups
}

function restoreBackups(backups: readonly Backup[]): string[] {
  const failures: string[] = []
  for (const backup of [...backups].reverse()) {
    try {
      if (backup.kind === 'mkdir') {
        if (!backup.existed && lexicalExists(backup.target)) rmdirSync(backup.target)
      } else if (backup.kind === 'rename') {
        if (backup.renameDestination !== undefined && lexicalExists(backup.renameDestination)) {
          renameSync(backup.renameDestination, backup.target)
        }
      } else if (backup.existed) {
        if (backup.backupPath === undefined) throw new Error('missing backup path')
        copyFileSync(backup.backupPath, backup.target)
        if (backup.mode !== undefined) chmodSync(backup.target, backup.mode)
      } else if (lexicalExists(backup.target)) {
        unlinkSync(backup.target)
      }
    } catch (error) {
      failures.push(`${backup.target}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return failures
}

function writeRecoveryEvidence(recoveryDir: string, evidence: unknown): void {
  try {
    writeFileSync(join(recoveryDir, 'recovery.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')
  } catch {
    // Best effort only: the original transaction error is more important.
  }
}

function acquireLock(lockDir: string, transactionId: string): void {
  try {
    mkdirSync(dirname(lockDir), { recursive: true })
    mkdirSync(lockDir)
    writeFileSync(join(lockDir, 'owner'), `${transactionId}\n${new Date().toISOString()}\n`, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new TransactionError(`repository mutation lock is already held: ${lockDir}`)
    }
    throw error
  }
}

function releaseLock(lockDir: string): void {
  try {
    rmSync(join(lockDir, 'owner'), { force: true })
    rmdirSync(lockDir)
  } catch {
    // Lock release is best-effort; never mask the transaction result.
  }
}

export function executeTransaction(root: string, operations: readonly Operation[]): TransactionResult {
  const resolvedRoot = resolve(root)
  const transactionId = randomUUID()
  const stateDir = join(resolvedRoot, STATE_DIR)
  const lockDir = join(resolvedRoot, LOCK_DIR)
  const recoveryDir = join(resolvedRoot, RECOVERY_DIR, transactionId)

  assertNoSymlinkInPath(resolvedRoot, STATE_DIR)
  assertNoSymlinkInPath(resolvedRoot, RECOVERY_DIR)
  const stateExistedBeforeLock = lexicalExists(stateDir)
  acquireLock(lockDir, transactionId)
  try {
    validatePlan(resolvedRoot, operations)
  } catch (error) {
    releaseLock(lockDir)
    if (!stateExistedBeforeLock) {
      try {
        rmdirSync(stateDir)
      } catch {
        // Another writer may have populated it; preserving the state is safer.
      }
    }
    throw error
  }
  let mutationsStarted = false
  let backups: Backup[] = []
  try {
    mkdirSync(recoveryDir, { recursive: true })
    backups = backupTargets(resolvedRoot, operations, recoveryDir)
    mutationsStarted = true

    operations.forEach((operation) => {
      if (operation.type === 'write') {
        atomicWrite(targetPath(resolvedRoot, operation.path), operation.content, operation.mode)
      } else if (operation.type === 'copy') {
        const destination = targetPath(resolvedRoot, operation.destination)
        ensureParent(destination)
        atomicWrite(destination, readFileSync(targetPath(resolvedRoot, operation.source)))
      } else if (operation.type === 'remove') {
        rmSync(targetPath(resolvedRoot, operation.path), { force: true })
      } else if (operation.type === 'rename') {
        const destination = targetPath(resolvedRoot, operation.destination)
        ensureParent(destination)
        renameSync(targetPath(resolvedRoot, operation.source), destination)
      } else {
        mkdirSync(targetPath(resolvedRoot, operation.path), { recursive: true })
      }
    })

    rmSync(recoveryDir, { recursive: true, force: true })
    try {
      rmdirSync(dirname(recoveryDir))
    } catch {
      // Other recovery evidence remains; keep the directory.
    }
    return { transactionId, operationsApplied: operations.length }
  } catch (error) {
    const rollbackFailures = mutationsStarted ? restoreBackups(backups) : []
    const evidence = {
      transactionId,
      error: error instanceof Error ? error.message : String(error),
      rollback: rollbackFailures.length === 0 ? 'complete-or-not-needed' : 'failed',
      rollbackFailures,
      operations: operations.map((operation, index) => ({
        index,
        type: operation.type,
        path: operation.type === 'copy' || operation.type === 'rename' ? operation.destination : operation.path,
        source: operation.type === 'copy' || operation.type === 'rename' ? operation.source : undefined,
      })),
    }
    writeRecoveryEvidence(recoveryDir, evidence)
    const suffix = rollbackFailures.length > 0 ? `; rollback failures: ${rollbackFailures.join('; ')}` : '; recovery evidence recorded'
    throw new TransactionError(`${error instanceof Error ? error.message : String(error)}${suffix} in ${recoveryDir}`, transactionId)
  } finally {
    releaseLock(lockDir)
  }
}
