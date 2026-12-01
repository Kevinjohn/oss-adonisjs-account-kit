import { AccountKitConfigResolution, resolveAccountKitConfig } from '../src/config_resolution.ts'
import { test } from '@japa/runner'
import { AccountKit, defineConfig } from '../src/account_kit.ts'
import { AccountKitCallbackConfiguration } from '../src/account_kit_callback_configuration.ts'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../src/errors.ts'
import type { AccountKitCallbacks, AccountKitConfig } from '../src/types.ts'
import { bootTestApp, type TestApp } from './helpers/app.ts'
import { allowAll, makeConfig, makeUsersAdapter } from './helpers/fakes.ts'

/** A full config without the fields the registry can supply. */
function plainConfig(overrides: Partial<AccountKitConfig> = {}): AccountKitConfig {
  const { users, authorize, onInvitationAccepted, ...rest } = makeConfig({ users: undefined })
  void [users, authorize, onInvitationAccepted]
  return { ...rest, ...overrides }
}

function callbacks(app: TestApp): Required<AccountKitCallbacks> {
  return {
    users: makeUsersAdapter(app.db, app.hash),
    authorize: allowAll,
    mapRegistrationFields: async () => ({}),
    onInvitationAccepted: async () => {},
    onCredentialsChangedTransaction: async () => {},
    onAccountDeletingTransaction: async () => {},
  }
}

async function withApp(run: (app: TestApp) => Promise<void>): Promise<void> {
  const app = await bootTestApp({ accountKitProvider: 'source' })
  try {
    await run(app)
  } finally {
    await app.close()
  }
}

async function rejection(
  run: () => Promise<unknown>
): Promise<InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>> {
  try {
    await run()
  } catch (error) {
    if (error instanceof E_ACCOUNT_KIT_INVALID_CONFIGURATION) return error
    throw error
  }
  throw new Error('Expected an E_ACCOUNT_KIT_INVALID_CONFIGURATION')
}

