import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Kernel } from '@adonisjs/core/ace'
import { test } from '@japa/runner'

const execFileAsync = promisify(execFile)
import type { VerificationInspectInput } from '../src/types.ts'
import type {
  CurrentAccount,
  CurrentAccountInput,
  Trx,
} from '@kevinjohn/adonisjs-account-kit/types'
import type { AccountKitCommandsLoader } from '../src/types_commands.ts'
import { bootTestApp } from './helpers/app.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
import { stubGuard } from './helpers/managed_http_fakes.ts'
import { resetSchema } from './helpers/schema.ts'

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('build excludes tests and tooling directories', async ({ assert }) => {
    const entries = await readdir(new URL('../build/', import.meta.url))
    for (const directory of ['tests', 'bin']) assert.notInclude(entries, directory)
  })

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('loads every built public export and resolves the built class through the built provider', async ({
    assert,
    expectTypeOf,
  }) => {
    const root = await import('@kevinjohn/adonisjs-account-kit')
    const types = await import('@kevinjohn/adonisjs-account-kit/types')
    const authTypesPath = '@kevinjohn/adonisjs-account-kit/types/auth'
    const authTypes = await import(authTypesPath)
    const errors = await import('@kevinjohn/adonisjs-account-kit/errors')
    const provider = await import('@kevinjohn/adonisjs-account-kit/account_kit_provider')
    const adapter = await import('@kevinjohn/adonisjs-account-kit/adapters/lucid')
    const sql = await import('@kevinjohn/adonisjs-account-kit/adapters/sql')
    const drizzle = await import('@kevinjohn/adonisjs-account-kit/adapters/drizzle')
    const prisma = await import('@kevinjohn/adonisjs-account-kit/adapters/prisma')
    const testingPath = '@kevinjohn/adonisjs-account-kit/testing'
    const testing: typeof import('../src/testing/main.ts') = await import(testingPath)
    const contract = await import('@kevinjohn/adonisjs-account-kit/testing/adapter_contract')
    const commands = await import('@kevinjohn/adonisjs-account-kit/commands')
    const defineCommands = await import('@kevinjohn/adonisjs-account-kit/define_commands')
    const auth = await import('@kevinjohn/adonisjs-account-kit/auth')
    const http = await import('@kevinjohn/adonisjs-account-kit/http')
    const transactionHelpers = await import('@kevinjohn/adonisjs-account-kit/transaction')
    const ally = await import('@kevinjohn/adonisjs-account-kit/ally')
    const capture = await import('@kevinjohn/adonisjs-account-kit/testing/notifications')
    assert.isFunction(root.AccountKit)
    assert.isFunction(root.defineConfig)
    assert.isFunction(root.AccountKitCallbackConfiguration)
    assert.isFunction(root.configure)
    assert.isFunction(root.createAllySocialProvider)
    assert.equal(ally.createAllySocialProvider, root.createAllySocialProvider)
    assert.lengthOf(Object.keys(types), 0)
    assert.lengthOf(Object.keys(authTypes), 0)
    for (const [name, Constructor] of Object.entries(errors)) {
      if (!name.startsWith('E_')) continue
      assert.equal(root.errors[name as keyof typeof root.errors], Constructor, name)
      assert.match(Constructor.name, /Exception$/)
    }
    assert.notProperty(root, 'InvalidTokenError')
    assert.notProperty(errors, 'InvalidTokenError')
    assert.isFunction(errors.E_ACCOUNT_KIT_THROTTLED)
    assert.equal(root.errors.E_ACCOUNT_KIT_THROTTLED, errors.E_ACCOUNT_KIT_THROTTLED)
    assert.equal(root.E_ACCOUNT_KIT_THROTTLED, errors.E_ACCOUNT_KIT_THROTTLED)
    assert.isFunction(provider.default)
    assert.notProperty(
      JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).exports,
      './providers/account_kit_provider'
    )
    const retiredProviderPath = '@kevinjohn/adonisjs-account-kit/providers/account_kit_provider'
    await assert.rejects(() => import(retiredProviderPath), /not defined by \"exports\"/)
    assert.isFunction(adapter.createLucidAdapter)
    assert.isFunction(sql.createSqlUsersAdapter)
    assert.isFunction(drizzle.createDrizzleAdapter)
    assert.isFunction(prisma.createPrismaAdapter)
    assert.isFunction(contract.usersAdapterContract)
    assert.isFunction(capture.captureNotifications)
    assert.isFunction(root.createLogNotifications)
    assert.isFunction(commands.getMetaData)
    assert.isFunction(commands.getCommand)
    expectTypeOf(commands.getMetaData).toEqualTypeOf<AccountKitCommandsLoader['getMetaData']>()
    expectTypeOf(commands.getCommand).toEqualTypeOf<AccountKitCommandsLoader['getCommand']>()
    assert.isFunction(defineCommands.defineCommands)
    assert.isFunction(auth.accountKitSessionGuard)
    assert.notProperty(http, 'ManagedRoutes')
    assert.isFunction(http.createManagedGuard)
    assert.isFunction(transactionHelpers.TransactionManager)
    assert.isFunction(transactionHelpers.sqlTimestamp)
    assert.isFunction(transactionHelpers.readTimestamp)
    assert.isFunction(transactionHelpers.readIsoTimestamp)
    for (const middleware of [
      await import('@kevinjohn/adonisjs-account-kit/middleware/managed_account'),
      await import('@kevinjohn/adonisjs-account-kit/middleware/proof_headers'),
      await import('@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session'),
    ])
      assert.isFunction(middleware.default.prototype.handle)
    const rootCommandList = await commands.getMetaData()
    assert.deepEqual(rootCommandList.map((command) => command.commandName).sort(), [
      'account-kit:doctor',
      'account-kit:invite',
      'account-kit:openapi',
      'account-kit:prune',
      'account-kit:reset-link',
      'account-kit:retirement-impact',
      'account-kit:setup',
    ])
    for (const metadata of rootCommandList) {
      const command = await commands.getCommand(metadata)
      assert.equal(command?.commandName, metadata.commandName)
    }
    const filtered = await defineCommands.defineCommands({ exclude: ['account-kit:prune'] })()
    assert.deepEqual(
      await filtered.getMetaData(),
      rootCommandList.filter((command) => command.commandName !== 'account-kit:prune')
    )
    const built = await bootTestApp({ accountKitProvider: 'build' })
    try {
      await resetSchema(built)
      await built.limiter.clear()
      const transactions = new transactionHelpers.TransactionManager(built.db)
      const stamped = await transactions.run(async (trx) => {
        const [inserted] = await trx
          .table('users')
          .insert({
            email: 'built@example.test',
            password: null,
            created_at: transactionHelpers.sqlTimestamp(trx, DateTime.utc()),
          })
          .returning('id')
        const id = typeof inserted === 'object' ? inserted.id : inserted
        await transactions.lockRow(trx, 'users', id)
        return transactionHelpers.readTimestamp(
          transactionHelpers.sqlTimestamp(trx, DateTime.utc())
        )
      })
      assert.isTrue(stamped!.isValid)
      built.app.config.set(
        'account_kit',
        root.defineConfig(
          makeConfig({
            users: makeUsersAdapter(built.db, built.hash),
            authentication: { strategy: 'session', guard: 'web' },
          })
        )
      )
      const first = await built.app.container.make(root.AccountKit)
      const second = await built.app.container.make(root.AccountKit)
      assert.equal(first, second)
      assert.instanceOf(first, root.AccountKit)
      assert.isFunction(errors.E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED)
      assert.equal(
        root.E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED,
        errors.E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED
      )
      assert.equal(
        root.errors.E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED,
        errors.E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED
      )
      await assert.rejects(
        () => first.authentication.inspectAccountAccess({ userId: 999999, requireActive: true }),
        errors.E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED
      )
      const service = await import('@kevinjohn/adonisjs-account-kit/services/main')
      assert.equal(service.default, first)
      const currentInTransaction = service.default.authentication.currentInTransaction
      expectTypeOf(currentInTransaction).toEqualTypeOf<
        (input: CurrentAccountInput, trx: Trx) => Promise<CurrentAccount>
      >()
      const user = await built.db.from('users').where('email', 'built@example.test').firstOrFail()
      const currentAccount = await built.db.transaction((trx) =>
        currentInTransaction({ userId: user.id, revision: null }, trx)
      )
      assert.equal(currentAccount.email, 'built@example.test')
      {
        using fake = await testing.fakeAccountKit(built.app, {
          emailVerification: {
            inspect: async (input) => {
              expectTypeOf(input).toEqualTypeOf<VerificationInspectInput>()
              return true
            },
          },
        })
        assert.isFunction(fake.restore)
        assert.isTrue(await service.default.emailVerification.inspect({ token: 'unissued-token' }))
      }
      assert.isFalse(await service.default.emailVerification.inspect({ token: 'unissued-token' }))

      const managedRoutes = await import('@kevinjohn/adonisjs-account-kit/services/managed_routes')
      assert.equal(
        managedRoutes.default,
        await built.app.container.make('account_kit.managed_routes')
      )

      const ace = new Kernel(built.app)
      ace.addLoader(commands as never)
      await ace.handle(['account-kit:prune', '--dry-run'])
    } finally {
      await built.close()
    }
  })

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('compiles the optional auth type through its built public export', async ({ assert }) => {
    const { default: ts } = await import('typescript')
    const entry = fileURLToPath(new URL('../auth_types_consumer.ts', import.meta.url))
    const source = `import { accountKitSessionGuard } from '@kevinjohn/adonisjs-account-kit/auth'
import type { AccountKitSessionGuard } from '@kevinjohn/adonisjs-account-kit/types/auth'
import type { SessionUserProviderContract } from '@adonisjs/auth/types/session'
declare const guard: AccountKitSessionGuard<SessionUserProviderContract<unknown>>
const authenticated: Promise<unknown> = guard.authenticate()
void authenticated
void accountKitSessionGuard
`
    const options = {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ESNext,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    }
    const host = ts.createCompilerHost(options)
    const getSourceFile = host.getSourceFile.bind(host)
    host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
      file === entry
        ? ts.createSourceFile(file, source, languageVersion, true)
        : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile)
    const program = ts.createProgram([entry], options, host)
    assert.deepEqual(
      ts
        .getPreEmitDiagnostics(program)
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
      []
    )
  }).timeout(30_000)

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('built proof-headers middleware and provider serve an ordinary request without VineJS', async ({
    assert,
  }) => {
    const repoRoot = fileURLToPath(new URL('../', import.meta.url))
    const script = `
      import module from 'node:module'
      module.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === '@vinejs/vine' || specifier.startsWith('@vinejs/vine/')) {
            const error = new Error("Cannot find package '@vinejs/vine'")
            error.code = 'ERR_MODULE_NOT_FOUND'
            throw error
          }
          return nextResolve(specifier, context)
        },
      })

      const { IgnitorFactory } = await import('@adonisjs/core/factories')
      const { HttpContextFactory, RouterFactory } = await import('@adonisjs/core/factories/http')
      const { default: ManagedProofHeadersMiddleware } = await import(
        '@kevinjohn/adonisjs-account-kit/middleware/proof_headers'
      )

      const ignitor = new IgnitorFactory().withCoreProviders().withCoreConfig().merge({
        rcFileContents: {
          providers: [() => import('@kevinjohn/adonisjs-account-kit/account_kit_provider')],
        },
      }).create(new URL('./', import.meta.url))
      const app = ignitor.createApp('web')
      try {
        await app.init()
        await app.boot()

        const router = new RouterFactory().create()
        const context = new HttpContextFactory().merge({ method: 'GET', url: '/health' }).create()
        const resolver = app.container.createResolver()
        resolver.bindValue('router', router)
        context.containerResolver = resolver

        const middleware = new ManagedProofHeadersMiddleware()
        const result = await middleware.handle(context, async () => 'ok')
        if (result !== 'ok') throw new Error('Expected next() result')
        if (context.response.getHeader('Cache-Control') !== undefined) {
          throw new Error('Unexpected Cache-Control header on ordinary route')
        }
        console.log('BUILT_SERVED_WITHOUT_VINE')
      } finally {
        await ignitor.terminate()
      }
    `

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: repoRoot,
      }
    )
    assert.include(stdout, 'BUILT_SERVED_WITHOUT_VINE')
  }).timeout(30_000)

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('built managed routes load the lazy handlers chunk on first dispatch', async ({
    assert,
    cleanup,
  }) => {
    const root = await import('@kevinjohn/adonisjs-account-kit')
    const built = await bootTestApp({ accountKitProvider: 'build' })
    cleanup(() => built.close())

    await resetSchema(built)
    await built.limiter.clear()
    built.app.config.set(
      'account_kit',
      root.defineConfig(
        makeConfig({
          users: makeUsersAdapter(built.db, built.hash),
          authentication: { strategy: 'session', guard: 'web' },
        })
      )
    )

    const router = await built.app.container.make('router')
    const managedRoutes = await built.app.container.make('account_kit.managed_routes')
    managedRoutes.register(router, {
      prefix: '/api/v1',
      enabled: ['emailVerification'],
      kit: () => built.app.container.make(root.AccountKit),
      guard: stubGuard(),
    })

    const server = await built.app.container.make('server')
    server.use([
      async () => ({
        default: class TestJsonAndCsrfMiddleware {
          async handle(ctx: HttpContext, next: () => Promise<unknown>) {
            const chunks: Buffer[] = []
            for await (const chunk of ctx.request.request) chunks.push(chunk as Buffer)
            if (chunks.length > 0)
              ctx.request.updateBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            Object.assign(ctx.request, {
              csrfToken: 'test-csrf',
              validateUsing:
                ctx.request.validateUsing ??
                ((
                  validator: { validate(data: unknown): Promise<unknown> },
                  options?: { data?: unknown }
                ) => validator.validate(options?.data ?? ctx.request.body())),
            })
            return next()
          }
        },
      }),
    ])
    await server.boot()
    const listener = createServer(server.handle.bind(server))
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
    cleanup(() => new Promise<void>((resolve) => listener.close(() => resolve())))

    const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/v1/auth/email-verification/inspect`
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'accept': 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'unissued-token' }),
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), {
      errors: [
        { code: 'E_ACCOUNT_KIT_INVALID_EMAIL_TOKEN', message: 'This link is invalid or expired.' },
      ],
    })
  })
