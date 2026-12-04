export interface RouteMetadata {
  readonly name: 'install' | 'update' | 'uninstall'
}

export const routes = [
  { name: 'install' },
  { name: 'update' },
  { name: 'uninstall' },
] as const satisfies readonly RouteMetadata[]
