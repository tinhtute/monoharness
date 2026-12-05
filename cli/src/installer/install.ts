import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { executeTransaction, type Operation } from '../transaction/plan'
import { canonicalAgentsBlock, applyAgentsBlock, containsLine, ensureLines, gitignoreWants } from '../projection/documents'
import { embeddedAgentsBody, embeddedProjectTemplate, embeddedWorkflow } from '../projection/embedded'
import { sha256 } from '../projection/merge-policies'
import { planRetirement } from './retirement'
import { loadBaseManifest, serializeBaseManifest } from './manifest'
import {
  AGENTS_TARGET,
  GITIGNORE_TARGET,
  MANIFEST_FILE,
  originalFileNames,
  ORIGINAL_DIR,
  OWNERSHIP_FILE,
  PROJECT_TARGET,
  STATE_DIR,
  WORKFLOW_TARGET,
} from './paths'
import {
  KIND_FILE,
  KIND_GITIGNORE,
  loadOwnershipWithLegacySeed,
  ORIGIN_PREEXISTING,
  type OwnershipLedger,
} from './ownership'
import { register } from './registry'
import { assertMigratable, migrateAgentsText, migrateGitignore, pruneLegacyState, relocateOperations, statePath } from './legacy'
import { assertNoForeignHooks, attributeInstallOperations, probeGit, recordHookHashes, setMergeDriver, writeHooks } from './consumer'

export interface InstallResult {
  readonly output: string
  readonly operationsApplied: number
}

interface BrownfieldReport {
  activePlans: number
  present: string[]
  foreignState: string[]
}

