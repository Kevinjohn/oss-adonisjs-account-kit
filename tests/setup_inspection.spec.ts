import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { environmentOverrides } from '../commands/environment_overrides.ts'
import { inspectSetup } from '../src/setup/inspect.ts'
import { buildDefaultSetupChoices } from '../src/setup/defaults.ts'
import { planSetup } from './helpers/plan_setup.ts'
import {
  resolveSelectedEnvironment,
  resolveSelectedEnvironmentValue,
} from '../src/setup/selected_environment.ts'
import { fixture, registerSetupTeardown } from './helpers/setup.ts'

async function applicationRoot() {
  const root = await mkdtemp(join(tmpdir(), 'account-setup-inspect-'))
  await mkdir(join(root, 'config'))
  await writeFile(join(root, 'package.json'), '{}')
  return root
}

test('commented guards and models do not become setup prerequisites', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    const authPath = join(root, 'config/auth.ts')
    await writeFile(
      authPath,
      [
        '/* web: sessionGuard({ provider: sessionUserProvider({ model: () => import("#models/ghost") }) }) */',
        '// api: tokensGuard({ provider: tokensUserProvider({ model: () => import("#models/ghost") }) })',
        'export default { guards: {} }',
      ].join('\n')
    )
    const commented = await inspectSetup(root)
    assert.deepEqual(commented.guards, [])
    assert.deepEqual(commented.guardModels, {})

    await writeFile(
      authPath,
      [
        "import { defineConfig } from '@adonisjs/auth'",
        "import { sessionGuard, sessionUserProvider } from '@adonisjs/auth/session'",
        "import { tokensGuard, tokensUserProvider } from '@adonisjs/auth/access_tokens'",
        'export default defineConfig({ guards: {',
        '  web: sessionGuard({ provider: sessionUserProvider({ model: () => import("#models/user") }) }),',
        '  api: tokensGuard({ provider: tokensUserProvider({ model: () => import("#models/user") }) }),',
        '} })',
      ].join('\n')
    )
    const live = await inspectSetup(root)
    assert.deepEqual(live.guardStrategies, { web: 'session', api: 'access_tokens' })
    assert.deepEqual(live.guardModels, { web: '#models/user', api: '#models/user' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('changed and ambiguous exported config cannot certify guards or database', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    const auth = join(root, 'config/auth.ts')
    await writeFile(
      auth,
      "import { defineConfig } from '@adonisjs/auth'\nimport { sessionGuard } from '@adonisjs/auth/session'\nconst config = defineConfig({ guards: { web: sessionGuard({}) } })\nconfig.guards = {}\nexport default config"
    )
    const mutatedAuth = await inspectSetup(root)
    assert.deepEqual(mutatedAuth.guardStrategies, {})
    await writeFile(
      auth,
      "import { defineConfig } from '@adonisjs/auth'\nimport { sessionGuard } from '@adonisjs/auth/session'\nexport default defineConfig({ guards: { web: sessionGuard({}), ['web']: null } })"
    )
    const ambiguousAuth = await inspectSetup(root)
    assert.deepEqual(ambiguousAuth.guardStrategies, {})
    const database = join(root, 'config/database.ts')
    await writeFile(
      database,
      "import { defineConfig } from '@adonisjs/lucid'\nconst config = defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3' } } })\nconfig.connection = 'mysql'\nexport default config"
    )
    const mutatedDatabase = await inspectSetup(root)
    assert.equal(mutatedDatabase.database, 'unknown')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mutated environment getter cannot certify database fallback', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nenv.get = () => 'mysql'\nexport default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: { sqlite: { client: 'better-sqlite3' }, mysql: { client: 'mysql2' } } })"
    )
    const state = await inspectSetup(root)
    assert.equal(state.database, 'unknown')
    const plan = await planSetup(buildDefaultSetupChoices(), state)
    assert.isTrue(
      plan.diagnostics.some(
        ({ field, severity }) => field === 'database.client' && severity === 'error'
      )
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('additional executable environment imports invalidate database selection', async ({
  assert,
}) => {
  const root = await applicationRoot()
  const previous = process.env.DB_CONNECTION
  try {
    delete process.env.DB_CONNECTION
    const database = join(root, 'config/database.ts')
    await writeFile(
      database,
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nimport * as envModule from '#start/env'\nenvModule.default.get = () => 'mysql'\nexport default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: { sqlite: { client: 'better-sqlite3' }, mysql: { client: 'mysql2' } } })"
    )
    const namespaceAlias = await inspectSetup(root, { env: process.env })
    assert.equal(namespaceAlias.database, 'unknown')
    await writeFile(
      database,
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nimport { default as alternative } from '#start/env'\nalternative.get = () => 'mysql'\nexport default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: { sqlite: { client: 'better-sqlite3' }, mysql: { client: 'mysql2' } } })"
    )
    const namedAlias = await inspectSetup(root, { env: process.env })
    assert.equal(namedAlias.database, 'unknown')
    await writeFile(
      database,
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nimport type * as EnvTypes from '#start/env'\nexport default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: { sqlite: { client: 'better-sqlite3' } } })"
    )
    const typeOnly = await inspectSetup(root, { env: process.env })
    assert.equal(typeOnly.database, 'sqlite')
  } finally {
    if (previous === undefined) delete process.env.DB_CONNECTION
    else process.env.DB_CONNECTION = previous
    await rm(root, { recursive: true, force: true })
  }
})

