import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dir, '..')
const entry = join(root, 'src', 'cli.ts')
const outputRoot = join(root, 'dist-release')

const targets = {
  darwin_arm64: 'bun-darwin-arm64',
  linux_amd64: 'bun-linux-x64',
  linux_arm64: 'bun-linux-arm64',
} as const

type Asset = keyof typeof targets

function run(command: string, args: string[], cwd = root, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(command, args, { cwd, encoding: 'utf8', env })
}

function requireOk(result: ReturnType<typeof run>, label: string): void {
  if (result.status !== 0) {
    throw new Error(`${label} failed\n${result.stdout}${result.stderr}`)
  }
}

function optionValue(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const version = optionValue('--version') ?? process.env.ZHARNESS_VERSION ?? '0.0.0-dev'
const smoke = process.argv.includes('--smoke')
const only = optionValue('--target') as Asset | undefined
if (only !== undefined && !(only in targets)) {
  throw new Error(`unknown target '${only}'; expected one of ${Object.keys(targets).join(', ')}`)
}

function build(asset: Asset): string {
  const binaryDir = join(outputRoot, asset)
  mkdirSync(binaryDir, { recursive: true })
  const outfile = join(binaryDir, 'zharness')
  rmSync(outfile, { force: true })
  const result = run(process.execPath, [
    'build',
    entry,
    '--compile',
    '--target',
    targets[asset],
    '--outfile',
    outfile,
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    '--define',
    `process.env.ZHARNESS_VERSION=${JSON.stringify(version)}`,
  ])
  requireOk(result, `build ${asset}`)

  const archive = join(outputRoot, `zharness_${asset}.tar.gz`)
  rmSync(archive, { force: true })
  requireOk(run('tar', ['-czf', archive, '-C', binaryDir, 'zharness']), `package ${asset}`)
  return archive
}

function smokeLinux(binary: string): void {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    console.log('smoke skipped: linux_amd64 binary smoke requires linux/x64')
    return
  }

  const versionResult = run(binary, ['--version'])
  requireOk(versionResult, 'binary --version')
  if (versionResult.stdout !== `zharness version ${version}\n`) {
    throw new Error(`unexpected binary version: ${JSON.stringify(versionResult.stdout)}`)
  }

  const fileResult = run('file', [binary])
  requireOk(fileResult, 'file(1)')
  if (!fileResult.stdout.includes('ELF 64-bit LSB executable')) {
    throw new Error(`unexpected linux binary format: ${fileResult.stdout}`)
  }

  const repo = mkdtempSync(join(tmpdir(), 'zharness-ts-release-smoke-'))
  const config = mkdtempSync(join(tmpdir(), 'zharness-ts-release-config-'))
  try {
    writeFileSync(join(repo, '.env'), `ZHARNESS_VERSION=poisoned\nXDG_CONFIG_HOME=/poisoned\n`)
    writeFileSync(join(repo, 'bunfig.toml'), 'this is not valid toml ===\n')
    const env = { PATH: '/definitely/not/in/path', XDG_CONFIG_HOME: config, HOME: config }
    for (const args of [
      ['install', '--root', repo],
      ['update', '--root', repo],
      ['update', '--root', repo, '--check'],
      ['uninstall', '--root', repo],
    ]) {
      const result = run(binary, args, repo, env)
      requireOk(result, `binary ${args.join(' ')}`)
    }
    if (existsSync(join(repo, '.monows', 'WORKFLOW.md'))) {
      throw new Error('smoke uninstall left WORKFLOW.md behind')
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(config, { recursive: true, force: true })
  }
}

rmSync(outputRoot, { recursive: true, force: true })
mkdirSync(outputRoot, { recursive: true })
const selected = (only === undefined ? Object.keys(targets) : [only]) as Asset[]
for (const asset of selected) {
  const archive = build(asset)
  const binary = join(outputRoot, asset, 'zharness')
  const size = statSync(archive).size
  console.log(`${asset}: ${archive} (${size} bytes)`)
  if (smoke && asset === 'linux_amd64') smokeLinux(binary)
}
if (smoke) console.log('release smoke passed')
