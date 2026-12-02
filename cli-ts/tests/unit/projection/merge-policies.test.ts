import { describe, expect, test } from 'bun:test'
import { ORIGIN_CREATED, ORIGIN_PREEXISTING, ORIGIN_UNKNOWN } from '../../../src/installer/ownership'
import { planMerge, sha256 } from '../../../src/projection/merge-policies'

function bytes(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

describe('merge policies', () => {
  test('unknown bytes are always kept', () => {
    const decision = planMerge({
      policy: 'whole-file',
      origin: ORIGIN_UNKNOWN,
      currentBytes: bytes('consumer'),
      upstreamBytes: bytes('upstream'),
    })
    expect(decision.action).toBe('keep')
  })

  test('whole-file policy follows upstream for recorded files', () => {
    for (const origin of [ORIGIN_CREATED, ORIGIN_PREEXISTING]) {
      const decision = planMerge({
        policy: 'whole-file',
        origin,
        currentBytes: bytes('old'),
        upstreamBytes: bytes('new'),
      })
      expect(decision.action).toBe('write')
    }
  })

  test('whole-file policy skips when already current', () => {
    const decision = planMerge({
      policy: 'whole-file',
      origin: ORIGIN_CREATED,
      currentBytes: bytes('same'),
      upstreamBytes: bytes('same'),
    })
    expect(decision.action).toBe('skip')
  })

  test('managed-block policy refuses drift from the recorded base', () => {
    const decision = planMerge({
      policy: 'managed-block',
      origin: ORIGIN_CREATED,
      currentBytes: bytes('edited'),
      upstreamBytes: bytes('new'),
      recordedBaseSha256: sha256(bytes('base')),
    })
    expect(decision.action).toBe('conflict')
  })

  test('managed-block policy writes when current unit matches recorded base', () => {
    const decision = planMerge({
      policy: 'managed-block',
      origin: ORIGIN_CREATED,
      currentBytes: bytes('base'),
      upstreamBytes: bytes('new'),
      recordedBaseSha256: sha256(bytes('base')),
    })
    expect(decision.action).toBe('write')
  })

  test('keep-unknown keeps consumer content even when it differs', () => {
    const decision = planMerge({
      policy: 'keep-unknown',
      origin: ORIGIN_PREEXISTING,
      currentBytes: bytes('consumer'),
      upstreamBytes: bytes('upstream'),
    })
    expect(decision.action).toBe('keep')
  })
})
