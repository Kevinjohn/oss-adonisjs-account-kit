import { test } from '@japa/runner'
import { AccountKit } from '../src/account_kit.ts'
import {
  E_ACCOUNT_KIT_ADAPTER_CONTRACT,
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_REGISTRATION_ADMISSION_FAILED,
  E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_THROTTLED,
} from '../src/errors.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { useTestApp } from './helpers/app.ts'
import { makeService, tokenFrom } from './helpers/fakes.ts'
import { fakeManagedHttp, stubGuard } from './helpers/managed_http_fakes.ts'

test.group('managed signup admission', (group) => {
  const db = useTestApp(group)

  test('private signup has one HTTP response for creation, duplicates and committed delivery failure', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const { account, recorder } = makeService(db, {
      enabled: ['registration'],
      authentication: { strategy: 'session', guard: 'web' },
      registration: { availability: 'open' },
    })
    let guardRequests = 0
    const diagnostics: unknown[] = []
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        forRequest() {
          guardRequests++
          return {
            strategy: 'session',
            name: 'web',
            establish: async () => 'session',
            terminate: async () => {},
          }
        },
      }),
      enabled: ['registration'],
      extensions: { registration: { hideAccountExistence: true } },
    })
    const signup = routes.get('POST /api/v1/auth/signup')!

    async function submit(email: string) {
      const ctx = context()
      Object.assign(ctx.request, {
        csrfToken: 'proof',
        validateUsing: async () => ({ email, password: 'password123' }),
      })
      Object.assign(ctx, {
        logger: {
          info: (data: unknown) => diagnostics.push(data),
          warn: (data: unknown) => diagnostics.push(data),
        },
      })
      return { result: await signup(ctx), headers: ctx.headers }
    }

    const created = await submit('a@example.test')
    assert.deepEqual(created, {
      result: {
        status: 202,
        body: {
          message: 'If a new account can be created, check your email for an activation link.',
        },
      },
      headers: { 'Cache-Control': 'no-store' },
    })
    assert.deepEqual(await submit('a@example.test'), created)
    recorder.failOn('accountActivationProvision')
    assert.deepEqual(await submit('delivery-failure@example.test'), created)
    assert.deepEqual(await submit('delivery-failure@example.test'), created)

    assert.equal(guardRequests, 0)
    assert.lengthOf(await db.db.from('users'), 2)
    assert.lengthOf(await db.db.from('email_verification_tokens'), 2)
    assert.lengthOf(
      recorder.calls.filter((call) => call.method === 'accountActivationProvision'),
      2
    )
    assert.deepEqual(diagnostics, [
      { operation: 'auth.signup', outcome: 'already_registered' },
      { operation: 'auth.signup', outcome: 'delivery_failed', failure: 'Error' },
      { operation: 'auth.signup', outcome: 'already_registered' },
    ])
    await assert.rejects(
      () => account.registration.register({ email: 'a@example.test', password: 'password123' }),
      E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED
    )
  })

  test('application mode requires an admission hook even with a replacement validator', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const { account } = makeService(db, {
      registration: { availability: 'application' },
      authentication: { strategy: 'session', guard: 'web' },
    })
    let validated = false
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard(),
      enabled: ['registration'],
      extensions: {
        registration: {
          async validate() {
            validated = true
            return { email: 'a@example.test', password: 'password123' }
          },
        },
      },
    })
    const ctx = context()
    Object.assign(ctx.request, { csrfToken: 'proof' })
    assert.deepEqual(await routes.get('POST /api/v1/auth/signup')!(ctx), {
      status: 403,
      body: {
        errors: [
          {
            code: 'E_ACCOUNT_KIT_FORBIDDEN',
            message: 'Access denied.',
          },
        ],
      },
    })
    assert.isFalse(validated)
    assert.lengthOf(await db.db.from('users'), 0)
  })

  for (const availability of ['application', 'open', 'closed'] as const) {
    test(`managed signup applies the application admission policy in ${availability} mode`, async ({
      assert,
    }) => {
      const { router, routes, context } = fakeManagedHttp()
      const { account, users } = makeService(db, {
        enabled: ['registration'],
        authentication: { strategy: 'session', guard: 'web' },
        registration: { availability },
      })
      const ctx = context()
      Object.assign(ctx.request, {
        csrfToken: 'proof',
        validateUsing: async () => ({ email: 'APPROVED@Example.Test', password: 'password123' }),
      })
      let admitted = 0
      let deny = true
      const managed = new ManagedRoutes()
      managed.register(router, {
        prefix: '/api/v1',
        kit: async () => account,
        guard: stubGuard({
          forRequest: () => ({
            strategy: 'session',
            name: 'web',
            establish: async () => 'session',
            terminate: async () => {},
          }),
        }),
        enabled: ['registration'],
        extensions: {
          registration: {
            async admit({ email }, trx, requestContext) {
              assert.equal(email, 'approved@example.test')
              assert.strictEqual(requestContext, ctx)
              admitted++
              if (!deny) return
              await users.create(
                { email: 'admission-write@example.test', unverifiedEmail: null, password: null },
                trx
              )
              throw new E_ACCOUNT_KIT_AUTHORIZATION()
            },
          },
        },
      })
      assert.isFalse(managed.registration(router)!.replaced.registration)
      const signup = routes.get('POST /api/v1/auth/signup')!
      assert.deepEqual(await signup(ctx), {
        status: 403,
        body: { errors: [{ code: 'E_ACCOUNT_KIT_FORBIDDEN', message: 'Access denied.' }] },
      })
      assert.lengthOf(await db.db.from('users'), 0)
      assert.lengthOf(await db.db.from('email_verification_tokens'), 0)
      if (availability === 'closed') {
        assert.equal(admitted, 0)
        return
      }
      assert.equal(admitted, 1)

      deny = false
      const result = (await signup(ctx)) as { status: number; body: { account?: unknown } }
      assert.equal(result.status, 201)
      assert.property(result.body, 'account')
      assert.equal(admitted, 2)
      assert.deepEqual(await db.db.from('users').select('email'), [
        { email: 'approved@example.test' },
      ])
      assert.lengthOf(await db.db.from('email_verification_tokens'), 1)
    })
  }

  test('an admission callback failure rolls back signup and returns an operation failure')
    .with([E_ACCOUNT_KIT_DELIVERY, E_ACCOUNT_KIT_POST_COMMIT])
    .run(async ({ assert }, ErrorClass) => {
      const { router, routes, context } = fakeManagedHttp()
      const { account, users } = makeService(db, {
        enabled: ['registration'],
        authentication: { strategy: 'session', guard: 'web' },
        registration: { availability: 'application' },
      })
      const callbackError = new ErrorClass('Admission dependency failed')
      let loggedError: Error | undefined
      let loginAttempts = 0
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () => account,
        guard: stubGuard({
          forRequest: () => {
            loginAttempts++
            return {
              strategy: 'session',
              name: 'web',
              establish: async () => {},
              terminate: async () => {},
            }
          },
        }),
        enabled: ['registration'],
        extensions: {
          registration: {
            async admit({ email }, trx) {
              await users.create({ email, unverifiedEmail: null, password: null }, trx)
              throw callbackError
            },
          },
        },
      })
      const ctx = context()
      Object.assign(ctx, {
        logger: {
          error({ err }: { err: Error }) {
            loggedError = err
          },
        },
      })
      Object.assign(ctx.request, {
        csrfToken: 'proof',
        validateUsing: async () => ({ email: 'a@example.test', password: 'password123' }),
      })

      assert.deepEqual(await routes.get('POST /api/v1/auth/signup')!(ctx), {
        status: 500,
        body: {
          errors: [
            { code: 'E_ACCOUNT_KIT_OPERATION_FAILED', message: 'Account operation failed.' },
          ],
        },
      })
      assert.equal(loginAttempts, 0)
      assert.instanceOf(loggedError, E_ACCOUNT_KIT_REGISTRATION_ADMISSION_FAILED)
      assert.strictEqual(loggedError?.cause, callbackError)
      assert.lengthOf(await db.db.from('users'), 0)
      assert.lengthOf(await db.db.from('email_verification_tokens'), 0)
    })
})

