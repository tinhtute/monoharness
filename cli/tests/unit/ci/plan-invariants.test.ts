import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { removeTempDirs, tempDir } from '../../helpers/tmp'

afterAll(removeTempDirs)

const runner = resolve(import.meta.dir, '..', '..', '..', '..', 'scripts', 'ci', 'test-plan-invariants.sh')

// A throwaway checkout holding only the runner, a fixture table and one bun test file.
function checkout(rows: string[], deps = true): string {
  const root = tempDir('zhrn-invariants-')
  mkdirSync(join(root, 'scripts', 'ci'), { recursive: true })
  copyFileSync(runner, join(root, 'scripts', 'ci', 'test-plan-invariants.sh'))
  writeFileSync(join(root, 'scripts', 'ci', 'plan-invariants.tsv'), `id\tgroup\tstatement\tproof\twhere enforced after\n${rows.join('\n')}\n`)
  mkdirSync(join(root, 'cli', 'tests', 'unit', 'x'), { recursive: true })
  writeFileSync(join(root, 'cli', 'tests', 'unit', 'x', 'a.test.ts'),
    "import { expect, test } from 'bun:test'\ntest('real', () => { expect(1).toBe(1) })\ntest.skip('skipped', () => { expect(1).toBe(1) })\n")
  if (deps) {
    mkdirSync(join(root, 'cli', 'node_modules', 'typescript'), { recursive: true })
    writeFileSync(join(root, 'cli', 'node_modules', 'typescript', 'package.json'), '{}\n')
  }
  return root
}

function run(root: string) {
  return spawnSync('bash', [join(root, 'scripts', 'ci', 'test-plan-invariants.sh')], { cwd: root, encoding: 'utf8' })
}

const named = "cd cli && bun test tests/unit/x/a.test.ts -t 'real$'"

describe('test-plan-invariants.sh', () => {
  test('without cli/node_modules it refuses before any row, naming the install command', () => {
    const result = run(checkout([`G1\tA\tok\t${named}\tx`], false))
    expect(result.status).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('next: cd cli && bun install --frozen-lockfile')
  })

  test('a hollow proof, a compound proof with an unnamed bun test and a filter matching only a skipped test all fail', () => {
    const result = run(checkout([
      'G1\tA\thollow\ttrue\tx',
      `G2\tA\tcompound\t${named} && bun test tests/unit/x/a.test.ts\tx`,
      "G3\tA\tskipped\tcd cli && bun test tests/unit/x/a.test.ts -t 'skipped$'\tx",
      `G4\tA\tnamed\t${named}\tx`,
    ]))
    expect(result.stdout).toMatch(/^FAIL G1 \[A\]: .* unselective: hollow segment 'true'/m)
    expect(result.stdout).toMatch(/^FAIL G2 \[A\]: .* unselective: bun test without a -t filter/m)
    expect(result.stdout).toMatch(/^FAIL G3 \[A\]: .* ran no test/m)
    expect(result.stdout).toMatch(/^PASS G4 \[A\]: /m)
    expect(result.status).toBe(1)
  })
})
