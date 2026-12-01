// Keeps the git-install build current and leaves stdout available for `pnpm pack --json`.
import { spawnSync } from 'node:child_process'
import { createHash, type Hash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const completionMarker = new URL('../build/.prepare-complete', import.meta.url)
const buildInputs = [
  'index.ts',
  'configure.ts',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'bin/prepare.ts',
  'commands',
  'providers',
  'services',
  'src',
  'stubs',
]

function hashInput(hash: Hash, path: string): void {
  const absolute = join(root, path)
  const entry = statSync(absolute, { throwIfNoEntry: false })
  if (entry?.isDirectory()) {
    for (const name of readdirSync(absolute).sort()) hashInput(hash, join(path, name))
  } else if (entry?.isFile()) {
    const contents = readFileSync(absolute)
    hash.update(JSON.stringify([path, contents.length])).update(contents)
  }
}

const hash = createHash('sha256')
for (const path of buildInputs) hashInput(hash, path)
const digest = hash.digest('hex')
if (existsSync(completionMarker) && readFileSync(completionMarker, 'utf8') === digest) {
  console.error('[prepare] build/ present, nothing to compile')
} else {
  rmSync(completionMarker, { force: true })
  // Pre and post scripts are off: lint stays a check, and templates are copied explicitly.
  for (const script of ['compile', 'copy:templates']) {
    console.error(`[prepare] pnpm ${script}`)
    const result = spawnSync('pnpm', ['--config.enable-pre-post-scripts=false', 'run', script], {
      cwd: root,
      stdio: ['ignore', process.stderr, 'inherit'],
    })
    // pnpm missing from PATH (an npm or yarn install) leaves no exit status; say why.
    if (result.error) console.error(`[prepare] ${result.error.message}`)
    if (result.status !== 0) process.exit(result.status ?? 1)
  }

  writeFileSync(completionMarker, digest)
}