test.group('managed HTTP dispatch', () => {
  test('the managed budget is shared and secret-keyed across service instances', async ({
    assert,
  }) => {
    const seen = new Map<string, number>()
    const limiter = {
      use: () => ({
        consume: async (key: string) => {
          assert.notInclude(key, '192.0.2.1')
          const count = (seen.get(key) ?? 0) + 1
          seen.set(key, count)
          if (count > 1) throw new E_ACCOUNT_KIT_THROTTLED(15)
        },
      }),
    }
    const deps = {
      config: {
        throttle: { requests: 1, duration: '15m' },
        limiterSecret: 'a'.repeat(32),
        limiterNamespace: 'managed-test',
      },
      limiter,
    }
    const first = new AccountKit(deps as never)
    const second = new AccountKit(deps as never)
    await first.managedHttp.consume({ endpoint: 'auth.signup', clientKey: '192.0.2.1' })
    await assert.rejects(
      () => second.managedHttp.consume({ endpoint: 'auth.signup', clientKey: '192.0.2.1' }),
      E_ACCOUNT_KIT_THROTTLED
    )
    await second.managedHttp.consume({
      endpoint: 'auth.passwordReset.inspect',
      clientKey: '192.0.2.1',
    })
    assert.equal(seen.size, 2)
  })

  test('signup exhaustion rejects before account creation', async ({ assert }) => {
    const { router, routes, context } = fakeManagedHttp()
    let created = false
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () =>
        ({
          managedHttp: {
            assertGuard: () => {},
            assertPublicRegistration: () => {},
            passwordAllowed: () => true,
            consume: async () => {
              throw new E_ACCOUNT_KIT_THROTTLED(12)
            },
          },
          registration: {
            register: async () => {
              created = true
            },
          },
        }) as unknown as AccountKit,
      guard: stubGuard(),
      enabled: ['registration'],
    })
    const ctx = context()
    Object.assign(ctx.request, { csrfToken: 'proof' })
    const output = await routes.get('POST /api/v1/auth/signup')!(ctx)
    assert.equal((output as { status: number }).status, 429)
    assert.isFalse(created)
  })

  test('shared configured password policy produces native field errors before a write', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const writes: string[] = []
    const real = new AccountKit({
      config: {
        registration: { availability: 'open' },
        authentication: { guard: 'api', strategy: 'access_tokens' },
        passwordPolicy: {
          minLength: 8,
          maxLength: null,
          letters: false,
          mixedCase: true,
          numbers: false,
          symbols: false,
          minScore: 0,
        },
      },
    } as never)
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () =>
        ({
          managedHttp: { ...real.managedHttp, consume: async () => {} },
          registration: {
            register: async () => {
              writes.push('registration')
            },
          },
          passwordReset: {
            reset: async () => {
              writes.push('reset')
            },
          },
        }) as unknown as AccountKit,
      guard: stubGuard({
        strategy: 'access_tokens',
        publicCredential: () => 'opaque',
        current: async () => ({ userId: 1, tokenId: 1 }),
      }),
      enabled: ['registration', 'passwordReset'],
    })
    for (const route of ['POST /api/v1/auth/signup', 'POST /api/v1/auth/password-reset/complete']) {
      const output = await routes.get(route)!(context())
      assert.deepEqual(output, {
        status: 422,
        body: {
          errors: [
            {
              field: 'password',
              rule: 'passwordPolicy',
              message: 'Password does not meet the policy.',
            },
          ],
        },
      })
    }
    assert.deepEqual(writes, [])
  })

  test('signup establishes the selected limited credential through authentication', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const calls: string[] = []
    const credential = { userId: 7, identifier: 42, value: 'opaque' }
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () =>
        ({
          managedHttp: {
            assertGuard: () => {},
            assertPublicRegistration: () => {},
            passwordAllowed: () => true,
            consume: async () => {},
          },
          registration: {
            register: async () => {
              calls.push('register')
            },
          },
          authentication: {
            login: async () => {
              calls.push('login')
              return {
                account: {
                  id: 7,
                  email: 'a@example.test',
                  unverifiedEmail: 'a@example.test',
                  hasPassword: true,
                  active: false,
                },
                credential,
              }
            },
          },
        }) as unknown as AccountKit,
      guard: stubGuard({
        strategy: 'access_tokens',
        publicCredential: (value: typeof credential) => value.value,
        current: async () => ({ userId: 7, tokenId: 42 }),
      }),
      enabled: ['registration'],
    })
    assert.deepEqual(await routes.get('POST /api/v1/auth/signup')!(context()), {
      status: 201,
      body: {
        account: {
          id: 7,
          email: 'a@example.test',
          unverifiedEmail: 'a@example.test',
          hasPassword: true,
          active: false,
        },
        token: 'opaque',
      },
    })
    assert.deepEqual(calls, ['register', 'login'])
  })

  test('a committed signup remains created when follow-up authentication fails', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () =>
        ({
          managedHttp: {
            assertGuard: () => {},
            assertPublicRegistration: () => {},
            passwordAllowed: () => true,
            consume: async () => {},
          },
          registration: {
            register: async () => {
              throw new E_ACCOUNT_KIT_DELIVERY('mail unavailable')
            },
          },
          authentication: {
            login: async () => {
              throw new Error('authentication unavailable')
            },
          },
        }) as unknown as AccountKit,
      guard: stubGuard({
        current: async () => ({ userId: 7, revision: null }),
      }),
      enabled: ['registration'],
    })
    const ctx = context()
    Object.assign(ctx.request, { csrfToken: 'proof' })
    const diagnostics: unknown[] = []
    Object.assign(ctx, { logger: { warn: (data: unknown) => diagnostics.push(data) } })
    assert.deepEqual(await routes.get('POST /api/v1/auth/signup')!(ctx), {
      status: 201,
      body: { registered: true, authenticated: false },
    })
    assert.deepEqual(diagnostics, [
      { operation: 'auth.signup', outcome: 'delivery_failed', failure: 'E_ACCOUNT_KIT_DELIVERY' },
      { operation: 'auth.signup', outcome: 'authentication_failed', failure: 'Error' },
    ])
  })

  test('signup classifies a failed automatic sign-in without logging what was submitted', async ({
    assert,
  }) => {
    for (const [failure, expected] of [
      [
        new E_ACCOUNT_KIT_ADAPTER_CONTRACT('users adapter rejected password123'),
        'E_ACCOUNT_KIT_ADAPTER_CONTRACT',
      ],
      [new E_ACCOUNT_KIT_AUTHORIZATION('password123 denied'), 'E_ACCOUNT_KIT_AUTHORIZATION'],
      [new TypeError('password123 is not a function'), 'TypeError'],
    ] as const) {
      const { router, routes, context } = fakeManagedHttp()
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () =>
          ({
            managedHttp: {
              assertGuard: () => {},
              assertPublicRegistration: () => {},
              passwordAllowed: () => true,
              consume: async () => {},
            },
            registration: { register: async () => {} },
            authentication: {
              login: async () => {
                throw failure
              },
            },
          }) as unknown as AccountKit,
        guard: stubGuard({ current: async () => ({ userId: 7, revision: null }) }),
        enabled: ['registration'],
      })
      const ctx = context()
      Object.assign(ctx.request, { csrfToken: 'proof' })
      const diagnostics: unknown[] = []
      Object.assign(ctx, { logger: { warn: (data: unknown) => diagnostics.push(data) } })
      assert.deepEqual(await routes.get('POST /api/v1/auth/signup')!(ctx), {
        status: 201,
        body: { registered: true, authenticated: false },
      })
      assert.deepEqual(diagnostics, [
        { operation: 'auth.signup', outcome: 'authentication_failed', failure: expected },
      ])
      assert.notInclude(JSON.stringify(diagnostics), 'password123')
    }
  })

  test('a representation failure does not falsely say signup authentication failed', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () =>
        ({
          managedHttp: {
            assertGuard: () => {},
            assertPublicRegistration: () => {},
            passwordAllowed: () => true,
            consume: async () => {},
          },
          registration: { register: async () => {} },
          authentication: {
            login: async () => ({
              account: {
                id: 7,
                email: 'a@example.test',
                unverifiedEmail: 'a@example.test',
                hasPassword: true,
                active: false,
              },
              credential: undefined,
            }),
          },
        }) as unknown as AccountKit,
      guard: stubGuard({
        current: async () => ({ userId: 7, revision: null }),
      }),
      enabled: ['registration'],
      extensions: {
        representAccount: () => {
          throw new Error('representation failed')
        },
      },
    })
    const ctx = context()
    Object.assign(ctx.request, { csrfToken: 'proof' })
    const logged: unknown[] = []
    Object.assign(ctx, { logger: { warn: (data: unknown) => logged.push(data) } })
    assert.deepEqual(await routes.get('POST /api/v1/auth/signup')!(ctx), {
      status: 201,
      body: {
        account: {
          id: 7,
          email: 'a@example.test',
          unverifiedEmail: 'a@example.test',
          hasPassword: true,
          active: false,
        },
      },
    })
    assert.deepEqual(logged, [{ operation: 'auth.signup', outcome: 'representation_failed' }])
  })
})