test.group('callback registry', () => {
  test('binds one registry singleton by class', async ({ assert }) => {
    await withApp(async ({ app }) => {
      const registry = await app.container.make(AccountKitCallbackConfiguration)
      assert.instanceOf(registry, AccountKitCallbackConfiguration)
      assert.equal(await app.container.make(AccountKitCallbackConfiguration), registry)
    })
  })

  test('registered callbacks reach the built account service', async ({ assert }) => {
    await withApp(async (app) => {
      const registered = callbacks(app)
      app.app.config.set('account_kit', defineConfig(plainConfig()))
      const registry = await app.app.container.make(AccountKitCallbackConfiguration)
      registry.register(async () => registered)
      await app.app.container.make(AccountKit)
      const config = (await resolveAccountKitConfig(app.app))!
      assert.equal(config.users, registered.users)
      assert.equal(await config.authorize.invite({} as never, {} as never), true)
      assert.isFunction(config.registration.mapFields)
      assert.equal(config.registration.availability, 'open')
      for (const hook of [
        'onInvitationAccepted',
        'onCredentialsChangedTransaction',
        'onAccountDeletingTransaction',
      ] as const)
        assert.isFunction(config[hook])
    })
  })

  test('a config with registered callbacks resolves once per application', async ({ assert }) => {
    await withApp(async (app) => {
      const registered = callbacks(app)
      app.app.config.set('account_kit', defineConfig(plainConfig()))
      const registry = await app.app.container.make(AccountKitCallbackConfiguration)
      registry.register(async () => registered)
      const first = await resolveAccountKitConfig(app.app)
      assert.equal(await resolveAccountKitConfig(app.app), first)
    })
  })

  test('shares an in-flight resolution and retries a transient callback failure', async ({
    assert,
  }) => {
    await withApp(async (app) => {
      const expected = callbacks(app)
      const failure = new Error('Callbacks temporarily unavailable')
      let calls = 0
      app.app.config.set('account_kit', defineConfig(plainConfig()))
      const registry = await app.app.container.make(AccountKitCallbackConfiguration)
      registry.register(async () => {
        if (++calls === 1) throw failure
        return expected
      })

      const resolution = await app.app.container.make(AccountKitConfigResolution)
      const first = resolution.resolve(app.app)
      const concurrent = resolution.resolve(app.app)
      assert.strictEqual(first, concurrent)
      const attempts = await Promise.allSettled([first, concurrent])
      for (const attempt of attempts)
        assert.deepEqual(attempt, { status: 'rejected', reason: failure })
      assert.equal(calls, 1)
      const recovered = await resolveAccountKitConfig(app.app)
      assert.strictEqual(recovered?.users, expected.users)
      assert.strictEqual(await resolveAccountKitConfig(app.app), recovered)
      assert.equal(calls, 2)
    })
  })

  test('returns the config that passed final validation when no callbacks were registered', async ({
    assert,
  }) => {
    await withApp(async (app) => {
      const input = makeConfig({ users: makeUsersAdapter(app.db, app.hash) })
      app.app.config.set('account_kit', defineConfig(input))
      input.minRequestMs = 321
      const resolved = await resolveAccountKitConfig(app.app)
      assert.equal(resolved?.minRequestMs, 321)
    })
  })

  test('refuses a second registration', async ({ assert }) => {
    const registry = new AccountKitCallbackConfiguration()
    registry.register(() => ({}))
    const error = await rejection(async () => registry.register(() => ({})))
    assert.equal(error.field, 'callbacks')
    assert.equal(error.message, 'account_kit: callbacks are already registered')
  })

  test('refuses a registration after the service was first resolved', async ({ assert }) => {
    await withApp(async (app) => {
      app.app.config.set(
        'account_kit',
        defineConfig(makeConfig({ users: makeUsersAdapter(app.db, app.hash) }))
      )
      await app.app.container.make(AccountKit)
      const registry = await app.app.container.make(AccountKitCallbackConfiguration)
      const error = await rejection(async () => registry.register(() => ({})))
      assert.equal(error.field, 'callbacks')
      assert.equal(
        error.message,
        'account_kit: callbacks must be registered before account_kit is first resolved'
      )
    })
  })

  test('refuses an account field set in both places, naming it', async ({ assert }) => {
    for (const field of [
      'users',
      'authorize',
      'registration.mapFields',
      'onInvitationAccepted',
      'onCredentialsChangedTransaction',
      'onAccountDeletingTransaction',
    ] as const) {
      await withApp(async (app) => {
        const registered = callbacks(app)
        const config =
          field === 'registration.mapFields'
            ? { registration: { availability: 'open' as const, mapFields: () => ({}) } }
            : { [field]: registered[field] }
        app.app.config.set('account_kit', defineConfig(plainConfig(config)))
        const registry = await app.app.container.make(AccountKitCallbackConfiguration)
        registry.register(() => registered)
        const error = await rejection(() => app.app.container.make(AccountKit))
        assert.equal(error.field, field)
        assert.equal(
          error.message,
          `account_kit: ${field} is set in both config/account_kit.ts and the registered callbacks`
        )
      })
    }
  })

  test('a required field missing from both places throws the same error as before', async ({
    assert,
  }) => {
    await withApp(async (app) => {
      app.app.config.set('account_kit', defineConfig(plainConfig({ authorize: allowAll })))
      const error = await rejection(() => app.app.container.make(AccountKit))
      assert.equal(error.field, 'users')
      assert.equal(error.message, 'account_kit: users adapter must be configured')
    })
    await withApp(async (app) => {
      app.app.config.set('account_kit', defineConfig(plainConfig()))
      const registry = await app.app.container.make(AccountKitCallbackConfiguration)
      registry.register(() => ({ users: makeUsersAdapter(app.db, app.hash) }))
      const error = await rejection(() => app.app.container.make(AccountKit))
      assert.equal(error.field, 'authorize.invite')
      assert.equal(error.message, 'account_kit: authorize.invite must be a function')
    })
  })

  test('refuses registered callbacks that are not an object', async ({ assert }) => {
    await withApp(async (app) => {
      app.app.config.set('account_kit', defineConfig(plainConfig()))
      const registry = await app.app.container.make(AccountKitCallbackConfiguration)
      registry.register(() => 'callbacks' as never)
      const error = await rejection(() => app.app.container.make(AccountKit))
      assert.equal(error.field, 'callbacks')
    })
  })

  test('a config that passes everything keeps working with nothing registered', async ({
    assert,
  }) => {
    await withApp(async (app) => {
      const config = defineConfig(makeConfig({ users: makeUsersAdapter(app.db, app.hash) }))
      app.app.config.set('account_kit', config)
      const service = await app.app.container.make(AccountKit)
      assert.equal(service, await app.app.container.make('account_kit.manager'))
      assert.equal(await resolveAccountKitConfig(app.app), await resolveAccountKitConfig(app.app))
    })
  })
})
