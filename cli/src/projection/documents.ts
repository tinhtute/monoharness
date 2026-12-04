import { AGENTS_TARGET, BLOCK_BEGIN, BLOCK_END, GITIGNORE_MARKER, GITIGNORE_TARGET, PROJECT_TARGET, STATE_IGNORE_LINE, WORKFLOW_TARGET } from '../installer/paths'

export type ManagedDocumentPolicy = 'whole-file' | 'managed-block' | 'managed-lines' | 'write-once' | 'keep-unknown'

export interface ManagedDocumentDescriptor {
  readonly destination: string
  readonly policy: ManagedDocumentPolicy
  readonly source: 'embedded-workflow' | 'embedded-project' | 'embedded-agents-block' | 'gitignore-lines'
  readonly consumerOwnedAfterWrite?: boolean
}

export const managedDocuments: readonly ManagedDocumentDescriptor[] = [
  { destination: WORKFLOW_TARGET, policy: 'whole-file', source: 'embedded-workflow' },
  { destination: PROJECT_TARGET, policy: 'write-once', source: 'embedded-project', consumerOwnedAfterWrite: true },
  { destination: AGENTS_TARGET, policy: 'managed-block', source: 'embedded-agents-block' },
  { destination: GITIGNORE_TARGET, policy: 'managed-lines', source: 'gitignore-lines' },
]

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

export function removeLines(blob: string, wants: readonly string[]): string {
  const unwanted = new Set(wants.map((line) => line.trim()))
  return blob
    .split('\n')
    .filter((line) => !unwanted.has(line.trim()))
    .join('\n')
}
