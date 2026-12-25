import { test } from '@japa/runner'
import { RuntimeException } from '@adonisjs/core/exceptions'
import { DateTime } from 'luxon'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../src/errors.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { resolveConfig } from '../src/config.ts'
import { expiresAt } from '../src/ttl.ts'
import { createActionUrls, type ActionUrlOptions } from '../src/action_urls.ts'
import type { AccountKitConfig } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
test.group('account kit configuration and service surface', (group) => {
  const kit = useTestApp(group)

  test('fills defaults while preserving supplied callbacks and nested overrides', ({ assert }) => {
    const input = makeConfig({
      users: makeUsersAdapter(kit.db, kit.hash),
      expiresIn: { passwordReset: '2h' },
      throttle: { requests: 2 },
    })
    const resolved = defineConfig(input)
    assert.equal(resolved.users, input.users)
    assert.deepEqual(
      Object.keys(resolved.authorize).sort(),
      Object.keys(input.authorize ?? {}).sort()
    )
    assert.deepEqual(Object.keys(resolved.notify).sort(), Object.keys(input.notify ?? {}).sort())
    assert.deepEqual(resolved.expiresIn, {
      passwordReset: '2h',
      emailVerification: '1h',
      invitation: '7d',
      emailChange: '1h',
      magicLink: '15m',
    })
    assert.deepEqual(resolved.throttle, { requests: 2, duration: '15m' })
    assert.equal(resolved.minRequestMs, 300)
    assert.equal(resolved.tokenSecretLength, 40)
    assert.deepEqual(input.expiresIn, { passwordReset: '2h' })
    assert.deepEqual(input.throttle, { requests: 2 })
  })

  test('omitted enabled capabilities leave registration and invitations disabled', ({ assert }) => {
    const input = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash), enabled: undefined })
    const resolved = defineConfig(input)
    assert.notInclude(resolved.enabled, 'registration')
    assert.notInclude(resolved.enabled, 'invitations')
  })

  test('registration availability is required in the public configuration type', ({
    expectTypeOf,
  }) => {
    expectTypeOf<Omit<AccountKitConfig, 'registration'>>().not.toExtend<AccountKitConfig>()
  })

  test('accepts token secret length boundaries and rejects invalid values', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    for (const length of [16, 64])
      assert.equal(defineConfig({ ...base, tokenSecretLength: length }).tokenSecretLength, length)
    for (const length of [0, 15, 65, 1.5, Number.NaN, Number.POSITIVE_INFINITY, -1])
      assert.throws(
        () => defineConfig({ ...base, tokenSecretLength: length }),
        /tokenSecretLength must be an integer from 16 to 64/
      )
  })

  test('rejects missing callbacks and invalid TTLs at configuration time', ({ assert }) => {
    const base = makeConfig({
      users: makeUsersAdapter(kit.db, kit.hash),
      enabled: ['passwordReset', 'emailVerification', 'invitations', 'emailPasswordManagement'],
    })
    assert.throws(
      () =>
        defineConfig({
          ...base,
          notify: { ...base.notify, passwordResetProvision: null },
        } as never),
      E_ACCOUNT_KIT_INVALID_CONFIGURATION
    )
    assert.throws(
      () => defineConfig({ ...base, users: { ...base.users, create: null } } as never),
      E_ACCOUNT_KIT_INVALID_CONFIGURATION
    )
    assert.throws(
      () => defineConfig({ ...base, expiresIn: { emailVerification: 'soon' } }),
      E_ACCOUNT_KIT_INVALID_CONFIGURATION
    )
    assert.throws(
      () => defineConfig({ ...base, expiresIn: { invitation: '0s' } }),
      E_ACCOUNT_KIT_INVALID_CONFIGURATION
    )
    assert.throws(
      () => defineConfig({ ...base, expiresIn: { passwordReset: '1000000000d' } }),
      E_ACCOUNT_KIT_INVALID_CONFIGURATION
    )
    for (const seconds of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => defineConfig({ ...base, expiresIn: { passwordReset: seconds } }),
        E_ACCOUNT_KIT_INVALID_CONFIGURATION
      )
    }
  })

  test('accepts numeric seconds with the same expiration as a duration string', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const duration = defineConfig({ ...base, expiresIn: { passwordReset: '1h' } })
    const seconds = defineConfig({ ...base, expiresIn: { passwordReset: 3600 } })
    const now = DateTime.utc(2026, 1, 2, 3, 4, 5)
    assert.equal(
      expiresAt(now, duration.expiresIn.passwordReset).toMillis(),
      expiresAt(now, seconds.expiresIn.passwordReset).toMillis()
    )
  })

  test('rejects invalid password reset timing and throttle configuration', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    for (const minRequestMs of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      assert.throws(() => defineConfig({ ...base, minRequestMs }), /minRequestMs/)
    }
    assert.equal(defineConfig({ ...base, minRequestMs: 0 }).minRequestMs, 0)

    for (const requests of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      assert.throws(
        () => defineConfig({ ...base, throttle: { requests } }),
        E_ACCOUNT_KIT_INVALID_CONFIGURATION
      )
    }
    for (const duration of ['soon', '0s', '1ms', '100000000d']) {
      assert.throws(
        () => defineConfig({ ...base, throttle: { duration } }),
        E_ACCOUNT_KIT_INVALID_CONFIGURATION
      )
    }
  })

  test('defaults usersTable to users and rejects non-identifier names', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    assert.equal(defineConfig(base).usersTable, 'users')
    assert.equal(defineConfig({ ...base, usersTable: 'accounts' }).usersTable, 'accounts')
    for (const usersTable of ['', 'users; drop table users', '1users', 'app.users']) {
      assert.throws(
        () => defineConfig({ ...base, usersTable }),
        E_ACCOUNT_KIT_INVALID_CONFIGURATION
      )
    }
  })

  test('reports invalid configuration as a RuntimeException', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const invalid = [
      { ...base, usersTable: 'bad-name' },
      { ...base, throttle: 'often' },
      { ...base, throttle: { requests: 0 } },
      { ...base, passwordPolicy: { minScore: 9 } },
      { ...base, authentication: { strategy: 'cookies' } },
      { ...base, sessionManagement: 'always' },
      { ...base, accountDeletion: { invitations: 'archive' } },
      { ...base, enabled: ['socialAuthentication'] },
    ]
    for (const config of invalid) {
      assert.throws(() => defineConfig(config as never), RuntimeException, /^account_kit: /)
    }
  })

  test('leaves the fields the callback registry can supply to be checked on resolution', ({
    assert,
  }) => {
    const { users, authorize, onInvitationAccepted, ...rest } = makeConfig({
      users: makeUsersAdapter(kit.db, kit.hash),
    })
    assert.isDefined(users && authorize && onInvitationAccepted)
    const resolved = defineConfig(rest)
    assert.isUndefined(resolved.users)
    assert.throws(() => resolveConfig(rest, false), /users adapter must be configured/)
    assert.throws(
      () => resolveConfig({ ...rest, users }, false),
      /authorize\.invite must be a function/
    )
    assert.throws(
      () => resolveConfig({ ...rest, users, authorize }, false),
      /onInvitationAccepted must be a function/
    )
  })

  test('identifies invalid configuration fields with a stable error code', ({ assert }) => {
    let error: unknown
    try {
      resolveConfig({} as never, false)
    } catch (caught) {
      error = caught
    }
    assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
    assert.instanceOf(error, RuntimeException)
    assert.equal(
      (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).code,
      'E_ACCOUNT_KIT_INVALID_CONFIGURATION'
    )
    assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field, 'users')
  })

  test('rejects action URLs without a destination an enabled capability needs', ({ assert }) => {
    const urls = (destinations: ActionUrlOptions['destinations']) =>
      createActionUrls({
        backendOrigin: 'https://api.example.test',
        appFrontendUrl: 'https://app.example.test',
        destinations,
        environment: 'test',
      })
    const config = (destinations: ActionUrlOptions['destinations']) =>
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        enabled: ['magicLinkLogin'],
        authentication: { strategy: 'session', guard: 'web' },
        urls: urls(destinations),
      })
    let error: unknown
    try {
      defineConfig(config({ passwordReset: 'reset-password' }))
    } catch (caught) {
      error = caught
    }
    assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
    assert.equal(
      (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field,
      'urls.magicLink'
    )
    assert.doesNotThrow(() => defineConfig(config({ magicLink: 'magic-link' })))
  })

  test('preserves the cause when a throttle duration cannot be parsed', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    let error: unknown
    try {
      defineConfig({ ...base, throttle: { duration: 'soon' } })
    } catch (caught) {
      error = caught
    }
    assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
    assert.equal(
      (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field,
      'throttle.duration'
    )
    assert.instanceOf((error as Error).cause, Error)
  })

  test('names the configured field when a duration is invalid', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const session = { strategy: 'session', guard: 'web' } as const
    const cases: Array<[Partial<AccountKitConfig>, string]> = [
      [{ expiresIn: { magicLink: 'soon' } }, 'expiresIn.magicLink'],
      [
        { authentication: { strategy: 'access_tokens', guard: 'api', tokenExpiresIn: 0 } },
        'authentication.tokenExpiresIn',
      ],
      [
        {
          authentication: {
            ...session,
            identityLimit: { requests: 5, duration: '1m', blockDuration: 'soon' },
          },
        },
        'authentication.identityLimit.blockDuration',
      ],
      [
        {
          enabled: ['sessionManagement'],
          authentication: session,
          sessionManagement: { idleExpiry: 'soon' },
        },
        'sessionManagement.idleExpiry',
      ],
    ]
    for (const [overrides, field] of cases) {
      let error: unknown
      try {
        defineConfig({ ...base, ...overrides })
      } catch (caught) {
        error = caught
      }
      assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION, field)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field, field)
    }
  })

  test('rejects a supplied non-function credential callback', ({ assert }) => {
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    assert.throws(
      () => defineConfig({ ...base, onCredentialsChanged: 'not a callback' } as never),
      E_ACCOUNT_KIT_INVALID_CONFIGURATION
    )
  })

  test('uses defaults when nested optional values are explicitly undefined', ({ assert }) => {
    const input = makeConfig({
      users: makeUsersAdapter(kit.db, kit.hash),
      expiresIn: {
        passwordReset: undefined,
        emailVerification: undefined,
        invitation: undefined,
        emailChange: undefined,
      },
      throttle: { requests: undefined, duration: undefined },
    })
    const resolved = defineConfig(input)
    assert.deepEqual(resolved.expiresIn, {
      passwordReset: '1h',
      emailVerification: '1h',
      invitation: '7d',
      emailChange: '1h',
      magicLink: '15m',
    })
    assert.deepEqual(resolved.throttle, { requests: 5, duration: '15m' })
  })

  test('keeps prototype callbacks and binds them to the object the application passed', ({
    assert,
  }) => {
    class Notify {
      prefix = 'x'
      passwordResetProvision() {
        return this.prefix
      }
    }
    const resolved = defineConfig(
      makeConfig({
        enabled: [],
        users: makeUsersAdapter(kit.db, kit.hash),
        notify: new Notify() as unknown as AccountKitConfig['notify'],
      })
    )
    assert.equal((resolved.notify.passwordResetProvision as unknown as () => string)(), 'x')
  })

  test('binds top-level hooks to the configuration object the application passed', async ({
    assert,
  }) => {
    const seen: unknown[] = []
    const input = Object.assign(makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) }), {
      onLifecycleNotification(this: unknown) {
        seen.push(this)
        return Promise.resolve()
      },
    })
    const resolved = defineConfig(input)
    await resolved.onLifecycleNotification?.({} as never)
    assert.lengthOf(seen, 1)
    assert.strictEqual(seen[0], input)
  })

  test('keeps a prototype invitation hook on a class-instance configuration', async ({
    assert,
  }) => {
    let called = false
    class Hooks {
      onInvitationAccepted() {
        called = true
        return Promise.resolve()
      }
    }
    const base = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    delete (base as Partial<AccountKitConfig>).onInvitationAccepted
    const input = Object.assign(new Hooks(), base) as AccountKitConfig
    const resolved = defineConfig(input)
    await resolved.onInvitationAccepted({} as never, {} as never, {} as never)
    assert.isTrue(called)
  })

  test('resolves inherited users, social settings and optional hooks by name', async ({
    assert,
  }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const socialAuthentication = { providers: {} }
    const seen: string[] = []
    class Configuration {
      #marker = 'class'
      get users() {
        return users
      }
      get socialAuthentication() {
        return socialAuthentication
      }
      get emailConstraint() {
        return 'users_email_unique'
      }
      async onLifecycleNotification() {
        seen.push(this.#marker)
      }
      async exportAccountData() {
        return this.#marker
      }
    }
    const base = makeConfig({ users, enabled: [] })
    delete (base as Partial<AccountKitConfig>).users
    const resolved = defineConfig(Object.assign(new Configuration(), base))
    assert.strictEqual(resolved.users, users)
    assert.deepEqual(resolved.socialAuthentication, socialAuthentication)
    assert.equal(resolved.emailConstraint, 'users_email_unique')
    await resolved.onLifecycleNotification?.({} as never)
    assert.deepEqual(seen, ['class'])
    assert.equal(await resolved.exportAccountData?.({} as never, {} as never), 'class')
  })

  test('freezes the configuration it constructs and never the application objects', ({
    assert,
  }) => {
    const input = makeConfig({
      users: makeUsersAdapter(kit.db, kit.hash),
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })
    const resolved = defineConfig(input)
    assert.isTrue(Object.isFrozen(resolved))
    assert.isTrue(Object.isFrozen(resolved.enabled))
    assert.isTrue(Object.isFrozen(resolved.expiresIn))
    assert.isTrue(Object.isFrozen(resolved.throttle))
    assert.isTrue(Object.isFrozen(resolved.invitationThrottle))
    assert.isTrue(Object.isFrozen(resolved.invitationThrottle.sendActor))
    assert.isTrue(Object.isFrozen(resolved.authorize))
    assert.isTrue(Object.isFrozen(resolved.urls))
    assert.isTrue(Object.isFrozen(resolved.notify))
    assert.isTrue(Object.isFrozen(resolved.passwordPolicy))
    assert.isTrue(Object.isFrozen(resolved.authentication))
    assert.isTrue(Object.isFrozen(resolved.authentication?.clientLimit))
    assert.isTrue(Object.isFrozen(resolved.authentication?.identityLimit))
    assert.isTrue(Object.isFrozen(resolved.authentication?.tokenAbilities))
    assert.isTrue(Object.isFrozen(resolved.registration))
    assert.isFalse(Object.isFrozen(input))
    assert.isFalse(Object.isFrozen(input.users))
    assert.isFalse(Object.isFrozen(input.registration))
    assert.strictEqual(resolved.users, input.users)
    // A later write to the application's object does not reach the checked copy.
    input.registration.availability = 'bogus' as never
    assert.equal(resolved.registration.availability, 'open')
  })

  test('freezes social policy and preserves provider callback receivers', async ({ assert }) => {
    class Provider {
      #url = 'https://provider.example'

      async authorizationUrl() {
        return this.#url
      }

      async resolve() {
        return { subject: 'subject', email: null, emailVerified: false }
      }
    }
    const host = new Provider()
    const providers = { github: host }
    const socialAuthentication = { providers }
    const config = defineConfig(
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        authentication: { strategy: 'session', guard: 'web' },
        enabled: ['socialAuthentication', 'emailVerification'],
        socialAuthentication,
      })
    )
    const resolved = config.socialAuthentication!
    assert.isTrue(Object.isFrozen(resolved))
    assert.isTrue(Object.isFrozen(resolved.providers))
    assert.isTrue(Object.isFrozen(resolved.providers.github))
    assert.isFalse(Object.isFrozen(host))
    providers.github = new Provider()
    host.authorizationUrl = async () => 'https://other.example'
    assert.equal(
      await resolved.providers.github?.authorizationUrl('state'),
      'https://provider.example'
    )
  })

  test('keeps a registration availability defined on a class', async ({ assert }) => {
    class Registration {
      get availability() {
        return 'closed' as const
      }
    }
    const resolved = defineConfig(
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        registration: new Registration(),
      })
    )
    assert.equal(resolved.registration.availability, 'closed')
  })
})
