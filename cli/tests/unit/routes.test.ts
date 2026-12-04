import { describe, expect, test } from 'bun:test'
import { routes } from '../../src/routes'

describe('route metadata', () => {
  test('registers exactly the installer verbs', () => {
    expect(routes.map((route) => route.name)).toEqual(['install', 'update', 'uninstall'])
  })
})
