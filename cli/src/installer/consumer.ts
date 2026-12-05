import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { containsLine, ensureLines } from '../projection/documents'
import { sha256 } from '../projection/merge-policies'
import type { Operation } from '../transaction/plan'
import { KIND_FILE, ORIGIN_CREATED, ORIGIN_PREEXISTING, type OwnershipLedger } from './ownership'
import { originalFileNames, ORIGINAL_DIR, TEMP_PREFIX, TOOL_NAME } from './paths'
import { statePath } from './legacy'

// Consumer wiring for `zhrn plan` (R9): five thin git hooks, one .gitattributes line and the
// merge driver in the repository's local git config. Hooks live outside the transaction root
// (worktrees and core.hooksPath move them), so they are identified by a marker line, not the ledger.

export const GITATTRIBUTES_TARGET = '.gitattributes'
// \`*\` never crosses \`/\` in .gitattributes, so \`.monows/plans/*.md\` would miss active/ and completed/.
export const PLAN_ATTRIBUTE_LINE = '.monows/plans/**/*.md merge=zhrn-plan'
export const KIND_GITATTRIBUTES = 'gitattributes'
export const HOOK_MARKER = '# zhrn-managed plan hook'
export const MERGE_SECTION = 'merge.zhrn-plan'
export const MERGE_DRIVER_NAME = 'zhrn plan merge driver'
export const MERGE_DRIVER_COMMAND = 'zhrn plan merge %O %A %B %P'
export const PLAN_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'pre-merge-commit', 'pre-push'] as const
export type PlanHook = (typeof PLAN_HOOKS)[number]

export const INSTALL_COMMAND = "gh api -H 'Accept: application/vnd.github.raw' repos/tinhtute/monoharness/contents/scripts/install-zhrn.sh | bash"
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export class ConsumerWiringError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConsumerWiringError'
  }
}

// The installer may run inside a git hook; variables that point git at another repository
// or index must not leak into the calls below, which name the repository by cwd.
const REPO_LOCATING_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX']

function git(root: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const env = { ...process.env }
  for (const key of REPO_LOCATING_ENV) delete env[key]
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env })
  if (result.error !== undefined) return { status: 127, stdout: '', stderr: result.error.message }
  return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
}

function lexicalExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

export interface GitWiring {
  readonly hooksDir: string
}

// The wiring applies only when root is the top level of a non-bare git work tree.
export function probeGit(root: string): GitWiring | undefined {
  const top = git(root, ['rev-parse', '--show-toplevel'])
  if (top.status !== 0) return undefined
  let same: boolean
  try {
    same = realpathSync(top.stdout.trim()) === realpathSync(root)
  } catch {
    same = false
  }
  if (!same) return undefined
  const hooks = git(root, ['rev-parse', '--git-path', 'hooks'])
  if (hooks.status !== 0) throw new ConsumerWiringError(`git rev-parse --git-path hooks failed: ${hooks.stderr.trim()}`)
  const path = hooks.stdout.trim()
  return { hooksDir: isAbsolute(path) ? path : resolve(root, path) }
}

export function displayPath(root: string, path: string): string {
  const rel = relative(root, path)
  return rel.startsWith('..') || isAbsolute(rel) ? path : rel
}

function readHook(path: string): string | undefined {
  if (!lexicalExists(path)) return undefined
  const stat = lstatSync(path)
  if (!stat.isFile()) return '' // symlinks and directories are never ours
  return readFileSync(path, 'utf8')
}

export function isZhrnHook(content: string | undefined): boolean {
  return content !== undefined && content.split('\n').slice(0, 3).some((line) => line.startsWith(HOOK_MARKER))
}

const STAGED_TOUCH = 'plans_touched() { [ -n "$(git diff --cached --name-only -- .monows/plans/)" ]; }'

