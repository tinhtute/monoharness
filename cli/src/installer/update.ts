import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { executeTransaction, type Operation } from '../transaction/plan'
import { applyAgentsBlock, canonicalAgentsBlock, agentsBlockOf, ensureLines, gitignoreWants } from '../projection/documents'
import { embeddedAgentsBody, embeddedProjectTemplate, embeddedWorkflow } from '../projection/embedded'
import { sha256 } from '../projection/merge-policies'
import { LayoutMigrationError, planLegacyLayout } from './layout'
import { loadBaseManifest, serializeBaseManifest } from './manifest'
import { loadOwnershipWithLegacySeed } from './ownership'
import { AGENTS_TARGET, GITIGNORE_TARGET, MANIFEST_FILE, OWNERSHIP_FILE, PROJECT_TARGET, TOOL_NAME, WORKFLOW_TARGET } from './paths'
import { assertMigratable, LEGACY_CONFLICTS_FILE, LEGACY_UPDATE_STASH_DIR, LegacyStateError, migrateAgentsText, migrateGitignore, pruneLegacyState, relocateOperations } from './legacy'
import { planRetirement, retiredLegacyPaths } from './retirement'
import { register } from './registry'

export class UpdateError extends Error {
  readonly output: string

  constructor(message: string, output = '') {
    super(message)
    this.name = 'UpdateError'
    this.output = output
  }
}

export interface UpdateResult {
  readonly output: string
  readonly operationsApplied: number
}

