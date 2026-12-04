import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { agentsBlockOf, canonicalAgentsBlock, normalizeBlockTail } from '../projection/documents'
import { embeddedAgentsBody, embeddedProjectTemplate, embeddedWorkflow } from '../projection/embedded'
import { AGENTS_TARGET, PROJECT_TARGET, STATE_DIR, TOOL_NAME, WORKFLOW_TARGET } from './paths'
import { bothStateDirs, LEGACY_CONFLICTS_FILE, LEGACY_STATE_DIR, legacyStateOnly } from './legacy'
import { registered } from './registry'
import { LEGACY_MOVES } from './layout'

export const ERR_DRIFT = `managed docs drift from this ${TOOL_NAME} binary`

function bytes(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

function sameBytes(left: Uint8Array, right: string): boolean {
  return Buffer.compare(Buffer.from(left), Buffer.from(bytes(right))) === 0
}

function headings(bytesValue: Uint8Array): string[] {
  return new TextDecoder().decode(bytesValue)
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .filter((line) => line.startsWith('## '))
}

export function checkProject(inputRoot: string): string[] {
  const root = resolve(inputRoot)
  const drift: string[] = []
  if (existsSync(join(root, LEGACY_CONFLICTS_FILE))) {
    drift.push(`conflict ${LEGACY_CONFLICTS_FILE} (unresolved pre-0011 update)`)
  }
  if (bothStateDirs(root)) {
    drift.push(`conflict ${LEGACY_STATE_DIR}/ and ${STATE_DIR}/ both exist`)
  } else if (legacyStateOnly(root)) {
    drift.push(`legacy   ${LEGACY_STATE_DIR}/ (pre-rename layout; run \`${TOOL_NAME} update\` to migrate)`)
  }

  const workflowPath = join(root, WORKFLOW_TARGET)
  if (!existsSync(workflowPath)) {
    drift.push(`missing  ${WORKFLOW_TARGET}`)
  } else if (!sameBytes(readFileSync(workflowPath), embeddedWorkflow)) {
    drift.push(`stale    ${WORKFLOW_TARGET}`)
  }

  const agentsPath = join(root, AGENTS_TARGET)
  const agentsText = existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : ''
  const block = agentsBlockOf(agentsText)
  const wantedBlock = canonicalAgentsBlock(embeddedAgentsBody)
  if (block === undefined) {
    drift.push(`missing  ${AGENTS_TARGET} block`)
  } else if (normalizeBlockTail(block) !== normalizeBlockTail(wantedBlock)) {
    drift.push(`stale    ${AGENTS_TARGET} block`)
  }

  const projectPath = join(root, PROJECT_TARGET)
  if (!existsSync(projectPath)) {
    drift.push(`missing  ${PROJECT_TARGET}`)
  } else {
    const have = new Set(headings(readFileSync(projectPath)))
    for (const heading of headings(bytes(embeddedProjectTemplate))) {
      if (!have.has(heading)) drift.push(`heading  ${PROJECT_TARGET} lacks "${heading}"`)
    }
  }
  for (const [oldPath, newPath] of LEGACY_MOVES) {
    if (existsSync(join(root, oldPath)) && existsSync(join(root, newPath))) {
      drift.push(`conflict ${oldPath} and ${newPath} both exist`)
    }
  }
  return drift
}

export interface CheckRunResult {
  readonly output: string
  readonly drifted: number
  readonly failed: number
}

export function runCheck(root: string, all: boolean): CheckRunResult {
  const roots = all ? registered() : [resolve(root)]
  if (all && roots.length === 0) return { output: 'no registered repositories\n', drifted: 0, failed: 0 }
  let output = ''
  let drifted = 0
  let failed = 0
  for (const candidate of roots) {
    if (!existsSync(candidate)) {
      output += `missing: ${candidate}\n`
      continue
    }
    try {
      const lines = checkProject(candidate)
      if (lines.length === 0) {
        output += `current  ${candidate}\n`
      } else {
        drifted += 1
        output += `drift    ${candidate}\n`
        for (const line of lines) output += `  ${line}\n`
      }
    } catch (error) {
      failed += 1
      output += `error    ${candidate}: ${error instanceof Error ? error.message : String(error)}\n`
    }
  }
  if (drifted > 0) output += `${drifted} repository(ies) drifted — run \`${TOOL_NAME} update\` in each.\n`
  return { output, drifted, failed }
}