const GUARD: Record<Exclude<PlanHook, 'pre-push'>, string> = {
  'pre-commit': 'exec zhrn plan guard --staged',
  'pre-merge-commit': 'exec zhrn plan guard --staged',
  'prepare-commit-msg': 'exec zhrn plan guard --trailer prepare "$1"',
  'commit-msg': 'exec zhrn plan guard --trailer check "$1"',
}

function preamble(name: PlanHook): string {
  return `#!/bin/sh
${HOOK_MARKER} (${name}): written by \`${TOOL_NAME} install\`, removed by \`${TOOL_NAME} uninstall\`.
# It calls \`zhrn plan guard\`. Without zhrn on PATH, or with a zhrn too old to have \`plan\`,
# it refuses only changes that touch .monows/plans/ and lets every other change through.
if command -v zhrn >/dev/null 2>&1; then
  if zhrn plan --help </dev/null >/dev/null 2>&1; then
    zhrn_ok=1
  else
    zhrn_ok=0
    zhrn_reason="the zhrn on PATH is too old to have the plan command"
  fi
else
  zhrn_ok=0
  zhrn_reason="zhrn is not on PATH"
fi
refuse() {
  if [ "$zhrn_reason" = "zhrn is not on PATH" ] && [ -x "$HOME/.local/bin/zhrn" ] && "$HOME/.local/bin/zhrn" plan --help </dev/null >/dev/null 2>&1; then
    zhrn_next='export PATH="$HOME/.local/bin:$PATH"'
  else
    zhrn_next="${INSTALL_COMMAND}"
  fi
  echo "refused: .monows/plans/: $zhrn_reason, so plan changes cannot be guarded; next: $zhrn_next" >&2
  exit 1
}
`
}

export function hookScript(name: PlanHook): string {
  if (name !== 'pre-push') {
    return `${preamble(name)}if [ "$zhrn_ok" = 1 ]; then
  ${GUARD[name]}
fi
${STAGED_TOUCH}
if plans_touched; then refuse; fi
exit 0
`
  }
  return `${preamble(name)}# stdin: <local ref> <local sha> <remote ref> <remote sha>, one line per pushed ref.
while read -r local_ref local_sha remote_ref remote_sha; do
  case "$local_sha" in *[!0]*) ;; *) continue ;; esac
  case "$remote_sha" in
    *[!0]*) base="$remote_sha" ;;
    *)
      oldest=$(git rev-list --reverse "$local_sha" --not --remotes | head -n 1)
      [ -n "$oldest" ] || continue
      base=$(git rev-parse -q --verify "$oldest^") || base=${EMPTY_TREE}
      ;;
  esac
  if [ "$zhrn_ok" = 1 ]; then
    zhrn plan guard --range "$base..$local_sha" </dev/null || exit $?
  elif [ -n "$(git diff --name-only "$base" "$local_sha" -- .monows/plans/)" ]; then
    refuse
  fi
done
exit 0
`
}

// Refuse before any mutation when a hook slot holds a hook zhrn did not write.
export function assertNoForeignHooks(root: string, wiring: GitWiring): void {
  const foreign = PLAN_HOOKS
    .map((name) => join(wiring.hooksDir, name))
    .filter((path) => {
      const content = readHook(path)
      return content !== undefined && !isZhrnHook(content)
    })
  if (foreign.length === 0) return
  const shown = foreign.map((path) => displayPath(root, path)).join(', ')
  throw new ConsumerWiringError(
    `refused: git hooks: ${shown} exist${foreign.length === 1 ? 's' : ''} and ${foreign.length === 1 ? 'was' : 'were'} not written by ${TOOL_NAME}; ` +
    `${TOOL_NAME} never overwrites or chains a foreign hook; next: move ${foreign.length === 1 ? 'it' : 'them'} aside (fold ${foreign.length === 1 ? 'its' : 'their'} checks back in after \`zhrn plan guard\`), then rerun ${TOOL_NAME} install`,
  )
}

