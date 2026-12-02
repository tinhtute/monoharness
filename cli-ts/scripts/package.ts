import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dir, '..')
const entry = join(root, 'src', 'cli.ts')

function build(outfile: string): void {
  const result = spawnSync(process.execPath, [
    'build',
    entry,
    '--target',
    'bun',
    '--outfile',
    outfile,
    '--sourcemap=none',
  ], {
    cwd: root,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    throw new Error(`bun build failed\n${result.stdout}${result.stderr}`)
  }
}

function hashTree(path: string): string {
  const hash = createHash('sha256')
  const walk = (current: string): void => {
    for (const name of readdirSync(current).sort()) {
      const child = join(current, name)
      const stat = statSync(child)
      if (stat.isDirectory()) {
        hash.update(`dir:${name}\n`)
        walk(child)
      } else {
        hash.update(`file:${name}:${stat.size}\n`)
        hash.update(readFileSync(child))
      }
    }
  }
  walk(path)
  return hash.digest('hex')
}

const check = process.argv.includes('--check')

if (!check) {
  const outfile = join(root, 'dist', 'zharness.js')
  rmSync(join(root, 'dist'), { recursive: true, force: true })
  build(outfile)
  console.log(outfile)
  process.exit(0)
}

const first = mkdtempSync(join(tmpdir(), 'zharness-ts-package-a-'))
const second = mkdtempSync(join(tmpdir(), 'zharness-ts-package-b-'))
try {
  build(join(first, 'zharness.js'))
  build(join(second, 'zharness.js'))
  const firstHash = hashTree(first)
  const secondHash = hashTree(second)
  if (firstHash !== secondHash) {
    console.error(`package output is not deterministic: ${firstHash} != ${secondHash}`)
    process.exit(1)
  }
  console.log(`package output deterministic: ${firstHash}`)
} finally {
  rmSync(first, { recursive: true, force: true })
  rmSync(second, { recursive: true, force: true })
}
