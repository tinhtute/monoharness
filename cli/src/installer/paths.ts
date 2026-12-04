export const TOOL_NAME = 'zhrn'
export const STATE_DIR = '.zhrn'
export const BASE_DIR = `${STATE_DIR}/base`
export const RECOVERY_DIR = `${STATE_DIR}/recovery`
export const LOCK_DIR = `${STATE_DIR}/mutation.lock`
export const STATE_IGNORE_LINE = `/${STATE_DIR}/`
export const MANIFEST_VERSION_KEY = 'zhrn_version'
export const REGISTRY_DIR = TOOL_NAME
export const TEMP_PREFIX = `.${TOOL_NAME}-tmp-`
export const ORIGINAL_DIR = `${BASE_DIR}/original`
export const MANIFEST_FILE = `${BASE_DIR}/manifest.json`
export const OWNERSHIP_FILE = `${BASE_DIR}/ownership.tsv`
export const WORKFLOW_TARGET = '.monows/WORKFLOW.md'
export const PROJECT_TARGET = '.monows/PROJECT.md'
export const AGENTS_TARGET = 'AGENTS.md'
export const GITIGNORE_TARGET = '.gitignore'
export const BLOCK_BEGIN = '<!-- ZHRN:BEGIN -->'
export const BLOCK_END = '<!-- ZHRN:END -->'
export const GITIGNORE_MARKER = '# zhrn managed set'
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
