import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
