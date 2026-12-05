import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { containsLine, ensureLines } from '../projection/documents'
import { sha256 } from '../projection/merge-policies'
import type { Operation } from '../transaction/plan'
import { KIND_FILE, ORIGIN_CREATED, ORIGIN_PREEXISTING, OwnershipLedger } from './ownership'
import { originalFileNames, ORIGINAL_DIR, TEMP_PREFIX, TOOL_NAME } from './paths'
import { statePath } from './legacy'

// Consumer wiring for `zhrn plan` (R9): five thin git hooks, one .gitattributes line and the
// merge driver in the repository's local git config. Hooks live outside the transaction root
// (worktrees and core.hooksPath move them): a marker line marks them, and ledger rows hold their hashes.

export const GITATTRIBUTES_TARGET = '.gitattributes'
// \`*\` never crosses \`/\` in .gitattributes, so \`.monows/plans/*.md\` would miss active/ and completed/.
export const PLAN_ATTRIBUTE_LINE = '.monows/plans/**/*.md merge=zhrn-plan'
export const KIND_GITATTRIBUTES = 'gitattributes'
// Ledger rows `hook <name> <sha256>`: the bytes zhrn last wrote to each hook slot.
export const KIND_HOOK = 'hook'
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
  // Set when core.hooksPath points outside both the work tree and the git directory.
  readonly sharedHooksPath?: string
  // With sharedHooksPath: the git dir's own hooks, where an earlier install may have written.
  readonly gitDirHooks?: string
}

// realpath of the longest existing prefix, so a hooks dir not created yet still compares.
function realish(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(realish(parent), basename(path))
  }
}

function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep)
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
  const hooksDir = isAbsolute(path) ? path : resolve(root, path)
  if (git(root, ['config', '--get', 'core.hooksPath']).status !== 0) return { hooksDir }
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (common.status !== 0) throw new ConsumerWiringError(`git rev-parse --git-common-dir failed: ${common.stderr.trim()}`)
  const commonDir = common.stdout.trim()
  const real = realish(hooksDir)
  if ([realish(root), realish(commonDir)].some((dir) => within(real, dir))) return { hooksDir }
  return { hooksDir, sharedHooksPath: real, gitDirHooks: join(commonDir, 'hooks') }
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
  return `${preamble(name)}# $1: the remote; stdin: <local ref> <local sha> <remote ref> <remote sha>, one line per pushed ref.
remote_name=$1
while read -r local_ref local_sha remote_ref remote_sha; do
  case "$local_sha" in *[!0]*) ;; *) continue ;; esac
  case "$remote_sha" in
    *[!0]*)
      # A remote tip this repository lacks (behind the remote, or --force) cannot be a range base.
      if ! git cat-file -e "$remote_sha^{commit}" </dev/null 2>/dev/null; then
        echo "refused: $remote_ref: the remote tip $remote_sha is not in this repository, so the pushed range cannot be guarded; next: git fetch $remote_name" >&2
        exit 1
      fi
      base="$remote_sha"
      ;;
    *)
      oldest=$(git rev-list --reverse "$local_sha" --not --remotes | head -n 1)
      [ -n "$oldest" ] || continue
      base=$(git rev-parse -q --verify "$oldest^") || base=${EMPTY_TREE}
      ;;
  esac
  if [ "$zhrn_ok" = 1 ]; then
    zhrn plan guard --range "$base..$local_sha" </dev/null || exit $?
  else
    if ! changed=$(git diff --name-only "$base" "$local_sha" -- .monows/plans/ </dev/null); then
      echo "refused: $remote_ref: git diff $base $local_sha failed, so plan changes cannot be checked; next: git fetch $remote_name" >&2
      exit 1
    fi
    if [ -n "$changed" ]; then refuse; fi
  fi
done
exit 0
`
}

export type HookHashes = ReadonlyMap<PlanHook, ReadonlySet<string>>

