import { createHash } from 'node:crypto'
import workflowText from '../../docs/embedded/WORKFLOW.md' with { type: 'text' }
import agentsText from '../../docs/embedded/AGENTS.md' with { type: 'text' }
import projectTemplateText from '../../docs/embedded/templates/project.identity.md' with { type: 'text' }
import { BLOCK_BEGIN, BLOCK_END, GITIGNORE_MARKER, STATE_IGNORE_LINE } from '../installer/paths'

export const embeddedWorkflow = workflowText
export const embeddedAgentsBody = agentsText
export const embeddedProjectTemplate = projectTemplateText

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export const gitignoreWants = [GITIGNORE_MARKER, STATE_IGNORE_LINE] as const

export function agentsSpan(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(BLOCK_BEGIN)
  if (start < 0) return undefined
  const endOffset = content.slice(start).indexOf(BLOCK_END)
  if (endOffset < 0) return undefined
  return { start, end: start + endOffset + BLOCK_END.length }
}

export function canonicalAgentsBlock(body: string): string {
  return `${BLOCK_BEGIN}\n${body.replace(/\n+$/, '')}\n${BLOCK_END}`
}

export function applyAgentsBlock(content: string, embeddedBody: string): { content: string; changed: boolean } {
  const wanted = canonicalAgentsBlock(embeddedBody)
  const span = agentsSpan(content)
  if (span) {
    if (content.slice(span.start, span.end) === wanted) return { content, changed: false }
    return { content: `${content.slice(0, span.start)}${wanted}${content.slice(span.end)}`, changed: true }
  }
  const prefix = content.length > 0 && !content.endsWith('\n') ? `${content}\n` : content
  return { content: `${prefix}\n${wanted}\n`, changed: true }
}

export function agentsBlockOf(content: string): string | undefined {
  const span = agentsSpan(content)
  return span ? content.slice(span.start, span.end) : undefined
}

export function normalizeBlockTail(block: string): string {
  return `${block.replace(/\n+$/, '')}\n`
}

export function containsLine(blob: string, want: string): boolean {
  return blob.split('\n').some((line) => line.trim() === want.trim())
}

export function ensureLines(blob: string, wants: readonly string[]): string {
  let output = blob
  for (const want of wants) {
    if (containsLine(output, want)) continue
    if (output.length > 0 && !output.endsWith('\n')) output += '\n'
    output += `${want}\n`
  }
  return output
}