function atomicWriteExecutable(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `${TEMP_PREFIX}${process.pid}-${Math.random().toString(36).slice(2)}`)
  try {
    writeFileSync(temporary, content, { mode: 0o755 })
    chmodSync(temporary, 0o755)
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function writeHooks(root: string, wiring: GitWiring): string {
  let output = ''
  for (const name of PLAN_HOOKS) {
    const path = join(wiring.hooksDir, name)
    const content = hookScript(name)
    const current = readHook(path)
    if (current !== undefined && !isZhrnHook(current)) throw new ConsumerWiringError(`refused: git hooks: ${displayPath(root, path)} changed during install; next: rerun ${TOOL_NAME} install`)
    if (current === content && (lstatSync(path).mode & 0o111) !== 0) {
      output += `current    ${displayPath(root, path)} (plan hook)\n`
      continue
    }
    atomicWriteExecutable(path, content)
    output += `${current === undefined ? 'installed ' : 'updated   '} ${displayPath(root, path)} (plan hook)\n`
  }
  return output
}

export function removeHooks(root: string, wiring: GitWiring): string {
  let output = ''
  for (const name of PLAN_HOOKS) {
    const path = join(wiring.hooksDir, name)
    const current = readHook(path)
    if (current === undefined) continue
    if (!isZhrnHook(current)) {
      output += `KEPT      ${displayPath(root, path)} (not written by ${TOOL_NAME})\n`
      continue
    }
    unlinkSync(path)
    output += `removed    ${displayPath(root, path)} (plan hook)\n`
  }
  return output
}

export function setMergeDriver(root: string): string {
  const name = git(root, ['config', '--local', 'merge.zhrn-plan.name', MERGE_DRIVER_NAME])
  const driver = git(root, ['config', '--local', 'merge.zhrn-plan.driver', MERGE_DRIVER_COMMAND])
  for (const result of [name, driver]) {
    if (result.status !== 0) throw new ConsumerWiringError(`git config ${MERGE_SECTION} failed: ${result.stderr.trim()}`)
  }
  return `installed  git config ${MERGE_SECTION}.driver\n`
}

export function unsetMergeDriver(root: string): string {
  const present = git(root, ['config', '--local', '--get-regexp', '^merge\\.zhrn-plan\\.'])
  if (present.status !== 0 || present.stdout.trim().length === 0) {
    git(root, ['config', '--local', '--remove-section', MERGE_SECTION])
    return ''
  }
  const removed = git(root, ['config', '--local', '--remove-section', MERGE_SECTION])
  if (removed.status !== 0) throw new ConsumerWiringError(`git config --remove-section ${MERGE_SECTION} failed: ${removed.stderr.trim()}`)
  return `removed    git config ${MERGE_SECTION}\n`
}

function readText(root: string, path: string): string | undefined {
  const absolute = join(root, path)
  return lexicalExists(absolute) ? readFileSync(absolute, 'utf8') : undefined
}

// Records the attribute line's provenance on the ledger and returns the transaction write, if any.
export function attributeInstallOperations(root: string, ledger: OwnershipLedger): { operations: Operation[]; output: string } {
  const current = readText(root, GITATTRIBUTES_TARGET)
  ledger.record(KIND_FILE, GITATTRIBUTES_TARGET, current === undefined ? ORIGIN_CREATED : ORIGIN_PREEXISTING)
  ledger.record(KIND_GITATTRIBUTES, PLAN_ATTRIBUTE_LINE, current !== undefined && containsLine(current, PLAN_ATTRIBUTE_LINE) ? ORIGIN_PREEXISTING : ORIGIN_CREATED)
  const next = ensureLines(current ?? '', [PLAN_ATTRIBUTE_LINE])
  if (next === current) return { operations: [], output: `current    ${GITATTRIBUTES_TARGET} (plan merge attribute present)\n` }
  if (current === undefined) {
    return {
      operations: [{ type: 'write', path: GITATTRIBUTES_TARGET, content: next, expectAbsent: true }],
      output: `installed  ${GITATTRIBUTES_TARGET} (+${PLAN_ATTRIBUTE_LINE})\n`,
    }
  }
  // Keep the consumer's bytes (a missing final newline included) so uninstall restores them exactly.
  const operations: Operation[] = []
  if (readOriginalAttributes(root) === undefined) {
    operations.push({ type: 'copy', source: GITATTRIBUTES_TARGET, destination: attributesOriginalPath(), expectAbsent: true })
  }
  operations.push({ type: 'write', path: GITATTRIBUTES_TARGET, content: next, expectedSha256: sha256(new TextEncoder().encode(current)) })
  return { operations, output: `updated    ${GITATTRIBUTES_TARGET} (+${PLAN_ATTRIBUTE_LINE})\n` }
}

function attributesOriginalPath(): string {
  return `${ORIGINAL_DIR}/${originalFileNames(GITATTRIBUTES_TARGET)[0]}`
}

function readOriginalAttributes(root: string): { path: string; bytes: Uint8Array } | undefined {
  for (const name of originalFileNames(GITATTRIBUTES_TARGET)) {
    const path = `${ORIGINAL_DIR}/${name}`
    const absolute = statePath(root, path)
    if (lexicalExists(absolute) && lstatSync(absolute).isFile()) return { path, bytes: readFileSync(absolute) }
  }
  return undefined
}

function dropLine(blob: string, line: string): string {
  const rows = blob.split('\n')
  const index = rows.findIndex((candidate) => candidate.trim() === line.trim())
  if (index >= 0) rows.splice(index, 1)
  const output = `${rows.join('\n').replace(/\n+$/, '')}\n`
  return output === '\n' ? '' : output
}

// Drops the attribute line zhrn added (and the file zhrn created, once empty); clears the ledger rows.
export function attributeUninstallOperations(root: string, ledger: OwnershipLedger): { operations: Operation[]; output: string } {
  if (!ledger.has(KIND_GITATTRIBUTES, PLAN_ATTRIBUTE_LINE)) return { operations: [], output: '' }
  const lineOrigin = ledger.get(KIND_GITATTRIBUTES, PLAN_ATTRIBUTE_LINE)
  const fileOrigin = ledger.get(KIND_FILE, GITATTRIBUTES_TARGET)
  ledger.remove(KIND_GITATTRIBUTES, PLAN_ATTRIBUTE_LINE)
  ledger.remove(KIND_FILE, GITATTRIBUTES_TARGET)
  const original = readOriginalAttributes(root)
  const operations: Operation[] = []
  if (original !== undefined) operations.push({ type: 'remove', path: original.path, expectedSha256: sha256(original.bytes) })
  const current = readText(root, GITATTRIBUTES_TARGET)
  if (current === undefined || lineOrigin !== ORIGIN_CREATED || !containsLine(current, PLAN_ATTRIBUTE_LINE)) return { operations, output: '' }
  const expectedSha256 = sha256(new TextEncoder().encode(current))
  const cleaned = dropLine(current, PLAN_ATTRIBUTE_LINE)
  if (cleaned.trim().length === 0 && fileOrigin === ORIGIN_CREATED) {
    operations.push({ type: 'remove', path: GITATTRIBUTES_TARGET, expectedSha256 })
    return { operations, output: `removed    ${GITATTRIBUTES_TARGET}\n` }
  }
  const originalText = original === undefined ? undefined : new TextDecoder().decode(original.bytes)
  const restoresOriginal = originalText !== undefined && (cleaned === originalText || cleaned === `${originalText}\n`)
  operations.push({ type: 'write', path: GITATTRIBUTES_TARGET, content: restoresOriginal ? (original as { bytes: Uint8Array }).bytes : cleaned, expectedSha256 })
  return { operations, output: `restored   ${GITATTRIBUTES_TARGET} (plan merge attribute removed${restoresOriginal ? '; pre-install original' : ''})\n` }
}