function bytes(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

function readIfExists(root: string, path: string): Uint8Array | undefined {
  const absolute = join(root, path)
  return existsSync(absolute) ? readFileSync(absolute) : undefined
}

function readTextIfExists(root: string, path: string): string | undefined {
  const found = readIfExists(root, path)
  return found === undefined ? undefined : new TextDecoder().decode(found)
}

function detectBrownfield(root: string): BrownfieldReport {
  let activePlans = 0
  const activeDir = join(root, '.monows', 'plans', 'active')
  if (existsSync(activeDir)) {
    activePlans = readdirSync(activeDir).filter((name) => name.endsWith('.md') && !name.startsWith('.')).length
  }
  const present = ['README.md', 'CLAUDE.md', AGENTS_TARGET].filter((path) => existsSync(join(root, path)))
  if (existsSync(join(root, 'docs'))) present.push('docs/**')
  const foreignState = ['harness.db', 'workflow-state.yml', '.kit'].filter((path) => existsSync(join(root, path)))
  return { activePlans, present: present.sort(), foreignState: foreignState.sort() }
}

function renderBrownfieldReport(report: BrownfieldReport): string {
  const planNote = report.activePlans >= 2
    ? '  → 2 or more: reconcile which plan stays live before locking a new one'
    : report.activePlans === 1
      ? '  → refine the existing plan instead of creating another'
      : '  → greenfield: this install will become the first lock target'
  const joinOrNone = (items: readonly string[]) => items.length === 0 ? 'none' : items.join(', ')
  return `\nbrownfield scan (read-only)\n` +
    `- active plans under .monows/plans/active: ${report.activePlans}${planNote}\n` +
    `- present inputs for HARVEST drafting: ${joinOrNone(report.present)}\n` +
    `- foreign state answering the same questions: ${joinOrNone(report.foreignState)}\n` +
    '- proposals here are advisory only; nothing outside the managed set is written\n\n'
}

function hasOriginal(root: string, path: string): boolean {
  return originalFileNames(path).some((name) => existsSync(statePath(root, `${ORIGINAL_DIR}/${name}`)))
}

function originalDestination(path: string): string {
  return `${ORIGINAL_DIR}/${originalFileNames(path)[0]}`
}

function decideOrigins(root: string, ledger: OwnershipLedger): void {
  for (const path of [WORKFLOW_TARGET, PROJECT_TARGET, AGENTS_TARGET, GITIGNORE_TARGET]) {
    ledger.record(KIND_FILE, path, existsSync(join(root, path)) ? ORIGIN_PREEXISTING : 'created_by_installer')
  }
  const gitignore = readTextIfExists(root, GITIGNORE_TARGET) ?? ''
  for (const want of gitignoreWants) {
    ledger.record(KIND_GITIGNORE, want, containsLine(gitignore, want) ? ORIGIN_PREEXISTING : 'created_by_installer')
  }
}

function captureOriginalOperations(root: string, ledger: OwnershipLedger, operations: Operation[]): void {
  for (const path of [WORKFLOW_TARGET, PROJECT_TARGET, AGENTS_TARGET, GITIGNORE_TARGET]) {
    if (ledger.get(KIND_FILE, path) !== ORIGIN_PREEXISTING || hasOriginal(root, path)) continue
    if (!existsSync(join(root, path))) continue
    operations.push({ type: 'copy', source: path, destination: originalDestination(path), expectAbsent: true })
  }
}

function fileOperation(path: string, content: string, current: Uint8Array | undefined): Operation {
  if (current === undefined) return { type: 'write', path, content, expectAbsent: true }
  return { type: 'write', path, content, expectedSha256: sha256(current) }
}

function stateWriteOperation(path: string, content: string, root: string): Operation {
  const absolute = join(root, path)
  if (!existsSync(absolute)) return { type: 'write', path, content, expectAbsent: true }
  return { type: 'write', path, content, expectedSha256: sha256(readFileSync(absolute)) }
}

export function installProject(inputRoot: string, version = '0.0.0-dev'): InstallResult {
  const root = resolve(inputRoot)
  assertMigratable(root)
  const wiring = probeGit(root)
  const recordedHooks = wiring === undefined ? undefined : assertNoForeignHooks(root, wiring)
  const report = detectBrownfield(root)
  let output = renderBrownfieldReport(report)

  const previous = loadBaseManifest(root)
  let ledger = loadOwnershipWithLegacySeed(root, [...previous.files.keys()], previous.files)
  const gitignoreRaw = readTextIfExists(root, GITIGNORE_TARGET)
  const gitignoreMigrated = migrateGitignore(gitignoreRaw, ledger)
  decideOrigins(root, ledger)

  const operations: Operation[] = []
  captureOriginalOperations(root, ledger, operations)
  let files = new Map(previous.files)
  const retirement = planRetirement(root, files, ledger)
  operations.push(...retirement.operations)
  output += retirement.output
  files = retirement.baseFiles
  ledger = retirement.ledger

  const workflowCurrent = readIfExists(root, WORKFLOW_TARGET)
  operations.push(fileOperation(WORKFLOW_TARGET, embeddedWorkflow, workflowCurrent))
  files.set(WORKFLOW_TARGET, sha256(bytes(embeddedWorkflow)))
  output += `installed  ${WORKFLOW_TARGET}\n`

  const projectCurrent = readIfExists(root, PROJECT_TARGET)
  if (projectCurrent === undefined) {
    operations.push({ type: 'write', path: PROJECT_TARGET, content: embeddedProjectTemplate, expectAbsent: true })
    files.set(PROJECT_TARGET, sha256(bytes(embeddedProjectTemplate)))
    output += `installed  ${PROJECT_TARGET}\n`
  } else {
    files.set(PROJECT_TARGET, files.get(PROJECT_TARGET) ?? sha256(bytes(embeddedProjectTemplate)))
    output += Buffer.compare(Buffer.from(projectCurrent), Buffer.from(bytes(embeddedProjectTemplate))) === 0
      ? `current    ${PROJECT_TARGET}\n`
      : `kept       ${PROJECT_TARGET} (project-owned; never overwritten)\n`
  }

  const agentsRawText = readTextIfExists(root, AGENTS_TARGET)
  const agentsCurrentText = agentsRawText === undefined ? undefined : migrateAgentsText(agentsRawText).text
  const canonicalBlock = canonicalAgentsBlock(embeddedAgentsBody)
  let agentsNext: string
  if (agentsCurrentText === undefined) {
    agentsNext = `# Agents\n\n${canonicalBlock}\n`
    output += `installed  ${AGENTS_TARGET} (created)\n`
  } else {
    const applied = applyAgentsBlock(agentsCurrentText, embeddedAgentsBody)
    agentsNext = applied.content
    output += applied.changed
      ? `updated    ${AGENTS_TARGET} (marked block refreshed)\n`
      : `current    ${AGENTS_TARGET} (block already up to date)\n`
  }
  if (agentsRawText !== agentsNext) {
    operations.push(fileOperation(AGENTS_TARGET, agentsNext, readIfExists(root, AGENTS_TARGET)))
  }
  files.set(AGENTS_TARGET, sha256(bytes(canonicalBlock)))

  const gitignoreNext = ensureLines(gitignoreMigrated ?? '', gitignoreWants)
  if (gitignoreNext !== gitignoreRaw) {
    operations.push(fileOperation(GITIGNORE_TARGET, gitignoreNext, readIfExists(root, GITIGNORE_TARGET)))
    output += `updated    ${GITIGNORE_TARGET} (+${STATE_DIR}/)\n`
  } else {
    output += `current    ${GITIGNORE_TARGET} (entries present)\n`
  }

  if (wiring !== undefined) {
    const attribute = attributeInstallOperations(root, ledger)
    operations.push(...attribute.operations)
    output += attribute.output
    recordHookHashes(ledger)
  }

  operations.push(stateWriteOperation(OWNERSHIP_FILE, ledger.serialize(), root))
  operations.push(stateWriteOperation(MANIFEST_FILE, serializeBaseManifest(version, new Date().toISOString(), files), root))

  const result = executeTransaction(root, relocateOperations(root, operations))
  pruneLegacyState(root)
  if (wiring === undefined || recordedHooks === undefined) {
    output += 'skipped    plan hooks, .gitattributes and merge driver (not the top level of a git work tree)\n'
  } else {
    output += writeHooks(root, wiring, recordedHooks)
    output += setMergeDriver(root)
  }
  const registryWarning = register(root)
  if (registryWarning !== undefined) output += `warning    repo registry not updated: ${registryWarning}\n`
  return { output, operationsApplied: result.operationsApplied }
}
