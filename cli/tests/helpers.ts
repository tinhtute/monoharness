import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A parent git process (a pre-commit hook sets GIT_INDEX_FILE) exports GIT_* variables
// that would point fixture git calls at the host repository; children get none of them.
export function testEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return { ...env, ...extra }
}

const created: string[] = []

export function tempDir(prefix: string): string {
  // realpath: macOS tmpdir() is /var/folders/..., a symlink to /private/var; tests compare paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  created.push(dir)
  return dir
}

// Tests may leave directories unreadable (mode 000); restore owner access so rmSync can descend.
function makeRemovable(path: string): void {
  if (!lstatSync(path).isDirectory()) return
  chmodSync(path, 0o700)
  for (const name of readdirSync(path)) makeRemovable(join(path, name))
}

export function removeTempDirs(): void {
  for (const dir of created.splice(0)) {
    try {
      makeRemovable(dir)
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
}
