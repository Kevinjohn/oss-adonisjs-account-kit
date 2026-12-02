import { test } from '@japa/runner'
import { AccountKit } from '../src/account_kit.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import {
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_REGISTRATION_ADMISSION_REQUIRED,
  E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVALID_TOKEN,
} from '../src/errors.ts'
import { useTestApp } from './helpers/app.ts'
import {
  insertUser,
  makeConfig,
  makeService,
  makeUsersAdapter,
  tokenFrom,
} from './helpers/fakes.ts'

test.group('registration', (group) => {
  const kit = useTestApp(group)

  test('normalizes email, maps only trusted fields, and creates an inactive password account', async ({
    assert,
  }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const created: unknown[] = []
    const config = defineConfig(
      makeConfig({
        users: {
          ...users,
          async create(attrs, trx) {
            created.push(attrs)
            return users.create(attrs, trx)
          },
        },
        enabled: ['registration', 'emailVerification'],
        registration: {
          availability: 'open',
          mapFields: async (input) => ({ displayName: (input as { name: string }).name }),
        },
      })
    )
    const account = new AccountKit({
      config,
      db: kit.db,
      limiter: kit.limiter,
    })
    const user = await account.registration.register({
      email: '  PERSON@Example.Test ',
      password: 'password123',
      registrationData: { name: 'Pat', role: 'admin' },
    })
    assert.equal(user.email, 'person@example.test')
    assert.equal(user.unverifiedEmail, user.email)
    assert.isNull(user.emailVerifiedAt)
    assert.isTrue(user.hasPassword)
    assert.deepEqual((created[0] as { registrationData: unknown }).registrationData, {
      displayName: 'Pat',
    })
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.unverified_email, row.email)
    assert.isNull(row.email_verified_at)
  })

  test('rejects untrusted fields and protected mapping outputs before creating a user', async ({
    assert,
  }) => {
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
    })
    await assert.rejects(
      () =>
        service.account.registration.register({
          email: 'person@example.test',
          password: 'password123',
          registrationData: { role: 'admin' },
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    for (const field of ['role', 'credentials_changed_at', 'credentialsChangedAt']) {
      const mapped = makeService(kit, {
        enabled: ['registration'],
        registration: { availability: 'open', mapFields: async () => ({ [field]: 'x' }) },
      })
      await assert.rejects(
        () =>
          mapped.account.registration.register({
            email: 'person@example.test',
            password: 'password123',
            registrationData: {},
          }),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
    }
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('users')).length, 0)
  })

  test('runs required-field mapping when registrationData is omitted', async ({ assert }) => {
    const required = makeService(kit, {
      enabled: ['registration'],
      registration: {
        availability: 'open',
        mapFields: async (input) => {
          if (!input) throw new E_ACCOUNT_KIT_INVALID_INPUT('Profile is required')
          return input as Record<string, unknown>
        },
      },
    })
    await assert.rejects(
      () =>
        required.account.registration.register({
          email: 'missing@example.test',
          password: 'password123',
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    assert.lengthOf(await kit.db.from('users'), 0)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
  })

  test('rejects object instances returned by registration mapping', async ({ assert }) => {
    const instance = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open', mapFields: async () => new Date() as never },
    })
    await assert.rejects(
      () =>
        instance.account.registration.register({
          email: 'instance@example.test',
          password: 'password123',
          registrationData: {},
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    assert.lengthOf(await kit.db.from('users'), 0)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
  })

  test('enforces closed availability and disabled capability without writing', async ({
    assert,
  }) => {
    const closed = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'closed' },
    })
    await assert.rejects(
      () =>
        closed.account.registration.register({
          email: 'person@example.test',
          password: 'password123',
        }),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
    const disabled = makeService(kit, {
      enabled: ['emailVerification'],
      registration: { availability: 'open' },
    })
    await assert.rejects(
      () =>
        disabled.account.registration.register({
          email: 'person@example.test',
          password: 'password123',
        }),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('users')).length, 0)
  })

  test('requires an explicit transactional admission policy in application mode', async ({
    assert,
  }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    assert.throws(
      () => defineConfig(makeConfig({ users, enabled: ['registration'], registration: undefined })),
      'registration.availability must be open, closed, or application'
    )
    assert.throws(
      () => defineConfig(makeConfig({ users, registration: undefined })),
      'registration.availability must be open, closed, or application'
    )
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'application' },
    })
    const signup = { email: 'DIANA.PRINCE@Example.test', password: 'password123' }
    await assert.rejects(
      () => service.account.registration.register(signup),
      E_ACCOUNT_KIT_REGISTRATION_ADMISSION_REQUIRED
    )
    assert.isEmpty(await kit.db.from('users'))
    assert.isEmpty(await kit.db.from('email_verification_tokens'))
    assert.isEmpty(service.recorder.calls)

    const user = await service.account.registration.register(signup, async ({ email }, trx) => {
      assert.equal(email, 'diana.prince@example.test')
      assert.isEmpty(await trx.from('users').where('email', email))
    })
    assert.equal(user.email, 'diana.prince@example.test')
    assert.lengthOf(service.recorder.calls, 1)
  })

  test('registration-only leaves activation completion to the host', async ({ assert }) => {
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
    })
    const user = await service.account.registration.register({
      email: 'host-owned@example.test',
      password: 'password123',
    })
    const proof = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .first()
    assert.equal(user.unverifiedEmail, user.email)
    assert.isNotNull(proof)
    assert.lengthOf(service.recorder.calls, 1)
    const notification = service.recorder.calls[0]
    assert.equal(notification.method, 'accountActivationProvision')
    assert.isString(notification.args[1])
    const token = tokenFrom(notification.args[1])
    await assert.rejects(
      () => service.account.emailVerification.complete({ token, password: 'password123' }),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
  })

  test('rolls back account creation when its transaction fails', async ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
      users: {
        ...users,
        async create(attrs, trx) {
          await users.create(attrs, trx)
          throw new Error('injected transaction failure')
        },
      },
    })
    await assert.rejects(
      () =>
        service.account.registration.register({
          email: 'rollback@example.test',
          password: 'password123',
        }),
      'injected transaction failure'
    )
    assert.lengthOf(await kit.db.from('users'), 0)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
    assert.lengthOf(service.recorder.calls, 0)
  })

  test('reports every existing account state with the same email field error', async ({
    assert,
  }) => {
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
    })
    await service.account.registration.register({
      email: 'person@example.test',
      password: 'password123',
    })
    for (const state of [
      { password: 'password123', pending: null },
      { password: null, pending: null },
      { password: null, pending: 'person@example.test' },
    ]) {
      await kit.db
        .from('users')
        .where('email', 'person@example.test')
        .update({ password: state.password, unverified_email: state.pending })
      await assert.rejects(
        () =>
          service.account.registration.register({
            email: 'PERSON@example.test',
            password: 'password123',
          }),
        E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED
      )
    }
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('users')).length, 1)
    assert.equal(E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED.status, 422)
  })

  test('maps a database uniqueness race after an empty email precheck', async ({ assert }) => {
    const first = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
    })
    await first.account.registration.register({
      email: 'race@example.test',
      password: 'password123',
    })
    const users = makeUsersAdapter(kit.db, kit.hash)
    const racing = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
      users: { ...users, findByEmail: async () => null },
    })
    await assert.rejects(
      () =>
        racing.account.registration.register({
          email: 'RACE@example.test',
          password: 'password123',
        }),
      E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED
    )
    assert.lengthOf(await kit.db.from('users'), 1)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 1)
    assert.lengthOf(racing.recorder.calls, 0)
  })

  test('concurrent requests create one account and one verification delivery', async ({
    assert,
  }) => {
    const service = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: { availability: 'open' },
    })
    const results = await Promise.allSettled([
      service.account.registration.register({
        email: 'same@example.test',
        password: 'password123',
      }),
      service.account.registration.register({
        email: ' SAME@example.test ',
        password: 'password123',
      }),
    ])
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
    assert.equal(
      results.filter(
        (result) =>
          result.status === 'rejected' &&
          result.reason instanceof E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED
      ).length,
      1
    )
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('users')).length, 1)
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('email_verification_tokens')).length, 1)
    assert.equal(
      service.recorder.calls.filter((call) => call.method === 'accountActivationProvision').length,
      1
    )
  })

  test('delivery failure leaves the proof committed and enables immediate resend', async ({
    assert,
  }) => {
    const service = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: { availability: 'open' },
    })
    service.recorder.failOn('accountActivationProvision')
    await assert.rejects(
      () =>
        service.account.registration.register({
          email: 'diana.prince@example.test',
          password: 'password123',
        }),
      E_ACCOUNT_KIT_DELIVERY
    )
    const row = await kit.db.from('users').where('email', 'diana.prince@example.test').first()
    assert.exists(row)
    const activationCalls = () =>
      service.recorder.calls.filter((call) => call.method === 'accountActivationProvision')
    assert.lengthOf(activationCalls(), 1)
    const failedToken = tokenFrom(activationCalls()[0].args[1])
    const committedProof = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', row.id)
      .first()
    assert.exists(committedProof)
    assert.isTrue(await service.account.emailVerification.inspect({ token: failedToken }))
    service.recorder.failOn(null)
    assert.equal(await service.account.emailVerification.send({ userId: row.id }), 'sent')
    assert.lengthOf(activationCalls(), 2)
    const deliveredToken = tokenFrom(activationCalls()[1].args[1])
    assert.notEqual(deliveredToken, failedToken)
    const replacement = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', row.id)
      .first()
    assert.notEqual(replacement.hash, committedProof.hash)
    assert.equal(await service.account.emailVerification.send({ userId: row.id }), 'sent')
    assert.lengthOf(activationCalls(), 2)
    assert.isFalse(await service.account.emailVerification.inspect({ token: failedToken }))
    await assert.rejects(
      () =>
        service.account.emailVerification.complete({
          token: failedToken,
          password: 'newpassword123',
        }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.isTrue(await service.account.emailVerification.inspect({ token: deliveredToken }))
    assert.equal(
      await service.account.emailVerification.complete({
        token: deliveredToken,
        password: 'newpassword123',
      }),
      'verified'
    )
    assert.isFalse(await service.account.emailVerification.inspect({ token: deliveredToken }))
  })

  test('new-password policy rejects weak registration while defaults accept the service bounds', async ({
    assert,
  }) => {
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
      passwordPolicy: { mixedCase: true, numbers: true, minScore: 3 },
    })
    await assert.rejects(
      () =>
        service.account.registration.register({
          email: 'person@example.test',
          password: 'password123',
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    const user = await service.account.registration.register({
      email: 'person@example.test',
      password: 'LongerPassword12345',
    })
    assert.equal(user.email, 'person@example.test')
  })

  test('login accepts a previously valid password under a stricter new-password policy', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { password: 'lowercase123' })
    const service = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
      passwordPolicy: { mixedCase: true, symbols: true },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const result = await service.account.authentication.login(
      { email: user.email, password: 'lowercase123', clientKey: 'policy-client' },
      {
        strategy: 'session',
        name: 'web',
        establish: async () => 'session',
        terminate: async () => {},
      }
    )
    assert.equal(result.account.id, user.id)
    await assert.rejects(
      () =>
        service.account.registration.register({
          email: 'new@example.test',
          password: 'lowercase123',
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
  })

  test('passwordless email-first registration works when emailVerification is enabled in set-password mode', async ({
    assert,
  }) => {
    const { account, recorder } = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: {
        availability: 'open',
        mapFields: async (input) => ({ displayName: (input as { name: string }).name }),
      },
      authentication: { strategy: 'session', guard: 'web' },
    })

    const user = await account.registration.register({
      email: 'email-first@example.test',
      registrationData: { name: 'Ada' },
    })
    assert.equal(user.email, 'email-first@example.test')
    assert.equal(user.unverifiedEmail, 'email-first@example.test')
    assert.isNull(user.emailVerifiedAt)
    assert.isFalse(user.hasPassword)

    const guard = {
      strategy: 'session' as const,
      name: 'web',
      establish: async () => 'session',
      terminate: async () => {},
    }
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'any-password', clientKey: 'client-1' },
          guard
        ),
      /Invalid/i
    )

    const token = tokenFrom(recorder.calls[0].args[1])
    assert.equal(
      await account.emailVerification.complete({ token, password: 'ChosenOncePassword123' }),
      'verified'
    )

    const loginResult = await account.authentication.login(
      { email: user.email, password: 'ChosenOncePassword123', clientKey: 'client-1' },
      guard
    )
    assert.equal(loginResult.account.id, user.id)
    assert.isTrue(loginResult.account.active)
    assert.isTrue(loginResult.account.hasPassword)
  })

  test('omitting password is rejected in confirm-only mode or when emailVerification is disabled, and empty password is always rejected', async ({
    assert,
  }) => {
    const confirmOnly = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: { availability: 'open' },
      emailVerification: { completionMode: 'confirm-only' },
    })
    await assert.rejects(
      () => confirmOnly.account.registration.register({ email: 'a@example.test' }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )

    const withoutVerification = makeService(kit, {
      enabled: ['registration'],
      registration: { availability: 'open' },
    })
    await assert.rejects(
      () => withoutVerification.account.registration.register({ email: 'b@example.test' }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )

    const emailFirst = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: { availability: 'open' },
    })
    for (const password of ['', null as never]) {
      await assert.rejects(
        () => emailFirst.account.registration.register({ email: 'c@example.test', password }),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
    }
    assert.lengthOf(await kit.db.from('users'), 0)
  })
})
