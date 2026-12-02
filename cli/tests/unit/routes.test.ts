import { describe, expect, test } from 'bun:test'
import { routes } from '../../src/routes'

describe('route metadata', () => {
  test('registers exactly the installer verbs', () => {
    expect(routes.map((route) => route.name)).toEqual(['install', 'update', 'uninstall'])
  })

  test('forbids network access on every route', () => {
    expect(routes.every((route) => route.networkPolicy === 'forbidden')).toBe(true)
  })

  test('declares mutation scope, project requirement, output modes, and visibility', () => {
    for (const route of routes) {
      expect(route.mutationScope).toBe('project')
      expect(route.projectRequirement).toBe('required')
      expect(route.outputModes).toEqual(['human'])
      expect(route.visibility).toBe('public')
    }
  })
})
