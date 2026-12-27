#!/usr/bin/env node
// Run a committed recipe against the pinned official starter, retaining reproducible evidence.
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const option = (name: string, fallback?: string) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const recipe = option('recipe') ?? ''
const database = option('database', 'sqlite')
const candidateInput = option('candidate-tarball', process.env.CANDIDATE_TARBALL)
const candidateRevision = option('candidate-revision', process.env.CANDIDATE_REVISION)
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Node 24 is required')
const recipeKits: Record<string, string> = {
  'api-password-reset': 'api',
  'invitations-existing-app': 'api',
  'inertia-react-password-reset': 'inertia-react',
  'inertia-vue-password-reset': 'inertia-vue',
  'hypermedia-password-reset': 'hypermedia',
}
const kit = Object.hasOwn(recipeKits, recipe) ? recipeKits[recipe] : undefined
const browserRecipe = kit === 'inertia-react' || kit === 'inertia-vue' || kit === 'hypermedia'
if (!kit) throw new Error(`Unknown recipe: ${recipe}`)
if (database !== 'sqlite') throw new Error('This recipe currently supports --database=sqlite only')
if (Boolean(candidateInput) !== Boolean(candidateRevision)) {
  throw new Error('--candidate-tarball and --candidate-revision must be supplied together')
}
const patch = join(root, 'docs/recipes/patches', `${recipe}.patch`)
const recipeName = recipe.replaceAll('-', '_')
const spec = join(root, `examples/${kit}/tests/recipes`, `${recipeName}.spec.ts`)
const helper =
  recipe === 'api-password-reset'
    ? undefined
    : join(root, `examples/${kit}/tests/helpers`, `recipes_${recipeName}.ts`)
// Validate the committed inputs before downloading or creating anything.
let patchText
try {
  patchText = await readFile(patch, 'utf8')
  await readFile(spec)
  if (helper) await readFile(helper)
} catch (error) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
    throw new Error(
      `Recipe ${recipe} is unavailable in this checkout: missing patch, acceptance spec or test helper`
    )
  throw error
}
for (const entry of patchText.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)) {
  if (
    /^(?:node_modules\/|build\/|\.adonisjs\/|vendor\/|database\/schema\.ts$)/.test(entry[2]) ||
    /^database\/migrations\/.*_account_kit_/.test(entry[2]) ||
    /\.(?:tgz|tar(?:\.gz)?)$/.test(entry[2]) ||
    /(?:^|\/)(?:pnpm-lock\.yaml|package\.json)$/.test(entry[2])
  ) {
    throw new Error(`Recipe patch contains a generated or dependency file: ${entry[2]}`)
  }
}
const retained = await mkdtemp(join(tmpdir(), 'account-kit-recipe-'))
const appRoot = join(retained, 'app')
const specCommand = ['test', `--files=${recipeName}.spec.ts`]
const browserBootstrapPath = join(appRoot, 'tests/bootstrap.ts')
// The pinned starters own their test bootstrap and do not inherit the example hooks.
const withExecutionGuard = (source: string) => `${source}
runnerHooks.teardown.push((runner) => {
  const { passed, failed, regression, skipped, todo } = runner.getSummary().aggregates
  if (passed + failed + regression === 0 || skipped > 0 || todo > 0) {
    console.error('Recipe tests must execute without skips or pending cases', runner.getSummary().aggregates)
    process.exitCode = 1
  }
})
`

