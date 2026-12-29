// Only runtime, OS and explicitly supported package-cache settings reach child processes.
export function childEnvironment(source: NodeJS.ProcessEnv) {
  const runtimeNames = new Set([
    'PATH',
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'CI',
    'NO_COLOR',
    'FORCE_COLOR',
    'PNPM_HOME',
    'XDG_CACHE_HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
  ])
  return Object.fromEntries(
    Object.entries(source).filter(
      ([name]) =>
        runtimeNames.has(name) ||
        /^pnpm_config_(?:offline|store_dir|cache_dir|verify_deps_before_run|enable_global_virtual_store)$/i.test(
          name
        )
    )
  )
}

/** Generate a standalone replay that applies the same Japa result check as the harness. */
export function createRecipeReplay(appRoot: string, specCommand: string[]): string {
  return `import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { assertRecipeTestResult } from './test_result.ts'
${childEnvironment.toString()}
const inherited = childEnvironment(process.env)
const settings = JSON.parse(readFileSync(new URL('./test-environment.json', import.meta.url), 'utf8'))
const result = spawnSync('pnpm', ${JSON.stringify(specCommand)}, { cwd: ${JSON.stringify(appRoot)}, env: { ...inherited, ...settings }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
if (result.stdout) process.stdout.write(result.stdout)
if (result.stderr) process.stderr.write(result.stderr)
if (result.error) throw result.error
if (result.status !== 0) process.exitCode = result.status ?? 1
else assertRecipeTestResult(result.stdout ?? '')
`
}
