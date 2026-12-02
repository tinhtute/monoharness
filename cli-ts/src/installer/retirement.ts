import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Operation } from '../transaction/plan'
import { sha256 } from '../projection/merge-policies'
import { KIND_FILE, ORIGIN_CREATED, ORIGIN_PREEXISTING, OwnershipLedger } from './ownership'
import { originalFileNames, ORIGINAL_DIR, PLAYBOOK_DIR_TGT } from './paths'

const RETIRED_NAMES = [
  'brainstorm-grill.md',
  'brainstorm-lock.md',
  'brainstorm.md',
  'check-durable.md',
  'check-review.md',
  'check-validation.md',
  'check.md',
  'handoff.md',
  'to-plan.md',
  'watzup.md',
  'work-full.md',
  'work.md',
] as const

export const retiredLegacyPaths = RETIRED_NAMES.map((name) => `${PLAYBOOK_DIR_TGT}/${name}`)

function readOriginal(root: string, path: string): { bytes: Uint8Array; relativePath: string } | undefined {
  for (const name of originalFileNames(path)) {
    const relativePath = `${ORIGINAL_DIR}/${name}`
    const absolute = join(root, relativePath)
    if (existsSync(absolute)) return { bytes: readFileSync(absolute), relativePath }
  }
  return undefined
}

function same(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0
}

export interface RetirementPlan {
  readonly operations: Operation[]
  readonly output: string
  readonly ledger: OwnershipLedger
  readonly baseFiles: Map<string, string>
}

export function planRetirement(root: string, baseFiles: ReadonlyMap<string, string>, ledger: OwnershipLedger): RetirementPlan {
  const operations: Operation[] = []
  const nextBase = new Map(baseFiles)
  const nextLedger = OwnershipLedger.parse(ledger.serialize())
  let output = ''

  for (const relative of retiredLegacyPaths) {
    const absolute = join(root, relative)
    const current = existsSync(absolute) ? readFileSync(absolute) : undefined
    const original = readOriginal(root, relative)
    const baseHash = nextBase.get(relative)
    const origin = nextLedger.get(KIND_FILE, relative)
    const hasEvidence = current !== undefined || original !== undefined || baseHash !== undefined || nextLedger.has(KIND_FILE, relative)
    if (!hasEvidence) continue

    const matchesBase = current !== undefined && baseHash !== undefined && sha256(current) === baseHash
    let resolved = false
    let action: string | undefined
    let reason: string | undefined

    if (ledger.hasAmbiguousOrigin(KIND_FILE, relative)) {
      reason = 'malformed or conflicting ownership; provenance unknown'
    } else if (origin === ORIGIN_CREATED && original !== undefined) {
      reason = 'saved original contradicts created ownership; provenance unknown'
    } else if (origin === ORIGIN_CREATED && baseHash !== undefined && (matchesBase || current === undefined)) {
      if (current !== undefined) {
        operations.push({ type: 'remove', path: relative, expectedSha256: sha256(current) })
        action = 'removed'
      }
      resolved = true
    } else if (origin === ORIGIN_PREEXISTING && baseHash !== undefined && original !== undefined && matchesBase) {
      operations.push({ type: 'write', path: relative, content: original.bytes, expectedSha256: sha256(current as Uint8Array) })
      operations.push({ type: 'remove', path: original.relativePath, expectedSha256: sha256(original.bytes) })
      action = 'restored'
      resolved = true
    } else if (baseHash !== undefined && current !== undefined && !matchesBase) {
      reason = 'locally modified; retained with recovery'
    } else {
      reason = 'provenance unknown or missing original; retained with recovery'
    }

    if (resolved) {
      nextBase.delete(relative)
      nextLedger.remove(KIND_FILE, relative)
      if (action !== undefined) output += `${action.padEnd(10)}${relative} (legacy procedure retired)\n`
    } else {
      output += `KEPT      ${relative} (${reason})\n`
    }
  }

  return { operations, output, ledger: nextLedger, baseFiles: nextBase }
}
