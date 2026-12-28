import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import { Env } from '@adonisjs/core/env'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { createActionUrls } from '../src/action_urls.ts'
import { createMailNotifications } from '../src/notifications.ts'
import { inspectSetup } from '../src/setup/inspect.ts'
import { planSetup } from './helpers/plan_setup.ts'
import { applySetup } from '../src/setup/apply.ts'
import { bootTestApp } from './helpers/app.ts'
import { pruneExpired } from '../src/maintenance.ts'
import { migrationNames } from '../configure.ts'
import { socialRegistrationValidator } from '../src/http/validators.ts'
import { E_ACCOUNT_KIT_INVALID_INPUT, E_ACCOUNT_KIT_UNVERIFIED_EMAIL } from '../src/errors.ts'
import { mapManagedErrorResponse } from '../src/http/responses.ts'
import { fixture, registerSetupTeardown } from './helpers/setup_project_fixture.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'
import { interactive } from './helpers/interactive_choices.ts'
import { requireSetupChoices } from '../src/setup/parse.ts'
import { stripOwnedFileMarker } from '../src/setup/owned_file_marker.ts'

test.group('setup generated sources', (group) => {
  registerSetupTeardown(group)

  test('runs custom-directory migrations after a future-dated users migration and reapplies without duplicates', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const directory = 'database/application_migrations'
    const path = join(root, directory)
    const kit = await bootTestApp({
      migrationDirectory: path,
      postgresSchema: `account_schema_fixture_${randomUUID().replaceAll('-', '')}`,
    })
    try {
      // The PostgreSQL fixture owns a new schema; SQLite owns a new file. MySQL is
      // experimental and reuses its test database, so remove previous fixture tables first.
      if (kit.db.connection().dialect.name === 'mysql') {
        for (const table of [
          'auth_access_tokens',
          'login_link_tokens',
          'account_sessions',
          'social_handoff_codes',
          'social_sensitive_proofs',
          'social_transactions',
          'social_identities',
          'account_transaction_lock',
          'account_invitations',
          'password_reset_tokens',
          'email_verification_tokens',
          'adonis_schema_versions',
          'adonis_schema',
          'users',
        ])
          await kit.db.connection().schema.dropTableIfExists(table)
      }
      await mkdir(path, { recursive: true })
      await writeFile(
        join(root, 'config/database.ts'),
        `import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3', migrations: { paths: ['${directory}'] } } } })`
      )
      const users = '9999999999000_create_users_table.ts'
      const usersSource = `import { BaseSchema } from '@adonisjs/lucid/schema'\nexport default class extends BaseSchema { async up() { this.schema.createTable('users', table => { table.increments('id'); table.string('email', 254).notNullable().unique(); table.string('password').nullable(); table.timestamp('created_at').notNullable() }) } async down() { this.schema.dropTable('users') } }`
      await writeFile(join(path, users), usersSource)
      const plan = await planSetup(choices, await inspectSetup(root), { apply: true })
      assert.isFalse(
        plan.diagnostics.some(({ severity }) => severity === 'error'),
        JSON.stringify(plan.diagnostics)
      )
      await applySetup(root, plan)
      const expected = [
        users,
        ...migrationNames.map((name, index) => `${9999999999001 + index}_account_kit_${name}.ts`),
      ]
      const initialNames = await readdir(path)
      assert.deepEqual(initialNames.sort(), expected)
      const repeated = await planSetup(choices, await inspectSetup(root), { apply: true })
      await applySetup(root, repeated)
      const repeatedNames = await readdir(path)
      assert.deepEqual(repeatedNames.sort(), expected)
      assert.deepEqual(await readdir(join(root, 'database')), ['application_migrations'])
      await symlink(join(process.cwd(), 'node_modules'), join(path, 'node_modules'))
      const runner = new MigrationRunner(kit.db, kit.app, { direction: 'up' })
      await runner.run()
      if (runner.error) throw runner.error
      assert.isTrue(await kit.db.connection().schema.hasColumn('users', 'credentials_changed_at'))
      assert.isTrue(await kit.db.connection().schema.hasTable('social_handoff_codes'))
    } finally {
      await kit.close()
    }
  })

  test('reports missing predecessor and ambiguous migration paths without planning migrations', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const directory = join(root, 'database/migrations')
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, '9999999999000_account_kit_create_social_handoff_codes.ts'),
      '// existing successor'
    )
    let plan = await planSetup(choices, await inspectSetup(root))
    assert.isTrue(
      plan.diagnostics.some(({ message }) => message.includes('Migration order conflict'))
    )
    assert.isFalse(plan.changes.some(({ path }) => path.startsWith('database/migrations/')))
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/a', 'database/b'] } } } })"
    )
    plan = await planSetup(choices, await inspectSetup(root))
    assert.isTrue(
      plan.diagnostics.some(({ message }) => message.includes('several migration paths'))
    )
    assert.isFalse(plan.changes.some(({ path }) => path.includes('_account_kit_')))
  })

  for (const [usersTable, timestamp] of [
    ['users', undefined],
    ['users', 1234],
    ['accounts', undefined],
    ['accounts', 1234],
  ] as const) {
    test(`applies every planned migration for ${usersTable} with ${timestamp === undefined ? 'clock' : 'fixed'} timestamp`, async ({
      assert,
    }) => {
      const { root, choices } = await fixture()
      choices.user.table = usersTable
      const plan = await planSetup(choices, await inspectSetup(root), { timestamp })
      const migrations = plan.changes.filter((change) =>
        change.path.startsWith('database/migrations/')
      )
      assert.lengthOf(migrations, migrationNames.length)
      const kit = await bootTestApp()
      try {
        const schema = kit.db.connection().schema
        for (const table of [
          'auth_access_tokens',
          'login_link_tokens',
          'account_sessions',
          'social_handoff_codes',
          'social_sensitive_proofs',
          'social_transactions',
          'social_identities',
          'account_transaction_lock',
          'account_invitations',
          'password_reset_tokens',
          'email_verification_tokens',
          'adonis_schema_versions',
          'adonis_schema',
          'users',
          'accounts',
        ])
          await schema.dropTableIfExists(table)
        await schema.createTable(usersTable, (table) => {
          table.increments('id')
          table.string('email', 254).notNullable().unique()
          table.string('password').nullable()
          table.timestamp('created_at').notNullable()
        })
        await symlink(
          join(process.cwd(), 'node_modules'),
          join(kit.migrationDirectory, 'node_modules')
        )
        for (const migration of migrations)
          await writeFile(
            join(kit.migrationDirectory, migration.path.split('/').at(-1)!),
            migration.content
          )
        const runner = new MigrationRunner(kit.db, kit.app, { direction: 'up' })
        await runner.run()
        if (runner.error) throw runner.error
        assert.isTrue(await kit.db.connection().schema.hasTable('social_identities'))
        assert.isTrue(await kit.db.connection().schema.hasTable('social_transactions'))
        assert.isTrue(
          await kit.db.connection().schema.hasColumn('social_identities', 'confirmed_at')
        )
        assert.isTrue(
          await kit.db.connection().schema.hasColumn(usersTable, 'credentials_changed_at')
        )
        assert.deepEqual(await pruneExpired(kit.db, { dryRun: true }), {
          recovery: 0,
          invitations: 0,
          emailVerifications: 0,
          socialTransactions: 0,
          socialSensitiveProofs: 0,
          socialHandoffCodes: 0,
          socialIdentities: 0,
          loginLinks: 0,
          sessions: 0,
          accessTokens: 0,
        })
      } finally {
        await kit.close()
      }
    })
  }

  test('assesses six pillars and previews every file without mutation', async ({ assert }) => {
    const { root, choices } = await fixture()
    const state = await inspectSetup(root)
    const plan = await planSetup(choices, state, { timestamp: 1234 })
    assert.isTrue(plan.preview)
    assert.lengthOf(Object.keys(plan.pillars), 6)
    assert.include(plan.pillars.social, 'not applicable')
    assert.deepEqual(plan.endpoints, [
      'auth.csrf',
      'auth.passwordReset.request',
      'auth.passwordReset.inspect',
      'auth.passwordReset.complete',
    ])
    assert.lengthOf(
      plan.changes.filter(({ action }) => action === 'create'),
      19
    )
    assert.isFalse(plan.readiness.productionReady)
    assert.isFalse(plan.readiness.migrationsApplied)
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
    await assert.rejects(() => applySetup(root, plan), /preview mode/)
  })

  test('generated access and proof middleware run through AdonisJS lazy registration', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const packageRequire = createRequire(import.meta.resolve('@adonisjs/core'))
    const { Container } = await import(pathToFileURL(packageRequire.resolve('@adonisjs/fold')).href)
    const { RouterFactory } = await import(
      pathToFileURL(packageRequire.resolve('@adonisjs/http-server/factories')).href
    )
    const router = new RouterFactory().create()
    const resolver = new Container().createResolver()
    for (const path of [
      'app/middleware/account_kit_access_middleware.ts',
      'app/middleware/account_kit_proof_headers_middleware.ts',
    ]) {
      const generated = plan.changes.find((change) => change.path === path)!.content
      const executable = generated.replace(/^import .*\n/gm, '')
      const stubs = `const app = { container: { make: async () => ({}) } }; class AccountKit {}; const accountKitGuard = {}; class ManagedAccountMiddleware { async handle(ctx, next) { ctx.gated = true; return next() } }; class ManagedProofHeadersMiddleware extends ManagedAccountMiddleware {};\n`
      const compiled = ts.transpileModule(stubs + executable, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
      const named = router.named({
        accountKit: () => import(`data:text/javascript,${encodeURIComponent(compiled)}`),
      })
      const ctx = { gated: false }
      const result = await named.accountKit().handle(resolver, ctx, async () => 'passed')
      assert.equal(result, 'passed', path)
      assert.isTrue(ctx.gated, path)
    }
  })

  test('generated Mail callbacks resolve the live service after configuration evaluation', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.mail.integration = 'adonisjs-mail'
    choices.mail.senderEnv = 'ACCOUNT_KIT_MAIL_FROM'
    choices.mail.transportEnv = 'MAIL_MAILER'
    choices.mail.backendOriginEnv = 'PUBLIC_API_URL'
    choices.mail.frontendOriginEnv = 'PUBLIC_WEB_URL'
    choices.policy.registrationFields = []
    choices.features.push('emailVerification')
    choices.mail.destinations = {
      passwordReset: 'account/recovery',
      emailVerification: 'account/verify',
    }
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const generated = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content
    const mailUrl = `data:text/javascript,${encodeURIComponent('let mail; export { mail as default }; export const bindMail = value => { mail = value }')}`
    const service = await import(mailUrl)
    const executable = generated
      .replace(/^import .*\n/gm, '')
      .replace('export default defineConfig(', 'return defineConfig(')
      .replaceAll('@adonisjs/mail/services/main', mailUrl)
    const compiled = ts.transpileModule(executable, {
      compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const previous = {
      APP_KEY: process.env.APP_KEY,
      ACCOUNT_KIT_MAIL_FROM: process.env.ACCOUNT_KIT_MAIL_FROM,
      PUBLIC_API_URL: process.env.PUBLIC_API_URL,
      PUBLIC_WEB_URL: process.env.PUBLIC_WEB_URL,
    }
    process.env.ACCOUNT_KIT_MAIL_FROM = 'accounts@example.test'
    process.env.PUBLIC_API_URL = 'https://api.example.test'
    delete process.env.PUBLIC_WEB_URL
    try {
      await writeFile(
        join(root, '.env'),
        'APP_KEY=fixture-only-secret\nPUBLIC_API_URL=https://ignored.example.test\nPUBLIC_WEB_URL=https://web.example.test\n'
      )
      const env = await Env.create(pathToFileURL(`${root}/`), {
        APP_KEY: Env.schema.secret(),
        PUBLIC_API_URL: Env.schema.string({ format: 'url', tld: false }),
        PUBLIC_WEB_URL: Env.schema.string({ format: 'url', tld: false }),
        ACCOUNT_KIT_MAIL_FROM: Env.schema.string(),
      })
      const evaluate = new Function(
        'env',
        'app',
        'createLucidAdapter',
        'createActionUrls',
        'createMailNotifications',
        'defineConfig',
        'accountKitPolicy',
        'mail',
        compiled
      )
      const loadConfig = () =>
        evaluate(
          env,
          { inProduction: false, inTest: true },
          () => ({}),
          createActionUrls,
          createMailNotifications,
          (value: unknown) => value,
          { canAccess: async () => true },
          undefined
        ) as {
          urls: ReturnType<typeof createActionUrls>
          notify: { passwordChanged: (user: { email: string }) => Promise<void> }
        }
      const configured = loadConfig()
      assert.equal(
        configured.urls.passwordReset('example-token'),
        'https://web.example.test/account/recovery#token=example-token'
      )
      assert.equal(
        configured.urls.emailVerification('verify/token'),
        'https://web.example.test/account/verify#token=verify%2Ftoken'
      )
      process.env.PUBLIC_API_URL = 'http://api.example.test'
      assert.throws(loadConfig, /PUBLIC_API_URL: HTTP is restricted to loopback/)
      const sent: string[] = []
      const manager = {
        async sendLater(this: { delivered: boolean }, render: (message: any) => void) {
          this.delivered = true
          const message = {
            to: (address: string) => {
              sent.push(address)
              return message
            },
            from: () => message,
            subject: () => message,
            html: () => message,
            text: () => message,
          }
          render(message)
        },
        delivered: false,
      }
      service.bindMail(manager)
      await configured.notify.passwordChanged({ email: 'recipient@example.test' })
      assert.deepEqual(sent, ['recipient@example.test'])
      assert.isTrue(manager.delivered)
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })

  test('string identifiers render matching foreign keys and token guard only', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.user.idType = 'string'
    choices.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      token: { revocation: true, lifetime: '1h', abilities: [] },
      applicationRouteRevocation: true,
    }
    const plan = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    const migration = plan.changes.find(({ path }) =>
      path.endsWith('create_password_reset_tokens.ts')
    )!
    const guard = plan.changes.find(({ path }) => path === 'app/services/account_kit_guard.ts')!
    const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!
    assert.include(migration.content, "table.string('tokenable_id', 254)")
    assert.include(guard.content, '"access_tokens"')
    assert.include(config.content, 'tokenExpiresIn: "1h"')
    assert.include(config.content, 'tokenAbilities: []')
    assert.notInclude(plan.endpoints, 'auth.csrf')
    assert.notInclude(
      plan.changes.find(({ path }) => path === 'adonisrc.ts')!.content,
      '@adonisjs/shield'
    )
  })

  test('generated managed and application-owned gates follow verification policy', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.policy.verificationRequired = false
    let plan = await planSetup(choices, await inspectSetup(root), { apply: true, timestamp: 1234 })
    assert.include(
      plan.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.content,
      'verificationRequired: false'
    )
    assert.include(
      plan.changes.find(({ path }) => path === 'app/middleware/account_kit_access_middleware.ts')!
        .content,
      'active: false'
    )
    await applySetup(root, plan)
    choices.policy.verificationRequired = true
    choices.features.push('emailVerification')
    plan = await planSetup(choices, await inspectSetup(root), { apply: true, timestamp: 1234 })
    assert.equal(
      plan.changes.find(({ path }) => path === 'app/middleware/account_kit_access_middleware.ts')!
        .action,
      'update'
    )
    assert.include(
      plan.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.content,
      'verificationRequired: true'
    )
  })

  test('generated access wiring compiles against the real types and denies an unverified user', async ({
    assert,
    cleanup,
  }) => {
    const { root, choices } = await fixture()
    choices.policy.verificationRequired = true
    choices.features.push('emailVerification')
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const generated = (path: string) =>
      plan.changes.find((change) => change.path === path)!.content!
    const access = generated('app/middleware/account_kit_access_middleware.ts')
    const guard = generated('app/services/account_kit_guard.ts')

    // Inside the repository, so the generated imports resolve against this package's sources.
    const repository = fileURLToPath(new URL('../', import.meta.url))
    await mkdir(join(repository, 'tmp'), { recursive: true })
    const directory = await mkdtemp(join(repository, 'tmp', 'generated-access-'))
    cleanup(() => rm(directory, { recursive: true, force: true }))
    const files = {
      access: join(directory, 'account_kit_access_middleware.ts'),
      guard: join(directory, 'account_kit_guard.ts'),
      user: join(directory, 'user.ts'),
    }
    await writeFile(files.access, access)
    await writeFile(files.guard, guard)
    await writeFile(
      files.user,
      'export default class User {\n  declare id: number\n  static async findOrFail(_id: number | string): Promise<User> {\n    return new User()\n  }\n}\n'
    )
    const config = ts.parseJsonConfigFileContent(
      ts.readConfigFile(join(repository, 'tsconfig.json'), ts.sys.readFile).config,
      ts.sys,
      repository
    )
    const program = ts.createProgram([files.access, files.guard], {
      ...config.options,
      noEmit: true,
      paths: {
        '@kevinjohn/adonisjs-account-kit': [join(repository, 'index.ts')],
        '@kevinjohn/adonisjs-account-kit/http': [join(repository, 'src/http/main.ts')],
        '@kevinjohn/adonisjs-account-kit/middleware/managed_account': [
          join(repository, 'src/http/managed_account_middleware.ts'),
        ],
        '#services/account_kit_guard': [files.guard],
        '#models/user': [files.user],
      },
    })
    const diagnostics = [files.access, files.guard].flatMap((file) =>
      ts
        .getPreEmitDiagnostics(program, program.getSourceFile(file))
        .map((issue) => ts.flattenDiagnosticMessageText(issue.messageText, '\n'))
    )
    assert.deepEqual(diagnostics, [])

    // Run the generated class through the real ManagedAccountMiddleware.
    const replacements: Array<[string, string]> = [
      [
        "import app from '@adonisjs/core/services/app'",
        'const app = { container: { make: async () => globalThis.accountKitAccessUnderTest.kit } }',
      ],
      ["import { AccountKit } from '@kevinjohn/adonisjs-account-kit'", 'class AccountKit {}'],
      [
        "import ManagedAccountMiddleware from '@kevinjohn/adonisjs-account-kit/middleware/managed_account'",
        `import ManagedAccountMiddleware from '${pathToFileURL(join(repository, 'src/http/managed_account_middleware.ts')).href}'`,
      ],
      [
        "import { accountKitGuard } from '#services/account_kit_guard'",
        'const accountKitGuard = globalThis.accountKitAccessUnderTest.guard',
      ],
    ]
    let runnable = access
    for (const [from, to] of replacements) {
      assert.include(runnable, from)
      runnable = runnable.replace(from, to)
    }
    const module = join(directory, 'access.mjs')
    await writeFile(
      module,
      ts.transpileModule(runnable, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
    )
    const calls: string[] = []
    const scope = globalThis as { accountKitAccessUnderTest?: unknown }
    scope.accountKitAccessUnderTest = {
      kit: {
        managedHttp: { assertGuard: () => {} },
        authentication: {
          requireActive: async () => {
            calls.push('requireActive')
            throw new E_ACCOUNT_KIT_UNVERIFIED_EMAIL()
          },
          current: async () => {
            calls.push('current')
          },
        },
      },
      guard: { current: async () => ({ userId: 1, revision: null }) },
    }
    cleanup(() => {
      delete scope.accountKitAccessUnderTest
    })
    const { default: AccountKitAccessMiddleware } = await import(pathToFileURL(module).href)
    await assert.rejects(
      () =>
        new AccountKitAccessMiddleware().handle({}, async () => {
          calls.push('next')
        }),
      E_ACCOUNT_KIT_UNVERIFIED_EMAIL
    )
    assert.deepEqual(calls, ['requireActive'])
  }).timeout(60_000)

  test('generated social registration mapper rejects malformed and blank required names after Vine', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.policy.registrationFields = [
      { name: 'fullName', type: 'string', required: true, maxLength: 100 },
    ]
    const plan = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content
    const mapper = config.slice(
      config.indexOf('const registrationFields:'),
      config.indexOf('const users =')
    )
    const executable = ts.transpileModule(`${mapper}\nreturn mapRegistrationFields`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText
    const map = new Function('E_ACCOUNT_KIT_INVALID_INPUT', executable)(
      E_ACCOUNT_KIT_INVALID_INPUT
    ) as (input: unknown) => Record<string, unknown>
    const validate = async (registrationData: unknown) => {
      const input = await socialRegistrationValidator.validate({
        continuation: 'pending-registration',
        registrationData,
      })
      return map(input.registrationData)
    }

    for (const [registrationData, field] of [
      [null, 'registrationData'],
      [[], 'registrationData'],
      [{ role: 'admin', fullName: 'Ada' }, 'registrationData.role'],
      [{ fullName: 7 }, 'registrationData.fullName'],
      [{ fullName: '   ' }, 'registrationData.fullName'],
      [{ fullName: 'x'.repeat(101) }, 'registrationData.fullName'],
    ] as const) {
      let caught: unknown
      try {
        await validate(registrationData)
      } catch (error) {
        caught = error
      }
      assert.instanceOf(caught, E_ACCOUNT_KIT_INVALID_INPUT)
      assert.include((caught as InstanceType<typeof E_ACCOUNT_KIT_INVALID_INPUT>).message, field)
      assert.deepEqual(mapManagedErrorResponse(caught), {
        status: 422,
        contentType: 'application/json',
        headers: { 'Vary': 'Accept', 'Cache-Control': 'no-store' },
        body: {
          errors: [{ code: 'E_ACCOUNT_KIT_INVALID_INPUT', message: 'Account request rejected.' }],
        },
      })
    }
    assert.deepEqual(await validate({ fullName: '  Ada  ' }), { fullName: 'Ada' })
  })

  test('magic-link sign-in asks for its destination and generates its config and routes', async ({
    assert,
  }) => {
    const answers: Record<string, string> = {
      'Enabled services': 'authentication,magicLinkLogin',
      'Managed endpoint groups': 'authentication,magicLinkLogin',
      'Existing guard strategy': 'access_tokens',
      'Existing guard name': 'api',
      'Token revocation': 'yes',
      'Application-owned protected': 'yes',
      'Delivery integration': 'custom',
      'magicLink relative': 'login/link',
    }
    const asked = await interactive(answers)
    assert.equal(asked.mail.destinations.magicLink, 'login/link')
    assert.deepEqual(requireSetupChoices(asked), asked)

    const { root, choices } = await fixture()
    choices.features.push('magicLinkLogin')
    choices.managed.push('magicLinkLogin')
    choices.mail.destinations.magicLink = 'account/magic-link'
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content!
    assert.include(config, '"magicLinkLogin"')
    assert.include(config, '"magicLink":"account/magic-link"')
    const routes = plan.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.content!
    assert.include(routes, '"magicLinkLogin"')

    delete choices.mail.destinations.magicLink
    choices.authentication = null
    const blocked = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.includeMembers(
      blocked.diagnostics.map(({ field, message }) => `${field}: ${message}`),
      [
        'authentication: Magic-link sign-in requires a selected existing guard',
        'mail.destinations.magicLink: Enabled email flow needs a relative frontend destination',
      ]
    )
  })

  test('custom mail omits unused deployment references and upgrades only the exact old template', async ({
    assert,
  }) => {
    const { choices, root } = await fixture()
    choices.mail.senderEnv = 'OLD_MAIL_FROM'
    choices.mail.transportEnv = 'OLD_MAILER'
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const path = '.env.account-kit.example'
    const selected = plan.changes.find((change) => change.path === path)!
    assert.notInclude(selected.content, 'OLD_MAIL_FROM')
    assert.notInclude(selected.content, 'OLD_MAILER')
    assert.include(selected.content, `${choices.mail.backendOriginEnv}=`)
    await applySetup(root, plan)

    const legacy = stripOwnedFileMarker(path, selected.content) + 'OLD_MAILER=\nOLD_MAIL_FROM=\n'
    await writeFile(join(root, path), legacy)
    const update = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.equal(update.changes.find((change) => change.path === path)?.action, 'update')

    await writeFile(join(root, path), legacy + '# edited by the application\n')
    choices.mail.appName = 'Daily Planet'
    const conflict = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.equal(conflict.changes.find((change) => change.path === path)?.action, 'conflict')
  })

  test('session management generates its config and routes and requires a guard', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.features.push('sessionManagement')
    choices.managed.push('sessionManagement')
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content!
    assert.include(config, '"sessionManagement"')
    const routes = plan.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.content!
    assert.include(routes, '"sessionManagement"')

    choices.authentication = null
    const blocked = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.include(
      blocked.diagnostics.map(({ field, message }) => `${field}: ${message}`),
      'authentication: Session management requires a selected existing guard'
    )
  })

  test('account export and deletion generate their config and routes; deletion needs email', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.features.push('dataExport', 'accountDeletion')
    choices.managed.push('dataExport', 'accountDeletion')
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const messages = (diagnostics: typeof plan.diagnostics) =>
      diagnostics.map(({ field, message }) => `${field}: ${message}`)
    const emailNeeded =
      'features: Account deletion sends a confirmation email; also select an email service such as passwordReset'
    assert.notInclude(messages(plan.diagnostics), emailNeeded)
    const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content!
    assert.include(config, '"dataExport"')
    assert.include(config, '"accountDeletion"')
    const routes = plan.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.content!
    assert.include(routes, '"accountDeletion"')

    choices.features = ['authentication', 'accountDeletion']
    const blocked = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.include(messages(blocked.diagnostics), emailNeeded)
  })

  test('generated mapper with omitted maxLength is semantically type-safe', async ({ assert }) => {
    await withFixture(async (choices, state, root) => {
      choices.policy.registrationFields = [{ name: 'fullName', type: 'string', required: true }]
      const plan = await planSetup(choices, state)
      const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content
      const mapper = config.slice(
        config.indexOf('const registrationFields:'),
        config.indexOf('const users =')
      )
      const file = join(root, 'mapper.ts')
      await writeFile(file, `class E_ACCOUNT_KIT_INVALID_INPUT extends Error {}\n${mapper}`)
      const program = ts.createProgram([file], {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2022,
      })
      assert.deepEqual(
        ts
          .getPreEmitDiagnostics(program)
          .map((issue) => ts.flattenDiagnosticMessageText(issue.messageText, '\n')),
        []
      )
    })
  }).timeout(10_000)

  test('optional registration fields ignore inherited object properties', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      choices.policy.registrationFields = [{ name: 'toString', type: 'string', required: false }]
      const plan = await planSetup(choices, state)
      assert.isFalse(
        plan.diagnostics.some(({ field }) => field === 'policy.registrationFields.0.name')
      )
      const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content
      const mapper = config.slice(
        config.indexOf('const registrationFields:'),
        config.indexOf('const users =')
      )
      const runnable = ts.transpileModule(
        `class E_ACCOUNT_KIT_INVALID_INPUT extends Error {}\n${mapper}\nreturn mapRegistrationFields`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
      ).outputText
      const map = new Function(runnable)() as (input: unknown) => Record<string, unknown>
      assert.deepEqual(map({}), {})
      assert.deepEqual(map({ toString: 'Only an own field' }), {
        toString: 'Only an own field',
      })
      assert.include(config, 'Object.prototype.hasOwnProperty.call(fields, field.name)')
    })
  })

  test('generates emailVerification completionMode and surfaces it in the policy summary', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const defaultPlan = await planSetup(choices, state)
      const defaultConfig = defaultPlan.changes.find(
        ({ path }) => path === 'config/account_kit.ts'
      )!.content
      // The default mode leaves the runtime default in charge, as 0.16.0 generated it.
      assert.notInclude(defaultConfig, 'emailVerification:')
      assert.include(defaultPlan.pillars.policy, 'completion mode set-password')
      choices.policy.emailVerificationCompletionMode = 'set-password'
      const explicitDefaultPlan = await planSetup(choices, state)
      assert.equal(
        explicitDefaultPlan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content,
        defaultConfig
      )

      choices.policy.emailVerificationCompletionMode = 'confirm-only'
      const confirmOnlyPlan = await planSetup(choices, state)
      const confirmOnlyConfig = confirmOnlyPlan.changes.find(
        ({ path }) => path === 'config/account_kit.ts'
      )!.content
      assert.include(confirmOnlyConfig, 'emailVerification: { completionMode: "confirm-only" },')
      assert.include(confirmOnlyPlan.pillars.policy, 'completion mode confirm-only')

      // Legacy saved choices that omit emailVerificationCompletionMode keep their generated config stable.
      const legacyChoices = structuredClone(choices)
      delete legacyChoices.policy.emailVerificationCompletionMode
      const legacyPlan = await planSetup(legacyChoices, state)
      const legacyConfig = legacyPlan.changes.find(
        ({ path }) => path === 'config/account_kit.ts'
      )!.content
      assert.notInclude(legacyConfig, 'emailVerification:')
      assert.include(legacyPlan.pillars.policy, 'completion mode set-password')

      // Reconfiguring from legacy saved choices with no changes preserves owner-edited config/account_kit.ts.
      state.existingChoices = legacyChoices
      state.files['config/account_kit.ts'] = `${legacyConfig}// owner customization\n`
      const unchangedLegacyPlan = await planSetup(legacyChoices, state)
      assert.deepEqual(unchangedLegacyPlan.differences, [])
      assert.equal(
        unchangedLegacyPlan.changes.find(({ path }) => path === 'config/account_kit.ts')!.action,
        'unchanged'
      )
      assert.isFalse(
        unchangedLegacyPlan.diagnostics.some(
          ({ field, severity }) => field === 'config/account_kit.ts' && severity === 'error'
        )
      )

      // Reconfiguring from legacy saved choices to confirm-only updates the owned config without conflict.
      state.existingChoices = legacyChoices
      state.files['config/account_kit.ts'] = legacyConfig
      const upgradedPlan = await planSetup(choices, state)
      const upgradedChange = upgradedPlan.changes.find(
        ({ path }) => path === 'config/account_kit.ts'
      )!
      assert.equal(upgradedChange.action, 'update')
      assert.include(
        upgradedChange.content,
        'emailVerification: { completionMode: "confirm-only" },'
      )

      // Disabling emailVerification omits completionMode from both config and summary.
      choices.features = ['authentication']
      choices.managed = []
      choices.policy.registration = 'closed'
      choices.policy.verificationRequired = false
      choices.policy.unverifiedActions = []
      choices.policy.emailVerificationCompletionMode = 'set-password'
      const withoutVerification = await planSetup(choices, state)
      const withoutVerificationConfig = withoutVerification.changes.find(
        ({ path }) => path === 'config/account_kit.ts'
      )!.content
      assert.notInclude(withoutVerificationConfig, 'emailVerification:')
      assert.notInclude(withoutVerification.pillars.policy, 'completion mode')
    })
  })
})