// The hashes zhrn recorded for each hook slot when it last wrote it: this root's ledger and,
// since linked worktrees share one hooks dir, the ledger of every other worktree of the repository.
export function recordedHookHashes(root: string, ledger: OwnershipLedger): HookHashes {
  const hashes = new Map<PlanHook, Set<string>>()
  const add = (from: OwnershipLedger): void => {
    for (const name of PLAN_HOOKS) {
      if (!from.has(KIND_HOOK, name)) continue
      const known = hashes.get(name) ?? new Set<string>()
      known.add(from.get(KIND_HOOK, name))
      hashes.set(name, known)
    }
  }
  add(ledger)
  const worktrees = git(root, ['worktree', 'list', '--porcelain'])
  if (worktrees.status === 0) {
    const self = realish(root)
    for (const line of worktrees.stdout.split('\n')) {
      if (!line.startsWith('worktree ')) continue
      const path = line.slice('worktree '.length)
      if (realish(path) === self) continue
      try {
        add(OwnershipLedger.load(path))
      } catch {
        // An unreadable sibling ledger only means fewer hooks are recognised as zhrn's.
      }
    }
  }
  return hashes
}

export function hasRecordedHooks(ledger: OwnershipLedger): boolean {
  return PLAN_HOOKS.some((name) => ledger.has(KIND_HOOK, name))
}

// Records the hash of every hook install is about to write.
export function recordHookHashes(ledger: OwnershipLedger): void {
  for (const name of PLAN_HOOKS) ledger.set(KIND_HOOK, name, sha256(new TextEncoder().encode(hookScript(name))))
}

export function forgetHookHashes(ledger: OwnershipLedger): void {
  for (const name of PLAN_HOOKS) ledger.remove(KIND_HOOK, name)
}

type HookState = 'absent' | 'foreign' | 'managed' | 'edited'

// managed: the bytes this zhrn writes, or the bytes zhrn recorded when it wrote the slot.
function hookState(name: PlanHook, content: string | undefined, recorded: HookHashes): HookState {
  if (content === undefined) return 'absent'
  if (!isZhrnHook(content)) return 'foreign'
  if (content === hookScript(name)) return 'managed'
  return recorded.get(name)?.has(sha256(new TextEncoder().encode(content))) === true ? 'managed' : 'edited'
}

// Hook slots that carry the marker but not this zhrn's bytes: an older template or an edited hook.
export function staleHooks(root: string, wiring: GitWiring, recorded: HookHashes): string[] {
  const stale: string[] = []
  for (const name of PLAN_HOOKS) {
    const path = join(wiring.hooksDir, name)
    const state = hookState(name, readHook(path), recorded)
    if (state === 'absent') stale.push(`missing  ${displayPath(root, path)} (plan hook)`)
    else if (state === 'foreign') stale.push(`foreign  ${displayPath(root, path)} (not written by ${TOOL_NAME})`)
    else if (state === 'edited') stale.push(`edited   ${displayPath(root, path)} (plan hook)`)
    else if (readHook(path) !== hookScript(name)) stale.push(`stale    ${displayPath(root, path)} (plan hook)`)
  }
  return stale
}

// Uninstall removes hooks where install wrote them: with a shared core.hooksPath (refused at
// install, so set later) that is the git dir's own hooks, never the shared dir.
export function uninstallWiring(wiring: GitWiring): GitWiring {
  return wiring.gitDirHooks === undefined ? wiring : { hooksDir: wiring.gitDirHooks }
}

function editedRefusal(root: string, path: string, verb: 'overwrites' | 'deletes', command: 'install' | 'uninstall'): ConsumerWiringError {
  const shown = displayPath(root, path)
  return new ConsumerWiringError(
    `refused: git hooks: ${shown} carries the zhrn marker but differs from the hook ${TOOL_NAME} wrote; ${TOOL_NAME} never ${verb} an edited hook; ` +
    `next: mv ${shown} ${shown}.edited, then rerun ${TOOL_NAME} ${command}`,
  )
}