test('quoted and template examples cannot invent guards or models', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    await writeFile(
      join(root, 'config/auth.ts'),
      [
        "import { defineConfig } from '@adonisjs/auth'",
        "import { sessionGuard, sessionUserProvider } from '@adonisjs/auth/session'",
        "import { tokensGuard, tokensUserProvider } from '@adonisjs/auth/access_tokens'",
        'const example = `guards: { ghost: tokensGuard({ provider: tokensUserProvider({ model: () => import("#models/ghost") }) }) }`',
        'const quoted = "api: tokensGuard({ provider: tokensUserProvider({ model: () => import(\\\"#models/ghost\\\") }) })"',
        'export default defineConfig({ guards: { "web": sessionGuard({ provider: sessionUserProvider({ model: () => import("#models/user") }) }) } })',
      ].join('\n')
    )
    const state = await inspectSetup(root)
    assert.deepEqual(state.guardStrategies, { web: 'session' })
    assert.deepEqual(state.guardModels, { web: '#models/user' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('route inventory applies literal group prefixes and skips unknown ones', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    await mkdir(join(root, 'start'))
    await writeFile(
      join(root, 'start/routes.ts'),
      [
        "import router from '@adonisjs/core/services/router'",
        'router',
        '  .group(() => {',
        "    router.post('/auth/login', handler)",
        "    router.group(() => { router.get('/', handler) }).prefix('/inner/')",
        '  })',
        "  .prefix('/api/v1')",
        '  .use(middleware.auth())',
        "router.group(() => { router.get('/hidden', handler) }).prefix(dynamic)",
      ].join('\n')
    )
    const state = await inspectSetup(root)
    assert.deepEqual(state.routeDefinitions, [
      { method: 'POST', path: '/api/v1/auth/login' },
      { method: 'GET', path: '/api/v1/inner' },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('route inventory reads actual router calls, not quoted examples', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    await mkdir(join(root, 'start'))
    await writeFile(
      join(root, 'start/routes.ts'),
      [
        "import router from '@adonisjs/core/services/router'",
        'const quoted = "router.post(\\\"/account/auth/login\\\", handler)"',
        'const template = `router.get("/account/auth/signup", handler)`',
        "router.patch('/application/profile', handler)",
      ].join('\n')
    )
    const state = await inspectSetup(root)
    assert.deepEqual(state.routeDefinitions, [{ method: 'PATCH', path: '/application/profile' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('quoted database examples cannot override the executable connection', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    await writeFile(
      join(root, 'config/database.ts'),
      [
        "import { defineConfig } from '@adonisjs/lucid'",
        'const example = `connection: "sqlite", connections: { sqlite: { client: "better-sqlite3" } }`',
        'const quoted = "client: \\\"better-sqlite3\\\""',
        'export default defineConfig({ connection: "mssql", connections: { mssql: { client: "mssql" }, sqlite: { client: "better-sqlite3" } } })',
      ].join('\n')
    )
    const unsupported = await inspectSetup(root)
    assert.equal(unsupported.database, 'unsupported')
    await writeFile(
      join(root, 'config/database.ts'),
      'import { defineConfig } from \'@adonisjs/lucid\'\nexport default defineConfig({ connection: "sqlite", connections: { "sqlite": { client: "better-sqlite3" } } })'
    )
    const sqlite = await inspectSetup(root)
    assert.equal(sqlite.database, 'sqlite')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('guard metadata must belong to the exported config and imported factories', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    await writeFile(
      join(root, 'config/auth.ts'),
      [
        "import { defineConfig as defineAuth } from '@adonisjs/auth'",
        "import { sessionGuard as session, sessionUserProvider as sessionProvider } from '@adonisjs/auth/session'",
        "import { tokensGuard, tokensUserProvider } from '@adonisjs/auth/access_tokens'",
        'const decoy = { guards: { ghost: tokensGuard({ provider: tokensUserProvider({ model: () => import("#models/ghost") }) }) } }',
        'const authConfig = defineAuth({ guards: { web: session({ provider: sessionProvider({ model: () => import("#models/user") }) }) } })',
        'export default authConfig',
      ].join('\n')
    )
    const state = await inspectSetup(root)
    assert.deepEqual(state.guardStrategies, { web: 'session' })
    assert.deepEqual(state.guardModels, { web: '#models/user' })
    await writeFile(
      join(root, 'config/auth.ts'),
      'const fake = () => null\nexport default fake({ guards: { web: sessionGuard({}) } })'
    )
    const unsupported = await inspectSetup(root)
    assert.deepEqual(unsupported.guardStrategies, {})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('database selection uses explicit values, dotenv, then literal default without guessing', async ({
  assert,
}) => {
  const root = await applicationRoot()
  const prior = process.env.DB_CONNECTION
  try {
    delete process.env.DB_CONNECTION
    const database = join(root, 'config/database.ts')
    await writeFile(
      database,
      [
        "import { defineConfig } from '@adonisjs/lucid'",
        "import env from '#start/env'",
        'export default defineConfig({ connection: env.get("DB_CONNECTION", "sqlite"), connections: { sqlite: { client: "better-sqlite3" }, pg: { client: "pg" }, mysql: { client: "mysql2" }, mssql: { client: "mssql" } } })',
      ].join('\n')
    )
    const fallback = await inspectSetup(root, { env: process.env })
    assert.equal(fallback.database, 'sqlite')
    await writeFile(join(root, '.env'), 'DB_CONNECTION=pg\n')
    const dotenv = await inspectSetup(root, { env: process.env })
    assert.equal(dotenv.database, 'postgres')
    await writeFile(join(root, '.env'), 'DB_CONNECTION=mysql\n')
    const mysql = await inspectSetup(root, { env: process.env })
    assert.equal(mysql.database, 'mysql')
    for (const selected of ['mssql', 'unconfigured']) {
      await writeFile(join(root, '.env'), `DB_CONNECTION=${selected}\n`)
      const unsupported = await inspectSetup(root, { env: process.env })
      assert.equal(unsupported.database, selected === 'mssql' ? 'unsupported' : 'unknown')
      const plan = await planSetup(buildDefaultSetupChoices(), unsupported, { env: process.env })
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'database.client' && severity === 'error'
        )
      )
    }
    // Indirect, empty and repeated values are unresolved diagnostics, not setup crashes.
    for (const contents of [
      'DB_CONNECTION=$OTHER\n',
      'DB_CONNECTION=\n',
      'DB_CONNECTION=pg\nDB_CONNECTION=sqlite\n',
    ]) {
      await writeFile(join(root, '.env'), contents)
      const unresolvedValue = await inspectSetup(root, { env: process.env })
      assert.equal(unresolvedValue.database, 'unknown', contents)
    }
    await writeFile(join(root, '.env'), 'DB_CONNECTION=pg\n')
    process.env.DB_CONNECTION = 'sqlite'
    const processSelected = await inspectSetup(root, { env: process.env })
    assert.equal(processSelected.database, 'sqlite')
    delete process.env.DB_CONNECTION
    await rm(join(root, '.env'))
    await writeFile(
      database,
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nexport default defineConfig({ connection: env.get('DB_CONNECTION'), connections: { sqlite: { client: 'better-sqlite3' } } })"
    )
    const unresolved = await inspectSetup(root, { env: process.env })
    assert.equal(unresolved.database, 'unknown')
    const outsideRoot = await mkdtemp(join(tmpdir(), 'account-env-outside-'))
    const outside = join(outsideRoot, '.env')
    try {
      await writeFile(outside, 'DB_CONNECTION=sqlite\n')
      await symlink(outside, join(root, '.env'))
      await assert.rejects(
        () => inspectSetup(root, { env: process.env }),
        /symlink|non-directory|regular file/
      )
    } finally {
      await rm(outsideRoot, { recursive: true, force: true })
    }
  } finally {
    if (prior === undefined) delete process.env.DB_CONNECTION
    else process.env.DB_CONNECTION = prior
    await rm(root, { recursive: true, force: true })
  }
})

test('resolved package metadata must be a regular in-application file', async ({ assert }) => {
  const root = await applicationRoot()
  const external = await mkdtemp(join(tmpdir(), 'account-setup-external-'))
  try {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { 'linked-package': '1.0.0' } })
    )
    await mkdir(join(root, 'vendor/linked-package'), { recursive: true })
    await mkdir(join(root, 'node_modules'))
    await symlink(join(root, 'vendor/linked-package'), join(root, 'node_modules/linked-package'))
    const metadata = join(root, 'vendor/linked-package/package.json')
    await writeFile(metadata, JSON.stringify({ version: '1.2.3' }))
    const installed = await inspectSetup(root)
    assert.equal(installed.installedVersions['linked-package'], '1.2.3')

    await writeFile(join(external, 'package.json'), JSON.stringify({ version: '99.0.0' }))
    await rm(metadata)
    await symlink(join(external, 'package.json'), metadata)
    await assert.rejects(() => inspectSetup(root), /non-regular file/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(external, { recursive: true, force: true })
  }
})

test('workspace store links and hoisted packages count as installed', async ({ assert }) => {
  const workspace = await mkdtemp(join(tmpdir(), 'account-setup-workspace-'))
  try {
    const root = join(workspace, 'apps/web')
    await mkdir(join(root, 'config'), { recursive: true })
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { 'linked-package': '1.0.0', 'hoisted-package': '2.0.0' } })
    )
    const store = join(workspace, 'node_modules/.pnpm/linked-package@1.2.3/node_modules')
    await mkdir(join(store, 'linked-package'), { recursive: true })
    await writeFile(
      join(store, 'linked-package/package.json'),
      JSON.stringify({ version: '1.2.3' })
    )
    await mkdir(join(root, 'node_modules'))
    await symlink(join(store, 'linked-package'), join(root, 'node_modules/linked-package'))
    await mkdir(join(workspace, 'node_modules/hoisted-package'), { recursive: true })
    await writeFile(
      join(workspace, 'node_modules/hoisted-package/package.json'),
      JSON.stringify({ version: '2.0.1' })
    )
    const { installedVersions } = await inspectSetup(root)
    assert.equal(installedVersions['linked-package'], '1.2.3')
    assert.equal(installedVersions['hoisted-package'], '2.0.1')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test.group('setup database selection', (group) => {
  registerSetupTeardown(group)

  test('malformed inspected sources produce path-specific planning diagnostics')
    .with([
      { path: 'start/routes.ts', contents: 'export const routes = [', kind: 'invalid-typescript' },
      { path: 'config/auth.ts', contents: 'export default {', kind: 'invalid-typescript' },
      { path: 'config/database.ts', contents: 'export default {', kind: 'invalid-typescript' },
      { path: 'package.json', contents: '{ invalid JSON', kind: 'invalid-json' },
      { path: 'package.json', contents: '[]', kind: 'invalid-json' },
    ])
    .run(async ({ assert }, { path, contents, kind }) => {
      const { root, choices } = await fixture()
      await writeFile(join(root, path), contents)
      const state = await inspectSetup(root)
      const plan = await planSetup(choices, state)
      assert.equal(state.inspectionErrors?.[path]?.kind, kind)
      assert.lengthOf(
        plan.diagnostics.filter(({ field, severity }) => field === path && severity === 'error'),
        1
      )
      assert.isFalse(plan.readiness.configurationValid)
    })

  test('saved and pending choices with an unsupported field may come from a newer release', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const newer = JSON.stringify({ ...choices, policy: { ...choices.policy, futureField: true } })
    await writeFile(join(root, 'config/account_kit_setup.json'), newer)
    await writeFile(join(root, 'config/account_kit_setup.pending.json'), newer)
    const state = await inspectSetup(root)
    for (const path of ['config/account_kit_setup.json', 'config/account_kit_setup.pending.json'])
      assert.include(
        state.inspectionErrors?.[path]?.message,
        'policy.futureField: unsupported field; the file may come from a newer Account Kit; rerun setup'
      )
  })

  test('unrelated properties and shadowed bindings do not invalidate exported configs', async ({
    assert,
  }) => {
    const { root } = await fixture()
    await writeFile(
      join(root, 'config/database.ts'),
      [
        "import { defineConfig } from '@adonisjs/lucid'",
        "const config = defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3' } } })",
        "const unrelated = { config: 'Daily Planet' }",
        'const copy = unrelated.config',
        'const passthrough = (config: unknown) => config',
        'export default config',
      ].join('\n')
    )
    const state = await inspectSetup(root)
    assert.equal(state.database, 'sqlite')
  })

  test('database inspection requires a selected connection and a direct connections map', async ({
    assert,
  }) => {
    const { root } = await fixture()
    for (const config of [
      "connections: { main: { client: 'pg' } }",
      "connection: 'main', main: { client: 'pg' }",
      "connection: 'main', connections: { main: { client: 'pg' }, ...overrides }",
    ]) {
      await writeFile(
        join(root, 'config/database.ts'),
        `import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ ${config} })\n`
      )
      const state = await inspectSetup(root)
      assert.equal(state.database, 'unknown', config)
    }
  })

  test('selected database client wins over unused connections', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'mssql', connections: { sqlite: { client: 'better-sqlite3' }, mssql: { client: 'mssql' } } })\n"
    )
    const plan = await planSetup(choices, await inspectSetup(root))
    const state = await inspectSetup(root)
    assert.equal(state.database, 'unsupported')
    assert.include(
      plan.diagnostics.map(({ field }) => field),
      'database.client'
    )
  })

  test('client aliases map to the driver Account Kit runs on', async ({ assert }) => {
    const { root } = await fixture()
    for (const [client, kind] of [
      ['postgresql', 'postgres'],
      ['postgres', 'postgres'],
      ['better-sqlite3', 'sqlite'],
      ['sqlite3', 'sqlite'],
      ['sqlite', 'unsupported'],
    ]) {
      await writeFile(
        join(root, 'config/database.ts'),
        `import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'main', connections: { main: { client: '${client}' } } })\n`
      )
      const state = await inspectSetup(root)
      assert.equal(state.database, kind, client)
    }
  })

  test('a MySQL 8.4 default connection is supported', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'mysql', connections: { mysql: { client: 'mysql2' } } })\n"
    )
    const state = await inspectSetup(root)
    assert.equal(state.database, 'mysql')
    const plan = await planSetup(choices, state)
    assert.notInclude(
      plan.diagnostics.map(({ field }) => field),
      'database.client'
    )
  })

  test('resolves a selected named database from conventional multi-connection config', async ({
    assert,
  }) => {
    const { root } = await fixture()
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nexport default defineConfig({ connection: env.get('DB_CONNECTION'), connections: { sqlite: { client: 'better-sqlite3' }, pg: { client: 'pg' } } })\n"
    )
    const before = process.env.DB_CONNECTION
    try {
      process.env.DB_CONNECTION = 'sqlite'
      const sqlite = await inspectSetup(root, { env: process.env })
      assert.equal(sqlite.database, 'sqlite')
      process.env.DB_CONNECTION = 'pg'
      const postgres = await inspectSetup(root, { env: process.env })
      assert.equal(postgres.database, 'postgres')
    } finally {
      if (before === undefined) delete process.env.DB_CONNECTION
      else process.env.DB_CONNECTION = before
    }
  })
})

