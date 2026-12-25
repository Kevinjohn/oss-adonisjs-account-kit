import { test } from '@japa/runner'
import { E_ACCOUNT_KIT_INVALID_SESSION } from '../src/errors.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { E_ACCOUNT_KIT_INVALID_ACCESS_DECISION } from '../src/errors.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeNotify, makeService } from './helpers/fakes.ts'
import { fakeManagedHttp, stubGuard } from './helpers/managed_http_fakes.ts'
import { dbTime } from './helpers/db_time.ts'

test.group('managed HTTP verification policy with live account state', (group) => {
  const app = useTestApp(group)

  test('optional verification permits inactive access but rejects restricted and stale credentials', async ({
    assert,
  }) => {
    const user = await insertUser(app, { verified: false })
    const { account } = makeService(app, {
      authentication: {
        strategy: 'session',
        guard: 'web',
        canAccess: async (candidate, trx) => {
          const row = await trx
            .from('users')
            .select('disabled_at')
            .where('id', candidate.id)
            .first()
          return !row?.disabled_at
        },
      },
    })
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        current: async () => ({ userId: user.id, revision: null }),
      }),
      enabled: ['invitations'],
      verificationRequired: false,
    })
    const run = () => routes.get('GET /api/v1/account/invitations')!(context())
    assert.equal(((await run()) as { status: number }).status, 200)

    await app.db
      .from('users')
      .where('id', user.id)
      .update({ disabled_at: dbTime(app) })
    assert.equal(((await run()) as { status: number }).status, 401)

    await app.db.from('users').where('id', user.id).update({ disabled_at: null })
    await account.authentication.changeRestriction({ userId: user.id, change: async () => {} })
    assert.equal(((await run()) as { status: number }).status, 401)
  })

  test('logs a masked canAccess contract violation with its operation', async ({ assert }) => {
    const user = await insertUser(app)
    const { account } = makeService(app, {
      authentication: {
        strategy: 'session',
        guard: 'web',
        canAccess: async () => 'yes' as unknown as boolean,
      },
    })
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({ current: async () => ({ userId: user.id, revision: null }) }),
      enabled: ['invitations'],
    })
    const logged: Array<{ err: unknown; operation: string }> = []
    const ctx = context()
    Object.assign(ctx, {
      logger: { error: (data: { err: unknown; operation: string }) => logged.push(data) },
    })
    const output = (await routes.get('GET /api/v1/account/invitations')!(ctx)) as {
      status: number
      body: unknown
    }
    assert.equal(output.status, 500)
    assert.deepEqual(output.body, {
      errors: [{ code: 'E_ACCOUNT_KIT_OPERATION_FAILED', message: 'Account operation failed.' }],
    })
    assert.lengthOf(logged, 1)
    assert.instanceOf(logged[0].err, E_ACCOUNT_KIT_INVALID_ACCESS_DECISION)
    assert.equal(
      (logged[0].err as Error).message,
      'account_kit: canAccess must resolve to a boolean'
    )
    assert.equal(logged[0].operation, 'account.invitation.list')
  })

  test('email-only profile update omits registration data for a required field mapper', async ({
    assert,
  }) => {
    const user = await insertUser(app)
    let mapped = false
    const { account } = makeService(app, {
      authentication: { strategy: 'session', guard: 'web' },
      registration: {
        availability: 'open',
        mapFields: async () => {
          mapped = true
          throw new Error('fullName is required')
        },
      },
    })
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        current: async () => ({ userId: user.id, revision: null }),
      }),
      enabled: ['emailPasswordManagement'],
    })
    const profile = routes.get('PATCH /api/v1/account/profile')!
    const ctx = context()
    Object.assign(ctx.request, {
      csrfToken: 'proof',
      validateUsing: async () => ({ currentPassword: 'password123', email: 'new@example.test' }),
    })
    assert.equal(((await profile(ctx)) as { status: number }).status, 200)
    assert.isFalse(mapped)

    const empty = context()
    Object.assign(empty.request, {
      csrfToken: 'proof',
      validateUsing: async () => ({ currentPassword: 'password123' }),
    })
    assert.equal(((await profile(empty)) as { status: number }).status, 422)
    assert.isFalse(mapped)
  })

  test('an unconfirmed user stays signed in when the correction message fails', async ({
    assert,
  }) => {
    const user = await insertUser(app, { verified: false })
    const notify = makeNotify().notify
    const { account } = makeService(app, {
      authentication: { strategy: 'session', guard: 'web' },
      notify: {
        ...notify,
        accountActivationProvision: async () => {
          throw new Error('mail down')
        },
      },
    })
    let stored: string | null = null
    const refreshed: Array<string | null> = []
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        current: async () => ({ userId: user.id, revision: stored }),
        forRequest: () =>
          ({
            strategy: 'session',
            refresh: async (revision: string | null) => {
              refreshed.push(revision)
              stored = revision
            },
          }) as never,
      }),
      enabled: ['emailPasswordManagement'],
      verificationRequired: false,
    })
    const ctx = context()
    Object.assign(ctx.request, {
      csrfToken: 'proof',
      validateUsing: async () => ({ currentPassword: 'password123', email: 'fixed@example.test' }),
    })
    const profile = routes.get('PATCH /api/v1/account/profile')!
    await profile(ctx).catch(() => {})
    assert.lengthOf(refreshed, 1)
    const current = await account.authentication.current({ userId: user.id, revision: stored })
    assert.equal(current.email, 'fixed@example.test')
  })

  test('an unconfirmed user who corrects the address stays signed in', async ({ assert }) => {
    const user = await insertUser(app, { verified: false })
    const { account } = makeService(app, {
      authentication: { strategy: 'session', guard: 'web' },
    })
    let stored: string | null = null
    const refreshed: Array<string | null> = []
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        current: async () => ({ userId: user.id, revision: stored }),
        forRequest: () =>
          ({
            strategy: 'session',
            refresh: async (revision: string | null) => {
              refreshed.push(revision)
              stored = revision
            },
          }) as never,
      }),
      enabled: ['emailPasswordManagement'],
      verificationRequired: false,
    })
    const ctx = context()
    Object.assign(ctx.request, {
      csrfToken: 'proof',
      validateUsing: async () => ({ currentPassword: 'password123', email: 'fixed@example.test' }),
    })
    const profile = routes.get('PATCH /api/v1/account/profile')!
    assert.equal(((await profile(ctx)) as { status: number }).status, 200)
    assert.lengthOf(refreshed, 1)
    assert.isString(refreshed[0])
    // The next request with the refreshed session still authenticates.
    const current = await account.authentication.current({ userId: user.id, revision: stored })
    assert.equal(current.email, 'fixed@example.test')
  })

  for (const messageFails of [false, true]) {
    test(`a credential change during the correction message still ends the session (message fails: ${messageFails})`, async ({
      assert,
    }) => {
      const user = await insertUser(app, { verified: false })
      let kit: ReturnType<typeof makeService>['account'] | undefined
      const notify = makeNotify().notify
      const { account } = makeService(app, {
        authentication: { strategy: 'session', guard: 'web' },
        notify: {
          ...notify,
          accountActivationProvision: async () => {
            // A password reset elsewhere advances the revision while the message is in flight.
            await kit!.authentication.changeRestriction({ userId: user.id, change: async () => {} })
            if (messageFails) throw new Error('mail down')
          },
        },
      })
      kit = account
      let stored: string | null = null
      const { router, routes, context } = fakeManagedHttp()
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () => account,
        guard: stubGuard({
          current: async () => ({ userId: user.id, revision: stored }),
          forRequest: () =>
            ({
              strategy: 'session',
              refresh: async (revision: string | null) => {
                stored = revision
              },
            }) as never,
        }),
        enabled: ['emailPasswordManagement'],
        verificationRequired: false,
      })
      const ctx = context()
      Object.assign(ctx.request, {
        csrfToken: 'proof',
        validateUsing: async () => ({
          currentPassword: 'password123',
          email: 'fixed@example.test',
        }),
      })
      const routeResult = (await routes.get('PATCH /api/v1/account/profile')!(ctx)) as {
        status: number
      }
      assert.equal(routeResult.status, messageFails ? 202 : 200)
      await assert.rejects(
        () => account.authentication.current({ userId: user.id, revision: stored }),
        E_ACCOUNT_KIT_INVALID_SESSION
      )
    })
  }

  test('wrong current password has an identity-proof error on profile and password writes', async ({
    assert,
  }) => {
    const user = await insertUser(app)
    const { account } = makeService(app, {
      authentication: { strategy: 'session', guard: 'web' },
    })
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      guard: stubGuard({
        current: async () => ({ userId: user.id, revision: null }),
      }),
      enabled: ['emailPasswordManagement'],
    })
    for (const [path, input] of [
      ['PATCH /api/v1/account/profile', { currentPassword: 'wrong', email: 'new@example.test' }],
      [
        'POST /api/v1/account/password',
        { currentPassword: 'wrong', newPassword: 'new-password123' },
      ],
    ] as const) {
      const ctx = context()
      Object.assign(ctx.request, { csrfToken: 'proof', validateUsing: async () => input })
      const output = await routes.get(path)!(ctx)
      assert.equal((output as { status: number }).status, 403)
      assert.deepEqual((output as { body: unknown }).body, {
        errors: [
          {
            code: 'E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED',
            message: 'Current identity proof could not be confirmed.',
          },
        ],
      })
    }
  })
})
