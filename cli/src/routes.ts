export type MutationScope = 'none' | 'project' | 'registry-read'
export type NetworkPolicy = 'forbidden'
export type ProjectRequirement = 'required'
export type OutputMode = 'human'
export type RouteVisibility = 'public'

export interface RouteMetadata {
  readonly name: 'install' | 'update' | 'uninstall'
  readonly mutationScope: MutationScope
  readonly networkPolicy: NetworkPolicy
  readonly projectRequirement: ProjectRequirement
  readonly outputModes: readonly OutputMode[]
  readonly visibility: RouteVisibility
}

export const routes = [
  {
    name: 'install',
    mutationScope: 'project',
    networkPolicy: 'forbidden',
    projectRequirement: 'required',
    outputModes: ['human'],
    visibility: 'public',
  },
  {
    name: 'update',
    mutationScope: 'project',
    networkPolicy: 'forbidden',
    projectRequirement: 'required',
    outputModes: ['human'],
    visibility: 'public',
  },
  {
    name: 'uninstall',
    mutationScope: 'project',
    networkPolicy: 'forbidden',
    projectRequirement: 'required',
    outputModes: ['human'],
    visibility: 'public',
  },
] as const satisfies readonly RouteMetadata[]

export type RouteName = (typeof routes)[number]['name']