test('selected environment prefers the environment map passed in over dotenv files', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    await writeFile(join(root, '.env'), 'ACCOUNT_SELECTED_PASSED=pg\n')
    assert.equal(await resolveSelectedEnvironment(root, 'ACCOUNT_SELECTED_PASSED'), 'pg')
    assert.equal(
      await resolveSelectedEnvironment(root, 'ACCOUNT_SELECTED_PASSED', {
        ACCOUNT_SELECTED_PASSED: 'sqlite',
      }),
      'sqlite'
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('selected environment validates literal Ace overrides without falling back to dotenv', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    await writeFile(join(root, '.env'), 'DB_CONNECTION=pg\n')
    await assert.rejects(
      () =>
        resolveSelectedEnvironment(
          root,
          'DB_CONNECTION',
          environmentOverrides(['DB_CONNECTION=pg=sqlite'])
        ),
      /Selected environment value must be a direct name/
    )
    assert.equal(
      await resolveSelectedEnvironmentValue(
        root,
        'SIGNATURE',
        environmentOverrides(['SIGNATURE=Diana=Prince#literal$`'])
      ),
      'Diana=Prince#literal$`'
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('selected environment rejects a target opening a multiline value', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    for (const quote of ['"', "'", '`']) {
      await writeFile(
        join(root, '.env'),
        `APP_URL=${quote}https://daily-planet.test\nClark Kent${quote}\n`
      )
      await assert.rejects(
        () => resolveSelectedEnvironmentValue(root, 'APP_URL'),
        /Selected environment assignment opens a multiline value/
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('selected environment ignores indirect markers in comments and keeps quoted hashes', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    await writeFile(
      join(root, '.env'),
      "DB_CONNECTION=pg # `$DB_CONNECTION` example\nSIGNATURE='Diana#Prince' # `$EXAMPLE`\n"
    )
    assert.equal(await resolveSelectedEnvironment(root, 'DB_CONNECTION'), 'pg')
    assert.equal(await resolveSelectedEnvironmentValue(root, 'SIGNATURE'), 'Diana#Prince')
    await writeFile(join(root, '.env'), "SIGNATURE='Diana#$PRINCE' # comment\n")
    await assert.rejects(
      () => resolveSelectedEnvironmentValue(root, 'SIGNATURE'),
      /Selected environment assignment must be a direct value/
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('selected scalar environment follows AdonisJS file precedence without evaluating values', async ({
  assert,
}) => {
  const root = await applicationRoot()
  const previousNodeEnv = process.env.NODE_ENV
  try {
    // The selected environment is a complete snapshot, including its profile. It must
    // not silently take NODE_ENV from the process while reading values from another map.
    process.env.NODE_ENV = 'test'
    const production = { NODE_ENV: 'production' }
    await writeFile(join(root, '.env.production.local'), 'ACCOUNT_ORIGIN=https://local.test\n')
    await writeFile(join(root, '.env.local'), 'ACCOUNT_ORIGIN=https://dot-local.test\n')
    await writeFile(join(root, '.env.production'), 'ACCOUNT_ORIGIN=https://production.test\n')
    await writeFile(join(root, '.env'), 'ACCOUNT_ORIGIN=https://default.test\n')
    assert.equal(
      await resolveSelectedEnvironmentValue(root, 'ACCOUNT_ORIGIN', production),
      'https://local.test'
    )
    assert.equal(
      await resolveSelectedEnvironmentValue(root, 'ACCOUNT_ORIGIN', {}),
      'https://dot-local.test'
    )
    assert.equal(
      await resolveSelectedEnvironmentValue(root, 'ACCOUNT_ORIGIN', { NODE_ENV: 'test' }),
      'https://default.test'
    )
    assert.equal(
      await resolveSelectedEnvironmentValue(root, 'ACCOUNT_ORIGIN', {
        ...production,
        ACCOUNT_ORIGIN: 'https://process.test',
      }),
      'https://process.test'
    )
    await writeFile(join(root, '.env.production.local'), 'ACCOUNT_ORIGIN=$BASE_URL\n')
    await assert.rejects(
      () => resolveSelectedEnvironmentValue(root, 'ACCOUNT_ORIGIN', production),
      /must be a direct value/
    )
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
    await rm(root, { recursive: true, force: true })
  }
})

test('a backslash before a closing quote does not open a multiline value', async ({ assert }) => {
  const root = await applicationRoot()
  try {
    await writeFile(join(root, '.env'), 'PATH_X="C:\\dir\\"\nAPP_URL=https://private.test\n')
    assert.equal(await resolveSelectedEnvironmentValue(root, 'APP_URL', {}), 'https://private.test')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('selected environment values inside backtick multiline assignments are rejected', async ({
  assert,
}) => {
  const root = await applicationRoot()
  try {
    await writeFile(
      join(root, '.env'),
      'PRIVATE_TEXT=`first line\nACCOUNT_SELECTED_PASSED=pg\nAPP_URL=https://private.test\nlast line`\n'
    )
    await assert.rejects(
      () => resolveSelectedEnvironment(root, 'ACCOUNT_SELECTED_PASSED', {}),
      /inside a multiline value/
    )
    await assert.rejects(
      () => resolveSelectedEnvironmentValue(root, 'APP_URL', {}),
      /inside a multiline value/
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