// Refuse before any mutation when the hooks dir is shared with other repositories, a hook slot
// holds a hook zhrn did not write, or a hook zhrn wrote was edited since. Returns the recorded hashes.
export function assertNoForeignHooks(root: string, wiring: GitWiring): HookHashes {
  if (wiring.sharedHooksPath !== undefined) {
    throw new ConsumerWiringError(
      `refused: core.hooksPath: ${wiring.sharedHooksPath} is outside this repository, so plan hooks there would run in every repository that shares it; ` +
      `next: git config --local core.hooksPath "$(git rev-parse --path-format=absolute --git-common-dir)/hooks", then rerun ${TOOL_NAME} install`,
    )
  }
  const recorded = recordedHookHashes(root, OwnershipLedger.load(root))
  const states = PLAN_HOOKS.map((name) => ({ name, path: join(wiring.hooksDir, name), state: hookState(name, readHook(join(wiring.hooksDir, name)), recorded) }))
  const foreign = states.filter((hook) => hook.state === 'foreign').map((hook) => displayPath(root, hook.path))
  if (foreign.length > 0) {
    const one = foreign.length === 1
    const move = foreign.map((path) => `mv ${path} ${path}.pre-zhrn`).join(' && ')
    throw new ConsumerWiringError(
      `refused: git hooks: ${foreign.join(', ')} exist${one ? 's' : ''} and ${one ? 'was' : 'were'} not written by ${TOOL_NAME}; ` +
      `${TOOL_NAME} never overwrites or chains a foreign hook, and nothing after \`exec zhrn plan guard\` runs; ` +
      `next: ${move}, then rerun ${TOOL_NAME} install (the moved hook${one ? '' : 's'} no longer run${one ? 's' : ''})`,
    )
  }
  const edited = states.find((hook) => hook.state === 'edited')
  if (edited !== undefined) throw editedRefusal(root, edited.path, 'overwrites', 'install')
  return recorded
}

// Uninstall's pre-mutation check: an edited zhrn hook is never deleted.
export function assertHooksRemovable(root: string, wiring: GitWiring, recorded: HookHashes): void {
  for (const name of PLAN_HOOKS) {
    const path = join(wiring.hooksDir, name)
    if (hookState(name, readHook(path), recorded) === 'edited') throw editedRefusal(root, path, 'deletes', 'uninstall')
  }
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

export function writeHooks(root: string, wiring: GitWiring, recorded: HookHashes): string {
  let output = ''
  for (const name of PLAN_HOOKS) {
    const path = join(wiring.hooksDir, name)
    const content = hookScript(name)
    const current = readHook(path)
    const state = hookState(name, current, recorded)
    if (state === 'foreign' || state === 'edited') throw new ConsumerWiringError(`refused: git hooks: ${displayPath(root, path)} changed during install; next: rerun ${TOOL_NAME} install`)
    if (current === content && (lstatSync(path).mode & 0o111) !== 0) {
      output += `current    ${displayPath(root, path)} (plan hook)\n`
      continue
    }
    atomicWriteExecutable(path, content)
    output += `${current === undefined ? 'installed ' : 'updated   '} ${displayPath(root, path)} (plan hook)\n`
  }
  return output
}

export function removeHooks(root: string, wiring: GitWiring, recorded: HookHashes): string {
  let output = ''
  for (const name of PLAN_HOOKS) {
    const path = join(wiring.hooksDir, name)
    const current = readHook(path)
    const state = hookState(name, current, recorded)
    if (state === 'absent') continue
    if (state === 'foreign') {
      output += `KEPT      ${displayPath(root, path)} (not written by ${TOOL_NAME})\n`
      continue
    }
    if (state === 'edited') throw editedRefusal(root, path, 'deletes', 'uninstall')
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
  // Unchanged since install (current is what install made of the original): the original bytes, blank lines and all.
  const restoresOriginal = originalText !== undefined &&
    (current === ensureLines(originalText, [PLAN_ATTRIBUTE_LINE]) || cleaned === originalText || cleaned === `${originalText}\n`)
  operations.push({ type: 'write', path: GITATTRIBUTES_TARGET, content: restoresOriginal ? (original as { bytes: Uint8Array }).bytes : cleaned, expectedSha256 })
  return { operations, output: `restored   ${GITATTRIBUTES_TARGET} (plan merge attribute removed${restoresOriginal ? '; pre-install original' : ''})\n` }
}