const vueBrowserBootstrap = (source: string) => {
  if (source.includes("from '@japa/browser-client'")) return source
  const pluginImports = `import { browserClient } from '@japa/browser-client'
import { authBrowserClient } from '@adonisjs/auth/plugins/browser_client'
import { sessionBrowserClient } from '@adonisjs/session/plugins/browser_client'
`
  const importsAnchor = "import testUtils from '@adonisjs/core/services/test_utils'\n"
  const pluginsAnchor =
    "export const plugins: Config['plugins'] = [assert(), pluginAdonisJS(app), dbAssertions(app)]"
  if (!source.includes(importsAnchor) || !source.includes(pluginsAnchor)) {
    throw new Error('Pinned Vue starter test bootstrap no longer matches the browser-client setup')
  }
  return source.replace(importsAnchor, `${importsAnchor}${pluginImports}`).replace(
    pluginsAnchor,
    `export const plugins: Config['plugins'] = [
  assert(),
  pluginAdonisJS(app),
  dbAssertions(app),
  browserClient({ runInSuites: ['browser'] }),
  sessionBrowserClient(app),
  authBrowserClient(app),
]`
  )
}
const evidence: {
  recipe: string
  database: string | undefined
  runtime: string
  starterRevision: string
  scaffolderVersion: string
  notificationMode: string
  commands: {
    command: string
    args: string[]
    cwd: string
    exitCode: number | null
    output: string
  }[]
  status: string
  retainedScaffold: string
  specCommand: string
  error?: string
  sourceRevision?: string
  sourceChanges?: string
  packageManager?: string
  candidateRevision?: string
  candidateTarball?: string
  candidateSha256?: string
  baselineInitialization?: string
  starterCommit?: string
  starterDependencies?: unknown
  starterLockSha256?: string
  databasePath?: string
  generatedInventory?: string
  patchBaseline?: string
  routes?: string
  adonisJsVersion?: string
  databaseVersion?: string
} = {
  recipe,
  database,
  runtime: process.versions.node,
  starterRevision: '46d235932e3eb6472a16b740fa0b47b5f69fc6fc',
  scaffolderVersion: '3.4.0',
  notificationMode: 'local in-process callback capture',
  commands: [],
  status: 'running',
  retainedScaffold: appRoot,
  specCommand: `pnpm ${specCommand.join(' ')}`,
}
const listener = createServer()
try {
  await new Promise<void>((resolvePromise, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolvePromise)
  })
} catch (error) {
  evidence.status = 'failed'
  evidence.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
  await writeFile(join(retained, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(`Evidence: ${join(retained, 'evidence.json')}`)
  console.log(`Retained scaffold: ${appRoot}`)
  throw error
}
const address = listener.address()
if (!address || typeof address === 'string') throw new Error('Expected loopback port')
const port = String(address.port)
await new Promise<void>((resolvePromise) => listener.close(() => resolvePromise()))
// Only runtime, OS and explicitly supported package-cache settings reach child processes.
function childEnvironment(source: NodeJS.ProcessEnv) {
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
const inheritedEnv = childEnvironment(process.env)
const testEnvironment = {
  NODE_ENV: 'test',
  TZ: 'UTC',
  HOST: '127.0.0.1',
  PORT: port,
  LOG_LEVEL: 'silent',
  APP_URL: `http://127.0.0.1:${port}`,
  APP_KEY: randomBytes(32).toString('hex'),
  SESSION_DRIVER: browserRecipe ? 'cookie' : 'memory',
  LIMITER_STORE: 'memory',
  DB_CONNECTION: 'sqlite',
  PATH: process.env.PATH,
  pnpm_config_enable_global_virtual_store: 'false',
}
const env = { ...inheritedEnv, ...testEnvironment }
const rerunPath = join(retained, 'rerun.ts')
await writeFile(join(retained, 'test-environment.json'), JSON.stringify(testEnvironment), {
  mode: 0o600,
})
await writeFile(
  rerunPath,
  `import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
${childEnvironment.toString()}
const inherited = childEnvironment(process.env)
const settings = JSON.parse(readFileSync(new URL('./test-environment.json', import.meta.url), 'utf8'))
const result = spawnSync('pnpm', ${JSON.stringify(specCommand)}, { cwd: ${JSON.stringify(appRoot)}, env: { ...inherited, ...settings }, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
`
)
evidence.specCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(rerunPath)}`
function run(command: string, args: string[], cwd = appRoot) {
  console.log(`> ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  evidence.commands.push({
    command,
    args,
    cwd,
    exitCode: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  })
  if (result.error || result.status !== 0)
    throw new Error(
      result.error?.message ?? `${command} failed: ${result.stderr}\n${result.stdout}`
    )
  return result.stdout
}
function commitFixture(message: string) {
  run('git', [
    '-c',
    'user.name=Recipe fixture',
    '-c',
    'user.email=recipe@example.test',
    'commit',
    '-m',
    message,
  ])
}
const digest = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')

try {
  evidence.sourceRevision = run('git', ['rev-parse', 'HEAD'], root).trim()
  evidence.sourceChanges = run('git', ['status', '--short'], root).trim()
  evidence.packageManager = run('pnpm', ['--version'], root).trim()
  let candidate = candidateInput && resolve(candidateInput)
  if (!candidate) {
    run('pnpm', ['--config.verify-deps-before-run=false', 'build'], root)
    const destination = join(retained, 'candidate')
    await mkdir(destination)
    run(
      'pnpm',
      ['--config.verify-deps-before-run=false', 'pack', '--pack-destination', destination],
      root
    )
    const archives = await readdir(destination).then((files) =>
      files.filter((name) => name.endsWith('.tgz'))
    )
    if (archives.length !== 1) throw new Error('Expected exactly one development archive')
    candidate = join(destination, archives[0])
  }
  evidence.candidateRevision = candidateRevision ?? evidence.sourceRevision
  evidence.candidateTarball = candidate
  evidence.candidateSha256 = await digest(candidate)
  run(
    'pnpm',
    [
      'create',
      'adonisjs@3.4.0',
      appRoot,
      `--kit=github:adonisjs/starter-kits/${kit}#${evidence.starterRevision}`,
      '--pkg=pnpm',
    ],
    retained
  )
  // The pinned creator leaves repository initialisation to the application owner.
  run('git', ['init'])
  evidence.baselineInitialization = 'manual git init after pinned starter creation'
  run('git', ['add', '-A'])
  commitFixture('starter')
  evidence.starterCommit = run('git', ['rev-parse', 'HEAD']).trim()
  evidence.starterDependencies = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8'))
  evidence.starterLockSha256 = await digest(join(appRoot, 'pnpm-lock.yaml'))
  // This pinned starter hardcodes SQLite and app.tmpPath('db.sqlite3'); reject drift
  // before invoking migrations rather than trusting database environment aliases.
  const databaseConfig = await readFile(join(appRoot, 'config/database.ts'), 'utf8')
  if (
    !/connection:\s*'sqlite'/.test(databaseConfig) ||
    !/filename:\s*app\.tmpPath\('db\.sqlite3'\)/.test(databaseConfig)
  ) {
    throw new Error(`Pinned ${kit} starter must use SQLite at app.tmpPath('db.sqlite3')`)
  }
  evidence.databasePath = join(appRoot, 'tmp/db.sqlite3')

  // P1 proves the application's original login before Account Kit is installed.
  run('pnpm', ['exec', 'node', 'ace', 'migration:run', '--force'])
  const baselineSpec = join(
    appRoot,
    browserRecipe
      ? 'tests/browser/recipe_starter_login.spec.ts'
      : 'tests/functional/recipe_starter_login.spec.ts'
  )
  await mkdir(dirname(baselineSpec), { recursive: true })
  await writeFile(
    baselineSpec,
    browserRecipe
      ? `import { test } from '@japa/runner'
import User from '#models/user'
test('original starter login reaches its protected dashboard', async ({ visit, assert }) => {
  await User.create({ fullName: 'Starter Owner', email: 'starter@example.test', password: 'OriginalPass123!' })
  const page = await visit('/login')
  await page.getByLabel('Email', { exact: true }).fill('starter@example.test')
  await page.getByLabel('Password', { exact: true }).fill('OriginalPass123!')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL('**/dashboard')
  assert.equal((await page.goto('/dashboard'))?.status(), 200)
})
`
      : `import { test } from '@japa/runner'
import User from '#models/user'
test('original starter login reaches its protected profile', async ({ client, assert }) => {
  const user = await User.create({ fullName: 'Starter Owner', email: 'starter@example.test', password: 'OriginalPass123!' })
  const login = await client.post('/api/v1/auth/login').json({ email: user.email, password: 'OriginalPass123!' })
  assert.equal(login.status(), 200)
  const token = login.body().data.token
  assert.isString(token)
  const profile = await client.get('/api/v1/account/profile').bearerToken(token)
  assert.equal(profile.status(), 200)
})
`
  )
  const originalBootstrap = await readFile(browserBootstrapPath, 'utf8')
  await writeFile(
    browserBootstrapPath,
    withExecutionGuard(
      kit === 'inertia-vue' ? vueBrowserBootstrap(originalBootstrap) : originalBootstrap
    )
  )
  // A fresh starter can need a newer browser build than the local Playwright cache holds.
  if (browserRecipe) run('pnpm', ['exec', 'playwright', 'install', 'chromium-headless-shell'])
  try {
    if (browserRecipe) run('pnpm', ['build'])
    run('pnpm', ['test', '--files=recipe_starter_login.spec.ts'])
  } finally {
    await writeFile(browserBootstrapPath, originalBootstrap)
  }
  await rm(baselineSpec)
  run('pnpm', ['add', candidate, '@adonisjs/limiter@^3.0.0'])
  // Limiter's configurator supports database/redis; tests select its runtime memory store.
  run('pnpm', ['exec', 'node', 'ace', 'configure', '@adonisjs/limiter', '--store=database'])
  run('pnpm', ['exec', 'node', 'ace', 'configure', '@kevinjohn/adonisjs-account-kit'])
  evidence.generatedInventory = run('git', ['status', '--porcelain'])
  run('git', ['add', '-A'])
  commitFixture('Configure account dependencies')
  evidence.patchBaseline = run('git', ['rev-parse', 'HEAD']).trim()
  run('git', ['apply', '--check', patch])
  run('git', ['apply', patch])
  const suiteDirectory = join(appRoot, 'tests', browserRecipe ? 'browser' : 'functional')
  await mkdir(suiteDirectory, { recursive: true })
  await copyFile(spec, join(suiteDirectory, `${recipeName}.spec.ts`))
  if (helper) {
    const helperDirectory = join(appRoot, 'tests/helpers')
    await mkdir(helperDirectory, { recursive: true })
    await copyFile(helper, join(helperDirectory, `recipes_${recipeName}.ts`))
  }
  if (browserRecipe) {
    testEnvironment.SESSION_DRIVER = 'database'
    env.SESSION_DRIVER = 'database'
    await writeFile(join(retained, 'test-environment.json'), JSON.stringify(testEnvironment), {
      mode: 0o600,
    })
    if (kit === 'inertia-vue') {
      const bootstrap = await readFile(browserBootstrapPath, 'utf8')
      await writeFile(browserBootstrapPath, vueBrowserBootstrap(bootstrap))
    }
  } else {
    run('pnpm', ['add', '-D', '@japa/api-client@^3.2.1'])
  }
  // Edge loads its generated controller registry while evaluating routes during migration setup.
  if (kit === 'hypermedia') run('pnpm', ['exec', 'node', 'ace', 'codegen'])
  run('pnpm', ['exec', 'node', 'ace', 'migration:run', '--force'])
  if (browserRecipe) {
    // Build indexes pages/controllers, but it does not regenerate the typed client route
    // registry. New Inertia Forms need that registry before their pages can render.
    if (kit !== 'hypermedia') run('pnpm', ['exec', 'node', 'ace', 'codegen'])
    run('pnpm', ['build'])
  }
  const routes = run('pnpm', ['exec', 'node', 'ace', 'list:routes'])
  evidence.routes = routes
  if (recipe === 'api-password-reset') {
    const mounted = routes.split('\n').filter((line) => line.includes('/account-kit/'))
    if (
      mounted.length !== 3 ||
      mounted.some((line) => !line.includes('/account-kit/auth/password-reset'))
    ) {
      throw new Error('Expected only the three password-reset routes beneath /account-kit')
    }
  }
  await writeFile(
    browserBootstrapPath,
    withExecutionGuard(await readFile(browserBootstrapPath, 'utf8'))
  )
  run('pnpm', specCommand)
  evidence.adonisJsVersion = JSON.parse(
    await readFile(join(appRoot, 'node_modules/@adonisjs/core/package.json'), 'utf8')
  ).version
  const require = createRequire(join(appRoot, 'package.json'))
  const Database = require('better-sqlite3')
  const connection = new Database(':memory:')
  evidence.databaseVersion = connection.prepare('select sqlite_version() as version').get().version
  connection.close()
  if ((await digest(candidate)) !== evidence.candidateSha256)
    throw new Error('Candidate archive changed during verification')
  evidence.status = 'passed'
} catch (error) {
  evidence.status = 'failed'
  evidence.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
  throw error
} finally {
  await writeFile(join(retained, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(JSON.stringify({ ...evidence, commands: undefined }, null, 2))
  console.log(`Evidence: ${join(retained, 'evidence.json')}`)
  console.log(`Retained scaffold: ${appRoot}`)
  console.log(`Spec command: ${evidence.specCommand}`)
  console.log(
    browserRecipe
      ? 'Limits: SQLite, Chromium browser journey and local notification capture; no recipient delivery or PostgreSQL coverage.'
      : 'Limits: SQLite and local notification capture; no recipient delivery or browser coverage.'
  )
}
