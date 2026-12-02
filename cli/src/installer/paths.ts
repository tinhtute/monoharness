export const ZHARNESS_DIR = '.zharness'
export const BASE_DIR = `${ZHARNESS_DIR}/base`
export const ORIGINAL_DIR = `${BASE_DIR}/original`
export const MANIFEST_FILE = `${BASE_DIR}/manifest.json`
export const OWNERSHIP_FILE = `${BASE_DIR}/ownership.tsv`
export const WORKFLOW_TARGET = '.monows/WORKFLOW.md'
export const PROJECT_TARGET = '.monows/PROJECT.md'
export const AGENTS_TARGET = 'AGENTS.md'
export const GITIGNORE_TARGET = '.gitignore'
export const BLOCK_BEGIN = '<!-- ZHARNESS:BEGIN -->'
export const BLOCK_END = '<!-- ZHARNESS:END -->'
export const GITIGNORE_MARKER = '# zharness v0.15 managed set'
export const PLAYBOOK_DIR_TGT = 'docs/playbooks'

export function safePath(path: string): string {
  return path.replaceAll('_', '__').replaceAll('/', '_2F')
}

export function legacySafePath(path: string): string {
  return path.replaceAll('/', '__')
}

export function originalFileNames(path: string): string[] {
  return [...new Set([`${safePath(path)}.orig`, `${legacySafePath(path)}.orig`])]
}
