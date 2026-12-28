import { rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import ts from 'typescript'
import { planSetup } from './helpers/plan_setup.ts'
import {
  computeSessionBlocksDigest,
  inspectNativeSessionConfiguration,
  renderManagedSessionConfig,
} from '../src/setup/session_config.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'

test.group('setup session prerequisites', () => {
  test('session ownership follows real markers and keeps matching text in literals untouched', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const session = 'config/session.ts'
      const source = [
        "import { defineConfig, stores } from '@adonisjs/session'",
        "const label = 'store: accountKitSelectedSessionStore // account-kit:session-import:start'",
        "const sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database() } })",
        'export default sessionConfig',
        '',
      ].join('\n')
      state.files[session] = source
      const initial = await planSetup(choices, state)
      const wrapped = initial.changes.find(({ path }) => path === session)
      assert.equal(wrapped?.action, 'update')
      const preamble = '// Daily Planet session configuration\n'
      state.files[session] = preamble + wrapped?.content
      const replay = await planSetup(choices, state)
      assert.equal(replay.changes.find(({ path }) => path === session)?.action, 'unchanged')
      choices.managed = []
      const retired = await planSetup(choices, state)
      assert.equal(retired.changes.find(({ path }) => path === session)?.content, preamble + source)
    })
  })

  test('wrapping and retiring a session selector preserves property trivia byte for byte', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const session = 'config/session.ts'
      const source = [
        "import { defineConfig, stores } from '@adonisjs/session'",
        'const sessionConfig = defineConfig({',
        '  store  : /* Daily Planet store */',
        "    'database',",
        '  stores: { database: stores.database() },',
        '})',
        'export default sessionConfig',
        '',
      ].join('\n')
      state.files[session] = source
      const initial = await planSetup(choices, state)
      const wrapped = initial.changes.find(({ path }) => path === session)
      assert.equal(wrapped?.action, 'update')
      assert.include(
        wrapped?.content ?? '',
        'store  : /* Daily Planet store */\n    accountKitSelectedSessionStore'
      )
      state.files[session] = wrapped!.content
      const replay = await planSetup(choices, state)
      assert.equal(replay.changes.find(({ path }) => path === session)?.action, 'unchanged')
      choices.managed = []
      const retired = await planSetup(choices, state)
      assert.equal(retired.changes.find(({ path }) => path === session)?.content, source)
    })
  })

  test('a tampered session wrapper emits one configuration diagnostic', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      const path = 'config/session.ts'
      state.files[path] = [
        "import { defineConfig, stores } from '@adonisjs/session'",
        "const sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database() } })",
        'export default sessionConfig',
        '',
      ].join('\n')
      const first = await planSetup(choices, state)
      const session = first.changes.find((item) => item.path === path)!
      state.files[path] = session.content.replace('verifyStore:', 'changedStore:')
      const next = await planSetup(choices, state, { production: true })
      assert.deepEqual(
        next.diagnostics.filter(({ field }) => field === path).map(({ severity }) => severity),
        ['error']
      )
      assert.isUndefined(next.changes.find((item) => item.path === path))
    })
  })

  test('an uncompilable session config is reported only when setup needs it', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] = 'export default defineConfig({\n'
      const reported = async () => {
        const plan = await planSetup(choices, state)
        return plan.diagnostics.some(
          ({ field, message }) =>
            field === 'config/session.ts' && message.includes('TypeScript errors')
        )
      }
      assert.isTrue(await reported())
      choices.authentication = {
        strategy: 'access_tokens',
        guard: 'api',
        token: { revocation: true, lifetime: '7d', abilities: ['*'] },
        applicationRouteRevocation: choices.authentication!.applicationRouteRevocation,
      }
      assert.isFalse(await reported())
    })
  })

  test('the session export is wrapped whatever spacing or comments it carries', async ({
    assert,
  }) => {
    const source = [
      "import { defineConfig, stores } from '@adonisjs/session'",
      "const sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database() } })",
      'export  default /* session */ sessionConfig',
      '',
    ].join('\n')
    const inspected = await inspectNativeSessionConfiguration(source, '/nonexistent')
    const rendered = renderManagedSessionConfig(source, inspected!)
    assert.equal(rendered.split('// account-kit:session-export:end\n')[1], '\n')
  })

  test('rejects an aliased cookie session and leaves dynamic custom stores unverified', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] =
        "export default { store: 'browser', stores: { browser: stores.cookie() } }"
      const cookie = await planSetup(choices, state)
      assert.isTrue(
        cookie.diagnostics.some(
          ({ field, message, severity }) =>
            field === 'config/session.ts' && severity === 'error' && message.includes('Cookie-only')
        )
      )
      state.files['config/session.ts'] =
        'export default { store: "browser", stores: { "browser": stores.cookie() } }'
      const quotedAlias = await planSetup(choices, state)
      assert.isTrue(
        quotedAlias.diagnostics.some(
          ({ field, message, severity }) =>
            field === 'config/session.ts' && severity === 'error' && message.includes('Cookie-only')
        )
      )
      state.files['config/session.ts'] =
        "import { defineConfig, stores as s } from '@adonisjs/session'\nexport default defineConfig({ store: 'browser', stores: { browser: s.cookie() } })"
      const importedAlias = await planSetup(choices, state)
      assert.isTrue(
        importedAlias.diagnostics.some(
          ({ field, message, severity }) =>
            field === 'config/session.ts' && severity === 'error' && message.includes('Cookie-only')
        ),
        JSON.stringify(importedAlias.diagnostics)
      )
      state.files['config/session.ts'] =
        "export default { store: 'custom', stores: { custom: makeCustomStore() } }"
      const custom = await planSetup(choices, state)
      assert.isTrue(
        custom.diagnostics.some(
          ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
        )
      )
    })
  })

  test('conventional session configs report cookie and accept redis selections', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const conventional = (store: string) =>
        [
          "import { defineConfig, stores } from '@adonisjs/session'",
          'const sessionConfig = defineConfig({',
          `  store: '${store}',`,
          '  stores: { cookie: stores.cookie(), redis: stores.redis({ connection: "main" }) },',
          '})',
          'export default sessionConfig',
          '',
        ].join('\n')
      state.files['config/session.ts'] = conventional('cookie')
      const cookie = await planSetup(choices, state)
      assert.isTrue(
        cookie.diagnostics.some(
          ({ field, message, severity }) =>
            field === 'config/session.ts' && severity === 'error' && message.includes('Cookie-only')
        ),
        JSON.stringify(cookie.diagnostics)
      )
      state.files['config/session.ts'] = conventional('redis')
      choices.authentication!.session!.persistentStore = true
      const redis = await planSetup(choices, state, { production: true })
      assert.isFalse(
        redis.diagnostics.some(
          ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
        ),
        JSON.stringify(redis.diagnostics)
      )
    })
  })

  test('production memory sessions conflict with persistence claims', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] =
        "export default { store: 'memory', stores: { memory: stores.memory() } }"
      choices.authentication!.session!.persistentStore = true
      const plan = await planSetup(choices, state, { production: true })
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/session.ts' &&
            severity === 'error' &&
            message.includes('persistent shared')
        )
      )
    })
  })

  test('an indirect SESSION_DRIVER is a diagnostic, not a crash', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] =
        "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get('SESSION_DRIVER'), stores: { database: stores.database() } })\nexport default sessionConfig\n"
      const oldDriver = process.env.SESSION_DRIVER
      delete process.env.SESSION_DRIVER
      await writeFile(join(state.root, '.env'), 'SESSION_DRIVER=$OTHER\n')
      try {
        const plan = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          plan.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
      } finally {
        await rm(join(state.root, '.env'), { force: true })
        if (oldDriver === undefined) delete process.env.SESSION_DRIVER
        else process.env.SESSION_DRIVER = oldDriver
      }
    })
  })

  test('managed session wrapper is replayable, reversible, and protects owner edits', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const original =
        "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get('SESSION_DRIVER'), stores: { database: stores.database() } })\nexport default sessionConfig\n"
      const oldDriver = process.env.SESSION_DRIVER
      process.env.SESSION_DRIVER = 'database'
      try {
        state.files['config/session.ts'] = original
        const initial = await planSetup(choices, state, { env: process.env })
        const session = initial.changes.find(({ path }) => path === 'config/session.ts')!
        assert.equal(session.action, 'update')
        assert.include(session.content, 'protectManagedSessionConfig')
        assert.include(session.content, 'accountKitSelectedSessionStore === "database"')
        state.files['config/session.ts'] = session.content
        state.existingChoices = structuredClone(choices)
        const repeated = await planSetup(choices, state, { env: process.env })
        assert.equal(
          repeated.changes.find(({ path }) => path === 'config/session.ts')?.action,
          'unchanged'
        )
        const selected = await planSetup(choices, state, { env: process.env })
        assert.isFalse(selected.diagnostics.some(({ field }) => field === 'config/session.ts'))
        const disabled = structuredClone(choices)
        disabled.managed = []
        const retirement = await planSetup(disabled, state, { env: process.env })
        const unwrapped = retirement.changes.find(({ path }) => path === 'config/session.ts')!
        assert.equal(unwrapped.action, 'update')
        assert.equal(unwrapped.content, original)
        state.files['config/session.ts'] = unwrapped.content
        state.existingChoices = disabled
        const reenabled = await planSetup(choices, state, { env: process.env })
        assert.equal(
          reenabled.changes.find(({ path }) => path === 'config/session.ts')?.content,
          session.content
        )
        state.files['config/session.ts'] = session.content.replace("'destroy'", "'destroyOther'")
        const ownerEdit = await planSetup(choices, state, { env: process.env })
        assert.isTrue(ownerEdit.diagnostics.some(({ field }) => field === 'config/session.ts'))
      } finally {
        if (oldDriver === undefined) delete process.env.SESSION_DRIVER
        else process.env.SESSION_DRIVER = oldDriver
      }
    })
  })

  test('unsupported session config requires manual protection before apply', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] =
        'export default defineConfig({ store: pickSessionStore(), stores: { custom: makeStore() } })'
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/session.ts' &&
            severity === 'error' &&
            message.includes('protectManagedSessionConfig')
        )
      )
      state.files['config/session.ts'] =
        "const sessionConfig = defineConfig({ store: 'custom', unrelated: { custom: stores.database() }, stores: { custom: makeStore() } })\nexport default sessionConfig\n"
      const unrelated = await planSetup(choices, state)
      assert.isTrue(
        unrelated.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/session.ts' &&
            severity === 'error' &&
            message.includes('protectManagedSessionConfig')
        )
      )
    })
  })

  test('session attestation requires the native binding and direct stores map', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const config = (binding: string, body: string) =>
        `${binding}\nconst sessionConfig = defineConfig({ store: 'database', ${body} })\nexport default sessionConfig\n`
      const customBinding = config(
        "import { defineConfig, stores } from './custom_session.js'",
        'stores: { database: stores.database() }'
      )
      const nestedOnly = config(
        "import { defineConfig, stores } from '@adonisjs/session'",
        'unrelated: { stores: { database: stores.database() } }'
      )
      const typeOnly = config(
        "import type { defineConfig, stores } from '@adonisjs/session'",
        'stores: { database: stores.database() }'
      )
      for (const source of [customBinding, nestedOnly, typeOnly]) {
        state.files['config/session.ts'] = source
        const plan = await planSetup(choices, state)
        assert.isTrue(
          plan.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        assert.isUndefined(plan.changes.find(({ path }) => path === 'config/session.ts'))
      }
    })
  })

  test('an unused native sibling cannot attest a selected custom store', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] =
        "import { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: 'custom', stores: { database: stores.database(), custom: customStore() } })\nexport default sessionConfig\n"
      const plan = await planSetup(choices, state, { env: process.env })
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/session.ts' &&
            severity === 'error' &&
            message.includes('selected session factory')
        )
      )
      assert.isUndefined(plan.changes.find(({ path }) => path === 'config/session.ts'))
      const prior = process.env.SESSION_DRIVER
      process.env.SESSION_DRIVER = 'custom'
      try {
        state.files['config/session.ts'] = state.files['config/session.ts'].replace(
          "store: 'custom'",
          "store: env.get('SESSION_DRIVER')"
        )
        const selectedFromEnvironment = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          selectedFromEnvironment.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
      } finally {
        if (prior === undefined) delete process.env.SESSION_DRIVER
        else process.env.SESSION_DRIVER = prior
      }
    })
  })

  test('a later store override cannot borrow an earlier native attestation', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      for (const stores of [
        'database: stores.database(), database: customStore()',
        String.raw`database: stores.database(), '\u0064atabase': customStore()`,
        'database: stores.database(), ...customStores',
      ]) {
        state.files['config/session.ts'] =
          `import { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: 'database', stores: { ${stores} } })\nexport default sessionConfig\n`
        const plan = await planSetup(choices, state)
        assert.isTrue(
          plan.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        assert.isUndefined(plan.changes.find(({ path }) => path === 'config/session.ts'))
      }
    })
  })

  test('selected session environment follows AdonisJS precedence without exposing other values', async ({
    assert,
  }) => {
    await withFixture(async (choices, state, root) => {
      const prior = {
        selected: process.env.SESSION_DRIVER,
        mode: process.env.NODE_ENV,
        path: process.env.ENV_PATH,
      }
      try {
        delete process.env.SESSION_DRIVER
        delete process.env.ENV_PATH
        process.env.NODE_ENV = 'development'
        state.files['config/session.ts'] =
          "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get('SESSION_DRIVER'), stores: { database: stores.database(), memory: stores.memory() } })\nexport default sessionConfig\n"
        // Each step puts the unsupported `custom` store in the file that should lose.
        await writeFile(join(root, '.env'), 'SESSION_DRIVER=custom\nPRIVATE_VALUE=hidden-value\n')
        await writeFile(join(root, '.env.development'), 'SESSION_DRIVER=database\n')
        const fromFile = await planSetup(choices, state, { env: process.env })
        assert.isFalse(
          fromFile.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        assert.isFalse(JSON.stringify(fromFile).includes('hidden-value'))
        await writeFile(join(root, '.env.development'), 'SESSION_DRIVER=custom\n')
        await writeFile(join(root, '.env.development.local'), 'SESSION_DRIVER="memory"\n')
        const local = await planSetup(choices, state, { env: process.env })
        assert.isFalse(
          local.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        await writeFile(join(root, '.env.development.local'), 'SESSION_DRIVER=custom\n')
        process.env.SESSION_DRIVER = 'database'
        const override = await planSetup(choices, state, { env: process.env })
        assert.isFalse(
          override.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        process.env.SESSION_DRIVER = 'custom'
        const rejected = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          rejected.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
      } finally {
        for (const [name, value] of [
          ['SESSION_DRIVER', prior.selected],
          ['NODE_ENV', prior.mode],
          ['ENV_PATH', prior.path],
        ] as const) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      }
    })
  })

  test('session selector rejects ambiguous, unresolved, and linked environment files', async ({
    assert,
  }) => {
    await withFixture(async (choices, state, root) => {
      const prior = process.env.SESSION_DRIVER
      try {
        delete process.env.SESSION_DRIVER
        state.files['config/session.ts'] =
          "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get('SESSION_DRIVER'), stores: { database: stores.database() } })\nexport default sessionConfig\n"
        const missing = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          missing.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        for (const assignment of [
          'SESSION_DRIVER=$OTHER\n',
          'SESSION_DRIVER=database\nSESSION_DRIVER=custom\n',
          'SESSION_DRIVER="database\n',
          'PRIVATE_TEXT="first line\nSESSION_DRIVER=database\nlast line"\n',
        ]) {
          await writeFile(join(root, '.env'), assignment)
          const rejected = await planSetup(choices, state, { env: process.env })
          assert.isTrue(
            rejected.diagnostics.some(
              ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
            )
          )
          assert.isUndefined(rejected.changes.find(({ path }) => path === 'config/session.ts'))
        }
        await rm(join(root, '.env'))
        await symlink('/tmp/unsupported-session-env', join(root, '.env'))
        const linked = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          linked.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        assert.isFalse(JSON.stringify(linked).includes('/tmp/unsupported-session-env'))
      } finally {
        if (prior === undefined) delete process.env.SESSION_DRIVER
        else process.env.SESSION_DRIVER = prior
      }
    })
  })

  test('session selector reads only the variable named by the configured expression', async ({
    assert,
  }) => {
    await withFixture(async (choices, state, root) => {
      const prior = process.env.SESSION_DRIVER
      try {
        process.env.SESSION_DRIVER = 'database'
        state.files['config/session.ts'] =
          "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get('APP_SESSION_STORE'), stores: { database: stores.database() } })\nexport default sessionConfig\n"
        const missing = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          missing.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        await writeFile(join(root, '.env'), 'APP_SESSION_STORE=database\n')
        const selected = await planSetup(choices, state, { env: process.env })
        assert.isFalse(
          selected.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
      } finally {
        if (prior === undefined) delete process.env.SESSION_DRIVER
        else process.env.SESSION_DRIVER = prior
      }
    })
  })

  test('native session attestation requires complete selected factory expressions', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      for (const config of [
        "{ store: 'database' + suffix, stores: { database: stores.database() } }",
        "{ store: 'database', stores: { database: stores.database() && customFactory } }",
        "{ store: 'database', stores: { database: stores.database() }, ...override }",
      ]) {
        state.files['config/session.ts'] =
          `import { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig(${config})\nexport default sessionConfig\n`
        const plan = await planSetup(choices, state)
        assert.isTrue(
          plan.diagnostics.some(
            ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
          )
        )
        assert.isUndefined(plan.changes.find(({ path }) => path === 'config/session.ts'))
      }
      state.files['config/session.ts'] =
        "import { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database() } })\nObject.assign(sessionConfig, { store: 'custom' })\nexport default sessionConfig\n"
      const mutated = await planSetup(choices, state)
      assert.isTrue(
        mutated.diagnostics.some(
          ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
        )
      )
    })
  })

  test('quoted wrapper examples cannot bypass actual managed session wiring', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/session.ts'] =
        "import { defineConfig, stores } from '@adonisjs/session'\nconst example = `protectManagedSessionConfig(sessionConfig, {})`\nconst sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database() } })\nexport default sessionConfig\n"
      const plan = await planSetup(choices, state)
      const session = plan.changes.find(({ path }) => path === 'config/session.ts')
      assert.equal(session?.action, 'update')
      assert.include(session?.content ?? '', 'export default protectManagedSessionConfig(')
      assert.isFalse(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
        )
      )
    })
  })

  test('dotenv-selected memory store is rejected in production', async ({ assert }) => {
    await withFixture(async (choices, state, root) => {
      const prior = process.env.APP_SESSION_STORE
      try {
        delete process.env.APP_SESSION_STORE
        await writeFile(join(root, '.env'), 'APP_SESSION_STORE=memory\n')
        state.files['config/session.ts'] =
          "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get('APP_SESSION_STORE'), stores: { database: stores.database(), memory: stores.memory() } })\nexport default sessionConfig\n"
        const plan = await planSetup(choices, state, { env: process.env, production: true })
        assert.isTrue(
          plan.diagnostics.some(
            ({ field, severity, message }) =>
              field === 'config/session.ts' &&
              severity === 'error' &&
              message.includes('persistent shared')
          )
        )
      } finally {
        if (prior === undefined) delete process.env.APP_SESSION_STORE
        else process.env.APP_SESSION_STORE = prior
      }
    })
  })

  test('multiline selected session wrapper survives replay and removal', async ({ assert }) => {
    await withFixture(async (choices, state, root) => {
      state.files['config/session.ts'] =
        "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/session'\nconst sessionConfig = defineConfig({ store: env.get(\n  'SESSION_DRIVER',\n  'database'\n), stores: { database: stores.database() } })\nexport default sessionConfig\n"
      const first = await planSetup(choices, state)
      const wrapped = first.changes.find(({ path }) => path === 'config/session.ts')!.content
      state.files['config/session.ts'] = wrapped
      const replay = await planSetup(choices, state)
      assert.isFalse(
        replay.diagnostics.some(
          ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
        )
      )
      choices.managed = []
      const removed = await planSetup(choices, state)
      assert.isFalse(
        removed.diagnostics.some(
          ({ field, severity }) => field === 'config/session.ts' && severity === 'error'
        )
      )
      assert.include(
        removed.changes.find(({ path }) => path === 'config/session.ts')!.content,
        "env.get(\n  'SESSION_DRIVER'"
      )
      void root
    })
  })

  test('marked session block recognizes older generated bodies, rejects edits, and stamps unmarked current blocks', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const path = 'config/session.ts'
      const raw = [
        "import { defineConfig, stores } from '@adonisjs/session'",
        "const sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database() } })",
        'export default sessionConfig',
        '',
      ].join('\n')
      const inspected = (await inspectNativeSessionConfiguration(raw, state.root))!

      // 1. Valid marker with an older export body → update.
      const importBody =
        "import { protectManagedSessionConfig } from '@kevinjohn/adonisjs-account-kit/http'\n"
      const selectionBody = "const accountKitSelectedSessionStore = 'database'\n"
      const olderExportBody =
        'export default protectManagedSessionConfig(sessionConfig, { verifyStore: () => true })\n'
      const olderDigest = computeSessionBlocksDigest(importBody, selectionBody, olderExportBody)
      state.files[path] = [
        '// account-kit:session-import:start',
        importBody.trimEnd(),
        '// account-kit:session-import:end',
        "import { defineConfig, stores } from '@adonisjs/session'",
        '// account-kit:session-selection:start',
        selectionBody.trimEnd(),
        '// account-kit:session-selection:end',
        'const sessionConfig = defineConfig({ store: accountKitSelectedSessionStore, stores: { database: stores.database() } })',
        '// account-kit:session-export:start',
        `// account-kit:owned sha256=${olderDigest}`,
        olderExportBody.trimEnd(),
        '// account-kit:session-export:end',
        '',
      ].join('\n')
      const fromOlder = await planSetup(choices, state)
      assert.isFalse(
        fromOlder.diagnostics.some(({ field, severity }) => field === path && severity === 'error')
      )
      const updated = fromOlder.changes.find((item) => item.path === path)
      assert.equal(updated?.action, 'update')
      assert.include(updated?.content ?? '', "'destroy'")

      // 2. Edited body with stale marker → blocking error diagnostic.
      state.files[path] = state.files[path].replace('() => true', '() => false')
      const stale = await planSetup(choices, state)
      assert.isTrue(
        stale.diagnostics.some(({ field, severity }) => field === path && severity === 'error')
      )
      assert.isUndefined(stale.changes.find((item) => item.path === path))

      // 3. Unmarked session block equal to current generator → update (stamps marker).
      state.files[path] = renderManagedSessionConfig(raw, inspected, 0, { includeMarker: false })
      const fromUnmarked = await planSetup(choices, state)
      assert.isFalse(
        fromUnmarked.diagnostics.some(
          ({ field, severity }) => field === path && severity === 'error'
        )
      )
      const stamped = fromUnmarked.changes.find((item) => item.path === path)
      assert.equal(stamped?.action, 'update')
      assert.include(stamped?.content ?? '', '// account-kit:owned sha256=')
    })
  })

  test('emitted verifyStore rejects memory store for prod and Production and upgrades marked wrappers', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const path = 'config/session.ts'
      const preamble = '// Application session settings\nconst customTag = "keep-me"\n'
      const raw = [
        preamble.trimEnd(),
        "import { defineConfig, stores } from '@adonisjs/session'",
        "const sessionConfig = defineConfig({ store: 'memory', stores: { memory: stores.memory() } })",
        'export default sessionConfig',
        '',
      ].join('\n')
      state.files[path] = raw
      const initial = await planSetup(choices, state)
      const wrapped = initial.changes.find((item) => item.path === path)!
      assert.equal(wrapped.action, 'update')

      const executable = wrapped.content
        .replace(/^import .*\n/gm, '')
        .replace(
          'export default protectManagedSessionConfig(',
          'return protectManagedSessionConfig('
        )
      const compiled = ts.transpileModule(executable, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText
      const runVerify = (nodeEnv: string | undefined) => {
        const verifyStore = new Function(
          'process',
          'defineConfig',
          'stores',
          'protectManagedSessionConfig',
          compiled
        )(
          { env: nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv } },
          (config: unknown) => config,
          { memory: () => ({}) },
          (_config: unknown, options: { verifyStore: (store: unknown) => boolean }) =>
            options.verifyStore
        ) as (store: unknown) => boolean
        return verifyStore({ read() {}, write() {}, destroy() {}, touch() {} })
      }

      assert.isFalse(runVerify('prod'))
      assert.isFalse(runVerify('PROD'))
      assert.isFalse(runVerify('Production'))
      assert.isFalse(runVerify('production'))
      assert.isTrue(runVerify('development'))
      assert.isTrue(runVerify('test'))
      assert.isTrue(runVerify(undefined))

      // Upgrading a marked wrapper with the old case-sensitive clause keeps surrounding code.
      const importBody =
        "import { protectManagedSessionConfig } from '@kevinjohn/adonisjs-account-kit/http'\n"
      const selectionBody = "const accountKitSelectedSessionStore = 'memory'\n"
      const oldExportBody = `export default protectManagedSessionConfig(sessionConfig, {
  verifyStore: (actual) =>
    ((accountKitSelectedSessionStore === "memory" && process.env.NODE_ENV !== 'production')) &&
    actual !== null &&
    typeof actual === 'object' &&
    ['read', 'write', 'destroy', 'touch'].every(
      (method) => typeof (actual as Record<string, unknown>)[method] === 'function'
    ),
})
`
      const oldDigest = computeSessionBlocksDigest(importBody, selectionBody, oldExportBody)
      state.files[path] = [
        preamble.trimEnd(),
        '// account-kit:session-import:start',
        importBody.trimEnd(),
        '// account-kit:session-import:end',
        "import { defineConfig, stores } from '@adonisjs/session'",
        '// account-kit:session-selection:start',
        selectionBody.trimEnd(),
        '// account-kit:session-selection:end',
        'const sessionConfig = defineConfig({ store: accountKitSelectedSessionStore, stores: { memory: stores.memory() } })',
        '// account-kit:session-export:start',
        `// account-kit:owned sha256=${oldDigest}`,
        oldExportBody.trimEnd(),
        '// account-kit:session-export:end',
        '',
      ].join('\n')
      const upgraded = await planSetup(choices, state)
      assert.isFalse(
        upgraded.diagnostics.some(({ field, severity }) => field === path && severity === 'error')
      )
      const change = upgraded.changes.find((item) => item.path === path)
      assert.equal(change?.action, 'update')
      assert.include(change?.content ?? '', preamble)
      assert.notInclude(change?.content ?? '', "process.env.NODE_ENV !== 'production'")
    })
  })

  test('unmarked 0.16.0 wrapper with a memory store upgrades to the new guard', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const path = 'config/session.ts'
      const raw = [
        "import { defineConfig, stores } from '@adonisjs/session'",
        "const sessionConfig = defineConfig({ store: 'database', stores: { database: stores.database(), memory: stores.memory() } })",
        'export default sessionConfig',
        '',
      ].join('\n')
      const inspected = (await inspectNativeSessionConfiguration(raw, state.root))!
      // The 0.16.0 renderer emitted this guard text without an ownership marker.
      const legacy = renderManagedSessionConfig(raw, inspected, 0, { includeMarker: false })
        .split("!['prod', 'production'].includes((process.env.NODE_ENV ?? '').toLowerCase())")
        .join("process.env.NODE_ENV !== 'production'")
      assert.include(legacy, "process.env.NODE_ENV !== 'production'")
      state.files[path] = legacy

      const plan = await planSetup(choices, state)
      assert.isFalse(
        plan.diagnostics.some(({ field, severity }) => field === path && severity === 'error')
      )
      const change = plan.changes.find((item) => item.path === path)
      assert.equal(change?.action, 'update')
      assert.include(change?.content ?? '', '// account-kit:owned sha256=')
      assert.notInclude(change?.content ?? '', "process.env.NODE_ENV !== 'production'")

      state.files[path] = legacy.replace("!== 'production'", "!== 'staging'")
      const edited = await planSetup(choices, state)
      assert.isTrue(
        edited.diagnostics.some(({ field, severity }) => field === path && severity === 'error')
      )
    })
  })
})
