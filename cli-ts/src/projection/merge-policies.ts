import { createHash } from 'node:crypto'
import { ORIGIN_UNKNOWN } from '../installer/ownership'

export type MergePolicyKind = 'whole-file' | 'managed-block' | 'keep-unknown'

export type MergeDecision =
  | { readonly action: 'write'; readonly reason: string }
  | { readonly action: 'skip'; readonly reason: string }
  | { readonly action: 'conflict'; readonly reason: string }
  | { readonly action: 'keep'; readonly reason: string }

export interface MergeInput {
  readonly policy: MergePolicyKind
  readonly origin: string
  readonly currentBytes?: Uint8Array
  readonly upstreamBytes: Uint8Array
  readonly recordedBaseSha256?: string
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function same(left: Uint8Array | undefined, right: Uint8Array): boolean {
  return left !== undefined && Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0
}

export function planMerge(input: MergeInput): MergeDecision {
  if (input.origin === ORIGIN_UNKNOWN) {
    return { action: 'keep', reason: 'unknown ownership is never overwritten' }
  }
  if (input.currentBytes === undefined) {
    return { action: 'write', reason: 'managed file is absent' }
  }
  if (same(input.currentBytes, input.upstreamBytes)) {
    return { action: 'skip', reason: 'already matches upstream' }
  }
  if (input.policy === 'whole-file') {
    return { action: 'write', reason: 'whole-file managed documents follow upstream' }
  }
  if (input.policy === 'managed-block') {
    if (input.recordedBaseSha256 === undefined) {
      return { action: 'conflict', reason: 'managed-block drift has no recorded base hash' }
    }
    if (sha256(input.currentBytes) !== input.recordedBaseSha256) {
      return { action: 'conflict', reason: 'managed block differs from its recorded base hash' }
    }
    return { action: 'write', reason: 'recorded managed block matches base' }
  }
  return { action: 'keep', reason: 'policy keeps consumer-owned content' }
}