test.group('managed email-first signup and confirm-only verification', (group) => {
  const db = useTestApp(group)

  test('managed signup supports passwordless email-first registration via custom validator', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const { account, recorder } = makeService(db, {
      enabled: ['registration', 'emailVerification'],
      authentication: { strategy: 'session', guard: 'web' },
      registration: { availability: 'open' },
    })
    let loginAttempts = 0
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        forRequest: () => {
          loginAttempts++
          return {
            strategy: 'session',
            name: 'web',
            establish: async () => 'session',
            terminate: async () => {},
          }
        },
      }),
      enabled: ['registration', 'emailVerification'],
      extensions: {
        registration: {
          validate: async () => ({ email: 'email-first@example.test' }),
        },
      },
    })

    const ctx = context()
    Object.assign(ctx.request, { csrfToken: 'proof' })
    const result = await routes.get('POST /api/v1/auth/signup')!(ctx)
    assert.deepEqual(result, {
      status: 201,
      body: { registered: true, authenticated: false },
    })
    assert.equal(loginAttempts, 0)
    assert.lengthOf(recorder.calls, 1)
  })

  test('managed signup with hideAccountExistence returns 202 for passwordless registration', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const { account } = makeService(db, {
      enabled: ['registration', 'emailVerification'],
      authentication: { strategy: 'session', guard: 'web' },
      registration: { availability: 'open' },
    })
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard(),
      enabled: ['registration', 'emailVerification'],
      extensions: {
        registration: {
          hideAccountExistence: true,
          validate: async () => ({ email: 'hidden-email-first@example.test' }),
        },
      },
    })

    const ctx = context()
    Object.assign(ctx.request, { csrfToken: 'proof' })
    const result = (await routes.get('POST /api/v1/auth/signup')!(ctx)) as {
      status: number
      body: { message: string }
    }
    assert.equal(result.status, 202)
    assert.isString(result.body.message)
  })

  test('managed email verification in confirm-only mode accepts token-only body, keeps session active, and rejects password', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const { account, recorder } = makeService(db, {
      enabled: ['registration', 'emailVerification'],
      authentication: { strategy: 'session', guard: 'web' },
      registration: { availability: 'open' },
      emailVerification: { completionMode: 'confirm-only' },
    })
    let sessionRevision: string | null = null
    const guard = stubGuard({
      forRequest: () => ({
        strategy: 'session',
        name: 'web',
        establish: async (_user, revision) => {
          sessionRevision = revision
          return revision
        },
        terminate: async () => {},
      }),
    })
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard,
      enabled: ['registration', 'emailVerification'],
    })

    const registered = await account.registration.register({
      email: 'managed-confirm@example.test',
      password: 'Password123',
    })
    await account.authentication.login(
      { email: registered.email, password: 'Password123', clientKey: 'client-1' },
      guard.forRequest(context())
    )
    const token = tokenFrom(recorder.calls[0].args[1])

    // Posting a password in confirm-only mode returns 422 without consuming the token.
    const withPasswordCtx = context()
    Object.assign(withPasswordCtx.request, {
      csrfToken: 'proof',
      body: () => ({ token, password: 'UnexpectedPassword123' }),
      validateUsing: async () => ({ token }),
    })
    const rejected = (await routes.get('POST /api/v1/auth/email-verification/complete')!(
      withPasswordCtx
    )) as { status: number }
    assert.equal(rejected.status, 422)
    assert.isTrue(await account.emailVerification.inspect({ token }))

    // Token-only body completes verification and leaves the existing session active.
    const tokenOnlyCtx = context()
    Object.assign(tokenOnlyCtx.request, {
      csrfToken: 'proof',
      body: () => ({ token }),
      validateUsing: async () => ({ token }),
    })
    const verified = await routes.get('POST /api/v1/auth/email-verification/complete')!(
      tokenOnlyCtx
    )
    assert.deepEqual(verified, { status: 200, body: { verified: true } })

    const active = await account.authentication.requireActive({
      userId: registered.id,
      revision: sessionRevision,
    })
    assert.isTrue(active.active)
  })
})