function bytes(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

function readIfExists(root: string, path: string): Uint8Array | undefined {
  const absolute = join(root, path)
  return existsSync(absolute) ? readFileSync(absolute) : undefined
}

function stateWriteFromBytes(path: string, content: string, sourceBytes: Uint8Array): Operation {
  return { type: 'write', path, content, expectedSha256: sha256(sourceBytes) }
}

function stateWrite(path: string, content: string, root: string): Operation {
  const absolute = join(root, path)
  if (!existsSync(absolute)) return { type: 'write', path, content, expectAbsent: true }
  return { type: 'write', path, content, expectedSha256: sha256(readFileSync(absolute)) }
}

function simpleDiff(fromLabel: string, toLabel: string, from: string, to: string): string {
  const removed = from.split('\n').filter(Boolean).map((line) => `-${line}`).join('\n')
  const added = to.split('\n').filter(Boolean).map((line) => `+${line}`).join('\n')
  return `--- ${fromLabel}\n+++ ${toLabel}\n${removed}\n${added}\n`
}

function isSymlink(root: string, path: string): boolean {
  const parts = path.split('/')
  for (let index = 1; index <= parts.length; index++) {
    try {
      if (lstatSync(join(root, ...parts.slice(0, index))).isSymbolicLink()) return true
    } catch {
      return false
    }
  }
  return false
}

export function updateProject(inputRoot: string, version = '0.0.0-dev', force = false): UpdateResult {
  const root = resolve(inputRoot)
  let output = ''
  if (existsSync(join(root, LEGACY_CONFLICTS_FILE))) {
    output += `refused    a pre-0011 update stopped with unresolved conflicts (${LEGACY_CONFLICTS_FILE})\n\n`
    output += `Resolve the conflict markers in the files it lists, delete ${LEGACY_CONFLICTS_FILE} and ${LEGACY_UPDATE_STASH_DIR}, then rerun. Nothing was written.\n`
    throw new UpdateError(`unresolved pre-0011 update conflicts in ${LEGACY_CONFLICTS_FILE}`, output)
  }

  try {
    assertMigratable(root)
  } catch (error) {
    if (error instanceof LegacyStateError) {
      output += `refused    ${error.message}.\n`
      throw new UpdateError(error.message, output)
    }
    throw error
  }

  const previous = loadBaseManifest(root)
  const wantedBlock = canonicalAgentsBlock(embeddedAgentsBody)
  if (isSymlink(root, AGENTS_TARGET)) {
    output += `refused    ${AGENTS_TARGET}: managed path is a symlink; remove it or restore a regular file. Nothing was written.\n`
    throw new UpdateError(`${AGENTS_TARGET} is a symlink`, output)
  }
  const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
  const decodeManaged = (path: string, content: Uint8Array): string => {
    try {
      return utf8Decoder.decode(content)
    } catch {
      output += `refused    ${path}: file is not valid UTF-8; ${TOOL_NAME} will not rewrite it lossily. Convert it to UTF-8 or move ${TOOL_NAME}-managed text out, then rerun. Nothing was written.\n`
      throw new UpdateError(`${path} is not valid UTF-8`, output)
    }
  }
  const agentsCurrentBytes = readIfExists(root, AGENTS_TARGET)
  const agentsRawText = agentsCurrentBytes === undefined ? undefined : decodeManaged(AGENTS_TARGET, agentsCurrentBytes)
  const agentsMigrated = agentsRawText === undefined ? undefined : migrateAgentsText(agentsRawText)
  const agentsCurrentText = agentsMigrated?.text
  const currentBlock = agentsCurrentText === undefined ? undefined : agentsBlockOf(agentsCurrentText)?.replaceAll('\r\n', '\n')
  const recordedBlock = agentsMigrated?.legacyBlock?.replaceAll('\r\n', '\n') ?? currentBlock
  const recordedAgentsHash = previous.files.get(AGENTS_TARGET)
  if (!force && currentBlock !== undefined && recordedBlock !== undefined && recordedAgentsHash !== undefined && currentBlock !== wantedBlock && sha256(bytes(recordedBlock)) !== recordedAgentsHash) {
    output += `refused    ${AGENTS_TARGET}: the marked block was edited since ${TOOL_NAME} last wrote it\n\n`
    output += simpleDiff(`${AGENTS_TARGET} (on disk)`, `${AGENTS_TARGET} (this ${TOOL_NAME})`, currentBlock, wantedBlock)
    output += '\nMove local text outside the markers, or rerun with --force to replace the block. Nothing was written.\n'
    throw new UpdateError(`${AGENTS_TARGET} block edited by hand; rerun with --force to replace it`, output)
  }

  const gitignoreBytes = readIfExists(root, GITIGNORE_TARGET)
  const gitignoreCurrentText = gitignoreBytes === undefined ? undefined : decodeManaged(GITIGNORE_TARGET, gitignoreBytes)

  const currentBase = loadBaseManifest(root)
  const ledger = loadOwnershipWithLegacySeed(root, [WORKFLOW_TARGET, PROJECT_TARGET, ...retiredLegacyPaths], currentBase.files)
  const gitignoreMigrated = migrateGitignore(gitignoreCurrentText, ledger)
  let layout: ReturnType<typeof planLegacyLayout>
  try {
    layout = planLegacyLayout(root, currentBase.files, ledger)
  } catch (error) {
    if (error instanceof LayoutMigrationError) {
      output += `refused    layout move: ${error.message}. Nothing was written.\n`
      throw new UpdateError(error.message, output)
    }
    throw error
  }
  const retirement = planRetirement(root, layout.baseFiles, layout.ledger)
  const operations: Operation[] = [...layout.operations, ...retirement.operations]
  const files = new Map(retirement.baseFiles)
  const planned: Array<[string, string]> = []

  const workflowBytes = readIfExists(root, WORKFLOW_TARGET)
  const workflowCurrent = !isSymlink(root, WORKFLOW_TARGET) && workflowBytes !== undefined && Buffer.compare(Buffer.from(workflowBytes), Buffer.from(bytes(embeddedWorkflow))) === 0
  if (!workflowCurrent) {
    operations.push(stateWrite(WORKFLOW_TARGET, embeddedWorkflow, root))
    planned.push([WORKFLOW_TARGET, 'refreshed'])
  } else if (force) {
    operations.push(stateWrite(WORKFLOW_TARGET, embeddedWorkflow, root))
    planned.push([`${WORKFLOW_TARGET} (--force; bytes unchanged)`, 'rewritten'])
  }
  files.set(WORKFLOW_TARGET, sha256(bytes(embeddedWorkflow)))

  const projectMoved = layout.moves.some(([, newPath]) => newPath === PROJECT_TARGET)
  if (!existsSync(join(root, PROJECT_TARGET)) && !projectMoved) {
    operations.push({ type: 'write', path: PROJECT_TARGET, content: embeddedProjectTemplate, expectAbsent: true })
    files.set(PROJECT_TARGET, sha256(bytes(embeddedProjectTemplate)))
    planned.push([PROJECT_TARGET, 'installed'])
  }

  if (agentsCurrentText !== undefined) {
    const applied = applyAgentsBlock(agentsCurrentText, embeddedAgentsBody)
    if (applied.content !== agentsRawText) {
      operations.push(stateWriteFromBytes(AGENTS_TARGET, applied.content, agentsCurrentBytes as Uint8Array))
      planned.push([AGENTS_TARGET, currentBlock === undefined ? 'block appended' : agentsMigrated?.legacyBlock === undefined ? 'block refreshed' : 'block renamed'])
    }
    files.set(AGENTS_TARGET, sha256(bytes(wantedBlock)))
  }

  if (gitignoreCurrentText !== undefined && gitignoreMigrated !== undefined) {
    const next = ensureLines(gitignoreMigrated, gitignoreWants)
    if (next !== gitignoreCurrentText) {
      operations.push(stateWriteFromBytes(GITIGNORE_TARGET, next, gitignoreBytes as Uint8Array))
      planned.push([GITIGNORE_TARGET, '+ ignore entries re-asserted'])
    }
  }

  operations.push(stateWrite(OWNERSHIP_FILE, retirement.ledger.serialize(), root))
  operations.push(stateWrite(MANIFEST_FILE, serializeBaseManifest(version, new Date().toISOString(), files), root))

  const result = executeTransaction(root, relocateOperations(root, operations))
  pruneLegacyState(root)
  output += layout.output
  output += retirement.output
  planned.sort(([left], [right]) => left.localeCompare(right))
  for (const [path, note] of planned) output += `${note.padEnd(14)} ${path}\n`
  const registryWarning = register(root)
  if (registryWarning !== undefined) output += `warning    repo registry not updated: ${registryWarning}\n`
  output += 'update complete.\n'
  return { output, operationsApplied: result.operationsApplied }
}
